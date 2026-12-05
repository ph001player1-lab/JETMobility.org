/**
 * Мелкие общие помощники без зависимостей: их можно подключать из любого модуля
 * сервера, не боясь циклических импортов. Тексты и форматирование для людей
 * (карточки, суммы, типы техники) — в format.js.
 */

export const DAY_MS = 86400000;
export const BANGKOK_MS = 7 * 3600000;

/** Только цифры: '+66 81-234' → '6681234' (пусто для null, undefined, 0) */
export const digits = (value) => String(value || '').replace(/\D/g, '');

/** Текущее время ISO-строкой: '2026-12-05T10:00:00.000Z' */
export const nowIso = () => new Date().toISOString();

/** Дата в Бангкоке для момента времени (мс): 'YYYY-MM-DD'; без аргумента — сегодня */
export const bangkokDay = (ms = Date.now()) => new Date(ms + BANGKOK_MS).toISOString().slice(0, 10);

/** Календарная дата ± n дней: addDaysIso('2026-12-30', 3) → '2027-01-02' */
export const addDaysIso = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** Экранирование для HTML и сообщений Telegram (parse_mode HTML): & < > */
export function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
