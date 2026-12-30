/**
 * ============================================================================
 * Вкладка «Операции»: всё, что сделано в портале, — открыть, изменить, отменить
 * ============================================================================
 * Операция «＋ Операция» помнит всё, что создала: статус техники (vehicle_events.op_id),
 * деньги (cash_moves.op_id), расходы (expenses.op_id), документы (в result).
 * Статусы из «Парка» и выдачи по договору — тоже строками списка.
 *
 * Отменить: статусы снимаются, деньги и расходы помечаются отменёнными (в «Финансах»
 * их больше нет), в группу уходит «Cancelled». Ничего не удаляется: отменённое
 * остаётся в списке с причиной, кто и когда. Бронь с предоплатой: вернули клиенту
 * (вся или часть — запись возврата), оставили компании (остаётся в приходе) или
 * ошибочная запись (денег не было — предоплата отменяется).
 * Изменить: бронь (техника, даты, клиент, сумма, предоплата) и деньги (сумма, способ).
 * Свою операцию — автор в течение суток, любую — владелец и админ.
 *
 *   GET  /api/staff/ops?from=&to=&kind=&q=&mine=   — список
 *   GET  /api/staff/ops/one?id=op12|ev34           — карточка
 *   POST /api/staff/ops/cancel { id, reason, refund?: { mode, amount, method } }
 *   POST /api/staff/ops/edit   { id, changes }
 *   GET  /api/staff/ops/bookings?vehicleId=        — брони техники для договора
 * ============================================================================
 */

import * as db from './db.js';
import { HttpError, sendJson, readJson } from './http.js';
import { can, canFixDeals, isExternal } from './roles.js';
import { dealById, dealsOfVehicle } from './deals.js';
import { getVehicle, vehicleByPlate, setRepair, keyOf } from './fleetStore.js';
import { eventsOfOp, eventsBetween, getEvent, undoEvent, redoEvent, editEvent, StatusError } from './vehicleStatus.js';
import { addCashMove, movesOfOp, movesOfEvent, cancelMove, updateMove } from './cashMoves.js';
import { postFleetEvent, postMoneyEvent, postMoneyCopy } from './wabot.js';
import { STAFF_PAY, MONEY_KINDS, payees, payeeOf } from './payees.js';
import { currentRates } from './finance.js';
import { isOwnerOrAdmin, allowedOps, anyKind } from './opPerms.js';
import { PAY_METHODS, EXPENSE_CATEGORIES } from './expenseCategories.js';
import { joinNote, noteSays, needsNote } from './expenseNote.js';
import { carFor, noCarOf } from './expenseCar.js';
import { todayIso } from './dates.js';
import { payCategoryName, CAT_LANGS } from './payCategories.js';
import { bookingExtras, bookingReport, bookingCalc, extrasDiff, isDelivery, isThbDeposit } from './bookingExtras.js';
import { calcForCard, priceSnap } from './bookingCalcView.js';
import { getFleet, invalidateFleet } from './fleet.js';
import { agentBookingCheck } from './operations.js';
import { comboCheck } from './comboBooking.js';
import { dropBookingDiscount } from './discounts.js';
import { dropPrepayReview } from './prepayReviews.js';

// Поля брони «что ещё нужно» (в форме операции и в правке из «Операций»)
const EXTRA_FIELDS = ['handover', 'perDay', 'deposit', 'depositCur', 'deliveryFee', 'clientPay', 'helmets', 'helmetMode', 'helmetPrice', 'helmetFreeReason', 'helmetFreeNote',
  'childSeat', 'deliveryAddress', 'deliveryTime', 'returnPickup', 'returnFee', 'returnTime'];

// Статья прихода (доставка, штраф…) — названием на языках портала; у залога и выдачи денег — нет
const catNames = (m) => (m.dir === 'in' && m.category && m.category !== 'deposit' ? Object.fromEntries(CAT_LANGS.map((l) => [l, payCategoryName(m.category, l)])) : null);

const DAY_MS = 86400000;
const EDITABLE = ['booking', 'income', 'deposit_refund', 'extend', 'expense', 'payout'];
const REFUND_MODES = ['returned', 'kept', 'partial', 'mistake'];

// Таблицы op_drafts и expenses создаёт operations.js — запросы готовим при первом обращении
let Q = null;
const qq = () => Q || (Q = {
  done: db.raw.prepare(`SELECT * FROM op_drafts WHERE status = 'done' AND COALESCE(done_at, updated_at) >= ? AND COALESCE(done_at, updated_at) < ?
    ORDER BY COALESCE(done_at, updated_at) DESC LIMIT 1500`),
  recentDone: db.raw.prepare("SELECT * FROM op_drafts WHERE status = 'done' AND COALESCE(done_at, updated_at) >= ? ORDER BY id DESC"),
  op: db.raw.prepare('SELECT * FROM op_drafts WHERE id = ?'),
  setState: db.raw.prepare('UPDATE op_drafts SET state = ?, state_at = ?, state_by = ?, state_reason = ?, state_info = ? WHERE id = ?'),
  setForm: db.raw.prepare('UPDATE op_drafts SET form = ?, edited_at = ?, history = ? WHERE id = ?'),
  setFormOnly: db.raw.prepare('UPDATE op_drafts SET form = ? WHERE id = ?'),
  expOfOp: db.raw.prepare('SELECT * FROM expenses WHERE op_id = ? ORDER BY id'),
  expFree: db.raw.prepare('SELECT * FROM expenses WHERE op_id IS NULL AND date >= ? AND date <= ? ORDER BY id'),
  expDel: db.raw.prepare('UPDATE expenses SET deleted_at = ?, deleted_by = ?, deleted_reason = ? WHERE id = ? AND deleted_at IS NULL'),
  expUpd: db.raw.prepare('UPDATE expenses SET amount = ?, currency = ?, thb = ?, method = ?, note = ?, category = ?, staff_id = ?, vendor = ?, plate = ?, vehicle_id = ?, no_car = ? WHERE id = ?')
});

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const text = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const num = (v) => { const n = Number(String(v ?? '').replace(/[\s,]/g, '')); return Number.isFinite(n) ? n : null; };
const int = (v) => { const n = num(v); return n !== null && n >= 0 && String(v ?? '').trim() !== '' ? Math.round(n) : null; };
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const live = (x) => !x.deleted_at;
const sum = (list) => list.reduce((s, x) => s + (Number(x.thb) || 0), 0);
const nameOf = (v) => (v ? v.clientModel || [v.brand, v.model].filter(Boolean).join(' ') || v.plate : '');
const money = (n) => `${new Intl.NumberFormat('en-US').format(Math.round(n))} THB`;
const who = (staff) => staff.name || staff.email;
const statusCall = (fn) => {
  try { return fn(); } catch (err) {
    if (err instanceof StatusError) throw new HttpError(400, err.code);
    throw err;
  }
};

/* ------------------------------------------------------------ Строки */

/** Предоплата брони: принятые деньги (kind booking) минус возвращённые (booking_refund) */
function bookingMoney(moves) {
  const ins = moves.filter((m) => live(m) && m.dir === 'in' && m.kind === 'booking');
  const back = moves.filter((m) => live(m) && m.dir === 'out' && m.kind === 'booking_refund');
  return { ins, prepaid: sum(ins), refunded: sum(back), method: ins[0]?.method || null };
}

/**
 * Предоплата брони с учётом переноса из Автопроката: в портале денег брони нет (предоплату получили раньше,
 * её ищут в «Финансах») — берём сумму со скриншота, пока в портал не внесут саму оплату
 */
function prepaidOf(b, form) {
  if (b.ins.length) return { prepaid: b.prepaid - b.refunded, method: b.method };
  const ws = Math.max(0, Math.round(Number(form?.wsImport?.prepaid) || 0));
  return { prepaid: Math.max(0, ws - b.refunded), method: ws ? form.wsImport.prepaidMethod || null : null, ws: ws > 0 };
}

/** «🧮 Расчёт» брони «＋ Операция» по её номеру — для карточки брони в «Парке» и карточки заявки */
export function bookingCalcOf(opId, staff) {
  const r = opId ? qq().op.get(Number(opId)) : null;
  if (!r || r.status !== 'done') return null;
  const form = parse(r.form, {}) || {};
  if (form.kind !== 'booking') return null;
  // Комбо: расчёт — на весь срок брони (куски — в форме), машина — первая
  const combo = comboOfForm(form);
  const ev = combo ? null : eventsOfOp(r.id).filter((e) => e.kind === 'reserve').pop() || null;
  const p = prepaidOf(bookingMoney(movesOfOp(r.id)), form);
  const v = form.vehicleId ? getVehicle(form.vehicleId) : null;
  return calcForCard({ opId: r.id, form, plate: ev?.plate || v?.plate || null, from: ev?.date_from || form.bookFrom || null, to: ev?.date_to || form.bookTo || null,
    prepaid: p.prepaid, method: p.method }, staff);
}

