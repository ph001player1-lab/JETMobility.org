/**
 * ============================================================================
 * Разовые исправления данных на сервере
 * ============================================================================
 * Выполняются один раз после выкатки (через полторы минуты после старта, когда
 * парк и боты загружены). Каждое — со строгой проверкой, что данные именно те,
 * которые надо исправить, и с отметкой в настройках: второй раз не выполнится.
 * Персональных данных клиентов в коде нет — только номера заявок и машины.
 * ============================================================================
 */

import { linkTwin, twinDecision } from './moneyTwins.js';
import * as db from './db.js';
import { config } from './config.js';
import { formatShortDate, rentalDays } from './format.js';
import { findAvailableModels } from './fleet.js';
import { mergeRequests, unmergeRequest } from './requestMerge.js';
import { telegramEnabled, sendMessage } from './telegram/api.js';
import { logOut, chatForRequest } from './botChats.js';
import { saveSource, placeSource, sourceByCode, sourceById, rememberChatAd, sourceOfSiteText } from './marketing.js';
import { activeStaff, setStaffAvatar, ADMIN_ROLE } from './access.js';
import { gameRole } from './game.js';
import { cleanAvatar } from './avatars.js';
import { setRequestSender } from './staffSender.js';
import { forgetBotQuestions, glueOldRepeats, parseReport, reparseBlocks, restoreContacts, setContactData, setRecord } from './journal/journal.js';
import { parseMessage, PORTAL_TAG, fixExtraZero } from './journal/parse.js';
import { digits } from './util.js';
import { joinNote } from './expenseNote.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { openSealed } from './push.js';
import { fixCashIncome, setCashVehicle, withCashFixes } from './cashbook.js';
import { saveCashHistory } from './cashHistory.js';
import { invalidateStatuses, statusHistories, closeHiddenRent, clearStatusFix, getStatusFix, setStatusFix, setEventWa, addCheck, addStatusEvent, addPastRent, storeOldCheck, storeWsRepair } from './vehicleStatus.js';
import { getWsSnapshot } from './ws/sync.js';
import { checkoutTime } from './rentRules.js';
import { catalogEntry, getVehicle, keyOf, listVehicles, saveVehicle, setCatalogFields, setModelYear, setRepair, setVehicleDocs, setVehicleField, setVehicleParking, setVehiclePhoto } from './fleetStore.js';
import { changePlate } from './plateAlias.js';
import { archivePhotos } from './vehicleMedia.js';

const START_DELAY_MS = 90 * 1000;
const FIXER = { email: null, name: 'Бот (исправление)' };

const addNote = (id, kind, text) => db.raw.prepare('INSERT INTO request_notes (request_id, at, by_email, by_name, kind, text) VALUES (?, ?, ?, ?, ?, ?)')
  .run(Number(id), new Date().toISOString(), null, FIXER.name, kind, text);

/** «15 дней», «1 день», «3 дня» */
function ruDays(n) {
  const word = n % 10 === 1 && n % 100 !== 11 ? 'день' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'дня' : 'дней';
  return `${n} ${word}`;
}

/** Час по Бангкоку — «когда свяжется менеджер» */
function whenManager(now = new Date()) {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: config.timezone, hour: '2-digit', hourCycle: 'h23' }).format(now));
  if (hour < 10) return 'сегодня после 10:00';
  if (hour < 19) return 'сегодня';
  return 'завтра после 10:00';
}

/**
 * Заявки #46 и #47 одного клиента (Telegram), 06.12.2026: бот записал в #47 не ту машину
 * (Ford вместо выбранной MG ZS), а вопрос про подачу к пирсу Донсак создал отдельной
 * заявкой #46. Исправляем: #47 → MG ZS, #46 присоединяем к #47 (вопрос — комментарием),
 * клиенту — сообщение в его чат (видно в «Переписке» заявки).
 */
async function fixRequest47() {
  const FLAG = 'fix:req47-mgzs';
  if (db.getSetting(FLAG)) return;
  const main = db.getRequest(47);
  const dup = db.getRequest(46);
  const fits = main && dup && main.channel === 'telegram' && dup.channel === 'telegram'
    && main.client_chat_id && String(main.client_chat_id) === String(dup.client_chat_id)
    && dup.kind === 'question' && !dup.merged_into && !main.merged_into && !main.archived_at
    && /ford/i.test(String(main.model || '')) && main.date_from === '2027-01-23' && main.date_to === '2027-02-06';
  if (!fits) {
    console.log('One-off fix #47: data is not as expected — skipped');
    db.setSetting(FLAG, `skipped ${new Date().toISOString()}`);
    return;
  }
  db.setSetting(FLAG, `started ${new Date().toISOString()}`);

  // 1. Машина: MG ZS, цена и свободные номера — как бот посчитал бы сейчас
  const MODEL = 'MG ZS';
  let estimate = null;
  let plates = null;
  try {
    const fit = (await findAvailableModels('car', main.date_from, main.date_to, { staff: true })).find((o) => String(o.model).trim().toLowerCase() === MODEL.toLowerCase());
    estimate = fit?.price?.total || null;
    plates = fit?.freePlates?.join(', ') || null;
  } catch (err) {
    console.error('One-off fix #47: availability failed:', err.message);
  }
  const wasModel = main.model;
  db.raw.prepare('UPDATE requests SET model = ?, vehicle_type = ?, estimate_thb = COALESCE(?, estimate_thb), free_units = ? WHERE id = ?')
    .run(MODEL, 'car', estimate, plates, main.id);
  addNote(main.id, 'bot', `Машина исправлена: было ${wasModel} → стало ${MODEL} (клиент выбрал MG ZS, бот записал не ту машину)`);

  // 2. #46 (вопрос про подачу) — в #47: вопрос комментарием, #46 в архив «объединена в #47»
  try {
    await mergeRequests(main.id, dup.id, FIXER);
  } catch (err) {
    console.error('One-off fix #47: merge failed:', err.message);
  }

  // 3. Клиенту — что заявка исправлена и менеджер свяжется по доставке
  const r = db.getRequest(main.id);
  const days = rentalDays(r.date_from, r.date_to);
  const text = [
    `Здравствуйте! Мы исправили вашу заявку <b>#${r.id}</b>: в ней теперь <b>${MODEL}</b>, ${formatShortDate(r.date_from)} – ${formatShortDate(r.date_to)} (${ruDays(days)}). Извините за путаницу.`,
    `По доставке к пирсу Донсак с вами свяжется менеджер ${whenManager()}.`
  ].join('\n\n');
  if (telegramEnabled) {
    try {
      await sendMessage(r.client_chat_id, text);
      logOut({ address: r.client_chat_id, channel: 'telegram', text });
      addNote(r.id, 'bot', 'Клиенту отправлено: заявка исправлена на MG ZS, менеджер свяжется по доставке');
    } catch (err) {
      console.error('One-off fix #47: message to the client failed:', err.message);
      addNote(r.id, 'bot', `Сообщение клиенту не отправилось (${String(err.message).slice(0, 120)}) — напишите ему сами`);
    }
  }
  db.setSetting(FLAG, `done ${new Date().toISOString()}`);
  console.log('One-off fix #47: done');
}

/**
 * Заявки #48, #49, #50 одного клиента (Telegram), 06.12.2026: старый бот создал два вопроса
 * (#48, #49 — мотоцикл ~500 cc, подача на пляж Сурин) и заявку #50 (Honda CBR500R).
 * Присоединяем вопросы к #50; клиенту ничего не пишем. Текст клиента, который бот записал
 * в «откуда узнали» («покажите ещё варианты…»), — это пожелание: переносим в историю заявки.
 */
async function mergeRequests48to50() {
  const FLAG = 'fix:req48-50-merge';
  if (db.getSetting(FLAG)) return;
  const main = db.getRequest(50);
  const dups = [db.getRequest(48), db.getRequest(49)];
  const fits = main && main.channel === 'telegram' && main.client_chat_id && !main.merged_into && !main.archived_at
    && /cbr\s*500/i.test(String(main.model || '')) && main.date_from === '2026-12-07'
    && dups.every((d) => d && d.channel === 'telegram' && String(d.client_chat_id) === String(main.client_chat_id)
      && d.kind === 'question' && !d.merged_into && !d.archived_at);
  if (!fits) {
    console.log('One-off fix #48–#50: data is not as expected — skipped');
    db.setSetting(FLAG, `skipped ${new Date().toISOString()}`);
    return;
  }
  db.setSetting(FLAG, `started ${new Date().toISOString()}`);
  const heard = String(main.heard_from || '');
  const wish = /^другое:\s*Покажите/i.test(heard) ? heard.replace(/^другое:\s*/i, '').trim() : '';
  if (wish) {
    db.raw.prepare('UPDATE requests SET heard_from = NULL WHERE id = ?').run(main.id);
    addNote(main.id, 'bot', `Клиент написал: «${wish}» (бот по ошибке записал это в «откуда узнали»)`);
  }
  for (const d of dups) {
    try {
      await mergeRequests(main.id, d.id, FIXER);
    } catch (err) {
      console.error(`One-off fix #48–#50: merge of #${d.id} failed:`, err.message);
    }
  }
  db.setSetting(FLAG, `done ${new Date().toISOString()}`);
  console.log('One-off fix #48–#50: done');
}

/**
 * Внешность в «Игре» по просьбе владельца (07.12.2026): Алексей (владелец) — светлая кожа и светлые
 * волосы; Джеки и Панидак — женская фигура с длинными волосами (кожа и цвет волос — как были).
 * Только тем, у кого внешность ещё не настроена; дальше — конфигуратор в «Игре».
 */
const AVATAR_PRESETS = [
  { who: 'Алексей', name: /алекс|alex|aleks/i, owner: true, avatar: { body: 'm', skin: '#f6d7bf', hair: '#e6cf8b', hairLen: 'short' } },
  { who: 'Джеки', name: /джеки|jackie|jacky|luckyjack/i, avatar: { body: 'f', hairLen: 'long' } },
  { who: 'Панидак', name: /панидак|panidak|panida/i, avatar: { body: 'f', hairLen: 'long' } }
];
export function presetAvatars() {
  const FLAG = 'fix:avatars-1';
  if (db.getSetting(FLAG)) return;
  const staff = activeStaff();
  const done = [];
  for (const p of AVATAR_PRESETS) {
    let found = staff.filter((s) => p.name.test(s.name || ''));
    // «Алексей, владелец»: если среди совпавших есть владелец — берём его
    const owners = p.owner ? found.filter((s) => gameRole(s.roleId) === 'owner') : [];
    if (owners.length) found = owners;
    if (found.length !== 1) { console.log(`One-off avatars: ${p.who} — found ${found.length}, skipped (set in the Game configurator)`); continue; }
    if (found[0].avatar) { console.log(`One-off avatars: ${p.who} — already set, kept`); continue; }
    setStaffAvatar(found[0].id, cleanAvatar(p.avatar), 'system');
    done.push(p.who);
  }
  db.setSetting(FLAG, `done ${new Date().toISOString()} ${done.join(', ')}`);
  console.log(`One-off avatars: set for ${done.join(', ') || 'nobody'}`);
}

/**
 * Заявка №83: курьер написал на номер бота про клиента, бот принял его за клиента.
 * Отметка «👷 Сотрудник» и номер запомнен: дальше бот отвечает ему коротко, без продаж
 */
export function markRequest83Staff() {
  const FLAG = 'fix:request83-staff';
  if (db.getSetting(FLAG)) return;
  const r = db.getRequest(83);
  if (!r || r.channel !== 'whatsapp' || r.kind !== 'question' || r.sender) {
    db.setSetting(FLAG, `skipped ${new Date().toISOString()}`);
    console.log('One-off: request #83 is not the courier question — not marked');
    return;
  }
  setRequestSender(r, 'staff', FIXER);
  addNote(r.id, 'sender', 'staff');
  db.setSetting(FLAG, `done ${new Date().toISOString()}`);
  console.log('One-off: request #83 marked as written by staff');
}

/**
 * Повторы отчётов в рабочей группе до 13.12 (решение владельца): менеджер отправлял отчёт «Rented» дважды
 * через секунды, и у машины было по две аренды на одну. Склеиваем: повтор не учитывается, фото — к первому.
 * Что было привязано к повтору (оплата к аренде, договор из группы, отметка агента, связь с заявкой),
 * переходит к первому отчёту; запись Счетовода по повтору — «не учитывать», чтобы наличные не считались дважды
 */
export function glueRepeats() {
  const FLAG = 'fix:glue-repeats-1';
  if (db.getSetting(FLAG)) return;
  const glued = glueOldRepeats('2026-11-01T00:00:00.000Z');
  const now = new Date().toISOString();
  const has = (table) => Boolean(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
  for (const g of glued) {
    if (has('rent_pay_links')) {
      db.raw.prepare('UPDATE OR IGNORE rent_pay_links SET pay_key = ? WHERE pay_key = ?').run(`g${g.of}`, `g${g.repeat}`);
      db.raw.prepare('DELETE FROM rent_pay_links WHERE pay_key = ?').run(`g${g.repeat}`);
    }
    if (has('group_contracts')) db.raw.prepare('UPDATE OR IGNORE group_contracts SET ref = ? WHERE ref = ?').run(`group:${g.of}`, `group:${g.repeat}`);
    if (has('agent_marks')) db.raw.prepare('UPDATE OR IGNORE agent_marks SET ref = ? WHERE ref = ?').run(`group:${g.of}`, `group:${g.repeat}`);
    if (has('request_links')) db.raw.prepare('UPDATE request_links SET ref = ? WHERE ref = ?').run(`group:${g.of}`, `group:${g.repeat}`);
    if (has('fin_ai')) {
      db.raw.prepare("UPDATE fin_ai SET status = 'ignored', ignored_by = ?, updated_at = ? WHERE message_id = ? AND status != 'skip'")
        .run('Повтор отчёта', now, g.repeat);
    }
  }
  invalidateStatuses();
  db.setSetting(FLAG, `done ${now}: ${glued.length}`);
  console.log(`One-off: glued ${glued.length} repeated group reports`);
}

/**
 * Выдачи, которые Аналитик внёс по ответу «issued» в рабочей группе до исправления 13.12: аренда началась в момент
 * ответа (а не в день брони), а клиент записался как «[object Object]». Берём клиента и день выдачи из брони той же
 * машины, время — расчётный час выдачи (как в «Парке»). Другие события с «[object Object]» — тоже чиним по брони
 */
export function fixAnalystIssued() {
  const FLAG = 'fix:analyst-issued-1';
  if (db.getSetting(FLAG)) return;
  const BAD = '[object Object]';
  const reserveOf = db.raw.prepare(`SELECT * FROM vehicle_events WHERE plate_key = ? AND kind = 'reserve' AND id < ? AND undone_at IS NULL
    ORDER BY id DESC LIMIT 1`);
  const rows = db.raw.prepare(`SELECT * FROM vehicle_events WHERE undone_at IS NULL AND ((by_email = 'ai:analyst' AND kind = 'rent'
    AND note LIKE 'Issued · answer%') OR client_name = ?) ORDER BY id`).all(BAD);
  const setAt = db.raw.prepare('UPDATE vehicle_events SET at = ? WHERE id = ?');
  const setClient = db.raw.prepare('UPDATE vehicle_events SET client_name = ?, client_phone = ? WHERE id = ?');
  let moved = 0;
  let named = 0;
  for (const e of rows) {
    const r = reserveOf.get(e.plate_key, e.id);
    const day = new Date(Date.parse(e.at) + 7 * 3600000).toISOString().slice(0, 10);
    const covers = r && r.date_from && r.date_to && r.date_from <= day && day <= r.date_to;
    if (e.client_name === BAD || (!e.client_name && covers)) {
      const name = covers && r.client_name && r.client_name !== BAD ? r.client_name : null;
      setClient.run(name, covers ? r.client_phone || e.client_phone || null : e.client_phone || null, e.id);
      named += 1;
    }
    if (covers && e.by_email === 'ai:analyst' && e.kind === 'rent') {
      const at = Date.parse(`${r.date_from}T${checkoutTime()}:00+07:00`);
      if (Number.isFinite(at) && at < Date.parse(e.at)) {
        setAt.run(new Date(at).toISOString(), e.id);
        moved += 1;
      }
    }
  }
  invalidateStatuses();
  const now = new Date().toISOString();
  db.setSetting(FLAG, `done ${now}: moved ${moved}, client ${named}`);
  console.log(`One-off: analyst issues — moved ${moved}, client fixed ${named}`);
}

/**
 * Заявка #82 — тестовая бронь агента из кабинета (op232): бронь отменили 13.12 с причиной «тест»,
 * а заявка осталась в «В работе» и держала ADV 350 до 10.01 — сайт показывал модель занятой
 * (решение владельца 14.12). Закрываем так же, как теперь закрывается любая заявка тестовой брони.
 */
export async function closeTestRequest82() {
  const FLAG = 'fix:request82-test';
  if (db.getSetting(FLAG)) return;
  const r = db.getRequest(82);
  const op = db.raw.prepare('SELECT id, form, state, state_reason, state_info, done_at, updated_at FROM op_drafts WHERE id = 232').get();
  let form = {};
  let info = {};
  try { form = JSON.parse(op?.form || '{}') || {}; info = JSON.parse(op?.state_info || '{}') || {}; } catch { /* битая запись — проверка ниже не пройдёт */ }
  const ok = r && r.channel === 'agent' && ['new', 'taken'].includes(r.status) && !r.archived_at && !r.merged_into
    && op && op.state === 'cancelled' && Number(form.requestId) === 82 && /тест|test/i.test(op.state_reason || '');
  if (!ok) {
    db.setSetting(FLAG, `skipped ${new Date().toISOString()}`);
    console.log('One-off: request #82 is not the open request of the cancelled test booking — not closed');
    return;
  }
  const { afterBookingCancel } = await import('./requestDeals.js');
  const done = await afterBookingCancel({ requestId: 82, opId: 232, opAt: op.done_at || op.updated_at, reason: op.state_reason, mode: info.mode || 'mistake' });
  db.setSetting(FLAG, `${done || 'nothing'} ${new Date().toISOString()}`);
  console.log(`One-off: request #82 of the cancelled test booking — ${done || 'nothing to do'}`);
}

/**
 * BYD Atto 9534 (аренда A-0213, решение владельца 16.12): машине поменяли табличку на 9321. Отчёт о продлении
 * 12.12 (10–15.12, #9321) портал разобрал, но к машине не привязал — номера 9321 не было в парке.
 * Отчёта о возврате не было; по продлению и Автопрокату машину вернули 15.12 в 16:00, залог вернули 16.12.
 * Делаем: номер → 9321 (9534 помнится, продление само встаёт в A-0213), закрываем аренду 15.12 16:00
 * с пометкой, кладём 6 фото осмотра (отражения размыты) последними и перечитываем фото выдачи 7.12.
 * Предупреждения «Не вернули в срок», «Нужна проверка» и вопрос Аналитика 105 уходят сами: им больше не на что смотреть
 */
const PHOTOS_9321 = new URL('../assets/fixes/9321/', import.meta.url);
const ISSUE_9534 = 'AC6064AE5D6903ADDED39B7E48EAFB52';
const RETURN_9321 = Date.parse('2026-12-15T16:00:00+07:00');
const PHOTOS_AT = '2026-12-16T05:59:00.000Z';
const NOTE_9321 = 'отчёта о возврате не было, закрыто по продлению в группе и Автопрокату';
const CAPTION_9321 = 'осмотр после возврата';

export async function fixPlate9534({ ai = {} } = {}) {
  const FLAG = 'fix:plate-9534-9321';
  if (db.getSetting(FLAG)) return;
  const done = [];
  // 1. Номер: та же машина (BYD Atto, id 99), а 9321 в парке ни у кого
  let v = getVehicle(99);
  const key = (p) => String(p || '').replace(/\D/g, '');
  const model = (x) => `${x?.brand || ''} ${x?.model || ''} ${x?.clientModel || ''}`;
  if (v && key(v.plate) === '9534' && /atto/i.test(model(v))) {
    changePlate(99, '9321', 'fix');
    const { invalidateFleet } = await import('./fleet.js');
    invalidateFleet();
    invalidateStatuses();
    done.push('plate');
  } else if (!v || key(v.plate) !== '9321' || !/atto/i.test(model(v))) {
    db.setSetting(FLAG, `skipped ${new Date().toISOString()}`);
    console.log('One-off: vehicle 99 is not BYD Atto 9534/9321 — plate fix skipped');
    return;
  }
  v = getVehicle(99);
  // 2. Аренда открыта (Аналитик мог закрыть её сам по возврату залога) — закрыть 15.12 в 16:00
  const h = statusHistories().get('9321');
  if (h?.rent) {
    closeHiddenRent({ plate: v.plate }, FIXER, RETURN_9321, NOTE_9321);
    done.push('return');
  }
  // 3. Фото осмотра — последними в архиве машины (один раз)
  const has = db.raw.prepare('SELECT 1 FROM vehicle_media WHERE vehicle_id = ? AND caption = ? LIMIT 1').get(v.id, CAPTION_9321);
  if (!has) {
    const files = fs.readdirSync(PHOTOS_9321).filter((f) => f.endsWith('.jpg')).sort();
    const photos = files.map((f) => ({ buffer: fs.readFileSync(new URL(f, PHOTOS_9321)), caption: CAPTION_9321 }));
    const n = archivePhotos(v, photos, { kind: 'return', staff: FIXER, at: PHOTOS_AT });
    if (n) done.push(`photos ${n}`);
  }
  // 4. Фото выдачи 7.12 — Аналитик перечитает (панель → пробег); без ИИ — отсортирует обычный проход
  try {
    const { rereadMessagePhotos } = await import('./analystPhotos.js');
    const r = await rereadMessagePhotos(ISSUE_9534, { ai });
    done.push(`issue photos ${r.photos} (queued ${r.queued}, sorted ${r.sorted})`);
  } catch (err) {
    done.push(`issue photos later (${err.code || err.message})`);
  }
  invalidateStatuses();
  const { invalidateDeals } = await import('./deals.js');
  invalidateDeals();
  const { resetCatalog } = await import('./publicApi.js');
  resetCatalog();
  const { resetProblemsCache } = await import('./dashboard.js');
  resetProblemsCache();
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${done.join(', ') || 'nothing'}`);
  console.log(`One-off: BYD Atto 9534 → 9321 — ${done.join(', ') || 'nothing to do'}`);
}

/**
 * Ford Ranger 4039, бронь Б-0111 (14.12.2026 → 05.03.2027, решение владельца 16.12): клиент перестал выходить
 * на связь, предоплаты не было. Отменяем бронь с причиной «Клиент пропал» (у клиента в CRM — запись и
 * «⚠ Только по предоплате», в группу — «Cancelled»). У машины нет пластиковых решёток боковых воздуховодов
 * на передних крыльях — ставим «🛒 Заказ запчастей» с фото владельца (посторонние люди, чужой номер и
 * наклейка размыты). Машина остаётся свободной для аренды
 */
const PHOTOS_4039 = new URL('../assets/fixes/4039/', import.meta.url);
const PARTS_4039 = 'Решётка бокового воздуховода переднего крыла';
const PARTS_NOTE_4039 = 'По фото владельца нет пластиковых решёток в воздуховодах на передних крыльях (левом и правом). '
  + 'Механик: уточните количество и номер детали, отметьте «📦 Заказано», когда закажете. Машину можно сдавать.';

export async function fixBooking4039Parts() {
  const FLAG = 'fix:4039-gone-parts';
  if (db.getSetting(FLAG)) return;
  const done = [];
  const key = (p) => String(p || '').replace(/\D/g, '');
  const { dealByNo, invalidateDeals } = await import('./deals.js');
  const { cancelBooking } = await import('./bookingCancel.js');
  // 1. Бронь Б-0111 — та самая (4039, 14.12 → 05.03, из отчёта группы) и ещё не закрыта
  const c = dealByNo('Б-0111');
  const last = c?.parts?.[c.parts.length - 1];
  const same = c && c.kind === 'booking' && key(last?.v?.plate) === '4039'
    && String(c.from || '').startsWith('2026-12-14') && String(c.to || '').startsWith('2027-03-05');
  if (!same) done.push('booking not found');
  else if (c.state === 'cancelled') done.push('booking already cancelled');
  else if (!['planned', 'waiting', 'missed'].includes(c.state) || last.src !== 'group') done.push(`booking left (${c.state}, ${last.src})`);
  else {
    const r = await cancelBooking(c.id, 'gone', null, FIXER);
    done.push(`booking cancelled (wa ${r.wa || '-'}, crm ${r.client?.crmId ? 'yes' : 'no'})`);
  }
  // 2. Заказ деталей на Ford 4039 — один раз (открытого заказа с этой деталью ещё нет)
  const { listVehicles } = await import('./fleetStore.js');
  const cars = listVehicles().filter((v) => key(v.plate) === '4039' && /ranger|ford/i.test(`${v.brand || ''} ${v.model || ''} ${v.clientModel || ''}`));
  if (cars.length !== 1) done.push(`parts: car 4039 not found (${cars.length})`);
  else {
    const { openPartsByVehicle, createParts } = await import('./serviceJobs.js');
    const open = openPartsByVehicle().get(cars[0].id) || [];
    if (open.some((j) => String(j.title || '').includes(PARTS_4039))) done.push('parts order already open');
    else {
      const files = fs.readdirSync(PHOTOS_4039).filter((f) => f.endsWith('.jpg')).sort();
      const photos = files.map((f) => fs.readFileSync(new URL(f, PHOTOS_4039)).toString('base64'));
      const { row } = await createParts({ ...FIXER, role: ADMIN_ROLE },
        { vehicleId: cars[0].id, items: [{ name: PARTS_4039, qty: 2 }], details: PARTS_NOTE_4039, photos });
      done.push(`parts order S-${row.id}`);
    }
  }
  invalidateStatuses();
  invalidateDeals();
  const { invalidateFleet } = await import('./fleet.js');
  invalidateFleet();
  const { resetCatalog } = await import('./publicApi.js');
  resetCatalog();
  const { resetProblemsCache } = await import('./dashboard.js');
  resetProblemsCache();
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${done.join(', ')}`);
  console.log(`One-off: Ford 4039 — ${done.join(', ')}`);
}

/**
 * Haval Jolion, «Пик» (20.12–20.01), ступень 28+ дней: 1 390 → 1 590 ฿ в сутки (решение владельца 17.12).
 * Через «Прайс» — изменение в его истории, его можно отменить там же. Только если там всё ещё 1 390:
 * другую цену (уже поправили вручную) не трогаем. Брони, сделанные раньше, сохраняют свою цену.
 */
export const JOLION_PEAK = { model: /jolion/i, tier: 4, from: 1390, to: 1590 };

