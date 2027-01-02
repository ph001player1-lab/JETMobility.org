/**
 * 💬 Готовые вопросы и сообщения карточки на пульте (решение владельца 01.01.2027). Диспетчер читает по-русски, адресат
 * получает на своём языке: клиент — русский, английский, тайский или китайский, сотрудник — русский, английский или тайский.
 * Текст не правили — уходит готовый перевод отсюда, правили — переводит ИИ (apTasks.js).
 *
 * В тексте: {car} — модель и номер, {day} — «завтра» или «3 января», {date} — всегда дата, {name} — клиент, {to} — другая техника,
 * {from}, {till} — новые даты, {at} — время и место (с запятой впереди) или пусто, {when} — « с 8 января по 15 января» или пусто.
 */

import { dayName } from './daysOff.js';

const DAY_MS = 86400000;
const NEAR = {
  ru: { '-1': 'вчера', 0: 'сегодня', 1: 'завтра' }, en: { '-1': 'yesterday', 0: 'today', 1: 'tomorrow' },
  th: { '-1': 'เมื่อวาน', 0: 'วันนี้', 1: 'พรุ่งนี้' }, zh: { '-1': '昨天', 0: '今天', 1: '明天' }
};
const isoOf = (today, o) => new Date(Date.parse(`${today}T00:00:00Z`) + o * DAY_MS).toISOString().slice(0, 10);
/** Дата словами: «3 января» */
export const dateIn = (today, o, lang) => (o === null || o === undefined ? '' : dayName(isoOf(today, o), lang));
/** День словами: «завтра», дальше — дата */
const ON = { en: 'on ', th: 'วันที่ ' };
export const dayIn = (today, o, lang) => NEAR[lang]?.[o] || (dateIn(today, o, lang) ? `${ON[lang] || ''}${dateIn(today, o, lang)}` : '');
/** «Клиент …123» — только для диспетчера: в тексте человеку остаются последние цифры номера */
const nameIn = (name) => String(name || '').replace(/^Клиент(?: без имени)?\s*/, '');

/* ------------------------------------------------------------ Клиенту */

