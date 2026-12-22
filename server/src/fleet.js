/**
 * ============================================================================
 * Автопарк: какие модели свободны на даты и сколько стоят
 * ============================================================================
 * Техника и каталог моделей — в базе портала (fleetStore.js): их правят на
 * вкладках «Парк» и «Сайт». Раньше это были листы Vehicles и Catalog
 * Google-таблицы — при первом запуске они один раз переносятся в портал.
 * Цены — вкладка «Прайс» (price.js), занятость — WS.Автопрокат.
 * ============================================================================
 */

import { getRows, getValues, sheetsEnabled as googleEnabled } from './google/sheets.js';
import { fleetMoved, importFromSheet, markMovedWithoutSheet, vehicleUnits, catalogMap, setRepair } from './fleetStore.js';
import { parsePrice, buildPricing, priceSheetNames, SEASONS_SHEET, quotePlate } from './pricing.js';
import { priceActive, importFromSheets, buildPortalPricing, priceFromByModel } from './price.js';
import { listActiveRequests, getSetting } from './db.js';
import { portalSnapshot, freeOnDates } from './vehicleStatus.js';
import { isSold, rememberSoldModels } from './sold.js';
import { comboOf } from './comboText.js';

const VEHICLES_SHEET = 'Vehicles';
const CATALOG_SHEET = 'Catalog';
// Пока парк в таблице — читаем не чаще раза в 2 минуты; из базы — быстро, кэш короткий
const CACHE_MS = 2 * 60 * 1000;
const PORTAL_CACHE_MS = 15 * 1000;

/** Данные парка есть всегда: в портале (раньше — только при подключённой таблице) */
export const fleetEnabled = true;

const VEHICLE_COL = {
  type: 'Тип',
  brand: 'Марка',
  model: 'Модель',
  plate: 'Госномер',
  status: 'Статус',
  rentFrom: 'Дата начала аренды',
  rentTo: 'Дата окончания аренды',
  clientModel: 'Модель для клиента'
};

const CATALOG_COL = {
  model: 'Модель для клиента',
  type: 'Тип',
  // Заголовок менялся («как на сайте» → «из прайса …»): ищем по началу
  priceFrom: 'Цена от ฿/день',
  pricePerDay: 'Цена ฿/день (1–6 дней)',
  pricePerDayWeek: 'Цена ฿/день (7–29 дней)',
  pricePerDayMonth: 'Цена ฿/день (от 30 дней)',
  deposit: 'Депозит ฿',
  // «Описание для клиента» — английское, остальные языки — в своих колонках
  description: 'Описание для клиента',
  descriptionRu: 'Описание RU',
  descriptionTh: 'Описание TH',
  descriptionZh: 'Описание ZH',
  photo: 'Фото (ссылка)',
  gallery: 'Фото — галерея'
};

// Значения колонки «Тип» в таблице → внутренние ключи бота
const TYPE_KEYS = { Car: 'car', Motorcycle: 'motorcycle', Scooter: 'scooter' };

let cache = null;
let lastError = null;

/** '20.12.2025' / '20.12.2025 14:00' / '2025-12-20' → '2025-12-20' */
export function parseSheetDate(value) {
  const text = String(value || '').trim();
  let m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(text);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  return m ? m[0] : null;
}

/** Значение колонки, заголовок которой начинается с prefix */
function byPrefix(row, prefix) {
  const key = Object.keys(row).find((k) => k.startsWith(prefix));
  return key ? row[key] : '';
}

/** Сезоны и листы цен; null — если листа «Сезоны» нет или он пуст */
async function loadPricing() {
  const seasonRows = await getRows(SEASONS_SHEET);
  const names = priceSheetNames(seasonRows);
  if (!names.length) return null;
  const sheets = await Promise.all(names.map((name) => getValues(`'${name}'!A2:I`).catch((err) => {
    console.error(`Price sheet "${name}" load failed:`, err.message);
    return [];
  })));
  return buildPricing(seasonRows, new Map(names.map((name, i) => [name, sheets[i]])));
}

/** Парк без проданных машин; проданные — отдельно (для сайта: «нет в наличии») */
async function loadFleet() {
  const all = await loadFleetAll();
  const sold = all.units.filter((u) => isSold(u.plate));
  if (sold.length) rememberSoldModels(sold);
  return { ...all, units: sold.length ? all.units.filter((u) => !isSold(u.plate)) : all.units, soldUnits: sold };
}