export async function fixJolionPeak() {
  const FLAG = 'oneoff_jolion_peak_1590';
  if (db.getSetting(FLAG)) return;
  const { listSeasons, allRates, applyChanges } = await import('./price.js');
  const peak = listSeasons().filter((s) => /пик|peak/i.test(s.name) && s.periods.some((p) => p.from === '12-20' && p.to === '01-20'));
  const done = [];
  if (peak.length !== 1) done.push(`peak season not found (${peak.length})`);
  else {
    const rates = [...allRates().values()].filter((r) => r.seasonId === peak[0].id && JOLION_PEAK.model.test(`${r.model || ''} ${r.key}`));
    const change = rates.filter((r) => r.tiers[JOLION_PEAK.tier] === JOLION_PEAK.from)
      .map((r) => ({ seasonId: r.seasonId, scope: r.scope, key: r.key, model: r.model, deposit: r.deposit, overKm: r.overKm,
        tiers: r.tiers.map((v, i) => (i === JOLION_PEAK.tier ? JOLION_PEAK.to : v)) }));
    if (!change.length) done.push(`nothing to change (${rates.map((r) => `${r.scope}:${r.key}=${r.tiers[JOLION_PEAK.tier]}`).join(', ') || 'no rates'})`);
    else {
      const r = applyChanges({ rates: change }, { email: null, name: 'Разовая правка (решение владельца)' },
        'Haval Jolion, «Пик», от 28 дней: 1 390 → 1 590 ฿ в сутки (брони, сделанные раньше, — по своей цене)');
      done.push(`history #${r.id}: ${change.map((x) => `${x.scope}:${x.key}`).join(', ')}`);
      const { invalidateFleet } = await import('./fleet.js');
      invalidateFleet();
      const { resetCatalog } = await import('./publicApi.js');
      resetCatalog();
    }
  }
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${done.join(', ')}`);
  console.log(`One-off: Jolion peak 28+ — ${done.join(', ')}`);
}

/**
 * Отчёты о нескольких машинах за 60 дней (решение владельца 17.12): у каждой машины теперь свои даты.
 * Пример — 3954: в «Changed the bikes» 29.11 даты новой машины перекрывало продление старой (#9370 23–28.11)
 */
export function rereadMultiBlockReports(now = Date.now()) {
  const FLAG = 'oneoff_reread_blocks_60d';
  if (db.getSetting(FLAG)) return;
  const ids = reparseBlocks(new Date(now - 60 * 86400000).toISOString());
  if (ids.length) invalidateStatuses();
  db.setSetting(FLAG, `done ${new Date(now).toISOString()}: ${ids.length} (${ids.slice(0, 20).join(', ')})`);
  console.log(`One-off: re-read ${ids.length} multi-vehicle reports`);
}

/**
 * Реклама агента (решение владельца 18.12): источник «📣 Реклама Facebook» — рекламу «клик → WhatsApp»
 * ведёт и оплачивает агент, компания платит ему комиссию 10 % с аренды. Привязка — по номеру источника
 * агента, только если это агент с комиссией 10 %. Заявка #105 (18.12, WhatsApp) — с этой рекламы; #104 — нет
 */
export const ADS_AGENT_SOURCE_ID = 16;
export function adsAgentSource() {
  const FLAG = 'fix:ads-agent-1';
  if (db.getSetting(FLAG)) return;
  const agent = sourceById(ADS_AGENT_SOURCE_ID);
  const agentOk = Boolean(agent && agent.kind === 'agent' && agent.costType === 'commission' && Number(agent.costValue) === 10);
  let ads = sourceByCode('fbads');
  if (!ads) {
    const id = saveSource({
      name: '📣 Реклама Facebook', kind: 'ads', code: 'fbads', channels: ['wa', 'fb', 'ig'], costType: 'none', costValue: 0,
      badge: 'AD', color: '#4b7bec', active: true, agentSourceId: agentOk ? agent.id : null,
      notes: 'Реклама «клик → WhatsApp» в Facebook и Instagram. Ведёт и оплачивает агент; компания платит ему комиссию с аренды. '
        + 'Бот узнаёт клиента по карточке объявления в первом сообщении.'
    });
    try { placeSource(id, 20, 16); } catch { /* клетку выберут в «Маркетинге» */ }
    ads = sourceById(id);
  } else if (agentOk && !ads.agentSourceId) {
    saveSource({ ...ads, agentSourceId: agent.id });
  }
  console.log(`One-off: ad source «${ads.code}» ${agentOk ? `linked to agent source #${ADS_AGENT_SOURCE_ID}` : 'created without an agent (agent source not found)'}`);
  const r = db.getRequest(105);
  const ok = r && r.channel === 'whatsapp' && !r.merged_into && String(r.created_at).startsWith('2026-12-18');
  const owner = r?.source_ref ? sourceByCode(r.source_ref) : null;
  if (ok && !(owner && (owner.kind === 'agent' || owner.kind === 'partner'))) {
    // Заявка и следующие заявки того же чата без источника — с рекламы
    const same = db.raw.prepare(`SELECT id FROM requests WHERE id >= ? AND merged_into IS NULL AND source_ref IS NULL
      AND ((client_chat_id IS NOT NULL AND client_chat_id = ?) OR id = ?)`).all(r.id, r.client_chat_id, r.id).map((x) => x.id);
    for (const id of same) db.raw.prepare('UPDATE requests SET source_ref = ? WHERE id = ?').run(ads.code, id);
    db.raw.prepare('UPDATE requests SET source_ref = ? WHERE id = ?').run(ads.code, r.id);
    const chat = chatForRequest(r);
    if (chat) rememberChatAd(chat.chat_key, { app: 'Instagram', source: 'one-off' });
    console.log(`One-off: request #105${same.length > 1 ? ` (+${same.length - 1})` : ''} marked as from the ad${chat ? ', chat too' : ''}`);
  } else console.log('One-off: request #105 is not the 18.12 WhatsApp chat — not marked');
  db.setSetting(FLAG, `done ${new Date().toISOString()}`);
}

/**
 * Аренда № 198 (Harley-Davidson 9546, 04–07.12.2026) — от агента (решение владельца 21.12): агент сказал,
 * что клиент от него, владелец подтвердил. Агента находим по номеру в «Доступах» и номеру его источника
 * в «Маркетинге»; карточку — по номеру, госномеру и дню выдачи. Комиссия — по условиям его источника.
 */
export const RENT198 = { dealId: 315, num: 198, plate: '9546', day: '2026-12-04', agentId: 17, sourceId: 10 };
export async function markRent198Agent() {
  const FLAG = 'fix:rent198-agent';
  if (db.getSetting(FLAG)) return;
  const { dealById, findDeals, markDealAgent } = await import('./deals.js');
  const { agentsList } = await import('./agentMarks.js');
  const dayOf = (ms) => (Number.isFinite(ms) && ms > 0 ? new Date(ms + 7 * 3600e3).toISOString().slice(0, 10) : '');
  const fits = (x) => Boolean(x && x.kind === 'rent' && dayOf(Number(x.parts?.[0]?.start)) === RENT198.day
    && x.parts.some((p) => String(p.v?.plate || '').replace(/\D/g, '') === RENT198.plate));
  // Номер карточки — по порядку аренд, поэтому сверяем ещё госномер и день выдачи; не совпало — ищем по госномеру
  let c = dealById(RENT198.dealId);
  if (!fits(c)) {
    const hits = findDeals(RENT198.plate, { limit: 50 }).map((b) => dealById(b.id)).filter(fits);
    c = hits.length === 1 ? hits[0] : null;
  }
  const cardOk = fits(c);
  const agent = agentsList().find((a) => Number(a.id) === RENT198.agentId && Number(a.sourceId) === RENT198.sourceId);
  if (!cardOk || !agent) {
    console.log(`One-off: rent #${RENT198.num} agent not set (${!cardOk ? 'card does not match' : 'agent not found'})`);
  } else {
    const mark = markDealAgent(c, agent, { email: null, name: 'Разовая правка (решение владельца)' }, 'manual');
    console.log(`One-off: rent #${c.num} (${RENT198.plate}, ${RENT198.day}) marked as from agent source #${RENT198.sourceId} (request #${mark?.request_id ?? '—'})`);
  }
  db.setSetting(FLAG, `done ${new Date().toISOString()}`);
}

/**
 * Комиссия 10 % агенту аренды № 198 (решение владельца 21.12): у его источника в «Маркетинге» стояло
 * «без комиссии», у остальных агентов — 10 %. Меняем, только если это агент и комиссии ещё нет.
 */
export function agentCommission10(sourceId = RENT198.sourceId) {
  const FLAG = 'fix:agent-src10-commission';
  if (db.getSetting(FLAG)) return;
  const s = sourceById(sourceId);
  if (s && s.kind === 'agent' && !(s.costType === 'commission' && Number(s.costValue) > 0)) {
    saveSource({ ...s, costType: 'commission', costValue: 10 });
    console.log(`One-off: agent source #${sourceId} — commission 10 %`);
  } else console.log(`One-off: agent source #${sourceId} not changed (${s ? `${s.kind}, ${s.costType} ${s.costValue}` : 'not found'})`);
  db.setSetting(FLAG, `done ${new Date().toISOString()}`);
}

/**
 * Одна сделка агента — три заявки (решение владельца 21.12). Бронь Toyota CHR 5257 на 20.12–05.01 агент
 * источника #17 внёс в группу 11.12 (заявка #75), повторил отчёт 19.12 (портал завёл #112) и выдал машину 20.12
 * со своим номером в «Contact» (#116). Отметки повтора и выдачи переносим к #75, аренду (отчёт о выдаче)
 * привязываем к #75, #112 и #116 объединяем в #75. Только если всё ровно так.
 */
export const AGENT_DUP = {
  sourceId: 17, main: 75, dups: [112, 116], plate: '5257', from: '2026-12-20',
  refs: { 75: 'group:AC21CC0320DE9DD47C44F44DA732C2BA', 112: 'group:AC8469CE48A98A0E3A162E9B498CF344', 116: 'group:ACEBFE595FD1BFEBD10A7AF3622EFA5F' }
};
export async function mergeAgentDuplicates75(fix = AGENT_DUP) {
  const FLAG = 'fix:agent-dup-75';
  if (db.getSetting(FLAG)) return;
  const markOf = (ref) => db.raw.prepare('SELECT * FROM agent_marks WHERE ref = ?').get(ref) || null;
  const reqs = [fix.main, ...fix.dups].map((id) => db.getRequest(id));
  const marks = [fix.main, ...fix.dups].map((id) => [id, markOf(fix.refs[id])]);
  const fits = reqs.every((r) => r && r.channel === 'agent' && !r.merged_into && !r.archived_at && /c-?hr/i.test(String(r.model || '')) && r.date_from === fix.from)
    && marks.every(([id, m]) => m && m.state === 'set' && Number(m.request_id) === id && Number(m.source_id) === fix.sourceId
      && String(m.plates || '').split(',').includes(fix.plate) && m.date_from === fix.from);
  if (!fits) {
    console.log('One-off fix agent duplicates #75: data is not as expected — skipped');
    db.setSetting(FLAG, `skipped ${new Date().toISOString()}`);
    return;
  }
  db.setSetting(FLAG, `started ${new Date().toISOString()}`);
  const { linkRequest, unlinkRequest, linksByRequest } = await import('./requestLinks.js');
  const { infoOfReport } = await import('./agentMarks.js');
  // 1. Отметки повтора и выдачи — к первой заявке (её завела отметка брони; эти — не свои заявки)
  for (const id of fix.dups) {
    db.raw.prepare('UPDATE agent_marks SET request_id = ?, request_made = 0, updated_at = ? WHERE ref = ?').run(fix.main, new Date().toISOString(), fix.refs[id]);
  }
  // 2. Привязки дублей (бронь — тот же отчёт повтором) снимаем, иначе их не объединить
  const links = linksByRequest();
  for (const id of fix.dups) for (const l of links.get(id) || []) unlinkRequest(id, l.ref, FIXER);
  // 3. Аренда по этой брони (отчёт о выдаче) — к первой заявке
  const row = db.raw.prepare('SELECT id, ts, kind, author, author_name, text, data FROM wa_messages WHERE id = ?').get(fix.refs[fix.dups.at(-1)].slice(6));
  if (row?.kind === 'issue' && !(links.get(fix.main) || []).some((l) => l.ref === fix.refs[fix.dups.at(-1)])) {
    const info = infoOfReport(row);
    try {
      linkRequest(fix.main, { ref: info.ref, kind: 'rent', plate: info.plates[0] || fix.plate, model: info.model || '', from: info.from, to: info.to, name: '' }, 'fix', FIXER);
    } catch (err) {
      console.error('One-off fix agent duplicates #75: rent link failed:', err.message);
    }
  }
  // 4. Дубли — в первую заявку
  for (const id of fix.dups) {
    try {
      await mergeRequests(fix.main, id, FIXER);
    } catch (err) {
      console.error(`One-off fix agent duplicates #75: merge of #${id} failed:`, err.message);
    }
  }
  addNote(fix.main, 'bot', `🤝 Повторный отчёт о брони и выдача ${fix.plate} — та же сделка агента: заявки #${fix.dups.join(', #')} объединены сюда`);
  db.setSetting(FLAG, `done ${new Date().toISOString()}`);
  console.log(`One-off fix agent duplicates: #${fix.dups.join(', #')} → #${fix.main}`);
}

/**
 * Выплата агенту источника #17 (решение владельца 22.12): 2 856 ฿ записали 21.12 простой формой
 * «Записать выплату» в кабинете — обычной выплатой без сделки, хотя аренда Toyota C-HR 5257
 * (20.12–05.01) ещё идёт и комиссия не начислена. Кабинет показал «Долг 2 856». На самом деле это
 * аванс за эту аренду, наличными владельца из своих денег. Исправляем: выплата → аванс по этой
 * аренде (21.12), в «Финансы» — расход «Комиссия агентам» из средств владельца (касса не
 * уменьшается), агенту — поправка. Только если выплата ровно одна и аренда ровно та.
 */
export const AGENT_ADV = { sourceId: 17, amount: 2856, plate: '5257', from: '2026-12-20', paidOn: '2026-12-21' };
export async function fixAgentAdvance5257(fix = AGENT_ADV) {
  const FLAG = 'fix:agent17-advance-5257';
  if (db.getSetting(FLAG)) return;
  const { requestRentals } = await import('./crm.js');
  const { expectedOf } = await import('./agentMoney.js');
  const { whatOf } = await import('./agentPayouts.js');
  const { addExpense } = await import('./operations.js');
  const { agentText, notifyAgent } = await import('./agent.js');
  const { agentsOfSource, allStaff } = await import('./access.js');
  const s = sourceById(fix.sourceId);
  const payouts = s ? db.raw.prepare(`SELECT * FROM agent_payouts WHERE source_id = ? AND amount = ? AND advance = 0 AND advance_key IS NULL
    AND request_id IS NULL AND expense_id IS NULL`).all(s.id, fix.amount) : [];
  const items = s ? expectedOf(s, await requestRentals()).items
    .filter((x) => x.from === fix.from && (x.plates || []).some((p) => String(p).replace(/\D/g, '') === fix.plate)) : [];
  const deal = items.length === 1 && items[0].commission >= fix.amount ? items[0] : null;
  if (!s || s.kind !== 'agent' || payouts.length !== 1 || !deal) {
    console.log(`One-off fix agent advance ${fix.plate}: data is not as expected — skipped (${!s ? 'no source' : `payouts ${payouts.length}, deals ${items.length}`})`);
    db.setSetting(FLAG, `skipped ${new Date().toISOString()}`);
    return;
  }
  db.setSetting(FLAG, `started ${new Date().toISOString()}`);
  const p = payouts[0];
  const what = whatOf(deal);
  db.raw.prepare('UPDATE agent_payouts SET advance = 1, advance_key = ?, paid_on = ?, method = ?, note = ? WHERE id = ?')
    .run(deal.key, fix.paidOn, 'cash', `аванс: ${what} · наличными владельца`, p.id);
  const owner = allStaff().find((x) => x.roleId === 'owner' && x.active) || null;
  const agent = agentsOfSource(s.id).find((a) => a.email && a.workStatus !== 'fired') || null;
  try {
    const exp = await addExpense({
      amount: fix.amount, currency: 'THB', category: 'agents', method: 'cash', ownerMoney: true, date: fix.paidOn,
      vendor: agent?.name || s.name, note: `Agent commission (advance) — ${s.name} · ${what} · owner’s own cash`
    }, owner ? { email: owner.email, name: owner.name || owner.email } : { email: null, name: 'Владелец' }, null);
    if (exp?.id) db.raw.prepare('UPDATE agent_payouts SET expense_id = ? WHERE id = ?').run(exp.id, p.id);
  } catch (err) {
    console.error(`One-off fix agent advance ${fix.plate}: expense not recorded:`, err.message);
  }
  if (agent) {
    const amount = `${new Intl.NumberFormat('en-US').format(fix.amount)} ฿`;
    const date = `${fix.paidOn.slice(8, 10)}.${fix.paidOn.slice(5, 7)}`;
    await notifyAgent(agent, (lang) => ({ text: agentText(lang, 'fixAdvance', { amount, what, date }), subject: agentText(lang, 'subjectFix', { amount }) }))
      .catch((err) => console.error(`One-off fix agent advance ${fix.plate}: notice failed:`, err.message));
  }
  db.setSetting(FLAG, `done ${new Date().toISOString()}`);
  console.log(`One-off fix agent advance: payout #${p.id} (${fix.amount} THB) → advance for ${deal.key} (${what}), owner’s cash`);
}

/**
 * Метки «🤝 Агент» и «🏢 B2B» (решение владельца 22.12):
 *   - №109 — агент торгуется за Ford Everest на месяц: «🤝 Агент», номер запомнен (бот дальше сразу
 *     передаёт его менеджеру);
 *   - №126 — предложение о сотрудничестве от виллы: «🏢 B2B» и колонка «🏢 B2B» на доске.
 * №125 из кабинета агента — метка и так видна (канал «agent»). Только если заявки такие, как были
 */
export function markPartners434() {
  const FLAG = 'fix:partners-434';
  if (db.getSetting(FLAG)) return;
  const done = [];
  const r109 = db.getRequest(109);
  if (r109 && r109.channel === 'whatsapp' && !r109.sender && !r109.merged_into && String(r109.comment || '').includes('Agent wants Ford Everest')) {
    try {
      setRequestSender(r109, 'agent', FIXER);
      addNote(r109.id, 'sender', 'agent');
      done.push('#109 agent');
    } catch (err) {
      console.error('One-off: request #109 not marked as agent:', err.message);
    }
  }
  const r126 = db.getRequest(126);
  if (r126 && r126.channel === 'whatsapp' && !r126.sender && !r126.merged_into && String(r126.comment || '').includes('B2B partnership proposal')) {
    setRequestSender(r126, 'b2b', FIXER);
    db.raw.prepare('INSERT OR IGNORE INTO request_stages (request_id) VALUES (?)').run(r126.id);
    db.raw.prepare('UPDATE request_stages SET stage = ?, stage_at = ?, stage_by = ?, lost_reason = NULL, lost_note = NULL WHERE request_id = ?')
      .run('b2b', new Date().toISOString(), FIXER.name, r126.id);
    addNote(r126.id, 'sender', 'b2b');
    addNote(r126.id, 'stage', 'b2b');
    done.push('#126 b2b');
  }
  db.setSetting(FLAG, `${done.length ? 'done' : 'skipped'} ${new Date().toISOString()}: ${done.join(', ') || 'nothing'}`);
  console.log(`One-off: partner marks — ${done.join(', ') || 'nothing to mark'}`);
}

/**
 * Разово (решение владельца 22.12, пункт Б): заявки, которые завела или нашла отметка агента, — к брони или
 * аренде этой отметки. Раньше ссылки не было, и заявка стояла «В работе» с вопросом «Дата выдачи прошла,
 * брони нет» (№121: аренда 04.12–06.12 — станет «Завершена»; №125 — к своей брони). Дальше это делает сама
 * отметка (agentMarks.js → linkMarkRequest)
 */
export async function linkAgentMarks437() {
  const FLAG = 'fix:agent-mark-links-437';
  if (db.getSetting(FLAG)) return;
  const { linkMarkRequest } = await import('./agentMarks.js');
  const marks = db.raw.prepare("SELECT * FROM agent_marks WHERE state = 'set' AND request_id IS NOT NULL ORDER BY id").all();
  const done = [];
  for (const m of marks) {
    let r = db.getRequest(m.request_id);
    for (let i = 0; r?.merged_into && i < 5; i++) r = db.getRequest(r.merged_into);
    if (!r || r.channel === 'test') continue;
    if (linkMarkRequest({ ...m, request_id: r.id }, FIXER)) done.push(`#${r.id} ← ${m.ref}`);
  }
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${done.join(', ') || 'nothing'}`);
  console.log(`One-off: agent marks linked to requests — ${done.join(', ') || 'nothing to link'}`);
}

/**
 * Разово (решение владельца 22.12, #440): на «бронь — выдали?» уже ответили «отменили» (7323 и др.),
 * а бронь осталась и вопрос висит строкой ⚠. Теперь Аналитик отменяет или переносит такую бронь сам —
 * повторить для ответов последних 14 дней, только пока бронь ещё открыта
 */
export async function reapplyBookingAnswers440() {
  const FLAG = 'fix:booking-answers-440';
  if (db.getSetting(FLAG)) return;
  const { reapplyBookingAnswers } = await import('./analystQuestions.js');
  const done = await reapplyBookingAnswers();
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${done.join(', ') || 'nothing'}`);
  console.log(`One-off: booking answers re-applied — ${done.join(', ') || 'nothing'}`);
}

/**
 * Разово (решение владельца 22.12, #464): клиента брони 3961 (22.12 → 18.01, отчёт 17.12) перенесли на Haval 1891 —
 * 22.12 пришёл новый отчёт о брони с той же предоплатой (108 800 ₽), и клиента выдали на 1891. Бронь Б-0118 на 3961
 * закрыть с причиной «перенесена на 1891», без возврата и удержания денег, в группу не писать. Второй доход
 * 44 902 ฿ от 22.12 уходит сам: отчёт по 1891 — повтор предоплаты (finance.js → prepayRepeatOf). Только если бронь та самая
 */
const REPORT_3961 = 'AC59918DED2E9B16287667993819F055';
const REPORT_1891 = 'AC0E7E028F6D7FE341C661AA7074A8E6';
export async function fixBooking3961Moved() {
  const FLAG = 'fix:3961-moved-464';
  if (db.getSetting(FLAG)) return;
  const done = [];
  const key = (p) => String(p || '').replace(/\D/g, '');
  const { dealByNo, invalidateDeals } = await import('./deals.js');
  const { cancelBooking } = await import('./bookingCancel.js');
  const c = dealByNo('Б-0118');
  const last = c?.parts?.[c.parts.length - 1];
  const same = c && c.kind === 'booking' && key(last?.v?.plate) === '3961' && last?.src === 'group' && String(last?.ref) === REPORT_3961
    && String(c.from || '').startsWith('2026-12-22') && String(c.to || '').startsWith('2027-01-18');
  const cancelled = db.raw.prepare("SELECT id FROM booking_cancels WHERE ref_key LIKE 'group:' || ? || ':%'").get(REPORT_3961);
  if (cancelled) done.push(`booking already closed (#${cancelled.id})`);
  else if (!same) done.push('booking not found as expected — left');
  else if (!['planned', 'waiting', 'missed'].includes(c.state)) done.push(`booking left (${c.state})`);
  else {
    const r = await cancelBooking(c.id, 'other', 'Перенесена на #1891 (тот же клиент и та же предоплата)', FIXER, Date.now(), { quiet: true });
    done.push(`Б-0118 closed as moved to 1891 (#${r.cancelId})`);
  }
  invalidateStatuses();
  invalidateDeals();
  const { invalidateFleet } = await import('./fleet.js');
  invalidateFleet();
  const { resetProblemsCache } = await import('./dashboard.js');
  resetProblemsCache();
  const { prepayRepeatOf, resetPrepayRepeats } = await import('./finance.js');
  resetPrepayRepeats();
  done.push(prepayRepeatOf(REPORT_1891) === REPORT_3961 ? 'income of 22.12 (1891) counted once' : 'income of 22.12: repeat not found');
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${done.join(', ')}`);
  console.log(`One-off: 3961 → 1891 — ${done.join(', ')}`);
}

/**
 * Разово (решение владельца 24.12, #475): телефоны клиентов, которые стояли в отчётах под «Note!» и не читались
 * (вопрос 191, бронь #5813 и ещё десятки отчётов), — вписать. Только контакт: суммы не меняются. Поэтому не трогаем:
 *  • отчёты, где портал после этого убрал бы вторую предоплату из дохода (повтор брони на другой машине) — решает владелец;
 *  • номер агента в «Contact» — от него появилась бы отметка агента и комиссия.
 * Вопросы Аналитика, где контакт теперь есть, закрываются
 */
export async function restoreContacts475() {
  const FLAG = 'fix:contacts-475';
  if (db.getSetting(FLAG)) return;
  const { prepayRepeatPairs, resetPrepayRepeats } = await import('./finance.js');
  const { agentByPhone, agentsList } = await import('./agentMarks.js');
  const { closeFilledQuestions } = await import('./analystQuestions.js');
  const agents = agentsList();
  const pairKey = (p) => `${p.id}>${p.of}`;
  resetPrepayRepeats();
  const known = new Set(prepayRepeatPairs().map(pairKey));
  let agentCount = 0;
  const done = restoreContacts({ skip: (contact) => { const hit = Boolean(agentByPhone(contact, agents)); if (hit) agentCount++; return hit; } });
  const left = [];
  // Возвращать по одному отчёту может понадобиться несколько раз: пары пересчитываются после каждого прохода
  for (let i = 0; i < 5; i++) {
    resetPrepayRepeats();
    const fresh = prepayRepeatPairs().filter((p) => !known.has(pairKey(p)));
    const back = done.filter((d) => !left.includes(d.id) && fresh.some((p) => p.id === d.id || p.of === d.id));
    if (!back.length) break;
    for (const d of back) { setContactData(d.id, d.before); left.push(d.id); }
  }
  resetPrepayRepeats();
  invalidateStatuses();
  (await import('./deals.js')).invalidateDeals();
  (await import('./fleet.js')).invalidateFleet();
  const closed = closeFilledQuestions();
  (await import('./dashboard.js')).resetProblemsCache();
  const text = `${done.length - left.length} contacts restored; left because of money: ${left.length}${left.length ? ` (${left.join(', ')})` : ''}; agent phones left: ${agentCount}; questions closed: ${closed.join(', ') || 'none'}`;
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${text}`);
  console.log(`One-off: client contacts in old reports — ${text}`);
}

/**
 * Разово (решение владельца 24.12, #479): две машины в одном отчёте, вторая — под чертой, портал её не прочитал.
 *  • аренда № 177 (3114, с 02.12 на 2474): оплата 10 400 + 500 ฿ и залог 200 $ стояли под чертой — перечитать бронь
 *    и выдачу 26.11; в отчёте о замене дата «02.11» — опечатка, это 02.12;
 *  • 5813 (26.11): под чертой — будущая бронь 3652 за 12 000 ฿ «not received yet», её сумму портал взял вместо 9 000 ฿,
 *    а 3652 посчитал выданной. Бронь 3652 клиент отменил (отчёт о возврате 5813 от 15.12) — закрыть, в группу не писать;
 *  • вопросы бухгалтеру о деньгах этих аренд, ещё не заданные, — снять.
 * Остальные старые отчёты не перечитываем. Исправленное человеком не трогаем. Денег в кассу портал не добавляет
 */
