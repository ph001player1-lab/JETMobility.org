/**
 * ============================================================================
 * Аренды Автопроката за последний год — для «Финансы» → «Сверка аренд»
 * ============================================================================
 * Обычная синхронизация (sync.js) держит в памяти только 20 дней назад и 30 вперёд —
 * её смотрят «Парк», календарь, сверка статусов. Для сверки аренд нужен год:
 * раз в сутки, ночью, берём у Автопроката только аренды каждой машины за 365 дней
 * (один запрос «свободно без броней и сервисов» на каждые 3 месяца) и храним в базе.
 * Свежие 20 дней всё равно берутся из обычного снимка — он точнее (обновляется каждые 10 минут).
 * Машина, по которой Автопрокат не ответил, оставляет прежние записи.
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
const STATE_KEY = 'ws_rent_history';
// Обновляем ночью (по Бангкоку 2:00–6:00), если прошло больше 20 часов; больше 30 часов — в любое время
const NIGHT_MS = 20 * 3600 * 1000;
const ANY_MS = 30 * 3600 * 1000;

let Q = null;
const q = () => Q || (Q = {
  del: db.raw.prepare('DELETE FROM ws_rent_history WHERE car_id = ?'),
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
      q().del.run(String(car.car_id));
      for (const s of segs) {
        q().add.run(String(car.car_id), plateKey(car.number), String(car.number || ''), new Date(s.from).toISOString(), new Date(s.to).toISOString());
        rents += 1;
      }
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
