/**
 * ============================================================================
 * Парк и каталог моделей — в базе портала (раньше — Google-таблица)
 * ============================================================================
 * Первоисточник — портал: вся техника (машины, скутеры, мотоциклы) и каталог
 * моделей для сайта (тип, описания на 4 языках, фото, галерея). Владелец и
 * админ правят карточки на вкладке «Парк», описания и фото — на вкладке «Сайт».
 * WS.Автопрокат сверяется с парком портала, расхождения — в «Обзоре».
 *
 * Переезд: один раз переносим листы Vehicles и Catalog из Google-таблицы
 * (ничего в ней не меняем — она остаётся архивом). Пока перенос не удался
 * (нет связи с Google), работаем по таблице, как раньше, и пробуем снова.
 * Без Google-таблицы на сервере портал сразу работает сам по себе.
 * ============================================================================
 */

import { nowIso } from './util.js';
import * as db from './db.js';
import { BODIES, guessBody } from './vehicleLook.js';
import { aliasOf, oldPlatesOf } from './plateAlias.js';

export const TYPES = ['scooter', 'motorcycle', 'car'];
export const REPAIR = ['ok', 'needs_repair', 'in_repair'];
const SHEET_TYPES = { car: 'car', motorcycle: 'motorcycle', scooter: 'scooter' };
// Статус из таблицы → «ремонт»; аренду и свободу берём из WS и журнала
const SHEET_REPAIR = { 'needs repair': 'needs_repair', 'in repair': 'in_repair' };

const q = {
  setInvestor: db.raw.prepare('UPDATE fleet_vehicles SET investor_id = ?, investor_percent = ? WHERE id = ?'),
  setNegative: db.raw.prepare('UPDATE fleet_vehicles SET investor_negative = ? WHERE id = ?'),
  setParking: db.raw.prepare('UPDATE fleet_vehicles SET parking_id = ? WHERE id = ?'),
  setBody: db.raw.prepare('UPDATE fleet_vehicles SET body = ? WHERE id = ?'),
  vehicles: db.raw.prepare('SELECT * FROM fleet_vehicles ORDER BY type, client_model, plate'),
  vehicle: db.raw.prepare('SELECT * FROM fleet_vehicles WHERE id = ?'),
  byKey: db.raw.prepare('SELECT * FROM fleet_vehicles WHERE plate_key = ?'),
  insert: db.raw.prepare(`INSERT INTO fleet_vehicles (plate, plate_key, type, brand, model, client_model, year, vin, color, mileage,
    service_date, service_km, next_service_km, next_service_date, repair, responsible, inventory_date, photo, comment, sheet_id, created_at, updated_at, updated_by)
    VALUES (:plate, :plate_key, :type, :brand, :model, :client_model, :year, :vin, :color, :mileage, :service_date, :service_km, :next_service_km,
      :next_service_date, :repair, :responsible, :inventory_date, :photo, :comment, :sheet_id, :at, :at, :by)`),
  update: db.raw.prepare(`UPDATE fleet_vehicles SET plate = :plate, plate_key = :plate_key, type = :type, brand = :brand, model = :model,
    client_model = :client_model, year = :year, vin = :vin, color = :color, mileage = :mileage, service_date = :service_date,
    service_km = :service_km, next_service_km = :next_service_km, next_service_date = :next_service_date, repair = :repair,
    responsible = :responsible, inventory_date = :inventory_date, photo = :photo, comment = :comment, updated_at = :at, updated_by = :by
    WHERE id = :id`),
  remove: db.raw.prepare('DELETE FROM fleet_vehicles WHERE id = ?'),
  catalog: db.raw.prepare('SELECT * FROM catalog_models ORDER BY model'),
  catalogRow: db.raw.prepare('SELECT * FROM catalog_models WHERE model = ?'),
  addCatalog: db.raw.prepare(`INSERT OR IGNORE INTO catalog_models (model, type, price_from, price_day, price_week, price_month, deposit,
    desc_en, desc_ru, desc_th, desc_zh, photo, gallery, updated_at)
    VALUES (:model, :type, :price_from, :price_day, :price_week, :price_month, :deposit, :desc_en, :desc_ru, :desc_th, :desc_zh, :photo, :gallery, :at)`),
  log: db.raw.prepare('INSERT INTO fleet_log (at, by, plate, action, details) VALUES (?, ?, ?, ?, ?)'),
  lastLog: db.raw.prepare('SELECT * FROM fleet_log ORDER BY id DESC LIMIT ?')
};

// Таблица мест — в parkings.js (загружается позже): запрос готовим при вызове
const parkingOk = (id) => db.raw.prepare('SELECT id, name FROM parkings WHERE id = ? AND archived = 0').get(id);

export const keyOf = (plate) => String(plate || '').replace(/\D/g, '');

