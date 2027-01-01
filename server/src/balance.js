/**
 * «💼 Баланс и денежный поток» («💰 Финансы», владелец и админ).
 *
 * Баланс на день:
 *   ДЕНЬГИ    — касса ฿ и валюта в сейфе (отчёт бухгалтера), счёт компании и счета Алексея (accounts.js), наличные у
 *               сотрудников (не сдали);
 *   ДЕБИТОРКА — клиенты (аренда идёт, просрочено ≤ 30 дн, > 30 дн — «под вопросом»), агенты (наличные − комиссия);
 *   ТЕХНИКА   — рыночная оценка (vehicleValues.js);
 *   ПАССИВЫ   — залоги клиентов, предоплаты броней, комиссии агентам к выплате, долг инвесторам за закрытые
 *               месяцы (текущий месяц — ещё не долг), остаток кредитов.
 *   СВОБОДНЫЕ ДЕНЬГИ = деньги − залоги − предоплаты − комиссии агентам − долг инвесторам;
 *   СОБСТВЕННЫЙ КАПИТАЛ = деньги + дебиторка (без «> 30 дн») + техника − все пассивы.
 * Денежный поток за период: от работы, залоги, предоплаты, кредиты, техника, владелец; свободный поток.
 *
 * Закрытый день берёт курс, сохранённый при закрытии. Каждую ночь баланс вчерашнего дня
 * сохраняется (balance_days), чтобы прошлые дни не «плыли».
 */

import * as db from './db.js';
import { config } from './config.js';
import { HttpError, sendJson } from './http.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { ratesOn } from './fxDays.js';
import { currentRates, financeReport, moneyByDay, cashNotesAt, isOwnerName, loanDetails } from './finance.js';
import { cashAsOf } from './finDaily.js';
import { depositsHeldOn, closedRates, addDays } from './finClose.js';
import { ledgerSnapshot, ledgerAt } from './groupFinance.js';
import { itemView } from './cashOnHand.js';
import { agentsBalance } from './agent.js';
import { investorsDebt, investorPlateKeys } from './investor.js';
import { canonKey } from './plateAlias.js';
import { fleetValue } from './vehicleValues.js';
import { soldList, isSold } from './sold.js';
import { reportsBetween } from './finbot.js';
import { todayIso } from './dates.js';
import { portalExpensesBetween, portalMoneyRows } from './operations.js';
import { accountsMoney, alexeySince, personalByDay } from './accounts.js';

const round = (n) => Math.round(Number(n) || 0);
const sum = (xs, f = (x) => x) => xs.reduce((s, x) => s + (Number(f(x)) || 0), 0);
const lc = (s) => String(s || '').trim().toLowerCase();
const dayStart = (iso) => Date.parse(`${iso}T00:00:00+07:00`);
const DAY_MS = 86400000;
const monthStart = (iso) => `${iso.slice(0, 7)}-01`;
const monthEnd = (iso) => addDays(`${addMonth(iso.slice(0, 7))}-01`, -1);
function addMonth(ym, n = 1) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

let stmts = null;
function q() {
  if (stmts) return stmts;
  stmts = {
    get: db.raw.prepare('SELECT * FROM balance_days WHERE day = ?'),
    put: db.raw.prepare(`INSERT INTO balance_days (day, data, rates, at) VALUES (?, ?, ?, ?)
      ON CONFLICT(day) DO UPDATE SET data = excluded.data, rates = excluded.rates, at = excluded.at`)
  };
  return stmts;
}

/** Отчёт «Финансов» за день — для долгов клиентов и предоплат (кэш 2 минуты) */
const reportCache = new Map();
async function reportOf(day, now) {
  const hit = reportCache.get(day);
  if (hit && now - hit.at < 120000) return hit.data;
  const data = await financeReport({ from: day, to: day }, now);
  reportCache.clear();
  reportCache.set(day, { at: now, data });
  return data;
}

/* ------------------------------------------------------------ Баланс на день */

/**
 * Баланс на конец дня day. current — «сейчас» (касса — последний отчёт бухгалтера, наличные
 * сотрудников — сейчас). Для прошлого дня без снимка долги, агенты и предоплаты — сегодняшние (approx).
 */
