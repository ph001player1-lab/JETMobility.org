/**
 * ============================================================================
 * 📚 Библиотека отчётов с верными ответами (решение владельца 25.12)
 * ============================================================================
 * Все живые отчёты группы, запись которых проверена: Аналитик сверил с текстом, автор ответил на вопрос или человек
 * исправил. Растёт сама. На ней:
 *  - проверяется каждая новая версия до выкатки (selfcheck.js): раньше отчёт читали верно, а теперь нет — видно сразу;
 *  - учится словарь (dictionary.js);
 *  - считается, сколько старых ошибок нынешний код уже не повторяет (errorLog.js).
 * Прочитали больше, чем в записи, — не ошибка: и новую сумму, которая стоит в самом отчёте, а раньше была не понята
 * («Renr: 14,170 thb», решение владельца 27.12). В репозитории лежит малая библиотека без личных данных
 * (test/fixtures/reports.json, test/reportLibrary.test.js) — её проверяет GitHub на каждую правку кода.
 * ============================================================================
 */
import * as db from './db.js';
import { nowIso } from './util.js';
import { parseMessage, parseAmended, pickUpReport } from './journal/parse.js';
import { recordOf } from './reportRecord.js';
import { moneyInText } from './reportProof.js';

export const REPORT_KINDS = ['booking', 'cancel', 'issue', 'return', 'pickup_task', 'change_task', 'reschedule', 'changed', 'extension', 'payment', 'service'];
const KEYS = ['kind', 'main', 'from', 'to', 'dFrom', 'dTo', 'rent', 'deposit', 'delivery', 'km', 'fuel', 'parts'];
const LIMIT = 4000;
const LAST = 'library.last';

let Q = null;
const q = () => Q || (Q = {
  // edited_by — исправлено человеком или Аналитиком (когда запись доказана или автор ответил)
  rows: db.raw.prepare(`SELECT m.id, m.ts, m.author, m.author_name, m.text, m.kind, m.status, m.data, m.edited_by, m.edited_at, c.verdict, c.at AS checked_at
    FROM wa_messages m LEFT JOIN analyst_obs_checks c ON c.message_id = m.id
    WHERE m.source = 'live' AND m.repeat_of IS NULL AND m.status != 'ignored' AND m.text != '' AND instr(m.text, '[portal ') = 0
      AND (m.edited_by IS NOT NULL OR c.verdict IN ('ok', 'kept', 'fixed', 'answer') OR (c.verdict = 'chat' AND m.kind = 'note'))
    ORDER BY m.ts DESC LIMIT ?`)
});
const parse = (s, d) => { try { return JSON.parse(s) ?? d; } catch { return d; } };

/** Отчёты с проверенной записью, сначала новые */
export const trustedRows = (limit = LIMIT) => q().rows.all(limit);

/** Запись, как её прочитал бы нынешний код */
export function readNow(row) {
  const add = parse(row.data, {}).analystAdd;
  const ref = new Date(row.ts);
  const p = add ? parseAmended(row.text, add, ref) : parseMessage(row.text, ref);
  return recordOf({ kind: p.kind, status: p.status, data: JSON.stringify({ plates: p.plates, fields: p.fields }) });
}

const flat = (k, v) => JSON.stringify(k === 'main' ? [...(v || [])].sort() : k === 'parts' ? (v || []).map((p) => [p.plate || null, p.from, p.to]) : v ?? null);
const EMPTY = new Set(['null', '[]']);
/** Чем прочитанное хуже верного: ['deposit', …]. В верной записи пусто, а прочитали — это не хуже */
export function worse(right, got) {
  // Отмену брони портал узнаёт с 27.12: раньше такого вида не было, и верным ответом стояла заметка
  if (right.kind === 'note' && got.kind === 'cancel') return [];
  if (right.kind !== got.kind) return ['kind'];
  return KEYS.filter((k) => { const a = flat(k, right[k]); return a !== flat(k, got[k]) && !EMPTY.has(a); });
}

const SUMS = ['rent', 'deposit', 'delivery'];
/**
 * Новая сумма — улучшение: в тексте она одна стоит у своего слова (reportProof.js; слово с опечаткой — по строке разбора),
 * а в прежней записи эта же строка была непонятой («other») или её не было. Запись, которую исправляли, верна как есть
 */