async function loadFleetAll() {
  if (cache && Date.now() - cache.loadedAt < (fleetMoved() ? PORTAL_CACHE_MS : CACHE_MS)) return cache;

  try {
    if (!fleetMoved() && !googleEnabled) markMovedWithoutSheet();
    if (fleetMoved()) return loadFromPortal();
    // Переезд: один раз читаем таблицу и переносим технику и каталог в портал
    const portal = priceActive();
    const [vehicleRows, catalogRows, sheetPricing] = await Promise.all([
      getRows(VEHICLES_SHEET),
      getRows(CATALOG_SHEET),
      portal ? Promise.resolve(null) : loadPricing().catch(() => null)
    ]);
    let pricing = sheetPricing;

    const catalog = new Map();
    for (const row of catalogRows) {
      const name = String(row[CATALOG_COL.model] || '').trim();
      if (!name) continue;
      catalog.set(name, {
        type: TYPE_KEYS[row[CATALOG_COL.type]] || null,
        priceFrom: parsePrice(byPrefix(row, CATALOG_COL.priceFrom)),
        pricePerDay: parsePrice(row[CATALOG_COL.pricePerDay]),
        pricePerDayWeek: parsePrice(row[CATALOG_COL.pricePerDayWeek]),
        pricePerDayMonth: parsePrice(row[CATALOG_COL.pricePerDayMonth]),
        deposit: parsePrice(row[CATALOG_COL.deposit]),
        description: String(row[CATALOG_COL.description] || '').trim(),
        descriptions: {
          en: String(row[CATALOG_COL.description] || '').trim(),
          ru: String(row[CATALOG_COL.descriptionRu] || '').trim(),
          th: String(row[CATALOG_COL.descriptionTh] || '').trim(),
          zh: String(row[CATALOG_COL.descriptionZh] || '').trim()
        },
        photo: String(row[CATALOG_COL.photo] || '').trim(),
        gallery: String(row[CATALOG_COL.gallery] || '').trim()
      });
    }

    const units = vehicleRows.map((row) => {
      const clientModel = String(row[VEHICLE_COL.clientModel] || '').trim()
        || `${row[VEHICLE_COL.brand] || ''} ${row[VEHICLE_COL.model] || ''}`.trim();
      return {
        plate: String(row[VEHICLE_COL.plate] || '').trim(),
        type: catalog.get(clientModel)?.type || TYPE_KEYS[row[VEHICLE_COL.type]] || null,
        model: clientModel,
        status: String(row[VEHICLE_COL.status] || '').trim(),
        rentFrom: parseSheetDate(row[VEHICLE_COL.rentFrom]),
        rentTo: parseSheetDate(row[VEHICLE_COL.rentTo])
      };
    });

    // Первый раз — переносим прайс из таблицы в портал (новые сезоны, ступень 28+)
    if (!portal && sheetPricing) {
      try { importFromSheets(sheetPricing, units, plateKey); } catch (err) { console.error('Price import failed:', err.message); }
    }
    if (priceActive()) {
      pricing = buildPortalPricing(units, plateKey);
      // «Цена от» на сайте — из прайса: самая низкая цена 28+ дней
      const from = priceFromByModel();
      for (const [model, entry] of catalog) if (from.has(model)) entry.priceFrom = from.get(model);
    }

    try {
      importFromSheet(vehicleRows, catalogRows);
      return loadFromPortal();
    } catch (err) {
      console.error('Fleet move to the portal failed (still reading the sheet):', err.message);
    }
    cache = { loadedAt: Date.now(), units, catalog, pricing };
    lastError = null;
    return cache;
  } catch (err) {
    lastError = err.message;
    // Если Google недоступен, работаем на последних загруженных данных
    if (cache) return cache;
    throw err;
  }
}

/** Парк из базы портала: техника, каталог, цены из «Прайса» */
function loadFromPortal() {
  const catalog = catalogMap();
  const units = vehicleUnits(catalog);
  let pricing = null;
  if (priceActive()) {
    pricing = buildPortalPricing(units, plateKey);
    // «Цена от» на сайте — из прайса: самая низкая цена 28+ дней
    const from = priceFromByModel();
    for (const [model, entry] of catalog) if (from.has(model)) entry.priceFrom = from.get(model);
  }
  cache = { loadedAt: Date.now(), units, catalog, pricing };
  lastError = null;
  return cache;
}


function overlaps(request, from, to) {
  return request.date_from && request.date_to && request.date_from <= to && request.date_to >= from;
}

/**
 * Цена модели на срок:
 * - заполнены тарифы по срокам → { perDay, total, deposit } (точная оценка);
 * - есть только цена «от» с сайта → { fromPerDay, deposit } (без суммы);
 * - ничего нет → null (цену уточнит менеджер).
 */
export function priceFor(entry, days) {
  if (!entry) return null;
  let perDay = entry.pricePerDay;
  if (days >= 7 && entry.pricePerDayWeek) perDay = entry.pricePerDayWeek;
  if (days >= 30 && entry.pricePerDayMonth) perDay = entry.pricePerDayMonth;
  if (perDay) return { perDay, total: perDay * days, deposit: entry.deposit };
  if (entry.priceFrom) return { fromPerDay: entry.priceFrom, deposit: entry.deposit };
  return null;
}

const sortPrice = (price) => price?.perDay || price?.fromPerDay || 0;

/** Госномер для сопоставления таблицы и Автопроката: только цифры ('ก 7072' → '7072') */
export function plateKey(plate) {
  return String(plate || '').replace(/\D/g, '');
}

