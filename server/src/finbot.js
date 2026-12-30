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

import { digits } from './util.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as db from './db.js';
import { config } from './config.js';
import { HttpError, sendJson, readJson, readBody } from './http.js';
import { askStructured, AiError } from './ai/claude.js';
import { AI_WAIT_CODES } from './ai/codes.js';
import { obj, str } from './ai/recognize.js';
import { moneyByDay, currentRates, cashNotesBetween } from './finance.js';
import { portalExpensesBetween } from './operations.js';
import { offDesk } from './accounts.js';
import { listVehicles } from './fleetStore.js';
import { reportItem } from './incomeNature.js';
import { readFirstSheet } from './xlsx.js';

const DIR = path.join(config.dataDir, 'finance');
const MAX_MESSAGE_BYTES = 64 * 1024;
const MAX_MEDIA_BYTES = 15 * 1024 * 1024;
const DAY_MS = 86400000;
const BANGKOK_MS = 7 * 3600000;
const bangkokDay = (ms) => new Date(ms + BANGKOK_MS).toISOString().slice(0, 10);
const addDays = (day, n) => bangkokDay(Date.parse(`${day}T12:00:00+07:00`) + n * DAY_MS);
const round = (n) => Math.round(Number(n) || 0);

const q = {
  insert: db.raw.prepare(`INSERT OR IGNORE INTO fin_reports (message_id, source, ts, author, author_name, text, kind, file_name, status, by)
    VALUES (:message_id, :source, :ts, :author, :author_name, :text, :kind, :file_name, :status, :by)`),
  byMessage: db.raw.prepare('SELECT * FROM fin_reports WHERE message_id = ?'),
  one: db.raw.prepare('SELECT * FROM fin_reports WHERE id = ?'),
  setFile: db.raw.prepare("UPDATE fin_reports SET file = ?, mime = ?, status = 'pending', error = NULL WHERE id = ?"),
  setStatus: db.raw.prepare('UPDATE fin_reports SET status = ?, error = ? WHERE id = ?'),
  setParsed: db.raw.prepare('UPDATE fin_reports SET status = ?, day = ?, data = ?, error = NULL, model = ?, usd = ?, parsed_at = ? WHERE id = ?'),
  pending: db.raw.prepare("SELECT id FROM fin_reports WHERE status = 'pending' ORDER BY id"),
  // Журнал бота — только сообщения группы и загрузки; Daily Report из портала (source 'portal') — не сообщение
  recent: db.raw.prepare("SELECT * FROM fin_reports WHERE source != 'portal' ORDER BY ts DESC, id DESC LIMIT ?"),
  // Последний за день — главный; Daily Report из портала (message_id 'daily:…') главнее фото отчёта
  inDays: db.raw.prepare(`SELECT * FROM fin_reports WHERE status = 'parsed' AND day >= ? AND day <= ?
    ORDER BY CASE WHEN message_id LIKE 'daily:%' THEN 1 ELSE 0 END, ts, id`),
  firstDay: db.raw.prepare("SELECT MIN(day) d FROM fin_reports WHERE status = 'parsed'"),
  lastReport: db.raw.prepare(`SELECT * FROM fin_reports WHERE status = 'parsed'
    ORDER BY day DESC, CASE WHEN message_id LIKE 'daily:%' THEN 1 ELSE 0 END DESC, ts DESC, id DESC LIMIT 1`),
  putDaily: db.raw.prepare(`INSERT INTO fin_reports (message_id, source, ts, author_name, text, kind, status, day, data, parsed_at, by)
    VALUES (:message_id, 'portal', :ts, :author_name, '', 'daily', 'parsed', :day, :data, :ts, :by)
    ON CONFLICT(message_id) DO UPDATE SET ts = excluded.ts, author_name = excluded.author_name, status = 'parsed', day = excluded.day,
      data = excluded.data, parsed_at = excluded.parsed_at, by = excluded.by, error = NULL`),
  parsedOfDay: db.raw.prepare("SELECT id FROM fin_reports WHERE status = 'parsed' AND day = ? AND message_id NOT LIKE 'daily:%' LIMIT 1"),
  reportDays: db.raw.prepare("SELECT DISTINCT day FROM fin_reports WHERE status = 'parsed' AND day >= ? AND day <= ? ORDER BY day")
};

/* ------------------------------------------------ Сообщения из группы */

