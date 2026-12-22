/**
 * ============================================================================
 * Затраты на ремонт машины (решение владельца 22.12)
 * ============================================================================
 * Срок: дни ремонта и ещё 3 дня после (счета и чеки приходят позже), но не дальше начала следующего ремонта.
 *  — расходы портала этой машины со статьёй «Ремонт и мастерская» (дата расхода, а не дата ввода);
 *  — «Expense: …» рабочей группы с госномером и той же статьёй; тот же расход уже внесён в портал
 *    (сумма ±20 ฿, ±2 дня) — второй раз не считаем;
 *  — «под вопросом»: расходы на ремонт без машины, у которых Аналитик ещё спрашивает, чьи они, и эта машина
 *    среди вариантов. В сумму не входят.
 * Ничего не нашли через 3 дня после ремонта — Аналитик один раз спрашивает бухгалтера, были ли затраты
 * (repairCostQuestions). «Нет» — в карточке «без затрат». Сам расходы не создаёт и суммы не меняет.
 * ============================================================================
 */
import * as db from './db.js';
import { DAY_MS, addDaysIso, bangkokDay } from './util.js';
import { cashNotesAt, currentRates } from './finance.js';
import { plateKey } from './fleet.js';
import { canonKey } from './plateAlias.js';

export const COST_AFTER_DAYS = 3;
export const COST_CATEGORY = 'repair';
const ASK_BACK_DAYS = 14;    // о ремонтах, которые закончились раньше, не спрашиваем
const ASK_OPEN = 3;          // столько вопросов «были ли затраты?» открыто сразу — остальные по очереди

const dayMs = (d) => Date.parse(`${d}T00:00:00+07:00`);
const samePay = (a, b) => Math.abs(a.thb - b.thb) <= 20 && Math.abs(dayMs(a.day) - dayMs(b.day)) <= 2 * DAY_MS;
const round = (n) => Math.round(Number(n) || 0);
const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };

// Таблицы расходов и вопросов Аналитика создаются позже этого модуля — запросы готовим при первом вызове
let stmts = null;
const q = () => stmts || (stmts = {
  expenses: db.raw.prepare(`SELECT id, date, thb, vendor, note, by_name FROM expenses
    WHERE deleted_at IS NULL AND category = ? AND (vehicle_id = ? OR plate = ?) AND date BETWEEN ? AND ? ORDER BY date, id`),
  doubts: db.raw.prepare("SELECT data FROM analyst_hypotheses WHERE kind = 'expense' AND state = 'open'"),
  asked: db.raw.prepare('SELECT state, answer, decided_by, decided_at FROM analyst_hypotheses WHERE key = ?'),
  openAsks: db.raw.prepare("SELECT COUNT(*) AS n FROM analyst_hypotheses WHERE rule = 'repair_cost' AND state = 'open'")
});

export const costKey = (cardId) => `repaircost:${cardId}`;

/**
 * Дни, за которые собираем затраты: { from, to } (ISO). nextStart — начало следующего ремонта этой машины,
 * prevEnd — конец прошлого: ремонт начался в тот же день — расходы этого дня уже в прошлом ремонте
 */
export function costDays(start, end, nextStart = null, now = Date.now(), prevEnd = null) {
  const first = bangkokDay(start);
  const from = prevEnd != null && bangkokDay(prevEnd) >= first ? addDaysIso(bangkokDay(prevEnd), 1) : first;
  const last = bangkokDay(end ?? now);
  if (end == null) return { from, to: last };
  let to = addDaysIso(last, COST_AFTER_DAYS);
  if (nextStart != null) {
    const before = addDaysIso(bangkokDay(nextStart), -1);
    if (before < to) to = before < last ? last : before;
  }
  return { from, to };
}

/**
 * Затраты на ремонт: { from, to, thb, count, doubtThb, doubtCount, none, items: [{ day, thb, text, src }] }.
 * none — бухгалтер ответил «затрат не было». repair: { cardId, start, end|null, nextStart|null, prevEnd|null } (мс)
 */
