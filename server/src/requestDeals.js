/**
 * ============================================================================
 * Заявка как сделка: этапы (как в CRM) и действия из карточки заявки
 * ============================================================================
 * Этапы: new (новая) → work (в работе) → booked (бронь) → confirmed (бронь
 * подтверждена клиенту) → rent (в аренде) → done (завершена); lost — отказ.
 *
 * Этап считается по тому, что реально сделано, — ничего не надо отмечать руками:
 *   - бронь «＋ Операция» из заявки (в форме брони requestId) → «Бронь»;
 *   - «Подтвердить бронь» (сообщение клиенту) → «Подтверждена»;
 *   - договор по заявке (или по её брони) выдан → «В аренде»;
 *   - техника вернулась (аренда по договору закончилась) → «Завершена»;
 *   - бронь отменили → снова «В работе»; отменили как тест или ошибку и заявка родилась вместе
 *     с этой бронью (кабинет агента) — заявка закрывается сама (отказ + архив); иначе ведущему
 *     вопрос «Бронь отменена. Заявка ещё нужна? Закрыть / Оставить» (решение владельца 14.12).
 *     Так же — бронь, которую Аналитик привязал к заявке по отчёту группы или по событию портала
 *     (requestLinks.js): её отменили («✖ Отменить бронь») или удалили — снова «В работе» и тот же
 *     вопрос ведущему, push на телефон (решение владельца 21.12).
 * Руками (перетащили на доске) — тоже можно: ручной этап главнее, пока после
 * него не случилось новое событие (бронь, выдача).
 * Отказ — с причиной (дорого, нет техники, не отвечает, передумал, другое).
 * ============================================================================
 */

import * as db from './db.js';
import { HttpError, sendJson, readJson } from './http.js';
import { can, canFixDeals } from './roles.js';
import { isOwnerOrAdmin, mayKind } from './opPerms.js';
import { bookingsByRequest } from './opsRegistry.js';
import { getEvent, freeOnDates, cancelledBookings } from './vehicleStatus.js';
import { getPortalSnapshot, getFleet, plateKey } from './fleet.js';
import { formatShortDate, rentalDays, formatThb, escapeHtml } from './format.js';
import { t, normalizeLanguage } from './i18n.js';
import { wabotSend, waLinked } from './wabot.js';
import { sendMessage } from './telegram/api.js';
import { chatForRequest, managerSign, logOut, holdChat, clientWrote } from './botChats.js';
import { takeFromPortal, WorkError } from './requestWork.js';
import { config } from './config.js';
import { linksByRequest, asksByRequest, modelKey } from './requestLinks.js';
import { todayIso } from './dates.js';
import { workingMinutes } from './util.js';
import { directAll } from './requestDirect.js';
import { takerEmail } from './access.js';
import { markRequestSender } from './staffSender.js';
import { snatchedMap, botWillOffer } from './requestSnatched.js';

// «b2b» — предложение о сотрудничестве (колонка «🏢 B2B»): заявка открыта, но не клиентская
export const STAGES = ['new', 'work', 'b2b', 'booked', 'confirmed', 'rent', 'done', 'lost'];
/** Не клиент: сотрудник («👷») или предложение о сотрудничестве («🏢 B2B») — вне клиентских цифр */
export const notClient = (r) => r?.sender === 'staff' || r?.sender === 'b2b';
export const LOST_REASONS = ['expensive', 'no_vehicle', 'no_answer', 'changed_mind', 'no_show', 'other'];
const DAY_MS = 86400000;

/** День YYYY-MM-DD ± n дней */


const q = {
  get: db.raw.prepare('SELECT * FROM request_stages WHERE request_id = ?'),
  all: db.raw.prepare('SELECT * FROM request_stages'),
  ensure: db.raw.prepare('INSERT OR IGNORE INTO request_stages (request_id) VALUES (?)'),
  setStage: db.raw.prepare('UPDATE request_stages SET stage = ?, stage_at = ?, stage_by = ?, lost_reason = ?, lost_note = ? WHERE request_id = ?'),
  confirm: db.raw.prepare('UPDATE request_stages SET confirmed_at = ?, confirmed_by = ?, confirmed_op = ? WHERE request_id = ?'),
  contracts: db.raw.prepare(`SELECT id, number, event_id, data FROM documents WHERE kind = 'contract' AND json_extract(data, '$.requestId') IS NOT NULL`),
  contract: db.raw.prepare("SELECT id, number, event_id, data FROM documents WHERE id = ? AND kind = 'contract'"),
  note: db.raw.prepare('INSERT INTO request_notes (request_id, at, by_email, by_name, kind, text) VALUES (?, ?, ?, ?, ?, ?)'),
  archive: db.raw.prepare('UPDATE requests SET archived_at = ?, archived_by = ? WHERE id = ? AND archived_at IS NULL'),
  // Когда человек (портал, телефон компании) последний раз писал клиенту — для «Ведущий молчит»
  humans: db.raw.prepare('SELECT address, phone, last_human_at FROM bot_chats WHERE last_client_at >= ?'),
  // Удалённые брони (dealDelete.js) и отменённые брони портала — для привязанных к заявке
  deletes: db.raw.prepare("SELECT refs, reason, at FROM status_deletes WHERE card_kind = 'booking' AND at >= ?"),
  undone: db.raw.prepare("SELECT id, undone_at FROM vehicle_events WHERE kind = 'reserve' AND undone_at IS NOT NULL AND undone_at >= ?")
};

