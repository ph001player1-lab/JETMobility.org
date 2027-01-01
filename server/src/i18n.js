/**
 * ============================================================================
 * Тексты для клиентов на 4 языках: английский, русский, тайский, китайский
 * ============================================================================
 * t(lang, key, params) — подставляет {параметры}. Сотрудники всегда видят
 * заявки по-русски; язык клиента в карточке заявки помечен.
 * ============================================================================
 */

export const LANGUAGES = {
  en: { title: '🇬🇧 English', short: 'EN' },
  ru: { title: '🇷🇺 Русский', short: 'RU' },
  th: { title: '🇹🇭 ไทย', short: 'TH' },
  zh: { title: '🇨🇳 中文', short: 'ZH' }
};

export const DEFAULT_LANGUAGE = 'en';

/** Вопрос о языке сразу на всех языках — до выбора мы не знаем, на каком писать */
export const LANGUAGE_PROMPT = '🌐 Please choose your language\nВыберите язык\nกรุณาเลือกภาษา\n请选择语言';
export const LANGUAGE_LIST_BUTTON = 'Language / Язык';

const TEXTS = {
  // Описания команд в меню Telegram
  cmd_start: { en: 'New rental request', ru: 'Новая заявка на аренду', th: 'คำขอเช่าใหม่', zh: '新的租车申请' },
  cmd_lang: { en: 'Change language', ru: 'Сменить язык', th: 'เปลี่ยนภาษา', zh: '更换语言' },
  /* Ночью (19:00–10:00 по Бангкоку) бот консультирует как обычно; когда нужен менеджер или
   * отправлена заявка — вместо «скоро свяжемся» говорим, что свяжемся в рабочее время */
  hours_line: {
    en: 'We work daily from 10:00 to 19:00 Thailand time — a manager will contact you as soon as the working day begins.',
    ru: 'Мы работаем ежедневно с 10:00 до 19:00 по времени Таиланда — менеджер свяжется с вами, как только начнётся рабочий день.',
    th: 'เราเปิดทำการทุกวัน เวลา 10:00–19:00 น. ตามเวลาประเทศไทย เจ้าหน้าที่จะติดต่อกลับทันทีที่เริ่มเวลาทำการค่ะ',
    zh: '我们每天营业，时间为泰国时间 10:00 至 19:00。工作时间一开始，客服就会联系您。'
  },
  // Начало всех ночных текстов: в закрытый день вместо него — day_off_part (client.js offText)
  hours_part: {
    en: 'We work daily from 10:00 to 19:00 Thailand time',
    ru: 'Мы работаем ежедневно с 10:00 до 19:00 по времени Таиланда',
    th: 'เราเปิดทำการทุกวัน เวลา 10:00–19:00 น. ตามเวลาประเทศไทย',
    zh: '我们每天营业，时间为泰国时间 10:00 至 19:00'
  },
  day_off_part: {
    en: 'Today, {date},{more} our office is closed, we open again on {open} at 10:00',
    ru: 'Сегодня, {date},{more} наш офис не работает, откроемся {open} в 10:00',
    th: 'วันนี้ {date}{more} สำนักงานของเราปิดทำการ เปิดอีกครั้งวันที่ {open} เวลา 10:00 น.',
    zh: '今天（{date}）{more}我们的办公室休息，{open} 10:00 恢复营业'
  },
  // Закрыто два дня подряд — называем оба; дольше — последний день
  day_off_next: {
    en: ' and tomorrow, {date},',
    ru: ' и завтра, {date},',
    th: ' และพรุ่งนี้ {date}',
    zh: '和明天（{date}）'
  },
  day_off_till: {
    en: ' and through {date},',
    ru: ' и до {date} включительно',
    th: ' จนถึงวันที่ {date}',
    zh: '至{date}'
  },
  day_off_hello: {
    en: 'ℹ️ Today, {date},{more} our office is closed, we open again on {open} at 10:00. I\'m here: I\'ll help you choose a vehicle and take your request, and a manager will reply as soon as the working day begins.',
    ru: 'ℹ️ Сегодня, {date},{more} наш офис не работает, откроемся {open} в 10:00. Я на связи: помогу выбрать технику и приму заявку, а менеджер ответит, как только начнётся рабочий день.',
    th: 'ℹ️ วันนี้ {date}{more} สำนักงานของเราปิดทำการ เปิดอีกครั้งวันที่ {open} เวลา 10:00 น. แต่ฉันยังช่วยเลือกรถและรับคำขอได้ค่ะ เจ้าหน้าที่จะตอบกลับทันทีที่เริ่มเวลาทำการ',
    zh: 'ℹ️ 今天（{date}）{more}我们的办公室休息，{open} 10:00 恢复营业。我在线：可以帮您选车并接收申请，工作时间一开始，客服就会回复您。'
  },
  day_off_start: {
    en: 'ℹ️ On {date} our office is closed: a manager will confirm separately whether we can hand over the vehicle that day.',
    ru: 'ℹ️ {date} наш офис не работает: сможем ли выдать технику в этот день, менеджер подтвердит отдельно.',
    th: 'ℹ️ วันที่ {date} สำนักงานของเราปิดทำการ เจ้าหน้าที่จะยืนยันอีกครั้งว่าส่งมอบรถในวันนั้นได้หรือไม่',
    zh: 'ℹ️ {date}我们的办公室休息：当天能否交车，由客服另行确认。'
  },
  at_office_off: {
    en: 'Hello! 👋 Today, {date},{more} our office is closed, we open again on {open} at 10:00. I\'ve already told a manager that you are here — they will answer you in this chat.',
    ru: 'Здравствуйте! 👋 Сегодня, {date},{more} наш офис не работает, откроемся {open} в 10:00. Я уже сообщил менеджеру, что вы здесь, — он ответит вам в этом чате.',
    th: 'สวัสดีค่ะ! 👋 วันนี้ {date}{more} สำนักงานของเราปิดทำการ เปิดอีกครั้งวันที่ {open} เวลา 10:00 น. ฉันแจ้งเจ้าหน้าที่แล้วว่าคุณมาถึง เจ้าหน้าที่จะตอบคุณในแชทนี้ค่ะ',
    zh: '您好！👋 今天（{date}）{more}我们的办公室休息，{open} 10:00 恢复营业。我已告诉客服您到了，客服会在这个对话里回复您。'
  },
  request_next_night: {
    en: 'We work daily from 10:00 to 19:00 Thailand time — a manager will contact you to confirm the booking as soon as the working day begins. New request: {restart}',
    ru: 'Мы работаем ежедневно с 10:00 до 19:00 по времени Таиланда — менеджер свяжется с вами и подтвердит бронь, как только начнётся рабочий день. Новая заявка: {restart}',
    th: 'เราเปิดทำการทุกวัน เวลา 10:00–19:00 น. ตามเวลาประเทศไทย เจ้าหน้าที่จะติดต่อกลับเพื่อยืนยันการจองทันทีที่เริ่มเวลาทำการค่ะ คำขอใหม่: {restart}',
    zh: '我们每天营业，时间为泰国时间 10:00 至 19:00。工作时间一开始，客服就会联系您确认预订。新申请：{restart}'
  },
  manager_soon_night: {
    en: 'Got it! We work daily from 10:00 to 19:00 Thailand time — a manager will contact you as soon as the working day begins 🤝',
    ru: 'Хорошо! Мы работаем ежедневно с 10:00 до 19:00 по времени Таиланда — менеджер свяжется с вами, как только начнётся рабочий день 🤝',
    th: 'รับทราบค่ะ! เราเปิดทำการทุกวัน เวลา 10:00–19:00 น. ตามเวลาประเทศไทย เจ้าหน้าที่จะติดต่อกลับทันทีที่เริ่มเวลาทำการค่ะ 🤝',
    zh: '好的！我们每天营业，时间为泰国时间 10:00 至 19:00。工作时间一开始，客服就会联系您 🤝'
  },
  status_new_night: {
    en: '📋 Your request #{id} ({what}) is waiting for a manager. We work daily from 10:00 to 19:00 Thailand time — we will contact you as soon as the working day begins.',
    ru: '📋 Ваша заявка #{id} ({what}) ждёт менеджера. Мы работаем ежедневно с 10:00 до 19:00 по времени Таиланда — свяжемся с вами, как только начнётся рабочий день.',
    th: '📋 คำขอ #{id} ของคุณ ({what}) กำลังรอเจ้าหน้าที่ เราเปิดทำการทุกวัน เวลา 10:00–19:00 น. ตามเวลาประเทศไทย จะติดต่อกลับทันทีที่เริ่มเวลาทำการค่ะ',
    zh: '📋 您的申请 #{id}（{what}）正在等待客服处理。我们每天营业，时间为泰国时间 10:00 至 19:00，工作时间一开始就会联系您。'
  },
  status_manager_night: {
    en: '📋 You asked a manager to contact you — we remember. We work daily from 10:00 to 19:00 Thailand time — a manager will contact you as soon as the working day begins.',
    ru: '📋 Вы просили связаться с менеджером — мы помним. Мы работаем ежедневно с 10:00 до 19:00 по времени Таиланда — менеджер свяжется с вами, как только начнётся рабочий день.',
    th: '📋 คุณขอให้เจ้าหน้าที่ติดต่อกลับ — เราจำได้ค่ะ เราเปิดทำการทุกวัน เวลา 10:00–19:00 น. ตามเวลาประเทศไทย เจ้าหน้าที่จะติดต่อกลับทันทีที่เริ่มเวลาทำการค่ะ',
    zh: '📋 您已请求客服联系您——我们记着呢。我们每天营业，时间为泰国时间 10:00 至 19:00，工作时间一开始客服就会联系您。'
  },
  greeting: {
    // Бот честно говорит, что он виртуальный помощник
    en: 'Hello! 👋 I\'m the JET Mobility virtual assistant — I\'ll help you find a vehicle to rent.\n\nWhat would you like to rent?',
    ru: 'Здравствуйте! 👋 Я виртуальный помощник JET Mobility — помогу подобрать технику в аренду.\n\nЧто хотите арендовать?',
    th: 'สวัสดีค่ะ! 👋 ฉันคือผู้ช่วยเสมือนของ JET Mobility ช่วยคุณเลือกรถเช่าได้ค่ะ\n\nต้องการเช่าอะไรคะ?',
    zh: '您好！👋 我是 JET Mobility 的虚拟助手，帮您挑选租赁车辆。\n\n您想租什么？'
  },
  // После выбора языка: кто ещё не выбрал модель — на сайт (фото и свободные даты)
  site_hint: {
    en: '🖼 Don\'t know which model you want yet and would like to choose by photos? Visit our website https://jetmobility.org/ — photos and availability are there.',
    ru: '🖼 Ещё не знаете, какую модель хотите, и хотите выбрать по фотографиям? Заходите на наш сайт https://jetmobility.org/ — там и фото, и свободные даты.',
    th: '🖼 ยังไม่แน่ใจว่าจะเลือกรุ่นไหนและอยากดูรูปก่อน? เข้าชมเว็บไซต์ของเรา https://jetmobility.org/ — มีทั้งรูปและวันว่างค่ะ',
    zh: '🖼 还没想好要哪款车，想看照片再选？欢迎访问我们的网站 https://jetmobility.org/ ——照片和可租日期都在那里。'
  },
  // Клиент пришёл с сайта с выбранной моделью
  from_site: {
    en: '🖼 You chose on our website: {model}. Let\'s check the dates.',
    ru: '🖼 Вы выбрали на сайте: {model}. Проверим даты.',
    th: '🖼 คุณเลือกจากเว็บไซต์: {model} มาเช็กวันกันค่ะ',
    zh: '🖼 您在网站上选择了：{model}。我们来查一下日期。'
  },
  wanted_full: {
    en: '⭐ {model} — your choice from the website — is free for these dates!',
    ru: '⭐ {model} — ваш выбор с сайта — свободна на эти даты!',
    th: '⭐ {model} ที่คุณเลือกจากเว็บไซต์ ว่างในวันดังกล่าวค่ะ!',
    zh: '⭐ 您在网站上选的 {model} 这些日期可以租！'
  },
  wanted_partial: {
    en: '🔄 {model} is free on {free} ({n} of {days} days). For the remaining days we can give you a slightly different vehicle — we\'ll deliver it and swap. Send a request and the manager will arrange everything.',
    ru: '🔄 {model} свободна {free} ({n} из {days} дн.). На остальные дни можем дать немного другой вариант — привезём и заменим. Отправьте заявку, и менеджер всё устроит.',
    th: '🔄 {model} ว่าง {free} ({n} จาก {days} วัน) วันที่เหลือเราให้รุ่นใกล้เคียงได้ — นำไปส่งและสลับให้ ส่งคำขอได้เลย เจ้าหน้าที่จะจัดการให้ค่ะ',
    zh: '🔄 {model} 在 {free} 可租（{days} 天中的 {n} 天）。其余日期我们可以提供相近的车型——送车上门并更换。提交申请，客服会安排好一切。'
  },
  wanted_busy: {
    en: '😔 {model} is taken for these dates. Similar vehicles that are free:',
    ru: '😔 {model} на эти даты занята. Похожие свободные варианты:',
    th: '😔 {model} ไม่ว่างในวันดังกล่าว รุ่นใกล้เคียงที่ว่าง:',
    zh: '😔 {model} 这些日期已被租出。以下是相近的可租车型：'
  },
  // Модель, о которой клиент спросил в переписке (не с сайта), свободна на весь срок
  wanted_free: {
    en: '⭐ {model} is free for these dates!',
    ru: '⭐ {model} свободна на эти даты!',
    th: '⭐ {model} ว่างในวันดังกล่าวค่ะ!',
    zh: '⭐ {model} 这些日期可以租！'
  },
  wanted_choice: { en: '✅ {model} + swap', ru: '✅ {model} + замена', th: '✅ {model} + สลับรถ', zh: '✅ {model} + 换车' },
  wanted_choice_note: {
    en: 'free {free}, other days — similar',
    ru: 'свободна {free}, остальные дни — похожая',
    th: 'ว่าง {free} วันอื่น — รุ่นใกล้เคียง',
    zh: '{free} 可租，其余日期——相近车型'
  },
  // Комбо (решение владельца 22.12): нужная модель на часть срока, на остальные дни — замена, привозим сами
  combo_offer: {
    en: '🔀 {model} is free on {n} of your {days} days. I can offer a combo:',
    ru: '🔀 {model} можно взять на {n} из ваших {days} дн. Могу предложить комбо:',
    th: '🔀 {model} ว่าง {n} จาก {days} วันที่คุณต้องการ ขอเสนอแบบคอมโบค่ะ:',
    zh: '🔀 {model} 在您的 {days} 天中有 {n} 天可租。可以为您安排组合方案：'
  },
  combo_changed: {
    en: 'I have just checked again: the vehicles for your dates have changed, so the previous combo is no longer available. Here is what I can offer now.',
    ru: 'Проверил ещё раз: свободная техника на ваши даты изменилась, прежнее комбо уже не собрать. Вот что могу предложить сейчас.',
    th: 'เช็กอีกครั้งแล้ว รถที่ว่างในวันที่ของคุณเปลี่ยนไป คอมโบเดิมจัดให้ไม่ได้แล้วค่ะ ตอนนี้ขอเสนอแบบนี้แทนค่ะ',
    zh: '我刚刚重新核对：您日期内的可用车辆有变化，之前的组合已无法安排。现在可以为您提供以下方案。'
  },
  combo_same: {
    en: '🔀 {model} is free on all your {days} days, but on different vehicles. I can offer a combo:',
    ru: '🔀 {model} есть на все ваши {days} дн., но на разных машинах. Могу предложить комбо:',
    th: '🔀 {model} ว่างครบ {days} วัน แต่เป็นคนละคัน ขอเสนอแบบคอมโบค่ะ:',
    zh: '🔀 {model} 您的 {days} 天都可租，但需要换成同款另一辆车。可以为您安排组合方案：'
  },
  combo_days: { en: '{days} days', ru: '{days} дн.', th: '{days} วัน', zh: '{days}天' },
  combo_total: { en: 'Total: {total} for {days} days', ru: 'Итого: {total} за {days} дн.', th: 'รวม: {total} สำหรับ {days} วัน', zh: '合计：{days} 天 {total}' },
  combo_price_later: { en: 'The manager will confirm the exact total.', ru: 'Точную сумму подтвердит менеджер.', th: 'เจ้าหน้าที่จะยืนยันยอดรวมที่แน่นอนให้ค่ะ', zh: '准确金额由客服确认。' },
  combo_deposit: { en: 'Deposit: {deposit}', ru: 'Залог: {deposit}', th: 'มัดจำ: {deposit}', zh: '押金：{deposit}' },
  combo_swap_note: {
    en: 'You don\'t need to go anywhere: we deliver the swap vehicle and pick up the other one ourselves, free of charge.',
    ru: 'Ехать никуда не нужно: замену мы сами привезём и заберём — бесплатно.',
    th: 'ไม่ต้องเดินทางไปไหนค่ะ เรานำรถคันใหม่ไปส่งและรับคันเดิมกลับให้เอง ฟรีค่ะ',
    zh: '您无需跑一趟：我们会免费把替换车辆送到并取回原车。'
  },
  combo_choose: { en: 'Does it suit you?', ru: 'Подходит?', th: 'สะดวกไหมคะ?', zh: '这样可以吗？' },
  combo_yes: { en: '🔀 The combo suits me', ru: '🔀 Комбо подходит', th: '🔀 เอาแบบคอมโบ', zh: '🔀 组合方案可以' },
  combo_other: { en: '🚗 Another model for all days', ru: '🚗 Другая модель на все дни', th: '🚗 รุ่นอื่นตลอดทุกวัน', zh: '🚗 换一款车型全程使用' },
  combo_dates: { en: '📅 Other dates', ru: '📅 Другие даты', th: '📅 วันอื่น', zh: '📅 换日期' },
  combo_choice: { en: '🔀 Combo: {model} + swap', ru: '🔀 Комбо: {model} + замена', th: '🔀 คอมโบ: {model} + สลับรถ', zh: '🔀 组合：{model} + 换车' },
  combo_card: { en: '🔀 Combo:', ru: '🔀 Комбо:', th: '🔀 คอมโบ:', zh: '🔀 组合方案：' },
  type_scooter: { en: '🛵 Scooter', ru: '🛵 Скутер', th: '🛵 สกู๊ตเตอร์', zh: '🛵 踏板车' },
  type_motorcycle: { en: '🏍 Motorcycle', ru: '🏍 Мотоцикл', th: '🏍 มอเตอร์ไซค์', zh: '🏍 摩托车' },
  type_car: { en: '🚗 Car', ru: '🚗 Автомобиль', th: '🚗 รถยนต์', zh: '🚗 汽车' },
  ask_dates: {
    en: '📅 Which dates? Write for example: {example} (day.month)',
    ru: '📅 На какие даты? Напишите, например: {example}',
    th: '📅 ต้องการเช่าวันที่เท่าไหร่คะ? พิมพ์ เช่น {example} (วัน.เดือน)',
    zh: '📅 租用日期是？请这样输入：{example}（日.月）'
  },
  date_format: {
    en: 'Sorry, I couldn\'t read the dates 🙏 Please write two dates, e.g. {example}',
    ru: 'Не понял даты 🙏 Напишите две даты, например: {example}',
    th: 'ขออภัย อ่านวันที่ไม่ออก 🙏 กรุณาพิมพ์สองวันที่ เช่น {example}',
    zh: '抱歉，没看懂日期 🙏 请输入两个日期，例如：{example}'
  },
  date_invalid: {
    en: 'That date doesn\'t exist 🙂 Please check it.',
    ru: 'Такой даты нет в календаре 🙂 Проверьте, пожалуйста.',
    th: 'ไม่มีวันที่นี้ในปฏิทิน 🙂 กรุณาตรวจสอบอีกครั้ง',
    zh: '日历中没有这个日期 🙂 请检查一下。'
  },
  date_past: {
    en: 'That date has already passed. Please choose dates from today onwards.',
    ru: 'Эта дата уже прошла. Напишите даты, начиная с сегодняшнего дня.',
    th: 'วันที่นี้ผ่านไปแล้ว กรุณาเลือกวันที่ตั้งแต่วันนี้เป็นต้นไป',
    zh: '这个日期已经过去了，请选择今天或之后的日期。'
  },
  date_order: {
    en: 'The return date must be after the start date.',
    ru: 'Дата возврата должна быть позже даты начала аренды.',
    th: 'วันคืนรถต้องอยู่หลังวันเริ่มเช่า',
    zh: '还车日期必须晚于开始日期。'
  },
  date_too_long: {
    en: 'That\'s more than a year — please choose a shorter period.',
    ru: 'Срок больше года — напишите, пожалуйста, даты покороче.',
    th: 'ระยะเวลาเกินหนึ่งปี กรุณาเลือกช่วงที่สั้นลง',
    zh: '超过一年了，请选择更短的租期。'
  },
  available: {
    en: '✅ Available for {period} ({days} days):',
    ru: '✅ Свободно на {period} ({days} дн.):',
    th: '✅ ว่างช่วง {period} ({days} วัน):',
    zh: '✅ {period}（{days}天）可租车辆：'
  },
  choose_model: { en: 'Choose a model 👇', ru: 'Выберите модель 👇', th: 'เลือกรุ่นได้เลยค่ะ 👇', zh: '请选择车型 👇' },
  model_list_button: { en: 'Choose model', ru: 'Выбрать модель', th: 'เลือกรุ่น', zh: '选择车型' },
  help_choose: { en: '🤷 Help me choose', ru: '🤷 Помогите выбрать', th: '🤷 ช่วยแนะนำ', zh: '🤷 帮我挑选' },
  price_total: {
    en: '{perDay}/day, ≈ {total}',
    ru: '{perDay}/день, ≈ {total}',
    th: '{perDay}/วัน, ≈ {total}',
    zh: '{perDay}/天，约 {total}'
  },
  price_from: { en: 'from {perDay}/day', ru: 'от {perDay}/день', th: 'เริ่มต้น {perDay}/วัน', zh: '{perDay}/天起' },
  price_unknown: {
    en: 'price on request',
    ru: 'цену уточнит менеджер',
    th: 'สอบถามราคากับเจ้าหน้าที่',
    zh: '价格请咨询客服'
  },
  none_available: {
    en: '😔 Nothing of this type is available for {period}. A manager will suggest options.',
    ru: '😔 На {period} свободной техники этого типа не нашлось. Менеджер предложит варианты.',
    th: '😔 ช่วง {period} ไม่มีรถประเภทนี้ว่าง เจ้าหน้าที่จะแนะนำตัวเลือกอื่นให้ค่ะ',
    zh: '😔 {period} 期间该类车辆已租满，客服会为您推荐其他选择。'
  },
  ask_phone: {
    en: '📱 Please share your phone number (WhatsApp preferred): tap the button below or type it.',
    ru: '📱 Оставьте номер телефона (лучше WhatsApp): нажмите кнопку ниже или напишите номер.',
    th: '📱 กรุณาแจ้งเบอร์โทร (WhatsApp จะดีที่สุด): กดปุ่มด้านล่างหรือพิมพ์เบอร์',
    zh: '📱 请留下您的电话（最好是 WhatsApp）：点击下方按钮或直接输入号码。'
  },
  phone_button: { en: '📱 Share my number', ru: '📱 Отправить мой номер', th: '📱 ส่งเบอร์ของฉัน', zh: '📱 发送我的号码' },
  // Telegram без ника (@…): менеджеру не написать клиенту напрямую — перед отправкой заявки просим номер (можно пропустить)
  ask_phone_nonick: {
    en: '📱 Last step: please share your phone number (WhatsApp preferred) so a manager can contact you. Tap «📱 Share my number» below or type the number. If you prefer not to, tap «Skip» — the manager will reply here in this chat.',
    ru: '📱 Последний шаг: оставьте, пожалуйста, номер телефона (лучше WhatsApp), чтобы менеджер мог с вами связаться. Нажмите «📱 Отправить мой номер» внизу или напишите номер. Не хотите — нажмите «Пропустить», менеджер ответит здесь, в чате.',
    th: '📱 ขั้นตอนสุดท้าย: กรุณาแจ้งเบอร์โทร (WhatsApp จะดีที่สุด) เพื่อให้เจ้าหน้าที่ติดต่อคุณได้ กด «📱 ส่งเบอร์ของฉัน» ด้านล่าง หรือพิมพ์เบอร์ ถ้าไม่สะดวก กด «ข้าม» เจ้าหน้าที่จะตอบในแชทนี้ค่ะ',
    zh: '📱 最后一步：请留下您的电话（最好是 WhatsApp），方便客服联系您。点击下方「📱 发送我的号码」或直接输入号码。不想留的话点「跳过」，客服会在这个聊天里回复您。'
  },
  ask_phone_again: {
    en: 'Tap «📱 Share my number» below, type your number, or tap «Skip».',
    ru: 'Нажмите «📱 Отправить мой номер» внизу, напишите номер или нажмите «Пропустить».',
    th: 'กด «📱 ส่งเบอร์ของฉัน» ด้านล่าง พิมพ์เบอร์ หรือกด «ข้าม» ค่ะ',
    zh: '请点击下方「📱 发送我的号码」，输入号码，或点「跳过」。'
  },
  phone_skip: { en: 'Skip', ru: 'Пропустить', th: 'ข้าม', zh: '跳过' },
  you_chose: { en: 'You chose: {what}', ru: 'Вы выбрали: {what}', th: 'คุณเลือก: {what}', zh: '您选择了：{what}' },
  // Вопрос «откуда узнали» (вкладка «Маркетинг»). Строки списка WhatsApp — до 24 знаков
  ask_heard: {
    en: 'One quick question: how did you hear about us?',
    ru: 'Небольшой вопрос: откуда вы о нас узнали?',
    th: 'ขอถามสั้นๆ ค่ะ: คุณรู้จักเราจากที่ไหนคะ?',
    zh: '顺便问一下：您是从哪里了解到我们的？'
  },
  // Тот же вопрос — после того, как заявка ушла менеджерам (решение владельца 18.12: не посреди оформления)
  ask_heard_last: {
    en: 'And one last question: how did you hear about us? It really helps us 🙏',
    ru: 'И последний вопрос: откуда вы о нас узнали? Нам это очень поможет 🙏',
    th: 'ขอถามคำถามสุดท้ายค่ะ: คุณรู้จักเราจากที่ไหนคะ? จะช่วยเราได้มากเลยค่ะ 🙏',
    zh: '最后一个问题：您是从哪里了解到我们的？这对我们很有帮助 🙏'
  },
  // …и после вопроса менеджеру: клиент всё равно ждёт ответа
  ask_heard_wait: {
    en: 'While the manager is preparing the answer: how did you hear about us? It really helps us 🙏',
    ru: 'Пока менеджер готовит ответ, подскажите, пожалуйста: откуда вы о нас узнали? Нам это очень поможет 🙏',
    th: 'ระหว่างที่เจ้าหน้าที่เตรียมคำตอบ ขอถามหน่อยค่ะ: คุณรู้จักเราจากที่ไหนคะ? จะช่วยเราได้มากเลยค่ะ 🙏',
    zh: '客服正在为您准备答复，顺便问一下：您是从哪里了解到我们的？这对我们很有帮助 🙏'
  },
  heard_thanks: { en: 'Thank you! 🙏', ru: 'Спасибо! 🙏', th: 'ขอบคุณค่ะ 🙏', zh: '谢谢！🙏' },
  heard_list_button: { en: 'Choose', ru: 'Выбрать', th: 'เลือก', zh: '选择' },
  heard_maps: { en: 'Google Maps', ru: 'Google Карты', th: 'Google Maps', zh: '谷歌地图' },
  heard_site: { en: 'Our website', ru: 'Наш сайт', th: 'เว็บไซต์ของเรา', zh: '我们的网站' },
  heard_ads: { en: 'Online ads', ru: 'Реклама в интернете', th: 'โฆษณาออนไลน์', zh: '网络广告' },
  heard_agent: { en: 'Hotel or agent', ru: 'Отель или агент', th: 'โรงแรมหรือตัวแทน', zh: '酒店或代理' },
  heard_friends: { en: 'Friends', ru: 'Друзья, знакомые', th: 'เพื่อนหรือคนรู้จัก', zh: '朋友介绍' },
  heard_repeat: { en: 'Rented with you before', ru: 'Уже брал(а) у вас', th: 'เคยเช่ากับเราแล้ว', zh: '以前租过' },
  heard_other: { en: 'Other', ru: 'Другое', th: 'อื่นๆ', zh: '其他' },
  ask_heard_agent: {
    en: 'Please write the name of the hotel or the agent.',
    ru: 'Напишите, пожалуйста, название отеля или имя агента.',
    th: 'กรุณาพิมพ์ชื่อโรงแรมหรือชื่อตัวแทนค่ะ',
    zh: '请写下酒店名称或代理人的名字。'
  },
  ask_heard_other: {
    en: 'Please write where you heard about us.',
    ru: 'Напишите, пожалуйста, откуда вы о нас узнали.',
    th: 'กรุณาพิมพ์ว่าคุณรู้จักเราจากที่ไหนค่ะ',
    zh: '请写下您是从哪里了解到我们的。'
  },
  help_ok: {
    en: 'Sure, a manager will help you choose 👌',
    ru: 'Хорошо, менеджер поможет подобрать 👌',
    th: 'ได้เลยค่ะ เจ้าหน้าที่จะช่วยแนะนำ 👌',
    zh: '好的，客服会帮您挑选 👌'
  },
  request_title: {
    en: 'Request #{id} received!',
    ru: 'Заявка #{id} принята!',
    th: 'ได้รับคำขอ #{id} แล้ว!',
    zh: '已收到申请 #{id}！'
  },
  request_summary: {
    en: '{what}, {period} ({days} days)',
    ru: '{what}, {period} ({days} дн.)',
    th: '{what}, {period} ({days} วัน)',
    zh: '{what}，{period}（{days}天）'
  },
  request_next: {
    en: 'A manager will contact you shortly to confirm the booking. New request: {restart}',
    ru: 'Менеджер скоро свяжется с вами и подтвердит бронь. Новая заявка: {restart}',
    th: 'เจ้าหน้าที่จะติดต่อกลับเพื่อยืนยันการจองเร็วๆ นี้ค่ะ คำขอใหม่: {restart}',
    zh: '客服会尽快联系您确认预订。新申请：{restart}'
  },
  // Бронь с сайта, отправленная в WhatsApp или Telegram (siteDrafts.js)
  site_place: { en: '📍 Delivery: {place}', ru: '📍 Доставка: {place}', th: '📍 จัดส่ง: {place}', zh: '📍 送车地址：{place}' },
  site_price: { en: '≈ {price} for the rental', ru: '≈ {price} за аренду', th: '≈ {price} ค่าเช่า', zh: '租金约 {price}' },
  site_when: {
    en: 'At about what time should we deliver it on {date}? For example: “around 2 pm”.',
    ru: 'К какому времени примерно привезти {date}? Например: «к 14:00».',
    th: 'ให้จัดส่งวันที่ {date} ประมาณกี่โมงคะ? เช่น “ประมาณ 14:00 น.”',
    zh: '{date} 大概几点送到？例如：“14:00 左右”。'
  },
  site_when_saved: { en: '👍 Noted: {time}.', ru: '👍 Записали: {time}.', th: '👍 รับทราบค่ะ: {time}', zh: '👍 已记下：{time}。' },
  restart_whatsapp: { en: 'type “start” or send 0', ru: 'напишите «старт» или отправьте 0', th: 'พิมพ์ “start” หรือส่ง 0', zh: '输入“start”或发送 0' },
  choose_please: {
    en: 'Please choose an option 👇',
    ru: 'Выберите, пожалуйста, вариант 👇',
    th: 'กรุณาเลือกตัวเลือกด้านล่างค่ะ 👇',
    zh: '请选择一个选项 👇'
  },
  choose_model_above: {
    en: 'Please choose a model from the list above 👆 or tap “Help me choose”.',
    ru: 'Выберите модель в списке выше 👆 или нажмите «Помогите выбрать».',
    th: 'กรุณาเลือกรุ่นจากรายการด้านบน 👆 หรือกด “ช่วยแนะนำ”',
    zh: '请在上方列表中选择车型 👆，或点击“帮我挑选”。'
  },
  photo_forwarded: {
    en: 'Got your photo — passed it to the manager ✅',
    ru: 'Фото получили, передали менеджеру ✅',
    th: 'ได้รับรูปแล้ว ส่งให้เจ้าหน้าที่แล้วค่ะ ✅',
    zh: '照片已收到，已转交给客服 ✅'
  },
  // Пишет сотрудник (курьер, механик…) — коротко, без продаж (staffSender.js)
  staff_got: {
    en: 'Got it — passed to the team ✅',
    ru: 'Принято, передал команде ✅',
    th: 'รับทราบ ส่งต่อให้ทีมแล้ว ✅',
    zh: '收到，已转给团队 ✅'
  },
  // Пишет агент или партнёр — без продаж, сразу менеджеру (staffSender.js)
  agent_got: {
    en: 'Thank you! We passed it to a manager — they will reply soon ✅',
    ru: 'Спасибо, передали менеджеру — он скоро ответит ✅',
    th: 'ขอบคุณค่ะ ส่งให้ผู้จัดการแล้ว จะตอบกลับเร็วๆ นี้ ✅',
    zh: '谢谢！已转交给经理，很快会回复您 ✅'
  },
  // Сотрудник прислал только цифру (ответ на меню клиента) — заявку не создаём
  staff_hint: {
    en: 'You are on the staff list, so the bot doesn\'t show you the client menu. To try the bot as a client, write «test». A question for the team — just write it in words.',
    ru: 'Вы в списке сотрудников, поэтому бот не показывает вам меню клиента. Чтобы проверить бота как клиент, напишите «тест». Вопрос команде — напишите его словами.',
    th: 'คุณอยู่ในรายชื่อพนักงาน บอทจึงไม่แสดงเมนูลูกค้า หากต้องการทดลองบอทแบบลูกค้า พิมพ์ «test» ถ้ามีคำถามถึงทีม พิมพ์เป็นข้อความได้เลย',
    zh: '您在员工名单中，所以机器人不显示客户菜单。要以客户身份测试机器人，请发送「test」。给团队的问题请直接用文字写。'
  },
  // «тест»: 2 часа бот говорит с сотрудником как с клиентом
  staff_test_on: {
    en: '🧪 Client mode for {hours} hours. The bot talks to you like to a client: menu, dates, models. Requests from the test are only in the portal, marked «🧪 Test»: they don\'t go to the group and don\'t count in reports. To finish earlier, write «stop test».',
    ru: '🧪 Режим клиента на {hours} часа. Бот говорит с вами как с клиентом: меню, даты, модели. Заявки из теста видны только в портале с отметкой «🧪 Тест»: в группу они не уходят и в отчёты не попадают. Закончить раньше — напишите «стоп тест».',
    th: '🧪 โหมดลูกค้า {hours} ชั่วโมง บอทจะคุยกับคุณเหมือนลูกค้า: เมนู วันที่ รุ่นรถ คำขอจากการทดสอบจะอยู่ในพอร์ทัลเท่านั้น มีป้าย «🧪 Test» ไม่ส่งเข้ากลุ่มและไม่นับในรายงาน หากต้องการจบก่อน พิมพ์ «stop test»',
    zh: '🧪 客户模式 {hours} 小时。机器人会像对待客户一样与您对话：菜单、日期、车型。测试中的申请只在门户中显示，标记为「🧪 测试」：不会发到群里，也不计入报告。想提前结束，请发送「stop test」。'
  },
  staff_test_off: {
    en: 'Test finished. The bot answers you as a staff member again.',
    ru: 'Тест закончен. Бот снова отвечает вам как сотруднику.',
    th: 'จบการทดสอบแล้ว บอทจะตอบคุณในฐานะพนักงานเหมือนเดิม',
    zh: '测试结束。机器人将重新以员工身份回复您。'
  },
  media_forwarded: {
    en: 'Received — passed it to the manager ✅',
    ru: 'Получили, передали менеджеру ✅',
    th: 'ได้รับแล้ว ส่งให้เจ้าหน้าที่แล้วค่ะ ✅',
    zh: '已收到，已转交给客服 ✅'
  },
  media_unsupported: {
    en: 'For now I understand only text 🙏 Please type your answer as a message.',
    ru: 'Пока я понимаю только текст 🙏 Напишите, пожалуйста, ответ сообщением.',
    th: 'ตอนนี้บอทเข้าใจเฉพาะข้อความค่ะ 🙏 กรุณาพิมพ์คำตอบเป็นข้อความ',
    zh: '目前我只能识别文字 🙏 请用文字回复。'
  },
  // WhatsApp компании: варианты списком — клиент отвечает цифрой
  reply_number: { en: 'Reply with a number 👆', ru: 'Ответьте цифрой 👆', th: 'ตอบเป็นตัวเลขได้เลยค่ะ 👆', zh: '请回复数字 👆' },
  talk_manager: { en: '💬 Talk to a manager', ru: '💬 Связаться с менеджером', th: '💬 คุยกับเจ้าหน้าที่', zh: '💬 联系客服' },
  manager_soon: {
    en: 'Got it! A manager will contact you as soon as they are free 🤝',
    ru: 'Хорошо! Менеджер свяжется с вами, как только освободится 🤝',
    th: 'รับทราบค่ะ! เจ้าหน้าที่จะติดต่อคุณทันทีที่ว่าง 🤝',
    zh: '好的！客服一有空就会联系您 🤝'
  },
  // Бот предлагает передать менеджеру (botHandoff.js): заявка — только после «да» клиента
  offer_manager: {
    en: 'I can pass this to a manager — they will answer you right here in this chat. Shall I?',
    ru: 'Могу передать это менеджеру — он ответит вам здесь, в этом чате. Передать?',
    th: 'ฉันส่งเรื่องนี้ให้เจ้าหน้าที่ได้ค่ะ เจ้าหน้าที่จะตอบคุณในแชทนี้เลย ส่งให้ไหมคะ?',
    zh: '我可以把这个问题转给客服，客服会在这个对话里回复您。需要转吗？'
  },
  offer_bargain: {
    en: 'I can pass you to a manager — they will personally discuss the price with you. Shall I?',
    ru: 'Могу передать менеджеру — он лично обсудит с вами цену. Передать?',
    th: 'ฉันส่งต่อให้เจ้าหน้าที่ได้ค่ะ เจ้าหน้าที่จะคุยเรื่องราคากับคุณโดยตรง ส่งให้ไหมคะ?',
    zh: '我可以帮您转给客服，客服会亲自和您商量价格。需要转吗？'
  },
  // Клиент отказался от «Передать?» — продолжаем подбор
  handoff_declined: {
    en: 'Okay! Then let\'s continue: which dates and what kind of vehicle do you need?',
    ru: 'Хорошо! Тогда продолжим: на какие даты и какая техника нужна?',
    th: 'ได้ค่ะ งั้นไปต่อกันนะคะ ต้องการรถแบบไหน วันไหนคะ?',
    zh: '好的！那我们继续：您需要哪天、什么车？'
  },
  handoff_declined_known: {
    en: 'Okay! Shall I show other options for your dates?',
    ru: 'Хорошо! Показать другие варианты на ваши даты?',
    th: 'ได้ค่ะ ให้แสดงตัวเลือกอื่นในวันที่ของคุณไหมคะ?',
    zh: '好的！要不要看看您日期内的其他选择？'
  },
  // Клиент согласился на торг — заявка с пометкой «💸 Торг»
  bargain_sent: {
    en: '✅ Done! I passed request #{id} to a manager — they will discuss the price with you here in this chat.',
    ru: '✅ Готово! Передал заявку #{id} менеджеру — он обсудит с вами цену здесь, в этом чате.',
    th: '✅ เรียบร้อยค่ะ! ส่งคำขอ #{id} ให้เจ้าหน้าที่แล้ว เจ้าหน้าที่จะคุยเรื่องราคากับคุณในแชทนี้',
    zh: '✅ 好了！我已把申请 #{id} 转给客服，客服会在这个对话里和您商量价格。'
  },
  // WhatsApp компании: у клиента уже есть открытая заявка или он просил менеджера
  status_new: {
    en: '📋 Your request #{id} ({what}) is waiting for a manager — we will contact you shortly.',
    ru: '📋 Ваша заявка #{id} ({what}) ждёт менеджера — мы свяжемся с вами в ближайшее время.',
    th: '📋 คำขอ #{id} ของคุณ ({what}) กำลังรอเจ้าหน้าที่ — เราจะติดต่อกลับโดยเร็วค่ะ',
    zh: '📋 您的申请 #{id}（{what}）正在等待客服处理，我们会尽快联系您。'
  },
  status_taken: {
    en: '📋 Your request #{id} ({what}) is handled by manager {name} — they will contact you on WhatsApp.',
    ru: '📋 Вашей заявкой #{id} ({what}) занимается менеджер {name} — он свяжется с вами в WhatsApp.',
    th: '📋 คำขอ #{id} ของคุณ ({what}) ดูแลโดยเจ้าหน้าที่ {name} — จะติดต่อคุณทาง WhatsApp ค่ะ',
    zh: '📋 您的申请 #{id}（{what}）由客服 {name} 负责，会通过 WhatsApp 联系您。'
  },
  status_manager: {
    en: '📋 You asked a manager to contact you — we remember, a manager will contact you as soon as they are free.',
    ru: '📋 Вы просили связаться с менеджером — мы помним, менеджер свяжется с вами, как только освободится.',
    th: '📋 คุณขอให้เจ้าหน้าที่ติดต่อกลับ — เราจำได้ค่ะ เจ้าหน้าที่จะติดต่อคุณทันทีที่ว่าง',
    zh: '📋 您已请求客服联系您——我们记着呢，客服一有空就会联系您。'
  },
  // Подтверждение брони клиенту из карточки заявки (requestDeals.js); менеджер видит и может поправить перед отправкой
  deal_confirm: {
    en: '✅ Your booking is confirmed\n{what}\n📅 {from} – {to} ({days} days)\n{money}\n\nSee you soon! If your plans change, please let us know.',
    ru: '✅ Бронь подтверждена\n{what}\n📅 {from} – {to} ({days} дн.)\n{money}\n\nДо встречи! Если планы изменятся, напишите, пожалуйста.',
    th: '✅ ยืนยันการจองแล้วค่ะ\n{what}\n📅 {from} – {to} ({days} วัน)\n{money}\n\nแล้วพบกันค่ะ หากแผนเปลี่ยน กรุณาแจ้งเราค่ะ',
    zh: '✅ 您的预订已确认\n{what}\n📅 {from} – {to}（{days} 天）\n{money}\n\n期待见到您！如计划有变，请告诉我们。'
  },
  deal_confirm_money: {
    en: '💰 Rental: {total}',
    ru: '💰 Аренда: {total}',
    th: '💰 ค่าเช่า: {total}',
    zh: '💰 租金：{total}'
  },
  deal_confirm_money_paid: {
    en: '💰 Rental: {total} · booking payment received: {prepaid} · due at pickup: {rest}',
    ru: '💰 Аренда: {total} · предоплата получена: {prepaid} · при получении: {rest}',
    th: '💰 ค่าเช่า: {total} · ได้รับเงินจองแล้ว: {prepaid} · ชำระเมื่อรับรถ: {rest}',
    zh: '💰 租金：{total} · 已收定金：{prepaid} · 取车时支付：{rest}'
  },
  // Что ещё к брони (поля брони «＋ Операция»): доставка, время, шлемы, детское кресло — строками под суммой
  deal_confirm_delivery: {
    en: '🚚 Delivery: {address}',
    ru: '🚚 Доставка: {address}',
    th: '🚚 จัดส่งที่: {address}',
    zh: '🚚 送车地址：{address}'
  },
  deal_confirm_delivery_time: {
    en: '🕒 Delivery time: {time}',
    ru: '🕒 Время доставки: {time}',
    th: '🕒 เวลาจัดส่ง: {time}',
    zh: '🕒 送车时间：{time}'
  },
  deal_confirm_office: {
    en: '🏢 You pick up the vehicle at our office',
    ru: '🏢 Технику заберёте в нашем офисе',
    th: '🏢 รับรถที่ออฟฟิศของเรา',
    zh: '🏢 在我们的办公室取车'
  },
  deal_confirm_time: {
    en: '🕒 Pickup time: {time}',
    ru: '🕒 Время выдачи: {time}',
    th: '🕒 เวลารับรถ: {time}',
    zh: '🕒 取车时间：{time}'
  },
  deal_confirm_helmets: {
    en: '🪖 Helmets: {n}',
    ru: '🪖 Шлемы: {n}',
    th: '🪖 หมวกกันน็อก: {n}',
    zh: '🪖 头盔：{n}'
  },
  deal_confirm_child_seat: {
    en: '👶 Child seat: {n}',
    ru: '👶 Детское кресло: {n}',
    th: '👶 คาร์ซีทเด็ก: {n}',
    zh: '👶 儿童座椅：{n}'
  },
  // Напоминания клиентам (botReminders.js): накануне выдачи, накануне возврата, «пропал посреди оформления»
  remind_pickup: {
    en: 'Hi! This is the JET Mobility virtual assistant. A quick reminder: your {what} rental starts tomorrow, {date}. If the time is not agreed yet or your plans change, please message us.',
    ru: 'Здравствуйте! Это виртуальный помощник JET Mobility. Напоминаю: завтра, {date}, выдача {what}. Если время ещё не согласовано или планы изменились, напишите, пожалуйста.',
    th: 'สวัสดีค่ะ ผู้ช่วยเสมือนของ JET Mobility ขอแจ้งเตือนว่า พรุ่งนี้ {date} รับรถ {what} ค่ะ หากยังไม่ได้นัดเวลาหรือแผนเปลี่ยน กรุณาแจ้งเราค่ะ',
    zh: '您好！我是 JET Mobility 的虚拟助手。提醒您：明天（{date}）取车 {what}。如果时间还没约好或计划有变，请给我们留言。'
  },
  remind_return: {
    en: 'Hi! This is the JET Mobility virtual assistant. A quick reminder that your {what} is due back tomorrow, {date}. If you would like to extend the rental or your plans change, please let us know in advance.',
    ru: 'Здравствуйте! Это виртуальный помощник JET Mobility. Напоминаю: завтра, {date}, возврат {what}. Если хотите продлить аренду или время меняется, напишите, пожалуйста, заранее.',
    th: 'สวัสดีค่ะ ผู้ช่วยเสมือนของ JET Mobility ขอแจ้งเตือนว่า พรุ่งนี้ {date} ครบกำหนดคืน {what} ค่ะ หากต้องการต่อสัญญาหรือเวลาเปลี่ยน กรุณาแจ้งล่วงหน้าค่ะ',
    zh: '您好！我是 JET Mobility 的虚拟助手。提醒您：明天（{date}）需归还 {what}。如需续租或时间有变，请提前告诉我们。'
  },
  // То же напоминание с вопросом, когда как вернётся техника, никто не знает (apReturns.js)
  remind_return_how: {
    en: 'Hi! This is the JET Mobility virtual assistant. Your {what} is due back tomorrow, {date}. Will you bring it to our office by {hour}, or should we pick it up from you ({fee} THB from 11:00 to 18:00)? If we pick it up, please write the time and the place. If you would like to extend the rental, just let us know.',
    ru: 'Здравствуйте! Это виртуальный помощник JET Mobility. Завтра, {date}, возврат {what}. Привезёте в офис до {hour} или забрать у вас ({fee} ฿ с 11:00 до 18:00)? Если забрать, напишите, пожалуйста, время и место. Если хотите продлить аренду, тоже напишите.',
    th: 'สวัสดีค่ะ ผู้ช่วยเสมือนของ JET Mobility พรุ่งนี้ {date} ครบกำหนดคืน {what} ค่ะ คุณจะนำมาคืนที่ออฟฟิศภายใน {hour} น. หรือให้เราไปรับคะ (11:00–18:00 น. ค่าบริการ {fee} บาท) หากให้ไปรับ รบกวนแจ้งเวลาและสถานที่ หากต้องการเช่าต่อ แจ้งได้เลยค่ะ',
    zh: '您好！我是 JET Mobility 的虚拟助手。{what} 明天（{date}）到期归还。您 {hour} 前送到我们办公室，还是我们去取（11:00 至 18:00，{fee} 泰铢）？如需我们去取，请告诉我们时间和地点。如需续租，也请告诉我们。'
  },
  // Срок попал на день, когда офис закрыт (daysOff.js)
  remind_pickup_closed: {
    en: 'Hi! This is the JET Mobility virtual assistant. Your {what} rental starts on {date}, but our office is closed that day and opens again on {open} at 10:00. Please do not come to the office. Write here what day and time suit you, and a manager will confirm.',
    ru: 'Здравствуйте! Это виртуальный помощник JET Mobility. У вас {date} выдача {what}, но офис в этот день закрыт, откроемся {open} в 10:00. В офис, пожалуйста, не приезжайте. Напишите здесь, в какой день и время вам удобно, менеджер подтвердит.',
    th: 'สวัสดีค่ะ ผู้ช่วยเสมือนของ JET Mobility การเช่า {what} ของคุณเริ่มวันที่ {date} แต่วันนั้นออฟฟิศปิดทำการ เปิดอีกครั้งวันที่ {open} เวลา 10:00 น. กรุณาอย่าเพิ่งมาที่ออฟฟิศนะคะ แจ้งวันและเวลาที่สะดวกที่นี่ แล้วเจ้าหน้าที่จะยืนยันค่ะ',
    zh: '您好！我是 JET Mobility 的虚拟助手。您的 {what} 定于 {date} 取车，但当天办公室不营业，{open} 10:00 重新开门。请不要前往办公室。请在此告知您方便的日期和时间，由客服确认。'
  },
  remind_return_closed: {
    en: 'Hi! This is the JET Mobility virtual assistant. Your {what} is due back on {date}, but our office is closed that day and opens again on {open} at 10:00. Please do not come to the office. Write here what day and time suit you for the return, or if you would like to extend, and a manager will confirm.',
    ru: 'Здравствуйте! Это виртуальный помощник JET Mobility. Срок возврата {what} – {date}, но офис в этот день закрыт, откроемся {open} в 10:00. В офис, пожалуйста, не приезжайте. Напишите здесь, когда вам удобно вернуть технику или хотите продлить аренду, менеджер подтвердит.',
    th: 'สวัสดีค่ะ ผู้ช่วยเสมือนของ JET Mobility {what} ครบกำหนดคืนวันที่ {date} แต่วันนั้นออฟฟิศปิดทำการ เปิดอีกครั้งวันที่ {open} เวลา 10:00 น. กรุณาอย่าเพิ่งมาที่ออฟฟิศนะคะ แจ้งวันและเวลาที่สะดวกคืนรถ หรือหากต้องการต่อสัญญา ที่นี่ แล้วเจ้าหน้าที่จะยืนยันค่ะ',
    zh: '您好！我是 JET Mobility 的虚拟助手。您的 {what} 应于 {date} 归还，但当天办公室不营业，{open} 10:00 重新开门。请不要前往办公室。请在此告知您方便还车的日期和时间，或是否需要续租，由客服确认。'
  },
  // Замена техники или перенос: день проверяет человек (rentChange.js, daySpeak.js)
  change_check: {
    en: 'A manager will check the vehicles and write the exact day and time here.',
    ru: 'Менеджер проверит, когда техника свободна, и напишет вам здесь точный день и время.',
    th: 'เจ้าหน้าที่จะตรวจสอบรถและแจ้งวันเวลาที่แน่นอนที่นี่ค่ะ',
    zh: '客服会核实车辆情况，并在此告知您确切的日期和时间。'
  },
  day_closed_check: {
    en: 'Our office is closed on {date}. A manager will agree the day and time with you here.',
    ru: 'Офис {date} закрыт. День и время менеджер согласует с вами здесь.',
    th: 'วันที่ {date} ออฟฟิศปิดทำการ เจ้าหน้าที่จะนัดวันและเวลากับคุณที่นี่ค่ะ',
    zh: '{date} 办公室不营业。客服会在此与您商定日期和时间。'
  },
  // Клиент замолчал после вариантов с ценами (botReminders.js)
  remind_cheaper: {
    en: 'Hi! Still deciding? If the price feels a bit high, I can find options that cost less for the same dates. Shall I?',
    ru: 'Здравствуйте! Ещё выбираете? Если цена кажется высокой, подберу варианты выгоднее на те же даты. Подобрать?',
    th: 'สวัสดีค่ะ ยังเลือกอยู่ไหมคะ? ถ้าราคาสูงไป ฉันหาตัวเลือกที่ถูกกว่าในวันเดียวกันให้ได้ค่ะ ให้หาไหมคะ?',
    zh: '您好！还在考虑吗？如果觉得价格偏高，我可以帮您找同样日期更实惠的选择。需要吗？'
  },
  remind_nudge: {
    en: 'Hi! Are you still looking for a rental? Just reply here and I will continue with your request.',
    ru: 'Здравствуйте! Подскажите, аренда ещё актуальна? Если да, просто ответьте здесь — продолжу оформление.',
    th: 'สวัสดีค่ะ ยังต้องการเช่ารถอยู่ไหมคะ? ตอบกลับที่นี่ได้เลย แล้วเราจะดำเนินการต่อค่ะ',
    zh: '您好！您还需要租车吗？直接在这里回复，我会继续为您办理。'
  },
  // Клиент попросил не писать («стоп», «не пишите мне») — stopText.js
  stop_reply: {
    en: 'Understood, we won\'t message you first again. If you need a rental, just write here.',
    ru: 'Поняли, больше не будем писать вам первыми. Понадобится аренда — просто напишите сюда.',
    th: 'รับทราบค่ะ เราจะไม่ทักไปก่อนอีก หากต้องการเช่ารถ ทักมาที่นี่ได้เลยค่ะ',
    zh: '明白了，我们不会再主动给您发消息。如需租车，直接在这里留言即可。'
  },
  // Бот сам спрашивает по тихой заявке (requestFollowup.js): {what} — модель или «техника», {dates} — « на 25.12–22.01»
  fu_ask: {
    en: 'Hi! Is your rental of {what}{dates} still relevant?',
    ru: 'Здравствуйте! Подскажите, аренда {what}{dates} ещё актуальна?',
    th: 'สวัสดีค่ะ การเช่า {what}{dates} ยังต้องการอยู่ไหมคะ?',
    zh: '您好！您租用{what}{dates}的需求还需要吗？'
  },
  fu_ask2: {
    en: 'Hi again! Just checking: do you still need {what}{dates}? A number is enough — so we don\'t keep you waiting.',
    ru: 'Ещё раз здравствуйте! Уточню: аренда {what}{dates} ещё нужна? Достаточно цифры — так мы не заставим вас ждать.',
    th: 'สวัสดีอีกครั้งค่ะ ขอสอบถามว่ายังต้องการเช่า {what}{dates} อยู่ไหมคะ? ตอบเป็นตัวเลขได้เลยค่ะ',
    zh: '再次问候！想确认一下：您还需要{what}{dates}吗？回复数字即可，这样不会让您久等。'
  },
  fu_dates: { en: ' for {from}–{to}', ru: ' на {from}–{to}', th: ' วันที่ {from}–{to}', zh: '（{from}–{to}）' },
  // «⛔ Вариант заняли» (requestSnatched.js): машину заявки только что забронировали — свободные похожие варианты
  sn_offer_head: {
    en: 'An update on your request: {model} for {from}–{to} has just been booked by another client, sorry about that.',
    ru: 'Новости по вашей заявке: {model} на {from}–{to} только что забронировал другой клиент, извините.',
    th: 'อัปเดตคำขอของคุณค่ะ: {model} วันที่ {from}–{to} เพิ่งมีลูกค้าท่านอื่นจองไปแล้ว ขออภัยด้วยนะคะ',
    zh: '关于您的需求有更新：{model}（{from}–{to}）刚刚被其他客户预订了，非常抱歉。'
  },
  sn_offer_head_self: {
    en: 'Hello! About your request: {model} is not available for {from}–{to}, sorry about that.',
    ru: 'Здравствуйте! По вашей заявке: {model} на {from}–{to}, к сожалению, не свободна.',
    th: 'สวัสดีค่ะ เกี่ยวกับคำขอของคุณ: {model} วันที่ {from}–{to} ไม่ว่าง ขออภัยด้วยนะคะ',
    zh: '您好！关于您的需求：{model} 在 {from}–{to} 没有空车，非常抱歉。'
  },
  sn_offer_ask_self: { en: 'Which one suits you? Just reply and I will book it right here.', ru: 'Какой вариант подходит? Просто ответьте, оформлю бронь прямо здесь.', th: 'สะดวกตัวเลือกไหนคะ? ตอบกลับได้เลย จะจองให้ที่นี่ทันทีค่ะ', zh: '哪个适合您？直接回复即可，我马上在这里为您预订。' },
  sn_offer_alts: { en: 'These similar options are free on your dates:', ru: 'На ваши даты свободны похожие варианты:', th: 'ตัวเลือกที่ใกล้เคียงซึ่งว่างในวันที่ของคุณ:', zh: '您的日期内有以下类似车型可选：' },
  sn_line: { en: '• {model} — {perDay}/day, {total} for {days} days', ru: '• {model} — {perDay}/сутки, {total} за {days} дн.', th: '• {model} — {perDay}/วัน รวม {total} สำหรับ {days} วัน', zh: '• {model} — {perDay}/天，{days} 天共 {total}' },
  sn_line_from: { en: '• {model} — from {perDay}/day', ru: '• {model} — от {perDay}/сутки', th: '• {model} — เริ่มต้น {perDay}/วัน', zh: '• {model} — {perDay}/天起' },
  sn_offer_combo: {
    en: '🔀 Or a combo: {parts} — {total} in total, we swap the vehicles ourselves.',
    ru: '🔀 Или комбо: {parts} — всего {total}, машины поменяем сами.',
    th: '🔀 หรือแบบคอมโบ: {parts} — รวม {total} เราสลับรถให้เองค่ะ',
    zh: '🔀 或组合方案：{parts}——共 {total}，换车由我们负责。'
  },
  sn_offer_combo_nototal: {
    en: '🔀 Or a combo: {parts} — we swap the vehicles ourselves.',
    ru: '🔀 Или комбо: {parts} — машины поменяем сами.',
    th: '🔀 หรือแบบคอมโบ: {parts} — เราสลับรถให้เองค่ะ',
    zh: '🔀 或组合方案：{parts}——换车由我们负责。'
  },
  sn_offer_ask: { en: 'Which one suits you? Just reply — the manager will book it.', ru: 'Какой вариант подходит? Просто ответьте — менеджер оформит бронь.', th: 'สะดวกตัวเลือกไหนคะ? ตอบกลับได้เลย เจ้าหน้าที่จะจองให้ค่ะ', zh: '哪个适合您？直接回复即可，客服会为您预订。' },
  sn_offer_none: { en: 'There are no similar free options on these dates. Would other dates work for you? Write them and I will check what is free.', ru: 'Похожих свободных вариантов на эти даты нет. Подойдут другие даты? Напишите их — проверю, что свободно.', th: 'ช่วงวันที่นี้ไม่มีตัวเลือกใกล้เคียงที่ว่างค่ะ วันอื่นสะดวกไหมคะ? แจ้งวันมาได้เลย จะเช็กให้ว่าคันไหนว่างค่ะ', zh: '这些日期没有类似的空闲车辆。其他日期可以吗？请告诉我日期，我来查一下哪些有空。' },
  fu_vehicle: { en: 'a vehicle', ru: 'техники', th: 'รถ', zh: '车辆' },
  fu_opt_yes: { en: 'Yes, waiting for an answer', ru: 'Да, жду ответа', th: 'ใช่ รอคำตอบอยู่', zh: '是的，等待回复' },
  fu_opt_direct: { en: 'I\'m talking to a manager directly', ru: 'Договариваюсь с менеджером напрямую', th: 'คุยกับเจ้าหน้าที่โดยตรงอยู่แล้ว', zh: '我在直接和客服沟通' },
  fu_opt_choosing: { en: 'Still choosing', ru: 'Ещё выбираю', th: 'ยังเลือกอยู่', zh: '还在考虑' },
  fu_opt_no: { en: 'No longer needed', ru: 'Уже не нужно', th: 'ไม่ต้องการแล้ว', zh: '不需要了' },
  fu_yes_reply: {
    en: 'Thank you! I passed it to the manager — they will reply here soon.',
    ru: 'Спасибо! Передал менеджеру — он ответит здесь в ближайшее время.',
    th: 'ขอบคุณค่ะ! ส่งต่อให้เจ้าหน้าที่แล้ว จะตอบกลับที่นี่เร็ว ๆ นี้ค่ะ',
    zh: '谢谢！已转告客服，很快会在这里回复您。'
  },
  // Офис закрыт: называем, когда ответим
  fu_yes_later: {
    en: 'Thank you! I have noted your question. Our office opens on {open} at {hour}:00 and we will answer you right here.',
    ru: 'Спасибо! Вопрос записал. Офис откроется {open} в {hour}:00, тогда и ответим вам здесь.',
    th: 'ขอบคุณค่ะ! บันทึกคำถามไว้แล้ว ออฟฟิศเปิดวันที่ {open} เวลา {hour}:00 น. แล้วจะตอบกลับที่นี่ค่ะ',
    zh: '谢谢！已记录您的问题。我们将于{open} {hour}:00 开始营业，届时会在这里回复您。'
  },
  fu_direct_reply: {
    en: 'Great, thank you! Then I won\'t disturb you — the manager is in touch with you.',
    ru: 'Отлично, спасибо! Тогда не буду беспокоить — менеджер на связи с вами.',
    th: 'ดีค่ะ ขอบคุณค่ะ! ถ้าอย่างนั้นจะไม่รบกวนนะคะ เจ้าหน้าที่ติดต่อคุณอยู่แล้วค่ะ',
    zh: '好的，谢谢！那我就不打扰了——客服会和您保持联系。'
  },
  fu_choosing_reply: {
    en: 'Of course! Tell me what matters most — budget, type or dates — and I will suggest options.',
    ru: 'Конечно! Напишите, что важнее всего — бюджет, тип техники или даты, — и я подберу варианты.',
    th: 'ได้เลยค่ะ! บอกได้เลยว่าอะไรสำคัญที่สุด — งบประมาณ ประเภทรถ หรือวันที่ — แล้วจะแนะนำตัวเลือกให้ค่ะ',
    zh: '当然！告诉我您最看重什么——预算、车型还是日期——我来为您推荐。'
  },
  fu_no_reply: {
    en: 'Got it, thank you for letting us know! If it\'s about the price, I can find something cheaper — just say so. And we\'re always here if you need a vehicle later.',
    ru: 'Понятно, спасибо, что сообщили! Если дело в цене — подберу вариант дешевле, просто напишите. И мы всегда на связи, если техника понадобится позже.',
    th: 'เข้าใจแล้วค่ะ ขอบคุณที่แจ้งนะคะ! ถ้าเป็นเรื่องราคา หาตัวเลือกที่ถูกกว่าให้ได้ค่ะ แค่บอกมา และถ้าต้องการรถในภายหลัง ติดต่อเราได้เสมอค่ะ',
    zh: '明白了，谢谢告知！如果是价格问题，我可以帮您找更便宜的——说一声就行。以后需要用车，随时找我们。'
  },
  fu_took_reply: {
    en: 'Thank you! Glad you are all set 👍',
    ru: 'Спасибо! Рады, что всё получилось 👍',
    th: 'ขอบคุณค่ะ! ดีใจที่เรียบร้อยแล้วค่ะ 👍',
    zh: '谢谢！很高兴一切顺利 👍'
  },
  // Сообщение менеджера из портала — подпись, чтобы клиент видел, что пишет человек
  manager_sign: {
    en: '👤 {name}, JET Mobility manager:',
    ru: '👤 {name}, менеджер JET Mobility:',
    th: '👤 {name} ผู้จัดการ JET Mobility:',
    zh: '👤 {name}，JET Mobility 客户经理：'
  },
  forwarded: {
    en: 'I passed your message to the manager ✅',
    ru: 'Ваше сообщение я передал менеджеру ✅',
    th: 'ส่งข้อความของคุณให้เจ้าหน้าที่แล้วค่ะ ✅',
    zh: '您的消息已转交给客服 ✅'
  },
  new_request_hint: {
    en: 'To create a new request, type “start” or send 0.',
    ru: 'Чтобы создать новую заявку, напишите «старт» или отправьте 0.',
    th: 'หากต้องการสร้างคำขอใหม่ พิมพ์ “start” หรือส่ง 0',
    zh: '如需新的申请，请输入“start”或发送 0。'
  },
  // «Назад» на любом шаге диалога
  back: { en: '◀️ Back', ru: '◀️ Назад', th: '◀️ ย้อนกลับ', zh: '◀️ 返回' },
  // В первом меню — сменить язык (по-английски тоже, чтобы нашёл любой)
  change_language: { en: '🌐 Language', ru: '🌐 Язык · Language', th: '🌐 ภาษา · Language', zh: '🌐 语言 · Language' },
  manager_taken_question: {
    en: '👋 Manager {name} is handling your question. They will contact you soon!',
    ru: '👋 Вашим вопросом занимается менеджер {name}. Скоро свяжется с вами!',
    th: '👋 เจ้าหน้าที่ {name} กำลังดูแลคำถามของคุณ จะติดต่อกลับเร็วๆ นี้ค่ะ',
    zh: '👋 客服 {name} 正在处理您的问题，很快会联系您！'
  },
  status_question_taken: {
    en: '📋 Your question is handled by manager {name} — they will contact you on WhatsApp.',
    ru: '📋 Вашим вопросом занимается менеджер {name} — он свяжется с вами в WhatsApp.',
    th: '📋 คำถามของคุณดูแลโดยเจ้าหน้าที่ {name} — จะติดต่อคุณทาง WhatsApp ค่ะ',
    zh: '📋 您的问题由客服 {name} 负责，会通过 WhatsApp 联系您。'
  },
  // Сменил язык командой /language: открытая заявка — не начинаем заново; посреди разговора — продолжаем
  lang_open: {
    en: 'Language: {lang}. Your request #{id} is with a manager — the reply will come here.',
    ru: 'Язык: {lang}. Ваша заявка #{id} у менеджера — ответ придёт сюда.',
    th: 'ภาษา: {lang} คำขอ #{id} ของคุณอยู่กับผู้จัดการแล้ว จะตอบกลับที่นี่ค่ะ',
    zh: '语言：{lang}。您的申请 #{id} 已交给经理，回复会发到这里。'
  },
  /* «Передать менеджеру?» не спрашиваем: вопрос уже у него */
  manager_sees: {
    en: 'A manager already has your question and will answer right here in this chat 👌',
    ru: 'Ваш вопрос уже у менеджера, он ответит здесь, в этом чате 👌',
    th: 'เจ้าหน้าที่ได้รับคำถามของคุณแล้ว และจะตอบในแชทนี้ค่ะ 👌',
    zh: '您的问题已在客服那里，客服会在这个对话里回复您 👌'
  },
  /* Клиент пишет, что он уже в офисе (код на табло или сам) */
  at_office: {
    en: 'Welcome! 👋 The manager knows you are here and will come to you in a minute.',
    ru: 'Добро пожаловать! 👋 Менеджер знает, что вы здесь, и подойдёт к вам через минуту.',
    th: 'ยินดีต้อนรับค่ะ! 👋 เจ้าหน้าที่ทราบแล้วว่าคุณมาถึง และจะมาหาคุณในอีกสักครู่ค่ะ',
    zh: '欢迎光临！👋 客服已经知道您到了，马上就来接待您。'
  },
  /* Два сбоя подряд («вы меня не поняли») — бот сам зовёт человека */
  called_manager: {
    en: 'Sorry, it looks like I didn\'t get you right. I\'ve called a manager — they will answer you right here in this chat 🙏',
    ru: 'Извините, кажется, я вас не так понял. Позвал менеджера — он ответит вам здесь, в этом чате 🙏',
    th: 'ขออภัยค่ะ ดูเหมือนฉันจะเข้าใจผิด ฉันแจ้งเจ้าหน้าที่แล้ว เจ้าหน้าที่จะตอบคุณในแชทนี้ค่ะ 🙏',
    zh: '抱歉，我好像没有理解您的意思。我已经叫了客服，客服会在这个对话里回复您 🙏'
  },
  lang_continue: {
    en: 'Language: {lang}. Let\'s continue — what can I help with?',
    ru: 'Язык: {lang}. Продолжаем — чем помочь?',
    th: 'ภาษา: {lang} คุยต่อได้เลยค่ะ มีอะไรให้ช่วยคะ?',
    zh: '语言：{lang}。我们继续——请问需要什么帮助？'
  },
  // ИИ ведёт разговор: приветствие на /start и «меню» (без меню-кнопок), подписи под фото моделей
  lead_hello: {
    en: 'Hello! 👋 I\'m the virtual manager of JET Mobility. What would you like to rent — a scooter, a motorbike or a car — and for which dates?',
    ru: 'Здравствуйте! 👋 Я виртуальный менеджер JET Mobility. Что хотите арендовать — скутер, мотоцикл или машину — и на какие даты?',
    th: 'สวัสดีค่ะ! 👋 ฉันคือผู้จัดการเสมือนของ JET Mobility ต้องการเช่าอะไรคะ — สกู๊ตเตอร์ มอเตอร์ไซค์ หรือรถยนต์ — และวันไหนบ้างคะ?',
    zh: '您好！👋 我是 JET Mobility 的虚拟经理。您想租什么——踏板车、摩托车还是汽车？租哪几天？'
  },
  lead_ask: {
    en: 'What would you like to rent — a scooter, a motorbike or a car — and for which dates?',
    ru: 'Что хотите арендовать — скутер, мотоцикл или машину — и на какие даты?',
    th: 'ต้องการเช่าอะไรคะ — สกู๊ตเตอร์ มอเตอร์ไซค์ หรือรถยนต์ — และวันไหนบ้างคะ?',
    zh: '您想租什么——踏板车、摩托车还是汽车？租哪几天？'
  },
  pick_taken: {
    en: '😔 {model} is not free for all of these dates. Shall I find a similar one, or would other dates work?',
    ru: '😔 {model} на все эти даты не свободна. Подобрать похожую или подойдут другие даты?',
    th: '😔 {model} ไม่ว่างครบทุกวันที่เลือกค่ะ ให้ช่วยหารุ่นใกล้เคียง หรือเปลี่ยนวันที่ได้ไหมคะ?',
    zh: '😔 {model} 在这些日期不是每天都有空。要我找类似的车，还是换个日期？'
  },
  /* «Хочу этот» под старым фото: дат ещё нет */
  pick_dates: {
    en: 'Great choice — {model}! For which dates do you need it? For example: {example}.',
    ru: 'Отличный выбор — {model}! На какие даты нужна? Например: {example}.',
    th: 'เลือกได้ดีมากค่ะ — {model}! ต้องการวันไหนคะ? เช่น {example}',
    zh: '很棒的选择——{model}！您需要哪几天？例如：{example}。'
  },
  card_price: {
    en: '{total} for {days} days · {perDay}/day',
    ru: '{total} за {days} дн. · {perDay}/день',
    th: '{total} สำหรับ {days} วัน · {perDay}/วัน',
    zh: '{days} 天共 {total} · {perDay}/天'
  },
  card_deposit: { en: 'Deposit {sum}', ru: 'Залог {sum}', th: 'มัดจำ {sum}', zh: '押金 {sum}' },
  want_this: { en: '✅ I want this one', ru: '✅ Хочу этот', th: '✅ เอาคันนี้', zh: '✅ 就要这辆' },
  /* Перед заявкой: доставка или сам заберёт в офисе и примерное время — менеджер подготовит технику */
  when_ask: {
    en: 'Almost done! How would you like to get it{day}: delivery (where and at about what time) or will you pick it up at our office (at about what time)?\nTap a button or just write, e.g. “delivery to the hotel in Patong at 2 pm”.',
    ru: 'Почти готово! Как вам удобнее получить транспорт{day}: доставка (куда и примерно к какому времени) или заберёте сами в нашем офисе (во сколько примерно приедете)?\nНажмите кнопку или напишите, например: «доставка в отель в Патонге к 14:00».',
    th: 'เกือบเรียบร้อยแล้วค่ะ! สะดวกรับรถแบบไหนคะ{day}: ให้จัดส่ง (ที่ไหน ประมาณกี่โมง) หรือมารับเองที่ออฟฟิศ (ประมาณกี่โมง)?\nกดปุ่มหรือพิมพ์ได้เลย เช่น “ส่งที่โรงแรมในป่าตอง 14:00 น.”',
    zh: '快好了！您想怎么取车{day}：送车上门（送到哪里、大概几点），还是到我们门店自取（大概几点到）？\n点按钮或直接写，例如：“送到芭东的酒店，14:00”。'
  },
  when_day: { en: ' on {date}', ru: ' {date}', th: ' วันที่ {date}', zh: '（{date}）' },
  when_delivery: { en: '🚚 Delivery', ru: '🚚 Доставка', th: '🚚 จัดส่ง', zh: '🚚 送车上门' },
  when_pickup: { en: '🏢 Pick up at the office', ru: '🏢 Заберу в офисе', th: '🏢 รับเองที่ออฟฟิศ', zh: '🏢 到门店自取' },
  when_ask_delivery: {
    en: 'Where and at about what time should we deliver it? For example: “Andaman hotel, Patong, around 2 pm”.',
    ru: 'Куда и примерно к какому времени привезти? Например: «отель Andaman, Патонг, к 14:00».',
    th: 'ให้จัดส่งที่ไหน และประมาณกี่โมงคะ? เช่น “โรงแรม Andaman ป่าตอง ประมาณ 14:00 น.”',
    zh: '送到哪里、大概几点？例如：“芭东 Andaman 酒店，14:00 左右”。'
  },
  when_ask_pickup: {
    en: 'At about what time will you come to our office? For example: “around 11 am”.',
    ru: 'Во сколько примерно приедете к нам в офис? Например: «около 11:00».',
    th: 'ประมาณกี่โมงจะมาที่ออฟฟิศคะ? เช่น “ประมาณ 11:00 น.”',
    zh: '您大概几点到我们门店？例如：“11 点左右”。'
  },
  /* Куда привезти, клиент уже сказал — осталось время */
  when_ask_time: {
    en: 'And at about what time? For example: “around 2 pm”.',
    ru: 'И примерно к какому времени? Например: «к 14:00».',
    th: 'แล้วประมาณกี่โมงคะ? เช่น “ประมาณ 14:00 น.”',
    zh: '大概几点？例如：“14:00 左右”。'
  },
  when_line_delivery: { en: '🚚 Delivery: {time}', ru: '🚚 Доставка: {time}', th: '🚚 จัดส่ง: {time}', zh: '🚚 送车上门：{time}' },
  when_line_pickup: { en: '🏢 Pick-up at the office: {time}', ru: '🏢 Заберёте в офисе: {time}', th: '🏢 รับเองที่ออฟฟิศ: {time}', zh: '🏢 门店自取：{time}' },
  when_line: { en: '🕒 {time}', ru: '🕒 {time}', th: '🕒 {time}', zh: '🕒 {time}' },
  /* Подтверждение заявки клиентом: без «Да» заявка менеджерам не уходит */
  confirm_title: {
    en: 'Please check the request for the manager:',
    ru: 'Проверьте, пожалуйста, заявку для менеджера:',
    th: 'กรุณาตรวจสอบคำขอก่อนส่งให้เจ้าหน้าที่ค่ะ:',
    zh: '请核对要发给客服的申请：'
  },
  /* Карточку клиент уже видел — показываем только то, что поменялось */
  confirm_changed: { en: 'Updated ✅', ru: 'Поменял ✅', th: 'แก้ไขแล้วค่ะ ✅', zh: '已修改 ✅' },
  confirm_period: { en: '{period} ({days} days)', ru: '{period} ({days} дн.)', th: '{period} ({days} วัน)', zh: '{period}（{days}天）' },
  confirm_any_model: { en: 'the manager will pick a model', ru: 'модель подберёт менеджер', th: 'เจ้าหน้าที่จะช่วยเลือกรุ่นให้', zh: '车型由客服挑选' },
  confirm_ask: {
    en: 'Is everything correct? Shall I send it to a manager?',
    ru: 'Всё верно? Отправляю менеджеру?',
    th: 'ถูกต้องไหมคะ? ส่งให้เจ้าหน้าที่เลยไหมคะ?',
    zh: '信息正确吗？要发给客服吗？'
  },
  confirm_yes: { en: '✅ Yes, send', ru: '✅ Да, отправить', th: '✅ ใช่ ส่งเลย', zh: '✅ 是的，发送' },
  confirm_edit: { en: '✏️ Change', ru: '✏️ Изменить', th: '✏️ แก้ไข', zh: '✏️ 修改' },
  confirm_manager: { en: '🙋 Talk to a manager', ru: '🙋 Позвать менеджера', th: '🙋 คุยกับผู้จัดการ', zh: '🙋 联系经理' },
  confirm_has_open: {
    en: 'You already have request #{id}: {what}.',
    ru: 'У вас уже есть заявка #{id}: {what}.',
    th: 'คุณมีคำขอ #{id} อยู่แล้ว: {what}',
    zh: '您已有申请 #{id}：{what}。'
  },
  confirm_ask_open: {
    en: 'Replace it with this one, or do you need one more?',
    ru: 'Заменить её на эту или нужна ещё одна?',
    th: 'ต้องการแทนที่คำขอเดิม หรือต้องการเพิ่มอีกคันคะ?',
    zh: '要用这个替换原申请，还是再加一辆？'
  },
  confirm_replace: { en: '🔄 Replace in #{id}', ru: '🔄 Заменить в #{id}', th: '🔄 แทนที่ใน #{id}', zh: '🔄 替换 #{id}' },
  confirm_another: { en: '➕ I need one more', ru: '➕ Нужна ещё одна', th: '➕ ต้องการอีกคัน', zh: '➕ 再要一辆' },
  confirm_edit_ask: {
    en: 'Sure! Tell me what to change: another model, the dates or the vehicle type.',
    ru: 'Хорошо! Напишите, что поменять: другую модель, даты или вид транспорта.',
    th: 'ได้เลยค่ะ! บอกได้เลยว่าต้องการเปลี่ยนอะไร: รุ่นอื่น วันที่ หรือประเภทรถ',
    zh: '好的！请告诉我要修改什么：换车型、日期还是车辆类型。'
  },
  request_updated_title: {
    en: 'Request #{id} updated!',
    ru: 'Заявка #{id} обновлена!',
    th: 'อัปเดตคำขอ #{id} แล้ว!',
    zh: '申请 #{id} 已更新！'
  },
  request_exists: {
    en: 'This request is already with a manager — #{id}: {what}. They will contact you 👍',
    ru: 'Эта заявка уже у менеджера — #{id}: {what}. Менеджер свяжется с вами 👍',
    th: 'คำขอนี้อยู่กับเจ้าหน้าที่แล้ว — #{id}: {what} เจ้าหน้าที่จะติดต่อกลับค่ะ 👍',
    zh: '该申请已在客服处 — #{id}：{what}。客服会联系您 👍'
  },
  pick_more: {
    en: 'Which one do you like? Or should I show something else?',
    ru: 'Какой нравится? Или показать что-то ещё?',
    th: 'ชอบคันไหนคะ? หรือให้แนะนำรุ่นอื่นเพิ่มไหมคะ?',
    zh: '您喜欢哪一辆？还是再给您看看别的？'
  },
  /* WhatsApp: под фото с номерами 1️⃣ 2️⃣ 3️⃣ — как выбрать без кнопок */
  pick_reply_hint: {
    en: 'To choose, write the number ({nums}) or reply to the photo 👆',
    ru: 'Чтобы выбрать, напишите номер ({nums}) или ответьте на фото 👆',
    th: 'เลือกได้โดยพิมพ์หมายเลข ({nums}) หรือตอบกลับที่รูปค่ะ 👆',
    zh: '回复编号（{nums}）或直接回复那张照片即可选择 👆'
  },
  /* «Хочу этот», а показано несколько — бот не угадывает, а уточняет */
  pick_which: {
    en: 'Just to be sure — which one did you choose?',
    ru: 'Уточните, пожалуйста, какой вариант вы выбрали?',
    th: 'ขอยืนยันอีกครั้งนะคะ เลือกคันไหนคะ?',
    zh: '想确认一下——您选的是哪一辆？'
  },
  or: { en: 'or', ru: 'или', th: 'หรือ', zh: '或' },
  no_photos: {
    en: 'More photos of every model are on our website https://jetmobility.org/',
    ru: 'Больше фото каждой модели — на нашем сайте https://jetmobility.org/',
    th: 'รูปเพิ่มเติมของทุกรุ่นอยู่บนเว็บไซต์ https://jetmobility.org/ ค่ะ',
    zh: '每款车的更多照片请看我们的网站 https://jetmobility.org/'
  },
  manager_taken: {
    en: '👋 Manager {name} is handling your request #{id}. We\'ll contact you soon!',
    ru: '👋 Вашей заявкой #{id} занимается менеджер {name}. Скоро свяжемся с вами!',
    th: '👋 เจ้าหน้าที่ {name} กำลังดูแลคำขอ #{id} ของคุณ จะติดต่อกลับเร็วๆ นี้ค่ะ',
    zh: '👋 客服 {name} 正在处理您的申请 #{id}，我们会尽快联系您！'
  },
  // Заявку передали другому сотруднику (портал, «Передать») — переписка та же
  manager_handover: {
    en: '👋 Manager {name} is now handling your request #{id}. The whole conversation is kept — just write here.',
    ru: '👋 Теперь вашей заявкой #{id} занимается менеджер {name}. Вся переписка сохранена — пишите сюда же.',
    th: '👋 ตอนนี้เจ้าหน้าที่ {name} ดูแลคำขอ #{id} ของคุณแล้วค่ะ ข้อความทั้งหมดยังอยู่ครบ — พิมพ์ที่นี่ได้เลยค่ะ',
    zh: '👋 现在由客服 {name} 负责您的申请 #{id}。聊天记录都已保留——请直接在这里留言。'
  },
  manager_handover_question: {
    en: '👋 Manager {name} is now handling your question. The whole conversation is kept — just write here.',
    ru: '👋 Теперь вашим вопросом занимается менеджер {name}. Вся переписка сохранена — пишите сюда же.',
    th: '👋 ตอนนี้เจ้าหน้าที่ {name} ดูแลคำถามของคุณแล้วค่ะ ข้อความทั้งหมดยังอยู่ครบ — พิมพ์ที่นี่ได้เลยค่ะ',
    zh: '👋 现在由客服 {name} 负责您的问题。聊天记录都已保留——请直接在这里留言。'
  }
};

export function normalizeLanguage(lang) {
  return LANGUAGES[lang] ? lang : DEFAULT_LANGUAGE;
}

export function t(lang, key, params = {}) {
  const entry = TEXTS[key];
  if (!entry) return key;
  const template = entry[normalizeLanguage(lang)] ?? entry[DEFAULT_LANGUAGE];
  return template.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match));
}