export async function computeBalance(day, now = Date.now(), { current = true } = {}) {
  const closed = current ? null : closedRates(day);
  const rates = closed || currentRates().rates;
  const usd = Number(rates.USD) || 0;

  // ДЕНЬГИ
  const cash = cashAsOf(day);
  const safe = Object.entries(cash?.safe || {}).map(([cur, amount]) => ({ cur, amount: Number(amount) || 0, thb: round((Number(amount) || 0) * (Number(rates[cur]) || 0)) }))
    .filter((x) => x.amount);
  const agents = agentsBalance();
  const agentNames = new Set(agents.map((a) => lc(a.name)));
  const ledger = current ? ledgerSnapshot() : ledgerAt(new Date(dayStart(day) + DAY_MS).toISOString());
  const people = (current ? (ledger?.ready ? ledger.staff : []) : ledger?.staff || [])
    .filter((p) => p.thb > 0 && !isOwnerName(p.name) && !agentNames.has(lc(p.name)))
    .map((p) => ({ name: p.name, thb: round(p.thb) })).sort((a, b) => b.thb - a.thb);
  // Счета — последний названный остаток плюс движения после него. Остаток ещё не называли: счёт компании — из отчёта
  // бухгалтера, счетов Алексея в балансе нет
  const acc = accountsMoney(current ? now : Math.min(now, dayStart(day) + DAY_MS - 1));
  const money = {
    cash: round(cash?.total), cashDay: cash?.day || null, safe, safeThb: sum(safe, (x) => x.thb),
    account: acc.company === null ? round(cash?.account) : acc.company, alexey: acc.alexey, alexeyReady: acc.ready, accounts: acc.list, staff: people, staffThb: sum(people, (p) => p.thb),
    // Из чего складывается: кто, сколько, за какую машину и с какого дня (cashOnHand.js)
    staffList: (ledger?.items || []).filter((x) => people.some((p) => p.name === x.name)).map(itemView),
    staffSince: ledger?.sinceDay || null
  };
  money.total = money.cash + money.safeThb + money.account + money.alexey + money.staffThb;

  // ДЕБИТОРКА
  const rep = await reportOf(current ? todayIso(new Date(now)) : day, now);
  const d = rep.debts || {};
  const agentRows = agents.map((a) => {
    const hand = sum(Object.entries(a.onHand || {}), ([cur, v]) => Math.max(0, v) * (cur === 'THB' ? 1 : Number(rates[cur]) || 0));
    return { name: a.name, hand: round(hand), commission: round(a.commissionDue), debt: round(a.debt), net: round(hand + (a.debt || 0) - (a.commissionDue || 0)) };
  }).filter((a) => a.hand || a.commission || a.debt);
  const recv = {
    running: round(d.upcomingSum), runningCount: d.upcomingCount || 0,
    late30: round(d.late30Sum), late30Count: d.late30Count || 0,
    old: round(d.oldSum), oldCount: d.oldCount || 0,
    agents: sum(agentRows, (a) => Math.max(0, a.net)),
    debts: (d.list || []).map((x) => ({ plates: x.plates, amount: x.amount, due: x.due, late: x.late, overdue: x.overdue, note: x.note || '' })),
    agentList: agentRows
  };
  // Как долги клиентов и агенты: для прошлого дня без снимка — на сегодня
  const inv = investorsDebt(now);
  recv.investors = inv.owes;
  recv.investorList = inv.list.filter((x) => x.owes).map((x) => ({ name: x.name, owes: x.owes }));
  recv.total = recv.running + recv.late30 + recv.old + recv.agents + recv.investors;

  // ТЕХНИКА
  const fv = fleetValue(now, day.slice(0, 7));
  const vehicles = { total: fv.total, count: fv.count, own: fv.own, approx: fv.approx, later: fv.later, missing: fv.missing, estimated: fv.estimated, list: fv.list, investors: fv.investors };

  // ПАССИВЫ
  const dep = depositsHeldOn(day, rates);
  // Машин инвесторов в балансе нет — нет и их кредитов: платёж вычитается из доли инвестора
  const theirs = investorPlateKeys(day);
  const loans = loanDetails(day, now).filter((l) => (l.remaining > 0 || l.monthly > 0) && !theirs.has(canonKey(l.plate)));
  const liab = {
    deposits: round(dep.held), depositCars: dep.cars, depositList: dep.list,
    prepaid: round(rep.prepaidFuture?.sum), prepaidCount: rep.prepaidFuture?.count || 0, prepaidList: rep.prepaidFuture?.list || [],
    agents: sum(agentRows, (a) => Math.max(0, -a.net)),
    investors: inv.total, investorList: inv.list.filter((x) => !x.owes),
    loans: sum(loans, (l) => Math.max(0, l.remaining)),
    loanList: loans.map((l) => ({ plate: l.plate, monthly: l.monthly, remaining: l.remaining, paidMonth: l.paidMonth, sold: isSold(l.plate) }))
  };
  liab.total = liab.deposits + liab.prepaid + liab.agents + liab.investors + liab.loans;
  // Кредиты к оплате до конца месяца: платёж месяца минус уже заплаченное (проданные — нет)
  liab.loansDue = sum(loans.filter((l) => !isSold(l.plate)), (l) => Math.max(0, l.monthly - (l.paidMonth || 0)));

  const free = money.total - liab.deposits - liab.prepaid - liab.agents - liab.investors;
  const equity = money.total + (recv.total - recv.old) + vehicles.total - liab.total;
  return {
    day, at: new Date(now).toISOString(), rates: { USD: usd, closed: Boolean(closed) },
    money, recv, vehicles, liab, free: round(free), equity: round(equity), approx: !current
  };
}