const CLIENT = {
  will_take: {
    title: 'Заберёте?', ru: 'Здравствуйте! Подтвердите, пожалуйста: вы берёте {car} {day}?', en: 'Hello! Could you please confirm: are you taking the {car} {day}?',
    th: 'สวัสดีค่ะ รบกวนยืนยันนะคะ คุณจะรับ {car} {day} ใช่ไหมคะ', zh: '您好！请确认一下：您{day}要取{car}吗？'
  },
  when_take: {
    title: 'Во сколько и где получит', ru: 'Здравствуйте! Во сколько вам удобно получить {car} {day}? Заберёте в офисе или привезти вам?', en: 'Hello! What time would you like to get the {car} {day}? Will you pick it up at our office or shall we deliver it?',
    th: 'สวัสดีค่ะ คุณสะดวกรับ {car} {day} เวลาไหนคะ มารับที่ออฟฟิศหรือให้เราไปส่งคะ', zh: '您好！{day}您想几点取{car}？到我们办公室取车，还是我们送过去？'
  },
  prepay: {
    title: 'Про предоплату', ru: 'Здравствуйте! Ваша бронь {car} {day} пока без предоплаты. Чтобы закрепить её за вами, внесите, пожалуйста, предоплату сегодня. Вам удобно?', en: 'Hello! Your booking of the {car} {day} has no prepayment yet. To keep it for you, please make the prepayment today. Is that fine with you?',
    th: 'สวัสดีค่ะ {car} {day} ยังไม่มีการชำระมัดจำ เพื่อยืนยันการจองรบกวนชำระมัดจำวันนี้ สะดวกไหมคะ', zh: '您好！您{day}预订的{car}还没有付定金。为了给您保留，请今天支付定金，可以吗？'
  },
  got_it: {
    title: 'Получили технику?', ru: 'Здравствуйте! Вы уже получили {car}? Если планы изменились, напишите, пожалуйста.', en: 'Hello! Did you already get the {car}? If your plans have changed, please let us know.',
    th: 'สวัสดีค่ะ คุณได้รับ {car} แล้วหรือยังคะ หากแผนเปลี่ยนแปลงรบกวนแจ้งเรานะคะ', zh: '您好！您已经取到{car}了吗？如果计划有变，请告诉我们。'
  },
  when_return: {
    title: 'Когда и где вернёт', ru: 'Здравствуйте! Во сколько и где вам удобно вернуть {car} {day}?', en: 'Hello! What time and where would you like to return the {car} {day}?',
    th: 'สวัสดีค่ะ คุณสะดวกคืน {car} {day} เวลาไหนและที่ไหนคะ', zh: '您好！{day}您想几点、在哪里还{car}？'
  },
  how_return: {
    title: 'Привезёт или забрать', ru: 'Здравствуйте! {car}, возврат {day}. Привезёте в офис или забрать у вас? Если забрать, напишите, пожалуйста, время и место.',
    en: 'Hello! The {car} is due back {day}. Will you bring it to the office or should we pick it up? If we pick it up, please write the time and the place.',
    th: 'สวัสดีค่ะ {car} ครบกำหนดคืน {day} คุณจะนำมาคืนที่ออฟฟิศหรือให้เราไปรับคะ ถ้าให้ไปรับ รบกวนแจ้งเวลาและสถานที่ค่ะ',
    zh: '您好！{car}{day}到期归还。您送到办公室，还是我们去取？如果我们去取，请告诉我们时间和地点。'
  },
  extend: {
    title: 'Продлит?', ru: 'Здравствуйте! Аренда {car} до {date}. Вернёте в срок или хотите продлить?', en: 'Hello! Your rental of the {car} is until {date}. Will you return it on time or would you like to extend?',
    th: 'สวัสดีค่ะ การเช่า {car} ถึงวันที่ {date} คุณจะคืนตามกำหนดหรือต้องการเช่าต่อคะ', zh: '您好！您租的{car}到{date}为止。您会按时归还，还是想续租？'
  },
  late: {
    title: 'Когда вернёт', ru: 'Здравствуйте! Аренда {car} закончилась {date}. Во сколько вернёте или продлеваем?', en: 'Hello! Your rental of the {car} ended on {date}. What time will you return it, or shall we extend it?',
    th: 'สวัสดีค่ะ การเช่า {car} สิ้นสุดวันที่ {date} แล้ว คุณจะคืนกี่โมง หรือต้องการเช่าต่อคะ', zh: '您好！您租的{car}已于{date}到期。您几点归还，还是需要续租？'
  },
  sorry: {
    title: 'Извиниться и уточнить', ru: 'Здравствуйте! Извините за ожидание, мы на связи. Уточните, пожалуйста, что вам нужно?', en: 'Hello! Sorry for the wait, we are here. Could you please tell us what you need?',
    th: 'สวัสดีค่ะ ขออภัยที่ให้รอ ตอนนี้เราพร้อมช่วยแล้ว รบกวนแจ้งว่าต้องการอะไรคะ', zh: '您好！抱歉让您久等了，我们在线。请问您需要什么帮助？'
  },
  still: {
    title: 'Аренда ещё нужна?', ru: 'Здравствуйте! Вам ещё нужна аренда {car}{when}?', en: 'Hello! Do you still need the {car}{when}?',
    th: 'สวัสดีค่ะ คุณยังต้องการเช่า {car}{when} อยู่ไหมคะ', zh: '您好！您还需要租{car}{when}吗？'
  },
  still_any: {
    title: 'Аренда ещё нужна?', ru: 'Здравствуйте! Вам ещё нужна аренда{when}?', en: 'Hello! Do you still need a rental{when}?',
    th: 'สวัสดีค่ะ คุณยังต้องการเช่ารถ{when}อยู่ไหมคะ', zh: '您好！您{when}还需要租车吗？'
  },
  still_free: {
    title: 'Свободна, закрепить?', ru: 'Здравствуйте! {car}{when} пока можно забронировать. Закрепить за вами?', en: 'Hello! The {car} is still available{when}. Shall we book it for you?',
    th: 'สวัสดีค่ะ {car} ยังว่าง{when} ให้เราจองไว้ให้ไหมคะ', zh: '您好！{car}{when}目前还可以预订。要为您保留吗？'
  },
  gone_now: {
    title: 'Занята, подобрать другую?', ru: 'Здравствуйте! {car}{when} уже занята. Подобрать вам похожую?', en: 'Hello! The {car} is already booked{when}. Shall we offer you a similar one?',
    th: 'สวัสดีค่ะ {car} ถูกจองแล้ว{when} ให้เราแนะนำรุ่นใกล้เคียงไหมคะ', zh: '您好！{car}{when}已被预订。需要我们为您推荐类似的车吗？'
  },
  back: {
    title: 'Помним о вопросе', ru: 'Здравствуйте! Извините за ожидание, мы помним о вашем вопросе. Он ещё актуален?', en: 'Hello! Sorry for the wait, we remember your question. Is it still relevant?',
    th: 'สวัสดีค่ะ ขออภัยที่ให้รอ เรายังจำคำถามของคุณได้ ยังต้องการคำตอบอยู่ไหมคะ', zh: '您好！抱歉让您久等，我们还记得您的问题。您还需要答复吗？'
  },
  trouble: {
    title: 'Что случилось и где', ru: 'Здравствуйте! Что случилось и где вы сейчас? Пришлите, пожалуйста, фото и точку на карте.', en: 'Hello! What happened and where are you now? Please send a photo and a map pin.',
    th: 'สวัสดีค่ะ เกิดอะไรขึ้นและตอนนี้คุณอยู่ที่ไหนคะ รบกวนส่งรูปและตำแหน่งบนแผนที่ค่ะ', zh: '您好！发生了什么事？您现在在哪里？请发照片和地图位置。'
  },
  other_model: {
    title: 'Согласен на другую модель?', ru: 'Здравствуйте! {car} с {date} будет занята. Можем дать на те же дни {to}. Вам подойдёт?', en: 'Hello! The {car} will not be available from {date}. We can give you the {to} for the same days. Is that fine with you?',
    th: 'สวัสดีค่ะ {car} จะไม่ว่างตั้งแต่วันที่ {date} เราสามารถให้ {to} ในวันเดียวกันได้ สะดวกไหมคะ', zh: '您好！{car}从{date}起没有空。我们可以在相同日期为您提供{to}，可以吗？'
  },
  moved: {
    ru: 'Здравствуйте! По вашей брони с {date} даём {to} вместо {car}. Даты и условия прежние.', en: 'Hello! For your booking from {date} we will give you the {to} instead of the {car}. Dates and terms stay the same.',
    th: 'สวัสดีค่ะ สำหรับการจองตั้งแต่วันที่ {date} เราจะให้ {to} แทน {car} วันที่และเงื่อนไขเหมือนเดิมค่ะ', zh: '您好！您从{date}开始的预订，我们将用{to}代替{car}，日期和条件不变。'
  },
  dropped: {
    ru: 'Здравствуйте! Бронь {car} с {date} была без предоплаты, и эти дни забронировал другой клиент. Подобрать вам замену?', en: 'Hello! Your booking of the {car} from {date} had no prepayment, and another client has booked these days. Shall we find a replacement for you?',
    th: 'สวัสดีค่ะ การจอง {car} ตั้งแต่วันที่ {date} ไม่มีมัดจำ และมีลูกค้าท่านอื่นจองวันเหล่านี้แล้ว ให้เราหาคันอื่นให้ไหมคะ', zh: '您好！您从{date}开始预订的{car}没有付定金，这些日期已被其他客人预订。需要我们为您找替代车辆吗？'
  },
  cancelled: {
    ru: 'Здравствуйте! Бронь {car} с {date} отменена. Если планы изменятся, напишите нам.', en: 'Hello! Your booking of the {car} from {date} is cancelled. If your plans change, just write to us.',
    th: 'สวัสดีค่ะ การจอง {car} ตั้งแต่วันที่ {date} ถูกยกเลิกแล้ว หากแผนเปลี่ยนแปลงติดต่อเราได้เลยค่ะ', zh: '您好！您从{date}开始预订的{car}已取消。如果计划有变，请联系我们。'
  },
  dates: {
    ru: 'Здравствуйте! Даты вашей брони {car} изменили: {from} – {till}. Всё верно?', en: 'Hello! The dates of your {car} booking are now {from} – {till}. Is everything correct?',
    th: 'สวัสดีค่ะ วันที่จอง {car} ของคุณเปลี่ยนเป็น {from} – {till} ถูกต้องไหมคะ', zh: '您好！您预订的{car}日期已改为{from} – {till}，对吗？'
  }
};

