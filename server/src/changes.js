/**
 * ============================================================================
 * 🧠 Журнал изменений системы (решение владельца 26.12: «что она поменяла… и к чему это привело»)
 * ============================================================================
 * Только данные. Портал показывает их в «Настройки → 🧠 Обучение» и сам считает, что стало с ошибками (learningHistory.js).
 *
 * КАК ДОБАВИТЬ. Поменяли правило чтения отчётов, правило Аналитика или расчёт денег — допишите строку в КОНЕЦ CHANGES в том же
 * коммите. version и at не нужны: сервер сам запомнит, с какой версией строка появилась. Перевод title и note — в tr.en.js и
 * tr.th.js (проверяет test/learningHistory.test.js).
 *   key     своё имя, больше не менять;
 *   kind    code — правило в коде, analyst — правило Аналитика;
 *   title   что изменилось, простыми словами, без имён и телефонов;
 *   metric  на что смотреть:
 *             library      сколько проверенных отчётов новая версия читает с ошибкой — до и после;
 *             uncertainty  неуверенность данных в батах: накануне и в день изменения (влияют и ответы людей);
 *             actions      решения Аналитика по правилам rules: сколько сделал и сколько отменили;
 *             inbox        сколько сообщений сервер доделал после перезапусков;
 *   topics  о чём (kind, plate, parts, dates, rent, deposit, delivery, km) и hint — пояснение для «По темам»;
 *   note    пояснение к итогу; look: true — стало больше ошибок, но причину надо разобрать, а не винить правило.
 * ============================================================================
 */

/**
 * Прошлое: сколько из 392 проверенных отчётов читали с ошибкой прежние версии кода. Посчитано 26.12.2026 на копии базы:
 * каждая старая версия разбора прочла одни и те же отчёты. topics — отчётов с ошибкой по темам, typo — номера, которых нет
 * в самом тексте (опечатка автора)
 */
export const PAST_TOTAL = 392;
export const PAST_RUNS = [
  { version: 'cc4eaa3', at: '2026-11-14T09:06:00.000Z', bad: 59, typo: 9, topics: { dates: 24, kind: 2, rent: 6, parts: 5, plate: 16, deposit: 17, delivery: 7, km: 1 } },
  { version: 'f2bca1b', at: '2026-11-22T09:55:00.000Z', bad: 52, typo: 9, topics: { dates: 24, kind: 2, rent: 6, parts: 5, plate: 16, deposit: 7, delivery: 7, km: 1 } },
  { version: 'fd87bfa', at: '2026-12-17T09:54:00.000Z', bad: 51, typo: 9, topics: { dates: 22, kind: 2, rent: 6, parts: 5, plate: 16, deposit: 7, delivery: 7, km: 1 } },
  { version: '9e5ff44', at: '2026-12-24T07:01:00.000Z', bad: 48, typo: 9, topics: { dates: 22, kind: 2, rent: 4, parts: 3, plate: 14, deposit: 5, delivery: 5, km: 1 } },
  { version: '873b482', at: '2026-12-24T08:44:00.000Z', bad: 39, typo: 9, topics: { dates: 11, kind: 2, rent: 4, parts: 3, plate: 14, deposit: 4, delivery: 5, km: 1 } },
  { version: 'fb01a31', at: '2026-12-24T11:11:00.000Z', bad: 36, typo: 9, topics: { dates: 11, kind: 1, rent: 4, parts: 3, plate: 15, deposit: 4, delivery: 2, km: 1 } },
  { version: '5dac913', at: '2026-12-25T07:00:00.000Z', bad: 39, typo: 9, topics: { dates: 11, kind: 1, rent: 3, parts: 3, plate: 18, deposit: 4, delivery: 2, km: 1 } },
  { version: '0c22476', at: '2026-12-25T11:53:00.000Z', bad: 38, typo: 9, topics: { dates: 11, kind: 1, rent: 3, parts: 3, plate: 17, deposit: 4, delivery: 2, km: 1 } },
  { version: '9b3b3a9', at: '2026-12-25T12:28:00.000Z', bad: 33, typo: 9, topics: { dates: 8, kind: 1, plate: 17, deposit: 4, delivery: 2, km: 1 } }
];

