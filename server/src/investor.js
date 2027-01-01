/**
 * ============================================================================
 * Инвесторы: доля от аренды, расходы, долги по месяцам, выплаты, кабинет
 * ============================================================================
 * Инвестор — сотрудник портала, у которого в «Доступах» указана доля, % от аренды
 * его машин. Чьи машины — поле «Инвестор» в карточке техники («Парк»); там же можно
 * задать особую долю для одной машины.
 *
 * Условия (решение владельца 24.12, уточнено 29.12 — мойка наша):
 *   - доля = % от АРЕНДЫ машины минус расходы инвестора: ремонт, запчасти, страховка,
 *     техосмотр, годовой налог и платежи по кредиту за машину (loanPlan.js). Допы целиком наши и инвестору не видны; мойка, топливо,
 *     доставка и такси — тоже наши, в кабинете не показываются (vehicleMoney.js);
 *   - прошлые месяцы, сверенные с кассой и бухгалтером, — построчно из investorLedger.js;
 *   - инвестор остался должен компании (кредит, ремонт и выплаты больше его доли) — это дебиторка баланса;
 *   - долг за время до investor_debt_from виден в отчёте, но в баланс и прибыль компании не входит:
 *     сначала вносят прошлые выплаты;
 *   - деньги клиента за повреждение закрывают ремонт — с инвестора его не берём;
 *   - текущий месяц — «ожидается», закрытые с начала расчётов (investor_since: месяц или день) — задолженность;
 *     месяц перед началом — только для сравнения, в долг не входит;
 *   - начало в будущем (инвестора завели заранее): до этого дня машины наши — доля не считается,
 *     в кабинете только машины и дата начала, в «Отчёте по машине» расходы и аренда — компании;
 *   - расходы больше доли — минус переходит на следующий месяц (условие 'carry');
 *     для инвестора или машины можно выбрать «обнулять» ('zero');
 *   - при закрытии месяца запоминаем условия (процент, правило, список машин) — смена условий
 *     прошлые месяцы не меняет; суммы считаем по записям, поэтому правка отчёта доходит и сюда;
 *   - инвестор видит аренды, брони и расходы своих машин по дням (календарь — из карточек, deals.js) — без клиентов,
 *     сумм броней, допов и комментариев; «👁 Глазами инвестора» у владельца и админа — ровно тот же ответ;
 *   - владелец и админ в «Финансах» видят все движения машины: сколько инвестору и сколько нам;
 *   - выкупили машину у инвестора (решение владельца 31.12) — investor_exits: до какого дня аренда и до какого расходы его, дальше машина
 *     наша. Прошлые месяцы остаются в его расчёте. Цена выкупа — не аренда и не расход: отдельной строкой в расчётах, в месяце выкупа;
 *   - писем и уведомлений инвесторам НЕТ — тестовый режим, решение владельца;
 *   - выплаты: кнопка «Записать выплату» (владелец, админ) и сами — Аналитик находит их в
 *     записях бухгалтера (investorPayouts.js); одна и та же выплата считается один раз.
 *
 *   GET  /api/staff/investor?from=&to=&month=&staff=  — кабинет (staff — просмотр владельцем/админом)
 *   GET  /api/staff/finance/investors?from=&to=       — блок «📈 Инвесторы» (владелец, админ)
 *   GET  /api/staff/investor/brief?id=                — строка над списком «Парка» (владелец, админ)
 *   GET  /api/staff/fleet/money?plate=&from=&to=      — «📊 Отчёт по машине» (владелец, админ)
 *   закрытие сверки и её отчёты — investorClosings.js
 *   POST /api/staff/investor/payout          { staffId, amount, date, method, note, force }
 *   POST /api/staff/investor/payout/delete   { id }
 * ============================================================================
 */

import * as db from './db.js';
import { HttpError, sendJson, readJson } from './http.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { investors, staffById } from './access.js';
import { listVehicles, releaseInvestor } from './fleetStore.js';
import { getPortalSnapshot, plateKey } from './fleet.js';
import { isSold } from './sold.js';
import { canonKey } from './plateAlias.js';
import { CATEGORY_LABEL, expenseNotes } from './finance.js';
import { portalExpensesBetween } from './operations.js';
import { payCategoryName } from './payCategories.js';
import { cashbookMeta } from './cashbook.js';
import { vehicleCalendars, rentedDays, rentalOf, dayOf, startOf, knownSince } from './vehicleMoney.js';
import { moneyEvents as vehicleEvents, reportStart } from './investorLedger.js';

const DAY_MS = 86400000;
const CLOSE_EVERY_MS = 3 * 3600000;
// Одна и та же выплата, записанная кнопкой и найденная в записях бухгалтера
export const SAME_DAYS = 7;

