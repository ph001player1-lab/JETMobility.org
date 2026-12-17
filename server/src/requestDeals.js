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
import { getEvent, freeOnDates } from './vehicleStatus.js';
import { getPortalSnapshot, getFleet, plateKey } from './fleet.js';
import { formatShortDate, rentalDays, formatThb, escapeHtml } from './format.js';
import { t, normalizeLanguage } from './i18n.js';
import { wabotSend, wabotStatus } from './wabot.js';
import { sendMessage } from './telegram/api.js';
import { chatForRequest, managerSign, logOut, holdChat, clientWrote } from './botChats.js';
import { takeFromPortal, WorkError } from './requestWork.js';
import { config } from './config.js';
import { linksByRequest, asksByRequest, modelKey } from './requestLinks.js';
import { todayIso } from './dates.js';

export const STAGES = ['new', 'work', 'booked', 'confirmed', 'rent', 'done', 'lost'];
export const LOST_REASONS = ['expensive', 'no_vehicle', 'no_answer', 'changed_mind', 'no_show', 'other'];
const DAY_MS = 86400000;

/** День YYYY-MM-DD ± n дней */
const shiftDay = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/**
 * Дата выдачи по заявке прошла, а брони, договора и выдачи нет (решение владельца 17.12):
 *   - с дня после даты выдачи — ведущему вопрос «Дата выдачи прошла, брони нет» (Отказ / Внести бронь);
 *   - дата выдачи прошла больше суток назад — заявка больше не держит машину (бот и сайт видят её свободной).
 * Сутки запаса — чтобы менеджер или Аналитик успели связать заявку с выдачей.
 */
export const pickupPassed = (r, today = todayIso()) => Boolean(r?.date_from) && r.date_from < today;
export const holdExpired = (r, today = todayIso()) => Boolean(r?.date_from) && r.date_from < shiftDay(today, -1);

const q = {
  get: db.raw.prepare('SELECT * FROM request_stages WHERE request_id = ?'),
  all: db.raw.prepare('SELECT * FROM request_stages'),
  ensure: db.raw.prepare('INSERT OR IGNORE INTO request_stages (request_id) VALUES (?)'),
  setStage: db.raw.prepare('UPDATE request_stages SET stage = ?, stage_at = ?, stage_by = ?, lost_reason = ?, lost_note = ? WHERE request_id = ?'),
  confirm: db.raw.prepare('UPDATE request_stages SET confirmed_at = ?, confirmed_by = ?, confirmed_op = ? WHERE request_id = ?'),
  contracts: db.raw.prepare(`SELECT id, number, event_id, data FROM documents WHERE kind = 'contract' AND json_extract(data, '$.requestId') IS NOT NULL`),
  contract: db.raw.prepare("SELECT id, number, event_id, data FROM documents WHERE id = ? AND kind = 'contract'"),
  note: db.raw.prepare('INSERT INTO request_notes (request_id, at, by_email, by_name, kind, text) VALUES (?, ?, ?, ?, ?, ?)'),
  cancelAsk: db.raw.prepare('UPDATE request_stages SET cancel_op = ?, cancel_at = ?, cancel_reason = ?, cancel_kept_at = NULL WHERE request_id = ?'),
  cancelKeep: db.raw.prepare('UPDATE request_stages SET cancel_kept_at = ? WHERE request_id = ?'),
  archive: db.raw.prepare('UPDATE requests SET archived_at = ?, archived_by = ? WHERE id = ? AND archived_at IS NULL')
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
    links: linksByRequest(), asks: asksByRequest(), today: todayIso() };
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
  // Бронь или аренда, оформленная не из заявки (отчёт группы, портал) и привязанная к ней (requestLinks.js)
  const link = (ctx.links?.get(r.id) || []).at(-1) || null;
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
  // Бронь отменили (не тест) — вопрос ведущему «Заявка ещё нужна? Закрыть / Оставить», пока не ответил
  const cancelAsk = booking?.state === 'cancelled' && s?.cancel_op && Number(s.cancel_op) === booking.opId && !s.cancel_kept_at
    && !['lost', 'done'].includes(stage) && ['new', 'taken'].includes(r.status) && !r.archived_at
    ? { opId: booking.opId, at: s.cancel_at, reason: s.cancel_reason || '' } : null;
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
    cancelAsk,
    asks: ctx.asks?.get(r.id) || [],
    // Дата выдачи прошла, а брони, договора и выдачи нет — «Отказ (клиент не пришёл)» / «Внести бронь»
    staleAsk: cancelAsk ? null : staleOf(r, { stage, booking, contractRow, issue, link, today: ctx.today }),
    swap: asked && took && modelKey(asked) !== modelKey(took) ? { asked, took } : null,
    // Перенесли на «Бронь» / «Аренда» руками, а техники нет — жёлтая метка «Техника не привязана»
    unlinked: ['booked', 'confirmed', 'rent'].includes(stage) && !hasVehicle
  };
}

