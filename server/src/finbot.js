/**
 * ============================================================================
 * Финансовый бот: отчёты бухгалтера → сверка с «Финансами»
 * ============================================================================
 * Наблюдатель (тот же номер, что читает рабочую группу) читает и выбранную
 * «финансовую» группу WhatsApp — отдельно от рабочей и тоже только читает.
 * Бухгалтер каждый день ставит туда отчёт кассы (Daily Report: Vault, Income,
 * Returned, Expenses, Total, валюта в кассе) — фото таблицы или файл.
 * Claude разбирает отчёт в цифры (по строкам и машинам), портал сверяет день
 * с «Финансами»: выручка, предоплаты броней, залоги взятые и возвращённые,
 * расходы — и каждую машину. Плюс проверка самого отчёта: сходятся ли суммы
 * и совпадает ли касса на начало дня с итогом прошлого дня.
 * Отчёт можно загрузить и вручную (прошлые дни или если фото не дошло).
 * В группы бот ничего не пишет.
 *   POST /internal/fin/message  { op: add | revoke, id, ts, author, authorName, text, kind, fileName }
 *   POST /internal/fin/media?id=…&mime=…   тело — фото или файл отчёта
 * ============================================================================
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as db from './db.js';
import { config } from './config.js';
import { HttpError, sendJson, readJson, readBody } from './http.js';
import { askStructured, AiError } from './ai/claude.js';
import { obj, str } from './ai/recognize.js';
import { moneyByDay, currentRates } from './finance.js';
import { listVehicles } from './fleetStore.js';
import { readFirstSheet } from './xlsx.js';

const DIR = path.join(config.dataDir, 'finance');
const MAX_MESSAGE_BYTES = 64 * 1024;
const MAX_MEDIA_BYTES = 15 * 1024 * 1024;
const DAY_MS = 86400000;
const BANGKOK_MS = 7 * 3600000;
const bangkokDay = (ms) => new Date(ms + BANGKOK_MS).toISOString().slice(0, 10);
const addDays = (day, n) => bangkokDay(Date.parse(`${day}T12:00:00+07:00`) + n * DAY_MS);
const round = (n) => Math.round(Number(n) || 0);
const digits = (s) => String(s || '').replace(/\D/g, '');

db.raw.exec(`
  CREATE TABLE IF NOT EXISTS fin_reports (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id  TEXT UNIQUE,
    source      TEXT NOT NULL,
    ts          TEXT NOT NULL,
    author      TEXT,
    author_name TEXT,
    text        TEXT,
    kind        TEXT NOT NULL,
    file_name   TEXT,
    file        TEXT,
    mime        TEXT,
    status      TEXT NOT NULL,
    day         TEXT,
    data        TEXT,
    error       TEXT,
    model       TEXT,
    usd         REAL,
    parsed_at   TEXT,
    by          TEXT
  );
  CREATE INDEX IF NOT EXISTS fin_reports_day ON fin_reports (day);
`);

const q = {
  insert: db.raw.prepare(`INSERT OR IGNORE INTO fin_reports (message_id, source, ts, author, author_name, text, kind, file_name, status, by)
    VALUES (:message_id, :source, :ts, :author, :author_name, :text, :kind, :file_name, :status, :by)`),
  byMessage: db.raw.prepare('SELECT * FROM fin_reports WHERE message_id = ?'),
  one: db.raw.prepare('SELECT * FROM fin_reports WHERE id = ?'),
  setFile: db.raw.prepare("UPDATE fin_reports SET file = ?, mime = ?, status = 'pending', error = NULL WHERE id = ?"),
  setStatus: db.raw.prepare('UPDATE fin_reports SET status = ?, error = ? WHERE id = ?'),
  setParsed: db.raw.prepare('UPDATE fin_reports SET status = ?, day = ?, data = ?, error = NULL, model = ?, usd = ?, parsed_at = ? WHERE id = ?'),
  pending: db.raw.prepare("SELECT id FROM fin_reports WHERE status = 'pending' ORDER BY id"),
  recent: db.raw.prepare('SELECT * FROM fin_reports ORDER BY ts DESC, id DESC LIMIT ?'),
  inDays: db.raw.prepare("SELECT * FROM fin_reports WHERE status = 'parsed' AND day >= ? AND day <= ? ORDER BY ts, id"),
  firstDay: db.raw.prepare("SELECT MIN(day) d FROM fin_reports WHERE status = 'parsed'")
};

/* ------------------------------------------------ Сообщения из группы */