const nameOf = (staff) => String(staff.name || staff.email || '').slice(0, 80);
const parse = (s) => { try { return JSON.parse(s); } catch { return {}; } };
const later = (...xs) => xs.filter(Boolean).sort().pop() || null;

/* -------------------------------------------------------- Этап заявки */

/** Договоры по заявкам: Map(id заявки → строка договора) */
function contractsByRequest() {
  const contracts = new Map();
  for (const row of q.contracts.all()) {
    const id = Number(parse(row.data).requestId) || 0;
    if (id) contracts.set(id, row);
  }
  return contracts;
}

/** Всё, что нужно для этапов списка заявок: брони по заявкам, договоры, снимок парка */
export async function dealContext() {
  const contracts = contractsByRequest();
  const snap = await getPortalSnapshot().catch(() => null);
  const holders = new Map();
  // Аренды, которые идут сейчас (для привязанных: «group:<id>» / «portal:<id>»)
  const renting = new Set();
  for (const car of snap?.cars || []) {
    if (car.holder?.src === 'portal' && car.holder.kind === 'rent') holders.set(Number(car.holder.ref), car);
    if (car.holder?.kind === 'rent' && car.holder.src) renting.add(`${car.holder.src}:${car.holder.ref}`);
  }
  return { bookings: bookingsByRequest(), contracts, holders, renting, snapOk: Boolean(snap), snapAt: snap?.updatedAt || null, stages: new Map(q.all.all().map((s) => [s.request_id, s])),
    links: linksByRequest(), asks: asksByRequest(), today: todayIso(), gone: goneRefs(), snatched: snatchedMap(), ...silentContext() };
}

/** Лёгкий контекст без снимка парка (держит ли заявка машину, кто молчит, чья бронь отменена) */
function lightContext(now = Date.now()) {
  return {
    bookings: bookingsByRequest(), contracts: contractsByRequest(), holders: new Map(), renting: new Set(), snapOk: false, snapAt: null,
    stages: new Map(q.all.all().map((x) => [x.request_id, x])), links: linksByRequest(), asks: new Map(), today: todayIso(), gone: goneRefs(now),
    snatched: snatchedMap()
  };
}

/** Этап и сделка заявок без снимка парка (бот по тихим заявкам, requestFollowup.js): Map id → dealOf */
export function lightDeals(list, now = Date.now()) {
  const ctx = lightContext(now);
  return new Map(list.map((r) => [r.id, dealOf(r, ctx)]));
}

/* ------------------------------------ Привязанную бронь отменили или удалили */

const GONE_DAYS = 60;
const digits = (p) => String(p || '').replace(/\D/g, '');
const refList = (text) => { try { const a = JSON.parse(text || '[]'); return Array.isArray(a) ? a.map(String) : []; } catch { return []; } };

/**
 * Отменённые («✖ Отменить бронь», Аналитик) и удалённые брони по ссылке карточки: «group:<id>:<госномер>» |
 * «portal:<id события>» → { at, code, reason }. code — причина отмены (gone, refused, ours, other),
 * 'deleted' — удалил админ, null — бронь портала отменили в «Операциях».
 */
function goneRefs(now = Date.now()) {
  const since = new Date(now - GONE_DAYS * DAY_MS).toISOString();
  const out = new Map();
  const put = (ref, x) => { if (ref && x.at && !out.has(ref)) out.set(ref, x); };
  for (const [ref, c] of cancelledBookings()) {
    const at = Number.isFinite(c.ts) ? new Date(c.ts).toISOString() : '';
    if (at >= since) put(ref, { at, code: c.code || null, reason: c.comment || '' });
  }
  for (const d of q.deletes.all(since)) for (const ref of refList(d.refs)) put(ref, { at: d.at, code: 'deleted', reason: d.reason || '' });
  for (const e of q.undone.all(since)) put(`portal:${e.id}`, { at: e.undone_at, code: null, reason: '' });
  return out;
}

/** Привязанная бронь (ссылка requestLinks.js: «group:<id>» с госномером или «portal:<id>») отменена или удалена? */
function goneOf(l, ctx) {
  if (l?.kind !== 'booking' || !ctx.gone?.size) return null;
  if (String(l.ref).startsWith('portal:')) return ctx.gone.get(l.ref) || null;
  const d = digits(l.plate);
  if (d) return ctx.gone.get(`${l.ref}:${d}`) || null;
  for (const [k, x] of ctx.gone) if (k.startsWith(`${l.ref}:`)) return x;
  return null;
}

/** Бронь по ссылке ({ kind, ref, plate }) отменили или удалили? Проверка для списка сделок (clientRequests.js) */
export function cancelledDeal(now = Date.now()) {
  const ctx = { gone: goneRefs(now) };
  return (c) => Boolean(goneOf(c, ctx));
}

/* ------------------------------------------- Ведущий взял заявку и молчит */