const q = {
  terms: db.raw.prepare('SELECT * FROM investor_accruals WHERE staff_id = ? ORDER BY month, plate'),
  addTerms: db.raw.prepare(`INSERT OR IGNORE INTO investor_accruals (staff_id, month, plate, model, revenue, repair, other, loan, profit, percent, amount, at, share, rule)
    VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?)`),
  payouts: db.raw.prepare('SELECT * FROM investor_payouts WHERE staff_id = ? ORDER BY paid_on DESC, id DESC'),
  payout: db.raw.prepare('SELECT * FROM investor_payouts WHERE id = ?'),
  wsOwner: db.raw.prepare("SELECT ts, plate, expense, client, description FROM fin_cashbook WHERE purpose = 'payment to the owner' AND expense > 0 AND ts >= ? ORDER BY ts, id"),
  expense: db.raw.prepare('SELECT date, note, by_name FROM expenses WHERE id = ?'),
  finText: db.raw.prepare('SELECT ts, author_name, text FROM fin_reports WHERE id = ?'),
  waText: db.raw.prepare('SELECT ts, author_name, text FROM wa_messages WHERE id = ?'),
  bySrc: db.raw.prepare('SELECT * FROM investor_payouts WHERE src = :src OR id = (SELECT payout_id FROM investor_payout_links WHERE src = :src)'),
  sources: db.raw.prepare('SELECT src FROM investor_payouts WHERE src IS NOT NULL UNION SELECT src FROM investor_payout_links WHERE payout_id IN (SELECT id FROM investor_payouts)'),
  links: db.raw.prepare('SELECT src FROM investor_payout_links WHERE payout_id = ? ORDER BY at'),
  // found: 1 — выплату нашёл и записал Аналитик, 0 — внесли кнопкой
  addPayout: db.raw.prepare(`INSERT INTO investor_payouts (staff_id, amount, paid_on, method, note, by_email, by_name, created_at, src, found)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  linkPayout: db.raw.prepare('UPDATE investor_payouts SET src = ? WHERE id = ?'),
  addLink: db.raw.prepare('INSERT OR REPLACE INTO investor_payout_links (src, payout_id, at) VALUES (?, ?, ?)'),
  dropLinks: db.raw.prepare('DELETE FROM investor_payout_links WHERE payout_id = ?'),
  deletePayout: db.raw.prepare('DELETE FROM investor_payouts WHERE id = ?'),
  exits: db.raw.prepare('SELECT * FROM investor_exits WHERE staff_id = ? ORDER BY day, id'),
  exitsOfPlate: db.raw.prepare('SELECT * FROM investor_exits WHERE plate_key = ? ORDER BY costs_to, id'),
  addExit: db.raw.prepare('INSERT INTO investor_exits (staff_id, plate_key, percent, day, thb, rent_to, costs_to, note, by_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
};

const round = (n) => Math.round(Number(n) || 0);
// Доля — до сатанга: округление каждого месяца и машины накапливало бы лишние баты
const cents = (n) => Math.round((Number(n) || 0) * 100) / 100;
const sum = (list, fn) => list.reduce((s, x) => s + (fn(x) || 0), 0);
const today = (now = Date.now()) => dayOf(now);
const isMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(m || ''));
export const lastDay = (m) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);
const shiftMonth = (m, n) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + n, 1)).toISOString().slice(0, 7);
const isIso = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(v));
const clean = (value, max) => String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
const monthsBetween = (from, to) => { const out = []; for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = shiftMonth(m, 1)) out.push(m); return out; };
const daysCount = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1;

const nameOf = (v) => v.clientModel || `${v.brand} ${v.model}`.trim();
const carName = (key) => { const v = listVehicles().find((x) => canonKey(x.plate) === key); return v ? `${nameOf(v)} ${v.plate}` : String(key); };
const vehiclesOf = (staffId) => listVehicles().filter((v) => v.investorId === Number(staffId));
/**
 * Машины, которые мы выкупили у инвестора: Map(ключ номера → выкуп). Ту же машину снова отдали ему — она опять его,
 * и прежний выкуп на расчёт не влияет
 */
function exitsOf(staffId) {
  const own = new Set(vehiclesOf(staffId).map((v) => canonKey(v.plate)));
  return new Map(q.exits.all(Number(staffId) || 0).filter((x) => !own.has(canonKey(x.plate_key))).map((x) => [canonKey(x.plate_key), x]));
}
/** Последний месяц выкупленной машины в расчёте: месяц последних расходов инвестора или самого выкупа */
const lastMonthOf = (x) => (x.day > x.costs_to ? x.day : x.costs_to).slice(0, 7);
/** Выкупы инвестора за [from, to]: [{ plate, model, day, thb }] */
export const salesOf = (staffId, from, to) => [...exitsOf(staffId)].filter(([, x]) => x.day >= from && x.day <= to).map(([key, x]) => {
  const v = listVehicles().find((y) => canonKey(y.plate) === key);
  return { key, plate: v?.plate || key, model: v ? nameOf(v) : key, day: x.day, thb: x.thb, rentTo: x.rent_to, costsTo: x.costs_to };
});

/**
 * Компания выкупила машину у инвестора: rentTo — последний день, когда аренда его, costsTo — расходы. Прошлые месяцы остаются
 * в его расчёте, машина с этого дня наша. Ошибка — лучше не записать ничего. Вернёт запись
 */
export function buyFromInvestor({ plate, day, thb, rentTo, costsTo, note = '' }, by = {}) {
  const v = listVehicles().find((x) => canonKey(x.plate) === canonKey(plate));
  const person = v?.investorId ? staffById(v.investorId) : null;
  if (!person || person.investorPercent === null) throw new HttpError(400, 'not_investor_car');
  const sum = Number(thb);
  if (![day, rentTo, costsTo].every(isIso) || rentTo > costsTo || !(sum > 0) || sum > 100000000) throw new HttpError(400, 'bad_request');
  if (exitsOfPlate(plate).some((x) => x.staff_id === person.id)) throw new HttpError(409, 'already_bought');
  const percent = v.investorPercent ?? person.investorPercent;
  db.raw.exec('BEGIN');
  try {
    q.addExit.run(person.id, canonKey(v.plate), percent, day, sum, rentTo, costsTo, clean(note, 300) || null, by.name || by.email || null, new Date().toISOString());
    releaseInvestor(v.id, by.email || by.name || 'portal');
    db.raw.exec('COMMIT');
  } catch (err) { db.raw.exec('ROLLBACK'); throw err; }
  console.log(`Investor #${person.id}: vehicle bought out on ${day}`);
  return { staffId: person.id, plate: v.plate, percent };
}
const exitsOfPlate = (plate) => q.exitsOfPlate.all(canonKey(plate));

/** Инвесторы, у которых есть (или были в закрытых месяцах) машины: доля без машин — не инвестор */
const activeInvestors = () => investors().filter((p) => vehiclesOf(p.id).length || q.terms.all(p.id).length || q.exits.all(p.id).length);

/* -------------------------------------------------------- Условия по месяцам */

/** Первый день расчётов: investor_since — месяц (с 1-го числа) или точный день (с середины месяца) */
const startDayOf = (person, now) => (isIso(person.investorSince) ? person.investorSince : `${isMonth(person.investorSince) ? person.investorSince : today(now).slice(0, 7)}-01`);
const sinceOf = (person, now) => startDayOf(person, now).slice(0, 7);
/**
 * День последней сверки: остаток на него известен (и ноль — тоже остаток), всё, что было раньше, уже в нём. Аренду и расходы
 * до этого дня нигде не показываем и не складываем, иначе они посчитались бы дважды. null — сверки не было, раньше — «для сравнения»
 */
const closedDay = (person, now) => {
  const start = startDayOf(person, now);
  if (isIso(person.investorCheckedOn)) return person.investorCheckedOn > start ? person.investorCheckedOn : start;
  return Number(person.investorOpening) ? start : null;
};
/** С какого дня идёт счёт инвестора: последняя сверка, не было — начало расчётов. Из прибыли доля вычитается с начала расчётов (debtStartOf) */
const accountDay = (person, now) => closedDay(person, now) || startDayOf(person, now);
/** Расчёты ещё не начались: первый день — впереди */
const isUpcoming = (person, now) => startDayOf(person, now) > today(now);
/** С какого дня долг и доля инвестора идут в баланс и прибыль компании; раньше — только в отчёте инвесторов */
const debtStartOf = (person, now) => { const d = startDayOf(person, now); const own = person.investorDebtFrom; return isIso(own) && own > d ? own : d; };
/** Долг за прошлое виден, но в балансе его пока нет (владелец сказал «ставить в баланс» — investor_in_balance) */
const offBalance = (person, now) => !person.investorInBalance && debtStartOf(person, now) > accountDay(person, now);
/** Инвестора завели раньше, чем начались расчёты, — до начала его машины были нашими */
const oursBefore = (person, now) => Boolean(person.createdAt) && dayOf(Date.parse(person.createdAt)) < startDayOf(person, now);
/** С какого дня месяца считать: первый месяц может быть неполным */
const monthStart = (month, start) => (start.slice(0, 7) === month ? start : `${month}-01`);

/**
 * Условия месяца: закрытый — как запомнили при закрытии, остальные — как сейчас. [{ vehicleId, plate, model, type, percent, rule, ruleFrom, exit? }]
 * Выкупленная машина (exit) — в расчёте до месяца, по который расходы на инвесторе; позже её нет, даже если месяц закрыли с ней
 */
function termsOf(person, month) {
  const gone = exitsOf(person.id);
  if (!gone.size) return baseTerms(person, month);
  const out = baseTerms(person, month).filter((t) => { const x = gone.get(canonKey(t.plate)); return !x || month <= lastMonthOf(x); });
  for (const [key, x] of gone) {
    if (month > lastMonthOf(x) || out.some((t) => canonKey(t.plate) === key)) continue;
    const v = listVehicles().find((y) => canonKey(y.plate) === key);
    out.push({ vehicleId: v?.id || null, plate: v?.plate || key, model: v ? nameOf(v) : key, type: v?.type || null, sold: isSold(v?.plate || key), percent: x.percent, rule: person.investorNegative || 'carry', ruleFrom: 'investor' });
  }
  return out.map((t) => { const x = gone.get(canonKey(t.plate)); return x ? { ...t, exit: x } : t; });
}

function baseTerms(person, month) {
  const list = vehiclesOf(person.id).map((v) => ({
    vehicleId: v.id, plate: v.plate, model: nameOf(v), type: v.type, sold: isSold(v.plate),
    percent: v.investorPercent ?? person.investorPercent ?? 0,
    rule: v.investorNegative || person.investorNegative || 'carry', ruleFrom: v.investorNegative ? 'vehicle' : 'investor'
  }));
  const stored = q.terms.all(person.id).filter((r) => r.month === month);
  if (!stored.length) return list;
  const cars = new Map([...listVehicles().map((v) => [canonKey(v.plate), v])]);
  return stored.map((r) => {
    const v = cars.get(canonKey(r.plate));
    const mine = list.find((x) => canonKey(x.plate) === canonKey(r.plate));
    return {
      vehicleId: v?.id || null, plate: v?.plate || r.plate, model: v ? nameOf(v) : r.model || r.plate, type: v?.type || null, sold: isSold(v?.plate || r.plate),
      percent: r.percent, rule: r.rule === 'zero' ? 'zero' : 'carry', ruleFrom: mine?.ruleFrom || 'investor'
    };
  });
}

/* ------------------------------------------------------------ Расчёт машины */

/** Машина за дни [from, to] внутри одного месяца: аренда, доля, расходы инвестора, итог. Выкупили — аренда и расходы до своих последних дней */
function carPart(term, from, to) {
  const { income, costs } = vehicleEvents(term.plate);
  const inside = (x) => x.day >= from && x.day <= to;
  const rents = income.filter((x) => x.type === 'rent' && inside(x) && !(x.day > term.exit?.rent_to));
  const mine = costs.filter((x) => x.payer === 'investor' && inside(x) && !(x.day > term.exit?.costs_to));
  const rent = sum(rents, (x) => x.thb);
  const share = cents((rent * term.percent) / 100);
  const spent = sum(mine, (x) => x.thb - x.covered);
  const net = share - spent;
  return { rent, share, costs: spent, net, amount: net < 0 && term.rule === 'zero' ? 0 : net, rents, mine };
}

/** Сейчас: в аренде (до какого дня), в ремонте, ближайшая бронь — по карточкам машины */
function nowOf(spans, now) {
  const day = today(now);
  const live = spans.find((x) => x.kind === 'rent' && x.active) || spans.find((x) => x.kind === 'service' && x.active) || null;
  const next = spans.find((x) => x.kind === 'booking' && x.to >= day) || null;
  return { kind: live?.kind || 'free', until: live && live.to > day ? live.to : null, booking: next ? { from: next.from, to: next.to } : null };
}

/** Занятость машины за период: полосы календаря, дни аренды, загрузка. Номер карточки — только владельцу и админу */
function calendarOf(spans, from, to, now, full, exit = null) {
  // Выкупленную машину инвестор видит по последний день своей аренды: дальше — не его аренды
  if (exit && !full) {
    if (from > exit.rent_to) return { days: 0, noData: null, rentedDays: 0, utilization: 0, now: { kind: 'free', until: null, booking: null }, spans: [] };
    const own = spans.filter((x) => x.from <= exit.rent_to).map((x) => ({ ...x, active: false, to: x.to > exit.rent_to ? exit.rent_to : x.to }));
    return calendarOf(own, from, to > exit.rent_to ? exit.rent_to : to, now, false);
  }
  // Дни, за которые дат аренд в портале нет: не «свободна», а «нет данных», и в загрузку не идут
  const known = knownSince(spans);
  const noData = known > from ? (known > to ? to : dayOf(Date.parse(`${known}T00:00:00Z`) - 86400000)) : null;
  const days = noData === to ? 0 : daysCount(noData ? known : from, to);
  const busy = rentedDays(spans, from, to);
  return {
    days, noData, rentedDays: busy, utilization: days ? Math.round((busy / days) * 100) : 0, now: nowOf(spans, now),
    spans: spans.filter((x) => x.to >= from && x.from <= to).map((x) => ({ kind: x.kind, from: x.from, to: x.to, active: x.active, ...(full ? { id: x.id, overdue: x.overdue } : {}) }))
  };
}

const LINE_ORDER = { rent: 0, damage: 1, extras: 1 };

/**
 * Движения машины за месяц (или его часть) по дням: { day, type: rent|extras|damage|cost, cat, label, investor, ours, … }.
 * investor — в его расчёт, ours — нам. Инвестору (full: false) — только аренда и его расходы: без допов, топлива, такси и текста расхода.
 */
function linesOf(term, part, from, to, spans, full, lang) {
  const { income, costs } = vehicleEvents(term.plate);
  const inside = (x) => x.day >= from && x.day <= to;
  const out = [];
  const rents = new Map();
  for (const x of part.rents) {
    const r = rentalOf(x, spans);
    const key = [x.day, x.thb < 0, r.from, r.to, x.swap?.other].join('|');
    const line = rents.get(key) || rents.set(key, { day: x.day, type: 'rent', back: x.thb < 0, ...(x.swap ? { swap: { days: x.swap.days, all: x.swap.all, ...(full ? { other: carName(x.swap.other) } : {}) } } : {}), from: r.from, to: r.to, gross: 0, percent: term.percent, ...(full ? { cardId: r.id } : {}) }).get(key);
    line.gross += x.thb;
  }
  // Доля считается от аренды за месяц — копейки округления не теряем: сумма строк равна доле
  let paid = 0;
  for (const line of rents.values()) {
    const before = cents((paid * term.percent) / 100);
    paid += line.gross;
    line.investor = cents(cents((paid * term.percent) / 100) - before);
    if (full) line.ours = cents(line.gross - line.investor);
    out.push(line);
  }
  // Аренда после выкупа — целиком наша: владельцу и админу видно, почему её нет в доле инвестора
  if (full && term.exit) {
    for (const x of income) {
      if (x.type !== 'rent' || !inside(x) || x.day <= term.exit.rent_to) continue;
      const r = rentalOf(x, spans);
      out.push({ day: x.day, type: 'rent', back: x.thb < 0, from: r.from, to: r.to, gross: x.thb, percent: 0, cardId: r.id, investor: 0, ours: x.thb, bought: true });
    }
  }
  if (full) for (const x of income) if (x.type !== 'rent' && inside(x)) out.push({ day: x.day, type: x.type, cat: x.cat, label: payCategoryName(x.cat, lang) || x.cat, investor: 0, ours: x.thb });
  for (const x of costs) {
    if (!inside(x) || (x.payer !== 'investor' && !(full && ['us', 'logistic'].includes(x.payer)))) continue;
    const mine = x.payer === 'investor' && !(x.day > term.exit?.costs_to);
    if (!mine && !full) continue;
    out.push({
      day: x.day, type: 'cost', cat: x.cat, label: CATEGORY_LABEL[x.cat] || x.cat, investor: mine ? x.covered - x.thb : 0, covered: x.covered, ...(x.monthly ? { monthly: true } : {}),
      // Ремонт, который оплатил клиент, прошёл через нас: его деньги — отдельной строкой «Повреждения»
      ...(full ? { ours: mine ? -x.covered : -x.thb, text: x.text } : {})
    });
  }
  const rank = (x) => LINE_ORDER[x.type] ?? (x.investor || x.covered ? 2 : 3);
  return out.map((x, i) => [x, i]).sort(([a, i], [b, j]) => a.day.localeCompare(b.day) || rank(a) - rank(b) || i - j).map(([x]) => x);
}

/** Машины инвестора за период (по месяцам — со своими условиями): строки для кабинета (full: false) и «Финансов» */
async function periodRows(person, start, to, { calendars, now = Date.now(), full = true, lang = 'ru' }) {
  const rows = new Map();
  const closed = closedDay(person, now);
  const from = closed && closed > start ? closed : start;
  if (from > to) return [];
  for (const month of monthsBetween(from, to)) {
    const a = from > `${month}-01` ? from : `${month}-01`;
    const b = to < lastDay(month) ? to : lastDay(month);
    for (const term of termsOf(person, month)) {
      const p = carPart(term, a, b);
      const key = canonKey(term.plate);
      const row = rows.get(key) || rows.set(key, { ...term, percents: new Set(), rent: 0, share: 0, costs: 0, sale: 0, net: 0, amount: 0, lines: [], ...(full ? { ours: 0 } : {}), cal: await calendars({ id: term.vehicleId, plate: term.plate }) }).get(key);
      Object.assign(row, { percent: term.percent, rule: term.rule, ruleFrom: term.ruleFrom });
      row.percents.add(term.percent);
      for (const k of ['rent', 'share', 'costs', 'net', 'amount']) row[k] += p[k];
      const lines = linesOf(term, p, a, b, row.cal, full, lang);
      row.lines.push(...lines);
      // Минус, который мы обнулили по условию, — наш
      if (full) row.ours += sum(lines, (x) => x.ours) - (p.amount - p.net);
      // Цена выкупа — поверх доли и расходов, правило минуса её не касается; для нас это покупка, а не расход
      if (term.exit && term.exit.day >= a && term.exit.day <= b) {
        const { day, thb, rent_to: rentTo, costs_to: costsTo } = term.exit;
        for (const k of ['sale', 'net', 'amount']) row[k] += thb;
        row.lines.push({ day, type: 'sale', investor: thb, ...(full ? { ours: 0 } : {}), rentTo, costsTo });
        row.lines.sort((x, y) => x.day.localeCompare(y.day));
      }
    }
  }
  return [...rows.values()].map(({ percents, cal, vehicleId, exit, ...r }) => ({ ...r, percents: [...percents], revenue: r.rent, from, ...(closed ? { closed } : {}), ...calendarOf(cal, from, to, now, full, exit) }));
}

const monthNet = (person, month, start = `${month}-01`) => {
  const [a, b] = [monthStart(month, start), lastDay(month)];
  const parts = termsOf(person, month).map((t) => carPart(t, a, b));
  // Выкупили машину — инвестору причитается её цена: в счёте она в месяце выкупа, поверх доли и расходов
  const sale = sum(salesOf(person.id, a, b), (x) => x.thb);
  return { rent: sum(parts, (p) => p.rent), share: sum(parts, (p) => p.share), costs: sum(parts, (p) => p.costs), sale, amount: sum(parts, (p) => p.amount) + sale };
};

/** Месяц счёта для экрана: выкуп и «в счёт долга» — только если были */
const monthOut = (m) => ({ month: m.month, amount: round(m.amount), left: m.left, status: m.status, ...(m.sale ? { sale: round(m.sale) } : {}), ...(m.offset ? { offset: m.offset } : {}) });

/**
 * Счёт инвестора: месяцы с последней сверки (не было — с начала), выплаты гасят их по порядку, минус месяца уменьшает следующие.
 * { since, start, checked, compare, current, months: [{ month, rent, share, costs, amount, left, offset, status }], debt, openingLeft, advance, expected, paid, balance }
 * openingLeft — сколько ещё не отдали из того, что были должны инвестору на первый день (входит в debt); его выплаты гасят первым
 * offset — сколько из месяца ушло в счёт долга инвестора, а не выплачено деньгами
 * status: compare (до начала — для сравнения) | debt | paid | minus | open (месяц идёт)
 */
export function investorAccount(person, now = Date.now()) {
  const current = today(now).slice(0, 7);
  const checked = closedDay(person, now);
  const start = checked || startDayOf(person, now);
  const since = start.slice(0, 7);
  const payouts = q.payouts.all(person.id);
  // Выплаты до начала расчётов в долг не идут
  const paid = sum(payouts.filter((p) => p.paid_on >= start), (p) => p.amount);
  // Остаток до начала расчётов: инвестор был должен нам (минус) — гасится первыми месяцами, мы ему — долг отдельной строкой
  const opening = Number(person.investorOpening) || 0;
  const openingLeft = opening > 0 ? Math.max(0, opening - paid) : 0;
  let credit = paid - opening + openingLeft;
  // Сколько из «в зачёт» — минус прошлых месяцев и прежний долг инвестора, а не деньги, выплаченные вперёд
  let minus = Math.max(0, -opening);
  // Счёт перед месяцем: прежний остаток и месяцы до него минус уже выплаченное. Меньше нуля — месяц идёт в счёт долга, а не выплачен
  let before = opening;
  const paidBefore = (day) => sum(payouts.filter((p) => p.paid_on >= start && p.paid_on < day), (p) => p.amount);
  const months = [];
  for (let m = since; m <= current; m = shiftMonth(m, 1)) {
    const x = monthNet(person, m, start);
    if (m === current) { months.push({ month: m, ...x, left: 0, status: 'open' }); break; }
    let left = 0;
    if (x.amount < 0) { credit -= x.amount; minus -= x.amount; }
    else { const part = Math.min(credit, x.amount); credit -= part; minus = Math.max(0, minus - part); left = x.amount - part; }
    const offset = Math.min(Math.max(0, x.amount), Math.max(0, paidBefore(`${m}-01`) - before));
    before += x.amount;
    months.push({ month: m, ...x, left: round(left), offset: round(offset), status: x.amount < 0 ? 'minus' : left >= 1 ? 'debt' : 'paid' });
  }
  const debt = round(sum(months, (m) => m.left) + openingLeft);
  const open = months.find((m) => m.status === 'open');
  // Месяц перед началом — для сравнения; есть остаток на начало — он уже в нём
  const compare = checked ? null : shiftMonth(since, -1);
  return {
    since, start, checked, compare, current, months: [...(compare ? [{ month: compare, ...monthNet(person, compare), left: 0, status: 'compare' }] : []), ...months],
    // Осталось после закрытых месяцев: переплата или минус — уменьшит текущий месяц
    debt, openingLeft: round(openingLeft), advance: round(credit), minus: round(minus), paid: round(paid), opening,
    // Долг за месяцы до этого дня в баланс компании не входит (null — входит весь)
    debtFrom: offBalance(person, now) ? debtStartOf(person, now) : null,
    expected: open ? round(open.amount - credit) : 0, openAmount: open ? round(open.amount) : 0,
    balance: round(debt - credit)
  };
}

/** До целого бата одинаково в обе стороны: минус 1,5 — это минус 2, как плюс 1,5 — плюс 2 */
const whole = (n) => Math.sign(n) * Math.round(Math.abs(cents(n))) || 0;

/**
 * Остаток на конец дня day: остаток прошлой сверки, доля минус расходы с её дня и выплаты. Плюс — должны мы, минус — инвестор.
 * { start, opening, rent, share, costs, sale, earned, paid, balance }
 */
export function balanceOn(person, day, now = Date.now()) {
  const start = accountDay(person, now);
  const opening = Number(person.investorOpening) || 0;
  const t = { rent: 0, share: 0, costs: 0, sale: 0, earned: 0 };
  for (const m of start > day ? [] : monthsBetween(start, day)) {
    const [a, b] = [monthStart(m, start), day < lastDay(m) ? day : lastDay(m)];
    const parts = termsOf(person, m).map((x) => carPart(x, a, b));
    for (const k of ['rent', 'share', 'costs']) t[k] += sum(parts, (p) => p[k]);
    const sale = sum(salesOf(person.id, a, b), (x) => x.thb);
    t.sale += sale;
    t.earned += sum(parts, (p) => p.amount) + sale;
  }
  const paid = sum(q.payouts.all(person.id).filter((p) => p.paid_on >= start && p.paid_on <= day), (p) => p.amount);
  return { start, opening, ...Object.fromEntries(Object.entries(t).map(([k, v]) => [k, cents(v)])), paid: cents(paid), balance: whole(opening + t.earned - paid) };
}

/** Поставить день сверки и остаток на него (закрыли сверку или отменили её — investorClosings.js) */
export function setChecked(staffId, day, opening) {
  db.raw.prepare('UPDATE access_staff SET investor_checked_on = ?, investor_opening = ? WHERE id = ?').run(day || null, opening || null, Number(staffId));
}

/** Выплата при закрытии сверки: сумма остатка, последним её днём. Вернёт номер записи */
export function settlePayout(staffId, amount, day, by = {}) {
  return Number(q.addPayout.run(Number(staffId), amount, day, null, `Расчёт по сверке на ${day.slice(8, 10)}.${day.slice(5, 7)}.${day.slice(0, 4)}`, by.email || null, by.name || by.email || null, new Date().toISOString(), null, 0).lastInsertRowid);
}

/**
 * Доля инвесторов по дням — вычитается из прибыли компании: % аренды минус их расходы (в «Расходах»
 * компании они уже посчитаны). Считаем со дня начала расчётов. Map(день → ฿)
 */
export function investorShareByDay(from, to, now = Date.now()) {
  const out = new Map();
  try {
    for (const person of activeInvestors()) {
      const start = debtStartOf(person, now);
      const a = from > start ? from : start;
      if (a > to) continue;
      for (const month of monthsBetween(a, to)) {
        for (const t of termsOf(person, month)) {
          const whole = carPart(t, monthStart(month, start), lastDay(month));
          // Минус машины обнуляется по условию — тогда и мы его себе не возвращаем
          if (whole.net < 0 && t.rule === 'zero') continue;
          for (const x of whole.rents) if (x.day >= a && x.day <= to) out.set(x.day, (out.get(x.day) || 0) + (x.thb * t.percent) / 100);
          // Кредит за его машину — не расход компании, а деньги, отданные за инвестора: прибыль он не увеличивает
          for (const x of whole.mine) if (x.cat !== 'loan' && x.day >= a && x.day <= to) out.set(x.day, (out.get(x.day) || 0) - (x.thb - x.covered));
        }
      }
    }
  } catch (err) { console.error('Investor share failed:', err.message); return new Map(); }
  return out;
}

/**
 * Деньги инвесторов в прибыли компании: share — их доля по дням (вычитается), payouts — выплаты им,
 * записанные расходом (из расходов убираем: доля уже вычтена). { share: Map, payouts: Map }
 */
export function investorProfitByDay(from, to, now = Date.now()) {
  const payouts = new Map();
  const src = payoutSources();
  if (src.size) {
    const meta = cashbookMeta();
    // «Финансы» за период кассы Автопроката берут расходы только из неё, после — чеки портала и «Expense:» группы
    const inWs = (at) => Boolean(meta) && at >= Date.parse(meta.coveredFrom) && at < Date.parse(meta.coveredTo) + 60000;
    const add = (at, thb) => { const d = dayOf(at); if (d >= from && d <= to) payouts.set(d, (payouts.get(d) || 0) + thb); };
    for (const e of portalExpensesBetween(startOf(from), startOf(to) + DAY_MS)) if (src.has(`expense:${e.id}`) && !inWs(e.at)) add(e.at, e.thb);
    for (const n of expenseNotes()) if (src.has(`note:${n.id}`) && !inWs(n.at)) add(n.at, n.thb);
    for (const r of wsOwnerRows(from)) if (src.has(r.src) && inWs(r.at)) add(r.at, r.thb);
  }
  return { share: investorShareByDay(from, to, now), payouts };
}

/** Выплаты владельцам машин в кассе Автопроката. Ключ — по содержанию: при новой выгрузке у строк другие номера */
export function wsOwnerRows(fromIso) {
  const seen = new Map();
  return q.wsOwner.all(new Date(startOf(fromIso)).toISOString()).map((r) => {
    const base = `ws:${r.ts}:${r.plate || ''}:${r.expense}`;
    const n = seen.get(base) || 0;
    seen.set(base, n + 1);
    return { src: n ? `${base}:${n}` : base, at: Date.parse(r.ts), thb: r.expense, plate: r.plate || '', text: [r.client, r.description].filter(Boolean).join(' ') };
  });
}

/** Номера машин инвесторов (ключи) — в баланс компании их стоимость не входит. day — на этот день: до выкупа машина ещё не наша */
export function investorPlateKeys(day = null) {
  const people = investors();
  const ids = new Set(people.map((p) => p.id));
  const bought = day ? people.flatMap((p) => [...exitsOf(p.id)].filter(([, x]) => day < x.day).map(([key]) => key)) : [];
  return new Set([...listVehicles().filter((v) => ids.has(v.investorId)).map((v) => canonKey(v.plate)), ...bought]);
}

/** Чьи машины: Map(ключ номера → { id, name }) — для поиска выплат в записях бухгалтера */
export function investorCars() {
  const people = new Map(investors().map((p) => [p.id, p]));
  return new Map(listVehicles().filter((v) => people.has(v.investorId)).map((v) => [canonKey(v.plate), { id: v.investorId, name: people.get(v.investorId).name }]));
}

/* ----------------------------------------------- Закрытие месяца (без писем) */

/** Запомнить условия закрытых месяцев: процент, правило минуса, список машин и суммы на тот день */
export async function accrueInvestors(now = Date.now()) {
  const current = today(now).slice(0, 7);
  let count = 0;
  for (const person of investors()) {
    for (let month = sinceOf(person, now); month < current; month = shiftMonth(month, 1)) {
      if (db.getSetting(`inv_acc:${person.id}:${month}`) === '1') continue;
      const at = new Date().toISOString();
      const terms = termsOf(person, month);
      for (const t of terms) {
        const p = carPart(t, monthStart(month, startDayOf(person, now)), lastDay(month));
        q.addTerms.run(person.id, month, plateKey(t.plate), t.model, p.rent, p.costs, p.net, t.percent, p.amount, at, p.share, t.rule);
      }
      db.setSetting(`inv_acc:${person.id}:${month}`, '1');
      count++;
      if (terms.length) console.log(`Investor #${person.id}: ${month} closed, ${terms.length} vehicle(s)`);
    }
  }
  return count;
}

export function startInvestors() {
  const run = () => accrueInvestors().catch((err) => console.error('Investor month close failed:', err.message));
  setTimeout(run, 3 * 60 * 1000).unref();
  setInterval(run, CLOSE_EVERY_MS).unref();
}

/* ---------------------------------------------------------------- Кабинет */

const canManage = (staff) => isOwnerOrAdmin(staff);
const need = (staff) => { if (!canManage(staff)) throw new HttpError(403, 'no_section_access'); };

function cabinetPerson(staff, url) {
  const asked = Number(url?.searchParams?.get('staff')) || 0;
  if (asked && canManage(staff)) {
    const person = staffById(asked);
    if (!person || person.investorPercent === null) throw new HttpError(404, 'unknown_investor');
    return { person, preview: true };
  }
  if (!staff.staffId || staff.investorPercent === null || staff.investorPercent === undefined) throw new HttpError(403, 'no_cabinet');
  const person = staffById(staff.staffId);
  if (!person || person.investorPercent === null) throw new HttpError(403, 'no_cabinet');
  return { person, preview: false };
}

/** Период из запроса: from/to, month или текущий месяц; не раньше min и не позже конца текущего месяца */
function periodOf(url, min, now) {
  const current = today(now).slice(0, 7);
  const p = url.searchParams;
  let from = p.get('from');
  let to = p.get('to');
  if (!isIso(from) || !isIso(to) || from > to) {
    const month = isMonth(p.get('month')) ? p.get('month') : current;
    from = `${month}-01`;
    to = lastDay(month);
  }
  const end = lastDay(current);
  if (to > end) to = end;
  if (from < min) from = min;
  if (from > to) { from = `${current}-01` < min ? min : `${current}-01`; to = end; }
  // Первый месяц расчётов может начаться не с 1-го числа — это всё равно «месяц»
  const month = (from.slice(8) === '01' || from === min) && to === lastDay(from.slice(0, 7)) ? from.slice(0, 7) : null;
  return { from, to, month, days: daysCount(from, to), open: to >= today(now) };
}

const langOf = (url) => (['ru', 'en', 'th'].includes(url.searchParams.get('lang')) ? url.searchParams.get('lang') : 'ru');
const totalsOf = (rows) => Object.fromEntries(['rent', 'share', 'costs', 'sale', 'net', 'amount'].map((k) => [k, round(sum(rows, (r) => r[k]))]));
/**
 * Откуда выплата — для владельца и админа: записи, в которых она есть, и кто её внёс, если внесли руками.
 * [{ kind, day, id?, by?, text? }]; kind: expense — расход портала, cashbook — касса Автопроката, accountant — таблица
 * бухгалтера, fin | group — сообщение финансовой или рабочей группы, hand — кнопка, check — список владельца при сверке
 */
export function payoutOrigin(p) {
  const day = (iso) => (iso ? dayOf(Date.parse(iso)) : null);
  const list = sourcesOf(p).map((src) => {
    const [type, ...rest] = String(src).split(':');
    const id = rest.join(':');
    if (type === 'expense') {
      const e = q.expense.get(Number(id) || 0);
      return { kind: 'expense', id: Number(id) || null, day: e?.date || p.paid_on, by: e?.by_name || '', text: clean(e?.note, 160) };
    }
    if (type === 'fin') return { kind: 'accountant', day: rest[0], by: '', text: '' };
    if (type === 'ws') return { kind: 'cashbook', day: day(rest.slice(0, -2).join(':')) || p.paid_on, by: '', text: '' };
    const m = (type === 'fintext' ? q.finText : q.waText).get(id);
    return { kind: type === 'fintext' ? 'fin' : 'group', day: day(m?.ts) || p.paid_on, by: m?.author_name || '', text: clean(m?.text, 160) };
  });
  if (!p.found) list.unshift({ kind: p.by_email ? 'hand' : 'check', day: day(p.created_at), by: p.by_email ? p.by_name || p.by_email : '', text: '' });
  return list;
}
const payoutView = (p, full) => ({
  id: p.id, amount: p.amount, date: p.paid_on, method: p.method || '',
  // Кто записал и по какой записи нашли — только владельцу и админу
  ...(full ? { note: p.note || '', by: p.by_name || p.by_email || '', auto: Boolean(p.found), from: payoutOrigin(p) } : { note: p.found ? '' : p.note || '' })
});

export async function investorCabinet(staff, req, res, url) {
  sendJson(res, 200, await investorCabinetData(staff, url));
}

/** Номера машин инвестора (в «Игре» он видит только свои) */
export const investorPlates = (staffId) => vehiclesOf(staffId).filter((v) => !isSold(v.plate)).map((v) => v.plate);

/** Данные кабинета инвестора (вкладка «Инвестор» и рабочее место инвестора в «Игре») */
export async function investorCabinetData(staff, url, now = Date.now()) {
  const { person, preview } = cabinetPerson(staff, url);
  const acc = investorAccount(person, now);
  // Просмотр владельцем и админом — ровно то, что видит инвестор: месяцы с начала расчётов, без текстов расходов
  // (в них бывают имя и телефон клиента), допов, топлива и такси. Всё остальное — в «Финансах»
  const first = acc.since;
  // Расчёты ещё впереди: денег до этого дня у инвестора нет — только машины и дата начала
  const upcoming = isUpcoming(person, now);
  const month = acc.current;
  const period = upcoming ? { from: `${month}-01`, to: lastDay(month), month, days: daysCount(`${month}-01`, lastDay(month)), open: true } : periodOf(url, acc.start, now);
  const rows = upcoming ? [] : await periodRows(person, period.from, period.to, { calendars: await vehicleCalendars(now), now, full: false });
  let portal = null;
  try { portal = await getPortalSnapshot(); } catch { /* без статусов */ }
  const carNow = new Map((portal?.cars || []).map((c) => [plateKey(c.plate), c]));
  const fleet = vehiclesOf(person.id).filter((v) => !isSold(v.plate)).map((v) => {
    const c = carNow.get(plateKey(v.plate));
    return { plate: v.plate, model: nameOf(v), type: v.type, status: c?.status || 'free', freeFrom: c?.freeFrom || null, until: c?.until || null, freeWeek: c?.freeWeek ?? true, nextBooking: c?.nextBooking || null };
  });
  const months = acc.months.filter((m) => m.status !== 'compare')
    .map((m) => monthOut(m)).reverse();
  // Его Google-таблица (investorBook.js сам берёт расчёт отсюда — поэтому подключаем здесь)
  const { investorSheetInfo } = await import('./investorBook.js');
  const { closingsOf } = await import('./investorClosings.js');
  return {
    preview, upcoming, sheet: upcoming ? null : investorSheetInfo(person.id).link,
    investor: { id: person.id, name: person.name, percent: person.investorPercent, negative: person.investorNegative, since: acc.since, start: acc.start, checked: acc.checked },
    period, first, current: acc.current,
    fleet, rows, totals: totalsOf(rows),
    money: { debt: acc.debt, advance: acc.advance, paid: acc.paid, opening: acc.opening, balance: acc.balance, expected: acc.expected, openAmount: acc.openAmount },
    months, history: months.filter((m) => m.status !== 'open').map((m) => ({ month: m.month, amount: m.amount })),
    payouts: q.payouts.all(person.id).map((p) => payoutView(p, false)), closings: upcoming ? [] : closingsOf(person.id)
  };
}

/** Список инвесторов — владельцу и админу (выбор в карточке техники, просмотр кабинетов) */
export const investorList = () => investors().map((p) => ({ id: p.id, name: p.name, percent: p.investorPercent, negative: p.investorNegative }));

/** Строка над списком «Парка», когда выбрали инвестора: аренда за месяц, ожидается, долг, с какого дня считаем */
export function investorBrief(id, now = Date.now()) {
  const person = staffById(Number(id));
  if (!person || person.investorPercent === null) return null;
  const acc = investorAccount(person, now);
  const upcoming = isUpcoming(person, now);
  const shown = acc.months.find((m) => m.month === acc.current);
  return {
    id: person.id, name: person.name, percent: person.investorPercent, start: acc.start, checked: acc.checked, upcoming, month: acc.current,
    rent: round(shown?.rent), expected: acc.expected, debt: acc.debt, debtFrom: acc.debtFrom, advance: acc.advance
  };
}

export function investorBriefRoute(staff, req, res, url) {
  need(staff);
  const brief = investorBrief(url.searchParams.get('id'));
  if (!brief) throw new HttpError(404, 'unknown_investor');
  sendJson(res, 200, brief);
}

/* --------------------------------------------- Блок «📈 Инвесторы» в «Финансах» */

export async function investorsSummary(staff, req, res, url, now = Date.now()) {
  need(staff);
  const people = activeInvestors();
  const accounts = people.map((p) => ({ p, acc: investorAccount(p, now) }));
  const early = reportStart();
  // Есть сверенный расчёт — раньше его первого дня показывать нечего (месяц «для сравнения» перед ним не нужен)
  const first = early ? early.slice(0, 7) : accounts.map((x) => x.acc.compare || x.acc.since).sort()[0] || today(now).slice(0, 7);
  const period = periodOf(url, early || `${first}-01`, now);
  const calendars = await vehicleCalendars(now);
  const lang = langOf(url);
  const list = [];
  const { closingsOf } = await import('./investorClosings.js');
  for (const { p, acc } of accounts) {
    const rows = await periodRows(p, period.from, period.to, { calendars, now, lang });
    list.push({
      id: p.id, name: p.name, percent: p.investorPercent, since: acc.since, start: acc.start, checked: acc.checked, upcoming: isUpcoming(p, now), rows, totals: totalsOf(rows),
      debt: acc.debt, debtFrom: acc.debtFrom, advance: acc.advance, minus: acc.minus, opening: acc.opening, openingLeft: acc.openingLeft, paid: acc.paid, expected: acc.expected, openAmount: acc.openAmount, balance: acc.balance,
      months: acc.months.map((m) => monthOut(m)).reverse(),
      payouts: q.payouts.all(p.id).map((x) => payoutView(x, true)), closings: closingsOf(p.id, { full: true, now })
    });
  }
  // Google-таблица «Инвесторы»: ссылка и когда обновляли (investorBook.js сам берёт расчёт отсюда — поэтому подключаем здесь)
  const { investorSheetInfo, investorSheets } = await import('./investorBook.js');
  sendJson(res, 200, {
    period, first, current: today(now).slice(0, 7), reportFrom: early, sheet: investorSheetInfo(), sheets: investorSheets(), investors: list,
    totals: {
      amount: round(sum(list, (x) => x.totals.amount)), expected: round(sum(list, (x) => x.expected)), openAmount: round(sum(list, (x) => x.openAmount)),
      debt: round(sum(list, (x) => (x.debtFrom ? 0 : x.debt))), pastDebt: round(sum(list, (x) => (x.debtFrom ? x.debt : 0))), advance: round(sum(list, (x) => x.advance)), owes: investorsDebt(now).owes
    }
  });
}

/**
 * Расчёты с инвесторами для баланса компании. debt — мы должны им: закрытые месяцы, ещё не выплачено; open — текущий месяц,
 * ещё не долг. before — остаток нашего долга на первый день расчётов. owes — инвестор должен нам: минус прошлых месяцев за
 * вычетом того, что он уже заработал в текущем
 */
export function investorsDebt(now = Date.now()) {
  const list = activeInvestors().map((p) => {
    const acc = investorAccount(p, now);
    const from = (acc.debtFrom || acc.start).slice(0, 7);
    const months = acc.months.filter((m) => m.status === 'debt' && m.month >= from).map((m) => ({ month: m.month, left: m.left }));
    const owes = acc.debtFrom || acc.advance <= 0 ? 0 : Math.max(0, round(-(acc.debt + acc.expected)));
    const before = acc.debtFrom ? 0 : acc.openingLeft;
    return { id: p.id, name: p.name, debt: round(sum(months, (m) => m.left) + before), open: from <= acc.current ? acc.expected : 0, months, ...(before ? { before, start: acc.start } : {}), owes };
  }).filter((x) => x.debt || x.open);
  return { total: round(sum(list, (x) => x.debt)), owes: round(sum(list, (x) => x.owes)), list };
}

/* ------------------------------------------------- «📊 Отчёт по машине» */

// Для книги Excel и Google-таблицы (investorBook.js)
export const reportPeople = () => activeInvestors();
export { termsOf, carPart, accountDay, closedDay, debtStartOf, periodOf, monthsBetween, need as needBoss, nameOf, exitsOf };

const EXPENSE_PAYERS = ['us', 'investor', 'logistic'];

/** Отчёт по машине за период: доходы, все статьи расходов, доля инвестора, наша прибыль, загрузка, аренды */
export async function vehicleReport(plate, from, to, now = Date.now(), lang = 'ru') {
  const key = canonKey(plate);
  const v = listVehicles().find((x) => canonKey(x.plate) === key);
  // Машину выкупили у инвестора: за время до выкупа отчёт — с его долей и расходами, после — наша целиком
  const exit = v?.investorId ? null : exitsOfPlate(plate).find((x) => from <= x.costs_to) || null;
  const person = v?.investorId ? staffById(v.investorId) : exit ? staffById(exit.staff_id) : null;
  const hasInvestor = Boolean(person && person.investorPercent !== null);
  // Инвестора завели заранее — до начала расчётов машина наша: ни доли, ни его расходов
  const start = hasInvestor && oursBefore(person, now) ? startDayOf(person, now) : '';
  const theirs = (day) => hasInvestor && day >= start && !(day > exit?.costs_to);
  const isInvestor = hasInvestor && to >= start;
  const { income, costs } = vehicleEvents(plate);
  const inside = (x) => x.day >= from && x.day <= to;
  const inc = income.filter(inside);
  const out = costs.filter(inside);
  const rent = sum(inc.filter((x) => x.type === 'rent'), (x) => x.thb);
  const extras = sum(inc.filter((x) => x.type === 'extras'), (x) => x.thb);
  const damage = sum(inc.filter((x) => x.type === 'damage'), (x) => x.thb);

  // Доля инвестора — по условиям каждого месяца; для месяцев до начала расчётов — по нынешним
  let share = 0;
  let zeroed = 0;
  let percent = null;
  if (isInvestor) {
    const since = from > start ? from : start;
    for (const month of monthsBetween(since, to)) {
      const term = termsOf(person, month).find((t) => canonKey(t.plate) === key);
      if (!term) continue;
      percent = term.percent;
      const p = carPart(term, since > `${month}-01` ? since : `${month}-01`, to < lastDay(month) ? to : lastDay(month));
      share += p.share;
      zeroed += p.amount - p.net;
    }
  }
  // Кто на самом деле платит: у нашей машины всё — мы; ремонт, оплаченный клиентом, — не за счёт инвестора.
  // «Выплата владельцу машины» инвестору — это его доля, второй раз не вычитаем
  const payer = (x) => (x.payer === 'investor' ? (theirs(x.day) ? 'investor' : x.cat === 'loan' ? 'capital' : 'us') : x.payer === 'owner' ? (theirs(x.day) ? 'capital' : 'us') : x.payer);
  const byCat = new Map();
  for (const x of out) {
    const who = payer(x);
    const k = `${who}:${x.cat}`;
    const c = byCat.get(k) || byCat.set(k, { cat: x.cat, label: CATEGORY_LABEL[x.cat] || (x.cat === 'clean' ? 'Химчистка' : x.cat), payer: who, thb: 0, covered: 0, items: [] }).get(k);
    c.thb += x.thb;
    c.covered += x.covered;
    c.items.push({ day: x.day, thb: x.thb, covered: x.covered, text: x.text, ...(x.monthly ? { monthly: true } : {}) });
  }
  if (exit && exit.day >= from && exit.day <= to) byCat.set('capital:buyout', { cat: 'buyout', label: 'Выкуп у инвестора', payer: 'capital', thb: exit.thb, covered: 0, items: [{ day: exit.day, thb: exit.thb, covered: 0, text: '' }] });
  const cats = [...byCat.values()].sort((a, b) => b.thb - a.thb);
  const of = (who) => cats.filter((c) => c.payer === who);
  const logistic = sum(of('logistic'), (c) => c.thb);
  const invCosts = sum(of('investor'), (c) => c.thb - c.covered);
  // Ремонт инвестора, закрытый деньгами клиента, прошёл через нас
  const coveredByClient = isInvestor ? sum(of('investor'), (c) => c.covered) : 0;
  const ours = sum(of('us'), (c) => c.thb);
  const investorNet = isInvestor ? share - invCosts + zeroed : 0;
  const profit = rent - share - zeroed + (extras - logistic) + damage - coveredByClient - ours;

  const extraCats = new Map();
  for (const x of inc.filter((y) => y.type === 'extras')) extraCats.set(x.cat, (extraCats.get(x.cat) || 0) + x.thb);
  const spans = await (await vehicleCalendars(now))({ id: v?.id || null, plate: v?.plate || plate });
  // Доходы — по арендам: к ближайшей аренде машины, остальное — по дню
  const groups = new Map();
  for (const x of inc) {
    const r = rentalOf(x, spans);
    const k = r.from ? `r:${r.from}` : `d:${x.day}`;
    const g = groups.get(k) || groups.set(k, { from: r.from || x.day, to: r.to, rental: Boolean(r.from), rent: 0, total: 0, items: [] }).get(k);
    if (!g.to && r.to) g.to = r.to;
    g.total += x.thb;
    if (x.type === 'rent') g.rent += x.thb;
    g.items.push({ day: x.day, type: x.type, label: x.type === 'rent' ? (x.kind === 'prepaid' ? 'prepaid' : x.kind === 'refund' ? 'refund' : x.kind === 'swap' ? 'swap' : 'rent') : payCategoryName(x.cat, lang) || x.cat, thb: x.thb, text: x.text || '' });
  }
  return {
    plate: v?.plate || plate, model: v ? nameOf(v) : '', type: v?.type || null,
    period: { from, to, days: daysCount(from, to), open: to >= today(now) },
    investor: isInvestor ? { id: person.id, name: person.name, percent, share: round(share), costs: round(invCosts), net: round(investorNet), since: sinceOf(person, now), covered: round(coveredByClient) } : null,
    ...(exit ? { bought: { day: exit.day, thb: exit.thb, rentTo: exit.rent_to, costsTo: exit.costs_to } } : {}),
    // До начала расчётов — машина ещё наша: кто инвестор и с какого дня
    investorFrom: hasInvestor && start > from ? { name: person.name, percent: v.investorPercent ?? person.investorPercent, start } : null,
    // Календарь: полосы аренд, броней и ремонтов, дни аренды
    ...calendarOf(spans, from, to, now, true),
    rent: round(rent), extras: round(extras), damage: round(damage),
    extraParts: [...extraCats].map(([cat, thb]) => ({ cat, label: payCategoryName(cat, lang) || cat, thb: round(thb) })).sort((a, b) => b.thb - a.thb),
    logistic: round(logistic), extrasNet: round(extras - logistic), ours: round(ours), profit: round(profit),
    income: [...groups.values()].sort((a, b) => b.from.localeCompare(a.from)),
    costs: cats.filter((c) => EXPENSE_PAYERS.includes(c.payer)), costsTotal: round(sum(cats.filter((c) => EXPENSE_PAYERS.includes(c.payer)), (c) => c.thb)),
    // Покупка и взносы, кредит, выплаты инвестору — видно, но в прибыль машины не входят
    capital: of('capital'),
    firstDay: [...income, ...costs].map((x) => x.day).sort()[0] || null
  };
}

export async function vehicleReportRoute(staff, req, res, url) {
  need(staff);
  const p = url.searchParams;
  const plate = clean(p.get('plate'), 40);
  if (!plate) throw new HttpError(400, 'bad_request');
  const now = Date.now();
  const period = periodOf(url, '2020-01-01', now);
  sendJson(res, 200, await vehicleReport(plate, period.from, period.to, now, langOf(url)));
}

/* --------------------------------------------------------------- Выплаты */

export const sameSum = (a, b) => Math.abs(a - b) <= Math.max(1, b * 0.01);
const daysApart = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / DAY_MS;

/** Уже записанная выплата на ту же сумму рядом по дате; auto: true — найденная в записях, false — внесённая кнопкой */
export function samePayout(staffId, amount, day, auto) {
  return q.payouts.all(staffId).filter((p) => Boolean(p.src) === auto && sameSum(p.amount, amount) && daysApart(p.paid_on, day) <= SAME_DAYS)
    .sort((a, b) => daysApart(a.paid_on, day) - daysApart(b.paid_on, day))[0] || null;
}

export const payoutsOf = (staffId) => q.payouts.all(Number(staffId) || 0);
export const payoutBySrc = (src) => q.bySrc.get({ src }) || null;
/** Все записи, в которых есть эта выплата: расход портала, таблица бухгалтера, касса Автопроката, сообщение */
export const sourcesOf = (p) => [...new Set([p.src, ...q.links.all(p.id).map((x) => x.src)].filter(Boolean))];
/** Та же выплата нашлась ещё в одном месте — только связать: в прибыли её не вычтут второй раз */
export const linkSource = (id, src) => { q.addLink.run(src, id, new Date().toISOString()); };
function dropPayout(id) { q.dropLinks.run(id); q.deletePayout.run(id); }
export const payoutById = (id) => q.payout.get(Number(id) || 0) || null;

/**
 * Выплата из записей бухгалтера (investorPayouts.js): такая уже внесена кнопкой — только связать.
 * { id, linked } — linked: выплата была, появилась лишь связь с записью
 */
export function recordFoundPayout({ staffId, amount, day, note, src, by }) {
  const known = payoutBySrc(src);
  if (known) return { id: known.id, linked: false, old: true };
  const manual = samePayout(staffId, amount, day, false);
  if (manual) { q.linkPayout.run(src, manual.id); return { id: manual.id, linked: true }; }
  const info = q.addPayout.run(staffId, round(amount), day, null, clean(note, 300) || null, by?.email || null, by?.name || null, new Date().toISOString(), src, 1);
  return { id: Number(info.lastInsertRowid), linked: false };
}

/** Отменить найденную выплату: связь — снять, запись — убрать. Вернёт записи, которые больше не выплата, или null */
export function undoFoundPayout({ id, linked }) {
  const row = payoutById(id);
  if (!row) return null;
  const sources = linked ? [row.src] : sourcesOf(row);
  if (linked) q.linkPayout.run(null, row.id); else dropPayout(row.id);
  return sources.filter(Boolean);
}

/** Записи, по которой нашли выплату, больше нет (расход удалили, таблицу исправили) — убрать и выплату */
export function withdrawFoundPayout(id) {
  const row = payoutById(id);
  if (!row?.found) return false;
  dropPayout(row.id);
  return true;
}

/** Записи расходов, которые оказались выплатами инвесторам: в прибыли второй раз не вычитаем (доля уже вычтена) */
export const payoutSources = () => new Set(q.sources.all().map((p) => p.src));

export async function investorPayout(staff, req, res) {
  need(staff);
  const body = await readJson(req);
  const person = staffById(body.staffId);
  if (!person || person.investorPercent === null) throw new HttpError(404, 'unknown_investor');
  const amount = round(String(body.amount ?? '').replace(/[\s,]/g, ''));
  if (!(amount > 0) || amount > 100000000) throw new HttpError(400, 'bad_amount');
  const date = isIso(body.date) ? body.date : today();
  // День уже в закрытой сверке: её остаток не меняется, и такая выплата нигде бы не посчиталась
  const closed = closedDay(person, Date.now());
  if (closed && date < closed) throw new HttpError(400, 'day_closed');
  // Эту выплату уже нашли в записях бухгалтера — второй раз не считаем, пока не подтвердят
  const same = body.force ? null : samePayout(person.id, amount, date, true);
  if (same) { sendJson(res, 200, { ok: false, same: { date: same.paid_on, amount: same.amount } }); return; }
  q.addPayout.run(person.id, amount, date, clean(body.method, 60) || null, clean(body.note, 300) || null, staff.email, staff.name || staff.email, new Date().toISOString(), null, 0);
  console.log(`Investor payout ${amount} THB to #${person.id} by ${staff.email}`);
  sendJson(res, 200, { ok: true });
}

export async function investorPayoutDelete(staff, req, res) {
  need(staff);
  const { id } = await readJson(req);
  const row = payoutById(id);
  if (!row) throw new HttpError(404, 'unknown_payout');
  const closed = closedDay(staffById(row.staff_id) || {}, Date.now());
  if (closed && row.paid_on < closed) throw new HttpError(400, 'day_closed');
  const sources = sourcesOf(row);
  dropPayout(row.id);
  // Нашли сами, а её убрали — эти записи больше не предлагаем
  for (const src of sources) db.setSetting(`inv_pay_no:${src}`, '1');
  console.log(`Investor payout #${row.id} (${row.amount} THB) deleted by ${staff.email}`);
  sendJson(res, 200, { ok: true });
}
