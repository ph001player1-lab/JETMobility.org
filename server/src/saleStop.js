/**
 * 🚫 «Не продаём до даты» (авиационная система, 01.01.2027). Менеджер знает, что модели на неделю нет: её обещали на словах,
 * клиент не вернул, — а портал считает её свободной. Раньше бот, сайт и агенты предлагали её дальше, и клиенту отказывали уже
 * после оплаты. Теперь диспетчер ставит запрет на модель до даты: для клиентов она занята, сотрудники видят парк как есть.
 * Срок прошёл — запрет снимается сам.
 *
 * Без даты (решение владельца 02.01.2027: Ламбретты, пока не подтвердили техсостояние) — пока запрет не снимут: модели нет
 * и в каталоге сайта, и бот говорит, что она временно не сдаётся.
 *
 * Хранится в настройках: [{ model, until, why, by, at }], until: null — без даты. Одна запись на модель, last wins.
 */
import { getSetting, setSetting } from './db.js';
import { bangkokDay, nowIso, DAY_MS } from './util.js';
import { HttpError } from './http.js';
import { monthHooks } from './apRegistry.js';
// Взаимный импорт с fleet.js: вызываем только внутри функций
import { plateKey } from './fleet.js';

const KEY = 'sale_stops';
/** Дальше двух месяцев — это уже не «на неделе нет», а бронь или ремонт: их вносят в портал */
const MAX_DAYS = 62;
const keyOf = (model) => String(model || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Запрет без даты занимает технику до этого дня */
const NEVER = '2099-12-31';

const all = () => { try { const v = JSON.parse(getSetting(KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };

/** Запреты, которые действуют сейчас */
export const saleStops = (now = Date.now()) => all().filter((x) => !x.until || x.until >= bangkokDay(now)).sort((a, b) => a.model.localeCompare(b.model));

/** Модель снята с продажи, пока не разрешат: её не показывает и каталог сайта */
export const isPaused = (model, now = Date.now()) => saleStops(now).some((x) => !x.until && keyOf(x.model) === keyOf(model));
/** Модель под запретом — с датой или без */
export const isStopped = (model, now = Date.now()) => saleStops(now).some((x) => keyOf(x.model) === keyOf(model));

/** Поставить запрет; прежний по этой модели заменяется. Дата пустая — пока не снимут */
export function stopSale({ model, until, why = '' }, staff, now = Date.now()) {
  const name = String(model || '').trim().slice(0, 80);
  const day = String(until || '').trim();
  if (!keyOf(name)) throw new HttpError(400, 'bad_model');
  if (day && (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day)) || day < bangkokDay(now) || Date.parse(day) > now + MAX_DAYS * DAY_MS)) throw new HttpError(400, 'bad_until');
  const row = { model: name, until: day || null, why: String(why || '').trim().slice(0, 200), by: staff?.name || staff?.email || null, at: nowIso() };
  setSetting(KEY, JSON.stringify([...saleStops(now).filter((x) => keyOf(x.model) !== keyOf(name)), row]));
  console.log(`Sale stop: ${name} ${day ? `until ${day}` : 'until it is allowed again'}`);
  return row;
}

/** Снять запрет. false — его и не было */
export function allowSale(model, now = Date.now()) {
  const list = saleStops(now);
  const left = list.filter((x) => keyOf(x.model) !== keyOf(model));
  if (left.length === list.length) return false;
  setSetting(KEY, JSON.stringify(left));
  console.log(`Sale stop: ${model} is on sale again`);
  return true;
}

/**
 * Машины снимка для клиентов: модель под запретом занята с сегодняшнего дня по последний день запрета. Помесячный клиент обычно
 * платит дальше: его техника занята ещё месяц после дня следующей оплаты (monthPay.js). Сотрудники видят парк как есть
 */
export function carsForClients(cars, modelOf, now = Date.now()) {
  const stops = new Map(saleStops(now).map((x) => [keyOf(x.model), x]));
  const months = monthHooks.holds(now);
  if (!stops.size && !months.size) return cars;
  const from = `${bangkokDay(now)}T00:00:00+07:00`;
  return cars.map((c) => {
    const stop = stops.get(keyOf(modelOf(c)));
    const month = months.get(plateKey(c.plate));
    const busy = [...(stop ? [{ from, to: stop.until || NEVER }] : []), ...(month ? [{ from: `${month.from}T00:00:00+07:00`, to: month.to }] : [])];
    return busy.length ? { ...c, ahead: [...(c.ahead || []), ...busy.map((x) => ({ kind: 'reserve', from: x.from, to: `${x.to}T23:59:59+07:00` }))] } : c;
  });
}