// Заявки, которые «держат» машину (requestDeals.js holdingRequests): без брони, договора и привязанной
// аренды — те уже занимают машину в календаре. Кэш 10 секунд: сайт и бот спрашивают часто.
let holdCache = null;
async function holdList() {
  if (holdCache && Date.now() - holdCache.at < 10000) return holdCache.list;
  let list;
  try {
    const { holdingRequests } = await import('./requestDeals.js');
    list = holdingRequests();
  } catch (err) {
    console.error('Fleet: requests that hold a bike could not be checked, counting all open requests:', err.message);
    list = listActiveRequests();
  }
  holdCache = { at: Date.now(), list };
  return list;
}

/** Заявки изменились (новая, бронь, отказ) — пересчитать, кто держит машины */
/**
 * Карточки, которых нет в Автопрокате (в «Обзоре» — «Нет в Автопрокате»): клиентам (бот, сайт) их не предлагаем,
 * пока карточку не внесут в Автопрокат или Аналитику не ответят, что машина у нас (решение 22.12: 7920 ушла
 * от нас, а бот предлагал её как свободную). Менеджеры видят такие машины как раньше (staff: true).
 * Сверка с Автопрокатом выключена или снимка нет — правило не действует. Отметки Аналитика «ждём Автопрокат»
 * и «та же машина» (analystFleet.js) снимают запрет: машина подтверждена.
 */
export async function clientHiddenPlates(units = loadedUnits()) {
  const { getWsSnapshot } = await import('./ws/sync.js');
  const ws = getWsSnapshot();
  if (!ws?.cars?.length) return new Set();
  const inWs = new Set(ws.cars.map((c) => plateKey(c.plate)));
  let marks = {};
  try { marks = JSON.parse(getSetting('analyst.fleet_marks') || '{}') || {}; } catch { marks = {}; }
  const hidden = new Set(units.map((u) => plateKey(u.plate))
    // «Наша, в аренде» (ответ Аналитику) — прятать и дальше: портал считает её свободной, а она у клиента
    .filter((k) => k && !inWs.has(k) && (!['keep', 'same'].includes(marks[`p:${k}`]?.kind) || marks[`p:${k}`]?.rented)));
  // Снимок Автопроката неполный (сбой загрузки) — не прячем полпарка
  return hidden.size > Math.max(3, units.length * 0.2) ? new Set() : hidden;
}

async function clientUnits(units) {
  const hidden = await clientHiddenPlates(units);
  return hidden.size ? units.filter((u) => !hidden.has(plateKey(u.plate))) : units;
}

export function resetHolds() {
  holdCache = null;
}

/**
 * Сколько единиц каждой модели «держат» заявки на эти даты.
 * except(request) → true — эту заявку не считать (бот говорит с её же клиентом: своя заявка не прячет машину).
 */
async function heldByModel(from, to, except = null) {
  const held = new Map();
  for (const [model, x] of await holdsByModel(from, to, except)) held.set(model, x.n);
  return held;
}

/** То же с датами: model → { n, until } — until — последний день, который держат заявки (бот: «под запросом до …») */
async function holdsByModel(from, to, except = null) {
  const held = new Map();
  const hold = (model, r) => {
    if (!model || !overlaps(r, from, to)) return;
    const x = held.get(model) || { n: 0, until: null, list: [] };
    x.n += 1;
    if (!x.until || r.date_to > x.until) x.until = r.date_to;
    x.list.push({ from: r.date_from, to: r.date_to });
    held.set(model, x);
  };
  for (const request of await holdList()) {
    if (except && except(request)) continue;
    // Комбо (combo.js): заявка держит каждую модель только на её дни — нужную на свободные, замену на остальные
    const combo = comboOf(request.combo);
    if (combo) {
      const seen = new Set();
      for (const seg of combo.segments) {
        if (seen.has(seg.model)) continue;
        seen.add(seg.model);
        const days = combo.segments.filter((x) => x.model === seg.model);
        hold(seg.model, { date_from: days[0].from, date_to: days[days.length - 1].to });
      }
      continue;
    }
    hold(request.model, request);
  }
  return held;
}

/**
 * Свободные единицы по статусам портала (отчёты рабочей группы, события портала,
 * ремонт из карточки — vehicleStatus.js). WS.Автопрокат сюда не смотрит: он только сверяется.
 */
function freeByPortal(units, vehicleType, from, to) {
  const snapshot = portalSnapshot(units);
  const carByPlate = new Map(snapshot.cars.map((c) => [plateKey(c.plate), c]));
  const byModel = new Map();
  for (const unit of units) {
    if (unit.type !== vehicleType || !unit.model) continue;
    if (!byModel.has(unit.model)) byModel.set(unit.model, { plates: [] });
    const car = carByPlate.get(plateKey(unit.plate));
    if (car && unit.plate && freeOnDates(car, from, to)) byModel.get(unit.model).plates.push(unit.plate);
  }
  return byModel;
}

