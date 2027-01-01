/**
 * ============================================================================
 * «🏦 Счета»: Алексей USDT, рубли, баты и счёт компании (решение владельца 25.12)
 * ============================================================================
 * Клиенты платят переводом — Алексею или на счёт компании, мимо кассы бухгалтера. Здесь видно, сколько пришло,
 * куда ушло и сколько должно быть на каждом счёте.
 *
 *   ПРИХОД  — сам, из отчётов группы и записей бухгалтера (moneyWays.js): сумма в валюте счёта, машина. На какой счёт — из строки
 *             отчёта, ответа автора в группе (accountAsk.js) или отметки владельца (accountMarks.js);
 *   РАСХОД  — фразой боту в Telegram, фразой или кнопкой в портале: в кассу, на компанию, себе, обмен;
 *             счёт компании — ещё и сам: расходы и возвраты залога «переводом», «Cash from Jet mobility account» бухгалтера;
 *   ОСТАТОК — последний названный остаток плюс движения после него. Первый названный — начальный. У счёта компании
 *             остаток ещё и в Daily Report бухгалтера («Jet account»): когда она его меняет — это тоже сверка.
 *   СВЕРКА  — по понедельникам в 11:00 бот спрашивает владельца в Telegram; разница = назвали − посчитано.
 *
 * Передача в кассу и обмен — не выручка и не расход. «Взял себе» — строка «Владелец» денежного потока. Расход на
 * компанию — обычный расход портала (expenses.account), в прибыль входит, а в сверке с бухгалтером его нет: касса не её.
 *
 * Доступ: владелец и админ — всё; бухгалтер — только приходы, без остатков и без правки.
 * ============================================================================
 */

import * as db from './db.js';
import { HttpError, readJson, sendJson } from './http.js';
import { DAY_MS, digits } from './util.js';
import { can } from './roles.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { allStaff } from './access.js';
import { amountsIn } from './journal/parse.js';
import { currentRates, moneyByDay, categoryOfText } from './finance.js';
import { ratesOn } from './fxDays.js';
import { EXPENSE_CATEGORIES } from './expenseCategories.js';
import { addExpense, dropExpenseById } from './operations.js';
import { listVehicles, vehicleByPlate } from './fleetStore.js';
import { ACCOUNTS, accountBy, alexeyKey, setMark, marksStamp } from './accountMarks.js';
import { accountOf } from './moneyWays.js';
import { readPhrase, readBalances } from './accountPhrase.js';
import { sendMessage, inlineKeyboard, answerCallback, telegramEnabled, tg } from './telegram/api.js';
import { candidates } from './dailyReports.js';

const dayIso = (ms) => new Date(ms + 7 * 3600000).toISOString().slice(0, 10);
const dayStart = (day) => Date.parse(`${day}T00:00:00+07:00`);
const iso = (ms) => new Date(ms).toISOString();
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const round = (n) => Math.round(Number(n) || 0);
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && Number.isFinite(dayStart(v));
const parse = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };
const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

const MAX_AGE_DAYS = 90;   // задним числом — не дальше
const TYPES = new Set(['to_cash', 'personal', 'exchange']);

