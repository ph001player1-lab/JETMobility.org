/**
 * 👔 Кого о чём спрашивать (решение владельца 02.01.2027, авиационная система): вопрос о клиенте, брони или замене — менеджеру,
 * курьеру — только поездки, механику — техника. Диспетчер брал первого, у кого открыт личный чат, и шесть вопросов о клиентах
 * ушли курьеру. Роль проверяет код: просьба в промпте защитой не считается.
 */
const ALL = null;
/** Готовые вопросы pultTexts.js по ролям. Роли здесь нет — ограничений нет (менеджер) */
const DUTY = {
  courier: new Set(['deliver', 'collect', 'swap', 'cash', 'free_now']),
  service: new Set(['ready', 'repair', 'service', 'where', 'topbox', 'returned', 'issued', 'tax_paid', 'tax_do', 'help', 'free_now', 'deliver', 'collect', 'swap', 'cash'])
};
DUTY.delivery = DUTY.courier;
/** О своей поездке курьер знает больше всех */
const OWN_RIDE = new Set(['where', 'returned', 'issued']);

const dutyOf = (roleId) => DUTY[roleId] || ALL;
/** Можно ли задать этот готовый вопрос. mine — эту технику вёз или оформлял он сам */
export const canAsk = (roleId, key, mine = false) => { const d = dutyOf(roleId); return d === ALL || d.has(key) || (mine && OWN_RIDE.has(key)); };
/** Можно ли писать своими словами: курьеру — нет, в свободном тексте всегда оказывался вопрос менеджера */
export const canWrite = (roleId) => !['courier', 'delivery'].includes(roleId);

const PERSON = 'клиент\\p{L}*|заказчик\\p{L}*|гост[ьюяе]\\p{L}*';
const GAP = '\\p{L}*,?(?:\\s+(?!мне(?!\\p{L}))[\\p{L}–-]+,?){0,2}?\\s+';
const CLIENT_TALK = [
  // «напишите ему», «ответьте, пожалуйста, клиенту»; «напишите её (цену)» — не о клиенте
  new RegExp(`(?<!\\p{L})(?:ответ|напиш|напис|сообщ|скаж|предлож|объясн|позвон|перезвон)${GAP}(?:ему|ей|им|${PERSON})(?!\\p{L})`, 'iu'),
  new RegExp(`(?<!\\p{L})(?:свяж|созвон|договор|соглас|спрос|уточн|узна|извин)${GAP}(?:(?:с|у|перед)\\s+(?:ним|ней|ними|него|неё|нее|них)|(?:(?:с|у|перед)\\s+)?(?:${PERSON}))(?!\\p{L})`, 'iu'),
  /(?<!\p{L})(?:спросите|спроси|наберите|набери)\s+(?:его|её|ее|их)(?!\p{L})/iu,
  /(?<!\p{L})(?:contact|call|message|text|write\s+(?:to\s+)?|reply\s+(?:to\s+)?|answer|ask|tell|offer|agree\s+with|check\s+with|confirm\s+with)\s*(?:him|her|them|(?:the\s+|this\s+)?(?:client|customer|guest)s?)(?!\p{L})/iu,
  /(?:ติดต่อ|โทรหา|ตอบ|ถาม|แจ้ง|คุยกับ)\s*ลูกค้า/u
];
/** Просят поговорить с клиентом: это работа менеджера. «Клиент спрашивает, можно ли поставить кофр» — вопрос о технике, механику он подходит */
export const clientWork = (text) => CLIENT_TALK.some((re) => re.test(String(text || '')));

/** Вопрос не по части человека. key — готовый вопрос, text — свои слова (key пустой) */
export const notTheirs = (roleId, { key = '', text = '', mine = false } = {}) => (key ? !canAsk(roleId, key, mine) : dutyOf(roleId) !== ALL && (!canWrite(roleId) || clientWork(text)));
