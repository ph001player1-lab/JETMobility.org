/**
 * 🧭 Реестр автопилота: какие модули собраны и какие у них кнопки решений. Без импортов: модули записываются сюда
 * при загрузке в любом порядке (autopilot.js, apAlerts.js и сами модули ссылаются друг на друга по кругу).
 */

/** Модули по порядку на пульте */
export const MODULES = ['pay', 'discount', 'staff', 'alerts', 'receipts', 'contract', 'couriers', 'phone', 'print'];

/** key → check(staff) → чего не хватает ([] — готов). Нет записи — модуль ещё не собран */
export const checks = new Map();
export function registerModule(key, check = () => []) {
  if (!MODULES.includes(key)) throw new Error(`Unknown autopilot module: ${key}`);
  checks.set(key, check);
}

/** Кнопка решения: ap:<name>:<id>:<value> → fn({ event, value, who }) → текст ответа или { text, keep: true } — кнопки остаются */
export const actions = new Map();
export function onAction(key, fn) { actions.set(key, fn); }
