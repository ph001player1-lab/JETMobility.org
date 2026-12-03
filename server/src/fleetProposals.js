/**
 * ============================================================================
 * Правка «Парка» по предложению помощника (сверка с Автопрокатом по скриншоту)
 * ============================================================================
 * Сотрудник присылает помощнику скриншот из Автопроката (или договор). Помощник
 * распознаёт госномер, даты, клиента и, если в портале иначе, готовит
 * предложение: карточку «было → станет» с кнопкой «✓ Подтвердить». Сам помощник
 * ничего не меняет — правку вносит кнопка, тем же путём, что ручная правка в
 * карточке техники (событие портала, отчёт в рабочую группу, исправление отчёта).
 *
 * Что можно предложить (решил владелец): даты и клиента аренды (fix_rent),
 * даты и клиента брони (fix_booking), «свободна» (set_free, можно с датой
 * возврата задним числом), «в аренде» (set_rent), новую бронь (new_booking).
 * Деньги — нет. Подтверждает тот, кто спросил, если у него есть право менять
 * «Парк» (fleet.edit). Данные изменились после предложения — подтвердить
 * нельзя (попросить помощника заново). Предложение действует сутки.
 * ============================================================================
 */

import * as db from './db.js';
import { getPortalSnapshot } from './fleet.js';
import { vehicleByPlate } from './fleetStore.js';
import { isSold } from './sold.js';

db.raw.exec(`
  CREATE TABLE IF NOT EXISTS fleet_proposals (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    staff      TEXT NOT NULL,
    vehicle_id INTEGER NOT NULL,
    plate      TEXT NOT NULL,
    name       TEXT,
    change     TEXT NOT NULL,
    params     TEXT NOT NULL,
    before     TEXT NOT NULL,
    note       TEXT,
    status     TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL,
    done_at    TEXT,
    done_by    TEXT,
    result     TEXT
  );
`);

export const CHANGES = ['fix_rent', 'fix_booking', 'set_free', 'set_rent', 'new_booking'];
const LIFE_MS = 24 * 3600 * 1000;
const BKK_MS = 7 * 3600000;