const TWO_ORDERS = [
  { id: 'AC0EBC254EEE489F1D11B601DDC195BC', plates: ['3114', '2474'] },
  { id: 'AC7AF0AEAB36E6097193386A28CE952F', plates: ['3114', '2474'] },
  { id: 'AC6D101B098C34FE11FC5B5B07A0DCBE', plates: ['5813', '3652'] },
  { id: 'AC23B0FEA3A6A389B036350E5DEC8055', plates: ['5813', '3652'] }
];
const SWAP_3114 = 'AC492A50054D2A1310662A853E6A5E6F';
const RETURN_5813 = 'AC64B3C97D060E2AF5EF7DBF585A03E1';
export async function fixTwoOrders479() {
  const FLAG = 'fix:two-orders-479';
  if (db.getSetting(FLAG)) return;
  const done = [];
  const { dealsOfVehicle, dealById, invalidateDeals } = await import('./deals.js');
  const get = db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?');
  const cardsOf = (plate) => { const v = listVehicles().find((x) => digits(x.plate) === plate); return (v ? dealsOfVehicle(v.id)?.cards || [] : []).map((c) => dealById(c.id)).filter(Boolean); };
  const issues = TWO_ORDERS.filter((x) => get.get(x.id)?.kind === 'issue').map((x) => x.id);
  // Аренды этих отчётов — до правки: у 3652 ошибочная аренда исчезнет
  const rentals = new Set(['3114', '3652'].flatMap(cardsOf).filter((c) => c.kind === 'rent' && c.parts.some((p) => p.src === 'group' && issues.includes(String(p.ref)))).map((c) => c.id));

  for (const x of TWO_ORDERS) {
    const row = get.get(x.id);
    const parsed = row && !row.edited_by && row.status !== 'ignored' ? parseMessage(row.text, new Date(row.ts)) : null;
    const same = parsed && parsed.kind === row.kind && parsed.fields.blocks?.length === 1
      && x.plates.every((p, i) => parsed.plates[i]?.plate === p) && parsed.fields.blocks[0].plate === x.plates[1];
    if (!same) { done.push(`${x.id.slice(0, 8)} left`); continue; }
    const data = JSON.parse(row.data || '{}');
    // Дописанное раньше (контакт, пробег с фото) остаётся; заметки и «кому поручено» — по новому разбору
    const { notes, assignees, months, ...kept } = data.fields || {};
    setRecord(row.id, { kind: parsed.kind, status: parsed.status, data: { ...data, plates: parsed.plates, fields: { ...kept, ...parsed.fields } } });
    done.push(`${x.id.slice(0, 8)} re-read`);
  }
  const swap = get.get(SWAP_3114);
  const sd = swap ? JSON.parse(swap.data || '{}') : null;
  if (sd?.fields?.from === '2026-11-02' && sd.fields.to === '2026-12-11') {
    setRecord(swap.id, { kind: swap.kind, status: swap.status, data: { ...sd, fields: { ...sd.fields, from: '2026-12-02' } }, editedBy: FIXER.name, editedAt: new Date().toISOString() });
    done.push('swap date 02.11 → 02.12');
  } else done.push('swap date left');
  invalidateStatuses();
  invalidateDeals();

  const book = cardsOf('3652').find((c) => c.kind === 'booking' && c.from === '2026-12-15' && c.to === '2027-01-14' && c.parts.every((p) => p.src === 'group'));
  const refused = /cancell?ed the booking/i.test(get.get(RETURN_5813)?.text || '');
  if (book && refused && ['planned', 'waiting', 'missed'].includes(book.state)) {
    const { cancelBooking } = await import('./bookingCancel.js');
    const r = await cancelBooking(book.id, 'refused', 'Клиент отменил — отчёт о возврате 5813 от 15.12', FIXER, Date.now(), { quiet: true });
    done.push(`booking of 3652 closed (#${r.cancelId})`);
  } else done.push(`booking of 3652 left (${book ? book.state : 'not found'})`);

  const at = new Date().toISOString();
  for (const id of rentals) {
    for (const h of db.raw.prepare("SELECT id FROM analyst_hypotheses WHERE rule = 'money_check' AND state = 'open' AND target = ?").all(`rent:d${id}`)) {
      db.raw.prepare("UPDATE analyst_hypotheses SET state = 'gone', decided_at = ? WHERE id = ?").run(at, h.id);
      // Уже заданный вопрос не трогаем: на него могут ответить
      const n = db.raw.prepare("UPDATE analyst_questions SET state = 'gone' WHERE deal = ? AND state = 'queued'").run(`hyp:${h.id}`).changes;
      done.push(`money question of rental ${id} dropped (${n})`);
    }
  }
  (await import('./fleet.js')).invalidateFleet();
  (await import('./rentRecon.js')).invalidateRentRecon();
  (await import('./finance.js')).resetPrepayRepeats();
  (await import('./dashboard.js')).resetProblemsCache();
  db.setSetting(FLAG, `done ${at}: ${done.join(', ')}`);
  console.log(`One-off: two orders in one report — ${done.join(', ')}`);
}

/**
 * Разово (решение владельца 24.12, #483): ещё три старых отчёта с двумя заказами, деньги второго портал не прочитал.
 *  • 31.08: 7086 и под чертой 6907 — выручка 5 500 ฿ второго заказа. «and change 5813» — на 5813 клиент пересел 01.09,
 *    а 31.08 она была у другого клиента (своя аренда), поэтому 5813 здесь только упоминание;
 *  • 29.11: 9370 → 3954, под чертой — продление 9370, получено 5 000 ฿ (у бухгалтера есть);
 *  • 08.12: бронь 3954 и 5611 — у каждой своя сумма и своя предоплата 10 000 ฿.
 * Меняются только деньги отчётов (у 31.08 — ещё машины и даты второго заказа). Исправленное человеком не трогаем, касса та же
 */
const OLD_TWO_ORDERS = [
  { id: 'x:dde255a6eb2b7cba80fc704f', kind: 'issue', second: '5813', real: '6907' },
  { id: 'ACFDAA593E7260C557EA4CF0CC021B38', kind: 'changed', second: '9370' },
  { id: 'AC460D8F277B852D2C34108BC51312F2', kind: 'booking', second: '5611' }
];
export async function fixOldTwoOrders483() {
  const FLAG = 'fix:old-two-orders-483';
  if (db.getSetting(FLAG)) return;
  const get = db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?');
  const done = [];
  for (const x of OLD_TWO_ORDERS) {
    const row = get.get(x.id);
    const parsed = row && !row.edited_by && row.status !== 'ignored' && row.kind === x.kind ? parseMessage(row.text, new Date(row.ts)) : null;
    const block = parsed?.kind === x.kind ? parsed.fields.blocks?.find((b) => b.plate === x.second) : null;
    if (!block || !parsed.fields.money?.some((m) => m.plate === x.second)) { done.push(`${x.id.slice(0, 8)} left`); continue; }
    const data = JSON.parse(row.data || '{}');
    const fields = { ...data.fields, money: parsed.fields.money };
    let { plates } = data;
    if (x.real) {
      fields.money = fields.money.map((m) => (m.plate === x.second ? { ...m, plate: x.real } : m));
      fields.blocks = [{ ...block, plate: x.real }];
      delete fields.notes;
      plates = parsed.plates.map((p) => (p.plate === x.second ? { ...p, role: 'mention' } : p));
    }
    setRecord(row.id, { kind: row.kind, status: row.status, data: { ...data, plates, fields } });
    done.push(`${x.id.slice(0, 8)} re-read`);
  }
  invalidateStatuses();
  (await import('./deals.js')).invalidateDeals();
  (await import('./fleet.js')).invalidateFleet();
  (await import('./rentRecon.js')).invalidateRentRecon();
  (await import('./finance.js')).resetPrepayRepeats();
  (await import('./dashboard.js')).resetProblemsCache();
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${done.join(', ')}`);
  console.log(`One-off: old reports with two orders — ${done.join(', ')}`);
}

/**
 * Разово (решение владельца 24.12, #484): денежных заявок больше нет. Пять открытых «💰 Деньги по аренде …», которые
 * Аналитик поставил бухгалтеру, — в архив, без сообщений. Заявки на выплату агентам и все остальные не трогаем
 */
export async function archiveMoneyRequests484() {
  const FLAG = 'fix:money-requests-484';
  if (db.getSetting(FLAG)) return;
  const at = new Date().toISOString();
  const rows = db.raw.prepare("SELECT id FROM internal_requests WHERE archived_at IS NULL AND stage IN ('new', 'work') AND title LIKE '💰 Деньги по аренде%'").all();
  for (const { id } of rows) {
    db.raw.prepare('UPDATE internal_requests SET archived_at = ?, updated_at = ? WHERE id = ?').run(at, at, id);
    db.raw.prepare("INSERT INTO internal_notes (task_id, at, by_email, by_name, kind, text) VALUES (?, ?, ?, ?, 'archive', ?)")
      .run(id, at, null, FIXER.name, 'Денежные вопросы — только в финансовой группе (решение владельца 24.12)');
  }
  db.setSetting(FLAG, `done ${at}: ${rows.map((r) => `T-${r.id}`).join(', ') || 'none'}`);
  console.log(`One-off: money requests archived — ${rows.map((r) => `T-${r.id}`).join(', ') || 'none'}`);
}

/* ------------------------------------------------------------ 24.12: бронь …2344, обмен 181 ↔ 5951, перечитать отчёты */

/** Сбросить всё, что посчитано по прежним записям */
async function resetAll() {
  invalidateStatuses();
  (await import('./deals.js')).invalidateDeals();
  (await import('./fleet.js')).invalidateFleet();
  (await import('./rentRecon.js')).invalidateRentRecon();
  (await import('./finance.js')).resetPrepayRepeats();
  (await import('./dashboard.js')).resetProblemsCache();
}

const REREAD_DAYS = 60;
const goodDay = (v) => /^20\d{2}-\d{2}-\d{2}$/.test(String(v || ''));

/**
 * Разово (решение владельца 24.12, #488): перечитать отчёты группы за 60 дней новым разбором («3.01.217» — это 3 января
 * 2027). Меняются только даты и контакт — и только там, где вид отчёта, машины и суммы прочитаны так же, как раньше:
 * остальное пусть решает ИИ. Исправленное человеком не трогаем; у записи, которую дополнял Аналитик, — только дата,
 * записанная с ошибкой. Возвращает [{ id, plate, from, to }]
 */
export function rereadReportDates(now = Date.now(), days = REREAD_DAYS) {
  const rows = db.raw.prepare(`SELECT id, ts, text, kind, status, data, edited_by, edited_at FROM wa_messages
    WHERE ts >= ? AND kind IN ('booking', 'issue', 'extension', 'return', 'changed') AND status != 'ignored' AND repeat_of IS NULL
      AND instr(COALESCE(text, ''), '[portal ') = 0 AND (edited_by IS NULL OR edited_by = 'ai:analyst') ORDER BY ts`)
    .all(new Date(now - days * 86400000).toISOString());
  const same = (a, b) => JSON.stringify(a || []) === JSON.stringify(b || []);
  const plain = (list) => (list || []).map((p) => `${p.plate}:${p.role}`);
  const out = [];
  for (const row of rows) {
    const data = JSON.parse(row.data || '{}');
    const f = { ...(data.fields || {}) };
    const p = parseMessage([row.text, data.analystAdd].filter(Boolean).join('\n'), new Date(row.ts));
    const n = p.fields || {};
    if (p.kind !== row.kind || (f.blocks || []).length || (n.blocks || []).length) continue;
    const trusted = !row.edited_by && same(plain(p.plates), plain(data.plates)) && same(n.money, f.money);
    const change = {};
    for (const k of ['from', 'to']) if (goodDay(n[k]) && n[k] !== f[k] && (trusted || (f[k] && !goodDay(f[k])))) change[k] = n[k];
    if (trusted && n.contact && n.contact !== f.contact && String(n.contact).replace(/\D/g, '').length > String(f.contact || '').replace(/\D/g, '').length) change.contact = n.contact;
    if (!Object.keys(change).length) continue;
    const next = { ...f, ...change };
    if (next.from && next.to && next.to < next.from) continue;
    setRecord(row.id, { kind: row.kind, status: row.status, data: { ...data, fields: next }, editedBy: row.edited_by, editedAt: row.edited_at });
    out.push({ id: row.id, plate: data.plates?.[0]?.plate || null, from: next.from || null, to: next.to || null });
  }
  return out;
}

/** Что исправляем разово 24.12: номера записей (без имён и телефонов клиентов) */
export const SWAP_24 = {
  fix: { ref: 'group:AC3A9EFF7ADD133D7FB172508F38898D', from: '2026-12-21', to: '2027-01-15' },
  actions: [{ id: 131, key: 'status:6391:group:3A3D99ABA60A431EAF7B|Free:free' }, { id: 27, key: 'pay:gACE20A22CD7C6E03E78F43156E285A71' }],
  hyps: [[219, 'bmoved:181:portal:65'], [224, 'bkdates:5951|portal:62|'], [226, 'bover:5951:group:ACA6795E721094863C56D66703F80FD2|portal:62'],
    [229, 'bkdates:6391|group:3A3D99ABA60A431EAF7B|']],
  question: { id: 344, key: 'msg:AC24491BE964AE47C1B0CBBA3A0F1765' },
  budget: 20
};

/**
 * Разово (решение владельца 24.12, #485 и #486):
 *  — бронь на 5951, которую закрыла выдача другому клиенту: в карточке ей 18.12 записали даты той аренды (21.12–15.01) —
 *    убрать, даты снова из отчёта (30.12–08.01); дальше Аналитик сам спросит в группе, какой байк дать клиенту;
 *  — отчёты за 60 дней — перечитать (rereadReportDates): 6391 и 181 с датой «3.01.217»;
 *  — ответы и вопросы Аналитика, построенные на этих ошибках, — снять: обмен 181 ↔ 5951 он внесёт сам (booking_swap);
 *  — 14 196 ฿ за чужую бронь — отвязать от аренды 3961;
 *  — лимит ИИ Аналитика 10 → 20 $: теперь он читает каждый отчёт сразу
 */
export async function fixSwap486(fix = SWAP_24) {
  const FLAG = 'fix:swap-5951-181';
  if (db.getSetting(FLAG)) return;
  db.setSetting(FLAG, `started ${new Date().toISOString()}`);
  const done = [];
  const cur = db.raw.prepare('SELECT date_from, date_to, client_name, client_phone FROM status_fixes WHERE ref = ?').get(fix.fix.ref);
  if (cur && cur.date_from === fix.fix.from && cur.date_to === fix.fix.to && !cur.client_name && !cur.client_phone) {
    clearStatusFix(fix.fix.ref);
    done.push('booking dates from the report');
  }
  const { undoAction } = await import('./analyst.js');
  for (const a of fix.actions) {
    const row = db.raw.prepare('SELECT id, key, state FROM analyst_actions WHERE id = ?').get(a.id);
    if (row?.key !== a.key || row.state !== 'applied') continue;
    try { await undoAction(a.id, FIXER); done.push(`action ${a.id} undone`); } catch (err) { done.push(`action ${a.id}: ${err.code || err.message}`); }
  }
  const at = new Date().toISOString();
  const closeAsk = db.raw.prepare("UPDATE analyst_questions SET state = 'gone' WHERE deal = ? AND state = 'queued'");
  for (const [id, key] of fix.hyps) {
    const row = db.raw.prepare("SELECT id, key FROM analyst_hypotheses WHERE id = ? AND state = 'open'").get(id);
    if (!row || !row.key.startsWith(key)) continue;
    db.raw.prepare("UPDATE analyst_hypotheses SET state = 'gone', decided_at = ? WHERE id = ?").run(at, id);
    closeAsk.run(`hyp:${id}`);
    done.push(`question ${id} closed`);
  }
  // Сотрудник на этот вопрос уже ответил — «Plate number»: поправка была к номеру, она внесена
  const asked = db.raw.prepare("UPDATE analyst_questions SET state = 'gone' WHERE id = ? AND key = ? AND state = 'asked'").run(fix.question.id, fix.question.key);
  if (asked.changes) done.push(`group question ${fix.question.id} closed`);
  const budget = Number(db.getSetting('ai.bot.analyst.budget_usd'));
  if (budget > 0 && budget < fix.budget) {
    db.setSetting('ai.bot.analyst.budget_usd', String(fix.budget));
    done.push(`AI budget ${budget} → ${fix.budget} $`);
  }
  await resetAll();
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${done.join(', ') || 'nothing to fix'}`);
  console.log(`One-off: bookings of 5951 and 181 — ${done.join(', ') || 'nothing to fix'}`);
}

/**
 * Разово (решение владельца 24.12, #488): даты отчётов за 60 дней — по новому разбору, а сами отчёты ИИ прочитает ещё раз,
 * теперь вместе с бронями машины и прошлыми сообщениями автора (по 100 за проверку, 4 раза в день). Прежние вопросы «как
 * верно записать отчёт» снимаем: новое чтение либо исправит запись само, либо спросит автора в группе. Вопросы, которые
 * уже отправлены, и записи, исправленные человеком или Аналитиком, не трогаем
 */
export async function rereadReports488(now = Date.now()) {
  const FLAG = 'fix:reread-reports-488';
  if (db.getSetting(FLAG)) return;
  db.setSetting(FLAG, `started ${new Date().toISOString()}`);
  const dates = rereadReportDates(now);
  const at = new Date().toISOString();
  const from = new Date(now - REREAD_DAYS * 86400000).toISOString();
  const open = db.raw.prepare(`SELECT id, key FROM analyst_hypotheses WHERE state = 'open' AND rule = 'obs_fix'
    AND NOT EXISTS (SELECT 1 FROM analyst_questions x WHERE x.deal = 'hyp:' || analyst_hypotheses.id AND x.state = 'asked')`).all();
  for (const h of open) {
    // Ключ освобождаем: иначе новое чтение того же отчёта сочли бы повтором
    db.raw.prepare("UPDATE analyst_hypotheses SET state = 'gone', decided_at = ?, key = ? WHERE id = ?").run(at, `${h.key}:old${h.id}`, h.id);
    db.raw.prepare("UPDATE analyst_questions SET state = 'gone' WHERE deal = ? AND state = 'queued'").run(`hyp:${h.id}`);
  }
  const reread = db.raw.prepare(`DELETE FROM analyst_obs_checks WHERE verdict != 'kept' AND message_id IN (SELECT m.id FROM wa_messages m
    WHERE m.source = 'live' AND m.ts >= ? AND m.edited_by IS NULL AND m.repeat_of IS NULL AND m.status != 'ignored'
      AND m.kind IN ('booking', 'issue', 'extension', 'return', 'changed', 'payment'))
    AND message_id NOT IN (SELECT substr(target, 5) FROM analyst_hypotheses WHERE state = 'open' AND kind = 'obs' AND target LIKE 'msg:%')`).run(from).changes;
  await resetAll();
  const list = dates.map((x) => `#${x.plate || '?'} ${x.from || '?'}…${x.to || '?'}`).join(', ');
  db.setSetting(FLAG, `done ${new Date().toISOString()}: dates ${dates.length} (${list}), questions ${open.length}, to read ${reread}`);
  console.log(`One-off: reports re-read — dates ${dates.length} (${list}), old questions closed ${open.length}, for the AI ${reread}`);
}

/** Разово (24.12): вопросы Аналитика в группе, которые журнал записал как брони машины «1234» */
export async function forgetBotQuestions489() {
  const FLAG = 'fix:bot-questions-489';
  if (db.getSetting(FLAG)) return;
  const n = forgetBotQuestions();
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${n}`);
  if (n) await resetAll();
  console.log(`One-off: Analyst's own questions removed from the journal of reports — ${n}`);
}

/**
 * Разово (решение владельца 24.12, #494): открытые вопросы «как верно записать отчёт», на которые отвечает сам текст
 * («Delivery: 900 thb», «To: … 6907»), Аналитик закрывает сам — исправляет запись, с «Отменить». Уже отправленные
 * в группу не трогаем. Остальным вопросам в очереди — понятные слова вместо «cascoUntil», «r_none», «from expense:60»
 */
export async function provenReports494(now = Date.now()) {
  const FLAG = 'fix:proven-reports-494';
  if (db.getSetting(FLAG)) return;
  db.setSetting(FLAG, `started ${new Date().toISOString()}`);
  const { provenFix, markFixed } = await import('./analystObserver.js');
  const { proposeNow } = await import('./analyst.js');
  const { refreshQueued } = await import('./analystQuestions.js');
  const setHyp = db.raw.prepare('UPDATE analyst_hypotheses SET state = ?, decided_at = ?, key = ? WHERE id = ?');
  const open = db.raw.prepare(`SELECT id, key, data FROM analyst_hypotheses WHERE state = 'open' AND rule = 'obs_fix'
    AND NOT EXISTS (SELECT 1 FROM analyst_questions x WHERE x.deal = 'hyp:' || analyst_hypotheses.id AND x.state = 'asked')`).all();
  const done = [];
  for (const h of open) {
    const p = await provenFix(JSON.parse(h.data || '{}'), now);
    if (!p) continue;
    // Ключ освобождаем: иначе исправление сочли бы повтором вопроса
    setHyp.run('gone', new Date().toISOString(), `${h.key}:old${h.id}`, h.id);
    const r = await proposeNow({ ...p, key: h.key });
    if (r !== 'applied') { setHyp.run('open', null, h.key, h.id); continue; }
    db.raw.prepare("UPDATE analyst_questions SET state = 'gone' WHERE deal = ? AND state = 'queued'").run(`hyp:${h.id}`);
    markFixed(p.data.messageId);
    done.push(`#${p.data.plate || '?'} ${p.data.diff.join('+')}`);
  }
  await resetAll();
  const texts = await refreshQueued(now);
  db.setSetting(FLAG, `done ${new Date().toISOString()}: fixed ${done.length} (${done.join(', ')}), questions reworded ${texts}`);
  console.log(`One-off: reports proven by their text — fixed ${done.length} of ${open.length} (${done.join(', ')}), questions reworded ${texts}`);
}

/**
 * 1367 (решение владельца 24.12): «Deposit: 300 euro Delivery + pick up: 27 euro» — доставку записали
 * как 27 бат, верно 27 евро. Правим деньги трёх отчётов (бронь дважды и выдача): залог — 300 евро,
 * доставка — 27 евро, как в тексте. Остальное не меняется.
 */
export async function delivery1367Euro499() {
  const FLAG = 'fix:delivery-1367-499';
  if (db.getSetting(FLAG)) return;
  const IDS = ['ACF16B3D7E964F6CC069407A29740FF7', 'AC03146BCD9CD0D266D3AE19FCC35A51', 'AC12B4495B188B338BED1AE1E3F8B40E'];
  const get = db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?');
  const done = [];
  for (const id of IDS) {
    const row = get.get(id);
    if (!row || !/Deposit: 300 euro\s+Delivery \+ pick up: 27 euro/i.test(row.text || '')) continue;
    const data = JSON.parse(row.data || '{}');
    const money = data.fields?.money || [];
    const wrong = money.find((m) => m.key === 'delivery' && m.amounts?.length === 1 && m.amounts[0].amount === 27 && m.amounts[0].currency === 'THB');
    if (!wrong) continue;
    data.fields.money = money.map((m) => {
      if (m === wrong) return { key: 'delivery', label: 'delivery + pick up', amounts: [{ amount: 27, currency: 'EUR' }], text: 'Delivery + pick up: 27 euro' };
      if (m.key === 'deposit' && m.amounts?.length === 2) return { ...m, amounts: m.amounts.filter((a) => a.amount === 300), text: 'Deposit: 300 euro' };
      return m;
    });
    setRecord(id, { kind: row.kind, status: row.status, data, editedBy: row.edited_by, editedAt: row.edited_at });
    done.push(row.kind);
  }
  await resetAll();
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${done.join(', ') || 'nothing'}`);
  console.log(`One-off: delivery of #1367 is 27 EUR — fixed ${done.length} report(s)`);
}

/**
 * Заявка #107 (MG HS на 19.12–16.01) закрыта как «Не пришёл», а клиент по отчётам группы с 19.12 арендует Haval Jolion
 * 3961 на те же даты: бронь и аренду этой машины Аналитик записал на вторую его заявку, #108 (Forza). Решение владельца
 * 25.12: Haval Jolion — на #107, отказ снять; на #108 остаётся Forza 7400. В группы и клиенту — ничего
 */
export async function rental3961ToRequest107() {
  const FLAG = 'fix:req107-jolion-509';
  if (db.getSetting(FLAG)) return;
  const FROM = 108;
  const TO = 107;
  const REFS = ['group:ACA9DF70D4EE0BD57D376AD0133EA18E', 'group:AC1919A1517C1AD366F6FE15209BFD67'];
  const { linkRequest, unlinkRequest } = await import('./requestLinks.js');
  const link = db.raw.prepare("SELECT * FROM request_links WHERE request_id = ? AND ref = ? AND state = 'linked'");
  const stage = db.raw.prepare('SELECT * FROM request_stages WHERE request_id = ?').get(TO);
  const main = db.getRequest(TO);
  const links = REFS.map((ref) => link.get(FROM, ref));
  const asSeen = main?.model === 'MG HS' && !main.merged_into && stage?.stage === 'lost' && stage.lost_reason === 'no_show'
    && links.every((l) => l?.date_from === '2026-12-19') && links[1].plate === '3961';
  if (!asSeen) {
    db.setSetting(FLAG, `skipped ${new Date().toISOString()}: data differs`);
    console.log('One-off: rental of #3961 → request #107 — skipped, data differs');
    return;
  }
  // Всё или ничего: сбой посередине не оставит аренду без заявки — правка повторится при запуске
  db.raw.exec('BEGIN');
  try {
    for (const l of links) {
      unlinkRequest(FROM, l.ref, FIXER);
      linkRequest(TO, { ref: l.ref, kind: l.kind, plate: l.plate || '3961', model: l.model || 'Haval Jolion', from: l.date_from, to: l.date_to, name: l.client || '' }, 'fix', FIXER);
    }
    const now = new Date().toISOString();
    db.raw.prepare('UPDATE request_stages SET stage = NULL, stage_at = ?, stage_by = ?, lost_reason = NULL, lost_note = NULL WHERE request_id = ?').run(now, FIXER.name, TO);
    addNote(TO, 'stage', 'work');
    db.setSetting(FLAG, `done ${now}: ${REFS.length} links #${FROM} → #${TO}`);
    db.raw.exec('COMMIT');
  } catch (err) {
    db.raw.exec('ROLLBACK');
    throw err;
  }
  console.log('One-off: rental of #3961 moved from request #108 to #107, no-show removed');
}

/**
 * Разово (решение владельца 25.12, #514): открытые вопросы «как верно записать отчёт» — заново по новым правилам.
 * Возврат Honda 715 (вопрос 411) записан верно — вопрос снять; бронь Kawasaki 6907 (вопрос 427): дата возврата и
 * аренда следуют из отчёта — записать самому, с «Отменить». Так же и вопросы, которые ещё ждут очереди: спрашивать
 * не о чем — снять, ответ есть в тексте — записать, остальным — простые слова. Другие уже заданные вопросы не
 * трогаем. В группу — ничего
 */