// Похоже на отчёт текстом (без фото): цифры и слова отчёта кассы
const REPORT_TEXT = /(income|expense|vault|total|returned|daily report|выручк|расход|касса)/i;

function storeMessage(body, source = 'wa', by = null) {
  const kind = ['image', 'document'].includes(body.kind) ? body.kind : 'text';
  const text = String(body.text || '').slice(0, 20000);
  const status = kind !== 'text' ? 'waiting_file' : text.length > 40 && REPORT_TEXT.test(text) && /\d/.test(text) ? 'pending' : 'note';
  q.insert.run({
    message_id: String(body.id), source, ts: new Date(body.ts || Date.now()).toISOString(),
    author: body.author ? String(body.author).slice(0, 40) : null, author_name: body.authorName ? String(body.authorName).slice(0, 80) : null,
    text, kind, file_name: body.fileName ? String(body.fileName).slice(0, 120) : null, status, by
  });
  const row = q.byMessage.get(String(body.id));
  if (row?.status === 'pending') queueParse(row.id);
  return row;
}

const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx', 'text/csv': 'csv' };

function saveFile(row, buffer, mime) {
  const ext = EXT[mime];
  if (!ext) {
    q.setStatus.run('note', `unsupported_file: ${mime}`.slice(0, 120), row.id);
    return;
  }
  fs.mkdirSync(DIR, { recursive: true });
  const name = `${row.id}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(DIR, name), buffer);
  q.setFile.run(name, mime, row.id);
  queueParse(row.id);
}

/** Внутренний API для наблюдателя (тот же секрет, что у рабочей группы) */
export async function handleFinInternal(req, res, url) {
  if (url.pathname === '/internal/fin/message') {
    const body = await readJson(req, MAX_MESSAGE_BYTES);
    if (body.op === 'revoke') {
      const row = q.byMessage.get(String(body.id || ''));
      if (row) q.setStatus.run('deleted', null, row.id);
      return sendJson(res, 200, { ok: true });
    }
    if (!body.id || !body.ts) throw new HttpError(400, 'bad_message');
    storeMessage(body);
    console.log(`Finance group: ${body.kind || 'text'} from ${body.authorName || body.author || '?'}`);
    return sendJson(res, 200, { ok: true });
  }
  if (url.pathname === '/internal/fin/media') {
    const buffer = await readBody(req, MAX_MEDIA_BYTES);
    const row = q.byMessage.get(String(url.searchParams.get('id') || ''));
    if (!row) throw new HttpError(404, 'unknown_message');
    // То же фото пришло снова (WhatsApp досылает после переподключения) — второй раз не разбираем
    if (row.file) return sendJson(res, 200, { ok: true, duplicate: true });
    saveFile(row, buffer, String(url.searchParams.get('mime') || '').toLowerCase());
    return sendJson(res, 200, { ok: true });
  }
  return sendJson(res, 404, { error: 'not_found' });
}

/* ------------------------------------------------------------ Разбор */

const CURRENCIES = ['THB', 'USD', 'EUR', 'USDT', 'RUB', 'GBP', 'AUD', 'CNY', 'other'];
const INCOME_ITEMS = ['rent', 'extension', 'delivery', 'pickup', 'helmet', 'child_seat', 'service', 'booking', 'balance', 'deposit', 'handover', 'other'];
const RETURNED_ITEMS = ['deposit', 'refund', 'other'];
const num = { type: 'number' };
const cur = { type: 'string', enum: CURRENCIES };
const money = obj({ amount: num, currency: cur });

const SCHEMA = obj({
  isReport: { type: 'boolean' },
  date: str,
  vault: num,
  income: { type: 'array', items: obj({
    vehicle: str, plate: str, item: { type: 'string', enum: INCOME_ITEMS }, text: str, amount: num, currency: cur,
    method: { type: 'string', enum: ['cash', 'transfer', 'unknown'] }, inCashColumn: { type: 'boolean' }
  }) },
  returned: { type: 'array', items: obj({ vehicle: str, plate: str, item: { type: 'string', enum: RETURNED_ITEMS }, text: str, amount: num, currency: cur, inCashColumn: { type: 'boolean' } }) },
  expenses: { type: 'array', items: obj({ category: str, vehicle: str, plate: str, text: str, amount: num, currency: cur }) },
  totals: obj({ incomeThb: num, incomeForeign: { type: 'array', items: money }, returnedThb: num, expensesThb: num, closingThb: num }),
  foreignCash: { type: 'array', items: money },
  unsure: { type: 'array', items: str }
});

const SYSTEM = `You read the daily cash report of a scooter, motorbike and car rental company in Phuket, Thailand. The accountant posts it every day, usually as a photo of a spreadsheet titled «Daily Report».

Layout of the sheet:
- Top: the report date (M/D/YYYY, e.g. 11/29/2026) and «Vault» — THB cash in the office vault at the start of the day.
- Income (left): blocks per vehicle — a vehicle name with its plate number in brackets, e.g. «TRIUMF BOBER (3194)», «Rebel500(5813)», «MGHS(4198)» — then money lines: Rent, Deposit, Delivery, Pick up, Extension, Helmet, Booking received, Left amount and so on. An amount stands either in the THB cash column to the right (cash put into the vault; this column is summed) or inside the label itself (e.g. «Deposit 600 USD», «Rent 250 EUR», «Booking received 15,000 THB», «Rent +delivery +child seat 2,798 USDT», «(Customer transfer)») — those are foreign cash or money that did not go into the THB cash column. Lines like «Cash from Jackie» bring cash into the vault without being income.
- Returned (middle): money given back — usually a deposit, with the vehicle above it.
- Expenses (right): grouped under headings (Fuel, Taxi, Car wash, Workshop, Fix office…), each line a vehicle or a description and a THB amount. A vehicle line without an amount followed by a description line with the amount is ONE expense (vehicle + description).
- Bottom: the sum line (foreign currency sums of income, the THB income sum INCLUDING the vault, the returned sum, the expenses sum), «Total» — THB cash in the vault at the end of the day, and below it the foreign cash kept in the vault (e.g. «700 EUR», «3,900 USD»).

Fill the JSON:
- isReport: false if this is not such a daily cash report (then leave the rest empty or zero).
- date: the report date as YYYY-MM-DD ("" if not shown).
- vault: the opening THB cash.
- income: one entry per money line. vehicle — the vehicle name as written ("" if none); plate — the digits in brackets ("" if none); item:
  rent (rent payment, also «Rent +delivery…» combined), extension, delivery (delivery fee), pickup (pick-up fee), helmet, child_seat, service (other paid extras: fuel, overtime, cleaning, damage), booking (booking prepayment received), balance (the rest of a payment collected now, e.g. «Left amount»), deposit (security deposit), handover (cash brought into the vault that is not income, e.g. «Cash from <name>»), other;
  text — the line as written; amount and currency; method — "transfer" if the line says transfer, bank or customer transfer, or the currency is USDT; "cash" if it is in the THB cash column or foreign cash; else "unknown"; inCashColumn — true when the amount stands in the summed THB cash column.
- returned: item deposit (deposit back to a client), refund (rent money back), other; inCashColumn as above.
- expenses: category — the heading as written; vehicle, plate (digits, "" if none); text — what was paid (e.g. «Engine oil + sensor O2», «Water bill», «Child seat»); amount; currency (THB unless shown).
- totals: incomeThb (the THB sum line, including the vault), incomeForeign (foreign currency sums of the income column), returnedThb, expensesThb, closingThb («Total»).
- foreignCash: foreign currency held in the vault at the end (bottom right).
- unsure: short notes in Russian about anything unreadable or ambiguous ([] if none).
Amounts are plain numbers without separators; use 0 when a number is absent. Read every line — do not skip any.`;

function contentOf(row) {
  const caption = row.text ? `\nMessage text: ${row.text.slice(0, 2000)}` : '';
  if (!row.file) return [{ type: 'text', text: `The report as text:\n${row.text}` }];
  const buffer = fs.readFileSync(path.join(DIR, row.file));
  if (row.mime.startsWith('image/')) {
    return [{ type: 'image', source: { type: 'base64', media_type: row.mime, data: buffer.toString('base64') } }, { type: 'text', text: `Read this daily report.${caption}` }];
  }
  if (row.mime === 'application/pdf') {
    return [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: buffer.toString('base64') } }, { type: 'text', text: `Read this daily report.${caption}` }];
  }
  // Таблица: первый лист строками (ячейки через «|»)
  const lines = row.mime === 'text/csv'
    ? buffer.toString('utf8').split(/\r?\n/).slice(0, 400)
    : readFirstSheet(buffer).slice(0, 400).map((r) => r.map((c) => (c === null ? '' : String(c))).join(' | '));
  return [{ type: 'text', text: `The report as a spreadsheet (one row per line, cells separated by «|»):\n${lines.join('\n')}${caption}` }];
}

let chain = Promise.resolve();
const queued = new Set();
function queueParse(id) {
  if (queued.has(id)) return;
  queued.add(id);
  chain = chain.then(() => parse(id)).catch((err) => console.error('Finance report parse failed:', err.message)).finally(() => queued.delete(id));
}

async function parse(id) {
  const row = q.one.get(id);
  if (!row || row.status !== 'pending') return;
  try {
    const { result, model, usd } = await askStructured({ system: SYSTEM, schema: SCHEMA, content: contentOf(row), purpose: 'finance_report', staff: null, effort: 'medium' });
    const day = /^\d{4}-\d{2}-\d{2}$/.test(result.date) ? result.date : bangkokDay(Date.parse(row.ts));
    q.setParsed.run(result.isReport ? 'parsed' : 'not_report', result.isReport ? day : null, JSON.stringify(result), model, usd, new Date().toISOString(), id);
    console.log(`Finance report #${id}: ${result.isReport ? `day ${day}, ${result.income.length} income, ${result.expenses.length} expense lines` : 'not a report'}`);
  } catch (err) {
    const code = err instanceof AiError ? err.code : 'failed';
    q.setStatus.run('error', code, id);
    console.error(`Finance report #${id} failed: ${err.message}`);
  }
}