/** Парк уже в портале (перенесён или Google-таблицы на сервере нет) */
export const fleetMoved = () => db.getSetting('fleet_portal') === '1';

/* ------------------------------------------------------------- Чтение */

/** Единицы для расчётов (как раньше из таблицы): plate, type, model (для клиента), status */
export function vehicleUnits(catalog) {
  return q.vehicles.all().map((v) => {
    const model = v.client_model || `${v.brand || ''} ${v.model || ''}`.trim();
    return {
      id: v.id, plate: v.plate, type: catalog?.get(model)?.type || v.type || null, model,
      brand: v.brand || '', wsName: `${v.brand || ''} ${v.model || ''}`.trim(), color: v.color || '', parkingId: v.parking_id || null,
      status: v.repair === 'in_repair' ? 'In Repair' : v.repair === 'needs_repair' ? 'Needs Repair' : 'Free',
      // Ремонт до какого дня (включительно); нет — дату не указали
      repairUntil: v.repair === 'in_repair' ? v.repair_until || null : null,
      rentFrom: null, rentTo: null
    };
  });
}

const publicVehicle = (v) => ({
  id: v.id, plate: v.plate, type: v.type, brand: v.brand || '', model: v.model || '', clientModel: v.client_model || '',
  year: v.year || '', vin: v.vin || '', color: v.color || '', mileage: v.mileage ?? null,
  serviceDate: v.service_date || '', serviceKm: v.service_km ?? null, nextServiceKm: v.next_service_km ?? null,
  nextServiceDate: v.next_service_date || '', repair: v.repair || 'ok', responsible: v.responsible || '',
  repairUntil: v.repair === 'in_repair' ? v.repair_until || '' : '',
  inventoryDate: v.inventory_date || '', photo: v.photo || '', comment: v.comment || '',
  // Налог и ОСАГО (พ.ร.บ.), КАСКО — до какой даты (vehicleCare.js)
  taxUntil: v.tax_until || '', cascoUntil: v.casco_until || '',
  investorId: v.investor_id || null, investorPercent: v.investor_percent ?? null,
  investorNegative: ['carry', 'zero'].includes(v.investor_negative) ? v.investor_negative : null,
  parkingId: v.parking_id || null,
  // Кузов в «Игре»: выбран вручную (body) и как определили по модели (bodyAuto)
  body: BODIES.includes(v.body) ? v.body : '', bodyAuto: guessBody(v.type, v.client_model || `${v.brand || ''} ${v.model || ''}`.trim()).body,
  updatedAt: v.updated_at, updatedBy: v.updated_by || '',
  // Прежние госномера (🔁 Сменить госномер): «9321 (было 9534)», поиск по старому номеру
  oldPlates: oldPlatesOf(v.plate_key || keyOf(v.plate))
});

export const listVehicles = () => q.vehicles.all().map(publicVehicle);
export const getVehicle = (id) => { const v = q.vehicle.get(Number(id) || 0); return v ? publicVehicle(v) : null; };
export const vehicleByPlate = (plate) => { const v = keyOf(plate) && q.byKey.get(keyOf(plate)); return v ? publicVehicle(v) : null; };
export const fleetLog = (n = 30) => q.lastLog.all(n).map((r) => ({ at: r.at, by: r.by, plate: r.plate, action: r.action, details: JSON.parse(r.details || '{}') }));

/** Каталог моделей: модель → { type, priceFrom, …, descriptions, photo, gallery } (как раньше из листа) */
export function catalogMap() {
  const map = new Map();
  for (const r of q.catalog.all()) {
    map.set(r.model, {
      type: SHEET_TYPES[r.type] || null,
      priceFrom: r.price_from || null, pricePerDay: r.price_day || null, pricePerDayWeek: r.price_week || null,
      pricePerDayMonth: r.price_month || null, deposit: r.deposit || null,
      description: r.desc_en, descriptions: { en: r.desc_en, ru: r.desc_ru, th: r.desc_th, zh: r.desc_zh },
      photo: r.photo, gallery: r.gallery
    });
  }
  return map;
}

/* ------------------------------------------------------------ Каталог */

const CATALOG_FIELDS = { description: 'desc_en', descriptionRu: 'desc_ru', descriptionTh: 'desc_th', descriptionZh: 'desc_zh', photo: 'photo', gallery: 'gallery' };

export const catalogEntry = (model) => q.catalogRow.get(String(model || '')) || null;

/** Изменить поля модели (описания, фото, галерея); вернёт [{ field, oldValue, newValue }] */
export function setCatalogFields(model, values) {
  const row = catalogEntry(model);
  if (!row) return null;
  const changes = [];
  for (const [field, value] of Object.entries(values)) {
    const col = CATALOG_FIELDS[field];
    if (!col) continue;
    const oldValue = String(row[col] ?? '');
    if (oldValue === value) continue;
    db.raw.prepare(`UPDATE catalog_models SET ${col} = ?, updated_at = ? WHERE model = ?`).run(value, nowIso(), row.model);
    changes.push({ field, oldValue, newValue: value });
  }
  return changes;
}

