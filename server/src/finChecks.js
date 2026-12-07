/**
 * ============================================================================
 * Сверка с бухгалтером: отметки «сверено» по дням и за месяц
 * ============================================================================
 * Финансист (или владелец, админ) сверил день — отчёт бухгалтера, рабочую группу
 * и портал — и отмечает его «сверено», с комментарием (что осталось, кто
 * разбирается). Так же — месяц целиком. Хранится последнее: кто и когда.
 * Текущий месяц сверен — в «Игре» и на плитке прибыли пропадает ⚠ «не сверено»
 * (они смотрят на настройку fin_audit_at).
 *
 *   ключ '2026-12-04' — день, '2026-12' — месяц
 * ============================================================================
 */

import * as db from './db.js';
import { roleOf } from './roles.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { todayIso } from './dates.js';

let Q = null;
const q = () => Q || (Q = {
  one: db.raw.prepare('SELECT * FROM fin_checks WHERE key = ?'),
  range: db.raw.prepare('SELECT * FROM fin_checks WHERE key >= ? AND key <= ?'),
  put: db.raw.prepare(`INSERT INTO fin_checks (key, done, comment, by_email, by_name, at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET done = excluded.done, comment = excluded.comment, by_email = excluded.by_email, by_name = excluded.by_name, at = excluded.at`),
  del: db.raw.prepare('DELETE FROM fin_checks WHERE key = ?')
});

export const isDayKey = (k) => /^\d{4}-\d{2}-\d{2}$/.test(String(k || ''));
export const isMonthKey = (k) => /^\d{4}-\d{2}$/.test(String(k || ''));

const view = (r) => (r ? { key: r.key, done: Boolean(r.done), comment: r.comment || '', by: r.by_name || r.by_email || null, at: r.at } : null);

/** Кто может ставить отметки: финансист, владелец, админ */
export const canCheck = (staff) => isOwnerOrAdmin(staff) || roleOf(staff) === 'finance';

/** Отметка дня или месяца или null */
export const getCheck = (key) => view(q().one.get(String(key || '')));

/** Отметки дней [from, to] и месяцев этих дней: { key: { done, comment, by, at } } */
export function checksBetween(from, to) {
  const out = {};
  for (const r of q().range.all(from, to)) if (isDayKey(r.key)) out[r.key] = view(r);
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = nextMonth(m)) {
    const r = q().one.get(m);
    if (r) out[m] = view(r);
  }
  return out;
}

/** Сколько дней месяца отмечено «сверено» */
export function checkedDaysOf(month) {
  return q().range.all(`${month}-01`, `${month}-31`).filter((r) => isDayKey(r.key) && r.done).map((r) => r.key);
}

export const nextMonth = (m) => {
  const [y, mo] = m.split('-').map(Number);
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
};

export class CheckError extends Error {
  constructor(code) { super(code); this.code = code; }
}

/**
 * Поставить или снять отметку: { key, done, comment }.
 * Снята и без комментария — запись удаляется. Будущие дни и месяцы — нельзя.
 */
export function setCheck({ key, done, comment }, staff, now = Date.now()) {
  const k = String(key || '');
  const today = todayIso(now);
  if (isDayKey(k) ? k > today : isMonthKey(k) ? k > today.slice(0, 7) : true) throw new CheckError('bad_key');
  const note = String(comment ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
  const on = Boolean(done);
  if (!on && !note) {
    q().del.run(k);
  } else {
    q().put.run(k, on ? 1 : 0, note || null, staff.email || null, staff.name || staff.email || null, new Date(now).toISOString());
  }
  // «Игра» и плитка прибыли смотрят на настройку fin_audit_at: сверка в текущем месяце — ⚠ не показывать
  if (k === today.slice(0, 7)) db.setSetting('fin_audit_at', on ? new Date(now).toISOString() : '');
  console.log(`Finance check ${k}: ${on ? 'done' : 'not done'}${note ? ' (comment)' : ''} by ${staff.email}`);
  return getCheck(k);
}