/* ------------------------------------------------------------ Денежный поток */

/**
 * Денежный поток за [from, to] (дни по Бангкоку), ฿.
 * { work, deposits, prepaid, loans, vehicles, owner, change, free, days: [...] }
 */
export function cashFlow(from, to, now = Date.now(), rates = currentRates().rates) {
  const days = moneyByDay({ from, to }, now);
  const a = dayStart(from);
  const b = Math.min(dayStart(to) + DAY_MS, now);
  // Владелец: забрал — личные расходы и «Cash handover» ему; внёс — «Cash from …» владельца у бухгалтера
  const outByDay = new Map();
  for (const n of b > a ? cashNotesAt(a, b, rates) : []) {
    if (n.type !== 'handover' || !isOwnerName(n.to)) continue;
    const day = todayIso(new Date(n.at));
    outByDay.set(day, (outByDay.get(day) || 0) + n.thb);
  }
  // «Алексей взял себе» со своих счетов («🏦 Счета»)
  for (const [day, thb] of personalByDay(from, to)) outByDay.set(day, (outByDay.get(day) || 0) + thb);
  const inByDay = new Map();
  // Счета Алексея уже в учёте — его «внёс в кассу» — перевод между деньгами компании, а не взнос
  const since = alexeySince();
  for (const r of reportsBetween(from, to)) {
    for (const x of r.data?.income || []) {
      if (x.item !== 'handover' || !isOwnerName(x.text) || x.currency === 'other') continue;
      if (since && r.day >= since) continue;
      const v = x.currency === 'THB' ? x.amount : x.amount * (Number(ratesOn(r.day, rates)[x.currency]) || 0);
      inByDay.set(r.day, (inByDay.get(r.day) || 0) + (Number(v) || 0));
    }
  }
  // Расход «из средств владельца» (например, комиссия агенту из его денег): касса не уменьшилась —
  // это взнос владельца в тот же день
  // Расходы записаны по дню (время условное — полдень): сегодняшний учитываем и до полудня
  for (const e of portalExpensesBetween(a, dayStart(to) + DAY_MS)) {
    if (!e.ownerMoney) continue;
    const day = todayIso(new Date(e.at));
    inByDay.set(day, (inByDay.get(day) || 0) + e.thb);
  }
  // Продажа техники: деньги, которые внёс бухгалтер («Sale CB650 (7836) (2/3)»), — по дням прихода.
  // Цена из архива — только если за эту машину ничего не внесли, иначе те же деньги дважды
  const paidSales = new Set(portalMoneyRows().filter((r) => r.m.sale && r.m.salePlate).map((r) => String(r.m.salePlate)));
  const soldByDay = new Map(days.filter((x) => x.sold).map((x) => [x.day, x.sold]));
  for (const s of soldList()) {
    if (paidSales.has(s.plate)) continue;
    if (!s.soldOn || s.soldOn < from || s.soldOn > to || !(s.price > 0) || s.reason !== 'sold') continue;
    soldByDay.set(s.soldOn, (soldByDay.get(s.soldOn) || 0) + s.price);
  }
  const rows = days.map((x) => {
    const work = x.revenue - x.expenses;
    const deposits = x.depositsIn - x.depositsOut;
    const loans = -(x.loan || 0);
    const vehicles = (soldByDay.get(x.day) || 0) - (x.vehicleBuy || 0);
    const owner = round(inByDay.get(x.day) || 0) - round((x.personal || 0) + (outByDay.get(x.day) || 0));
    return {
      day: x.day, revenue: x.revenue, expenses: x.expenses, work, deposits, depositsIn: x.depositsIn, depositsOut: x.depositsOut,
      prepaid: x.prepaid - (x.prepaidUsed || 0), loans, vehicleBuy: x.vehicleBuy || 0, sold: soldByDay.get(x.day) || 0, vehicles, owner,
      change: work + deposits + x.prepaid - (x.prepaidUsed || 0) + loans + vehicles + owner, free: work + loans - (x.vehicleBuy || 0)
    };
  });
  const tot = (k) => round(sum(rows, (r) => r[k]));
  return {
    from, to,
    work: tot('work'), revenue: tot('revenue'), expenses: tot('expenses'),
    deposits: tot('deposits'), prepaid: tot('prepaid'), loans: tot('loans'),
    vehicles: tot('vehicles'), vehicleBuy: tot('vehicleBuy'), sold: tot('sold'),
    owner: tot('owner'), change: tot('change'), free: tot('free'),
    days: rows.filter((r) => r.revenue || r.expenses || r.deposits || r.prepaid || r.loans || r.vehicles || r.owner)
  };
}

