/**
 * ============================================================================
 * Касса WS (выгрузка «Касса» из WS.Автопрокат, .xlsx) — для сверки с отчётами
 * ============================================================================
 * Админ загружает файл на вкладке «Финансы». Строки за период файла заменяют
 * прежние за тот же период (повторная загрузка не задваивает). Колонки ищем по
 * заголовкам: №, н/д, Дата, Клиент, Назначение платежа, Счет, Автомобиль,
 * Приход, Расход, Описание, Статус утверждения. Суммы в кассе — в батах.
 * ============================================================================
 */

import * as db from './db.js';
import { readFirstSheet } from './xlsx.js';
import { saveCashHistory } from './cashHistory.js';

// С 2 декабря 2026 деньги ведут портал и рабочая группа
const CALC_END = '2026-12-02T17:00:00.000Z';

/** Назначение платежа → статья сверки */
export const PURPOSE_GROUP = {
  'Оплата за аренду': 'rent',
  'Оплата за доп. услуги': 'extras',
  'Delivery to client': 'extras',
  'Предоплата за заявку/бронь': 'prepaid',
  'Внесение залога': 'depositIn',
  'Возврат залога': 'depositOut',
  'Возврат за аренду': 'refund',
  // Перемещения денег (снятие в банк/владельцу, внесение) — не расход и не выручка
  'Снятие средств': 'transfer',
  'Внесение средств': 'transfer'
};

const HEADERS = {
  booking: 'н/д', date: 'Дата', client: 'Клиент', purpose: 'Назначение платежа', account: 'Счет',
  vehicle: 'Автомобиль', income: 'Приход', expense: 'Расход', description: 'Описание', status: 'Статус утверждения'
};