// Похоже на отчёт текстом (без фото): цифры и слова отчёта кассы
const REPORT_TEXT = /(income|expense|vault|total|returned|daily report|выручк|расход|касса)/i;
const portalReport = (text) => String(text || '').includes('[portal ');

function storeMessage(body, source = 'wa', by = null) {
  const kind = ['image', 'document'].includes(body.kind) ? body.kind : 'text';
  const text = String(body.text || '').slice(0, 20000);
  // Деньги из портала (бот пишет их с меткой «[portal …]», у фото — подписью) — не отчёт кассы, не разбираем
  const status = portalReport(text) ? 'note'
    : kind !== 'text' ? 'waiting_file' : text.length > 40 && REPORT_TEXT.test(text) && /\d/.test(text) ? 'pending' : 'note';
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
    // Чек к расходу из портала — фото не храним и не разбираем
    if (portalReport(row.text)) return sendJson(res, 200, { ok: true, portal: true });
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

// Анкета отчёта — для «Проверить ИИ» в «Настройках»
export { SCHEMA as FINBOT_SCHEMA };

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
    // ИИ не может читать, пока не поправят (кончились деньги, лимит, выключен) — отчёт ждёт в очереди
    if (AI_WAIT_CODES.includes(code)) return;
    q.setStatus.run('error', code, id);
    console.error(`Finance report #${id} failed: ${err.message}`);
  }
}

const RETRY_MS = 10 * 60000;
/** После перезапуска и раз в 10 минут — дочитать то, что не успели (ИИ был недоступен) */
export function startFinBot() {
  const tick = () => { for (const r of q.pending.all()) queueParse(r.id); };
  tick();
  setInterval(tick, RETRY_MS).unref();
}

/* ------------------------------------------------------------ Сверка */

// Не через кассу: перевод, а в старых отчётах (до 8 декабря) — ещё и сумма вне колонки кассы без пометки «наличные».
// Доллары, евро и фунты в колонку батов не попадают, но это наличные
const NOT_CASH = new Set(['THB', 'RUB', 'USDT']);
const byTransfer = (x) => !x.inCashColumn && (x.method === 'transfer' || (x.method === 'unknown' && x.inCashColumn === false && NOT_CASH.has(x.currency)));
const REVENUE_ITEMS = new Set(['rent', 'extension', 'delivery', 'pickup', 'helmet', 'child_seat', 'service', 'balance', 'other']);

/**
 * Отчёт бухгалтера → суммы дня в батах и по машинам. Переводы (не в колонке кассы) — отдельно: сверяем наличные
 * с наличными (moneyWays.js).
 */