export async function reportQuestions514(now = Date.now()) {
  const FLAG = 'fix:report-questions-514';
  if (db.getSetting(FLAG)) return;
  db.setSetting(FLAG, `started ${new Date().toISOString()}`);
  const ASKED = { 411: 'AC7AFCA6BAD85F84A51B109566AAE627', 427: '3AD80A5CD1E43B6E8137' };
  const { askedAgain, markFixed, markRight } = await import('./analystObserver.js');
  const { proposeNow } = await import('./analyst.js');
  const { refreshQueued } = await import('./analystQuestions.js');
  const setHyp = db.raw.prepare('UPDATE analyst_hypotheses SET state = ?, decided_at = ?, key = ? WHERE id = ?');
  const close = db.raw.prepare("UPDATE analyst_questions SET state = 'gone' WHERE deal = ? AND state IN ('queued', 'asked')");
  const asked = db.raw.prepare("SELECT id, msg_id FROM analyst_questions WHERE deal = ? AND state = 'asked'");
  const list = { none: [], fixed: [], left: 0 };
  for (const h of db.raw.prepare("SELECT id, key, data FROM analyst_hypotheses WHERE state = 'open' AND rule = 'obs_fix'").all()) {
    if (asked.all(`hyp:${h.id}`).some((x) => ASKED[x.id] !== x.msg_id)) continue;
    const d = JSON.parse(h.data || '{}');
    const p = await askedAgain(d, now);
    if (!p) continue;
    const name = `#${d.plate || '?'} ${(d.diff || []).join('+')}`;
    const at = new Date().toISOString();
    if (p.none) {
      setHyp.run('gone', at, h.key, h.id);
      close.run(`hyp:${h.id}`);
      markRight(d.messageId);
      list.none.push(name);
    } else if (p.rule === 'obs_text') {
      // Ключ освобождаем: иначе исправление сочли бы повтором вопроса
      setHyp.run('gone', at, `${h.key}:old${h.id}`, h.id);
      if (await proposeNow({ ...p, key: h.key }) !== 'applied') { setHyp.run('open', null, h.key, h.id); continue; }
      close.run(`hyp:${h.id}`);
      markFixed(d.messageId);
      list.fixed.push(name);
    } else {
      if (!asked.get(`hyp:${h.id}`)) db.raw.prepare('UPDATE analyst_hypotheses SET data = ? WHERE id = ?').run(JSON.stringify({ ...d, ...p.data }), h.id);
      list.left += 1;
    }
  }
  await resetAll();
  const texts = await refreshQueued(now);
  const text = `nothing to ask ${list.none.length} (${list.none.join(', ')}), written from the text ${list.fixed.length} (${list.fixed.join(', ')}), left ${list.left}, reworded ${texts}`;
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${text}`);
  console.log(`One-off: report questions by the new rules — ${text}`);
}

/** Разово (решение владельца 25.12, #515): общий лимит ИИ — 100 $ в месяц. Дальше админ меняет его в «Настройках» сам */
export function aiLimit100() {
  const FLAG = 'fix:ai-limit-100-515';
  if (db.getSetting(FLAG)) return;
  const was = db.getSetting('ai_limit_usd');
  db.setSetting('ai_limit_usd', '100');
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${was ?? 'default'} → 100`);
  console.log(`One-off: AI limit per month ${was ?? 'default'} → 100 USD`);
}

/**
 * Разово (решение владельца 25.12, #519): отчёт о брони Forza 300 от 19.12 записали на #1788 — номер стоял в записке
 * курьеру («…and then you can pick up the Hypermotard #1788»), а не в брони. Перечитать: брони на 1788 больше нет.
 * Настоящую бронь 1788 и остальные отчёты не трогаем; деньги отчёта — как были
 */
export async function booking1788Note519() {
  const FLAG = 'fix:booking-1788-note-519';
  if (db.getSetting(FLAG)) return;
  const row = db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get('ACF2DD1032A9830BBBF81179D79B8A3B');
  const parsed = row && !row.edited_by && row.kind === 'booking' ? parseMessage(row.text, new Date(row.ts)) : null;
  let note = 'left';
  if (parsed && !parsed.plates.length) {
    const data = JSON.parse(row.data || '{}');
    setRecord(row.id, { kind: row.kind, status: row.status, data: { ...data, plates: [], fields: { ...data.fields, notes: parsed.fields.notes } }, editedBy: 'ai:analyst', editedAt: new Date().toISOString() });
    invalidateStatuses();
    (await import('./deals.js')).invalidateDeals();
    (await import('./fleet.js')).invalidateFleet();
    (await import('./dashboard.js')).resetProblemsCache();
    note = 're-read, not for 1788';
  }
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${note}`);
  console.log(`One-off: booking report of 19.12 — ${note}`);
}

/**
 * Разово (решение владельца 25.12, #525): аренда MG ZS 744 с 08.11 по 21.11 — бронь и оплата есть, отчёта о выдаче нет,
 * а задание курьеру «To pick up the car» 21.11 портал принял за начало аренды. Правим эту аренду: 08–21.11, забрали 21.11
 * в 18:30. Деньги не трогаем. Если даты уже исправили в карточке — ничего не меняем
 */
export async function rent744November525() {
  const FLAG = 'fix:rent-744-november-525';
  if (db.getSetting(FLAG)) return;
  const id = 'x:94d6eb2faccf69188a5032b1';
  const ref = `group:${id}`;
  const row = db.raw.prepare("SELECT id FROM wa_messages WHERE id = ? AND kind = 'pickup_task' AND status = 'ok'").get(id);
  let note = 'left';
  if (row && !db.raw.prepare('SELECT 1 FROM status_fixes WHERE ref = ?').get(ref)) {
    setStatusFix(ref, { from: '2026-11-08', to: '2026-11-21' }, FIXER);
    closeHiddenRent({ plate: '744' }, FIXER, Date.parse('2026-11-21T18:30:00+07:00'), 'Аренда 08–21.11 по брони и оплате, машину забрали 21.11 в 18:30 (исправление)');
    (await import('./deals.js')).invalidateDeals();
    (await import('./fleet.js')).invalidateFleet();
    (await import('./dashboard.js')).resetProblemsCache();
    note = '08–21.11, returned 21.11';
  }
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${note}`);
  console.log(`One-off: rent of 744 in November — ${note}`);
}

/**
 * Разово (решение владельца 25.12, #527): у Veloz 276 две аренды шли в карточке одной, 08.10–12.11. Первую машину
 * забрали 11.10 в 17:30 (отчёта о возврате нет — только задание курьеру), вторая — по брони 09–12.11, её клиент и вернул
 * машину 12.11. Закрываем первую 11.10, вторую открываем 09.11 в 11:00 (время брони): бронь 09–12.11 становится выданной,
 * закрытие Аналитика «не выдана» отменяется, возврат 12.11 закрывает вторую аренду. Деньги не трогаем.
 * Если аренды уже разделили в карточке — ничего не меняем
 */
export async function splitRent276On527() {
  const FLAG = 'fix:split-rent-276-527';
  if (db.getSetting(FLAG)) return;
  const [issue, booking, back] = ['x:a16abb01aea7cbbac5b7346f', 'x:ca56221be16590707e996935', 'x:aa81ac5544d0cb1ab18a158e'];
  const ok = db.raw.prepare("SELECT 1 FROM wa_messages WHERE id = ? AND kind = ? AND status = 'ok'");
  const joined = [...statusHistories().values()].flatMap((h) => h.rents)
    .find((r) => r.src === 'group' && r.ref === issue && r.closedBy?.src === 'group' && r.closedBy.ref === back);
  let note = 'left';
  if (joined && ok.get(booking, 'booking')) {
    const a = db.raw.prepare("SELECT id FROM analyst_actions WHERE kind = 'bookans' AND state = 'applied' AND key = ?").get(`stale:276:2026-11-09:group:${booking}`);
    if (a) await (await import('./analyst.js')).undoAction(a.id, FIXER);
    const text = db.raw.prepare('SELECT text FROM wa_messages WHERE id = ?').get(booking).text;
    const phone = /\+\d[\d ()-]{8,}\d/.exec(text)?.[0] || null;
    closeHiddenRent({ plate: '276' }, FIXER, Date.parse('2026-10-11T17:30:00+07:00'), 'Аренда 08–11.10: машину забрали 11.10 в 17:30, отчёта о возврате не было (исправление)');
    addStatusEvent({ plate: '276' }, { kind: 'rent', to: '2026-11-12', clientPhone: phone, note: 'Аренда 09–12.11 по брони, отчёта о выдаче не было (исправление)' },
      FIXER, Date.parse('2026-11-09T11:00:00+07:00'));
    (await import('./deals.js')).invalidateDeals();
    (await import('./fleet.js')).invalidateFleet();
    (await import('./rentRecon.js')).invalidateRentRecon();
    (await import('./dashboard.js')).resetProblemsCache();
    note = `08–11.10 and 09–12.11${a ? `, action ${a.id} undone` : ''}`;
  }
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${note}`);
  console.log(`One-off: rents of 276 — ${note}`);
}

/**
 * Разово (решение владельца 25.12, #528): пять броней Аналитик закрыл как «не выданы», а в Автопрокате на эти дни стоят
 * аренды. Закрытие снимаем и вносим аренды — часы из отчётов группы, концы — по Автопрокату и заданиям забрать технику:
 *  3961 — 21.10–03.11;  4039 — 29.10–05.11 (прошлую аренду забрали 21.10);  744 — 31.10–07.11 (прошлую забрали 31.10);
 *  1198 — 20–22.11, клиент поменял мотоцикл на 5813;  1338 — 05–14.11, а следующая его аренда — с 15.11 (её открыл отчёт
 *  о продлении сразу двух мотоциклов от 08.11 — дату правим только у 1338). Клиент — из брони. Деньги не трогаем.
 * Закрытие уже отменили или аренду внесли в карточке — эту технику пропускаем
 */
const RENTS_528 = [
  { plate: '3961', key: 'stale:3961:2026-10-21:group:x:801877675f652d07a7959a08', at: '2026-10-21T13:30', to: '2026-11-03', end: '2026-11-03T16:00' },
  { plate: '4039', key: 'stale:4039:2026-10-29:group:x:5c0734c87844c41b9780b1dd', prev: '2026-10-21T19:00', at: '2026-10-29T15:00', to: '2026-11-05', end: '2026-11-05T11:30' },
  { plate: '744', key: 'stale:744:2026-10-31:group:x:7b14a4c9cd92e8da4ccd52b5', prev: '2026-10-31T12:00', at: '2026-10-31T16:30', to: '2026-11-07' },
  { plate: '1198', key: 'stale:1198:2026-11-20:group:x:dd4860978d6efda2fab2439c', at: '2026-11-20T17:30', to: '2026-11-29' },
  { plate: '1338', key: 'stale:1338:2026-11-05:group:x:4bc5cc8062361532ee7fb9f1', past: { from: '2026-11-05', to: '2026-11-14', price: 14000 }, at: '2026-11-05T12:00',
    fix: { ref: 'group:x:d69627cc510e1ebc09921e7a:1338', from: '2026-11-15', to: '2027-01-07' } }
];

export async function returnFiveRents528() {
  const FLAG = 'fix:five-rents-528';
  if (db.getSetting(FLAG)) return;
  const { reopenStale } = await import('./analyst.js');
  const deals = await import('./deals.js');
  const ms = (x) => Date.parse(`${x}:00+07:00`);
  const done = [];
  const left = [];
  for (const x of RENTS_528) {
    const a = db.raw.prepare("SELECT * FROM analyst_actions WHERE kind = 'bookans' AND state = 'applied' AND key = ?").get(x.key);
    const h = statusHistories().get(x.plate);
    const has = [...(h?.rents || []), ...(h?.rent ? [h.rent] : [])].some((r) => r.src === 'portal' && Math.abs(r.start - ms(x.at)) < 86400000);
    const data = a ? JSON.parse(a.data) : null;
    if (!a || has || !(await reopenStale(a, data, 'в Автопрокате на эти дни аренда (исправление 25.12)'))) { left.push(x.plate); continue; }
    invalidateStatuses();
    deals.invalidateDeals();
    const client = deals.dealById(data.dealId)?.client || {};
    const car = { plate: x.plate };
    const note = 'По брони, отчёта о выдаче не было: аренда есть в Автопрокате (исправление)';
    if (x.fix) setStatusFix(x.fix.ref, { from: x.fix.from, to: x.fix.to }, FIXER);
    if (x.past) addPastRent(car, { ...x.past, clientName: client.name, clientPhone: client.phone, note }, FIXER);
    else {
      if (x.prev) closeHiddenRent(car, FIXER, ms(x.prev), 'Технику у прошлого клиента забрали, отчёта о возврате не было (исправление)');
      addStatusEvent(car, { kind: 'rent', to: x.to, clientName: client.name, clientPhone: client.phone, note }, FIXER, ms(x.at));
      if (x.end) closeHiddenRent(car, FIXER, ms(x.end), 'Аренда закончилась по Автопрокату, отчёта о возврате не было (исправление)');
    }
    done.push(x.plate);
  }
  if (done.length) {
    deals.invalidateDeals();
    (await import('./fleet.js')).invalidateFleet();
    (await import('./rentRecon.js')).invalidateRentRecon();
    (await import('./dashboard.js')).resetProblemsCache();
  }
  const text = `returned ${done.join(', ') || '—'}, left ${left.join(', ') || '—'}`;
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${text}`);
  console.log(`One-off: five rents closed as not issued — ${text}`);
}

/**
 * Вопрос об инвентаризации в рабочей группе — убрать (решение владельца 25.12: 15 машин одним сообщением — слишком много).
 * Закрываем (без напоминаний) и удаляем сообщение бота у всех. Номер компании после выкатки ещё подключается — пробуем
 * несколько раз; не вышло — ещё раз при следующем запуске, пока WhatsApp даёт удалить (двое суток)
 */
export async function inventoryQuestion550({ remove = null, wait = 30000, tries = 8 } = {}) {
  const FLAG = 'fix:inventory-question-550';
  if (db.getSetting(FLAG)) return;
  const row = db.raw.prepare("SELECT id, state, asked_at, sent_id FROM analyst_questions WHERE key = 'inventory:1'").get();
  if (row && ['queued', 'asked', 'escalated'].includes(row.state)) db.raw.prepare("UPDATE analyst_questions SET state = 'gone' WHERE id = ?").run(row.id);
  const done = (text) => { db.setSetting(FLAG, `done ${new Date().toISOString()}: ${text}`); console.log(`One-off: inventory question — ${text}`); };
  if (!row?.sent_id || Date.now() - Date.parse(row.asked_at) > 2 * 86400000) return done(row ? 'closed' : 'not found');
  const { wabotDelete, wabotSettings } = await import('./wabot.js');
  const group = wabotSettings().eventsGroup;
  if (!group) return done('closed, no work group');
  for (let i = 0; i < tries; i += 1) {
    try {
      await (remove || wabotDelete)(group, row.sent_id);
      return done('closed, the message is deleted from the group');
    } catch (err) {
      if (i === tries - 1) throw err;
      await new Promise((ok) => setTimeout(ok, wait));
    }
  }
}

/** Возвраты, которые Аналитик поставил раньше продления или выдачи (аренда осталась открытой): событие → верное время */
const RETURNS_554 = [
  // Продлили 20.12, залог вернули 21.12
  { id: 84, plate: '8209', was: '2026-12-20T09:00:00.000Z', at: '2026-12-21T03:32:52.428Z' },
  // Отчёт о выдаче на сутки написали позже, чем вернули залог
  { id: 98, plate: '5313', was: '2026-12-25T04:47:33.010Z', at: '2026-12-25T05:12:16.000Z' }
];

/**
 * После первой инвентаризации (решение владельца 25.12): техника стоит у нас, а по порталу в аренде или «свободна» в
 * чужом сервисе. 8209 и 5313 — время возврата; 4407 — клиент пересел на 5145 («changed from Rebel300 #4407»);
 * задача забрать #6164 была о 3136 (тот же клиент, залог по 3136 вернули 24.12); продление #1765 — это 1764 (поправка
 * менеджера 15.12); 9346 с 13.12 в чужом сервисе. Каждый шаг — только если данные такие, как были. Деньги не
 * меняются, в группу ничего не уходит
 */
export async function stockCheck554() {
  const FLAG = 'fix:stock-check-554';
  if (db.getSetting(FLAG)) return;
  const { dataOf, recordOf } = await import('./analystObserver.js');
  const { setRepair } = await import('./fleetStore.js');
  const done = [];
  const nowText = new Date().toISOString();
  const msg = (id) => db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(id);
  const openRent = (plate, ref) => statusHistories().get(plate)?.rent?.ref === ref;
  /** Госномера отчёта и его повтора: строго — в них был только этот номер и человек его не правил */
  const move = (ids, was, now) => {
    const rows = ids.map(msg).filter(Boolean);
    if (rows[0]?.id !== ids[0] || !rows.every((r) => !r.edited_by && recordOf(r).main.join() === was)) return false;
    for (const r of rows) setRecord(r.id, { kind: r.kind, status: r.status, data: dataOf(r, { ...recordOf(r), main: [now] }), editedBy: 'ai:analyst', editedAt: nowText });
    invalidateStatuses();
    return true;
  };
  const hidden = (car, input, at) => {
    const ev = addStatusEvent(car, input, FIXER, at);
    setEventWa(ev.id, 'off');
    invalidateStatuses();
  };

  for (const x of RETURNS_554) {
    if (db.raw.prepare("UPDATE vehicle_events SET at = ? WHERE id = ? AND plate_key = ? AND kind = 'free' AND at = ? AND undone_at IS NULL").run(x.at, x.id, x.plate, x.was).changes) done.push(x.plate);
  }

  const swap = msg('ACC13403D440C76CE4F263AF1B27BED9');
  const parsed = swap && !swap.edited_by ? parseMessage(swap.text, new Date(swap.ts)) : null;
  if (parsed?.plates?.some((x) => x.plate === '4407' && x.role === 'from') && recordOf(swap).main.join() === '5145') {
    setRecord(swap.id, { kind: swap.kind, status: swap.status, data: { ...JSON.parse(swap.data || '{}'), plates: parsed.plates }, editedBy: 'ai:analyst', editedAt: nowText });
    invalidateStatuses();
    done.push('4407');
  }

  const refund = db.raw.prepare("SELECT at FROM cash_moves WHERE id = 145 AND plate = '3136' AND amount = 6000").get();
  const bike = listVehicles().find((v) => v.plate === '3136');
  if (move(['AC88D8BFD01E5FF7F8A42D3708BBA125', 'AC8E006F5CF50C5FF1AECDA27B0DD279'], '6164', '3136')) done.push('6164');
  if (bike && refund && openRent('3136', 'ACDA4566EEE8B534B343B78FED46F654')) {
    hidden(bike, { kind: 'free', note: 'Клиент вернул раньше срока, залог вернули 24.12 (исправление после инвентаризации)' }, Date.parse(refund.at));
    done.push('3136');
  }

  if (move(['ACA68F3E8940725D673933BE6D99AF19'], '1765', '1764')) done.push('1765 → 1764');

  const trident = listVehicles().find((v) => v.plate === '9346');
  const since = Date.parse('2026-12-13T11:36:00.000Z');
  const h = statusHistories().get('9346');
  const TILL = '2026-12-31';
  if (trident?.repair === 'ok' && !h?.rent && !(h?.rents || []).some((r) => r.start > since) && nowText.slice(0, 10) <= TILL) {
    hidden(trident, { kind: 'service', to: TILL, note: 'В чужом сервисе с 13.12 (отчёт группы), срок — из Автопроката' }, since);
    setRepair(trident.id, 'in_repair', 'fix:stock-check', TILL, new Date(since).toISOString());
    done.push('9346');
  }

  // Вопросы, которые это решило, — без отправки в группу
  db.raw.prepare("UPDATE analyst_questions SET state = 'gone' WHERE key IN ('hyp:205:1', 'overdue:4407:2026-12-20', 'hyp:265:1') AND state IN ('queued', 'asked', 'escalated')").run();
  const { getPortalSnapshot, invalidateFleet } = await import('./fleet.js');
  invalidateFleet();
  invalidateStatuses();
  (await import('./deals.js')).invalidateDeals();
  (await import('./dashboard.js')).resetProblemsCache();
  // Автопрокат по 3136 ещё «в аренде»: статус проверен, ждём, когда его исправят там
  const after = done.includes('3136') ? (await getPortalSnapshot().catch(() => null))?.cars.find((c) => c.vehicleId === bike.id) : null;
  if (after?.needsCheck) addCheck(after, 'portal', FIXER, 'залог вернули, техника на фото инвентаризации');
  const { refreshOldResults, lastFinished, withParking } = await import('./inventory.js');
  const old = refreshOldResults();
  // Расхождения, которые объяснили новые статусы, закрываются сразу, а не с утренним обходом
  const inv = lastFinished();
  const fleet = inv ? await getPortalSnapshot().catch(() => null) : null;
  const settled = fleet ? (await import('./analystInventory.js')).settleByStatus(inv, withParking(fleet.cars), nowText) : 0;
  db.setSetting(FLAG, `done ${nowText}: ${done.join(', ') || '—'}`);
  console.log(`One-off: stock check statuses — ${done.join(', ') || 'nothing'}; old results refreshed: ${old}, explained: ${settled}`);
}

/**
 * Брони с пересадками (решение владельца 25.12): 4596 → 284 → 4596 — тремя частями, вопросы о ней закрыть; Xmax #278, потом
 * Forza300 05–09.01 — второй частью, номер Forza подтвердить у менеджера («это #7051?») и после «да» записать.
 * 3136: «1 month: 12,500» — аренда, вопрос бухгалтеру снять. Перечитываем, только если человек отчёт не правил и деньги
 * отчёта от этого не меняются (кроме строки «1 month»)
 */
export async function swapBookings558() {
  const FLAG = 'fix:swap-bookings-558';
  if (db.getSetting(FLAG)) return;
  const { markRight } = await import('./analystObserver.js');
  const done = [];
  const sums = (f) => JSON.stringify((f?.money || []).map((m) => m.amounts));
  const reread = (id, ok) => {
    const row = db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(id);
    if (!row || (row.edited_by && row.edited_by !== 'ai:analyst')) return null;
    const old = JSON.parse(row.data || '{}');
    const p = parseMessage(row.text, new Date(row.ts));
    if (old.analystAdd || p.kind !== row.kind || sums(p.fields) !== sums(old.fields) || !ok(p.fields, p.plates)) return null;
    setRecord(id, { kind: row.kind, status: row.status, data: { ...old, plates: p.plates, fields: p.fields }, editedBy: row.edited_by, editedAt: row.edited_at });
    return row;
  };
  const drop = (hyps) => {
    for (const h of hyps) {
      db.raw.prepare("UPDATE analyst_hypotheses SET state = 'gone', decided_at = ? WHERE id = ? AND state = 'open'").run(new Date().toISOString(), h.id);
      db.raw.prepare("UPDATE analyst_questions SET state = 'gone' WHERE deal = ? AND state IN ('queued', 'asked')").run(`hyp:${h.id}`);
    }
  };

  const trio = 'AC61A7968C3002356B1D604CE6A82E68';
  if (reread(trio, (f) => f.blocks?.length === 2 && f.blocks.every((b) => b.same && b.plate))) {
    drop(db.raw.prepare("SELECT id FROM analyst_hypotheses WHERE target = ? AND kind = 'obs'").all(`msg:${trio}`));
    db.raw.prepare("UPDATE analyst_questions SET state = 'gone' WHERE key = ? AND state IN ('queued', 'asked')").run(`fresh:${trio}`);
    markRight(trio);
    done.push('4596 → 284 → 4596');
  }

  const month = (f) => f.money?.some((m) => m.key === 'rent');
  if (reread('ACDA4566EEE8B534B343B78FED46F654', month)) {
    reread('AC2D075E7928DD2BD711C3D0C6EEE25C', month);
    drop(db.raw.prepare("SELECT id FROM analyst_hypotheses WHERE key LIKE 'money:d360:%' AND state = 'open'").all());
    done.push('3136');
  }

  const part = (f) => f.blocks?.length === 1 && f.blocks[0].same && !f.blocks[0].plate && f.blocks[0].from === '2027-01-05';
  const forza = reread('AC8638887ADA42DDDEEBEBAB4AB0D3B4', part);
  if (forza) {
    reread('AC12024EE56E79E895604B98BEEC90AE', part);
    const data = { kind: 'booking', missing: ['part'], tries: 0, asks: [], answers: [], author: forza.author, authorName: forza.author_name, guess: '7051', next: 'first', holdTill: '2027-01-04T00:00:00+07:00' };
    db.raw.prepare(`INSERT INTO analyst_questions (at, key, deal, msg_id, plate, fresh, question, state, data) VALUES (?, ?, ?, ?, '278', 1, '', 'queued', ?)
      ON CONFLICT(key) DO NOTHING`).run(new Date().toISOString(), `fresh:${forza.id}`, `group:${forza.id}`, forza.id, JSON.stringify(data));
    done.push('278 → Forza300 (question about #7051)');
  }

  const { invalidateFleet } = await import('./fleet.js');
  invalidateFleet();
  invalidateStatuses();
  (await import('./deals.js')).invalidateDeals();
  (await import('./dashboard.js')).resetProblemsCache();
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${done.join(', ') || '—'}`);
  console.log(`One-off: bookings with vehicle changes — ${done.join(', ') || 'nothing'}`);
}

/**
 * Номер операции портала — не госномер (решение владельца 25.12). Сообщения, которые портал отправил в группу сам,
 * кончаются меткой «[portal #51 · JM-… · Имя]», и разбор принимал 51 за вторую машину. Убираем такие номера из
 * прочитанного — только те, которых в самом тексте отчёта нет. Остальное в записях не меняется.
 */
export async function portalTagPlates568() {
  const FLAG = 'fix:portal-tag-plates-568';
  if (db.getSetting(FLAG)) return;
  const rows = db.raw.prepare("SELECT * FROM wa_messages WHERE instr(COALESCE(text, ''), '[portal #') > 0").all();
  let n = 0;
  for (const row of rows) {
    const tags = new Set((row.text.match(PORTAL_TAG) || []).map((t) => t.match(/\d+/)[0]));
    const data = JSON.parse(row.data || '{}');
    if (!tags.size || !Array.isArray(data.plates)) continue;
    const real = new Set((parseMessage(row.text, new Date(row.ts)).plates || []).map((p) => String(p.plate)));
    const wrong = (plate) => tags.has(String(plate)) && !real.has(String(plate));
    if (!data.plates.some((p) => wrong(p.plate))) continue;
    data.plates = data.plates.filter((p) => !wrong(p.plate));
    if (data.fields?.blocks) {
      data.fields.blocks = data.fields.blocks.filter((b) => !wrong(b.plate));
      if (!data.fields.blocks.length) delete data.fields.blocks;
    }
    setRecord(row.id, { kind: row.kind, status: row.status, data, editedBy: row.edited_by, editedAt: row.edited_at });
    n += 1;
  }
  if (n) {
    const { invalidateFleet } = await import('./fleet.js');
    invalidateFleet();
    invalidateStatuses();
    (await import('./deals.js')).invalidateDeals();
    (await import('./dashboard.js')).resetProblemsCache();
  }
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${n}`);
  console.log(`One-off: portal operation numbers read as plates — ${n} messages cleaned`);
}

/**
 * Две записи бухгалтера названы на другую машину, поэтому правила их не находят (решение владельца 25.12 — убрать двойной счёт):
 * 2 900 ฿ «Extra» от 08.12 на 3954 — это продление 181 (отчёт 03.12); 5 000 ฿ «Booking» от 19.12 на 278 — предоплата
 * брони 4596 → 284 → 4596 («cash at office, 19.12»). Связываем с отчётами; сами записи бухгалтера не меняются.
 */
