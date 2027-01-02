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
  way_intl: { ru: '🌍 Международный перевод (Wise, Revolut, банк)', en: '🌍 International transfer (Wise, Revolut, bank)', th: '🌍 โอนจากต่างประเทศ (Wise, Revolut)', zh: '🌍 国际汇款（Wise、Revolut、银行）' },
  pay_shop: {
    ru: 'К оплате: {sum}\nПолучатель: {name}\nОтсканируйте QR-код ниже в приложении тайского банка и введите сумму {sum}.',
    en: 'To pay: {sum}\nRecipient: {name}\nPlease scan the QR code below in a Thai banking app and enter the amount {sum}.',
    th: 'ยอดชำระ: {sum}\nชื่อบัญชี: {name}\nสแกน QR ด้านล่างด้วยแอปธนาคารไทย แล้วใส่ยอด {sum}',
    zh: '应付：{sum}\n收款人：{name}\n请用泰国银行 App 扫描下方二维码，并输入金额 {sum}。'
  },
  pay_shop_in: {
    ru: 'К оплате: {sum}\nПолучатель: {name}\nОтсканируйте QR-код ниже в приложении тайского банка, сумма {sum} уже внутри.',
    en: 'To pay: {sum}\nRecipient: {name}\nPlease scan the QR code below in a Thai banking app, the amount {sum} is already inside.',
    th: 'ยอดชำระ: {sum}\nชื่อบัญชี: {name}\nสแกน QR ด้านล่างด้วยแอปธนาคารไทย ยอด {sum} ใส่ไว้ให้แล้ว',
    zh: '应付：{sum}\n收款人：{name}\n请用泰国银行 App 扫描下方二维码，金额 {sum} 已填好。'
  },
  pay_shop_qr: {
    ru: 'QR для приложения тайского банка. Введите сумму {sum}',
    en: 'QR for a Thai banking app. Please enter the amount {sum}',
    th: 'QR สำหรับแอปธนาคารไทย กรุณาใส่ยอด {sum}',
    zh: '泰国银行 App 扫码，请输入金额 {sum}'
  },
  pay_intl: {
    ru: 'К оплате: {sum}. Укажите, пожалуйста, эту сумму в батах как сумму к получению.\nБанк: {bank}\nСчёт: {account}\nПолучатель: {name}\nSWIFT: {swift}\nАдрес банка: {address}',
    en: 'To pay: {sum}. Please set this amount in Thai baht as the amount to be received.\nBank: {bank}\nAccount: {account}\nRecipient: {name}\nSWIFT: {swift}\nBank address: {address}',
    th: 'ยอดชำระ: {sum} กรุณาระบุเป็นยอดเงินบาทที่ผู้รับจะได้รับ\nธนาคาร: {bank}\nเลขบัญชี: {account}\nชื่อบัญชี: {name}\nSWIFT: {swift}\nที่อยู่ธนาคาร: {address}',
    zh: '应付：{sum}。请将此泰铢金额设为收款人到账金额。\n银行：{bank}\n账号：{account}\n收款人：{name}\nSWIFT：{swift}\n银行地址：{address}'
  },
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
  pick_dates: {
    ru: 'Здравствуйте! Дата начала аренды {model} уже прошла. С какого и по какое число она вам нужна? Проверю и сразу оформлю.',
    en: 'Hello! The start date of your {model} rental has passed. From what date and until what date do you need it? I will check and book it right away.',
    th: 'สวัสดีค่ะ วันเริ่มเช่า {model} ผ่านไปแล้ว ต้องการเช่าตั้งแต่วันที่เท่าไรถึงวันที่เท่าไรคะ จะเช็กและจองให้ทันทีค่ะ',
    zh: '您好！{model} 的起租日期已过。您需要从哪天租到哪天？我核对后马上为您预订。'
  },
  one_swap: {
    ru: 'Мы пересмотрели ваш вариант: за одну аренду меняем технику не больше одного раза, а там было две замены. Извините, что не сказали об этом сразу.',
    en: 'We have reviewed your plan: we swap the vehicle no more than once per rental, and it had two swaps. Sorry we did not say so at once.',
    th: 'เราตรวจสอบแผนของคุณอีกครั้งค่ะ ในการเช่าหนึ่งครั้งเราเปลี่ยนรถให้ได้ไม่เกิน 1 ครั้ง แต่แผนนี้ต้องเปลี่ยน 2 ครั้ง ขออภัยที่ไม่ได้แจ้งตั้งแต่แรกค่ะ',
    zh: '我们重新核对了您的方案：一次租期内最多换一次车，而该方案需要换两次。抱歉没有一开始就说明。'
  },
  pick_closed: {
    ru: 'Здравствуйте! Сегодня офис закрыт, откроемся {open} в 10:00. Оформить {model} с {open}{to}? Если нужны другие даты, напишите их.',
    en: 'Hello! Our office is closed today and opens on {open} at 10:00. Shall I book {model} from {open}{to}? If you need other dates, just write them.',
    th: 'สวัสดีค่ะ วันนี้ออฟฟิศปิด จะเปิดวันที่ {open} เวลา 10:00 น. ให้จอง {model} ตั้งแต่วันที่ {open}{to} เลยไหมคะ หากต้องการวันอื่น แจ้งได้เลยค่ะ',
    zh: '您好！今天办公室休息，{open} 10:00 开门。需要为您预订 {model}，从 {open}{to}吗？如需其他日期，请告诉我。'
  },
  pick_closed_to: { ru: ' по {day}', en: ' to {day}', th: ' ถึงวันที่ {day}', zh: '到 {day}' },
  pay_sbp_wait: {
    ru: 'Номер телефона для перевода по СБП уточняю и пришлю сюда. Можно не ждать и перевести по номеру карты выше.',
    en: 'I am checking the phone number for the SBP transfer and will send it here. You can also pay by the card number above without waiting.',
    th: 'กำลังตรวจสอบเบอร์โทรสำหรับโอน SBP แล้วจะส่งให้ที่นี่ค่ะ หรือโอนตามหมายเลขบัตรด้านบนได้เลย',
    zh: '我正在核实用于 SBP 转账的手机号，稍后发到这里。您也可以直接按上面的卡号转账，无需等待。'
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
  },

  /* Договор и документы (apContract.js). {list} — что прислать: item_* через «и» */
  item_passport: { ru: 'главной страницы паспорта', en: 'the main page of your passport', th: 'หน้าหลักของพาสปอร์ต', zh: '护照首页' },
  item_licence: { ru: 'водительских прав с двух сторон', en: 'both sides of your driving licence', th: 'ใบขับขี่ทั้งสองด้าน', zh: '驾照正反面' },
  item_categories: { ru: 'стороны прав, где видны категории', en: 'the side of the licence that shows the categories', th: 'ด้านของใบขับขี่ที่เห็นประเภทรถ', zh: '驾照上显示准驾车型的一面' },
  and: { ru: ' и ', en: ' and ', th: ' และ ', zh: '和' },
  doc_ask: {
    ru: 'Ваш договор {no}. Проверьте, пожалуйста, даты и сумму. И пришлите сюда фото {list}: впишем данные, и при выдаче останется только расписаться.',
    en: 'Your rental contract {no}. Please check the dates and the amount. And send here a photo of {list}: we will fill in the details, and at the handover you only sign.',
    th: 'สัญญาเช่าของคุณ {no} รบกวนตรวจสอบวันที่และยอดเงินนะคะ และส่งรูป{list}มาที่นี่ เราจะกรอกข้อมูลให้ ตอนรับรถเหลือแค่เซ็นชื่อค่ะ',
    zh: '这是您的租车合同 {no}。请核对日期和金额，并把{list}的照片发到这里：我们会填好信息，取车时只需签字。'
  },
  doc_only: {
    ru: 'Ваш договор {no}. Проверьте, пожалуйста, даты и сумму. Документы у нас уже есть, при выдаче останется только расписаться.',
    en: 'Your rental contract {no}. Please check the dates and the amount. We already have your documents, so at the handover you only sign.',
    th: 'สัญญาเช่าของคุณ {no} รบกวนตรวจสอบวันที่และยอดเงินนะคะ เรามีเอกสารของคุณแล้ว ตอนรับรถเหลือแค่เซ็นชื่อค่ะ',
    zh: '这是您的租车合同 {no}。请核对日期和金额。您的证件我们已有，取车时只需签字。'
  },
  doc_later: {
    ru: 'Договор пришлю сюда же. А пока пришлите, пожалуйста, фото {list}: впишем данные, и при выдаче останется только расписаться.',
    en: 'I will send the contract here. Meanwhile, please send a photo of {list}: we will fill in the details, and at the handover you only sign.',
    th: 'จะส่งสัญญามาที่นี่นะคะ ระหว่างนี้รบกวนส่งรูป{list} เราจะกรอกข้อมูลให้ ตอนรับรถเหลือแค่เซ็นชื่อค่ะ',
    zh: '合同稍后发到这里。请先发{list}的照片：我们会填好信息，取车时只需签字。'
  },
  doc_new: {
    ru: 'Обновили договор {no}: в брони поменялись данные. Проверьте, пожалуйста.',
    en: 'We have updated your contract {no}: the booking details have changed. Please check it.',
    th: 'อัปเดตสัญญา {no} แล้วค่ะ เพราะรายละเอียดการจองเปลี่ยน รบกวนตรวจสอบนะคะ',
    zh: '合同 {no} 已更新：预订信息有变动，请核对。'
  },
  doc_done: {
    ru: 'Документы в порядке ✅ Вписали их в договор {no}. При выдаче останется только расписаться.',
    en: 'Your documents are fine ✅ We have added them to the contract {no}. At the handover you only sign.',
    th: 'เอกสารเรียบร้อยค่ะ ✅ กรอกลงในสัญญา {no} แล้ว ตอนรับรถเหลือแค่เซ็นชื่อค่ะ',
    zh: '证件没有问题 ✅ 已填入合同 {no}。取车时只需签字。'
  },
  doc_saved: {
    ru: 'Документы получили, спасибо! Впишем их в договор.', en: 'We have received your documents, thank you! We will add them to the contract.',
    th: 'ได้รับเอกสารแล้วค่ะ ขอบคุณค่ะ จะกรอกลงในสัญญาให้นะคะ', zh: '证件已收到，谢谢！我们会填入合同。'
  },
  doc_check: {
    ru: 'Документы получили, спасибо! Проверим и напишем, если понадобится что-то ещё.', en: 'We have received your documents, thank you! We will check them and write if anything else is needed.',
    th: 'ได้รับเอกสารแล้วค่ะ ขอบคุณค่ะ จะตรวจสอบและแจ้งหากต้องการอะไรเพิ่ม', zh: '证件已收到，谢谢！我们核对后，如需补充会联系您。'
  },
  doc_more: {
    ru: 'Спасибо, получили! Осталось фото {list}.', en: 'Thank you, received! Now we only need a photo of {list}.', th: 'ได้รับแล้วค่ะ ขอบคุณค่ะ เหลือรูป{list}', zh: '已收到，谢谢！还需要{list}的照片。'
  },
  doc_retake: {
    ru: 'На фото не всё видно. Пришлите, пожалуйста, ещё раз фото {list}: целиком и без бликов.', en: 'Not everything is visible in the photo. Please send another photo of {list}: the whole document, without glare.',
    th: 'รูปยังเห็นไม่ครบค่ะ รบกวนส่งรูป{list}อีกครั้ง ให้เห็นทั้งใบและไม่มีแสงสะท้อน', zh: '照片上有些内容看不清。请重新拍{list}：完整、无反光。'
  },
  why_licence_old: { ru: 'Права действуют до {date}, а аренда до {to}.', en: 'The driving licence is valid until {date}, and the rental is until {to}.', th: 'ใบขับขี่หมดอายุ {date} แต่เช่าถึง {to}', zh: '驾照有效期到 {date}，而租期到 {to}。' },
  why_passport_old: { ru: 'Паспорт действует до {date}, а аренда до {to}.', en: 'The passport is valid until {date}, and the rental is until {to}.', th: 'พาสปอร์ตหมดอายุ {date} แต่เช่าถึง {to}', zh: '护照有效期到 {date}，而租期到 {to}。' },
  why_no_a: { ru: 'В правах нет категории A, а для {model} она нужна.', en: 'The licence has no category A, and it is required for the {model}.', th: 'ใบขับขี่ไม่มีประเภท A ซึ่งจำเป็นสำหรับ {model}', zh: '驾照没有 A 类准驾资格，而 {model} 需要。' },
  why_no_b: { ru: 'В правах нет категории B, а для {model} она нужна.', en: 'The licence has no category B, and it is required for the {model}.', th: 'ใบขับขี่ไม่มีประเภท B ซึ่งจำเป็นสำหรับ {model}', zh: '驾照没有 B 类准驾资格，而 {model} 需要。' },
  doc_bad: {
    ru: '{why} Есть ли у вас другой документ? Пришлите, пожалуйста, его фото. Если другого нет, напишите: подскажем, что можно сделать.',
    en: '{why} Do you have another document? Please send a photo of it. If you do not, write to me and we will suggest what can be done.',
    th: '{why} มีเอกสารอื่นไหมคะ รบกวนส่งรูปมา ถ้าไม่มี แจ้งได้เลย เราจะแนะนำทางเลือกให้ค่ะ', zh: '{why} 您有其他证件吗？请发照片。如果没有，请告诉我，我们会建议解决办法。'
  },
  /* ------------------------------------------------------------ Наличные: сверка с клиентом (apClientCash.js) */
  cash_ask: {
    ru: 'Сверяем оплату за {model}. У нас записано, что вы отдали наличными {sum}{dep}. Всё верно? Если сумма другая, напишите, пожалуйста, какая.',
    en: 'We are checking the payment for the {model}. Our records say you paid {sum} in cash{dep}. Is that right? If the amount was different, please tell us.',
    th: 'ขอตรวจสอบการชำระเงินของ {model} นะคะ ในระบบบันทึกว่าคุณจ่ายเงินสด {sum}{dep} ถูกต้องไหมคะ ถ้ายอดไม่ตรง รบกวนแจ้งยอดที่จ่ายจริงค่ะ',
    zh: '我们在核对 {model} 的付款。记录显示您支付了现金 {sum}{dep}，对吗？如果金额不同，请告诉我们实际金额。'
  },
  cash_ask_any: {
    ru: 'Сверяем оплату аренды. У нас записано, что вы отдали наличными {sum}{dep}. Всё верно? Если сумма другая, напишите, пожалуйста, какая.',
    en: 'We are checking your rental payment. Our records say you paid {sum} in cash{dep}. Is that right? If the amount was different, please tell us.',
    th: 'ขอตรวจสอบการชำระค่าเช่านะคะ ในระบบบันทึกว่าคุณจ่ายเงินสด {sum}{dep} ถูกต้องไหมคะ ถ้ายอดไม่ตรง รบกวนแจ้งยอดที่จ่ายจริงค่ะ',
    zh: '我们在核对您的租金付款。记录显示您支付了现金 {sum}{dep}，对吗？如果金额不同，请告诉我们实际金额。'
  },
  cash_dep: { ru: ' вместе с залогом', en: ', including the deposit', th: ' รวมเงินมัดจำ', zh: '（含押金）' },
  cash_dep_only: { ru: ' (это залог)', en: ' (the deposit)', th: ' (เงินมัดจำ)', zh: '（押金）' },
  cash_ok: { ru: 'Спасибо, всё сошлось.', en: 'Thank you, everything matches.', th: 'ขอบคุณค่ะ ยอดตรงกันแล้ว', zh: '谢谢，金额一致。' },
  cash_how: {
    ru: 'Подскажите, пожалуйста, сколько наличных вы отдали и в какой валюте?', en: 'Could you please tell us how much cash you paid and in which currency?',
    th: 'รบกวนแจ้งว่าจ่ายเงินสดไปเท่าไหร่ และเป็นสกุลเงินอะไรคะ?', zh: '请问您支付了多少现金，是什么货币？'
  },
  cash_noted: { ru: 'Спасибо, что написали. Проверим у себя.', en: 'Thank you for telling us. We will check our records.', th: 'ขอบคุณที่แจ้งนะคะ เราจะตรวจสอบค่ะ', zh: '谢谢告知，我们会核对记录。' },
  doc_remind: {
    ru: 'Завтра выдача: {model}. Чтобы всё прошло быстро, пришлите сюда, пожалуйста, фото {list}.', en: 'Your {model} is tomorrow. To make the handover quick, please send here a photo of {list}.',
    th: 'พรุ่งนี้รับรถ {model} นะคะ เพื่อให้รวดเร็ว รบกวนส่งรูป{list}มาที่นี่ค่ะ', zh: '明天取车：{model}。为了更快办理，请把{list}的照片发到这里。'
  },
  /* ------------------------------------------------------------ Возврат: привезёт сам или забираем (apReturns.js) */
  ret_office: {
    ru: 'Спасибо, записали: {what} вы привезёте в офис {date}. Ждём до {hour}.', en: 'Thank you, noted: you will bring the {what} to our office on {date}. We expect you by {hour}.',
    th: 'ขอบคุณค่ะ รับทราบว่าคุณจะนำ {what} มาคืนที่ออฟฟิศวันที่ {date} ภายในเวลา {hour} น. ค่ะ', zh: '谢谢，已记录：您将于 {date} {hour} 前把 {what} 送到我们办公室。'
  },
  ret_pickup: {
    ru: 'Записали: {date} в {time} заберём {what}. Место: {place}. Стоимость {fee} ฿. Если что-то не так, напишите, пожалуйста.', en: 'Noted: on {date} at {time} we will pick up the {what}. Place: {place}. The price is {fee} THB. If anything is wrong, please write to us.',
    th: 'รับทราบค่ะ วันที่ {date} เวลา {time} น. เราจะไปรับ {what} ที่ {place} ค่าบริการ {fee} บาท หากมีอะไรไม่ถูกต้อง รบกวนแจ้งเราค่ะ', zh: '已记录：{date} {time} 我们来取 {what}。地点：{place}。费用 {fee} 泰铢。如有不对，请告诉我们。'
  },
  ret_far: {
    ru: 'Забираем технику только на Пхукете, с других островов и из других городов не забираем. {what} нужно вернуть {date}: в наш офис до {hour} или по адресу на Пхукете. Как вам удобнее?',
    en: 'We collect vehicles in Phuket only, not from other islands or cities. Please return the {what} on {date}: to our office by {hour} or at an address in Phuket. Which is easier for you?',
    th: 'เรารับรถคืนเฉพาะในภูเก็ตเท่านั้นค่ะ ไม่มีบริการไปรับที่เกาะหรือจังหวัดอื่น รบกวนคืน {what} วันที่ {date} ที่ออฟฟิศภายใน {hour} น. หรือแจ้งที่อยู่ในภูเก็ตค่ะ สะดวกแบบไหนคะ',
    zh: '我们只在普吉岛取车，不去其他岛屿或城市取车。{what} 请于 {date} 归还：{hour} 前送到我们门店，或告诉我们普吉岛内的地址。您觉得哪种方便？'
  },
  ret_where: {
    ru: 'Хорошо, заберём {what}. Напишите, пожалуйста, во сколько и откуда. С 11:00 до 18:00 это {fee} ฿.', en: 'Sure, we will pick up the {what}. Please write what time and where. Between 11:00 and 18:00 it is {fee} THB.',
    th: 'ได้ค่ะ เราจะไปรับ {what} รบกวนแจ้งเวลาและสถานที่ค่ะ ระหว่าง 11:00–18:00 น. ค่าบริการ {fee} บาท', zh: '好的，我们来取 {what}。请告诉我们时间和地点。11:00 至 18:00 费用为 {fee} 泰铢。'
  },
  ret_place: {
    ru: 'Хорошо, в {time}. Напишите, пожалуйста, адрес или пришлите геоточку.', en: 'Sure, at {time}. Please write the address or send your location.',
    th: 'ได้ค่ะ เวลา {time} น. รบกวนแจ้งที่อยู่หรือส่งโลเคชั่นค่ะ', zh: '好的，{time}。请告诉我们地址或发送定位。'
  },
  ret_time: {
    ru: 'Заберём здесь: {place}. Во сколько вам удобно?', en: 'We will pick it up here: {place}. What time suits you?',
    th: 'เราจะไปรับที่ {place} สะดวกเวลาไหนคะ?', zh: '我们到这里取车：{place}。您几点方便？'
  },
  ret_which: {
    ru: 'Уточните, пожалуйста: вы привезёте {what} в офис или забрать у вас?', en: 'Could you please clarify: will you bring the {what} to the office, or should we pick it up?',
    th: 'รบกวนยืนยันค่ะ คุณจะนำ {what} มาคืนที่ออฟฟิศ หรือให้เราไปรับคะ?', zh: '请确认一下：您把 {what} 送到办公室，还是我们去取？'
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
