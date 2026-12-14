/**
 * ============================================================================
 * Уход за техникой: налог и ОСАГО, КАСКО, сервисная книжка
 * ============================================================================
 * Налог и ОСАГО (พ.ร.บ.) платят раз в год — в карточке «до какой даты». За 30 и 7 дней
 * и в день окончания (дальше — раз в неделю, пока не продлят) бот пишет в рабочую группу
 * WhatsApp; в портале — значки в «Парке» и пункты в «Обзоре». КАСКО — дата в карточке.
 * Даты загружают из Excel (колонки «Гос. номер», «ОСАГО до», «КАСКО до»): портал сначала
 * показывает, что нашёл, и пишет после «Записать».
 *
 * Сервисная книжка: записи ТО (дата, пробег, что сделали: масло, фильтры, тормоза, шины…).
 * Запись с маслом сдвигает «следующее ТО» в карточке: пробег + интервал, дата + месяцы
 * (интервалы по типу техники — «Настройки» → «ТО техники»). По этим полям «Парк» и
 * механик в «Игре» видят, кому пора на ТО.
 *
 * Таблицы: fleet_vehicles.tax_until / casco_until, vehicle_service, care_reminders.
 * ============================================================================
 */

import * as db from './db.js';
import { listVehicles, getVehicle, setVehicleDocs, setServiceFields, keyOf, FleetError } from './fleetStore.js';
import { isSold } from './sold.js';
import { postFleetEvent, wabotSettings } from './wabot.js';
import { readSheets } from './xlsx.js';
import { todayIso } from './dates.js';
import { BANGKOK_MS } from './util.js';

export const WORKS = ['oil', 'oil_filter', 'air_filter', 'brakes', 'tires', 'other'];
// В «ТО» по умолчанию отмечены масло и масляный фильтр
const DEFAULT_ON = new Set(['oil', 'oil_filter']);
export const DEFAULT_INTERVALS = { scooter: { km: 3000, months: 3 }, motorcycle: { km: 6000, months: 6 }, car: { km: 10000, months: 6 } };
// «Скоро»: налог — за 30 дней; ТО — за 14 дней или 10 % интервала (не меньше 300 км)
export const TAX_SOON_DAYS = 30;
const SERVICE_SOON_DAYS = 14;

export class CareError extends Error {
  constructor(code) { super(code); this.code = code; }
}

