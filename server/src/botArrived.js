/**
 * Клиент пришёл в офис. На табло (monitor.js) в углу код: клиент наводит телефон, открывается WhatsApp с готовым
 * текстом, он отправляет его сам — первыми мы никому не пишем. Узнаёт это сообщение код, а не ИИ: бот коротко
 * отвечает и зовёт менеджера, карточка клиента на табло становится оранжевой.
 */

/** Текст под кодом на табло */
export const ARRIVED_TEXT = 'Hello! I am in the JET Mobility office now';

const L = (w) => `(?<!\\p{L})(?:${w})(?!\\p{L})`;
// Офис: и с опечатками («офисе», «оффисе», «ofice», «offise»); номер в отеле и «свой офис» сюда не подходят
const OFFICE_RU = '(?:ваш\\p{L}*\\s+|сам\\p{L}*\\s+)?оф{1,2}ис(?:е|у|а)?';
const OFFICE_EN = '(?:the\\s+|your\\s+|ur\\s+)?(?:jet\\s*mobility(?:[\'’]?s)?\\s+)?(?:of{1,2}i[cs]{1,2}e?|shop|rental\\s+shop)';
const HERE = new RegExp([
  L(`(?:я|мы)\\s+(?:уже\\s+|сейчас\\s+|тут\\s+|здесь\\s+)*(?:на\\s+месте\\s*,?\\s*)?(?:у|в|возле|около|перед)\\s+(?:вас\\s+(?:в|у)\\s+)?${OFFICE_RU}`),
  L(`(?:уже\\s+)?(?:приш[её]л|пришл[аи]|приехал[аи]?|подъехал[аи]?|подош[её]л|подошл[аи]|стою|стоим|жду|жд[её]м)\\s+(?:уже\\s+|вас\\s+)*(?:к|в|у|возле|около|перед)\\s+${OFFICE_RU}`),
  L(`(?:i\\s*a?\\s*['’]?\\s*m|i\\s+am|we\\s*['’]?\\s*re|we\\s+are)\\s+(?:already\\s+|now\\s+|here\\s+|waiting\\s+|standing\\s+)*(?:in|at|outside|near|by|in\\s+front\\s+of)\\s+${OFFICE_EN}`),
  L(`(?:arrived|came|got|here|waiting)\\s+(?:already\\s+|now\\s+)?(?:at|to|in|outside|near)\\s+${OFFICE_EN}`),
  '(?:ถึง|อยู่(?:ที่|หน้า)?)\\s*(?:ออฟฟิศ|ออฟฟิต|สำนักงาน|ร้าน)',
  '(?:到(?:了|达)?|在)\\s*(?:你们|您们|贵)?(?:的)?\\s*(?:办公室|公司|店里|店门口|门店)'
].join('|'), 'iu');
// «Буду в офисе», «завтра», «когда», «через час», «можно ли», «не в офисе», «были вчера» — ещё не пришёл
const NOT_NOW = new RegExp([
  L('не|буд\\p{L}*|завтра|вчера|послезавтра|когда|если|через|можно|могу|можем|сможем|хочу|хотим|был[аи]?|потом|позже|вечером|утром'),
  L('not|will|[\'’]?ll|gonna|going\\s+to|tomorrow|yesterday|when|if|later|can|could|should|tonight|was|were|before|after|until|told|tell'),
  L('in\\s+(?:about\\s+)?(?:\\d+|an?|half)\\s*(?:min\\p{L}*|hour|hours|h|hrs?)'),
  'พรุ่งนี้|เมื่อวาน|ไม่|จะ|明天|昨天|不|如果|什么时候|会'
].join('|'), 'iu');

/** Сообщение говорит, что клиент сейчас в офисе. Длинное письмо — не об этом */
export function saysArrived(text) {
  const s = String(text || '').trim();
  return s.length > 0 && s.length <= 160 && !s.startsWith('🔘') && HERE.test(s) && !NOT_NOW.test(s);
}
