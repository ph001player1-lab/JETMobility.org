/**
 * 🧭 События пульта (таблица ap_events): тревоги, «подождёт» и журнал автопилота.
 *   red    — нужен человек сейчас: пульт и Telegram (apAlerts.js);
 *   yellow — подождёт: только пульт;
 *   info   — журнал: что сделал автопилот или кто что переключил.
 * key — один случай: пока событие открыто, второго с тем же ключом не будет (без потока одинаковых сообщений).
 */

import * as db from './db.js';
import { nowIso } from './util.js';

export const LEVELS = ['red', 'yellow', 'info'];

let Q = null;
const q = () => Q || (Q = {
  add: db.raw.prepare(`INSERT INTO ap_events (at, module, kind, level, key, title, text, data, chat_key, request_id, plate, done_at, done_by)
    VALUES (:at, :module, :kind, :level, :key, :title, :text, :data, :chat, :request, :plate, :done, :by)`),
  open: db.raw.prepare('SELECT * FROM ap_events WHERE key = ? AND done_at IS NULL'),
  lastDone: db.raw.prepare('SELECT * FROM ap_events WHERE key = ? AND done_at IS NOT NULL AND done_by IS NOT NULL ORDER BY id DESC LIMIT 1'),
  byId: db.raw.prepare('SELECT * FROM ap_events WHERE id = ?'),
  update: db.raw.prepare('UPDATE ap_events SET title = :title, text = :text, data = :data, level = :level WHERE id = :id'),
  done: db.raw.prepare('UPDATE ap_events SET done_at = :at, done_by = :by, answer = :answer WHERE id = :id AND done_at IS NULL'),
  tg: db.raw.prepare('UPDATE ap_events SET tg = ? WHERE id = ?'),
  live: db.raw.prepare("SELECT * FROM ap_events WHERE done_at IS NULL AND level <> 'info' ORDER BY CASE level WHEN 'red' THEN 0 ELSE 1 END, at"),
  log: db.raw.prepare('SELECT * FROM ap_events WHERE at >= ? ORDER BY id DESC LIMIT ?'),
  keys: db.raw.prepare("SELECT id, key FROM ap_events WHERE done_at IS NULL AND module = ? AND kind = ? AND key IS NOT NULL")
});

const parse = (v) => { try { return JSON.parse(v); } catch { return null; } };
const clip = (v, n) => (v === null || v === undefined || v === '' ? null : String(v).slice(0, n));

export const eventView = (r) => (r ? {
  id: r.id, at: r.at, module: r.module, kind: r.kind, level: r.level, key: r.key, title: r.title, text: r.text || '', data: parse(r.data),
  chatKey: r.chat_key || null, requestId: r.request_id || null, plate: r.plate || null, tg: parse(r.tg) || [], doneAt: r.done_at || null, doneBy: r.done_by || null, answer: r.answer || null
} : null);

/**
 * Открыть событие. Такое уже открыто — обновляем слова, второй раз не тревожим (fresh: false).
 * again: false — закрытое человеком больше не открываем (решил — значит решил)
 */
export function openEvent({ module, kind, level = 'yellow', key = null, title, text = '', data = null, chatKey = null, requestId = null, plate = null, again = false }) {
  if (!LEVELS.includes(level)) throw new Error(`Unknown event level: ${level}`);
  const row = { title: clip(title, 300), text: clip(text, 3000), data: data ? JSON.stringify(data) : null };
  if (key) {
    const cur = q().open.get(key);
    if (cur) {
      q().update.run({ ...row, level, id: cur.id });
      return { ...eventView(q().byId.get(cur.id)), fresh: false };
    }
    if (!again && q().lastDone.get(key)) return { ...eventView(q().lastDone.get(key)), fresh: false, closed: true };
  }
  const { lastInsertRowid } = q().add.run({ at: nowIso(), module, kind, level, key, ...row, chat: chatKey, request: requestId, plate, done: null, by: null });
  return { ...eventView(q().byId.get(Number(lastInsertRowid))), fresh: true };
}

/** Строка журнала: сразу закрыта, никого не тревожит */
export function logEvent({ module = 'base', kind = 'done', title, text = '', data = null, chatKey = null, requestId = null, plate = null, by = null }) {
  const at = nowIso();
  const { lastInsertRowid } = q().add.run({ at, module, kind, level: 'info', key: null, title: clip(title, 300), text: clip(text, 3000), data: data ? JSON.stringify(data) : null,
    chat: chatKey, request: requestId, plate, done: at, by });
  return Number(lastInsertRowid);
}

export const eventById = (id) => eventView(q().byId.get(Number(id)));
export const eventByKey = (key) => eventView(q().open.get(String(key)));

/** Закрыть событие: решил человек (by) или всё само прошло (by = null). true — закрыли сейчас */
export function closeEvent(idOrKey, { by = null, answer = null } = {}) {
  const row = typeof idOrKey === 'number' ? q().byId.get(idOrKey) : q().open.get(String(idOrKey));
  return row ? q().done.run({ id: row.id, at: nowIso(), by, answer: clip(answer, 300) }).changes > 0 : false;
}

/** Проверка прошла заново: чего больше нет в keep — закрылось само */
export function keepOnly(module, kind, keep) {
  const live = new Set(keep);
  let closed = 0;
  for (const r of q().keys.all(module, kind)) if (!live.has(r.key)) closed += q().done.run({ id: r.id, at: nowIso(), by: null, answer: 'само' }).changes;
  return closed;
}

export const saveSent = (id, list) => q().tg.run(JSON.stringify(list), Number(id));
export const liveEvents = () => q().live.all().map(eventView);
export const eventsSince = (since, limit = 200) => q().log.all(since, limit).map(eventView);
