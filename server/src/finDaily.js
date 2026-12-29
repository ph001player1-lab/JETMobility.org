/**
 * ============================================================================
 * Daily Report бухгалтера в портале (решения владельца — docs/PLANS.md, финансы)
 * ============================================================================
 * Отчёт кассы за день — как в её Excel: Vault (касса на начало), три колонки
 * Income / Returned / Expenses из блоков (машина или статья — заголовок, ниже
 * строки с суммами), внизу суммы, Total, валюта в сейфе и счёт компании.
 * Заголовки — по-английски, как у неё в файле, на любом языке портала.
 *
 * В сумму кассы идут только наличные баты (как колонка THB у неё). Валюта и
 * переводы — строкой с суммой и валютой, в баты кассы не входят. Строка без
 * суммы — пояснение («(Advance)», «Total 17,430 THB»).
 *   Total = Vault + Income − Returned − Expenses
 *
 * Сохранённый отчёт:
 *   — идёт в «Закрытие дня» и сверку как отчёт бухгалтера дня (в той же форме,
 *     что разбор фото ИИ; главнее фото за тот же день);
 *   — пишется в её Google-таблицу: вкладка «Daily Report 01.12.2026» на день,
 *     та же раскладка A–I, суммы формулами (портал → Google, в одну сторону);
 *   — подсказки из портала (отчёты группы, «＋ Операция», расходы) — добавить
 *     одной кнопкой.
 * Её собственные операции «＋» (расходы, приход, возврат залога) встают в отчёт
 * сами — строками с меткой 🔗 (ref): правка или отмена операции меняет строку,
 * пока день и месяц не закрыты; что она убрала из отчёта (skip) — не возвращается.
 * Её прошлые отчёты (.xlsx, лист на день) загружаются в портал и в Google.
 * При закрытии дня бот пишет итог дня в группу бухгалтера (за неё).
 *
 *   fin_daily  day → data (JSON), кто и когда, imported, статус записи в Google
 * ============================================================================
 */

import * as db from './db.js';
import { twinText } from './plateTwins.js';
import { canCheck, isDayKey } from './finChecks.js';
import { getClose } from './finClose.js';
import { putPortalReport, hasGroupReport, reportOfDay } from './finbot.js';
import { currentRates, moneyOf, withPaidEarlier, moneyRowsBetween, cashNotesAt } from './finance.js';
import { listVehicles } from './fleetStore.js';
import { postMoneyEvent } from './wabot.js';
import { sheetsCall, robotEmail, SheetsError } from './google/sheets.js';
import { readSheets } from './xlsx.js';
import { todayIso } from './dates.js';
import { digits } from './util.js';
import { reportItem } from './incomeNature.js';
import { roleOf } from './roles.js';
import { payCategoryName } from './payCategories.js';

export const CURRENCIES = ['THB', 'USD', 'EUR', 'RUB', 'USDT', 'CNY', 'GBP', 'AUD'];
const COLS = ['income', 'returned', 'expenses'];
const MAX_GROUPS = 80;
const MAX_LINES = 40;
const MAX_SUM = 1e9;
const DAY_MS = 86400000;
// Статьи расходов, как она их пишет (подсказки и список в поле)
export const EXPENSE_TITLES = ['Fuel', 'Taxi', 'Carwash', 'Workshop', 'Fix office', 'Salary', 'Overtime', 'Insurance', 'Tax', 'Ads', 'IT', 'Partnership', 'Refund', 'Vehicle buy', 'Alex personal', 'Other'];
const CATEGORY_TITLE = {
  fuel: 'Fuel', delivery: 'Taxi', wash: 'Carwash', repair: 'Workshop', office: 'Fix office', salary: 'Salary', overtime: 'Overtime',
  insurance: 'Insurance', tax: 'Tax', ads: 'Ads', it: 'IT', owners: 'Partnership', refunds: 'Refund', vehicles: 'Vehicle buy', personal: 'Alex personal', other: 'Other'
};

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const dayStart = (d) => Date.parse(`${d}T00:00:00+07:00`);
const addDays = (d, n) => new Date(dayStart(d) + n * DAY_MS + 7 * 3600000).toISOString().slice(0, 10);
const cleanText = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const fmt = (n) => (Math.round(n * 100) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 });
const dmy = (day) => `${day.slice(8, 10)}.${day.slice(5, 7)}.${day.slice(0, 4)}`;

export class DailyError extends Error {
  constructor(code, extra = {}) { super(code); this.code = code; Object.assign(this, extra); }
}

let Q = null;
const q = () => Q || (Q = {
  one: db.raw.prepare('SELECT * FROM fin_daily WHERE day = ?'),
  before: db.raw.prepare('SELECT * FROM fin_daily WHERE day < ? ORDER BY day DESC LIMIT 1'),
  put: db.raw.prepare(`INSERT INTO fin_daily (day, data, by_email, by_name, at, created_at, imported, sheet_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(day) DO UPDATE SET data = excluded.data, by_email = excluded.by_email, by_name = excluded.by_name, at = excluded.at,
      imported = excluded.imported, sheet_status = excluded.sheet_status, sheet_error = NULL`),
  sheet: db.raw.prepare('UPDATE fin_daily SET sheet_status = ?, sheet_at = ?, sheet_error = ? WHERE day = ?'),
  wa: db.raw.prepare('UPDATE fin_daily SET wa_status = ?, wa_at = ?, wa_by = ? WHERE day = ?'),
  toWrite: db.raw.prepare("SELECT day FROM fin_daily WHERE sheet_status IN ('pending', 'error') ORDER BY day"),
  dayExpenses: db.raw.prepare('SELECT * FROM expenses WHERE deleted_at IS NULL AND date = ? ORDER BY id'),
  dayMoves: db.raw.prepare('SELECT * FROM cash_moves WHERE deleted_at IS NULL AND at >= ? AND at < ? ORDER BY at, id'),
  // Бухгалтер — роль «Финансист» (и та, кого уже отключили: её прошлые операции остаются её)
  finance: db.raw.prepare("SELECT lower(email) AS email FROM access_staff WHERE role_id = 'finance' AND email IS NOT NULL AND email != ''"),
  notOk: db.raw.prepare("UPDATE fin_daily SET sheet_status = 'pending', sheet_error = NULL WHERE sheet_status IS NULL OR sheet_status != 'ok'")
});

/* ------------------------------------------------------------- Модель */

function amountOf(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[\s,]/g, ''));
  if (!Number.isFinite(n) || n < 0 || n > MAX_SUM) throw new DailyError('bad_amount');
  return round2(n);
}

// Строка из её операции: «x12» — расход #12, «m34» — деньги портала #34
const REF_RE = /^[xm]\d{1,9}$/;
const MAX_SKIP = 500;

