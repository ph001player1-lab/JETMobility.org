/**
 * 💬 Что автопилот пишет клиенту: скидка и оплата — на четырёх языках бота (i18n.js — остальные слова бота).
 * Коротко и по-человечески; суммы, даты и модель подставляет код.
 */
import { normalizeLanguage } from './i18n.js';

const TEXTS = {
  /* ------------------------------------------------------------ Скидка */
  disc_ask: {
    ru: 'Готов обсудить. Какую скидку вы хотите?',
    en: 'Happy to discuss it. What discount would you like?',
    th: 'คุยเรื่องราคาได้ค่ะ อยากได้ส่วนลดเท่าไหร่คะ?',
    zh: '可以商量。您希望多少折扣？'
  },
  disc_first: {
    ru: 'Скидку обсудим. Скажите, пожалуйста, какая модель и на какие даты нужна, и я всё посчитаю.',
    en: 'We can discuss a discount. Which model do you need and for which dates? Then I can calculate it.',
    th: 'คุยเรื่องส่วนลดได้ค่ะ ขอทราบรุ่นและวันที่ต้องการก่อนนะคะ แล้วจะคำนวณให้',
    zh: '折扣可以商量。请先告诉我您要哪款车、哪几天，我来计算。'
  },
  disc_promise: {
    ru: 'Спрошу у руководства про {sum} за {model}. Если согласуют, забронируете сегодня и внесёте предоплату?',
    en: 'I will ask the management about {sum} for the {model}. If they agree, will you book today and make the prepayment?',
    th: 'จะถามผู้บริหารเรื่องราคา {sum} สำหรับ {model} ให้นะคะ ถ้าอนุมัติ จะจองวันนี้และชำระมัดจำเลยไหมคะ?',
    zh: '我去问一下管理层，{model} 能不能给到 {sum}。如果同意，您今天就预订并付预付款吗？'
  },
  disc_promise_free: {
    ru: 'Спрошу у руководства про {sum} за {model}. Если согласуют, забронируете сегодня?',
    en: 'I will ask the management about {sum} for the {model}. If they agree, will you book today?',
    th: 'จะถามผู้บริหารเรื่องราคา {sum} สำหรับ {model} ให้นะคะ ถ้าอนุมัติ จะจองวันนี้เลยไหมคะ?',
    zh: '我去问一下管理层，{model} 能不能给到 {sum}。如果同意，您今天就预订吗？'
  },
  disc_promise_best: {
    ru: 'Спрошу у руководства, какую скидку могут дать на {model}. Если цена подойдёт, забронируете сегодня?',
    en: 'I will ask the management what discount they can give on the {model}. If the price suits you, will you book today?',
    th: 'จะถามผู้บริหารว่าลดราคา {model} ได้เท่าไหร่นะคะ ถ้าราคาโอเค จะจองวันนี้เลยไหมคะ?',
    zh: '我去问一下管理层，{model} 能给多少折扣。如果价格合适，您今天就预订吗？'
  },
  disc_wait: {
    ru: 'Спасибо! Уточняю у руководства и сразу напишу сюда.',
    en: 'Thank you! I am checking with the management and will write to you here right away.',
    th: 'ขอบคุณค่ะ! กำลังสอบถามผู้บริหาร แล้วจะแจ้งที่นี่ทันทีนะคะ',
    zh: '谢谢！我正在向管理层确认，有结果马上在这里告诉您。'
  },
  disc_slow: {
    ru: 'Ещё жду ответ руководства. Как только узнаю, сразу напишу.',
    en: 'I am still waiting for the management. I will write as soon as I know.',
    th: 'ยังรอคำตอบจากผู้บริหารอยู่ค่ะ ทราบเมื่อไหร่จะแจ้งทันที',
    zh: '还在等管理层答复，一有消息马上告诉您。'
  },
  disc_full: {
    ru: 'Хорошие новости: согласовали! {model} на ваши даты – {sum} вместо {list}.',
    en: 'Good news: it is approved! The {model} for your dates is {sum} instead of {list}.',
    th: 'ข่าวดีค่ะ อนุมัติแล้ว! {model} ในวันที่ของคุณ ราคา {sum} จากเดิม {list}',
    zh: '好消息，已经同意了！{model} 在您的日期是 {sum}，原价 {list}。'
  },
  disc_part: {
    ru: 'Поговорил с руководством. На {model} согласовали {sum} вместо {list}, это скидка {pct} %.',
    en: 'I talked to the management. For the {model} they agreed to {sum} instead of {list}, that is {pct}% off.',
    th: 'คุยกับผู้บริหารแล้วค่ะ {model} ให้ได้ที่ {sum} จากเดิม {list} คือลด {pct}%',
    zh: '我和管理层谈过了，{model} 可以给到 {sum}，原价 {list}，相当于优惠 {pct}%。'
  },
  disc_no: {
    ru: 'К сожалению, на {model} в эти даты скидку не согласовали, цена остаётся {list}. Могу показать похожую модель дешевле. Показать?',
    en: 'Unfortunately, no discount was approved for the {model} on these dates, the price stays {list}. I can show you a similar model that costs less. Shall I?',
    th: 'เสียดายค่ะ {model} ในช่วงนี้ไม่ได้รับอนุมัติส่วนลด ราคายังเป็น {list} มีรุ่นใกล้เคียงที่ถูกกว่า ให้แสดงไหมคะ?',
    zh: '很抱歉，{model} 在这些日期没有批准折扣，价格还是 {list}。我可以给您看类似但更便宜的车型，要看吗？'
  },
  disc_no_again: {
    ru: 'По {model} на эти даты цена окончательная: {list}. Подобрать похожую модель дешевле?',
    en: 'The price of the {model} for these dates is final: {list}. Shall I find a similar model that costs less?',
    th: 'ราคา {model} ในช่วงนี้คือ {list} ลดไม่ได้แล้วค่ะ ให้หารุ่นใกล้เคียงที่ถูกกว่าไหมคะ?',
    zh: '{model} 在这些日期的价格已确定：{list}。要我找类似但更便宜的车型吗？'
  },
  disc_later: {
    ru: 'Понимаю. Что мешает забронировать сегодня: даты, модель или цена?',
    en: 'I understand. What holds you back from booking today: the dates, the model or the price?',
    th: 'เข้าใจค่ะ ติดเรื่องอะไรที่ยังจองวันนี้ไม่ได้คะ วันที่ รุ่น หรือราคา?',
    zh: '明白。今天还不能预订，是因为日期、车型还是价格呢？'
  },

  /* ------------------------------------------------------------ Оплата */
  pay_check: {
    ru: 'Проверяю технику и готовлю бронь. Напишу сюда через несколько минут.',
    en: 'I am checking the vehicle and preparing your booking. I will write here in a few minutes.',
    th: 'กำลังเช็กรถและเตรียมการจองให้ค่ะ อีกสักครู่จะแจ้งที่นี่นะคะ',
    zh: '我正在核对车辆并准备预订，几分钟后在这里告诉您。'
  },
  pay_check_night: {
    ru: 'Спасибо! Сейчас ночь, поэтому проверю технику и пришлю всё для брони сюда утром.',
    en: 'Thank you! It is night here now, so I will check the vehicle and send everything for the booking here in the morning.',
    th: 'ขอบคุณค่ะ ตอนนี้ดึกแล้ว พรุ่งนี้เช้าจะเช็กรถและส่งรายละเอียดการจองให้ทางนี้นะคะ',
    zh: '谢谢！现在是夜间，我明天早上确认车辆，并把预订信息发到这里。'
  },
  pay_plan: {
    ru: '{model}, {period}\nАренда: {rent}{delivery}\nПредоплата сейчас: {prepay}\nОстаток {rest} и залог {deposit} – при получении.',
    en: '{model}, {period}\nRental: {rent}{delivery}\nPrepayment now: {prepay}\nThe remaining {rest} and the {deposit} deposit are paid when you receive it.',
    th: '{model}, {period}\nค่าเช่า: {rent}{delivery}\nมัดจำตอนนี้: {prepay}\nส่วนที่เหลือ {rest} และเงินประกัน {deposit} ชำระตอนรับรถ',
    zh: '{model}，{period}\n租金：{rent}{delivery}\n现在预付：{prepay}\n剩余 {rest} 和押金 {deposit} 在取车时支付。'
  },
  pay_plan_nodep: {
    ru: '{model}, {period}\nАренда: {rent}{delivery}\nПредоплата сейчас: {prepay}\nОстаток {rest} – при получении.',
    en: '{model}, {period}\nRental: {rent}{delivery}\nPrepayment now: {prepay}\nThe remaining {rest} is paid when you receive it.',
    th: '{model}, {period}\nค่าเช่า: {rent}{delivery}\nมัดจำตอนนี้: {prepay}\nส่วนที่เหลือ {rest} ชำระตอนรับรถ',
    zh: '{model}，{period}\n租金：{rent}{delivery}\n现在预付：{prepay}\n剩余 {rest} 在取车时支付。'
  },
  pay_delivery: { ru: '\nДоставка: {sum}', en: '\nDelivery: {sum}', th: '\nค่าส่ง: {sum}', zh: '\n送车费：{sum}' },
  pay_way: {
    ru: 'Как вам удобнее оплатить?',
    en: 'How would you like to pay?',
    th: 'สะดวกชำระทางไหนคะ?',
    zh: '您想用哪种方式付款？'
  },
  way_thb: { ru: '🇹🇭 Перевод в батах', en: '🇹🇭 Transfer in Thai baht', th: '🇹🇭 โอนเงินบาท', zh: '🇹🇭 泰铢转账' },
  way_rub: { ru: '🇷🇺 Рубли на карту', en: '🇷🇺 Roubles to a card', th: '🇷🇺 รูเบิล', zh: '🇷🇺 卢布转账' },
  way_usdt: { ru: '💲 USDT', en: '💲 USDT', th: '💲 USDT', zh: '💲 USDT' },
  pay_thb: {
    ru: 'К оплате: {sum}\nБанк: {bank}\nСчёт: {account}\nПолучатель: {name}',
    en: 'To pay: {sum}\nBank: {bank}\nAccount: {account}\nRecipient: {name}',
    th: 'ยอดชำระ: {sum}\nธนาคาร: {bank}\nเลขบัญชี: {account}\nชื่อบัญชี: {name}',
    zh: '应付：{sum}\n银行：{bank}\n账号：{account}\n收款人：{name}'
  },
  pay_qr: {
    ru: 'QR для приложения тайского банка, сумма {sum} уже внутри',
    en: 'QR for a Thai banking app, the amount {sum} is already inside',
    th: 'QR พร้อมเพย์ ยอด {sum}',
    zh: '泰国银行 App 扫码付款，金额 {sum} 已填好'
  },
  pay_rub: {
    ru: 'К оплате: {sum}\nБанк: {bank}\n{to}\nПолучатель: {name}',
    en: 'To pay: {sum}\nBank: {bank}\n{to}\nRecipient: {name}',
    th: 'ยอดชำระ: {sum}\nธนาคาร: {bank}\n{to}\nผู้รับ: {name}',
    zh: '应付：{sum}\n银行：{bank}\n{to}\n收款人：{name}'
  },
  to_card: { ru: 'Карта: {n}', en: 'Card: {n}', th: 'บัตร: {n}', zh: '卡号：{n}' },
  to_phone: { ru: 'По номеру телефона: {n}', en: 'By phone number: {n}', th: 'เบอร์โทร: {n}', zh: '手机号：{n}' },
  pay_usdt: {
    ru: 'К оплате: {sum}\nСеть: {network}\nАдрес: {address}\nПожалуйста, проверьте сеть перед отправкой.',
    en: 'To pay: {sum}\nNetwork: {network}\nAddress: {address}\nPlease check the network before sending.',
    th: 'ยอดชำระ: {sum}\nเครือข่าย: {network}\nที่อยู่: {address}\nกรุณาตรวจสอบเครือข่ายก่อนโอน',
    zh: '应付：{sum}\n网络：{network}\n地址：{address}\n转账前请核对网络。'
  },
  pay_after: {
    ru: 'После оплаты пришлите, пожалуйста, сюда чек. {model} держу за вами до {until}.',
    en: 'After the payment, please send the receipt here. I am holding the {model} for you until {until}.',
    th: 'โอนแล้วรบกวนส่งสลิปมาที่นี่นะคะ จะเก็บ {model} ไว้ให้ถึง {until}',
    zh: '付款后请把凭证发到这里。{model} 为您保留到 {until}。'
  },
  until_today: { ru: '{time} сегодня', en: '{time} today', th: '{time} วันนี้', zh: '今天 {time}' },
  until_tomorrow: { ru: '{time} завтра', en: '{time} tomorrow', th: '{time} พรุ่งนี้', zh: '明天 {time}' },
  pay_send_receipt: {
    ru: 'Спасибо! Пришлите, пожалуйста, фото или скриншот чека, и я сразу закреплю за вами бронь.',
    en: 'Thank you! Please send a photo or a screenshot of the receipt and I will confirm your booking right away.',
    th: 'ขอบคุณค่ะ! รบกวนส่งรูปหรือภาพหน้าจอสลิป แล้วจะยืนยันการจองให้ทันที',
    zh: '谢谢！请发一张付款凭证的照片或截图，我马上为您确认预订。'
  },
  pay_reading: {
    ru: 'Чек получил, проверяю. Отвечу здесь через несколько минут.',
    en: 'I have got the receipt and am checking it. I will answer here in a few minutes.',
    th: 'ได้รับสลิปแล้ว กำลังตรวจสอบ อีกสักครู่จะแจ้งนะคะ',
    zh: '凭证已收到，正在核对，几分钟后回复您。'
  },
  pay_unclear: {
    ru: 'Не получается прочитать чек. Пришлите, пожалуйста, скриншот целиком, чтобы были видны сумма, дата и номер операции.',
    en: 'I cannot read the receipt. Please send the full screenshot, with the amount, the date and the transaction number visible.',
    th: 'อ่านสลิปไม่ชัดค่ะ รบกวนส่งภาพเต็มที่เห็นยอดเงิน วันที่ และเลขอ้างอิงนะคะ',
    zh: '凭证看不清。请发完整截图，能看到金额、日期和交易号。'
  },
  pay_done: {
    ru: 'Спасибо, всё получили! ✅\n{model} за вами с {from} по {to}. Бронь {id}.\n{how}',
    en: 'Thank you, we have received everything! ✅\nThe {model} is yours from {from} to {to}. Booking {id}.\n{how}',
    th: 'ขอบคุณค่ะ ได้รับเรียบร้อยแล้ว! ✅\n{model} เป็นของคุณตั้งแต่ {from} ถึง {to} เลขจอง {id}\n{how}',
    zh: '谢谢，已收到！✅\n{model} 从 {from} 到 {to} 归您使用。预订号 {id}。\n{how}'
  },
  pay_booked: {
    ru: 'Готово, бронь стоит! ✅\n{model} за вами с {from} по {to}. Бронь {id}. Предоплата не нужна, оплата при получении.\n{how}',
    en: 'Done, you are booked! ✅\nThe {model} is yours from {from} to {to}. Booking {id}. No prepayment is needed, you pay when you receive it.\n{how}',
    th: 'จองเรียบร้อยแล้วค่ะ! ✅\n{model} ตั้งแต่ {from} ถึง {to} เลขจอง {id} ไม่ต้องมัดจำ ชำระตอนรับรถ\n{how}',
    zh: '已预订成功！✅\n{model} 从 {from} 到 {to} 归您使用。预订号 {id}。无需预付，取车时付款。\n{how}'
  },
  how_delivery: { ru: 'Привезём: {when}. ', en: 'We will deliver it: {when}. ', th: 'จัดส่ง: {when} ', zh: '送车：{when}。' },
  how_pickup: { ru: 'Ждём вас в офисе: {when}. ', en: 'We are waiting for you at the office: {when}. ', th: 'รับรถที่ออฟฟิศ: {when} ', zh: '办公室取车：{when}。' },
  pay_collect: {
    ru: 'При получении: {sum}. Возьмите, пожалуйста, паспорт и водительские права.',
    en: 'To pay when you receive it: {sum}. Please bring your passport and driving licence.',
    th: 'ชำระตอนรับรถ: {sum} กรุณาเตรียมพาสปอร์ตและใบขับขี่',
    zh: '取车时支付：{sum}。请带上护照和驾照。'
  },
  pay_collect_dep: {
    ru: 'При получении: {sum} и залог {deposit}. Возьмите, пожалуйста, паспорт и водительские права.',
    en: 'On receipt: {sum} and the deposit {deposit}. Please bring your passport and driving licence.',
    th: 'ชำระตอนรับรถ {sum} และมัดจำ {deposit} กรุณานำพาสปอร์ตและใบขับขี่มาด้วยนะคะ',
    zh: '取车时支付：{sum}，押金 {deposit}。请带上护照和驾照。'
  },
  pay_gone: {
    ru: 'Пока мы оформляли, {model} на эти даты забронировали. Показать похожие модели, которые свободны?',
    en: 'While we were arranging it, {model} was booked for these dates. Shall I show you similar models that are available?',
    th: 'ระหว่างที่เราดำเนินการ {model} ถูกจองไปแล้วในวันดังกล่าว ให้แนะนำรุ่นใกล้เคียงที่ว่างไหมคะ?',
    zh: '办理期间，{model} 在这些日期已被预订。要我给您看看其他有空的类似车型吗？'
  },
  pay_human: {
    ru: 'Дальше бронь оформит менеджер. Он ответит вам здесь.',
    en: 'A manager will complete the booking. You will get the answer here.',
    th: 'ผู้จัดการจะดำเนินการจองต่อ และจะตอบกลับทางนี้ค่ะ',
    zh: '接下来由经理为您完成预订，会在这里回复您。'
  },
  pay_taken: {
    ru: 'Последний свободный {model} на эти даты сейчас оформляет другой клиент. Если он не оплатит до вечера, сразу напишу вам. Показать похожие модели, которые точно свободны?',
    en: 'Another client is booking the last {model} for these dates right now. If they do not pay by the evening, I will write to you at once. Shall I show similar models that are definitely free?',
    th: '{model} คันสุดท้ายในช่วงนี้กำลังมีลูกค้าอีกท่านจองอยู่ค่ะ ถ้าไม่ชำระภายในเย็นนี้จะแจ้งทันที ให้แสดงรุ่นใกล้เคียงที่ว่างแน่นอนไหมคะ?',
    zh: '这些日期的最后一辆 {model} 正由另一位客户预订。如果他今晚前没有付款，我会马上通知您。要看看肯定有车的类似车型吗？'
  },
  pay_free_again: {
    ru: 'Хорошие новости: {model} на ваши даты снова свободен. Оформляем?',
    en: 'Good news: the {model} is free for your dates again. Shall we book it?',
    th: 'ข่าวดีค่ะ {model} ในวันที่ของคุณว่างแล้ว จองเลยไหมคะ?',
    zh: '好消息：{model} 在您的日期又有车了。要预订吗？'
  },
  pay_remind: {
    ru: 'Напомню: {model} держу за вами до {until}. Если оплатили, пришлите, пожалуйста, чек. Если появились вопросы, спрашивайте.',
    en: 'A quick reminder: I am holding the {model} for you until {until}. If you have paid, please send the receipt. If you have questions, just ask.',
    th: 'แจ้งเตือนค่ะ เก็บ {model} ไว้ให้ถึง {until} ถ้าโอนแล้วรบกวนส่งสลิป มีคำถามถามได้เลยนะคะ',
    zh: '提醒一下：{model} 为您保留到 {until}。如果已付款，请发凭证；有问题随时问我。'
  },
  pay_expired: {
    ru: 'Чека пока нет, поэтому {model} снова в общем списке. Если аренда ещё нужна, напишите, и я проверю, свободна ли техника.',
    en: 'I have not received the receipt, so the {model} is back on the general list. If you still need it, write to me and I will check whether it is free.',
    th: 'ยังไม่ได้รับสลิป จึงปล่อย {model} กลับไปในรายการนะคะ ถ้ายังต้องการ แจ้งได้เลย จะเช็กให้ว่ายังว่างไหม',
    zh: '还没有收到凭证，{model} 已重新开放预订。如果您还需要，请告诉我，我再查是否有车。'
  },
  pay_not_yet: {
    ru: 'Здравствуйте! Перевод {sum} пока не дошёл. Проверьте, пожалуйста, статус операции и пришлите скриншот. Бронь держу за вами.',
    en: 'Hello! The transfer of {sum} has not arrived yet. Please check its status and send a screenshot. I am keeping your booking.',
    th: 'สวัสดีค่ะ ยอดโอน {sum} ยังไม่เข้านะคะ รบกวนเช็กสถานะรายการและส่งภาพหน้าจอมา ยังเก็บการจองไว้ให้ค่ะ',
    zh: '您好！{sum} 的转账还没有到账。请查看交易状态并发截图。您的预订仍为您保留。'
  }
};

export const AP_TEXT_KEYS = Object.keys(TEXTS);
export const apTextLangs = (key) => Object.keys(TEXTS[key] || {});

/** Слова автопилота на языке клиента */
export function at(lang, key, params = {}) {
  const entry = TEXTS[key];
  if (!entry) return key;
  const template = entry[normalizeLanguage(lang)] ?? entry.en;
  return template.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match));
}
