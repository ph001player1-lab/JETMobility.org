/**
 * ============================================================================
 * Аренда закончилась: сходятся ли деньги (решение владельца 24.12)
 * ============================================================================
 * Сравниваем: договор, отчёт рабочей группы, записано в портале и отчёты бухгалтера.
 * Сравнение честное, иначе бухгалтер отвечает на вопросы, где ошибки нет:
 *  - деньги другой аренды той же машины не берём. Строки за дни только этой аренды — «точно её»;
 *    день до и после, день стыка двух аренд, предоплата брони и дни оплаты вне аренды — «возможно».
 *    Если вместе с какими-то «возможно» сумма сходится с порталом — расхождения нет;
 *  - отчёты бухгалтера портал читает не с начала: аренду, которая началась (или была оплачена)
 *    раньше первого отчёта, и дни без её отчёта с ней не сверяем;
 *  - договор, который портал сам сделал по отчёту группы, с этим же отчётом не сверяем;
 *  - клиент заплатил сразу за две свои аренды этой машины — сверяем их вместе;
 *  - допуск 1 % (но не меньше 100 ฿); на оплаты в валюте ещё 3 % от них, на рубли — 15 %: курс у всех разный;
 *  - залог и аренда одной строкой у бухгалтера — не разделить, не сверяем.
 * Один раз спросили — второй раз по тем же цифрам не спрашиваем (askedBefore).
 * ============================================================================
 */
import * as db from './db.js';
import { addDaysIso } from './util.js';
import { rentRecon } from './rentRecon.js';
import { canonKey } from './plateAlias.js';

const MIN_TOL = 100;
const TOL = 0.01;
const CUR_TOL = 0.03;
const RUB_TOL = 0.15;  // рубли портал и бухгалтер считают по очень разному курсу
const MAYBE_MAX = 8;   // «возможно»-строк перебираем не больше (256 сочетаний)

const q = {
  first: db.raw.prepare("SELECT MIN(day) AS d FROM fin_reports WHERE status = 'parsed'")
};

const round = (x) => Math.round(Number(x) || 0);
const dm = (d) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
/** Суммы сходятся; slack — сколько ฿ может дать разный курс (оплаты в валюте) */
export const fits = (a, b, slack = 0) => Math.abs((Number(a) || 0) - (Number(b) || 0))
  <= Math.max(MIN_TOL, Math.max(Math.abs(Number(a) || 0), Math.abs(Number(b) || 0)) * TOL) + (Number(slack) || 0);

/** Первый день, за который портал прочитал отчёт бухгалтера (раньше сверять не с чем) */
export const firstReportDay = () => q.first.get()?.d || null;

// Номер сменили — у бухгалтера в старых отчётах ещё прежний (plateAlias.js)
const samePlate = (a, b) => {
  const x = canonKey(a);
  const y = canonKey(b);
  return Boolean(x && y) && (x === y || (Math.min(x.length, y.length) >= 4 && (x.endsWith(y) || y.endsWith(x))));
};
const carsOf = (r) => (r.cars?.length ? r.cars : [{ plate: r.plate, fromDay: r.fromDay, toDay: r.toDay }]);

// «Rent 17,400 THB (Received by transferred rub.)» — платили в валюте, хотя сумма в батах
const RUB_WORDS = /\brubs?\b|₽/i;
const FOREIGN_WORDS = /\b(usd|usdt|eur|euro|gbp)\b|[$€£]/i;
const slackOf = (s) => round(s.thb * (RUB_WORDS.test(s.text) ? RUB_TOL : s.foreign || FOREIGN_WORDS.test(s.text) ? CUR_TOL : 0));
// «Rent 11,430; Deposit 9,000; Total 17,430» одной строкой — залог от аренды не отделить, сверять нельзя
const MIXED = /deposit/i;
/** Оплаты машины за день; строка-итог («Transferred 16,290 Rub» после Rent, Delivery, Helmet) — не ещё одна оплата */
function sumsOf(x) {
  const list = (x.sums || []).filter((s) => s.thb > 0).map((s) => ({ ...s, slack: slackOf(s) }));
  if (list.length < 3) return list;
  const all = list.reduce((s, y) => s + y.thb, 0);
  const total = list.findIndex((s) => Math.abs(all - 2 * s.thb) <= 1 + s.thb * 0.002);
  return total < 0 ? list : list.filter((s, i) => i !== total);
}