/** Тот же отрезок месяца раньше: 1–14 декабря → 1–14 ноября (не дальше конца того месяца) */
export function samePeriodBefore(from, to) {
  const pm = addMonth(from.slice(0, 7), -1);
  const pFrom = `${pm}-${from.slice(8)}`;
  const end = monthEnd(`${pm}-01`);
  const pTo = `${pm}-${to.slice(8)}`;
  return { from: pFrom <= end ? pFrom : end, to: pTo <= end ? pTo : end };
}

/* ------------------------------------------------------------ Снимки по дням */

function savedBalance(day) {
  const r = q().get.get(day);
  if (!r) return null;
  try { return { ...JSON.parse(r.data), snapshot: r.at }; } catch { return null; }
}

/** Сохранить баланс вчерашнего дня (раз в сутки, после полуночи) */
export async function snapshotYesterday(now = Date.now()) {
  const day = addDays(todayIso(new Date(now)), -1);
  if (q().get.get(day)) return null;
  const b = await computeBalance(day, now, { current: true });
  // Списки не храним — только итоги (снимок для «Прошлого месяца» и отчётов)
  const slim = { ...b, money: { ...b.money, staff: [] }, recv: { ...b.recv, debts: [], agentList: [] },
    vehicles: { ...b.vehicles, list: [] }, liab: { ...b.liab, depositList: [], prepaidList: [], investorList: [] }, approx: false };
  q().put.run(day, JSON.stringify(slim), JSON.stringify(b.rates), new Date(now).toISOString());
  return slim;
}

/* ------------------------------------------------------------ Экран */

/**
 * Экран «💼 Баланс»: view = 'today' | 'month' | 'prev'.
 * Сегодня и Месяц — баланс сейчас; колонки потока: сегодня | 1–DD | тот же период прошлого месяца.
 * Прошлый месяц — баланс на последний день прошлого месяца; колонки: последний день | весь месяц | месяц до него.
 */
