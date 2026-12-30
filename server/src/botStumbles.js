/**
 * Бот споткнулся: повторил то же самое, ИИ не ответил, клиент пишет «вы меня не поняли» или задаёт тот же вопрос ещё раз.
 * Два раза подряд — разговор не получается: зовём менеджера сами, клиент видит «позвал менеджера, он ответит здесь»
 * (решение владельца 30.12). Не чаще раза в 6 часов на чат. Карточка сразу загорается на мониторе в офисе.
 * Журнал bot_stumbles — ещё и счёт ошибок для «🧠 Обучения».
 */
import * as db from './db.js';
import { alike, recentMessages } from './botOutgoing.js';

export const STUMBLES = ['repeat', 'no_ai', 'not_understood', 'asked_again'];
/** «Подряд» — оба сбоя за это время */
const ROW_MS = 30 * 60000;
export const CALL_AFTER = 2;
export const CALL_PAUSE_MS = 6 * 3600000;

const L = (w) => `(?<!\\p{L})(?:${w})(?!\\p{L})`;
// «Вы меня не поняли», «я же написал», «you didn't understand», «I already told you»
const NOT_UNDERSTOOD = new RegExp([
  L('(?:вы|ты|бот)\\s+(?:меня\\s+|нас\\s+|опять\\s+|снова\\s+)?не\\s+(?:пон(?:ял[аи]?|имаете|имаешь|имает)|слышите|читаете)(?:\\s+меня)?'),
  L('не\\s+(?:то|тот|та|те)\\s+(?:что\\s+)?(?:я\\s+)?(?:просил[аи]?|спрашивал[аи]?|спросил[аи]?|нужно)'),
  L('я\\s+(?:же|уже)\\s+(?:вам\\s+|тебе\\s+)?(?:написал[аи]?|сказал[аи]?|говорил[аи]?|ответил[аи]?|писал[аи]?|спросил[аи]?|указал[аи]?)'),
  L('(?:опять|снова|ещ[её] раз)\\s+(?:то\\s*же|одно и то же|тоже)\\s*(?:самое|сообщение|вопрос)?'),
  L('(?:you|bot)\\s+(?:did\\s?n[\'’]?o?t|do\\s?n[\'’]?o?t|are not|aren[\'’]?t)\\s+(?:understand|get|listen|read|understanding|listening|reading)\\p{L}*'),
  L('(?:i|we)\\s+(?:already|just)\\s+(?:told|said|wrote|answered|asked|mentioned|sent)(?:\\s+(?:you|that|it))?'),
  L('(?:that[\'’]?s|this is|it[\'’]?s)\\s+not\\s+what\\s+i\\s+(?:asked|said|meant|need)'), L('same (?:message|question|answer) again'),
  'ไม่เข้าใจที่|บอกไปแล้ว|ถามไปแล้ว|你没明白|没听懂|我已经说|我刚说'
].join('|'), 'iu');
export const saysNotUnderstood = (text) => NOT_UNDERSTOOD.test(String(text || ''));

/** Клиент повторил свой вопрос почти слово в слово, хотя бот уже ответил */
export function askedAgain(text, messages, now = Date.now()) {
  if (String(text || '').trim().length < 12) return false;
  let answered = false;
  let skipped = false;
  for (const m of messages) {
    if (now - Date.parse(m.at) > ROW_MS) break;
    if (m.who !== 'client') { answered = true; continue; }
    // Самое новое сообщение клиента — это оно и есть
    if (!skipped && !answered) { skipped = true; continue; }
    if (answered && !String(m.text || '').startsWith('🔘') && alike(m.text, text) >= 0.85) return true;
  }
  return false;
}

let q = null;
const stmts = () => {
  q ||= {
    add: db.raw.prepare('INSERT INTO bot_stumbles (chat_key, kind, note, called, request_id, at) VALUES (?, ?, ?, 0, NULL, ?)'),
    recent: db.raw.prepare("SELECT id, kind, called, at FROM bot_stumbles WHERE chat_key = ? AND at >= ? ORDER BY id DESC LIMIT 20"),
    called: db.raw.prepare('UPDATE bot_stumbles SET called = 1, request_id = ? WHERE id = ?'),
    weeks: db.raw.prepare('SELECT kind, at, called FROM bot_stumbles WHERE at >= ?')
  };
  return q;
};
/** Записать сбой. true — это второй подряд, пора звать менеджера */
export function noteStumble(key, kind, note = '', now = Date.now()) {
  if (!STUMBLES.includes(kind)) return false;
  try {
    stmts().add.run(String(key), kind, String(note || '').slice(0, 200) || null, new Date(now).toISOString());
    const rows = q.recent.all(String(key), new Date(now - CALL_PAUSE_MS).toISOString());
    if (rows.some((r) => r.called)) return false;
    return rows.filter((r) => now - Date.parse(r.at) <= ROW_MS).length >= CALL_AFTER;
  } catch (err) {
    console.error('Bot stumble not logged:', err.message);
    return false;
  }
}

/** Менеджера позвали: заявка requestId (или null) */
export function noteCalled(key, requestId = null, now = Date.now()) {
  try {
    const [row] = stmts().recent.all(String(key), new Date(now - CALL_PAUSE_MS).toISOString());
    if (row) q.called.run(requestId, row.id);
  } catch (err) { console.error('Bot stumble not updated:', err.message); }
}

/** Сбои с даты since — для «Обучения»: [{ kind, at, called }] */
export const stumblesSince = (since) => stmts().weeks.all(since);

/** Что клиент написал сейчас — сам признак сбоя? */
export function stumbleIn(key, text, now = Date.now()) {
  if (saysNotUnderstood(text)) return 'not_understood';
  return askedAgain(text, recentMessages(key), now) ? 'asked_again' : null;
}