/**
 * Свободные модели нужного типа на даты: [{ model, freePlates, units, held, price }].
 * Занятость — по статусам портала, цены — из «Прайса». Заявки, которые уже
 * приняты ботом на эти даты, «придерживают» единицы: units — сколько свободно за их вычетом,
 * held — сколько придержано. except(request) — заявку не считать (своя заявка клиента).
 * withHeld — вернуть и модели, все свободные единицы которых держат чужие заявки:
 * { units: 0, held, heldOnly: true, heldUntil } (бот говорит «⏳ под запросом другого клиента до …»).
 */
export async function findAvailableModels(vehicleType, from, to, { except = null, withHeld = false, staff = false } = {}) {
  const { catalog, pricing } = await loadFleet();
  // Тот же список, что у снимка статусов (снимок не пересчитывается на каждый запрос); клиентам — без карточек «нет в Автопрокате»
  const units = staff ? loadedUnits() : await clientUnits(loadedUnits());
  // Все дни по календарю: с 28 по 30 — 3 суток
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;

  const byModel = freeByPortal(units, vehicleType, from, to);

  const holds = await holdsByModel(from, to, except);
  const result = [];
  for (const [model, { plates }] of byModel) {
    const heldN = holds.get(model)?.n || 0;
    if (plates.length - heldN <= 0) {
      // Свободна по календарю, но все единицы держат чужие заявки — «под запросом», не «свободна»
      if (withHeld && plates.length) {
        const quoted = plates.map((plate) => quotePlate(pricing, plateKey(plate), from, to)).filter(Boolean).sort((a, b) => a.total - b.total);
        result.push({ model, freePlates: [], units: 0, held: heldN, heldOnly: true, heldUntil: holds.get(model)?.until || null, price: quoted[0] || priceFor(catalog.get(model), days) });
      }
      continue;
    }
    // Цена: сезонный прайс (самая дешёвая из свободных единиц) → цена «от» из каталога
    const quoted = plates
      .map((plate) => ({ plate, price: quotePlate(pricing, plateKey(plate), from, to) }))
      .filter((q) => q.price)
      .sort((a, b) => a.price.total - b.price.total);
    // Самую дешёвую единицу ставим первой — менеджер увидит её в карточке заявки
    const freePlates = quoted.length ? [quoted[0].plate, ...plates.filter((p) => p !== quoted[0].plate)] : plates;
    result.push({ model, freePlates, units: plates.length - heldN, held: heldN, price: quoted[0]?.price || priceFor(catalog.get(model), days) });
  }

  // Сначала модели с ценой (от дешёвых к дорогим), потом без цены по алфавиту
  return result.sort((a, b) => {
    const pa = sortPrice(a.price);
    const pb = sortPrice(b.price);
    if (pa && pb) return pa - pb;
    if (pa || pb) return pa ? -1 : 1;
    return a.model.localeCompare(b.model);
  });
}

/**
 * Всё для расчёта комбо (combo.js) на даты: единицы (клиентам — без карточек «нет в Автопрокате»),
 * машина портала по госномеру, заявки, которые держат модели (model → { list: [{ from, to }] }),
 * прайс и каталог. except — свою заявку клиента не считать.
 */
export async function comboGrid(from, to, { except = null, staff = false } = {}) {
  const { catalog, pricing } = await loadFleet();
  const units = staff ? loadedUnits() : await clientUnits(loadedUnits());
  const snapshot = portalSnapshot(units);
  const carByPlate = new Map(snapshot.cars.map((c) => [plateKey(c.plate), c]));
  const holds = await holdsByModel(from, to, except);
  return { units, carByPlate, holds, pricing, catalog };
}

/**
 * Модели нужного типа, занятые на даты (сайт показывает их под свободными): [{ model, freeFrom, held }].
 * freeFrom — с какого дня модель можно взять: первый день внутри срока, с которого хоть одна
 * единица свободна до конца срока; нет такого — первый свободный день после срока (ищем 90 дней).
 * null — не нашли, или единицы свободны, но их «придержали» принятые заявки (дату не обещаем).
 * held — по календарю модель свободна на весь срок, но все свободные единицы держат заявки:
 * сайт пишет «⏳ Под запросом — оставьте заявку, менеджер подтвердит» (такие — первыми).
 */
export async function busyModels(vehicleType, from, to, freeNames = []) {
  await loadFleet();
  const units = await clientUnits(loadedUnits());
  const skip = new Set(freeNames);
  const snapshot = portalSnapshot(units);
  const carByPlate = new Map(snapshot.cars.map((c) => [plateKey(c.plate), c]));
  const byModel = new Map();
  for (const u of units) {
    if (u.type !== vehicleType || !u.model || skip.has(u.model)) continue;
    if (!byModel.has(u.model)) byModel.set(u.model, []);
    const car = carByPlate.get(plateKey(u.plate));
    if (car) byModel.get(u.model).push(car);
  }
  const iso = (t) => new Date(t).toISOString().slice(0, 10);
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  const result = [];
  for (const [model, cars] of byModel) {
    let freeFrom = null;
    const held = cars.some((c) => freeOnDates(c, from, to));
    if (cars.length && !held) {
      for (let t = start + 86400000; t <= end && !freeFrom; t += 86400000) {
        if (cars.some((c) => freeOnDates(c, iso(t), to))) freeFrom = iso(t);
      }
      for (let t = end + 86400000; t <= start + 90 * 86400000 && !freeFrom; t += 86400000) {
        if (cars.some((c) => freeOnDates(c, iso(t), iso(t)))) freeFrom = iso(t);
      }
    }
    result.push({ model, freeFrom, held });
  }
  // «Под запросом» — первыми; дальше раньше освобождается — выше; без даты — в конце
  return result.sort((a, b) => Number(b.held) - Number(a.held) || (a.freeFrom || '9999').localeCompare(b.freeFrom || '9999') || a.model.localeCompare(b.model));
}