/** После перезапуска — дочитать то, что не успели */
export function startFinBot() {
  for (const r of q.pending.all()) queueParse(r.id);
}

/* ------------------------------------------------------------ Сверка */

const REVENUE_ITEMS = new Set(['rent', 'extension', 'delivery', 'pickup', 'helmet', 'child_seat', 'service', 'other']);

/** Отчёт бухгалтера → суммы дня в батах и по машинам */
function accountantFigures(data, rates) {
  const thb = (x) => (x.currency === 'THB' ? x.amount : x.amount * (rates[x.currency] || 0));
  const sum = { revenue: 0, prepaid: 0, depositsIn: 0, depositsOut: 0, refunds: 0, expenses: 0, handover: 0, unknownCurrency: 0 };
  const plates = new Map();
  const plate = (p, vehicle) => {
    const key = digits(p);
    if (!key) return null;
    return plates.get(key) || plates.set(key, { plate: key, vehicle: vehicle || '', revenue: 0, prepaid: 0, deposit: 0, returned: 0, lines: [] }).get(key);
  };
  for (const x of data.income || []) {
    if (x.currency === 'other') { sum.unknownCurrency++; continue; }
    const v = thb(x);
    const p = plate(x.plate, x.vehicle);
    if (REVENUE_ITEMS.has(x.item)) { sum.revenue += v; if (p) p.revenue += v; }
    else if (x.item === 'booking') { sum.prepaid += v; if (p) p.prepaid += v; }
    else if (x.item === 'deposit') { sum.depositsIn += v; if (p) p.deposit += v; }
    else if (x.item === 'handover') sum.handover += v;
    if (p) p.lines.push(x.text || `${x.item} ${x.amount} ${x.currency}`);
  }
  for (const x of data.returned || []) {
    if (x.currency === 'other') { sum.unknownCurrency++; continue; }
    const v = thb(x);
    const p = plate(x.plate, x.vehicle);
    if (x.item === 'refund') sum.refunds += v; else sum.depositsOut += v;
    if (p) { p.returned += v; p.lines.push(`↩ ${x.text || `${x.amount} ${x.currency}`}`); }
  }
  for (const x of data.expenses || []) sum.expenses += x.currency === 'other' ? 0 : thb(x);
  return { sum, plates };
}