export function linkMoney575() {
  const FLAG = 'fix:link-money-575';
  if (db.getSetting(FLAG)) return;
  const pairs = [
    { move: 9, thb: 2900, group: 'ACD3628BD52ABBFD8AFB9307B70988E4', part: 'extension' },
    { move: 83, thb: 5000, group: 'AC61A7968C3002356B1D604CE6A82E68', part: 'booking_received' }
  ];
  const done = [];
  for (const x of pairs) {
    const m = db.raw.prepare('SELECT thb FROM cash_moves WHERE id = ? AND deleted_at IS NULL').get(x.move);
    const g = db.raw.prepare("SELECT 1 FROM wa_messages WHERE id = ? AND status != 'ignored'").get(x.group);
    if (!m || !g || Math.round(m.thb) !== x.thb || twinDecision(x.move, x.group)) continue;
    linkTwin(x.move, x.group, x.part, 'human', 'Решение владельца');
    done.push(x.move);
  }
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${done.join(', ') || '—'}`);
  console.log(`One-off: money entries linked to group reports — ${done.join(', ') || 'nothing'}`);
}

/**
 * Опечатка в отчётах 4198 от 19.11: «Rent: 14,3000 thb» при 1 430 ฿ × 10 дней портал прочитал как 143 000 ฿, и ноябрь
 * завышен на 128 700 ฿. Верно — 14 300 ฿ (решение владельца 25.12). Правим бронь и выдачу (и её повтор) тем же правилом,
 * каким теперь читаются новые отчёты; остальное в отчёте не трогаем
 */
export async function rent4198Zero581() {
  const FLAG = 'fix:rent-4198-zero-581';
  if (db.getSetting(FLAG)) return;
  const get = db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?');
  const done = [];
  for (const id of ['x:c8bfa90cd5db9c82efe25b11', 'x:667593b8540486adf44dba59', 'x:98e02f9a252cc956e4e593ee']) {
    const row = get.get(id);
    const data = row ? JSON.parse(row.data || '{}') : null;
    if (!data || !fixExtraZero(data.fields)) continue;
    setRecord(id, { kind: row.kind, status: row.status, data, editedBy: row.edited_by, editedAt: row.edited_at });
    done.push(row.kind);
  }
  if (done.length) await resetAll();
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${done.join(', ') || 'nothing'}`);
  console.log(`One-off: rent of #4198 is 14 300 THB — fixed ${done.length} report(s)`);
}

/**
 * 3954, 23.12: расход 179 ฿ внесён дважды за 11 минут — «доставка» (x171) и «прочее» (x172). «Прочее» бухгалтер убрал из
 * Daily Report, но в «Финансах» считались обе (решение владельца 26.12): «прочее» не считаем, «↩ Отменить» — в «Заменено»
 */
export async function dupExpense3954() {
  const FLAG = 'fix:dup-expense-3954-613';
  if (db.getSetting(FLAG)) return;
  const { dropDupExpense } = await import('./analyst.js');
  const ok = db.raw.prepare("SELECT 1 FROM expenses WHERE id = 172 AND plate = '3954' AND date = '2026-12-23' AND thb = 179 AND category = 'other'").get()
    ? dropDupExpense('x172', 'x171') : false;
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${ok ? 'x172' : 'nothing'}`);
  console.log(`One-off: duplicate expense 179 THB of #3954 — ${ok ? 'not counted' : 'nothing to do'}`);
}

/**
 * Пробег с фото: Аналитик трижды засчитал себе ошибку, хотя машина просто проехала дальше (15 907 → 16 037), и из-за
 * этого стал спрашивать про 6391 вместо того, чтобы записать (решение владельца 27.12). Пересчитываем честно
 */
export async function fixMileageScore616() {
  const FLAG = 'fix:mileage-score-616';
  if (db.getSetting(FLAG)) return;
  const rows = db.raw.prepare(`SELECT a.id, a.rule FROM analyst_actions a JOIN fleet_vehicles v ON v.id = json_extract(a.data, '$.vehicleId')
    WHERE a.kind = 'field' AND a.state = 'applied' AND a.verdict = 'wrong' AND json_extract(a.data, '$.field') = 'mileage'
      AND v.mileage > json_extract(a.data, '$.value')`).all();
  const now = new Date().toISOString();
  for (const r of rows) {
    db.raw.prepare("UPDATE analyst_actions SET verdict = 'ok', checked_at = ? WHERE id = ?").run(now, r.id);
    db.raw.prepare('UPDATE analyst_rules SET rejected = MAX(0, rejected - 1), confirmed = confirmed + 1 WHERE rule = ?').run(r.rule);
  }
  db.setSetting(FLAG, `done ${now}: ${rows.length}`);
  console.log(`One-off: mileage from photos — ${rows.length} right values no longer counted as mistakes`);
}

/**
 * 3652: в карточке 29 654 км — это пробег 5813 из отчёта от 26.11, где 3652 была только следующей бронью (записано 9.12 по
 * старым правилам чтения). На фото панели 3652 от 13.12 — 23 522 км, в её отчёте от 26.11 — 23 490 (решение владельца 27.12)
 */
export async function fixMileage3652() {
  const FLAG = 'fix:mileage-3652-617';
  if (db.getSetting(FLAG)) return;
  const v = listVehicles().find((x) => x.plate === '3652');
  // Пробег уже поправили — не трогаем
  const ok = v?.mileage === 29654 && setVehicleField(v.id, 'mileage', 23522, 'ai:analyst');
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${ok ? '29654 → 23522' : 'nothing'}`);
  console.log(`One-off: mileage of #3652 — ${ok ? '29,654 → 23,522 km' : 'nothing to do'}`);
}

/**
 * Старый долг по 3782 (отчёт группы от 15.10, «Left amount»): спросить бухгалтера в финансовой группе, заплатил ли клиент
 * (решение владельца 27.12). Сумму и даты сервер берёт из самого отчёта; долг и деньги не меняются.
 */
export async function askDebt3782() {
  const FLAG = 'fix:ask-debt-3782-625';
  if (db.getSetting(FLAG)) return;
  const { queueDebtAsk } = await import('./debtAsk.js');
  const ok = queueDebtAsk('x:8920a0c5d90e3b35c45d19f4');
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${ok ? 'queued' : 'nothing'}`);
  console.log(`One-off: question to the accountant about the debt on #3782 — ${ok ? 'queued' : 'nothing to do'}`);
}

/**
 * Расход №188 от 24.12: в личные записаны налог и обязательная страховка, а за какую технику — не написано. Спросить
 * бухгалтера в финансовой группе (решение владельца 29.12). Суммы сервер берёт из самой записи; запись не меняется.
 */
export async function askCost188() {
  const FLAG = 'fix:ask-cost-188-731';
  if (db.getSetting(FLAG)) return;
  const { queueCostAsk } = await import('./costAsk.js');
  const ok = queueCostAsk(188);
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${ok ? 'queued' : 'nothing'}`);
  console.log(`One-off: question to the accountant about expense 188 — ${ok ? 'queued' : 'nothing to do'}`);
}

/**
 * Пояснение из «Что произошло» — в расход, где его нет (решение владельца 29.12): раньше оно оставалось в черновике
 * операции. Заполняем только пустое; суммы, статьи и чужие пояснения не трогаем
 */
export function returnExpenseNotes735() {
  const FLAG = 'fix:expense-notes-735';
  if (db.getSetting(FLAG)) return;
  const list = db.raw.prepare(`SELECT e.id, o.note FROM expenses e JOIN op_drafts o ON o.id = e.op_id
    WHERE e.deleted_at IS NULL AND TRIM(COALESCE(e.note, '')) = '' AND TRIM(COALESCE(o.note, '')) <> ''`).all();
  const set = db.raw.prepare("UPDATE expenses SET note = ? WHERE id = ? AND TRIM(COALESCE(note, '')) = ''");
  for (const x of list) set.run(joinNote(x.note, ''), x.id);
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${list.map((x) => x.id).join(', ') || 'nothing'}`);
  console.log(`One-off: explanations returned to expenses — ${list.length}`);
}

/**
 * Вопрос бухгалтеру о расходе №188 больше не нужен (решение владельца 29.12): закрываем его, чтобы не было
 * напоминаний, и удаляем сообщение бота из финансовой группы. Бухгалтер уже ответила — ничего не трогаем.
 * WhatsApp после запуска подключается не сразу: удаление повторяем раз в 2 минуты, до получаса
 */
export async function withdrawCostAsk188({ wait = 2 * 60 * 1000, tries = 15 } = {}) {
  const FLAG = 'fix:withdraw-cost-188-736';
  if (String(db.getSetting(FLAG) || '').startsWith('done')) return;
  const finish = (what) => {
    db.setSetting(FLAG, `done ${new Date().toISOString()}: ${what}`);
    console.log(`One-off: question about expense 188 — ${what}`);
  };
  const row = db.raw.prepare("SELECT * FROM analyst_questions WHERE key = 'cost:188'").get();
  let d = {};
  try { d = JSON.parse(row?.data || '{}'); } catch { /* пустые данные */ }
  if (!row || (!['queued', 'asked'].includes(row.state) && !d.withdraw)) return finish('left as is');
  if (!d.withdraw) {
    if (row.answer || (d.answers || []).length) return finish('already answered, left as is');
    d.withdraw = [row.sent_id, ...(d.pingIds || [])].filter(Boolean);
    db.raw.prepare("UPDATE analyst_questions SET state = 'gone', data = ? WHERE id = ?").run(JSON.stringify(d), row.id);
    db.setSetting(FLAG, `closed ${new Date().toISOString()}`);
  }
  const { wabotDelete, wabotSettings } = await import('./wabot.js');
  const group = wabotSettings().financeGroup;
  const left = [...d.withdraw];
  const attempt = async (n) => {
    try {
      while (left.length) {
        await wabotDelete(group, left[0]);
        left.shift();
      }
      return finish('closed, message deleted from the group');
    } catch (err) {
      if (n >= tries) return finish(`closed, message not deleted: ${err.code || err.message}`);
      setTimeout(() => { attempt(n + 1).catch(() => {}); }, wait).unref?.();
    }
  };
  if (!group || !left.length) return finish('closed');
  await attempt(1);
}

/**
 * 9546 (решение владельца 27.12): отчёт «Booking cancelled» стал второй бронью, а настоящая (22.12–03.01) осталась занимать
 * мотоцикл. Перечитываем отчёт как отмену, снимаем настоящую бронь (клиент отказался, предоплата осталась у компании) и
 * молча закрываем вопросы: менеджеру — о самом отчёте и «выдали?», бухгалтеру — о предоплате, она есть в кассе Автопроката.
 * В группу ничего не пишем. Бронь уже сняли в портале — только закрываем вопросы
 */
export async function cancelBooking9546On636(now = Date.now()) {
  const FLAG = 'fix:cancel-9546-636';
  if (db.getSetting(FLAG)) return;
  const ID = 'AC6D7095B595317D51013EC94715188D';
  const row = db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(ID);
  const parsed = row ? parseMessage(row.text, new Date(row.ts)) : null;
  let result = 'left';
  if (parsed?.kind === 'cancel' && row.status !== 'ignored' && ['booking', 'note', 'cancel'].includes(row.kind) && (!row.edited_by || row.edited_by === 'ai:analyst')) {
    setRecord(ID, { kind: 'cancel', status: parsed.status, data: { ...JSON.parse(row.data || '{}'), plates: parsed.plates, fields: parsed.fields } });
    invalidateStatuses();
    (await import('./deals.js')).invalidateDeals();
    result = await (await import('./cancelReport.js')).cancelNow(ID, now) || 'left';
  }
  // Вопросы закрываем в любом случае: отвечать на них больше не нужно
  const at = new Date(now).toISOString();
  const { prepaidInCashbook } = await import('./wsImport.js');
  const off = db.raw.prepare("UPDATE analyst_questions SET state = 'gone' WHERE state IN ('queued', 'asked', 'escalated') AND (deal = ? OR key LIKE ? || ':%' OR key = ?)");
  const hypOff = db.raw.prepare("UPDATE analyst_hypotheses SET state = 'gone', decided_at = ? WHERE id = ? AND state = 'open'");
  let closed = result === 'left' ? 0 : Number(off.run('-', '-', 'notissued:9546:2026-12-22').changes);
  for (const h of db.raw.prepare("SELECT id, key, data FROM analyst_hypotheses WHERE state = 'open' AND (key = ? OR key LIKE 'wsprepay:%')").all(`obs:${ID}`)) {
    const d = JSON.parse(h.data || '{}');
    if (h.key.startsWith('wsprepay:') ? !prepaidInCashbook(d) : result === 'left') continue;
    hypOff.run(at, h.id);
    closed += Number(off.run(`hyp:${h.id}`, `hyp:${h.id}`, '-').changes);
  }
  (await import('./fleet.js')).invalidateFleet();
  (await import('./dashboard.js')).resetProblemsCache();
  db.setSetting(FLAG, `done ${at}: ${result}, questions closed ${closed}`);
  console.log(`One-off: cancelled booking of #9546 — ${result}, questions closed: ${closed}`);
}

/**
 * 4198: в четырёх отчётах «Renr: 14,170 thb» — старая версия аренду не поняла, а самопроверка приняла верное чтение за ошибку
 * (решение владельца 27.12). Перечитываем только деньги, остальное в записи не меняем
 */
export async function rent4198Reread643() {
  const FLAG = 'fix:rent-4198-reread-643';
  if (db.getSetting(FLAG)) return;
  const get = db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?');
  const done = [];
  for (const id of ['ACE0F30347916DA562D90D0DF44E6525', 'A5B9D86CE343EB272D7B32FEB350211E', 'AC33B372937EBB20F9AC0771F743EA60', 'AC1E07082B202DA9E4B582FB19F04431']) {
    const row = get.get(id);
    const data = row ? JSON.parse(row.data || '{}') : null;
    if (!data?.fields?.money?.some((m) => m.key === 'other' && m.label === 'renr')) continue;
    const money = parseMessage(row.text, new Date(row.ts)).fields?.money || [];
    if (!money.some((m) => m.key === 'rent' && m.amounts?.[0]?.amount === 14170)) continue;
    data.fields.money = money;
    setRecord(id, { kind: row.kind, status: row.status, data, editedBy: row.edited_by, editedAt: row.edited_at });
    done.push(row.kind);
  }
  if (done.length) await resetAll();
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${done.join(', ') || 'nothing'}`);
  console.log(`One-off: rent of #4198 is read from the text — ${done.length} report(s)`);
}

/**
 * Статусы, которые держались только на Автопрокате, — в портал (решение владельца 27.12): прежние ответы «Верно: Автопрокат»
 * (ремонт у 1198, 5185, 6267, 7980, 9245; возврат 9563) и ремонт 4165, на который никто не отвечал. Молча: ни сообщений, ни
 * вопросов. Срок ремонта — из Автопроката, поэтому ждём его данные: раз в минуту, до часа (нет — после следующего запуска)
 */
export async function wsStatusesToPortal643(tries = 60) {
  const FLAG = 'fix:ws-statuses-643';
  if (db.getSetting(FLAG)) return;
  if (!getWsSnapshot()) {
    if (tries > 1) setTimeout(() => wsStatusesToPortal643(tries - 1).catch((err) => console.error('One-off fix wsStatusesToPortal643 failed:', err.message)), 60000).unref?.();
    return;
  }
  const by = { email: 'system', name: 'Портал (исправление)' };
  const { getPortalSnapshot, invalidateFleet } = await import('./fleet.js');
  const { wsRentsBetween } = await import('./rentRecon.js');
  const now = Date.now();
  // Аренду закрываем днём, когда она кончилась: у 9563 после ответа 03.12 её продлили до 15.12
  const ends = wsRentsBetween(now - 60 * 86400000, now).filter((x) => x.to <= now);
  const done = [];
  for (const car of (await getPortalSnapshot())?.cars || []) {
    const last = Math.max(0, ...ends.filter((x) => String(x.plate).replace(/\D/g, '') === String(car.plate).replace(/\D/g, '')).map((x) => x.to));
    const to = storeOldCheck(car, by, last || null) || (car.plate === '4165' && storeWsRepair(car, by) ? 'service' : null);
    if (to) done.push(`${car.plate} ${to}`);
  }
  invalidateFleet();
  (await import('./dashboard.js')).resetProblemsCache();
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${done.join(', ') || 'nothing'}`);
  console.log(`One-off: statuses stored in the portal — ${done.join(', ') || 'nothing to do'}`);
}

/**
 * «Correction» на альбом (решение владельца 27.12): номера в трёх отчётах уже верные, а вопрос «что исправить?» по 7323 ещё ждёт
 * ответа — снимаем молча, люди ничего не делают. Тексты вопросов в очереди — по-человечески («r other» у 4650)
 */
export async function correctionQuestions647() {
  const FLAG = 'fix:correction-questions-647';
  if (db.getSetting(FLAG)) return;
  const { correctPlate } = await import('./analystPlates.js');
  const { refreshQueued } = await import('./analystQuestions.js');
  const { proposeNow } = await import('./analyst.js');
  const get = db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?');
  const ok = db.raw.prepare("UPDATE analyst_obs_checks SET verdict = 'ok' WHERE message_id = ?");
  const done = [];
  for (const id of ['ACA723E7CA46EEA0A855D4C33FD8BAEC', 'AC24491BE964AE47C1B0CBBA3A0F1765', 'AC8294047010F37B068ADDEACB1973F3']) {
    const row = get.get(id);
    if (row && await correctPlate(row, proposeNow) === 'done') { ok.run(id); done.push(String(row.text).match(/#\d+/)?.[0]); }
  }
  const texts = await refreshQueued();
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${done.join(', ') || 'nothing'}, ${texts} texts`);
  console.log(`One-off: plate corrections understood — ${done.join(', ') || 'none'}; ${texts} queued question(s) reworded`);
}

/**
 * Пересадка 24.12 с 3954 на 284 (решение владельца 28.12): 3954 ушла в сервис («after service for xadv750 is done»), а портал
 * показал её «свободна». Ставим в сервис тем же правилом (analystSwap.js); срок 284 теперь считает сам расчёт статусов.
 * Вопрос «3954 свободна или в аренде?» снимаем молча: люди ничего не делают. Денежные вопросы не трогаем
 */
export async function swap3954To284On654() {
  const FLAG = 'fix:swap-3954-284-654';
  if (db.getSetting(FLAG)) return;
  const now = Date.now();
  const { swapProposals } = await import('./analystSwap.js');
  const { proposeNow } = await import('./analyst.js');
  const { getPortalSnapshot, invalidateFleet } = await import('./fleet.js');
  const { vehicleByPlate } = await import('./fleetStore.js');
  const props = [];
  swapProposals(await getPortalSnapshot(), now, props);
  const p = props.find((x) => x.rule === 'swap_service' && x.data.plate === '3954');
  const how = p ? await proposeNow(p) : 'none';
  let closed = 0;
  if (vehicleByPlate('3954')?.repair === 'in_repair') {
    const at = new Date(now).toISOString();
    for (const h of db.raw.prepare("SELECT id FROM analyst_hypotheses WHERE state = 'open' AND kind = 'status' AND target = 'car:3954' AND json_extract(data, '$.mode') IS NULL").all()) {
      db.raw.prepare("UPDATE analyst_hypotheses SET state = 'gone', decided_at = ? WHERE id = ?").run(at, h.id);
      closed += Number(db.raw.prepare("UPDATE analyst_questions SET state = 'gone' WHERE state IN ('queued', 'asked', 'escalated') AND deal = ?").run(`hyp:${h.id}`).changes);
    }
  }
  invalidateFleet();
  (await import('./dashboard.js')).resetProblemsCache();
  db.setSetting(FLAG, `done ${new Date(now).toISOString()}: service ${how}, questions closed ${closed}`);
  console.log(`One-off: swap 3954 → 284 — service ${how}, questions closed: ${closed}`);
}

/**
 * Заказ на две машины 26.12 (решение владельца 27.12): 276 выдана, 1193 — с 4 января. Портал записал сумму 1193 на 276, а
 * отчёт «Booking» — второй выдачей. Здесь теми же правилами, что и для новых отчётов: «Booking» снова бронь
 * (analystSameRent.js), отчёт о выдаче перечитан (journal/parse.js), номер 1193 — из её брони, лишний договор убран.
 * Люди ничего не делают
 */
export async function twoCarsOrder660() {
  const FLAG = 'fix:two-cars-660';
  if (db.getSetting(FLAG)) return;
  const [BOOKED, RENTED] = ['ACC92D424FDC63D83386040817E335CF', 'AC1AEF288B8591CE1234F7B6FDCE7B14'];
  const done = [];
  const { foldSameRents } = await import('./analystSameRent.js');
  const { proposeNow } = await import('./analyst.js');
  const { orderPlates } = await import('./analystQuestions.js');
  const get = db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?');
  await foldSameRents(proposeNow);
  done.push(`booking ${get.get(BOOKED)?.kind || 'not found'}`);

  const row = get.get(RENTED);
  const p = row && row.kind === 'issue' && row.status !== 'ignored' ? parseMessage(row.text, new Date(row.ts)) : null;
  if (p?.kind === 'issue' && p.fields.blocks?.length === 1 && p.fields.blocks[0].own && !JSON.parse(row.data || '{}').fields?.blocks?.length) {
    const data = JSON.parse(row.data || '{}');
    setRecord(row.id, { kind: row.kind, status: row.status, data: { ...data, plates: p.plates, fields: p.fields }, editedBy: 'ai:analyst', editedAt: new Date().toISOString() });
    invalidateStatuses();
    done.push(`issue re-read, second vehicle ${orderPlates(row.id) ? 'set' : 'not found'}`);
  } else done.push('issue left');

  // Второй договор на ту же аренду портал сделал сам; подпись, деньги, скидки к нему не привязаны — убираем
  const mark = db.raw.prepare('SELECT * FROM group_contracts WHERE ref = ?').get(`group:${RENTED}`);
  const first = db.raw.prepare('SELECT * FROM group_contracts WHERE ref = ?').get(`group:${BOOKED}`);
  const { contractById, deleteDocument } = await import('./documents.js');
  const extra = mark?.state === 'created' && first?.doc_id && first.doc_id !== mark.doc_id ? contractById(mark.doc_id) : null;
  const used = extra && ['SELECT 1 FROM cash_moves WHERE contract_id = ?', 'SELECT 1 FROM vehicle_events WHERE doc_id = ?', 'SELECT 1 FROM documents WHERE contract_id = ?', 'SELECT 1 FROM discounts WHERE doc_id = ?']
    .some((sql) => db.raw.prepare(sql).get(mark.doc_id));
  if (extra && extra.source === 'group' && !extra.issued && !extra.signed && !extra.data.group?.manual && !used) {
    deleteDocument(mark.doc_id, { role: ADMIN_ROLE });
    db.raw.prepare('DELETE FROM group_contracts WHERE ref = ?').run(mark.ref);
    const { scanGroupContracts } = await import('./groupContracts.js');
    scanGroupContracts();
    done.push(`extra contract ${mark.doc_id} removed`);
  } else done.push('contracts left');

  (await import('./deals.js')).invalidateDeals();
  (await import('./fleet.js')).invalidateFleet();
  (await import('./dashboard.js')).resetProblemsCache();
  (await import('./sanityCheck.js')).runSanity();
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${done.join(', ')}`);
  console.log(`One-off: order of two vehicles — ${done.join(', ')}`);
}

/**
 * Источник старых заявок (#663): клиент назвал его боту или пришёл с меткой сайта, а в заявку он не попал
 * (вопрос менеджеру создавался без источника) или метку в сообщении стёрли. Только сайты, карты, соцсети и
 * ответы словами: агента задним числом не ставим — от него зависит комиссия
 */
export function requestSources663() {
  const FLAG = 'fix:request-sources-663';
  if (db.getSetting(FLAG)) return;
  const DAY = 86400_000;
  const ref = db.raw.prepare('SELECT code, at FROM chat_refs WHERE chat_key = ?');
  const said = db.raw.prepare("SELECT text FROM bot_messages WHERE chat_key = ? AND who = 'client' AND at <= ? ORDER BY id LIMIT 40");
  const set = db.raw.prepare('UPDATE requests SET source_ref = ?, heard_from = ? WHERE id = ?');
  const plain = (code) => { const x = sourceByCode(code); return x && ['site', 'maps', 'social', 'word'].includes(x.kind) && !x.agentSourceId ? code : null; };
  const done = [];
  const rows = db.raw.prepare(`SELECT id, created_at, channel, client_chat_id, client_phone FROM requests
    WHERE COALESCE(source_ref, '') = '' AND COALESCE(heard_from, '') = '' AND COALESCE(site_host, '') = ''
      AND sender IS NULL AND merged_into IS NULL AND channel IN ('whatsapp', 'telegram') AND client_chat_id IS NOT NULL`).all();
  for (const r of rows) {
    const at = Date.parse(r.created_at);
    const phone = digits(r.client_phone || '');
    const keys = r.channel === 'telegram' ? [`tg:${r.client_chat_id}`] : [phone && `wa:${phone}`, `wa:${r.client_chat_id}`].filter(Boolean);
    let hit = null;
    for (const key of keys) {
      const known = ref.get(key);
      const age = known ? Date.parse(known.at) - at : 0;
      // Метка — та, с которой писал эту заявку; ответ словами приходит и позже
      if (known?.code.startsWith('~')) { if (age < 7 * DAY && known.code.length > 1) hit = { code: null, heard: known.code.slice(1) }; }
      else if (known && age < DAY && plain(known.code)) hit = { code: known.code, heard: null };
      if (!hit) {
        const code = said.all(key, new Date(at + 60_000).toISOString()).map((m) => sourceOfSiteText(m.text)).find(Boolean);
        if (code && plain(code)) hit = { code, heard: null };
      }
      if (hit) break;
    }
    if (!hit) continue;
    set.run(hit.code, hit.heard, r.id);
    done.push(`#${r.id} ${hit.code || 'answer'}`);
  }
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${done.join(', ') || 'nothing'}`);
  console.log(`One-off: request sources — ${done.join(', ') || 'nothing to fill'}`);
}

/** Верные характеристики моделей (#670): модель → [было по-английски, стало en, ru, th, zh] */
const SPECS_670 = {
  MG3: ['Hybrid', '1.5L petrol · 106 h.p.', 'Бензин 1,5 л · 106 л.с.', 'เบนซิน 1.5 ลิตร · 106 แรงม้า', '1.5升汽油 · 106马力'],
  'Suzuki Boulevard': ['900 cm³', '805 cm³', '805 см³', '805 ซีซี', '805 cc'],
  'Lambretta V200': ['200 cm³', '169 cm³', '169 см³', '169 ซีซี', '169 cc'],
  'Yamaha XSR900': ['890 cm³', '847 cm³', '847 см³', '847 ซีซี', '847 cc'],
  'Yamaha Tracer 9 GT': ['890 cm³', '847 cm³', '847 см³', '847 ซีซี', '847 cc'],
  'Hyundai Staria': ['249 h.p. · 9–11 seats', '177 h.p. · 9–11 seats', '177 л.с. · 9–11 мест', '177 แรงม้า · 9–11 ที่นั่ง', '177马力 · 9–11座'],
  'Toyota C-HR': ['150 h.p. · Hybrid', '122 h.p. · Hybrid', '122 л.с. · Гибрид', '122 แรงม้า · ไฮบริด', '122马力 · 混合动力'],
  'Ford EcoSport': ['150 h.p.', '110 h.p.', '110 л.с.', '110 แรงม้า', '110马力'],
  'Haval Jolion': ['200 h.p. · Hybrid', '190 h.p. · Hybrid', '190 л.с. · Гибрид', '190 แรงม้า · ไฮบริด', '190马力 · 混合动力'],
  'MG HS': ['169 h.p.', '162 h.p.', '162 л.с.', '162 แรงม้า', '162马力'],
  'MG ZS': ['120 h.p.', '114 h.p.', '114 л.с.', '114 แรงม้า', '114马力']
};

/**
 * Неверная мощность, объём и «гибрид» в каталоге: бот называл их клиентам дословно (#670). Меняем, только если
 * в каталоге всё ещё прежнее описание: исправили в портале раньше — не трогаем. Было и стало — в журнале каталога
 */
export async function catalogSpecs670() {
  const FLAG = 'fix:catalog-specs-670';
  if (db.getSetting(FLAG)) return;
  const done = [];
  const left = [];
  for (const [model, [was, description, descriptionRu, descriptionTh, descriptionZh]] of Object.entries(SPECS_670)) {
    const row = catalogEntry(model);
    if (!row || String(row.desc_en).trim() !== was) { if (row) left.push(model); continue; }
    for (const c of setCatalogFields(model, { description, descriptionRu, descriptionTh, descriptionZh })) {
      db.logCatalogChange({ model, field: c.field, oldValue: c.oldValue, newValue: c.newValue, email: 'system', name: 'Разовая правка' });
    }
    done.push(model);
  }
  if (done.length) {
    (await import('./fleet.js')).invalidateFleet();
    (await import('./publicApi.js')).resetCatalog();
  }
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${done.join(', ') || 'nothing'}${left.length ? `; left: ${left.join(', ')}` : ''}`);
  console.log(`One-off: catalogue specs — ${done.length} fixed${left.length ? `, left as is: ${left.join(', ')}` : ''}`);
}