export const SILENT_MIN = 60;          // ведущему — через 1 рабочий час (10:00–19:00)
export const SILENT_BOSS_MIN = 180;    // админу и владельцу — через 3 рабочих часа
const SILENT_DAYS = 7;                 // взятые раньше — уже не напоминаем
// Клиенты из мессенджеров и с сайта; заявки агентов из кабинета и тестовые — нет
const SILENT_CHANNELS = new Set(['whatsapp', 'telegram', 'site', 'web']);
const phoneKey = (p) => { const d = String(p || '').replace(/\D/g, ''); return d.length >= 8 ? `p:${d.slice(-9)}` : ''; };

/** Последнее сообщение человека клиенту по адресу чата и по телефону: Map → время */
function silentContext(now = Date.now()) {
  const humans = new Map();
  const put = (key, at) => { if (key && at && (!humans.has(key) || humans.get(key) < at)) humans.set(key, at); };
  for (const c of q.humans.all(new Date(now - (SILENT_DAYS + 7) * DAY_MS).toISOString())) {
    put(String(c.address || ''), c.last_human_at || '');
    put(phoneKey(c.phone), c.last_human_at || '');
  }
  return { humans, direct: directAll(), now };
}

/** Отметка «⛔ Вариант заняли» для карточки + botCan: бот сам предложит варианты (иначе подсказка не обещает) */
function snatchedOf(r, stage, ctx) {
  const mark = ['new', 'work'].includes(stage) ? ctx.snatched?.get(r.id) || null : null;
  if (!mark) return null;
  let botCan = false;
  try { botCan = !mark.quiet && !mark.bot && botWillOffer(r, mark); } catch { botCan = false; }
  return { ...mark, botCan };
}

/**
 * Заявку взяли, а клиенту так и не написали: ни из портала, ни с телефона компании, и отметки
 * «📱 Веду с личного номера» нет, этап всё ещё «В работе». Считаем рабочие минуты с момента, как
 * взяли: от 1 часа — строка в «Мой день» и push ведущему, от 3 часов — ещё и админу с владельцем.
 * Вопросы клиентов (❓) — тоже: клиент ждёт ответа человека. { since, minutes, boss } или null
 */
function silentOf(r, stage, ctx) {
  if (!ctx.humans || r.status !== 'taken' || stage !== 'work' || !r.taken_at || r.archived_at || r.merged_into) return null;
  if (!SILENT_CHANNELS.has(r.channel) || notClient(r)) return null;
  const now = ctx.now || Date.now();
  const taken = Date.parse(r.taken_at);
  if (!Number.isFinite(taken) || now - taken > SILENT_DAYS * DAY_MS) return null;
  if (ctx.direct?.get(r.id)) return null;
  // Ответ в чате переписки (взял ответом — сообщение в ту же минуту, поэтому минута запаса)
  const last = [ctx.humans.get(String(r.client_chat_id || '')), ctx.humans.get(phoneKey(r.client_phone))].filter(Boolean).sort().pop();
  if (last && Date.parse(last) >= taken - 60000) return null;
  const minutes = workingMinutes(taken, now);
  if (minutes < SILENT_MIN) return null;
  return { since: r.taken_at, minutes, boss: minutes >= SILENT_BOSS_MIN };
}

/** Договор выдан: аренда (идёт или закончилась) или бронь по договору */
function issueOf(contractRow, ctx) {
  if (!contractRow?.event_id) return null;
  const e = getEvent(contractRow.event_id);
  if (!e || e.undone_at) return null;
  const active = e.kind === 'rent' && (!ctx.snapOk || ctx.holders.has(e.id));
  return { kind: e.kind, eventId: e.id, at: e.at, from: e.date_from, to: e.date_to, active };
}

/**
 * Этап и сделка заявки: { stage, stageAt, manual, booking, contract, issue, confirmed, lost }
 */
