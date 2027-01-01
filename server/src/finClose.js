/**
 * ============================================================================
 * «Закрытие дня» бухгалтера (решения владельца — docs/PLANS.md, финансы, пункт 2)
 * ============================================================================
 * Сверяем за день три цифры: приход, расход и кассу общую. У каждой — три
 * источника: отчёт бухгалтера (🟣 r), рабочая группа (🟢 g) и портал (🟠 p).
 * Цифру выбирает только бухгалтер (или вписывает свою, m) — портал сам не выбирает.
 *
 * Касса общая = наличные ฿ + валюта ($, € … — каждая отдельно, итог в батах по курсу
 * дня) + переводы (остаток на счёте). Курс сохраняется при закрытии. Переводы
 * считает портал: остаток прошлого закрытого дня плюс переводы за день; в первый
 * день бухгалтер вписывает остаток сама.
 *
 * Портал считает сам: залоги (взяли, вернули, удержали, сколько в кассе),
 * операционную кассу (общая − залоги), прибыль (приход − расход + удержано из
 * залогов) и проверку кассы: вчера + приход − расход + залоги взяли − вернули −
 * взял владелец + внёс владелец = должно быть. Деньги владельца — не приход и не
 * расход, отдельная строка.
 *
 * Всё — по дате транзакции (у расхода портала — «за какой день»). Запись задним
 * числом меняет источники закрытого дня — день помечается «⚠ изменился после
 * закрытия». Закрытый день исправляют с комментарием; владелец и админ видят историю.
 * Месяц закрывается, когда закрыты все его дни и нет ⚠.
 *
 *   fin_close     key '2026-12-04' — день, '2026-12' — месяц; data — JSON
 *   fin_close_log кто закрыл, исправил, закрыл или открыл месяц (до и после)
 * ============================================================================
 */

import * as db from './db.js';
import { ratesOn } from './fxDays.js';
import { currentRates, moneyOf, withPaidEarlier, newPrepaid, moneyPlates, shareOf, moneyRowsBetween, cashNotesAt, isOwnerName } from './finance.js';
import { refundParts, sameDeposit, twinMap } from './moneyTwins.js';
import { reportOfDay, reportsBetween } from './finbot.js';
import { portalExpensesBetween } from './operations.js';
import { offDesk } from './accounts.js';
import { opsBetween } from './opsRegistry.js';
import { itPaymentsBetween } from './itSettings.js';
import { ledgerAt } from './groupFinance.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { canCheck, isDayKey, isMonthKey, nextMonth } from './finChecks.js';
import { todayIso } from './dates.js';
import { digits } from './util.js';
import { reportItem } from './incomeNature.js';
import { changeOfReport } from './changeGiven.js';

const DAY_MS = 86400000;
const HISTORY_DAYS = 120; // залоги: смотрим отчёты за 4 месяца назад
const HELD_DAYS = 90; // залог «в кассе», если взят не раньше 90 дней назад и не возвращён
const MAX_SUM = 1e9;
// Повтор отчёта в группе в течение 6 часов (finance.js withoutRepeats) — берём строки и после дня
const REPEAT_MS = 6 * 3600000;
const TRANSFER_RE = /transfer|bank|card|перев|карт|банк|โอน/i;
const BASE_CURRENCIES = ['USD', 'EUR'];

const round = (n) => Math.round(Number(n) || 0);
const dayStart = (d) => Date.parse(`${d}T00:00:00+07:00`);
export const addDays = (d, n) => new Date(dayStart(d) + n * DAY_MS + 7 * 3600000).toISOString().slice(0, 10);
const daysInMonth = (m) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 0)).getUTCDate(); };
const cleanText = (v, max = 300) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