/** '21.11.2026 17:37' → ISO (время по Бангкоку) */
function parseWsDate(value) {
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/.exec(String(value || '').trim());
  if (!m) return null;
  const pad = (x) => String(x).padStart(2, '0');
  const iso = `${m[3]}-${pad(m[2])}-${pad(m[1])}T${pad(m[4] || 0)}:${m[5] || '00'}:00+07:00`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

const amount = (v) => {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').replace(/[\s,]/g, ''));
  return Number.isFinite(n) ? n : 0;
};

const cashFixes = () => { try { return JSON.parse(db.getSetting('cashbook_fixes') || '[]'); } catch { return []; } };
/** Поправки к кассе — поверх загруженных строк: в самом Автопрокате опечатка осталась, и новый файл принёс бы её снова */
function applyCashFixes() {
  const set = db.raw.prepare('UPDATE fin_cashbook SET income = ? WHERE ts = ? AND booking = ? AND plate = ? AND income = ?');
  return cashFixes().reduce((n, x) => n + Number(set.run(x.now, x.ts, x.booking, x.plate, x.was).changes), 0);
}

/**
 * Исправить приход в кассе и запомнить это: { ts, booking, plate, was, now }. Строку узнаём целиком — время, бронь,
 * машина и прежняя сумма; поправили в самом Автопрокате — наша поправка уже ничего не меняет
 */
export function fixCashIncome(x) {
  const same = (y) => y.ts === x.ts && y.booking === x.booking && y.plate === x.plate && y.was === x.was;
  db.setSetting('cashbook_fixes', JSON.stringify([...cashFixes().filter((y) => !same(y)), x]));
  return applyCashFixes();
}

// Расход без машины → чей он: { ts, purpose, description, expense, plate, vehicle }
const cashVehicles = () => { try { return JSON.parse(db.getSetting('cashbook_vehicles') || '[]'); } catch { return []; } };
const sameCost = (x, r) => !r.plate && x.ts === r.ts && x.purpose === r.purpose && x.expense === r.expense && x.description === (r.description ?? null);

/**
 * Записать расход кассы, внесённый без машины, на его машину и запомнить это: в новой выгрузке строка снова придёт без неё.
 * Общая сумма расходов не меняется, расход появляется в отчёте по машине. Возвращает, сколько строк исправлено
 */
export function setCashVehicle(x) {
  db.setSetting('cashbook_vehicles', JSON.stringify([...cashVehicles().filter((y) => !sameCost(y, { ...x, plate: null })), x]));
  return applyCashVehicles();
}

function applyCashVehicles() {
  const set = ['fin_cashbook', 'cash_history'].map((t) => db.raw.prepare(`UPDATE ${t} SET plate = ?, vehicle = ?
    WHERE plate IS NULL AND ts = ? AND purpose = ? AND expense = ? AND description IS ?`));
  return cashVehicles().reduce((n, x) => n + set.reduce((k, s) => k + Number(s.run(x.plate, x.vehicle, x.ts, x.purpose, x.expense, x.description).changes), 0), 0);
}

/** Строки выгрузки «Касса»: [{ ts, booking, client, purpose, account, vehicle, plate, income, expense, description, status }] */
export function parseCashbook(buffer) {
  let table;
  try {
    table = readFirstSheet(buffer);
  } catch {
    throw Object.assign(new Error('not_cashbook'), { code: 'not_cashbook' });
  }
  const headerIndex = table.findIndex((r) => r.includes(HEADERS.purpose) && r.includes(HEADERS.income) && r.includes(HEADERS.date));
  if (headerIndex < 0) throw Object.assign(new Error('not_cashbook'), { code: 'not_cashbook' });
  const header = table[headerIndex];
  const col = Object.fromEntries(Object.entries(HEADERS).map(([k, name]) => [k, header.indexOf(name)]));
  const cell = (row, key) => (col[key] >= 0 ? row[col[key]] : null);
  const text = (v) => (v == null ? null : String(v).trim() || null);

  const rows = [];
  for (const row of table.slice(headerIndex + 1)) {
    const ts = parseWsDate(cell(row, 'date'));
    const purpose = text(cell(row, 'purpose'));
    if (!ts || !purpose) continue;
    const vehicle = text(cell(row, 'vehicle'));
    rows.push({
      ts, purpose, vehicle,
      booking: text(cell(row, 'booking')),
      client: text(cell(row, 'client')),
      account: text(cell(row, 'account')),
      plate: /\((\d{2,5})\s*\)\s*$/.exec(vehicle || '')?.[1] || null,
      income: amount(cell(row, 'income')),
      expense: amount(cell(row, 'expense')),
      description: text(cell(row, 'description')),
      status: text(cell(row, 'status'))
    });
  }
  if (!rows.length) throw Object.assign(new Error('not_cashbook'), { code: 'not_cashbook' });
  return rows;
}

/** Поправленные опечатки (fixCashIncome) и найденные машины (setCashVehicle) — и в новой выгрузке: в самом Автопрокате всё по-старому */
export function withCashFixes(rows) {
  const fixes = cashFixes();
  const vehicles = cashVehicles();
  return rows.map((r) => {
    const f = fixes.find((x) => x.ts === r.ts && x.booking === r.booking && x.plate === r.plate && x.was === r.income);
    const v = vehicles.find((x) => sameCost(x, r));
    return f || v ? { ...r, ...(f && { income: f.now }), ...(v && { plate: v.plate, vehicle: v.vehicle }) } : r;
  });
}

/**
 * Загрузить файл кассы. Все строки — в историю для Аналитика (cashHistory.js). В расчёт «Финансов» — только за время,
 * которое считается по кассе (до 2 декабря 2026): дальше деньги ведут портал и группа, и свежая выгрузка подменила бы их
 */
export function importCashbook(buffer, by) {
  const all = parseCashbook(buffer);
  const history = saveCashHistory(withCashFixes(all), by);
  const was = cashbookMeta();
  const rows = all.filter((r) => (was ? r.ts >= was.coveredFrom && r.ts <= was.coveredTo : r.ts < CALC_END));
  if (!rows.length) return { ...was, rows: 0, all: all.length, replaced: 0, history };
  const from = rows.reduce((m, r) => (r.ts < m ? r.ts : m), rows[0].ts);
  const to = rows.reduce((m, r) => (r.ts > m ? r.ts : m), rows[0].ts);

  const insert = db.raw.prepare(`INSERT INTO fin_cashbook (ts, booking, client, purpose, account, vehicle, plate, income, expense, description, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  db.raw.exec('BEGIN');
  let replaced = 0;
  try {
    // Тот же период из нового файла заменяет старый — повторная загрузка не задваивает
    replaced = Number(db.raw.prepare('DELETE FROM fin_cashbook WHERE ts BETWEEN ? AND ?').run(from, to).changes);
    for (const r of rows) insert.run(r.ts, r.booking, r.client, r.purpose, r.account, r.vehicle, r.plate, r.income, r.expense, r.description, r.status);
    applyCashFixes();
    applyCashVehicles();
    db.raw.exec('COMMIT');
  } catch (err) {
    db.raw.exec('ROLLBACK');
    throw err;
  }
  const covered = db.raw.prepare('SELECT MIN(ts) a, MAX(ts) b FROM fin_cashbook').get();
  const meta = { at: new Date().toISOString(), by, rows: rows.length, from, to, coveredFrom: covered.a, coveredTo: covered.b };
  db.setSetting('cashbook_import', JSON.stringify(meta));
  console.log(`Cashbook import by ${by}: ${rows.length} rows ${from.slice(0, 10)}…${to.slice(0, 10)} (replaced ${replaced})`);
  return { ...meta, all: all.length, replaced, history };
}

export function cashbookMeta() {
  try {
    return JSON.parse(db.getSetting('cashbook_import') || 'null');
  } catch {
    return null;
  }
}

/** Строки кассы за период [fromIso, toIso) */
export function cashbookRows(fromIso, toIso) {
  return db.raw.prepare('SELECT * FROM fin_cashbook WHERE ts >= ? AND ts < ? ORDER BY ts').all(fromIso, toIso);
}
