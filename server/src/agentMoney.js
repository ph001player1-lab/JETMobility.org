/**
 * ============================================================================
 * Деньги агента: комиссия, «Своя цена», аванс, долг (решения владельца 13.12)
 * ============================================================================
 * Комиссия — с суммы аренды (без доп. услуг): обычный % источника из «Маркетинга»
 * или «Своя цена» брони — сумма аренды минус доля компании (прайс × (100 − %)).
 * В кабинете агента три суммы:
 *   - «Ожидается» — брони и аренды, которые ещё не закончились (запросить её — аванс);
 *   - «Начислено» — закончившиеся аренды минус выплаченное;
 *   - «Долг» — выплатили авансом больше, чем начислилось (аренду сократили, бронь отменили).
 *     Долг вычитается из следующих выплат и из наличных, которые агент сдаёт в офис.
 * Аванс — выплата с advance = 1 и ключом брони/аренды. Когда аренда закончилась и комиссия
 * начислилась (или бронь отменили), аванс «закрывается»: становится обычной выплатой.
 * ============================================================================
 */

import * as db from './db.js';
import { agentCodes } from './marketing.js';
import { todayIso } from './dates.js';

const DAY_MS = 86400000;
const round = (n) => Math.round(Number(n) || 0);

const q = {
  requests: db.raw.prepare(`SELECT id FROM requests WHERE source_ref IN (SELECT value FROM json_each(?)) AND (kind IS NULL OR kind != 'question') AND merged_into IS NULL
    ORDER BY id DESC LIMIT 500`),
  accruals: db.raw.prepare('SELECT * FROM agent_commissions WHERE source_id = ? ORDER BY date_to DESC, accrued_at DESC'),
  payouts: db.raw.prepare('SELECT * FROM agent_payouts WHERE source_id = ? ORDER BY paid_on DESC, id DESC'),
  opForm: db.raw.prepare('SELECT form FROM op_drafts WHERE id = ?'),
  op: db.raw.prepare('SELECT id, status, state, form FROM op_drafts WHERE id = ?'),
  marks: db.raw.prepare("SELECT ref, request_id, plates, model, date_from, date_to FROM agent_marks WHERE state = 'set' AND source_id = ? AND ref LIKE 'op:%'"),
  prepaid: db.raw.prepare("SELECT COALESCE(SUM(amount), 0) n FROM cash_moves WHERE op_id = ? AND dir = 'in' AND deleted_at IS NULL"),
  accruedKey: db.raw.prepare('SELECT 1 FROM agent_commissions WHERE source_id = ? AND (key = ? OR op_id = ?) LIMIT 1'),
  settle: db.raw.prepare('UPDATE agent_payouts SET advance = 0 WHERE source_id = ? AND advance = 1 AND advance_key = ?'),
  openRequest: db.raw.prepare("SELECT * FROM agent_payout_requests WHERE source_id = ? AND state IN ('open', 'wait') ORDER BY id DESC LIMIT 1")
};

/** % комиссии источника (0 — без комиссии) */
export const percentOf = (s) => (s?.costType === 'commission' ? Number(s.costValue) || 0 : 0);

/** Доля компании при «Своей цене»: прайс × (100 − %) (при 0 % — весь прайс) */
export const ownPriceShare = (list, percent) => round((Number(list) || 0) * (100 - (Number(percent) || 0)) / 100);

/**
 * Доля компании за аренду при «Своей цене»: на фактические дни — пропорционально дням брони
 * (аренду сократили или продлили). agentPrice — из формы брони { share, days }
 */
export function ownShareFor(agentPrice, rentalDaysActual) {
  const share = Number(agentPrice?.share) || 0;
  const days = Number(agentPrice?.days) || 0;
  if (!share) return 0;
  if (!days || !rentalDaysActual || rentalDaysActual === days) return round(share);
  return round((share * rentalDaysActual) / days);
}

const parse = (text) => {
  try { return JSON.parse(text || '{}') || {}; } catch { return {}; }
};

/** «Своя цена» брони агента (из формы брони) или null */
export function agentPriceOf(opId) {
  if (!opId) return null;
  const form = parse(q.opForm.get(opId)?.form);
  const p = form.agentPrice;
  if (!(p?.mode === 'own' && Number(p.share) > 0)) return null;
  // Даты брони — чтобы сравнивать дни аренды с днями брони одним счётом (бронь считает дни
  // включительно: 16–23 — 8 суток, а аренда по датам договора — 7; без дат — дни из снимка)
  return { ...p, bookFrom: form.bookFrom || null, bookTo: form.bookTo || null };
}