/**
 * Подбор по бюджету (калькулятор портала и сайт): все модели на даты — цена, залог и сколько
 * единиц свободно. Цена — самая дешёвая свободная единица (как в подборе и заявке), нет
 * свободных — самая дешёвая из всех. Модели без цены на эти даты пропускаем: их не сравнить
 * с бюджетом. holdRequests — вычесть единицы, которые «держат» заявки бота (как на сайте).
 *   [{ model, type, total, perDay, deposit, free, count }]
 */
export async function budgetModels(from, to, { type = null, holdRequests = false, staff = false } = {}) {
  const { pricing } = await loadFleet();
  const all = staff ? loadedUnits() : await clientUnits(loadedUnits());
  const units = all.filter((u) => u.model && u.plate && (!type || u.type === type));
  const snapshot = portalSnapshot(units);
  const carByPlate = new Map(snapshot.cars.map((c) => [plateKey(c.plate), c]));
  const held = holdRequests ? await heldByModel(from, to) : new Map();
  const byModel = new Map();
  for (const u of units) {
    const row = byModel.get(u.model) || { model: u.model, type: u.type || null, plates: [], freePlates: [] };
    if (!row.type && u.type) row.type = u.type;
    row.plates.push(u.plate);
    const car = carByPlate.get(plateKey(u.plate));
    if (car && freeOnDates(car, from, to)) row.freePlates.push(u.plate);
    byModel.set(u.model, row);
  }
  const cheapest = (plates) => plates.map((p) => quotePlate(pricing, plateKey(p), from, to)).filter(Boolean).sort((a, b) => a.total - b.total)[0] || null;
  const out = [];
  for (const row of byModel.values()) {
    const free = Math.max(0, row.freePlates.length - (held.get(row.model) || 0));
    const q = (free ? cheapest(row.freePlates) : null) || cheapest(row.plates);
    if (!q?.total) continue;
    out.push({ model: row.model, type: row.type, total: q.total, perDay: q.perDay, deposit: q.deposit || 0, free, count: row.plates.length });
  }
  return out.sort((a, b) => a.total - b.total || a.model.localeCompare(b.model));
}

/**
 * Выбранная клиентом модель (на сайте) на даты: сколько дней из срока свободна лучшая её
 * единица и в какие дни, плюс похожие модели, свободные на весь срок (ближе по цене — первыми).
 * Свободна на 50% срока и больше, но не вся — предлагаем её на эти дни и замену на остальные.
 * Считает заявки так же, как список свободных: все единицы, свободные на весь срок, держат
 * заявки — fully = false, held = true («⏳ Под запросом»). except — как у findAvailableModels.
 *   { model, type, days, freeDays, ranges: [{ from, to }], fully, partial, held, similar: [{ model, price }] }
 */
