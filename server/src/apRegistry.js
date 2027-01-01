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

/** Связь с WhatsApp: () → { connected, group — рабочая группа, me — номер бота }; ставит index.js, чтобы модули не тянули wabot.js */
export const wa = { link: () => ({ connected: false, group: null, me: null }) };
export const setLink = (fn) => { wa.link = fn; };
/** Чего не хватает модулю, который пишет в рабочую группу (коды — web/staff/pult.js, MISSING) */
export const groupMissing = () => { const { connected, group } = wa.link(); return [...(connected ? [] : ['whatsapp']), ...(group ? [] : ['group'])]; };

/**
 * Деньги словами (apCash.js) для расчёта «на руках» (cashOnHand.js) и вечернего вопроса о деньгах (apMoney.js):
 *   words(fromIso) → [{ id, message, kind, state, at, from, to, thb, data }]; evening(now) → { items, foot } | null; settle(id, ok, by)
 */
export const cashHooks = { words: () => [], evening: () => null, waiting: () => false, settle: () => false };

/** Задание курьера на нужном языке (apCouriers.js): text(batch, lang) */
export const courierHooks = { text: () => null };

/**
 * 🔁 Помесячная оплата (monthPay.js). collect(now) — прочитать отчёты; due(now) → о чём спросить владельца; settle(id, ok, by) — ответ;
 * pending() → Map(отчёт → { to, at }) — ждут «ок»; of(plate, now) → { next, state } | null; holds(now) → Map(номер → { from, to }) — занята для клиентов
 */
export const monthHooks = {
  collect: () => 0, due: async () => [], asked: () => {}, askedCount: () => 0, waiting: () => false, settle: () => false,
  pending: () => new Map(), of: () => null, holds: () => new Map()
};

/**
 * 🤖 ИИ-диспетчер (desk.js) решает вместо «голого» вопроса в Telegram. covers(e) — тревогу разберёт сам; takes(e), ask(e, opts) —
 * решение с основанием вместо кнопок; told(…) — строка о решённом без вопроса; alive() — работает ли сейчас. Выключен — всё как раньше
 */
export const desk = { covers: () => false, takes: () => false, ask: async () => 0, told: () => {}, alive: () => false };

/** Документы и договор клиента (apContract.js) — строкой для ИИ-консультанта; '' — сказать нечего */
export const paperHooks = { ai: () => '' };

/** Кнопка решения: ap:<name>:<id>:<value> → fn({ event, value, who }) → текст ответа или { text, keep: true } — кнопки остаются */
export const actions = new Map();
export function onAction(key, fn) { actions.set(key, fn); }