/** Новая «модель для клиента» у техники — сразу строка в каталоге (описание и фото — на вкладке «Сайт») */
function ensureCatalogModel(model, type) {
  if (!model || catalogEntry(model)) return;
  q.addCatalog.run({ model, type: type || null, price_from: null, price_day: null, price_week: null, price_month: null, deposit: null,
    desc_en: '', desc_ru: '', desc_th: '', desc_zh: '', photo: '', gallery: '', at: nowIso() });
}

/* ------------------------------------------------------------- Правка */

export class FleetError extends Error {
  constructor(code) { super(code); this.code = code; }
}

const text = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) || null;
const intOrNull = (v) => {
  const s = String(v ?? '').replace(/[\s,]/g, '');
  if (s === '') return null;
  const n = Math.round(Number(s));
  if (!Number.isFinite(n) || n < 0 || n > 1e8) throw new FleetError('bad_number');
  return n;
};
const dateOrNull = (v) => {
  const s = String(v ?? '').trim();
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) throw new FleetError('bad_date');
  return s;
};

/** Создать или изменить карточку: { id?, plate, type, brand, model, clientModel, … } */
export function saveVehicle(input, by) {
  const plate = text(input.plate, 20) || '';
  const plateKey = keyOf(plate) || null;
  if (!plateKey) throw new FleetError('plate_required');
  const type = TYPES.includes(input.type) ? input.type : null;
  if (!type) throw new FleetError('type_required');
  const brand = text(input.brand, 40);
  const model = text(input.model, 60);
  const clientModel = text(input.clientModel, 60) || `${brand || ''} ${model || ''}`.trim() || null;
  if (!clientModel) throw new FleetError('model_required');
  const row = {
    plate, plate_key: plateKey, type, brand, model, client_model: clientModel,
    year: text(input.year, 10), vin: text(input.vin, 40), color: text(input.color, 30),
    mileage: intOrNull(input.mileage), service_date: dateOrNull(input.serviceDate), service_km: intOrNull(input.serviceKm),
    next_service_km: intOrNull(input.nextServiceKm), next_service_date: dateOrNull(input.nextServiceDate),
    repair: REPAIR.includes(input.repair) ? input.repair : 'ok', responsible: text(input.responsible, 60),
    inventory_date: dateOrNull(input.inventoryDate), photo: text(input.photo, 300), comment: text(input.comment, 2000),
    at: nowIso(), by
  };
  // Инвестор машины (кабинет инвестора) и особая доля (пусто — доля инвестора); не переданы — прежние
  const investorId = input.investorId === undefined ? undefined : (Number(input.investorId) > 0 ? Math.round(Number(input.investorId)) : null);
  const pctRaw = input.investorPercent === undefined ? undefined : String(input.investorPercent ?? '').replace(',', '.').trim();
  const investorPct = pctRaw === undefined || pctRaw === '' ? (pctRaw === '' ? null : undefined) : Number(pctRaw);
  if (investorPct !== undefined && investorPct !== null && !(investorPct >= 0 && investorPct <= 100)) throw new FleetError('bad_percent');
  // Минус по этой машине: 'carry' / 'zero'; '' — как у инвестора; не передано — прежнее
  const negative = input.investorNegative === undefined ? undefined : ['carry', 'zero'].includes(input.investorNegative) ? input.investorNegative : null;
  // Где стоит, когда свободна: внешняя парковка или офис (null); не передано — прежнее
  let parkingId;
  if (input.parkingId !== undefined) {
    parkingId = Number(input.parkingId) > 0 ? Math.round(Number(input.parkingId)) : null;
    if (parkingId && !parkingOk(parkingId)) throw new FleetError('bad_parking');
  }
  const parkingName = (id) => (id ? parkingOk(id)?.name || `#${id}` : 'office');
  // Кузов в «Игре»: один из BODIES или '' — по модели; не передан — прежний
  const body = input.body === undefined ? undefined : (BODIES.includes(input.body) ? input.body : null);
  // Налог/ОСАГО и КАСКО до: дата или '' (нет); не переданы — прежние
  const docs = {};
  if (input.taxUntil !== undefined) docs.tax_until = dateOrNull(input.taxUntil);
  if (input.cascoUntil !== undefined) docs.casco_until = dateOrNull(input.cascoUntil);
  // Ремонт до: в ремонт ставят только с датой; не в ремонте — даты нет
  const repairUntil = input.repairUntil === undefined ? undefined : dateOrNull(input.repairUntil);
  const same = q.byKey.get(plateKey);
  // Прежний номер другой машины (табличку сменили) — к нему привязана её история
  const alias = aliasOf(plateKey);
  if (input.id) {
    const old = q.vehicle.get(Number(input.id));
    if (!old) throw new FleetError('not_found');
    if (same && same.id !== old.id) throw new FleetError('plate_taken');
    // Другой госномер — только кнопкой «🔁 Сменить госномер» (plateAlias.js): там история машины переходит на новый
    if ((old.plate_key || keyOf(old.plate)) !== plateKey) throw new FleetError('plate_change');
    if (row.repair === 'in_repair' && old.repair !== 'in_repair' && !repairUntil) throw new FleetError('repair_until_required');
    q.update.run({ ...row, id: old.id });
    const untilNow = row.repair === 'in_repair' ? (repairUntil === undefined ? old.repair_until || null : repairUntil) : null;
    if ((old.repair_until || null) !== untilNow) {
      db.raw.prepare('UPDATE fleet_vehicles SET repair_until = ? WHERE id = ?').run(untilNow, old.id);
      q.log.run(row.at, by, plate, 'update', JSON.stringify({ repairUntil: `${old.repair_until || '—'} → ${untilNow || '—'}` }));
    }
    if (negative !== undefined && (old.investor_negative || null) !== negative) {
      q.setNegative.run(negative, old.id);
      q.log.run(row.at, by, plate, 'investor', JSON.stringify({ negative: `${old.investor_negative || '—'} → ${negative || '—'}` }));
    }
    if (investorId !== undefined || investorPct !== undefined) {
      const nextId = investorId !== undefined ? investorId : old.investor_id;
      const nextPct = investorPct !== undefined ? investorPct : old.investor_percent;
      q.setInvestor.run(nextId, nextPct, old.id);
      if ((old.investor_id || null) !== (nextId || null) || (old.investor_percent ?? null) !== (nextPct ?? null)) {
        q.log.run(row.at, by, plate, 'investor', JSON.stringify({ investor: `${old.investor_id || '—'} → ${nextId || '—'}`, percent: `${old.investor_percent ?? '—'} → ${nextPct ?? '—'}` }));
      }
    }
    if (body !== undefined && (old.body || null) !== body) {
      q.setBody.run(body, old.id);
      q.log.run(row.at, by, plate, 'update', JSON.stringify({ body: `${old.body || 'auto'} → ${body || 'auto'}` }));
    }
    if (parkingId !== undefined && (old.parking_id || null) !== parkingId) {
      q.setParking.run(parkingId, old.id);
      q.log.run(row.at, by, plate, 'parking', JSON.stringify({ parking: `${parkingName(old.parking_id)} → ${parkingName(parkingId)}` }));
      console.log(`Fleet: ${plate} parking ${parkingName(old.parking_id)} → ${parkingName(parkingId)} by ${by}`);
    }
    setDocs(old, docs, by, row.at);
    const changed = Object.keys(row).filter((k) => !['at', 'by', 'plate_key'].includes(k) && String(old[k] ?? '') !== String(row[k] ?? ''));
    q.log.run(row.at, by, plate, 'update', JSON.stringify(Object.fromEntries(changed.map((k) => [k, `${old[k] ?? '—'} → ${row[k] ?? '—'}`]))));
    ensureCatalogModel(clientModel, type);
    console.log(`Fleet: ${plate} updated by ${by} (${changed.join(', ') || 'no changes'})`);
    return publicVehicle(q.vehicle.get(old.id));
  }
  if (same) throw new FleetError('plate_taken');
  if (alias) throw new FleetError('plate_was_other');
  if (row.repair === 'in_repair' && !repairUntil) throw new FleetError('repair_until_required');
  const info = q.insert.run({ ...row, sheet_id: null });
  if (row.repair === 'in_repair') db.raw.prepare('UPDATE fleet_vehicles SET repair_until = ? WHERE id = ?').run(repairUntil, Number(info.lastInsertRowid));
  if (investorId || investorPct !== undefined) q.setInvestor.run(investorId || null, investorPct ?? null, Number(info.lastInsertRowid));
  if (negative) q.setNegative.run(negative, Number(info.lastInsertRowid));
  if (parkingId) q.setParking.run(parkingId, Number(info.lastInsertRowid));
  if (body) q.setBody.run(body, Number(info.lastInsertRowid));
  setDocs(q.vehicle.get(Number(info.lastInsertRowid)), docs, by, row.at);
  q.log.run(row.at, by, plate, 'create', JSON.stringify({ model: clientModel, type }));
  ensureCatalogModel(clientModel, type);
  console.log(`Fleet: ${plate} (${clientModel}) added by ${by}`);
  return publicVehicle(q.vehicle.get(Number(info.lastInsertRowid)));
}

