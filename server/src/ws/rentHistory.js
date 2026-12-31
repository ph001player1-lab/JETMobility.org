/**
 * ============================================================================
 * История аренд из Автопроката — для «Финансы» → «Сверка аренд» и дат аренд в отчётах инвесторов
 * ============================================================================
 * Обычная синхронизация (sync.js) держит в памяти только 20 дней назад и 30 вперёд —
 * её смотрят «Парк», календарь, сверка статусов. Для сверки аренд нужен год:
 * раз в сутки, ночью, берём у Автопроката только аренды каждой машины за 365 дней
 * (один запрос «свободно без броней и сервисов» на каждые 3 месяца) и храним в базе.
 * Свежие 20 дней всё равно берутся из обычного снимка — он точнее (обновляется каждые 10 минут).
 * Машина, по которой Автопрокат не ответил, оставляет прежние записи. Что старше года — остаётся у нас навсегда:
 * ночью меняем только аренды за последние 365 дней (ошибка 31.12: старые стирались, и календарь машины их терял).
 * Более раннее время один раз берёт loadOlderRents() — даты аренд нужны сверенному расчёту инвесторов с мая 2025.
 * ============================================================================
 */
import * as db from '../db.js';
import * as ws from './api.js';
import { rentSegments, mapLimit } from './timeline.js';
import { plateKey } from '../fleet.js';
import { isSold } from '../sold.js';

const DAY_MS = 86400000;
export const HISTORY_DAYS = 365;
const CHUNK_DAYS = 92;
const CONCURRENCY = 2;
const EDGE_MS = 60000; // аренда начинается ровно с начала окна — значит, началась раньше
const STATE_KEY = 'ws_rent_history';
// Обновляем ночью (по Бангкоку 2:00–6:00), если прошло больше 20 часов; больше 30 часов — в любое время
const NIGHT_MS = 20 * 3600 * 1000;
const ANY_MS = 30 * 3600 * 1000;

let Q = null;
const q = () => Q || (Q = {
  // Меняем только то, что видно в окне запроса; закончилось раньше — остаётся
  del: db.raw.prepare('DELETE FROM ws_rent_history WHERE car_id = ? AND seg_to > ? AND seg_from < ?'),
  drop: db.raw.prepare('DELETE FROM ws_rent_history WHERE car_id = ? AND seg_from = ?'),
  edge: db.raw.prepare('SELECT seg_from FROM ws_rent_history WHERE car_id = ? AND seg_from < ? AND seg_to > ? ORDER BY seg_from LIMIT 1'),
  add: db.raw.prepare('INSERT OR REPLACE INTO ws_rent_history (car_id, plate_key, plate, seg_from, seg_to) VALUES (?, ?, ?, ?, ?)'),
  between: db.raw.prepare('SELECT car_id, plate_key, plate, seg_from, seg_to FROM ws_rent_history WHERE seg_from < ? AND seg_to > ? ORDER BY seg_from')
});

/** Когда обновляли и за какой период: { at, from, to, cars, failed } или null */
export function rentHistoryState() {
  try { return JSON.parse(db.getSetting(STATE_KEY) || 'null'); } catch { return null; }
}

/** Склеить куски одной аренды на границах запросов (по 3 месяца) */
export function mergeSegments(list) {
  const out = [];
  for (const s of [...list].sort((a, b) => a.from - b.from)) {
    const last = out[out.length - 1];
    if (last && s.from - last.to <= 60000) last.to = Math.max(last.to, s.to);
    else out.push({ from: s.from, to: s.to });
  }
  return out;
}

/** Аренды одной машины за окно [from, to] кусками по 3 месяца */
async function carRents(carId, from, to, segmentsOf) {
  const parts = [];
  for (let a = from; a < to; a += CHUNK_DAYS * DAY_MS) {
    parts.push(...await segmentsOf(carId, a, Math.min(to, a + CHUNK_DAYS * DAY_MS)));
  }
  return mergeSegments(parts);
}

/**
 * Записать аренды машины за окно [from, to). Аренда через начало окна приходит обрезанной — начало оставляем прежнее
 * (или то, что известно до неё). Возвращает, сколько записано
 */
function saveCarRents(car, segs, from, to) {
  const id = String(car.car_id);
  const start = new Date(from).toISOString();
  const edge = q().edge.get(id, start, start)?.seg_from;
  q().del.run(id, start, new Date(to).toISOString());
  for (const s of segs) {
    const cut = edge && s.from - from <= EDGE_MS;
    q().add.run(id, plateKey(car.number), String(car.number || ''), cut ? edge : new Date(s.from).toISOString(), new Date(s.to).toISOString());
  }
  return segs.length;
}