export function accountantFigures(data, rates) {
  const thb = (x) => (x.currency === 'THB' ? x.amount : x.amount * (rates[x.currency] || 0));
  const sum = { revenue: 0, prepaid: 0, depositsIn: 0, depositsOut: 0, refunds: 0, expenses: 0, handover: 0, sold: 0, transfers: 0, unknownCurrency: 0 };
  const transfers = [];
  const plates = new Map();
  const plate = (p, vehicle) => {
    const key = digits(p);
    if (!key) return null;
    return plates.get(key) || plates.set(key, { plate: key, vehicle: vehicle || '', revenue: 0, prepaid: 0, deposit: 0, returned: 0, lines: [], sums: [] }).get(key);
  };
  for (const x of data.income || []) {
    if (x.currency === 'other') { sum.unknownCurrency++; continue; }
    const v = thb(x);
    // Продажа техники и свои деньги со счёта — не выручка, как и в портале; к машинам дня не относятся
    let item = reportItem(x);
    // Остаток («Left amount»): за залог — это залог; рядом с полной ценой той же машины — уже внутри неё
    if (item === 'balance' && /deposit|залог/i.test(x.text || '')) item = 'deposit';
    if (item === 'balance' && (data.income || []).some((y) => y !== x && y.item === 'rent' && digits(y.plate) === digits(x.plate) && y.amount >= x.amount)) continue;
    if (item === 'sale') { sum.sold += v; continue; }
    if (item === 'handover') { sum.handover += v; continue; }
    if (byTransfer(x)) {
      sum.transfers += v;
      transfers.push({ plate: digits(x.plate) || null, vehicle: x.vehicle || '', thb: round(v), text: x.text || `${x.item} ${x.amount} ${x.currency}` });
      continue;
    }
    const p = plate(x.plate, x.vehicle);
    if (REVENUE_ITEMS.has(item)) { sum.revenue += v; if (p) p.revenue += v; }
    else if (item === 'booking') { sum.prepaid += v; if (p) p.prepaid += v; }
    else if (item === 'deposit') { sum.depositsIn += v; if (p) p.deposit += v; }
    if (!p) continue;
    p.lines.push(x.text || `${x.item} ${x.amount} ${x.currency}`);
    // Каждая оплата аренды и брони отдельно: за один день на машине бывают деньги двух клиентов
    if (REVENUE_ITEMS.has(item) || item === 'booking') p.sums.push({ thb: v, prepaid: item === 'booking', foreign: x.currency !== 'THB', text: x.text || `${x.item} ${x.amount} ${x.currency}` });
  }
  for (const x of data.returned || []) {
    if (x.currency === 'other') { sum.unknownCurrency++; continue; }
    const v = thb(x);
    const p = plate(x.plate, x.vehicle);
    if (x.item === 'refund') sum.refunds += v; else sum.depositsOut += v;
    if (p) { p.returned += v; p.lines.push(`↩ ${x.text || `${x.amount} ${x.currency}`}`); }
  }
  for (const x of data.expenses || []) sum.expenses += x.currency === 'other' ? 0 : thb(x);
  return { sum, plates, transfers };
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

const sums = (x) => ({ revenue: round(x.revenue), prepaid: round(x.prepaid), deposit: round(x.deposit), returned: round(x.returned) });
const sameMoney = (a, b) => close(a.revenue + a.prepaid, b.revenue + b.prepaid) && close(a.deposit, b.deposit) && close(a.returned, b.returned);
const hasMoney = (x) => Boolean(x && (x.revenue || x.prepaid || x.deposit || x.returned));
const normName = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const similarName = (a, b) => { const x = normName(a), y = normName(b); return x.length >= 3 && y.length >= 3 && (x.includes(y) || y.includes(x)); };
/** Расстояние между номерами (сколько цифр поправить): 7376 → 7037 = 2 */
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return d[a.length][b.length];
}

/**
 * Машины дня: у бухгалтера (acc: госномер → суммы) и в портале (операции дня).
 * Отчёт группы про несколько машин — одной строкой (суммы не делим); опечатка в номере
 * (те же деньги, номер отличается на 1–2 цифры или та же модель) — одной строкой «опечатка?»;
 * не нашли в этот день — смотрим соседние дни (у бухгалтера и в портале).
 */
function compareVehicles(acc, ops, { nearOps, nearAcc, names }) {
  const clusters = [];
  for (const o of ops) {
    const plates = [...new Set((o.plates || []).map(digits).filter(Boolean))];
    if (!plates.length) continue;
    const hit = clusters.filter((c) => plates.some((p) => c.plates.has(p)));
    let c = hit[0];
    if (!c) { c = { plates: new Set(), revenue: 0, prepaid: 0, deposit: 0, returned: 0, ops: [] }; clusters.push(c); }
    for (const other of hit.slice(1)) {
      for (const p of other.plates) c.plates.add(p);
      for (const k of ['revenue', 'prepaid', 'deposit', 'returned']) c[k] += other[k];
      c.ops.push(...other.ops);
      clusters.splice(clusters.indexOf(other), 1);
    }
    for (const p of plates) c.plates.add(p);
    c.revenue += o.revenue; c.prepaid += o.prepaid; c.deposit += o.deposit; c.returned += o.out;
    c.ops.push(o.id);
  }
  const nearPortal = new Set(nearOps.flatMap((o) => (o.plates || []).map(digits)));
  const used = new Set();
  const rows = [];
  for (const c of clusters) {
    const plates = [...c.plates];
    const mine = plates.filter((p) => acc.has(p));
    if (!hasMoney(c) && !mine.length) continue;
    mine.forEach((p) => used.add(p));
    const a = mine.length ? mine.reduce((t, p) => { const x = acc.get(p); return { revenue: t.revenue + x.revenue, prepaid: t.prepaid + x.prepaid, deposit: t.deposit + x.deposit, returned: t.returned + x.returned }; },
      { revenue: 0, prepaid: 0, deposit: 0, returned: 0 }) : null;
    const row = {
      plate: plates.join(' + '), plates, name: plates.map((p) => acc.get(p)?.vehicle || names.get(p) || '').filter(Boolean).join(' + '),
      lines: mine.flatMap((p) => acc.get(p).lines), accountant: a ? sums(a) : null, portal: sums(c), ops: c.ops, combined: plates.length > 1
    };
    if (!a) row.status = plates.some((p) => nearAcc.has(p)) ? 'other_day' : 'not_in_report';
    else row.status = sameMoney(a, c) ? 'ok' : 'diff';
    rows.push(row);
  }
  for (const x of acc.values()) {
    if (used.has(x.plate)) continue;
    rows.push({ plate: x.plate, plates: [x.plate], name: x.vehicle || names.get(x.plate) || '', lines: x.lines, accountant: sums(x), portal: null, ops: [],
      status: nearPortal.has(x.plate) ? 'other_day' : 'not_in_portal' });
  }
  // Опечатка в номере: у бухгалтера «нет в портале», в портале «нет у бухгалтера», деньги те же
  for (const r of rows.filter((x) => x.status === 'not_in_portal')) {
    const twin = rows.find((y) => y.status === 'not_in_report' && y.plates.length === 1 && hasMoney(r.accountant) && sameMoney(r.accountant, y.portal)
      && (editDistance(r.plate, y.plate) <= 2 || similarName(r.name, y.name)));
    if (!twin) continue;
    Object.assign(r, { status: 'plate_typo', otherPlate: twin.plate, plates: [r.plate, twin.plate], portal: twin.portal, ops: twin.ops, portalName: twin.name });
    rows.splice(rows.indexOf(twin), 1);
  }
  const order = { not_in_portal: 0, diff: 1, not_in_report: 2, plate_typo: 3, other_day: 4, ok: 5 };
  return rows.sort((x, y) => order[x.status] - order[y.status] || x.plate.localeCompare(y.plate));
}

