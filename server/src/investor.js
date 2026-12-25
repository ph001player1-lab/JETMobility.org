/**
 * ============================================================================
 * Инвесторы: доля от аренды, расходы, долги по месяцам, выплаты, кабинет
 * ============================================================================
 * Инвестор — сотрудник портала, у которого в «Доступах» указана доля, % от аренды
 * его машин. Чьи машины — поле «Инвестор» в карточке техники («Парк»); там же можно
 * задать особую долю для одной машины.
 *
 * Условия (решение владельца 24.12):
 *   - доля = % от АРЕНДЫ машины минус расходы инвестора: ремонт, запчасти, мойка,
 *     страховка, техосмотр, годовой налог. Допы целиком наши и инвестору не видны;
 *     топливо, доставка и такси в кабинете не показываются (vehicleMoney.js);
 *   - деньги клиента за повреждение закрывают ремонт — с инвестора его не берём;
 *   - текущий месяц — «ожидается», закрытые с месяца начала (investor_since) — задолженность;
 *     месяц перед началом — только для сравнения, в долг не входит;
 *   - расходы больше доли — минус переходит на следующий месяц (условие 'carry');
 *     для инвестора или машины можно выбрать «обнулять» ('zero');
 *   - при закрытии месяца запоминаем условия (процент, правило, список машин) — смена условий
 *     прошлые месяцы не меняет; суммы считаем по записям, поэтому правка отчёта доходит и сюда;
 *   - инвестор видит аренды и расходы своих машин — без клиентов и без допов;
 *   - писем и уведомлений инвесторам НЕТ — тестовый режим, решение владельца;
 *   - выплаты: кнопка «Записать выплату» (владелец, админ) и сами — Аналитик находит их в
 *     записях бухгалтера (investorPayouts.js); одна и та же выплата считается один раз.
 *
 *   GET  /api/staff/investor?from=&to=&month=&staff=  — кабинет (staff — просмотр владельцем/админом)
 *   GET  /api/staff/finance/investors?from=&to=       — блок «📈 Инвесторы» (владелец, админ)
 *   GET  /api/staff/fleet/money?plate=&from=&to=      — «📊 Отчёт по машине» (владелец, админ)
 *   POST /api/staff/investor/payout          { staffId, amount, date, method, note, force }
 *   POST /api/staff/investor/payout/delete   { id }
 * ============================================================================
 */

