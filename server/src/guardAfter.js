/**
 * ============================================================================
 * 🛡 После остановки: клиент без ответа не остаётся (решение владельца 31.12.2026)
 * ============================================================================
 * Охранник (botGuard.js) остановил бота — пока владелец решает, клиент ждёт. Два правила:
 *
 *  1. «Пропустить» → бот сам отвечает на всё, что клиент написал, пока бот молчал: одним сообщением, обычным
 *     путём. Прошло больше 3 часов или прислали только фото — вопрос уходит людям.
 *  2. Решения нет 15 минут, а остановка только по счёту сообщений (взлома и робота не видно) → вопрос клиента уходит
 *     менеджеру: ведущему заявки лично, а без ведущего — карточкой в рабочую группу. Он же виден на табло. Клиент
 *     пишет дальше, а решения всё нет — новые сообщения уходят менеджеру так же.
 *
 * Клиенту отсюда ничего не пишем, кроме обычного ответа бота после «Пропустить». Менеджер уже ответил или ведёт
 * разговор из портала — молчим.
 * ============================================================================
 */

import * as db from './db.js';
import { chatByKey, heldBy, logOut } from './botChats.js';
import { guardPending, guardSettings, onlyCounted, askedAt, noteAsked, missedMessages, needsReply } from './botGuard.js';
import { clientWaits, chatLead } from './leadRoute.js';
import { questionForManager } from './client.js';
import { openRequestOf } from './requestMerge.js';
import { senderOf } from './staffSender.js';
import { tooLate } from './inbox.js';
import { answerMissedWa } from './wabot.js';
import { answerMissedTg } from './channels/telegram.js';
import { tg } from './telegram/api.js';
import { g } from './groupTexts.js';
import { DAY_MS } from './util.js';

export const ASK_AFTER_MS = 15 * 60000;
// Старше трёх дней — уже не «клиент ждёт ответа»
const FRESH_MS = 3 * DAY_MS;
// Сколько текста клиента кладём в вопрос менеджеру: остальное он видит в переписке
const QUESTION_CHARS = 1500;

let Q = null;
const q = () => Q || (Q = {
  talk: db.raw.prepare('SELECT at, who, auto, text, media, deleted_at FROM bot_messages WHERE chat_key = ? ORDER BY id DESC LIMIT 80')
});

const missedOf = (key, stoppedAt, after) => missedMessages(q().talk.all(key).reverse(), stoppedAt, after || '');
const textOf = (missed) => missed.map((m) => String(m.text || '').trim()).filter(Boolean).join('\n');

const isStaff = (chat) => {
  try { return senderOf({ channel: chat.channel, phone: chat.phone, chatId: chat.address })?.kind === 'staff'; } catch { return false; }
};

/** Вопрос клиента — людям: ведущему лично, без ведущего — в открытую заявку или новой карточкой в группу (asking — как спросить). Ответ — № заявки */
async function toPeople(chat, missed, asking) {
  const key = chat.chat_key;
  const text = textOf(missed);
  const lead = chatLead(key);
  if (lead) {
    clientWaits(key, { text, media: missed.find((m) => m.media)?.media || null });
    return lead.requestId || null;
  }
  const telegram = chat.channel === 'telegram';
  const nick = telegram ? (await tg('getChat', { chat_id: chat.address }).catch(() => null))?.username || null : null;
  const who = { channel: chat.channel, key, id: chat.address, name: chat.name || '', phone: chat.phone || null, username: nick };
  const open = await openRequestOf({ channel: who.channel, chatId: who.id, phone: who.phone, username: who.username }).catch(() => null);
  const said = (text || '📎').length > QUESTION_CHARS ? `${text.slice(0, QUESTION_CHARS)}…` : text || '📎';
  const question = await questionForManager(who, asking(said));
  return question?.id || open?.id || null;
}

/**
 * Владелец или админ нажал «Пропустить». stop — запись охранника до решения. Ответ: 'bot' — бот отвечает на
 * пропущенное, 'manager' — вопрос у менеджера, 'none' — отвечать не на что
 */
export async function answerAfterRelease(stop) {
  const key = stop?.chat_key;
  const chat = key && stop.state === 'held' ? chatByKey(key) : null;
  if (!chat || isStaff(chat)) return 'none';
  // Разговор уже ведёт человек: из портала или взял вопрос, который мы передали
  const asked = askedAt(key, stop.at);
  if (heldBy(key) || (asked && chatLead(key))) return 'manager';
  const missed = missedOf(key, stop.at);
  if (!missed.length) return 'none';
  const text = textOf(missed);
  if (text && !tooLate(missed[missed.length - 1].at)) {
    const sent = chat.channel === 'telegram' ? await answerMissedTg(chat, text) : answerMissedWa(chat, text);
    if (sent) {
      console.log(`Bot guard: ${key} released — the bot answers ${missed.length} missed message(s)`);
      return 'bot';
    }
  }
  // Уже у менеджера — второй раз не передаём
  if (!asked || missedOf(key, stop.at, asked).length) await toPeople(chat, missed, (text) => g('guard.askLate', { text }));
  return 'manager';
}

/** Одна остановка: пора ли передать вопрос менеджеру. Ответ — сообщения клиента или null */
function dueNow(row, now) {
  if (!onlyCounted(row.reason) || heldBy(row.key)) return null;
  const asked = askedAt(row.key, row.at);
  const missed = missedOf(row.key, row.at, asked);
  if (!missed.length || now - Date.parse(missed[missed.length - 1].at) > FRESH_MS) return null;
  const waits = Math.max(Date.parse(row.at), Date.parse(missed.find(needsReply).at));
  return now - waits >= ASK_AFTER_MS ? missed : null;
}

// Не получилось передать (сбой) — повторяем через 15 минут, а не каждую минуту
const again = new Map();
let busy = false;
/** Раз в минуту: остановки без решения дольше 15 минут. Ответ — сколько вопросов передали */
export async function guardScan(now = Date.now()) {
  if (busy || !guardSettings().on) return 0;
  busy = true;
  let sent = 0;
  try {
    for (const row of guardPending()) {
      const missed = dueNow(row, now);
      const chat = missed ? chatByKey(row.key) : null;
      if (!chat || isStaff(chat) || (again.get(row.key) || 0) > now) continue;
      again.set(row.key, now + ASK_AFTER_MS);
      try {
        const id = await toPeople(chat, missed, (text) => g('guard.ask', { reason: g(`guard.r.${row.reason}`, { d: row.detail || '' }), text }));
        noteAsked(row.key, id, now);
        again.delete(row.key);
        logOut({ key: row.key, text: `🛡 Охранник: решения нет 15 минут — вопрос клиента передан менеджеру${id ? ` (заявка №${id})` : ''}. Бот молчит, пока владелец или админ не решит.`, who: 'system' });
        console.log(`Bot guard: ${row.key} — no decision, the question went to the manager${id ? ` (#${id})` : ''}`);
        sent += 1;
      } catch (err) {
        console.error(`Bot guard: the question of ${row.key} is not passed to the manager, next try in 15 minutes:`, err.message);
      }
    }
  } finally {
    busy = false;
  }
  return sent;
}

let timer = null;
export function startGuardAfter() {
  if (timer) return;
  timer = setInterval(() => { guardScan().catch((err) => console.error('Bot guard scan failed:', err.message)); }, 60000);
  timer.unref?.();
}