/** Дней аренды по датам (как в брони: 10.12–19.12 — 9 суток) */
export const daysOf = (from, to) => (from && to ? Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS)) : 0);

/**
 * Комиссия агента за аренду: обычный % от суммы аренды или «Своя цена» — сумма аренды минус доля
 * компании (на фактические дни), не меньше 0. { amount, percent, share }
 */
export function rentalCommission(rental, percent) {
  const own = agentPriceOf(rental.opId);
  if (own) {
    // Аренду сократили или продлили — доля компании на фактические дни. Дни брони и аренды
    // считаем одинаково (по датам), иначе бронь 16–23 (8 суток включительно) против 7 по датам
    // срезала бы долю компании без всякого изменения аренды
    const actual = daysOf(rental.from, rental.to);
    const base = own.bookFrom && own.bookTo ? daysOf(own.bookFrom, own.bookTo) : 0;
    const share = base && actual
      ? (actual === base ? round(own.share) : round((Number(own.share) * actual) / base))
      : ownShareFor(own, actual);
    return { amount: Math.max(0, round(rental.rent - share)), percent: own.percent ?? percent, share };
  }
  return { amount: round((rental.rent * percent) / 100), percent, share: null };
}

/**
 * Начислено и выплачено: balance — начислено минус обычные выплаты (минус — долг агента);
 * advanceOut — авансы по броням и арендам, которые ещё не закончились
 */
export function balanceOf(sourceId) {
  const accruals = q.accruals.all(sourceId);
  const payouts = q.payouts.all(sourceId);
  const accrued = accruals.reduce((sum, a) => sum + a.amount, 0);
  const paid = payouts.reduce((sum, p) => sum + p.amount, 0);
  const regular = payouts.filter((p) => !p.advance).reduce((sum, p) => sum + p.amount, 0);
  return { accruals, payouts, accrued: round(accrued), paid: round(paid), advanceOut: round(paid - regular), balance: round(accrued - regular) };
}

/**
 * Что ожидается: брони агента из портала (ещё без аренды) и аренды, которые не закончились.
 * rentals — Map заявка → { rentals } (crm.js requestRentals). Возвращает { items, ended }:
 * items — [{ key, kind, opId, model, plates, from, to, rent, paid (что клиент уже заплатил), commission }], ended — ключи закончившихся аренд
 */
export function expectedOf(s, rentals, today = todayIso()) {
  const percent = percentOf(s);
  const items = [];
  const ended = new Set();
  const withRental = new Set();
  for (const r of q.requests.all(agentCodes(s.code))) {
    for (const rental of rentals.get(r.id)?.rentals || []) {
      const key = rental.opId ? `op:${rental.opId}` : `${s.id}|${rental.key}`;
      if (rental.opId) withRental.add(rental.opId);
      if (rental.ended) { ended.add(key); continue; }
      if (!(rental.rent > 0)) continue;
      const { amount } = rentalCommission(rental, percent);
      if (amount > 0) {
        items.push({ key, kind: 'rental', requestId: r.id, opId: rental.opId || null, model: rental.model || '', plates: rental.plates || [],
          from: rental.from, to: rental.to, rent: round(rental.rent), paid: round(rental.sum), commission: amount });
      }
    }
  }
  // Брони агента из портала, по которым ещё нет аренды (прошедшие без аренды — не ждём)
  for (const m of q.marks.all(s.id)) {
    const opId = Number(m.ref.slice(3));
    if (!opId || withRental.has(opId)) continue;
    const op = q.op.get(opId);
    if (!op || op.status !== 'done' || op.state === 'cancelled') continue;
    const form = parse(op.form);
    const from = form.bookFrom || m.date_from;
    const to = form.bookTo || m.date_to;
    if (to && to < today) continue;
    const rent = round(String(form.total ?? '').replace(/[^\d]/g, ''));
    if (!(rent > 0)) continue;
    const { amount } = rentalCommission({ opId, rent, from, to }, percent);
    if (amount > 0) {
      items.push({ key: `op:${opId}`, kind: 'booking', requestId: m.request_id, opId, model: m.model || '', plates: String(m.plates || '').split(',').filter(Boolean),
        from, to, rent, paid: round(q.prepaid.get(opId).n), commission: amount });
    }
  }
  items.sort((a, b) => String(a.to || '').localeCompare(String(b.to || '')));
  return { items, ended };
}

/**
 * Авансы, чья бронь или аренда уже не «ожидается», закрываем: аренда закончилась и комиссия
 * начислилась — аванс в счёт неё; бронь отменили или прошла без аренды — аванс становится долгом
 * (вычтется из следующих выплат). Аренда закончилась, но ещё не начислена — ждём начисления
 */