/** Проверка самого отчёта: суммы строк и итогов, касса на начало = итог прошлого дня */
function selfCheck(data, prev) {
  const issues = [];
  const near = (a, b) => Math.abs(a - b) <= 1;
  const t = data.totals || {};
  const cashIn = (data.income || []).filter((x) => x.inCashColumn && x.currency === 'THB').reduce((s, x) => s + x.amount, 0);
  const cashOut = (data.returned || []).filter((x) => x.currency === 'THB').reduce((s, x) => s + x.amount, 0);
  const spent = (data.expenses || []).filter((x) => x.currency === 'THB').reduce((s, x) => s + x.amount, 0);
  if (t.incomeThb && !near(data.vault + cashIn, t.incomeThb)) issues.push({ code: 'income_sum', expected: round(data.vault + cashIn), actual: round(t.incomeThb) });
  if (t.expensesThb && !near(spent, t.expensesThb)) issues.push({ code: 'expenses_sum', expected: round(spent), actual: round(t.expensesThb) });
  if (t.returnedThb && !near(cashOut, t.returnedThb)) issues.push({ code: 'returned_sum', expected: round(cashOut), actual: round(t.returnedThb) });
  if (t.closingThb && t.incomeThb && !near(t.incomeThb - (t.returnedThb || 0) - (t.expensesThb || 0), t.closingThb)) {
    issues.push({ code: 'closing', expected: round(t.incomeThb - (t.returnedThb || 0) - (t.expensesThb || 0)), actual: round(t.closingThb) });
  }
  const prevClosing = prev?.totals?.closingThb;
  if (prevClosing && data.vault && !near(prevClosing, data.vault)) issues.push({ code: 'vault_chain', expected: round(prevClosing), actual: round(data.vault), day: prev.date || null });
  return issues;
}