const reportOf = (r, data, sum) => ({
  id: r.id, at: r.ts, author: r.author_name || (r.author ? `+${r.author}` : null) || r.by, source: r.source, file: Boolean(r.file),
  vault: round(data.vault), closing: round(data.totals?.closingThb), foreign: data.foreignCash || [], handover: round(sum.handover),
  unsure: data.unsure || [], counts: { income: (data.income || []).length, returned: (data.returned || []).length, expenses: (data.expenses || []).length },
  expenses: (data.expenses || []).map((x) => ({ category: x.category, text: [x.vehicle, x.plate && `(${x.plate})`, x.text].filter(Boolean).join(' '), amount: x.amount, currency: x.currency }))
});

// Отчёт группы бывает на неделю позже денег у бухгалтера (склейка moneyTwins.js) — смотрим вперёд
const LATE_DAYS = 8;

/** Наличные операций по дням кассы, а рядом — что прошло мимо неё: { cash: Map(day → [op]), off: Map(day → { transfer, early, debt }) } */
function cashByDay(list) {
  const cash = new Map();
  const off = new Map();
  const at = (map, day, empty) => map.get(day) || map.set(day, empty()).get(day);
  for (const o of list) {
    const own = bangkokDay(Date.parse(o.at));
    const byKey = new Map(); // день и машины → наличная часть операции
    const part = (day, plates) => {
      const k = `${day}|${plates.join('+')}`;
      return byKey.get(k) || byKey.set(k, { day, op: { id: o.id, plates, revenue: 0, prepaid: 0, deposit: 0, out: 0 } }).get(k);
    };
    const plates = (o.plates || []).map(digits).filter(Boolean);
    if (o.out) part(own, plates).op.out += o.out;
    for (const w of o.ways || []) {
      if (w.way === 'cash') { part(w.day, w.plates).op[w.key] += w.thb; continue; }
      const box = at(off, w.day, () => ({ transfer: [], early: [], debt: [] }))[w.way];
      const same = box.find((x) => x.id === o.id && x.account === w.account && x.currency === w.currency);
      if (same) same.thb += w.thb;
      else box.push({ id: o.id, at: o.at, kind: o.kind, plates: w.plates, thb: w.thb, ...(w.account ? { account: w.account, currency: w.currency, amount: w.amount || null, paid: w.paid || w.currency, who: w.who || null } : {}) });
    }
    for (const x of byKey.values()) at(cash, x.day, () => []).push(x.op);
  }
  return { cash, off };
}