/**
 * Чужую бронь, которая ещё ждёт выдачи, отменяет и менеджер — как бронь из отчёта группы (решение владельца 30.12:
 * с вкладки «📺 ТВ» менеджер подтверждает или отменяет). Уже выданную, другие операции и правку сумм — по-прежнему
 * автор в первые сутки, владелец и админ. Агенту вне офиса — нет (canFixDeals)
 */
const WAITS = ['planned', 'waiting', 'missed'];
function mayCancelWaiting(staff, ev, vehicle) {
  if (!ev || ev.undone_at || ev.doc_id || ev.kind !== 'reserve' || !vehicle || !canFixDeals(staff)) return false;
  return (dealsOfVehicle(vehicle.id)?.cards || []).some((c) => c.kind === 'booking' && WAITS.includes(c.state)
    && dealById(c.id)?.parts.some((p) => p.src === 'portal' && String(p.ref) === String(ev.id)));
}

/** Строка списка по операции «＋ Операция» (full — для карточки: всё, что она создала) */
function opItem(r, staff, full = false) {
  const form = parse(r.form, {}) || {};
  const kind = form.kind || r.hint || 'unknown';
  const events = eventsOfOp(r.id);
  const moves = movesOfOp(r.id);
  const exps = qq().expOfOp.all(r.id);
  const result = parse(r.result, []) || [];
  const ev = events.find((e) => !e.undone_at) || events[0] || null;
  const vehicle = form.vehicleId ? getVehicle(form.vehicleId) : (ev ? vehicleByPlate(ev.plate) : null);
  const plates = [...new Set([vehicle?.plate, ...events.map((e) => e.plate), ...moves.map((m) => m.plate), ...exps.map((e) => e.plate)].filter(Boolean))];
  const at = r.done_at || r.updated_at;
  const state = r.state || 'done';
  const inn = sum(moves.filter((m) => live(m) && m.dir === 'in'));
  const out = sum(moves.filter((m) => live(m) && m.dir === 'out')) + sum(exps.filter(live));
  const own = r.staff_email === staff.email;
  const mayChange = state === 'done' && (isOwnerOrAdmin(staff) || (own && Date.now() - Date.parse(at) < DAY_MS));
  const item = {
    id: `op${r.id}`, src: 'op', kind, at, by: r.staff_name || r.staff_email, own, state,
    stateAt: r.state_at || null, stateBy: r.state_by || null, stateReason: r.state_reason || null, stateInfo: parse(r.state_info, null),
    plates, vehicle: vehicle ? { id: vehicle.id, plate: vehicle.plate, name: nameOf(vehicle) } : null,
    client: text(form.clientName || ev?.client_name || moves.find((m) => m.party)?.party || form.payee || '', 100),
    from: ev?.date_from || form.bookFrom || null, to: ev?.date_to || form.bookTo || form.newTo || null,
    moneyIn: inn, moneyOut: out,
    docs: result.filter((d) => d.type === 'doc').map((d) => ({ id: d.id, contractId: d.contractId || null, number: d.number, kind: d.kind })),
    // Приход: «За что» и «Что произошло» — вместе
    note: kind === 'income' ? joinNote((moves.find(live) || moves[0])?.note, r.note) : text(form.note || r.note || '', 200), edited: Boolean(r.edited_at),
    canCancel: mayChange || (kind === 'booking' && state === 'done' && mayCancelWaiting(staff, ev, vehicle)), canEdit: mayChange && EDITABLE.includes(kind)
  };
  if (kind === 'booking') {
    const b = bookingMoney(moves);
    const extras = bookingExtras(form);
    // Остаток: аренда + доставка + залог в батах − предоплата (залог в долларах — отдельно)
    const due = int(form.total) + (extras?.deliveryFee || 0) + (extras?.returnFee || 0) + (extras?.helmetFee ? extras.helmetFee * extras.helmets : 0)
      + (extras?.deposit && isThbDeposit(extras) ? extras.deposit : 0);
    const p = prepaidOf(b, form);
    item.booking = { total: int(form.total), prepaid: b.ins.length ? b.prepaid : p.prepaid, refunded: b.refunded, method: p.method, left: due ? Math.max(0, due - p.prepaid) : null, extras };
    // Перенесена из Автопроката: метка «📥», предоплата со скриншота и что уточнить у клиента («❓»)
    if (form.wsImport) item.booking.ws = { prepaid: p.ws ? p.prepaid : 0, ask: wsAsk(form), importId: form.wsImport.importId || null };
    // «🧮 Расчёт» — в карточке: аренда по сезонам, допы, сколько взять при доставке (комиссия — владельцу, админу, агенту)
    if (full) {
      item.booking.calc = calcForCard({ opId: r.id, form, plate: vehicle?.plate || ev?.plate || null, from: item.from, to: item.to, prepaid: p.prepaid, method: p.method }, staff);
      item.booking.left = item.booking.calc.collect;
    }
  }
  if (!full) return item;
  return {
    ...item,
    form,
    done: result,
    history: parse(r.history, []) || [],
    events: events.map((e) => ({ id: e.id, kind: e.kind, plate: e.plate, from: e.date_from, to: e.date_to, client: e.client_name || '', phone: e.client_phone || '', note: e.note || '', cancelled: Boolean(e.undone_at), wa: e.wa_status })),
    moves: moves.map((m) => ({ id: m.id, dir: m.dir, kind: m.kind, category: m.category, catName: catNames(m), amount: m.amount, currency: m.currency, thb: m.thb, method: m.method, note: m.note || '', at: m.at, cancelled: Boolean(m.deleted_at), reason: m.deleted_reason || null })),
    expenses: exps.map((e) => ({ id: e.id, thb: e.thb, amount: e.amount, currency: e.currency, category: e.category, method: e.method, vendor: e.vendor || '', staffId: e.staff_id || null, plate: e.plate || null, noCar: e.no_car || null, note: e.note || '', cancelled: Boolean(e.deleted_at), reason: e.deleted_reason || null }))
  };
}

/** Строка по статусу из «Парка» или выдаче по договору (без «＋ Операция») */
function eventItem(e, staff, full = false) {
  const vehicle = vehicleByPlate(e.plate);
  const moves = movesOfEvent(e.id);
  const own = e.by_email === staff.email;
  const state = e.undone_at ? 'cancelled' : 'done';
  const mayChange = state === 'done' && (isOwnerOrAdmin(staff) || (own && Date.now() - Date.parse(e.at) < DAY_MS));
  const item = {
    id: `ev${e.id}`, src: 'event', kind: e.doc_id ? 'contract' : 'status', status: e.kind, at: e.at, by: e.by_name || e.by_email, own, state,
    stateAt: e.undone_at || null, stateBy: e.undone_by || null, stateReason: null, stateInfo: null,
    plates: [e.plate], vehicle: vehicle ? { id: vehicle.id, plate: vehicle.plate, name: nameOf(vehicle) } : { id: null, plate: e.plate, name: '' },
    client: e.client_name || '', from: e.date_from, to: e.date_to, docId: e.doc_id || null,
    moneyIn: sum(moves.filter((m) => live(m) && m.dir === 'in')), moneyOut: sum(moves.filter((m) => live(m) && m.dir === 'out')),
    docs: [], note: e.note || '', edited: Boolean(e.edited_at),
    // Выдачу по договору отменяют в договоре («Отменить выдачу») — там и документы
    canCancel: (mayChange && !e.doc_id) || (state === 'done' && mayCancelWaiting(staff, e, vehicle)), canEdit: false
  };
  if (!full) return item;
  return {
    ...item, form: null, done: [], history: [],
    events: [{ id: e.id, kind: e.kind, plate: e.plate, from: e.date_from, to: e.date_to, client: e.client_name || '', phone: e.client_phone || '', note: e.note || '', cancelled: Boolean(e.undone_at), wa: e.wa_status }],
    moves: moves.map((m) => ({ id: m.id, dir: m.dir, kind: m.kind, category: m.category, catName: catNames(m), amount: m.amount, currency: m.currency, thb: m.thb, method: m.method, note: m.note || '', at: m.at, cancelled: Boolean(m.deleted_at), reason: m.deleted_reason || null })),
    expenses: []
  };
}

/** Что сотруднику видно: владельцу и админу — всё; остальным — свои, операции своих видов, статусы — при доступе к «Парку» */
function visible(item, staff, kinds) {
  if (isOwnerOrAdmin(staff) || item.own) return true;
  // Агент вне офиса — только свои операции
  if (isExternal(staff)) return false;
  if (item.src === 'op') return kinds.has(item.kind);
  return can(staff, 'fleet.view');
}