/** Есть ли с чем сверять у бухгалтера: аренда и её оплаты — не раньше первого отчёта, за дни оплат отчёты есть */
export function coveredByAccountant(r, acc, first) {
  if (!first || !r.fromDay || r.fromDay < first) return false;
  return (r.payDays || []).every((d) => d >= first && (acc.has(d) || acc.has(addDaysIso(d, 1))));
}

/** Строки бухгалтера по машинам аренды: sure — точно её, maybe — может быть и другой аренды */
export function linesOfRental(acc, r, rows = []) {
  const sure = [];
  const maybe = [];
  const cars = carsOf(r);
  const pay = new Set((r.payDays || []).flatMap((d) => [d, addDaysIso(d, 1)]));
  for (const plate of new Set(cars.map((c) => c.plate))) {
    const mine = cars.filter((c) => c.plate === plate);
    const others = rows.filter((x) => x.key !== r.key).flatMap(carsOf).filter((c) => samePlate(c.plate, plate));
    const days = new Set(pay);
    for (const c of mine) for (let d = addDaysIso(c.fromDay, -1); d <= addDaysIso(c.toDay, 1); d = addDaysIso(d, 1)) days.add(d);
    for (const day of [...days].sort()) {
      const inside = mine.some((c) => c.fromDay <= day && day <= c.toDay);
      const near = others.filter((c) => c.fromDay <= day && day <= (c.toDay || c.fromDay));
      // Следующая аренда начинается завтра — за неё могли заплатить сегодня
      const taken = near.length > 0 || others.some((c) => c.fromDay === addDaysIso(day, 1));
      // День стыка: платят при выдаче — деньги скорее той аренды, что в этот день началась
      const start = mine.some((c) => c.fromDay === day) && !near.some((c) => c.fromDay === day);
      for (const x of acc.get(day)?.plates.values() || []) {
        if (!samePlate(x.plate, plate)) continue;
        for (const s of sumsOf(x)) {
          const line = { day, thb: s.thb, slack: s.slack, mixed: MIXED.test(s.text), text: `${dm(day)} ${s.text}` };
          if (inside && !taken && !s.prepaid) sure.push(line);
          // Предоплата — чаще следующей брони; своя — только в день оплаты этой аренды
          else maybe.push({ ...line, own: (!taken || start) && (!s.prepaid || pay.has(day)) });
        }
      }
    }
  }
  return { sure, maybe };
}

/** Сколько у бухгалтера по этой аренде: { sum, slack, lines } или null — строк нет или их не разобрать */
export function accountantSum(acc, r, rows, received) {
  const { sure, maybe } = linesOfRental(acc, r, rows);
  if (!sure.length && !maybe.length) return null;
  if ([...sure, ...maybe.filter((x) => x.own)].some((x) => x.mixed)) return null;
  const pack = (list) => ({ sum: round(list.reduce((s, x) => s + x.thb, 0)), slack: list.reduce((s, x) => s + x.slack, 0),
    lines: [...list].sort((a, b) => a.day.localeCompare(b.day)) });
  // Сначала ближе всего к делу (незанятые дни), потом остальные; из подходящих — где больше строк этой аренды
  const list = [...maybe].sort((a, b) => Number(b.own) - Number(a.own)).slice(0, MAYBE_MAX);
  let hit = null;
  let nearest = null;
  for (let mask = 0; mask < 1 << list.length; mask++) {
    const pick = list.filter((x, i) => mask & (1 << i));
    const p = pack([...sure, ...pick]);
    if (!p.lines.length) continue;
    const own = pick.filter((x) => x.own).length * 2 - pick.length;
    const gap = Math.abs(p.sum - received);
    if (fits(p.sum, received, p.slack)) { if (!hit || own > hit.own) hit = { ...p, own }; } else if (!nearest || gap < nearest.gap) nearest = { ...p, gap };
  }
  // Не сходится ни так, ни так: показываем самое близкое; чужие дни без единой своей строки — не наши деньги
  return hit || (sure.length || maybe.some((x) => x.own) ? nearest : null);
}