export async function wantedModelOffer(model, from, to, vehicleType = null, { except = null } = {}) {
  const { catalog } = await loadFleet();
  const units = await clientUnits(loadedUnits());
  let want = String(model || '').trim().toLowerCase();
  const ofType = (u) => u.model && (!vehicleType || u.type === vehicleType);
  // Имя не точное («S07» вместо «Deepal S07») — модель, в названии которой есть эти слова, как в календаре модели
  if (want.length >= 3 && !units.some((u) => ofType(u) && u.model.toLowerCase() === want)) {
    const near = units.find((u) => ofType(u) && (u.model.toLowerCase().includes(want) || want.includes(u.model.toLowerCase())));
    if (near) want = near.model.toLowerCase();
  }
  const mine = units.filter((u) => ofType(u) && u.model.toLowerCase() === want);
  const type = vehicleType || mine[0]?.type || catalog.get(model)?.type || null;
  const dayList = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86400000) dayList.push(new Date(t).toISOString().slice(0, 10));
  const snapshot = portalSnapshot(units);
  const carByPlate = new Map(snapshot.cars.map((c) => [plateKey(c.plate), c]));
  let best = null;
  let fullUnits = 0;
  for (const u of mine) {
    const car = carByPlate.get(plateKey(u.plate));
    if (!car) continue;
    const free = dayList.map((d) => freeOnDates(car, d, d));
    const n = free.filter(Boolean).length;
    if (n === dayList.length && dayList.length) fullUnits += 1;
    if (!best || n > best.n) best = { n, free };
  }
  const ranges = [];
  (best?.free || []).forEach((ok, i) => {
    if (!ok) return;
    const last = ranges[ranges.length - 1];
    if (last && last.end === i - 1) { last.end = i; last.to = dayList[i]; } else ranges.push({ from: dayList[i], to: dayList[i], end: i });
  });
  const freeDays = best?.n || 0;
  const days = dayList.length;
  const name = mine[0]?.model || model;
  // Свободные на весь срок единицы держат заявки — модель «под запросом», а не свободна
  const held = days > 0 && freeDays === days && fullUnits - ((await heldByModel(from, to, except)).get(name) || 0) <= 0;
  const fully = days > 0 && freeDays === days && !held;
  let similar = [];
  if (!fully && type) {
    const ref = sortPrice(catalog.get(name) ? priceFor(catalog.get(name), days) : null);
    similar = (await findAvailableModels(type, from, to, { except })).filter((o) => o.model.toLowerCase() !== want)
      .sort((a, b) => (ref ? Math.abs(sortPrice(a.price) - ref) - Math.abs(sortPrice(b.price) - ref) : 0))
      .slice(0, 3).map((o) => ({ model: o.model, price: o.price || null }));
  }
  return {
    // name — как модель называется в парке; unknown — такой модели в парке нет (бот не говорит «занята»)
    model, name: mine[0]?.model || null, unknown: !mine.length, type, days, freeDays, fully, held, partial: !fully && !held && freeDays > 0 && freeDays * 2 >= days,
    ranges: ranges.map(({ from: f, to: t2 }) => ({ from: f, to: t2 })), similar
  };
}

/**
 * Когда модель свободна в ближайшие days дней (с from, обычно сегодня): дни, когда свободна хоть одна
 * её единица, склеены в периоды. Для бота: «когда свободен Harley?».
 * Заявки других клиентов держат единицы так же, как в списке свободных на даты (решение владельца 17.12):
 * день, когда все свободные единицы держат заявки, — не «свободен», а «под запросом» (held).
 * except(request) — свою заявку клиента не считать.
 *   { model, type, units, from, to, ranges: [{ from, to }], held: [{ from, to }] } или null (модели нет в парке)
 */
export async function modelFreeRanges(model, from, days = 60, { except = null } = {}) {
  const { catalog } = await loadFleet();
  const units = await clientUnits(loadedUnits());
  const want = String(model || '').trim().toLowerCase();
  // Точное имя из каталога; иначе — модель, в названии которой есть эти слова («Harley-Davidson Sportster S»)
  let name = units.find((u) => u.model && u.model.toLowerCase() === want)?.model;
  if (!name && want.length >= 3) name = units.find((u) => u.model && (u.model.toLowerCase().includes(want) || want.includes(u.model.toLowerCase())))?.model;
  if (!name) return null;
  const mine = units.filter((u) => u.model === name);
  const snapshot = portalSnapshot(units);
  const carByPlate = new Map(snapshot.cars.map((c) => [plateKey(c.plate), c]));
  const cars = mine.map((u) => carByPlate.get(plateKey(u.plate))).filter(Boolean);
  const last = new Date(Date.parse(`${from}T00:00:00Z`) + (days - 1) * 86400000).toISOString().slice(0, 10);
  const holds = (await holdsByModel(from, last, except)).get(name)?.list || [];
  const ranges = [];
  const held = [];
  const push = (list, day, t) => {
    const prev = list[list.length - 1];
    if (prev && prev.next === day) { prev.to = day; } else list.push({ from: day, to: day });
    list[list.length - 1].next = new Date(t + 86400000).toISOString().slice(0, 10);
  };
  let to = from;
  for (let i = 0, t = Date.parse(`${from}T00:00:00Z`); i < days; i += 1, t += 86400000) {
    const day = new Date(t).toISOString().slice(0, 10);
    to = day;
    const freeN = cars.filter((car) => freeOnDates(car, day, day)).length;
    if (!freeN) continue;
    const heldN = holds.filter((h) => h.from <= day && h.to >= day).length;
    push(freeN - heldN > 0 ? ranges : held, day, t);
  }
  const clean = (list) => list.map(({ from: f, to: t2 }) => ({ from: f, to: t2 }));
  return {
    model: mine[0].model, type: mine[0].type || catalog.get(mine[0].model)?.type || null, units: cars.length,
    from, to, ranges: clean(ranges), held: clean(held)
  };
}

/* ------------------------------------- Модель «как написали в группе» → единицы парка */

// Марки и шум: в отчётах пишут «Honda ADV350 (black)», «X2 Honda ADV350», «ADV 350 #», «ADV 2 350 cc»
const BRAND_WORDS = new Set(['honda', 'yamaha', 'kawasaki', 'ducati', 'harley', 'davidson', 'hd', 'triumph', 'suzuki', 'royal', 'enfield',
  'lambretta', 'haval', 'toyota', 'ford', 'byd', 'deepal', 'hyundai', 'cfmoto', 'cyclone', 'new']);