/** Налог/ОСАГО и КАСКО: { tax_until?, casco_until? } — что передали; в журнал парка — что изменилось */
function setDocs(old, docs, by, at = nowIso()) {
  const changes = {};
  for (const [col, value] of Object.entries(docs)) {
    if ((old[col] || null) === (value || null)) continue;
    db.raw.prepare(`UPDATE fleet_vehicles SET ${col === 'tax_until' ? 'tax_until' : 'casco_until'} = ? WHERE id = ?`).run(value || null, old.id);
    changes[col] = `${old[col] || '—'} → ${value || '—'}`;
  }
  if (Object.keys(changes).length) q.log.run(at, by, old.plate, 'docs', JSON.stringify(changes));
  return changes;
}

/** «Продлено» и загрузка из файла: { taxUntil?, cascoUntil? } ('' — убрать дату). Вернёт что изменилось или null */
export function setVehicleDocs(id, input, by) {
  const old = q.vehicle.get(Number(id) || 0);
  if (!old) throw new FleetError('not_found');
  const docs = {};
  if (input.taxUntil !== undefined) docs.tax_until = dateOrNull(input.taxUntil);
  if (input.cascoUntil !== undefined) docs.casco_until = dateOrNull(input.cascoUntil);
  const changes = setDocs(old, docs, by);
  if (!Object.keys(changes).length) return null;
  db.raw.prepare('UPDATE fleet_vehicles SET updated_at = ?, updated_by = ? WHERE id = ?').run(nowIso(), by, old.id);
  return changes;
}

