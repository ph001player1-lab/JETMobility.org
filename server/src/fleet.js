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
import { parsePrice, buildPricing, priceSheetNames, SEASONS_SHEET, quotePlate, quoteDetail } from './pricing.js';
import { priceActive, importFromSheets, buildPortalPricing, priceFromByModel } from './price.js';
import { getSetting, raw } from './db.js';
import { portalSnapshot, freeOnDates, freeChecker } from './vehicleStatus.js';
import { carsForClients, isPaused } from './saleStop.js';
import { isSold, rememberSoldModels } from './sold.js';
import { coloursIn, fleetNames, modelsNamed, vehicleColours } from './vehicleNames.js';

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

/** Был ли после отметки отчёт группы об этой машине (выдача, возврат, продление, «свободна») */
const reportedSince = (key, at) => Boolean(raw.prepare(`SELECT 1 FROM wa_message_plates p JOIN wa_messages m ON m.id = p.message_id
  WHERE p.plate = ? AND m.ts > ? AND p.role != 'from' AND m.status = 'ok' LIMIT 1`).get(key, at || ''));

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
    // «Наша, в аренде» (ответ Аналитику) — прятать и дальше: портал считает её свободной, а она у клиента.
    // Появился новый отчёт о ней — статус уже верный, больше не прячем
    .filter((k) => k && !inWs.has(k) && (!['keep', 'same'].includes(marks[`p:${k}`]?.kind) || (marks[`p:${k}`].rented && !reportedSince(k, marks[`p:${k}`].at)))));
  // Снимок Автопроката неполный (сбой загрузки) — не прячем полпарка
  return hidden.size > Math.max(3, units.length * 0.2) ? new Set() : hidden;
}

async function clientUnits(units) {
  const hidden = await clientHiddenPlates(units);
  return hidden.size ? units.filter((u) => !hidden.has(plateKey(u.plate))) : units;
}

/**
 * Свободные единицы по статусам портала (отчёты рабочей группы, события портала,
 * ремонт из карточки — vehicleStatus.js). WS.Автопрокат сюда не смотрит: он только сверяется.
 */
/** Машины по номеру, какими их видят клиенты: модель «не продаём до даты» (saleStop.js) занята */
function clientCars(units) {
  const modelOf = new Map(units.map((u) => [plateKey(u.plate), u.model]));
  return new Map(carsForClients(portalSnapshot(units).cars, (c) => modelOf.get(plateKey(c.plate)) || c.model).map((c) => [plateKey(c.plate), c]));
}
const staffCars = (units) => new Map(portalSnapshot(units).cars.map((c) => [plateKey(c.plate), c]));