let Q = null;
const q = () => Q || (Q = {
  one: db.raw.prepare('SELECT * FROM fin_close WHERE key = ?'),
  range: db.raw.prepare('SELECT * FROM fin_close WHERE key >= ? AND key <= ? ORDER BY key'),
  put: db.raw.prepare(`INSERT INTO fin_close (key, data, comment, by_email, by_name, at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET data = excluded.data, comment = excluded.comment, by_email = excluded.by_email, by_name = excluded.by_name, at = excluded.at`),
  del: db.raw.prepare('DELETE FROM fin_close WHERE key = ?'),
  log: db.raw.prepare('INSERT INTO fin_close_log (key, action, before, after, comment, by_email, by_name, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
  history: db.raw.prepare('SELECT * FROM fin_close_log WHERE key = ? ORDER BY id DESC LIMIT 50')
});

export class CloseError extends Error {
  constructor(code, extra = {}) { super(code); this.code = code; Object.assign(this, extra); }
}

const recordOf = (r) => {
  if (!r) return null;
  let data = {};
  try { data = JSON.parse(r.data || '{}') || {}; } catch { /* битая запись */ }
  return { key: r.key, data, comment: r.comment || '', by: r.by_name || r.by_email || null, at: r.at };
};

/** Закрытый день или месяц или null */
export const getClose = (key) => recordOf(q().one.get(String(key || '')));

/** Сегодняшний курс: баты за единицу валюты (THB = 1) */
const liveRates = () => ratesOfDay(null);
/** Курс дня, за который считаем (fxDays.js) */
function ratesOfDay(day) {
  const live = currentRates().rates;
  const rates = day ? ratesOn(day, live) : live;
  return Object.fromEntries(Object.entries(rates).filter(([, v]) => Number(v) > 0).map(([k, v]) => [k, Number(v)]));
}

/* ----------------------------------------------------------- Источники */

/** Блок личных денег владельца в отчёте бухгалтера («… personal») */
const PERSONAL_RE = /personal/i;

/** Отчёт бухгалтера за день → приход, расход, залоги по машинам, касса по валютам */
function reportFigures(rep, rates) {
  if (!rep) return null;
  const d = rep.data || {};
  const thb = (x) => (x.currency === 'THB' ? Number(x.amount) || 0 : (Number(x.amount) || 0) * (rates[x.currency] || 0));
  const f = { id: rep.id, at: rep.at, author: rep.author, income: 0, expense: 0, ownerIn: 0, ownerOut: 0, handover: 0, sold: 0, dep: depBox() };
  for (const x of d.income || []) {
    if (!x || x.currency === 'other') continue;
    const v = thb(x);
    const item = reportItem(x);
    if (item === 'deposit') addTo(f.dep.in, x.plate, v);
    else if (item === 'sale') f.sold += v; // продажа техники — деньги пришли, но не выручка
    else if (item === 'handover') {
      // «Cash from …» — внесли в кассу, не выручка; от владельца — его деньги
      f.handover += v;
      if (isOwnerName(x.text)) f.ownerIn += v;
    } else f.income += v; // аренда, продление, доставка, допы, бронь, остаток оплаты
  }
  for (const x of d.returned || []) {
    if (!x || x.currency === 'other') continue;
    const v = thb(x);
    if (x.item === 'refund') f.income -= v; // возврат за аренду уменьшает приход
    else addTo(f.dep.out, x.plate, v);
  }
  // Личные деньги владельца — не расход компании, а «отдали владельцу» (как в группе и портале)
  for (const x of d.expenses || []) {
    if (!x || x.currency === 'other') continue;
    if (changeOfReport(x, rep.day, thb(x)) === 'net') continue; // сдача клиенту: приход записан уже без неё
    if (PERSONAL_RE.test(x.category || '')) f.ownerOut += thb(x);
    else f.expense += thb(x);
  }
  const closing = Number(d.totals?.closingThb) || 0;
  const cash = { THB: closing > 0 ? round(closing) : null };
  for (const c of d.foreignCash || []) {
    if (!c || !(Number(c.amount) > 0) || !c.currency || c.currency === 'THB' || c.currency === 'other') continue;
    cash[c.currency] = (cash[c.currency] || 0) + Number(c.amount);
  }
  f.cash = cash;
  return f;
}

/** Залоги и переводы по машинам: { in: Map(номер → ฿), out: Map } — чтобы одну и ту же сумму из разных источников не считать дважды */
function depBox() { return { in: new Map(), out: new Map() }; }
function addTo(map, plate, v) {
  const key = digits(plate) || '';
  map.set(key, (map.get(key) || 0) + v);
}
const sumOf = (map) => [...map.values()].reduce((s, v) => s + v, 0);
/** По каждой машине — большая сумма из источников (одна выдача в отчёте, группе и портале — одна) */
function mergedSum(maps) {
  const keys = new Set(maps.flatMap((m) => [...m.keys()]));
  let total = 0;
  for (const k of keys) total += Math.max(...maps.map((m) => m.get(k) || 0));
  return total;
}

/** Отчёты группы и деньги портала за [a, b): приход, залоги, переводы */
function flowFigures(rows, a, b, rates) {
  const side = () => ({ income: 0, n: 0, sold: 0, dep: depBox(), tr: depBox() });
  const out = { g: side(), p: side() };
  for (const row of rows) {
    if (row.at < a || row.at >= b) continue;
    const m = row.m || withPaidEarlier(row, moneyOf(row, rates));
    const s = row.portal ? out.p : out.g;
    const prepaid = newPrepaid(row, m);
    const plate = m.plates[0]?.plate || '';
    // Приход дня: выручка без той части, что заплатили раньше бронью, и новые предоплаты
    const income = m.revenue + prepaid - (m.prepaidUsed || 0);
    if (income) { s.income += income; s.n++; }
    s.sold += m.sale || 0;
    // Взятый залог — у каждой машины отчёта свой (бухгалтер вносит его за каждую отдельно)
    if (m.deposit) for (const x of m.plates.length ? moneyPlates(m) : ['']) addTo(s.dep.in, x, x ? shareOf(m, x).deposit : m.deposit);
    // Возврат залога — по машинам (отчёт бывает на две); что бухгалтер записала другим днём, посчитано в тот день
    for (const x of refundParts(row, m)) {
      if (x.twin && (row.portal || todayIso(new Date(Date.parse(x.twin.at))) !== todayIso(new Date(row.at)))) continue;
      addTo(s.dep.out, x.plate, x.thb);
      if (!m.outCash && (row.portal || TRANSFER_RE.test(row.text || ''))) addTo(s.tr.out, x.plate, x.thb);
    }
    // Переводы: пришло на счёт (без наличной части) и ушло со счёта (возврат залога переводом)
    if (m.moneyIn && m.transferLike) {
      const v = m.moneyIn - (m.cashLike ? m.cashIn || 0 : 0);
      // Возврат предоплаты переводом (минус на приходе) — ушло со счёта
      if (v > 0) addTo(s.tr.in, plate, v);
      else if (v < 0) addTo(s.tr.out, plate, -v);
    }
  }
  return out;
}

/** Расходы за [a, b): «Expense:» в группе и расходы портала (по дню «за какой день»), деньги владельца */
function expenseFigures(a, b, rates) {
  const g = { total: 0, n: 0, trOut: 0 };
  const p = { total: 0, n: 0, trOut: 0 };
  const owner = { g: 0, p: 0, items: [] };
  for (const n of cashNotesAt(a, b, rates)) {
    if (n.type === 'handover') {
      if (isOwnerName(n.to)) { owner.g += n.thb; owner.items.push({ src: 'g', at: n.at, thb: n.thb, text: n.text }); }
      continue;
    }
    if (n.categoryKey === 'personal') { owner.g += n.thb; owner.items.push({ src: 'g', at: n.at, thb: n.thb, text: n.text }); continue; }
    g.total += n.thb;
    g.n++;
    if (!n.inCash && TRANSFER_RE.test(n.text || '')) g.trOut += n.thb;
  }
  for (const e of portalExpensesBetween(a, b)) {
    // Со счёта Алексея («🏦 Счета») — бухгалтер этих денег не видит; сдача клиенту — не расход
    if (offDesk(e) || e.change === 'net') continue;
    if (e.category === 'personal') { owner.p += e.thb; owner.items.push({ src: 'p', at: new Date(e.at).toISOString(), thb: e.thb, text: e.text }); continue; }
    p.total += e.thb;
    p.n++;
    if (e.method && e.method !== 'cash') p.trOut += e.thb;
  }
  // Оплаты сервисов из «Настроек» — картой компании
  for (const x of itPaymentsBetween(a, b)) { p.total += x.thb; p.n++; p.trOut += x.thb; }
  return { g, p, owner };
}

/** Приход и расход дня по трём источникам и номер отчёта — для снимка при закрытии и «⚠ изменился» */
function figures(day, rates, rows = null) {
  const a = dayStart(day);
  const b = a + DAY_MS;
  const r = reportFigures(reportOfDay(day), rates);
  const fl = flowFigures(rows || moneyRowsBetween(a, b + REPEAT_MS), a, b, rates);
  const ex = expenseFigures(a, b, rates);
  return {
    r, fl, ex,
    snap: {
      reportId: r ? r.id : null,
      income: { r: r ? round(r.income) : null, g: round(fl.g.income), p: round(fl.p.income) },
      expense: { r: r ? round(r.expense) : null, g: round(ex.g.total), p: round(ex.p.total) }
    }
  };
}

/**
 * Залоги: удержано за день и сколько залогов «в кассе» на конец дня (по машинам, не вернувшим залог).
 * Источники — отчёты группы, портал и строки Deposit / Returned в отчётах бухгалтера (в конце их дня).
 */
function depositState(rows, day, rates) {
  const a = dayStart(day);
  const end = a + DAY_MS;
  // Взятый и возвращённый залог — одной меркой: разница курса между днями не «удержано»
  rates = { ...rates };
  const thb = (x) => (x.currency === 'THB' ? Number(x.amount) || 0 : (Number(x.amount) || 0) * (rates[x.currency] || 0));
  const reportRows = [];
  for (const r of reportsBetween(addDays(day, -HISTORY_DAYS), day)) {
    const at = dayStart(r.day) + DAY_MS - 1;
    for (const x of r.data.income || []) if (x?.item === 'deposit' && digits(x.plate) && x.currency !== 'other') reportRows.push({ at, rep: 'in', plate: digits(x.plate), thb: thb(x) });
    for (const x of r.data.returned || []) if (x && x.item !== 'refund' && digits(x.plate)) reportRows.push({ at, rep: 'out', plate: digits(x.plate) });
  }
  // Возвраты техники через «＋ Операция»: залог, удержанный целиком (возврат 0), денег не двигает —
  // без этого он висел бы «в кассе» 90 дней и не попадал в удержанное
  const opRows = opsBetween(new Date(end - HISTORY_DAYS * DAY_MS).toISOString(), new Date(end).toISOString())
    .filter((o) => o.src === 'op' && o.kind === 'return' && o.state !== 'cancelled')
    .map((o) => ({ at: Date.parse(o.at), opReturn: true, plates: (o.plates || []).map(digits).filter(Boolean), out: o.moneyOut || 0 }))
    .filter((o) => o.plates.length);
  const all = [...rows, ...reportRows, ...opRows].sort((x, y) => x.at - y.at);
  const last = new Map(); // номер → { thb, at }
  let withheld = 0;
  const withheldList = [];
  // Возврат, записанный и бухгалтером, и отчётом группы, — удержание считаем один раз, по отчёту
  const { outByPortal } = twinMap();
  for (const row of all) {
    if (row.at >= end) break;
    if (row.rep) {
      if (row.rep === 'in' && row.thb) last.set(row.plate, { thb: row.thb, at: row.at });
      else if (row.rep === 'out') last.delete(row.plate);
      continue;
    }
    if (row.opReturn) {
      // Возврат залога этой же операции (если был) уже снял машину — тогда здесь залога нет
      const dep = row.plates.reduce((s, p) => s + (last.get(p)?.thb || 0), 0);
      if (row.at >= a && dep && dep - row.out >= 100) {
        withheld += dep - row.out;
        withheldList.push({ plates: row.plates, deposit: round(dep), returned: round(row.out), withheld: round(dep - row.out) });
      }
      for (const p of row.plates) last.delete(p);
      continue;
    }
    const m = row.m || moneyOf(row, rates);
    const plates = m.plates.map((x) => digits(x.plate)).filter(Boolean);
    const paidRefund = row.portal ? outByPortal.get(Number(String(row.id).slice(2))) : null;
    if (paidRefund) {
      // Залог записан за машину до пересадки: он вернулся с другой — за этой его больше нет
      for (const p of plates) if (!paidRefund.samePlate && sameDeposit(last.get(p)?.thb, m.moneyOut)) last.delete(p);
    } else if (row.kind === 'return' && plates.length) {
      const dep = m.returnDeposit || plates.reduce((s, p) => s + (last.get(p)?.thb || 0), 0);
      if (row.at >= a && dep && m.moneyOut && dep - m.moneyOut >= 100) {
        withheld += dep - m.moneyOut;
        withheldList.push({ plates, deposit: round(dep), returned: round(m.moneyOut), withheld: round(dep - m.moneyOut) });
      }
      for (const p of plates) last.delete(p);
    }
    if (m.deposit && plates.length) for (const x of moneyPlates(m)) { const thb = shareOf(m, x).deposit; if (thb) last.set(digits(x), { thb, at: row.at }); }
  }
  const held = [...last.entries()].filter(([, x]) => x.at >= end - HELD_DAYS * DAY_MS);
  return { withheld: round(withheld), withheldList, held: round(held.reduce((s, [, x]) => s + x.thb, 0)), heldCars: held.length,
    heldList: held.map(([plate, x]) => ({ plate, thb: round(x.thb), at: new Date(x.at).toISOString() })).sort((a, b) => b.thb - a.thb) };
}

/** Строки кассы: наличные ฿, доллары, евро и валюта из отчёта или прошлого дня */
function cashKeys(reportCash, prevCash) {
  const keys = ['THB', ...BASE_CURRENCIES];
  for (const c of [...Object.keys(reportCash || {}), ...Object.keys(prevCash || {})]) if (!keys.includes(c)) keys.push(c);
  return keys;
}

/** Касса в батах: валюта — по курсу дня, плюс переводы */
const cashThb = (cash, transfers, rates) => round(Object.entries(cash || {}).reduce((s, [c, v]) => s + (Number(v) || 0) * (c === 'THB' ? 1 : rates[c] || 0), 0) + (Number(transfers) || 0));

/**
 * Всё для «Закрытия дня»: три источника по каждой цифре, залоги, переводы, деньги владельца,
 * принятая касса прошлого дня. rates — курс дня (у закрытого — сохранённый).
 */
function dayData(day, rates) {
  const a = dayStart(day);
  const b = a + DAY_MS;
  const rows = moneyRowsBetween(b - HISTORY_DAYS * DAY_MS, b + REPEAT_MS);
  const f = figures(day, rates, rows);
  const { r, fl, ex } = f;
  const dep = depositState(rows, day, rates);
  const prev = getClose(addDays(day, -1));
  const prevData = prev?.data?.values ? prev.data : null;
  // Переводы: остаток прошлого закрытого дня + пришло − ушло за день (расходы — большее из группы и портала)
  const trIn = mergedSum([fl.g.tr.in, fl.p.tr.in]);
  const trOut = mergedSum([fl.g.tr.out, fl.p.tr.out]) + Math.max(ex.g.trOut, ex.p.trOut);
  const prevTransfers = prevData ? Number(prevData.values.transfers) || 0 : null;
  const ledger = ledgerAt(new Date(b).toISOString());
  return {
    day,
    rates,
    report: r ? { id: r.id, at: r.at, author: r.author, cash: r.cash, handover: round(r.handover) } : null,
    income: { ...f.snap.income, n: { g: fl.g.n, p: fl.p.n } },
    expense: { ...f.snap.expense, n: { g: ex.g.n, p: ex.p.n } },
    deposits: {
      taken: round(mergedSum([r ? r.dep.in : new Map(), fl.g.dep.in, fl.p.dep.in])),
      returned: round(mergedSum([r ? r.dep.out : new Map(), fl.g.dep.out, fl.p.dep.out])),
      src: {
        r: r ? { in: round(sumOf(r.dep.in)), out: round(sumOf(r.dep.out)) } : null,
        g: { in: round(sumOf(fl.g.dep.in)), out: round(sumOf(fl.g.dep.out)) },
        p: { in: round(sumOf(fl.p.dep.in)), out: round(sumOf(fl.p.dep.out)) }
      },
      // Список машин с залогом — только для «💼 Баланса», в запись дня не идёт
      ...Object.fromEntries(Object.entries(dep).filter(([k]) => k !== 'heldList'))
    },
    transfers: { p: prevTransfers === null ? null : round(prevTransfers + trIn - trOut), prev: prevTransfers, in: round(trIn), out: round(trOut) },
    cashKeys: cashKeys(r?.cash, prevData?.values.cash),
    ledger: ledger ? { total: ledger.total, op: ledger.op, dep: ledger.dep } : null,
    // Пришло за проданную технику: в кассе есть, в выручке нет
    sold: round(Math.max(r ? r.sold : 0, fl.p.sold)),
    owner: { out: round(Math.max(ex.owner.g, ex.owner.p, r ? r.ownerOut : 0)), in: r ? round(r.ownerIn) : 0, items: ex.owner.items.slice(0, 20) },
    prev: prevData ? {
      day: prev.key, cash: prevData.values.cash, transfers: prevData.values.transfers,
      // Касса вчера по курсу этого дня — чтобы разница курса не попадала в проверку
      total: cashThb(prevData.values.cash, prevData.values.transfers, rates)
    } : null,
    snap: f.snap
  };
}

/** Залоги клиентов «в кассе» на конец дня (для «💼 Баланса»): { held, cars, list: [{ plate, thb, at }] } */
export function depositsHeldOn(day, rates = liveRates()) {
  const b = dayStart(day) + DAY_MS;
  const d = depositState(moneyRowsBetween(b - HISTORY_DAYS * DAY_MS, b + REPEAT_MS), day, rates);
  return { held: d.held, cars: d.heldCars, list: d.heldList.slice(0, 80) };
}

/** Курс, сохранённый при закрытии дня (null — день не закрыт) */
export function closedRates(day) {
  const r = getClose(day)?.data?.rates;
  return r && Number(r.USD) > 0 ? r : null;
}

/** Что поменялось в источниках закрытого дня: [{ key: 'income'|'expense'|'report', src, was, now }] */
function changesOf(rec, snap) {
  const was = rec?.data?.sources;
  if (!was) return [];
  const out = [];
  for (const key of ['income', 'expense']) {
    for (const src of ['r', 'g', 'p']) {
      const a = was[key]?.[src] ?? null;
      const b = snap[key][src] ?? null;
      if (a === null && b === null) continue;
      if (a === null || b === null || Math.abs(a - b) >= 1) out.push({ key, src, was: a, now: b });
    }
  }
  if ((was.reportId ?? null) !== (snap.reportId ?? null) && !out.some((c) => c.src === 'r')) out.push({ key: 'report', src: 'r', was: was.reportId ?? null, now: snap.reportId ?? null });
  return out;
}

/** Запись дня для экрана: принятые цифры, итоги, кто закрыл */
const dayView = (rec) => (rec ? {
  key: rec.key, by: rec.by, at: rec.at, comment: rec.comment, picks: rec.data.picks, values: rec.data.values, owner: rec.data.owner,
  deposits: rec.data.deposits, totals: rec.data.totals, rates: rec.data.rates, edits: rec.data.edits || 0
} : null);

/** История правок (владельцу и админу) */
function historyOf(key) {
  const parse = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
  return q().history.all(key).map((h) => ({ id: h.id, action: h.action, before: parse(h.before), after: parse(h.after), comment: h.comment || '', by: h.by_name || h.by_email || null, at: h.at }));
}

/** GET: день целиком — источники, принятое, что поменялось после закрытия, история */
export function dayClose(day, staff, now = Date.now()) {
  if (!isDayKey(day) || day > todayIso(new Date(now))) throw new CloseError('bad_key');
  const rec = getClose(day);
  const rates = rec?.data?.rates || ratesOfDay(day);
  const data = dayData(day, rates);
  const month = getClose(day.slice(0, 7));
  return {
    ...data,
    record: dayView(rec),
    changed: rec ? changesOf(rec, data.snap) : [],
    monthClosed: Boolean(month),
    canClose: canCheck(staff),
    canHistory: isOwnerOrAdmin(staff),
    history: rec && isOwnerOrAdmin(staff) ? historyOf(day) : []
  };
}

/* ------------------------------------------------------------- Закрыть */

const money = (v, { min = -MAX_SUM } = {}) => {
  // Пустое поле — не 0: «своя сумма» без числа должна вернуть ошибку, а не закрыть день нулём
  if (v === null || v === undefined || String(v).trim() === '') return null;
  const n = Number(String(v).replace(/[\s,]/g, ''));
  return Number.isFinite(n) && n >= min && n <= MAX_SUM ? Math.round(n * 100) / 100 : null;
};

/** Принятая цифра: источник (r, g, p) — из портала, m — своя сумма */
function pickValue(name, pick, own, sources, opts = {}) {
  if (pick === 'm') {
    const v = money(own, opts);
    if (v === null) throw new CloseError('bad_value', { field: name });
    return v;
  }
  if (!['r', 'g', 'p'].includes(pick)) throw new CloseError('no_pick', { field: name });
  const v = sources[pick];
  if (v === null || v === undefined) throw new CloseError('no_source', { field: name });
  return v;
}

const summary = (data) => (data ? { picks: data.picks, values: data.values, owner: data.owner, totals: data.totals } : null);

/**
 * Закрыть день или исправить закрытый: { day, picks: { income, expense, cash: { THB, USD, … }, transfers },
 * values: { income, expense, cash: { … }, transfers }, owner: { out, in }, comment }.
 * Комментарий нужен, если касса не сходится, и при исправлении.
 */
export function closeDay(body, staff, now = Date.now()) {
  if (!canCheck(staff)) throw new CloseError('check_not_allowed');
  const day = String(body?.day || '');
  if (!isDayKey(day) || day > todayIso(new Date(now))) throw new CloseError('bad_key');
  if (getClose(day.slice(0, 7))) throw new CloseError('month_closed');
  const rec = getClose(day);
  const rates = rec?.data?.rates || ratesOfDay(day);
  const d = dayData(day, rates);
  const picks = body.picks || {};
  const own = body.values || {};
  const income = pickValue('income', picks.income, own.income, d.income);
  const expense = pickValue('expense', picks.expense, own.expense, d.expense, { min: 0 });
  const cash = {};
  const cashPicks = {};
  for (const c of d.cashKeys) {
    const pick = picks.cash?.[c];
    const fromReport = d.report?.cash?.[c] ?? null;
    cash[c] = pickValue(`cash.${c}`, pick, own.cash?.[c], { r: fromReport }, { min: 0 });
    cashPicks[c] = pick;
  }
  const transfers = pickValue('transfers', picks.transfers, own.transfers, { p: d.transfers.p });
  // Пустое поле владельца — это 0 (а не ошибка, как у «своей суммы»)
  const ownerMoney = (v) => (v === null || v === undefined || String(v).trim() === '' ? 0 : money(v, { min: 0 }));
  const ownerOut = ownerMoney(body.owner?.out ?? d.owner.out);
  const ownerIn = ownerMoney(body.owner?.in ?? d.owner.in);
  if (ownerOut === null || ownerIn === null) throw new CloseError('bad_value', { field: 'owner' });
  const comment = cleanText(body.comment);

  const total = cashThb(cash, transfers, rates);
  const expected = d.prev ? round(d.prev.total + income - expense + d.sold + d.deposits.taken - d.deposits.returned - ownerOut + ownerIn) : null;
  const diff = expected === null ? null : total - expected;
  if (rec && !comment) throw new CloseError('edit_comment_needed');
  if (diff !== null && Math.abs(diff) >= 1 && !comment) throw new CloseError('comment_needed');

  const data = {
    v: 1,
    rates,
    picks: { income: picks.income, expense: picks.expense, cash: cashPicks, transfers: picks.transfers },
    values: { income, expense, cash, transfers },
    owner: { out: ownerOut, in: ownerIn },
    ...(d.sold ? { sold: d.sold } : {}),
    deposits: { taken: d.deposits.taken, returned: d.deposits.returned, withheld: d.deposits.withheld, held: d.deposits.held, heldCars: d.deposits.heldCars },
    totals: {
      cash: total, prev: d.prev ? d.prev.total : null, expected, diff,
      operational: total - d.deposits.held,
      profit: round(income - expense + d.deposits.withheld)
    },
    sources: d.snap,
    edits: rec ? (rec.data.edits || 0) + 1 : 0
  };
  const at = new Date(now).toISOString();
  db.raw.exec('BEGIN');
  try {
    q().put.run(day, JSON.stringify(data), comment || null, staff.email || null, staff.name || staff.email || null, at);
    q().log.run(day, rec ? 'edit' : 'close', rec ? JSON.stringify(summary(rec.data)) : null, JSON.stringify(summary(data)), comment || null, staff.email || null, staff.name || staff.email || null, at);
    db.raw.exec('COMMIT');
  } catch (err) {
    db.raw.exec('ROLLBACK');
    throw err;
  }
  console.log(`Finance day ${day} ${rec ? 'edited' : 'closed'} by ${staff.email}${diff ? ` (diff ${diff})` : ''}`);
  return dayClose(day, staff, now);
}

/* --------------------------------------------------------------- Месяц */

/** Месяц: какие дни закрыты, где ⚠, итоги из принятых цифр */
export function monthClose(month, now = Date.now()) {
  if (!isMonthKey(month)) throw new CloseError('bad_key');
  const today = todayIso(new Date(now));
  const last = `${month}-${String(daysInMonth(month)).padStart(2, '0')}`;
  const upTo = last < today ? last : today;
  const recs = new Map(q().range.all(`${month}-01`, `${month}-31`).filter((r) => isDayKey(r.key)).map((r) => [r.key, recordOf(r)]));
  const days = [];
  const totals = { income: 0, expense: 0, profit: 0, withheld: 0, depositsIn: 0, depositsOut: 0, ownerOut: 0, ownerIn: 0, diff: 0 };
  let lastRec = null;
  const changed = [];
  for (let d = `${month}-01`; d <= upTo; d = addDays(d, 1)) {
    const rec = recs.get(d);
    if (!rec) { days.push({ day: d, state: 'open' }); continue; }
    const v = rec.data.values || {};
    const t = rec.data.totals || {};
    totals.income += v.income || 0;
    totals.expense += v.expense || 0;
    totals.profit += t.profit || 0;
    totals.withheld += rec.data.deposits?.withheld || 0;
    totals.depositsIn += rec.data.deposits?.taken || 0;
    totals.depositsOut += rec.data.deposits?.returned || 0;
    totals.ownerOut += rec.data.owner?.out || 0;
    totals.ownerIn += rec.data.owner?.in || 0;
    totals.diff += t.diff || 0;
    lastRec = rec;
    const ch = changesOf(rec, figures(d, rec.data.rates || ratesOfDay(d)).snap);
    if (ch.length) changed.push(d);
    days.push({ day: d, state: ch.length ? 'changed' : t.diff ? 'diff' : 'closed', diff: t.diff ?? null });
  }
  const rec = getClose(month);
  return {
    month,
    complete: upTo === last,
    days,
    closedDays: days.filter((x) => x.state !== 'open').length,
    open: days.filter((x) => x.state === 'open').map((x) => x.day),
    changed,
    totals: Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, round(v)])),
    // Касса на конец месяца — последний закрытый день
    cashEnd: lastRec ? { day: lastRec.key, cash: lastRec.data.values?.cash || {}, transfers: lastRec.data.values?.transfers || 0, total: lastRec.data.totals?.cash || 0, held: lastRec.data.deposits?.held || 0, operational: lastRec.data.totals?.operational || 0 } : null,
    record: rec ? { by: rec.by, at: rec.at, comment: rec.comment, totals: rec.data.totals } : null
  };
}

