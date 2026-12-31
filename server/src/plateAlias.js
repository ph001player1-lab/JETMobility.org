/**
 * Смена госномера машины (🔁 Сменить госномер): табличку поменяли, машина та же.
 *
 * - Старый номер помнится (plate_aliases): отчёт рабочей группы со старым номером, Автопрокат, где номер
 *   ещё не поменяли, договор, бухгалтерия — всё со старым номером попадает к той же машине (canonKey).
 * - Вся история машины переписывается на новый номер одним разом (changePlate): брони, аренды, ремонты,
 *   деньги, фото, отметки статусов, карточки броней и аренд (номера A-xxxx остаются), вопросы Аналитика.
 * - Договоры не переписываются: в подписанном договоре остаётся номер, какой был при подписании.
 *
 * Ключ номера — только цифры ('ขพ 9534' → '9534'), как везде в портале.
 */
import * as db from './db.js';
import { nowIso } from './util.js';

const digits = (plate) => String(plate || '').replace(/\D/g, '');

let cache = null;
function aliases() {
  if (!cache) {
    cache = new Map();
    try {
      for (const r of db.raw.prepare('SELECT * FROM plate_aliases').all()) cache.set(r.old_key, r);
    } catch { /* таблицы ещё нет (старая база в тестах) — номеров не меняли */ }
  }
  return cache;
}
export const invalidateAliases = () => { cache = null; };

/** Метка списка сменённых номеров: другой объект после каждой смены — по ней узнают, что номера изменились */
export const aliasState = () => aliases();

/** Есть ли вообще сменённые номера (чтобы не трогать данные зря) */
export const hasAliases = () => aliases().size > 0;

/** Ключ номера с учётом смены: старый номер → ключ нового ('9534' → '9321') */
export function canonKey(plate) {
  const k = digits(plate);
  return aliases().get(k)?.new_key || k;
}

/** Номер как его писать: старый → новый (только цифры → цифры нового, иначе номер из карточки) */
export function canonPlate(plate) {
  const a = aliases().get(digits(plate));
  if (!a) return plate;
  return /^\d+$/.test(String(plate).trim()) ? a.new_key : a.new_plate;
}

/** Был ли такой номер раньше у машины: { old_key, new_key, old_plate, new_plate, vehicle_id, at } или null */
export const aliasOf = (plate) => aliases().get(digits(plate)) || null;

/** Прежние номера машины по её нынешнему ключу: ['9534'] */
export function oldPlatesOf(key) {
  const out = [];
  for (const a of aliases().values()) if (a.new_key === key) out.push(a.old_plate);
  return out;
}

/** Все сменённые номера: Map(новый ключ → [прежние номера]) — для «Парка» (поиск по старому номеру) */
export function oldPlatesMap() {
  const map = new Map();
  for (const a of aliases().values()) map.set(a.new_key, [...(map.get(a.new_key) || []), a.old_plate]);
  return map;
}

/** Отчёт группы: госномера разбора — к нынешнему номеру машины (старый номер помним в was) */
export function canonParsed(parsed) {
  if (!parsed?.plates?.length || !hasAliases()) return parsed;
  let changed = false;
  const plates = [];
  for (const p of parsed.plates) {
    const a = aliases().get(digits(p.plate));
    if (!a) { plates.push(p); continue; }
    changed = true;
    // Одна и та же машина двумя номерами в одном отчёте — оставляем одну строку
    if (plates.some((x) => x.plate === a.new_key && x.role === p.role)) continue;
    plates.push({ ...p, plate: a.new_key, was: p.plate });
  }
  return changed ? { ...parsed, plates } : parsed;
}

// ─── Перенос истории ───────────────────────────────────────────────────────────

