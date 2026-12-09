/**
 * Активность сотрудников в портале — для «Показателей» во вкладке «🪪 Персонал».
 *
 * Пульс портала (presence.js) говорит, когда человек последний раз касался экрана: клик, клавиша,
 * палец, прокрутка. Здесь это превращается в 15-минутные отрезки дня по Бангкоку (0…95): был хоть
 * один касание в отрезке — отрезок «активный». Хранится только почта, день и номер отрезка — ни
 * разделов, ни того, что человек смотрел. Загрузка в «Показателях» = такие отрезки + отрезки с
 * действиями в портале и сообщениями в рабочих группах. Старше 400 дней — удаляется.
 */
import * as db from './db.js';
import { BANGKOK_MS } from './util.js';

const SLOT_MS = 15 * 60000;
const KEEP_DAYS = 400;
// Касание старше 15 минут к моменту пульса — уже отмечено прошлым пульсом (или человек отошёл)
const MAX_IDLE_SEC = 15 * 60;

let stmt = null;
const seen = new Set();
let seenDay = '';
let prunedDay = '';

const low = (s) => String(s || '').trim().toLowerCase();

/** День по Бангкоку и номер 15-минутного отрезка */
export function slotOf(ms) {
  const local = ms + BANGKOK_MS;
  const day = new Date(local).toISOString().slice(0, 10);
  return { day, slot: Math.floor((local % 86400000) / SLOT_MS) };
}

/** Отметить касание портала: email, когда (мс). Один отрезок пишется в базу один раз */
export function markActive(email, atMs = Date.now()) {
  const key = low(email);
  if (!key || !Number.isFinite(atMs)) return;
  const { day, slot } = slotOf(atMs);
  if (day !== seenDay) { seen.clear(); seenDay = day; }
  const id = `${key}|${day}|${slot}`;
  if (seen.has(id)) return;
  seen.add(id);
  try {
    stmt ||= db.raw.prepare('INSERT OR IGNORE INTO staff_activity (email, day, slot) VALUES (?, ?, ?)');
    stmt.run(key, day, slot);
    if (prunedDay !== day) {
      prunedDay = day;
      const old = new Date(atMs + BANGKOK_MS - KEEP_DAYS * 86400000).toISOString().slice(0, 10);
      db.raw.prepare('DELETE FROM staff_activity WHERE day < ?').run(old);
    }
  } catch (err) {
    console.error('Staff activity write failed:', err.message);
  }
}

/** Пульс портала → отметка: idleSec — сколько секунд назад было последнее касание */
export function markPulse(email, idleSec, now = Date.now()) {
  if (!Number.isFinite(idleSec) || idleSec > MAX_IDLE_SEC) return;
  markActive(email, now - idleSec * 1000);
}

/** Отрезки за дни [fromDay, toDay]: [{ email, day, slot }] */
export function activitySlots(fromDay, toDay) {
  try {
    return db.raw.prepare('SELECT email, day, slot FROM staff_activity WHERE day >= ? AND day <= ?').all(fromDay, toDay);
  } catch {
    return [];
  }
}

/** Для тестов: забыть, что уже записано */
export function _resetActivity() {
  seen.clear();
  seenDay = '';
}
