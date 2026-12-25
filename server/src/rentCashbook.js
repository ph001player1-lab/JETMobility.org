/**
 * ============================================================================
 * Касса Автопроката для сверки аренд (решение владельца 25.12)
 * ============================================================================
 * До 2 декабря оплату аренд вносили в кассу Автопроката (cashbook.js), а в портале и в отчётах группы её могло
 * не быть — такие аренды зря числились без оплаты. Здесь каждая оплата кассы относится ровно к одной аренде:
 *  - строки одной брони Автопроката с залогом — к аренде, которая началась в день залога;
 *  - остальные — к аренде, которая вот-вот начнётся (до 3 дней) или только что началась, иначе к той, что шла;
 *  - предоплата (в кассе без номера брони) — к ближайшей следующей аренде этой техники, отдельно.
 * Берём только оплату аренды и доп. услуг и возвраты за аренду. Залоги — не оплата; «Delivery to client» касса
 * повторяет строкой доп. услуг — второй раз не считаем.
 * ============================================================================
 */
import { cashbookMeta, cashbookRows } from './cashbook.js';
import { canonKey } from './plateAlias.js';

const DAY_MS = 86400000;
const PAID = new Set(['Оплата за аренду', 'Оплата за доп. услуги']);
const REFUND = 'Возврат за аренду';
const DEPOSIT = 'Внесение залога';
const PREPAID = 'Предоплата за заявку/бронь';
const START_AHEAD_MS = 3 * DAY_MS;     // платят заранее: аренда начнётся не позже чем через 3 дня
const EARLY_MS = 5 * DAY_MS;           // с залогом или когда другой аренды нет — до 5 дней
const START_BACK_MS = DAY_MS;          // или уже после выдачи, до суток
const END_MS = DAY_MS;                 // и до суток после возврата
const PREPAID_MS = 60 * DAY_MS;        // предоплата — не раньше чем за 60 дней до выдачи
const SHORT_MS = DAY_MS / 2;           // «аренда» короче 12 часов — чаще повтор отчёта: деньги скорее у соседней

/** За какое время есть касса Автопроката: { from, to } в мс или null */
export function cashbookSpan() {
  const m = cashbookMeta();
  const from = Date.parse(m?.coveredFrom || '');
  const to = Date.parse(m?.coveredTo || '');
  return Number.isFinite(from) && Number.isFinite(to) && to > from ? { from, to } : null;
}

/**
 * Оплаты кассы по арендам. rentals — [{ key, plate, start, end }] (мс; end null — ещё идёт; пересадка — по строке
 * на каждую машину). Возвращает Map(key → { paid, days, prepaid: [{ thb, at }], rows })
 */
export function cashbookPays(rentals, span = cashbookSpan()) {
  const out = new Map();
  if (!span) return out;
  const cars = new Map();
  for (const r of rentals) {
    const k = canonKey(r.plate);
    if (!k || !Number.isFinite(r.start)) continue;
    if (!cars.has(k)) cars.set(k, []);
    cars.get(k).push(r);
  }
  const endOf = (r) => r.end ?? Infinity;
  /** Аренда рядом с началом: разница во времени, короткая — в последнюю очередь */
  const starting = (list, t, ahead = START_AHEAD_MS) => list.filter((r) => r.start - t <= ahead && t - r.start <= START_BACK_MS)
    .map((r) => ({ r, d: Math.abs(r.start - t) + (endOf(r) - r.start < SHORT_MS ? 5 * DAY_MS : 0) })).sort((a, b) => a.d - b.d)[0]?.r || null;
  const running = (list, t) => list.filter((r) => r.start <= t && t <= endOf(r) + END_MS).sort((a, b) => b.start - a.start)[0] || null;
  const put = (r) => {
    if (!out.has(r.key)) out.set(r.key, { paid: 0, days: [], prepaid: [], rows: [] });
    return out.get(r.key);
  };

  const rows = cashbookRows(new Date(span.from).toISOString(), new Date(span.to + 1).toISOString())
    .map((x) => ({ ...x, t: Date.parse(x.ts), k: canonKey(x.plate), thb: (Number(x.income) || 0) - (Number(x.expense) || 0) }))
    .filter((x) => x.k && cars.has(x.k) && Number.isFinite(x.t));
  // Залог вносят при выдаче — по нему видно, какая это аренда
  const main = new Map();
  for (const x of rows) {
    if (x.purpose !== DEPOSIT || !x.booking || main.has(`${x.booking}:${x.k}`)) continue;
    const r = starting(cars.get(x.k), x.t, EARLY_MS);
    if (r) main.set(`${x.booking}:${x.k}`, r);
  }
  for (const x of rows) {
    const list = cars.get(x.k);
    if (x.purpose === PREPAID) {
      const next = list.filter((r) => r.start >= x.t - START_BACK_MS && r.start - x.t <= PREPAID_MS).sort((a, b) => a.start - b.start)[0];
      if (next && x.thb > 0) put(next).prepaid.push({ thb: x.thb, at: x.ts });
      continue;
    }
    if (!(PAID.has(x.purpose) && x.thb > 0) && x.purpose !== REFUND) continue;
    const own = x.booking ? main.get(`${x.booking}:${x.k}`) : null;
    const r = (own && x.t <= endOf(own) + END_MS ? own : null)
      || (x.purpose === REFUND ? null : starting(list, x.t)) || running(list, x.t) || own
      || (x.purpose === REFUND ? null : starting(list, x.t, EARLY_MS));
    if (!r) continue;
    const o = put(r);
    o.paid += x.thb;
    o.rows.push(x);
    if (x.thb > 0) o.days.push(x.ts);
  }
  return out;
}