const mayOpen = (staff) => anyKind(staff) || can(staff, 'fleet.edit');

function itemById(id, staff, full) {
  const m = /^(op|ev)(\d+)$/.exec(String(id || ''));
  if (!m) throw new HttpError(404, 'not_found');
  if (m[1] === 'op') {
    const r = qq().op.get(Number(m[2]));
    if (!r || r.status !== 'done') throw new HttpError(404, 'not_found');
    return { row: r, item: opItem(r, staff, full) };
  }
  const e = getEvent(Number(m[2]));
  if (!e) throw new HttpError(404, 'not_found');
  // Событие операции — открываем операцию
  if (e.op_id) return itemById(`op${e.op_id}`, staff, full);
  return { event: e, item: eventItem(e, staff, full) };
}

/** Права на операцию (кнопки в карточке брони): { id, canCancel, canEdit } или null */
export function opsRights(id, staff) {
  try {
    if (!mayOpen(staff)) return null;
    const { item } = itemById(id, staff, false);
    return { id: item.id, canCancel: Boolean(item.canCancel), canEdit: Boolean(item.canEdit) };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------ Список */

export async function opsList(staff, req, res, url) {
  if (!mayOpen(staff)) throw new HttpError(403, 'no_section_access');
  const p = url.searchParams;
  const today = todayIso();
  const from = isDay(p.get('from')) ? p.get('from') : new Date(Date.parse(`${today}T00:00:00Z`) - 29 * DAY_MS).toISOString().slice(0, 10);
  const to = isDay(p.get('to')) ? p.get('to') : today;
  const fromIso = new Date(Date.parse(`${from}T00:00:00+07:00`)).toISOString();
  const toIso = new Date(Date.parse(`${to}T00:00:00+07:00`) + DAY_MS).toISOString();
  const kinds = new Set(allowedOps(staff));
  const items = [
    ...qq().done.all(fromIso, toIso).map((r) => opItem(r, staff)),
    ...eventsBetween(fromIso, toIso).filter((e) => !e.op_id).map((e) => eventItem(e, staff))
  ].filter((it) => visible(it, staff, kinds));
  const kind = String(p.get('kind') || '');
  const qs = String(p.get('q') || '').trim().toLowerCase();
  const out = items
    .filter((it) => !kind || it.kind === kind || (kind === 'cancelled' && it.state === 'cancelled'))
    .filter((it) => p.get('mine') !== '1' || it.own)
    .filter((it) => !qs || [...it.plates, it.client, it.by, it.vehicle?.name, it.note, ...it.docs.map((d) => d.number)].some((x) => String(x || '').toLowerCase().includes(qs)))
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    .slice(0, 500);
  sendJson(res, 200, { from, to, items: out, total: out.length, seeAll: isOwnerOrAdmin(staff) });
}

export async function opsOne(staff, req, res, url) {
  if (!mayOpen(staff)) throw new HttpError(403, 'no_section_access');
  const { item } = itemById(url.searchParams.get('id'), staff, true);
  if (!visible(item, staff, new Set(allowedOps(staff)))) throw new HttpError(404, 'not_found');
  // Правка расхода: зарплату и переработку — на сотрудника из списка
  sendJson(res, 200, { item, ...(item.canEdit && ['expense', 'payout'].includes(item.kind) ? { payees: payees() } : {}) });
}

/* ------------------------------------------------------------ Отмена */

/**
 * Отчёт об отмене или правке: where — 'fleet' (рабочая группа), 'money' (группа бухгалтера, без неё —
 * рабочая), 'both' (рабочая и копией бухгалтеру: событие парка, в котором были деньги)
 */
async function tellGroup(lines, mark, staff, where = 'fleet') {
  const textOf = [...lines.filter(Boolean), `[portal #${mark} · ${who(staff)}]`].join('\n');
  const wa = await (where === 'money' ? postMoneyEvent(textOf) : postFleetEvent(textOf));
  if (where === 'both') await postMoneyCopy(textOf).catch((err) => console.error('Money copy to the finance group failed:', err.message));
  return wa.status;
}

const KIND_EN = {
  booking: 'Booking', issue: 'Rented', return: 'Return', swap: 'Vehicle swap', extend: 'Extension', service: 'Service', expense: 'Expense',
  income: 'Payment', deposit_refund: 'Deposit returned', payout: 'Payout', status: 'Status', contract: 'Contract'
};

export async function opsCancel(staff, req, res) {
  if (!mayOpen(staff)) throw new HttpError(403, 'no_section_access');
  const body = await readJson(req);
  const { undo, ...out } = await cancelOperation(staff, body);
  sendJson(res, 200, out);
}

/**
 * Отменить операцию или статус: кнопка «✖ Отменить» в «Операциях» и в карточке брони.
 * system — Аналитик по ответу сотрудника «отменили» (решение владельца 22.12): только бронь, права не проверяем;
 *   деньги брони — факт: предоплата остаётся компании (по правилу невозвратная), а если ответили «вернули» — возврат.
 * quiet — «Cancelled» в группу не писать: там уже ответили «отменили».
 * { ok, wa, undo } — undo: что вернуть кнопкой «↩ Отменить» в «Сделал сам» у Аналитика
 */
export async function cancelOperation(staff, body, { system = false, quiet = false } = {}) {
  const found = itemById(body.id, staff, true);
  const { item } = found;
  // Бронь: причина кнопкой (клиент пропал, отказался, мы отменили, другое) + комментарий — bookingCancel.js
  const bc = await import('./bookingCancel.js');
  const isBooking = found.event ? found.event.kind === 'reserve' : item.kind === 'booking';
  if (system) {
    if (item.state !== 'done') throw new HttpError(409, 'already_cancelled');
    if (!isBooking || found.event?.doc_id) throw new HttpError(409, 'cancel_not_allowed');
  } else if (!item.canCancel) throw new HttpError(403, item.state !== 'done' ? 'already_cancelled' : 'cancel_not_allowed');
  const undo = { opId: null, events: [], moves: [], refKeys: [], gone: null };
  const post = (lines, mark, where) => (quiet ? Promise.resolve('skipped') : tellGroup(lines, mark, staff, where));
  const code = isBooking && bc.CANCEL_REASONS.includes(body.reasonCode) ? body.reasonCode : null;
  if (code === 'other' && text(body.reason, 200).length < 3) throw new HttpError(400, 'comment_required');
  const reason = code ? bc.reasonText(code, text(body.reason, 200)).slice(0, 200) : text(body.reason, 200);
  if (reason.length < 3) throw new HttpError(400, 'reason_required');
  const lines = [];
  const info = {};
  const plate = item.plates[0] || '';

  if (found.event) {
    const e = found.event;
    statusCall(() => undoEvent(e.id, staff));
    undo.events.push(e.id);
    let paid = 0;
    let prepaid = 0;
    if (system) {
      // Деньги брони — факт: остаются компании; ответили «вернули» — возврат (запись «Возврат предоплаты»)
      const moves = movesOfEvent(e.id).filter(live);
      const left = sum(moves.filter((m) => m.dir === 'in')) - sum(moves.filter((m) => m.dir === 'out'));
      const back = left > 0 ? refundOf(body.refund, left) : 0;
      if (back > 0) {
        const mv = addCashMove({ dir: 'out', kind: 'booking_refund', category: 'rent', amount: back, currency: 'THB', method: body.refund?.method || null,
          vehicleId: item.vehicle?.id, party: item.client, note: `возврат предоплаты: ${reason}`, eventId: e.id }, staff);
        undo.moves.push(mv.id);
        paid += 1;
      }
      prepaid = Math.max(0, left - back);
    } else {
      for (const m of movesOfEvent(e.id)) if (live(m)) { cancelMove(m.id, staff, reason); paid += 1; }
    }
    if (code) undo.gone = await afterBookingReason(bc, code, text(body.reason, 200), [e], { client: { name: e.client_name || '', phone: e.client_phone || '' }, prepaid, item, refund: body.refund, keptAt: body.keptAt }, staff);
    if (code) undo.refKeys.push(`portal:${e.id}`);
    invalidateFleet();
    const wa = await post([`Cancelled`, `#${e.plate} ${item.vehicle?.name || ''}`.trim(), `${KIND_EN.status}: ${e.kind}`,
      `Reason: ${code ? bc.reasonText(code, text(body.reason, 200), 'en') : reason}`], e.id, paid ? 'both' : 'fleet');
    console.log(`Operation ev${e.id} cancelled by ${staff.email}`);
    return { ok: true, wa, undo };
  }

  const r = found.row;
  const kind = item.kind;
  const moves = movesOfOp(r.id);
  const events = eventsOfOp(r.id).filter((e) => !e.undone_at);

  if (kind === 'booking') {
    const b = bookingMoney(moves);
    const left = b.prepaid - b.refunded;
    if (left > 0) {
      // Аналитик: без ответа «вернули» предоплата остаётся компании (по правилу невозвратная)
      const asked = system ? { ...body.refund, mode: refundOf(body.refund, left) >= left ? 'returned' : refundOf(body.refund, left) > 0 ? 'partial' : 'kept' } : body.refund;
      // Предоплата перешла в другую бронь или аренду клиента: в выручку она войдёт там
      const mode = system && body.refund?.mode === 'moved' ? 'moved' : REFUND_MODES.includes(asked?.mode) && !(system && asked.mode === 'mistake') ? asked.mode : null;
      if (!mode) throw new HttpError(400, 'refund_mode_required');
      const method = PAY_METHODS.includes(asked?.method) ? asked.method : null;
      let back = 0;
      if (mode === 'returned') back = left;
      if (mode === 'partial') {
        back = system ? refundOf(asked, left) : int(asked?.amount) || 0;
        if (!(back > 0 && back < left)) throw new HttpError(400, 'bad_refund_amount');
      }
      if (mode === 'mistake') {
        for (const m of b.ins) cancelMove(m.id, staff, `ошибочная бронь: ${reason}`);
      } else if (back > 0) {
        const mv = addCashMove({ dir: 'out', kind: 'booking_refund', category: 'rent', amount: back, currency: 'THB', method, vehicleId: item.vehicle?.id, party: item.client, note: `возврат предоплаты: ${reason}`, opId: r.id }, staff);
        undo.moves.push(mv.id);
      }
      Object.assign(info, { mode, prepaid: left, returned: mode === 'mistake' ? 0 : back, kept: ['mistake', 'moved'].includes(mode) ? 0 : left - back, method });
      lines.push(mode === 'mistake' ? `Prepaid ${money(left)}: entered by mistake, removed`
        : mode === 'moved' ? `Prepaid ${money(left)}: moved to the client's other rental`
        : back ? `Prepaid returned: ${money(back)}${method ? ` (${method})` : ''}${left - back > 0 ? ` · kept: ${money(left - back)}` : ''}`
          : `Prepaid kept by the company: ${money(left)}`);
    }
    dropBookingDiscount(r.id); // скидка отменённой брони больше не действует и не ждёт решения
    dropPrepayReview(r.id); // и предоплата ниже правил — тоже
  } else {
    for (const m of moves) if (live(m)) cancelMove(m.id, staff, reason);
  }
  // Были ли в операции деньги (тогда об отмене знает и бухгалтер)
  const hadMoney = moves.some(live) || qq().expOfOp.all(r.id).some(live);
  for (const e of events) statusCall(() => undoEvent(e.id, staff));
  undo.opId = r.id;
  undo.events.push(...events.map((e) => e.id));
  // Ремонт: отменили «в ремонт» — снова исправна; отменили «из ремонта» — снова в ремонте
  for (const e of events.filter((x) => x.kind === 'service' || (kind === 'service' && x.kind === 'free'))) {
    const v = vehicleByPlate(e.plate);
    if (v) setRepair(v.id, e.kind === 'service' ? 'ok' : 'in_repair', staff.email);
  }
  for (const x of qq().expOfOp.all(r.id)) if (live(x)) qq().expDel.run(new Date().toISOString(), who(staff), reason, x.id);
  if (code) info.reasonCode = code;
  qq().setState.run('cancelled', new Date().toISOString(), who(staff), reason, JSON.stringify(info), r.id);
  if (code) {
    const form = parse(r.form, {}) || {};
    const reserves = eventsOfOp(r.id).filter((e) => e.kind === 'reserve');
    undo.gone = await afterBookingReason(bc, code, text(body.reason, 200), reserves,
      { client: { name: text(form.clientName, 100), phone: text(form.clientPhone, 40) }, crmId: Number(form.clientId) || null, prepaid: info.kept || 0, item,
        // Предоплата не в «Операциях» (бронь из Автопроката, отчёт группы): что с ней — из формы или ответа
        refund: info.mode ? { mode: info.mode, amount: info.returned } : body.refund, keptAt: body.keptAt }, staff);
    if (reserves[0]) undo.refKeys.push(`portal:${reserves[0].id}`);
  }
  invalidateFleet();
  const docs = item.docs.map((d) => d.number).filter(Boolean);
  const wa = await post([
    'Cancelled', plate ? `#${plate} ${item.vehicle?.name || ''}`.trim() : null,
    `${KIND_EN[kind] || kind}${item.from && item.to ? ` ${item.from.split('-').reverse().join('.')}–${item.to.split('-').reverse().join('.')}` : ''}${item.client ? ` · ${item.client}` : ''}`,
    ...lines, docs.length ? `Documents stay: ${docs.join(', ')}` : null, `Reason: ${code ? bc.reasonText(code, text(body.reason, 200), 'en') : reason}`
  ], `op${r.id}`, MONEY_KINDS.has(kind) ? 'money' : hadMoney ? 'both' : 'fleet');
  console.log(`Operation op${r.id} («${kind}») cancelled by ${staff.email}`);
  // Бронь по заявке: тест или ошибка — заявка закрывается сама; «клиент пропал / отказался» — «Отказ»;
  // иначе заявка снова «В работе» (requestDeals.js)
  const requestId = kind === 'booking' ? Number((parse(r.form, {}) || {}).requestId) || 0 : 0;
  if (requestId) {
    try {
      const { afterBookingCancel } = await import('./requestDeals.js');
      await afterBookingCancel({ requestId, opId: r.id, opAt: r.done_at || r.updated_at, reason, mode: info.mode || null, code: code || null });
    } catch (err) {
      console.error(`Operation op${r.id}: request #${requestId} after the cancel failed:`, err.message);
    }
  }
  return { ok: true, wa, undo };
}

/** Сколько вернуть клиенту по ответу «вернули»: { mode: 'returned' } — всё, { amount } — часть, иначе 0 */
function refundOf(refund, left) {
  if (!refund || refund.mode === 'kept') return 0;
  if (refund.mode === 'returned') return left;
  const n = int(refund.amount) || 0;
  return n > 0 ? Math.min(n, left) : 0;
}

/**
 * Вернуть отменённое Аналитиком (кнопка «↩ Отменить» в «Сделал сам»): операция снова в силе,
 * события брони — назад, запись возврата предоплаты — снята, запись об отмене — удалена
 */
export async function restoreOperation(undo, staff) {
  if (!undo) return false;
  if (undo.opId) qq().setState.run(null, null, null, null, null, undo.opId);
  for (const id of undo.events || []) statusCall(() => redoEvent(id));
  for (const id of undo.moves || []) cancelMove(id, staff, 'Аналитик: отмену брони вернули');
  if (undo.refKeys?.length || undo.gone) {
    const bc = await import('./bookingCancel.js');
    bc.dropCancels(undo.refKeys || [], undo.gone, staff);
  }
  invalidateFleet();
  console.log(`Operation ${undo.opId ? `op${undo.opId}` : `ev${(undo.events || [])[0]}`}: cancel undone by ${staff.email}`);
  return true;
}

/**
 * Отмена брони портала с причиной-кодом: запись в booking_cancels (у каждой брони — своё событие портала);
 * «Клиент пропал» — заметка клиенту в CRM и метка «⚠ Только по предоплате»
 */
async function afterBookingReason(bc, code, comment, events, { client, crmId = null, prepaid = 0, item, refund = null, keptAt = null }, staff) {
  try {
    const first = events[0];
    if (!first) return null;
    const refs = events.map((e) => `portal:${e.id}`);
    // Номер карточки брони («Б-0012»): карточка по первому событию брони
    const num = db.raw.prepare('SELECT num FROM deal_cards WHERE origin = ?').get(`booking:portal:${first.id}:${first.plate_key}`)?.num;
    const cardNo = num ? `Б-${String(num).padStart(4, '0')}` : null;
    const cancelId = bc.recordCancel({ refKey: refs[0], refs, plateKey: first.plate_key, plate: first.plate, cardNo, from: first.date_from, to: first.date_to || first.date_from,
      code, comment: comment || null, client, crmId, prepaid, refund: refund?.mode ? refund : { mode: 'kept' }, keptAt }, staff);
    if (code === 'gone') {
      return await bc.markClientGone({ cancelId, cardNo: cardNo || '', plate: first.plate, model: item.vehicle?.name || '', from: first.date_from, to: first.date_to || first.date_from,
        prepaid, client, crmId }, staff);
    }
  } catch (err) {
    console.error('Booking cancel reason failed:', err.message);
  }
  return null;
}

/* ------------------------------------------------------------ Изменить */

function pushHistory(r, staff, what) {
  const list = parse(r.history, []) || [];
  list.push({ at: new Date().toISOString(), by: who(staff), what: what.slice(0, 300) });
  return JSON.stringify(list.slice(-50));
}

/** Правка расхода: сумма, способ, заметка, статья; зарплата и переработка — на сотрудника, без техники */
function updateExpense(x, ch) {
  const amount = ch.amount === undefined ? x.amount : num(ch.amount);
  if (!(amount > 0)) throw new HttpError(400, 'bad_amount');
  const currency = /^[A-Z]{3}$/.test(String(ch.currency || '')) ? ch.currency : x.currency;
  const rate = currency === 'THB' ? 1 : currentRates().rates[currency];
  if (!rate) throw new HttpError(400, 'bad_currency');
  const method = ch.method === undefined ? x.method : (PAY_METHODS.includes(ch.method) ? ch.method : null);
  if (!method) throw new HttpError(400, 'method_required');
  const category = EXPENSE_CATEGORIES.includes(ch.category) ? ch.category : x.category;
  // Личный расход — с пояснением. Старые записи без него править можно, пока не меняют статью и само пояснение
  const note = ch.note === undefined ? x.note : (text(ch.note, 300) || null);
  if (needsNote(category) && (category !== x.category || (note || '') !== (x.note || '')) && !noteSays(note)) throw new HttpError(400, 'note_required');
  let staffId = null;
  let vendor = x.vendor;
  let plate = x.plate;
  let vehicleId = x.vehicle_id;
  if (STAFF_PAY.has(category)) {
    const payee = payeeOf(ch.staffId === undefined ? x.staff_id : ch.staffId);
    if (!payee) throw new HttpError(400, 'payee_required');
    staffId = payee.id;
    vendor = payee.name;
    plate = null;
    vehicleId = null;
  } else if (x.staff_id) vendor = null;    // была зарплата, стала другая статья — сотрудник больше не получатель
  // Номер машины — в расход, где его не было. Налог и страховка — за конкретную машину (решение владельца 29.12);
  // старую запись без номера править можно, пока не меняют статью и пояснение
  let noCar = staffId ? null : x.no_car;
  if (!staffId && !vehicleId && !plate) {
    const said = String(ch.plate ?? '').replace(/\D/g, '');
    const typed = said ? vehicleByPlate(said) : null;
    if (said && !typed) throw new HttpError(400, 'unknown_plate');
    const mark = ch.noCar === undefined ? x.no_car : noCarOf(ch.noCar);
    const touched = category !== x.category || (note || '') !== (x.note || '') || ch.noCar !== undefined;
    const car = category === 'agents' ? { ok: true, vehicle: typed, noCar: mark } : carFor({ category, note: [vendor, note].filter(Boolean).join(' '), vehicle: typed, noCar: mark });
    if (!car.ok && touched) throw new HttpError(400, 'car_required');
    if (typed || (touched && car.vehicle)) { plate = car.vehicle.plate; vehicleId = car.vehicle.id; }
    noCar = plate ? null : car.noCar;
  }
  qq().expUpd.run(amount, currency, Math.round(amount * rate), method, note, category,
    staffId, vendor, plate, vehicleId, noCar, x.id);
  return { thb: Math.round(amount * rate), category, method, payee: staffId ? vendor : null, unlinked: Boolean(x.plate) && !plate,
    linked: !x.plate && plate ? { plate, id: vehicleId } : null, noCar, marked: (noCar || null) !== (x.no_car || null) };
}

export async function opsEdit(staff, req, res) {
  if (!mayOpen(staff)) throw new HttpError(403, 'no_section_access');
  const body = await readJson(req);
  const found = itemById(body.id, staff, true);
  const { item } = found;
  if (!item.canEdit || !found.row) throw new HttpError(403, item.state !== 'done' ? 'already_cancelled' : 'edit_not_allowed');
  const r = found.row;
  const ch = body.changes || {};
  const form = parse(r.form, {}) || {};
  const kind = item.kind;
  const moves = movesOfOp(r.id);
  const what = [];
  let report = null;

  if (kind === 'booking') {
    const ev = eventsOfOp(r.id).find((e) => !e.undone_at && e.kind === 'reserve');
    if (!ev) throw new HttpError(409, 'not_active');
    // Комбо: машины и даты кусков правкой не меняем (брони стоят на нескольких машинах) — отменить и оформить заново
    if (comboOfForm(form) && ((ch.vehicleId && keyOf(getVehicle(ch.vehicleId)?.plate) !== keyOf(ev.plate)) || (ch.from && ch.from !== ev.date_from) || (ch.to && ch.to !== ev.date_to))) {
      throw new HttpError(400, 'combo_edit');
    }
    const vehicle = ch.vehicleId ? getVehicle(ch.vehicleId) : vehicleByPlate(ev.plate);
    if (!vehicle) throw new HttpError(400, 'no_vehicle');
    const from = ch.from ?? ev.date_from;
    const to = ch.to ?? ev.date_to;
    // Комбо: бронь у каждой машины — на её куске, а срок аренды — весь (с первого куска по последний)
    const combo = comboOfForm(form);
    const termFrom = combo ? form.bookFrom || from : from;
    const termTo = combo ? form.bookTo || to : to;
    const total = ch.total === undefined ? int(form.total) : int(ch.total);
    // Агент вне офиса: другая техника или даты — только если свободны (дни этой же брони не мешают);
    // цена ниже прайса — с причиной, как в новой брони
    if (isExternal(staff) && (keyOf(vehicle.plate) !== keyOf(ev.plate) || from !== ev.date_from || to !== ev.date_to || total !== int(form.total))) {
      // Комбо агента: свобода и прайс — по кускам (дни этой же брони не мешают)
      const comboNow = combo ? await comboCheck(combo, termFrom, termTo, { exceptOpId: r.id }).catch(() => null) : null;
      if (combo && !comboNow) throw new HttpError(409, 'status_unknown');
      const agentCheck = await agentBookingCheck(staff, vehicle, termFrom, termTo, { total, discountReason: ch.discountReason ?? form.discountReason, discountComment: ch.discountComment ?? form.discountComment,
        agentPriceMode: form.agentPrice?.mode === 'own' ? 'own' : undefined }, r.id, comboNow);
      // «Своя цена»: доля компании — по прайсу новых дат или техники
      if (agentCheck?.agentPrice) form.agentPrice = agentCheck.agentPrice;
    }
    let paid = ch.paid === undefined ? null : (num(ch.paid) || 0);
    const method = ch.payMethod === undefined ? undefined : (PAY_METHODS.includes(ch.payMethod) ? ch.payMethod : null);
    const b = bookingMoney(moves);
    // Бронь из Автопроката: предоплата со скриншота (денег в портале нет). Та же сумма в форме — не новые деньги
    const wsPaid = form.wsImport && !b.ins.length ? prepaidOf(b, form).prepaid : null;
    if (wsPaid !== null && paid === wsPaid) paid = null;
    const prepaid = paid === null ? (wsPaid ?? b.prepaid) : paid;
    // Предоплата может покрыть и доставку, и залог в батах — не больше всей суммы брони
    const exNow = bookingExtras({ ...form, ...Object.fromEntries(EXTRA_FIELDS.filter((k) => ch[k] !== undefined).map((k) => [k, ch[k]])) }) || {};
    const due = (total || 0) + (exNow.deliveryFee || 0) + (exNow.returnFee || 0) + (exNow.helmetFee ? exNow.helmetFee * exNow.helmets : 0) + (exNow.deposit && isThbDeposit(exNow) ? exNow.deposit : 0);
    if (total && prepaid > due) throw new HttpError(400, 'prepaid_over_total');
    // Предоплата без способа оплаты — нельзя (касса и Daily Report разойдутся)
    if (prepaid > 0 && !(method === undefined ? b.ins[0]?.method : method)) throw new HttpError(400, 'method_required');
    // Деньги: одна запись предоплаты — меняем её; не было — добавляем; убрали — отменяем
    if (paid !== null && paid !== b.prepaid) {
      if (paid > 0 && b.ins.length) {
        updateMove(b.ins[0].id, { amount: paid, method: method === undefined ? b.ins[0].method : method });
        for (const m of b.ins.slice(1)) cancelMove(m.id, staff, 'бронь изменена');
      } else if (paid > 0) {
        addCashMove({ dir: 'in', kind: 'booking', category: 'rent', amount: paid, currency: 'THB', method: method ?? null, vehicleId: vehicle.id, party: ch.clientName ?? ev.client_name, note: `предоплата брони ${from}–${to}`, opId: r.id }, staff);
      } else for (const m of b.ins) cancelMove(m.id, staff, 'бронь изменена: без предоплаты');
      what.push(`предоплата ${b.prepaid} → ${paid} ฿`);
    } else if (method !== undefined && b.ins.length && method !== b.ins[0].method) {
      updateMove(b.ins[0].id, { method });
      what.push(`способ оплаты → ${method || '—'}`);
    }
    // Сколько взять при доставке (выдаче): аренда + допы + залог в батах − предоплата
    const collect = Math.max(0, (total || 0) + (exNow.deliveryFee || 0) + (exNow.returnFee || 0) + (exNow.helmetFee ? exNow.helmetFee * exNow.helmets : 0)
      + (exNow.deposit && isThbDeposit(exNow) ? exNow.deposit : 0) - prepaid);
    const payLine = [total ? `Total: ${money(total)}` : '', prepaid ? `Prepaid: ${money(prepaid)}` : '', total ? `To collect: ${money(collect)}` : ''].filter(Boolean).join(' · ');
    const note = [payLine, text(ch.note ?? form.note ?? '', 200)].filter(Boolean).join(' · ');
    const e2 = statusCall(() => editEvent(ev.id, { plate: vehicle.plate, from, to, clientName: ch.clientName, clientPhone: ch.clientPhone, note }));
    const dd = (a, b) => [a, b].map((x) => (x ? `${x.slice(8, 10)}.${x.slice(5, 7)}` : '—')).join('–');
    if (keyOf(ev.plate) !== keyOf(e2.plate)) what.push(`техника #${ev.plate} → #${e2.plate}`);
    if (ev.date_from !== e2.date_from || ev.date_to !== e2.date_to) what.push(`даты ${dd(ev.date_from, ev.date_to)} → ${dd(e2.date_from, e2.date_to)}`);
    if ((ev.client_name || '') !== (e2.client_name || '') || (ev.client_phone || '') !== (e2.client_phone || '')) {
      what.push(`клиент ${[ev.client_name, ev.client_phone].filter(Boolean).join(' ') || '—'} → ${[e2.client_name, e2.client_phone].filter(Boolean).join(' ') || '—'}`);
    }
    if (total !== int(form.total)) what.push(`сумма ${int(form.total) || 0} → ${total || 0} ฿`);
    // Шлемы, кресло, адрес и время доставки: что прислали — меняем, остальное как было
    const extrasBefore = bookingExtras(form);
    const extrasForm = { ...form };
    for (const k of EXTRA_FIELDS) if (ch[k] !== undefined) extrasForm[k] = ch[k];
    const extras = bookingExtras(extrasForm);
    what.push(...extrasDiff(extrasBefore, extras));
    // Бронь из Автопроката: уточнили и поменяли — «❓ уточнить» по этому пункту снимается
    if (form.wsImport && Array.isArray(form.wsImport.ask)) {
      const changed = (keys) => keys.some((k) => ch[k] !== undefined && String(ch[k] ?? '') !== String(form[k] ?? ''));
      const done = new Set([...(changed(['handover', 'deliveryAddress', 'deliveryTime']) ? ['place'] : []), ...(changed(['helmets', 'helmetMode']) ? ['helmets'] : []),
        ...(ch.clientPay ? ['pay'] : [])]);
      form.wsImport.ask = form.wsImport.ask.filter((x) => !done.has(x));
    }
    for (const k of EXTRA_FIELDS) if (ch[k] !== undefined) form[k] = ch[k] === null ? '' : String(ch[k]);
    // Предоплату убрали (0) или причины ещё нет — «оплатит при получении»; другую причину (друг, торг) не трогаем
    if (paid === 0 && (b.prepaid > 0 || !form.prepayReason)) form.prepayReason = 'onsite';
    else if (paid > 0 && form.prepayReason === 'onsite') form.prepayReason = '';
    // Цена по «Прайсу» на даты брони: другие даты или техника — снимок заново (иначе — как при брони)
    // Комбо: машины и даты не меняются — снимок по кускам остаётся
    if (!combo && (!form.priceSnap || keyOf(vehicle.plate) !== keyOf(ev.plate) || from !== ev.date_from || to !== ev.date_to)) {
      form.priceSnap = priceSnap((await getFleet()).pricing, vehicle.plate, from, to) || form.priceSnap || null;
    }
    Object.assign(form, {
      vehicleId: vehicle.id, bookFrom: termFrom, bookTo: termTo, total: total ?? '', paid: String(prepaid || ''),
      ...(method !== undefined ? { payMethod: method || '' } : {}),
      ...(ch.clientName !== undefined ? { clientName: text(ch.clientName, 100) } : {}), ...(ch.clientPhone !== undefined ? { clientPhone: text(ch.clientPhone, 40) } : {}),
      ...(ch.note !== undefined ? { note: text(ch.note, 200) } : {})
    });
    invalidateFleet();
    const calcFrom = combo ? termFrom : e2.date_from;
    const calcTo = combo ? termTo : e2.date_to;
    const calc = bookingCalc({ form, from: calcFrom, to: calcTo, quote: form.priceSnap, prepaid, prepaidMethod: method === undefined ? b.ins[0]?.method : method });
    report = bookingReport({ head: isDelivery(extras) ? 'Booking & delivery changed' : 'Booking changed', vehicle: nameOf(vehicle), plate: e2.plate,
      from: calcFrom, to: calcTo, form, prepaid, prepaidMethod: method === undefined ? b.ins[0]?.method : method, combo: combo ? form.combo : null,
      clientName: e2.client_name, clientPhone: e2.client_phone, manager: who(staff), agent: isExternal(staff), calc,
      prepay: prepaid === 0 && form.prepayReason === 'onsite' ? { ...(form.prepay || {}), reason: 'onsite', below: false } : form.prepay });
  } else if (['income', 'deposit_refund', 'extend'].includes(kind)) {
    const m = moves.find((x) => live(x) && (kind !== 'extend' || x.kind === 'extension'));
    if (!m) throw new HttpError(409, 'not_active');
    const amount = ch.amount === undefined ? m.amount : num(ch.amount);
    const updated = updateMove(m.id, { amount, method: ch.method, note: ch.note });
    what.push(`${m.amount} ${m.currency} → ${updated.amount} ${updated.currency}${ch.method !== undefined ? ` · ${updated.method || '—'}` : ''}`);
    report = [`Changed: ${KIND_EN[kind]} ${money(m.thb)} → ${money(updated.thb)}${updated.method ? ` (${updated.method})` : ''}`, item.plates[0] ? `#${item.plates[0]}` : null].filter(Boolean).join('\n');
  } else if (['expense', 'payout'].includes(kind)) {
    const x = qq().expOfOp.all(r.id).find(live);
    if (!x) throw new HttpError(409, 'not_active');
    const u = updateExpense(x, ch);
    if (u.thb !== x.thb) what.push(`${x.thb} → ${u.thb} THB`);
    if (u.method !== x.method) what.push(`способ оплаты → ${u.method}`);
    if (u.category !== x.category) what.push(`статья ${x.category} → ${u.category}`);
    if (u.payee && u.payee !== x.vendor) what.push(`сотрудник → ${u.payee}`);
    if (u.unlinked) what.push(`без техники (было #${x.plate})`);
    if (u.linked) what.push(`машина → #${u.linked.plate}`);
    if (u.marked && !u.linked) what.push(u.noCar === 'private' ? 'личная техника' : u.noCar === 'company' ? 'налог или страховка компании' : 'без отметки');
    if ((ch.note ?? x.note ?? '') !== (x.note ?? '')) what.push('заметка');
    // Что поменялось — в форму операции (её видно в карточке)
    form.expense = { ...(form.expense || {}), amount: String(ch.amount ?? form.expense?.amount ?? x.amount), method: u.method, category: u.category,
      ...(u.payee ? { staffId: Number(ch.staffId ?? x.staff_id), vehicleId: null } : {}) };
    if (u.unlinked) form.vehicleId = null;
    if (u.linked) { form.vehicleId = u.linked.id; form.expense.vehicleId = u.linked.id; }
    report = [`Changed: ${KIND_EN[kind]} ${money(x.thb)}${u.thb !== x.thb ? ` → ${money(u.thb)}` : ''} (${u.method})`,
      u.payee ? `${u.category === 'overtime' ? 'Staff overtime' : 'Salary'} — ${u.payee}` : null, u.unlinked ? `Not a cost of #${x.plate}` : null, u.linked ? `#${u.linked.plate}` : null].filter(Boolean).join('\n');
  } else throw new HttpError(400, 'not_editable');

  if (!what.length) return sendJson(res, 200, { ok: true, changed: false });
  qq().setForm.run(JSON.stringify(form), new Date().toISOString(), pushHistory(r, staff, what.join('; ')), r.id);
  // Деньги — бухгалтеру; бронь — в рабочую (поменяли предоплату — и бухгалтеру копией)
  const where = MONEY_KINDS.has(kind) || kind === 'extend' ? 'money' : what.some((w) => w.startsWith('предоплата') || w.startsWith('способ оплаты')) ? 'both' : 'fleet';
  // Одной строкой с переносами — пустые строки между блоками отчёта брони остаются
  const wa = report ? await tellGroup([report.split('\n').filter((l) => !/^\[portal /.test(l)).join('\n')], `op${r.id}`, staff, where) : null;
  console.log(`Operation op${r.id} («${kind}») changed by ${staff.email}: ${what.join('; ')}`);
  sendJson(res, 200, { ok: true, changed: true, wa });
}

/* ------------------------------------------------------- Комбо (combo.js, comboBooking.js) */

/** Куски брони-комбо из формы: [{ from, to, days, vehicleId, plate, model, perDay, total }] или null */
function comboOfForm(form) {
  return form?.kind === 'booking' && Array.isArray(form.combo) && form.combo.length >= 2 ? form.combo : null;
}

/** Куски брони-комбо по номеру операции (или null) */
export function bookingCombo(opId) {
  const r = opId ? qq().op.get(Number(opId) || 0) : null;
  return r ? comboOfForm(parse(r.form, {})) : null;
}

/** Кусок комбо этой машины, который идёт в день day (или ближайший после) — до какого дня она у клиента */
export function comboSegmentFor(opId, vehicleId, day) {
  const combo = bookingCombo(opId);
  const v = getVehicle(vehicleId);
  if (!combo || !v) return null;
  const mine = combo.filter((s) => keyOf(s.plate) === keyOf(v.plate) && s.to >= day).sort((a, b) => a.from.localeCompare(b.from));
  return mine[0] || null;
}

/**
 * Замена по комбо сделана (операция «Замена» на новую машину): снять бронь её куска — дальше у неё аренда по договору
 */
export function comboSwapDone(opId, vehicleId, day, staff) {
  const seg = comboSegmentFor(opId, vehicleId, day);
  if (!seg) return null;
  const ev = eventsOfOp(Number(opId)).find((e) => !e.undone_at && e.kind === 'reserve' && keyOf(e.plate) === keyOf(seg.plate) && e.date_from === seg.from);
  if (ev) undoEvent(ev.id, staff);
  return seg;
}

/**
 * Замены по комбо на сегодня и завтра — заданиям курьеров «🏠 Мой маршрут» («To change»): отвезти машину следующего
 * куска и забрать прежнюю. Замена сделана (бронь куска снята) или бронь отменили — задания нет
 */
export function comboSwapTasks(now = Date.now(), withClients = false) {
  const today = new Date(now + 7 * 3600000).toISOString().slice(0, 10);
  const tomorrow = new Date(now + 31 * 3600000).toISOString().slice(0, 10);
  const out = [];
  for (const r of qq().recentDone.all(new Date(now - 120 * DAY_MS).toISOString())) {
    if (r.state === 'cancelled') continue;
    const form = parse(r.form, {}) || {};
    const combo = comboOfForm(form);
    if (!combo) continue;
    const reserves = eventsOfOp(r.id).filter((e) => e.kind === 'reserve' && !e.undone_at);
    combo.forEach((s, i) => {
      if (!i || s.from < today || s.from > tomorrow) return;
      if (!reserves.some((e) => keyOf(e.plate) === keyOf(s.plate) && e.date_from === s.from)) return;
      const prev = combo[i - 1];
      const x = bookingExtras(form) || {};
      out.push({
        id: `combo-${r.id}-${i}`, ts: `${s.from}T00:00:00+07:00`, task: 'change', combo: true, day: s.from,
        plate: prev.plate, model: prev.model, plateTo: s.plate, modelTo: s.model,
        time: x.time || '', at: /^\d{2}:\d{2}$/.test(x.time || '') ? x.time : '', location: x.address || '', money: [], helmets: null,
        contact: withClients ? [form.clientName, form.clientPhone].filter(Boolean).join(' · ') : '',
        notes: [], assignees: [], author: r.staff_name || r.staff_email || '', opId: r.id
      });
    });
  }
  return out;
}

/* ------------------------------------------------------- Брони для договора */

/** Активные брони (не отменены и не выданы, не прошли): из «＋ Операция» */
export function activeBookings(vehicleId = null) {
  const today = todayIso();
  const key = vehicleId ? keyOf(getVehicle(vehicleId)?.plate) : null;
  const out = [];
  for (const r of qq().recentDone.all(new Date(Date.now() - 400 * DAY_MS).toISOString())) {
    if (r.state) continue;
    const form = parse(r.form, {}) || {};
    if (form.kind !== 'booking') continue;
    const combo = comboOfForm(form);
    // Комбо: к выдаче — первый ещё не снятый кусок; срок договора — весь срок брони
    const live = eventsOfOp(r.id).filter((e) => !e.undone_at && e.kind === 'reserve').sort((a, b) => String(a.date_from).localeCompare(String(b.date_from)));
    const ev = live[0];
    const end = combo ? form.bookTo : ev?.date_to;
    if (!ev || (end && end < today) || (key && keyOf(ev.plate) !== key)) continue;
    const v = vehicleByPlate(ev.plate);
    const p = prepaidOf(bookingMoney(movesOfOp(r.id)), form);
    out.push({
      opId: r.id, vehicleId: v?.id || null, plate: ev.plate, vehicle: nameOf(v), from: combo ? form.bookFrom : ev.date_from, to: end,
      ...(combo ? { combo } : {}),
      clientName: ev.client_name || '', clientPhone: ev.client_phone || '', total: int(form.total), prepaid: p.prepaid, method: p.method,
      ...(form.wsImport ? { ws: { ask: wsAsk(form) } } : {}),
      // Прайс на день брони (снимок): поменяли цены позже — при выдаче цена брони, а не новый прайс
      listTotal: int(form.priceSnap?.total) || null, priceAt: form.priceSnap?.at || null,
      // Документы клиента из брони (паспорт, права) — договор при выдаче заполнится сам
      clientPassport: form.clientPassport || '', clientNationality: form.clientNationality || '', clientLicense: form.clientLicense || '', clientAddress: form.clientAddress || '',
      // Шлемы, детское кресло, куда и к какому времени доставить — в договор при выдаче
      extras: bookingExtras(form),
      by: r.staff_name || r.staff_email, byEmail: r.staff_email, at: r.done_at || r.updated_at
    });
  }
  return out.sort((a, b) => String(a.from).localeCompare(String(b.from)));
}

/** Что уточнить у клиента по брони из Автопроката: place — место и время, helmets — шлемы, pay — как заплатит */
export const wsAsk = (form) => (Array.isArray(form?.wsImport?.ask) ? form.wsImport.ask.filter((x) => ['place', 'helmets', 'pay'].includes(x)) : []);

/**
 * Отменить бронь «＋ Операция» тихо — без отчёта в группу и без возврата денег (их в брони нет):
 * «Отменить» у переноса из Автопроката (Аналитик поставил бронь, человек не согласен). true — отменили
 */
export function cancelOpQuietly(opId, staff, reason) {
  const r = qq().op.get(Number(opId) || 0);
  if (!r || r.status !== 'done' || (r.state && r.state !== 'issued')) return false;
  if (r.state === 'issued') throw new HttpError(409, 'booking_issued');
  for (const e of eventsOfOp(r.id).filter((x) => !x.undone_at)) statusCall(() => undoEvent(e.id, staff));
  for (const m of movesOfOp(r.id)) if (live(m)) cancelMove(m.id, staff, reason);
  dropBookingDiscount(r.id);
  dropPrepayReview(r.id);
  qq().setState.run('cancelled', new Date().toISOString(), who(staff), reason, JSON.stringify({ quiet: true }), r.id);
  invalidateFleet();
  console.log(`Operation op${r.id} cancelled quietly by ${staff.email}: ${reason}`);
  return true;
}

/** Убрать «❓ уточнить» у брони из Автопроката (уточнили у клиента): what — один пункт или все */
export function clearWsAsk(opId, what, staff) {
  const r = qq().op.get(Number(opId) || 0);
  if (!r || r.status !== 'done') throw new HttpError(404, 'not_found');
  const form = parse(r.form, {}) || {};
  if (!form.wsImport) throw new HttpError(409, 'not_imported');
  const before = wsAsk(form);
  form.wsImport.ask = what ? before.filter((x) => x !== what) : [];
  form.wsImport.askDone = { at: new Date().toISOString(), by: who(staff) };
  qq().setFormOnly.run(JSON.stringify(form), r.id);
  return form.wsImport.ask;
}

export const bookingForContract = (opId) => activeBookings().find((b) => b.opId === Number(opId)) || null;

/**
 * Брони «＋ Операция», сделанные по заявке (в форме брони — requestId): для этапов заявки.
 * Map(requestId → [{ opId, at, state, stateAt, stateInfo, vehicleId, plate, vehicle, from, to, clientName, clientPhone, total, prepaid, active }])
 */
export function bookingsByRequest(since = new Date(Date.now() - 400 * DAY_MS).toISOString()) {
  const out = new Map();
  const rows = db.raw.prepare(`SELECT * FROM op_drafts WHERE status = 'done' AND COALESCE(done_at, updated_at) >= ?
    AND json_extract(form, '$.kind') = 'booking' AND json_extract(form, '$.requestId') IS NOT NULL ORDER BY id`).all(since);
  for (const r of rows) {
    const form = parse(r.form, {}) || {};
    const requestId = Number(form.requestId) || 0;
    if (!requestId) continue;
    const reserves = eventsOfOp(r.id).filter((e) => e.kind === 'reserve');
    const combo = comboOfForm(form);
    // Комбо: бронь — первая машина, срок — весь (куски — в combo); обычная — её статус
    const ev = combo ? [...reserves].sort((a, b) => String(a.date_from).localeCompare(String(b.date_from)))[0] : reserves.pop();
    const v = ev ? vehicleByPlate(ev.plate) : null;
    const b = bookingMoney(movesOfOp(r.id));
    const item = {
      opId: r.id, at: r.done_at || r.updated_at, state: r.state || null, stateAt: r.state_at || null, stateInfo: parse(r.state_info, null),
      vehicleId: v?.id || null, plate: ev?.plate || '', vehicle: nameOf(v),
      from: combo ? form.bookFrom : ev?.date_from || form.bookFrom || null, to: combo ? form.bookTo : ev?.date_to || form.bookTo || null,
      clientName: ev?.client_name || form.clientName || '', clientPhone: ev?.client_phone || form.clientPhone || '',
      total: int(form.total), prepaid: b.prepaid - b.refunded, active: !r.state && (combo ? reserves.some((e) => !e.undone_at) : Boolean(ev && !ev.undone_at)),
      extras: bookingExtras(form), ...(combo ? { combo } : {})
    };
    if (!out.has(requestId)) out.set(requestId, []);
    out.get(requestId).push(item);
  }
  return out;
}

/** Договор по брони выдан: бронь — «выдана», её статус снимаем (дальше — аренда по договору) */
export function markBookingIssued(opId, doc, staff) {
  const r = qq().op.get(Number(opId) || 0);
  if (!r || r.state) return false;
  const live = eventsOfOp(r.id).filter((e) => !e.undone_at && e.kind === 'reserve');
  // Комбо: снимаем только бронь выданной машины (первый кусок); брони замен стоят до дня замены
  if (comboOfForm(parse(r.form, {}))) {
    const first = live.sort((a, b) => String(a.date_from).localeCompare(String(b.date_from)))[0];
    if (first) undoEvent(first.id, staff);
  } else for (const e of live) undoEvent(e.id, staff);
  qq().setState.run('issued', new Date().toISOString(), who(staff), null, JSON.stringify({ docId: doc.id, number: doc.number }), r.id);
  return true;
}

/** Выдачу по договору отменили — бронь снова активна */
export function unmarkBookingIssued(opId) {
  const r = qq().op.get(Number(opId) || 0);
  if (!r || r.state !== 'issued') return false;
  const reserves = eventsOfOp(r.id).filter((e) => e.kind === 'reserve');
  // Комбо: вернуть бронь первого куска (её сняли при выдаче)
  const ev = comboOfForm(parse(r.form, {})) ? reserves.filter((e) => e.undone_at).sort((a, b) => String(a.date_from).localeCompare(String(b.date_from)))[0] : reserves.pop();
  if (ev) redoEvent(ev.id);
  qq().setState.run(null, null, null, null, null, r.id);
  return true;
}

/** GET /api/staff/ops/bookings?vehicleId= — брони техники (для договора: учесть предоплату) */
export async function opsBookings(staff, req, res, url) {
  if (!anyKind(staff) && !can(staff, 'docs.edit')) throw new HttpError(403, 'no_section_access');
  // Агент вне офиса — только свои брони (чужих клиентов не видит)
  const items = activeBookings(url.searchParams.get('vehicleId') || null).filter((b) => !isExternal(staff) || b.byEmail === staff.email);
  sendJson(res, 200, { items: items.map(({ byEmail, ...b }) => b) });
}

/** Брони портала на прогноз «Финансов» и предоплаты в «💼 Балансе»: { id, plates, from, total, prepaid } */
export const portalBookingForecast = () => activeBookings().map((b) => ({ id: b.opId, plates: b.plate ? [b.plate] : [], from: b.from, total: b.total || 0, prepaid: b.prepaid || 0 }));

/* ------------------------------------------------ Для ежедневных отчётов */

// Отчёт видит всё, как владелец (права на кнопки ему не нужны)
const REPORT_VIEWER = { email: '', role: 'owner' };

/**
 * Всё сделанное в портале за [fromIso, toIso): операции «＋ Операция» (у возврата — удержания
 * из формы) и статусы из «Парка» / выдачи по договору — строками как во вкладке «Операции»
 */
export function opsBetween(fromIso, toIso) {
  return [
    ...qq().done.all(fromIso, toIso).map((r) => {
      const item = opItem(r, REPORT_VIEWER);
      if (item.kind !== 'return') return item;
      const form = parse(r.form, {}) || {};
      const deductions = (Array.isArray(form.deductions) ? form.deductions : [])
        .map((x) => ({ cat: String(x?.cat || ''), thb: int(x?.thb) || 0 })).filter((x) => x.thb > 0);
      return { ...item, deductions };
    }),
    ...eventsBetween(fromIso, toIso).filter((e) => !e.op_id).map((e) => eventItem(e, REPORT_VIEWER))
  ];
}

/* -------------------------------------------- Что сотрудники внесли сами (сверка) */

const bkkDay = (iso) => new Date(Date.parse(iso) + 7 * 3600000).toISOString().slice(0, 10);

/**
 * Записи портала от сотрудников с почтами emails (для сверки с бухгалтером — что внесла она сама)
 * за дни [from, to]: «＋ Операция» (и отменённые — с пометкой) и чеки без операции.
 * День записи — как её считают «Финансы»: расход — по дате чека, остальное — по времени записи.
 * [{ id, day, at, kind, state, plates, vehicle, moneyIn, moneyOut, category, by, note }]
 */
export function staffOps(emails, from, to, viewer) {
  if (!emails.size) return [];
  const mine = (email) => emails.has(String(email || '').trim().toLowerCase());
  const fromIso = new Date(Date.parse(`${from}T00:00:00+07:00`)).toISOString();
  // Расход могли внести позже, за прошлый день: ищем записи ещё месяц после «до»
  const toIso = new Date(Date.parse(`${to}T00:00:00+07:00`) + 32 * DAY_MS).toISOString();
  const out = [];
  for (const r of qq().done.all(fromIso, toIso)) {
    if (!mine(r.staff_email)) continue;
    const it = opItem(r, viewer);
    const exps = qq().expOfOp.all(r.id);
    // Доход или возврат залога «за прошлый день» — по дню денег, как в «Финансах» и Daily Report
    const move = movesOfOp(r.id).find((m) => !m.deleted_at);
    const day = exps[0]?.date || (move ? bkkDay(move.at) : bkkDay(it.at));
    if (day < from || day > to) continue;
    out.push({
      id: it.id, day, at: it.at, kind: it.kind, state: it.state, plates: it.plates, vehicle: it.vehicle?.name || '',
      moneyIn: Math.round(it.moneyIn), moneyOut: Math.round(it.moneyOut || sum(exps)), category: exps[0]?.category || null,
      expenseDay: day !== bkkDay(it.at) ? day : null, by: it.by, note: it.note, client: it.client
    });
  }
  for (const e of qq().expFree.all(from, to)) {
    if (!mine(e.by_email)) continue;
    out.push({
      id: `ex${e.id}`, day: e.date, at: e.created_at, kind: 'receipt', state: e.deleted_at ? 'cancelled' : 'done', plates: e.plate ? [e.plate] : [], vehicle: '',
      moneyIn: 0, moneyOut: Math.round(e.thb), category: e.category, expenseDay: e.date !== bkkDay(e.created_at) ? e.date : null,
      by: e.by_name || e.by_email, note: [e.vendor, e.note].filter(Boolean).join(' — '), client: ''
    });
  }
  return out.sort((a, b) => String(a.at).localeCompare(String(b.at)));
}
