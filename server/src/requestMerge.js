/**
 * ============================================================================
 * Один клиент — одна открытая заявка
 * ============================================================================
 * Клиента узнаём по переписке (тот же чат в Telegram или WhatsApp), по телефону
 * (последние 9 цифр) или по нику в Telegram. Открытая заявка — не в архиве, не
 * объединена с другой, за последние 30 дней и по этапу ещё не «В аренде»,
 * не «Завершена» и не «Отказ».
 *
 * Бот, когда клиент подтвердил бронь:
 *   - открыт вопрос клиента → вопрос становится заявкой (тот же номер), вопрос — в истории;
 *   - открыта бронь → клиент сам выбрал: «Заменить» (заявка обновляется, в истории
 *     «было → стало») или «Ещё одна машина» (вторая заявка со ссылкой на первую);
 *   - открытых нет → новая заявка.
 * Вопрос к менеджеру при открытой заявке — комментарием в неё, новой карточки нет.
 * В группе — не новая карточка, а «Заявка #N обновлена» ответом на её карточку.
 *
 * Портал: «🔗 Объединить» — присоединить дубль к этой заявке. Данные дубля
 * дополняют пустые поля, комментарии переезжают, дубль уходит в архив с
 * пометкой «объединена в #N» (в статистике не считается).
 * Защита от опечатки в номере (решение владельца 30.12): клиент, техника или даты
 * у заявок разные — сервер не объединит, пока сотрудник не увидел обе рядом и не
 * подтвердил (mergeDiffs). Каждое объединение хранит снимок «как было»
 * (request_merges) — «✂ Разъединить» возвращает обе заявки (splitRequest).
 * ============================================================================
 */

import { autopilotLeads } from './apDealStore.js';
import * as db from './db.js';
import { digits } from './util.js';
import { formatShortDate, formatStaffRequest, formatThb, rentalDays, vehicleTypeLabel } from './format.js';
import { g, gn } from './groupTexts.js';
import { config } from './config.js';
import { noteInWaGroup, imageInWaGroup, htmlToWa } from './wabot.js';
import { refreshStaffMessage, noteInTgGroup, imageInTgGroup, publishRequest } from './staff.js';
import { imageMime } from './chatMedia.js';
import { requestLead, markWaiting, untakenNew } from './leadRoute.js';
import { clientTestOf, sameMode, isTestRequest } from './staffSender.js';
import { comboOf } from './comboText.js';
import { chatForRequest } from './botChats.js';
import { modelKey } from './vehicleStatus.js';

const OPEN_DAYS = 30;
const OPEN_STAGES = new Set(['new', 'work', 'b2b', 'booked', 'confirmed']);