/**
 * ТО из сервисной книжки: { serviceDate, serviceKm, nextServiceDate, nextServiceKm, mileage } — что передали
 * (null — очистить; пробег только вперёд). Вернёт что изменилось или null
 */
export function setServiceFields(id, input, by) {
  const old = q.vehicle.get(Number(id) || 0);
  if (!old) return null;
  const cols = { serviceDate: 'service_date', serviceKm: 'service_km', nextServiceDate: 'next_service_date', nextServiceKm: 'next_service_km' };
  const sets = [];
  const vals = [];
  const changes = {};
  for (const [key, col] of Object.entries(cols)) {
    if (input[key] === undefined) continue;
    const value = input[key] === '' ? null : input[key];
    if (String(old[col] ?? '') === String(value ?? '')) continue;
    sets.push(`${col} = ?`);
    vals.push(value);
    changes[key] = `${old[col] ?? '—'} → ${value ?? '—'}`;
  }
  const km = Number(input.mileage) > 0 ? Math.round(Number(input.mileage)) : null;
  if (km !== null && (old.mileage === null || km > old.mileage)) { sets.push('mileage = ?'); vals.push(km); changes.mileage = `${old.mileage ?? '—'} → ${km}`; }
  if (!sets.length) return null;
  db.raw.prepare(`UPDATE fleet_vehicles SET ${sets.join(', ')}, updated_at = ?, updated_by = ? WHERE id = ?`).run(...vals, nowIso(), by, old.id);
  q.log.run(nowIso(), by, old.plate, 'update', JSON.stringify(changes));
  return changes;
}

// Пустые поля карточки, которые Аналитик ⑦ может заполнить сам (из договоров, Автопроката, отчётов)
export const FILLABLE = ['vin', 'color', 'year', 'mileage'];
const isEmpty = (v) => v === null || v === undefined || String(v).trim() === '';

/**
 * Модельный год (решение владельца 02.01.2027): год известен по модели, а не по документу, точность ± год. Клиенту его называть
 * можно, менеджера не спрашиваем, а год из книжки записывается поверх сам, без вопроса. { id машины: год }
 */
const MODEL_YEARS = 'fleet.model_years';
const modelYears = () => { try { return JSON.parse(db.getSetting(MODEL_YEARS) || '{}') || {}; } catch { return {}; } };
/** Год в карточке — модельный (поправили вручную — уже нет) */
export const isModelYear = (v) => Boolean(v && !isEmpty(v.year) && modelYears()[v.id] === String(v.year).trim());
/** instead — год в карточке, который оказался неверным: его заменяем. Любой другой год, который ввёл человек, остаётся */
export function setModelYear(id, year, by, { instead = null } = {}) {
  const y = String(year);
  if (!/^(19[89]\d|20[0-4]\d)$/.test(y)) return false;
  const wrong = instead && String(q.vehicle.get(Number(id) || 0)?.year ?? '').trim() === String(instead);
  if (!(wrong ? setVehicleField(id, 'year', y, by) : fillVehicleField(id, 'year', y, by))) return false;
  db.setSetting(MODEL_YEARS, JSON.stringify({ ...modelYears(), [id]: y }));
  return true;
}