/** Вопрос «Дата выдачи прошла, брони нет»: заявка клиента в работе (новая или взятая), без брони, договора и выдачи */
function staleOf(r, { stage, booking, contractRow, issue, link, today }) {
  if (!pickupPassed(r, today || todayIso())) return null;
  if (r.kind === 'question' || r.sender === 'staff' || r.merged_into || r.archived_at || !['new', 'taken'].includes(r.status)) return null;
  if (!['new', 'work'].includes(stage)) return null;
  // Отменённая бронь не в счёт: «Заявка ещё нужна?» — главнее (cancelAsk), после «Оставить» спросим про дату
  if ((booking && booking.state !== 'cancelled') || contractRow || issue || link) return null;
  return { from: r.date_from, to: r.date_to || null, expired: holdExpired(r, today || todayIso()) };
}

/**
 * Заявки, которые «держат» машину своей модели на свои даты (сайт и бот вычитают её из свободных,
 * чтобы последнюю машину не пообещать двоим): новые и взятые заявки с моделью и датами, по которым
 * ещё нет ни брони, ни договора, ни привязанной аренды. Бронь или аренда на машине уже занимает её
 * в календаре — второй раз не держим; бронь отменили — заявка больше не держит (пока ведущий не
 * ответит «Оставить» на вопрос «Заявка ещё нужна?»). Отказ и
 * «Завершена» — не держат. Дата выдачи прошла больше суток назад, а брони нет (клиент не пришёл) —
 * тоже не держит (решение владельца 17.12). Снимок парка не нужен (этап «в аренде / завершена» тут не важен).
 */
export function holdingRequests() {
  // Заявки сотрудников (и его «🧪 Тест») машину не держат: это не клиент
  const today = todayIso();
  const list = db.listActiveRequests().filter((r) => r.model && r.date_from && r.date_to && r.kind !== 'question' && !r.merged_into && r.sender !== 'staff'
    && !holdExpired(r, today));
  if (!list.length) return [];
  const ctx = {
    bookings: bookingsByRequest(), contracts: contractsByRequest(), holders: new Map(), renting: new Set(), snapOk: false, snapAt: null,
    stages: new Map(q.all.all().map((x) => [x.request_id, x])), links: linksByRequest(), asks: new Map(), today
  };
  return list.filter((r) => {
    const d = dealOf(r, ctx);
    // Бронь отменили, а ведущий ответил «Оставить» (клиент ещё хочет) — заявка снова держит машину
    const kept = d.booking?.state === 'cancelled' && Boolean(ctx.stages.get(r.id)?.cancel_kept_at);
    return (!d.booking || kept) && !d.contract && !d.issue && !d.linked && !['lost', 'done'].includes(d.stage);
  });
}

/* ------------------------------------------------- Бронь отменили */

// Отмена «тест» или «ошибка»: так пишут в причине отмены (или способ «внесено по ошибке» у предоплаты)
const TEST_CANCEL = /тест|test|ошиб|mistake|wrong|дубл|duplicate|ทดสอบ|ผิด/i;
const BOT_FIX = { email: null, name: 'Бот' };