const q = {
  add: db.raw.prepare(`INSERT INTO fleet_proposals (staff, vehicle_id, plate, name, change, params, before, note, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  get: db.raw.prepare('SELECT * FROM fleet_proposals WHERE id = ?'),
  close: db.raw.prepare('UPDATE fleet_proposals SET status = ?, done_at = ?, done_by = ?, result = ?, params = ? WHERE id = ? AND status = \'pending\'')
};

export class ProposalError extends Error {
  constructor(code) { super(code); this.code = code; }
}

const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(v));
const today = () => new Date(Date.now() + BKK_MS).toISOString().slice(0, 10);
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const clientOf = (p) => {
  const c = p?.client;
  if (!c) return { name: '', phone: '' };
  if (typeof c === 'string') return { name: c, phone: '' };
  return { name: c.name || '', phone: c.phone || '' };
};

/** Техника по госномеру: карточка (для правки) и её снимок (статус, план) */
async function carOf(plate) {
  const vehicle = vehicleByPlate(plate);
  if (!vehicle || isSold(vehicle.plate)) throw new ProposalError('vehicle_not_found');
  const car = (await getPortalSnapshot())?.cars.find((c) => c.vehicleId === vehicle.id);
  if (!car) throw new ProposalError('vehicle_not_found');
  return { vehicle, car };
}

/** Что сейчас в портале по этой правке — запоминаем; изменилось к подтверждению — правку не вносим */
function stateOf(car, change, params) {
  const rent = (car.plan || []).find((p) => p.kind === 'rent' && p.active) || null;
  const bookings = (car.plan || []).filter((p) => p.kind === 'reserve');
  const item = (p) => (p ? { from: p.from, to: p.to || null, src: p.src, ref: p.ref ?? null, ...clientOf(p) } : null);
  let booking = null;
  if (change === 'fix_booking') {
    const own = bookings.filter((b) => b.src !== 'ws');
    booking = own.find((b) => b.from === params.bookingFrom) || (own.length === 1 && !params.bookingFrom ? own[0] : null);
  }
  return { status: car.status, rent: item(rent), booking: item(booking) };
}

/** Проверить и дополнить правку (даты, клиент) по текущему состоянию; ошибка — понятным кодом */
function validate(change, params, st) {
  const p = { ...params };
  const t = today();
  for (const k of ['from', 'to', 'returnDate', 'bookingFrom']) if (p[k] && !isDay(p[k])) throw new ProposalError('bad_date');
  p.clientName = clean(p.clientName, 100);
  p.clientPhone = clean(p.clientPhone, 40);
  if (change === 'fix_rent') {
    if (!st.rent) throw new ProposalError('no_rent');
    if (st.rent.src === 'ws') throw new ProposalError('rent_only_in_ws');
    const after = { from: p.from || st.rent.from, to: p.to || st.rent.to, name: p.clientName || st.rent.name, phone: p.clientPhone || st.rent.phone };
    if (after.to && after.from && after.to < after.from) throw new ProposalError('date_order');
    if (after.from === st.rent.from && after.to === st.rent.to && after.name === st.rent.name && after.phone === st.rent.phone) throw new ProposalError('nothing_to_change');
  } else if (change === 'fix_booking') {
    if (!st.booking) throw new ProposalError('no_booking');
    const after = { from: p.from || st.booking.from, to: p.to || st.booking.to };
    if (after.to < after.from) throw new ProposalError('date_order');
    if (after.to < t) throw new ProposalError('date_past');
    if (after.from === st.booking.from && after.to === st.booking.to && (!p.clientName || p.clientName === st.booking.name) && (!p.clientPhone || p.clientPhone === st.booking.phone)) throw new ProposalError('nothing_to_change');
  } else if (change === 'set_free') {
    if (st.status === 'free' && !st.rent) throw new ProposalError('already_free');
    if (p.returnDate && p.returnDate > t) throw new ProposalError('date_future');
    if (p.returnDate && st.rent && st.rent.from && p.returnDate < st.rent.from) throw new ProposalError('return_before_start');
  } else if (change === 'set_rent') {
    if (st.rent && st.rent.src !== 'ws') throw new ProposalError('already_rent');
    if (!p.to) throw new ProposalError('date_required');
    if (p.to < t) throw new ProposalError('date_past');
    if (p.from && p.from > t) throw new ProposalError('date_future');
    if (p.from && p.to < p.from) throw new ProposalError('date_order');
  } else if (change === 'new_booking') {
    if (!p.from || !p.to) throw new ProposalError('date_required');
    if (p.to < p.from) throw new ProposalError('date_order');
    if (p.to < t) throw new ProposalError('date_past');
  } else throw new ProposalError('bad_change');
  return p;
}

/** Строки карточки «было → станет» (ключи полей переводит портал) */
function rowsOf(change, p, st) {
  const rows = [];
  const add = (field, before, after) => { if ((before || '') !== (after || '')) rows.push({ field, before: before || '', after: after || '' }); };
  if (change === 'fix_rent' || change === 'fix_booking') {
    const it = change === 'fix_rent' ? st.rent : st.booking;
    add('from', it.from, p.from || it.from);
    add('to', it.to, p.to || it.to);
    add('client', it.name, p.clientName || it.name);
    add('phone', it.phone, p.clientPhone || it.phone);
  } else if (change === 'set_free') {
    rows.push({ field: 'status', before: st.status, after: 'free' });
    if (p.returnDate) rows.push({ field: 'returned', before: '', after: p.returnDate });
  } else if (change === 'set_rent') {
    rows.push({ field: 'status', before: st.status, after: 'rent' });
    if (p.from) rows.push({ field: 'from', before: '', after: p.from });
    rows.push({ field: 'to', before: st.rent?.to || '', after: p.to });
    if (p.clientName) rows.push({ field: 'client', before: st.rent?.name || '', after: p.clientName });
    if (p.clientPhone) rows.push({ field: 'phone', before: st.rent?.phone || '', after: p.clientPhone });
  } else if (change === 'new_booking') {
    rows.push({ field: 'booking', before: '', after: `${p.from}|${p.to}` });
    if (p.clientName) rows.push({ field: 'client', before: '', after: p.clientName });
    if (p.clientPhone) rows.push({ field: 'phone', before: '', after: p.clientPhone });
  }
  return rows;
}

/** Помощник готовит правку: проверяем и сохраняем; вернёт id и строки «было → станет» */
export async function proposeFix(staff, input) {
  const change = CHANGES.includes(input.change) ? input.change : null;
  if (!change) throw new ProposalError('bad_change');
  const { vehicle, car } = await carOf(input.plate);
  const params = { from: input.from || '', to: input.to || '', clientName: input.client_name || '', clientPhone: input.client_phone || '', returnDate: input.return_date || '', bookingFrom: input.booking_from || '' };
  const st = stateOf(car, change, params);
  const p = validate(change, params, st);
  const name = vehicle.clientModel || `${vehicle.brand || ''} ${vehicle.model || ''}`.trim() || car.model;
  const info = q.add.run(staff.email, vehicle.id, vehicle.plate, name, change, JSON.stringify(p), JSON.stringify(st), clean(input.note, 300) || null, new Date().toISOString());
  const id = Number(info.lastInsertRowid);
  return { id, plate: vehicle.plate, name, change, rows: rowsOf(change, p, st) };
}

export const getProposal = (id) => q.get.get(Number(id) || 0) || null;

/** Для окна помощника: карточка правки (состояние, строки, что можно поправить) */
export function proposalView(id) {
  const r = getProposal(id);
  if (!r) return null;
  const p = parse(r.params) || {};
  const st = parse(r.before) || {};
  const expired = r.status === 'pending' && Date.now() - Date.parse(r.created_at) > LIFE_MS;
  const it = r.change === 'fix_rent' ? st.rent : r.change === 'fix_booking' ? st.booking : null;
  return {
    id: r.id, plate: r.plate, name: r.name, change: r.change, status: expired ? 'expired' : r.status, note: r.note || '',
    rows: rowsOf(r.change, p, st), doneAt: r.done_at, doneBy: r.done_by, result: parse(r.result),
    // Что станет (для «✎ Поправить»): правка поверх того, что сейчас в портале
    values: { from: p.from || it?.from || '', to: p.to || it?.to || '', clientName: p.clientName || it?.name || '', clientPhone: p.clientPhone || it?.phone || '', returnDate: p.returnDate || '' }
  };
}

/**
 * Подтверждение: правки сотрудника (даты, клиент) поверх предложения, проверка, что в портале
 * ничего не поменялось. Вернёт, что сделать: { op: 'status' | 'plan', body, fromFix? } — делает staffPortal
 * (тем же кодом, что ручная правка в карточке).
 */
export async function prepareFix(row, edits = {}) {
  if (row.status !== 'pending') throw new ProposalError(`proposal_${row.status}`);
  if (Date.now() - Date.parse(row.created_at) > LIFE_MS) throw new ProposalError('proposal_expired');
  const base = parse(row.params) || {};
  const pick = (k) => (edits[k] !== undefined ? String(edits[k] ?? '') : base[k]);
  const params = { ...base, from: pick('from'), to: pick('to'), clientName: pick('clientName'), clientPhone: pick('clientPhone'), returnDate: pick('returnDate') };
  const { vehicle, car } = await carOf(row.plate);
  const st = stateOf(car, row.change, params);
  if (JSON.stringify(st) !== row.before) throw new ProposalError('proposal_stale');
  const p = validate(row.change, params, st);
  const note = 'По скриншоту Автопроката (помощник)';
  const client = { clientName: p.clientName || undefined, clientPhone: p.clientPhone || undefined };
  let plan;
  if (row.change === 'fix_rent') {
    plan = { op: 'plan', body: { vehicleId: vehicle.id, src: st.rent.src, ref: st.rent.ref, kind: 'rent', from: p.from || st.rent.from, to: p.to || st.rent.to, ...client } };
  } else if (row.change === 'fix_booking') {
    plan = { op: 'plan', body: { vehicleId: vehicle.id, src: st.booking.src, ref: st.booking.ref, kind: 'reserve', from: p.from || st.booking.from, to: p.to || st.booking.to, ...client } };
  } else if (row.change === 'set_free') {
    // Вернули раньше — возврат задним числом закрывает аренду этой датой (как «Уже вернули» в карточке)
    plan = p.returnDate && p.returnDate < today() && st.rent && st.rent.src !== 'ws'
      ? { op: 'plan', body: { vehicleId: vehicle.id, src: st.rent.src, ref: st.rent.ref, kind: 'rent', to: p.returnDate, returned: true } }
      : { op: 'status', body: { vehicleId: vehicle.id, kind: 'free', note } };
  } else if (row.change === 'set_rent') {
    plan = { op: 'status', body: { vehicleId: vehicle.id, kind: 'rent', to: p.to, note, ...client }, fromFix: p.from && p.from < today() ? p.from : null };
  } else {
    plan = { op: 'status', body: { vehicleId: vehicle.id, kind: 'reserve', from: p.from, to: p.to, note, ...client } };
  }
  return { ...plan, params: p, vehicle };
}

/** Закрыть предложение: done | cancelled | failed */
export function closeProposal(id, status, staff, result = null, params = null) {
  const r = getProposal(id);
  q.close.run(status, new Date().toISOString(), staff.name || staff.email, result ? JSON.stringify(result) : null, params ? JSON.stringify(params) : r.params, Number(id));
}