/** Заполнить пустое поле (только пустое или модельный год — то, что ввели люди, не трогаем); true — записано */
export function fillVehicleField(id, field, value, by) {
  if (!FILLABLE.includes(field) || isEmpty(value)) return false;
  const old = q.vehicle.get(Number(id) || 0);
  if (!old || !(isEmpty(old[field]) || (field === 'year' && isModelYear(old)))) return false;
  const v = field === 'mileage' ? Math.round(Number(value)) : String(value).trim().slice(0, 60);
  if (field === 'mileage' && !(v > 0)) return false;
  db.raw.prepare(`UPDATE fleet_vehicles SET ${field} = ?, updated_at = ?, updated_by = ? WHERE id = ?`).run(v, nowIso(), by, old.id);
  q.log.run(nowIso(), by, old.plate, 'update', JSON.stringify({ [field]: `${isEmpty(old[field]) ? '—' : old[field]} → ${v}` }));
  return true;
}

/** Отменить заполнение: очистить поле, только если там всё ещё то, что записали (человек не правил) */
export function clearFilledField(id, field, value, by) {
  if (!FILLABLE.includes(field)) return false;
  const old = q.vehicle.get(Number(id) || 0);
  if (!old || String(old[field] ?? '') !== String(value ?? '')) return false;
  db.raw.prepare(`UPDATE fleet_vehicles SET ${field} = NULL, updated_at = ?, updated_by = ? WHERE id = ?`).run(nowIso(), by, old.id);
  q.log.run(nowIso(), by, old.plate, 'update', JSON.stringify({ [field]: `${value} → —` }));
  return true;
}

/**
 * Записать поле поверх (VIN, год, цвет, пробег) — только по решению человека или отмене Аналитика;
 * пробег может стать пустым (null). true — записано (с записью в журнал карточки)
 */
export function setVehicleField(id, field, value, by) {
  if (!FILLABLE.includes(field)) return false;
  const old = q.vehicle.get(Number(id) || 0);
  if (!old) return false;
  let v;
  if (field === 'mileage') {
    v = value === null || value === undefined || value === '' ? null : Math.round(Number(value));
    if (v !== null && !(v > 0)) return false;
  } else v = isEmpty(value) ? null : String(value).trim().slice(0, 60);
  if (String(old[field] ?? '') === String(v ?? '')) return false;
  db.raw.prepare(`UPDATE fleet_vehicles SET ${field} = ?, updated_at = ?, updated_by = ? WHERE id = ?`).run(v, nowIso(), by, old.id);
  q.log.run(nowIso(), by, old.plate, 'update', JSON.stringify({ [field]: `${old[field] ?? '—'} → ${v ?? '—'}` }));
  return true;
}

/** Своё фото единицы (файл сайта img/… или uploads/…): табло и пульт показывают его вместо фото модели. true — записано */
export function setVehiclePhoto(id, photo, by) {
  const old = q.vehicle.get(Number(id) || 0);
  const v = text(photo, 300);
  if (!old || String(old.photo ?? '') === String(v ?? '')) return false;
  db.raw.prepare('UPDATE fleet_vehicles SET photo = ?, updated_at = ?, updated_by = ? WHERE id = ?').run(v, nowIso(), by, old.id);
  q.log.run(nowIso(), by, old.plate, 'update', JSON.stringify({ photo: `${old.photo || '—'} → ${v || '—'}` }));
  return true;
}

/** Машина больше не инвестора: компания её выкупила (investor.js, buyFromInvestor). Инвестор, его доля и правило минуса — убраны */
export function releaseInvestor(id, by) {
  const old = q.vehicle.get(Number(id) || 0);
  if (!old?.investor_id) return false;
  q.setInvestor.run(null, null, old.id);
  q.setNegative.run(null, old.id);
  q.log.run(nowIso(), by, old.plate, 'investor', JSON.stringify({ investor: `${old.investor_id} → —`, percent: `${old.investor_percent ?? '—'} → —` }));
  return true;
}

/** Состояние «ремонт» из смены статуса (В ремонт / Свободна) — без остальных полей карточки */
/** Пробег и ТО из «＋ Операция»: { mileage, serviceDate, serviceKm } — что передали. Пробег назад не идёт */
export function updateVehicleStats(id, stats, by) {
  const old = q.vehicle.get(Number(id) || 0);
  if (!old) return null;
  const sets = [];
  const vals = [];
  const changes = {};
  const km = Number.isFinite(Number(stats.mileage)) && Number(stats.mileage) > 0 ? Math.round(Number(stats.mileage)) : null;
  if (km !== null && (old.mileage === null || km >= old.mileage) && km !== old.mileage) { sets.push('mileage = ?'); vals.push(km); changes.mileage = `${old.mileage ?? '—'} → ${km}`; }
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(stats.serviceDate || '')) && stats.serviceDate !== old.service_date) {
    sets.push('service_date = ?'); vals.push(stats.serviceDate); changes.serviceDate = `${old.service_date || '—'} → ${stats.serviceDate}`;
  }
  const skm = Number.isFinite(Number(stats.serviceKm)) && Number(stats.serviceKm) > 0 ? Math.round(Number(stats.serviceKm)) : null;
  if (skm !== null && skm !== old.service_km) { sets.push('service_km = ?'); vals.push(skm); changes.serviceKm = `${old.service_km ?? '—'} → ${skm}`; }
  if (!sets.length) return null;
  db.raw.prepare(`UPDATE fleet_vehicles SET ${sets.join(', ')}, updated_at = ?, updated_by = ? WHERE id = ?`).run(...vals, nowIso(), by, old.id);
  q.log.run(nowIso(), by, old.plate, 'update', JSON.stringify(changes));
  return changes;
}