/**
 * Бронь по заявке отменили (opsRegistry.js, «Отменить» в «Операциях»). Другая бронь по заявке
 * ещё действует — ничего. Отменили как тест или ошибку, и заявка родилась вместе с этой бронью
 * (кабинет агента, минута в минуту) — заявка закрывается сама: «Отказ» с причиной и архив.
 * Иначе — вопрос ведущему в карточке «Бронь отменена. Заявка ещё нужна?» и push на телефон.
 *   { requestId, opId, opAt, reason, mode } → 'closed' | 'asked' | null
 */
export async function afterBookingCancel({ requestId, opId, opAt, reason = '', mode = null }) {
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
  q.cancelAsk.run(Number(opId) || null, now, why || null, r.id);
  addNote(r.id, BOT_FIX, 'booking_cancelled', why || null);
  console.log(`Request #${r.id}: booking op${opId} cancelled — asking the leader whether the request is still needed`);
  if (r.taken_by_id?.startsWith('portal:')) {
    const email = r.taken_by_id.slice('portal:'.length);
    try {
      const { pushToStaff } = await import('./push.js');
      const TEXT = { ru: 'Бронь по заявке #{id} отменена. Заявка ещё нужна?', en: 'The booking of request #{id} was cancelled. Is the request still needed?', th: 'การจองของคำขอ #{id} ถูกยกเลิก ยังต้องการคำขอนี้อยู่ไหม?' };
      await pushToStaff(email, (lang) => ({ title: (TEXT[lang] || TEXT.en).replace('{id}', r.id), body: why, url: `/?open=${encodeURIComponent(`request:${r.id}`)}` }));
    } catch (err) {
      console.error(`Request #${r.id}: push about the cancelled booking failed:`, err.message);
    }
  }
  return 'asked';
}

/** POST /api/staff/requests/cancel-keep { id } — «Оставить»: заявка ещё нужна, вопрос снимаем */
export async function requestCancelKeep(staff, req, res) {
  const body = await readJson(req, 4 * 1024);
  const r = requestOr404(body.id);
  if (!mayWork(r, staff)) throw new HttpError(403, 'not_yours');
  q.ensure.run(r.id);
  q.cancelKeep.run(new Date().toISOString(), r.id);
  addNote(r.id, staff, 'booking_kept', null);
  sendJson(res, 200, { ok: true });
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
  return {
    book: work && open && !deal.booking?.state?.match(/active|issued/) && mayKind(staff, 'booking'),
    confirm: work && Boolean(deal.booking?.state === 'active') && deal.stage !== 'lost',
    issue: work && open && can(staff, 'docs.edit'),
    lose: mayWork(r, staff) && deal.stage !== 'lost' && deal.stage !== 'done',
    reopen: mayWork(r, staff) && deal.stage === 'lost',
    move: mayWork(r, staff),
    // Заявка сотрудника (курьер спросил про клиента): «✅ Решено» — без причины отказа
    resolve: mayWork(r, staff) && r.sender === 'staff' && !['done', 'lost'].includes(deal.stage),
    // «Бронь отменена. Заявка ещё нужна?» — «Закрыть» (отказ с причиной) / «Оставить»
    cancelAsk: mayWork(r, staff) && Boolean(deal.cancelAsk),
    // «Дата выдачи прошла, брони нет» — «❌ Отказ (клиент не пришёл)» / «📅 Внести бронь»
    stale: mayWork(r, staff) && Boolean(deal.staleAsk),
    // «👷 Это сотрудник» / «Это клиент» (номер запоминается): менеджер, владелец, админ
    sender: (canFixDeals(staff) || isOwnerOrAdmin(staff)) && ['whatsapp', 'telegram'].includes(r.channel) && r.sender !== 'agent' && !r.archived_at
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

const canReach = (target) => Boolean(target) && (target.channel === 'telegram' ? Boolean(config.telegram.token) : wabotStatus().connected);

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
    throw new HttpError(502, 'send_failed');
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
