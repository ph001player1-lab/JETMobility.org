/**
 * ============================================================================
 * 🔎 Аналитик в «Обзоре» (решение владельца 13.12)
 * ============================================================================
 * Под каждым предупреждением «Обзора» — строка: что о нём думает Аналитик. Цель Аналитика — свести
 * предупреждения к нулю сверкой данных (портал, рабочая группа, финансовая группа, Автопрокат).
 * Состояния строки:
 *  - waiting — ждёт вашего ответа (вопрос во вкладке «🔎 Аналитик»; владелец и админ открывают карточку окном);
 *  - asked   — спросил в рабочей группе, ждёт ответа;
 *  - planned — сделал бы сам, но включён пробный режим: нужно «Применить»;
 *  - fixed   — исправил сам за последние 24 часа (владелец и админ могут «Отменить»);
 *  - thinks  — разбирается по своим правилам (когда и что сделает);
 *  - needs   — пока не сверяет сам: что нужно, чтобы предупреждение ушло.
 * Менеджер видит только текст, без кнопок. Текст — на языке портала (en / ru / th; my — как en).
 * ============================================================================
 */
import * as db from './db.js';
import { plateKey, portalSnapshotNow } from './fleet.js';
import { statusOptions, bestKey } from './analystStatus.js';
import { moneyWhat } from './analystMoney.js';
import { docAskList, EARLY_DAYS, ASK_DAYS, TAX_PER_DAY, addDays } from './analystDocs.js';
import { analystTasks } from './analyst.js';
import { WORK_TO_H } from './util.js';
import { accountantOn } from './ownerAsk.js';

const FIXED_MS = 24 * 3600000;
const NO_ANSWER_SHOW_MS = 3 * 24 * 3600000;   // «без ответа после напоминания» — в «Обзоре» 3 дня
const BKK_MS = 7 * 3600000;

const q = {
  hyps: db.raw.prepare("SELECT id, kind, rule, target, data, confidence FROM analyst_hypotheses WHERE state = 'open' ORDER BY id"),
  planned: db.raw.prepare("SELECT id, kind, rule, target, data, confidence FROM analyst_actions WHERE state = 'planned' ORDER BY id"),
  fixed: db.raw.prepare("SELECT id, kind, rule, target, data, confidence, applied_at FROM analyst_actions WHERE state = 'applied' AND applied_at > ? ORDER BY applied_at DESC"),
  // Заданные, в очереди и «без ответа после напоминания» за последние дни (решение 22.12)
  asked: db.raw.prepare(`SELECT id, key, plate, state, at, asked_at, deal, data FROM analyst_questions
    WHERE state IN ('queued', 'asked') OR (state = 'expired' AND at >= ? AND instr(data, '"noAnswer":true') > 0) ORDER BY id DESC`),
  fleetNo: db.raw.prepare("SELECT id, kind, rule, target, data, confidence FROM analyst_hypotheses WHERE kind = 'fleet' AND state = 'no' ORDER BY id DESC LIMIT 200"),
  taxQueued: db.raw.prepare("SELECT plate FROM analyst_questions WHERE state = 'queued' AND key LIKE 'tax:%' ORDER BY id"),
  taxAsked: db.raw.prepare("SELECT COUNT(*) AS n FROM analyst_questions WHERE key LIKE 'tax:%' AND asked_at >= ?")
};

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };

/* ------------------------------------------------------------ Тексты */

