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

import * as db from './db.js';
import { config } from './config.js';
import { formatShortDate, rentalDays } from './format.js';
import { findAvailableModels } from './fleet.js';
import { mergeRequests } from './requestMerge.js';
import { telegramEnabled, sendMessage } from './telegram/api.js';
import { logOut } from './botChats.js';
import { activeStaff, setStaffAvatar } from './access.js';
import { gameRole } from './game.js';
import { cleanAvatar } from './avatars.js';
import { setRequestSender } from './staffSender.js';
import { glueOldRepeats } from './journal/journal.js';
import { invalidateStatuses } from './vehicleStatus.js';
import { checkoutTime } from './rentRules.js';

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
    const fit = (await findAvailableModels('car', main.date_from, main.date_to)).find((o) => String(o.model).trim().toLowerCase() === MODEL.toLowerCase());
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

const FIXES = [fixRequest47, mergeRequests48to50, presetAvatars, markRequest83Staff, glueRepeats, fixAnalystIssued, closeTestRequest82];
export const _oneOffFixes = FIXES;

export function startOneOffFixes() {
  setTimeout(async () => {
    for (const fix of FIXES) {
      try {
        await fix();
      } catch (err) {
        console.error(`One-off fix ${fix.name} failed:`, err.message);
      }
    }
  }, START_DELAY_MS).unref?.();
}