export function settleAdvances(s, expected) {
  const waiting = new Set(expected.items.map((x) => x.key));
  let n = 0;
  const keys = new Set(q.payouts.all(s.id).filter((p) => p.advance && p.advance_key).map((p) => p.advance_key));
  for (const key of keys) {
    if (waiting.has(key)) continue;
    const opId = /^op:\d+$/.test(key) ? Number(key.slice(3)) : -1;
    const accrued = Boolean(q.accruedKey.get(s.id, key, opId));
    if (!accrued && expected.ended.has(key)) continue;
    n += q.settle.run(s.id, key).changes;
  }
  return n;
}

/**
 * Картина для кабинета и запроса выплаты: начислено к выплате, долг, ожидается, авансы по позициям,
 * сколько можно запросить сейчас. canAdvance — можно ли просить аванс (галочка в «Маркетинге»)
 */
export function payoutPicture(s, expected, canAdvance = true) {
  const b = balanceOf(s.id);
  const advancePaid = new Map();
  for (const p of b.payouts) if (p.advance && p.advance_key) advancePaid.set(p.advance_key, (advancePaid.get(p.advance_key) || 0) + p.amount);
  const items = expected.items.map((x) => {
    const paid = round(advancePaid.get(x.key) || 0);
    return { ...x, advancePaid: paid, available: canAdvance ? Math.max(0, x.commission - paid) : 0 };
  });
  const accruedDue = Math.max(0, b.balance);
  const debt = Math.max(0, -b.balance);
  const advanceAvail = items.reduce((sum, x) => sum + x.available, 0);
  const open = q.openRequest.get(s.id) || null;
  return {
    accrued: b.accrued, paid: b.paid, accruedDue, debt,
    expected: items.reduce((sum, x) => sum + x.commission, 0),
    advanceOut: b.advanceOut, advanceAvail,
    // Долг съедает и начисленное, и аванс
    available: open ? 0 : Math.max(0, accruedDue + advanceAvail - debt),
    items, open
  };
}

/** Сколько можно выплатить сейчас, не глядя на открытый запрос (при закрытии самого запроса) */
export const availableOf = (pic) => Math.max(0, pic.accruedDue + pic.advanceAvail - pic.debt);

/**
 * Из чего складывается выплата amount: сначала начисленное, потом авансы по броням и арендам —
 * по ближайшему окончанию. Долг вычитается: выплачиваем авансом на долг больше, долг закрывается.
 * Строки: { kind: 'accrued' | 'advance' | 'debt', amount, … } (у аванса — ключ, техника, даты)
 */
export function allocate(pic, amount) {
  const lines = [];
  let left = round(amount);
  if (pic.debt > 0) {
    lines.push({ kind: 'debt', amount: -pic.debt });
    left += pic.debt;
  } else if (pic.accruedDue > 0) {
    const a = Math.min(left, pic.accruedDue);
    if (a > 0) lines.push({ kind: 'accrued', amount: a });
    left -= a;
  }
  for (const x of pic.items) {
    if (left <= 0) break;
    const a = Math.min(left, x.available);
    if (!(a > 0)) continue;
    lines.push({ kind: 'advance', key: x.key, opId: x.opId, requestId: x.requestId, model: x.model, plates: x.plates, from: x.from, to: x.to,
      rent: x.rent, paid: x.paid, commission: x.commission, amount: a });
    left -= a;
  }
  if (left > 0) return null;
  return lines;
}

const qr = {
  lastOf: db.raw.prepare('SELECT * FROM agent_payout_requests WHERE source_id = ? ORDER BY id DESC LIMIT 5')
};
const parseList = (text) => {
  try { return JSON.parse(text || '[]') || []; } catch { return []; }
};

/** Запрос выплаты для кабинета и «Финансов» */
export const payoutRequestView = (r) => r && ({
  id: r.id, sourceId: r.source_id, agent: r.staff_name || r.staff_email, amount: r.amount, accrued: r.accrued, advance: r.advance,
  lines: parseList(r.lines), payoutTo: r.payout_to || '', note: r.note || '', state: r.state, taskId: r.task_id, waitUntil: r.wait_until,
  doneHow: r.done_how, doneAmount: r.done_amount, doneMethod: r.done_method, doneNote: r.done_note, doneBy: r.done_by, doneAt: r.done_at, createdAt: r.created_at
});

/** Последние запросы выплаты источника (для кабинета) */
export const payoutRequestsOf = (sourceId) => qr.lastOf.all(sourceId).map(payoutRequestView);