export function dealOf(r, ctx) {
  const s = ctx.stages.get(r.id) || null;
  const list = ctx.bookings.get(r.id) || [];
  // Последняя бронь: действующая или выданная главнее отменённой
  const booking = [...list].reverse().find((b) => b.active || b.state === 'issued') || list[list.length - 1] || null;
  let contractRow = ctx.contracts.get(r.id) || null;
  if (!contractRow && booking?.state === 'issued' && booking.stateInfo?.docId) contractRow = q.contract.get(booking.stateInfo.docId) || null;
  const issue = issueOf(contractRow, ctx);
  const confirmed = s?.confirmed_at && booking && Number(s.confirmed_op) === booking.opId ? { at: s.confirmed_at, by: s.confirmed_by } : null;

  let stage = r.status === 'new' ? 'new' : 'work';
  let dataAt = null;
  if (booking?.active) { stage = confirmed ? 'confirmed' : 'booked'; dataAt = booking.at; }
  if (booking?.state === 'cancelled') dataAt = booking.stateAt;
  if (issue?.kind === 'reserve') { stage = confirmed ? 'confirmed' : 'booked'; dataAt = later(dataAt, issue.at); }
  if (issue?.kind === 'rent') { stage = issue.active ? 'rent' : 'done'; dataAt = later(dataAt, issue.at); }
  if (confirmed) dataAt = later(dataAt, confirmed.at);
  // Бронь или аренда, оформленная не из заявки (отчёт группы, портал) и привязанная к ней (requestLinks.js).
  // Привязанную бронь отменили или удалили — она больше не «Бронь»: заявка снова «В работе» (если других нет)
  const links = ctx.links?.get(r.id) || [];
  const live = links.filter((l) => !goneOf(l, ctx));
  const link = live.at(-1) || null;
  const goneLink = live.length ? null : links.at(-1) || null;
  const linkGone = goneLink ? { ...goneOf(goneLink, ctx), ref: goneLink.ref, vehicle: goneLink.vehicle || '', plate: goneLink.plate || '' } : null;
  if (linkGone) dataAt = later(dataAt, linkGone.at);
  if (link && (!dataAt || link.at > dataAt)) {
    // Аренда закончилась — только если снимок парка собран уже после привязки и этой аренды в нём нет
    // (иначе свежепривязанная аренда на минуту показалась бы «Завершена»)
    const fresh = ctx.snapOk && ctx.snapAt && ctx.snapAt > link.at;
    stage = link.kind === 'rent' ? (fresh && !ctx.renting?.has(link.ref) ? 'done' : 'rent') : 'booked';
    dataAt = link.at;
  }
  // Ручной этап (доска, «Отказ») — главнее, пока после него не было нового события
  const manual = s?.stage && STAGES.includes(s.stage) && (!dataAt || s.stage_at > dataAt);
  if (manual) stage = s.stage;
  const hasVehicle = Boolean((booking && booking.state !== 'cancelled') || contractRow || issue || link);
  // Просил одно, взял другое — видно в карточке (и в отчётах Продажника)
  const asked = String(r.model || '').replace(/\s*\(.*$/, '').trim();
  const took = (booking && booking.state !== 'cancelled' ? booking.vehicle : '') || link?.vehicle || '';
  return {
    stage, stageAt: manual ? s.stage_at : dataAt || r.taken_at || r.created_at, manual: Boolean(manual), manualBy: manual ? s.stage_by : null,
    booking: booking ? { opId: booking.opId, vehicleId: booking.vehicleId, plate: booking.plate, vehicle: booking.vehicle, from: booking.from, to: booking.to,
      total: booking.total, prepaid: booking.prepaid, state: booking.state || (booking.active ? 'active' : 'gone'), at: booking.at,
      clientName: booking.clientName || '', clientPhone: booking.clientPhone || '', extras: booking.extras || null } : null,
    contract: contractRow ? { id: contractRow.id, number: contractRow.number } : null,
    issue: issue ? { kind: issue.kind, from: issue.from, to: issue.to, active: issue.active, at: issue.at } : null,
    confirmed,
    lost: stage === 'lost' ? { reason: s?.lost_reason || 'other', note: s?.lost_note || '' } : null,
    linked: link,
    // Привязанную бронь отменили или удалили: что за бронь и почему (код причины — из «✖ Отменить бронь»)
    linkGone: linkGone ? { ref: linkGone.ref, at: linkGone.at, code: linkGone.code || null, reason: linkGone.reason || '', vehicle: linkGone.vehicle, plate: linkGone.plate } : null,
    asks: ctx.asks?.get(r.id) || [],
    // Взяли и молчат: клиенту ни слова после того, как взяли (ведущему — «Мой день», push)
    silent: silentOf(r, stage, ctx),
    // «⛔ Вариант заняли» (requestSnatched.js): последнюю машину модели на даты заявки забронировали после неё
    snatched: snatchedOf(r, stage, ctx),
    swap: asked && took && modelKey(asked) !== modelKey(took) ? { asked, took } : null,
    // Перенесли на «Бронь» / «Аренда» руками, а техники нет — жёлтая метка «Техника не привязана»
    unlinked: ['booked', 'confirmed', 'rent'].includes(stage) && !hasVehicle
  };
}

/**
 * Взятые заявки, по которым ведущий молчит (для push.js): [{ r, silent, leader }] — leader — почта
 * того, кто взял (null, если взял не сотрудник портала и номер не нашёлся). Снимок парка не нужен:
 * «молчит» бывает только на этапе «В работе».
 */
export function silentRequests(now = Date.now()) {
  const since = new Date(now - SILENT_DAYS * DAY_MS).toISOString();
  const list = db.listActiveRequests().filter((r) => r.status === 'taken' && String(r.taken_at || '') >= since);
  if (!list.length) return [];
  const ctx = { ...lightContext(now), ...silentContext(now) };
  return list.map((r) => ({ r, silent: dealOf(r, ctx).silent })).filter((x) => x.silent)
    .map((x) => ({ ...x, leader: takerEmail(x.r.taken_by_id, x.r.taken_by_name) }));
}

/* ------------------------------------------------- Бронь отменили */

// Отмена «тест» или «ошибка»: так пишут в причине отмены (или способ «внесено по ошибке» у предоплаты)
const TEST_CANCEL = /тест|test|ошиб|mistake|wrong|дубл|duplicate|ทดสอบ|ผิด/i;
const BOT_FIX = { email: null, name: 'Бот' };

// Причина отмены брони → этап заявки (решение владельца 22.12): «клиент пропал / отказался» — «Отказ»
// с этой причиной; другие причины — заявка снова «В работе», дальше её ведёт бот (requestFollowup.js)
export const CANCEL_LOST = { gone: 'no_answer', refused: 'changed_mind' };
const CANCEL_NOTE = { gone: 'клиент пропал', refused: 'клиент отказался' };

/** Заявку — в «Отказ» из-за отменённой брони (запись этапа, заметка в истории) */
function loseByCancel(r, code, why, what = '', cancelAt = null) {
  // Этап «Отказ» должен быть позже самой отмены: иначе в ту же миллисекунду отмена «новее» этапа и заявка снова «В работе»
  const now = new Date(Math.max(Date.now(), (Date.parse(cancelAt || '') || 0) + 1)).toISOString();
  const note = ['Бронь отменена', what, CANCEL_NOTE[code], why].filter(Boolean).join(': ').slice(0, 300);
  q.ensure.run(r.id);
  q.setStage.run('lost', now, BOT_FIX.name, CANCEL_LOST[code], note, r.id);
  addNote(r.id, BOT_FIX, 'lost', `${CANCEL_LOST[code]}: ${note}`);
}

/**
 * Закрыть заявку без сообщений в группы и клиенту: 'lost' (с причиной) или 'done'. Уже закрыта, объединена или в архиве — не
 * трогаем. Возвращает 'closed' | 'already'
 */
export function closeRequestQuiet(id, { stage = 'done', reason = null, note = '', by = BOT_FIX.name } = {}) {
  const r = db.getRequest(Number(id) || 0);
  if (!r || r.channel === 'test' || r.archived_at || r.merged_into || !['new', 'taken'].includes(r.status)) return 'already';
  q.ensure.run(r.id);
  if (['lost', 'done'].includes(q.get.get(r.id)?.stage)) return 'already';
  const why = String(note || '').trim().slice(0, 300) || null;
  q.setStage.run(stage, new Date().toISOString(), by, stage === 'lost' ? reason || 'other' : null, stage === 'lost' ? why : null, r.id);
  addNote(r.id, { email: null, name: by }, stage === 'lost' ? 'lost' : 'stage', stage === 'lost' ? [reason || 'other', why].filter(Boolean).join(': ') : stage);
  return 'closed';
}

/**
 * Бронь по заявке отменили (opsRegistry.js, «Отменить» в «Операциях» или «✖ Отменить бронь»). Другая бронь по
 * заявке ещё действует — ничего. Отменили как тест или ошибку, и заявка родилась вместе с этой бронью
 * (кабинет агента, минута в минуту) — заявка закрывается сама: «Отказ» и архив. Причина «клиент пропал»
 * или «клиент отказался» — «Отказ» с этой причиной. Иначе заявка снова «В работе» (без вопросов ведущему).
 *   { requestId, opId, opAt, reason, mode, code } → 'closed' | 'lost' | 'work' | null
 */
export async function afterBookingCancel({ requestId, opId, opAt, reason = '', mode = null, code = null }) {
  const r = db.getRequest(Number(requestId) || 0);
  if (!r || r.channel === 'test' || r.archived_at || r.merged_into || !['new', 'taken'].includes(r.status)) return null;
  if ((bookingsByRequest().get(r.id) || []).some((b) => b.active)) return null;
  const now = new Date().toISOString();
  const why = String(reason || '').trim().slice(0, 200);
  const test = mode === 'mistake' || TEST_CANCEL.test(why);
  const bornWith = r.channel === 'agent' || Math.abs(Date.parse(r.created_at) - Date.parse(opAt || 0)) < 2 * 60 * 1000;
  q.ensure.run(r.id);
  if (test && bornWith) {
    q.setStage.run('lost', now, BOT_FIX.name, 'other', `Бронь отменена: ${why}`.slice(0, 300), r.id);
    addNote(r.id, BOT_FIX, 'lost', `other: Бронь отменена: ${why}`);
    q.archive.run(now, 'bot:booking-cancelled', r.id);
    console.log(`Request #${r.id}: its booking op${opId} was cancelled as a test or mistake — request closed and archived`);
    return 'closed';
  }
  if (CANCEL_LOST[code]) {
    const cancelAt = (bookingsByRequest().get(r.id) || []).map((b) => b.stateAt || '').sort().at(-1) || null;
    loseByCancel(r, code, why, '', cancelAt);
    console.log(`Request #${r.id}: booking op${opId} cancelled (${code}) — request lost`);
    return 'lost';
  }
  addNote(r.id, BOT_FIX, 'booking_cancelled', why || null);
  console.log(`Request #${r.id}: booking op${opId} cancelled — request back in work`);
  return 'work';
}

/**
 * Привязанную к заявке бронь (отчёт группы, портал) отменили с причиной «клиент пропал / отказался» —
 * заявка в «Отказ» сама, один раз (для push.js, раз в 5 минут). Другие причины — ничего: этап и так
 * снова «В работе». Ручной этап после отмены (ведущий сам двигал) — не трогаем. → число закрытых
 */
export function settleCancelledLinks(now = Date.now()) {
  const list = db.listActiveRequests().filter((r) => ['new', 'taken'].includes(r.status) && !r.merged_into && !r.archived_at && r.channel !== 'test');
  if (!list.length) return 0;
  const ctx = lightContext(now);
  let n = 0;
  for (const r of list) {
    if (!ctx.links.get(r.id)?.length) continue;
    const d = dealOf(r, ctx);
    const g = d.linkGone;
    if (!g || !CANCEL_LOST[g.code] || d.linked || d.contract || d.issue || ['active', 'issued'].includes(d.booking?.state)) continue;
    if (['lost', 'done'].includes(d.stage)) continue;
    const s = ctx.stages.get(r.id);
    if (s?.stage_at && s.stage_at > g.at) continue;
    loseByCancel(r, g.code, g.reason, [g.vehicle, g.plate ? `#${g.plate}` : ''].filter(Boolean).join(' '), g.at);
    console.log(`Request #${r.id}: linked booking ${g.ref} cancelled (${g.code}) — request lost`);
    n += 1;
  }
  return n;
}

/* ---------------------------- Другие заявки на ту же модель и даты (подсказка) */

/**
 * Открытые заявки на эту модель с пересечением дат: «Новая» или «В работе», клиентские, не вопрос.
 * Решение владельца 22.12: машину держит только бронь, заявка — нет; сотрудник видит лишь подсказку
 * «есть ещё заявка №N (ведёт X)», она ничего не блокирует, клиенты её не видят.
 *   { model, from, to, exceptId } → [{ id, leader, from, to }]
 */
export function otherRequests({ model, from, to, exceptId = null }, now = Date.now()) {
  // Название модели в карточке парка и в заявке бывает разным («ADV 350» / «Honda ADV 350») — можно дать несколько
  const keys = new Set((Array.isArray(model) ? model : [model]).map(modelKey).filter(Boolean));
  if (!keys.size || !/^\d{4}-\d{2}-\d{2}$/.test(from || '') || !/^\d{4}-\d{2}-\d{2}$/.test(to || '')) return [];
  const except = Number(exceptId) || 0;
  const list = db.listActiveRequests().filter((r) => r.id !== except && !r.merged_into && r.kind !== 'question' && !notClient(r)
    && r.date_from && r.date_to && r.date_from <= to && r.date_to >= from && keys.has(modelKey(r.model)));
  if (!list.length) return [];
  const ctx = lightContext(now);
  return list.filter((r) => ['new', 'work'].includes(dealOf(r, ctx).stage))
    .map((r) => ({ id: r.id, leader: r.status === 'taken' ? r.taken_by_name || null : null, from: r.date_from, to: r.date_to }))
    .sort((a, b) => a.id - b.id);
}

/** То же для списка заявок разом (карточки в CRM): id заявки → другие заявки на её модель и даты */
export function otherRequestsMap(list, now = Date.now()) {
  const open = db.listActiveRequests().filter((r) => !r.merged_into && r.kind !== 'question' && !notClient(r) && r.date_from && r.date_to && modelKey(r.model));
  if (open.length < 2) return new Map();
  const ctx = lightContext(now);
  const live = open.filter((r) => ['new', 'work'].includes(dealOf(r, ctx).stage));
  const byKey = new Map();
  for (const r of live) {
    const k = modelKey(r.model);
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(r);
  }
  const out = new Map();
  for (const r of list) {
    const k = r.kind === 'question' || !r.date_from || !r.date_to ? null : modelKey(r.model);
    const same = (k && byKey.get(k)) || [];
    const hits = same.filter((x) => x.id !== r.id && x.date_from <= r.date_to && x.date_to >= r.date_from)
      .map((x) => ({ id: x.id, leader: x.status === 'taken' ? x.taken_by_name || null : null, from: x.date_from, to: x.date_to }));
    if (hits.length) out.set(r.id, hits);
  }
  return out;
}

/* ------------------------------------------------------------ Права */

const isMine = (r, staff) => r.taken_by_id === `portal:${staff.email}` || (Boolean(staff.name) && r.taken_by_name === staff.name);

/** Кто может вести сделку: взявший заявку, владелец и админ; новую — любой, кому открыты заявки (возьмёт её) */
function mayWork(r, staff) {
  return isOwnerOrAdmin(staff) || isMine(r, staff) || (r.status === 'new' && can(staff, 'requests.view'));
}

/** Какие кнопки показать в карточке */
export function dealActions(r, deal, staff) {
  const work = mayWork(r, staff) && r.kind !== 'question' && !r.archived_at;
  const open = !['rent', 'done', 'lost'].includes(deal.stage);
  // «🏢 B2B» — предложение о сотрудничестве, не клиент: без «Забронировать» и «Выдать»
  const b2b = r.sender === 'b2b' || deal.stage === 'b2b';
  return {
    book: work && open && !b2b && !deal.booking?.state?.match(/active|issued/) && mayKind(staff, 'booking'),
    confirm: work && Boolean(deal.booking?.state === 'active') && deal.stage !== 'lost',
    issue: work && open && !b2b && can(staff, 'docs.edit'),
    lose: mayWork(r, staff) && deal.stage !== 'lost' && deal.stage !== 'done',
    reopen: mayWork(r, staff) && deal.stage === 'lost',
    move: mayWork(r, staff),
    // Заявка сотрудника (курьер спросил про клиента) и «🏢 B2B»: «✅ Решено» / «Завершена» — без причины отказа
    resolve: mayWork(r, staff) && (r.sender === 'staff' || b2b) && !['done', 'lost'].includes(deal.stage),
    // «👷 Это сотрудник» / «🤝 Это агент» / «🙋 Это клиент» (номер запоминается — только WhatsApp и Telegram),
    // «🏢 B2B» — любой заявке: менеджер, владелец, админ. Из кабинета агента — всегда агент
    sender: (canFixDeals(staff) || isOwnerOrAdmin(staff)) && r.channel !== 'agent' && r.channel !== 'test' && !r.archived_at,
    senderNumber: ['whatsapp', 'telegram'].includes(r.channel)
  };
}

/* ----------------------------------------------------- Изменения */

function requestOr404(id) {
  const r = db.getRequest(Number(id));
  if (!r || r.channel === 'test') throw new HttpError(404, 'not_found');
  return r;
}

/** Новую заявку, с которой начали работать, — сначала взять (в группы уходит «взял(а) … в портале») */
async function takeIfNew(r, staff) {
  if (r.status !== 'new') return r;
  try {
    return await takeFromPortal(r.id, staff);
  } catch (err) {
    if (err instanceof WorkError && err.code === 'already_taken') throw new HttpError(409, 'already_taken');
    throw err;
  }
}

const addNote = (id, staff, kind, text = null) => q.note.run(Number(id), new Date().toISOString(), staff.email || null, nameOf(staff), kind, text);

/** POST /api/staff/requests/stage { id, stage, reason?, note? } — перенести на этап (доска, «Отказ», «Вернуть в работу») */
export async function requestStage(staff, req, res) {
  const body = await readJson(req, 16 * 1024);
  let r = requestOr404(body.id);
  if (!mayWork(r, staff)) throw new HttpError(403, 'not_yours');
  const stage = STAGES.includes(body.stage) ? body.stage : null;
  if (!stage) throw new HttpError(400, 'bad_stage');
  if (stage === 'new') {
    // «Новая» — значит, никто не ведёт: вернуть в новые (как «вернуть» в карточке)
    if (r.status === 'taken') db.raw.prepare("UPDATE requests SET status = 'new', taken_by_id = NULL, taken_by_name = NULL, taken_at = NULL WHERE id = ?").run(r.id);
  } else {
    r = await takeIfNew(r, staff);
  }
  const reason = stage === 'lost' ? (LOST_REASONS.includes(body.reason) ? body.reason : 'other') : null;
  const note = stage === 'lost' ? String(body.note || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 300) : null;
  q.ensure.run(r.id);
  // В колонку «🏢 B2B» — заявка получает метку «🏢 B2B» (не клиент: вне клиентских цифр)
  if (stage === 'b2b' && r.sender !== 'b2b') markRequestSender(r.id, { kind: 'b2b', note: null });
  // «Вернуть в работу» после отказа и «Новая» — просто снимаем ручной этап
  const manual = stage === 'new' || (stage === 'work' && body.reopen) ? null : stage;
  q.setStage.run(manual, new Date().toISOString(), nameOf(staff), reason, note, r.id);
  addNote(r.id, staff, stage === 'lost' ? 'lost' : 'stage', stage === 'lost' ? [reason, note].filter(Boolean).join(': ') : stage);
  console.log(`Request #${r.id}: stage → ${stage}${reason ? ` (${reason})` : ''} by ${staff.email}`);
  sendJson(res, 200, { ok: true });
}

/** GET /api/staff/requests/deal?id= — для «Забронировать этот авто»: свободные единицы модели из заявки на её даты */
export async function requestDealOptions(staff, req, res, url) {
  const r = requestOr404(url.searchParams.get('id'));
  if (!can(staff, 'requests.view')) throw new HttpError(403, 'no_section_access');
  const model = String(r.model || '').replace(/\s*\(.*$/, '').trim();
  const out = [];
  if (model && r.date_from && r.date_to) {
    const snap = await getPortalSnapshot().catch(() => null);
    const { units } = await getFleet();
    const unitByPlate = new Map(units.map((u) => [plateKey(u.plate), u]));
    for (const car of snap?.cars || []) {
      const u = unitByPlate.get(plateKey(car.plate));
      if (!u || String(u.model || '').toLowerCase() !== model.toLowerCase()) continue;
      if (freeOnDates(car, r.date_from, r.date_to)) out.push({ vehicleId: car.vehicleId, plate: car.plate, model: u.model });
    }
  }
  sendJson(res, 200, {
    model, from: r.date_from, to: r.date_to, free: out,
    client: { name: r.client_name || '', phone: can(staff, 'clients.view') || mayWork(r, staff) ? r.client_phone || '' : '' }
  });
}

/* --------------------------------------------- Подтверждение брони клиенту */

/**
 * Куда писать клиенту: только в переписку, где клиент сам писал (WhatsApp / Telegram).
 * Первым с номера компании не пишем (CLAUDE.md) — клиенту с сайта или из офиса, который не писал, подтверждение не уходит.
 */
function clientTarget(r) {
  const chat = chatForRequest(r);
  if (!clientWrote(chat)) return null;
  return { channel: chat.channel, address: chat.address, key: chat.chat_key, label: chat.channel === 'telegram' ? 'Telegram' : `WhatsApp ${chat.phone || ''}`.trim() };
}

const canReach = (target) => Boolean(target) && (target.channel === 'telegram' ? Boolean(config.telegram.token) : waLinked(target.address));

/** Текст подтверждения на языке клиента: техника, даты, сумма, предоплата, остаток */
function confirmText(r, booking) {
  const lang = normalizeLanguage(r.lang || 'en');
  const days = booking.from && booking.to ? rentalDays(booking.from, booking.to) : null;
  const total = booking.total || 0;
  const prepaid = booking.prepaid || 0;
  const money = total
    ? t(lang, prepaid ? 'deal_confirm_money_paid' : 'deal_confirm_money', { total: formatThb(total), prepaid: formatThb(prepaid), rest: formatThb(Math.max(0, total - prepaid)) })
    : '';
  // Доставка, время, шлемы, детское кресло — если внесли в бронь
  const x = booking.extras || {};
  const extra = [
    x.address ? t(lang, 'deal_confirm_delivery', { address: x.address }) : x.handover === 'pickup' ? t(lang, 'deal_confirm_office') : '',
    x.time ? t(lang, x.address ? 'deal_confirm_delivery_time' : 'deal_confirm_time', { time: x.time }) : '',
    x.helmets ? t(lang, 'deal_confirm_helmets', { n: x.helmets }) : '',
    x.childSeat ? t(lang, 'deal_confirm_child_seat', { n: x.childSeat }) : ''
  ].filter(Boolean).join('\n');
  return t(lang, 'deal_confirm', {
    what: booking.vehicle || r.model || '', from: formatShortDate(booking.from), to: formatShortDate(booking.to), days: days ?? '—', money: [money, extra].filter(Boolean).join('\n')
  }).replace(/\n{3,}/g, '\n\n').replace(/\n+$/, '');
}

async function confirmState(r, staff) {
  const ctx = await dealContext();
  const deal = dealOf(r, ctx);
  if (!deal.booking || deal.booking.state !== 'active') throw new HttpError(409, 'no_booking');
  if (!dealActions(r, deal, staff).confirm) throw new HttpError(403, 'not_yours');
  return { deal, target: clientTarget(r) };
}

/** GET /api/staff/requests/confirm?id= — что уйдёт клиенту (портал показывает и просит подтвердить) */
export async function requestConfirmPreview(staff, req, res, url) {
  const r = requestOr404(url.searchParams.get('id'));
  const { deal, target } = await confirmState(r, staff);
  const sign = managerSign(r.lang || 'en', signName(staff));
  sendJson(res, 200, { text: confirmText(r, deal.booking), sign, to: target?.label || null, canSend: canReach(target), already: Boolean(deal.confirmed) });
}

const signName = (staff) => { const n = String(staff.name || '').trim(); return n.includes('@') ? '' : n.split(/\s+/)[0]; };

/** POST /api/staff/requests/confirm { id, text } — отправить клиенту подтверждение брони (после «Вы уверены?») */
export async function requestConfirm(staff, req, res) {
  const body = await readJson(req, 16 * 1024);
  const r = requestOr404(body.id);
  const { deal, target } = await confirmState(r, staff);
  if (!canReach(target)) throw new HttpError(409, 'no_channel');
  const text = String(body.text || confirmText(r, deal.booking)).replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ').trim().slice(0, 2000);
  if (!text) throw new HttpError(400, 'empty');
  const sign = managerSign(r.lang || 'en', signName(staff));
  try {
    if (target.channel === 'telegram') {
      await sendMessage(target.address, `<b>${escapeHtml(sign)}</b>\n${escapeHtml(text)}`);
      logOut({ key: target.key, address: target.address, channel: 'telegram', text, who: 'manager', staff });
    } else {
      await wabotSend(target.address, `*${sign}*\n${text}`, null, { who: 'manager', staff, logText: text });
    }
  } catch (err) {
    console.error(`Request #${r.id}: booking confirmation not sent:`, err.code || err.message);
    throw new HttpError(err.blocked ? 409 : 502, err.blocked ? 'client_blocked' : 'send_failed');
  }
  q.ensure.run(r.id);
  q.confirm.run(new Date().toISOString(), nameOf(staff), deal.booking.opId, r.id);
  addNote(r.id, staff, 'confirm', `${deal.booking.vehicle || ''} ${formatShortDate(deal.booking.from)}–${formatShortDate(deal.booking.to)}`.trim());
  // Менеджер ответил сам — бот в этом чате пока молчит (как при сообщении из портала)
  holdChat(target.key, staff);
  console.log(`Request #${r.id}: booking op${deal.booking.opId} confirmed to the client by ${staff.email}`);
  sendJson(res, 200, { ok: true });
}

export { isMine, mayWork, DAY_MS as _DAY_MS };
