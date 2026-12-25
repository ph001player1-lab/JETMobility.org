/**
 * ============================================================================
 * 📚 Библиотека отчётов с верными ответами (решение владельца 25.12)
 * ============================================================================
 * Все живые отчёты группы, запись которых проверена: Аналитик сверил с текстом, автор ответил на вопрос или человек
 * исправил. Растёт сама. На ней:
 *  - проверяется каждая новая версия до выкатки (selfcheck.js): раньше отчёт читали верно, а теперь нет — видно сразу;
 *  - учится словарь (dictionary.js);
 *  - считается, сколько старых ошибок нынешний код уже не повторяет (errorLog.js).
 * Прочитали больше, чем в записи, — не ошибка. В репозитории лежит малая библиотека без личных данных
 * (test/fixtures/reports.json, test/reportLibrary.test.js) — её проверяет GitHub на каждую правку кода.
 * ============================================================================
 */
import * as db from './db.js';
import { nowIso } from './util.js';
import { parseMessage, parseAmended } from './journal/parse.js';
import { recordOf } from './reportRecord.js';

export const REPORT_KINDS = ['booking', 'issue', 'return', 'pickup_task', 'change_task', 'reschedule', 'changed', 'extension', 'payment', 'service'];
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
  if (right.kind !== got.kind) return ['kind'];
  return KEYS.filter((k) => { const a = flat(k, right[k]); return a !== flat(k, got[k]) && !EMPTY.has(a); });
}

/** Прогон всей библиотеки нынешним кодом: { total, good, bad: { id: ['deposit'] } } */
export function runLibrary(rows = trustedRows()) {
  const bad = {};
  for (const row of rows) {
    const diff = worse(recordOf(row), readNow(row));
    if (diff.length) bad[row.id] = diff;
  }
  return { total: rows.length, good: rows.length - Object.keys(bad).length, bad };
}

/** Последний прогон работающей версии: { version, at, total, good, bad } или null */
export const lastRun = () => parse(db.getSetting(LAST) || 'null', null);

/**
 * Что разучились читать по сравнению с прошлым прогоном: [{ id, fields }]. Записи, которые с тех пор проверили или
 * исправили, не считаем: там изменился ответ, а не код
 */
export function regressions(prev, run, rows = trustedRows()) {
  if (!prev) return [];
  const out = [];
  for (const row of rows) {
    if (!run.bad[row.id] || row.ts > prev.at || (row.edited_at || '') > prev.at || (row.checked_at || '') > prev.at) continue;
    const fields = run.bad[row.id].filter((k) => !(prev.bad?.[row.id] || []).includes(k));
    if (fields.length) out.push({ id: row.id, ts: row.ts, fields });
  }
  return out;
}

/** Прогнать и запомнить (раз в час и ночью): с этим сравнит себя следующая версия */
export function rememberRun(version) {
  const rows = trustedRows();
  const run = runLibrary(rows);
  const prev = lastRun();
  const lost = prev && prev.version !== version ? regressions(prev, run, rows) : [];
  const value = { version, at: nowIso(), ...run };
  db.setSetting(LAST, JSON.stringify(value));
  return { ...value, lost };
}