// Колонки с номером. key — только цифры; text — номер как написан (меняем на новый номер карточки);
// list — номера через запятую
const COLUMNS = [
  ['wa_message_plates', 'plate', 'key'],
  ['vehicle_events', 'plate_key', 'key'], ['vehicle_events', 'plate', 'text'],
  ['vehicle_checks', 'plate_key', 'key'],
  ['deal_cards', 'plate_key', 'key'],
  ['booking_checks', 'plate_key', 'key'],
  ['status_deletes', 'plate_key', 'key'], ['status_deletes', 'plate', 'text'],
  ['ws_rent_history', 'plate_key', 'key'], ['ws_rent_history', 'plate', 'text'],
  ['group_contracts', 'plate_key', 'key'],
  ['vehicle_value_own', 'plate_key', 'key'], ['investor_exits', 'plate_key', 'key'],
  ['ws_car_state', 'plate', 'text'], ['ws_history', 'plate', 'text'],
  ['cash_moves', 'plate', 'text'], ['discounts', 'plate', 'text'], ['fleet_proposals', 'plate', 'text'],
  ['vehicle_media', 'plate', 'text'], ['service_jobs', 'plate', 'text'], ['inspector_notes', 'plate', 'text'],
  ['rent_free', 'plate', 'text'], ['request_links', 'plate', 'text'], ['prepay_reviews', 'plate', 'text'],
  ['analyst_questions', 'plate', 'text'], ['expenses', 'plate', 'text'], ['investor_accruals', 'plate', 'text'],
  ['agent_marks', 'plates', 'list'], ['agent_commissions', 'plates', 'list']
];

// Строки, где номер — часть ключа: какую часть менять
const lastPart = (sep) => (v, o, n) => { const p = String(v).split(sep); if (p[p.length - 1] !== o) return v; p[p.length - 1] = n; return p.join(sep); };
const partAt = (sep, i) => (v, o, n) => { const p = String(v).split(sep); if (p[i] !== o) return v; p[i] = n; return p.join(sep); };
const SEGMENTS = [
  // 'rent:group:<сообщение>:9534' — номер последним; номер карточки (A-0213) остаётся
  ['deal_cards', 'origin', lastPart(':')],
  // '9534|wsonly|…' — номер первым
  ['booking_checks', 'sig', partAt('|', 0)],
  // '["group:<сообщение>:9534", …]'
  ['status_deletes', 'refs', (v, o, n) => {
    try { return JSON.stringify(JSON.parse(v).map((r) => lastPart(':')(r, o, n))); } catch { return v; }
  }],
  // 'ws:9534:2026-12-07'
  ['rent_free', 'rental_key', (v, o, n) => (String(v).startsWith('ws:') ? partAt(':', 1)(v, o, n) : v)],
  ['rent_pay_links', 'rental_key', (v, o, n) => (String(v).startsWith('ws:') ? partAt(':', 1)(v, o, n) : v)],
  // Аналитик: 'car:9534'
  ['analyst_hypotheses', 'target', (v, o, n) => (v === `car:${o}` ? `car:${n}` : v)],
  ['analyst_actions', 'target', (v, o, n) => (v === `car:${o}` ? `car:${n}` : v)]
];

const tableCols = new Map();
function columnsOf(table) {
  if (!tableCols.has(table)) {
    let info = [];
    try { info = db.raw.prepare(`PRAGMA table_info(${table})`).all(); } catch { info = []; }
    const pk = info.filter((c) => c.pk).sort((a, b) => a.pk - b.pk).map((c) => c.name);
    const withoutRowid = Boolean(db.raw.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)?.sql?.match(/WITHOUT\s+ROWID/i));
    tableCols.set(table, { cols: new Set(info.map((c) => c.name)), pk, withoutRowid });
  }
  return tableCols.get(table);
}

/**
 * Переписать одну колонку: fn(value) → новое значение (или то же). Строку, которая после замены
 * совпала бы с уже существующей (уникальный ключ), убираем — у машины уже есть такая запись.
 */
function rewrite(table, col, like, fn) {
  const t = columnsOf(table);
  if (!t.cols.has(col)) return 0;
  const idCols = t.withoutRowid ? t.pk : ['rowid'];
  // rowid у таблицы с INTEGER PRIMARY KEY приходит под именем этой колонки — берём через свои имена
  const sel = `SELECT ${idCols.map((c, i) => `${c} AS k${i}`).join(', ')}, ${col} AS v FROM ${table} WHERE ${col} LIKE ?`;
  const where = idCols.map((c) => `${c} = ?`).join(' AND ');
  const upd = db.raw.prepare(`UPDATE OR IGNORE ${table} SET ${col} = ? WHERE ${where}`);
  const del = db.raw.prepare(`DELETE FROM ${table} WHERE ${where}`);
  let n = 0;
  for (const r of db.raw.prepare(sel).all(`%${like}%`)) {
    const next = fn(r.v);
    if (next === r.v) continue;
    const ids = idCols.map((c, i) => r[`k${i}`]);
    if (upd.run(next, ...ids).changes) n++; else del.run(...ids);
  }
  return n;
}

