/**
 * ============================================================================
 * Правила аренды: расчётный час и просрочка
 * ============================================================================
 * В статусе аренды хранится дата последнего дня («до 7.12»). Конец аренды
 * по плану — этот день в расчётный час (по умолчанию 16:00, меняется в
 * «Настройках» → «Расчётный час»). Если в договоре указано время возврата
 * на тот же день (с учётом продлений) — время из договора.
 * Это только план: статус «свободна» ставит факт — возврат в портале или
 * отчёт в рабочей группе. Срок прошёл, а возврата нет — техника занята дальше;
 * через 30 минут после срока — «просрочено».
 * ============================================================================
 */

import * as db from './db.js';

export const CHECKOUT_DEFAULT = '16:00';
// «Просрочено» — через 30 минут после срока возврата
export const OVERDUE_GRACE_MS = 30 * 60000;
const KEY = 'checkout_time';
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const q = {
  contract: db.raw.prepare("SELECT data FROM documents WHERE id = ? AND kind = 'contract'"),
  addenda: db.raw.prepare("SELECT data FROM documents WHERE contract_id = ? AND kind = 'addendum'")
};
const parse = (text) => { try { return JSON.parse(text || '{}') || {}; } catch { return {}; } };

/** Расчётный час «ЧЧ:ММ» */
export function checkoutTime() {
  const v = db.getSetting(KEY);
  return TIME_RE.test(v || '') ? v : CHECKOUT_DEFAULT;
}

/** Задать расчётный час; неверное время — ошибка 'bad_time' */
export function setCheckoutTime(value) {
  const v = String(value || '').trim().replace(/^(\d):/, '0$1:');
  if (!TIME_RE.test(v)) throw Object.assign(new Error('bad_time'), { code: 'bad_time' });
  db.setSetting(KEY, v);
  return v;
}

/** Возврат по договору с продлениями: «ГГГГ-ММ-ДДTЧЧ:ММ» или null */
export function contractReturn(docId) {
  const row = docId ? q.contract.get(docId) : null;
  if (!row) return null;
  const ends = [parse(row.data).to, ...q.addenda.all(docId).map((a) => parse(a.data).extension?.newReturn)]
    .filter((x) => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(x));
  return ends.length ? ends.reduce((a, b) => (b > a ? b : a)).slice(0, 16) : null;
}

/**
 * Конец аренды по плану (мс): последний день until; время — из договора (если там тот же день),
 * иначе расчётный час. Нет даты — null
 */
export function rentEndMs(until, docId = null) {
  if (!DAY_RE.test(String(until || ''))) return null;
  const c = contractReturn(docId);
  const time = c && c.slice(0, 10) === until ? c.slice(11, 16) : checkoutTime();
  return Date.parse(`${until}T${time}:00+07:00`);
}

/** Просрочено: со срока прошло больше 30 минут */
export const isOverdue = (endMs, now) => Number.isFinite(endMs) && now >= endMs + OVERDUE_GRACE_MS;
