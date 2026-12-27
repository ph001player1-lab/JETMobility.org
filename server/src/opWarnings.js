/**
 * Предупреждения перед «Подтвердить» (решение владельца 27.12). Операцию не запрещают: сотрудник видит, что не так,
 * и сам решает, проводить ли:
 *   • продление заходит на чужую бронь этой машины;
 *   • залога возвращают больше, чем взяли.
 */
import * as db from './db.js';
import { DAY_MS } from './util.js';
import { plateKey } from './fleet.js';
import { currentRates } from './finance.js';
import { rentCardsBetween } from './deals.js';
import { recordOf } from './reportRecord.js';
import { sameClientOf } from './analystBookings.js';

const CARDS_BACK_DAYS = 400;
let Q = null;
const q = () => Q || (Q = {
  report: db.raw.prepare('SELECT id, ts, kind, status, data FROM wa_messages WHERE id = ?'),
  taken: db.raw.prepare("SELECT amount, currency FROM cash_moves WHERE plate = ? AND dir = 'in' AND category = 'deposit' AND deleted_at IS NULL AND at >= ?")
});

/**
 * Чужая бронь, на которую заходит продление до newTo: ближайшая { from, to, client, ws } или null.
 * В день возврата машину ещё успевают передать — этот день не считаем. Клиент брони не указан — тоже предупреждаем.
 */
export function extendClash(car, renter, newTo) {
  const own = car?.holder?.kind === 'rent' ? car.holder.from : null;
  const hit = (car?.plan || []).filter((b) => b.kind === 'reserve' && b.from && b.from < newTo && (!own || b.from > own)
    && (!b.to || b.to > (car.until || '')) && sameClientOf(b.client, renter) !== true)
    .sort((a, b) => a.from.localeCompare(b.from))[0];
  return hit ? { from: hit.from, to: hit.to || null, client: hit.client?.name || hit.client?.phone || null, ws: hit.src === 'ws' } : null;
}

/** Сколько залога взяли: [{ amount, currency }] — по договору, а без него по отчётам и записям последней аренды */
export function depositTaken({ contract, plate }, now = Date.now()) {
  const d = contract?.data || {};
  const out = [];
  const add = (x) => {
    const one = x && { amount: Number(x.amount), currency: x.currency || x.cur || 'THB' };
    if (one?.amount > 0 && !out.some((o) => o.amount === one.amount && o.currency === one.currency)) out.push(one);
  };
  if (contract) {
    add({ amount: d.deposit, currency: d.depositCur });
    for (const x of d.group?.depositOptions || []) add(x);
    // Залог «5 000 ฿ + 100 $» договор хранит словами — сравнивать не с чем
    if (d.group?.depositNote && !out.length) return [];
  }
  const key = plateKey(plate || '');
  const card = key ? rentCardsBetween(now - CARDS_BACK_DAYS * DAY_MS, now + DAY_MS, now).filter((c) => c.parts.some((p) => plateKey(p.v.plate) === key)).at(-1) : null;
  // Договор другой, прошлой аренды: отчёты и записи последней к нему не относятся
  const same = card && (!contract || String(d.from || '').slice(0, 10) >= new Date(card.start - 3 * DAY_MS).toISOString().slice(0, 10));
  if (same) {
    const reports = [...card.parts.flatMap((p) => [p.opener, ...(p.steps || [])]), ...(card.bookings || []).flatMap((b) => (b.card?.parts || []).map((p) => p.opener))];
    for (const s of reports) {
      const row = s?.src === 'group' ? q().report.get(String(s.ref).split('|')[0]) : null;
      if (row && row.kind !== 'return') add(recordOf(row).deposit);
    }
    for (const p of card.parts) for (const m of q().taken.all(p.v.plate, new Date(card.start - 3 * DAY_MS).toISOString())) add(m);
  }
  return out;
}

/** Возвращают больше взятого: { taken, takenCur, refund, refundCur } или null (сколько взяли, неизвестно — молчим) */
export function refundOver(taken, refund, cur, rates = currentRates().rates) {
  const amount = Number(refund) || 0;
  if (!(amount > 0) || !taken.length) return null;
  const own = taken.filter((x) => x.currency === cur);
  const view = (x) => ({ taken: x.amount, takenCur: x.currency, refund: amount, refundCur: cur });
  if (own.length) {
    const top = own.reduce((a, b) => (b.amount > a.amount ? b : a));
    return amount > top.amount * 1.001 ? view(top) : null;
  }
  // Взяли в другой валюте: курс у всех чуть разный — до 10 % не предупреждаем
  const thb = (x) => x.amount * (x.currency === 'THB' ? 1 : Number(rates[x.currency]) || 0);
  if (taken.some((x) => !thb(x)) || !thb({ amount, currency: cur })) return null;
  const top = taken.reduce((a, b) => (thb(b) > thb(a) ? b : a));
  return thb({ amount, currency: cur }) > taken.reduce((s, x) => s + thb(x), 0) * 1.1 ? view(top) : null;
}