/**
 * Один раз взять аренды раньше обычного года: машины mine(номер) с дня from. Уже известное не трогаем: спрашиваем
 * только до начала годового окна. Возвращает { cars, rents, failed }
 */
export async function loadOlderRents({ mine, from, now = Date.now(), api = ws, segmentsOf = rentSegments }) {
  const to = now - HISTORY_DAYS * DAY_MS;
  if (!(from < to)) return { cars: 0, rents: 0, failed: 0 };
  const cars = (await api.getCars()).filter((c) => plateKey(c.number) && mine(c.number));
  const results = await mapLimit(cars, CONCURRENCY, async (car) => {
    // С запасом на неделю: аренду через границу запросов склеиваем с той, что уже есть
    try { return await carRents(car.car_id, from, to + 7 * DAY_MS, segmentsOf); } catch (err) { return { error: err.message }; }
  });
  let rents = 0;
  let failed = 0;
  cars.forEach((car, i) => {
    const segs = results[i];
    if (!Array.isArray(segs)) { failed += 1; console.error(`Older rentals of ${car.number}: ${segs.error}`); return; }
    for (const s of segs) {
      if (s.from >= to) continue; // это уже годовое окно
      // Идёт через границу — конец знает свежая история: берём его, а её запись, обрезанную слева, заменяем
      const next = s.to > to ? historyRentsBetween(s.from, s.to).find((r) => r.carId === String(car.car_id)) : null;
      if (next && next.from <= s.from) continue;
      if (next) q().drop.run(String(car.car_id), new Date(next.from).toISOString());
      q().add.run(String(car.car_id), plateKey(car.number), String(car.number || ''), new Date(s.from).toISOString(), new Date(Math.max(s.to, next?.to || 0)).toISOString());
      rents += 1;
    }
  });
  return { cars: cars.length, rents, failed };
}

/** Загрузить аренды всех машин за год. api и segmentsOf — для тестов */
export async function refreshWsRentHistory({ now = Date.now(), api = ws, segmentsOf = rentSegments } = {}) {
  const from = now - HISTORY_DAYS * DAY_MS;
  const cars = (await api.getCars()).filter((c) => plateKey(c.number) && !isSold(c.number));
  const results = await mapLimit(cars, CONCURRENCY, async (car) => {
    try { return await carRents(car.car_id, from, now, segmentsOf); } catch (err) { return { error: err.message }; }
  });
  let failed = 0;
  let rents = 0;
  db.raw.exec('BEGIN');
  try {
    cars.forEach((car, i) => {
      const segs = results[i];
      if (!Array.isArray(segs)) { failed += 1; return; }
      rents += saveCarRents(car, segs, from, now);
    });
    db.raw.exec('COMMIT');
  } catch (err) {
    db.raw.exec('ROLLBACK');
    throw err;
  }
  const state = { at: new Date(now).toISOString(), from: new Date(from).toISOString(), to: new Date(now).toISOString(), cars: cars.length, failed, rents };
  db.setSetting(STATE_KEY, JSON.stringify(state));
  console.log(`WS rent history: ${rents} rentals of ${cars.length} vehicles for ${HISTORY_DAYS} days${failed ? `, ${failed} vehicles failed` : ''}`);
  return state;
}

/** Аренды из истории, задевающие [fromMs, toMs): [{ plate, plateKey, from, to }] (мс) */
export function historyRentsBetween(fromMs, toMs) {
  return q().between.all(new Date(toMs).toISOString(), new Date(fromMs).toISOString())
    .map((r) => ({ carId: r.car_id, plate: r.plate || r.plate_key, plateKey: r.plate_key, from: Date.parse(r.seg_from), to: Date.parse(r.seg_to) }));
}

let running = null;
async function tick() {
  if (running) return;
  const state = rentHistoryState();
  const age = state?.at ? Date.now() - Date.parse(state.at) : Infinity;
  const hour = new Date(Date.now() + 7 * 3600000).getUTCHours();
  if (!(age > ANY_MS || (age > NIGHT_MS && hour >= 2 && hour < 6))) return;
  running = refreshWsRentHistory().catch((err) => console.error('WS rent history failed:', err.message)).finally(() => { running = null; });
}

/** Ночное обновление; первый раз — через 3 минуты после запуска (когда истории ещё нет) */
export function startWsRentHistory() {
  if (!ws.wsEnabled) return;
  setTimeout(tick, 3 * 60 * 1000).unref();
  setInterval(tick, 30 * 60 * 1000).unref();
}