export async function balanceView({ view = 'today' } = {}, now = Date.now()) {
  const today = todayIso(new Date(now));
  if (view === 'prev') {
    const last = addDays(monthStart(today), -1);
    const before = addMonth(last.slice(0, 7), -1);
    const balance = savedBalance(last) || await computeBalance(last, now, { current: false });
    const rates = closedRates(last) || currentRates().rates;
    return {
      view, today, balance,
      flow: [
        { key: 'day', label: last, ...cashFlow(last, last, now, rates) },
        { key: 'month', label: `${monthStart(last)}..${last}`, ...cashFlow(monthStart(last), last, now, rates) },
        { key: 'before', label: `${before}-01..${monthEnd(`${before}-01`)}`, ...cashFlow(`${before}-01`, monthEnd(`${before}-01`), now, rates) }
      ]
    };
  }
  const balance = await computeBalance(today, now, { current: true });
  const from = monthStart(today);
  const prev = samePeriodBefore(from, today);
  return {
    view, today, balance,
    flow: [
      { key: 'day', label: today, ...cashFlow(today, today, now) },
      { key: 'month', label: `${from}..${today}`, ...cashFlow(from, today, now) },
      { key: 'before', label: `${prev.from}..${prev.to}`, ...cashFlow(prev.from, prev.to, now) }
    ]
  };
}

/**
 * Коротко — для Telegram (4-е сообщение в 19:30), «Игры» и плиток «Финансов» у владельца и админа.
 * week — для понедельничного отчёта: прошедшая неделя против недели до неё.
 */
export async function balanceShort(now = Date.now(), { week = null } = {}) {
  const today = todayIso(new Date(now));
  const b = await computeBalance(today, now, { current: true });
  const from = monthStart(today);
  const prev = samePeriodBefore(from, today);
  const out = {
    day: today, usd: b.rates.USD, free: b.free, equity: b.equity, money: b.money.total,
    recv: b.recv.total - b.recv.old, old: b.recv.old, liab: b.liab.total, vehicles: b.vehicles.total, loansDue: b.liab.loansDue,
    today: cashFlow(today, today, now), month: cashFlow(from, today, now), before: cashFlow(prev.from, prev.to, now), beforeFrom: prev.from, beforeTo: prev.to
  };
  if (week) {
    out.week = cashFlow(week.from, week.to, now);
    out.weekPrev = cashFlow(addDays(week.from, -7), addDays(week.to, -7), now);
    out.weekFrom = week.from;
    out.weekTo = week.to;
  }
  return out;
}

/** То же коротко, с запоминанием на минуту: плитки «Финансов» и «Игра» спрашивают часто */
let shortCache = { at: 0, data: null, pending: null };
export async function balanceShortCached(now = Date.now()) {
  if (shortCache.data && now - shortCache.at < 60000) return shortCache.data;
  if (shortCache.pending) return shortCache.pending;
  shortCache.pending = balanceShort(now)
    .then((data) => { shortCache = { at: Date.now(), data, pending: null }; return data; })
    .catch((err) => { shortCache.pending = null; throw err; });
  return shortCache.pending;
}

/* ------------------------------------------------------------ Портал */

/** GET /api/staff/finance/balance?view=today|month|prev — владелец и админ */
export async function balancePortal(staff, req, res, url) {
  if (!isOwnerOrAdmin(staff)) throw new HttpError(403, 'owner_or_admin_only');
  const view = ['today', 'month', 'prev'].includes(url.searchParams.get('view')) ? url.searchParams.get('view') : 'today';
  sendJson(res, 200, await balanceView({ view }));
}

/* ------------------------------------------------------------ Расписание */

const bangkokHour = (now) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: config.timezone, hour: '2-digit', hour12: false }).format(new Date(now))) % 24;

export function startBalance() {
  const tick = () => {
    const now = Date.now();
    // После полуночи — снимок вчерашнего дня (не в первые 30 минут: бухгалтер может дописать день)
    if (bangkokHour(now) < 1) return;
    snapshotYesterday(now).catch((err) => console.error('Balance snapshot failed:', err?.message || err));
  };
  setTimeout(tick, 120000).unref?.();
  setInterval(tick, 30 * 60000).unref?.();
}