/**
 * Сверка за дни [from, to]: по каждому дню — отчёт бухгалтера (последний за день),
 * итоги «бухгалтер / портал / разница», машины и проверка самого отчёта.
 * Выручка, предоплаты и залоги — только наличные с обеих сторон; ways — что прошло мимо кассы:
 * transfer (переводы по счетам), early (оплачено раньше, при брони), debt (клиент ещё должен).
 */
export function reconcile({ from, to }, now = Date.now()) {
  const { rates } = currentRates();
  const reports = q.inDays.all(addDays(from, -1), addDays(to, 1));
  const byDay = new Map();
  for (const r of reports) byDay.set(r.day, r); // последний по времени — главный
  const portal = new Map(moneyByDay({ from: addDays(from, -1), to: addDays(to, LATE_DAYS) }, now, { ways: true }).map((d) => [d.day, d]));
  const { cash, off } = cashByDay([...portal.values()].flatMap((d) => d.ops));
  const sumOf = (list, k) => (list || []).reduce((s, x) => s + x[k], 0);
  // Расходы со счетов Алексея («🏦 Счета») — мимо кассы бухгалтера, с её отчётом не сравниваем
  const aside = new Map();
  for (const e of portalExpensesBetween(Date.parse(`${from}T00:00:00+07:00`), Date.parse(`${to}T00:00:00+07:00`) + 86400000)) {
    if (offDesk(e)) { const d = bangkokDay(e.at); aside.set(d, (aside.get(d) || 0) + e.thb); }
  }
  const names = new Map(listVehicles().map((v) => [digits(v.plate), v.clientModel || `${v.brand} ${v.model}`.trim()]));
  const accOf = (day) => { const r = byDay.get(day); return r ? accountantFigures(JSON.parse(r.data || '{}'), rates).plates : new Map(); };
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
    const { sum, plates, transfers } = accountantFigures(data, rates);
    const ops = cash.get(d) || [];
    const totals = [
      ['revenue', sum.revenue, sumOf(ops, 'revenue')],
      ['prepaid', sum.prepaid, sumOf(ops, 'prepaid')],
      ['depositsIn', sum.depositsIn, sumOf(ops, 'deposit')],
      ['depositsOut', sum.depositsOut, p.depositsOut],
      ['expenses', sum.expenses, p.expensesAll - (aside.get(d) || 0)]
    ].map(([key, acc, por]) => ({ key, accountant: round(acc), portal: round(por), diff: round(acc - por), ok: close(acc, por) }));
    const vehicles = compareVehicles(plates, ops, {
      nearOps: [...(cash.get(addDays(d, -1)) || []), ...(cash.get(addDays(d, 1)) || [])],
      nearAcc: new Set([...accOf(addDays(d, -1)).keys(), ...accOf(addDays(d, 1)).keys()]),
      names
    });
    const self = selfCheck(data, prev ? JSON.parse(prev.data || '{}') : null);
    const bad = totals.some((x) => !x.ok) || vehicles.some((v) => ['not_in_portal', 'diff', 'not_in_report', 'plate_typo'].includes(v.status)) || self.length > 0;
    const way = off.get(d) || { transfer: [], early: [], debt: [] };
    const whole = (list) => list.map((x) => ({ ...x, thb: round(x.thb) })).filter((x) => x.thb).sort((x, y) => y.thb - x.thb);
    days.push({ day: d, status: bad ? 'diff' : 'ok', totals, vehicles, self, report: reportOf(r, data, sum),
      revenueAll: p.revenue, ways: { transfer: whole(way.transfer), early: whole(way.early), debt: whole(way.debt), accountant: transfers } });
  }
  return { days, firstReport, rates: { USD: rates.USD, EUR: rates.EUR, USDT: rates.USDT } };
}

/* ----------------------------------------------- Журнал денег за день */

// Статус строки машины в журнале (из сверки): есть в обоих, только в одном, суммы разные…
const ITEM_STATUS = { ok: 'ok', diff: 'diff', not_in_portal: 'only_acc', not_in_report: 'only_group', other_day: 'other_day', plate_typo: 'typo' };
const KIND_RU = { booking: 'Бронь', issue: 'Выдача', return: 'Возврат', extension: 'Продление', payment: 'Оплата', changed: 'Замена', pickup_task: 'Забрать' };
const ITEM_RU = { rent: 'аренда', extension: 'продление', delivery: 'доставка', pickup: 'забор', helmet: 'шлем', child_seat: 'детское кресло', service: 'услуга',
  booking: 'предоплата брони', balance: 'доплата', deposit: 'залог', handover: 'внесено в кассу', sale: 'продажа техники', other: 'другое', refund: 'возврат за аренду' };