/**
 * Состояние «ремонт» (статус «Сервис» / «Свободна», отмена операции).
 * until — ремонт до какого дня (YYYY-MM-DD): в ремонт — новая дата (не передана — прежняя);
 * из ремонта — дата стирается. at — время записи в журнале (Аналитик: «ремонт закончен» написали в группе раньше)
 */
export function setRepair(id, repair, by, until, at = null) {
  const old = q.vehicle.get(Number(id) || 0);
  if (!old || !REPAIR.includes(repair)) return;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(until || '')) ? until : null;
  const nextUntil = repair === 'in_repair' ? (until === undefined ? old.repair_until || null : day) : null;
  if (old.repair === repair && (old.repair_until || null) === nextUntil) return null;
  db.raw.prepare('UPDATE fleet_vehicles SET repair = ?, repair_until = ?, updated_at = ?, updated_by = ? WHERE id = ?').run(repair, nextUntil, nowIso(), by, old.id);
  const changes = {};
  if (old.repair !== repair) changes.repair = `${old.repair} → ${repair}`;
  if ((old.repair_until || null) !== nextUntil) changes.repairUntil = `${old.repair_until || '—'} → ${nextUntil || '—'}`;
  // id записи журнала: удаление ремонта админом скрывает и её (карточка «Сервис» не остаётся «из ремонта»)
  return Number(q.log.run(at || nowIso(), by, old.plate, 'update', JSON.stringify(changes)).lastInsertRowid);
}

/**
 * Отменить свою смену ремонта (Аналитик, «Отменить»): вернуть прежнее состояние и убрать его запись
 * из журнала — сервис идёт дальше с прежнего начала, а не начинается заново
 */
export function restoreRepair(id, repair, until, { logId = null, logBy = '', by = '' } = {}) {
  const old = q.vehicle.get(Number(id) || 0);
  if (!old || !REPAIR.includes(repair)) return false;
  db.raw.prepare('UPDATE fleet_vehicles SET repair = ?, repair_until = ?, updated_at = ?, updated_by = ? WHERE id = ?')
    .run(repair, repair === 'in_repair' ? until || null : null, nowIso(), by || logBy, old.id);
  if (logId) db.raw.prepare('DELETE FROM fleet_log WHERE id = ? AND by = ?').run(Number(logId), logBy);
  return true;
}

/**
 * Где стоит техника, когда свободна: внешняя парковка (id) или у офиса (null) — строка «🅿 Стоянка» в карточке.
 * Возвращает true, если поменялось. Неизвестное или убранное в архив место — FleetError('bad_parking')
 */
export function setVehicleParking(id, parkingInput, by) {
  const old = q.vehicle.get(Number(id) || 0);
  if (!old) throw new FleetError('not_found');
  const parkingId = Number(parkingInput) > 0 ? Math.round(Number(parkingInput)) : null;
  if (parkingId && !parkingOk(parkingId)) throw new FleetError('bad_parking');
  if ((old.parking_id || null) === parkingId) return false;
  const name = (pid) => (pid ? db.raw.prepare('SELECT name FROM parkings WHERE id = ?').get(pid)?.name || `#${pid}` : 'office');
  q.setParking.run(parkingId, old.id);
  q.log.run(nowIso(), by, old.plate, 'parking', JSON.stringify({ parking: `${name(old.parking_id)} → ${name(parkingId)}` }));
  console.log(`Fleet: ${old.plate} parking ${name(old.parking_id)} → ${name(parkingId)} by ${by}`);
  return true;
}

/** Запись в журнал «Парка» (видна в «Персонал» → «Журнал»): удаление статуса и т. п. */
export function logFleet(by, plate, action, details = {}) {
  q.log.run(nowIso(), by, plate, action, JSON.stringify(details));
}

/** Удалить карточку (ошибка, дубль). Проданную — не удаляют, а переносят в архив */
export function deleteVehicle(id, by) {
  const old = q.vehicle.get(Number(id) || 0);
  if (!old) throw new FleetError('not_found');
  q.remove.run(old.id);
  q.log.run(nowIso(), by, old.plate, 'delete', JSON.stringify({ model: old.client_model, type: old.type }));
  console.log(`Fleet: ${old.plate} deleted by ${by}`);
}