export const CHANGES = [
  { key: 'euro', version: 'f2bca1b', at: '2026-11-22T09:55:00.000Z', kind: 'code', metric: 'library', title: 'Суммы в евро, топливо и пробег второй машины', topics: { deposit: 'суммы в евро' } },
  { key: 'group-first', at: '2026-12-13T05:14:00.000Z', kind: 'analyst', metric: 'actions', rules: ['group_over_ws'], title: 'Свежий отчёт группы важнее старой записи Автопроката' },
  { key: 'twins', at: '2026-12-14T11:41:00.000Z', kind: 'analyst', metric: 'actions', rules: ['twin_near', 'twin_cur', 'twin_sum'], title: 'Одни и те же деньги у группы и у бухгалтера — одна запись' },
  { key: 'refund-return', at: '2026-12-16T06:50:00.000Z', kind: 'code', metric: 'uncertainty', title: 'Возврат залога = машина вернулась' },
  { key: 'plate-dates', version: 'fd87bfa', at: '2026-12-17T09:54:00.000Z', kind: 'code', metric: 'library', title: 'Несколько машин в отчёте: у каждой свои даты', topics: { dates: 'даты по каждой машине' } },
  { key: 'asks-group', at: '2026-12-22T14:01:00.000Z', kind: 'analyst', metric: 'uncertainty', title: 'Аналитик сам спрашивает в группе и вносит ответ' },
  { key: 'second-car', version: '9e5ff44', at: '2026-12-24T07:01:00.000Z', kind: 'code', metric: 'library', title: 'Вторая машина под чертой — отдельный заказ', topics: { deposit: 'деньги у каждой машины свои' } },
  { key: 'money-asks', at: '2026-12-24T07:44:00.000Z', kind: 'code', metric: 'uncertainty', title: 'Денежные вопросы — бухгалтеру, сравнение сумм без двойного счёта' },
  { key: 'dates-sense', version: '873b482', at: '2026-12-24T08:44:00.000Z', kind: 'code', metric: 'library', title: 'Даты: разные записи дней и месяцев, проверка здравого смысла', topics: { dates: 'разные записи дней и месяцев' } },
  { key: 'two-labels', version: 'fb01a31', at: '2026-12-24T11:11:00.000Z', kind: 'code', metric: 'library', title: 'Залог и доставка в одной строке', topics: { delivery: 'две подписи в одной строке' } },
  { key: 'fix-by-text', at: '2026-12-24T11:11:00.000Z', kind: 'analyst', metric: 'actions', rules: ['obs_text'], title: 'Аналитик сам исправляет то, что уже написано в отчёте' },
  { key: 'unissued', at: '2026-12-25T07:00:00.000Z', kind: 'analyst', metric: 'actions', rules: ['booking_unissued'], title: 'Аналитик сам закрывает невыданные брони', note: 'исправлено в тот же день: сначала сверка с Автопрокатом' },
  { key: 'courier-note', version: '5dac913', at: '2026-12-25T07:00:00.000Z', kind: 'code', metric: 'library', title: 'Номер из примечания курьеру — не машина брони', look: true, note: 'в 3 старых записях остался лишний номер' },
  { key: 'changed-from', version: '0c22476', at: '2026-12-25T11:53:00.000Z', kind: 'code', metric: 'library', title: '«changed from #…» в отчёте — это пересадка', topics: { plate: 'пересадка «changed from #…»' } },
  { key: 'swaps', version: '9b3b3a9', at: '2026-12-25T12:28:00.000Z', kind: 'code', metric: 'library', title: 'Бронь с пересадками читается по частям, «1 month» — это аренда', topics: { rent: '«1 month: 12,500 thb»', parts: 'пересадки внутри одной брони', dates: 'даты по частям брони' } },
  { key: 'inbox', kind: 'code', metric: 'inbox', title: 'Сообщения не теряются, когда сервер перезапускается' },
  { key: 'dates-request', kind: 'analyst', metric: 'actions', rules: ['date_typo'], title: 'Невозможные даты Аналитик берёт из заявки и переписки клиента', note: 'дат там нет — спрашивает в группе и предлагает только возможные варианты' },
  { key: 'rub-account', kind: 'code', metric: 'uncertainty', title: 'Перевод в рублях — сразу на счёт «Алексей рубли», без вопроса' },
  { key: 'car-by-model', kind: 'analyst', metric: 'actions', rules: ['plate_model', 'plate_typo'], title: 'Машину узнаём по номеру, модели и цвету: «серая адвшка»', note: 'названия — по-русски и по-английски, с пробелами и перепутанными буквами' },
  { key: 'car-colour', kind: 'analyst', metric: 'actions', rules: ['photo_colour'], title: 'Цвет машины Аналитик читает с фото и вносит в карточку' },
  { key: 'only-model', kind: 'analyst', metric: 'actions', rules: ['plate_typo'], title: 'Номера нет в парке, а такая модель одна — Аналитик ставит эту машину сам', note: 'автор ответил номером машины — записывает сразу и второй раз не спрашивает' },
  { key: 'replaced', kind: 'analyst', metric: 'actions', rules: ['replaced'], title: 'Бухгалтер внёс сумму заново — старая запись не считается', note: 'старую строку он убрал из Daily Report; запись остаётся в «Финансах» с пометкой «заменена»' },
  { key: 'deposit-currency', kind: 'code', metric: 'uncertainty', title: 'Залог в долларах сверяется в долларах, а ещё не полученный по брони — ни с чем' },
  { key: 'photo-km', kind: 'analyst', metric: 'actions', rules: ['photo_km'], title: 'Пробег с фото: немного больше — Аналитик ставит сам, скачок или меньше — спрашивает', note: 'панель соседней машины, попавшую в чужой отчёт, узнаёт и не спрашивает' },
  { key: 'debt-rent', kind: 'code', metric: 'uncertainty', title: 'Долг клиента — по каждой аренде', note: 'оплата следующего клиента чужой долг больше не закрывает, часть оплаты — уменьшает' },
  { key: 'head-typos', kind: 'code', metric: 'library', title: 'Отчёты с опечатками, лишними пробелами и пропущенными буквами читаются верно', topics: { kind: 'опечатки в первой строке' } },
  { key: 'cancel-report', kind: 'analyst', metric: 'actions', rules: ['book_answer'], title: '«Booking cancelled» в группе — отмена, а не новая бронь: Аналитик сам снимает бронь клиента', note: 'подходят несколько броней — один вопрос со списком; условие «если клиент отменит» отменой не считается' },
  { key: 'no-dates', kind: 'code', metric: 'uncertainty', title: 'Бронь без дат не занимает машину', note: 'спрашивает только даты' },
  { key: 'other-event', kind: 'code', metric: 'library', title: 'Незнакомое событие в группе — не бронь: вопрос автору простыми словами и строка в «Система этого ещё не умеет»' },
  { key: 'prepay-cashbook', kind: 'code', metric: 'uncertainty', title: 'Предоплату брони ищем и в кассе Автопроката, прежде чем спрашивать бухгалтера' },
  { key: 'prepay-kept', kind: 'code', metric: 'uncertainty', title: 'Предоплата отменённой брони, которая осталась у нас, сама попадает в выручку в день отмены', note: 'из группы, портала, записей бухгалтера и кассы Автопроката — один раз; перенос на другую машину и возврат выручкой не считаются' },
  { key: 'better-sum', kind: 'code', metric: 'library', title: 'Проверка новой версии не принимает верное чтение за ошибку', note: 'сумма есть в самом отчёте, а раньше была не понята — это улучшение' },
  { key: 'status-stored', kind: 'code', metric: 'uncertainty', title: 'Ответ «Верно: Автопрокат» записывается в портал — как ремонт или возврат', note: 'без Автопроката статус машины не потеряется; версии сравниваем только по порталу и группе' },
  { key: 'correction', kind: 'analyst', metric: 'actions', rules: ['plate_typo'], title: '«Correction» и номер: код сам исправляет номер в отчёте, а если он уже верный — молчит', note: 'ответ на альбом фото — это ответ на отчёт с этими фото; понимает опечатки, русский и английский' },
  { key: 'ask-guard', kind: 'code', metric: 'uncertainty', title: 'Перед вопросом код ищет ответ в сообщении, в исходном отчёте и в портале', note: 'вопрос с непонятным текстом людям не уходит, а попадает в этот список ошибок' },
  { key: 'rest-delivery', kind: 'code', metric: 'uncertainty', title: 'Доставка попадает в выручку, даже если остаток записан как «Rent + delivery»' },
  { key: 'swap-terms', kind: 'code', metric: 'uncertainty', title: 'Пересадка: новая машина получает срок и клиента прежней аренды', note: 'запланированное комбо это не трогает: там срок берётся из брони второй машины' },
  { key: 'swap-service', kind: 'analyst', metric: 'actions', rules: ['swap_service', 'swap_back'], title: '«Поменяем после сервиса»: первую машину Аналитик сам ставит в ремонт', note: 'клиента вернули на неё — ремонт закрывается сам; понимает опечатки, русский и английский' },
  { key: 'swap-booked', kind: 'code', metric: 'uncertainty', title: 'Пересадили на машину, которую ждёт другой клиент, — сразу предупреждение в «Обзоре»', note: 'в вопросе группе первый вариант — вернуть клиента на его машину' },
  { key: 'booked-together', kind: 'analyst', metric: 'actions', rules: ['booking_moved'], title: 'Клиент забронировал несколько машин сразу — его брони больше не «переезжают»', note: 'раньше Аналитик мог сам снять одну из таких броней как перенесённую' },
  { key: 'asked-once', kind: 'code', metric: 'uncertainty', title: 'Бухгалтера второй раз не спрашиваем, если портал только пересчитал свои суммы' },
  { key: 'two-orders', kind: 'code', metric: 'library', title: 'Отчёт на две машины: у каждой свои даты и своя сумма', note: 'аренда, которую выдадут позже, — предоплата, выручкой станет в день её выдачи; номер второй машины код берёт из её брони' },
  { key: 'one-rent', kind: 'analyst', metric: 'actions', rules: ['same_rent'], title: '«Booking» и «Rented» одного клиента на ту же машину и дни — одна аренда', note: 'ответ на вопрос больше не делает из брони вторую выдачу; ночная проверка сама убирает повтор' },
  { key: 'rub-rent', kind: 'code', metric: 'uncertainty', title: 'Аренду, которую бухгалтер записала в рублях, портал узнаёт по сумме в рублях', note: 'курс у бухгалтера и в отчёте разный — раньше такая аренда могла посчитаться дважды; повтор предоплаты за заказ на две машины тоже считается один раз' },
  { key: 'not-a-name', kind: 'code', metric: 'uncertainty', title: '«Collect», «receive» и другие служебные слова — не имя сотрудника', note: 'деньги на руках не записываются на несуществующего человека, даже если слово написано с опечаткой' },
  { key: 'request-source', kind: 'code', metric: 'uncertainty', title: 'Заявка из переписки всегда получает источник клиента', note: 'раньше вопрос менеджеру создавался без него; сайт узнаём и по тексту кнопки, если метку стёрли' },
  { key: 'two-sites', kind: 'code', metric: 'uncertainty', title: 'Два сайта: по каждой аренде видно, откуда клиент', note: 'неизвестные считаем будто с kokoncar.com — раньше времени «можно отключать» портал не скажет' },
  { key: 'model-specs', kind: 'code', metric: 'uncertainty', title: 'Описание модели сверяется с проверенными данными: сила мотора, объём, гибрид', note: 'неверное число портал больше не сохраняет молча, а переспрашивает: эти слова бот называет клиентам' },
  { key: 'term-days', kind: 'code', metric: 'library', title: 'Срок «Day: 2» или «1 month» без даты возврата: дату считает код', note: '«From … To …» в одной строке — тоже две даты; срока или даты нет — не выдумываем', topics: { dates: 'срок днями — дату возврата считает код' } },
  { key: 'swap-line', kind: 'code', metric: 'library', title: '«Change» между двумя машинами (и «Chenge», «Замена») — пересадка: у каждой свои дни', note: 'сумма аренды и залог — одни на всю аренду, вторая машина их не удваивает', topics: { parts: '«Change» между машинами — у каждой свои дни' } },
  { key: 'pick-up', kind: 'code', metric: 'library', title: '«Pick up at 11:00» без слова «To» — задание забрать машину, а не переписка', note: 'если там уже топливо, пробег и «Returned», это возврат; «Pick up: 500» — цена, не задание', topics: { kind: '«Pick up» без «To» — задание забрать машину' } },
  { key: 'own-money', kind: 'code', metric: 'uncertainty', title: '«Заплатил из своих денег» — расход, а не переписка: портал спросит бухгалтера, если его ещё нет', note: 'узнаёт с опечатками, по-русски и по-английски; деньги клиента и планы расходом не считает' },
  { key: 'misread-list', kind: 'code', metric: 'uncertainty', title: 'Неверно прочитанные отчёты недели — списком в «🧠 Обучении», а не задачей людям', note: 'по списку правим код; Кадровик больше не ставит админу задачу каждую неделю' },
  { key: 'deposit-moved', kind: 'code', metric: 'library', title: 'Залог «перенесён на …#номер»: машина из этой фразы аренду не получает', note: 'деньги аренды остаются у машины, которую выдали; понимает русский, английский и опечатки' },
  { key: 'deposit-back', kind: 'code', metric: 'uncertainty', title: '«Vehicle buy/deposit» по номеру, за который брали залог, — возврат залога, а не покупка', note: 'в расчёте машины такой возврат больше не расход' },
  { key: 'swap-money', kind: 'code', metric: 'uncertainty', title: 'Клиент пересел на другую машину: аренда делится между машинами по дням', note: 'вернули на первую — дни возвращаются ей; доплата в отчёте о пересадке больше не теряется' },
  { key: 'rent-of-deposit', kind: 'code', metric: 'uncertainty', title: 'Аренда, которую зачли из залога, попадает в расчёт машины', note: '«Extension 2 days from deposit» — доход, сам залог доходом не считается' },
  { key: 'price-day', kind: 'code', metric: 'uncertainty', title: 'Лишний или пропущенный ноль: ночью портал сравнивает цену за день с обычной у этой машины', note: 'разница в шесть раз и больше попадает в этот список; людям портал о ней не пишет' },
  { key: 'cash-fix', kind: 'code', metric: 'uncertainty', title: 'Исправленная сумма кассы не вернётся с новым файлом', note: 'портал помнит поправку и ставит её после каждой загрузки' },
  { key: 'plate-twins', kind: 'analyst', metric: 'actions', rules: ['plate_typo'], title: 'Две машины с одинаковыми цифрами номера: код различает их по модели и буквам', note: 'понимает опечатки, русский и английский; модели в отчёте нет — Аналитик коротко спросит автора' }
];