/**
 * «Deposit 15,000 rub was transferred for BYD #9321» в отчёте о выдаче XMAX 4596 (19.12): половина аренды легла на BYD, на
 * которой никто не ездил. Новые отчёты код читает верно (parse.js); этот — разобран раньше. Дата, сумма, клиент — прежние
 */
export async function deposit9321Reread715() {
  const FLAG = 'fix:deposit-9321-715';
  if (db.getSetting(FLAG)) return;
  const get = db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?');
  let done = 0;
  for (const id of ['AC44A99B71E0C2F036573CA465C2A4D5', 'AC35805D9035479D2198B776933468A1']) {
    const row = get.get(id);
    const data = row ? JSON.parse(row.data || '{}') : null;
    if (!row || !data?.plates?.some((p) => p.plate === '9321')) continue;
    // Меняем, только если код и правда читает этот отчёт как аренду одной машины
    const plates = parseMessage(row.text, new Date(row.ts)).plates || [];
    if (plates.filter((p) => p.role !== 'mention').map((p) => p.plate).join() !== '4596') continue;
    data.plates = plates;
    if (data.fields?.blocks) data.fields.blocks = data.fields.blocks.filter((b) => b.plate !== '9321');
    if (data.fields?.blocks && !data.fields.blocks.length) delete data.fields.blocks;
    setRecord(id, { kind: row.kind, status: row.status, data, editedBy: row.edited_by, editedAt: row.edited_at });
    done += 1;
  }
  if (done) await resetAll();
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${done} report(s)`);
  console.log(`One-off: a transferred deposit is not a rent — ${done} report(s) re-read`);
}

/**
 * Два номера 1455 (Ник, 29.12): у Ducati Monster — «1กย 1455», у Yamaha Grand Filano — «2กง 1455». Скутер не был заведён: его
 * номер считался занятым. Заводим карточкой с полным номером, в обеих пишем, чем номера отличаются; дальше различает plateTwins.js.
 * «Grand Filano #1455 is available for rent» (10.10) переходит к скутеру
 */
export async function twin1455712() {
  const FLAG = 'fix:twin-1455-712';
  if (db.getSetting(FLAG)) return;
  const byKey = (k) => listVehicles().find((v) => digits(v.plate) === k);
  const duc = byKey('1455');
  if (!duc || !/monster/i.test(`${duc.model} ${duc.clientModel}`)) { db.setSetting(FLAG, `skipped ${new Date().toISOString()}`); return; }
  if (!byKey('21455')) {
    const v = saveVehicle({ plate: '2กง 1455', type: 'scooter', brand: 'YAMAHA', model: 'GRAND FILANO 2 Red', clientModel: 'Yamaha Grand Filano', color: 'Red',
      comment: 'Номер 2กง 1455. Такие же цифры у Ducati Monster (1กย 1455): смотрите на буквы и модель.' }, FIXER.name);
    db.raw.prepare('UPDATE fleet_vehicles SET comment = ?, updated_at = ?, updated_by = ? WHERE id = ?').run(
      [duc.comment, 'Номер 1กย 1455. Такие же цифры у Yamaha Grand Filano (2กง 1455): смотрите на буквы и модель.'].filter(Boolean).join('\n'),
      new Date().toISOString(), FIXER.name, duc.id);
    // В Автопрокате скутера нет: машина подтверждена человеком — вопроса «нет в Автопрокате» не нужно. Где она сейчас, неизвестно
    // (в группе о ней давно не писали) — клиентам не предлагаем до первого отчёта
    const marks = JSON.parse(db.getSetting('analyst.fleet_marks') || '{}');
    db.setSetting('analyst.fleet_marks', JSON.stringify({ ...marks, 'p:21455': { kind: 'keep', rented: true, at: new Date().toISOString(), by: FIXER.name } }));
    console.log(`One-off: ${v.plate} added next to ${duc.plate}`);
  }
  let moved = 0;
  for (const row of db.raw.prepare("SELECT * FROM wa_messages WHERE text LIKE '%1455%' AND text LIKE '%ilano%' AND edited_by IS NULL").all()) {
    const data = JSON.parse(row.data || '{}');
    const plates = parseReport(row.text, new Date(row.ts)).plates || [];
    if (JSON.stringify(plates) === JSON.stringify(data.plates || [])) continue;
    setRecord(row.id, { kind: row.kind, status: row.status, data: { ...data, plates } });
    moved += 1;
  }
  await resetAll();
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${moved} message(s)`);
}

/**
 * Сверенный с бухгалтером расчёт машин инвесторов (решение владельца 29.12). Имена, доли, суммы и даты — только у сервера:
 * файл зашифрован его открытым ключом (push.js), прочитать его в открытом репозитории нельзя.
 * Внутри: { ledger, people: [{ plates, since, debtFrom, inBalance, checked, opening, payouts }], cash: [{ ts, booking, plate, was, now }], loans: { номер: { monthly, from } }, sheet }
 * Файл поменялся (владелец уточнил суммы) — расчёт ставится заново: прежний заменяется, выплаты не повторяются
 */
export async function investorLedger716(file = new URL('./sealed/investors716.txt', import.meta.url)) {
  const FLAG = 'fix:investor-ledger-716';
  const sealed = fs.readFileSync(file, 'utf8').trim();
  const version = crypto.createHash('sha256').update(sealed).digest('hex').slice(0, 12);
  if (String(db.getSetting(FLAG) || '').includes(version)) return;
  let data;
  try { data = JSON.parse(zlib.gunzipSync(Buffer.from(openSealed(sealed), 'base64')).toString('utf8')); } catch (err) {
    // Другой сервер (стенд, новая машина) этот файл не откроет — там он и не нужен
    console.log(`One-off: investor data is not for this server (${err.message})`);
    return;
  }
  // Опечатки в кассе Автопроката, подтверждённые владельцем: помним и при новой загрузке файла
  const cash = (data.cash || []).reduce((n, x) => n + fixCashIncome(x), 0);
  const { saveLedger } = await import('./investorLedger.js');
  const people = data.people.map((p) => ({ ...p, id: listVehicles().find((v) => v.investorId && p.plates.includes(digits(v.plate)))?.investorId }));
  if (people.some((p) => !p.id)) throw new Error('investor not found');
  const saved = saveLedger(data.ledger);
  const has = db.raw.prepare('SELECT 1 FROM investor_payouts WHERE staff_id = ? AND paid_on = ? AND ABS(amount - ?) < 1');
  const add = db.raw.prepare('INSERT INTO investor_payouts (staff_id, amount, paid_on, method, note, by_name, created_at, found) VALUES (?, ?, ?, ?, ?, ?, ?, 0)');
  let paid = 0;
  const closed = db.raw.prepare('SELECT 1 FROM investor_closings WHERE staff_id = ? AND undone_at IS NULL');
  for (const p of people) {
    // Сверка уже закрыта кнопкой: её остаток и выплаты важнее того, что записано в файле
    if (closed.get(p.id)) continue;
    db.raw.prepare('UPDATE access_staff SET investor_since = ?, investor_debt_from = ?, investor_checked_on = ?, investor_opening = ?, investor_in_balance = ? WHERE id = ?').run(p.since, p.debtFrom || null, p.checked || null, p.opening || null, p.inBalance ? 1 : null, p.id);
    for (const x of p.payouts || []) {
      if (has.get(p.id, x.day, x.thb)) continue;
      add.run(p.id, x.thb, x.day, x.method || null, x.note || null, data.ledger.by || 'Портал', new Date().toISOString());
      paid += 1;
    }
  }
  if (data.loans) {
    const { savePlans, loanPlan } = await import('./loanPlan.js');
    const list = Object.entries(data.loans).filter(([plate]) => !loanPlan(plate).length);
    // Список «Кредиты по машинам» и план платежей — одно и то же: иначе сохранение списка закрыло бы план
    const was = JSON.parse(db.getSetting('fin_loans') || '{}') || {};
    for (const [plate, x] of list) was[plate] = { remaining: null, setAt: null, ...(typeof was[plate] === 'object' ? was[plate] : {}), monthly: x.monthly };
    db.setSetting('fin_loans', JSON.stringify(was));
    if (list.length) savePlans(Object.fromEntries(Object.entries(was).map(([p, v]) => [p, typeof v === 'number' ? v : v.monthly])), list[0][1].from);
  }
  db.setSetting(FLAG, `done ${new Date().toISOString()} ${version}: ${saved.rows} rows, ${paid} payouts, ${cash} cash row(s)`);
  console.log(`One-off: checked investor ledger — ${saved.rows} rows, ${saved.plates} vehicles, ${paid} payouts`);
  await resetAll();
  if (data.sheet) {
    const book = await import('./investorBook.js');
    book.setInvestorSheet(data.sheet);
    await book.refreshInvestorSheet().catch((err) => console.error('Investor sheet failed:', err.message));
  }
}

/**
 * Даты аренд за прошлый год (решение владельца 31.12: в отчёте инвестора у каждой аренды — с какого по какое число).
 * В кассе за то время виден только день выдачи, возврат знает Автопрокат: один раз берём у него аренды машин из
 * сверенного расчёта и дальше храним у себя. Не ответил по какой-то машине — повторим при следующем запуске
 */
export async function olderRents828(opts = {}) {
  const FLAG = 'fix:older-rents-828';
  if (db.getSetting(FLAG)) return;
  const info = (await import('./investorLedger.js')).ledgerInfo();
  const { canonKey } = await import('./plateAlias.js');
  const { wsEnabled } = await import('./ws/api.js');
  if (!info || !(opts.api || wsEnabled)) return;
  const { loadOlderRents } = await import('./ws/rentHistory.js');
  // С запасом в месяц: аренда могла начаться до первого дня расчёта
  const r = await loadOlderRents({ mine: (plate) => info.plates.has(canonKey(plate)), from: Date.parse(`${info.from}T00:00:00+07:00`) - 31 * 86400000, ...opts });
  console.log(`One-off: older rentals — ${r.rents} of ${r.cars} vehicles${r.failed ? `, ${r.failed} did not answer, will repeat after a restart` : ''}`);
  if (!r.failed) db.setSetting(FLAG, `done ${new Date().toISOString()}: ${r.rents} rentals of ${r.cars} vehicles`);
}

/**
 * Своя Google-таблица у каждого инвестора (просьба владельца 29.12). Файлы созданы на аккаунте владельца; какой чей —
 * только в зашифрованном файле: [{ plate, sheet }], инвестора находим по его машине. Уже подключённую не меняем.
 */
export async function investorSheets747(file = new URL('./sealed/investors747.txt', import.meta.url)) {
  const FLAG = 'fix:investor-sheets-747';
  if (db.getSetting(FLAG)) return;
  let data;
  try { data = JSON.parse(openSealed(fs.readFileSync(file, 'utf8').trim())); } catch (err) {
    console.log(`One-off: investor tables are not for this server (${err.message})`);
    return;
  }
  const book = await import('./investorBook.js');
  const added = [];
  for (const x of data) {
    const who = listVehicles().find((v) => v.investorId && digits(v.plate) === digits(x.plate))?.investorId;
    if (!who) throw new Error('investor not found');
    if (book.investorSheetInfo(who).link) continue;
    book.setInvestorSheet(x.sheet, who);
    added.push(who);
  }
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${added.length}`);
  console.log(`One-off: investor tables connected — ${added.length}`);
  for (const who of added) await book.refreshInvestorSheet(Date.now(), who);
}

/**
 * Компания выкупила машину у инвестора (решение владельца 31.12). Машина, дата и цена — только в зашифрованном файле:
 * [{ plate, day, thb, rentTo, costsTo, note, value: { thb, note } }]. Прошлые месяцы остаются в расчёте инвестора, машина — наша;
 * value — наша оценка для баланса, если свою ещё не ставили. Уже выкупленную второй раз не трогаем
 */
export async function investorBuyout806(file = new URL('./sealed/buyout806.txt', import.meta.url)) {
  const FLAG = 'fix:investor-buyout-806';
  if (db.getSetting(FLAG)) return;
  let data;
  try { data = JSON.parse(openSealed(fs.readFileSync(file, 'utf8').trim())); } catch (err) {
    console.log(`One-off: vehicle buyout is not for this server (${err.message})`);
    return;
  }
  const { buyFromInvestor } = await import('./investor.js');
  const { setOwnValue, ownValues } = await import('./vehicleValues.js');
  const done = db.raw.prepare('SELECT 1 FROM investor_exits WHERE plate_key = ?');
  let count = 0;
  for (const x of data) {
    if (!done.get(keyOf(x.plate))) { buyFromInvestor(x, FIXER); count += 1; }
    if (x.value && !ownValues().has(keyOf(x.plate))) setOwnValue({ plate: x.plate, ...x.value }, FIXER);
  }
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${count}`);
  console.log(`One-off: vehicles bought out from investors — ${count}`);
  await resetAll();
  const { refreshInvestorSheets } = await import('./investorBook.js');
  await refreshInvestorSheets().catch((err) => console.error('Investor sheets failed:', err.message));
}

/**
 * Закрыть сверки с инвесторами (просьба владельца 01.01.2027). Кто и каким днём — только в зашифрованном файле:
 * [{ plate, day, balance, force }], инвестора находим по машине. balance — остаток, который видел владелец: вышло другое —
 * не закрываем и пишем в журнал. Сверка этим днём уже закрыта — второй раз не трогаем
 */
export async function investorClosings868(file = new URL('./sealed/closings868.txt', import.meta.url), { FLAG = 'fix:investor-closings-868', slack = 1 } = {}) {
  if (db.getSetting(FLAG)) return;
  let data;
  try { data = JSON.parse(openSealed(fs.readFileSync(file, 'utf8').trim())); } catch (err) {
    console.log(`One-off: investor reconciliations are not for this server (${err.message})`);
    return;
  }
  const { previewClosing, closeReconciliation, closingsOf } = await import('./investorClosings.js');
  const { refreshInvestorSheet } = await import('./investorBook.js');
  const done = [];
  const late = [];
  for (const x of data) {
    const id = listVehicles().find((v) => v.investorId && digits(v.plate) === digits(x.plate))?.investorId;
    if (!id) throw new Error('investor not found');
    if (closingsOf(id).some((c) => c.day >= x.day)) continue;
    const { balance } = await previewClosing(id, x.day);
    if (Math.abs(balance - x.balance) > slack) { late.push(id); continue; }
    await closeReconciliation({ id, day: x.day, settle: 'carry', force: x.force === true }, FIXER);
    done.push(id);
  }
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${done.length} closed, ${late.length} changed`);
  console.log(`One-off: investor reconciliations — ${done.length} closed${late.length ? `, ${late.length} not closed: the balance has changed` : ''}`);
  await resetAll();
  for (const who of done) await refreshInvestorSheet(Date.now(), who).catch((err) => console.error('Investor sheet failed:', err.message));
}

/**
 * Вторая попытка (01.01.2027): одна сверка не закрылась из-за 13 ฿ — часть аренды оплачена в долларах, а портал пересчитывает её
 * по сегодняшнему курсу. Такую разницу пропускаем, большую — по-прежнему нет
 */
export const investorClosings886 = (file) => investorClosings868(file, { FLAG: 'fix:investor-closings-886', slack: 100 });

/**
 * «We will change with Xmax300 #4596 on 01 Jan» (решение владельца 29.12, вопрос №609): бронь 7032 → 4596 — двумя частями, вопрос
 * закрыть молча с ответом 1. Только если отчёт никто не поправил, на вопрос не ответили иначе и деньги отчёта не меняются
 */
export async function swapPlan752() {
  const FLAG = 'fix:swap-plan-752';
  if (db.getSetting(FLAG)) return;
  const id = 'AC8DB5EB72E70F305C1CD68729AAB5B9';
  const row = db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(id);
  const hyps = db.raw.prepare("SELECT id, state FROM analyst_hypotheses WHERE target = ? AND kind = 'obs'").all(`msg:${id}`);
  let result = 'nothing';
  if (row && !row.edited_by && hyps.every((h) => ['open', 'gone'].includes(h.state))) {
    const old = JSON.parse(row.data || '{}');
    const p = parseMessage(row.text, new Date(row.ts));
    const sums = (f) => JSON.stringify((f?.money || []).map((m) => m.amounts));
    const [part] = p.fields?.blocks || [];
    if (!old.fields?.blocks?.length && !old.analystAdd && p.kind === row.kind && sums(p.fields) === sums(old.fields)
      && p.fields.to === '2027-01-01' && p.fields.blocks?.length === 1 && String(part.plate) === '4596' && part.from === '2027-01-01' && part.to === '2027-01-05') {
      setRecord(id, { kind: row.kind, status: row.status, data: { ...old, plates: p.plates, fields: p.fields } });
      for (const h of hyps) {
        db.raw.prepare("UPDATE analyst_hypotheses SET state = 'gone', decided_at = ? WHERE id = ? AND state = 'open'").run(new Date().toISOString(), h.id);
        db.raw.prepare("UPDATE analyst_questions SET state = 'gone' WHERE deal = ? AND state IN ('queued', 'asked')").run(`hyp:${h.id}`);
      }
      (await import('./analystObserver.js')).markRight(id);
      const { invalidateFleet } = await import('./fleet.js');
      invalidateFleet();
      invalidateStatuses();
      (await import('./deals.js')).invalidateDeals();
      (await import('./dashboard.js')).resetProblemsCache();
      result = '7032 → 4596 on 01.01, question closed';
    }
  }
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${result}`);
  console.log(`One-off: booking with a planned vehicle change — ${result}`);
}

/**
 * Налог 3782, 4329, 5738 и 5145 оплачен в ноябре и декабре (старая касса бухгалтера), а в карточках остался старый срок
 * (решение владельца 29.12). Новый срок — ровно год от старого. Если срок в карточке уже поменяли, её не трогаем.
 */
export async function taxDates753() {
  const FLAG = 'fix:tax-dates-753';
  if (db.getSetting(FLAG)) return;
  const DATES = { 3782: ['2026-12-02', '2027-12-02'], 4329: ['2026-12-20', '2027-12-20'],
    5738: ['2026-12-24', '2027-12-24'], 5145: ['2027-01-09', '2028-01-09'] };
  const done = [];
  for (const [plate, [old, next]] of Object.entries(DATES)) {
    const cars = listVehicles().filter((x) => x.plate === plate);
    if (cars.length === 1 && cars[0].taxUntil === old && setVehicleDocs(cars[0].id, { taxUntil: next }, 'ai:analyst')) done.push(plate);
  }
  if (done.length) (await import('./dashboard.js')).resetProblemsCache();
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${done.join(', ') || 'nothing'}`);
  console.log(`One-off: road tax dates — ${done.join(', ') || 'nothing to do'}`);
}

/**
 * Заявку 152 (Telegram, поездка на Панган) по опечатке в номере объединили с чужой заявкой 153, а это та же поездка, что
 * в 155 (решение владельца 30.12). 152 — снова отдельная: её записи и ник возвращаются от 153; затем — в 155, где клиента и
 * ведут. Объединили вручную до снимков «как было», поэтому записи перечислены здесь. Клиентам и в группы — ничего
 */
export async function splitRequest756() {
  const FLAG = 'fix:split-152-756';
  if (db.getSetting(FLAG)) return;
  const [r152, r153, r155] = [152, 153, 155].map((id) => db.getRequest(id));
  const nick = r152?.client_username || null;
  let result = 'skipped';
  if (r152?.merged_into === 153 && r153 && !r153.merged_into && r155 && !r155.merged_into && !r155.archived_at
    && unmergeRequest({ mainId: 153, otherId: 152, before: { client_username: null }, after: { client_username: nick }, notes: [409, 411, 412, 433, 454] }, FIXER)) {
    await mergeRequests(155, 152, FIXER, { auto: true });
    result = '152: 153 -> 155';
  }
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${result}`);
  console.log(`One-off: request #152 — ${result}`);
}

/**
 * Касса Автопроката с марта 2025 по 29 декабря 2026 — в базу, чтобы Аналитик искал в ней ответы (решение владельца 30.12).
 * Имена клиентов и суммы — только у сервера: файл зашифрован его открытым ключом, как у investorLedger716.
 * Строки идут в cash_history: в выручку, расходы и расчёты инвесторов они не входят
 */
