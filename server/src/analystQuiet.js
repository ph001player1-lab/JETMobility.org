/**
 * ============================================================================
 * 🔎 Аналитик — меньше вопросов в рабочей группе (решение владельца 25.12)
 * ============================================================================
 *  - дело старше двух недель (отчёт, пробег с фото) — не спрашиваем: догадка тихо закрывается, всё как записано;
 *  - по одной машине — один вопрос: пока на него не ответили (или спросили сегодня), второго нет; одинаковый
 *    вопрос по двум отчётам — один, ответ записывается в оба;
 *  - техпаспорта — один список в неделю вместо двух вопросов в день;
 *  - «Can you show me that booking?» — бот показывает сам отчёт, а не повторяет варианты.
 * Вопросов бухгалтеру о деньгах это не касается.
 * ============================================================================
 */
import * as db from './db.js';
import { olderThanAsk } from './analystStale.js';
import { plateKey } from './fleet.js';

const DAY_MS = 86400000;
const BANGKOK_MS = 7 * 3600000;

/* ------------------------------------------------------------ Старое дело */

// Действия по сообщению, которые ещё что-то значат сейчас (ремонт идёт, агент не отмечен), — не «старые»
const PAST_ACTS = new Set(['service_book', 'breakdown', 'delivery']);

/** Догадка о деле старше двух недель: что записано в отчёте, пробег с фото, работа по сообщению */
export function oldMatter(h, now = Date.now()) {
  const d = h?.data || {};
  if (h?.kind === 'obs') return olderThanAsk(d.ts, now);
  if (h?.kind === 'act') return PAST_ACTS.has(d.mode) && olderThanAsk(d.ts, now);
  if (h?.kind === 'field') return Boolean(d.photo) && d.field === 'mileage' && olderThanAsk(d.at, now);
  return false;
}

/* ------------------------------------------------------------ Один вопрос на машину */

/** Одинаковый вопрос: тот же текст и те же варианты (разные отчёты об одном и том же) */
export const sameQuestion = (a, b) => Boolean(a.plate) && plateKey(a.plate) === plateKey(b.plate)
  && a.body === b.body && (a.opts || []).map((o) => o.label).join('|') === (b.opts || []).map((o) => o.label).join('|');

/* ------------------------------------------------------------ «Покажи эту бронь» */

const SHOW = /\b(show|send|see|find|open)\b.{0,40}\b(it|this|that|booking|report|rental|rent|message|contract|details?)\b|\b(which|what)\s+(booking|report|rental|message)\b|\bwhere\s+(is|do you see)\b.{0,30}\b(booking|report|rental)\b|покажи|какая\s+бронь|какой\s+отч[её]т/i;

/** Просят показать отчёт или бронь, о которых вопрос (а не отвечают): есть «?» или «can you / please» */
export const wantsToSee = (text) => {
  const s = String(text || '');
  return SHOW.test(s) && (/\?/.test(s) || /\b(can|could|please|pls)\b|покажи/i.test(s));
};

/* ------------------------------------------------------------ Техпаспорта списком */

export const BOOKS_N = 3;       // «такие простыни не выкатывать» (решение владельца 25.12): было 15

/** Неделя списка: «2026-W52» (понедельник — первый день, по Бангкоку) */
export function weekOf(now = Date.now()) {
  const d = new Date(now + BANGKOK_MS);
  const day = (d.getUTCDay() + 6) % 7;
  const thu = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day + 3));
  const first = Date.UTC(thu.getUTCFullYear(), 0, 4);
  const week = 1 + Math.round((thu.getTime() - first) / DAY_MS / 7 - (3 - ((new Date(first).getUTCDay() + 6) % 7)) / 7);
  return `${thu.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

let listsQ = null;
/** Прошлые списки за полгода: сколько раз просили машину и про какие ответили «книги нет» — { times: Map, none: Set } */
export function bookLists(now = Date.now()) {
  listsQ ||= db.raw.prepare("SELECT data FROM analyst_questions WHERE key LIKE 'regbooks:%' AND at >= ? AND asked_at IS NOT NULL");
  const times = new Map();
  const none = new Set();
  for (const r of listsQ.all(new Date(now - 180 * DAY_MS).toISOString())) {
    let d = {};
    try { d = JSON.parse(r.data) || {}; } catch { d = {}; }
    for (const x of d.items || []) times.set(x.vehicleId, (times.get(x.vehicleId) || 0) + 1);
    for (const id of d.none || []) none.add(id);
  }
  return { times, none };
}

/** Список недели: сначала те, кого ещё не просили. all — regbookAskList() */
export function booksList(all, now = Date.now()) {
  const { times } = bookLists(now);
  const items = [...all].sort((a, b) => (times.get(a.vehicleId) || 0) - (times.get(b.vehicleId) || 0)).slice(0, BOOKS_N)
    .map(({ vehicleId, plate, what, missing }) => ({ vehicleId, plate, what, missing }));
  return { items, total: all.length };
}

/** Текст списка (по-английски, как все вопросы) */
export function booksText(d) {
  const list = d.items.map((x) => `• ${x.what}`).join('\n');
  return `📘 Registration books (เล่มทะเบียน): please send photos of the page with the frame number and the year.\n${list}\n`
    + `${d.total > d.items.length ? `${d.items.length} of ${d.total} for this week.` : `${d.items.length} in total.`} Reply to this message with the photos, any order. If we don't have a book here — write «1234 no book».`;
}

/** Машины списка, номера которых названы в тексте */
export function booksNamed(text, items) {
  const nums = new Set([...String(text || '').matchAll(/\d{3,5}/g)].map((m) => m[0]));
  return items.filter((x) => nums.has(plateKey(x.plate)));
}