function cleanLine(l) {
  const line = {
    text: cleanText(l?.text, 200),
    amount: amountOf(l?.amount),
    currency: CURRENCIES.includes(l?.currency) ? l.currency : 'THB',
    method: l?.method === 'transfer' ? 'transfer' : 'cash'
  };
  if (REF_RE.test(String(l?.ref || ''))) line.ref = l.ref;
  return line;
}

/** Отчёт от экрана или импорта → чистый: { vault, income, returned, expenses: [{ title, lines }], safe: { USD: … }, account } */
export function cleanReport(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const out = { vault: amountOf(r.vault) ?? 0 };
  for (const col of COLS) {
    const groups = Array.isArray(r[col]) ? r[col] : [];
    if (groups.length > MAX_GROUPS) throw new DailyError('too_many');
    out[col] = groups.map((g) => {
      const lines = Array.isArray(g?.lines) ? g.lines : [];
      if (lines.length > MAX_LINES) throw new DailyError('too_many');
      return { title: cleanText(g?.title, 120), lines: lines.map(cleanLine).filter((l) => l.text || l.amount !== null) };
    }).filter((g) => g.title || g.lines.length);
  }
  out.safe = {};
  for (const [c, v] of Object.entries(r.safe && typeof r.safe === 'object' ? r.safe : {})) {
    if (!CURRENCIES.includes(c) || c === 'THB') continue;
    const n = amountOf(v);
    if (n) out.safe[c] = n;
  }
  out.account = amountOf(r.account);
  // Её операции встают сами (auto); убранные ею строки операций (skip) — не возвращаются
  if (r.auto === true) out.auto = true;
  const skip = Array.isArray(r.skip) ? [...new Set(r.skip.map(String).filter((x) => REF_RE.test(x)))].slice(-MAX_SKIP) : [];
  if (skip.length) out.skip = skip;
  return out;
}

const isCashThb = (l) => l.amount !== null && l.currency === 'THB' && l.method === 'cash';
const linesOf = (rep, col) => rep[col].flatMap((g) => g.lines);

/** Итоги: баты кассы по колонкам, Total; валюта и переводы — отдельно по валютам */
export function totalsOf(rep) {
  const thb = (col) => round2(linesOf(rep, col).filter(isCashThb).reduce((s, l) => s + l.amount, 0));
  const other = (col) => {
    const cash = {};
    const transfer = {};
    for (const l of linesOf(rep, col)) {
      if (l.amount === null || isCashThb(l)) continue;
      const box = l.method === 'transfer' ? transfer : cash;
      box[l.currency] = round2((box[l.currency] || 0) + l.amount);
    }
    return { cash, transfer };
  };
  const income = thb('income');
  const returned = thb('returned');
  const expenses = thb('expenses');
  return {
    income, returned, expenses,
    incomeSum: round2(rep.vault + income),
    total: round2(rep.vault + income - returned - expenses),
    other: { income: other('income'), returned: other('returned'), expenses: other('expenses') }
  };
}

// Статья строки прихода по её тексту (или заголовку блока): для «Закрытия дня» и сверки
const ITEM_RULES = [
  ['handover', /cash from|внесл|сдал[аи]? касс/i],
  ['deposit', /deposit|залог/i],
  ['booking', /booking|бронь|предоплат/i],
  ['balance', /\bleft\b|to collect|balance|остат|доплат/i],
  ['extension', /extension|extend|продл/i],
  ['rent', /\brent|month|\bdays?\b|аренд|месяц/i],
  ['delivery', /deliver|достав/i],
  ['pickup', /pick ?up|забор/i],
  ['helmet', /helmet|шлем/i],
  ['child_seat', /child|car seat|baby|кресл/i],
  ['service', /fuel|\bbox\b|over ?time|wash|clean|damage|petrol|топлив|мойк|бокс/i]
];
export function itemOf(text, title = '') {
  for (const s of [text, title]) for (const [item, re] of ITEM_RULES) if (re.test(s || '')) return item;
  // «Прочее»: продажа техники и свои деньги со счёта — не выручка (incomeNature.js)
  return reportItem({ item: 'other', text, plate: plateOf(title) });
}
const returnedItem = (text, title) => {
  const s = `${text} ${title}`;
  return /refund|возврат за аренду/i.test(s) ? 'refund' : /deposit|залог/i.test(s) ? 'deposit' : 'other';
};

