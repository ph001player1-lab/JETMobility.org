/**
 * 💬 Автопилот пишет клиенту сам, не в ответ на его сообщение: решили скидку, проверили чек, деньги не дошли.
 * Только в чат, где клиент писал первым (запрет владельца, CLAUDE.md). В очереди этого чата: бот не ответит дважды разом.
 */
import { chatByKey, clientWrote } from './botChats.js';
import { inChatOrder } from './chatQueue.js';

/** Собрать чат и выполнить fn(chat, row); null — писать нельзя или некуда. queued: false — мы уже в очереди этого чата */
export async function withChat(key, fn, { queued = true } = {}) {
  const row = chatByKey(String(key || ''));
  if (!row || !clientWrote(row)) return null;
  const wa = row.channel === 'whatsapp' ? await import('./wabot.js') : null;
  const go = async () => {
    const chat = wa ? wa.clientChatWa(row) : await (await import('./channels/telegram.js')).clientChatTg(row);
    if (!chat) return null;
    try { return (await fn(chat, row)) ?? true; } finally { await chat.ui.flush?.(); }
  };
  const line = wa ? wa.inWaChat : inChatOrder;
  return queued ? new Promise((resolve, reject) => { line(row.chat_key, () => go().then(resolve, reject)); }) : go();
}
