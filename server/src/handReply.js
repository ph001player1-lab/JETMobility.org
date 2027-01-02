/**
 * ✋ Ответ человека с рабочего телефона (решение владельца 02.01.2027, авиационная система).
 * Телефон отвязали на полдня: менеджер отвечал клиентам руками, а портал этого не видел и держал вопросы открытыми. После новой привязки
 * WhatsApp присылает историю (wp_messages), и ответом на старый вопрос считается она, а не только переписка портала.
 * Сообщения бота с того же телефона ответом человека не считаются. Только чтение.
 */
import * as db from './db.js';
import { isWorkKey } from './waLine.js';
import { noReplyNeeded } from './thanksText.js';

let Q = null;
const q = () => Q || (Q = {
  we: db.raw.prepare(`SELECT MAX(w.at) AS at FROM wp_messages w WHERE w.chat = ? AND w.who = 'we'
    AND NOT EXISTS (SELECT 1 FROM bot_messages b WHERE b.ext_id = w.id AND b.who = 'bot')`),
  manager: db.raw.prepare("SELECT MAX(at) AS at FROM bot_messages WHERE chat_key = ? AND who = 'manager' AND deleted_at IS NULL"),
  them: db.raw.prepare("SELECT text, media FROM wp_messages WHERE chat = ? AND who = 'them' AND at > ? LIMIT 30"),
  client: db.raw.prepare("SELECT text, media FROM bot_messages WHERE chat_key = ? AND who = 'client' AND deleted_at IS NULL AND at > ? LIMIT 30")
});

/** Переписка этого клиента на рабочем телефоне: сам ключ рабочей линии или тот же номер на ней */
export const workKeyOf = (key) => { const k = String(key || ''); return isWorkKey(k) ? k : /^wa:\d{8,15}$/.test(k) ? `wa:work:${k.slice(3)}` : null; };

/** Когда человек последний раз писал этому клиенту с рабочего телефона: ISO или '' */
export const handAt = (key) => { const k = workKeyOf(key); return (k && q().we.get(k)?.at) || ''; };

/**
 * Клиенту уже ответил человек: последнее слово в обеих переписках за ним, а клиент после этого только поблагодарил.
 * Время ответа или null
 */
export function answeredByHand(key) {
  const own = String(key || ''), work = workKeyOf(key);
  const at = [handAt(own), q().manager.get(own)?.at, work && work !== own ? q().manager.get(work)?.at : ''].filter(Boolean).sort().pop();
  if (!at) return null;
  const later = [...(work ? q().them.all(work, at) : []), ...q().client.all(own, at), ...(work && work !== own ? q().client.all(work, at) : [])];
  return later.every((m) => !m.media && noReplyNeeded(m.text || '')) ? at : null;
}