const NOISE_WORDS = new Set(['cc', 'bike', 'scooter', 'car', 'moto', 'motorbike', 'motorcycle', 'pcs', 'units', 'unit']);
const COLOUR_WORDS = {
  black: ['black', 'чёрный', 'черный', 'чёрная', 'черная'], white: ['white', 'белый', 'белая'], grey: ['grey', 'gray', 'серый', 'серая'],
  red: ['red', 'красный', 'красная'], blue: ['blue', 'синий', 'синяя', 'голубой'], green: ['green', 'khaki', 'зелёный', 'зеленый', 'хаки'],
  silver: ['silver', 'серебристый'], yellow: ['yellow', 'жёлтый', 'желтый'], orange: ['orange', 'оранжевый']
};
const COLOUR_OF = new Map(Object.entries(COLOUR_WORDS).flatMap(([c, words]) => words.map((w) => [w, c])));

/** Слова названия: буквы и цифры отдельно («ADV350» → adv, 350), без цвета, количества, «cc» и «#» */
function modelTokens(text) {
  const raw = String(text || '').toLowerCase()
    .replace(/^\s*(?:x\s*\d+|\d+\s*[x×*])\s+/u, ' ')
    .replace(/[\p{Extended_Pictographic}]/gu, ' ');
  const colours = new Set();
  const tokens = [];
  for (const t of raw.match(/\p{L}+|\p{N}+/gu) || []) {
    if (COLOUR_OF.has(t)) { colours.add(COLOUR_OF.get(t)); continue; }
    if (NOISE_WORDS.has(t)) continue;
    tokens.push(t);
  }
  return { tokens, colours: [...colours] };
}

/**
 * Единицы парка, которые подходят под название из отчёта группы: [{ plate, model, colour }].
 * Сначала все значимые слова отчёта есть в названии модели; нет — без одиночных цифр («ADV 2 350»);
 * нет — слитно («XADV750» ≈ «X-ADV 750»). Машины нужного цвета — первыми.
 */