/**
 * Закрыть месяц (все дни закрыты и нет ⚠) или открыть закрытый — только владелец и админ, с комментарием.
 * { month, close: true|false, comment }
 */
export function setMonthClose(body, staff, now = Date.now()) {
  if (!canCheck(staff)) throw new CloseError('check_not_allowed');
  const month = String(body?.month || '');
  const st = monthClose(month, now);
  const rec = getClose(month);
  const comment = cleanText(body.comment);
  const at = new Date(now).toISOString();
  const thisMonth = todayIso(new Date(now)).slice(0, 7);
  if (body.close === false) {
    if (!rec) return monthClose(month, now);
    if (!isOwnerOrAdmin(staff)) throw new CloseError('owner_only');
    if (!comment) throw new CloseError('edit_comment_needed');
    q().del.run(month);
    q().log.run(month, 'unmonth', JSON.stringify(rec.data), null, comment, staff.email || null, staff.name || staff.email || null, at);
    if (month === thisMonth) db.setSetting('fin_audit_at', '');
    console.log(`Finance month ${month} reopened by ${staff.email}`);
    return monthClose(month, now);
  }
  if (!st.complete) throw new CloseError('month_not_over');
  if (st.open.length) throw new CloseError('days_open', { days: st.open });
  if (st.changed.length) throw new CloseError('days_changed', { days: st.changed });
  const data = { v: 1, totals: st.totals, cashEnd: st.cashEnd, days: st.closedDays };
  q().put.run(month, JSON.stringify(data), comment || null, staff.email || null, staff.name || staff.email || null, at);
  q().log.run(month, 'month', rec ? JSON.stringify(rec.data) : null, JSON.stringify(data), comment || null, staff.email || null, staff.name || staff.email || null, at);
  // «Игра» и плитка прибыли смотрят на fin_audit_at: месяц закрыт — ⚠ «не сверено» не показывать
  if (month === thisMonth) db.setSetting('fin_audit_at', at);
  console.log(`Finance month ${month} closed by ${staff.email}`);
  return monthClose(month, now);
}

/* ------------------------------------------------------- Для полоски дней */

/**
 * Закрытые дни [from, to] и месяцы этих дней — для полоски и блока месяца:
 * { days: { '2026-12-04': { state: 'closed'|'diff'|'changed', diff, by, at } }, months: { '2026-12': {…} } }
 */
export function closesBetween(from, to, now = Date.now()) {
  const days = {};
  for (const r of q().range.all(from, to)) {
    if (!isDayKey(r.key)) continue;
    const rec = recordOf(r);
    const ch = changesOf(rec, figures(r.key, rec.data.rates || ratesOfDay(r.key)).snap);
    const diff = rec.data.totals?.diff ?? null;
    days[r.key] = { state: ch.length ? 'changed' : diff ? 'diff' : 'closed', diff, by: rec.by, at: rec.at };
  }
  const months = {};
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = nextMonth(m)) {
    const st = monthClose(m, now);
    months[m] = { closedDays: st.closedDays, days: st.days.length, complete: st.complete, open: st.open.length, changed: st.changed, totals: st.totals, cashEnd: st.cashEnd, record: st.record };
  }
  return { days, months };
}
