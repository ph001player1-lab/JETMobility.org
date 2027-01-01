/**
 * ============================================================================
 * Когда бот пишет клиенту САМ (решение владельца 24.12: не словить бан номера WhatsApp)
 * ============================================================================
 * Все сообщения, которые бот начинает сам, — только через autoSend. Виды:
 *   вопросы   — nudge («ещё выбираете?», botReminders.js), followup («аренда ещё актуальна?», requestFollowup.js),
 *               offer («вариант заняли — вот похожие», requestSnatched.js)
 *   события   — pickup и return: накануне выдачи и возврата, по одному на событие (botReminders.js)
 *               cash: «вы отдали наличными 3 650 ฿, верно?» — один вопрос на получение денег (apClientCash.js)
 * Правила для WhatsApp:
 *   1. одно сообщение без ответа — и молчим, пока клиент не напишет сам;
 *   2. клиент молчит больше 3 дней — не пишем, решает менеджер;
 *   3. прошлое сообщение не дошло за сутки — не пишем (возможно, клиент заблокировал номер);
 *   4. не больше 5 вопросов в час и 15 в день на весь номер;
 *   5. клиент попросил не писать («стоп») — никогда (и в Telegram тоже).
 * События — без правил 1, 2 и 4: клиент сам забронировал и ждёт выдачи или возврата.
 * Telegram: там блокировка номеру не грозит — только «заблокировал бота» и «попросил не писать».
 * Ответы бота на сообщения клиента и то, что отправил сотрудник, сюда не относятся.
 * ============================================================================
 */

import * as db from './db.js';
import { chatByKey, lastAuto, quietOf } from './botChats.js';

const HOUR_MS = 3600000;
const DAY_MS = 24 * HOUR_MS;
const BKK_MS = 7 * HOUR_MS;
export const FRESH_MS = 3 * DAY_MS;
export const MAX_PER_HOUR = 5;
export const MAX_PER_DAY = 15;
export const QUESTIONS = ['nudge', 'followup', 'offer'];

const sentSince = db.raw.prepare(`SELECT COUNT(*) AS n FROM bot_messages WHERE auto IN ('nudge', 'followup', 'offer') AND chat_key LIKE 'wa:%' AND at >= ?`);
const iso = (ms) => new Date(ms).toISOString();
/** Начало сегодняшнего дня по Пхукету */
const dayStart = (now) => Math.floor((now + BKK_MS) / DAY_MS) * DAY_MS - BKK_MS;

// Сообщения, которые уходят прямо сейчас, и чаты, куда только что не ушло (повтор — не раньше чем через сутки)
const flying = new Map();
const failed = new Map();

/** Клиент молчит дольше 3 дней (WhatsApp) — бот ему сам не пишет */
export const isStale = (chat, now = Date.now()) => chat?.channel === 'whatsapp' && Boolean(chat.last_client_at) && now - Date.parse(chat.last_client_at) > FRESH_MS;

/** Последний вопрос бота, на который клиент WhatsApp не ответил: { kind, at } или null */
export function unanswered(chat) {
  if (chat?.channel !== 'whatsapp') return null;
  const last = lastAuto(chat.chat_key);
  return last && (!chat.last_client_at || last.at > chat.last_client_at) ? last : null;
}

/**
 * Почему боту нельзя сейчас самому написать в этот чат: 'stop' | 'blocked' | 'undelivered' | 'stale' |
 * 'unanswered' | 'busy' | 'failed' | 'limit'; null — можно
 */
export function autoStop(chat, kind, now = Date.now()) {
  if (!chat) return 'no_chat';
  const quiet = quietOf(chat, now);
  if (quiet) return quiet.why;
  if (flying.has(chat.chat_key)) return 'busy';
  if (chat.channel !== 'whatsapp') return null;
  if (now - (failed.get(chat.chat_key) || 0) < DAY_MS) return 'failed';
  if (!QUESTIONS.includes(kind)) return null;
  if (!chat.last_client_at || isStale(chat, now)) return 'stale';
  if (unanswered(chat)) return 'unanswered';
  const inFlight = [...flying.values()].filter((k) => QUESTIONS.includes(k)).length;
  const sent = (since) => Number(sentSince.get(iso(since))?.n || 0) + inFlight;
  return sent(now - HOUR_MS) >= MAX_PER_HOUR || sent(dayStart(now)) >= MAX_PER_DAY ? 'limit' : null;
}

/** «Напишет ли бот сам» — для подсказок сотруднику: лимит на час не в счёт, он пройдёт */
export const autoAllowed = (chat, kind, now = Date.now()) => [null, 'limit', 'busy'].includes(autoStop(chat, kind, now));

/**
 * Отправить от имени бота. send — сама отправка; сообщение в журнал пишет она, с пометкой auto: kind.
 * → null — ушло; иначе причина, почему не отправляли (autoStop). Сбой отправки — исключение, как у send
 */
export async function autoSend(chatKey, kind, send, now = Date.now()) {
  const chat = chatByKey(chatKey);
  const why = autoStop(chat, kind, now);
  if (why) return why;
  flying.set(chat.chat_key, kind);
  try {
    await send(chat);
    return null;
  } catch (err) {
    // Бот не на связи — точно не ушло, попробуем позже. Иначе могло и уйти: сегодня этот чат не трогаем
    if (chat.channel === 'whatsapp' && err.code !== 'not_connected') failed.set(chat.chat_key, now);
    throw err;
  } finally {
    flying.delete(chat.chat_key);
  }
}