const q = {
  recent: db.raw.prepare(`SELECT * FROM requests WHERE archived_at IS NULL AND merged_into IS NULL AND channel != 'test'
    AND created_at >= ? ORDER BY id DESC LIMIT 400`),
  note: db.raw.prepare('INSERT INTO request_notes (request_id, at, by_email, by_name, kind, text) VALUES (?, ?, ?, ?, ?, ?)'),
  upgrade: db.raw.prepare(`UPDATE requests SET kind = NULL, vehicle_type = ?, date_from = ?, date_to = ?, model = ?, estimate_thb = ?,
    free_units = ?, heard_from = COALESCE(heard_from, ?), source_ref = COALESCE(source_ref, ?), lang = COALESCE(?, lang) WHERE id = ?`),
  replace: db.raw.prepare(`UPDATE requests SET vehicle_type = ?, date_from = ?, date_to = ?, model = ?, estimate_thb = ?, free_units = ?,
    heard_from = COALESCE(heard_from, ?), source_ref = COALESCE(source_ref, ?) WHERE id = ?`),
  // Доставка или самовывоз и время — из последнего подтверждения клиента (пусто — оставить прежнее)
  handover: db.raw.prepare('UPDATE requests SET handover = COALESCE(?, handover), handover_time = COALESCE(?, handover_time) WHERE id = ?'),
  moveNotes: db.raw.prepare('UPDATE request_notes SET request_id = ? WHERE request_id = ?'),
  mergedInto: db.raw.prepare('UPDATE requests SET merged_into = ?, archived_at = ?, archived_by = ? WHERE id = ?'),
  split: db.raw.prepare('UPDATE requests SET merged_into = NULL, archived_at = ?, archived_by = ? WHERE id = ?'),
  noteIds: db.raw.prepare('SELECT id FROM request_notes WHERE request_id = ?'),
  saveMerge: db.raw.prepare('INSERT INTO request_merges (main_id, other_id, at, by_name, undo) VALUES (?, ?, ?, ?, ?)'),
  liveMerges: db.raw.prepare(`SELECT m.* FROM request_merges m JOIN requests o ON o.id = m.other_id JOIN requests r ON r.id = m.main_id
    WHERE m.split_at IS NULL AND o.merged_into = m.main_id AND r.merged_into IS NULL ORDER BY m.id`),
  liveMerge: db.raw.prepare('SELECT * FROM request_merges WHERE other_id = ? AND main_id = ? AND split_at IS NULL ORDER BY id DESC LIMIT 1'),
  markSplit: db.raw.prepare('UPDATE request_merges SET split_at = ?, split_by = ? WHERE other_id = ? AND main_id = ? AND split_at IS NULL'),
  wasSplit: db.raw.prepare('SELECT 1 FROM request_merges WHERE split_at IS NOT NULL AND ((main_id = ? AND other_id = ?) OR (main_id = ? AND other_id = ?)) LIMIT 1'),
  priority: db.raw.prepare('UPDATE requests SET priority = ? WHERE id = ?'),
  noteBack: db.raw.prepare('UPDATE request_notes SET request_id = ? WHERE id = ? AND request_id = ?'),
  takeOver: db.raw.prepare("UPDATE requests SET status = 'taken', taken_by_id = ?, taken_by_name = ?, taken_at = ? WHERE id = ? AND status = 'new'"),
  fill: db.raw.prepare(`UPDATE requests SET
      kind = CASE WHEN kind = 'question' AND ? IS NULL AND ? IS NOT NULL THEN NULL ELSE kind END,
      vehicle_type = COALESCE(vehicle_type, ?), date_from = COALESCE(date_from, ?), date_to = COALESCE(date_to, ?),
      model = COALESCE(model, ?), estimate_thb = COALESCE(estimate_thb, ?), free_units = COALESCE(free_units, ?),
      client_phone = COALESCE(client_phone, ?), client_username = COALESCE(client_username, ?),
      heard_from = COALESCE(heard_from, ?), source_ref = COALESCE(source_ref, ?), comment = ?,
      handover = COALESCE(handover, ?), handover_time = COALESCE(handover_time, ?), client_stay = COALESCE(client_stay, ?)
    WHERE id = ?`),
  // Повтор той же брони с сайта: отель, доставка, комментарий — в открытую заявку
  // Повтор с сайта: адрес и доставку только дописываем в пустые поля — то, что уже в заявке
  // (менеджер мог поправить), не меняем; новое — в заметке
  siteAgain: db.raw.prepare('UPDATE requests SET client_stay = COALESCE(client_stay, ?), comment = ? WHERE id = ?'),
  handoverFill: db.raw.prepare('UPDATE requests SET handover = COALESCE(handover, ?), handover_time = COALESCE(handover_time, ?) WHERE id = ?'),
  // Бронь с сайта через мессенджер легла в открытую заявку: адрес — в пустое поле, сайт — для «Маркетинга»
  siteMessenger: db.raw.prepare('UPDATE requests SET client_stay = COALESCE(client_stay, ?), comment = ?, site_host = COALESCE(site_host, ?) WHERE id = ?'),
  // Клиент ответил боту, к какому времени привезти: время — первым, условия доставки с сайта — после
  siteTime: db.raw.prepare("UPDATE requests SET handover = COALESCE(handover, 'delivery'), handover_time = ? WHERE id = ?")
};

// Что объединение меняет в главной заявке — чтобы «↩ Отменить» вернуло как было
const UNDO_COLS = ['kind', 'vehicle_type', 'date_from', 'date_to', 'model', 'estimate_thb', 'free_units', 'client_phone', 'client_username',
  'heard_from', 'source_ref', 'comment', 'handover', 'handover_time', 'client_stay', 'status', 'taken_by_id', 'taken_by_name', 'taken_at', 'priority'];

export class MergeError extends Error {
  constructor(code) { super(code); this.code = code; }
}

