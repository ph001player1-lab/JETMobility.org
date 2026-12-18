/**
 * История статусов машин в WS.Автопрокат: после каждой синхронизации
 * записываем, у каких машин сменился статус или текущий период (аренда,
 * бронь, сервис). По ней видно, когда изменение внесли в WS, — и на сколько
 * это позже отчёта в рабочей группе.
 */

import * as db from '../db.js';
import { plateKey } from '../fleet.js';

const q = {
  state: db.raw.prepare('SELECT signature FROM ws_car_state WHERE car_id = ?'),
  // То же по смыслу, другая запись подписи (край окна сдвинулся) — время изменения не трогаем
  resign: db.raw.prepare('UPDATE ws_car_state SET plate = ?, signature = ? WHERE car_id = ?'),
  upsert: db.raw.prepare(`
    INSERT INTO ws_car_state (car_id, plate, signature, status, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(car_id) DO UPDATE SET plate = excluded.plate, signature = excluded.signature,
      status = excluded.status, updated_at = excluded.updated_at`),
  add: db.raw.prepare('INSERT INTO ws_history (car_id, plate, at, status, seg_from, seg_to) VALUES (?, ?, ?, ?, ?, ?)'),
  prune: db.raw.prepare('DELETE FROM ws_history WHERE at < ?')
};

/** Текущий период машины (аренда / бронь / сервис), в который попадает now */
export function currentSegment(car, now) {
  return car.segments.find((s) => Date.parse(s.from) <= now && now < Date.parse(s.to)) || null;
}

// Граница периода у края окна WS: начало раньше окна или конец дальше окна. Такая граница
// сдвигается с окном при каждой синхронизации — это не изменение в Автопрокате
const OPEN = 'open';
const EDGE_MS = 60000;
// Конец периода, обрезанный прошлым окном: окно с тех пор ушло вперёд (синхронизация раз в 10 минут,
// перерыв в работе сервера). Ближе суток к краю нового окна — тот же «конец дальше окна»
const END_SLACK_MS = 86400000;

/** Подпись машины: статус + границы текущего периода (обрезанные окном — «open») */
export function wsSignature(status, seg, winFrom, winTo) {
  if (!seg) return `${status}|`;
  const from = Number.isFinite(winFrom) && Date.parse(seg.from) <= winFrom + EDGE_MS ? OPEN : seg.from;
  const to = Number.isFinite(winTo) && Date.parse(seg.to) >= winTo - EDGE_MS ? OPEN : seg.to;
  return `${status}|${from}|${to}`;
}

/**
 * Старая и новая подписи — одно и то же? Совпадают, или отличаются только границей у края окна:
 * начало «open» (старое начало — не позже нынешнего края окна), конец «open» (старый конец —
 * у нынешнего края окна). Подписи старого вида (до «open») так же сравниваются с новыми
 */
export function sameWsSignature(old, next, winFrom, winTo) {
  if (old === next) return true;
  if (old == null) return false;
  const a = String(old).split('|');
  const b = String(next).split('|');
  if (a[0] !== b[0] || a.length !== b.length) return false;
  if (a.length < 3) return a[1] === b[1];
  const start = (x, y) => x === y || (y === OPEN && (x === OPEN || (Number.isFinite(winFrom) && Date.parse(x) <= winFrom + EDGE_MS)));
  const end = (x, y) => x === y || (y === OPEN && (x === OPEN || (Number.isFinite(winTo) && Date.parse(x) >= winTo - END_SLACK_MS)));
  return start(a[1], b[1]) && end(a[2], b[2]);
}

export function recordWsSnapshot(snapshot, now = Date.now()) {
  const at = new Date(now).toISOString();
  const winFrom = Date.parse(snapshot.windowFrom || '');
  const winTo = Date.parse(snapshot.windowTo || '');
  db.raw.exec('BEGIN');
  try {
    for (const car of snapshot.cars) {
      const seg = currentSegment(car, now);
      // Статус + границы текущего периода: продление аренды в WS — тоже изменение.
      // Граница, обрезанная окном WS (период начался раньше окна или идёт дальше него), — «open»:
      // иначе каждая синхронизация была бы «изменением», и 3 рабочих часа ожидания проверки не кончались бы
      const signature = wsSignature(car.status, seg, winFrom, winTo);
      const old = q.state.get(String(car.id))?.signature;
      if (old === signature) continue;
      if (sameWsSignature(old, signature, winFrom, winTo)) {
        q.resign.run(plateKey(car.plate), signature, String(car.id));
        continue;
      }
      q.add.run(String(car.id), plateKey(car.plate), at, car.status, seg?.from || null, seg?.to || null);
      q.upsert.run(String(car.id), plateKey(car.plate), signature, car.status, at);
    }
    db.raw.exec('COMMIT');
  } catch (err) {
    db.raw.exec('ROLLBACK');
    throw err;
  }
}

/** Историю старше года не храним */
export function pruneWsHistory(now = Date.now()) {
  q.prune.run(new Date(now - 400 * 86400000).toISOString());
}
