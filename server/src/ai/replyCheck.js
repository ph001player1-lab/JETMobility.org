/**
 * ============================================================================
 * Нужен ли клиенту ответ — ИИ перед страховкой «клиент ждёт ответа 30 мин»
 * ============================================================================
 * Ведущий заявки не ответил 30 минут рабочего времени — прежде чем написать в группу, ИИ (Haiku,
 * бот ① Консультант) читает конец переписки: клиент попрощался до следующего раза («спасибо, как
 * определимся — напишу») — ответ не нужен, в группу не пишем. Есть вопрос, просьба или ИИ сомневается —
 * ответ нужен (лучше лишний раз напомнить, чем потерять клиента). Телефоны и ники убираем заранее.
 * ============================================================================
 */

import { askStructured } from './claude.js';
import { maskNote } from './inspector.js';

const SYSTEM = `You check a chat between a vehicle rental company in Phuket (scooters, motorcycles, cars) and a client.
Staff answered earlier; after that the client wrote the last message(s). Nobody from staff has replied yet.
Decide whether the client is waiting for an answer from staff.
needs_reply = false ONLY if the client clearly closes the conversation for now and expects nothing:
thanks, agreement, "I'll write when we decide on the dates", "I'll think about it", goodbye.
needs_reply = true if the client asks anything, requests an action (book, send, hold, confirm, call),
gives new details that staff must act on or confirm (dates, address, a car choice), complains, or you are not sure.
reason: one short line (at most 80 characters) in Russian (ru), English (en) and Thai (th),
e.g. "Клиент поблагодарил и напишет, когда определится с датами".
Never include phone numbers, names or money amounts in the reason.`;

const SCHEMA = {
  type: 'object',
  properties: {
    needs_reply: { type: 'boolean' },
    ru: { type: 'string' },
    en: { type: 'string' },
    th: { type: 'string' }
  },
  required: ['needs_reply', 'ru', 'en', 'th'],
  additionalProperties: false
};

const WHO = { client: 'Client', bot: 'Bot', manager: 'Staff', system: 'System' };
const MEDIA = { photo: '[photo]', voice: '[voice message]', video: '[video]', document: '[file]', location: '[location]', sticker: '[sticker]', contact: '[contact]' };

/** Конец переписки текстом: «Client: …», «Staff: …» (последние сообщения, без телефонов и ников) */
export function chatTail(messages, limit = 12) {
  return messages.filter((m) => !m.deleted).slice(-limit).map((m) => {
    const text = maskNote(String(m.text || '').slice(0, 600)).replace(/\s+/g, ' ').trim();
    const media = m.media ? MEDIA[m.media] || '[attachment]' : '';
    return `${WHO[m.who] || m.who}: ${[media, text].filter(Boolean).join(' ') || '…'}`;
  }).join('\n');
}

/** { result: { needs_reply, ru, en, th }, model, usd } — причина одной строкой на трёх языках */
export async function checkReply(messages) {
  return askStructured({
    system: SYSTEM,
    content: [{ type: 'text', text: `Chat (oldest first):\n${chatTail(messages)}` }],
    schema: SCHEMA, purpose: 'reply_check', bot: 'client', staff: null, model: 'claude-haiku-5-5', effort: 'low'
  });
}