const q = {
  records: db.raw.prepare('SELECT * FROM vehicle_service WHERE vehicle_id = ? AND deleted = 0 ORDER BY day DESC, id DESC'),
  record: db.raw.prepare('SELECT * FROM vehicle_service WHERE id = ?'),
  insert: db.raw.prepare(`INSERT INTO vehicle_service (vehicle_id, day, km, works, other, note, source, by_email, by_name, at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  remove: db.raw.prepare('UPDATE vehicle_service SET deleted = 1, deleted_by = ?, deleted_at = ? WHERE id = ?'),
  reminded: db.raw.prepare('SELECT 1 FROM care_reminders WHERE key = ?'),
  remind: db.raw.prepare('INSERT OR IGNORE INTO care_reminders (key, at) VALUES (?, ?)')
};

const text = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) || null;
// Настоящая дата: 2027-02-31 — нет (Date.parse такую пропускает)
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
const dmy = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
const nameOf = (v) => v.clientModel || `${v.brand || ''} ${v.model || ''}`.trim() || 'Vehicle';

/** '2026-12-08' + 3 месяца → '2027-03-08' (31 января + 1 → 28/29 февраля) */
export function addMonths(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const total = y * 12 + (m - 1) + n;
  const year = Math.floor(total / 12);
  const month = total % 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

/* ------------------------------------------------------------ Интервалы ТО */

/** { scooter: { km, months }, motorcycle: …, car: … } — из настроек или по умолчанию */
export function careIntervals() {
  let saved = {};
  try { saved = JSON.parse(db.getSetting('care_intervals') || '{}') || {}; } catch { /* по умолчанию */ }
  return Object.fromEntries(Object.entries(DEFAULT_INTERVALS).map(([type, def]) => {
    const s = saved[type] || {};
    return [type, { km: Number(s.km) > 0 ? Number(s.km) : def.km, months: Number(s.months) > 0 ? Number(s.months) : def.months }];
  }));
}

/** Сохранить интервалы (админ): км 100–100 000, месяцы 1–24 */
export function setCareIntervals(input) {
  const out = {};
  for (const type of Object.keys(DEFAULT_INTERVALS)) {
    const km = Math.round(Number(String(input?.[type]?.km ?? '').replace(/[\s,]/g, '')));
    const months = Math.round(Number(input?.[type]?.months));
    if (!(km >= 100 && km <= 100000) || !(months >= 1 && months <= 24)) throw new CareError('bad_interval');
    out[type] = { km, months };
  }
  db.setSetting('care_intervals', JSON.stringify(out));
  return out;
}

/* --------------------------------------------------------------- Состояния */

/** Срок документа: null (даты нет) или { until, days, level: 'expired' | 'soon' | 'ok' } */
export function docState(until, today = todayIso(), soonDays = TAX_SOON_DAYS) {
  if (!isDay(until)) return null;
  const days = daysBetween(today, until);
  return { until, days, level: days < 0 ? 'expired' : days <= soonDays ? 'soon' : 'ok' };
}

/**
 * Когда следующее ТО (по полям карточки «следующее ТО»): { nextKm, nextDate, kmLeft, daysLeft, level }
 * level: 'due' — пора, 'soon' — скоро, 'ok', 'unknown' — данных нет
 */
export function serviceState(v, today = todayIso(), intervals = careIntervals()) {
  const nextKm = Number(v.nextServiceKm) > 0 ? Number(v.nextServiceKm) : null;
  const nextDate = isDay(v.nextServiceDate) ? v.nextServiceDate : null;
  const kmLeft = nextKm !== null && v.mileage !== null && v.mileage !== undefined ? nextKm - v.mileage : null;
  const daysLeft = nextDate ? daysBetween(today, nextDate) : null;
  const base = { nextKm, nextDate, kmLeft, daysLeft };
  if (nextKm === null && !nextDate) return { ...base, level: 'unknown' };
  if ((kmLeft !== null && kmLeft <= 0) || (daysLeft !== null && daysLeft <= 0)) return { ...base, level: 'due' };
  const iv = intervals[v.type] || DEFAULT_INTERVALS.car;
  const soonKm = Math.max(300, Math.round(iv.km * 0.1));
  if ((kmLeft !== null && kmLeft <= soonKm) || (daysLeft !== null && daysLeft <= SERVICE_SOON_DAYS)) return { ...base, level: 'soon' };
  return { ...base, level: 'ok' };
}

/** Всё по уходу за одной техникой — для карточки и проверок «Парка» */
export function careOf(v, today = todayIso(), intervals = careIntervals()) {
  return {
    tax: docState(v.taxUntil, today),
    casco: docState(v.cascoUntil, today),
    service: serviceState(v, today, intervals)
  };
}

/* -------------------------------------------------------- Сервисная книжка */

/** Что сделали: из { oil: true, … } или списка; не передано — масло и масляный фильтр */
export function worksOf(input) {
  if (Array.isArray(input)) return WORKS.filter((w) => input.includes(w));
  if (!input || typeof input !== 'object') return [...DEFAULT_ON];
  return WORKS.filter((w) => input[w] === true || (input[w] === undefined && DEFAULT_ON.has(w)));
}

const recordView = (r) => ({
  id: r.id, day: r.day, km: r.km, works: JSON.parse(r.works || '[]'), other: r.other || '', note: r.note || '',
  source: r.source, by: r.by_name || r.by_email || '', byEmail: r.by_email || '', at: r.at
});

/** Последняя запись с маслом → «последнее ТО» и «следующее ТО» в карточке */
function applyOilBase(vehicle, rec, by) {
  const iv = careIntervals()[vehicle.type] || DEFAULT_INTERVALS.car;
  return setServiceFields(vehicle.id, {
    serviceDate: rec.day,
    serviceKm: rec.km ?? null,
    nextServiceKm: rec.km !== null && rec.km !== undefined ? rec.km + iv.km : null,
    nextServiceDate: addMonths(rec.day, iv.months),
    mileage: rec.km
  }, by);
}

/**
 * Новая запись: { day, km, works, other, note }. Пробег в карточке — только вперёд; запись с маслом,
 * не старше последнего ТО в карточке, сдвигает «следующее ТО». Вернёт запись
 */
export function addServiceRecord(vehicleId, input, staff, source = 'card', today = todayIso()) {
  const vehicle = getVehicle(vehicleId);
  if (!vehicle) throw new CareError('not_found');
  const day = isDay(input?.day) ? input.day : today;
  if (day > today) throw new CareError('future_day');
  const kmRaw = String(input?.km ?? '').replace(/[\s,]/g, '');
  const km = kmRaw === '' ? null : Math.round(Number(kmRaw));
  if (km !== null && !(km >= 0 && km <= 10000000)) throw new CareError('bad_km');
  const works = worksOf(input?.works);
  const other = text(input?.other, 120);
  const note = text(input?.note, 300);
  if (!works.length && !other && !note) throw new CareError('empty');
  const at = new Date().toISOString();
  const id = Number(q.insert.run(vehicle.id, day, km, JSON.stringify(works), other, note, source, staff.email, staff.name || staff.email, at).lastInsertRowid);
  const rec = { day, km };
  if (works.includes('oil') && (!vehicle.serviceDate || day >= vehicle.serviceDate)) applyOilBase(vehicle, rec, staff.email);
  else if (km) setServiceFields(vehicle.id, { mileage: km }, staff.email);
  console.log(`Service book: #${vehicle.plate} ${day}${km !== null ? ` ${km} km` : ''} [${works.join(', ')}] by ${staff.email}`);
  return recordView(q.record.get(id));
}

/** Убрать ошибочную запись; если она была последней с маслом — «следующее ТО» по предыдущей */
export function deleteServiceRecord(id, staff, canAll) {
  const r = q.record.get(Number(id) || 0);
  if (!r || r.deleted) throw new CareError('not_found');
  // Свою запись — в течение суток; любую — «Парк: меняет»
  if (!canAll && !(r.by_email === staff.email && Date.now() - Date.parse(r.at) < 86400000)) throw new CareError('not_allowed');
  q.remove.run(staff.email, new Date().toISOString(), r.id);
  const vehicle = getVehicle(r.vehicle_id);
  if (vehicle && JSON.parse(r.works || '[]').includes('oil') && r.day === vehicle.serviceDate) {
    const prev = q.records.all(r.vehicle_id).map(recordView).find((x) => x.works.includes('oil'));
    if (prev) applyOilBase(vehicle, prev, staff.email);
  }
  console.log(`Service book: record #${r.id} removed by ${staff.email}`);
  return { ok: true };
}

/** Операция не завершилась — её записи ТО убрать (source 'op:<id>'). Вернёт сколько */
export function dropServiceOfOp(opId, staff) {
  const ids = db.raw.prepare('SELECT id FROM vehicle_service WHERE source = ? AND deleted = 0').all(`op:${opId}`).map((r) => r.id);
  for (const id of ids) deleteServiceRecord(id, staff, true);
  return ids.length;
}

/** Книжка техники: записи, следующее ТО, интервал её типа */
export function serviceBook(vehicleId, today = todayIso()) {
  const v = getVehicle(vehicleId);
  if (!v) throw new CareError('not_found');
  const intervals = careIntervals();
  return {
    vehicleId: v.id,
    records: q.records.all(v.id).map(recordView),
    state: serviceState(v, today, intervals),
    interval: intervals[v.type] || DEFAULT_INTERVALS.car,
    works: WORKS
  };
}

/* ------------------------------------------------- Даты налога из Excel */

const HEAD_PLATE = /гос\.?\s*номер|госномер|plate|ทะเบียน/i;
const HEAD_TAX = /осаго|налог|\btax\b|พ\.?\s*ร\.?\s*บ/i;
const HEAD_CASCO = /каско|casco/i;
const HEAD_NAME = /^(название|модель|name|model|vehicle)/i;

/** Дата из ячейки: '17.08.2027', '17/08/2027', '2027-08-17' или число Excel → 'YYYY-MM-DD' | null */
export function cellDate(value) {
  if (typeof value === 'number' && value > 20000 && value < 80000) {
    return new Date(Date.UTC(1899, 11, 30) + Math.round(value) * 86400000).toISOString().slice(0, 10);
  }
  const s = String(value ?? '').trim();
  let m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(s);
  if (m) {
    const iso = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    return isDay(iso) && Number(m[2]) <= 12 ? iso : null;
  }
  m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m && isDay(m[0]) ? m[0] : null;
}

/** Строки листа → [{ row, name, plate, tax, casco, taxRaw, cascoRaw }] или null (нет нужных колонок) */
export function parseDocsSheet(rows) {
  for (let h = 0; h < Math.min(rows.length, 30); h++) {
    const head = (rows[h] || []).map((c) => String(c ?? '').trim());
    const plateCol = head.findIndex((c) => HEAD_PLATE.test(c));
    const taxCol = head.findIndex((c) => HEAD_TAX.test(c));
    const cascoCol = head.findIndex((c) => HEAD_CASCO.test(c));
    if (plateCol < 0 || (taxCol < 0 && cascoCol < 0)) continue;
    const nameCol = head.findIndex((c, i) => i !== plateCol && HEAD_NAME.test(c));
    const out = [];
    for (let r = h + 1; r < rows.length; r++) {
      const row = rows[r] || [];
      const plate = String(row[plateCol] ?? '').trim();
      const name = nameCol >= 0 ? String(row[nameCol] ?? '').trim() : '';
      const taxRaw = taxCol >= 0 ? row[taxCol] : null;
      const cascoRaw = cascoCol >= 0 ? row[cascoCol] : null;
      if (!plate && !name && taxRaw == null && cascoRaw == null) continue;
      out.push({ row: r + 1, name, plate, tax: cellDate(taxRaw), casco: cellDate(cascoRaw), taxRaw: taxRaw ?? '', cascoRaw: cascoRaw ?? '' });
    }
    return out;
  }
  return null;
}

/**
 * Загрузка дат из Excel: { file: dataURL, apply } → { rows: [{ …, status, vehicle, changes }], counts, missing }.
 * status: update — даты изменятся; same — уже такие; not_found — нет в портале; no_plate; no_date.
 * Пустая дата в файле дату в портале не стирает. apply — записать изменения
 */
export function importDocs({ file, apply }, staff) {
  const m = /^data:[^;,]*;base64,(.+)$/s.exec(String(file || ''));
  if (!m) throw new CareError('bad_file');
  let sheets;
  try {
    sheets = readSheets(Buffer.from(m[1], 'base64'));
  } catch {
    throw new CareError('bad_file');
  }
  let parsed = null;
  for (const s of sheets) {
    parsed = parseDocsSheet(s.rows);
    if (parsed) break;
  }
  if (!parsed) throw new CareError('no_columns');
  const byKey = new Map(listVehicles().filter((v) => !isSold(v.plate)).map((v) => [keyOf(v.plate), v]));
  const seen = new Set();
  const rows = parsed.map((r) => {
    const key = keyOf(r.plate);
    const v = key ? byKey.get(key) : null;
    const base = { row: r.row, name: r.name, plate: r.plate.trim(), tax: r.tax, casco: r.casco, vehicle: v ? { id: v.id, plate: v.plate, name: nameOf(v) } : null };
    if (!key) return { ...base, status: 'no_plate' };
    if (!v) return { ...base, status: 'not_found' };
    seen.add(key);
    if (!r.tax && !r.casco) return { ...base, status: 'no_date' };
    const changes = {};
    if (r.tax && r.tax !== (v.taxUntil || null)) changes.tax = [v.taxUntil || null, r.tax];
    if (r.casco && r.casco !== (v.cascoUntil || null)) changes.casco = [v.cascoUntil || null, r.casco];
    return { ...base, status: Object.keys(changes).length ? 'update' : 'same', changes };
  });
  const missing = [...byKey.entries()].filter(([key]) => !seen.has(key)).map(([, v]) => ({ id: v.id, plate: v.plate, name: nameOf(v) }));
  let written = 0;
  if (apply) {
    for (const r of rows.filter((x) => x.status === 'update')) {
      const input = {};
      if (r.changes.tax) input.taxUntil = r.changes.tax[1];
      if (r.changes.casco) input.cascoUntil = r.changes.casco[1];
      try {
        if (setVehicleDocs(r.vehicle.id, input, staff.email)) written++;
      } catch (err) {
        if (!(err instanceof FleetError)) throw err;
      }
    }
    console.log(`Vehicle docs: ${written} vehicles updated from Excel by ${staff.email}`);
  }
  const counts = Object.fromEntries(['update', 'same', 'not_found', 'no_plate', 'no_date'].map((s) => [s, rows.filter((r) => r.status === s).length]));
  return { rows, counts, missing, applied: Boolean(apply), written };
}

/** «Продлено» или правка срока: { vehicleId, doc: 'tax' | 'casco', until: 'YYYY-MM-DD' | '' } */
export function renewDoc({ vehicleId, doc, until }, staff) {
  if (!['tax', 'casco'].includes(doc)) throw new CareError('bad_doc');
  if (until && !isDay(until)) throw new CareError('bad_date');
  const changes = setVehicleDocs(vehicleId, doc === 'tax' ? { taxUntil: until || '' } : { cascoUntil: until || '' }, staff.email);
  if (changes) console.log(`Vehicle docs: #${getVehicle(vehicleId)?.plate} ${doc} → ${until || '—'} by ${staff.email}`);
  return getVehicle(vehicleId);
}

/* ------------------------------------------------ Напоминания в группу */

/**
 * Кому напомнить сегодня: за 30 дней (8–30), за 7 (1–7), в день окончания и дальше раз в неделю.
 * Ключ — техника + дата + этап: продлили (новая дата) — этапы заново
 */
export function dueTaxReminders(vehicles, today = todayIso(), sent = (key) => Boolean(q.reminded.get(key))) {
  const out = [];
  for (const v of vehicles) {
    const st = docState(v.taxUntil, today);
    if (!st || st.days > TAX_SOON_DAYS) continue;
    const stage = st.days > 7 ? '30' : st.days > 0 ? '7' : `x${Math.floor(-st.days / 7)}`;
    const key = `tax:${v.id}:${st.until}:${stage}`;
    if (!sent(key)) out.push({ key, vehicle: v, ...st });
  }
  return out.sort((a, b) => a.days - b.days);
}

/** Текст для рабочей группы (по-английски, как события парка); метка [portal …] — журнал его не считает */
export function taxReminderText(items, today = todayIso()) {
  const line = (x) => {
    const car = `${nameOf(x.vehicle)} #${x.vehicle.plate}`;
    if (x.days < 0) return `⛔ Expired ${dmy(x.until)} (${-x.days} ${-x.days === 1 ? 'day' : 'days'} ago): ${car}`;
    if (x.days === 0) return `⛔ Expires today ${dmy(x.until)}: ${car}`;
    return `⚠️ Expires ${dmy(x.until)} (in ${x.days} ${x.days === 1 ? 'day' : 'days'}): ${car}`;
  };
  return ['📄 Tax & insurance (พ.ร.บ.)', ...items.map(line), 'Renewed? Portal → Fleet → vehicle card → «Renewed».', `[portal #tax-${today}]`].join('\n');
}

/** Раз в полчаса в рабочее время (10–19 по Бангкоку): что пора — одним сообщением в рабочую группу */
export async function sendTaxReminders(now = Date.now()) {
  const hour = new Date(now + BANGKOK_MS).getUTCHours();
  if (hour < 10 || hour >= 19) return { status: 'night' };
  if (!wabotSettings().eventsGroup) return { status: 'off' };
  const today = todayIso(new Date(now));
  const items = dueTaxReminders(listVehicles().filter((v) => !isSold(v.plate)), today);
  if (!items.length) return { status: 'none' };
  const r = await postFleetEvent(taxReminderText(items, today));
  // В очереди — уйдёт, когда бот подключится: второй раз не напоминаем
  if (r.status === 'sent' || r.status === 'queued') {
    const at = new Date(now).toISOString();
    for (const x of items) q.remind.run(x.key, at);
    console.log(`Tax reminders: ${items.length} vehicles → work group`);
  }
  return { status: r.status, n: items.length };
}

export function startVehicleCare() {
  const run = () => sendTaxReminders().catch((err) => console.error('Tax reminders failed:', err.message));
  setTimeout(run, 60000).unref?.();
  setInterval(run, 30 * 60000).unref?.();
}

/** Для «Обзора»: налог/ОСАГО истёк или истекает за 30 дней — [{ vehicle, until, days, level }] */
export function taxAlerts(today = todayIso()) {
  const out = [];
  for (const v of listVehicles().filter((x) => !isSold(x.plate))) {
    const st = docState(v.taxUntil, today);
    if (st && st.level !== 'ok') out.push({ vehicle: v, ...st });
  }
  return out.sort((a, b) => a.days - b.days);
}