export async function cashHistory778(file = new URL('./sealed/cash778.txt', import.meta.url)) {
  const FLAG = 'fix:cash-history-778';
  if (db.getSetting(FLAG)) return;
  let data;
  try { data = JSON.parse(zlib.gunzipSync(Buffer.from(openSealed(fs.readFileSync(file, 'utf8').trim()), 'base64')).toString('utf8')); } catch (err) {
    console.log(`One-off: the cash history is not for this server (${err.message})`);
    return;
  }
  const rows = data.rows.map((r) => Object.fromEntries(data.fields.map((k, i) => [k, r[i]])));
  const meta = saveCashHistory(withCashFixes(rows), 'Портал');
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${meta.rows} rows`);
  console.log(`One-off: Avtoprokat cash history — ${meta.rows} rows, ${meta.from.slice(0, 10)} to ${meta.to.slice(0, 10)}`);
}

/** 31.12: аккумулятор из кассы от 21.09.2026 был записан без машины — это Ford Ranger 6109 (ответ владельца) */
export function batteryVehicle817() {
  const FLAG = 'fix:battery-6109';
  if (db.getSetting(FLAG)) return 0;
  const n = setCashVehicle({ ts: '2026-09-21T11:52:00.000Z', purpose: 'Workshop expences', description: 'battery', expense: 7300, plate: '6109', vehicle: 'FORD RANGER EXPEDITION ULTRA (6109)' });
  db.setSetting(FLAG, `done ${new Date().toISOString()}: ${n} row(s)`);
  console.log(`One-off: battery of 21.09.2026 belongs to 6109 — ${n} row(s)`);
  return n;
}

/**
 * 31.12, #799: предложение № 3 (полоса прокрутки календаря пропадает при прокрутке) сделано ещё 8 декабря, но так и
 * осталось «В работе». Отмечаем «Сделано» с ответом автору; ответ он увидит в портале, отдельного сообщения нет
 */
export function closeIdea799() {
  const FLAG = 'fix:idea-3-done';
  if (db.getSetting(FLAG)) return false;
  db.setSetting(FLAG, new Date().toISOString());
  const row = db.raw.prepare('SELECT * FROM tickets WHERE id = 3').get();
  if (!row || row.tab !== 'calendar' || !['new', 'work'].includes(row.status) || !/horizontal slider/i.test(row.text)) return false;
  const at = new Date().toISOString();
  const history = [...JSON.parse(row.history || '[]'), {
    at, by: 'portal', byName: 'Portal', status: 'done',
    note: 'Done: the horizontal slider now stays at the bottom of the screen while you scroll the calendar, on a computer and on a phone. '
      + 'You can also move by weeks with ◀ ▶ in the row of dates and come back with «Today».'
  }];
  db.raw.prepare("UPDATE tickets SET status = 'done', history = ?, answered_at = ?, updated_at = ? WHERE id = 3").run(JSON.stringify(history), at, at);
  console.log('One-off #799: suggestion 3 (calendar slider) is marked as done');
  return true;
}

/**
 * Автопилот включён (решение владельца 01.01.2027, «Врубай»): реквизиты из запечатанного файла — только на сервер, модули оплаты,
 * скидок, тревог и рабочего телефона. Уже внесённое в портале не трогаем. Больших скутеров, по словам менеджера, на неделю нет,
 * хотя портал считает два свободными: до 8 января не продаём.
 */
export async function autopilotOn884(file = new URL('./sealed/pay884.txt', import.meta.url), now = Date.now()) {
  const FLAG = 'fix:autopilot-on-884';
  if (db.getSetting(FLAG)) return;
  let data;
  try { data = JSON.parse(openSealed(fs.readFileSync(file, 'utf8').trim())); } catch (err) {
    console.log(`One-off: payment details are not for this server (${err.message})`);
    return;
  }
  const ap = await import('./autopilot.js');
  await Promise.all(['./apDeal.js', './apDiscount.js', './apAlerts.js', './workPhone.js'].map((m) => import(m)));
  const had = ap.requisites();
  const changes = ap.PAY_WAYS.filter((w) => data[w] && !had[w]).map((w) => ap.saveRequisites(w, data[w], FIXER)).filter(Boolean);
  if (changes.length) await ap.tellRequisites(...changes);
  const { stopSale, saleStops } = await import('./saleStop.js');
  if (now < Date.parse('2027-01-09T00:00:00+07:00')) {
    for (const model of ['Honda ADV 350', 'Yamaha XMAX', 'Honda Forza 300']) if (!saleStops(now).some((x) => x.model === model)) stopSale({ model, until: '2027-01-08', why: 'менеджер: на неделю нет' }, FIXER, now);
  }
  const on = [], off = [];
  for (const key of ['pay', 'discount', 'alerts', 'phone']) {
    try { ap.setModule(key, true, FIXER); on.push(key); } catch (err) { off.push(`${key} (${err.message})`); }
  }
  db.setSetting(FLAG, `done ${new Date(now).toISOString()}: on ${on.join(', ')}${off.length ? `; not ready ${off.join(', ')}` : ''}`);
  console.log(`One-off: autopilot on — ${on.join(', ') || 'nothing'}${off.length ? `; not ready: ${off.join(', ')}` : ''}`);
}

/**
 * #893 (решения владельца 01.01.2027): включить ИИ-диспетчера. Только там, где автопилот уже включён (деплой #884).
 *  - менеджер Nic уехал: диспетчер его не спрашивает, пока на пульте не нажмут «Снова спрашивать»;
 *  - предел диспетчера 3 $ в день — значит, 90 $ в месяц; общий лимит растёт ровно на столько же, чтобы остальным ботам
 *    денег осталось, сколько было.
 */
const DESK_MONTH_USD = 90;
export async function deskOn893(now = Date.now()) {
  const FLAG = 'fix:desk-on-893';
  if (db.getSetting(FLAG) || !String(db.getSetting('fix:autopilot-on-884') || '').startsWith('done')) return;
  const desk = await import('./desk.js');
  const was = Number(db.getSetting('ai.bot.dispatcher.budget_usd')) || 0;
  const total = Number(db.getSetting('ai_limit_usd')) || 0;
  // 0 — без своего предела: тогда и поднимать нечего
  const more = was > 0 && was < DESK_MONTH_USD ? DESK_MONTH_USD - was : 0;
  if (more) db.setSetting('ai.bot.dispatcher.budget_usd', String(DESK_MONTH_USD));
  if (more && total > 0) db.setSetting('ai_limit_usd', String(total + more));
  if (!(desk.settings().away || []).length) desk.setAway([{ name: 'Nic', from: '2027-01-01' }]);
  desk.setDesk(true, FIXER, now);
  db.setSetting(FLAG, `done ${new Date(now).toISOString()}: on, ai budget ${was || 'none'} -> ${more ? DESK_MONTH_USD : was || 'none'}, total ${total || 'default'} -> ${more && total ? total + more : total || 'default'}`);
  console.log(`One-off: AI dispatcher on; its AI budget ${was} -> ${more ? DESK_MONTH_USD : was} $, total limit ${total} -> ${more && total ? total + more : total} $`);
}

/**
 * Предел ИИ-диспетчера (владелец 01.01.2027: «90 $ в месяц — слишком много»): 1 $ в день, 30 $ в месяц, и общий предел
 * меньше на ту же сумму. Если владелец уже поставил своё число — не трогаем.
 */
const DESK_MONTH_NOW = 30;
export async function deskBudget896(now = Date.now()) {
  const FLAG = 'fix:desk-budget-896';
  if (db.getSetting(FLAG) || !String(db.getSetting('fix:desk-on-893') || '').startsWith('done')) return;
  const was = Number(db.getSetting('ai.bot.dispatcher.budget_usd')) || 0;
  const total = Number(db.getSetting('ai_limit_usd')) || 0;
  const less = was === DESK_MONTH_USD ? DESK_MONTH_USD - DESK_MONTH_NOW : 0;
  if (less) db.setSetting('ai.bot.dispatcher.budget_usd', String(DESK_MONTH_NOW));
  if (less && total > less) db.setSetting('ai_limit_usd', String(total - less));
  db.setSetting(FLAG, `done ${new Date(now).toISOString()}: ai budget ${was} -> ${less ? DESK_MONTH_NOW : was}, total ${total} -> ${less && total > less ? total - less : total}`);
  console.log(`One-off: AI dispatcher budget ${was} -> ${less ? DESK_MONTH_NOW : was} $ a month`);
}

/**
 * Залог рублёвым переводом не принимаем (решение владельца 01.01.2027): правило «Чем можно платить» — для бота и
 * сотрудников. Текст с тех пор поправили в портале — дописываем к нему, а не заменяем. Слова ответа бота проверяет
 * depositRule.js.
 */
const PAYMENT_TERMS = {
  ru: 'Аренду, доставку и предоплату можно оплатить в батах, долларах, рублях или USDT — наличными или переводом. Залог принимаем наличными в любой валюте, в том числе в рублях, в USDT или переводом в другой валюте. Рублёвым банковским переводом залог не принимаем. Банковские карты не принимаем. Сумму в другой валюте по курсу на день оплаты называет менеджер.',
  en: 'Rent, delivery and the prepayment can be paid in Thai baht, US dollars, roubles or USDT — in cash or by transfer. We take the deposit in cash in any currency, including roubles, in USDT, or by transfer in another currency. We do not accept the deposit as a rouble bank transfer. We do not accept bank cards. A manager tells you the amount in another currency at the rate of the payment day.',
  th: 'ค่าเช่า ค่าจัดส่ง และเงินจองล่วงหน้า ชำระเป็นบาท ดอลลาร์สหรัฐ รูเบิล หรือ USDT ได้ ทั้งเงินสดและโอน เงินมัดจำรับเป็นเงินสดได้ทุกสกุลรวมถึงรูเบิล หรือเป็น USDT หรือโอนเป็นสกุลเงินอื่น แต่ไม่รับเงินมัดจำที่โอนเป็นรูเบิล เราไม่รับบัตรธนาคาร ผู้จัดการจะแจ้งยอดในสกุลเงินอื่นตามอัตราของวันที่ชำระ',
  zh: '租金、送车费和预订款可用泰铢、美元、卢布或USDT支付，现金或转账均可。押金可用任何货币的现金支付（包括卢布），也可用USDT或其他货币转账。我们不接受卢布转账支付押金。我们不接受银行卡。其他货币的金额由经理按付款当日汇率告知。'
};
export async function depositRule900(now = Date.now()) {
  const FLAG = 'fix:deposit-rub-900';
  if (db.getSetting(FLAG)) return;
  const row = db.raw.prepare("SELECT * FROM kb_items WHERE key = 'payment_terms'").get();
  if (!row) { db.setSetting(FLAG, `done ${new Date(now).toISOString()}: no rule`); return; }
  const { CLIENT_ANSWERS_RULES } = await import('./migrations.js');
  const { DEPOSIT_RULE } = await import('./depositRule.js');
  const first = CLIENT_ANSWERS_RULES.find((x) => x.key === 'payment_terms');
  let tr = {};
  try { tr = JSON.parse(row.site_tr || '{}') || {}; } catch { /* переводов нет */ }
  const same = row.body.trim() === first.ru.body;
  const next = (lang, was, orig) => (was.trim() === orig || !was.trim() ? PAYMENT_TERMS[lang] : was.includes(DEPOSIT_RULE[lang]) ? was : `${was.trim()} ${DEPOSIT_RULE[lang]}`);
  const body = same ? PAYMENT_TERMS.ru : next('ru', row.body, first.ru.body);
  for (const lang of ['en', 'th', 'zh']) tr[lang] = { title: tr[lang]?.title || first[lang].title, body: next(lang, tr[lang]?.body || '', first[lang].body) };
  const { kbSave } = await import('./kb.js');
  await kbSave(FIXER, { id: row.id, icon: row.icon, title: row.title, body, client: row.for_client, staff: row.for_staff, site: row.for_site, section: row.section, tr });
  db.setSetting(FLAG, `done ${new Date(now).toISOString()}: ${same ? 'replaced' : 'added'}`);
  console.log(`One-off: company rule «How to pay» — no deposit by rouble transfer (${same ? 'replaced' : 'added to the edited text'})`);
}

/**
 * Доставка и забор — только по Пхукету (решение владельца 02.01.2027): правило «Панган, Самуи и другие острова» разрешало
 * «по запросу». Текст с тех пор правили в портале — дописываем, а не заменяем. Слова ответов проверяет deliveryZone.js.
 */
export async function zoneRule906(now = Date.now()) {
  const FLAG = 'fix:delivery-zone-906';
  if (db.getSetting(FLAG)) return;
  const row = db.raw.prepare("SELECT * FROM kb_items WHERE key = 'islands_terms'").get();
  if (!row) { db.setSetting(FLAG, `done ${new Date(now).toISOString()}: no rule`); return; }
  const { CLIENT_ANSWERS_RULES } = await import('./migrations.js');
  const { ZONE_RULE, zoneFlaws } = await import('./deliveryZone.js');
  const rule = CLIENT_ANSWERS_RULES.find((x) => x.key === 'islands_terms');
  let tr = {};
  try { tr = JSON.parse(row.site_tr || '{}') || {}; } catch { /* переводов нет */ }
  const same = row.updated_by === 'система';
  const next = (lang, was) => (same || !was.trim() ? rule[lang].body : was.includes(ZONE_RULE[lang]) ? was : `${zoneFlaws(was).reduce((s, x) => s.replace(x.sentence, ''), was).trim()} ${ZONE_RULE[lang]}`.trim());
  const body = next('ru', row.body);
  for (const lang of ['en', 'th', 'zh']) tr[lang] = { title: tr[lang]?.title || rule[lang].title, body: next(lang, tr[lang]?.body || '') };
  const { kbSave } = await import('./kb.js');
  await kbSave(FIXER, { id: row.id, icon: row.icon, title: row.title, body, client: row.for_client, staff: row.for_staff, site: row.for_site, section: row.section, tr });
  db.setSetting(FLAG, `done ${new Date(now).toISOString()}: ${same ? 'replaced' : 'added'}`);
  console.log(`One-off: company rule «Islands» — delivery in Phuket only (${same ? 'replaced' : 'added to the edited text'})`);
}

/**
 * Телефон для перевода рублей по СБП — к уже внесённой карте (владелец прислал 02.01.2027). Номер запечатан: он только на сервере.
 * Телефон уже внесли в портале — не трогаем. Кто ждал этот номер, получит его: вопросы о нём закрывает то же действие пульта.
 */
export async function sbpPhone906(file = new URL('./sealed/sbp906.txt', import.meta.url), now = Date.now()) {
  const FLAG = 'fix:sbp-phone-906';
  if (db.getSetting(FLAG)) return;
  let data;
  try { data = JSON.parse(openSealed(fs.readFileSync(file, 'utf8').trim())); } catch (err) {
    console.log(`One-off: the phone for rouble transfers is not for this server (${err.message})`);
    return;
  }
  const ap = await import('./autopilot.js');
  const had = ap.requisites().rub;
  let what = had?.phone ? 'already there' : had ? 'added' : 'no rouble details yet';
  if (had && !had.phone) {
    const change = ap.saveRequisites('rub', { ...had, phone: data.phone }, FIXER);
    if (change) await ap.tellRequisites(change);
    else what = 'not changed';
  }
  // Клиент уже ждёт этот номер: отвечаем тем же действием, что и кнопка пульта
  const { liveEvents } = await import('./apEvents.js');
  const waiting = ap.requisites().rub?.phone ? liveEvents().filter((e) => e.kind === 'sbp') : [];
  if (waiting.length) {
    const { decideOnPult } = await import('./apAlerts.js');
    for (const e of waiting) await decideOnPult(e.id, { act: 'sbp', value: `own:${ap.requisites().rub.phone}` }, FIXER).catch((err) => console.error('One-off: SBP answer not sent:', err.message));
  }
  db.setSetting(FLAG, `done ${new Date(now).toISOString()}: ${what}`);
  console.log(`One-off: phone for rouble transfers — ${what}`);
}

/**
 * Ответы владельца на вопросы диспетчера (02.01.2027), разово и зашифровано: в них телефоны клиентов. Каждый шаг — только если
 * дело ещё не решили без нас: повторный запуск и новый ответ клиента ничего не испортят.
 *  - release: «пропусти» — Охранник отпускает разговор, бот сам отвечает на пропущенное;
 *  - polite: «вежливо ответь или просто закрой» — готовый вежливый ответ; не ушёл — карточка просто закрывается;
 *  - cancel: клиент взял технику в другом месте — бронь снята с отчётом в группу, вопросы о нём закрыты;
 *  - settled: дело решено раньше — вопросы закрыты, заявка завершена;
 *  - keep, until: обмена не будет — аренда до дня, который уже оплачен;
 *  - drop: брони, по которым выдачи не будет, уходят с табло без сообщений.
 */
export async function ownerAnswers904(file = new URL('./sealed/answers904.txt', import.meta.url), now = Date.now(), wait = { times: 20, ms: 15000 }) {
  const FLAG = 'fix:owner-answers-904';
  if (db.getSetting(FLAG)) return;
  let data;
  try { data = JSON.parse(openSealed(fs.readFileSync(file, 'utf8').trim())); } catch (err) {
    console.log(`One-off: the owner's answers are not for this server (${err.message})`);
    return;
  }
  // Сразу после выкатки WhatsApp ещё подключается: ждём до пяти минут, иначе вежливый ответ не уйдёт
  const { wabotStatus } = await import('./wabot.js');
  for (let i = 0; i < wait.times && !wabotStatus().connected; i++) await new Promise((r) => { setTimeout(r, wait.ms); });
  // Отметка — до сообщений клиентам: сбой на середине не должен отправить их второй раз
  db.setSetting(FLAG, `started ${new Date(now).toISOString()}`);
  const WHO = { email: null, name: 'Администратор' };
  const [{ closeEvent, liveEvents }, tasks, desk, { closeRequestQuiet }] = await Promise.all([import('./apEvents.js'), import('./apTasks.js'), import('./desk.js'), import('./requestDeals.js')]);
  const done = [];
  const step = async (name, run) => { try { done.push(`${name}: ${await run()}`); } catch (err) { done.push(`${name}: failed (${err.message})`); } };
  const openCases = (key) => db.raw.prepare("SELECT id, trust, state FROM disp_cases WHERE state IN ('ask', 'call') AND (chat_key = ? OR card = ?) ORDER BY id").all(key, `c:${key}`);
  const closeTalk = (key, answer) => {
    let n = 0;
    for (const t of db.raw.prepare("SELECT id FROM ap_tasks WHERE card = ? AND state IN ('wait', 'answered', 'taken')").all(`c:${key}`)) { tasks.closeTask(t.id, WHO, 'off'); n += 1; }
    for (const e of liveEvents().filter((x) => x.chatKey === key)) { closeEvent(e.id, { by: WHO.name, answer }); n += 1; }
    return n;
  };
  if (data.release) {
    await step('guard', async () => {
      const { guardState, decide } = await import('./botGuard.js');
      const stop = guardState(data.release.chat, now);
      if (stop?.state !== 'held') return 'already decided';
      decide(data.release.chat, 'release', WHO, now);
      const { chatByKey, heldBy } = await import('./botChats.js');
      const chat = chatByKey(data.release.chat);
      // Кнопка «Пропустить» отдаёт боту только свежее (3 часа), а выкатка может быть позже: берём написанное за сутки после остановки
      const said = db.raw.prepare("SELECT text FROM bot_messages WHERE chat_key = ? AND who = 'client' AND at > ? AND deleted_at IS NULL AND text <> '' ORDER BY id DESC LIMIT 3")
        .all(data.release.chat, new Date(Math.max(Date.parse(stop.at), now - 24 * 3600000)).toISOString()).map((m) => m.text).reverse().join('\n');
      if (!chat || heldBy(data.release.chat) || !said) return 'released, nothing to answer';
      return (await (await import('./apPickup.js')).replayChat(chat, said)) ? 'released, the bot answers' : 'released, the bot does not answer';
    });
  }
  if (data.polite) {
    await step('polite', async () => {
      const { chat, request, note, text } = data.polite;
      // Тревога ещё горит — клиенту никто не ответил. Текст готовый, на его языке: без переводчика ушёл бы русский
      const e = liveEvents().find((x) => x.chatKey === chat && x.kind === 'promise');
      const said = e ? await (await import('./apAlerts.js')).decideOnPult(e.id, { act: 'answer', value: `own:${text}` }, WHO) : null;
      const sent = Boolean(said && !said.keep);
      if (!sent) (await import('./botChats.js')).markNoReply(chat, WHO, note);
      const n = closeTalk(chat, note);
      return `${sent ? 'answered' : 'closed without a message'}, closed ${n}, request ${closeRequestQuiet(request, { stage: 'lost', reason: 'other', note, by: WHO.name })}`;
    });
  }
  if (data.cancel) {
    await step('cancel', async () => {
      const { chat, plate, from, tail, request, note, group } = data.cancel;
      const c = (await import('./deals.js')).bookingCards(now).find((x) => x.from === from && ['planned', 'waiting', 'missed'].includes(x.state)
        && String(x.parts.at(-1)?.v?.plate || '').replace(/\D/g, '') === plate && String(x.client?.phone || '').replace(/\D/g, '').endsWith(tail));
      if (c) {
        await (await import('./analystBookingAnswer.js')).closeBooking(c, { code: 'refused', comment: group, refund: { mode: 'kept' } }, { staff: { email: null, name: 'Portal' }, quiet: false }, now);
      }
      for (const x of openCases(chat)) if (x.state === 'ask') await desk.answerCase(x.id, 'no', WHO, { now });
      const n = closeTalk(chat, note);
      return `booking ${c ? 'cancelled' : 'not found'}, closed ${n}, request ${closeRequestQuiet(request, { stage: 'lost', reason: 'other', note, by: WHO.name })}`;
    });
  }
  if (data.settled) {
    await step('settled', async () => {
      const { chat, request, note } = data.settled;
      const n = closeTalk(chat, note);
      return `closed ${n}, request ${closeRequestQuiet(request, { stage: 'done', note, by: WHO.name })}`;
    });
  }
  if (data.keep) {
    // Обмена не будет: клиент остаётся на своей технике. Срок аренды — до дня, который он уже оплатил
    await step('keep', async () => {
      const { chats, plate, tail, until, request, note } = data.keep;
      const { statusHistories, getStatusFix, setStatusFix } = await import('./vehicleStatus.js');
      const rent = statusHistories(now).get(plate)?.rent;
      const ref = rent?.src === 'group' && String(rent.contact?.phone || '').replace(/\D/g, '').endsWith(tail) ? `group:${rent.ref}` : null;
      if (ref) {
        const old = getStatusFix(ref);
        setStatusFix(ref, { from: old?.date_from || null, to: until, clientName: old?.client_name || '', clientPhone: old?.client_phone || '' }, WHO);
      }
      let n = chats.reduce((sum, chat) => sum + closeTalk(chat, note), 0);
      for (const e of liveEvents().filter((x) => x.plate === plate && ['noreturn', 'late', 'noanswer'].includes(x.kind))) { closeEvent(e.id, { by: WHO.name, answer: note }); n += 1; }
      return `${ref ? `rental until ${until}` : 'rental not found'}, closed ${n}, request ${closeRequestQuiet(request, { stage: 'done', note, by: WHO.name })}`;
    });
  }
  // Лишние брони на табло: выдачи по ним не будет (замена не понадобилась, предоплату вернули). Клиенту и в группу — ничего
  for (const d of data.drop || []) {
    await step(`drop ${d.num}`, async () => {
      const c = (await import('./deals.js')).bookingCards(now).find((x) => x.num === d.num && x.from === d.from && ['planned', 'waiting', 'missed'].includes(x.state)
        && String(x.parts.at(-1)?.v?.plate || '') === d.plate);
      if (!c) return 'not found';
      await (await import('./analystBookingAnswer.js')).closeBooking(c, { code: 'other', comment: d.note, refund: { mode: d.refund } }, { staff: WHO, quiet: true }, now);
      return 'removed';
    });
  }
  // Клиент остаётся на первой технике до конца оплаченного срока: ссылка на отчёт должна совпасть — чужую аренду не продлеваем
  for (const d of data.until || []) {
    await step(`until ${d.plate}`, async () => {
      const { statusHistories, getStatusFix, setStatusFix } = await import('./vehicleStatus.js');
      const rent = statusHistories(now).get(d.plate)?.rent;
      if (rent?.src !== 'group' || rent.ref !== d.ref || rent.until >= d.to) return 'not needed';
      const ref = `group:${rent.ref}`, old = getStatusFix(ref);
      setStatusFix(ref, { from: old?.date_from || null, to: d.to, clientName: old?.client_name || '', clientPhone: old?.client_phone || '' }, WHO);
      // Пересадки не было: весь срок и все деньги отчёта — у этой техники, у второй движения денег нет
      const row = d.only && db.raw.prepare('SELECT data FROM wa_messages WHERE id = ?').get(d.ref);
      if (row) {
        const x = JSON.parse(row.data || '{}');
        x.plates = (x.plates || []).filter((p) => p.role !== 'later');
        if (x.fields) { delete x.fields.blocks; x.fields.to = d.to; }
        db.raw.prepare('UPDATE wa_messages SET data = ? WHERE id = ?').run(JSON.stringify(x), d.ref);
        db.raw.prepare("DELETE FROM wa_message_plates WHERE message_id = ? AND role = 'later'").run(d.ref);
      }
      return d.to;
    });
  }
  (await import('./fleet.js')).invalidateFleet();
  (await import('./pult.js')).dropPultCache();
  db.setSetting(FLAG, `done ${new Date(now).toISOString()}: ${done.join('; ')}`);
  console.log(`One-off: owner's answers — ${done.join('; ')}`);
}

/**
 * 🛵 Lambretta V200 не предлагаем, пока не подтвердили техсостояние (владелец 02.01.2027: «и в комбо их не включать»): запрет без даты
 * для бота, сайта, агентов и комбо (saleStop.js). Уже записанные брони не трогаем. Снимают на пульте: «Весь парк» → «Не продаём».
 */
export async function pauseLambretta908(now = Date.now()) {
  const FLAG = 'fix:pause-lambretta-908';
  if (db.getSetting(FLAG)) return;
  const { stopSale, isPaused } = await import('./saleStop.js');
  const model = 'Lambretta V200', was = isPaused(model, now);
  if (!was) stopSale({ model, until: null, why: 'техсостояние не подтверждено' }, FIXER, now);
  (await import('./publicApi.js')).resetCatalog();
  (await import('./fleet.js')).invalidateFleet();
  db.setSetting(FLAG, `done ${new Date(now).toISOString()}: ${was ? 'already paused' : 'paused'}`);
}

/**
 * Предел ИИ-диспетчера на время испытаний — 2 $ в день (владелец 02.01.2027; desk.js DAY_USD): месячного предела 30 $ хватило бы
 * на полмесяца. 60 $, общий предел — больше на столько же. Владелец уже поставил своё число — не трогаем.
 */
const DESK_MONTH_TEST = 60;
export async function deskBudget910(now = Date.now()) {
  const FLAG = 'fix:desk-budget-910';
  if (db.getSetting(FLAG) || !String(db.getSetting('fix:desk-budget-896') || '').startsWith('done')) return;
  const was = Number(db.getSetting('ai.bot.dispatcher.budget_usd')) || 0;
  const total = Number(db.getSetting('ai_limit_usd')) || 0;
  const more = was === DESK_MONTH_NOW ? DESK_MONTH_TEST - DESK_MONTH_NOW : 0;
  if (more) db.setSetting('ai.bot.dispatcher.budget_usd', String(DESK_MONTH_TEST));
  if (more && total > 0) db.setSetting('ai_limit_usd', String(total + more));
  db.setSetting(FLAG, `done ${new Date(now).toISOString()}: ai budget ${was} -> ${was + more}, total ${total} -> ${total > 0 ? total + more : total}`);
  console.log(`One-off: AI dispatcher budget ${was} -> ${was + more} $ a month while testing`);
}

/**
 * Решения владельца по клиентам 02.01.2027 (#897) и выдачи, о которых в группу не написали (#913). Тексты, чаты и клиенты — в
 * запечатанном файле. Каждый шаг сам по себе:
 *  - polite: готовый ответ на языке клиента, только если тревога «ждёт менеджера» ещё горит (иначе ему уже ответили);
 *    request с close — заявка закрыта, без него клиент может согласиться, и она остаётся;
 *  - settled: дело решено без нас — тревоги, задания и вопросы диспетчера закрыты, клиенту ничего;
 *  - issued: техника у клиента по броне, а отчёта «Rented» нет (фото и «All ok» с рабочего телефона) — аренда до конца брони.
 *    Иначе через три дня Аналитик закрыл бы бронь как не выданную, и технику продали бы второй раз.
 */
export async function ownerAnswers913(file = new URL('./sealed/answers913.txt', import.meta.url), now = Date.now(), wait = { times: 20, ms: 15000 }) {
  const FLAG = 'fix:owner-answers-913';
  if (db.getSetting(FLAG)) return;
  let data;
  try { data = JSON.parse(openSealed(fs.readFileSync(file, 'utf8').trim())); } catch (err) {
    console.log(`One-off: the owner's answers are not for this server (${err.message})`);
    return;
  }
  const { wabotStatus } = await import('./wabot.js');
  for (let i = 0; i < wait.times && !wabotStatus().connected; i++) await new Promise((r) => { setTimeout(r, wait.ms); });
  db.setSetting(FLAG, `started ${new Date(now).toISOString()}`);   // до сообщений клиентам: второй раз не отправим
  const WHO = { email: null, name: 'Администратор' };
  const [{ closeEvent, liveEvents }, tasks, desk, { closeRequestQuiet }] = await Promise.all([import('./apEvents.js'), import('./apTasks.js'), import('./desk.js'), import('./requestDeals.js')]);
  const done = [];
  const step = async (name, run) => { try { done.push(`${name}: ${await run()}`); } catch (err) { done.push(`${name}: failed (${err.message})`); } };
  const closeTalk = async (key, answer) => {
    for (const x of db.raw.prepare("SELECT id FROM disp_cases WHERE state = 'ask' AND (chat_key = ? OR card = ?) ORDER BY id").all(key, `c:${key}`)) await desk.answerCase(x.id, 'no', WHO, { now });
    let n = 0;
    for (const t of db.raw.prepare("SELECT id FROM ap_tasks WHERE card = ? AND state IN ('wait', 'answered', 'taken')").all(`c:${key}`)) { tasks.closeTask(t.id, WHO, 'off'); n += 1; }
    for (const e of liveEvents().filter((x) => x.chatKey === key)) { closeEvent(e.id, { by: WHO.name, answer }); n += 1; }
    return n;
  };
  const closeRequest = (x) => (x.close ? closeRequestQuiet(x.request, { stage: x.close, reason: x.close === 'lost' ? 'other' : undefined, note: x.note, by: WHO.name }) : 'stays open');
  // Выдачи — первыми: они не зависят от связи, и до полуночи их ждут брони
  for (const d of data.issued || []) {
    await step(`issued ${d.plate}`, async () => {
      const { statusHistories, addStatusEvent } = await import('./vehicleStatus.js');
      const tail = (p) => String(p || '').replace(/\D/g, '').slice(-8);
      const rent = statusHistories(now).get(d.plate)?.rent;
      if (rent) return tail(rent.contact?.phone) === tail(d.phone) ? 'already rented by this client' : 'rented by another client, not changed';
      addStatusEvent({ plate: d.plate }, { kind: 'rent', to: d.to, clientName: d.name, clientPhone: d.phone, note: d.note }, WHO, Date.parse(d.at));
      return `until ${d.to}`;
    });
  }
  for (const p of data.polite || []) {
    await step(`answer ${p.request}`, async () => {
      const e = liveEvents().find((x) => x.chatKey === p.chat && x.kind === 'promise');
      const said = e ? await (await import('./apAlerts.js')).decideOnPult(e.id, { act: 'answer', value: `own:${p.text}` }, WHO) : null;
      const n = await closeTalk(p.chat, p.note);
      return `${said && !said.keep ? 'answered' : 'no message, already answered'}, closed ${n}, request ${closeRequest(p)}`;
    });
  }
  for (const s of data.settled || []) await step(`settled ${s.request}`, async () => `closed ${await closeTalk(s.chat, s.note)}, request ${closeRequest(s)}`);
  (await import('./fleet.js')).invalidateFleet();
  (await import('./pult.js')).dropPultCache();
  db.setSetting(FLAG, `done ${new Date(now).toISOString()}: ${done.join('; ')}`);
  console.log(`One-off: owner's answers of 2 January — ${done.join('; ')}`);
}

/**
 * Статусы техники по перепискам рабочего телефона (владелец 02.01.2027, #915): курьеры и менеджер пишут о возврате лично, а в группу –
 * нет, и портал считает машину в аренде. Клиенты и основания — в запечатанном файле. Каждый шаг сам по себе и только если в портале
 * всё ещё так, как было при сверке; деньги не трогаем, клиентам и в группы — ничего:
 *  - returned: аренда этого клиента открыта → возврат в названное время;
 *  - trips: выдали и вернули, а в портале осталась бронь;
 *  - until: клиент ездит дальше, срок договорили лично;
 *  - moved: бронь начнётся позже, до этого клиент на другой технике (её держим за ним, если она свободна);
 *  - replaced: вместо забронированной клиент уже ездит на другой технике → бронь закрыта, предоплата осталась в его аренде;
 *  - repair: новый срок ремонта со слов механика;
 *  - pause: техника у человека без даты возврата — модель не предлагать, пока владелец не разрешит.
 */