/** Части денег операции для журнала: { cash, transfer, early, debt } в батах */
const waysSum = (ways) => {
  const out = {};
  for (const w of ways) out[w.way] = (out[w.way] || 0) + w.thb;
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, round(v)]).filter(([, v]) => v));
};
const NATURE_RU = { sale: 'Продажа техники', own: 'Свои деньги со счёта' };

/**
 * Все движения денег за день из обоих чатов: рабочая группа (отчёты с деньгами, «Expense:»,
 * сдача кассы, «＋ Операция» и чеки) и отчёт бухгалтера (строки прихода, возвратов, расходов).
 * feed — лентой по времени (строки бухгалтера — временем его отчёта); rows — парами.
 */
export function moneyJournal(day, now = Date.now()) {
  const { rates } = currentRates();
  const thb = (amount, currency) => round(currency === 'THB' ? amount : amount * (rates[currency] || 0));
  const rec = reconcile({ from: day, to: day }, now).days.find((x) => x.day === day && x.status !== 'no_report') || null;
  // Свои операции дня и поздние отчёты группы, чьи наличные бухгалтер записала в этот день
  const ops = moneyByDay({ from: day, to: addDays(day, LATE_DAYS) }, now, { ways: true })
    .flatMap((d) => (d.day === day ? d.ops : d.ops.filter((o) => o.ways.some((w) => w.way === 'cash' && w.day === day))));
  const a = Date.parse(`${day}T00:00:00+07:00`);
  const b = a + DAY_MS;
  const reports = q.inDays.all(day, day);
  const r = reports[reports.length - 1] || null;
  const data = r ? JSON.parse(r.data || '{}') : null;
  const plateStatus = new Map();
  for (const v of rec?.vehicles || []) for (const pl of v.plates || [v.plate]) plateStatus.set(pl, { status: ITEM_STATUS[v.status], row: v.plate });

  // Рабочая группа
  const group = [];
  for (const o of ops) {
    const plates = (o.plates || []).map(digits).filter(Boolean);
    const cash = o.ways.filter((w) => w.way === 'cash');
    const st = [...plates, ...cash.flatMap((w) => w.plates)].map((pl) => plateStatus.get(pl)).find(Boolean);
    // В кассе этих денег в этот день не было: перевод, оплата при брони, долг — или бухгалтер записала их другим днём
    const away = o.out || !o.ways.length ? null : !cash.length ? 'off_cash' : cash.some((w) => w.day === day) ? null : 'other_day';
    group.push({
      src: 'group', at: o.at, id: o.id, type: 'vehicle', kind: o.portal ? 'portal' : o.kind, title: o.nature ? NATURE_RU[o.nature] : KIND_RU[o.kind] || o.kind, plates, author: o.author, email: o.email || null,
      text: o.text, portal: o.portal, money: { revenue: o.revenue, prepaid: o.prepaid, deposit: o.deposit, returned: o.out, received: o.moneyIn },
      method: o.cash ? 'cash' : o.transfer ? 'transfer' : null, status: o.nature ? 'info' : !rec ? 'no_report' : away || st?.status || 'only_group', row: (!away && st?.row) || plates.join(' + '), ways: waysSum(o.ways),
      ...(rec && away === 'other_day' ? { cashDay: cash[0].day } : {})
    });
  }
  const groupExpenses = [];
  for (const n of cashNotesBetween(a, b)) {
    const it = { src: 'group', at: n.at, id: n.id, type: n.type === 'expense' ? 'expense' : 'handover', title: n.type === 'expense' ? 'Расход' : 'Сдача кассы',
      plates: n.plate ? [n.plate] : [], author: n.author, text: n.text, category: n.category, thb: n.thb, status: n.type === 'expense' ? null : 'info' };
    group.push(it);
    if (it.type === 'expense') groupExpenses.push(it);
  }
  for (const e of portalExpensesBetween(a, b)) {
    const it = { src: 'group', at: new Date(e.at).toISOString(), id: null, type: 'expense', title: 'Чек (＋ Операция)', portal: true, plates: e.plate ? [digits(e.plate)] : [],
      author: e.by, email: e.email || null, text: e.text, category: String(e.text || '').split(' — ')[0] || null, thb: round(e.thb), status: offDesk(e) ? 'off_cash' : null };
    group.push(it);
    if (!offDesk(e)) groupExpenses.push(it);
  }

  // Отчёт бухгалтера
  const acc = [];
  const accExpenses = [];
  if (r && data) {
    const at = r.ts;
    for (const x of data.income || []) {
      const item = reportItem(x);
      const pl = digits(x.plate);
      const st = pl ? plateStatus.get(pl) : null;
      acc.push({ src: 'acc', at, type: item === 'handover' ? 'handover' : 'vehicle', title: ITEM_RU[item] || item, vehicle: x.vehicle, plates: pl ? [pl] : [], text: x.text,
        amount: x.amount, currency: x.currency, thb: thb(x.amount, x.currency), method: x.method, inCash: x.inCashColumn,
        status: item === 'handover' || item === 'sale' ? 'info' : byTransfer(x) ? 'off_cash' : !pl ? 'info' : st?.status || 'only_acc', row: (!byTransfer(x) && st?.row) || pl });
    }
    for (const x of data.returned || []) {
      const pl = digits(x.plate);
      const st = pl ? plateStatus.get(pl) : null;
      acc.push({ src: 'acc', at, type: 'vehicle', title: { deposit: 'возврат залога', refund: 'возврат за аренду' }[x.item] || 'возврат', vehicle: x.vehicle, plates: pl ? [pl] : [], text: x.text,
        amount: x.amount, currency: x.currency, thb: thb(x.amount, x.currency), returned: true, status: pl ? st?.status || 'only_acc' : 'info', row: st?.row || pl });
    }
    for (const x of data.expenses || []) {
      const pl = digits(x.plate);
      const it = { src: 'acc', at, type: 'expense', title: 'Расход', category: x.category, vehicle: x.vehicle, plates: pl ? [pl] : [], text: x.text,
        amount: x.amount, currency: x.currency, thb: thb(x.amount, x.currency), status: null };
      acc.push(it);
      accExpenses.push(it);
    }
  }

  // Расходы: пара — та же сумма (и та же машина, если она указана в обоих)
  const pairs = [];
  const free = [...groupExpenses];
  for (const e of accExpenses) {
    const i = free.findIndex((g) => Math.abs(g.thb - e.thb) <= Math.max(1, e.thb * 0.01) && (!g.plates[0] || !e.plates[0] || g.plates[0] === e.plates[0]));
    if (i >= 0) {
      const g = free.splice(i, 1)[0];
      g.status = 'ok'; e.status = 'ok';
      g.row = e.row = `exp${pairs.length}`;
      pairs.push({ type: 'expense', key: e.row, status: 'ok', title: [e.category, e.vehicle].filter(Boolean).join(' · '), group: [g], acc: [e] });
    } else {
      e.status = 'only_acc';
      e.row = `exp${pairs.length}`;
      pairs.push({ type: 'expense', key: e.row, status: 'only_acc', title: [e.category, e.vehicle].filter(Boolean).join(' · '), group: [], acc: [e] });
    }
  }
  for (const g of free) {
    g.status = r ? 'only_group' : 'no_report';
    g.row = `exp${pairs.length}`;
    pairs.push({ type: 'expense', key: g.row, status: g.status, title: g.category || 'Расход', group: [g], acc: [] });
  }

  // Парами: машины (из сверки), потом расходы и прочее
  const rows = [];
  for (const v of rec?.vehicles || []) {
    rows.push({ type: 'vehicle', key: v.plate, status: ITEM_STATUS[v.status], title: v.name, plates: v.plates || [v.plate], otherPlate: v.otherPlate || null,
      group: group.filter((g) => g.type === 'vehicle' && g.row === v.plate), acc: acc.filter((x) => x.type === 'vehicle' && x.row === v.plate) });
  }
  if (!rec) {
    for (const g of group.filter((x) => x.type === 'vehicle')) rows.push({ type: 'vehicle', key: g.row, status: g.status, title: '', plates: g.plates, group: [g], acc: [] });
  }
  // Не расхождение: в кассе другим днём; мимо кассы — перевод, предоплата, долг
  const aside = (type, title, list) => { if (list.length) rows.push({ type, key: type, status: type === 'off' ? 'off_cash' : 'other_day', title, plates: [], group: list.filter((x) => x.src === 'group'), acc: list.filter((x) => x.src === 'acc') }); };
  const cars = rec ? [...group, ...acc].filter((x) => x.type === 'vehicle') : [];
  aside('other', 'В кассе другим днём', cars.filter((x) => x.status === 'other_day' && x.src === 'group' && !rows.some((r2) => r2.group.includes(x))));
  aside('off', 'Не через кассу', [...cars, ...group.filter((x) => x.type === 'expense')].filter((x) => x.status === 'off_cash'));
  rows.push(...pairs);
  const info = [...group, ...acc].filter((x) => x.type === 'handover' || (x.status === 'info' && x.type !== 'expense'));
  if (info.length) rows.push({ type: 'info', key: 'info', status: 'info', title: 'Внесено в кассу и сдача кассы', group: info.filter((x) => x.src === 'group'), acc: info.filter((x) => x.src === 'acc') });

  const feed = [...group, ...acc].sort((x, y) => x.at.localeCompare(y.at) || (x.src === y.src ? 0 : x.src === 'group' ? -1 : 1));
  return {
    day, today: bangkokDay(now), status: rec ? rec.status : r ? 'parsed' : 'no_report', totals: rec?.totals || null, ways: rec?.ways || null, self: rec?.self || [],
    report: r && data ? reportOf(r, data, accountantFigures(data, rates).sum) : null, feed, rows,
    counts: { group: group.length, acc: acc.length, diff: [...group, ...acc].filter((x) => ['diff', 'only_acc', 'only_group', 'typo'].includes(x.status)).length }
  };
}