export function unitsLike(text, units = loadedUnits()) {
  const { tokens, colours } = modelTokens(text);
  const list = units.filter((u) => u.model && u.plate);
  const tok = new Map(list.map((u) => [u, new Set(modelTokens(u.model).tokens)]));
  const main = tokens.filter((t) => !BRAND_WORDS.has(t));
  if (!main.length) {
    // Только марка («Harley»): подходит, если у этой марки в парке одна модель
    if (!tokens.length) return [];
    const hit = list.filter((u) => tokens.every((t) => tok.get(u).has(t)));
    return new Set(hit.map((u) => u.model)).size === 1 ? hit.map((u) => ({ plate: u.plate, model: u.model, colour: null })) : [];
  }
  const long = main.filter((t) => !/^\d$/.test(t));
  const tries = [
    (u) => main.every((t) => tok.get(u).has(t)),
    (u) => long.length > 0 && long.every((t) => tok.get(u).has(t)),
    (u) => { const k = main.join(''); return k.length >= 4 && modelKeyOf(u.model).includes(k); }
  ];
  let hit = [];
  for (const fits of tries) { hit = list.filter(fits); if (hit.length) break; }
  if (!hit.length) {
    // Лишнее слово («Haval Jolion Ultra»): больше всего совпавших слов, все числа совпали, хоть одно слово из букв
    const nums = long.filter((t) => /^\d+$/.test(t));
    const score = (u) => (nums.every((t) => tok.get(u).has(t)) && long.some((t) => /^\p{L}{3,}$/u.test(t) && tok.get(u).has(t))
      ? long.filter((t) => tok.get(u).has(t)).length : 0);
    const best = Math.max(0, ...list.map(score));
    if (best) hit = list.filter((u) => score(u) === best);
  }
  const colourOf = (u) => {
    const ws = modelTokens(u.wsName || '');
    return ws.colours.find((c) => colours.includes(c)) || null;
  };
  return hit.map((u) => ({ plate: u.plate, model: u.model, colour: colours.length ? colourOf(u) : null }))
    .sort((a, b) => Number(Boolean(b.colour)) - Number(Boolean(a.colour)));
}
const modelKeyOf = (v) => String(v || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * Какие единицы этой модели свободны на даты (для брони без госномера): { model, units, free } —
 * госномера всех подходящих и свободных на весь срок. Нужный цвет — первым.
 */
export async function freeUnitsLike(text, from, to) {
  await loadFleet();
  return freePlatesLike(text, from, to);
}
/** То же без загрузки парка (уже загружен): snap — готовый снимок портала, чтобы не строить его на каждую бронь */
export function freePlatesLike(text, from, to, snap = null) {
  const units = loadedUnits();
  const like = unitsLike(text, units);
  if (!like.length) return { model: null, units: [], free: [] };
  const byPlate = new Map((snap || portalSnapshot(units)).cars.map((c) => [plateKey(c.plate), c]));
  const free = like.filter((u) => { const car = byPlate.get(plateKey(u.plate)); return car && from && to && freeOnDates(car, from, to); });
  return { model: [...new Set(like.map((u) => u.model))].join(' / '), units: like.map((u) => u.plate), free: free.map((u) => u.plate) };
}

/** Модель из каталога, названная в тексте («Интересует Honda Click 160 с …» — сообщение с сайта) */
export async function modelInText(text) {
  const { catalog } = await loadFleet();
  const low = String(text || '').toLowerCase();
  let found = null;
  for (const [name, info] of catalog) {
    if (name && low.includes(name.toLowerCase()) && (!found || name.length > found.model.length)) found = { model: name, type: info?.type || null };
  }
  if (found && !found.type) found.type = loadedUnits().find((u) => u.model === found.model)?.type || null;
  return found;
}

/** Текущие данные таблицы (для синхронизации с Автопрокатом) */
export function getFleet() {
  return loadFleet();
}

/** Цены «Прайса» из уже загруженного парка (без загрузки); null — парк ещё не загружен */
export function pricingNow() {
  return cache?.pricing || null;
}

/** Перечитать таблицу при следующем обращении (после правки с сайта сотрудников) */
export function invalidateFleet() {
  if (cache) cache.loadedAt = 0;
  holdCache = null;
}

/** Снимок статусов портала прямо сейчас (для «Обзора», сводки, сайта); null — парк ещё не загружен */
export function portalSnapshotNow() {
  if (!cache) return null;
  const snap = portalSnapshot(loadedUnits());
  settleRepairs(snap);
  return snap;
}

/** Техника с «Нужен ремонт» заехала в сервис (из портала, отчёта группы или проверки по WS) — флажок в карточке снимаем */
function settleRepairs(snap) {
  const done = (snap?.cars || []).filter((c) => c.repairDone && c.vehicleId);
  if (!done.length) return;
  for (const c of done) {
    try { setRepair(c.vehicleId, 'ok', 'auto: в сервисе'); } catch (err) { console.error(`Repair flag ${c.plate}:`, err.message); }
  }
  invalidateFleet();
}

/** Парк без архива из уже загруженных данных */
function loadedUnits() {
  if (!cache) return [];
  if (cache.activeUnits && cache.activeFor === cache.units) return cache.activeUnits;
  cache.activeUnits = cache.units.filter((u) => !isSold(u.plate));
  cache.activeFor = cache.units;
  return cache.activeUnits;
}

/** Парк для ИИ клиентского бота: модели, тип, сколько единиц и госномера (для цен) */
export async function botCatalog() {
  await loadFleet();
  const out = new Map();
  for (const u of loadedUnits()) {
    if (!u.model) continue;
    const row = out.get(u.model) || { model: u.model, type: u.type || null, plates: [] };
    if (!row.type && u.type) row.type = u.type;
    if (u.plate) row.plates.push(plateKey(u.plate));
    out.set(u.model, row);
  }
  return [...out.values()].sort((a, b) => (a.type || '').localeCompare(b.type || '') || a.model.localeCompare(b.model));
}

/** Снимок статусов портала (с загрузкой парка) */
export async function getPortalSnapshot() {
  await loadFleet();
  return portalSnapshotNow();
}

/**
 * Брони и аренды, которые есть только в Автопрокате (в портале на эти дни ничего) — текущие и будущие.
 * Считает и при выключенной сверке: так видно, безопасно ли ставить «Не сверять с Автопрокатом»
 */
export async function wsOnlyPlan(ws) {
  await loadFleet();
  if (!ws) return [];
  const snap = portalSnapshot(loadedUnits(), Date.now(), null, { ws });
  return snap.cars.flatMap((c) => (c.plan || []).filter((p) => p.src === 'ws').map((p) => ({ plate: c.plate, model: c.model, kind: p.kind, from: p.from, to: p.to })));
}

/** Занятость техники на любые даты (календарь: прошлое и дальше месяца вперёд); from, to — мс */
export async function calendarSnapshot(from, to) {
  await loadFleet();
  return portalSnapshot(loadedUnits(), Date.now(), { from, to });
}

/** Загрузка при старте сервера (и переезд парка из таблицы, если ещё не было) */
export function warmUpFleet() {
  loadFleet().catch((err) => console.error('Fleet warm-up failed:', err.message));
}

export function fleetStatus() {
  return {
    enabled: true,
    source: fleetMoved() ? 'portal' : 'sheet',
    units: cache ? cache.units.length : 0,
    catalogModels: cache ? cache.catalog.size : 0,
    seasons: cache?.pricing ? cache.pricing.seasons.length : 0,
    verifiedSeasons: cache?.pricing ? [...new Set(cache.pricing.seasons.filter((s) => s.verified).map((s) => s.name))] : [],
    loadedAt: cache ? new Date(cache.loadedAt).toISOString() : null,
    error: lastError
  };
}

// Прежнее имя «таблица подключена» — теперь «данные парка есть» (их читают дашборд, сайт, CRM)
export { fleetEnabled as sheetsEnabled };