export async function statusesByPhone915(file = new URL('./sealed/phone915.txt', import.meta.url), now = Date.now()) {
  const FLAG = 'fix:statuses-by-phone-915';
  if (db.getSetting(FLAG)) return;
  let data;
  try { data = JSON.parse(openSealed(fs.readFileSync(file, 'utf8').trim())); } catch (err) {
    console.log(`One-off: statuses from the work phone are not for this server (${err.message})`);
    return;
  }
  const WHO = { email: null, name: 'Рабочий телефон' };
  const done = [];
  const step = async (name, run) => { try { done.push(`${name}: ${await run()}`); } catch (err) { done.push(`${name}: failed (${err.message})`); } };
  const tail = (p) => String(p || '').replace(/\D/g, '').slice(-8);
  const nick = (v) => String(v || '').replace(/^.*@/, '').trim().toLowerCase();
  const state = (plate) => statusHistories(now).get(keyOf(plate));
  const isHis = (x, d) => [x?.client, x?.contact].some((c) => c && ((d.phone && tail(c.phone) === tail(d.phone)) || (d.nick && nick(c.name) === nick(d.nick))));
  for (const d of data.returned || []) {
    await step(`returned ${d.plate}`, () => {
      const rent = state(d.plate)?.rent;
      if (!rent) return 'already returned';
      if (!isHis(rent, d) || rent.start >= Date.parse(d.at)) return 'another rental, not changed';
      addStatusEvent({ plate: d.plate }, { kind: 'free', note: d.note }, WHO, Date.parse(d.at));
      return 'done';
    });
  }
  for (const d of data.trips || []) {
    await step(`trip ${d.plate}`, () => {
      const st = state(d.plate);
      if (st?.rent) return 'rented now, not changed';
      if (!st?.bookings.some((b) => isHis(b, d))) return 'no such booking';
      addStatusEvent({ plate: d.plate }, { kind: 'rent', to: d.to, clientName: d.name, clientPhone: d.phone, note: d.note }, WHO, Date.parse(d.from));
      addStatusEvent({ plate: d.plate }, { kind: 'free', note: d.note }, WHO, Date.parse(d.at));
      return 'issued and returned';
    });
  }
  for (const d of data.until || []) {
    await step(`until ${d.plate}`, () => {
      const rent = state(d.plate)?.rent;
      if (!rent || rent.src !== 'group' || !isHis(rent, d)) return 'another rental, not changed';
      if (rent.until && rent.until >= d.to) return `already ${rent.until}`;
      const ref = `group:${rent.ref}`, old = getStatusFix(ref);
      setStatusFix(ref, { from: old?.date_from || null, to: d.to, clientName: old?.client_name || '', clientPhone: old?.client_phone || '' }, WHO);
      return d.to;
    });
  }
  for (const d of data.moved || []) {
    await step(`booking ${d.plate}`, () => {
      const b = state(d.plate)?.bookings.find((x) => x.src === 'group' && x.from === d.was && isHis(x, d));
      if (!b) return 'no such booking, not changed';
      const o = d.meanwhile, st = state(o.plate);
      if (st?.rent || st?.bookings.some((x) => x.from < o.to && x.to > o.from)) return `${o.plate} is busy, not changed`;
      setStatusFix(`group:${b.ref}`, { from: d.from, to: b.to, clientName: b.client?.name || b.contact?.name || '', clientPhone: b.client?.phone || b.contact?.phone || '' }, WHO);
      addStatusEvent({ plate: o.plate }, { kind: 'reserve', from: o.from, to: o.to, clientName: d.name, clientPhone: d.phone, note: d.note }, WHO, now);
      return `from ${d.from}, ${o.plate} ${o.from}…${o.to}`;
    });
  }
  for (const d of data.replaced || []) {
    await step(`replaced ${d.plate}`, async () => {
      if (!isHis(state(d.now)?.rent, d)) return `no rental of ${d.now}, not changed`;
      const { bookingCards, invalidateDeals } = await import('./deals.js');
      invalidateDeals();
      const c = bookingCards(now).find((x) => x.from === d.from && ['planned', 'waiting', 'missed'].includes(x.state)
        && keyOf(x.parts.at(-1)?.v?.plate) === keyOf(d.plate) && isHis(x, d));
      if (!c) return 'no such booking';
      await (await import('./analystBookingAnswer.js')).closeBooking(c, { code: 'other', comment: d.note, refund: { mode: 'moved' } }, { staff: WHO, quiet: true }, now);
      return 'closed';
    });
  }
  for (const d of data.repair || []) {
    await step(`repair ${d.plate}`, () => {
      const v = listVehicles().find((x) => keyOf(x.plate) === keyOf(d.plate));
      if (v?.repair !== 'in_repair' || (v.repairUntil && v.repairUntil >= d.until)) return 'not changed';
      setRepair(v.id, 'in_repair', WHO.name, d.until);
      return d.until;
    });
  }
  const { stopSale, isPaused } = await import('./saleStop.js');
  for (const d of data.pause || []) await step(`pause ${d.model}`, () => (isPaused(d.model, now) ? 'already' : (stopSale({ model: d.model, until: null, why: d.why }, WHO, now), 'done')));
  (await import('./publicApi.js')).resetCatalog();
  (await import('./fleet.js')).invalidateFleet();
  (await import('./pult.js')).dropPultCache();
  db.setSetting(FLAG, `done ${new Date(now).toISOString()}: ${done.join('; ')}`);
  console.log(`One-off: vehicle statuses from the work phone — ${done.join('; ')}`);
}

/**
 * Год выпуска и пробег в карточках (решение владельца 02.01.2027, #916). Год – модельный, точность ± год: со слов менеджера или по
 * такой же машине с известным годом. Книжка потом запишет точный сама. Пробег – последний из отчёта или с фото панели: только если
 * в карточке всё ещё прежнее число (у 3114 опечатка 140 924 вместо 100 924: за месяц до неё было 100 098; у 7032 стояло чужое).
 */
const MODEL_YEARS_916 = {
  2018: ['421', '7046', '7051', '7400', '9245'],
  2022: ['1367', '1891', '3682', '3683', '3782', '4329', '5129', '6131', '6594', '8444', '7323', '715', '8209', '1124', '1174', '181', '284', '6391', '7032', '7037', '7376', '7980'],
  2023: ['5951', '3954'],
  2024: ['5811'],
  2026: ['9321']
};
const KM_916 = [['5423', 36784, 39442], ['3114', 140924, 100924], ['6131', 29170, 65281], ['1338', 212035, 215578], ['2474', 141629, 142107], ['3652', 23522, 23732], ['6164', null, 15992], ['1124', null, 43789], ['1174', null, 31045], ['7032', 36252, 13736], ['7046', null, 47991], ['6107', null, 5820], ['1764', 24841, 25710]];
export async function yearsAndKm916(now = Date.now()) {
  const FLAG = 'fix:years-km-916';
  if (db.getSetting(FLAG)) return;
  const cars = new Map(listVehicles().map((v) => [keyOf(v.plate), v]));
  const years = Object.entries(MODEL_YEARS_916).flatMap(([y, plates]) => plates.filter((p) => cars.has(keyOf(p)) && setModelYear(cars.get(keyOf(p)).id, y, 'ai:analyst')));
  const km = KM_916.filter(([p, was, next]) => {
    const v = cars.get(keyOf(p));
    return v && (v.mileage ?? null) === was && setVehicleField(v.id, 'mileage', next, 'ai:analyst');
  }).map(([p]) => p);
  (await import('./fleet.js')).invalidateFleet();
  db.setSetting(FLAG, `done ${new Date(now).toISOString()}: years ${years.length}, mileage ${km.join(', ') || 'none'}`);
  console.log(`One-off: model years ${years.length}, mileage ${km.join(', ') || 'none'}`);
}

/**
 * Honda CB500F 5403 снова предлагаем (решение владельца 02.01.2027): байк стоит на другой парковке, на нём ездит знакомая и сдаст его,
 * как только найдётся клиент. Перед выдачей его надо забрать, поэтому пометка – в карточке техники.
 */
export async function allowCb500f916(now = Date.now()) {
  const FLAG = 'fix:allow-cb500f-916';
  if (db.getSetting(FLAG)) return;
  const opened = (await import('./saleStop.js')).allowSale('Honda CB500F', now);
  const v = listVehicles().find((x) => keyOf(x.plate) === '5403');
  const note = 'Стоит на другой парковке, ездит знакомая. Есть клиент – она сдаёт байк: забрать и проверить до выдачи.';
  if (v && !String(v.comment || '').trim()) db.raw.prepare('UPDATE fleet_vehicles SET comment = ?, updated_at = ?, updated_by = ? WHERE id = ?').run(note, new Date(now).toISOString(), 'ai:analyst', v.id);
  (await import('./publicApi.js')).resetCatalog();
  (await import('./fleet.js')).invalidateFleet();
  db.setSetting(FLAG, `done ${new Date(now).toISOString()}: ${opened ? 'on sale' : 'was on sale'}`);
  console.log(`One-off: Honda CB500F is ${opened ? 'on sale again' : 'already on sale'}`);
}

/**
 * Дополнения владельца по парку, 02.01.2027. Две единицы стоят не у офиса, но сдаются: место записываем стоянкой – тогда «Обзор» сам
 * предупредит за два дня до брони, что технику надо привезти, а проверка парка не посчитает её пропавшей. Три мотоцикла надолго
 * в ремонте: срок ремонта – до конца января, раньше их не предлагаем. Чужую отметку (техника уже из ремонта) не трогаем.
 */
const PLACES_916 = [
  { plate: '5423', name: 'У Алексея / Alexey', person: 'Алексей', note: 'Удалённая парковка. Есть клиент – попросить Алексея привезти заранее.' },
  { plate: '5403', name: 'У знакомой / friend', person: '', note: 'Ездит знакомая. Есть клиент – она сдаёт байк: забрать и проверить до выдачи.' }
];
const REPAIR_916 = ['6267', '4165', '5185'];
const REPAIR_TILL_916 = '2027-01-31';
export async function parkNotes916(now = Date.now()) {
  const FLAG = 'fix:park-notes-916';
  if (db.getSetting(FLAG)) return;
  const { listParkings, saveParking } = await import('./parkings.js');
  const done = [];
  for (const p of PLACES_916) {
    const v = listVehicles().find((x) => keyOf(x.plate) === p.plate);
    if (!v || v.parkingId) continue;
    const place = listParkings().find((x) => x.name === p.name && !x.archived) || saveParking({ name: p.name, person: p.person, note: p.note, inUse: true, leadHours: 24 }, 'ai:analyst');
    if (setVehicleParking(v.id, place.id, 'ai:analyst')) done.push(`#${p.plate} place`);
  }
  for (const plate of REPAIR_916) {
    const v = listVehicles().find((x) => keyOf(x.plate) === plate);
    if (!v || v.repair !== 'in_repair' || String(v.repairUntil || '') >= REPAIR_TILL_916) continue;
    setRepair(v.id, 'in_repair', 'ai:analyst', REPAIR_TILL_916);
    done.push(`#${plate} repair`);
  }
  invalidateStatuses();
  (await import('./publicApi.js')).resetCatalog();
  (await import('./fleet.js')).invalidateFleet();
  db.setSetting(FLAG, `done ${new Date(now).toISOString()}: ${done.join(', ') || 'nothing to change'}`);
  console.log(`One-off: park notes – ${done.join(', ') || 'nothing to change'}`);
}

/**
 * Вечер 02.01.2027: владелец увидел в офисе Honda X-ADV 750 3954 и Honda Forza 300 7051, отчётов о возврате в группе нет.
 *  - 3954: аренда кончалась в этот день, её забрали курьером – возврат этим днём. Бронь со следующего дня не трогаем;
 *  - 7051: аренда закрыта раньше (#915), на табло она висела выдачей «сегодня» – пересадкой из отчёта о CBR500R 5145. Байк стоит в офисе,
 *    значит, сегодня не выдали: начало её брони – завтра. Отчёт и аренду 5145 не трогаем, по ним решает владелец;
 *  - у 7051 чёрно-серый пластик, а фото модели снято с жёлтой 7046: своё фото и цвет – в карточки.
 */
export async function inOffice919(now = Date.now()) {
  const FLAG = 'fix:in-office-919';
  if (db.getSetting(FLAG)) return;
  const WHO = { email: null, name: 'Владелец (фото из офиса)' };
  const DAY = '2027-01-02', NEXT = '2027-01-03';
  const done = [];
  const state = (plate) => statusHistories(now).get(plate);
  const rent = state('3954')?.rent;
  if (rent?.until === DAY && rent.start < Date.parse(`${DAY}T00:00:00+07:00`)) {
    addStatusEvent({ plate: '3954' }, { kind: 'free', note: 'Забрали 02.01, стоит в офисе – фото владельца. За забор 500 ฿ клиент ещё не прислал' }, WHO, Date.parse(`${DAY}T18:00:00+07:00`));
    done.push('#3954 returned');
  }
  const swap = state('7051'), cbr = state('5145')?.rent;
  const b = swap?.rent ? null : swap?.bookings.find((x) => x.src === 'group' && x.from === DAY && x.to > NEXT && x.ref === cbr?.ref);
  if (b && !getStatusFix(`group:${b.ref}:7051`)) {
    setStatusFix(`group:${b.ref}:7051`, { from: NEXT, to: b.to, clientName: b.client?.name || b.contact?.name || '', clientPhone: b.client?.phone || b.contact?.phone || '' }, WHO);
    done.push(`#7051 swap from ${NEXT}`);
  }
  const car = (plate) => listVehicles().find((v) => keyOf(v.plate) === plate);
  const forza = car('7051'), yellow = car('7046');
  if (forza && !forza.photo && setVehiclePhoto(forza.id, 'img/units/honda-forza-300-7051.webp', 'ai:analyst')) done.push('#7051 photo');
  if (forza && /^(black)?$/i.test(String(forza.color || '').trim()) && setVehicleField(forza.id, 'color', 'Black, grey', 'ai:analyst')) done.push('#7051 colour');
  if (yellow && !yellow.color && setVehicleField(yellow.id, 'color', 'Yellow, grey', 'ai:analyst')) done.push('#7046 colour');
  invalidateStatuses();
  (await import('./fleet.js')).invalidateFleet();
  (await import('./deals.js')).invalidateDeals();
  db.setSetting(FLAG, `done ${new Date(now).toISOString()}: ${done.join(', ') || 'nothing to change'}`);
  console.log(`One-off: vehicles in the office – ${done.join(', ') || 'nothing to change'}`);
}

/**
 * Сверка с Автопрокатом, «да» владельца 02.01.2027 (#920): брони и сроки, которые менеджер поменял только там, — в портал, чтобы без
 * Автопроката ничего не потерялось. Клиенты, даты и основания — в запечатанном файле. Деньги не трогаем, клиентам и в группы — ничего.
 * Каждый шаг сам по себе и только если в портале всё ещё так, как было при сверке:
 *  - move: бронь на свободную такую же технику; ring: перестановка по кругу (rearrangeBookings: или вся, или ничего);
 *  - until: другой конец аренды; pickup: как и когда забрать;
 *  - book: бронь, которой в портале нет; repair: ремонт до названного дня;
 *  - same: бронь Автопроката, которая в портале уже есть на другой технике, — держать её там незачем.
 */
export async function reconcile920(file = new URL('./sealed/reconcile920.txt', import.meta.url), now = Date.now()) {
  const FLAG = 'fix:reconcile-920';
  if (db.getSetting(FLAG)) return;
  let data;
  try { data = JSON.parse(openSealed(fs.readFileSync(file, 'utf8').trim())); } catch (err) {
    console.log(`One-off: the comparison is not for this server (${err.message})`);
    return;
  }
  const WHO = { email: null, name: 'Администратор' };
  const [{ rearrangeBookings }, { freeOnDates, ignoreWsBooking }, { getPortalSnapshot, portalSnapshotNow, invalidateFleet, plateKey }] = await Promise.all([import('./analystBookings.js'), import('./vehicleStatus.js'), import('./fleet.js')]);
  await getPortalSnapshot();
  const done = [];
  const step = async (name, run) => { try { done.push(`${name}: ${await run()}`); } catch (err) { done.push(`${name}: not changed (${[err.code || err.message, err.plate].filter(Boolean).join(' ')})`); } };
  const tail = (p) => String(p || '').replace(/\D/g, '').slice(-8);
  const moved = (list) => rearrangeBookings(list, WHO).map((x) => `${x.plate} → ${x.to}`).join(', ');
  for (const m of data.move || []) await step(`booking ${m.plate}`, () => moved([m]));
  if (data.ring?.length) await step('ring', () => moved(data.ring));
  for (const d of data.until || []) {
    await step(`until ${d.plate}`, async () => {
      const rent = statusHistories(now).get(keyOf(d.plate))?.rent;
      if (!rent || rent.src !== 'group' || rent.until !== d.was || tail(rent.client?.phone || rent.contact?.phone) !== tail(d.phone)) return 'another rental, not changed';
      const ref = `group:${rent.ref}`, old = getStatusFix(ref);
      setStatusFix(ref, { from: old?.date_from || null, to: d.to, clientName: old?.client_name || '', clientPhone: old?.client_phone || '' }, WHO);
      if (d.pickup) (await import('./returnPlan.js')).savePlan({ plate: d.plate, day: d.to, state: 'pickup', time: d.pickup.time, place: d.pickup.place, said: d.pickup.said, by_name: WHO.name });
      return d.to;
    });
  }
  for (const d of data.book || []) {
    await step(`new booking ${d.plate}`, () => {
      const car = (portalSnapshotNow()?.cars || []).find((c) => plateKey(c.plate) === plateKey(d.plate));
      if (!car) return 'no such vehicle';
      if (!freeOnDates(car, d.from, d.to)) return 'busy, not changed';
      addStatusEvent({ plate: car.plate }, { kind: 'reserve', from: d.from, to: d.to, clientName: d.name, clientPhone: d.phone, note: d.note }, WHO, now);
      return `${d.from}…${d.to}`;
    });
  }
  for (const d of data.repair || []) {
    await step(`repair ${d.plate}`, () => {
      const v = listVehicles().find((x) => keyOf(x.plate) === keyOf(d.plate));
      if (!v || (v.repair === 'in_repair' && v.repairUntil >= d.until) || statusHistories(now).get(keyOf(d.plate))?.rent) return 'not changed';
      setRepair(v.id, 'in_repair', WHO.name, d.until);
      return d.until;
    });
  }
  for (const d of data.same || []) await step(`same ${d.plate}`, () => { ignoreWsBooking(d.plate, d.from, d.to, WHO); return `${d.from}…${d.to}`; });
  // Вопросы, на которые сверка уже ответила: людей о них не спрашиваем
  let asked = 0;
  for (const key of data.questions || []) {
    const row = db.raw.prepare("SELECT id, deal FROM analyst_questions WHERE key = ? AND state IN ('queued', 'asked')").get(key);
    if (!row) continue;
    db.raw.prepare("UPDATE analyst_questions SET state = 'gone' WHERE id = ?").run(row.id);
    if (/^hyp:\d+$/.test(row.deal)) db.raw.prepare("UPDATE analyst_hypotheses SET state = 'gone', decided_at = ? WHERE id = ? AND state = 'open'").run(new Date(now).toISOString(), Number(row.deal.slice(4)));
    asked += 1;
  }
  invalidateStatuses();
  invalidateFleet();
  (await import('./publicApi.js')).resetCatalog();
  (await import('./deals.js')).invalidateDeals();
  (await import('./pult.js')).dropPultCache();
  db.setSetting(FLAG, `done ${new Date(now).toISOString()}: ${done.join('; ')}; questions ${asked}`);
  console.log(`One-off: records of the comparison — ${done.join('; ')}; questions closed: ${asked}`);
}

/**
 * Год выпуска у всей техники (решение владельца 02.01.2027, #921): «плюс-минус год погоды не делает», главное, чтобы бот отвечал сам.
 * Год — по фотографиям (поколение кузова, фары, панель приборов), по датам продаж модели в Таиланде и по серии номера; из двух
 * соседних годов берём младший. Год из книжки потом запишется сам. Год, который ввёл человек, не трогаем; заменяем только два
 * неверных из Автопроката: MG3 2474 (стоял 2016) и Ford Ranger 6109 (кузов с 2022 года, а стоял 2021).
 */
const MODEL_YEARS_921 = {
  2008: ['5891'],
  2018: ['2474', '3114', '5403', '8459'],
  2019: ['4407'],
  2020: ['5611', '5738', '6907', '8302'],
  2021: ['43', '1198', '3136', '3194', '5145', '5813', '9370'],
  2022: ['1193', '1788', '3652', '4165', '5185', '5187', '6164', '9346', '9546', '1752', '7133', '7135', '9563', '9564', '9565', '9567', '9569', '9574', '9575', '9576'],
  2023: ['276', '1839', '6109', '6267', '278', '4596', '4650', '5148', '5313', '6107', '7920', '1764', '1765', '1766'],
  2024: ['7105', '8125', '2กง 1455']
};
const WRONG_YEARS_921 = { 2474: '2016', 6109: '2021' };
export async function modelYears921(now = Date.now()) {
  const FLAG = 'fix:model-years-921';
  if (db.getSetting(FLAG)) return;
  const { plateKey, invalidateFleet } = await import('./fleet.js');
  const cars = new Map(listVehicles().map((v) => [plateKey(v.plate), v]));
  const set = (plate, year, instead = null) => { const v = cars.get(plateKey(plate)); return Boolean(v && setModelYear(v.id, year, 'ai:analyst', { instead })); };
  const years = Object.entries(MODEL_YEARS_921).flatMap(([y, plates]) => plates.filter((p) => set(p, y, WRONG_YEARS_921[p])));
  // С номером 1455 две единицы: скутер – выше, мотоцикл Ducati – здесь
  const duc = listVehicles().find((v) => v.plate === '1455' && v.type === 'motorcycle');
  if (duc && setModelYear(duc.id, '2022', 'ai:analyst')) years.push('1455');
  db.raw.prepare("UPDATE analyst_questions SET state = 'gone' WHERE deal = 'year' AND state IN ('queued', 'asked')").run();
  invalidateFleet();
  (await import('./publicApi.js')).resetCatalog();
  const left = listVehicles().filter((v) => !v.archived && !String(v.year || '').trim()).map((v) => v.plate);
  db.setSetting(FLAG, `done ${new Date(now).toISOString()}: years ${years.length}, without a year: ${left.join(', ') || 'none'}`);
  console.log(`One-off: model years by photos ${years.length}, without a year: ${left.join(', ') || 'none'}`);
}

/**
 * #923. Комбо с двумя заменами больше не делаем (решение владельца 02.01.2027). Планы, собранные раньше и ещё не оплаченные,
 * снимаем: сделку автопилота закрываем, заявку возвращаем в очередь. Дальше автопилот сам объясняет клиенту причину и предлагает
 * то, что свободно на весь срок (apPickup.js, с 9 до 21). Реквизиты уже отправлены или заявку ведёт человек – не трогаем.
 */
export async function comboOneSwap923(now = Date.now()) {
  const FLAG = 'fix:combo-one-923';
  if (db.getSetting(FLAG)) return;
  const { COMBO_MAX_SWAPS } = await import('./combo.js');
  const { dealOfRequest, put, AUTO_ID } = await import('./apDealStore.js');
  const { closeEvent, logEvent } = await import('./apEvents.js');
  const { botNote } = await import('./requestMerge.js');
  const local = new Date(now + 7 * 3600000);
  const today = local.toISOString().slice(0, 10);
  // Сегодня уже не выдать: офис закрывается в 19:00
  const start = local.getUTCHours() >= 18 ? new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10) : today;
  const done = [], left = [];
  for (const r of db.raw.prepare("SELECT * FROM requests WHERE combo IS NOT NULL AND archived_at IS NULL AND merged_into IS NULL AND date_to > ? AND status IN ('new', 'taken')").all(start)) {
    let parts = [];
    try { parts = JSON.parse(r.combo)?.segments || []; } catch { continue; }
    if (parts.length <= COMBO_MAX_SWAPS + 1) continue;
    const d = dealOfRequest(r.id);
    if ((r.status === 'taken' && r.taken_by_id !== AUTO_ID) || ['details', 'receipt', 'booked'].includes(d?.state)) { left.push(r.id); continue; }
    const why = 'в комбо было две замены, а делаем не больше одной';
    if (d && d.state !== 'off') { put(d, { state: 'off' }, { why }); closeEvent(`pay:${d.id}`, { answer: why }); }
    db.raw.prepare("UPDATE requests SET combo = NULL, free_units = NULL, estimate_thb = NULL, date_from = ?, status = 'new', taken_by_id = NULL, taken_by_name = NULL, taken_at = NULL WHERE id = ?")
      .run(r.date_from < start ? start : r.date_from, r.id);
    botNote(r.id, `Старый план снят: ${why}. Клиенту предложим то, что свободно на весь срок`);
    logEvent({ module: 'pay', kind: 'replan', title: `Заявка ${r.id}: план снят, ${why}`, requestId: r.id });
    done.push(r.id);
  }
  db.setSetting(FLAG, `done ${new Date(now).toISOString()}: ${done.join(', ') || 'none'}${left.length ? `; left as is: ${left.join(', ')}` : ''}`);
  console.log(`One-off: plans with two swaps removed: ${done.join(', ') || 'none'}${left.length ? `; left as is: ${left.join(', ')}` : ''}`);
}

const FIXES = [fixRequest47, mergeRequests48to50, presetAvatars, markRequest83Staff, glueRepeats, fixAnalystIssued, closeTestRequest82, fixPlate9534,
  fixBooking4039Parts, fixJolionPeak, rereadMultiBlockReports, adsAgentSource, agentCommission10, markRent198Agent, mergeAgentDuplicates75,
  fixAgentAdvance5257, markPartners434, linkAgentMarks437, reapplyBookingAnswers440, fixBooking3961Moved, restoreContacts475, fixTwoOrders479, fixOldTwoOrders483, archiveMoneyRequests484, fixSwap486, rereadReports488, forgetBotQuestions489, provenReports494, delivery1367Euro499, rental3961ToRequest107, reportQuestions514, aiLimit100, booking1788Note519, rent744November525, splitRent276On527, returnFiveRents528, inventoryQuestion550, stockCheck554, swapBookings558, portalTagPlates568, linkMoney575, rent4198Zero581, dupExpense3954, fixMileageScore616, fixMileage3652, askDebt3782, askCost188, returnExpenseNotes735, withdrawCostAsk188, cancelBooking9546On636, rent4198Reread643, wsStatusesToPortal643, correctionQuestions647, swap3954To284On654, twoCarsOrder660, requestSources663, catalogSpecs670, deposit9321Reread715, twin1455712, investorLedger716, olderRents828, investorSheets747, swapPlan752, taxDates753, splitRequest756, cashHistory778, closeIdea799, investorBuyout806, batteryVehicle817, investorClosings868, investorClosings886, autopilotOn884, deskOn893, deskBudget896, depositRule900, zoneRule906, sbpPhone906, ownerAnswers904, pauseLambretta908, deskBudget910, ownerAnswers913, statusesByPhone915, yearsAndKm916, allowCb500f916, parkNotes916, inOffice919, reconcile920, modelYears921, comboOneSwap923];
export const _oneOffFixes = FIXES;

/** after — что сделать, когда все правки внесены (таблицы инвесторов берут уже исправленные данные) */
export function startOneOffFixes(after = null) {
  setTimeout(async () => {
    for (const fix of FIXES) {
      try {
        await fix();
      } catch (err) {
        console.error(`One-off fix ${fix.name} failed:`, err.message);
      }
    }
    try { after?.(); } catch (err) { console.error('After the one-off fixes:', err.message); }
  }, START_DELAY_MS).unref?.();
}