/** Дни [from, to], за которые есть разобранный отчёт бухгалтера */
export const reportDaysBetween = (from, to) => q.reportDays.all(from, to).map((r) => r.day);

/** Последний разобранный отчёт бухгалтера за день: { id, at, author, data } или null (для «Закрытия дня») */
export function reportOfDay(day) {
  const list = q.inDays.all(day, day);
  const r = list[list.length - 1];
  if (!r) return null;
  let data = {};
  try { data = JSON.parse(r.data || '{}') || {}; } catch { /* битый разбор */ }
  return { id: r.id, day: r.day, at: r.ts, author: r.author_name || (r.author ? `+${r.author}` : null) || r.by, data };
}

/** Отчёты бухгалтера по дням [from, to] — последний за день: [{ day, data }] (залоги для «Закрытия дня») */
export function reportsBetween(from, to) {
  const byDay = new Map();
  for (const r of q.inDays.all(from, to)) byDay.set(r.day, r);
  return [...byDay.values()].map((r) => {
    let data = {};
    try { data = JSON.parse(r.data || '{}') || {}; } catch { /* битый разбор */ }
    return { day: r.day, data };
  });
}


/**
 * Касса по последнему отчёту бухгалтера: баты на конец дня и валюта в сейфе — по курсу сейчас.
 * { day, thb, foreign: [{ currency, amount, rate, thb }], total } или null
 */
