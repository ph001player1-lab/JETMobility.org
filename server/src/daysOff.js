/**
 * Дни, когда офис не работает (решение владельца 31.12): список дат в «📚 Правилах компании». В такой день бот
 * консультирует и принимает заявки как обычно, но говорит клиенту, что офис закрыт, и не обещает выдачу на сегодня.
 * Говорит это код, а не только подсказка для ИИ: строка уходит каждому, кто написал, один раз за день.
 */
import * as db from './db.js';
import { bangkokDay, BANGKOK_MS } from './util.js';
import { logRule } from './rulesLog.js';
import { t } from './i18n.js';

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
 * Дни, которые владелец назвал сам (31.12): 31 декабря и 1 января. Ставит сервер при запуске (index.js), каждый — один
 * раз: убрали его в «📚 Правилах» — обратно не вернётся. Возвращает поставленные даты
 */
const FIRST = ['2026-12-31', '2027-01-01'];
export function firstDaysOff(now = Date.now()) {
  return FIRST.filter((day) => {
    const flag = `fix:day-off-${day}`;
    if (db.getSetting(flag)) return false;
    db.setSetting(flag, new Date(now).toISOString());
    if (bangkokDay(now) > day || isDayOff(day)) return false;
    setDayOff(day, true, now);
    logRule({ name: 'система' }, 'rent', 'Офис не работает', `+ ${day.split('-').reverse().join('.')}`);
    return true;
  });
}

const nextDay = (day) => new Date(Date.parse(`${day}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);

/** Закрытые дни подряд, начиная с day, и день, когда офис откроется: { days: ['2026-12-31', '2027-01-01'], open: '2027-01-02' } */
export function closedRun(day) {
  const off = new Set(all());
  const days = [];
  let d = day;
  while (off.has(d) && days.length < MAX) { days.push(d); d = nextDay(d); }
  return { days, open: d };
}

/** Чем заполнить тексты о закрытом дне: {date} — сегодня, {more} — «и завтра, 1 января,», {open} — когда откроемся */
export function dayOffVars(day, lang = 'en') {
  const { days, open } = closedRun(day);
  const last = days[days.length - 1];
  const more = days.length < 2 ? '' : t(lang, days.length === 2 ? 'day_off_next' : 'day_off_till', { date: dayName(last, lang) });
  return { date: dayName(day, lang), more, open: dayName(open, lang) };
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
  const en = (d) => dayName(d, 'en');
  // Закрытые дни впереди (две недели): ИИ не предлагает их для выдачи и возврата
  const run = day ? closedRun(day) : { days: [], open: null };
  const soon = daysOff(now).filter((d) => !run.days.includes(d) && d <= new Date(now + BANGKOK_MS + 14 * 86400000).toISOString().slice(0, 10));
  const ahead = soon.length ? ` The office is also CLOSED on ${soon.map(en).join(', ')}: never promise a delivery, hand-over or return on these days, only a manager can confirm it.` : '';
  if (!day) return `Office now: ${open ? 'open' : 'closed (managers answer from 10:00)'}.${ahead}`;
  const tail = run.days.length > 1 ? ` and also closed on ${run.days.slice(1).map(en).join(', ')}` : '';
  return `Office: CLOSED ALL DAY TODAY, ${en(day)}${tail} (days off; the usual 10:00–19:00 hours do not apply). It opens again on ${en(run.open)} at 10:00. `
    + 'The system tells the client about it itself, do not repeat it in every reply. Consult, show options and take requests as usual. '
    + 'Never say the office is open on a closed day, never invite the client there on a closed day and never promise a delivery, hand-over or return for a closed day, today included: '
    + 'if the client wants the vehicle today or on another closed day, say that the office is closed and only a manager can confirm a hand-over for that day, '
    + `ask if ${en(run.open)} suits them too (never offer a closed day instead), and take the request.${ahead}`;
}