const TEXTS = {
  ru: {
    waiting: '❓ ждёт вашего ответа: {what} · {pct}%', aiNo: ' · ИИ не согласен',
    asked: '💬 спросил в рабочей группе {at} — ждёт ответа', queued: '💬 спросит в рабочей группе (вопросы — с 10:00 до 19:00, с перерывом)',
    askedAcc: '💬 спросил бухгалтера в финансовой группе {at} — ждёт ответа', askedBoss: '💬 спросил админа в Telegram {at} — ждёт ответа', queuedBoss: '💬 спросит админа в Telegram (с 10:00 до 19:00, по одному)', queuedAcc: '💬 спросит бухгалтера в финансовой группе (с 10:00 до 19:00, с перерывом)',
    pinged: ' · напомнил', noAnswer: '⏳ без ответа: вопрос и напоминание — {at}',
    planned: '📝 предлагает: {what} · {pct}% — пробный режим, нужно «Применить»',
    fixed: '✅ исправил сам {at}: {what}',
    'st.free': 'свободна', 'st.service': 'в сервисе', 'st.rent': 'в аренде', 'st.reserve': 'бронь', 'st.none': 'брони нет',
    'st.two': 'две разные брони (вторая {x})', 'st.b_done': 'бронь {x} выполнена — клиент взял раньше', 'st.b_keep': 'верна бронь {x}, другая — дубль',
    'st.b_other': 'разные клиенты — нужна другая машина', 'st.b_none': 'брони нет — клиент отменил',
    'st.b_noshow': 'клиент брони {x} не пришёл — отменить бронь', 'st.b_moved': 'бронь {x} перенесли на {to} — отменить здесь', 'st.b_twin': 'бронь {x} записана дважды — это одна бронь', 'w.ovTwin': '{car}: бронь {x} была записана дважды, объединил в одну', 'st.b_swap': 'брони поменялись машинами: бронь {x} — на {to}', 'st.b_both': 'у клиента две машины — обе брони нужны ({to} тоже)',
    'st.b_to': 'перенести бронь {x} на {to}', 'st.b_combo': 'комбо: {to}, дальше эта машина', 'st.b_pick': 'другая машина — назовут номер', 'st.b_back': 'клиент вернётся на {to} до брони {x}',
    'st.b_cancel': 'клиент брони {x} отменил',
    'w.ovDone': '{car}: бронь {x} выполнена — тот же клиент взял раньше', 'w.ovMoved': '{car}: бронь {x} снята — клиент взял {to}',
    'w.ovOther': '{car}: бронь {x} — другой клиент, нужна другая машина (подберёт менеджер)',
    'w.ovSwap': '{car}: брони поменялись машинами — бронь {x} перенесена на {to}, как в Автопрокате', 'w.ovTo': '{car}: бронь {x} перенесена на {to} по ответу в группе', 'w.ovDropped': '{car}: бронь {x} отменена — клиент отменил (ответ в группе)', 'w.ovNoShow': '{car}: бронь {x} снята — клиент не пришёл',
    'w.bookMove': '{car}: бронь перенесена на {x}', 'w.bookPortal': '{car}: бронь {x} — даты верные', 'w.bookCancel': '{car}: бронь {x} снята — клиент отменил',
    from: 'с {x}', until: 'до {x}',
    'w.link': 'бронь {car} → заявка #{req}', 'w.linkNone': 'бронь {car} — к какой заявке?', 'w.merge': 'объединить заявки {list} в #{main}', 'w.merged': 'заявки {list} → #{main}, одна аренда',
    'w.field': '{car}: {field} = {value}', 'w.fieldAsk': '{car}: какое значение {field}?',
    'w.pay': 'деньги {what} → аренда {car}', 'w.payAsk': 'деньги {what} — к какой аренде?', 'w.expense': 'расход {what} → {car}', 'w.expenseAsk': 'расход {what} — на какую машину?',
    'w.replaced': '{what}: бухгалтер внёс заново {next} — старая запись не считается',
    'w.dupentry': '{what}: записано дважды — вторая запись не считается',
    'w.invpay': 'выплата инвестору {what} → {name}', 'w.invpayAsk': 'выплата инвестору {what} — кому?',
    'w.money': 'аренда {what}: какая сумма верна?', 'w.twin': '{what}: в портале и в отчёте группы — одни и те же деньги', 'w.twinAsk': '{what}: в портале и в отчёте группы — одни и те же деньги?', 'w.portal': '{car}: «Верно: портал»', 'w.rentUntil': '{car}: внёс дату возврата {date}, как в Автопрокате', 'w.svcDone': '{car}: ремонт снят с {at}', 'w.svcDoneRent': '{car}: ремонт снят с {at} — машину уже выдали клиенту и получили деньги',
    'h.needsCheck': '⏳ сверит группу, портал и Автопрокат через 3 рабочих часа после расхождения: уверен — исправит сам, нет — спросит вас',
    'h.wsExtended': '⏳ спросит в рабочей группе, продлили ли аренду; ответ «да» — внесёт продление',
    'h.rentNoDate': '❓ предложит внести дату возврата из Автопроката',
    'h.wsRentOnly': '❓ спросит в рабочей группе, кто брал и сколько заплатил, и внесёт аренду сам; можно быстрее — скриншотом',
    'h.notIssued': '⏳ сам ищет ответ в данных; не найдёт — на второй день в 12:00 спросит в рабочей группе, без ответа закроет бронь сам',
    'h.overdue': '⏳ спросит в рабочей группе, вернули ли технику — не раньше 12:00 следующего дня',
    'h.noPlate': '💬 спросит в рабочей группе, какая это машина (с 10:00 до 19:00), и впишет ответ в отчёт',
    'h.bookingOverlap': '⏳ через 3 рабочих часа сравнит клиентов: аренда — факт; тот же клиент — бронь выполнена, другой — найдёт бронь на другой машине или спросит вас, пришёл ли клиент брони',
    'h.bookingDates': '⏳ через 3 рабочих часа сверит с рабочей группой: сообщение группы совпало с Автопрокатом и оно новее — перенесёт бронь в портале сам, совпало с порталом — «Верно: портал»; не уверен — спросит вас',
    'tax.checked': 'проверил расходы «Налог» и «Страховка» и сообщения групп с {from} — продления не нашёл',
    'tax.today': 'спросит в рабочей группе сегодня (очередь: {pos}-я из {n})',
    'tax.queue': 'спросит в рабочей группе {date} (очередь: {pos}-я из {n})',
    'tax.later': 'если не найдёт — спросит в рабочей группе {date}',
    'tax.noAsk': 'вопросы в рабочей группе выключены в «Доступах»',
    'h.tax': '⏳ ищет продление: расход «Налог» или «Страховка» по машине, новая дата или фото документа в группах. Нашёл — внесёт сам (не уверен — спросит вас); ничего нет — спросит в рабочей группе (до 3 вопросов в день)',
    'h.fleetCard': '⏳ ищет машину в рабочей группе, в портале и Автопрокате и спросит вас, что сделать (сам карточки не правит)',
    'h.fleetSelf': '📌 вы ответили «по-другому» — поправьте карточку в «Парке» или в Автопрокате',
    'f.keep': '{car}: работает — внести в Автопрокат', 'f.same': '{car}: та же машина, что {other} в Автопрокате', 'f.archive': '{car}: техники больше нет — в архив',
    'f.add': '{car}: добавить карточку в «Парк»', 'f.wsfix': '{car}: внести госномер в Автопрокат', 'f.ignore': '{car}: техники нет — не показывать',
    'f.alias': '{car}: одна машина, названия разные', 'f.portal': '{car}: модель портала верна — исправить в Автопрокате', 'f.card': '{car}: неверна модель в портале', 'f.none': '{car}: что сделать?', 'f.change': '{car}: сменили госномер на {other}',
    'h.wsWait': '⏳ ждёт, пока внесут в Автопрокат, потом сверит',
    'h.unclear': '📌 не понял ответ в группе — ответьте понятнее или исправьте в портале',
    'h.followup': '📌 по ответу в группе нужно действие в портале',
    'h.reqLink': '⏳ ищет бронь для заявки по модели и датам: уверен — свяжет сам',
    'h.reqAnswer': '📌 ответить клиенту — дело менеджера, Аналитик клиентам не пишет',
    'h.plan': '📌 откройте вкладку «🔎 Аналитик» и нажмите «Применить»',
    'h.blacklist': '📌 проверьте клиента сами',
    'h.marketing': '📌 сайт и цены Аналитик пока не сверяет',
    'h.system': '📌 системное — Аналитик это не исправит, см. текст выше',
    'h.boss': '📌 решение владельца или админа',
    'w.platePick': '{car}: номера в отчёте от {at} не было — поставлен по модели, цвету и датам', 'w.plateFix': 'В отчёте от {at} исправлен номер: {was} → {car}',
    'w.dateBad': '{car}: в отчёте от {at} возврат раньше выдачи ({was}). Верно {list}?', 'w.dateTypo': '{car}: в отчёте от {at} ошибка в месяце? {was} → {now}', 'w.dateTypoFixed': '{car}: в отчёте от {at} исправлен месяц: {was} → {now}', 'w.obs': '{car}: запись Наблюдателя от {at} — исправить?', 'w.obsFixed': '{car}: запись Наблюдателя от {at} исправлена',
    'w.ownMoney': 'из своих заплатил(а) {who}',
    'w.cash': 'деньги {x} — внести в «Финансы»?', 'w.cashDone': 'деньги {x} внесены в «Финансы»',
    'a.repair_until': '{car}: ремонт до {x}', 'a.repair_done': '{car}: ремонт закончен', 'a.repair_back': '{car}: ремонт закончен — на неё пересадили клиента', 'a.repair_cost': '{car}: были ли затраты на ремонт?', 'a.service_book': '{car}: запись в сервисную книжку',
    'a.breakdown': '{car}: поломка у клиента — задача менеджеру (замена), потом механику', 'a.delivery': '{car}: доставка — задача курьеру',
    'a.repair_overlap': '{car}: ремонт задевает бронь — перенести бронь или сократить ремонт?', 'a.agent': '{car}: бронь от агента — какого?',
    'a.agentSet': '{car}: бронь от агента {x}',
    'h.repairNoDate': '⏳ ищет дату «до» в рабочей группе: нашёл — внесёт сам, нет — спросит механика в группе',
    'h.repairLate': '⏳ ищет «готово» в группе или оплаченную аренду после ремонта: нашёл — снимет ремонт сам; заявка в «🔧 Сервисе» закрыта или срок прошёл — с 12:00 следующего дня спросит механика',
    'h.repairOverlap': '⏳ ищет свободную машину той же модели или похожую и спросит вас: перенести бронь (задача менеджеру) или сократить ремонт',
    'h.agentAsk': '⏳ ищет агента по имени и телефону в отчёте: уверен — отметит сам, нет — спросит вас',
    'h.reqDone': '📌 по заявке уже есть бронь или аренда — Аналитик переведёт заявку на этот этап',
    'h.prices': '📌 цену вносят владелец или админ во вкладке «Прайс» — Аналитик цены сам не меняет',
    'h.website': '📌 на сайте не хватает того, что написано выше — внесите в «Парке» или «Прайсе»',
    'h.disc': '📌 скидка или предоплата вне правил компании — решают владелец или админ («Ок» / «Взять доплату»)',
    'h.agentPay': '📌 выплата агенту — задача финансисту, Аналитик деньги не переводит',
    'h.partsLate': '📌 механик отмечает в заказе «Пришло» или ставит новую дату — заказы запчастей Аналитик не меняет',
    'h.other': '📌 это нужно сделать человеку — Аналитик тут ничего не меняет, см. текст выше'
  },
  en: {
    waiting: '❓ waits for your answer: {what} · {pct}%', aiNo: ' · AI disagrees',
    asked: '💬 asked in the work group {at} — waiting for an answer', queued: '💬 will ask in the work group (questions 10:00–19:00, with breaks)',
    askedAcc: '💬 asked the accountant in the finance group {at} — waiting for an answer', askedBoss: '💬 asked the admin in Telegram {at} — waiting for an answer', queuedBoss: '💬 will ask the admin in Telegram (10:00–19:00, one at a time)', queuedAcc: '💬 will ask the accountant in the finance group (10:00–19:00, with breaks)',
    pinged: ' · reminded', noAnswer: '⏳ no answer: the question and a reminder — {at}',
    planned: '📝 proposes: {what} · {pct}% — trial mode, press «Apply»',
    fixed: '✅ fixed it {at}: {what}',
    'st.free': 'free', 'st.service': 'in service', 'st.rent': 'rented', 'st.reserve': 'booking', 'st.none': 'no booking',
    'st.two': 'two different bookings (the second one {x})', 'st.b_done': 'booking {x} is done — the client took it earlier', 'st.b_keep': 'booking {x} is right, the other one is a duplicate',
    'st.b_other': 'different clients — another vehicle is needed', 'st.b_none': 'no booking — the client cancelled',
    'st.b_noshow': 'the booking {x} client did not come — cancel the booking', 'st.b_moved': 'booking {x} moved to {to} — cancel it here', 'st.b_twin': 'booking {x} is written twice — it is one booking', 'w.ovTwin': '{car}: booking {x} was written twice, merged into one', 'st.b_swap': 'the bookings swapped vehicles: booking {x} goes to {to}', 'st.b_both': 'the client takes two vehicles — both bookings stay ({to} too)',
    'st.b_to': 'move booking {x} to {to}', 'st.b_combo': 'combo: {to}, then this vehicle', 'st.b_pick': 'another vehicle — they name the plate', 'st.b_back': 'the client goes back to {to} before the booking {x}',
    'st.b_cancel': 'the booking {x} client cancelled',
    'w.ovDone': '{car}: booking {x} done — the same client took it earlier', 'w.ovMoved': '{car}: booking {x} removed — the client took {to}',
    'w.ovOther': '{car}: booking {x} — another client, another vehicle is needed (the manager picks one)',
    'w.ovSwap': '{car}: the bookings swapped vehicles — booking {x} moved to {to}, as in Avtoprokat', 'w.ovTo': '{car}: booking {x} moved to {to} by the answer in the group', 'w.ovDropped': '{car}: booking {x} cancelled — the client cancelled (answer in the group)', 'w.ovNoShow': '{car}: booking {x} removed — the client did not come',
    'w.bookMove': '{car}: booking moved to {x}', 'w.bookPortal': '{car}: booking {x} — the dates are right', 'w.bookCancel': '{car}: booking {x} removed — the client cancelled',
    from: 'since {x}', until: 'until {x}',
    'w.link': 'booking {car} → request #{req}', 'w.linkNone': 'booking {car} — which request?', 'w.merge': 'merge requests {list} into #{main}', 'w.merged': 'requests {list} → #{main}, one rental',
    'w.field': '{car}: {field} = {value}', 'w.fieldAsk': '{car}: which {field}?',
    'w.pay': 'money {what} → rental {car}', 'w.payAsk': 'money {what} — which rental?', 'w.expense': 'expense {what} → {car}', 'w.expenseAsk': 'expense {what} — which vehicle?',
    'w.replaced': '{what}: the accountant entered it again as {next} — the old entry is not counted',
    'w.dupentry': '{what}: entered twice — the second entry is not counted',
    'w.invpay': 'payout to investor {what} → {name}', 'w.invpayAsk': 'payout to an investor {what} — to whom?',
    'w.money': 'rental {what}: which sum is right?', 'w.twin': '{what}: the portal entry and the group report are the same money', 'w.twinAsk': '{what}: are the portal entry and the group report the same money?', 'w.portal': '{car}: «Correct: portal»', 'w.rentUntil': '{car}: entered the return date {date}, as in Avtoprokat', 'w.svcDone': '{car}: repair ended at {at}', 'w.svcDoneRent': '{car}: repair ended at {at} — the vehicle is already with a client and paid',
    'h.needsCheck': '⏳ will check the group, portal and Avtoprokat 3 working hours after the mismatch: sure — fixes it, not sure — asks you',
    'h.wsExtended': '⏳ will ask the work group whether the rental was extended; «yes» — enters the extension',
    'h.rentNoDate': '❓ will offer to enter the return date from Avtoprokat',
    'h.wsRentOnly': '❓ will ask in the work group who rented it and how much was paid, and enter it; a screenshot is faster',
    'h.notIssued': '⏳ looks for the answer in the data; if not found, asks the work group on the second day at 12:00 and closes the booking itself without an answer',
    'h.overdue': '⏳ will ask the work group whether the vehicle was returned — not before 12:00 next day',
    'h.noPlate': '💬 will ask in the work group which vehicle it is (10:00–19:00) and add the answer to the report',
    'h.bookingOverlap': '⏳ after 3 working hours compares the clients: the rental is a fact; same client — booking done, another — finds the booking on another vehicle or asks you whether the booking client came',
    'h.bookingDates': '⏳ after 3 working hours checks the work group: the group message matches Avtoprokat and is newer — moves the portal booking itself, matches the portal — «Correct: portal»; not sure — asks you',
    'tax.checked': 'checked «Tax» and «Insurance» expenses and group messages since {from} — no renewal found',
    'tax.today': 'will ask in the work group today (queue: {pos} of {n})',
    'tax.queue': 'will ask in the work group on {date} (queue: {pos} of {n})',
    'tax.later': 'if nothing turns up — will ask in the work group on {date}',
    'tax.noAsk': 'work-group questions are off in «Access»',
    'h.tax': '⏳ looks for the renewal: a «Tax» or «Insurance» expense for the vehicle, a new date or a document photo in the groups. Found — enters it (not sure — asks you); nothing — asks in the work group (up to 3 questions a day)',
    'h.fleetCard': '⏳ looks for the vehicle in the work group, the portal and Avtoprokat and will ask you what to do (does not edit cards himself)',
    'h.fleetSelf': '📌 you answered «something else» — fix the card in «Fleet» or in Avtoprokat',
    'f.keep': '{car}: in use — add to Avtoprokat', 'f.same': '{car}: same vehicle as {other} in Avtoprokat', 'f.archive': '{car}: vehicle is gone — to the archive',
    'f.add': '{car}: add a card to «Fleet»', 'f.wsfix': '{car}: enter the plate in Avtoprokat', 'f.ignore': '{car}: vehicle is gone — hide it',
    'f.alias': '{car}: one vehicle, different names', 'f.portal': '{car}: portal model is right — fix Avtoprokat', 'f.card': '{car}: portal model is wrong', 'f.none': '{car}: what to do?', 'f.change': '{car}: new plate {other}',
    'h.wsWait': '⏳ waits until Avtoprokat is updated, then checks',
    'h.unclear': '📌 did not understand the group answer — answer clearer or fix it in the portal',
    'h.followup': '📌 the group answer needs an action in the portal',
    'h.reqLink': '⏳ looks for a booking for the request by model and dates: sure — links it',
    'h.reqAnswer': '📌 answering the client is the manager’s job, the Analyst does not write to clients',
    'h.plan': '📌 open the «🔎 Analyst» tab and press «Apply»',
    'h.blacklist': '📌 check the client yourself',
    'h.marketing': '📌 the Analyst does not check the website and prices yet',
    'h.system': '📌 system issue — the Analyst cannot fix it, see the text above',
    'h.boss': '📌 owner or admin decision',
    'w.platePick': '{car}: the report of {at} had no plate — set by model, colour and dates', 'w.plateFix': 'Plate fixed in the report of {at}: {was} → {car}',
    'w.dateBad': '{car}: the report of {at} has the return before the start ({was}). Is it {list}?', 'w.dateTypo': '{car}: wrong month in the report of {at}? {was} → {now}', 'w.dateTypoFixed': '{car}: month fixed in the report of {at}: {was} → {now}', 'w.obs': '{car}: Observer record of {at} — fix it?', 'w.obsFixed': '{car}: Observer record of {at} fixed',
    'w.ownMoney': '{who} paid from own money',
    'w.cash': 'money {x} — enter into «Finance»?', 'w.cashDone': 'money {x} entered into «Finance»',
    'a.repair_until': '{car}: repair until {x}', 'a.repair_done': '{car}: repair finished', 'a.repair_back': '{car}: repair finished — a client was moved to it', 'a.repair_cost': '{car}: were there repair costs?', 'a.service_book': '{car}: service book entry',
    'a.breakdown': '{car}: breakdown at the client — task to a manager (replacement), then to the mechanic', 'a.delivery': '{car}: delivery — task to a courier',
    'a.repair_overlap': '{car}: repair hits a booking — move the booking or shorten the repair?', 'a.agent': '{car}: booking from an agent — which one?',
    'a.agentSet': '{car}: booking from agent {x}',
    'h.repairNoDate': '⏳ looks for the «until» date in the work group: found — enters it, not found — asks the mechanic in the group',
    'h.repairLate': '⏳ looks for «ready» in the group or a paid rental after the repair: found — ends the repair; the «🔧 Service» job is closed or the date has passed — asks the mechanic from 12:00 the next day',
    'h.repairOverlap': '⏳ looks for a free vehicle of the same or a similar model and asks you: move the booking (task to a manager) or shorten the repair',
    'h.agentAsk': '⏳ looks for the agent by name and phone in the report: sure — marks it, not sure — asks you',
    'h.reqDone': '📌 the request already has a booking or rental — the Analyst moves the request to that stage',
    'h.prices': '📌 prices are entered by the owner or admin in «Price» — the Analyst does not change prices',
    'h.website': '📌 the website lacks what is written above — add it in «Fleet» or «Price»',
    'h.disc': '📌 a discount or prepayment outside the company rules — the owner or admin decides («OK» / «Take the difference»)',
    'h.agentPay': '📌 agent payout — a task for the finance person, the Analyst does not move money',
    'h.partsLate': '📌 the mechanic marks «Arrived» in the order or sets a new date — the Analyst does not change parts orders',
    'h.other': '📌 a person has to do this — the Analyst changes nothing here, see the text above'
  },
  th: {
    waiting: '❓ รอคำตอบของคุณ: {what} · {pct}%', aiNo: ' · AI ไม่เห็นด้วย',
    asked: '💬 ถามในกลุ่มงานแล้ว {at} — รอคำตอบ', queued: '💬 จะถามในกลุ่มงาน (10:00–19:00 มีช่วงพัก)',
    askedAcc: '💬 ถามฝ่ายบัญชีในกลุ่มการเงินแล้ว {at} — รอคำตอบ', askedBoss: '💬 ถามผู้ดูแลระบบใน Telegram แล้ว {at} — รอคำตอบ', queuedBoss: '💬 จะถามผู้ดูแลระบบใน Telegram (10:00–19:00 ทีละคำถาม)', queuedAcc: '💬 จะถามฝ่ายบัญชีในกลุ่มการเงิน (10:00–19:00 มีช่วงพัก)',
    pinged: ' · เตือนแล้ว', noAnswer: '⏳ ไม่มีคำตอบ: ถามแล้วและเตือนแล้ว — {at}',
    planned: '📝 เสนอ: {what} · {pct}% — โหมดทดลอง กด «ใช้»',
    fixed: '✅ แก้เองแล้ว {at}: {what}',
    'st.free': 'ว่าง', 'st.service': 'อยู่ในศูนย์บริการ', 'st.rent': 'ให้เช่าอยู่', 'st.reserve': 'จอง', 'st.none': 'ไม่มีการจอง',
    'st.two': 'การจองสองรายการ (รายการที่สอง {x})', 'st.b_done': 'การจอง {x} เสร็จแล้ว — ลูกค้ารับรถก่อน', 'st.b_keep': 'การจอง {x} ถูก อีกรายการซ้ำ',
    'st.b_other': 'ลูกค้าต่างกัน — ต้องใช้รถคันอื่น', 'st.b_none': 'ไม่มีการจอง — ลูกค้ายกเลิก',
    'st.b_noshow': 'ลูกค้าการจอง {x} ไม่มา — ยกเลิกการจอง', 'st.b_moved': 'การจอง {x} ย้ายไป {to} — ยกเลิกที่นี่', 'st.b_twin': 'การจอง {x} ถูกบันทึกสองครั้ง — เป็นการจองเดียว', 'w.ovTwin': '{car}: การจอง {x} ถูกบันทึกสองครั้ง รวมเป็นรายการเดียวแล้ว', 'st.b_swap': 'การจองสลับรถกัน: การจอง {x} ย้ายไป {to}', 'st.b_both': 'ลูกค้าเช่าสองคัน — เก็บการจองทั้งสอง ({to} ด้วย)',
    'st.b_to': 'ย้ายการจอง {x} ไป {to}', 'st.b_combo': 'คอมโบ: {to} แล้วกลับมาคันนี้', 'st.b_pick': 'รถคันอื่น — แจ้งทะเบียน', 'st.b_back': 'ลูกค้าจะกลับไปใช้ {to} ก่อนการจอง {x}',
    'st.b_cancel': 'ลูกค้าการจอง {x} ยกเลิก',
    'w.ovDone': '{car}: การจอง {x} เสร็จแล้ว — ลูกค้าคนเดิมรับรถก่อน', 'w.ovMoved': '{car}: ยกเลิกการจอง {x} — ลูกค้ารับ {to}',
    'w.ovOther': '{car}: การจอง {x} — คนละลูกค้า ต้องใช้รถคันอื่น (ผู้จัดการเลือก)',
    'w.ovSwap': '{car}: การจองสลับรถกัน — การจอง {x} ย้ายไป {to} ตาม Avtoprokat', 'w.ovTo': '{car}: ย้ายการจอง {x} ไป {to} ตามคำตอบในกลุ่ม', 'w.ovDropped': '{car}: ยกเลิกการจอง {x} — ลูกค้ายกเลิก (คำตอบในกลุ่ม)', 'w.ovNoShow': '{car}: ยกเลิกการจอง {x} — ลูกค้าไม่มา',
    'w.bookMove': '{car}: ย้ายการจองเป็น {x}', 'w.bookPortal': '{car}: การจอง {x} — วันที่ถูกต้อง', 'w.bookCancel': '{car}: ยกเลิกการจอง {x} — ลูกค้ายกเลิก',
    from: 'ตั้งแต่ {x}', until: 'ถึง {x}',
    'w.link': 'การจอง {car} → คำขอ #{req}', 'w.linkNone': 'การจอง {car} — คำขอไหน?', 'w.merge': 'รวมคำขอ {list} เข้า #{main}', 'w.merged': 'คำขอ {list} → #{main} การเช่าเดียวกัน',
    'w.field': '{car}: {field} = {value}', 'w.fieldAsk': '{car}: {field} ค่าไหน?',
    'w.pay': 'เงิน {what} → การเช่า {car}', 'w.payAsk': 'เงิน {what} — การเช่าไหน?', 'w.expense': 'ค่าใช้จ่าย {what} → {car}', 'w.expenseAsk': 'ค่าใช้จ่าย {what} — รถคันไหน?',
    'w.replaced': '{what}: บัญชีบันทึกใหม่เป็น {next} — รายการเดิมไม่นับ',
    'w.dupentry': '{what}: บันทึกซ้ำ — ไม่นับรายการที่สอง',
    'w.invpay': 'จ่ายให้นักลงทุน {what} → {name}', 'w.invpayAsk': 'จ่ายให้นักลงทุน {what} — ให้ใคร?',
    'w.money': 'การเช่า {what}: ยอดไหนถูก?', 'w.twin': '{what}: รายการในพอร์ทัลกับรายงานกลุ่มเป็นเงินก้อนเดียวกัน', 'w.twinAsk': '{what}: รายการในพอร์ทัลกับรายงานกลุ่มเป็นเงินก้อนเดียวกันไหม?', 'w.portal': '{car}: «ถูก: พอร์ทัล»', 'w.rentUntil': '{car}: บันทึกวันคืน {date} ตาม Avtoprokat', 'w.svcDone': '{car}: จบการซ่อมเมื่อ {at}', 'w.svcDoneRent': '{car}: จบการซ่อมเมื่อ {at} — รถส่งให้ลูกค้าและได้รับเงินแล้ว',
    'h.needsCheck': '⏳ จะตรวจกลุ่ม พอร์ทัล และ Avtoprokat หลังไม่ตรงกัน 3 ชั่วโมงทำงาน: มั่นใจ — แก้เอง ไม่มั่นใจ — ถามคุณ',
    'h.wsExtended': '⏳ จะถามในกลุ่มงานว่าต่อการเช่าไหม ตอบ «ใช่» — บันทึกการต่อ',
    'h.rentNoDate': '❓ จะเสนอให้บันทึกวันคืนจาก Avtoprokat',
    'h.wsRentOnly': '❓ จะถามในกลุ่มงานว่าใครเช่าและจ่ายเท่าไร แล้วบันทึกเอง ส่งภาพหน้าจอจะเร็วกว่า',
    'h.notIssued': '⏳ หาคำตอบในข้อมูลเอง ถ้าไม่พบ วันที่สองเวลา 12:00 จะถามในกลุ่มงาน ถ้าไม่มีคำตอบจะปิดการจองเอง',
    'h.overdue': '⏳ จะถามในกลุ่มงานว่าคืนรถแล้วไหม — ไม่ก่อน 12:00 วันถัดไป',
    'h.noPlate': '💬 จะถามในกลุ่มงานว่าเป็นรถคันไหน (10:00–19:00) แล้วเพิ่มคำตอบลงในรายงาน',
    'h.bookingOverlap': '⏳ หลัง 3 ชั่วโมงทำงานจะเทียบลูกค้า: การเช่าเป็นข้อเท็จจริง ลูกค้าคนเดิม — การจองเสร็จ คนอื่น — หาการจองบนรถคันอื่นหรือถามคุณว่าลูกค้ามาไหม',
    'h.bookingDates': '⏳ หลัง 3 ชั่วโมงทำงานจะเทียบกับกลุ่มงาน: ข้อความกลุ่มตรงกับ Avtoprokat และใหม่กว่า — ย้ายการจองในพอร์ทัลเอง ตรงกับพอร์ทัล — «ถูก: พอร์ทัล» ไม่แน่ใจ — ถามคุณ',
    'tax.checked': 'ตรวจค่าใช้จ่าย «ภาษี» และ «ประกัน» และข้อความในกลุ่มตั้งแต่ {from} แล้ว — ไม่พบการต่ออายุ',
    'tax.today': 'จะถามในกลุ่มงานวันนี้ (คิว: {pos} จาก {n})',
    'tax.queue': 'จะถามในกลุ่มงานวันที่ {date} (คิว: {pos} จาก {n})',
    'tax.later': 'ถ้ายังไม่เจอ — จะถามในกลุ่มงานวันที่ {date}',
    'tax.noAsk': 'ปิดการถามในกลุ่มงานไว้ใน «สิทธิ์»',
    'h.tax': '⏳ หาการต่ออายุ: ค่าใช้จ่าย «ภาษี» หรือ «ประกัน» ของรถ วันที่ใหม่หรือรูปเอกสารในกลุ่ม เจอแล้ว — กรอกเอง (ไม่แน่ใจ — ถามคุณ) ไม่เจอ — ถามในกลุ่มงาน (ไม่เกิน 3 คำถามต่อวัน)',
    'h.fleetCard': '⏳ ค้นหารถในกลุ่มงาน พอร์ทัล และ Avtoprokat แล้วจะถามคุณว่าจะทำอะไร (ไม่แก้การ์ดเอง)',
    'h.fleetSelf': '📌 คุณตอบ «อย่างอื่น» — แก้การ์ดใน «Fleet» หรือใน Avtoprokat',
    'f.keep': '{car}: ใช้งานอยู่ — เพิ่มใน Avtoprokat', 'f.same': '{car}: คันเดียวกับ {other} ใน Avtoprokat', 'f.archive': '{car}: ไม่มีรถแล้ว — ย้ายไปคลัง',
    'f.add': '{car}: เพิ่มการ์ดใน «Fleet»', 'f.wsfix': '{car}: ใส่ทะเบียนใน Avtoprokat', 'f.ignore': '{car}: ไม่มีรถแล้ว — ซ่อน',
    'f.alias': '{car}: คันเดียวกัน ชื่อต่างกัน', 'f.portal': '{car}: รุ่นในพอร์ทัลถูก — แก้ Avtoprokat', 'f.card': '{car}: รุ่นในพอร์ทัลผิด', 'f.none': '{car}: ทำอย่างไร?', 'f.change': '{car}: เปลี่ยนทะเบียนเป็น {other}',
    'h.wsWait': '⏳ รอให้แก้ใน Avtoprokat แล้วจะตรวจ',
    'h.unclear': '📌 ไม่เข้าใจคำตอบในกลุ่ม — ตอบให้ชัดขึ้นหรือแก้ในพอร์ทัล',
    'h.followup': '📌 คำตอบในกลุ่มต้องทำต่อในพอร์ทัล',
    'h.reqLink': '⏳ หาการจองสำหรับคำขอตามรุ่นและวันที่: มั่นใจ — เชื่อมเอง',
    'h.reqAnswer': '📌 ตอบลูกค้าเป็นงานของผู้จัดการ Analyst ไม่เขียนถึงลูกค้า',
    'h.plan': '📌 เปิดแท็บ «🔎 Analyst» แล้วกด «ใช้»',
    'h.blacklist': '📌 ตรวจลูกค้าเอง',
    'h.marketing': '📌 Analyst ยังไม่ตรวจเว็บไซต์และราคา',
    'h.system': '📌 ปัญหาระบบ — Analyst แก้ไม่ได้ ดูข้อความด้านบน',
    'h.boss': '📌 เจ้าของหรือแอดมินตัดสิน',
    'w.platePick': '{car}: รายงานเมื่อ {at} ไม่มีทะเบียน — ระบุจากรุ่น สี และวันที่', 'w.plateFix': 'แก้ทะเบียนในรายงานเมื่อ {at}: {was} → {car}',
    'w.dateBad': '{car}: รายงานเมื่อ {at} วันคืนอยู่ก่อนวันเริ่ม ({was}) ที่ถูกคือ {list}?', 'w.dateTypo': '{car}: รายงานเมื่อ {at} เดือนผิดหรือไม่? {was} → {now}', 'w.dateTypoFixed': '{car}: แก้เดือนในรายงานเมื่อ {at} แล้ว: {was} → {now}', 'w.obs': '{car}: บันทึกของ Observer เมื่อ {at} — แก้ไหม?', 'w.obsFixed': '{car}: แก้บันทึกของ Observer เมื่อ {at} แล้ว',
    'w.ownMoney': '{who} จ่ายด้วยเงินส่วนตัว',
    'w.cash': 'เงิน {x} — ลงใน «การเงิน» ไหม?', 'w.cashDone': 'ลงเงิน {x} ใน «การเงิน» แล้ว',
    'a.repair_until': '{car}: ซ่อมถึง {x}', 'a.repair_done': '{car}: ซ่อมเสร็จ', 'a.repair_back': '{car}: ซ่อมเสร็จ — ลูกค้าเปลี่ยนมาใช้คันนี้', 'a.repair_cost': '{car}: มีค่าซ่อมไหม?', 'a.service_book': '{car}: บันทึกในสมุดบริการ',
    'a.breakdown': '{car}: รถเสียที่ลูกค้า — งานให้ผู้จัดการ (เปลี่ยนรถ) แล้วให้ช่าง', 'a.delivery': '{car}: ส่งรถ — งานให้คนส่งรถ',
    'a.repair_overlap': '{car}: การซ่อมทับการจอง — ย้ายการจองหรือซ่อมให้สั้นลง?', 'a.agent': '{car}: การจองจากเอเจนต์ — คนไหน?',
    'a.agentSet': '{car}: การจองจากเอเจนต์ {x}',
    'h.repairNoDate': '⏳ หาวันที่ «ถึง» ในกลุ่มงาน: เจอ — ใส่เอง ไม่เจอ — ถามช่างในกลุ่ม',
    'h.repairLate': '⏳ หา «เสร็จแล้ว» ในกลุ่มหรือการเช่าที่จ่ายเงินแล้วหลังซ่อม: เจอ — จบการซ่อมเอง; งานใน «🔧 บริการ» ปิดแล้วหรือเลยกำหนด — ถามช่างตั้งแต่ 12:00 วันถัดไป',
    'h.repairOverlap': '⏳ หารถว่างรุ่นเดียวกันหรือคล้ายกัน แล้วถามคุณ: ย้ายการจอง (งานให้ผู้จัดการ) หรือซ่อมให้สั้นลง',
    'h.agentAsk': '⏳ หาเอเจนต์จากชื่อและเบอร์ในรายงาน: มั่นใจ — ทำเครื่องหมายเอง ไม่มั่นใจ — ถามคุณ',
    'h.reqDone': '📌 คำขอนี้มีการจองหรือการเช่าแล้ว — Analyst ย้ายคำขอไปขั้นนั้น',
    'h.prices': '📌 เจ้าของหรือแอดมินใส่ราคาใน «ราคา» — Analyst ไม่เปลี่ยนราคาเอง',
    'h.website': '📌 เว็บไซต์ยังขาดสิ่งที่เขียนด้านบน — เพิ่มใน «Fleet» หรือ «ราคา»',
    'h.disc': '📌 ส่วนลดหรือมัดจำนอกกฎบริษัท — เจ้าของหรือแอดมินตัดสิน («ตกลง» / «เก็บส่วนต่าง»)',
    'h.agentPay': '📌 จ่ายเอเจนต์ — งานของฝ่ายการเงิน Analyst ไม่โอนเงิน',
    'h.partsLate': '📌 ช่างกด «มาถึงแล้ว» ในคำสั่งซื้อ หรือตั้งวันที่ใหม่ — Analyst ไม่แก้คำสั่งซื้ออะไหล่',
    'h.other': '📌 ต้องให้คนทำ — Analyst ไม่เปลี่ยนอะไรตรงนี้ ดูข้อความด้านบน'
  }
};
const FIELD = {
  ru: { vin: 'VIN', mileage: 'пробег', year: 'год', color: 'цвет', taxUntil: 'налог до', cascoUntil: 'страховка до', serviceDate: 'дата ТО' },
  en: { vin: 'VIN', mileage: 'mileage', year: 'year', color: 'colour', taxUntil: 'tax until', cascoUntil: 'insurance until', serviceDate: 'service date' },
  th: { vin: 'VIN', mileage: 'เลขไมล์', year: 'ปี', color: 'สี', taxUntil: 'ภาษีถึง', cascoUntil: 'ประกันถึง', serviceDate: 'วันเข้าศูนย์' }
};