/* ------------------------------------------------------ Переезд из таблицы */

/** '20.12.2025' / '2025-12-20' → '2025-12-20' */
function sheetDate(value) {
  const s = String(value || '').trim();
  let m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(s);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? m[0] : null;
}
const sheetInt = (v) => { const n = Math.round(Number(String(v ?? '').replace(/[^\d.]/g, ''))); return Number.isFinite(n) && String(v ?? '').trim() ? n : null; };
const sheetPrice = (v) => { const n = Number(String(v ?? '').replace(/[^\d.]/g, '')); return n > 0 ? n : null; };
const byPrefix = (row, prefix) => { const key = Object.keys(row).find((k) => k.startsWith(prefix)); return key ? row[key] : ''; };

/**
 * Один раз: листы Vehicles и Catalog → база. Возвращает { vehicles, models, skipped }.
 * Повторные госномера пропускаем (первая строка главнее) — их видно в журнале сервера.
 */
export function importFromSheet(vehicleRows, catalogRows) {
  if (fleetMoved()) return null;
  const at = nowIso();
  let vehicles = 0;
  let models = 0;
  const skipped = [];
  db.raw.exec('BEGIN');
  try {
    for (const row of catalogRows) {
      const model = String(row['Модель для клиента'] || '').trim();
      if (!model) continue;
      const info = q.addCatalog.run({
        model, type: SHEET_TYPES[String(row['Тип'] || '').trim().toLowerCase()] || null,
        price_from: sheetPrice(byPrefix(row, 'Цена от ฿/день')), price_day: sheetPrice(row['Цена ฿/день (1–6 дней)']),
        price_week: sheetPrice(row['Цена ฿/день (7–29 дней)']), price_month: sheetPrice(row['Цена ฿/день (от 30 дней)']),
        deposit: sheetPrice(row['Депозит ฿']),
        desc_en: String(row['Описание для клиента'] || '').trim(), desc_ru: String(row['Описание RU'] || '').trim(),
        desc_th: String(row['Описание TH'] || '').trim(), desc_zh: String(row['Описание ZH'] || '').trim(),
        photo: String(row['Фото (ссылка)'] || '').trim(), gallery: String(row['Фото — галерея'] || '').trim(), at
      });
      models += info.changes;
    }
    for (const row of vehicleRows) {
      const plate = String(row['Госномер'] || '').trim();
      const brand = String(row['Марка'] || '').trim();
      const model = String(row['Модель'] || '').trim();
      const clientModel = String(row['Модель для клиента'] || '').trim() || `${brand} ${model}`.trim();
      if (!plate && !clientModel) continue;
      const plateKey = keyOf(plate) || null;
      if (plateKey && q.byKey.get(plateKey)) { skipped.push(plate); continue; }
      const type = SHEET_TYPES[String(row['Тип'] || '').trim().toLowerCase()] || null;
      q.insert.run({
        plate, plate_key: plateKey, type, brand: brand || null, model: model || null, client_model: clientModel || null,
        year: String(row['Год выпуска'] || '').trim() || null, vin: String(row.VIN || '').trim() || null,
        color: String(row['Цвет'] || '').trim() || null, mileage: sheetInt(row['Текущий пробег']),
        service_date: sheetDate(row['Дата последнего ТО']), service_km: sheetInt(row['Пробег последнего ТО']),
        next_service_km: sheetInt(row['Следующее ТО по пробегу']), next_service_date: sheetDate(row['Следующее ТО по дате']),
        repair: SHEET_REPAIR[String(row['Статус'] || '').trim().toLowerCase()] || 'ok',
        responsible: String(row['Ответственный'] || '').trim() || null, inventory_date: sheetDate(row['Последняя инвентаризация']),
        photo: String(row['Фото'] || '').trim() || null, comment: String(row['Комментарий'] || '').trim() || null,
        sheet_id: String(row.ID || '').trim() || null, at, by: 'import'
      });
      ensureCatalogModel(clientModel, type);
      vehicles++;
    }
    q.log.run(at, 'import', null, 'import', JSON.stringify({ vehicles, models, skipped }));
    db.setSetting('fleet_portal', '1');
    db.raw.exec('COMMIT');
  } catch (err) {
    db.raw.exec('ROLLBACK');
    throw err;
  }
  console.log(`Fleet moved to the portal: ${vehicles} vehicles, ${models} catalog models${skipped.length ? `, skipped duplicate plates: ${skipped.join(', ')}` : ''}`);
  return { vehicles, models, skipped };
}

/** Google-таблицы на сервере нет — портал сразу главный */
export function markMovedWithoutSheet() {
  if (!fleetMoved()) db.setSetting('fleet_portal', '1');
}
