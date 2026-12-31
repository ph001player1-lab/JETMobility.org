/**
 * 📱 Две линии WhatsApp: номер компании (wabot) и рабочий телефон (workphone, тот же модуль, второй экземпляр).
 * Всё, что пришло с рабочего телефона, — адреса чатов, id сообщений и цитат — хранится с приставкой «work/»:
 *   work/66800000001@s.whatsapp.net, work/3EB0…; ключ переписки — wa:work:66800000001.
 * По приставке ответ всегда уходит с того номера, на который человек написал (wabot.js, wabotRequest).
 * Без импортов модулей WhatsApp: сюда смотрят все, кто проверяет связь.
 */

import { digits } from './util.js';

export const WORK = 'work/';
/** Кто ведёт разговор, если написали руками с рабочего телефона */
export const PHONE_STAFF = { name: '📱 Рабочий телефон', email: 'work-phone' };

export const isWork = (v) => String(v ?? '').startsWith(WORK);
export const isWorkKey = (key) => String(key ?? '').startsWith('wa:work:');
export const bare = (v) => (isWork(v) ? String(v).slice(WORK.length) : v);
export const onWork = (v) => (v === null || v === undefined || v === '' || isWork(v) ? v : `${WORK}${v}`);

/** Ключ переписки WhatsApp: по телефону, иначе по адресу; рабочий телефон — отдельно */
export const lineKey = (phone, jid) => `wa:${isWork(jid) ? 'work:' : ''}${digits(phone) || bare(jid)}`;

/** Сообщение рабочего телефона: адреса и id — с приставкой */
export function tagged(body) {
  const out = { ...body };
  for (const k of ['jid', 'id', 'groupId', 'quotedId']) if (out[k]) out[k] = onWork(String(out[k]));
  return out;
}

/** Запрос к WhatsApp-модулю: какая линия и тело без приставок */
export function routeOf(body) {
  const target = body?.to ?? body?.jid ?? body?.id;
  if (!isWork(target)) return { work: false, body };
  const out = { ...body };
  for (const k of ['to', 'jid', 'id']) if (out[k]) out[k] = bare(out[k]);
  if (out.quoted?.id) out.quoted = { ...out.quoted, id: bare(out.quoted.id) };
  return { work: true, body: out };
}

/**
 * Состояние рабочего телефона; ставит workPhone.js. connected — на связи; speaks — автопилот включён: бот может писать сам;
 * accepts(key) — отвечает ли бот этому чату; partner(key) — партнёр, которого нет в «Доступах»; past(key) — разговор до бота
 */
export const workLine = { connected: () => false, speaks: () => false, accepts: () => false, partner: () => null, past: () => [] };