const nowIso = () => new Date().toISOString();
/** '06.12 21:17' по Бангкоку */
const localTime = (iso) => new Intl.DateTimeFormat('ru-RU', { timeZone: config.timezone, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
  .format(new Date(iso)).replace(',', '');
const BOT = { email: null, name: 'Бот' };
const addNote = (id, who, kind, text) => q.note.run(Number(id), nowIso(), who.email || null, String(who.name || who.email || '').slice(0, 80), kind, text ? String(text).slice(0, 2000) : null);
/** Запись бота в историю заявки (например, что клиент спросил, пока заявку никто не взял) */
export const botNote = (id, text) => addNote(id, BOT, 'bot', text);

/* ------------------------------------------------------------ Тот же клиент */

const phoneTail = (p) => { const d = digits(p); return d.length >= 8 ? d.slice(-9) : ''; };
const nick = (u) => String(u || '').trim().replace(/^@/, '').toLowerCase();

/** who: { channel, chatId, phone, username } — тот же клиент, что в заявке r */
export function sameClient(r, who) {
  if (!r || !who) return false;
  if (who.chatId != null && who.chatId !== '' && r.channel === who.channel && String(r.client_chat_id || '') === String(who.chatId)) return true;
  const tail = phoneTail(who.phone);
  if (tail && phoneTail(r.client_phone) === tail) return true;
  // Другой чат Telegram с тем же ником — не тот же клиент: ник можно сменить, и его займёт другой человек
  if (who.channel === 'telegram' && r.channel === 'telegram' && r.client_chat_id) return false;
  const u = nick(who.username);
  return Boolean(u) && nick(r.client_username) === u;
}

/** Кто клиент заявки (для поиска его других заявок) */
export const whoOf = (r) => ({ channel: r.channel, chatId: r.client_chat_id, phone: r.client_phone, username: r.client_username });

/** Этап заявки по сделке (бронь, выдача) — модуль сделок грузим по требованию (он сам зависит от ботов) */
async function stagesOf(rows) {
  if (!rows.length) return new Map();
  try {
    const { dealContext, dealOf } = await import('./requestDeals.js');
    const ctx = await dealContext();
    return new Map(rows.map((r) => [r.id, dealOf(r, ctx).stage]));
  } catch (err) {
    console.error('Open request check: deal stages failed:', err.message);
    return new Map(rows.map((r) => [r.id, r.status === 'new' ? 'new' : 'work']));
  }
}

/** Заявки этого клиента за 30 дней (не в архиве, не объединённые), новые первыми — с этапом */
export async function clientRequests(who, { exceptId = null } = {}) {
  const since = new Date(Date.now() - OPEN_DAYS * 86400000).toISOString();
  // Сотрудник проверяет бота («тест»): только заявки этого теста; вне теста тестовые не берём (staffSender.js)
  const test = who?.channel ? clientTestOf(who) : null;
  const rows = q.recent.all(since).filter((r) => r.id !== Number(exceptId) && sameClient(r, who) && sameMode(r, test));
  const stages = await stagesOf(rows);
  return rows.map((r) => ({ ...r, stage: stages.get(r.id) || 'new' }));
}

/** Открытая заявка клиента (последняя) или null */
export async function openRequestOf(who) {
  return (await clientRequests(who)).find((r) => OPEN_STAGES.has(r.stage)) || null;
}

/* ------------------------------------------------------------ Тексты */

/** «MG ZS, 23.01 – 06.02 (15 дн.), ≈ 12 750 ฿» — для истории заявки и группы */
export function bookingLine(r) {
  const what = r.model || (r.vehicle_type ? vehicleTypeLabel(r.vehicle_type) : '') || '—';
  const days = r.date_from && r.date_to ? rentalDays(r.date_from, r.date_to) : null;
  const when = days ? `${formatShortDate(r.date_from)} – ${formatShortDate(r.date_to)} (${gn('card.days', days)})` : '';
  return [what, when, r.estimate_thb ? `≈ ${formatThb(r.estimate_thb)}` : ''].filter(Boolean).join(', ');
}

/** В группы: строка о том, что случилось, — ответом на карточку заявки; карточка Telegram обновляется */
export async function announce(request, line, { withCard = true } = {}) {
  const r = db.getRequest(request.id) || request;
  // Заявка из теста сотрудника — только в портале
  if (isTestRequest(r)) return;
  const card = withCard ? `\n\n${formatStaffRequest(r)}` : '';
  let posted = false;
  try {
    posted = await noteInWaGroup(r, `${line}${card ? htmlToWa(card) : ''}`);
  } catch (err) {
    console.error(`Request #${r.id}: WhatsApp group note failed:`, err.message);
  }
  try {
    await refreshStaffMessage(r);
    posted = (await noteInTgGroup(r, line)) || posted;
  } catch (err) {
    console.error(`Request #${r.id}: Telegram group note failed:`, err.message);
  }
  // Карточки в группах не было (группа не была подключена) — публикуем как новую
  if (!posted && !r.wa_group_message_id && !r.staff_message_id) await publishRequest(r).catch((err) => console.error(`Request #${r.id}: publishing failed:`, err.message));
}

/* ------------------------------------------------------------ Бот */

/**
 * Клиент подтвердил в боте бронь. data — поля заявки (как для db.createRequest).
 * mode: 'auto' — открытый вопрос становится заявкой, открытая бронь с другими данными
 * заменяется; 'replace' — заменить открытую бронь; 'another' — ещё одна заявка.
 * Ответ: { request, how: 'new' | 'upgraded' | 'replaced' | 'same' | 'another', prev, post }:
 * база уже записана, post() — сообщения в группы (зовут после ответа клиенту).
 */
export async function placeBooking(who, data, { mode = 'auto' } = {}) {
  const open = await openRequestOf(who);
  if (!open || mode === 'another') {
    const prev = open && open.kind !== 'question' ? open : null;
    const request = db.createRequest({ ...data, comment: prev ? g('merge.anotherComment', { id: prev.id }) : data.comment || null });
    if (prev) addNote(prev.id, BOT, 'bot', g('merge.anotherNote', { id: request.id, line: bookingLine(request) }));
    const post = async () => {
      await publishRequest(request);
      if (prev) await announce(prev, g('merge.anotherGroup', { id: prev.id, newId: request.id }), { withCard: false });
    };
    return { request, how: prev ? 'another' : 'new', prev, post };
  }
  const fields = [data.vehicleType || null, data.dateFrom || null, data.dateTo || null, data.model || null, data.estimateThb || null, data.freeUnits || null];
  const handover = () => q.handover.run(db.HANDOVER_KINDS.includes(data.handover) ? data.handover : null, String(data.handoverTime || '').trim().slice(0, 300) || null, open.id);
  if (open.kind === 'question') {
    q.upgrade.run(...fields, data.heardFrom || null, data.sourceRef || null, data.lang || null, open.id);
    handover();
    const request = db.getRequest(open.id);
    addNote(open.id, BOT, 'bot', g('merge.upgradedNote', { line: bookingLine(request) }));
    console.log(`Request #${open.id}: question became a booking (client confirmed in the bot)`);
    return { request, how: 'upgraded', prev: open, post: () => announce(request, g('merge.upgradedGroup', { id: open.id })) };
  }
  const was = bookingLine(open);
  const same = open.model === (data.model || null) && open.date_from === data.dateFrom && open.date_to === data.dateTo;
  if (same) {
    handover();
    return { request: db.getRequest(open.id) || open, how: 'same', prev: open, post: async () => {} };
  }
  q.replace.run(...fields, data.heardFrom || null, data.sourceRef || null, open.id);
  handover();
  const request = db.getRequest(open.id);
  const now = bookingLine(request);
  addNote(open.id, BOT, 'bot', g('merge.replacedNote', { was, now }));
  console.log(`Request #${open.id}: the client changed the booking in the bot`);
  return { request, how: 'replaced', prev: open, post: () => announce(request, g('merge.replacedGroup', { id: open.id, was, now })) };
}

/* ------------------------------------------------------------ Сайт */

/**
 * Заявка с формы брони на сайте. who — { phone }; data — поля заявки (как для db.createRequest).
 * Та же бронь (модель и даты) уже открыта у этого клиента — новую карточку не создаём: новое (отель,
 * доставка, комментарий) дописываем в открытую, в группы — «Заявка #N обновлена» с карточкой.
 * Другая бронь при открытой заявке — новая заявка со ссылкой на открытую (как «ещё одна» в боте).
 * Ответ: { request, how: 'new' | 'same' | 'another', prev, post } — post() шлёт в группы.
 */
export async function placeSiteRequest(who, data) {
  const open = await openRequestOf(who);
  if (open && sameBooking(open, data)) {
    const comment = String(data.comment || '').trim();
    const oldComment = String(open.comment || '');
    const newComment = comment && !oldComment.includes(comment) ? [oldComment, comment].filter(Boolean).join('\n') : oldComment || null;
    const stay = String(data.stay || '').trim().slice(0, 200) || null;
    q.siteAgain.run(stay, newComment, open.id);
    const time = String(data.handoverTime || '').trim().slice(0, 300) || null;
    if (data.handover || time) q.handoverFill.run(db.HANDOVER_KINDS.includes(data.handover) ? data.handover : null, time, open.id);
    // В заявке уже другое — оставляем, в заметке «новое, в заявке прежнее»
    const kept = (old, now) => Boolean(old) && Boolean(now) && old !== now;
    const parts = [
      stay && stay !== open.client_stay ? g(kept(open.client_stay, stay) ? 'merge.siteStayKept' : 'merge.siteStay', { text: stay }) : null,
      time && time !== open.handover_time ? g(kept(open.handover_time, time) ? 'merge.siteDeliveryKept' : 'merge.siteDelivery', { text: time }) : null,
      newComment !== (open.comment || null) ? g('merge.siteComment', { text: comment }) : null
    ].filter(Boolean);
    const extra = parts.length ? `: ${parts.join('; ')}` : '';
    addNote(open.id, BOT, 'bot', g('merge.siteAgainNote', { extra }));
    const request = db.getRequest(open.id);
    console.log(`Request #${open.id}: the same booking came from the website again — no new card`);
    return { request, how: 'same', prev: open, post: () => announce(request, g('merge.siteAgainGroup', { id: open.id, extra })) };
  }
  const prev = open || null;
  const request = db.createRequest({ ...data, comment: [prev ? g('merge.anotherComment', { id: prev.id }) : null, data.comment].filter(Boolean).join('\n') || null });
  if (prev) addNote(prev.id, BOT, 'bot', g('merge.anotherSiteNote', { id: request.id, line: bookingLine(request) }));
  const post = async () => {
    await publishRequest(request);
    if (prev) await announce(prev, g('merge.anotherGroup', { id: prev.id, newId: request.id }), { withCard: false });
  };
  return { request, how: prev ? 'another' : 'new', prev, post };
}

/**
 * Бронь с сайта, отправленная в WhatsApp или Telegram (siteDrafts.js), — заметка в заявке. Если она легла
 * в уже открытую заявку (та же или заменила прежнюю), адрес доставки и комментарий с сайта дописываем.
 */
export function siteMessengerNote(placed, { via, stay, comment, host }) {
  const { request, how } = placed;
  const merged = !['new', 'another'].includes(how);
  if (merged) {
    const text = String(comment || '').trim();
    const old = String(request.comment || '');
    q.siteMessenger.run(String(stay || '').trim().slice(0, 200) || null, text && !old.includes(text) ? [old, text].filter(Boolean).join('\n') : old || null, host || null, request.id);
  }
  addNote(request.id, BOT, 'bot', g('merge.siteMessengerNote', { via: via === 'telegram' ? 'Telegram' : 'WhatsApp' }));
  return db.getRequest(request.id) || request;
}

/**
 * Комбо (нужная модель + замена) — в заявку, если модель и даты совпали. Карточка группы читает
 * request.combo, поэтому объект заявки меняем тоже: post() после этого покажет куски. true — положили
 */
export function attachCombo(request, combo) {
  const c = comboOf(combo);
  if (!request || !c || c.model !== request.model || c.from !== request.date_from || c.to !== request.date_to) return false;
  db.setRequestCombo(request.id, c);
  request.combo = JSON.stringify(c);
  return true;
}

/** Клиент написал боту время доставки по брони с сайта — в заявку, заметку и группу */
export async function siteDeliveryTime(id, time) {
  const r = db.getRequest(id);
  if (!r) return null;
  const said = String(time || '').trim().slice(0, 150);
  q.siteTime.run([said, r.handover_time].filter(Boolean).join(' · ').slice(0, 300), r.id);
  addNote(r.id, BOT, 'bot', g('merge.siteTimeNote', { time: said }));
  const request = db.getRequest(r.id);
  await announce(request, g('merge.siteTimeGroup', { id: r.id, time: said }), { withCard: false });
  return request;
}

/** Та же бронь (модель и даты), что в открытой заявке */
export const sameBooking = (r, s) => Boolean(r) && r.kind !== 'question' && (r.model || null) === (s.model || null) && r.date_from === s.dateFrom && r.date_to === s.dateTo;

/**
 * Вопрос к менеджеру: открытая заявка клиента есть — вопрос комментарием в неё и в группу
 * (ответом на её карточку). Ответ: заявка, куда записали, или null (открытой нет).
 */
export async function questionToOpen(who, note) {
  const open = await openRequestOf(who);
  if (!open) return null;
  const text = String(note || '').trim() || g('merge.questionEmpty');
  addNote(open.id, BOT, 'bot', g('merge.questionNote', { text }));
  console.log(`Request #${open.id}: the client's question added to the open ${open.kind === 'question' ? 'question' : 'request'}`);
  // Заявку ведёт сотрудник — группе не пишем: ему лично (leadRoute.js), клиент ждёт ответа
  const lead = requestLead(open);
  if (lead) {
    markWaiting(lead.chatKey, open.id);
    return open;
  }
  // Оплату ведёт автопилот — вопрос в заявке, группу не дёргаем
  if (autopilotLeads(open.id)) return open;
  // Заявку ещё никто не взял: её карточка уже в группе — вопрос только в портале (leadRoute.js)
  if (untakenNew(open)) return open;
  await announce(open, g('merge.questionGroup', { id: open.id, text }), { withCard: false });
  return open;
}

/**
 * Фото, видео, файл или геопозиция клиента к открытой заявке (бот их не читает): запись
 * в заявку, сообщение в группы и сами фото (до 10) — ответом на карточку заявки.
 * what — «📷 фото (3)», caption — подпись клиента.
 */
export async function mediaToOpen(open, { what, caption = '', images = [] }) {
  const text = caption ? `${what}: «${String(caption).slice(0, 500)}»` : what;
  addNote(open.id, BOT, 'bot', g('merge.mediaNote', { text }));
  console.log(`Request #${open.id}: the client sent ${images.length ? `${images.length} photo(s)` : 'an attachment'}`);
  // Заявку ведёт сотрудник — фото в группы не пересылаем (они видны в переписке портала):
  // ему лично (leadRoute.js), клиент ждёт ответа
  const lead = requestLead(open);
  if (lead) {
    markWaiting(lead.chatKey, open.id);
    return;
  }
  // Заявку ещё никто не взял — фото и файлы только в портале (карточка уже в группе); тест — тоже
  if (untakenNew(open) || isTestRequest(open) || autopilotLeads(open.id)) return;
  await announce(open, g('merge.mediaGroup', { id: open.id, text }), { withCard: false });
  const r = db.getRequest(open.id) || open;
  for (const image of images.slice(0, 10)) {
    await imageInTgGroup(r, image, imageMime(image) || 'image/jpeg').catch((err) => console.error(`Request #${r.id}: photo to the Telegram group failed:`, err.message));
    await imageInWaGroup(r, image).catch((err) => console.error(`Request #${r.id}: photo to the WhatsApp group failed:`, err.message));
  }
}

/* ------------------------------------------------------------ Портал: «Объединить» */

/** Кандидаты для «Объединить» в карточке заявки: другие заявки того же клиента за 30 дней */
export async function mergeCandidates(id) {
  const main = db.getRequest(Number(id));
  if (!main) throw new MergeError('not_found');
  return (await clientRequests(whoOf(main), { exceptId: main.id })).map((r) => ({
    id: r.id, createdAt: r.created_at, kind: r.kind || null, stage: r.stage, status: r.status,
    line: r.kind === 'question' ? String(r.comment || '').slice(0, 140) : bookingLine(r)
  }));
}

/** Кто клиент заявки; телефон — и из переписки (в WhatsApp бывает скрыт в заявке) */
const clientOf = (r) => ({ ...whoOf(r), phone: r.client_phone || chatForRequest(r)?.phone || '' });
const isBike = (type) => (type ? type !== 'car' : null);

/** Чем заявки отличаются: ['client', 'vehicle', 'dates'] — пусто, если это явно одно и то же. Чего нет — не сравниваем */
export function mergeDiffs(main, other) {
  const out = [];
  if (!sameClient(other, clientOf(main)) && !sameClient(main, clientOf(other))) out.push('client');
  const [a, b] = [isBike(main.vehicle_type), isBike(other.vehicle_type)];
  if ((a !== null && b !== null && a !== b) || (main.model && other.model && modelKey(main.model) !== modelKey(other.model))) out.push('vehicle');
  if (main.date_from && other.date_from && (main.date_from !== other.date_from || (main.date_to || '') !== (other.date_to || ''))) out.push('dates');
  return out;
}

/** Можно ли присоединить otherId к mainId: { main, other } или MergeError */
async function mergePair(mainId, otherId) {
  const main = db.getRequest(Number(mainId));
  const other = db.getRequest(Number(otherId));
  if (!main || !other || main.channel === 'test' || other.channel === 'test') throw new MergeError('not_found');
  if (main.id === other.id) throw new MergeError('same');
  if (main.merged_into || other.merged_into) throw new MergeError('already_merged');
  const stage = (await stagesOf([other])).get(other.id);
  if (['booked', 'confirmed', 'rent', 'done'].includes(stage)) throw new MergeError('other_has_deal');
  return { main, other };
}

/** Комментарий в сравнении — до целого слова */
const cut = (text, max = 140) => {
  const one = String(text || '').replace(/\s+/g, ' ').trim();
  return one.length <= max ? one : `${one.slice(0, max).replace(/\s+\S*$/, '')}…`;
};

/** Обе заявки рядом перед объединением: { main, other, diffs }. contacts — можно показать телефон клиента целиком */
export async function mergeCompare(mainId, otherId, { contacts = false } = {}) {
  const { main, other } = await mergePair(mainId, otherId);
  const stages = await stagesOf([main, other]);
  const card = (r) => {
    const phone = String(clientOf(r).phone || '');
    return {
      id: r.id, createdAt: r.created_at, channel: r.channel, name: r.client_name || '',
      phone: !phone ? '' : contacts ? phone : `…${digits(phone).slice(-3)}`, username: contacts ? r.client_username || '' : '',
      kind: r.kind || null, type: r.vehicle_type || null, model: r.model || '', from: r.date_from || null, to: r.date_to || null,
      comment: cut(r.comment), stage: stages.get(r.id) || 'new', takenBy: r.status === 'taken' ? r.taken_by_name || '' : ''
    };
  };
  return { main: card(main), other: card(other), diffs: mergeDiffs(main, other) };
}

/**
 * Присоединить заявку otherId к mainId: пустые поля главной — из дубля, комментарии
 * переезжают, дубль — в архив «объединена в #main». У дубля бронь или договор — нельзя
 * (тогда главной надо выбрать его).
 * auto — Аналитик объединил сам после найденной аренды (clientRequests.js): в группы не пишем, карточки
 * Telegram обновляем молча; главную никто не брал, а дубль взяли — ведущий переходит к главной.
 * onUndo получает снимок для «↩ Отменить» (unmergeRequest)
 */
export async function mergeRequests(mainId, otherId, staff, { auto = false, onUndo = null } = {}) {
  const { main, other } = await mergePair(mainId, otherId);
  const otherBooking = other.kind !== 'question' && (other.model || other.date_from);
  const comment = [main.comment, other.comment && other.comment !== main.comment ? `#${other.id}: ${other.comment}` : null].filter(Boolean).join('\n') || null;
  const moved = q.noteIds.all(other.id).map((n) => n.id);
  let undo = null;
  db.raw.exec('BEGIN');
  try {
    if (auto && main.status === 'new' && other.status === 'taken') q.takeOver.run(other.taken_by_id, other.taken_by_name, other.taken_at, main.id);
    q.fill.run(main.model || main.date_from ? main.model || 'x' : null, otherBooking ? 1 : null,
      other.vehicle_type, other.date_from, other.date_to, other.model, other.estimate_thb, other.free_units,
      other.client_phone, other.client_username, other.heard_from, other.source_ref, comment, other.handover, other.handover_time, other.client_stay, main.id);
    // Вопрос стал заявкой — и срочность уже не «❓ вопрос», а как у присоединённой
    if (main.kind === 'question' && !db.getRequest(main.id).kind && other.priority) q.priority.run(other.priority, main.id);
    q.moveNotes.run(main.id, other.id);
    addNote(main.id, staff, 'merge', g('merge.mainNote', { id: other.id, what: other.kind === 'question' ? g('word.question') : g('word.request'),
      time: localTime(other.created_at), line: other.kind === 'question' ? String(other.comment || '—').slice(0, 300) : bookingLine(other) }));
    addNote(other.id, staff, 'merge', g('merge.otherNote', { id: main.id }));
    q.mergedInto.run(main.id, nowIso(), String(staff.email || staff.name || ''), other.id);
    const pick = (r) => Object.fromEntries(UNDO_COLS.map((k) => [k, r[k] ?? null]));
    undo = { mainId: main.id, otherId: other.id, before: pick(main), after: pick(db.getRequest(main.id)), notes: moved, archivedAt: other.archived_at, archivedBy: other.archived_by };
    q.saveMerge.run(main.id, other.id, nowIso(), String(staff.name || staff.email || '').slice(0, 80), JSON.stringify(undo));
    db.raw.exec('COMMIT');
  } catch (err) {
    db.raw.exec('ROLLBACK');
    throw err;
  }
  console.log(`Request #${other.id} merged into #${main.id} by ${staff.email || staff.name}`);
  const fresh = db.getRequest(main.id);
  if (onUndo) onUndo(undo);
  if (auto) {
    for (const r of [db.getRequest(other.id), fresh]) await refreshStaffMessage(r).catch((err) => console.error(`Request #${r.id}: Telegram card refresh failed:`, err.message));
    return fresh;
  }
  const by = String(staff.name || staff.email || '').slice(0, 80);
  await announce(db.getRequest(other.id), g('merge.otherGroup', { id: other.id, mainId: main.id, name: by }), { withCard: false });
  await announce(fresh, g('merge.mainGroup', { id: main.id, otherId: other.id, name: by }));
  return fresh;
}

/**
 * Разъединить по снимку undo: дубль снова отдельной заявкой — как был (открыт или в архиве),
 * его записи — обратно к нему; поля главной — прежние, если их с тех пор не меняли
 */
export function unmergeRequest(undo, staff) {
  const other = db.getRequest(Number(undo?.otherId));
  const main = db.getRequest(Number(undo?.mainId));
  if (!main || !other || Number(other.merged_into) !== main.id) return false;
  db.raw.exec('BEGIN');
  try {
    q.split.run(undo.archivedAt || null, undo.archivedBy || null, other.id);
    for (const id of undo.notes || []) q.noteBack.run(other.id, Number(id), main.id);
    for (const k of UNDO_COLS) {
      // Поля в снимке нет (снимок старее самой колонки) — не трогаем
      if (!undo.before || !(k in undo.before)) continue;
      const [was, set] = [undo.before[k] ?? null, undo.after?.[k] ?? null];
      if (was !== set && (main[k] ?? null) === set) db.raw.prepare(`UPDATE requests SET ${k} = ? WHERE id = ?`).run(was, main.id);
    }
    addNote(main.id, staff, 'merge', g('merge.splitMain', { id: other.id }));
    addNote(other.id, staff, 'merge', g('merge.splitOther', { id: main.id }));
    q.markSplit.run(nowIso(), String(staff.name || staff.email || '').slice(0, 80), other.id, main.id);
    db.raw.exec('COMMIT');
  } catch (err) {
    db.raw.exec('ROLLBACK');
    throw err;
  }
  console.log(`Request #${other.id} split from #${main.id} by ${staff.email || staff.name}`);
  return true;
}

/** Эту пару уже разъединили: сами (Аналитик) больше не объединяем */
export const wasSplit = (a, b) => Boolean(q.wasSplit.get(Number(a), Number(b), Number(a), Number(b)));

/** Объединения, которые можно разъединить: [{ mainId, otherId, at, by }] — снимок есть, главная сама никуда не присоединена */
export const liveMerges = () => q.liveMerges.all().map((m) => ({ mainId: m.main_id, otherId: m.other_id, at: m.at, by: m.by_name || '' }));

/**
 * «✂ Разъединить» в карточке: заявка otherId снова отдельная, в группы — одна строка (об объединении там писали).
 * silent — без сообщений (объединял Аналитик: в группы не писали; разовая правка)
 */
export async function splitRequest(otherId, staff, { silent = false } = {}) {
  const other = db.getRequest(Number(otherId));
  if (!other) throw new MergeError('not_found');
  if (!other.merged_into) throw new MergeError('not_merged');
  const row = q.liveMerge.get(other.id, other.merged_into);
  if (!row || db.getRequest(row.main_id)?.merged_into) throw new MergeError('no_snapshot');
  if (!unmergeRequest(JSON.parse(row.undo), staff)) throw new MergeError('not_merged');
  const fresh = db.getRequest(other.id);
  if (silent) await refreshStaffMessage(fresh).catch((err) => console.error(`Request #${other.id}: Telegram card refresh failed:`, err.message));
  else await announce(fresh, g('merge.splitGroup', { id: other.id, mainId: row.main_id, name: String(staff.name || staff.email || '').slice(0, 80) }), { withCard: false });
  const main = db.getRequest(row.main_id);
  if (main) await refreshStaffMessage(main).catch((err) => console.error(`Request #${main.id}: Telegram card refresh failed:`, err.message));
  return { mainId: row.main_id, otherId: other.id };
}

export { BOT as _BOT };
