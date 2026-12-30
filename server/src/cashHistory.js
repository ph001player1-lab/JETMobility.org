/**
 * ============================================================================
 * История кассы Автопроката (решение владельца 30.12)
 * ============================================================================
 * Вся касса с марта 2025 построчно — справка, а не учёт: в выручку, расходы, долги и расчёты инвесторов эти строки
 * не входят (с 2 декабря деньги ведут портал и рабочая группа; до него «Финансы» берут fin_cashbook, cashbook.js).
 * Читает её Аналитик: что было с машиной в дни вопроса и чьи это деньги, если сумма и день совпали.
 * Новая выгрузка («Финансы → Сверка: группа и касса WS») заменяет строки за свой период.
 * ============================================================================
 */
import * as db from './db.js';
import { canonKey } from './plateAlias.js';
import { bangkokDay, DAY_MS } from './util.js';

const META = 'cash_history';
const FIELDS = ['ts', 'booking', 'client', 'purpose', 'account', 'vehicle', 'plate', 'income', 'expense', 'description'];
let q0;
const q = () => (q0 ||= {
  between: db.raw.prepare('SELECT * FROM cash_history WHERE plate IS NOT NULL AND ts >= ? AND ts < ? ORDER BY ts, id'),
  cover: db.raw.prepare('SELECT MIN(ts) a, MAX(ts) b, COUNT(*) n FROM cash_history')
});
const isoDay = (day, shift = 0) => new Date(Date.parse(`${day}T00:00:00+07:00`) + shift * DAY_MS).toISOString();

/** Записать строки выгрузки: прежние за тот же период заменяются */
export function saveCashHistory(rows, by) {
  if (!rows.length) return null;
  const add = db.raw.prepare(`INSERT INTO cash_history (${FIELDS.join(', ')}) VALUES (${FIELDS.map(() => '?').join(', ')})`);
  const [from, to] = rows.reduce(([a, b], r) => [r.ts < a ? r.ts : a, r.ts > b ? r.ts : b], [rows[0].ts, rows[0].ts]);
  db.raw.exec('SAVEPOINT cash_history');
  try {
    db.raw.prepare('DELETE FROM cash_history WHERE ts BETWEEN ? AND ?').run(from, to);
    for (const r of rows) add.run(...FIELDS.map((k) => r[k] ?? null));
    db.raw.exec('RELEASE cash_history');
  } catch (err) {
    db.raw.exec('ROLLBACK TO cash_history; RELEASE cash_history');
    throw err;
  }
  const c = q().cover.get();
  const meta = { at: new Date().toISOString(), by, rows: c.n, from: c.a, to: c.b };
  db.setSetting(META, JSON.stringify(meta));
  return meta;
}

/** Что загружено: { at, by, rows, from, to } или null */
export function cashHistoryMeta() {
  try { return JSON.parse(db.getSetting(META) || 'null'); } catch { return null; }
}

const view = (r) => ({ at: r.ts, day: bangkokDay(Date.parse(r.ts)), plate: r.plate, key: canonKey(r.plate), booking: r.booking || null, client: r.client || '', purpose: r.purpose,
  income: Number(r.income) || 0, expense: Number(r.expense) || 0, text: r.description || '' });

/** Строки кассы с госномером за дни [from, to] включительно */
export const cashHistoryDays = (from, to) => (cashHistoryMeta() ? q().between.all(isoDay(from), isoDay(to, 1)).map(view) : []);

/** Касса одной машины за дни [from, to]: номер сменили — и под прежним номером */
export function cashHistoryOf(plate, from, to) {
  const key = canonKey(plate);
  return key ? cashHistoryDays(from, to).filter((r) => r.key === key) : [];
}

/**
 * Чьи это деньги: строки с той же суммой рядом с днём. rows — cashHistoryDays; side — income | expense.
 * Возвращает { keys: Set(ключи машин), only: одна ли это машина, round: сумма круглая — могла совпасть случайно }
 */
export function sameSum(rows, { thb, day, side, days = 1, fits = () => true }) {
  const at = Date.parse(`${day}T00:00:00Z`);
  const hits = rows.filter((r) => r[side] > 0 && Math.abs(r[side] - thb) <= 1 && Math.abs(Date.parse(`${r.day}T00:00:00Z`) - at) <= days * DAY_MS && fits(r));
  const keys = new Set(hits.map((r) => r.key));
  return { keys, only: keys.size === 1, round: Math.round(thb) % (side === 'income' ? 1000 : 500) === 0 };
}