function moveHistory(oldKey, newKey, newPlate) {
  const moved = {};
  const add = (table, n) => { if (n) moved[table] = (moved[table] || 0) + n; };
  for (const [table, col, mode] of COLUMNS) {
    const fn = mode === 'key' ? (v) => (v === oldKey ? newKey : v)
      : mode === 'text' ? (v) => (digits(v) === oldKey ? newPlate : v)
        : (v) => String(v).split(',').map((x) => (digits(x) === oldKey ? newKey : x)).join(',');
    add(table, rewrite(table, col, oldKey, fn));
  }
  for (const [table, col, fn] of SEGMENTS) add(table, rewrite(table, col, oldKey, (v) => fn(v, oldKey, newKey)));
  // Разбор отчётов рабочей группы (data.plates) — номер машины в каждом отчёте
  add('wa_messages', rewrite('wa_messages', 'data', oldKey, (v) => {
    let d;
    try { d = JSON.parse(v); } catch { return v; }
    if (!Array.isArray(d?.plates) || !d.plates.some((p) => digits(p.plate) === oldKey)) return v;
    d.plates = d.plates.map((p) => (digits(p.plate) === oldKey ? { ...p, plate: newKey, was: p.was || p.plate } : p));
    return JSON.stringify(d);
  }));
  return moved;
}

export class PlateError extends Error {
  constructor(code) { super(code); this.code = code; }
}

/**
 * Сменить госномер машины. Возвращает { vehicleId, oldPlate, newPlate, moved: { таблица: строк } }.
 * Ошибки (PlateError.code): not_found, plate_required, same_plate, plate_taken (номер у другой машины),
 * plate_was_other (это прежний номер другой машины)
 */
export function changePlate(vehicleId, newPlateInput, by = '') {
  const v = db.raw.prepare('SELECT * FROM fleet_vehicles WHERE id = ?').get(Number(vehicleId));
  if (!v) throw new PlateError('not_found');
  const newPlate = String(newPlateInput ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 20);
  const newKey = digits(newPlate);
  if (!newKey) throw new PlateError('plate_required');
  const oldKey = v.plate_key || digits(v.plate);
  if (newKey === oldKey) throw new PlateError('same_plate');
  const other = db.raw.prepare('SELECT id FROM fleet_vehicles WHERE plate_key = ? AND id != ?').get(newKey, v.id);
  if (other) throw new PlateError('plate_taken');
  const back = aliases().get(newKey);
  if (back && back.vehicle_id && back.vehicle_id !== v.id) throw new PlateError('plate_was_other');

  const at = nowIso();
  let moved;
  db.raw.exec('BEGIN');
  try {
    db.raw.prepare('UPDATE fleet_vehicles SET plate = ?, plate_key = ?, updated_at = ?, updated_by = ? WHERE id = ?').run(newPlate, newKey, at, by, v.id);
    // Вернули прежний номер — он снова настоящий, а не «старый»
    db.raw.prepare('DELETE FROM plate_aliases WHERE old_key = ?').run(newKey);
    // Цепочка: 1111 → 9534 → 9321 — все прежние номера ведут к нынешнему
    db.raw.prepare('UPDATE plate_aliases SET new_key = ?, new_plate = ? WHERE new_key = ?').run(newKey, newPlate, oldKey);
    db.raw.prepare('INSERT OR REPLACE INTO plate_aliases (old_key, new_key, old_plate, new_plate, vehicle_id, at, by_name) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(oldKey, newKey, v.plate, newPlate, v.id, at, by || null);
    moved = moveHistory(oldKey, newKey, newPlate);
    db.raw.prepare('INSERT INTO fleet_log (at, by, plate, action, details) VALUES (?, ?, ?, ?, ?)')
      .run(at, by, newPlate, 'plate', JSON.stringify({ plate: `${v.plate} → ${newPlate}`, moved }));
    db.raw.exec('COMMIT');
  } catch (err) {
    db.raw.exec('ROLLBACK');
    invalidateAliases();
    throw err;
  }
  invalidateAliases();
  console.log(`Fleet: plate ${v.plate} → ${newPlate} (vehicle ${v.id}) by ${by || '—'}: ${JSON.stringify(moved)}`);
  return { vehicleId: v.id, oldPlate: v.plate, newPlate, moved };
}