const tolerance = (a, b) => Math.max(150, Math.max(Math.abs(a), Math.abs(b)) * 0.03);
const close = (a, b) => Math.abs(a - b) <= tolerance(a, b);

/** Портал за день по машинам: из операций «Финансов» */
function portalPlates(ops) {
  const plates = new Map();
  for (const o of ops) {
    const share = o.plates.length || 1;
    for (const p of o.plates.length ? o.plates : ['']) {
      const key = digits(p);
      if (!key) continue;
      const x = plates.get(key) || plates.set(key, { plate: key, revenue: 0, prepaid: 0, deposit: 0, returned: 0, ops: [] }).get(key);
      x.revenue += o.revenue / share;
      x.prepaid += o.prepaid / share;
      x.deposit += o.deposit / share;
      x.returned += o.out / share;
      x.ops.push({ id: o.id, kind: o.kind, at: o.at, portal: o.portal });
    }
  }
  return plates;
}

/**
 * Сверка за дни [from, to]: по каждому дню — отчёт бухгалтера (последний за день),
 * итоги «бухгалтер / портал / разница», машины и проверка самого отчёта.
 */
export function reconcile({ from, to }, now = Date.now()) {
  const { rates } = currentRates();
  const reports = q.inDays.all(addDays(from, -1), to);
  const byDay = new Map();
  for (const r of reports) byDay.set(r.day, r); // последний по времени — главный
  const portal = new Map(moneyByDay({ from: addDays(from, -1), to: addDays(to, 1) }, now).map((d) => [d.day, d]));
  const names = new Map(listVehicles().map((v) => [digits(v.plate), v.clientModel || `${v.brand} ${v.model}`.trim()]));
  const firstReport = q.firstDay.get()?.d || null;
  const days = [];
  for (let d = to; d >= from; d = addDays(d, -1)) {
    const r = byDay.get(d);
    const p = portal.get(d) || { revenue: 0, prepaid: 0, depositsIn: 0, depositsOut: 0, expenses: 0, expensesAll: 0, ops: [] };
    if (!r) {
      // Дни до первого отчёта — не ошибка (бот ещё не читал группу)
      if (firstReport && d >= firstReport && d < bangkokDay(now)) days.push({ day: d, status: 'no_report', portal: { revenue: p.revenue, expenses: p.expensesAll } });
      continue;
    }
    const data = JSON.parse(r.data || '{}');
    const prev = byDay.get(addDays(d, -1));
    const { sum, plates } = accountantFigures(data, rates);
    const totals = [
      ['revenue', sum.revenue, p.revenue],
      ['prepaid', sum.prepaid, p.prepaid],
      ['depositsIn', sum.depositsIn, p.depositsIn],
      ['depositsOut', sum.depositsOut, p.depositsOut],
      ['expenses', sum.expenses, p.expensesAll]
    ].map(([key, acc, por]) => ({ key, accountant: round(acc), portal: round(por), diff: round(acc - por), ok: close(acc, por) }));
    // Машины: у бухгалтера — у портала; не нашли в этот день — смотрим соседние (отчёт в группе написали позже)
    const mine = portalPlates(p.ops);
    const near = portalPlates([...(portal.get(addDays(d, -1))?.ops || []), ...(portal.get(addDays(d, 1))?.ops || [])]);
    const vehicles = [];
    for (const a of plates.values()) {
      const b = mine.get(a.plate);
      const row = {
        plate: a.plate, name: a.vehicle || names.get(a.plate) || '', lines: a.lines,
        accountant: { revenue: round(a.revenue), prepaid: round(a.prepaid), deposit: round(a.deposit), returned: round(a.returned) },
        portal: b ? { revenue: round(b.revenue), prepaid: round(b.prepaid), deposit: round(b.deposit), returned: round(b.returned) } : null
      };
      if (!b) row.status = near.has(a.plate) ? 'other_day' : 'not_in_portal';
      else row.status = close(a.revenue + a.prepaid, b.revenue + b.prepaid) && close(a.deposit, b.deposit) && close(a.returned, b.returned) ? 'ok' : 'diff';
      vehicles.push(row);
    }
    for (const b of mine.values()) {
      if (plates.has(b.plate) || !(b.revenue || b.prepaid || b.deposit || b.returned)) continue;
      vehicles.push({ plate: b.plate, name: names.get(b.plate) || '', lines: [], accountant: null,
        portal: { revenue: round(b.revenue), prepaid: round(b.prepaid), deposit: round(b.deposit), returned: round(b.returned) }, status: 'not_in_report' });
    }
    const order = { not_in_portal: 0, diff: 1, not_in_report: 2, other_day: 3, ok: 4 };
    vehicles.sort((x, y) => order[x.status] - order[y.status] || x.plate.localeCompare(y.plate));
    const self = selfCheck(data, prev ? JSON.parse(prev.data || '{}') : null);
    const bad = totals.some((x) => !x.ok) || vehicles.some((v) => ['not_in_portal', 'diff', 'not_in_report'].includes(v.status)) || self.length > 0;
    days.push({
      day: d, status: bad ? 'diff' : 'ok', totals, vehicles, self,
      report: {
        id: r.id, at: r.ts, author: r.author_name || (r.author ? `+${r.author}` : null) || r.by, source: r.source, file: Boolean(r.file),
        vault: round(data.vault), closing: round(data.totals?.closingThb), foreign: data.foreignCash || [], handover: round(sum.handover),
        unsure: data.unsure || [], counts: { income: (data.income || []).length, returned: (data.returned || []).length, expenses: (data.expenses || []).length },
        expenses: (data.expenses || []).map((x) => ({ category: x.category, text: [x.vehicle, x.plate && `(${x.plate})`, x.text].filter(Boolean).join(' '), amount: x.amount, currency: x.currency }))
      }
    });
  }
  return { days, firstReport, rates: { USD: rates.USD, EUR: rates.EUR, USDT: rates.USDT } };
}