/* ------------------------------------------------------------ Сотруднику и группе */

const STAFF = {
  ready: { title: 'Готова?', ru: '{car}: готова к выдаче {day}? Пришлите, пожалуйста, фото.', en: '{car}: is it ready to go {day}? Please send a photo.', th: '{car}: พร้อมส่งมอบ{day}ไหมครับ กรุณาส่งรูป' },
  deliver: { task: true, title: 'Отвезти', ru: 'Отвезите, пожалуйста, {car} клиенту {day}{at}. Ответьте «ок», если берёте.', en: 'Please deliver {car} to the client {day}{at}. Reply OK if you take it.', th: 'กรุณาไปส่ง {car} ให้ลูกค้า{day}{at} ถ้ารับงานตอบ OK ครับ' },
  collect: { task: true, title: 'Забрать', ru: 'Заберите, пожалуйста, {car} у клиента {day}{at}. Ответьте «ок», если берёте.', en: 'Please pick up {car} from the client {day}{at}. Reply OK if you take it.', th: 'กรุณาไปรับ {car} จากลูกค้า{day}{at} ถ้ารับงานตอบ OK ครับ' },
  swap: { task: true, title: 'Поменять', ru: 'Поменяйте, пожалуйста, {car} у клиента {day}{at}. Ответьте «ок», если берёте.', en: 'Please go to the client and change {car} {day}{at}. Reply OK if you take it.', th: 'กรุณาไปเปลี่ยน {car} ให้ลูกค้า{day}{at} ถ้ารับงานตอบ OK ครับ' },
  who_booked: { title: 'Нужна ли бронь', ru: '{car}: у двух клиентов одни и те же дни. Бронь {name} с {date} ещё нужна?', en: '{car}: two clients have the same days. Is the booking of {name} from {date} still needed?', th: '{car}: มีลูกค้าสองคนจองวันเดียวกัน การจองของ {name} ตั้งแต่วันที่ {date} ยังต้องการอยู่ไหมครับ' },
  said_when: { title: 'Что сказал клиент', ru: '{car}, {name}: договорились с клиентом о времени и месте {day}?', en: '{car}, {name}: did you agree on the time and place with the client {day}?', th: '{car}, {name}: ตกลงเวลาและสถานที่กับลูกค้า{day}แล้วหรือยังครับ' },
  returned: { title: 'Вернули?', ru: '{car}: клиент вернул технику? Если да, пришлите фото и пробег.', en: '{car}: did the client return it? If yes, please send photos and mileage.', th: '{car}: ลูกค้าคืนรถแล้วหรือยังครับ ถ้าคืนแล้วกรุณาส่งรูปและเลขไมล์' },
  issued: { title: 'Выдали?', ru: '{car}: технику выдали клиенту {name}?', en: '{car}: was it given to the client {name}?', th: '{car}: ส่งมอบให้ลูกค้า {name} แล้วหรือยังครับ' },
  where: { title: 'Где стоит', ru: '{car}: где сейчас стоит?', en: '{car}: where is it parked now?', th: '{car}: ตอนนี้จอดอยู่ที่ไหนครับ' },
  topbox: { title: 'Есть ли кофр', ru: '{car}: есть ли кофр на эту модель?', en: '{car}: do we have a top box for this model?', th: '{car}: มีกล่องท้ายสำหรับรุ่นนี้ไหมครับ' },
  repair: { title: 'Когда будет готова', ru: '{car}: что с ремонтом и когда будет готова?', en: '{car}: how is the repair going and when will it be ready?', th: '{car}: ซ่อมถึงไหนแล้ว และจะเสร็จเมื่อไหร่ครับ' },
  service: { task: true, title: 'Сделать ТО', ru: '{car}: пора на ТО. Когда сможете сделать?', en: '{car}: it is time for service. When can you do it?', th: '{car}: ถึงเวลาเข้าเซอร์วิสแล้ว ทำได้เมื่อไหร่ครับ' },
  tax_paid: { title: 'Оплачен ли налог', ru: '{car}: налог и ОСАГО до {date}. Уже оплатили? Пришлите фото книжки.', en: '{car}: road tax and compulsory insurance are until {date}. Already paid? Please send a photo of the book.', th: '{car}: ภาษีและ พ.ร.บ. ถึงวันที่ {date} ต่อแล้วหรือยังครับ กรุณาส่งรูปเล่มทะเบียน' },
  tax_do: { task: true, title: 'Продлить налог', ru: '{car}: продлите, пожалуйста, налог и ОСАГО, срок до {date}. Ответьте «ок», если берёте.', en: '{car}: please renew the road tax and compulsory insurance, they are until {date}. Reply OK if you take it.', th: '{car}: กรุณาต่อภาษีและ พ.ร.บ. หมดอายุวันที่ {date} ถ้ารับงานตอบ OK ครับ' },
  here: { title: 'Кто подойдёт', ru: 'Клиент {name} ждёт в офисе. Кто подойдёт?', en: 'Client {name} is waiting in the office. Who can come?', th: 'ลูกค้า {name} รออยู่ที่ออฟฟิศ ใครไปได้บ้างครับ' },
  answer_client: { title: 'Ответить клиенту', ru: 'Клиент {name} ждёт ответа. Ответьте ему, пожалуйста, сейчас и напишите мне, что решили.', en: 'Client {name} is waiting for an answer. Please reply now and tell me what you agreed.', th: 'ลูกค้า {name} รอคำตอบอยู่ กรุณาตอบตอนนี้ และบอกผมว่าตกลงกันอย่างไรครับ' },
  help: { title: 'Сможет ли выехать', ru: 'У клиента {name} авария или поломка. {car} Сможете выехать?', en: 'Client {name} has an accident or a breakdown. {car} Can you go there?', th: 'ลูกค้า {name} เกิดอุบัติเหตุหรือรถเสีย {car} ไปได้ไหมครับ' },
  free_now: { title: 'Где и свободен ли', ru: 'Где вы сейчас и свободны ли в ближайший час?', en: 'Where are you now, and are you free within the next hour?', th: 'ตอนนี้อยู่ที่ไหน และว่างภายในหนึ่งชั่วโมงนี้ไหมครับ' },
  cash: { task: true, title: 'Забрать оплату', ru: 'Заберите, пожалуйста, оплату у клиента, {car}. Напишите, сколько получили.', en: 'Please collect the payment from the client, {car}. Write how much you received.', th: 'กรุณารับเงินจากลูกค้า {car} แล้วแจ้งจำนวนเงินที่ได้รับครับ' },
  money: { title: 'За что и на какую машину', ru: 'За что этот расход и на какую технику? {name}', en: 'What is this expense for, and for which vehicle? {name}', th: 'ค่าใช้จ่ายนี้สำหรับอะไร และรถคันไหนครับ {name}' }
};