function freeByPortal(units, vehicleType, from, to, staff = false) {
  const carByPlate = staff ? staffCars(units) : clientCars(units);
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
 * Свободные модели нужного типа на даты: [{ model, freePlates, units, price }].
 * Занятость — по статусам портала (бронь, аренда, ремонт), цены — из «Прайса». Заявки машину не держат:
 * держит только бронь (решение владельца 22.12 — заявка ещё не договорённость, а их много).
 */
export async function findAvailableModels(vehicleType, from, to, { staff = false } = {}) {
  const { catalog, pricing } = await loadFleet();
  // Тот же список, что у снимка статусов (снимок не пересчитывается на каждый запрос); клиентам — без карточек «нет в Автопрокате»
  const units = staff ? loadedUnits() : await clientUnits(loadedUnits());
  // Все дни по календарю: с 28 по 30 — 3 суток
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;

  const byModel = freeByPortal(units, vehicleType, from, to, staff);

  const result = [];
  for (const [model, { plates }] of byModel) {
    if (!plates.length) continue;
    // Цена: сезонный прайс (самая дешёвая из свободных единиц) → цена «от» из каталога
    const quoted = plates
      .map((plate) => ({ plate, price: quotePlate(pricing, plateKey(plate), from, to) }))
      .filter((q) => q.price)
      .sort((a, b) => a.price.total - b.price.total);
    // Самую дешёвую единицу ставим первой — менеджер увидит её в карточке заявки
    const freePlates = quoted.length ? [quoted[0].plate, ...plates.filter((p) => p !== quoted[0].plate)] : plates;
    result.push({ model, freePlates, units: plates.length, price: quoted[0]?.price || priceFor(catalog.get(model), days) });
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
 * машина портала по госномеру, прайс и каталог. Занятость — только брони, аренды и ремонт.
 */
export async function comboGrid(from, to, { staff = false } = {}) {
  const { catalog, pricing } = await loadFleet();
  const units = staff ? loadedUnits() : await clientUnits(loadedUnits());
  return { units, carByPlate: staff ? staffCars(units) : clientCars(units), pricing, catalog };
}

/**
 * С какого дня занятую модель можно взять: первый день внутри срока, с которого хоть одна
 * единица свободна до конца срока; нет такого — первый свободный день после срока (ищем 90 дней).
 * null — не нашли.
 */
function firstFreeDay(cars, from, to) {
  if (!cars.length) return null;
  const iso = (t) => new Date(t).toISOString().slice(0, 10);
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  for (let t = start + 86400000; t <= end; t += 86400000) {
    if (cars.some((c) => freeOnDates(c, iso(t), to))) return iso(t);
  }
  for (let t = end + 86400000; t <= start + 90 * 86400000; t += 86400000) {
    if (cars.some((c) => freeOnDates(c, iso(t), iso(t)))) return iso(t);
  }
  return null;
}

/** Модели нужного типа, занятые на даты (сайт показывает их под свободными): [{ model, freeFrom }] */
export async function busyModels(vehicleType, from, to, freeNames = []) {
  await loadFleet();
  const units = await clientUnits(loadedUnits());
  // Модель, снятую с продажи без даты, не показываем и среди занятых
  const skip = new Set([...freeNames, ...units.map((u) => u.model).filter((m, i, all) => m && all.indexOf(m) === i && isPaused(m))]);
  const carByPlate = clientCars(units);
  const byModel = new Map();
  for (const u of units) {
    if (u.type !== vehicleType || !u.model || skip.has(u.model)) continue;
    if (!byModel.has(u.model)) byModel.set(u.model, []);
    const car = carByPlate.get(plateKey(u.plate));
    if (car) byModel.get(u.model).push(car);
  }
  const result = [];
  for (const [model, cars] of byModel) {
    // Свободна на весь срок — это не «занятая» (её нет в freeNames только у клиентов с «нет в Автопрокате»)
    if (cars.some((c) => freeOnDates(c, from, to))) continue;
    result.push({ model, freeFrom: firstFreeDay(cars, from, to) });
  }
  // Раньше освобождается — выше; без даты — в конце
  return result.sort((a, b) => (a.freeFrom || '9999').localeCompare(b.freeFrom || '9999') || a.model.localeCompare(b.model));
}

/**
 * Подбор по бюджету на сайте (в портале — dateBoard): все модели на даты — цена, залог и сколько
 * единиц свободно. Цена — самая дешёвая свободная единица (как в подборе и заявке), нет
 * свободных — самая дешёвая из всех. Модели без цены на эти даты пропускаем: их не сравнить
 * с бюджетом.
 *   [{ model, type, total, perDay, deposit, free, count }]
 */
export async function budgetModels(from, to, { type = null } = {}) {
  const { pricing } = await loadFleet();
  const all = await clientUnits(loadedUnits());
  const units = all.filter((u) => u.model && u.plate && (!type || u.type === type));
  const carByPlate = clientCars(units);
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
    const free = row.freePlates.length;
    const q = (free ? cheapest(row.freePlates) : null) || cheapest(row.plates);
    if (!q?.total) continue;
    out.push({ model: row.model, type: row.type, total: q.total, perDay: q.perDay, deposit: q.deposit || 0, free, count: row.plates.length });
  }
  return out.sort((a, b) => a.total - b.total || a.model.localeCompare(b.model));
}

/**
 * «🔎 Что свободно на даты» в портале (freeBoard.js): все модели сразу, свободные и занятые, — по тем же
 * правилам, что подбор на сайте (findAvailableModels и busyModels), поэтому списки совпадают.
 * grid — comboGrid() на эти же даты: для сотрудника в нём и карточки, которых нет в Автопрокате.
 *   [{ model, type, price, count, units: [свободные единицы, дешёвая первой], freeFrom, cars }]
 * price — как в калькуляторе (quoteDetail): каждый день по своему сезону, отрезки сезонов — в parts.
 * cars — [{ unit, car, free }] по всем единицам модели, свободные первыми: для календаря (freeBoard.js)
 */
export function dateBoard({ units, carByPlate, pricing, catalog }, from, to) {
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
  const byModel = new Map();
  for (const u of units) {
    if (!u.model || !u.plate || !u.type || isSold(u.plate)) continue;
    if (!byModel.has(u.model)) byModel.set(u.model, { type: u.type, all: [] });
    byModel.get(u.model).all.push({ unit: u, car: carByPlate.get(plateKey(u.plate)) || null, price: quoteDetail(pricing, plateKey(u.plate), from, to) });
  }
  const out = [];
  for (const [model, { type, all }] of byModel) {
    const byPrice = (x, y) => (x.price?.total || Infinity) - (y.price?.total || Infinity) || String(x.unit.plate).localeCompare(String(y.unit.plate));
    const free = all.filter((x) => x.car && freeOnDates(x.car, from, to)).sort(byPrice);
    const cheapest = (free.length ? free : [...all].sort(byPrice))[0]?.price || null;
    out.push({
      model, type, count: all.length, units: free.map((x) => x.unit),
      price: cheapest || (free.length ? priceFor(catalog.get(model), days) : null),
      freeFrom: free.length ? null : firstFreeDay(all.map((x) => x.car).filter(Boolean), from, to),
      cars: [...free.map((x) => ({ ...x, free: true })), ...all.filter((x) => x.car && !free.includes(x)).map((x) => ({ ...x, free: false }))]
    });
  }
  return out;
}

/**
 * Выбранная клиентом модель (на сайте) на даты: сколько дней из срока свободна лучшая её
 * единица и в какие дни, плюс похожие модели, свободные на весь срок (ближе по цене — первыми).
 * Свободна на 50% срока и больше, но не вся — предлагаем её на эти дни и замену на остальные.
 * Заявки других клиентов машину не держат (решение владельца 22.12): только брони, аренды и ремонт.
 *   { model, type, days, freeDays, ranges: [{ from, to }], fully, partial, similar: [{ model, price }] }
 */
export async function wantedModelOffer(model, from, to, vehicleType = null) {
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
  const carByPlate = clientCars(units);
  let best = null;
  for (const u of mine) {
    const car = carByPlate.get(plateKey(u.plate));
    if (!car) continue;
    const free = dayList.map((d) => freeOnDates(car, d, d));
    const n = free.filter(Boolean).length;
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
  const fully = days > 0 && freeDays === days;
  let similar = [];
  if (!fully && type) {
    const ref = sortPrice(catalog.get(name) ? priceFor(catalog.get(name), days) : null);
    similar = (await findAvailableModels(type, from, to)).filter((o) => o.model.toLowerCase() !== want)
      .sort((a, b) => (ref ? Math.abs(sortPrice(a.price) - ref) - Math.abs(sortPrice(b.price) - ref) : 0))
      .slice(0, 3).map((o) => ({ model: o.model, price: o.price || null }));
  }
  return {
    // name — как модель называется в парке; unknown — такой модели в парке нет (бот не говорит «занята»)
    model, name: mine[0]?.model || null, unknown: !mine.length, type, days, freeDays, fully, partial: !fully && freeDays > 0 && freeDays * 2 >= days,
    ranges: ranges.map(({ from: f, to: t2 }) => ({ from: f, to: t2 })), similar
  };
}

/**
 * Когда модель свободна в ближайшие days дней (с from, обычно сегодня): периоды, на которые свободна ОДНА И ТА ЖЕ
 * её единица. Раньше дни разных единиц склеивались в один период, и бот обещал 10 дней, которых нет ни у одной
 * машины (9 диалогов за декабрь). Для бота: «когда свободен Harley?». Заявки машину не держат (22.12).
 *   { model, type, units, from, to, ranges: [{ from, to }] } или null (модели нет в парке)
 */
export async function modelFreeRanges(model, from, days = 60) {
  const { catalog } = await loadFleet();
  const units = await clientUnits(loadedUnits());
  const want = String(model || '').trim().toLowerCase();
  // Точное имя из каталога; иначе — модель, в названии которой есть эти слова («Harley-Davidson Sportster S»)
  let name = units.find((u) => u.model && u.model.toLowerCase() === want)?.model;
  if (!name && want.length >= 3) name = units.find((u) => u.model && (u.model.toLowerCase().includes(want) || want.includes(u.model.toLowerCase())))?.model;
  if (!name) return null;
  const mine = units.filter((u) => u.model === name);
  const carByPlate = clientCars(units);
  const cars = mine.map((u) => carByPlate.get(plateKey(u.plate))).filter(Boolean);
  const list = Array.from({ length: days }, (_, i) => new Date(Date.parse(`${from}T00:00:00Z`) + i * 86400000).toISOString().slice(0, 10));
  return {
    model: mine[0].model, type: mine[0].type || catalog.get(mine[0].model)?.type || null, units: cars.length,
    from, to: list[list.length - 1] || from, ranges: unitRanges(cars.map((car) => { const free = freeChecker(car); return list.map((day) => free(day, day)); }), list)
  };
}

/**
 * Периоды по машинам: free[i][d] — свободна ли машина i в день days[d]. Каждый период — одна машина весь срок;
 * одинаковые и вложенные в более длинный убираем
 */
export function unitRanges(free, days) {
  const all = [];
  for (const row of free) {
    for (let i = 0; i < days.length; i += 1) {
      if (!row[i]) continue;
      let j = i;
      while (j + 1 < days.length && row[j + 1]) j += 1;
      all.push({ from: days[i], to: days[j] });
      i = j;
    }
  }
  return all.filter((r, i) => !all.some((o, k) => k !== i && o.from <= r.from && o.to >= r.to && (o.from !== r.from || o.to !== r.to || k < i)))
    .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : 1));
}

/* ------------------------------------- Модель «как написали в группе» → единицы парка */

// Марки и шум: в отчётах пишут «Honda ADV350 (black)», «X2 Honda ADV350», «ADV 350 #», «ADV 2 350 cc»
const BRAND_WORDS = new Set(['honda', 'yamaha', 'kawasaki', 'ducati', 'harley', 'davidson', 'hd', 'triumph', 'suzuki', 'royal', 'enfield',
  'lambretta', 'haval', 'toyota', 'ford', 'byd', 'deepal', 'hyundai', 'cfmoto', 'cyclone', 'new']);
const NOISE_WORDS = new Set(['cc', 'bike', 'scooter', 'car', 'moto', 'motorbike', 'motorcycle', 'pcs', 'units', 'unit']);
/** Слова названия: буквы и цифры отдельно («ADV350» → adv, 350), без цвета, количества, «cc» и «#» */
function modelTokens(text) {
  const raw = String(text || '').toLowerCase()
    .replace(/^\s*(?:x\s*\d+|\d+\s*[x×*])\s+/u, ' ')
    .replace(/[\p{Extended_Pictographic}]/gu, ' ');
  const colours = new Set();
  const tokens = [];
  for (const t of raw.match(/\p{L}+|\p{N}+/gu) || []) {
    const colour = coloursIn(t)[0];
    if (colour) { colours.add(colour); continue; }
    if (NOISE_WORDS.has(t)) continue;
    tokens.push(t);
  }
  return { tokens, colours: [...colours] };
}

/**
 * Единицы парка, которые подходят под название из отчёта группы: [{ plate, model, colour }].
 * Сначала все значимые слова отчёта есть в названии модели; нет — без одиночных цифр («ADV 2 350»);
 * нет — слитно («XADV750» ≈ «X-ADV 750»). Не нашлось или подошло несколько моделей — как пишут люди: по-русски,
 * с опечатками, прозвищем (vehicleNames.js). Машины нужного цвета — первыми.
 */
export function unitsLike(text, units = loadedUnits()) {
  const list = units.filter((u) => u.model && u.plate);
  const { colours } = modelTokens(text);
  let hit = tokensLike(text, list);
  const models = new Set(hit.map((u) => u.model));
  if (models.size !== 1) {
    const said = modelsNamed(text, fleetNames(list.map((u) => ({ clientModel: u.model, model: u.wsName, brand: u.brand }))));
    // Только марка, а моделей у неё несколько («Honda»), или другой объём («ADV 150») — это не название нашей модели
    const named = (said.how === 'brand' && said.models.length > 1) || said.number === 'off' ? [] : said.models;
    if (named.length && (!hit.length || named.every((m) => models.has(m)))) hit = list.filter((u) => named.includes(u.model));
  }
  const colourOf = (u) => vehicleColours(u).find((c) => colours.includes(c)) || null;
  return hit.map((u) => ({ plate: u.plate, model: u.model, colour: colours.length ? colourOf(u) : null }))
    .sort((a, b) => Number(Boolean(b.colour)) - Number(Boolean(a.colour)));
}
/** Единицы, в названии модели которых есть слова отчёта */
function tokensLike(text, list) {
  const { tokens } = modelTokens(text);
  const tok = new Map(list.map((u) => [u, new Set(modelTokens(u.model).tokens)]));
  const main = tokens.filter((t) => !BRAND_WORDS.has(t));
  if (!main.length) {
    // Только марка («Harley»): подходит, если у этой марки в парке одна модель
    if (!tokens.length) return [];
    const hit = list.filter((u) => tokens.every((t) => tok.get(u).has(t)));
    return new Set(hit.map((u) => u.model)).size === 1 ? hit : [];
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
  return hit;
}
const modelKeyOf = (v) => String(v || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * Какие единицы этой модели свободны на даты (для брони без госномера): { model, units, free, cars } —
 * госномера всех подходящих и свободных на весь срок; cars — то же с цветом: [{ plate, colours, free, ws }], ws —
 * такая же бронь в Автопрокате. Нужный цвет — первым.
 */
export async function freeUnitsLike(text, from, to) {
  await loadFleet();
  return freePlatesLike(text, from, to);
}
/** То же без загрузки парка (уже загружен): snap — готовый снимок портала, чтобы не строить его на каждую бронь */
export function freePlatesLike(text, from, to, snap = null) {
  const units = loadedUnits();
  const like = unitsLike(text, units);
  if (!like.length) return { model: null, units: [], free: [], cars: [] };
  const byPlate = new Map((snap || portalSnapshot(units)).cars.map((c) => [plateKey(c.plate), c]));
  const unitOf = new Map(units.map((u) => [u.plate, u]));
  const cars = like.map((u) => {
    const car = byPlate.get(plateKey(u.plate));
    return { plate: u.plate, colours: vehicleColours(unitOf.get(u.plate) || u), free: Boolean(car && from && to && freeOnDates(car, from, to)), ws: wsSays(car, from, to) };
  });
  return { model: [...new Set(like.map((u) => u.model))].join(' / '), units: like.map((u) => u.plate), free: cars.filter((c) => c.free).map((c) => c.plate), cars };
}

/** Бронь Автопроката на эти даты: 'same' — те же даты (±1 день), 'busy' — машину там заняли другой бронью, null — нет */
function wsSays(car, from, to) {
  if (!from || !to || !car?.wsBook?.length) return null;
  const a = Date.parse(`${from}T12:00:00+07:00`);
  const b = Date.parse(`${to}T12:00:00+07:00`);
  const day = 86400000;
  if (car.wsBook.some((x) => x.to && Math.abs(x.from - a) <= 1.5 * day && Math.abs(x.to - b) <= 1.5 * day)) return 'same';
  return car.wsBook.some((x) => x.from < b && (x.to === null || x.to > a)) ? 'busy' : null;
}

/** Названия всех моделей каталога */
export async function modelNames() {
  return [...(await loadFleet()).catalog.keys()].filter(Boolean);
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

/** Статусы только по порталу и рабочей группе, без Автопроката: по ним сравниваются версии (learning.js, selfcheck.js) */
export async function portalOnlySnapshot() {
  await loadFleet();
  return cache ? portalSnapshot(loadedUnits(), Date.now(), null, { ws: null }) : null;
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