/** Последние сообщения группы (для журнала бота): что пришло и что с ним стало */
export function finMessages(limit = 50) {
  return q.recent.all(Math.min(200, limit)).map((r) => ({
    id: r.id, at: r.ts, source: r.source, author: r.author_name || (r.author ? `+${r.author}` : null) || r.by, kind: r.kind, text: (r.text || '').slice(0, 300),
    status: r.status, day: r.day, error: r.error, file: Boolean(r.file), model: r.model, usd: r.usd
  }));
}

/* ------------------------------------------------------------- Портал */

export function reportFile(id) {
  const r = q.one.get(Number(id) || 0);
  if (!r?.file) return null;
  const full = path.join(DIR, r.file);
  return fs.existsSync(full) ? { path: full, mime: r.mime } : null;
}

/** Загрузить отчёт вручную (фото/PDF/таблица как data: URL) — разбор сразу в очередь */
export function uploadReport({ file, name, note }, staff) {
  const m = /^data:([\w.+/-]+);base64,(.+)$/s.exec(String(file || ''));
  if (!m) throw new HttpError(400, 'bad_file');
  const mime = m[1].toLowerCase();
  if (!EXT[mime]) throw new HttpError(400, 'bad_file');
  const buffer = Buffer.from(m[2], 'base64');
  if (!buffer.length || buffer.length > MAX_MEDIA_BYTES) throw new HttpError(400, 'bad_file');
  const id = `up:${crypto.randomUUID()}`;
  const row = storeMessage({ id, ts: new Date().toISOString(), text: String(note || '').slice(0, 500), kind: mime.startsWith('image/') ? 'image' : 'document', fileName: name }, 'upload', staff.name || staff.email);
  saveFile(row, buffer, mime);
  console.log(`Finance report #${row.id} uploaded by ${staff.email}`);
  return row.id;
}

/** Разобрать заново (после исправления отчёта или если ИИ ошибся) */
export function reparse(id) {
  const r = q.one.get(Number(id) || 0);
  if (!r || (!r.file && !r.text)) throw new HttpError(404, 'not_found');
  q.setStatus.run('pending', null, r.id);
  queueParse(r.id);
}

/** Не отчёт (или вернуть в отчёты) */
export function setIgnored(id, ignored) {
  const r = q.one.get(Number(id) || 0);
  if (!r) throw new HttpError(404, 'not_found');
  if (ignored) q.setStatus.run('ignored', null, r.id);
  else { q.setStatus.run('pending', null, r.id); queueParse(r.id); }
}

/** Есть ли что разбирать прямо сейчас (портал показывает «разбирается…») */
export const parsing = () => queued.size;