const fill = (text, vars) => String(text || '').replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k] ?? '') : m)).replace(/ {2,}/g, ' ').replace(/ +([.,?!:])/g, '$1').replace(/,:/g, ':').trim();
const WHEN = { ru: (a, b) => ` с ${a} по ${b}`, en: (a, b) => ` from ${a} to ${b}`, th: (a, b) => ` ตั้งแต่ ${a} ถึง ${b} `, zh: (a, b) => `（${a}至${b}）` };
/** Переменные на языке: o — номер дня, span — первый и последний день аренды */
const varsIn = (v, lang, today) => ({
  car: v.car || '', name: nameIn(v.name), to: v.to || '', at: v.at || '', when: v.span ? WHEN[lang](dateIn(today, v.span[0], lang), dateIn(today, v.span[1], lang)) : '',
  ...(v.o === undefined ? {} : { day: dayIn(today, v.o, lang), date: dateIn(today, v.o, lang) })
});

/** Вопрос или сообщение клиенту: { title, out } и он же по-русски, по-английски, по-тайски: портал показывает на своём языке */
export function forClient(key, vars, lang, today) {
  const t = CLIENT[key];
  const l = t[lang] ? lang : 'en';
  const one = (x) => fill(t[x], varsIn(vars, x, today));
  return { key, title: t.title || '', task: false, ru: one('ru'), en: one('en'), th: one('th'), out: one(l) };
}
/** Вопрос или задание сотруднику. lang 'group' — тайский и английский сразу, как пишут в группе */
export function forStaff(key, vars, lang, today) {
  const t = STAFF[key];
  const one = (l) => fill(t[l], varsIn(vars, l, today));
  const l = t[lang] ? lang : 'en';
  return { key, title: t.title, task: Boolean(t.task), ru: one('ru'), en: one('en'), th: one('th'), out: lang === 'group' ? `${one('th')}\n\n${one('en')}` : one(l) };
}
const esc = (s) => s.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SHAPES = Object.entries(STAFF).map(([key, t]) => [key, new RegExp(`^${t.ru.split(/\{\w+\}/).map(esc).join('[^]*?')}$`, 'u')]);
/** Какой это готовый вопрос — по его русскому тексту; свои слова — пусто */
export const staffKey = (ru) => SHAPES.find(([, re]) => re.test(String(ru || '').trim()))?.[0] || '';
/** Новые даты в тексте: {from} и {till} — на языке получателя */
export const withDates = (text, { from, to }, lang) => String(text).replaceAll('{from}', dayName(from, lang)).replaceAll('{till}', dayName(to, lang));
/** Готовый ли это текст: диспетчер видит его на языке портала */
export const sameText = (t, text) => Boolean(text) && [t.ru, t.en, t.th].includes(text);