export function repairCostOf(vehicle, repair, now = Date.now()) {
  if (repair.start == null) return null;
  const { from, to } = costDays(repair.start, repair.end, repair.nextStart, now, repair.prevEnd);
  const items = q().expenses.all(COST_CATEGORY, vehicle.id, vehicle.plate, from, to)
    .map((e) => ({ day: e.date, thb: round(e.thb), text: [e.vendor, e.note].filter(Boolean).join(' — ').slice(0, 160), src: 'portal' }));
  const mine = canonKey(plateKey(vehicle.plate));
  const { rates } = currentRates();
  for (const n of cashNotesAt(dayMs(from), dayMs(to) + DAY_MS, rates)) {
    if (n.type !== 'expense' || n.categoryKey !== COST_CATEGORY || !n.plate || canonKey(plateKey(n.plate)) !== mine) continue;
    const day = bangkokDay(Date.parse(n.at));
    // Один расход портала закрывает одно сообщение группы: два одинаковых «Expense» — два расхода
    const same = items.find((x) => x.src === 'portal' && !x.said && samePay(x, { day, thb: n.thb }));
    if (same) { same.said = true; continue; }
    items.push({ day, thb: round(n.thb), text: String(n.text || '').slice(0, 160), src: 'group' });
  }
  const doubts = q().doubts.all().map((r) => parse(r.data, {}))
    .filter((d) => d.expense?.category === COST_CATEGORY && d.expense.date >= from && d.expense.date <= to
      && (d.cars || []).some((c) => Number(c.vehicleId) === vehicle.id))
    // Тот же расход уже посчитан по сообщению группы с номером этой машины
    .filter((d) => {
      const same = items.find((x) => x.src === 'group' && !x.said && samePay(x, { day: d.expense.date, thb: Number(d.expense.thb) || 0 }));
      if (same) same.said = true;
      return !same;
    });
  const asked = repair.cardId ? q().asked.get(costKey(repair.cardId)) : null;
  const sum = (list, f) => round(list.reduce((s, x) => s + f(x), 0));
  return {
    from, to, thb: sum(items, (x) => x.thb), count: items.length,
    doubtThb: sum(doubts, (d) => Number(d.expense.thb) || 0), doubtCount: doubts.length,
    none: !items.length && asked?.state === 'no', items: items.map(({ said, ...x }) => x).sort((a, b) => a.day.localeCompare(b.day))
  };
}

/**
 * Ремонт закончился больше 3 дней назад, а расходов нет — один вопрос бухгалтеру «были ли затраты?».
 * cards — ремонты [{ cardId, num, vehicle, start, end, nextStart }]. Возвращает догадки для Аналитика
 */
export function repairCostQuestions(cards, now = Date.now()) {
  const today = bangkokDay(now);
  let room = ASK_OPEN - q().openAsks.get().n;
  const out = [];
  for (const c of cards) {
    if (room <= 0) break;
    if (c.start == null || c.end == null) continue;
    const last = bangkokDay(c.end);
    if (addDaysIso(last, COST_AFTER_DAYS) >= today || last < addDaysIso(today, -ASK_BACK_DAYS)) continue;
    if (q().asked.get(costKey(c.cardId))) continue;
    const cost = repairCostOf(c.vehicle, c, now);
    if (cost.count || cost.doubtCount) continue;
    const v = c.vehicle;
    out.push({
      key: costKey(c.cardId), rule: 'repair_cost', kind: 'cash', target: `repair:${c.cardId}`, confidence: 60,
      data: { mode: 'repair_cost', cardId: c.cardId, num: c.num || null, vehicleId: v.id, plate: v.plate, model: v.clientModel || `${v.brand} ${v.model}`.trim(),
        from: bangkokDay(c.start), to: last, start: c.start, end: c.end, nextStart: c.nextStart ?? null, prevEnd: c.prevEnd ?? null, day: last, dir: 'out', category: COST_CATEGORY, best: null }
    });
    room -= 1;
  }
  return out;
}

/** Вопрос «были ли затраты?» ещё нужен: расход за этот ремонт так и не нашёлся */
export function repairCostOpen(d, vehicle, now = Date.now()) {
  if (!vehicle) return false;
  const cost = repairCostOf(vehicle, { cardId: null, start: d.start, end: d.end, nextStart: d.nextStart, prevEnd: d.prevEnd }, now);
  return Boolean(cost && !cost.count && !cost.doubtCount);
}
