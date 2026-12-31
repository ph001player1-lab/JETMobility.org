/**
 * Дни, когда офис не работает (решение владельца 31.12): список дат в «📚 Правилах компании». В такой день бот
 * консультирует и принимает заявки как обычно, но говорит клиенту, что офис закрыт, и не обещает выдачу на сегодня.
 * Говорит это код, а не только подсказка для ИИ: строка уходит каждому, кто написал, один раз за день.
 */
import * as db from './db.js';
import { bangkokDay, BANGKOK_MS } from './util.js';
import { logRule } from './rulesLog.js';

const KEY = 'office.days_off';
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX = 60;
const LOCALES = { en: 'en-GB', ru: 'ru-RU', th: 'th-TH-u-ca-gregory', zh: 'zh-CN' };

const real = (d) => DAY_RE.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;

function all() {
  try {
    const list = JSON.parse(db.getSetting(KEY) || '[]');
    return Array.isArray(list) ? [...new Set(list.filter((d) => real(String(d))))].sort() : [];
  } catch {
    return [];
  }
}

/** Закрытые дни с сегодняшнего дня: ['2026-12-31', …] */
export const daysOff = (now = Date.now()) => all().filter((d) => d >= bangkokDay(now));

/** Офис закрыт в этот день? */
export const isDayOff = (day) => all().includes(String(day || ''));

/** Сегодня (по Бангкоку) офис закрыт: дата или null */
export function dayOffNow(now = Date.now()) {
  const day = bangkokDay(now);
  return isDayOff(day) ? day : null;
}

/** Начало сегодняшнего дня по Бангкоку, мс */
export const dayOffSince = (day) => Date.parse(`${day}T00:00:00Z`) - BANGKOK_MS;

/** Добавить или убрать день. Дата прошла или её нет в календаре — ошибка 'bad_date' */
export function setDayOff(day, on = true, now = Date.now()) {
  const d = String(day || '').trim();
  if (!real(d) || (on && d < bangkokDay(now))) throw Object.assign(new Error('bad_date'), { code: 'bad_date' });
  const list = daysOff(now).filter((x) => x !== d);
  if (on) list.push(d);
  db.setSetting(KEY, JSON.stringify(list.sort().slice(0, MAX)));
  return daysOff(now);
}

/**
 * Первый такой день — 31 декабря 2026: ставит сам сервер при запуске (index.js), один раз. Убрали его в
 * «📚 Правилах» — обратно не вернётся
 */
export function firstDayOff(now = Date.now()) {
  const flag = 'fix:day-off-2026-12-31';
  if (db.getSetting(flag)) return false;
  db.setSetting(flag, new Date(now).toISOString());
  if (bangkokDay(now) > '2026-12-31' || isDayOff('2026-12-31')) return false;
  setDayOff('2026-12-31', true, now);
  logRule({ name: 'система' }, 'rent', 'Офис не работает', '+ 31.12.2026');
  return true;
}

/** «31 декабря» на языке клиента */
export const dayName = (day, lang = 'en') => new Date(`${day}T00:00:00Z`)
  .toLocaleDateString(LOCALES[lang] || LOCALES.en, { day: 'numeric', month: 'long', timeZone: 'UTC' });

// В ответе уже сказано, что офис закрыт — второй раз не пишем
const SAID = /(?:офис|мы)[^.!?\n]{0,40}(?:не\s+работа|закрыт|отдыха)|выходной|(?:office|we)[^.!?\n]{0,40}(?:closed|not\s+(?:open|working)|day\s+off)|ปิดทำการ|หยุดทำการ|办公室[^。！？\n]{0,12}(?:休息|不营业|关门)/iu;
export const saysDayOff = (text) => SAID.test(String(text || ''));

/** Строка для ИИ: открыт ли офис */
export function officeForAi(open, now = Date.now()) {
  const day = dayOffNow(now);
  if (!day) return `Office now: ${open ? 'open' : 'closed (managers answer from 10:00)'}.`;
  return `Office: CLOSED ALL DAY TODAY, ${dayName(day, 'en')} (a day off; the usual 10:00–19:00 hours do not apply today). `
    + 'The system tells the client about it itself, do not repeat it in every reply. Consult, show options and take requests as usual. '
    + 'Never say the office is open today, never invite the client to the office today and never promise a delivery, hand-over or return for today: '
    + 'if the client wants the vehicle today, say that the office is closed today and only a manager can confirm a hand-over for today, '
    + 'ask if the next day suits them too, and take the request.';
}