export function latestVault() {
  const r = q.lastReport.get();
  if (!r) return null;
  const data = JSON.parse(r.data || '{}');
  const { rates } = currentRates();
  const thb = round(data.totals?.closingThb);
  const foreign = (data.foreignCash || []).filter((f) => f && f.amount > 0 && f.currency && f.currency !== 'THB')
    .map((f) => ({ currency: f.currency, amount: f.amount, rate: rates[f.currency] || null, thb: rates[f.currency] ? round(f.amount * rates[f.currency]) : null }));
  return { day: r.day, at: r.ts, thb, foreign, total: thb + foreign.reduce((t, f) => t + (f.thb || 0), 0) };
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

/**
 * Daily Report из портала (finDaily.js) — как разобранный отчёт дня: в той же форме, что разбор ИИ,
 * чтобы «Закрытие дня», сверка и касса брали его. Один на день (message_id 'daily:YYYY-MM-DD').
 */
export function putPortalReport(day, data, staff, at = new Date().toISOString()) {
  q.putDaily.run({ message_id: `daily:${day}`, ts: at, author_name: staff?.name || staff?.email || null, day, data: JSON.stringify(data), by: staff?.email || null });
}

/** Есть ли за день отчёт бухгалтера из группы или загрузки (не из портала) */
export const hasGroupReport = (day) => Boolean(q.parsedOfDay.get(day));

/** Есть ли что разбирать прямо сейчас (портал показывает «разбирается…») */
export const parsing = () => queued.size;