let Q = null;
const q = () => Q || (Q = {
  moves: db.raw.prepare('SELECT * FROM account_moves WHERE deleted_at IS NULL ORDER BY at'),
  addMove: db.raw.prepare(`INSERT INTO account_moves (at, day, type, account, amount, to_account, to_amount, thb, note, src, by_email, by_name, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  delMove: db.raw.prepare('UPDATE account_moves SET deleted_at = ?, deleted_by = ? WHERE id = ? AND deleted_at IS NULL'),
  checks: db.raw.prepare('SELECT * FROM account_checks WHERE deleted_at IS NULL ORDER BY at, id'),
  addCheck: db.raw.prepare('INSERT INTO account_checks (account, at, day, amount, src, by_email, by_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
  delCheck: db.raw.prepare('UPDATE account_checks SET deleted_at = ?, deleted_by = ? WHERE id = ? AND deleted_at IS NULL'),
  expenses: db.raw.prepare(`SELECT id, date, amount, currency, thb, category, plate, vendor, note, method, by_email, by_name, created_at, account FROM expenses
    WHERE deleted_at IS NULL AND method != 'cash' AND date >= ? AND date <= ?`),
  expense: db.raw.prepare('SELECT * FROM expenses WHERE id = ? AND deleted_at IS NULL'),
  setExpense: db.raw.prepare("UPDATE expenses SET account = ? WHERE id = ? AND method != 'cash'"),
  daily: db.raw.prepare('SELECT day, data, by_name FROM fin_daily ORDER BY day'),
  stamp: db.raw.prepare(`SELECT (SELECT COUNT(*) FROM account_moves WHERE deleted_at IS NULL) m, (SELECT COUNT(*) FROM account_checks WHERE deleted_at IS NULL) c,
    (SELECT MAX(id) FROM cash_moves) cm, (SELECT COUNT(*) FROM cash_moves WHERE deleted_at IS NULL) cn, (SELECT COUNT(*) FROM expenses WHERE deleted_at IS NULL) e`)
});

/* ------------------------------------------------------------ Движения */

const toCur = (thb, cur, rates) => (cur === 'THB' ? thb : thb / (Number(rates[cur]) || 1));
const toThb = (amount, cur, rates) => (cur === 'THB' ? amount : amount * (Number(rates[cur]) || 0));

/** Приходы-переводы операции: одна строка отчёта — один перевод, хотя деньги делятся на аренду и залог */
function incomesOf(op, rates) {
  const byLine = new Map();
  const partly = (op.ways || []).some((w) => w.moveId || w.way === 'early');
  for (const w of op.ways || []) {
    if (w.way !== 'transfer') continue;
    const k = w.moveId ? `pm${w.moveId}` : `${w.src}|${w.line ?? ''}`;
    const x = byLine.get(k) || byLine.set(k, { ...w, thb: 0, parts: {} }).get(k);
    x.thb += w.thb;
    x.parts[w.key] = (x.parts[w.key] || 0) + round(w.thb);
  }
  return [...byLine.values()].map((x) => {
    const key = x.account === 'company' ? 'company' : x.account === 'alexey' ? alexeyKey(x.currency) : null;
    const cur = key ? accountBy(key).cur : x.paid || x.currency || 'THB';
    // Часть строки уже посчитали раньше (предоплата, запись бухгалтера) — и в валюте берём только остаток
    const less = Boolean(x.lineThb) && x.thb < x.lineThb * 0.85;
    const share = partly && less ? x.thb / x.lineThb : 1;
    const amount = x.amount && x.paid === cur ? x.amount * share : x.amount && op.portal && x.currency === cur ? x.amount : toCur(x.thb, cur, rates);
    // Подтвердила бухгалтер другим днём — деньги того дня
    const at = x.moveId && x.day !== dayIso(Date.parse(op.at)) ? dayStart(x.day) + 12 * 3600000 : Date.parse(op.at);
    return {
      id: x.src, kind: 'in', account: key, other: x.account === 'other', who: x.who || null, marked: x.marked || null, auto: Boolean(x.auto),
      cur, amount: round2(amount), thb: round(less && !partly ? x.lineThb : x.thb), at, day: dayIso(at), plates: (x.plates || []).map(digits).filter(Boolean),
      note: x.note || null, what: op.kind, parts: x.parts, opId: String(op.id), portal: Boolean(op.portal), author: op.author || null
    };
  });
}

const REFUND = /deposit|return|refund|залог|возврат/i;
const MOVED = /transfer|перевод|\bbank\b|\bcard\b|wallet|usdt|\brub\b/i;
/** Ушло со счетов сама: возврат залога переводом и «Cash from Jet mobility account» бухгалтера */
function outsOf(op, rates, manualCash) {
  const at = Date.parse(op.at);
  const base = { at, day: dayIso(at), plates: (op.plates || []).map(digits).filter(Boolean), what: op.kind, opId: String(op.id), portal: Boolean(op.portal), author: op.author || null };
  const text = String(op.text || '');
  if (op.nature === 'own') {
    const alexey = /alex|алекс/i.test(text);
    if (!alexey && !/acc|bank|บัญชี|сч[её]т/i.test(text)) return [];
    const account = alexey ? 'alexey_thb' : 'company';
    // Владелец сказал об этом сам — второй раз не списываем
    if (manualCash.some((m) => (m.account === 'company') === !alexey && Math.abs(m.at - at) <= 3 * DAY_MS && Math.abs(m.thb - op.moneyIn) <= Math.max(200, op.moneyIn * 0.05))) return [];
    return [{ ...base, id: `own:${op.id}`, kind: 'to_cash', account, cur: 'THB', amount: -round2(op.moneyIn), thb: op.moneyIn, note: clip(text, 120) }];
  }
  if (!(op.out > 0)) return [];
  if (op.portal) return op.transfer ? [{ ...base, id: `out:${op.id}`, kind: 'refund', account: 'company', cur: 'THB', amount: -round2(op.out), thb: op.out }] : [];
  const out = [];
  for (const line of text.split('\n')) {
    if (!REFUND.test(line) || !MOVED.test(line) || /\bcash\b|налич/i.test(line)) continue;
    const a = amountsIn(line)[0];
    if (!a) continue;
    const to = accountOf(line, a.currency, []);
    const account = to.account === 'company' ? 'company' : to.account === 'alexey' || ['RUB', 'USDT'].includes(a.currency) ? alexeyKey(to.currency) : null;
    if (!account || out.length) continue;
    const { cur } = accountBy(account);
    out.push({ ...base, id: `out:${op.id}`, kind: 'refund', account, cur, amount: -round2(a.currency === cur ? a.amount : toCur(toThb(a.amount, a.currency, rates), cur, rates)), thb: round(op.out) });
  }
  return out;
}

/** Счёт расхода портала «переводом» или картой: выбранный, иначе владелец — свой, остальные — счёт компании */
function expenseAccount(e, owners) {
  if (e.account) return accountBy(e.account) ? e.account : null;
  return owners.has(String(e.by_email || '').toLowerCase()) ? alexeyKey(e.currency) : 'company';
}

const moveView = (m, rates) => {
  const a = accountBy(m.account);
  const base = { id: `m${m.id}`, kind: m.type, at: Date.parse(m.at), day: m.day, plates: [], note: m.note, by: m.by_name, src: m.src, manual: true };
  const out = [{ ...base, account: m.account, cur: a.cur, amount: -m.amount, thb: round(m.thb), to: m.to_account || (m.type === 'to_cash' ? 'cash' : null), toAmount: m.to_amount }];
  if (m.type === 'exchange' && accountBy(m.to_account)) {
    const t = accountBy(m.to_account);
    out.push({ ...base, account: m.to_account, cur: t.cur, amount: m.to_amount, thb: round(toThb(m.to_amount, t.cur, rates)), from: m.account, second: true });
  }
  return out;
};

let cache = { key: '', at: 0, data: null };
/**
 * Все движения счетов за дни [from, to], по времени. account = null — перевод, получатель которого неизвестен (или «другой»).
 */
export function accountRows(from, to, now = Date.now()) {
  const s = q().stamp.get();
  const key = [from, to, marksStamp, s.m, s.c, s.cm, s.cn, s.e].join('|');
  if (cache.key === key && Math.abs(now - cache.at) < 60000) return cache.data;
  const { rates } = currentRates();
  const rows = [];
  const manual = q().moves.all();
  const manualCash = manual.filter((m) => m.type === 'to_cash').map((m) => ({ account: m.account, at: Date.parse(m.at), thb: m.to_amount || m.thb }));
  for (const d of moneyByDay({ from, to }, now, { ways: true })) for (const op of d.ops) { const r = ratesOn(op.at, rates); rows.push(...incomesOf(op, r), ...outsOf(op, r, manualCash)); }
  for (const m of manual) if (m.day >= from && m.day <= to) rows.push(...moveView(m, ratesOn(m.day, rates)));
  const owners = new Set(allStaff().filter((x) => x.roleId === 'owner' && x.email).map((x) => x.email.toLowerCase()));
  for (const e of q().expenses.all(from, to)) {
    const account = expenseAccount(e, owners);
    if (!account) continue;
    const { cur } = accountBy(account);
    // Записали в тот же день — время записи: так понятно, до сверки или после
    const at = dayIso(Date.parse(e.created_at)) === e.date ? Date.parse(e.created_at) : dayStart(e.date) + 12 * 3600000;
    rows.push({ id: `e${e.id}`, kind: 'expense', account, cur, amount: -round2(e.currency === cur ? e.amount : toCur(e.thb, cur, ratesOn(e.date, rates))), thb: e.thb, at, day: e.date,
      plates: e.plate ? [digits(e.plate)] : [], category: e.category, note: [e.vendor, e.note].filter(Boolean).join(' — '), by: e.by_name, manual: Boolean(e.account), method: e.method });
  }
  rows.sort((x, y) => x.at - y.at);
  cache = { key, at: now, data: rows };
  return rows;
}

/* ------------------------------------------------------------ Остатки и сверка */

/** Остатки, которые назвали: люди и строка «Jet account» в отчётах бухгалтера (только когда она её меняла) */
function allChecks() {
  const out = q().checks.all().map((c) => ({ id: `c${c.id}`, account: c.account, at: Date.parse(c.at), day: c.day, amount: c.amount, by: c.by_name, src: c.src }));
  let last = null;
  for (const r of q().daily.all()) {
    const v = parse(r.data).account;
    if (v === null || v === undefined || v === '' || !Number.isFinite(Number(v))) continue;
    if (last !== null && Math.abs(Number(v) - last) < 0.01) continue;
    last = Number(v);
    if (!last && !out.length) continue;
    out.push({ id: `day:${r.day}`, account: 'company', at: dayStart(r.day) + DAY_MS - 1, day: r.day, amount: last, by: r.by_name, src: 'daily' });
  }
  return out.sort((x, y) => x.at - y.at);
}

/**
 * Состояние счетов на момент now: [{ key, cur, amount, thb, check, diff }]. amount = null — остаток ещё не называли.
 * check — последний названный остаток, diff — чем он отличался от посчитанного (null — это начальный).
 */
export function accountsState(now = Date.now()) {
  const { rates } = currentRates();
  const checks = allChecks().filter((c) => c.at <= now || dayIso(c.at) === dayIso(now));
  const from = Math.min(...ACCOUNTS.map((a) => { const own = checks.filter((c) => c.account === a.key); return (own[own.length - 2] || own[own.length - 1])?.at ?? now; }));
  const rows = checks.length ? accountRows(dayIso(Math.max(from, now - 400 * DAY_MS)), dayIso(now), now) : [];
  const sum = (key, a, b) => rows.reduce((s, r) => (r.account === key && r.at > a && r.at <= b ? s + r.amount : s), 0);
  return ACCOUNTS.map((a) => {
    const own = checks.filter((c) => c.account === a.key);
    const last = own[own.length - 1] || null;
    const prev = own[own.length - 2] || null;
    // Сверка бухгалтера — на конец дня: сегодняшняя не должна «съедать» движения до вечера
    const amount = last ? round2(last.amount + sum(a.key, last.at, now)) : null;
    const calc = last && prev ? round2(prev.amount + sum(a.key, prev.at, last.at)) : null;
    return { ...a, amount, thb: amount === null ? null : round(toThb(amount, a.cur, rates)), check: last, calc, diff: calc === null ? null : round2(last.amount - calc) };
  });
}

/** Для «💼 Баланса»: деньги на счетах, ฿. company = null — остаток не называли (тогда — строка из отчёта бухгалтера) */
export function accountsMoney(now = Date.now()) {
  const list = accountsState(now).map((a) => ({ key: a.key, cur: a.cur, amount: a.amount, thb: a.thb, day: a.check?.day || null }));
  const alexey = list.filter((a) => a.key !== 'company');
  return { list, company: list.find((a) => a.key === 'company').thb, alexey: alexey.reduce((s, a) => s + (a.thb || 0), 0), ready: alexey.some((a) => a.amount !== null) };
}

/** Расход со счёта Алексея — не через кассу бухгалтера: в сверке с её отчётом его нет */
export const offDesk = (e) => String(e?.account || '').startsWith('alexey');

/** Личное со счетов по дням: Map(день → ฿) — строка «Владелец» денежного потока */
export function personalByDay(from, to) {
  const out = new Map();
  for (const m of q().moves.all()) if (m.type === 'personal' && m.day >= from && m.day <= to) out.set(m.day, (out.get(m.day) || 0) + m.thb);
  return out;
}

/** С какого дня счета Алексея — деньги компании: первый названный остаток. Раньше его «внёс в кассу» — взнос владельца */
export function alexeySince() {
  const c = q().checks.all().find((x) => x.account !== 'company');
  return c ? c.day : null;
}

/* ------------------------------------------------------------ Записать */

const moment = (day, now) => {
  if (!day || day === dayIso(now)) return { at: iso(now), day: dayIso(now) };
  if (!isDay(day) || day > dayIso(now) || now - dayStart(day) > MAX_AGE_DAYS * DAY_MS) throw new HttpError(400, 'bad_date');
  return { at: iso(dayStart(day) + 12 * 3600000), day };
};
const sumOk = (v, code = 'bad_amount') => {
  const n = round2(v);
  if (!(n > 0) || n > 1e9) throw new HttpError(400, code);
  return n;
};

/** Записать движение: { type, account, amount, toAccount, toAmount, day, category, plate, note } → строка для ответа */
export async function addAccountMove(x, staff, { src = 'portal', now = Date.now() } = {}) {
  const a = accountBy(x.account);
  if (!a) throw new HttpError(400, 'bad_account');
  const amount = sumOk(x.amount);
  const { rates } = currentRates();
  const { at, day } = moment(x.day, now);
  const note = clip(x.note, 300) || null;
  if (x.type === 'expense') {
    const plate = digits(x.plate) || null;
    const vehicle = plate ? vehicleByPlate(plate) : null;
    if (plate && !vehicle) throw new HttpError(400, 'unknown_plate');
    const category = EXPENSE_CATEGORIES.includes(x.category) ? x.category : categoryOfText(note || '');
    // Личное — не расход компании; зарплата и авансы — с выбором сотрудника, это в «＋ Операция»
    if (['personal', 'salary', 'overtime'].includes(category) && x.category) throw new HttpError(400, 'bad_category');
    const e = await addExpense({ amount, currency: a.cur, category: ['personal', 'salary', 'overtime'].includes(category) ? 'other' : category, method: 'transfer', vehicleId: vehicle?.id || null, noCar: x.noCar, note, date: day, account: a.key, quiet: true }, staff);
    console.log(`Accounts: expense from ${a.key} by ${staff.email}`);
    return { id: `e${e.id}`, type: 'expense', account: a.key, cur: a.cur, amount, thb: e.thb, category: e.category, plate, day };
  }
  if (!TYPES.has(x.type)) throw new HttpError(400, 'bad_type');
  let toAccount = null;
  let toAmount = null;
  if (x.type === 'exchange') {
    const t = accountBy(x.toAccount);
    if (!t || t.key === a.key) throw new HttpError(400, 'bad_to_account');
    toAccount = t.key;
    toAmount = t.cur === a.cur && !x.toAmount ? amount : sumOk(x.toAmount, 'bad_to_amount');
  } else if (x.type === 'to_cash') {
    toAmount = x.toAmount ? sumOk(x.toAmount, 'bad_to_amount') : null;
  }
  const thb = round(x.type === 'to_cash' && toAmount ? toAmount : toThb(amount, a.cur, rates));
  const id = Number(q().addMove.run(at, day, x.type, a.key, amount, toAccount, toAmount, thb, note, src, staff.email, staff.name || staff.email, iso(now)).lastInsertRowid);
  console.log(`Accounts: ${x.type} from ${a.key}${toAccount ? ` to ${toAccount}` : ''} by ${staff.email}`);
  return { id: `m${id}`, type: x.type, account: a.key, cur: a.cur, amount, toAccount, toAmount, thb, day };
}

/** Названные остатки: Map(счёт → сумма). day — на конец какого дня (сегодня — на сейчас). Возвращает [{ key, amount, calc, diff }] */
export function addChecks(values, staff, { day = null, src = 'portal', now = Date.now() } = {}) {
  const today = dayIso(now);
  if (day && (!isDay(day) || day > today || now - dayStart(day) > MAX_AGE_DAYS * DAY_MS)) throw new HttpError(400, 'bad_date');
  const past = day && day < today;
  const at = past ? iso(dayStart(day) + DAY_MS - 1) : iso(now);
  const list = [...values].filter(([key, v]) => accountBy(key) && Number.isFinite(Number(v)) && Math.abs(Number(v)) <= 1e9);
  if (!list.length) throw new HttpError(400, 'bad_amount');
  for (const [key, v] of list) q().addCheck.run(key, at, past ? day : today, round2(v), src, staff.email || null, staff.name || staff.email || null, iso(now));
  console.log(`Accounts: balances of ${list.length} account(s) by ${staff.email || src}`);
  const state = new Map(accountsState(now).map((a) => [a.key, a]));
  return list.map(([key]) => { const s = state.get(key); return { key, cur: s.cur, amount: round2(new Map(list).get(key)), calc: s.calc, diff: s.diff }; });
}

/** Отменить свою запись: m12 — движение, e34 — расход со счёта, c5 — названный остаток */
export function undoAccount(id, staff) {
  const m = /^([mec])(\d+)$/.exec(String(id || ''));
  if (!m) throw new HttpError(400, 'bad_id');
  const n = Number(m[2]);
  const at = new Date().toISOString();
  if (m[1] === 'e') {
    if (!q().expense.get(n)?.account || !dropExpenseById(n, staff)) throw new HttpError(404, 'not_found');
  } else if (!(m[1] === 'm' ? q().delMove : q().delCheck).run(at, staff.email || null, n).changes) throw new HttpError(404, 'not_found');
  console.log(`Accounts: ${id} undone by ${staff.email}`);
}

/* ------------------------------------------------------------ Слова для Telegram */

const num = (n) => new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(n).replace(/\u00a0/g, ' ');
const SIGN = { THB: '฿', RUB: '₽', USDT: 'USDT' };
export const money = (n, cur) => `${num(n)} ${SIGN[cur] || cur}`;
const nameOf = (key) => `«${accountBy(key).ru}»`;

export function moveText(r) {
  const what = r.type === 'to_cash' ? `в кассу ${money(r.amount, r.cur)}${r.toAmount && r.toAmount !== r.amount ? ` (касса получила ${money(r.toAmount, 'THB')})` : ''}`
    : r.type === 'personal' ? `себе ${money(r.amount, r.cur)}`
      : r.type === 'exchange' ? `${accountBy(r.toAccount).cur === r.cur && r.toAmount === r.amount ? `перевод ${money(r.amount, r.cur)}` : `обмен ${money(r.amount, r.cur)} → ${money(r.toAmount, accountBy(r.toAccount).cur)}`} на счёт ${nameOf(r.toAccount)}`
        : `на компанию ${money(r.amount, r.cur)}${r.plate ? `, #${r.plate}` : ''}`;
  return `✅ Записал: ${what}. Со счёта ${nameOf(r.account)}.`;
}
const leftText = (key, now) => { const a = accountsState(now).find((x) => x.key === key); return a.amount === null ? 'Остаток этого счёта ещё не называли.' : `Должно остаться: ${money(a.amount, a.cur)}.`; };
const HINTS = {
  no_sum: 'Не вижу суммы. Например: «передал в кассу 20 000».',
  no_second: 'Напишите обе суммы. Например: «обменял 1 000 usdt на 32 500 бат».',
  same_account: 'Не понял, на какой счёт. Например: «обменял 1 000 usdt на 32 500 бат» или «перевёл на счёт компании 30 000».'
};
export const checksText = (list) => ['✅ Записал остатки:', ...list.map((x) => `• ${accountBy(x.key).ru}: ${money(x.amount, x.cur)}${x.diff === null ? ' — начальный остаток'
  : Math.abs(x.diff) < 1 ? ' — сходится' : ` — по расчёту ${money(x.calc, x.cur)}, разница ${x.diff > 0 ? '+' : '−'}${money(Math.abs(x.diff), x.cur)}`}`),
...(list.some((x) => x.diff !== null && Math.abs(x.diff) >= 1) ? ['Если знаете, на что ушла разница, напишите одной фразой: «потратил на компанию …», «взял себе …», «передал в кассу …».'] : [])].join('\n');

export const ASK_TEXT = ['🏦 Сверка счетов. Сколько сейчас на каждом? Ответьте одним сообщением, например:',
  '«USDT 1200, рубли 35 000, баты 80 000, компания 56 000».', '',
  'Расход со счёта можно написать мне в любой день одной фразой: «передал в кассу 20 000», «потратил на компанию 3 000 бат запчасти #1234», «взял себе 500 usdt», «обменял 1 000 usdt на 32 500 бат».'].join('\n');
const PING_TEXT = '🔔 Напоминаю про сверку счетов: напишите, сколько сейчас на счетах USDT, в рублях, в батах и на счёте компании.';

/* ------------------------------------------------------------ Telegram: вопрос раз в неделю и фразы */

const ASK_KEY = 'accounts_ask';
const askState = () => parse(db.getSetting(ASK_KEY));
const saveAsk = (x) => db.setSetting(ASK_KEY, JSON.stringify(x));
const ASK_HOUR = 11;
const LAST_HOUR = 20;
const ANSWER_DAYS = 6;
const owners = () => candidates().filter((c) => c.role === 'owner');

/** Спросить владельца об остатках сейчас. { sent, error } */
export async function askBalances(now = Date.now(), { week = null, by = null } = {}) {
  const old = askState();
  if (!telegramEnabled) return { sent: 0, error: 'telegram_off' };
  const list = owners().filter((c) => c.telegramId);
  if (!list.length) { saveAsk({ ...old, ...(week ? { week } : {}), error: 'no_telegram', errorAt: iso(now) }); return { sent: 0, error: 'no_telegram' }; }
  const sent = [];
  let error = null;
  for (const c of list) {
    try { const m = await sendMessage(c.telegramId, ASK_TEXT); sent.push({ chat: String(c.telegramId), id: m?.message_id || null }); } catch (err) {
      error = /chat not found|blocked|deactivated|can't initiate/i.test(String(err.message)) ? 'chat_closed' : 'failed';
      console.error(`Accounts: weekly question not delivered: ${err.message}`);
    }
  }
  saveAsk({ ...(sent.length ? { at: iso(now), sent, by, answeredAt: null, pinged: false } : old), week: week || old.week || null, error, errorAt: error ? iso(now) : null });
  if (sent.length) console.log(`Accounts: asked ${sent.length} owner(s) for the balances${by ? ` (button, ${by})` : ''}`);
  return { sent: sent.length, error };
}

const hourOf = (now) => new Date(now + 7 * 3600000).getUTCHours();
/** Раз в неделю, в понедельник с 11:00; нет ответа — одно напоминание на следующий день */
export async function accountsTick(now = Date.now()) {
  const h = hourOf(now);
  if (h < ASK_HOUR || h >= LAST_HOUR) return null;
  const today = dayIso(now);
  const monday = new Date(now + 7 * 3600000).getUTCDay() === 1;
  const st = askState();
  if (monday && st.week !== today) {
    // Остатки назвали сегодня или вчера — в этот понедельник не спрашиваем
    if (accountsState(now).filter((a) => a.key !== 'company').every((a) => a.check && now - a.check.at < 36 * 3600000)) { saveAsk({ ...st, week: today }); return null; }
    return askBalances(now, { week: today });
  }
  if (st.at && !st.answeredAt && !st.pinged && st.sent?.length && today > dayIso(Date.parse(st.at)) && now - Date.parse(st.at) < 3 * DAY_MS) {
    saveAsk({ ...st, pinged: true });
    for (const s of st.sent) await sendMessage(s.chat, PING_TEXT).catch((err) => console.error('Accounts: reminder not delivered:', err.message));
    return { ping: true };
  }
  return null;
}

const plateSet = () => new Set(listVehicles().map((v) => digits(v.plate)).filter(Boolean));
const undoButton = (ids) => ({ reply_markup: inlineKeyboard([[{ text: '↩ Отменить', callback_data: `acc:${ids.join(',')}` }]]) });

/** Личное сообщение владельца или админа боту: расход одной фразой или остатки. true — сообщение разобрано здесь */
export async function accountsTelegram(msg, now = Date.now()) {
  const text = String(msg.text || '').trim();
  if (!text || text.startsWith('/') || !/\d|касс|себе|обмен|компани/i.test(text)) return false;
  const id = String(msg.from?.id || '');
  const who = id ? candidates().find((c) => c.telegramId === id) : null;
  if (!who) return false;
  const staff = { email: who.email || `tg:${id}`, name: who.name };
  const chat = msg.chat.id;
  const st = askState();
  const mine = (st.sent || []).find((s) => s.chat === String(chat));
  const reply = Boolean(mine && msg.reply_to_message && msg.reply_to_message.message_id === mine.id);
  const p = readPhrase(text, { plates: plateSet() });
  if (p && !p.hint) {
    try {
      const r = await addAccountMove(p, staff, { src: 'telegram', now });
      await sendMessage(chat, `${moveText(r)} ${leftText(r.account, now + 1)}`, undoButton([r.id])).catch(() => null);
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      await sendMessage(chat, err.code === 'unknown_plate' ? 'Такого номера нет в парке — проверьте, пожалуйста.'
        : err.code === 'car_required' ? 'Налог или страховка — за какую машину? Пришлите фразу ещё раз с номером: «оплатил с тайского счёта 2 300 бат налог #3954». Если техника личная, так и напишите: «налог за личный байк».' : 'Не получилось записать: проверьте сумму.').catch(() => null);
    }
    return true;
  }
  const waiting = mine && !st.answeredAt && now - Date.parse(st.at) < ANSWER_DAYS * DAY_MS;
  if (waiting || reply || /^(?:остат|баланс|на счет|на счёт)/i.test(text)) {
    const got = readBalances(text);
    // Без вопроса и без ответа на него — только если назвали хотя бы один счёт словами
    if (got.size) {
      const list = addChecks(got, staff, { src: 'telegram', now });
      if (mine) saveAsk({ ...st, answeredAt: iso(now) });
      const ids = q().checks.all().slice(-list.length).map((c) => `c${c.id}`);
      await sendMessage(chat, checksText(list), undoButton(ids)).catch(() => null);
      return true;
    }
  }
  // «Я оплатил» без суммы — не обязательно про счета компании
  if (p?.hint && (p.type !== 'expense' || /компани|company/i.test(text))) { await sendMessage(chat, HINTS[p.hint]).catch(() => null); return true; }
  return false;
}

/** Кнопка «↩ Отменить» под записью */
export async function accountsCallback(query, value) {
  const who = candidates().find((c) => c.telegramId === String(query.from?.id || ''));
  if (!who) return answerCallback(query);
  let done = 0;
  for (const id of String(value).split(',')) {
    try { undoAccount(id, { email: who.email || `tg:${who.telegramId}` }); done += 1; } catch (err) { if (!(err instanceof HttpError)) throw err; }
  }
  await answerCallback(query, done ? 'Отменено' : 'Уже отменено');
  if (query.message) await tg('editMessageText', { chat_id: query.message.chat.id, message_id: query.message.message_id, text: `↩ Отменено. ${String(query.message.text || '').replace(/^✅\s*/, '')}`.slice(0, 4000) }).catch(() => null);
  return undefined;
}

export function startAccounts() {
  const tick = () => accountsTick().catch((err) => console.error('Accounts tick failed:', err.message));
  setTimeout(tick, 90000).unref?.();
  setInterval(tick, 5 * 60000).unref?.();
}

/* ------------------------------------------------------------ Портал */

const rowView = (r) => ({ id: r.id, kind: r.kind, account: r.account, cur: r.cur, amount: r.amount, thb: r.thb, day: r.day, at: iso(r.at), plates: r.plates, what: r.what || null,
  parts: r.parts || null, who: r.who || null, marked: r.marked || null, auto: Boolean(r.auto), other: Boolean(r.other), portal: Boolean(r.portal), author: r.author || null,
  note: r.note || null, by: r.by || null, category: r.category || null, to: r.to || null, toAmount: r.toAmount || null, from: r.from || null, manual: Boolean(r.manual) });

/** Экран «🏦 Счета» за [from, to]. Бухгалтеру — только приходы */
export function accountsView(staff, { from, to } = {}, now = Date.now()) {
  const boss = isOwnerOrAdmin(staff);
  const today = dayIso(now);
  if (!isDay(to) || to > today) to = today;
  if (!isDay(from) || from > to || dayStart(to) - dayStart(from) > 100 * DAY_MS) from = `${to.slice(0, 7)}-01`;
  const rows = accountRows(from, to, now);
  const total = (key, f) => rows.filter((r) => r.account === key && f(r)).reduce((s, r) => ({ amount: round2(s.amount + Math.abs(r.amount)), thb: s.thb + r.thb, n: s.n + 1 }), { amount: 0, thb: 0, n: 0 });
  const income = rows.filter((r) => r.kind === 'in').map(rowView).reverse();
  const base = { boss, from, to, today, income: income.filter((r) => r.account), unknown: income.filter((r) => !r.account && !r.other), other: income.filter((r) => r.other) };
  const names = ACCOUNTS.map((a) => ({ key: a.key, cur: a.cur, side: a.side, in: total(a.key, (r) => r.kind === 'in') }));
  if (!boss) return { ...base, accounts: names };
  const state = new Map(accountsState(now).map((a) => [a.key, a]));
  const st = askState();
  const people = owners();
  return {
    ...base,
    accounts: names.map((a) => {
      const s = state.get(a.key);
      return { ...a, out: total(a.key, (r) => r.amount < 0), balance: s.amount, thb: s.thb, diff: s.diff, calc: s.calc, check: s.check ? { ...s.check, at: iso(s.check.at) } : null };
    }),
    // Обмен — две строки (ушло и пришло): на экране одна, «500 USDT → 16 900 ฿»
    moves: rows.filter((r) => r.kind !== 'in' && r.account && !r.second).map(rowView).reverse(),
    ask: { at: st.at || null, answeredAt: st.answeredAt || null, error: st.error || null, telegram: telegramEnabled && people.some((c) => c.telegramId) },
    categories: EXPENSE_CATEGORIES.filter((k) => !['personal', 'salary', 'overtime', 'owners'].includes(k))
  };
}

function needBoss(staff) { if (!isOwnerOrAdmin(staff)) throw new HttpError(403, 'owner_or_admin_only'); }

/** GET /api/staff/finance/accounts?from=&to= */
export async function accountsGet(staff, req, res, url) {
  if (!can(staff, 'finance.view') && !isOwnerOrAdmin(staff)) throw new HttpError(403, 'no_section_access');
  sendJson(res, 200, accountsView(staff, { from: url.searchParams.get('from'), to: url.searchParams.get('to') }));
}

/** POST /api/staff/finance/accounts { do: move | phrase | check | mark | undo | ask, … } — владелец и админ */
export async function accountsPost(staff, req, res) {
  needBoss(staff);
  const b = await readJson(req, 16 * 1024);
  let out = {};
  if (b.do === 'move') out = { move: await addAccountMove(b, staff) };
  else if (b.do === 'phrase') {
    const p = readPhrase(b.text, { plates: plateSet() });
    if (!p) throw new HttpError(400, 'phrase_unknown');
    if (p.hint) throw new HttpError(400, `phrase_${p.hint}`);
    out = { move: await addAccountMove(p, staff) };
  } else if (b.do === 'check') {
    const values = new Map(Object.entries(b.values || {}).filter(([, v]) => v !== '' && v !== null && v !== undefined).map(([k, v]) => [k, Number(v)]));
    out = { checks: addChecks(values, staff, { day: b.day || null }) };
  } else if (b.do === 'mark') {
    const key = String(b.key || '').slice(0, 120);
    if (!key || (b.account && b.account !== 'other' && !accountBy(b.account))) throw new HttpError(400, 'bad_account');
    const e = /^e(\d+)$/.exec(key);
    if (e) { if (!accountBy(b.account) || !q().setExpense.run(b.account, Number(e[1])).changes) throw new HttpError(404, 'not_found'); cache = { key: '', at: 0, data: null }; }
    else setMark(key, b.account || null, { currency: clip(b.currency, 5) || null, by: staff.name || staff.email, how: 'portal' });
    console.log(`Accounts: transfer ${key} → ${b.account || 'as in the report'} by ${staff.email}`);
  } else if (b.do === 'undo') undoAccount(b.id, staff);
  else if (b.do === 'ask') out = { ask: await askBalances(Date.now(), { by: staff.email }) };
  else throw new HttpError(400, 'bad_type');
  sendJson(res, 200, { ok: true, ...out, view: accountsView(staff, { from: b.from, to: b.to }) });
}