/** Номер машины: цифры в скобках в конце или после «#»: «MG3 (2474)» → 2474 */
export function plateOf(text) {
  const m = [...twinText(text).matchAll(/\(\s*(\d{2,5})\s*\)|#(\d{2,5})\b/g)].pop();
  return m ? m[1] || m[2] : '';
}
const vehicleOf = (text) => twinText(text).replace(/\s*(\(\s*\d{2,5}\s*\)|#\d{2,5}\b).*$/, '').trim();

/**
 * Отчёт → данные в форме разбора ИИ (finbot SCHEMA): «Закрытие дня», сверка и касса читают их
 * так же, как отчёт с фото. Строки без суммы — пояснения, в данные не идут.
 */
export function toReportData(day, rep) {
  const t = totalsOf(rep);
  const income = [];
  const returned = [];
  const expenses = [];
  for (const [col, out] of [['income', income], ['returned', returned]]) {
    for (const g of rep[col]) {
      const gPlate = plateOf(g.title);
      for (const l of g.lines) {
        if (l.amount === null) continue;
        const own = plateOf(l.text);
        const plate = own || gPlate;
        const x = {
          vehicle: plate ? vehicleOf(own ? l.text : g.title) : '', plate,
          item: col === 'income' ? itemOf(l.text, g.title) : returnedItem(l.text, g.title),
          text: [g.title, l.text].filter(Boolean).join(' · '), amount: l.amount, currency: l.currency, inCashColumn: isCashThb(l)
        };
        if (col === 'income') x.method = l.method;
        out.push(x);
      }
    }
  }
  for (const g of rep.expenses) {
    // Машина строкой без суммы над расходом («MG3 (2474)», ниже «Clear code 500») — машина этих строк
    let noteVehicle = plateOf(g.title) ? g.title : '';
    for (const l of g.lines) {
      if (l.amount === null) { noteVehicle = plateOf(l.text) ? l.text : ''; continue; }
      const src = plateOf(l.text) ? l.text : noteVehicle;
      expenses.push({ category: g.title, vehicle: vehicleOf(src), plate: plateOf(src), text: l.text, amount: l.amount, currency: l.currency });
    }
  }
  const sumOther = (box) => Object.entries(box).map(([currency, amount]) => ({ amount, currency }));
  return {
    isReport: true, date: day, vault: rep.vault, income, returned, expenses,
    totals: { incomeThb: t.incomeSum, incomeForeign: sumOther(t.other.income.cash), returnedThb: t.returned, expensesThb: t.expenses, closingThb: t.total },
    foreignCash: Object.entries(rep.safe).map(([currency, amount]) => ({ amount, currency })),
    unsure: [],
    source: 'daily'
  };
}

/* ------------------------------------------------------------- Чтение */

const parse = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };
const recOf = (r) => (r ? { day: r.day, report: cleanReport(parse(r.data)), by: r.by_name || r.by_email || null, at: r.at, imported: Boolean(r.imported),
  sheet: { status: r.sheet_status || null, at: r.sheet_at || null, error: r.sheet_error || null },
  wa: r.wa_at ? { at: r.wa_at, by: r.wa_by || null } : null } : null);
export const getDaily = (day) => recOf(q().one.get(String(day || '')));

const safeOf = (list) => {
  const safe = {};
  for (const f of list || []) if (f && CURRENCIES.includes(f.currency) && f.currency !== 'THB' && f.amount > 0) safe[f.currency] = round2((safe[f.currency] || 0) + f.amount);
  return safe;
};

/** Прошлый день: её отчёт в портале, иначе отчёт из группы, иначе последний её отчёт раньше — { day, total, safe, account } */
function prevOf(day) {
  const pd = addDays(day, -1);
  const own = getDaily(pd);
  if (own) return { day: pd, total: totalsOf(own.report).total, safe: own.report.safe, account: own.report.account };
  const r = reportOfDay(pd)?.data;
  if (r) return { day: pd, total: round2(r.totals?.closingThb), safe: safeOf(r.foreignCash), account: null };
  const last = recOf(q().before.get(day));
  return last ? { day: last.day, total: totalsOf(last.report).total, safe: last.report.safe, account: last.report.account } : null;
}

/**
 * Касса компании на конец дня day по отчётам бухгалтера: её отчёт за этот день, иначе из группы,
 * иначе последний раньше — { day, total (наличные ฿), safe: { USD: … }, account } или null («💼 Баланс»)
 */
export const cashAsOf = (day) => prevOf(addDays(day, 1));

/** Заготовка нового дня: Vault = Total прошлого дня, сейф и счёт — как вчера */
function blankFor(prev) {
  return { vault: Math.max(0, prev?.total || 0), income: [], returned: [], expenses: [], safe: { ...(prev?.safe || {}) }, account: prev?.account ?? null };
}

/* -------------------------------------------------- Подсказки из портала */

const INCOME_KEYS = [['extension', 'Extension'], ['delivery', 'Delivery'], ['pickup_fee', 'Pickup'], ['helmet_fee', 'Helmet'], ['box', 'Box'],
  ['child_seat', 'Child seat'], ['overtime', 'Overtime'], ['fuel_fee', 'Fuel']];
const REVENUE_KINDS = new Set(['issue', 'extension', 'payment', 'changed']);
// Деньги портала — словом строки, как она пишет
const MOVE_WORD = { booking: 'Booking received', extension: 'Extension', booking_refund: 'Refund', deposit_refund: 'Deposit' };
// Статья прихода — её английское название из «Настроек» (Rent, Delivery / pick-up, Fine…)
const catWord = (key) => (key === 'extras' ? 'Extras' : payCategoryName(key, 'en') || 'Other');

function vehicleLabels() {
  const map = new Map();
  for (const v of listVehicles()) {
    const plate = digits(v.plate) || v.plate;
    if (!plate) continue;
    map.set(digits(v.plate), `${v.clientModel || `${v.brand} ${v.model}`.trim() || '—'} (${plate})`);
  }
  return map;
}

const labelOf = (labels) => (plate, model) => labels.get(digits(plate)) || (plate ? `${model || ''} (${digits(plate) || plate})`.trim() : '');
const short = (s, max = 80) => cleanText(s, max);
// Валюта — как платили (если её нет в отчёте — баты по курсу); карта и перевод — не касса
function moneyOfRow(r) {
  const own = CURRENCIES.includes(r.currency);
  return { amount: round2(own ? r.amount : r.thb), currency: own ? r.currency : 'THB', method: r.method === 'transfer' || r.method === 'card' ? 'transfer' : 'cash' };
}

/** Расход портала → строка отчёта: статья — заголовок, машина (или кому) и заметка — текст */
function expenseItem(x, label) {
  const veh = x.plate ? label(x.plate) : '';
  const money = moneyOfRow(x);
  // Расход — всегда расход по своей статье (возврат залога вносят операцией «Возврат залога»)
  const title = CATEGORY_TITLE[x.category] || 'Other';
  const text = [veh || short(x.vendor), short(x.note)].filter(Boolean).join(' · ') || title;
  return { ref: `x${x.id}`, col: 'expenses', title, line: { text, ...money } };
}

/** Деньги портала → строка: приход — в Income, выдача (возврат залога, предоплаты) — в Returned; блок — машина */
function moveItem(m, label) {
  const col = m.dir === 'in' ? 'income' : 'returned';
  const veh = m.plate ? label(m.plate) : '';
  const word = MOVE_WORD[m.kind] || catWord(m.category) || 'Other';
  // Заметка — у прихода (её слова), у доплаты при возврате и удержаний из залога; у остального она служебная
  const kept = m.kind === 'deposit_refund' && /удержано: (.+)$/.exec(m.note || '');
  const note = m.kind === 'income' && m.note ? ` · ${short(m.note)}`
    : m.kind === 'return_extra' && /: (.+)$/.test(m.note || '') ? ` · ${short(/: (.+)$/.exec(m.note)[1])}`
      : kept ? ` · kept: ${short(kept[1], 120)}` : '';
  const title = veh || short(m.party) || (col === 'income' ? 'Other' : 'Deposit');
  return { ref: `m${m.id}`, col, title, line: { text: `${word}${note}`, ...moneyOfRow(m) } };
}

const financeEmails = () => new Set(q().finance.all().map((r) => r.email));

/**
 * Операции дня строками отчёта: all — все расходы и деньги портала за день (по ref),
 * mine — только бухгалтера (они встают в отчёт сами), others — остальных (подсказки)
 */
export function opsOfDay(day) {
  const label = labelOf(vehicleLabels());
  const fin = financeEmails();
  const all = new Map();
  const mine = [];
  const others = [];
  const put = (row, it) => {
    all.set(it.ref, it);
    (fin.has(String(row.by_email || '').toLowerCase()) ? mine : others).push({ ...it, row });
  };
  for (const x of q().dayExpenses.all(day)) put(x, expenseItem(x, label));
  for (const m of q().dayMoves.all(new Date(dayStart(day)).toISOString(), new Date(dayStart(day) + DAY_MS).toISOString())) put(m, moveItem(m, label));
  return { all, mine, others };
}

const normT = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const isTitle = (s) => EXPENSE_TITLES.some((t) => normT(t) === normT(s));
const sameMoney = (l, it) => l.amount !== null && Math.abs(l.amount - it.line.amount) < 1 && l.currency === it.line.currency;

/**
 * Её операции → в отчёт (меняет rep): строки с ref — сумма, валюта и способ из операции;
 * отменённой операции строка уходит; новая — в блок с тем же заголовком (или новым блоком).
 * Её ручная строка про то же (та же сумма, тот же блок или машина) становится строкой
 * операции — без дубля. Что она убрала (skip) — не возвращается.
 * → { added, updated, removed, linked }
 */
export function syncAuto(rep, { all, mine }) {
  const skip = new Set(rep.skip || []);
  const stat = { added: 0, updated: 0, removed: 0, linked: 0 };
  const seen = new Set();
  const moved = [];
  for (const col of COLS) {
    rep[col] = rep[col].filter((g) => {
      const before = g.lines.length;
      g.lines = g.lines.filter((l) => {
        if (!l.ref) return true;
        const it = all.get(l.ref);
        // Другая колонка или другая статья (правили операцию) — переставить
        const away = it && (it.col !== col || (col === 'expenses' && normT(g.title) !== normT(it.title) && isTitle(g.title)));
        if (!it || skip.has(l.ref) || seen.has(l.ref) || away) {
          if (away && !skip.has(l.ref)) moved.push(it);
          stat.removed += 1;
          return false;
        }
        seen.add(l.ref);
        if (l.amount !== it.line.amount || l.currency !== it.line.currency || l.method !== it.line.method) {
          Object.assign(l, { amount: it.line.amount, currency: it.line.currency, method: it.line.method });
          stat.updated += 1;
        }
        return true;
      });
      // Блок опустел из-за убранных операций — убрать и его
      return g.lines.length > 0 || g.lines.length === before;
    });
  }
  for (const it of [...moved, ...mine]) {
    if (seen.has(it.ref) || skip.has(it.ref)) continue;
    seen.add(it.ref);
    const groups = rep[it.col];
    const plate = it.col === 'expenses' ? '' : plateOf(it.title);
    let own = null;
    for (const g of groups) {
      const block = normT(g.title) === normT(it.title) || (plate && [g.title, ...g.lines.map((l) => l.text)].some((x) => plateOf(x) === plate));
      own = block ? g.lines.find((l) => !l.ref && sameMoney(l, it)) : null;
      if (own) break;
    }
    if (own) {
      own.ref = it.ref;
      own.method = it.line.method;
      stat.linked += 1;
      continue;
    }
    let g = groups.find((x) => normT(x.title) === normT(it.title) && x.lines.length < MAX_LINES);
    if (!g) {
      if (groups.length >= MAX_GROUPS) continue;
      g = { title: it.title, lines: [] };
      groups.push(g);
    }
    g.lines.push({ ...it.line, ref: it.ref });
    stat.added += 1;
  }
  return stat;
}

/**
 * Что было за день в портале и рабочей группе — строками отчёта: приход и возвраты по машинам
 * (отчёты группы, «＋ Операция» сотрудников), расходы (сообщения «Expense:», чеки портала).
 * Операции бухгалтера сюда не идут — они в отчёте сами.
 */
export function suggestionsFor(day, ops = opsOfDay(day)) {
  const a = dayStart(day);
  const b = a + DAY_MS;
  const { rates } = currentRates();
  const label = labelOf(vehicleLabels());
  const out = [];
  for (const row of moneyRowsBetween(a, b)) {
    if (row.portal) continue; // деньги портала — ниже, из самих записей
    const m = row.m || withPaidEarlier(row, moneyOf(row, rates));
    const p = m.plates[0];
    const title = p ? label(p.plate, p.model) : '';
    const method = m.transferLike && !m.cashLike ? 'transfer' : 'cash';
    const line = (text, amount) => ({ text, amount: Math.round(amount), currency: 'THB', method });
    const lines = [];
    if (row.kind === 'booking' && m.prepaid) lines.push(line('Booking received', m.prepaid));
    if (REVENUE_KINDS.has(row.kind) && m.revenue) {
      const k = m.keys || {};
      if (k.rent_delivery) lines.push(line('Rent + delivery', Math.max(k.rent_delivery, k.rent || 0)));
      else if (k.rent) lines.push(line(row.kind === 'extension' ? 'Extension' : 'Rent', k.rent));
      for (const [key, text] of INCOME_KEYS) {
        if (!k[key] || (key === 'delivery' && k.rent_delivery) || (key === 'extension' && row.kind === 'extension' && !k.rent && lines.length)) continue;
        lines.push(line(text, k[key]));
      }
    }
    if (m.deposit) lines.push(line('Deposit', m.deposit));
    const at = new Date(row.at || Date.parse(row.ts)).toISOString();
    const who = row.author_name || row.author || null;
    if (lines.length) out.push({ id: `i${row.id}`, col: 'income', title, lines, at, src: 'group', author: who });
    if (row.kind === 'return' && m.moneyOut) {
      out.push({ id: `r${row.id}`, col: 'returned', title, lines: [{ text: 'Deposit', amount: Math.round(m.moneyOut), currency: 'THB', method: m.outCash ? 'cash' : 'transfer' }], at, src: 'group', author: who });
    }
  }
  for (const n of cashNotesAt(a, b, rates)) {
    if (n.type !== 'expense' || n.categoryKey === 'personal') continue;
    const desc = String(n.text || '').replace(/^\s*expense\s*:?\s*/i, '').replace(/^[\d,.\s]+(thb|฿|baht)?\s*[—–-]?\s*/i, '').trim().slice(0, 120);
    const veh = n.plate ? label(n.plate) : '';
    out.push({ id: `e${n.id}`, col: 'expenses', title: CATEGORY_TITLE[n.categoryKey] || 'Other', at: n.at, src: 'group', author: n.author,
      lines: [{ text: veh || desc || 'Expense', amount: Math.round(n.thb), currency: 'THB', method: n.inCash === false ? 'transfer' : 'cash' }] });
  }
  // «＋ Операция» сотрудников: приход любой статьи, возвраты, расходы (личные расходы владельца — нет)
  for (const it of ops.others) {
    if (it.ref.startsWith('x') && it.row.category === 'personal') continue;
    const at = it.ref.startsWith('x') ? new Date(`${it.row.date}T05:00:00Z`).toISOString() : it.row.at;
    out.push({ id: `p${it.ref}`, col: it.col, title: it.title, lines: [it.line], at, src: 'portal', author: it.row.by_name || it.row.by_email || null });
  }
  return out.sort((x, y) => x.at.localeCompare(y.at));
}

const isEmptyReport = (rep) => COLS.every((c) => !rep[c].length);
const sig = (rep) => JSON.stringify({ ...rep, auto: undefined });
// День или месяц закрыт — отчёт больше не меняется сам
const lockedDay = (day) => Boolean(getClose(day) || getClose(day.slice(0, 7)));

/**
 * GET: день — отчёт (сохранённый или заготовка), итоги, вчерашний Total, подсказки, статус Google.
 * Её операции встают в отчёт сами (новый день, пустой сохранённый, сохранённый с auto);
 * в старом сохранённом — по кнопке «Подтянуть» (pull). autoChanged — отчёт отличается
 * от сохранённого (операции поменялись) — сохранить.
 */
export function dailyView(day, staff, now = Date.now(), { pull = false } = {}) {
  if (!isDayKey(day) || day > todayIso(new Date(now))) throw new DailyError('bad_day');
  const rec = getDaily(day);
  const prev = prevOf(day);
  const locked = lockedDay(day);
  const savedSig = rec ? sig(rec.report) : null;
  let report = rec ? rec.report : { ...blankFor(prev), auto: true };
  // Сохранили пустым (без строк) — как новый день: Vault — вчерашний Total
  if (rec && !locked && isEmptyReport(rec.report)) report = { ...report, vault: report.vault || blankFor(prev).vault, auto: true };
  const ops = opsOfDay(day);
  let autoPending = 0;
  if (!locked && (report.auto || pull)) {
    report.auto = true;
    syncAuto(report, ops);
  } else if (!locked) {
    // Старый отчёт (до авто или из Excel): сколько её операций в нём нет
    autoPending = syncAuto(cleanReport(report), ops).added;
  }
  return {
    day,
    report,
    saved: Boolean(rec),
    imported: rec?.imported || false,
    by: rec?.by || null,
    at: rec?.at || null,
    totals: totalsOf(report),
    prev: prev ? { day: prev.day, total: prev.total } : null,
    sheet: { ...(rec?.sheet || { status: null }), configured: Boolean(finSheetId()) },
    // Когда и кто последний раз отправил отчёт в WhatsApp
    wa: rec?.wa || null,
    suggestions: suggestionsFor(day, ops),
    vehicles: [...vehicleLabels().values()].sort(),
    titles: EXPENSE_TITLES,
    currencies: CURRENCIES,
    canEdit: canCheck(staff),
    // Бухгалтеру блок открыт, владельцу и админу — свёрнут
    openByDefault: roleOf(staff) === 'finance',
    monthClosed: Boolean(getClose(day.slice(0, 7))),
    auto: Boolean(report.auto) && !locked,
    autoChanged: Boolean(rec) && sig(report) !== savedSig,
    autoPending,
    autoLines: COLS.reduce((n, c) => n + report[c].reduce((k, g) => k + g.lines.filter((l) => l.ref).length, 0), 0)
  };
}

/* ------------------------------------------------------------ Запись */

function store(day, report, staff, { imported = false, feed = true } = {}, now = Date.now()) {
  const at = new Date(now).toISOString();
  const was = q().one.get(day);
  q().put.run(day, JSON.stringify(report), staff?.email || null, staff?.name || staff?.email || null, at, was?.created_at || at, imported ? 1 : 0, finSheetId() ? 'pending' : null);
  // В «Закрытие дня» и сверку — как отчёт бухгалтера за день
  if (feed) putPortalReport(day, toReportData(day, report), staff, at);
  queueSheet(day);
}

/** POST: сохранить отчёт дня { day, report } — финансист, владелец, админ. Её операции — как сейчас в портале */
export function saveDaily(body, staff, now = Date.now()) {
  if (!canCheck(staff)) throw new DailyError('check_not_allowed');
  const day = String(body?.day || '');
  if (!isDayKey(day) || day > todayIso(new Date(now))) throw new DailyError('bad_day');
  if (getClose(day.slice(0, 7))) throw new DailyError('month_closed');
  const report = cleanReport(body?.report);
  if (report.auto && !lockedDay(day)) syncAuto(report, opsOfDay(day));
  store(day, report, staff, {}, now);
  console.log(`Daily report ${day} saved by ${staff.email}`);
  return dailyView(day, staff, now);
}

/* ------------------------------------------- Импорт её файла Excel */

const CUR_WORDS = { usd: 'USD', usdt: 'USDT', eur: 'EUR', euro: 'EUR', rub: 'RUB', rubles: 'RUB', cny: 'CNY', rmb: 'CNY', gbp: 'GBP', aud: 'AUD' };
const FOREIGN_RE = /(\d[\d,.]*)\s*(usdt|usd|eur|euro|rub|rubles|cny|rmb|gbp|aud)\b\.?/i;
// Пояснения и итоги в тексте — не отдельная сумма («(transferred)», «Transferred 16,290 Rub», «Total …», «Received …»)
const NOTE_RE = /^\s*(\(|total\b|transferr?ed\b|received\b|receverd\b|to collect\b)/i;

/** Дата из ячейки A2: число Excel, «12/1/2026», «01.12.2026» → YYYY-MM-DD */
function dayOfCell(v) {
  if (typeof v === 'number' && v > 30000 && v < 80000) return new Date(Math.round((v - 25569) * DAY_MS)).toISOString().slice(0, 10);
  const s = String(v || '').trim();
  let m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? m[0] : null;
}

const numOf = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const strOf = (v) => (v === null || v === undefined ? '' : String(v).replace(/\s+/g, ' ').trim());

/** Строка Excel (текст и сумма в соседней колонке) → строка отчёта */
function lineOfCells(text, amount) {
  if (amount !== null) return { text, amount: round2(amount), currency: 'THB', method: 'cash' };
  const m = !NOTE_RE.test(text) && FOREIGN_RE.exec(text);
  if (m) {
    const currency = CUR_WORDS[m[2].toLowerCase()];
    const label = text.replace(m[0], ' ').replace(/[=:]\s*$/, '').replace(/\s+/g, ' ').trim();
    return { text: label, amount: round2(Number(m[1].replace(/,/g, ''))), currency, method: currency === 'USDT' ? 'transfer' : 'cash' };
  }
  return { text, amount: null, currency: 'THB', method: 'cash' };
}

/**
 * Колонка её листа (текст в колонке c, сумма в c+1) со строки 4 до строки сумм → блоки.
 * Пустая строка — конец блока; текст без суммы после пустой — новый заголовок
 * (в Expenses — только статья: машина без суммы остаётся строкой статьи).
 */
function columnGroups(rows, c, last, expenses) {
  const groups = [];
  let cur = null;
  let gap = true;
  for (let r = 3; r < last; r++) {
    const text = strOf(rows[r]?.[c]);
    const amount = numOf(rows[r]?.[c + 1]);
    if (!text && amount === null) { gap = true; continue; }
    const startsGroup = amount === null && (!cur || (gap && !(expenses && plateOf(text))));
    if (startsGroup) { cur = { title: text, lines: [] }; groups.push(cur); gap = false; continue; }
    if (!cur) { cur = { title: '', lines: [] }; groups.push(cur); }
    const line = lineOfCells(text, amount);
    // «(transferred)» под строкой валюты — она переводом; «Transferred 16,290 Rub» — все строки блока в рублях
    if (line.amount === null && /transf/i.test(text)) {
      const word = /\b(usdt|usd|eur|euro|rub|rubles|cny|rmb|gbp|aud)\b/i.exec(text)?.[1];
      const want = word ? CUR_WORDS[word.toLowerCase()] : null;
      if (want) for (const l of cur.lines) { if (l.amount !== null && l.currency === want) l.method = 'transfer'; }
      else {
        const prev = [...cur.lines].reverse().find((l) => l.amount !== null);
        if (prev && prev.currency !== 'THB') prev.method = 'transfer';
      }
    }
    cur.lines.push(line);
    gap = false;
  }
  return groups;
}

/** Лист «Daily Report» → { day, report, total } (total — её итог из файла, для проверки) */
export function parseSheet(rows) {
  if (!/daily report/i.test(strOf(rows[0]?.[0]))) return null;
  const day = dayOfCell(rows[1]?.[0]);
  if (!day) return null;
  const totalRow = rows.findIndex((r, i) => i > 2 && /^total$/i.test(strOf(r?.[6])));
  if (totalRow < 0) return null;
  const last = totalRow - 1; // строка сумм над Total
  const report = {
    vault: numOf(rows[1]?.[1]) ?? 0,
    income: columnGroups(rows, 0, last, false),
    returned: columnGroups(rows, 3, last, false),
    expenses: columnGroups(rows, 6, last, true),
    safe: {},
    account: null
  };
  for (let r = totalRow + 1; r < Math.min(rows.length, totalRow + 12); r++) {
    const label = strOf(rows[r]?.[6]);
    const v = numOf(rows[r]?.[7]);
    const cur = strOf(rows[r]?.[8]).toUpperCase();
    if (v === null) continue;
    if (/account/i.test(label)) report.account = v;
    else if (CURRENCIES.includes(cur) && cur !== 'THB') report.safe[cur] = round2((report.safe[cur] || 0) + v);
  }
  return { day, report: cleanReport(report), total: numOf(rows[totalRow]?.[7]) };
}

/**
 * Её файл .xlsx (лист на день) → отчёты в портал и в Google. Дни, которые уже есть в портале,
 * не трогаем. В «Закрытие дня» — только если за день нет отчёта из группы и день не закрыт.
 */
export function importDaily({ file }, staff, now = Date.now()) {
  if (!canCheck(staff)) throw new DailyError('check_not_allowed');
  const m = /^data:([\w.+/-]+);base64,(.+)$/s.exec(String(file || ''));
  if (!m) throw new DailyError('bad_file');
  const buffer = Buffer.from(m[2], 'base64');
  if (!buffer.length || buffer.length > 15 * 1024 * 1024) throw new DailyError('bad_file');
  let sheets;
  try { sheets = readSheets(buffer); } catch { throw new DailyError('bad_file'); }
  const today = todayIso(new Date(now));
  const added = [];
  const skipped = [];
  const mismatch = [];
  // Сначала разбираем все листы: ошибка в одном — и не сохраняется ни один (а не половина файла)
  const parsed = sheets.map((sh) => parseSheet(sh.rows));
  for (const got of parsed) {
    if (!got || got.day > today) continue;
    if (q().one.get(got.day) || added.includes(got.day)) { skipped.push(got.day); continue; }
    const t = totalsOf(got.report);
    if (got.total !== null && Math.abs(got.total - t.total) >= 1) mismatch.push({ day: got.day, file: round2(got.total), portal: t.total });
    store(got.day, got.report, staff, { imported: true, feed: !hasGroupReport(got.day) && !getClose(got.day) }, now);
    added.push(got.day);
  }
  if (!added.length && !skipped.length) throw new DailyError('no_reports');
  console.log(`Daily reports imported by ${staff.email}: ${added.length} added, ${skipped.length} skipped`);
  return { added: added.sort(), skipped: skipped.sort(), mismatch };
}

/* ------------------------------------------------- Google-таблица */

export const finSheetId = () => parse(db.getSetting('fin_sheet')).id || null;

/** Ссылка или id таблицы → id; пусто — отключить */
export function setFinSheet(input) {
  const s = String(input || '').trim();
  if (!s) { db.setSetting('fin_sheet', JSON.stringify({})); return null; }
  const id = /\/spreadsheets\/d\/([\w-]{20,})/.exec(s)?.[1] || (/^[\w-]{20,}$/.test(s) ? s : null);
  if (!id) throw new DailyError('bad_link');
  db.setSetting('fin_sheet', JSON.stringify({ id }));
  q().notOk.run();
  retrySheets();
  return id;
}

const tabName = (day) => `Daily Report ${dmy(day)}`;
const TAB_RE = /^Daily Report (\d{2})\.(\d{2})\.(\d{4})$/;
const tabDay = (title) => { const m = TAB_RE.exec(title); return m ? `${m[3]}-${m[2]}-${m[1]}` : null; };
// Ширина колонок как в её файле (символы Excel → пиксели)
const WIDTHS = [194, 72, 36, 150, 64, 36, 174, 72, 40];
const YELLOW = { red: 1, green: 1, blue: 0 };
const NUM = { numberFormat: { type: 'NUMBER', pattern: '#,##0' } };
// Дата числом (дни от 30.12.1899, как её хранит Google): формула DATE(2026,12,8) ломалась
// в таблице с русской локалью — там между числами «;», а запятая — дробная
export const sheetSerial = (day) => Math.round((Date.parse(`${day}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86400000);

/**
 * Раскладка листа как у неё: A–C Income, D–F Returned, G–I Expenses; строка 1–2 — дата и Vault,
 * строка 3 — жёлтые заголовки; блоки через пустую строку; ниже — суммы (формулы), Total,
 * счёт компании и валюта в сейфе. Ячейка: { v } текст, { n } число, { f } формула; b — жирный, y — жёлтый.
 */
export function sheetLayout(day, rep) {
  const grid = [];
  const put = (r, c, cell) => { (grid[r] ||= [])[c] = cell; };
  put(0, 0, { v: 'Daily Report' }); put(0, 1, { v: 'Vault' });
  put(1, 0, { n: sheetSerial(day), date: true }); put(1, 1, { n: rep.vault }); put(1, 2, { v: 'THB' });
  put(2, 0, { v: 'Income', y: true }); put(2, 3, { v: 'Returned', y: true }); put(2, 6, { v: 'Expenses', y: true });
  const lay = (groups, c, boldTitles) => {
    let r = 3;
    for (const g of groups) {
      if (g.title) put(r++, c, { v: g.title, b: boldTitles });
      for (const l of g.lines) {
        if (l.amount === null) put(r, c, { v: l.text });
        else if (isCashThb(l)) { put(r, c, { v: l.text }); put(r, c + 1, { n: l.amount }); put(r, c + 2, { v: 'THB' }); }
        else put(r, c, { v: `${l.text}  ${fmt(l.amount)} ${l.currency}${l.method === 'transfer' ? ' (transfer)' : ''}`.trim() });
        r++;
      }
      r++;
    }
    return r;
  };
  const s = Math.max(lay(rep.income, 0, false), lay(rep.returned, 3, false), lay(rep.expenses, 6, true), 4);
  const S = s + 1; // номер строки сумм в таблице
  const t = totalsOf(rep);
  const foreign = (box) => Object.entries(box).map(([c, v]) => `${fmt(v)} ${c}`).join('   ');
  if (foreign(t.other.income.cash)) put(s, 0, { v: foreign(t.other.income.cash) });
  put(s, 1, { f: `=SUM(B2:B${S - 1})` }); put(s, 2, { v: 'THB' });
  if (foreign(t.other.returned.cash)) put(s, 3, { v: foreign(t.other.returned.cash) });
  put(s, 4, { f: `=SUM(E4:E${S - 1})` }); put(s, 5, { v: 'THB' });
  if (foreign(t.other.expenses.cash)) put(s, 6, { v: foreign(t.other.expenses.cash) });
  put(s, 7, { f: `=SUM(H4:H${S - 1})` }); put(s, 8, { v: 'THB' });
  put(s + 1, 6, { v: 'Total', b: true }); put(s + 1, 7, { f: `=B${S}-(E${S}+H${S})`, b: true }); put(s + 1, 8, { v: 'THB' });
  if (rep.account !== null) { put(s + 2, 6, { v: 'Jet Mobility Account' }); put(s + 2, 7, { n: rep.account }); put(s + 2, 8, { v: 'THB' }); }
  let r = s + 3;
  for (const [c, v] of Object.entries(rep.safe)) { put(r, 7, { n: v }); put(r, 8, { v: c }); r++; }
  return Array.from(grid, (row) => Array.from({ length: 9 }, (_, c) => row?.[c] || null));
}

/** Ячейка раскладки → CellData Sheets API (текст не разбирается как формула — «=…» у неё не сработает) */
function cellData(x) {
  if (!x) return {};
  const fmtx = {};
  if (x.b || x.y) fmtx.textFormat = { bold: true };
  if (x.y) fmtx.backgroundColor = YELLOW;
  if (x.date) fmtx.numberFormat = { type: 'DATE', pattern: 'dd.mm.yyyy' };
  else if (x.n !== undefined || x.f) Object.assign(fmtx, NUM);
  const value = x.f ? { formulaValue: x.f } : x.n !== undefined ? { numberValue: x.n } : { stringValue: x.v };
  return { userEnteredValue: value, ...(Object.keys(fmtx).length ? { userEnteredFormat: fmtx } : {}) };
}

/** Куда вставить новую вкладку: по дате среди вкладок «Daily Report …» */
function tabIndex(tabs, day) {
  const daily = tabs.map((t) => ({ ...t, day: tabDay(t.title) })).filter((t) => t.day);
  const after = daily.filter((t) => t.day > day).sort((a, b) => a.index - b.index)[0];
  if (after) return after.index;
  const before = daily.filter((t) => t.day < day).sort((a, b) => b.index - a.index)[0];
  return before ? before.index + 1 : tabs.length;
}

const sheetCode = (err) => (err instanceof SheetsError ? (err.status === 403 ? 'no_access' : err.status === 404 ? 'not_found' : err.status === 0 ? err.message : 'failed') : 'failed');

/** Записать день во вкладку её таблицы (создать вкладку, очистить, вписать, оформить) */
export async function writeDaySheet(day) {
  const id = finSheetId();
  const rec = getDaily(day);
  if (!id || !rec) return { status: 'off' };
  const name = tabName(day);
  const rows = sheetLayout(day, rec.report);
  const meta = await sheetsCall(id, 'GET', '?fields=sheets.properties(sheetId,title,index,gridProperties)');
  const tabs = (meta.sheets || []).map((s) => s.properties);
  let tab = tabs.find((t) => t.title === name);
  const need = rows.length + 10;
  if (!tab) {
    const res = await sheetsCall(id, 'POST', ':batchUpdate', { requests: [{ addSheet: { properties: { title: name, index: tabIndex(tabs, day), gridProperties: { rowCount: Math.max(100, need), columnCount: 12 } } } }] });
    tab = res.replies?.[0]?.addSheet?.properties;
    if (!tab) throw new SheetsError(500, 'add_sheet_failed');
  }
  const sheetId = tab.sheetId;
  const requests = [];
  if ((tab.gridProperties?.rowCount || 1000) < need) {
    requests.push({ updateSheetProperties: { properties: { sheetId, gridProperties: { rowCount: need } }, fields: 'gridProperties.rowCount' } });
  }
  requests.push(
    { updateCells: { range: { sheetId }, fields: 'userEnteredValue,userEnteredFormat' } },
    { updateCells: { start: { sheetId, rowIndex: 0, columnIndex: 0 }, rows: rows.map((row) => ({ values: row.map(cellData) })), fields: 'userEnteredValue,userEnteredFormat' } },
    ...WIDTHS.map((px, i) => ({ updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: i, endIndex: i + 1 }, properties: { pixelSize: px }, fields: 'pixelSize' } }))
  );
  await sheetsCall(id, 'POST', ':batchUpdate', { requests });
  return { status: 'ok', tab: name };
}

// Запись по очереди: одна за другой, ошибка — повтор таймером
let chain = Promise.resolve();
const queued = new Set();
function queueSheet(day) {
  if (!finSheetId() || queued.has(day)) return;
  queued.add(day);
  chain = chain.then(async () => {
    queued.delete(day);
    try {
      await writeDaySheet(day);
      q().sheet.run('ok', new Date().toISOString(), null, day);
    } catch (err) {
      q().sheet.run('error', new Date().toISOString(), sheetCode(err), day);
      console.error(`Daily report ${day} → Google failed: ${err.message}`);
    }
  });
}

/** Повторить то, что не записалось (таймер и после смены таблицы) */
export function retrySheets() {
  if (!finSheetId()) return;
  for (const r of q().toWrite.all()) queueSheet(r.day);
}

/** Дождаться очереди записи (тесты) */
export const sheetsIdle = () => chain;

export function startFinDaily() {
  retrySheets();
  setInterval(retrySheets, 10 * 60 * 1000).unref();
}

/** «Проверить запись» в «Настройках»: открыть таблицу и сохранить её же название (ничего не меняет) */
export async function checkFinSheet() {
  const id = finSheetId();
  if (!robotEmail()) return { ok: false, error: 'no_robot' };
  if (!id) return { ok: false, error: 'no_sheet' };
  try {
    const meta = await sheetsCall(id, 'GET', '?fields=properties.title');
    await sheetsCall(id, 'POST', ':batchUpdate', { requests: [{ updateSpreadsheetProperties: { properties: { title: meta.properties?.title || 'Accounting' }, fields: 'title' } }] });
    retrySheets();
    return { ok: true, title: meta.properties?.title || null };
  } catch (err) {
    return { ok: false, error: sheetCode(err) };
  }
}

/** Для «Настроек»: почта робота, таблица, сколько дней ждут записи */
export function finSheetSettings() {
  const id = finSheetId();
  const waiting = q().toWrite.all().length;
  return { robot: robotEmail(), id, link: id ? `https://docs.google.com/spreadsheets/d/${id}/edit` : null, waiting };
}

/* ------------------------------------- Итог дня в группу при закрытии */

const money = (n, c = 'THB') => `${fmt(n)} ${c}`;

function reportLines(rep) {
  const t = totalsOf(rep);
  const out = [`Vault: ${money(rep.vault)}`];
  const block = (head, groups) => {
    if (!groups.length) return;
    out.push('', head);
    for (const g of groups) {
      if (g.title) out.push(g.title);
      for (const l of g.lines) {
        out.push(l.amount === null ? `   ${l.text}` : `• ${l.text}${l.text ? ' ' : ''}${money(l.amount, l.currency)}${l.method === 'transfer' ? ' (transfer)' : ''}`);
      }
    }
  };
  block('INCOME', rep.income);
  block('RETURNED', rep.returned);
  block('EXPENSES', rep.expenses);
  // «Vault + Income» — двумя строками: касса на начало дня и приход за день (решение владельца 14.12)
  out.push('', `Vault: ${money(rep.vault)}`, `Income: ${money(t.income)}`, `Returned: ${money(t.returned)}`, `Expenses: ${money(t.expenses)}`, `Total: ${money(t.total)}`);
  const safe = Object.entries(rep.safe).map(([c, v]) => money(v, c));
  if (safe.length) out.push(`Safe: ${safe.join(' · ')}`);
  if (rep.account !== null) out.push(`Jet account: ${money(rep.account)}`);
  return out;
}

/** Текст итога дня для группы: с Daily Report — весь отчёт, без него — цифры закрытия */
export function dayClosedText(day, view, staff, edited) {
  const rec = view.record || {};
  const v = rec.values || {};
  const t = rec.totals || {};
  const head = edited ? `✏️ Day corrected · ${dmy(day)}` : `✅ Day closed · ${dmy(day)}`;
  const lines = [head];
  const daily = getDaily(day);
  if (daily) lines.push(...reportLines(daily.report));
  else {
    lines.push(`Income: ${money(v.income || 0)}`, `Expenses: ${money(v.expense || 0)}`);
    const cash = Object.entries(v.cash || {}).filter(([, n]) => n).map(([c, n]) => money(n, c));
    if (cash.length) lines.push(`Cash: ${cash.join(' · ')}`);
    if (v.transfers) lines.push(`Jet account: ${money(v.transfers)}`);
    const dep = rec.deposits || {};
    if (dep.taken || dep.returned) lines.push(`Deposits: +${fmt(dep.taken || 0)} / −${fmt(dep.returned || 0)} THB`);
  }
  if (t.diff === null || t.diff === undefined) lines.push('Check: — (no previous closed day)');
  else lines.push(Math.abs(t.diff) < 1 ? 'Check: ✓' : `Check: ${t.diff > 0 ? '+' : '−'}${fmt(Math.abs(t.diff))} THB`);
  if (rec.comment) lines.push(`Comment: ${rec.comment}`);
  lines.push(`[portal #day-${day} · ${staff.name || staff.email}]`);
  return lines.join('\n');
}

/** Отправить итог дня в группу бухгалтера (или рабочую, если её нет): { status } */
export async function postDayClosed(day, view, staff, edited) {
  try {
    return await postMoneyEvent(dayClosedText(day, view, staff, edited));
  } catch (err) {
    console.error(`Day ${day} message to WhatsApp failed:`, err.message);
    return { status: 'failed' };
  }
}

/* ------------------------------------ Кнопка «Отправить в WhatsApp» */

/** Текст сохранённого отчёта дня для группы: как её скрины, плюс кто отправил из портала */
export function dailyText(rec, staff) {
  const who = staff.name || staff.email;
  const lines = [`📒 Daily Report · ${dmy(rec.day)}`, `From: ${who} (portal)`, '', ...reportLines(rec.report)];
  const prev = prevOf(rec.day);
  if (prev && Math.abs(prev.total - rec.report.vault) >= 1) lines.push(`⚠ Vault ≠ Total of ${dmy(prev.day)} (${money(prev.total)})`);
  lines.push(`[portal #daily-${rec.day} · ${who}]`);
  return lines.join('\n');
}

/**
 * POST: отправить сохранённый отчёт дня { day } в группу бухгалтера (её нет — в рабочую).
 * Пишет номер бота с меткой портала; финансовый бот такие сообщения не разбирает.
 * → { status: 'sent' | 'queued' | 'off' | 'failed', view }
 */
export async function sendDaily(body, staff, now = Date.now()) {
  if (!canCheck(staff)) throw new DailyError('check_not_allowed');
  const day = String(body?.day || '');
  if (!isDayKey(day)) throw new DailyError('bad_day');
  const rec = getDaily(day);
  if (!rec) throw new DailyError('not_saved');
  let res;
  try {
    res = await postMoneyEvent(dailyText(rec, staff));
  } catch (err) {
    console.error(`Daily report ${day} to WhatsApp failed:`, err.message);
    res = { status: 'failed' };
  }
  // В очереди — уйдёт, когда бот подключится: отмечаем как отправленный, чтобы не отправили второй раз
  if (res.status === 'sent' || res.status === 'queued') {
    q().wa.run(res.status, new Date(now).toISOString(), staff.name || staff.email, day);
    console.log(`Daily report ${day} ${res.status === 'sent' ? 'sent to' : 'queued for'} WhatsApp by ${staff.email}`);
  }
  return { status: res.status, view: dailyView(day, staff, now) };
}