export function betterSum(row, k, got) {
  const sum = SUMS.includes(k) && !row.edited_by ? got[k] : null;
  if (!sum) return false;
  const has = (list, known) => (list || []).some((x) => (x.key !== 'other') === known && (x.amounts || []).some((a) => Number(a.amount) === sum.amount));
  const was = parse(row.data, {}).fields?.money;
  if (has(was, true)) return false;   // сумма уже была под другим названием («Total», «To collect») — код взял чужую строку
  const said = moneyInText(k, sum.amount, row.text, row.kind);
  return said ? said.currency === sum.currency : has(was, false);
}

// О чём ошибка: поле записи → тема («Настройки → 🧠 Обучение → По темам»)
const TOPIC = { kind: 'kind', main: 'plate', from: 'plate', to: 'plate', parts: 'parts', dFrom: 'dates', dTo: 'dates', rent: 'rent', deposit: 'deposit', delivery: 'delivery', km: 'km', fuel: 'km' };
/** Верного номера в тексте нет вовсе: опечатка автора, код тут ни при чём */
const plateTypo = (text, right, diff) => ['main', 'from', 'to'].some((k) => diff.includes(k) && [].concat(right[k] || []).some((p) => !text.includes(p)));

/**
 * Прогон всей библиотеки нынешним кодом: { total, good, bad: { id: ['deposit'] }, topics: { deposit: 4 }, typo }.
 * topics — отчётов с ошибкой по темам, typo — из них с номером, которого в тексте нет
 */
export function runLibrary(rows = trustedRows()) {
  const bad = {};
  const topics = {};
  let typo = 0;
  for (const row of rows) {
    const right = recordOf(row);
    const got = readNow(row);
    // «Pick up at 11:00» без «To» портал узнаёт с 28.12: раньше верным ответом стояла заметка
    const diff = right.kind === 'note' && !row.edited_by && got.kind !== 'note' && pickUpReport(row.text) ? [] : worse(right, got).filter((k) => !betterSum(row, k, got));
    if (!diff.length) continue;
    bad[row.id] = diff;
    if (plateTypo(row.text, right, diff)) typo += 1;
    for (const t of new Set(diff.map((k) => TOPIC[k]))) topics[t] = (topics[t] || 0) + 1;
  }
  return { total: rows.length, good: rows.length - Object.keys(bad).length, bad, topics, typo };
}

/** Последний прогон работающей версии: { version, at, total, good, bad } или null */
export const lastRun = () => parse(db.getSetting(LAST) || 'null', null);

/** Отчёт был и в прошлом прогоне, и верный ответ с тех пор не меняли */
const sameAnswer = (row, prev) => row.ts <= prev.at && (row.edited_at || '') <= prev.at && (row.checked_at || '') <= prev.at;

/** Ошибки прошлой и этой версии на одних и тех же отчётах: { was, now, compared } */
export function pairOf(prev, run, rows) {
  if (!prev?.bad) return null;
  const same = rows.filter((r) => sameAnswer(r, prev));
  return { was: same.filter((r) => prev.bad[r.id]).length, now: same.filter((r) => run.bad[r.id]).length, compared: same.length };
}

/**
 * Что разучились читать по сравнению с прошлым прогоном: [{ id, fields }]. Записи, которые с тех пор проверили или
 * исправили, не считаем: там изменился ответ, а не код
 */
export function regressions(prev, run, rows = trustedRows()) {
  if (!prev) return [];
  const out = [];
  for (const row of rows) {
    if (!run.bad[row.id] || !sameAnswer(row, prev)) continue;
    const fields = run.bad[row.id].filter((k) => !(prev.bad?.[row.id] || []).includes(k));
    if (fields.length) out.push({ id: row.id, ts: row.ts, fields });
  }
  return out;
}

/** Прогнать и запомнить (раз в час и ночью): с этим сравнит себя следующая версия. pair — для истории версий */
export function rememberRun(version) {
  const rows = trustedRows();
  const run = runLibrary(rows);
  const prev = lastRun();
  const lost = prev && prev.version !== version ? regressions(prev, run, rows) : [];
  const value = { version, at: nowIso(), ...run };
  db.setSetting(LAST, JSON.stringify(value));
  return { ...value, lost, pair: pairOf(prev, run, rows) };
}
