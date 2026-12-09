/**
 * ============================================================================
 * Диспетчер ⑥ — ИИ читает сообщение курьера, которое портал не понял
 * ============================================================================
 * Отчёты о выдаче и возврате, «пришёл» и «ушёл» портал разбирает сам. Остальное («задержусь на
 * 20 минут», «еду на Карон», «клиент не отвечает») — свободный текст: ИИ решает, важно ли это для
 * диспетчера, и пишет одну короткую строку на трёх языках. Телефоны и ники убираем заранее.
 * ============================================================================
 */

import { askStructured } from './claude.js';
import { maskNote } from './inspector.js';

export const NOTE_KINDS = ['delay', 'trip', 'problem', 'question', 'other'];

const SYSTEM = `You help the dispatcher of a scooter, motorcycle and car rental company in Phuket.
You get one message that a courier (delivery driver) posted in the company's work group.
The portal already understands issue and return reports and the shift marks; this message is something else.
Decide whether it matters to the dispatcher: a delay, where the courier is going or what trip they are on,
a problem (client not answering, flat tyre, accident, traffic, wrong address), a question that needs an answer.
NOT relevant: greetings, thanks, "ok", jokes, chit-chat, stickers.
kind: delay | trip | problem | question | other.
If relevant, write one short line (at most 90 characters) in Russian (ru), English (en) and Thai (th),
in the third person, e.g. "Задержится на 20 минут — пробка на Патонге", "Едет на Карон забирать скутер".
Never include phone numbers, client names or money amounts. If not relevant, return relevant=false and empty lines.`;

const SCHEMA = {
  type: 'object',
  properties: {
    relevant: { type: 'boolean' },
    kind: { type: 'string', enum: NOTE_KINDS },
    ru: { type: 'string' },
    en: { type: 'string' },
    th: { type: 'string' }
  },
  required: ['relevant', 'kind', 'ru', 'en', 'th'],
  additionalProperties: false
};

/** { result: { relevant, kind, ru, en, th }, model, usd } */
export async function readCourierNote({ text, model }) {
  return askStructured({
    system: SYSTEM, schema: SCHEMA, purpose: 'dispatcher_note', staff: null, model, effort: 'low',
    content: [{ type: 'text', text: `Courier message: """${maskNote(text)}"""` }]
  });
}
