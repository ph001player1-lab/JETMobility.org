/**
 * Мелкие общие помощники без зависимостей: их можно подключать из любого модуля
 * сервера, не боясь циклических импортов. Тексты и форматирование для людей
 * (карточки, суммы, типы техники) — в format.js.
 */

export const DAY_MS = 86400000;
export const BANGKOK_MS = 7 * 3600000;

/** Только цифры: '+66 81-234' → '6681234' (пусто для null, undefined, 0) */
export const digits = (value) => String(value || '').replace(/\D/g, '');

/**
 * Обычные знаки вместо «красивых» из WhatsApp и iPhone: неразрывный дефис и пробел, минус, невидимые метки.
 * Из-за «+7 900 000‑00‑00» с неразрывными дефисами телефон обрезался до «+7900000»
 */
export const plainText = (text) => String(text || '')
  .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g, '')
  .replace(/[\u2010\u2011\u2212\ufe63\uff0d]/g, '-')
  .replace(/[\u00a0\u2007\u202f]/g, ' ');

/** Текущее время ISO-строкой: '2026-12-05T10:00:00.000Z' */
export const nowIso = () => new Date().toISOString();

/** Дата в Бангкоке для момента времени (мс): 'YYYY-MM-DD'; без аргумента — сегодня */
export const bangkokDay = (ms = Date.now()) => new Date(ms + BANGKOK_MS).toISOString().slice(0, 10);

/** Рабочие часы компании по Бангкоку: ежедневно 10:00–19:00 */
export const WORK_FROM_H = 10;
export const WORK_TO_H = 19;

/**
 * Нерабочее время (по Бангкоку): null — сейчас рабочие часы; иначе начало этого
 * нерабочего отрезка (мс) — вчера/сегодня 19:00. Ночь целиком — один отрезок.
 */
export function offHoursSince(ms = Date.now()) {
  const local = ms + BANGKOK_MS;
  const dayStart = local - (local % DAY_MS);
  const hour = Math.floor((local - dayStart) / 3600000);
  if (hour >= WORK_FROM_H && hour < WORK_TO_H) return null;
  const close = hour >= WORK_TO_H ? dayStart + WORK_TO_H * 3600000 : dayStart - DAY_MS + WORK_TO_H * 3600000;
  return close - BANGKOK_MS;
}

/** Минуты рабочего времени (10:00–19:00 по Бангкоку) между from и to (мс); дальше двух недель назад не считаем */
export function workingMinutes(from, to) {
  let total = 0;
  for (let local = Math.floor((Math.max(from, to - 14 * DAY_MS) + BANGKOK_MS) / DAY_MS) * DAY_MS; local - BANGKOK_MS < to; local += DAY_MS) {
    const day = local - BANGKOK_MS;
    const start = Math.max(from, day + WORK_FROM_H * 3600000);
    const end = Math.min(to, day + WORK_TO_H * 3600000);
    if (end > start) total += end - start;
  }
  return Math.floor(total / 60000);
}

/** Календарная дата ± n дней: addDaysIso('2026-12-30', 3) → '2027-01-02' */
export const addDaysIso = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** Тот же день на n месяцев позже (раньше — n < 0); такого дня нет (31.02) — null: shiftMonths('2027-01-13', 1) → '2027-02-13' */
export function shiftMonths(iso, n) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!m) return null;
  const at = Number(m[1]) * 12 + (Number(m[2]) - 1) + n;
  const out = `${Math.floor(at / 12)}-${String((at % 12) + 1).padStart(2, '0')}-${m[3]}`;
  return new Date(`${out}T00:00:00Z`).toISOString().slice(0, 10) === out ? out : null;
}

/** Экранирование для HTML и сообщений Telegram (parse_mode HTML): & < > */
export function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