function translator(lang) {
  const code = TEXTS[lang] ? lang : 'en';
  const t = (key, v = {}) => String(TEXTS[code][key] ?? TEXTS.en[key] ?? key).replace(/\{(\w+)\}/g, (m, k) => (k in v ? String(v[k] ?? '') : m));
  const fmt = new Intl.DateTimeFormat({ ru: 'ru-RU', en: 'en-GB', th: 'th-TH-u-ca-gregory' }[code], { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const at = (x) => {
    if (!x) return '';
    if (String(x).length <= 10) return `${String(x).slice(8, 10)}.${String(x).slice(5, 7)}`;
    const ms = Date.parse(x);
    return Number.isFinite(ms) ? fmt.format(new Date(ms)) : '';
  };
  return { code, t, at, field: (f) => FIELD[code]?.[f] || FIELD.en[f] || f };
}

/* ------------------------------------------------------------ Что в вопросе или действии — словами */

const carOf = (d) => [d.model, d.plate ? `#${d.plate}` : ''].filter(Boolean).join(' ');
/** Ошибка в месяце: «05.11–17.11» и «05.12–17.12» */
const ddmm = (iso) => (iso ? `${String(iso).slice(8, 10)}.${String(iso).slice(5, 7)}` : '…');
const typoSpans = (t) => ({ was: `${ddmm(t.was?.from)}–${ddmm(t.was?.to)}`, now: `${ddmm(t.now?.from)}–${ddmm(t.now?.to)}`,
  // Возврат раньше выдачи: все сроки, которые могли иметь в виду
  list: (t.options || [t.now]).map((x) => `${ddmm(x?.from)}–${ddmm(x?.to)}`).join(' / ') });
// Срок (налог, страховка, ТО) — «10.03.2027»
const valueOf = (field, v) => (/Until$|Date$/.test(String(field || '')) && /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? `${v.slice(8, 10)}.${v.slice(5, 7)}.${v.slice(0, 4)}` : v);
// Предупреждения о налоге — только вопросы и действия по срокам налога и страховки (не VIN той же машины)
const DOC_FIELDS = new Set(['taxUntil', 'cascoUntil']);
const bkDay = (x) => (!x ? '' : String(x).length <= 10 ? String(x) : new Date(Date.parse(x) + BKK_MS).toISOString().slice(0, 10));

/** Статус словами: «свободна с 10 дек., 18:55», «бронь 15.12–23.12» */
function statusText(o, tx) {
  if (!o) return '';
  const span = (a, b) => `${tx.at(bkDay(a))}–${tx.at(bkDay(b))}`;
  if (o.status === 'reserve') return `${tx.t('st.reserve')} ${span(o.from, o.to)}`;
  if (o.status === 'two' || o.status === 'b_done' || o.status === 'b_keep') return tx.t(`st.${o.status}`, { x: span(o.from, o.to) });
  if (o.status === 'b_other' || o.status === 'b_none') return tx.t(`st.${o.status}`);
  if (o.status === 'b_noshow' || o.status === 'b_moved' || o.status === 'b_both') return tx.t(`st.${o.status}`, { x: span(o.from, o.to), to: o.elsewhere?.plate ? `#${o.elsewhere.plate}` : '—' });
  // «Куда переносим?»: машина на весь срок, комбо, «назовут номер», «клиент отменил»
  if (o.status === 'b_to') return tx.t('st.b_to', { x: span(o.from, o.to), to: [o.model, `#${o.plate}`].filter(Boolean).join(' ') });
  if (o.status === 'b_twin') return tx.t('st.b_twin', { x: span(o.from, o.to) });
  if (o.status === 'b_swap') return tx.t('st.b_swap', { x: span(o.from, o.to), to: [o.model, `#${o.plate}`].filter(Boolean).join(' ') });
  if (o.status === 'b_combo') return tx.t('st.b_combo', { to: `#${o.segs?.[0]?.plate || '?'} ${span(o.segs?.[0]?.from, o.segs?.[0]?.to)}` });
  if (o.status === 'b_pick') return tx.t('st.b_pick');
  if (o.status === 'b_back') return tx.t('st.b_back', { x: span(o.from, o.to), to: `#${o.plate}` });
  if (o.status === 'b_cancel') return tx.t('st.b_cancel', { x: span(o.from, o.to) });
  return [tx.t(`st.${o.status}`), o.from ? tx.t('from', { x: tx.at(o.from) }) : '', o.to ? tx.t('until', { x: tx.at(o.to) }) : ''].filter(Boolean).join(' ');
}

function hypWhat(kind, d, tx, car) {
  if (kind === 'status') {
    const opts = statusOptions(d, car);
    const best = opts.find((o) => o.key === bestKey(d, opts)) || null;
    return best ? `${carOf(d)}: ${statusText(best, tx)}` : carOf(d);
  }
  if (kind === 'link') {
    const req = d.best && d.best !== 'none' ? d.best : null;
    return req ? tx.t('w.link', { car: carOf(d.c || {}), req }) : tx.t('w.linkNone', { car: carOf(d.c || {}) });
  }
  if (kind === 'merge') return tx.t('w.merge', { list: (d.requests || []).map((r) => `#${r.id}`).join(', '), main: d.mainId });
  if (kind === 'field') {
    return d.best !== undefined && d.best !== null ? tx.t('w.field', { car: carOf(d), field: tx.field(d.field), value: valueOf(d.field, d.best) })
      : tx.t('w.fieldAsk', { car: carOf(d), field: tx.field(d.field) });
  }
  if (kind === 'pay') {
    const r = (d.rentals || []).find((x) => x.key === d.best);
    return r ? tx.t('w.pay', { what: moneyWhat('pay', d), car: carOf(r) }) : tx.t('w.payAsk', { what: moneyWhat('pay', d) });
  }
  if (kind === 'expense') {
    const c = (d.cars || []).find((x) => String(x.vehicleId) === String(d.best));
    return c ? tx.t('w.expense', { what: moneyWhat('expense', d), car: carOf(c) }) : tx.t('w.expenseAsk', { what: moneyWhat('expense', d) });
  }
  if (kind === 'money') return tx.t('w.money', { what: moneyWhat('money', d) });
  if (kind === 'twin') return tx.t('w.twinAsk', { what: moneyWhat('twin', d) });
  if (kind === 'invpay') return tx.t('w.invpayAsk', { what: moneyWhat('invpay', d) });
  if (kind === 'fleet') return fleetWhat(d, d.best, tx);
  if (kind === 'obs' && d.dateTypo) return tx.t(d.dateTypo.impossible ? 'w.dateBad' : 'w.dateTypo', { at: tx.at(d.ts), car: carOf(d) || '—', ...typoSpans(d.dateTypo) });
  if (kind === 'obs') return tx.t('w.obs', { at: tx.at(d.ts), car: carOf(d) || '—' });
  if (kind === 'act' || kind === 'cash') return actWhat(kind, d, tx);
  return '';
}

/** Действие по сообщению группы или по предупреждению (act) и деньги из сообщения (cash) — словами */
function actWhat(kind, d, tx, done = false) {
  const car = carOf(d) || '—';
  if (kind === 'cash' && d.mode !== 'repair_cost') return tx.t(done ? 'w.cashDone' : 'w.cash', { x: moneyLine(d) + (d.own ? ` · ${tx.t('w.ownMoney', { who: d.author || '—' })}` : '') });
  if (d.mode === 'agent' && done && d.agentName) return tx.t('a.agentSet', { car, x: d.agentName });
  if (d.mode === 'repair_until') return tx.t('a.repair_until', { car, x: tx.at(d.until) });
  if (d.swapBack) return tx.t('a.repair_back', { car });
  return tx.t(`a.${d.mode}`, { car });
}
const moneyLine = (d) => [`${Number(d.amount || 0).toLocaleString('en-US')} ${d.currency || 'THB'}`, d.category || '', d.plate ? `#${d.plate}` : ''].filter(Boolean).join(' · ');

/** Карточки «Парка» и Автопроката: что Аналитик считает вероятнее — словами */
export function fleetWhat(d, pick, tx) {
  const carName = carOf({ model: d.model, plate: d.plate }) || (d.wsId ? `Avtoprokat #${d.wsId}` : '');
  const key = String(pick || 'none');
  if (key.startsWith('same:')) {
    const s = (d.similar || []).find((x) => x.key === key) || {};
    return tx.t('f.same', { car: carName, other: s.plate ? `#${s.plate}` : (s.model || '—') });
  }
  return tx.t(`f.${key}`, { car: carName, other: d.newPlate ? `#${d.newPlate}` : '—' });
}

function actionWhat(kind, d, tx) {
  if (kind === 'status' && d.mode === 'booking_dates') {
    const span = `${tx.at(d.portalFrom)}–${tx.at(d.portalTo)}`;
    if (d.cancelled) return tx.t('w.bookCancel', { car: carOf(d), x: span });
    return d.moved ? tx.t('w.bookMove', { car: carOf(d), x: `${tx.at(d.moved.from)}–${tx.at(d.moved.to)}` }) : tx.t('w.bookPortal', { car: carOf(d), x: span });
  }
  // Одна бронь двумя записями — объединил
  if (kind === 'status' && d.mode === 'book_overlap' && d.case === 'twin') return tx.t('w.ovTwin', { car: carOf(d), x: `${tx.at(d.a?.from)}–${tx.at(d.a?.to)}` });
  // Две брони поменялись машинами: старая — на другую машину, как в Автопрокате
  if (kind === 'status' && d.mode === 'book_overlap' && d.case === 'swap' && d.moveTo) {
    return tx.t('w.ovSwap', { car: carOf(d), x: `${tx.at(d.b?.from)}–${tx.at(d.b?.to)}`, to: `#${d.moveTo.to}` });
  }
  // Аренда ↔ бронь: что сделал с бронью (аренда — факт, её не трогает)
  if (kind === 'status' && d.mode === 'book_overlap' && (d.type === 'rent' || d.case === 'clash')) {
    const x = `${tx.at(d.b?.from)}–${tx.at(d.b?.to)}`;
    const k = d.auto || d.best;
    // «Куда переносим?» по ответу: перенесена на другую машину или отменена
    if (['ahead', 'clash'].includes(d.case) && d.moveTo) return tx.t('w.ovTo', { car: carOf(d), x, to: `#${d.moveTo.to}` });
    if (['ahead', 'clash'].includes(d.case) && d.cancelId) return tx.t('w.ovDropped', { car: carOf(d), x });
    const key = k === 'done' ? 'w.ovDone' : k === 'moved' ? 'w.ovMoved' : k === 'noshow' ? 'w.ovNoShow' : 'w.ovOther';
    return tx.t(key, { car: carOf(d), x, to: d.elsewhere?.plate ? `#${d.elsewhere.plate}` : '—' });
  }
  if (kind === 'status' && d.mode === 'rent_nodate') return tx.t('w.rentUntil', { car: carOf(d), date: d.wsUntil ? `${d.wsUntil.slice(8, 10)}.${d.wsUntil.slice(5, 7)}.${d.wsUntil.slice(0, 4)}` : '—' });
  if (kind === 'status') return d.mode === 'service_done' ? tx.t(d.why === 'rent' ? 'w.svcDoneRent' : 'w.svcDone', { car: carOf(d), at: tx.at(d.msgAt) }) : tx.t('w.portal', { car: carOf(d) });
  if (kind === 'link') return tx.t('w.link', { car: carOf(d.c || {}), req: d.requestId });
  if (kind === 'merge') return tx.t('w.merged', { list: (d.requests || []).map((r) => `#${r.id}`).join(', '), main: d.mainId });
  if (kind === 'field') return tx.t('w.field', { car: carOf(d), field: tx.field(d.field), value: valueOf(d.field, d.value) });
  if (kind === 'pay') return tx.t('w.pay', { what: moneyWhat('pay', d), car: carOf(d.rental || {}) });
  if (kind === 'expense') return tx.t('w.expense', { what: moneyWhat('expense', d), car: carOf(d) });
  if (kind === 'twin') return tx.t('w.twin', { what: moneyWhat('twin', d) });
  if (kind === 'invpay') return tx.t('w.invpay', { what: moneyWhat('invpay', d), name: d.name || '—' });
  if (kind === 'replaced') return tx.t(d.dup ? 'w.dupentry' : 'w.replaced', { what: moneyWhat('replaced', d), next: `${Math.round(d.next?.thb || 0).toLocaleString('ru-RU')} ฿` });
  if (kind === 'obs' && d.dateTypo) return tx.t('w.dateTypoFixed', { at: tx.at(d.ts), car: carOf(d) || '—', ...typoSpans(d.dateTypo) });
  if (kind === 'obs' && d.typo?.now && !d.typo.swap) return tx.t(d.typo.pick ? 'w.platePick' : 'w.plateFix', { at: tx.at(d.ts), car: carOf(d) || '—', was: `#${d.typo.was}` });
  if (kind === 'obs') return tx.t('w.obsFixed', { at: tx.at(d.ts), car: carOf(d) || '—' });
  if (kind === 'act' || kind === 'cash') return actWhat(kind, d, tx, true);
  return '';
}

/* ------------------------------------------------------------ Какие вопросы к какому предупреждению */

// Вид предупреждения → семья: какие вопросы и действия Аналитика к нему относятся
const FAMILY = {
  needs_check: 'status', ws_extended: 'status', rent_nodate: 'status', ws_rent_only: 'status', booking_dates: 'status', booking_not_issued: 'status', rent_overdue: 'status',
  repair_late: 'status', repair_no_date: 'status', long_service: 'status', repair_overlap: 'status', ws_wait: 'status',
  agent_ask: 'status', analyst_unclear: 'status', analyst_followup: 'status', booking_overlap: 'status',
  tax: 'docs', not_in_sheet: 'fleet', not_in_ws: 'fleet', model_diff: 'fleet',
  req_link_ask: 'requests', req_unlinked: 'requests', req_no_answer: 'requests', req_not_delivered: 'requests'
};
const KINDS = { status: ['status', 'act'], docs: ['field'], data: ['field'], requests: ['link', 'merge'], fleet: ['fleet'] };
// Вид предупреждения о карточках → вид вопроса Аналитика
const FLEET_MODE = { not_in_ws: 'nows', not_in_sheet: 'nosheet', model_diff: 'model' };
// Что он сделает сам (thinks) или что нужно (needs)
const HINT = {
  needs_check: 'h.needsCheck', ws_extended: 'h.wsExtended', rent_nodate: 'h.rentNoDate', ws_rent_only: 'h.wsRentOnly', booking_dates: 'h.bookingDates', booking_not_issued: 'h.notIssued',
  rent_overdue: 'h.overdue', repair_late: 'h.repairLate', long_service: 'h.repairLate', repair_no_date: 'h.repairNoDate',
  repair_overlap: 'h.repairOverlap', booking_overlap: 'h.bookingOverlap', booking_noplate: 'h.noPlate', ws_wait: 'h.wsWait', agent_ask: 'h.agentAsk', analyst_unclear: 'h.unclear', analyst_followup: 'h.followup',
  tax: 'h.tax', not_in_sheet: 'h.fleetCard', not_in_ws: 'h.fleetCard', model_diff: 'h.fleetCard',
  req_link_ask: 'h.reqLink', req_unlinked: 'h.reqLink', req_no_answer: 'h.reqAnswer', req_not_delivered: 'h.reqAnswer',
  analyst_plan: 'h.plan', blacklist: 'h.blacklist', agent_payout: 'h.agentPay',
  disc_pending: 'h.disc', off_price: 'h.disc', prepay_ask: 'h.disc', prepay_low: 'h.disc', parts_late: 'h.partsLate'
};
// Скидки «Вне прайса», предоплаты, выплаты агентам — решение владельца или админа
const GROUP_HINT = { website: 'h.website', prices: 'h.prices', system: 'h.system', discounts: 'h.disc', agents: 'h.boss', wswait: 'h.wsWait',
  analyst: 'h.plan', docs: 'h.tax', requests: 'h.reqAnswer', service: 'h.repairLate' };

/** Ключи вопроса или действия: машина (car:…) и заявки (req:…) */
function keysOf(kind, target, d) {
  const out = new Set();
  const car = (p) => { if (p) out.add(`car:${plateKey(p)}`); };
  if (String(target || '').startsWith('car:')) out.add(target);
  if (String(target || '').startsWith('req:')) out.add(target);
  if (String(target || '').startsWith('ws:')) out.add(target);
  if (kind === 'fleet') {
    car(d.plate);
    if (d.wsId) out.add(`ws:${d.wsId}`);
    // Пара «та же машина»: вопрос и у предупреждения второй стороны
    for (const x of d.similar || []) { car(x.plate); if (x.wsId) out.add(`ws:${x.wsId}`); }
  }
  // «Были ли затраты на ремонт?» — ни к одному предупреждению машины не относится
  if (kind === 'status' || kind === 'field' || kind === 'act' || kind === 'obs' || (kind === 'cash' && d.mode !== 'repair_cost')) car(d.plate);
  if (kind === 'link') { car(d.c?.plate); if (d.requestId) out.add(`req:${d.requestId}`); for (const r of d.requests || []) out.add(`req:${r.id}`); }
  if (kind === 'merge') for (const r of d.requests || []) out.add(`req:${r.id}`);
  if (kind === 'pay') car(d.rental?.plate || (d.rentals || []).find((r) => r.key === d.best)?.plate);
  if (kind === 'expense') car(d.plate || (d.cars || []).find((c) => String(c.vehicleId) === String(d.best))?.plate);
  if (kind === 'money') car(d.rental?.plate);
  if (kind === 'twin') car(d.group?.plate);
  return [...out];
}

/** Вопрос о карточке подходит к предупреждению: тот же вид, или это вторая сторона пары «та же машина» */
function fleetFits(d, type, keys) {
  if (d.mode === FLEET_MODE[type]) return true;
  return type !== 'model_diff' && (d.similar || []).some((x) => keys.includes(`ws:${x.wsId}`) || (x.plate && keys.includes(`car:${plateKey(x.plate)}`)));
}

/** Вид предупреждения: код или тип (у старых строк кода нет — им ставится type) */
const typeOf = (p) => p.code || p.type || null;
/** Машина и заявка предупреждения */
function keysOfProblem(p) {
  const out = [];
  const plate = p.plate || (p.target?.tab === 'fleet' ? p.target.q : null);
  if (plate) out.push(`car:${plateKey(plate)}`);
  if (p.req) out.push(`req:${p.req}`);
  if (p.wsId) out.push(`ws:${p.wsId}`);
  return out;
}

/* ------------------------------------------------------------ Налог: итог, а не план */

const bkkDay = (ms) => new Date(ms + BKK_MS).toISOString().slice(0, 10);

/**
 * Очередь вопросов «налог продлили?» (решение 17.12): госномер → { pos, n, date } — какой по счёту и примерно
 * когда спросит (не больше TAX_PER_DAY в день, только в рабочее время). Сначала уже стоящие в очереди, потом те,
 * кого Аналитик поставит на ближайшем обходе (тот же порядок — самые просроченные первыми)
 */
function taxQueue(now) {
  const today = bkkDay(now);
  const list = [];
  const seen = new Set();
  const add = (plate) => { const k = plateKey(plate); if (k && !seen.has(k)) { seen.add(k); list.push(k); } };
  for (const r of q.taxQueued.all()) add(r.plate);
  for (const x of docAskList(today)) add(x.plate);
  const dayStart = new Date(Date.parse(`${today}T00:00:00+07:00`)).toISOString();
  const hour = new Date(now + BKK_MS).getUTCHours();
  const left = hour < WORK_TO_H ? Math.max(0, TAX_PER_DAY - q.taxAsked.get(dayStart).n) : 0;
  const out = new Map();
  list.forEach((k, i) => {
    const pos = i + 1;
    const off = pos <= left ? 0 : Math.ceil((pos - left) / TAX_PER_DAY);
    out.set(k, { pos, n: list.length, date: addDays(today, off), today: off === 0 });
  });
  return out;
}

/**
 * Строка о налоге: что проверил (расходы и сообщения групп с until − 90 дней) и что дальше — место в очереди
 * вопросов и день, когда спросит; уже спросил — когда. null — Аналитик налог не ищет (задача выключена) или срока нет
 */
function taxNote(p, qq, tx, queue, now) {
  const until = /^\d{4}-\d{2}-\d{2}$/.test(String(p.until || '')) ? p.until : null;
  if (!until) return null;
  const tasks = analystTasks();
  if (!tasks.fields) return null;
  const checked = tx.t('tax.checked', { from: ddmm(addDays(until, -EARLY_DAYS)) });
  if (qq?.state === 'asked') return { state: 'asked', text: `${checked} · ${tx.t('asked', { at: tx.at(qq.asked_at || qq.at) })}` };
  if (!tasks.questions) return { state: 'needs', text: `${checked} · ${tx.t('tax.noAsk')}` };
  const today = bkkDay(now);
  const askFrom = addDays(until, -ASK_DAYS);
  if (askFrom > today) return { state: 'thinks', text: `${checked} · ${tx.t('tax.later', { date: ddmm(askFrom) })}` };
  const place = queue().get(plateKey(p.plate || p.target?.q || ''));
  if (!place) return { state: 'thinks', text: `${checked} · ${tx.t('queued')}` };
  return { state: 'thinks', text: `${checked} · ${tx.t(place.today ? 'tax.today' : 'tax.queue', { date: ddmm(place.date), pos: place.pos, n: place.n })}` };
}

/* ------------------------------------------------------------ Строка под предупреждением */

/**
 * problems — список «Обзора»; к каждому добавляется an: { state, text, hyp?, action?, pct? }.
 * lang — язык портала; now — для «за 24 часа»
 */
export function analystNotes(problems, lang = 'en', now = Date.now()) {
  const tx = translator(lang);
  let snap = null;
  try { snap = portalSnapshotNow(); } catch { snap = null; }
  const carFor = (plate) => (snap?.cars || []).find((c) => plateKey(c.plate) === plateKey(plate)) || null;
  const index = (rows) => {
    const m = new Map();
    for (const r of rows) {
      const d = parse(r.data, {});
      const item = { ...r, d };
      for (const k of keysOf(r.kind, r.target, d)) { if (!m.has(k)) m.set(k, []); m.get(k).push(item); }
    }
    return m;
  };
  let hyps;
  let planned;
  let fixed;
  let asked;
  let askedTax;
  let fleetNo;
  let askedRows = [];
  try {
    hyps = index(q.hyps.all());
    fleetNo = index(q.fleetNo.all());
    planned = index(q.planned.all());
    fixed = index(q.fixed.all(new Date(now - FIXED_MS).toISOString()));
    asked = new Map();
    askedTax = new Map();
    askedRows = q.asked.all(new Date(now - NO_ANSWER_SHOW_MS).toISOString());
    for (const r of askedRows) {
      // Бронь без госномера: вопрос — по отчёту группы (fresh:/noplate: + id сообщения)
      const byMsg = String(r.key || '').match(/^(?:fresh|noplate):(.+)$/);
      if (byMsg && !asked.has(`msg:${byMsg[1]}`)) asked.set(`msg:${byMsg[1]}`, r);
      // Вопрос по догадке — строкой у самой догадки (waitingNote), не у любого предупреждения машины
      if (!r.plate || String(r.deal || '').startsWith('hyp:')) continue;
      const k = `car:${plateKey(r.plate)}`;
      // Вопрос о налоге — к предупреждению о налоге, остальные — к статусу машины
      const m = String(r.key || '').startsWith('tax:') ? askedTax : asked;
      if (!m.has(k)) m.set(k, r);
    }
  } catch (err) {
    console.error('Analyst overview notes failed:', err.message);
    return problems;
  }
  // Все открытые вопросы — и те, у которых нет машины или заявки (деньги, записи Наблюдателя): иначе их строка
  // в «Обзоре» читалась бы «пока не сверяет»
  let hypById;
  try { hypById = new Map(q.hyps.all().map((r) => [r.id, { ...r, d: parse(r.data, {}) }])); } catch { hypById = new Map(); }
  /** Строка про вопрос в группе: спросил (и сколько раз напомнил), спросит, без ответа после напоминания */
  const askNote = (qq) => {
    const d = parse(qq.data, {});
    if (qq.state === 'expired') return { state: 'needs', q: qq.id, text: tx.t('noAnswer', { at: tx.at(d.pingAt || qq.asked_at || qq.at) }) };
    if (qq.state !== 'asked') return { state: 'asked', q: qq.id, text: tx.t(d.fin ? (accountantOn() ? 'queuedAcc' : 'queuedBoss') : 'queued') };
    return { state: 'asked', q: qq.id, text: tx.t(d.boss ? 'askedBoss' : d.fin ? 'askedAcc' : 'asked', { at: tx.at(qq.asked_at || qq.at) }) + (d.pings ? tx.t('pinged', { n: d.pings }) : '') };
  };
  const pick = (map, keys, kinds, only = null) => {
    for (const k of keys) {
      const hit = (map.get(k) || []).find((x) => (!kinds || kinds.includes(x.kind)) && (!only || only(x)));
      if (hit) return hit;
    }
    return null;
  };
  // Вопрос в группе по догадке (deal «hyp:<id>») — последний
  const hypAsk = new Map();
  for (const r of askedRows) {
    const m = /^hyp:(\d+)$/.exec(String(r.deal || ''));
    if (m && !hypAsk.has(Number(m[1]))) hypAsk.set(Number(m[1]), r);
  }
  const waitingNote = (h) => {
    // Догадка стала вопросом в группе (решение 22.12) — строка про вопрос, а не «ждёт вашего ответа»
    const qq = hypAsk.get(h.id);
    if (qq) return { ...askNote(qq), hyp: h.id };
    return { state: 'waiting', hyp: h.id, pct: h.confidence,
      text: tx.t('waiting', { what: hypWhat(h.kind, h.d, tx, carFor(h.d.plate || h.d.c?.plate || '')), pct: h.confidence }) + (h.d.aiPick ? tx.t('aiNo') : '') };
  };

  // Очередь вопросов о налоге — один раз на весь список и только если есть предупреждение о налоге
  let taxPlaces = null;
  const queue = () => { if (!taxPlaces) { try { taxPlaces = taxQueue(now); } catch { taxPlaces = new Map(); } } return taxPlaces; };

  return problems.map((p) => {
    if (p.an) return p;
    const type = typeOf(p);
    // Строка самого Аналитика «Аналитик спрашивает…» — его вопрос
    if (p.hyp && hypById.has(p.hyp)) return { ...p, an: waitingNote(hypById.get(p.hyp)) };
    if (type === 'booking_noplate' && p.msg && asked.has(`msg:${p.msg}`)) {
      return { ...p, an: askNote(asked.get(`msg:${p.msg}`)) };
    }
    const fam = FAMILY[type];
    const kinds = fam ? KINDS[fam] || null : null;
    const keys = keysOfProblem(p);
    if (kinds && keys.length) {
      // Налог: только сроки; «Чего не хватает» (VIN, цвет): всё, кроме сроков
      const only = fam === 'docs' ? (x) => DOC_FIELDS.has(x.d.field) : fam === 'data' ? (x) => !DOC_FIELDS.has(x.d.field)
        : fam === 'fleet' ? (x) => fleetFits(x.d, type, keys) : null;
      const h = pick(hyps, keys, kinds, only);
      if (h) return { ...p, an: waitingNote(h) };
      const qq = fam === 'status' ? keys.map((k) => asked.get(k)).find(Boolean)
        : fam === 'docs' ? keys.map((k) => askedTax.get(k)).find(Boolean) : null;
      // Налог: итог — что проверил, место в очереди и когда спросит (решение 17.12)
      if (type === 'tax' && !pick(planned, keys, kinds, only) && !pick(fixed, keys, kinds, only)) {
        const note = taxNote(p, qq, tx, queue, now);
        if (note) return { ...p, an: note };
      }
      if (qq) return { ...p, an: askNote(qq) };
      const a = pick(planned, keys, kinds, only);
      if (a) return { ...p, an: { state: 'planned', action: a.id, pct: a.confidence, text: tx.t('planned', { what: actionWhat(a.kind, a.d, tx), pct: a.confidence }) } };
      const f = pick(fixed, keys, kinds, only);
      if (f) return { ...p, an: { state: 'fixed', action: f.id, text: tx.t('fixed', { at: tx.at(f.applied_at), what: actionWhat(f.kind, f.d, tx) }) } };
    }
    // Карточки: владелец ответил «по-другому» — правит сам
    if (fam === 'fleet' && keys.length && pick(fleetNo, keys, ['fleet'], (x) => fleetFits(x.d, type, keys))) return { ...p, an: { state: 'needs', text: tx.t('h.fleetSelf') } };
    const hint = HINT[type] || GROUP_HINT[p.group] || 'h.other';
    return { ...p, an: { state: TEXTS.en[hint]?.startsWith('⏳') ? 'thinks' : 'needs', text: tx.t(hint) } };
  });
}

/* ------------------------------------------------------------ Связь догадки с предупреждениями, одна причина — одна строка */

/**
 * Предупреждения «Обзора», к которым относится догадка или действие Аналитика (та же машина или заявка и та же
 * семья вопросов). Пусто — предупреждение ушло (проверка после внесения ответа, analystQuestions.js)
 */
export function warningsOf(kind, target, d, problems) {
  const keys = new Set(keysOf(kind, target, d || {}));
  if (!keys.size) return [];
  return (problems || []).filter((p) => {
    const type = typeOf(p);
    const fam = FAMILY[type];
    if (!fam || !(KINDS[fam] || []).includes(kind)) return false;
    const pk = keysOfProblem(p);
    if (!pk.some((k) => keys.has(k))) return false;
    if (fam === 'fleet') return fleetFits(d || {}, type, pk);
    if (fam === 'docs') return DOC_FIELDS.has(d?.field);
    if (fam === 'data') return !DOC_FIELDS.has(d?.field);
    return true;
  });
}

/**
 * Одна причина — одна строка (решение 22.12): предупреждения с одной и той же догадкой, вопросом или действием
 * Аналитика сливаются в первое; остальные — списком «та же причина» (same). Ошибка среди них — строка ошибкой
 */
export function mergeSameCause(problems) {
  const out = [];
  const first = new Map();
  for (const p of problems || []) {
    const a = p.an || {};
    const key = a.hyp ? `h:${a.hyp}` : a.q ? `q:${a.q}` : a.action && (a.state === 'fixed' || a.state === 'planned') ? `a:${a.action}` : null;
    const head = key ? first.get(key) : null;
    if (!head) {
      const x = { ...p };
      if (key) first.set(key, x);
      out.push(x);
      continue;
    }
    head.same = [...(head.same || []), { title: p.title || '', detail: p.detail || '', level: p.level || 'warning' }];
    if (p.level === 'error') head.level = 'error';
  }
  return out;
}