const MATE_DAYS = 10;
/** Тот же клиент снова взял эту машину: бухгалтер могла записать обе аренды одной суммой — сходятся ли вместе */
function fitsWithMate(acc, r, rows) {
  if (!r.client) return false;
  return rows.some((x) => {
    if (x.key === r.key || x.wsOnly || x.client !== r.client || !samePlate(x.plate, r.plate) || !x.fromDay || !x.toDay) return false;
    const [a, b] = x.fromDay < r.fromDay ? [x, r] : [r, x];
    if (b.fromDay > addDaysIso(a.toDay, MATE_DAYS)) return false;
    const pair = { key: r.key, cars: [...carsOf(a), ...carsOf(b)], payDays: [...(a.payDays || []), ...(b.payDays || [])] };
    const received = round(a.received) + round(b.received);
    const sum = accountantSum(acc, pair, rows.filter((y) => y.key !== x.key), received);
    return Boolean(sum && fits(sum.sum, received, sum.slack));
  });
}

/**
 * Цифры аренды из всех источников и что не сходится; null — всё сходится или сверять не с чем.
 * acc — отчёты бухгалтера по дням, rows — все аренды (чьи ещё деньги на этой машине), first — firstReportDay()
 */
export function moneyCheckOf(r, acc, { rows = [], first = firstReportDay() } = {}) {
  const contract = r.expected?.src === 'contract' ? round(r.expected.thb) : null;
  const group = r.charged > 0 ? round(r.charged) : null;
  const received = round(r.received);
  const a = coveredByAccountant(r, acc, first) ? accountantSum(acc, r, rows, received) : null;
  const accSum = a ? a.sum : null;
  const diffs = [];
  if (contract != null && group != null && !r.contract?.fromGroup && !fits(contract, group)) diffs.push('contract_group');
  if (accSum > 0 && !fits(accSum, received, a.slack) && !fitsWithMate(acc, r, rows)) diffs.push('acc_portal');
  if (!diffs.length) return null;
  // Вероятнее то, с чем согласен ещё кто-то: бухгалтер → договор → группа → портал
  const vals = { acc: accSum, contract, group, portal: received };
  const agree = (k) => Object.entries(vals).filter(([o, v]) => o !== k && v != null && vals[k] != null && fits(v, vals[k])).length;
  const best = ['acc', 'contract', 'group', 'portal'].find((k) => vals[k] != null && agree(k) > 0) || null;
  return { contract, group, received, acc: accSum, accLines: (a?.lines || []).map((x) => x.text).slice(0, 12),
    accDays: (a?.lines || []).map((x) => ({ day: x.day, thb: round(x.thb) })).slice(0, 12), slack: a?.slack || 0, diffs, best,
    sig: [contract, group, received, accSum].map((x) => (x == null ? '-' : x)).join('|') };
}

const closeTo = (a, b) => (a == null || b == null ? a == null && b == null : Math.abs(a - b) <= Math.max(MIN_TOL, Math.max(Math.abs(a), Math.abs(b)) * 0.02));

/**
 * Об этой аренде уже спрашивали? prev — прошлые вопросы [{ key, state, data }] (новые первыми).
 *  { live: key } — тот же вопрос открыт (цифры сдвинул только курс); 'done' — ответ уже есть; null — спросить
 */
export function askedBefore(prev, m) {
  for (const p of prev) {
    const d = p.data || {};
    const same = ['contract', 'group', 'received', 'acc'].every((k) => closeTo(d[k], m[k]));
    if (p.state === 'open') { if (same) return { live: p.key }; continue; }
    if (p.state !== 'yes' && p.state !== 'no') continue;
    if (same) return 'done';
    // Бухгалтер сказал, какая сумма верна: портал до неё дошёл — готово; ещё нет — ждём, пока внесёт
    const right = d.right?.thb ?? (p.state === 'yes' ? d[p.answer === 'portal' ? 'received' : p.answer] : null);
    if (right != null && (fits(right, m.received, Math.max(d.slack || 0, right * CUR_TOL)) || d.need)) return 'done';
    // У бухгалтера и в договоре всё по-прежнему, а портал просто пересчитал своё и от верной суммы дальше не ушёл — ответ уже есть
    if (right != null && ['contract', 'acc'].every((k) => closeTo(d[k], m[k])) && Math.abs(m.received - right) <= Math.abs((d.received || 0) - right) + MIN_TOL) return 'done';
  }
  return null;
}

/** Аренда со свежими цифрами (сколько записано сейчас); null — такой аренды уже нет */
export async function rentalNow(rental, now = Date.now()) {
  const month = String(rental?.toDay || rental?.fromDay || '').slice(0, 7);
  if (!month) return null;
  const find = async (m) => (await rentRecon(m, now)).rows.find((x) => x.key === rental.key) || null;
  return await find(month) || (rental.fromDay && rental.fromDay.slice(0, 7) !== month ? find(rental.fromDay.slice(0, 7)) : null);
}