import * as db from './db.js';
import { HttpError, sendJson, readJson } from './http.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { investors, staffById } from './access.js';
import { listVehicles } from './fleetStore.js';
import { getPortalSnapshot, plateKey } from './fleet.js';
import { isSold } from './sold.js';
import { canonKey } from './plateAlias.js';
import { CATEGORY_LABEL, expenseNotes } from './finance.js';
import { portalExpensesBetween } from './operations.js';
import { payCategoryName } from './payCategories.js';
import { cashbookMeta } from './cashbook.js';
import { vehicleEvents, rentalsMap, rentedDays, rentalOf, dayOf, startOf } from './vehicleMoney.js';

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
  bySrc: db.raw.prepare('SELECT * FROM investor_payouts WHERE src = :src OR id = (SELECT payout_id FROM investor_payout_links WHERE src = :src)'),
  sources: db.raw.prepare('SELECT src FROM investor_payouts WHERE src IS NOT NULL UNION SELECT src FROM investor_payout_links WHERE payout_id IN (SELECT id FROM investor_payouts)'),
  links: db.raw.prepare('SELECT src FROM investor_payout_links WHERE payout_id = ? ORDER BY at'),
  // found: 1 — выплату нашёл и записал Аналитик, 0 — внесли кнопкой
  addPayout: db.raw.prepare(`INSERT INTO investor_payouts (staff_id, amount, paid_on, method, note, by_email, by_name, created_at, src, found)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  linkPayout: db.raw.prepare('UPDATE investor_payouts SET src = ? WHERE id = ?'),
  addLink: db.raw.prepare('INSERT OR REPLACE INTO investor_payout_links (src, payout_id, at) VALUES (?, ?, ?)'),
  dropLinks: db.raw.prepare('DELETE FROM investor_payout_links WHERE payout_id = ?'),
  deletePayout: db.raw.prepare('DELETE FROM investor_payouts WHERE id = ?')
};

const round = (n) => Math.round(Number(n) || 0);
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
const vehiclesOf = (staffId) => listVehicles().filter((v) => v.investorId === Number(staffId));
/** Инвесторы, у которых есть (или были в закрытых месяцах) машины: доля без машин — не инвестор */
const activeInvestors = () => investors().filter((p) => vehiclesOf(p.id).length || q.terms.all(p.id).length);

/* -------------------------------------------------------- Условия по месяцам */

const sinceOf = (person, now) => (isMonth(person.investorSince) ? person.investorSince : today(now).slice(0, 7));

/** Условия месяца: закрытый — как запомнили при закрытии, остальные — как сейчас. [{ vehicleId, plate, model, type, percent, rule, ruleFrom }] */
function termsOf(person, month) {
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

/** Машина за дни [from, to] внутри одного месяца: аренда, доля, расходы инвестора, итог */
function carPart(term, from, to) {
  const { income, costs } = vehicleEvents(term.plate);
  const inside = (x) => x.day >= from && x.day <= to;
  const rents = income.filter((x) => x.type === 'rent' && inside(x));
  const mine = costs.filter((x) => x.payer === 'investor' && inside(x));
  const rent = sum(rents, (x) => x.thb);
  const share = round((rent * term.percent) / 100);
  const spent = sum(mine, (x) => x.thb - x.covered);
  const net = share - spent;
  return { rent, share, costs: spent, net, amount: net < 0 && term.rule === 'zero' ? 0 : net, rents, mine };
}

/** Машины инвестора за период (по месяцам — со своими условиями): строки для кабинета и «Финансов» */
function periodRows(person, from, to, rentals = null, now = Date.now(), full = true) {
  const rows = new Map();
  for (const month of monthsBetween(from, to)) {
    const a = from > `${month}-01` ? from : `${month}-01`;
    const b = to < lastDay(month) ? to : lastDay(month);
    for (const term of termsOf(person, month)) {
      const p = carPart(term, a, b);
      const key = canonKey(term.plate);
      const row = rows.get(key) || rows.set(key, { ...term, percents: new Set(), rent: 0, share: 0, costs: 0, net: 0, amount: 0, rentItems: [], costItems: [] }).get(key);
      Object.assign(row, { percent: term.percent, rule: term.rule, ruleFrom: term.ruleFrom });
      row.percents.add(term.percent);
      for (const k of ['rent', 'share', 'costs', 'net', 'amount']) row[k] += p[k];
      const known = rentals?.get(key) || [];
      row.rentItems.push(...p.rents.map((x) => ({ day: x.day, sum: x.thb, kind: x.kind, ...rentalOf(x, known) })));
      row.costItems.push(...p.mine.map((x) => ({ day: x.day, cat: x.cat, label: CATEGORY_LABEL[x.cat] || x.cat, sum: x.thb, covered: x.covered, ...(full ? { text: x.text } : {}) })));
    }
  }
  const days = daysCount(from, to);
  return [...rows.values()].map(({ percents, ...r }) => {
    const known = rentals?.get(canonKey(r.plate)) || [];
    const busy = rentals ? rentedDays(known, from, to, today(now)) : 0;
    return {
      ...r, percents: [...percents], revenue: r.rent, days, rentedDays: busy, utilization: Math.round((busy / days) * 100),
      // Аренды периода по датам — видно и ту, деньги за которую пришли раньше
      rentals: known.filter((x) => x.from <= to && (x.to || (x.active ? today(now) : x.from)) >= from && !x.ws).map((x) => ({ from: x.from, to: x.to || null, active: Boolean(x.active) })).slice(0, 40)
    };
  });
}

const monthNet = (person, month) => {
  const parts = termsOf(person, month).map((t) => carPart(t, `${month}-01`, lastDay(month)));
  return { rent: sum(parts, (p) => p.rent), share: sum(parts, (p) => p.share), costs: sum(parts, (p) => p.costs), amount: sum(parts, (p) => p.amount) };
};

/**
 * Счёт инвестора: месяцы с начала (since), выплаты гасят их по порядку, минус месяца уменьшает следующие.
 * { since, compare, current, months: [{ month, rent, share, costs, amount, left, status }], debt, advance, expected, paid, balance }
 * status: compare (до начала — для сравнения) | debt | paid | minus | open (месяц идёт)
 */
export function investorAccount(person, now = Date.now()) {
  const current = today(now).slice(0, 7);
  const since = sinceOf(person, now);
  const payouts = q.payouts.all(person.id);
  // Выплаты до начала расчётов в долг не идут
  const paid = sum(payouts.filter((p) => p.paid_on >= `${since}-01`), (p) => p.amount);
  let credit = paid;
  // Сколько из «в зачёт» — минус прошлых месяцев, а не деньги, выплаченные вперёд
  let minus = 0;
  const months = [];
  for (let m = since; m <= current; m = shiftMonth(m, 1)) {
    const x = monthNet(person, m);
    if (m === current) { months.push({ month: m, ...x, left: 0, status: 'open' }); break; }
    let left = 0;
    if (x.amount < 0) { credit -= x.amount; minus -= x.amount; }
    else { const part = Math.min(credit, x.amount); credit -= part; minus = Math.max(0, minus - part); left = x.amount - part; }
    months.push({ month: m, ...x, left: round(left), status: x.amount < 0 ? 'minus' : left >= 1 ? 'debt' : 'paid' });
  }
  const debt = round(sum(months, (m) => m.left));
  const open = months.find((m) => m.status === 'open');
  const compare = shiftMonth(since, -1);
  return {
    since, compare, current, months: [{ month: compare, ...monthNet(person, compare), left: 0, status: 'compare' }, ...months],
    // Осталось после закрытых месяцев: переплата или минус — уменьшит текущий месяц
    debt, advance: round(credit), minus: round(minus), paid: round(paid),
    expected: open ? round(open.amount - credit) : 0, openAmount: open ? round(open.amount) : 0,
    balance: round(debt - credit)
  };
}

/**
 * Доля инвесторов по дням — вычитается из прибыли компании: % аренды минус их расходы (в «Расходах»
 * компании они уже посчитаны). Считаем с месяца начала расчётов. Map(день → ฿)
 */
export function investorShareByDay(from, to, now = Date.now()) {
  const out = new Map();
  try {
    for (const person of activeInvestors()) {
      const start = `${sinceOf(person, now)}-01`;
      const a = from > start ? from : start;
      if (a > to) continue;
      for (const month of monthsBetween(a, to)) {
        for (const t of termsOf(person, month)) {
          const whole = carPart(t, `${month}-01`, lastDay(month));
          // Минус машины обнуляется по условию — тогда и мы его себе не возвращаем
          if (whole.net < 0 && t.rule === 'zero') continue;
          for (const x of whole.rents) if (x.day >= a && x.day <= to) out.set(x.day, (out.get(x.day) || 0) + (x.thb * t.percent) / 100);
          for (const x of whole.mine) if (x.day >= a && x.day <= to) out.set(x.day, (out.get(x.day) || 0) - (x.thb - x.covered));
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

/** Номера машин инвесторов (ключи) — в баланс компании их стоимость не входит */
export function investorPlateKeys() {
  const ids = new Set(investors().map((p) => p.id));
  return new Set(listVehicles().filter((v) => ids.has(v.investorId)).map((v) => canonKey(v.plate)));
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
        const p = carPart(t, `${month}-01`, lastDay(month));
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
  const month = from.slice(8) === '01' && to === lastDay(from.slice(0, 7)) ? from.slice(0, 7) : null;
  return { from, to, month, days: daysCount(from, to), open: to >= today(now) };
}

const totalsOf = (rows) => Object.fromEntries(['rent', 'share', 'costs', 'net', 'amount'].map((k) => [k, round(sum(rows, (r) => r[k]))]));
const payoutView = (p, full) => ({
  id: p.id, amount: p.amount, date: p.paid_on, method: p.method || '',
  // Кто записал и по какой записи нашли — только владельцу и админу
  ...(full ? { note: p.note || '', by: p.by_name || p.by_email || '', auto: Boolean(p.found) } : { note: p.found ? '' : p.note || '' })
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
  // Инвестор видит свои месяцы с начала расчётов, владелец и админ — ещё и месяц для сравнения
  const first = preview ? acc.compare : acc.since;
  const period = periodOf(url, `${first}-01`, now);
  const rentals = await rentalsMap(now);
  // Текст расхода бывает с именем и телефоном клиента — инвестору его не отдаём
  const rows = periodRows(person, period.from, period.to, rentals, now, preview);
  let portal = null;
  try { portal = await getPortalSnapshot(); } catch { /* без статусов */ }
  const carNow = new Map((portal?.cars || []).map((c) => [plateKey(c.plate), c]));
  const fleet = vehiclesOf(person.id).filter((v) => !isSold(v.plate)).map((v) => {
    const c = carNow.get(plateKey(v.plate));
    return { plate: v.plate, model: nameOf(v), type: v.type, status: c?.status || 'free', freeFrom: c?.freeFrom || null, until: c?.until || null, freeWeek: c?.freeWeek ?? true, nextBooking: c?.nextBooking || null };
  });
  const months = acc.months.filter((m) => preview || m.status !== 'compare')
    .map((m) => ({ month: m.month, amount: round(m.amount), left: m.left, status: m.status })).reverse();
  return {
    preview, canPay: preview && canManage(staff),
    investor: { id: person.id, name: person.name, percent: person.investorPercent, negative: person.investorNegative, since: acc.since },
    period, first, current: acc.current, compare: Boolean(period.to < `${acc.since}-01`), mixed: period.from < `${acc.since}-01` && period.to >= `${acc.since}-01`,
    fleet, rows, totals: totalsOf(rows),
    money: { debt: acc.debt, advance: acc.advance, paid: acc.paid, balance: acc.balance, expected: acc.expected, openAmount: acc.openAmount },
    months, history: months.filter((m) => m.status !== 'open' && m.status !== 'compare').map((m) => ({ month: m.month, amount: m.amount })),
    payouts: q.payouts.all(person.id).map((p) => payoutView(p, preview))
  };
}

/** Список инвесторов — владельцу и админу (выбор в карточке техники, просмотр кабинетов) */
export const investorList = () => investors().map((p) => ({ id: p.id, name: p.name, percent: p.investorPercent, negative: p.investorNegative }));

/* --------------------------------------------- Блок «📈 Инвесторы» в «Финансах» */

export async function investorsSummary(staff, req, res, url) {
  need(staff);
  const now = Date.now();
  const people = activeInvestors();
  const accounts = people.map((p) => ({ p, acc: investorAccount(p, now) }));
  const first = accounts.map((x) => x.acc.compare).sort()[0] || today(now).slice(0, 7);
  const period = periodOf(url, `${first}-01`, now);
  const rentals = await rentalsMap(now);
  const list = accounts.map(({ p, acc }) => {
    const rows = periodRows(p, period.from, period.to, rentals, now);
    return {
      id: p.id, name: p.name, percent: p.investorPercent, since: acc.since, rows, totals: totalsOf(rows),
      debt: acc.debt, advance: acc.advance, minus: acc.minus, expected: acc.expected, openAmount: acc.openAmount, balance: acc.balance,
      months: acc.months.map((m) => ({ month: m.month, amount: round(m.amount), left: m.left, status: m.status })).reverse(),
      payouts: q.payouts.all(p.id).slice(0, 20).map((x) => payoutView(x, true))
    };
  });
  sendJson(res, 200, {
    period, first, current: today(now).slice(0, 7), investors: list,
    totals: {
      amount: round(sum(list, (x) => x.totals.amount)), expected: round(sum(list, (x) => x.expected)), openAmount: round(sum(list, (x) => x.openAmount)),
      debt: round(sum(list, (x) => x.debt)), advance: round(sum(list, (x) => x.advance))
    }
  });
}

/** Долг перед инвесторами для баланса компании: закрытые месяцы, ещё не выплачено; open — текущий месяц, ещё не долг */
export function investorsDebt(now = Date.now()) {
  const list = activeInvestors().map((p) => {
    const acc = investorAccount(p, now);
    return { id: p.id, name: p.name, debt: acc.debt, open: acc.expected, months: acc.months.filter((m) => m.status === 'debt').map((m) => ({ month: m.month, left: m.left })) };
  }).filter((x) => x.debt || x.open);
  return { total: round(sum(list, (x) => x.debt)), list };
}

/* ------------------------------------------------- «📊 Отчёт по машине» */

const EXPENSE_PAYERS = ['us', 'investor', 'logistic'];

/** Отчёт по машине за период: доходы, все статьи расходов, доля инвестора, наша прибыль, загрузка, аренды */
export async function vehicleReport(plate, from, to, now = Date.now(), lang = 'ru') {
  const key = canonKey(plate);
  const v = listVehicles().find((x) => canonKey(x.plate) === key);
  const person = v?.investorId ? staffById(v.investorId) : null;
  const isInvestor = Boolean(person && person.investorPercent !== null);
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
    for (const month of monthsBetween(from, to)) {
      const term = termsOf(person, month).find((t) => canonKey(t.plate) === key);
      if (!term) continue;
      percent = term.percent;
      const p = carPart(term, from > `${month}-01` ? from : `${month}-01`, to < lastDay(month) ? to : lastDay(month));
      share += p.share;
      zeroed += p.amount - p.net;
    }
  }
  // Кто на самом деле платит: у нашей машины всё — мы; ремонт, оплаченный клиентом, — не за счёт инвестора.
  // «Выплата владельцу машины» инвестору — это его доля, второй раз не вычитаем
  const payer = (x) => (x.payer === 'investor' ? (isInvestor ? 'investor' : 'us') : x.payer === 'owner' ? (isInvestor ? 'capital' : 'us') : x.payer);
  const byCat = new Map();
  for (const x of out) {
    const who = payer(x);
    const k = `${who}:${x.cat}`;
    const c = byCat.get(k) || byCat.set(k, { cat: x.cat, label: CATEGORY_LABEL[x.cat] || x.cat, payer: who, thb: 0, covered: 0, items: [] }).get(k);
    c.thb += x.thb;
    c.covered += x.covered;
    c.items.push({ day: x.day, thb: x.thb, covered: x.covered, text: x.text });
  }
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
  const known = (await rentalsMap(now)).get(key) || [];
  // Доходы — по арендам: к ближайшей аренде машины, остальное — по дню
  const groups = new Map();
  for (const x of inc) {
    const r = rentalOf(x, known);
    const k = r.from ? `r:${r.from}` : `d:${x.day}`;
    const g = groups.get(k) || groups.set(k, { from: r.from || x.day, to: r.to, rental: Boolean(r.from), rent: 0, total: 0, items: [] }).get(k);
    if (!g.to && r.to) g.to = r.to;
    g.total += x.thb;
    if (x.type === 'rent') g.rent += x.thb;
    g.items.push({ day: x.day, type: x.type, label: x.type === 'rent' ? (x.kind === 'prepaid' ? 'prepaid' : x.kind === 'refund' ? 'refund' : 'rent') : payCategoryName(x.cat, lang) || x.cat, thb: x.thb, text: x.text || '' });
  }
  const days = daysCount(from, to);
  const busy = rentedDays(known, from, to, today(now));
  const nowRent = known.find((x) => x.active);
  return {
    plate: v?.plate || plate, model: v ? nameOf(v) : '', type: v?.type || null,
    period: { from, to, days, open: to >= today(now) },
    investor: isInvestor ? { id: person.id, name: person.name, percent, share: round(share), costs: round(invCosts), net: round(investorNet), since: sinceOf(person, now), covered: round(coveredByClient) } : null,
    rentedDays: busy, utilization: Math.round((busy / days) * 100), rentNow: nowRent ? { from: nowRent.from, to: nowRent.to || null } : null,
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
  sendJson(res, 200, await vehicleReport(plate, period.from, period.to, now, ['ru', 'en', 'th'].includes(p.get('lang')) ? p.get('lang') : 'ru'));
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
  const sources = sourcesOf(row);
  dropPayout(row.id);
  // Нашли сами, а её убрали — эти записи больше не предлагаем
  for (const src of sources) db.setSetting(`inv_pay_no:${src}`, '1');
  console.log(`Investor payout #${row.id} (${row.amount} THB) deleted by ${staff.email}`);
  sendJson(res, 200, { ok: true });
}
