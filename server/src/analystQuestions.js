/**
 * ============================================================================
 * 🔎 Аналитик ⑦ — вопросы в рабочей группе WhatsApp (решение владельца 12.12)
 * ============================================================================
 * Источник правды — рабочая группа: если в отчёте чего-то не хватает или дело «повисло», Аналитик
 * спрашивает в группе с номера компании, по-английски, ответом на отчёт.
 *
 *  Свежий отчёт (моложе 2 часов) — Booking / Rent / Extension / Accepted без главного (госномер, даты,
 *  телефон или ник клиента, сумма аренды, залог): «Please add: …» — сразу, в любое время и без перерыва:
 *  сотрудник только что написал, чем раньше уточнить, тем лучше. До 4 уточнений подряд по одной операции
 *  (следующее — только после ответа). После 4 не понял — внутренняя заявка админу со всей перепиской.
 *  Ответ дописывается в отчёт группы (journal.amendReport) — портал видит его, как будто так и написали.
 *
 *  Старые дела — один вопрос на сделку; новый вопрос о прошлой сделке отвлекает менеджера, поэтому только
 *  с 10:00 до 19:00 и не чаще раза в 2 часа (решение владельца 13.12):
 *   - аренда просрочена, возврата нет: «returned / extended to DD.MM»;
 *   - бронь не выдана: сначала Аналитик ищет ответ сам, не нашёл — один вопрос на второй день в 12:00,
 *     без напоминаний; потом бронь закрывается как «не выдана» (analystStale.js, решение 25.12);
 *   - в Автопрокате продлили, в группе ничего (только когда сверка с Автопрокатом включена): «yes / no»;
 *   - налог и страховка (พ.ร.บ.) истекли или осталось ≤ 7 дней, а продления Аналитик не нашёл: «новая дата
 *     или фото документа» (не больше 3 таких вопросов в день; разбор ответа — analystDocs.js);
 *   - техника в ремонте без даты окончания (даты нет и в сообщениях группы): «until DD.MM / ready»;
 *   - дата ремонта прошла, а техника ещё в ремонте (с 12:00 следующего дня): «ready / until DD.MM».
 *  Сообщение группы, в котором не хватает данных (нашёл Аналитик на проверке Наблюдателя, analystObserver.js):
 *  вопрос автору ответом на его сообщение — как свежий отчёт (сразу, без перерыва), до 4 уточнений, потом
 *  задача админу. Ответ дописывается в сообщение, и Аналитик проверяет его заново.
 *  По одной машине — один вопрос; о делах старше двух недель не спрашиваем; техпаспорта — одним списком в неделю;
 *  «покажите бронь» — бот показывает сам отчёт (analystQuiet.js, решение 25.12).
 *  Нет ответа — напоминание ответом на свой вопрос с отметкой @ автора отчёта (или того, кто менял машину в портале):
 *  одно, в 12:00 следующего дня; потом — «без ответа» в «Обзоре». Напоминание — тоже сообщение: не чаще одного
 *  в 2 часа вместе с новыми вопросами. О прошлых делах — не больше WORK_DAY_MAX сообщений в день, в закрытый день
 *  офиса ни одного (решение 01.01). Без предела: свежий отчёт, машину уже ждёт клиент, инвентаризация.
 *  Аренда, которая есть только в Автопрокате (идёт или закончилась до 3 дней назад), — вопрос сразу в рабочее время,
 *  с отметкой @; по ответу «клиент, телефон, сумма» Аналитик вносит её сам (analystWsRent.js, решение 25.12).
 *  Ответ своими словами разбирают правила, потом ИИ (задача «Спрашивать в рабочей группе» роли Аналитика);
 *  непонятен — строка в ⚠ с текстом ответа.
 *
 *  Догадки Аналитика (решение 22.12) владелец не разбирает: каждая открытая догадка сама становится вопросом —
 *  один вопрос в сообщении, варианты с номерами. Ответ, понятый на 90% и больше, Аналитик вносит сам и через
 *  10 минут проверяет, ушло ли предупреждение (не ушло — на следующем обходе будет следующий вопрос). Меньше 90% —
 *  переспрашивает в группе (до 2 раз), владельца не зовёт. Очередь: сначала то, что убирает предупреждения «Обзора»,
 *  потом где больше денег, потом самое старое. Деньги — админу в Telegram с кнопками (решение 01.01, ownerAsk.js).
 *  Бухгалтеру в финансовую группу — только с настройкой accountant.ask = '1': по-тайски, с отметкой @.
 *
 * Никогда: не меняет суммы, не пишет клиентам.
 * Пробный режим Аналитика: вопросы только копятся в списке вкладки «🔎 Аналитик», в группу не уходят.
 * Таблица analyst_questions (миграция 53).
 * ============================================================================
 */
import * as db from './db.js';
import { twinText } from './plateTwins.js';
import { nowIso, DAY_MS, workingMinutes, WORK_FROM_H, WORK_TO_H, BANGKOK_MS, escapeHtml } from './util.js';
import { analystOn, analystTasks, isDry, BY } from './analyst.js';
import { amendReport } from './journal/journal.js';
import { parseDate, reportDate, datesFor, contactIn, openPart, openOrder } from './journal/parse.js';
import { sameRent, headOf } from './rentTwins.js';
import { isSold } from './sold.js';
import { alreadyAnswered, unclearText } from './askGuard.js';
import { albumOf } from './quotedReport.js';
import { cancelIn } from './journal/cancelText.js';
import { TAX_PER_DAY } from './analystDocs.js';
import { getPortalSnapshot, portalSnapshotNow, invalidateFleet, plateKey, freePlatesLike, freeUnitsLike } from './fleet.js';
import { movesBooking } from './analystBookings.js';
import { addStatusEvent, addCheck, confirmAfterEvent, setEventWa, invalidateStatuses, StatusError, cancelledBookings, freeOnDates, repairStarts, statusHistories, sameModel } from './vehicleStatus.js';
import { closedRepairJob } from './analystStatus.js';
import { swapWaits, swapOpen, swapText, swapSaid, answerSwap } from './swapWait.js';
import { isWsRent, askNow, wsRentQuestion, wsRentTag, managerTag, readWsRent, enterByAnswer } from './analystWsRent.js';
import { getVehicle, listVehicles, setVehicleDocs, setRepair } from './fleetStore.js';
import { activeStaff } from './access.js';
import { roleOf, can } from './roles.js';
import { todayIso } from './dates.js';
import { HttpError, sendJson, readJson } from './http.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { regbookAskList, regbookOpen, readReplyBooks } from './analystPhotos.js';
import { yearAskItem, yearLeft, yearText, yearAnswer } from './yearAsk.js';
import { inventoryCandidate, inventoryLeft, inventoryText, freshItems, pingText, takeAnswer } from './analystInventory.js';
import { staleQuestions, staleOpen, closedActionOf, STALE_ASK_DAYS } from './analystStale.js';
import { oldMatter, sameQuestion, wantsToSee, weekOf, booksList, booksText, booksNamed, BOOKS_N } from './analystQuiet.js';
import { obsQuestion, stillReading } from './groupReader.js';
import { needOf, needThai, needSent, followNeeds, needReply } from './moneyNeeds.js';
import { followCash, cashFinReply } from './cashAsk.js';
import { followAccounts } from './accountAsk.js';
import { DEBT_OPTS, debtOf, debtText, readDebtAnswer } from './debtAsk.js';
import { COST_OPTS, costOf, costText, readCostAnswer } from './costAsk.js';
import { groupOptions, statusWords, fieldWords, valueWords, sourceWords, isDocField, readAnswer, aiAnswer, applyAnswer, OTHER_DATES, tagOf, accountantTag, moneyOf, accQuestionThai, accOptionsThai, ACC_KINDS, APPLY_PCT } from './analystAsk.js';
import { hasDate } from './reportDates.js';
import { payFinReply } from './apMoney.js';
import { accountantOn, canAskBoss, worthAsking, askBoss, bossFree, sweepBoss, closeBoss } from './ownerAsk.js';
import { dayOffNow } from './daysOff.js';
import { modelSaid, pickNow, plateByColour, vehicleFor } from './analystVehicle.js';
import { colourName } from './vehicleNames.js';
import { monthHooks } from './apRegistry.js';

// Свежий отчёт — спрашиваем, пока ему меньше 2 часов (потом — уже не «только что написал»)
const FRESH_MS = 2 * 3600000;
const MAX_TRIES = 4;                  // уточнений по одной операции
const PAUSE_MS = 2 * 60 * 60000;      // новый вопрос о прошлой сделке («отвлекает менеджера») — не чаще раза в 2 часа (решение владельца 13.12)
// «Вернули?» — не в тот же день: на возврат есть весь день. Спрашиваем не раньше 12:00 следующего дня
// (решение владельца 13.12). «Выдана?» — на второй день и один раз, без напоминаний (решение 25.12, analystStale.js)
const NEXT_DAY_HOUR = 12;
const UNCLEAR_SHOW_MS = 2 * DAY_MS;   // «Не понял ответ» — в ⚠ два дня
const LAST_KEY = 'analyst.q_last';
const FIN_LAST_KEY = 'analyst.q_last_fin';   // финансовая группа — свой перерыв 2 часа
const PINGS = 1;                      // напоминание без ответа — одно, в 12:00 следующего дня (решение 01.01: вопросов меньше)
const WORK_DAY_MAX = 3;               // сообщений о прошлых делах в рабочую группу за день, вместе с напоминаниями (решение 01.01)
const DAY_KEY = 'analyst.q_day';      // { day, n } — сколько уже ушло сегодня
const PING_WORK_MIN = 120;            // между напоминаниями — 2 рабочих часа (третье — в 12:00 следующего дня)
const REASKS = 2;                     // «не понял, ответьте номером» — не больше 2 раз
const VERIFY_MS = 10 * 60000;         // после внесения ответа: через 10 минут — ушло ли предупреждение
const ACC_WAIT_MS = 2 * DAY_MS;       // денежный вопрос — после отчёта бухгалтера за тот день или через 2 дня
const NOT_ISSUED_WAIT_MS = 7 * DAY_MS;   // «выдана?» без ответа, а бронь сама не закрылась — вопрос закрыт
const LATE_MS = 10 * DAY_MS;           // поздний ответ «issued» на закрытый вопрос: бронь вернуть и записать выдачу
const SHOWS = 2;                       // «покажите бронь»: отчёт показываем не больше 2 раз на вопрос
const NO_BOOK = /\bno book\b|\bno\b.*\bbook\b|don'?t have|do not have|not here|\bbank\b|leasing|finance company|нет техпаспорта|техпаспорта нет|в банке|лизинг|ไม่มี|อยู่ที่ไฟแนนซ์|ไฟแนนซ์/i;
const MARK = (id) => `[portal #an${id}]`;
// Вопрос автору по сообщению группы: само сообщение — не старше 3 дней (дальше уже не вспомнят)
const MSG_KEEP_MS = 3 * DAY_MS;
// «До какого числа ремонт?» — не раньше чем через 3 часа после начала ремонта (вдруг сами укажут)
const REPAIR_ASK_AFTER_MS = 3 * 3600000;

const q = {
  byKey: db.raw.prepare('SELECT * FROM analyst_questions WHERE key = ?'),
  byId: db.raw.prepare('SELECT * FROM analyst_questions WHERE id = ?'),
  add: db.raw.prepare(`INSERT INTO analyst_questions (at, key, deal, msg_id, plate, fresh, question, state, data)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?) ON CONFLICT(key) DO NOTHING`),
  inState: db.raw.prepare('SELECT * FROM analyst_questions WHERE state = ? ORDER BY id'),
  asked: db.raw.prepare("UPDATE analyst_questions SET state = 'asked', question = ?, asked_at = ?, sent_id = ?, data = ? WHERE id = ?"),
  setState: db.raw.prepare('UPDATE analyst_questions SET state = ?, data = ? WHERE id = ?'),
  answered: db.raw.prepare('UPDATE analyst_questions SET state = ?, answer = ?, answer_msg_id = ?, answered_at = ?, data = ? WHERE id = ?'),
  recent: db.raw.prepare('SELECT * FROM analyst_questions ORDER BY id DESC LIMIT ?'),
  since: db.raw.prepare('SELECT * FROM analyst_questions WHERE at >= ? ORDER BY id DESC'),
  reports: db.raw.prepare(`SELECT id, ts, kind, author, author_name, text, data, status FROM wa_messages
    WHERE kind IN ('booking', 'issue', 'extension', 'return') AND status != 'ignored' AND ts >= ? ORDER BY ts`),
  report: db.raw.prepare('SELECT id, ts, kind, author, author_name, text, data, status FROM wa_messages WHERE id = ?'),
  fullMsg: db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?'),
  replies: db.raw.prepare(`SELECT id, ts, author, author_name, text, media_count FROM wa_messages
    WHERE (quoted_id = ? OR quoted_id = ?) AND ts > ? ORDER BY ts`),
  // Последний отчёт группы по госномеру (чтобы спросить ответом на него)
  lastReport: db.raw.prepare(`SELECT m.id, m.author, m.text FROM wa_messages m JOIN wa_message_plates p ON p.message_id = m.id
    WHERE p.plate = ? AND m.kind IN (?, ?) AND m.status != 'ignored' AND instr(COALESCE(m.text, ''), '[portal ') = 0
    ORDER BY m.ts DESC LIMIT 1`),
  // Последний отчёт о сроке аренды (выдача, продление, замена на эту машину) — откуда дата «аренда кончилась»
  lastRentReport: db.raw.prepare(`SELECT m.id, m.ts, m.kind, m.data, p.role FROM wa_messages m JOIN wa_message_plates p ON p.message_id = m.id
    WHERE p.plate = ? AND p.role != 'later' AND (m.kind IN ('issue', 'extension') OR (m.kind = 'changed' AND p.role = 'to')) AND m.status != 'ignored'
      AND m.repeat_of IS NULL AND instr(COALESCE(m.text, ''), '[portal ') = 0 ORDER BY m.ts DESC LIMIT 1`),
  // Вопросы по гипотезе (deal = 'hyp:<id>'): открытый и сколько всего
  setText: db.raw.prepare("UPDATE analyst_questions SET question = ?, data = ? WHERE id = ? AND state = 'queued'"),
  hypOpen: db.raw.prepare("SELECT * FROM analyst_questions WHERE deal = ? AND state IN ('queued', 'asked') ORDER BY id DESC LIMIT 1"),
  hypCount: db.raw.prepare('SELECT COUNT(*) AS n FROM analyst_questions WHERE deal = ?'),
  // Вопрос так и не задали, а дело снова открыто — обратно в очередь («больше не спрашивать» — не возвращаем)
  requeue: db.raw.prepare("UPDATE analyst_questions SET state = 'queued' WHERE deal = ? AND state = 'gone' AND sent_id IS NULL AND answered_at IS NULL AND instr(data, '\"badText\"') = 0"),
  badText: db.raw.prepare("SELECT * FROM analyst_questions WHERE state = 'gone' AND sent_id IS NULL AND instr(data, '\"badText\"') > 0"),
  // Вопросы о номере в этом сообщении: сам вопрос, «чего не хватает», догадка о записи
  aboutMsg: db.raw.prepare("SELECT * FROM analyst_questions WHERE msg_id = ? AND state IN ('queued', 'asked', 'unclear') AND instr(data, '\"fin\":true') = 0"),
  hypState: db.raw.prepare('SELECT state FROM analyst_hypotheses WHERE id = ?'),
  hypKeyNo: db.raw.prepare("SELECT 1 FROM analyst_hypotheses WHERE key = ? AND state = 'no' LIMIT 1"),
  yearOpen: db.raw.prepare("SELECT id FROM analyst_questions WHERE key LIKE 'year:%' AND state = 'queued' LIMIT 1"),
  taxAsked: db.raw.prepare("SELECT COUNT(*) AS n FROM analyst_questions WHERE key LIKE 'tax:%' AND asked_at >= ?"),
  booksAsked: db.raw.prepare("SELECT * FROM analyst_questions WHERE key LIKE 'regbooks:%' AND state IN ('queued', 'asked') AND id != ?"),
  // Машины, о которых в рабочей группе уже спрашивали сегодня
  platesAsked: db.raw.prepare("SELECT plate FROM analyst_questions WHERE asked_at >= ? AND COALESCE(plate, '') != '' AND instr(data, '\"fin\":true') = 0"),
  lateIssued: db.raw.prepare("SELECT * FROM analyst_questions WHERE key LIKE 'notissued:%' AND state IN ('gone', 'expired') AND sent_id IS NOT NULL AND asked_at >= ? ORDER BY id"),
  msgAnswered: db.raw.prepare('UPDATE analyst_questions SET state = ?, question = ?, data = ? WHERE id = ?'),
  // Брони из отчётов группы (без пометки портала, не повторы) — искать среди них брони без госномера
  bookings: db.raw.prepare(`SELECT id, ts, author, author_name, text, data FROM wa_messages
    WHERE kind = 'booking' AND status != 'ignored' AND repeat_of IS NULL AND ts >= ? AND instr(COALESCE(text, ''), '[portal ') = 0 ORDER BY ts`),
  openForMsg: db.raw.prepare("SELECT * FROM analyst_questions WHERE (key = ? OR key = ?) AND state IN ('queued', 'asked', 'unclear')"),
  openHyps: db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE state = 'open' ORDER BY id"),
  hypRow: db.raw.prepare('SELECT * FROM analyst_hypotheses WHERE id = ?'),
  // О сообщении уже спросили в группе и ждём ответа (кроме вопросов бухгалтеру) — второй вопрос о нём не задаём
  msgAsked: db.raw.prepare("SELECT * FROM analyst_questions WHERE msg_id = ? AND state = 'asked' AND id != ? AND instr(data, '\"fin\":true') = 0"),
  obsOpen: db.raw.prepare("SELECT 1 FROM analyst_hypotheses WHERE state = 'open' AND kind = 'obs' AND target = ? LIMIT 1"),
  // Отчёты о бронях и выдачах с пересадкой (в них есть части аренды)
  parted: db.raw.prepare(`SELECT id, ts, kind, text, data FROM wa_messages WHERE kind IN ('booking', 'issue') AND status != 'ignored' AND repeat_of IS NULL
    AND id != ? AND ts > ? AND instr(data, '"same":true') > 0 ORDER BY ts DESC`),
  hypGone: db.raw.prepare("UPDATE analyst_hypotheses SET state = 'gone', decided_at = ? WHERE id = ? AND state = 'open'"),
  obsAsked: db.raw.prepare("SELECT COUNT(*) AS n FROM analyst_hypotheses WHERE kind = 'obs' AND target = ?"),
  setHypData: db.raw.prepare('UPDATE analyst_hypotheses SET data = ? WHERE id = ?'),
  // Отчёт бухгалтера за этот день (или позже) уже есть
  accDay: db.raw.prepare('SELECT 1 FROM fin_daily WHERE day >= ? LIMIT 1'),
  // Кто последним менял машину в портале — отметить его, если отчёта группы нет
  lastEvent: db.raw.prepare('SELECT by_email FROM vehicle_events WHERE plate_key = ? AND by_email IS NOT NULL ORDER BY id DESC LIMIT 1'),
  toVerify: db.raw.prepare("SELECT * FROM analyst_questions WHERE state = 'answered' AND answered_at >= ? AND instr(data, '\"verifyAt\"') > 0")
};

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const dm = (iso) => (iso ? `${String(iso).slice(8, 10)}.${String(iso).slice(5, 7)}` : '…');
const clip = (s, n = 300) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
/** 12:00 по Бангкоку следующего дня после дня day (YYYY-MM-DD) */
export const nextDayNoon = (day) => Date.parse(`${day}T${String(NEXT_DAY_HOUR).padStart(2, '0')}:00:00+07:00`) + DAY_MS;
const isWorkTime = (now) => { const h = new Date(now + BANGKOK_MS).getUTCHours(); return h >= WORK_FROM_H && h < WORK_TO_H; };
const carName = (car) => [car.model || car.wsModel, car.plate ? `#${String(car.plate).replace(/^#/, '')}` : ''].filter(Boolean).join(' ');

/* ------------------------------------------------------------ Чего не хватает в отчёте */

const RENT_KEYS = ['rent', 'rent_delivery', 'received', 'booking_received', 'total', 'left', 'to_receive'];
const DEPOSIT_KEYS = ['deposit', 'deposit_received'];
const NO_DEPOSIT_RE = /\b(no|without|w\/o)\s+deposit\b|\bdeposit\s*[:\-–]?\s*(no|none|0|nil)\b|без\s+залога/i;

// Подсказка в вопросе — как дописать (по-английски, как пишут отчёты)
export const FIELD_HINT = {
  plate: 'plate number (#1234)',
  part: 'plate of the vehicle the client changes to (#1234)',
  dates: 'rental dates (From: DD.MM, To: DD.MM)',
  to: 'return date (To: DD.MM)',
  contact: 'client phone or nick (Contact: …)',
  rent: 'rent amount (Rent: … THB)',
  deposit: 'deposit (Deposit: … or «no deposit»)'
};
// Пример, когда ответ прочитать не вышло: прислать только это
const FIELD_EXAMPLE = {
  plate: '#1234', part: '#1234', dates: 'From: 20.12, To: 25.12', to: 'To: 25.12', contact: 'Contact: +66 81 234 5678', rent: 'Rent: 5000 THB', deposit: 'Deposit: 3000 THB'
};
const FIELD_RU = { plate: 'госномер', part: 'номер второй машины', dates: 'даты', to: 'дата возврата', contact: 'телефон или ник клиента', rent: 'сумма аренды', deposit: 'залог' };

/** Чего не хватает в отчёте группы: ['plate', 'to', …] */
export function missingOf(kind, data, text = '') {
  const f = data?.fields || {};
  const money = f.money || [];
  const hasPlate = (data?.plates || []).some((p) => p.role === 'main');
  const hasEnd = Boolean(f.to || f.days || f.months);
  const out = [];
  if (kind === 'booking') {
    // Бронь — всегда на конкретную машину (решение владельца 22.12): «X2 ADV350» — нужны два госномера
    const mains = (data?.plates || []).filter((p) => p.role === 'main').length;
    if (mains < qtyOf(f)) out.push('plate');
    if (!f.from || !hasEnd) out.push('dates');
    if (!f.contact) out.push('contact');
  } else if (kind === 'issue') {
    if (!hasPlate) out.push('plate');
    if (!hasEnd) out.push('to');
    if (!f.contact) out.push('contact');
    if (!money.some((m) => RENT_KEYS.includes(m.key))) out.push('rent');
    if (!money.some((m) => DEPOSIT_KEYS.includes(m.key)) && !f.noDeposit && !NO_DEPOSIT_RE.test(`${text}\n${f.analystAdd || ''}`)) out.push('deposit');
  } else if (kind === 'extension') {
    if (!hasPlate) out.push('plate');
    if (!hasEnd) out.push('to');
  } else if (kind === 'return') {
    if (!hasPlate) out.push('plate');
  }
  // Аренда с пересадкой, а номер второй машины не написали («Forza300 05.01–09.01»); то же — вторая машина заказа
  if (['booking', 'issue'].includes(kind) && (openPart(f) || openOrder(f))) out.push('part');
  return out;
}

/** «plate of Forza300 for 05.01–09.01 (#1234)»: чего не хватает — словами; у пересадки называем модель и дни */
const hintOf = (k, d) => (k === 'part' && d?.part ? `plate of ${d.part.model || 'the second vehicle'} for ${dm(d.part.from)}–${dm(d.part.to)} (#1234)` : FIELD_HINT[k]);
/** «Да» на вопрос «это #7051?» */
const YES_RE = /^\s*(?:yes|yep|yeah|ok(?:ay)?|correct|right|sure|да|верно|ага|ใช่|ถูก)(?![\p{L}])/iu;

/** Сколько машин в брони: «X2 Honda ADV350», «2x ADV», «2* Forza» — 2; иначе 1 */
const QTY_RE = /^\s*(?:x\s*(\d)|(\d)\s*[x×*])\s/i;
export function qtyOf(f) {
  const m = String(f?.model || '').match(QTY_RE);
  return m ? Math.max(1, Number(m[1] || m[2])) : 1;
}

/* ------------------------------------------------------------ Бронь без госномера */

const PLATELESS_LOOKBACK_MS = 240 * DAY_MS;   // брони делают за несколько месяцев
const digits8 = (v) => String(v?.phone || v || '').replace(/\D/g, '').slice(-8);
const addDaysIso = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** Модель и даты брони из отчёта группы: { model, from, to } */
function bookingFacts(data, text = '') {
  const f = data?.fields || {};
  const from = f.from || null;
  const to = f.to || (from && Number(f.days) > 0 ? addDaysIso(from, Number(f.days)) : null);
  return { model: String(f.model || modelSaid(data, text, listVehicles())).trim(), from, to, contact: f.contact || null };
}

/**
 * Брони из отчётов группы без госномера, которые ещё впереди (с сегодня): [{ id, ts, author, authorName, text,
 * model, from, to, qty, have }]. Бронь уже внесли в портал (coveredInPortal) или отменили — не считаем. snap — снимок портала (чтобы не строить заново)
 */
export function platelessBookings(now = Date.now(), snap = null) {
  const today = todayIso(new Date(now));
  let cancelled = new Set();
  try { cancelled = new Set([...cancelledBookings().keys()].map((k) => (String(k).match(/^group:([^:]+):/) || [])[1]).filter(Boolean)); } catch { cancelled = new Set(); }
  const out = [];
  for (const r of q.bookings.all(new Date(now - PLATELESS_LOOKBACK_MS).toISOString())) {
    const data = parse(r.data, {});
    if (!missingOf('booking', data, r.text).includes('plate')) continue;
    const b = bookingFacts(data, r.text);
    if (!b.from || b.from < today || cancelled.has(String(r.id))) continue;
    const qty = qtyOf(data.fields);
    const have = (data.plates || []).filter((p) => p.role === 'main').map((p) => p.plate);
    if (snap && coveredInPortal({ ...b, contact: b.contact || contactIn(r.text) }, snap)) continue;
    out.push({ id: r.id, ts: r.ts, author: r.author, authorName: r.author_name, text: r.text, model: b.model, from: b.from, to: b.to, qty, have });
  }
  return out;
}

/** Телефон клиента (последние 8 цифр); '' — телефона нет («+000000» из Автопроката — тоже) */
const phoneOf = (v) => { const d = digits8(v); return d.length === 8 && !/^0+$/.test(d) ? d : ''; };
/** Ник клиента: «@nick» из контакта отчёта или из имени в карточке («Anna @nick») */
const nickOf = (v) => String(v && typeof v === 'object' ? `${v.name || ''} ${v.phone || ''}` : v || '').match(/@([A-Za-z]\w{2,31})/)?.[1].toLowerCase() || '';

/**
 * Та же бронь уже есть в портале: на машину этой модели — тот же день начала и тот же клиент (или те же даты);
 * на любую машину — тот же клиент (телефон или @ник) и те же даты: модель в отчёте бывает не узнать, или в нём
 * две брони разом («1. Toyota Veloz 2. Hyundai Staria»)
 */
function coveredInPortal(b, snap) {
  const like = b.model ? freePlatesLike(b.model, b.from, b.to || b.from, snap).units.map(plateKey) : [];
  const phone = phoneOf(b.contact);
  const nick = nickOf(b.contact);
  // ±1 день: начало брони в портале — расчётный час, в отчёте — только дата
  const near = (a, iso) => Number.isFinite(Date.parse(a)) && Math.abs(Date.parse(a) - Date.parse(`${iso}T12:00:00+07:00`)) <= 1.5 * DAY_MS;
  return (snap.cars || []).some((c) => (c.segments || []).concat(c.plan || []).some((x) => {
    if (!['reserve', 'rent'].includes(x.kind) || !x.from || !near(x.from, b.from)) return false;
    const xp = phoneOf(x.client);
    const xn = nickOf(x.client);
    const same = phone && xp ? phone === xp : nick && xn ? nick === xn : null;
    const dates = Boolean(b.to && x.to && near(x.to, b.to));
    return like.includes(plateKey(c.plate)) ? same ?? dates : same === true && dates;
  }));
}

/**
 * Машину для брони из группы выбрали в портале («Обзор» или вопрос Аналитика): «#госномер» дописывается в отчёт,
 * как ответ в группе. Только машина парка, свободная на даты брони. Открытые вопросы по этому отчёту — отвечены
 */
export async function setBookingPlate(msgId, plate, staff, now = Date.now()) {
  const report = q.report.get(String(msgId || ''));
  if (!report || report.kind !== 'booking') throw new HttpError(404, 'not_found');
  const data = parse(report.data, {});
  if (!missingOf('booking', data, report.text).includes('plate')) throw new HttpError(409, 'has_plate');
  const snap = await getPortalSnapshot().catch(() => null);
  const pk = plateKey(String(plate || '').replace(/^#/, ''));
  const car = pk ? (snap?.cars || []).find((c) => plateKey(c.plate) === pk) : null;
  if (!car) throw new HttpError(400, 'unknown_plate');
  const b = bookingFacts(data, report.text);
  if (b.from && !freeOnDates(car, b.from, b.to || b.from)) throw new HttpError(409, 'busy');
  const res = amendReport(report.id, `#${car.plate}`);
  if (!res) throw new HttpError(409, 'not_saved');
  invalidateStatuses();
  invalidateFleet();
  const left = missingOf('booking', parse(res.row.data, {}), res.row.text);
  const by = staff?.name || staff?.email || 'portal';
  const at = new Date(now).toISOString();
  for (const row of q.openForMsg.all(`fresh:${report.id}`, `noplate:${report.id}`)) {
    const d = parse(row.data, {});
    d.answers = [...(d.answers || []), { at, by, text: `#${car.plate}`, portal: true }];
    d.missing = d.kind === 'noplate' ? left.filter((k) => k === 'plate') : left;
    if (d.missing.length) { q.setState.run(row.state, JSON.stringify(d), row.id); continue; }
    d.result = 'filled';
    d.portalBy = by;
    q.answered.run('answered', clip(`#${car.plate} — ${by}, портал`, 300), null, at, JSON.stringify(d), row.id);
  }
  console.log(`Booking ${report.id}: plate #${car.plate} chosen in the portal by ${by}`);
  return { plate: car.plate, missing: left.filter((k) => k === 'plate') };
}

/** POST /api/staff/bookings/noplate { msg, plate } — кто может бронировать (и владелец, админ) */
export async function noPlateRoute(staff, req, res) {
  if (!can(staff, 'op_booking.edit') && !isOwnerOrAdmin(staff)) throw new HttpError(403, 'no_section_access');
  const body = await readJson(req, 1024);
  const out = await setBookingPlate(body.msg, body.plate, staff);
  await import('./dashboard.js').then((m) => m.resetProblemsCache()).catch(() => null);
  sendJson(res, 200, { ok: true, ...out });
}

/**
 * «Обзор»: бронь из группы без госномера — ошибка продаж (решение владельца 22.12). pick — свободные машины этой
 * модели на даты брони, для кнопок «Выбрать технику»
 */
export function platelessProblems(tx, now = Date.now(), snap = null) {
  const out = [];
  for (const b of platelessBookings(now, snap)) {
    const fr = b.model ? freePlatesLike(b.model, b.from, b.to || b.from, snap) : { model: null, free: [], units: [], cars: [] };
    const colour = (p) => { const c = fr.cars.find((x) => x.plate === p)?.colours?.[0]; return c ? ` ${colourName(c, tx.lang)}` : ''; };
    const dates = `${dm(b.from)}–${dm(b.to || b.from)}`;
    const need = b.qty > 1 ? tx.t('noPlate.qty', { n: b.qty, have: b.have.length }) : '';
    const free = fr.free.filter((p) => !b.have.map(plateKey).includes(plateKey(p)));
    out.push({
      dept: 'sales', group: 'bookings', code: 'booking_noplate', level: 'error', msg: b.id,
      title: tx.t('noPlate.title', { model: b.model || '—', dates }),
      detail: `${tx.t('noPlate.detail', { when: tx.dateTime(Date.parse(b.ts)), by: b.authorName ? ` · ${b.authorName}` : '' })}${need ? ` ${need}` : ''} ${
        !fr.model ? tx.t('noPlate.noModel') : free.length ? tx.t('noPlate.free', { list: free.slice(0, 6).map((p) => `#${p}${colour(p)}`).join(', ') }) : tx.t('noPlate.none', { model: fr.model })}`,
      pick: { msg: b.id, free: free.slice(0, 8), from: b.from, to: b.to || b.from }
    });
  }
  return out;
}

/** Строка вопроса: какие машины этой модели свободны на даты брони — «#284 green · #7032 grey» */
function freeLine(fr, from, to) {
  if (!fr?.model || !from) return '';
  const dates = `${dm(from)}–${dm(to || from)}`;
  const colour = (p) => { const c = (fr.cars || []).find((x) => plateKey(x.plate) === plateKey(p))?.colours?.[0]; return c ? ` ${c}` : ''; };
  return fr.free.length
    ? `Free ${fr.model} for ${dates}: ${fr.free.slice(0, 6).map((p) => `#${p}${colour(p)}`).join(' · ')}.`
    : `No ${fr.model} is free for all of ${dates} — please choose another vehicle.`;
}

/* ------------------------------------------------------------ Тексты вопросов */

function freshText(row, missing, how, d = null) {
  if (d?.kind === 'msg') {
    const head = how === 'again' ? '🤔 Thanks! One more question' : how === 'unclear' ? '🤔 Sorry, I didn\'t get it' : '🔎 Please clarify';
    // «Какая бронь отменена?» — варианты строками (cancelReport.js)
    if (d.cancel) return `🔎 ${d.question}\n${MARK(row.id)}`;
    return `${head}: ${d.question}\nReply to this message.\n${MARK(row.id)}`;
  }
  const list = missing.map((k) => hintOf(k, d)).join(', ');
  // Номер уже можно предположить (назвали раньше или свободна одна машина) — спрашиваем «это #7051?»
  if (d?.guess && missing.length === 1 && missing[0] === 'part' && how === 'first') {
    return `🔁 ${d.part.model || 'The second vehicle'} for ${dm(d.part.from)}–${dm(d.part.to)}: is it #${d.guess}?\nReply "yes" or send the right plate.\n${MARK(row.id)}`;
  }
  const free = (missing.includes('plate') || missing.includes('part')) && d?.free ? `${freeLine(d.free, d.from, d.to)}\n` : '';
  const tail = `${free}Reply to this message.\n${MARK(row.id)}`;
  const example = missing.map((k) => FIELD_EXAMPLE[k]).join(', ');
  // «Уже есть в отчёте» — перечитал и не нашёл: так и сказать, а не «не понял»
  if (how === 'already') return `🔎 I read the report again but can't find it: ${list}.\nPlease send just this, for example: ${example}\n${tail}`;
  // Одну и ту же фразу не повторяем: второй раз — с примером, третий — последний, дальше задача админу
  if (how === 'unclear' && d?.unclear === 2) return `🤔 I still can't read it. Please send just this, for example: ${example}\n${tail}`;
  if (how === 'unclear' && d?.unclear > 2) return `🤔 Still missing: ${list}. If you don't have it, just say so — I'll pass it to the admin.\n${tail}`;
  const head = how === 'again' ? '📝 Thanks! Still missing' : how === 'unclear' ? '🤔 Sorry, I didn\'t get it. Please add' : '📝 Please add to this report';
  return `${head}: ${list}.\n${tail}`;
}

function oldText(row, d) {
  if (d.kind === 'hyp') {
    const list = optList(d.opts);
    // Бухгалтеру — по-тайски, с отметкой @ (решение 22.12)
    if (d.fin) return `${d.tag ? `@${d.tag.at} ` : ''}🔎 ${d.body}\n${list}\nตอบเป็นตัวเลข หรือพิมพ์อธิบายได้เลยค่ะ\n${MARK(row.id)}`;
    const at = d.tag ? `@${d.tag.at} ` : '';
    if (d.wsRent) return `🔎 ${at}${d.body}\n${list}\nReply like: «John, +66 81 234 5678, 11520 THB» or «2».\n${MARK(row.id)}`;
    return list ? `🔎 ${d.body}\n${list}\nReply with the number or in your own words.\n${MARK(row.id)}`
      : `🔎 ${d.body}\nReply to this message in your own words.\n${MARK(row.id)}`;
  }
  if (d.kind === 'noplate') {
    const free = d.free ? `${freeLine(d.free, d.from, d.to)}\n` : '';
    const need = d.qty > 1 ? ` (${d.qty} vehicles)` : '';
    return `🔎 Booking ${d.what || ''} ${dm(d.from)}–${dm(d.to || d.from)}${need} has no plate number — which vehicle is it?\n${free}Reply with the plate (#1234).\n${MARK(row.id)}`;
  }
  if (d.kind === 'overdue') return `🔎 ${d.what}: rent ended ${dm(d.until)}${d.why ? ` (${d.why})` : ''}. Returned?\nReply: «returned» or «extended to DD.MM».\n${MARK(row.id)}`;
  if (d.kind === 'swap') return `${swapText(d)}\n${MARK(row.id)}`;
  if (d.kind === 'notissued') {
    // Бронь с предоплатой — с отметкой @ автору; иначе закроется сама, об этом и предупреждаем (решение 25.12)
    const pay = d.paid > 0 ? `, prepayment ${Number(d.paid).toLocaleString('en-US')} THB` : '';
    return `🔎 ${d.tag ? `@${d.tag.at} ` : ''}${d.what}: booking ${dm(d.from)}${d.to ? `–${dm(d.to)}` : ''}${pay} — issued?\nReply: «issued», «cancelled» or «new date DD.MM». No answer — I'll close this booking as not issued.\n${MARK(row.id)}`;
  }
  if (d.kind === 'repair_date') return `🔎 ${d.what}: in repair since ${dm(d.from)}. Until when?\nReply: «until DD.MM» or «ready» if it is already fixed.\n${MARK(row.id)}`;
  if (d.kind === 'repair_ready') return `🔧 ${d.tag ? `@${d.tag.at} ` : ''}${d.what}: the repair job S-${d.jobId} was closed on ${dm(d.doneDay)}, but the vehicle is still marked «in repair». Is it ready for rent?\nReply: «ready» or a new date «until DD.MM».\n${MARK(row.id)}`;
  if (d.kind === 'repair_late') return `🔎 ${d.what}: repair was planned until ${dm(d.until)}. Is it ready?\nReply: «ready» or a new date «until DD.MM».\n${MARK(row.id)}`;
  if (d.kind === 'tax') {
    const dmy = `${dm(d.until)}.${String(d.until || '').slice(0, 4)}`;
    return `🔎 ${d.what}: tax & insurance (พ.ร.บ.) ${d.days < 0 ? 'expired' : 'expires'} ${dmy}. Renewed?\nReply with the new date (DD.MM.YYYY) or send a photo of the new document. «not yet» — if not renewed yet.\n${MARK(row.id)}`;
  }
  if (d.kind === 'regbooks') return `${booksText(d)}\n${MARK(row.id)}`;
  if (d.kind === 'inventory') return `${inventoryText(d)}\n${MARK(row.id)}`;
  if (d.kind === 'debt') return `${debtText(d)}\n${MARK(row.id)}`;
  if (d.kind === 'cost') return `${costText(d)}\n${MARK(row.id)}`;
  if (d.kind === 'year') return `${yearText(d)}\n${MARK(row.id)}`;
  if (d.kind === 'regbook') {
    return `🔎 ${d.what}: please send a photo of the registration book (เล่มทะเบียน) — the page with the frame number and the year.\nReply to this message with the photo. «no book» — if we don't have it here.\n${MARK(row.id)}`;
  }
  return `🔎 Avtoprokat: ${d.what} extended to ${dm(d.wsUntil)} — correct?\nReply «yes» or «no».\n${MARK(row.id)}`;
}

/** Варианты с номерами: «1. …\n2. …» */
const optList = (opts) => (opts || []).map((o, i) => `${i + 1}. ${o.label}`).join('\n');

/** Переспросить «выдали?» после непонятного ответа: те же варианты, с примером причины */
function reaskText(row, d) {
  return `🤔 Sorry, I didn't get it. ${d.what}: booking from ${dm(d.from)}.\nReply: «issued», «cancelled — client didn't come / refused / we cancelled» or «new date DD.MM».\n${MARK(row.id)}`;
}

/* ------------------------------------------------------------ Разбор ответа */

const RE = {
  returned: /\b(returned|is back|came back|got (it|the \w+) back|accepted|вернул[аи]?|вернули|сдал[аи]?|приняли)\b/i,
  extended: /\b(extend(ed|s)?|extension|prolong(ed)?|продлил[аи]?|продлили|продлен[аы]?)\b/i,
  issued: /\b(issued|rented( out)?|given|handed( over)?|delivered|picked up|took it|выдал[аи]?|выдали|выдан[аы]?)\b/i,
  newDate: /\b(new date|moved|postponed?|reschedul\w*|another date|перенес\w*|перенос\w*)\b/i,
  yes: /^\s*(yes|yep|yeah|correct|right|true|confirmed?|да|верно|ок|ok|okay|👍)(?![\p{L}])/iu,
  no: /^\s*(no|nope|wrong|incorrect|not true|нет|неверно)(?![\p{L}])/iu,
  ready: /\b(ready|done|finished|fixed|repaired|ok now|works now|готов\w*|сделал\w*|починил\w*|отремонтир\w*)\b/i
};

/** Дата из ответа: ближайшая будущая (в декабре «05.01» — январь следующего года) */
function dateIn(text, now) {
  const iso = parseDate(text, new Date(now));
  if (!iso) return null;
  const today = todayIso(new Date(now));
  if (iso < today && Date.parse(`${today}T00:00:00Z`) - Date.parse(`${iso}T00:00:00Z`) > 60 * DAY_MS) return `${Number(iso.slice(0, 4)) + 1}${iso.slice(4)}`;
  return iso;
}

/** Ответ на старое дело правилами: { action, date } или null */
export function ruleAnswer(kind, text, now = Date.now()) {
  const s = String(text || '');
  const date = dateIn(s, now);
  if (kind === 'overdue') {
    if (RE.extended.test(s) && date) return { action: 'extended', date };
    if (RE.returned.test(s) && !RE.extended.test(s)) return { action: 'returned', date: null };
    return null;
  }
  if (kind === 'repair_date' || kind === 'repair_late' || kind === 'repair_ready') {
    // «until 20.12», «ready by 20.12» — ремонт до даты; «ready», «done» — ремонт закончен
    if (date && date >= todayIso(new Date(now))) return { action: 'until', date };
    // «Готова?» — «yes» и есть ответ
    if (kind === 'repair_ready' && RE.yes.test(s) && !/\b(but|not)\b|\bно\b|\bне\b/i.test(s)) return { action: 'done', date: null };
    if (RE.ready.test(s) && !/\bnot\s+(yet\s+)?(ready|done|finished|fixed)\b|не\s+готов/i.test(s)) return { action: 'done', date: null };
    return null;
  }
  if (kind === 'notissued') {
    // «Canseled», «отменили» — да; «not cancelled», «if he cancels» — нет (cancelText.js)
    if (cancelIn(s)?.sure || /\bnot\s+coming\b/i.test(s)) return { action: 'cancelled', date: null };
    // «issued 12.12» — выдали в этот день (не позже сегодня); просто «issued» — в день брони
    if (RE.issued.test(s)) return { action: 'issued', date: date && date <= todayIso(new Date(now)) ? date : null };
    if (date && (RE.newDate.test(s) || /^\s*[\d./\s-]+\s*$/.test(s))) return { action: 'new_date', date };
    return null;
  }
  if (RE.yes.test(s)) return { action: 'yes', date: null };
  if (RE.no.test(s)) return { action: 'no', date: null };
  return null;
}

const OLD_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['action', 'date'],
  properties: {
    action: { type: 'string', enum: ['returned', 'extended', 'issued', 'cancelled', 'new_date', 'yes', 'no', 'until', 'done', 'unclear'] },
    date: { type: 'string', description: 'YYYY-MM-DD for «extended to», «new date», «repair until» or the day it was issued («issued 12.12»), else empty' }
  }
};
const FRESH_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['understood', 'lines'],
  properties: {
    understood: { type: 'boolean' },
    lines: { type: 'array', items: { type: 'string' }, description: 'Report lines in the company format, e.g. «To: 15.12.2026», «Contact: +66…», «Rent: 12000 THB», «Deposit: 5000 THB», «no deposit», «#1234»' }
  }
};

async function askAi(system, text, schema) {
  const { askStructured } = await import('./ai/claude.js');
  const { result } = await askStructured({ system, content: [{ type: 'text', text }], schema, purpose: 'analyst_answer', bot: 'analyst', effort: 'medium', staff: null });
  return result;
}

async function aiOld(kind, question, answer, now) {
  try {
    const r = await askAi(`You read short answers of rental company staff in a WhatsApp work group (English, Russian or Thai, often brief).
Today is ${todayIso(new Date(now))} (Bangkok). Classify the answer to the bot question. Use «unclear» when unsure. Never guess dates.`,
    `Question: ${question}\nAnswer: ${answer}`, OLD_SCHEMA);
    if (!r || r.action === 'unclear') return null;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(r.date || '') ? r.date : null;
    if ((r.action === 'extended' || r.action === 'new_date' || r.action === 'until') && !date) return null;
    const allowed = { overdue: ['returned', 'extended'], notissued: ['issued', 'cancelled', 'new_date'], wsext: ['yes', 'no'],
      repair_date: ['until', 'done'], repair_late: ['until', 'done'], repair_ready: ['until', 'done'] }[kind] || [];
    return allowed.includes(r.action) ? { action: r.action, date } : null;
  } catch (err) {
    console.error('Analyst answer AI failed:', err.code || err.message);
    return null;
  }
}

/** Строка «Contact: …» от ИИ — только если этот телефон или ник есть в отчёте или в ответе (не придуман) */
function realContact(line, source) {
  const v = line.match(/^contact\s*:\s*(.+)$/i)?.[1];
  if (!v) return true;
  const digits = v.replace(/\D/g, '');
  if (digits.length >= 7) return source.replace(/\D/g, '').includes(digits.slice(-7));
  const nick = v.match(/[\p{L}_][\p{L}\d_.]{2,}/u)?.[0];
  return Boolean(nick) && source.toLowerCase().includes(nick.toLowerCase());
}

async function aiFresh(reportText, missing, answer, now) {
  try {
    const r = await askAi(`You help fill a rental report from a WhatsApp work group. Staff answered what was missing, in free words.
Today is ${todayIso(new Date(now))} (Bangkok). Turn the answer into report lines in the company format. Only what the answer says; if it says the data is already in the report, copy it from the report exactly. Never invent.`,
    `Report:\n${reportText}\n\nMissing: ${missing.map((k) => FIELD_HINT[k]).join(', ')}\n\nAnswer: ${answer}`, FRESH_SCHEMA);
    return r?.understood ? (r.lines || []).map((l) => clip(l, 120)).filter((l) => l && realContact(l, `${reportText}\n${answer}`)).slice(0, 8) : [];
  } catch (err) {
    console.error('Analyst fresh answer AI failed:', err.code || err.message);
    return [];
  }
}

/* ------------------------------------------------------------ Группа */

async function groupOf() {
  const { wabotSettings } = await import('./wabot.js');
  return wabotSettings().eventsGroup || null;
}
/** Финансовая группа (бухгалтер) — вопросы о деньгах (решение 22.12) */
async function finGroupOf() {
  const { wabotSettings } = await import('./wabot.js');
  return wabotSettings().financeGroup || null;
}

/** Сообщение ушло: перерыв группы и, для рабочей, дневной счёт */
function spend(key, now) {
  db.setSetting(key, new Date(now).toISOString());
  if (key === LAST_KEY) db.setSetting(DAY_KEY, JSON.stringify({ day: todayIso(new Date(now)), n: WORK_DAY_MAX - workLeft(now) + 1 }));
}
/** Сколько сообщений о прошлых делах ещё можно прислать сегодня в рабочую группу. В закрытый день офиса — ни одного */
function workLeft(now) {
  const d = parse(db.getSetting(DAY_KEY), {});
  return WORK_DAY_MAX - (d.day === todayIso(new Date(now)) ? Number(d.n) || 0 : 0);
}
const workQuiet = (now) => workLeft(now) <= 0 || Boolean(dayOffNow(now));

/**
 * Отправить вопрос (ответом на отчёт или на прошлый вопрос бота). opts: group (по умолчанию рабочая),
 * mentions (отметки @), pauseKey (перерыв 2 часа: рабочая и финансовая группы — каждая свой)
 */
async function send(row, text, quoted, data, now, { group = null, mentions = [], pauseKey = LAST_KEY } = {}) {
  const { wabotSend } = await import('./wabot.js');
  const to = group || await groupOf();
  if (!to) return false;
  // Код вместо слов («r other from 08.09»), пустой или одинаковые варианты — людям не отправляем (решение 27.12).
  // Случай — в «Обучение»; слова исправят — вопрос вернётся в очередь (reviveUnclear)
  const unclear = unclearText(text);
  if (unclear) {
    q.setState.run('gone', JSON.stringify({ ...data, badText: unclear, badAt: new Date(now).toISOString() }), row.id);
    console.error(`Analyst question ${row.key}: not sent, the text is unclear — ${unclear}`);
    return false;
  }
  try {
    const id = await wabotSend(to, text, quoted, mentions.length ? { mentions } : {});
    q.asked.run(text, new Date(now).toISOString(), id ? String(id) : null, JSON.stringify(data), row.id);
    // Перерыв считается только от вопросов о прошлых сделках: уточнение свежего отчёта — не «отвлечение»
    if (!row.fresh && !data.now) spend(pauseKey, now);
    return true;
  } catch (err) {
    console.error(`Analyst question ${row.key}: sending failed:`, err.code || err.message);
    return false;
  }
}

/** Сообщение бота в группу без смены вопроса (напоминание, «не понял», «спасибо, внёс») → id или null */
async function post(group, text, quoted, mentions = []) {
  const { wabotSend } = await import('./wabot.js');
  if (!group) return null;
  try {
    const id = await wabotSend(group, text, quoted, mentions.length ? { mentions } : {});
    return id ? String(id) : null;
  } catch (err) {
    console.error('Analyst group message failed:', err.code || err.message);
    return null;
  }
}

const quoteOf = (msgId, author, text) => (msgId ? { id: msgId, participant: author ? `${String(author).replace(/\D/g, '')}@s.whatsapp.net` : undefined, text: clip(text) } : null);

/* ------------------------------------------------------------ Свежие отчёты */

/** «6391» или «it's 6391» → «#6391», если это госномер машины парка */
async function withHash(text) {
  const snap = await getPortalSnapshot().catch(() => null);
  const plates = new Set((snap?.cars || []).map((c) => plateKey(c.plate)));
  return String(text || '').replace(/(^|[\s,;:(])(\d{3,5})(?=$|[\s,;:.)])/g, (m, pre, n) => (plates.has(plateKey(n)) ? `${pre}#${n}` : m));
}

function freshCandidates(now) {
  const from = new Date(now - FRESH_MS).toISOString();
  for (const r of q.reports.all(from)) {
    if (String(r.text || '').includes('[portal ') || Date.parse(r.ts) > now) continue;
    // ИИ ещё читает отчёт (groupReader.js) — вопрос «чего не хватает» подождёт: вдруг прочитает сам
    if (stillReading(r, now)) continue;
    let data = parse(r.data, {});
    let missing = missingOf(r.kind, data, r.text);
    // Номер второй машины заказа знает её бронь — ставим сами, не спрашиваем (решение 27.12)
    if (missing.includes('part') && orderPlates(r.id)) {
      data = parse(q.report.get(r.id).data, {});
      missing = missingOf(r.kind, data, r.text);
    }
    // Уже спрашиваем, верно ли прочитан этот отчёт, — чего не хватает, спросим после ответа
    if (!missing.length || q.obsOpen.get(`msg:${r.id}`) || q.msgAsked.get(r.id, 0)) continue;
    // Номер второй машины уже назвали в брони этого клиента
    if (missing.length === 1 && missing[0] === 'part' && sharePart(r.id, { learn: true, now })) continue;
    const plate = (data.plates || []).find((p) => p.role === 'main')?.plate || null;
    q.add.run(nowIso(), `fresh:${r.id}`, `group:${r.id}`, r.id, plate, 1, freshText({ id: 0 }, missing, 'first'),
      JSON.stringify({ kind: r.kind, missing, tries: 0, asks: [], answers: [], author: r.author, authorName: r.author_name }));
  }
}

/** Свежие отчёты без госномера: подходит одна машина — Аналитик ставит её сам (analystVehicle.js) */
async function pickVehicles(now) {
  for (const r of q.reports.all(new Date(now - FRESH_MS).toISOString())) {
    if (Date.parse(r.ts) > now || stillReading(r, now) || !missingOf(r.kind, parse(r.data, {}), r.text).includes('plate')) continue;
    if (q.byKey.get(`fresh:${r.id}`)) continue;   // уже спрашиваем автора
    const { proposeNow } = await import('./analyst.js');
    if (await pickNow(r.id, proposeNow, now)) console.log(`Report ${r.id}: the vehicle is chosen by model, colour and dates`);
  }
}

/** Про то, чего не хватает в этом отчёте, бот уже спросил или вот-вот спросит сам (freshCandidates) */
export function asksMissing(msg, now = Date.now()) {
  if (!msg || !missingOf(msg.kind, parse(msg.data, {}), msg.text).length) return false;
  return now - Date.parse(msg.ts) < FRESH_MS || Boolean(q.byKey.get(`fresh:${msg.id}`));
}

// «Номер уже есть», «it's in the report», «см. выше» — ответ отсылает к самому отчёту
const ALREADY_RE = /\balready\b|\battached\b|\babove\b|\bin\s+(?:the|this|my)\s+(?:report|message|post)\b|\b(?:it'?s|its|is)\s+(?:there|here)\b|уже|выше|в\s+отч[её]те|в\s+сообщении|มีแล้ว|อยู่แล้ว|ด้านบน|ข้างบน/i;
// Телефоны в этих строках — не клиента
const NOT_CLIENT_LINE = /courier|driver|deliver|pick(?:ed)?\s*up|bank|account|transfer|received|курьер|คนส่ง|@/i;

/**
 * Дописать отчёт ответом сотрудника: правила → сам отчёт (когда ответили «уже есть») → ИИ.
 * → { res — как у amendReport, left — чего всё ещё нет }
 */
async function fillReport(report, before, answer, now, only = (list) => list) {
  const leftOf = (r) => only(missingOf(report.kind, parse(r.row.data, {}), r.row.text));
  let res = amendReport(report.id, answer, { want: before });
  let left = res ? leftOf(res) : before;
  const stuck = () => left.length > 0 && left.length === before.length && left.every((k) => before.includes(k));
  const add = (text) => {
    const r = text ? amendReport(report.id, text, { want: before }) : null;
    if (r) { res = r; left = leftOf(r); }
  };
  if (stuck() && left.includes('contact') && ALREADY_RE.test(answer)) {
    const contact = contactIn(String(report.text || '').split('\n').filter((l) => !NOT_CLIENT_LINE.test(l)).join('\n'));
    if (contact) add(`Contact: ${contact}`);
  }
  // Правилами не дописалось ничего из нужного — ИИ переводит ответ в строки отчёта
  if (stuck()) add((await aiFresh(report.text, before, answer, now)).join('\n'));
  if (res) { invalidateStatuses(); invalidateFleet(); }
  return { res, left };
}

/** Разово (#475): вопросы «допишите отчёт», где всё уже есть (контакт нашёлся), — закрыть. Возвращает номера */
export function closeFilledQuestions() {
  const done = [];
  const rows = db.raw.prepare("SELECT * FROM analyst_questions WHERE fresh = 1 AND state IN ('queued', 'asked', 'expired') AND msg_id IS NOT NULL").all();
  for (const row of rows) {
    const d = parse(row.data, {});
    if (d.kind === 'msg' || (row.state === 'expired' && !d.noAnswer)) continue;
    const r = q.report.get(row.msg_id);
    if (!r || missingOf(r.kind, parse(r.data, {}), r.text).length) continue;
    q.setState.run('gone', JSON.stringify(d), row.id);
    done.push(row.id);
  }
  return done;
}

/** Ответ на свежий вопрос: дописать отчёт, спросить ещё или передать админу */
async function freshAnswer(row, d, replies, now) {
  const report = q.report.get(row.msg_id);
  if (!report) { q.setState.run('gone', JSON.stringify(d), row.id); return; }
  const text = replies.map((r) => String(r.text || '').trim()).filter(Boolean).join('\n');
  const last = replies[replies.length - 1];
  d.answers.push({ at: last.ts, by: last.author_name || (last.author ? `+${last.author}` : ''), text: clip(text, 500) });
  const { answerCancel, isCancelMessage, scanCancels } = await import('./cancelReport.js');
  // «Какая бронь отменена?» — по ответу снимаем бронь; не поняли — спрашиваем ещё раз
  if (d.kind === 'msg' && d.cancel) {
    const r = await answerCancel(row.msg_id, d.cancel, text, d.answers[d.answers.length - 1].by, now);
    if (r.again) Object.assign(d, { question: r.again, cancel: r.cancel, next: 'unclear' });
    else d.result = r.result;
    q.answered.run(r.again ? 'asked' : r.result === 'unclear' ? 'unclear' : 'answered', clip(text, 500), last.id, last.ts, JSON.stringify(d), row.id);
    console.log(`Analyst question ${row.key}: ${r.again ? 'asked again which booking is cancelled' : `booking ${r.result}`}`);
    if (r.again && !isDry()) await askFresh(q.byId.get(row.id), d, now);
    return;
  }
  // Просили дополнить отчёт о брони, а в ответ — «Booking cancelled»: дополнять нечего, бронь снимает cancelReport.js
  if (replies.some((r) => isCancelMessage(r.id))) {
    await scanCancels(now);
    d.result = 'cancelled';
    q.answered.run('answered', clip(text, 500), last.id, last.ts, JSON.stringify(d), row.id);
    console.log(`Analyst question ${row.key}: the booking is cancelled, nothing to add`);
    return;
  }
  if (d.kind === 'msg') {
    await msgAnswer(row, d, text, now);
    q.answered.run('answered', clip(text, 500), last.id, last.ts, JSON.stringify(d), row.id);
    console.log(`Analyst question ${row.key}: answer added to the message, re-check on the next Observer check`);
    return;
  }
  // Ответ «6391» без решётки — госномер машины парка: дописать как «#6391»
  const guessed = d.guess && d.missing.includes('part') && YES_RE.test(text) && !/\d{3}/.test(text) ? `#${d.guess}` : null;
  // «The grey one», «серая» — машина такого цвета среди предложенных одна
  const coloured = d.missing.includes('plate') || d.missing.includes('part') ? plateByColour(text, d.free?.cars) : null;
  const said = guessed || (coloured ? `#${coloured}` : null) || (d.missing.includes('plate') || d.missing.includes('part') ? await withHash(text) : text);
  // Вопрос «какая машина?» о старой брони — только про госномер, остальное не переспрашиваем
  const only = (list) => (d.kind === 'noplate' ? list.filter((k) => k === 'plate') : list);
  const before = d.missing;
  const { left: now2 } = await fillReport(report, before, said, now, only);
  const got = before.filter((k) => !now2.includes(k));
  if (got.includes('part')) sharePart(report.id, { now });
  d.filled = [...new Set([...(d.filled || []), ...got])];
  d.missing = now2;
  if (!now2.length) {
    q.answered.run('answered', clip(text, 500), last.id, last.ts, JSON.stringify(d), row.id);
    console.log(`Analyst question ${row.key}: report completed (${got.join(', ')})`);
    return;
  }
  if (d.tries >= MAX_TRIES) {
    q.answered.run('escalated', clip(text, 500), last.id, last.ts, JSON.stringify(d), row.id);
    await escalate(row, d, report).catch((err) => console.error(`Analyst question ${row.key}: escalation failed:`, err.message));
    return;
  }
  // Следующее уточнение по той же операции — сразу, в любое время (сотрудник только что ответил)
  if (!got.length) d.unclear = (d.unclear || 0) + 1;
  d.next = got.length ? 'again' : ALREADY_RE.test(text) && !d.reread ? 'already' : 'unclear';
  if (d.next === 'already') d.reread = true;
  q.answered.run('asked', clip(text, 500), last.id, last.ts, JSON.stringify(d), row.id);
  if (!isDry()) await askFresh(q.byId.get(row.id), d, now);
}

async function askFresh(row, d, now) {
  const report = q.report.get(row.msg_id);
  if (!report) return false;
  // Бронь без госномера: назвать свободные машины этой модели на даты брони
  if (report.kind === 'booking' && (d.missing || []).includes('plate')) await withFree(d, parse(report.data, {}), report.text);
  else if ((d.missing || []).includes('part')) await withPart(d, parse(report.data, {}));
  const how = d.next || 'first';
  const text = freshText(row, d.missing, how, d);
  // Первый вопрос — ответом на отчёт; следующие — ответом на свой прошлый вопрос
  const quoted = how === 'first' || !row.sent_id ? quoteOf(report.id, report.author, report.text) : { id: row.sent_id, fromMe: true, text: '' };
  d.tries = (d.tries || 0) + 1;
  d.asks = [...(d.asks || []), { at: new Date(now).toISOString(), text: text.replace(/\n\[portal[^\]]*\]$/, '') }];
  delete d.next;
  return send(row, text, quoted, d, now);
}

/** d.free / d.from / d.to — свободные на даты брони машины этой модели (для текста вопроса) */
async function withFree(d, data, text = '') {
  const b = bookingFacts(data, text);
  if (!b.model || !b.from) return d;
  try {
    const fr = await freeUnitsLike(b.model, b.from, b.to || b.from);
    // Назвали цвет — такие машины первыми; занятую в Автопрокате не предлагаем
    const pick = vehicleFor(b, portalSnapshotNow());
    const free = pick?.ask ? pick.cars.map((c) => c.plate) : fr.free;
    if (fr.model) Object.assign(d, { free: { model: fr.model, free, cars: fr.cars.filter((c) => free.includes(c.plate)).map((c) => ({ plate: c.plate, colours: c.colours })) }, from: b.from, to: b.to || b.from });
  } catch (err) {
    console.error('Analyst question: free vehicles failed:', err.message);
  }
  return d;
}

/** d.part — часть аренды без номера: модель и дни; свободна одна машина этой модели — предположить её (d.guess) */
async function withPart(d, data) {
  const p = openPart(data.fields) || openOrder(data.fields);
  if (!p) return d;
  d.part = { model: p.model || null, from: p.from, to: p.to };
  delete d.free;
  if (p.model) await withFree(d, { fields: { model: p.model, from: p.from, to: p.to } });
  if (!d.guess && d.free?.free?.length === 1) d.guess = String(d.free.free[0].plate || d.free.free[0]).replace(/^#/, '');
  return d;
}

const lackOf = (d) => (d.kind === 'msg' ? clip(d.question, 200) : (d.missing || []).map((k) => FIELD_RU[k]).join(', '));

/** Ответ автора (или из портала) дописать в сообщение группы — Наблюдатель перечитает его, Аналитик проверит заново */
async function msgAnswer(row, d, text, now = Date.now()) {
  d.result = amendReport(row.msg_id, text) ? 'amended' : 'noted';
  // Спрашивали, какая это машина, и в ответе её номер — записываем сразу, второй раз не спрашиваем (решение 26.12)
  try {
    const [{ plateNow }, { proposeNow }] = [await import('./analystPlates.js'), await import('./analyst.js')];
    if (await plateNow(row.msg_id, proposeNow, now)) d.result = 'plate';
  } catch (err) { console.error(`Analyst: plate from the answer to ${row.msg_id} failed:`, err.message); }
  reread(row.msg_id);
}

/** Дописать ответ в отчёт и сразу дать ИИ прочитать его заново */
function addToReport(msgId, text) {
  const res = amendReport(msgId, text);
  reread(msgId);
  return Boolean(res);
}

/** Отчёт изменился — ИИ читает его заново, вместе с ответом автора (groupReader.js) */
function reread(msgId) {
  invalidateStatuses();
  invalidateFleet();
  import('./groupReader.js').then((m) => m.readSoon(msgId, { edited: true, wait: 1000 }) || import('./analystObserver.js').then((o) => o.recheckMessage(msgId)))
    .catch((err) => console.error(`Analyst: re-reading ${msgId} failed:`, err.message));
}

/**
 * Вопрос автору по сообщению группы (Аналитик на проверке Наблюдателя: не хватает данных). Как свежий отчёт:
 * сразу, без перерыва; ответ дописывается в сообщение и оно проверяется заново. Уже ждём ответа — не дублируем;
 * после 4 вопросов — задача админу. true — вопрос задан или ждёт отправки
 */
export async function askAboutMessage(msg, question, now = Date.now(), { cancel = null } = {}) {
  if (!analystOn() || !analystTasks().questions || !msg?.id) return false;
  const text = cancel ? String(question).slice(0, 700) : clip(question, 300);
  if (!text) return false;
  // Ответ уже есть — в сообщении, в отчёте, на который оно отвечает, или в портале: не спрашиваем (решение 27.12)
  const known = cancel ? null : alreadyAnswered(q.fullMsg.get(msg.id), question);
  if (known) {
    console.log(`Analyst question msg:${msg.id}: not asked, the answer is already in the ${known.where} (${known.topics.join(', ')})`);
    return false;
  }
  const key = `msg:${msg.id}`;
  const row = q.byKey.get(key);
  if (!row) {
    q.add.run(new Date(now).toISOString(), key, `group:${msg.id}`, msg.id, null, 1, freshText({ id: 0 }, [], 'first', { kind: 'msg', question: text, cancel }),
      JSON.stringify({ kind: 'msg', question: text, ...(cancel ? { cancel } : {}), tries: 0, asks: [], answers: [], author: msg.author || null, authorName: msg.author_name || null }));
    return true;
  }
  if (row.state === 'queued' || row.state === 'asked') return true;
  const d = parse(row.data, {});
  if (row.state !== 'answered') return false;   // без ответа (expired), передано админу, убрано — не спрашиваем снова
  if ((d.tries || 0) >= MAX_TRIES) {
    const report = q.report.get(row.msg_id);
    if (report) await escalate(row, d, report).catch((err) => console.error(`Analyst question ${key}: escalation failed:`, err.message));
    return true;
  }
  d.question = text;
  if (cancel) d.cancel = cancel; else delete d.cancel;
  d.next = 'again';
  q.msgAnswered.run('queued', freshText({ id: row.id }, [], 'again', d), JSON.stringify(d), row.id);
  return true;
}

/** После 4 уточнений не понял — внутренняя заявка админу со всей перепиской + Telegram */
async function escalate(row, d, report) {
  const thread = [
    `Отчёт группы (${report.author_name || '—'}):`, clip(report.text, 800), '',
    ...d.asks.flatMap((a, i) => [`❓ Вопрос ${i + 1}: ${a.text}`, d.answers[i] ? `💬 ${d.answers[i].by}: ${d.answers[i].text}` : '💬 —'])
  ];
  const body = {
    title: `🔎 Не смог уточнить отчёт группы${row.plate ? ` #${row.plate}` : ''}`,
    details: [d.kind === 'msg' ? `Аналитик спросил ${d.tries} раза, но так и не понял: ${d.question}` : `Аналитик спросил ${d.tries} раза, но в отчёте всё ещё нет: ${lackOf(d)}.`, '', ...thread,
      '', 'Разберитесь с автором отчёта и внесите данные в портал.'].join('\n'),
    priority: 'normal'
  };
  const { createTask, TaskError } = await import('./internalRequests.js');
  const admins = activeStaff().filter((s) => roleOf({ role: s.roleId }) === 'admin');
  const admin = admins.find((s) => s.telegramId) || admins[0] || null;
  const portal = { email: BY.email, name: BY.name };
  let task;
  try {
    task = await createTask(portal, { ...body, assigneeEmail: admin?.email || '' }, { quiet: true });
  } catch (err) {
    if (!(err instanceof TaskError) || err.code !== 'bad_assignee') throw err;
    task = await createTask(portal, { ...body, assigneeEmail: '' }, { quiet: true });
  }
  d.task = task.id;
  q.setState.run('escalated', JSON.stringify(d), row.id);
  const { notifyAdmins } = await import('./serverStats.js');
  notifyAdmins(`🔎 <b>Аналитик не смог уточнить отчёт группы</b>${row.plate ? ` #${escapeHtml(row.plate)}` : ''} после ${d.tries} вопросов.\nНе хватает: ${escapeHtml(lackOf(d))}.\nЗаявка T-${task.id} — во вкладке «Заявки».`).catch(() => null);
  console.log(`Analyst question ${row.key}: escalated to admin → T-${task.id}`);
}

/* ------------------------------------------------------------ Старые дела */

/** Дела из снимка портала: просрочка, невыданная бронь, продление в Автопрокате */
async function oldCandidates(now) {
  const snap = await getPortalSnapshot().catch(() => null);
  if (!snap) return { list: [], snap: null };
  const { wsCompareOn, getWsSnapshot } = await import('./ws/sync.js');
  const { moneyReturnKey } = await import('./analystStatus.js');
  const starts = repairStarts();
  const ws = wsCompareOn();
  const out = [];
  for (const car of snap.cars || []) {
    const pk = plateKey(car.plate);
    if (!pk) continue;
    const what = carName(car);
    const base = { what, plate: car.plate, vehicleId: car.vehicleId || null };
    if (car.overdue && car.until) {
      // Залог уже вернули — «вернули?» решает Аналитик по деньгам (сам или вопросом владельцу), группу не спрашиваем.
      // Ответили «ещё в аренде» — спросим в группе, как обычно
      const mk = moneyReturnKey(car, now);
      if (mk && !q.hypKeyNo.get(mk)) continue;
      // По Автопрокату аренда ещё идёт (срок позже) — не «вернули?», а «продлили до …?»
      const dc = car.dateCheck;
      if (ws && car.needsCheck && dc?.kind === 'ws_longer' && dc.wsUntil && dc.wsUntil >= todayIso(new Date(now))) {
        out.push({ key: `wsext:${pk}:${dc.wsUntil}`, prio: 3, data: { ...base, kind: 'wsext', wsUntil: dc.wsUntil, portalUntil: dc.portalUntil } });
        continue;
      }
      if (now >= nextDayNoon(car.until)) {
        out.push({ key: `overdue:${pk}:${car.until}`, prio: 0, data: { ...base, kind: 'overdue', until: car.until, why: overdueWhy(car, ws ? getWsSnapshot() : null, now) } });
      }
      continue;
    }
    const cur = (car.segments || []).find((s) => Date.parse(s.from) <= now && now < Date.parse(s.to));
    if (cur?.kind === 'reserve') {
      // День выдачи — день начала брони (или расчётный час выдачи, если он позже). «Выдана?» — ниже, на второй день;
      // пока бронь не выдали, про сроки и ремонт этой машины не спрашиваем
      const pickup = Math.max(Date.parse(cur.from), Date.parse(car.pickupAt) || 0);
      if (now >= nextDayNoon(todayIso(new Date(pickup)))) continue;
    }
    if (ws && car.needsCheck && car.dateCheck?.kind === 'ws_longer') {
      out.push({ key: `wsext:${pk}:${car.dateCheck.wsUntil}`, prio: 3, data: { ...base, kind: 'wsext', wsUntil: car.dateCheck.wsUntil, portalUntil: car.dateCheck.portalUntil } });
    }
    // Ремонт: дата прошла (с 12:00 следующего дня) — «готово?»; без даты (и в группе её нет) — «до какого числа?»
    const r = car.repair;
    // Механик закрыл заявку на ремонт, а отметка «в ремонте» осталась — на следующий день в 12:00 спросить его
    const job = r && car.vehicleId ? closedRepairJob(getVehicle(car.vehicleId), starts, now) : null;
    const jobDay = job ? todayIso(new Date(Date.parse(job.at))) : null;
    if (job && now >= nextDayNoon(jobDay)) {
      const key = `repair_ready:${pk}:${job.jobId}`;
      const was = q.byKey.get(key);
      if (!was) out.push({ key, prio: 2, data: { ...base, kind: 'repair_ready', jobId: job.jobId, doneAt: job.at, doneDay: jobDay, mech: job.email, mechName: job.by } });
      // Пока ждём ответ механика — о сроке ремонта отдельно не спрашиваем
      if (!was || ['queued', 'asked'].includes(was.state)) continue;
    }
    if (r?.late && r.until && now >= nextDayNoon(r.until)) {
      out.push({ key: `repair_late:${pk}:${r.until}`, prio: 3, data: { ...base, kind: 'repair_late', until: r.until } });
    } else if (r?.noDate && car.vehicleId) {
      const start = Date.parse(r.from || '') || 0;
      if (start && now - start >= REPAIR_ASK_AFTER_MS) {
        out.push({ key: `repair_date:${pk}:${todayIso(new Date(start))}`, prio: 3, data: { ...base, kind: 'repair_date', from: todayIso(new Date(start)) } });
      }
    }
  }
  // «Поменяем 1 января», день прошёл, отчёта о пересадке нет: «поменяли?» — автору отчёта (swapWait.js, решение 02.01)
  for (const w of swapWaits(now)) {
    const of = (plate) => (snap.cars || []).find((c) => String(c.plate || '').replace(/\D/g, '') === w[plate]);
    const a = of('from');
    if (!a || !of('to')) continue;
    out.push({ key: `swap:${w.from}:${w.to}:${w.day}`, prio: 1, msgId: w.refs[w.refs.length - 1],
      data: { what: carName(a), whatFrom: carName(a), whatTo: carName(of('to')), plate: a.plate, vehicleId: a.vehicleId || null, kind: 'swap', from: w.from, to: w.to, day: w.day, end: w.end, refs: w.refs, msg: w.refs[w.refs.length - 1] } });
  }
  // Бронь так и не выдали, и сам ответа не нашёл: один вопрос на второй день (analystStale.js, решение 25.12)
  for (const s of staleQuestions(snap, now)) {
    const car = (snap.cars || []).find((c) => c.vehicleId === s.vehicleId);
    const pk = plateKey(s.plate);
    if (!car || !pk) continue;
    out.push({ key: `notissued:${pk}:${s.from}${s.paid > 0 ? ':pay' : ''}`, prio: 1, msgId: s.msgId,
      data: { what: carName(car), plate: s.plate, vehicleId: s.vehicleId, kind: 'notissued', dealId: s.dealId, from: s.from, to: s.to, paid: s.paid, msg: s.msgId,
        client: s.client?.name || null, phone: s.client?.phone || null, pickupAt: car.pickupAt || null } });
  }
  // Бронь из группы без госномера (ещё впереди): «какая это машина?» — ответом на сам отчёт. Свежий отчёт уже уточняется
  // сразу (fresh); сюда — те, что старше 2 часов и без открытого вопроса. Ближайшие брони — первыми
  const today = todayIso(new Date(now));
  for (const b of platelessBookings(now, snap)) {
    const freshQ = q.byKey.get(`fresh:${b.id}`);
    if (freshQ && ['queued', 'asked', 'escalated'].includes(freshQ.state)) continue;
    const soon = Date.parse(b.from) - Date.parse(today) <= 3 * DAY_MS;
    out.push({ key: `noplate:${b.id}`, prio: soon ? 0 : 1, msgId: b.id, deal: `group:${b.id}`,
      data: { kind: 'noplate', what: b.model, plate: null, msgId: b.id, from: b.from, to: b.to, qty: b.qty, missing: ['plate'], tries: 0, asks: [], answers: [] } });
  }
  // Налог и страховка: продления не нашёл — спросить в группе (самые просроченные — первыми)
  const { docAskList } = await import('./analystDocs.js');
  for (const x of docAskList(todayIso(new Date(now)))) {
    out.push({ key: `tax:${plateKey(x.plate) || x.vehicleId}:${x.until}`, prio: 4, data: { kind: 'tax', what: x.what, plate: x.plate, vehicleId: x.vehicleId, until: x.until, days: x.days } });
  }
  // VIN или года нет, техпаспорта на фото нет — попросить фото одним списком в неделю (решение 25.12)
  const booksKey = `regbooks:${weekOf(now)}`;
  if (analystTasks().fields && !q.byKey.get(booksKey)) {
    const books = booksList(regbookAskList(now), now);
    if (books.items.length) out.push({ key: booksKey, deal: 'regbooks', prio: 5, data: { kind: 'regbooks', what: 'Registration books', plate: null, ...books } });
  }
  // Клиенты спрашивают год выпуска, а в карточке его нет — одна модель в день (yearAsk.js)
  const yearKey = `year:${todayIso(new Date(now))}`;
  if (analystTasks().fields && !q.byKey.get(yearKey) && !q.yearOpen.get()) {
    const y = yearAskItem(now);
    if (y) out.push({ key: yearKey, deal: 'year', prio: 5, data: { kind: 'year', what: y.model, plate: null, ...y } });
  }
  // 📋 Инвентаризация не сошлась: ответа в отчётах нет — спросить одним сообщением (analystInventory.js)
  const inv = await inventoryCandidate(snap?.cars || [], now).catch((err) => { console.error('Analyst inventory failed:', err.message); return null; });
  if (inv) out.push(inv);
  return { list: out.sort((a, b) => a.prio - b.prio), snap };
}

/**
 * Откуда срок «аренда кончилась» — для вопроса в группе: последний отчёт (выдача, продление, замена) с его датами
 * и срок аренды в Автопрокате. «extension of 12.12: 05.12–17.12; Avtoprokat: until 17.12 16:00»
 */
export function overdueWhy(car, wsSnap, now = Date.now()) {
  const parts = [];
  // Помесячный клиент: срок — день следующей оплаты, а не возврат
  const month = monthHooks.of(car.plate, now);
  if (month) parts.push(`monthly rent, the next payment was due ${dm(month.next)}`);
  const rep = month ? null : q.lastRentReport.get(plateKey(car.plate));
  if (rep) {
    const f = parse(rep.data, {}).fields || {};
    const dd = datesFor(f, rep.kind === 'changed' ? null : plateKey(car.plate));
    const what = rep.kind === 'extension' ? 'extension' : rep.kind === 'changed' ? 'vehicle change' : 'rent';
    const span = dd.from || dd.to ? `${dd.from ? dm(dd.from) : '…'}–${dd.to ? dm(dd.to) : '…'}` : null;
    parts.push(`${what} report of ${dm(todayIso(new Date(rep.ts)))}${span ? `: ${span}` : ''}`);
  }
  if (wsSnap) {
    const end = wsRentEndOf(wsSnap, car.plate, now);
    if (end) parts.push(`Avtoprokat: until ${dm(todayIso(new Date(end)))} ${new Date(end + BANGKOK_MS).toISOString().slice(11, 16)}`);
  }
  return parts.join('; ') || null;
}

/** Конец последней начавшейся аренды в Автопрокате (мс) */
function wsRentEndOf(wsSnap, plate, now) {
  let end = null;
  let start = -Infinity;
  const car = (wsSnap?.cars || []).find((c) => plateKey(c.plate) === plateKey(plate));
  for (const s of car?.segments || []) {
    const from = Date.parse(s.from);
    if (s.kind === 'rent' && from <= now && from > start) { start = from; end = Date.parse(s.to); }
  }
  return Number.isFinite(end) ? end : null;
}

/** Номер закрытой заявки на ремонт, по которой техника всё ещё «в ремонте» */
const closedJobOf = (d, now) => closedRepairJob(getVehicle(d.vehicleId), repairStarts(), now)?.jobId || null;

/** Отметка @ сотрудника портала по почте (номер WhatsApp из «Доступов») */
function tagOfEmail(email) {
  const e = String(email || '').toLowerCase();
  const s = e ? activeStaff().find((x) => String(x.email || '').toLowerCase() === e) : null;
  const n = s ? String(s.whatsapp || '').split(/[,;/]+/)[0].replace(/\D/g, '') : '';
  return n.length >= 8 ? { id: n, at: n } : null;
}

/** Дело ещё есть в снимке? (вопрос в очереди про решённое дело — не задаём) */
function stillOpen(d, snap, now, docAskOpen = null) {
  if (d.kind === 'hyp') return q.hypState.get(Number(d.hypId) || 0)?.state === 'open';
  if (d.kind === 'tax') return docAskOpen ? docAskOpen(d) : true;
  if (d.kind === 'regbook') return regbookOpen(d, now);
  if (d.kind === 'regbooks') return (d.items || []).some((x) => !(d.none || []).includes(x.vehicleId) && regbookOpen(x, now));
  if (d.kind === 'inventory') return inventoryLeft(d).length > 0;
  if (d.kind === 'debt') return Boolean(debtOf(d.msg, now));
  if (d.kind === 'cost') return Boolean(costOf(d.expense));
  if (d.kind === 'year') return yearLeft(d);
  if (d.kind === 'noplate') return platelessBookings(now, snap).some((b) => String(b.id) === String(d.msgId));
  if (d.kind === 'swap') return swapOpen(d, now);
  const car = (snap?.cars || []).find((c) => plateKey(c.plate) === plateKey(d.plate));
  if (!car) return false;
  if (d.kind === 'overdue') return Boolean(car.overdue) && car.until === d.until;
  if (d.kind === 'repair_late') return Boolean(car.repair?.late) && car.repair.until === d.until;
  if (d.kind === 'repair_date') return Boolean(car.repair?.noDate);
  // Ремонт сняли или продлили после закрытия заявки — спрашивать нечего
  if (d.kind === 'repair_ready') return Boolean(car.repair) && closedJobOf(d, now) === d.jobId;
  if (d.kind === 'notissued') {
    if (d.dealId) return staleOpen(d, now);
    const cur = (car.segments || []).find((s) => Date.parse(s.from) <= now && now < Date.parse(s.to));
    return cur?.kind === 'reserve';
  }
  return Boolean(car.needsCheck) && car.dateCheck?.kind === 'ws_longer' && car.dateCheck.wsUntil === d.wsUntil;
}

/** Догадка — об аренде, которая есть только в Автопрокате */
const isWsRentHyp = (id) => { const r = q.hypRow.get(Number(id) || 0); return Boolean(r) && isWsRent({ kind: r.kind, data: parse(r.data, {}) }); };

/** Деньги — админу в Telegram (решение 01.01, ownerAsk.js). Спрашивать уже не о чем — вопрос закрыт */
async function askBossRow(row, d, now) {
  const res = await askBoss(row, d, now);
  if (res === 'gone') q.setState.run('gone', JSON.stringify(d), row.id);
  return res;
}

async function askOld(row, d0, now) {
  let d = d0;
  // Вопрос по гипотезе — ответом на сообщение группы, о котором вопрос (или на последний отчёт по машине)
  if (d.fin && !accountantOn()) return await askBossRow(row, d, now) === 'sent';
  if (d.fin) {
    // Деньги — бухгалтеру в финансовую группу, по-тайски, с отметкой @ (решение 22.12)
    const group = await finGroupOf();
    if (!group) return false;
    const tag = accountantTag();
    const dd = { ...d, tag };
    return send(row, oldText(row, dd), null, dd, now, { group, mentions: tag ? [tag.id] : [], pauseKey: FIN_LAST_KEY });
  }
  if (d.kind === 'hyp') {
    // Статус: варианты и текст — на момент отправки («куда переносим?» — свободные машины сейчас)
    const fresh = await freshHypData(d, now);
    if (fresh === false) return false;
    if (fresh) d = fresh;
    const msg = d.msg ? q.report.get(d.msg) : null;
    // Аренды нет ни в одном отчёте — отдельным сообщением, с отметкой @ того, кто её подтвердил (или менеджера)
    // (вопрос мог встать в очередь до этого правила — узнаём по самой догадке)
    if (d.wsRent || isWsRentHyp(d.hypId)) {
      const tag = wsRentTag(d) || tagFor(row, d) || managerTag();
      const dd = { ...d, wsRent: true, tag };
      return send(row, oldText(row, dd), null, dd, now, { mentions: tag ? [tag.id] : [] });
    }
    const rep = msg || (d.plate ? q.lastReport.get(plateKey(d.plate), 'issue', 'booking') : null);
    return send(row, oldText(row, d), rep ? quoteOf(rep.id, rep.author, rep.text) : null, { ...d, reportId: rep?.id || null }, now);
  }
  // Налог — не по сделке: отдельным сообщением
  if (['tax', 'regbook', 'year'].includes(d.kind)) return send(row, oldText(row, d), null, { ...d }, now);
  if (d.kind === 'regbooks') {
    // Список новой недели: прошлый больше не ждёт
    const dd = { ...d, items: (d.items || []).slice(0, BOOKS_N) };
    if (!(await send(row, oldText(row, dd), null, dd, now))) return false;
    for (const old of q.booksAsked.all(row.id)) {
      const x = parse(old.data, {});
      q.setState.run(x.books || x.none?.length ? 'answered' : 'gone', JSON.stringify(x), old.id);
    }
    return true;
  }
  // Инвентаризация: список на минуту отправки, с отметкой @ менеджера
  if (d.kind === 'inventory') {
    const items = freshItems(d);
    if (!items.length) return false;
    const tag = managerTag();
    const dd = { ...d, items, tag };
    return send(row, oldText(row, dd), null, dd, now, { mentions: tag ? [tag.id] : [] });
  }
  // «Поменяли?» — ответом на отчёт, где пересадка записана, с отметкой @ автору
  if (d.kind === 'swap') {
    const rep = q.report.get(d.msg);
    const tag = tagFor(row, { ...d, reportId: rep?.id || null });
    const dd = { ...d, tag, reportId: rep?.id || null };
    return send(row, oldText(row, dd), rep ? quoteOf(rep.id, rep.author, rep.text) : null, dd, now, { mentions: tag ? [tag.id] : [] });
  }
  // «Выдана?» — ответом на отчёт об этой брони (бронь портала — без отчёта); с предоплатой — с отметкой @ автору
  if (d.kind === 'notissued' && d.dealId) {
    const rep = d.msg ? q.report.get(d.msg) : null;
    const tag = d.paid > 0 ? tagFor(row, { ...d, reportId: rep?.id || null }) : null;
    const dd = { ...d, tag, reportId: rep?.id || null };
    return send(row, oldText(row, dd), rep ? quoteOf(rep.id, rep.author, rep.text) : null, dd, now, { mentions: tag ? [tag.id] : [] });
  }
  // Бронь без госномера — ответом на сам отчёт; дальше ответ дописывается в отчёт, как у свежего уточнения
  if (d.kind === 'noplate') {
    const rep = q.report.get(d.msgId);
    if (!rep) return false;
    await withFree(d, parse(rep.data, {}), rep.text);
    const text = oldText(row, d);
    return send(row, text, quoteOf(rep.id, rep.author, rep.text),
      { ...d, reportId: rep.id, tries: (d.tries || 0) + 1, asks: [...(d.asks || []), { at: new Date(now).toISOString(), text: text.replace(/\n\[portal[^\]]*\]$/, '') }] }, now);
  }
  // Заявку закрыл механик — вопрос ему, с отметкой @
  if (d.kind === 'repair_ready') {
    const tag = tagOfEmail(d.mech);
    const dd = { ...d, tag };
    return send(row, oldText(row, dd), null, dd, now, { mentions: tag ? [tag.id] : [] });
  }
  // Ремонт — ответом на последний отчёт «service» по машине (обычно механика), иначе отдельным сообщением
  if (d.kind === 'repair_date' || d.kind === 'repair_late') {
    const rep = q.lastReport.get(plateKey(d.plate), 'service', 'service');
    return send(row, oldText(row, d), rep ? quoteOf(rep.id, rep.author, rep.text) : null, { ...d, reportId: rep?.id || null }, now);
  }
  const kinds = d.kind === 'overdue' ? ['issue', 'extension'] : d.kind === 'notissued' ? ['booking', 'booking'] : ['issue', 'extension'];
  const rep = q.lastReport.get(plateKey(d.plate), kinds[0], kinds[1]);
  const text = oldText(row, d);
  return send(row, text, rep ? quoteOf(rep.id, rep.author, rep.text) : null, { ...d, reportId: rep?.id || null }, now);
}

/**
 * Когда выдали по ответу «issued»: в день брони — в расчётный час выдачи брони (как в «Парке»), в другой названный
 * день («issued 12.12») — в 12:00 того дня; не позже сейчас. Ответ пришёл позже — аренда всё равно с дня выдачи
 */
export function issuedAtOf(d, day = null, now = Date.now()) {
  const pickup = Date.parse(d.pickupAt || '');
  const onDay = (x) => Date.parse(`${x}T12:00:00+07:00`);
  let at = day && day !== d.from ? onDay(day)
    : (Number.isFinite(pickup) && todayIso(new Date(pickup)) === d.from ? pickup : d.from ? onDay(d.from) : now);
  if (!Number.isFinite(at)) at = now;
  return Math.min(at, now);
}

/** Внести ответ на старое дело в портал: от имени Аналитика (ответ в группе) или того, кто ответил в портале */
async function applyOld(row, d, ans, snap, who = null) {
  const car = (snap?.cars || []).find((c) => plateKey(c.plate) === plateKey(d.plate));
  const vehicle = car?.vehicleId ? getVehicle(car.vehicleId) : null;
  const by = who || { email: BY.email, name: BY.name };
  const src = who ? 'answer in the portal' : 'answer in the work group';
  const srcRu = who ? 'по ответу в портале (вопрос Аналитика)' : 'по ответу в рабочей группе';
  const status = async (input, note, at = Date.now()) => {
    if (!vehicle) return 'no_vehicle';
    try {
      const ev = addStatusEvent(vehicle, { ...input, note }, by, at);
      setEventWa(ev.id, 'off');
      invalidateFleet();
      invalidateStatuses();
      const after = (await getPortalSnapshot().catch(() => null))?.cars.find((c) => c.vehicleId === vehicle.id);
      confirmAfterEvent(car, after, input, by, srcRu);
      return 'done';
    } catch (err) {
      if (err instanceof StatusError) return err.code;
      throw err;
    }
  };
  if (d.kind === 'swap') return answerSwap(d, ans) ? (invalidateFleet(), 'done') : 'followup';
  if (ans.action === 'returned') return status({ kind: 'free' }, `Returned · ${src}`);
  if (ans.action === 'extended') {
    const rent = (car?.segments || []).find((x) => x.kind === 'rent' && x.client);
    return status({ kind: 'rent', to: ans.date, clientName: rent?.client?.name || null, clientPhone: rent?.client?.phone || null }, `Extension · ${src}`);
  }
  if (ans.action === 'issued') {
    // Бронь могла уже кончиться (ответ пришёл позже) — аренда всё равно с дня выдачи, дальше спросим «вернули?»
    const to = d.to || null;
    if (!to) return 'date_required';
    // Старые записи очереди хранили клиента целиком
    const client = d.client && typeof d.client === 'object' ? d.client : { name: d.client || null, phone: d.phone || null };
    return status({ kind: 'rent', to, clientName: client.name || null, clientPhone: client.phone || null }, `Issued · ${src}`, issuedAtOf(d, ans.date));
  }
  if (ans.action === 'until') {
    if (!vehicle) return 'no_vehicle';
    if (!ans.date || ans.date < todayIso()) return 'date_required';
    // Ремонт до даты: техника и так в ремонте — меняется только «до» (календарь и ⚠ берут его отсюда)
    d.before = { repair: vehicle.repair, until: vehicle.repairUntil || null };
    d.logId = setRepair(vehicle.id, 'in_repair', by.email, ans.date) || null;
    invalidateFleet();
    invalidateStatuses();
    return 'done';
  }
  if (ans.action === 'done') {
    if (!vehicle) return 'no_vehicle';
    if (vehicle.repair !== 'in_repair') return 'done';
    const { applyStatusOption } = await import('./analystStatus.js');
    try {
      const res = applyStatusOption({ act: 'end_service' }, { car, d: { vehicleId: vehicle.id, msgAt: d.doneAt || d.answerAt || null }, by, note: `Repair finished · ${src}` });
      if (!res) return 'no_vehicle';
      Object.assign(d, { eventId: res.eventId, endLogId: res.logId });
    } catch (err) {
      if (err instanceof StatusError) return err.code;
      throw err;
    }
    invalidateFleet();
    invalidateStatuses();
    return 'done';
  }
  if (ans.action === 'yes' || ans.action === 'no') {
    if (!car) return 'no_vehicle';
    try { addCheck(car, ans.action === 'yes' ? 'ws' : 'portal', by, srcRu); } catch (err) { if (err instanceof StatusError) return err.code; throw err; }
    invalidateFleet();
    invalidateStatuses();
    return 'done';
  }
  // «Отменили» / «перенесли на 28.12» на вопрос «бронь — выдали?»: Аналитик сам отменяет или переносит бронь
  if ((ans.action === 'cancelled' || ans.action === 'new_date') && d.kind === 'notissued') return bookingByAnswer(row, d, ans, car, vehicle, who);
  // Остальное (отмена или новая дата на другой вопрос) — строка в ⚠ для продаж
  return 'followup';
}

/**
 * Бронь по ответу (решение владельца 22.12): отменить с причиной из слов ответа или перенести на новую дату.
 * Не вышло (брони нет, машина занята, дата в прошлом) — 'followup': строка в ⚠ для продаж, как раньше
 */
async function bookingByAnswer(row, d, ans, car, vehicle, who) {
  const last = (d.answers || [])[(d.answers || []).length - 1] || {};
  const by = who ? who.name : last.by || '';
  const where = who ? 'portal' : 'group';
  const text = clip(ans.text ?? last.text ?? '', 500);
  const vehicleId = d.vehicleId || vehicle?.id || car?.vehicleId || null;
  const ba = await import('./analystBookingAnswer.js');
  const base = { plate: d.plate, vehicleId, by, where, answer: text, questionId: row.id };
  if (ans.action === 'cancelled') {
    const res = await ba.cancelByAnswer({ vehicleId, plate: d.plate, from: d.from }, text, { by, where })
      .catch((err) => { console.error(`Analyst question ${row.key}: cancel by answer failed:`, err.code || err.message); return null; });
    if (!res) return 'followup';
    if (res.already) return 'done';
    d.cancel = { code: res.code, refund: res.refund, no: res.no };
    const { recordBookingAnswer } = await import('./analyst.js');
    d.actionId = recordBookingAnswer(row.id, { ...base, mode: 'cancel', from: res.from, to: res.to, code: res.code, comment: res.comment, refund: res.refund, no: res.no, undo: res.undo });
    return 'done';
  }
  let res = null;
  try { res = ba.moveByAnswer({ vehicleId, plate: d.plate, from: d.from }, car, ans.date, by); } catch (err) {
    console.error(`Analyst question ${row.key}: move by answer failed:`, err.code || err.message);
  }
  if (!res) return 'followup';
  d.moved = { from: res.from, to: res.to };
  const { recordBookingAnswer } = await import('./analyst.js');
  d.actionId = recordBookingAnswer(row.id, { ...base, mode: 'move', from: res.from, to: res.to, wasFrom: res.wasFrom, wasTo: res.wasTo, undo: res.undo });
  return 'done';
}

async function oldAnswer(row, d, replies, snap, now) {
  // Налог продлили? Дата, фото документа или «not yet» — разбирает analystDocs.js, записывает Аналитик
  if (d.kind === 'tax') {
    const { docAnswer } = await import('./analystDocs.js');
    const last = replies[replies.length - 1];
    const text = replies.map((r) => String(r.text || '').trim()).filter(Boolean).join('\n') || (last.media_count ? '📷' : '');
    d.answers = [...(d.answers || []), { at: last.ts, by: last.author_name || (last.author ? `+${last.author}` : ''), text: clip(text, 300) }];
    const res = await docAnswer(row, d, replies, now);
    d.result = res.result;
    if (res.proposal) {
      const { proposeNow } = await import('./analyst.js');
      d.done = await proposeNow(res.proposal);
    }
    q.answered.run(res.state, clip(text, 300), last.id, last.ts, JSON.stringify(d), row.id);
    console.log(`Analyst question ${row.key}: tax answer → ${d.result}${d.done ? ` (${d.done})` : ''}`);
    return;
  }
  // Фото техпаспорта: читает сразу; VIN и год Аналитик внесёт на ближайшем обходе (через 5 минут)
  if (d.kind === 'regbook') {
    const last = replies[replies.length - 1];
    const text = replies.map((r) => String(r.text || '').trim()).filter(Boolean).join('\n') || (last.media_count ? '📷' : '');
    d.answers = [...(d.answers || []), { at: last.ts, by: last.author_name || (last.author ? `+${last.author}` : ''), text: clip(text, 300) }];
    let books = 0;
    for (const r of replies.filter((x) => x.media_count > 0)) books += (await readReplyBooks(r.id, d.vehicleId)).length;
    const none = !books && NO_BOOK.test(text);
    d.result = books ? 'photo' : none ? 'none' : 'unclear';
    q.answered.run(books || none ? 'answered' : 'unclear', clip(text, 300), last.id, last.ts, JSON.stringify(d), row.id);
    console.log(`Analyst question ${row.key}: registration book → ${d.result}`);
    return;
  }
  // Год выпуска: пишет в карточку сам; непонятный ответ никого не держит — спросит снова через две недели
  if (d.kind === 'year') {
    const last = replies[replies.length - 1];
    const text = replies.map((r) => String(r.text || '').trim()).filter(Boolean).join('\n');
    d.answers = [...(d.answers || []), { at: last.ts, by: last.author_name || (last.author ? `+${last.author}` : ''), text: clip(text, 300) }];
    const res = yearAnswer(row, d, replies, now);
    d.result = res.result;
    const { proposeNow } = await import('./analyst.js');
    for (const p of res.proposals) d.done = await proposeNow(p);
    q.answered.run('answered', clip(text, 300), last.id, last.ts, JSON.stringify(d), row.id);
    console.log(`Analyst question ${row.key}: model year → ${d.result}${d.done ? ` (${res.proposals.length} ${d.done})` : ''}`);
    return;
  }
  if (d.kind === 'regbooks') return booksAnswer(row, d, replies);
  if (d.kind === 'inventory') return inventoryReply(row, d, replies, snap);
  // Просят показать бронь или отчёт — показать, а не считать ответом (решение 25.12)
  if (await showAsked(row, d, replies, now)) return;
  // Ответ на вопрос по догадке: понят на 90% и больше — Аналитик вносит сам (решение 22.12)
  if (d.kind === 'hyp') return hypAnswer(row, d, replies, now);
  for (const r of replies) {
    const text = String(r.text || '').trim();
    if (!text) continue;
    const ans = d.kind === 'swap' ? swapSaid(text, dateIn(text, now), d, todayIso(new Date(now))) : ruleAnswer(d.kind, text, now) || await aiOld(d.kind, row.question, text, now);
    d.answers = [...(d.answers || []), { at: r.ts, by: r.author_name || (r.author ? `+${r.author}` : ''), text: clip(text, 300) }];
    if (!ans) {
      // «Выдали?» — непонятный ответ: бронь не трогаем, переспрашиваем один раз (ответом на свой вопрос)
      if (d.kind === 'notissued' && !d.reasked && row.sent_id && !isDry()) {
        d.reasked = true;
        q.answered.run('asked', clip(text, 300), r.id, r.ts, JSON.stringify(d), row.id);
        await send(q.byId.get(row.id), reaskText(row, d), { id: row.sent_id, fromMe: true, text: '' }, d, now);
        console.log(`Analyst question ${row.key}: unclear answer, asked again`);
        return;
      }
      q.answered.run('unclear', clip(text, 300), r.id, r.ts, JSON.stringify(d), row.id);
      console.log(`Analyst question ${row.key}: unclear answer`);
      return;
    }
    // Причина отмены и «вернули предоплату» — из всех ответов этого раза («Cancelled» + «client didn't come»)
    ans.text = replies.map((x) => String(x.text || '').trim()).filter(Boolean).join('\n');
    d.action = ans.action;
    d.date = ans.date;
    d.answerAt = r.ts;
    d.result = await applyOld(row, d, ans, snap).catch((err) => { console.error(`Analyst question ${row.key}: apply failed:`, err.message); return 'error'; });
    const state = d.result === 'done' || d.result === 'followup' ? 'answered' : 'unclear';
    q.answered.run(state, clip(text, 300), r.id, r.ts, JSON.stringify(d), row.id);
    console.log(`Analyst question ${row.key}: ${ans.action} → ${d.result}`);
    return;
  }
}

/**
 * Ответ на список техпаспортов: фото читаются сразу, машина — по госномеру на фото (или в подписи); «1234 no book» —
 * полгода не просим. Список ждёт до следующей недели: фото присылают по одному
 */
async function booksAnswer(row, d, replies) {
  const last = replies[replies.length - 1];
  const said = [];
  let hint = null;
  for (const r of replies) {
    const text = String(r.text || '').trim();
    const named = booksNamed(text, d.items || []);
    said.push(text || (r.media_count ? '📷' : ''));
    let got = 0;
    if (r.media_count > 0) got = (await readReplyBooks(r.id, named.length === 1 ? named[0].vehicleId : null)).length;
    d.books = (d.books || 0) + got;
    if (NO_BOOK.test(text)) {
      const all = !named.length && /\b(all|any|none|every)\b|все|ни одн/i.test(text);
      if (named.length || all) d.none = [...new Set([...(d.none || []), ...(all ? d.items : named).map((x) => x.vehicleId)])];
      else hint = { r, text: '🤔 Which vehicle? Please write the plate, for example: «1234 no book».' };
    } else if (r.media_count > 0 && !got) hint = { r, text: "🤔 I can't read this photo. Please send a clear photo of the page with the frame number and the plate." };
  }
  d.answers = [...(d.answers || []), { at: last.ts, by: last.author_name || (last.author ? `+${last.author}` : ''), text: clip(said.join('\n'), 300) }].slice(-20);
  const left = (d.items || []).some((x) => !(d.none || []).includes(x.vehicleId));
  q.answered.run(left ? 'asked' : 'answered', clip(said.join('\n'), 300), last.id, last.ts, JSON.stringify(d), row.id);
  if (hint) await post(await groupOf(), `${hint.text}\n${MARK(row.id)}`, quoteOf(hint.r.id, hint.r.author, hint.r.text));
  console.log(`Analyst question ${row.key}: registration books read ${d.books || 0}, no book ${(d.none || []).length}`);
}

/** Ответ на вопросы инвентаризации: можно частями; «returned» закрывает аренду, «rented» — просим отчёт о выдаче */
async function inventoryReply(row, d, replies, snap) {
  const last = replies[replies.length - 1];
  const by = last.author_name || (last.author ? `+${last.author}` : '');
  const text = replies.map((r) => String(r.text || '').trim()).filter(Boolean).join('\n');
  const res = await takeAnswer(row, d, text, by, last.ts, { returned: (x) => applyOld(row, { ...d, plate: x.plate }, { action: 'returned' }, snap) });
  d.answers = [...(d.answers || []), { at: last.ts, by, text: clip(text, 300) }].slice(-20);
  const hint = !res.understood && !d.reasked;
  if (hint) d.reasked = true;
  q.answered.run(res.left ? 'asked' : 'answered', clip(text, 300), last.id, last.ts, JSON.stringify(d), row.id);
  const quoted = quoteOf(last.id, last.author, last.text);
  if (hint && !isDry()) await post(await groupOf(), `🤔 Sorry, I didn't get it. Please write the number and where it is, for example: «${d.items[0].n} at the service».\n${MARK(row.id)}`, quoted);
  if (res.reports.length && !isDry()) {
    await post(await groupOf(), `👌 ${res.reports.map((x) => x.what).join(', ')} — noted as rented. Please send the issue report: client, phone, dates, payment.\n${MARK(row.id)}`, quoted);
  }
  console.log(`Analyst question ${row.key}: understood ${res.understood}, still open ${res.left}`);
}

/**
 * «Can you show me the booking 19.12–01.01?» — ответить самим отчётом (цитатой, с автором и датой); бронь из
 * портала — кто и когда её внёс. Вопрос ждёт дальше, переспросом это не считается. true — показали
 */
async function showAsked(row, d, replies, now) {
  if (d.fin || !row.sent_id || isDry() || (d.shown || 0) >= SHOWS || !['hyp', 'notissued', 'overdue', 'wsext', 'swap'].includes(d.kind)) return false;
  const last = replies[replies.length - 1];
  const text = replies.map((r) => String(r.text || '').trim()).filter(Boolean).join('\n');
  if (!wantsToSee(text)) return false;
  const h = d.kind === 'hyp' ? q.hypRow.get(Number(d.hypId) || 0) : null;
  const hd = h ? parse(h.data, {}) : {};
  // Две записи в вопросе (аренда и бронь): спросили про бронь — показываем бронь
  const pair = [hd.b, hd.a].filter((x) => x?.ref);
  const item = pair.find((x) => (/rent/i.test(text) ? x.kind === 'rent' : x.kind === 'reserve')) || pair[0] || null;
  const rep = q.report.get(String(item ? (item.src === 'group' ? item.ref : '') : d.msg || d.reportId || ''));
  const when = (at) => { const x = new Date(Date.parse(at) + BANGKOK_MS).toISOString(); return `${dm(x)} at ${x.slice(11, 16)}`; };
  const span = item ? `${dm(item.from)}–${dm(item.to)}` : d.from ? `${dm(d.from)}–${dm(d.to)}` : '';
  const what = `${item?.kind === 'rent' || rep?.kind === 'issue' ? 'rental' : rep && rep.kind !== 'booking' ? rep.kind : 'booking'}${row.plate ? ` #${row.plate}` : ''}${span ? ` ${span}` : ''}`;
  let body;
  if (rep) body = `📄 Here it is, quoted above: ${what}, sent on ${when(rep.ts)}${rep.author_name ? ` by ${clip(rep.author_name, 40)}` : ''}.`;
  else {
    const { getEvent } = await import('./vehicleStatus.js');
    const { dealById } = await import('./deals.js');
    const part = !item && d.dealId ? dealById(d.dealId, now)?.parts.at(-1) : null;
    const src = item || (part ? { src: part.src, ref: part.ref } : null);
    const ev = src?.src === 'portal' ? getEvent(Number(src.ref)) : null;
    body = ev ? `📄 This ${what} was entered in the portal on ${when(ev.at)}${ev.by_name ? ` by ${clip(ev.by_name, 40)}` : ''}. There is no report in the group.`
      : `📄 I have no report for it in the group, only the dates in the portal: ${what}.`;
  }
  const id = await post(await groupOf(), `${body}\nPlease answer my question above: the number or your own words.\n${MARK(row.id)}`,
    rep ? quoteOf(rep.id, rep.author, rep.text) : quoteOf(last.id, last.author, last.text));
  if (!id) return false;
  d.shown = (d.shown || 0) + 1;
  d.answers = [...(d.answers || []), { at: last.ts, by: last.author_name || (last.author ? `+${last.author}` : ''), text: clip(text, 300) }];
  d.pingIds = [...(d.pingIds || []), id];
  d.pingAt = new Date(now).toISOString();
  q.answered.run('asked', clip(text, 300), last.id, last.ts, JSON.stringify(d), row.id);
  console.log(`Analyst question ${row.key}: asked to see the report, shown`);
  return true;
}

/**
 * На «выдана?» ответили, когда бронь уже закрылась как «не выдана»: «issued» или «new date» — бронь вернуть и
 * записать ответ (решение 25.12). Остальные сообщения к старому вопросу — не ответ
 */
async function lateAnswers(snap, now) {
  for (const row of q.lateIssued.all(new Date(now - LATE_MS).toISOString())) {
    const d = parse(row.data, {});
    if (d.kind !== 'notissued' || d.portalBy) continue;
    const replies = repliesOf(row, d, d.reportId, d.seenTs || row.asked_at).filter((r) => String(r.text || '').trim() && !String(r.text).includes('[portal '));
    const hit = replies.find((r) => ['issued', 'new_date'].includes(ruleAnswer('notissued', r.text, now)?.action));
    if (!hit) continue;
    const a = closedActionOf(d.plate, d.from, now);
    if (!a && !(d.dealId && staleOpen(d, now))) continue;
    if (a) {
      const { reopenStale } = await import('./analyst.js');
      if (!(await reopenStale(a, parse(a.data, {}), 'ответили в группе, что выдали или перенесли'))) continue;
    }
    d.seenTs = hit.ts;
    await oldAnswer(row, d, [hit], a ? await getPortalSnapshot().catch(() => snap) : snap, now);
  }
}

/* ------------------------------------------------------------ Догадки: ответ, напоминания, проверка (решение 22.12) */

// Заданный вопрос, дело которого решили без ответа в группе, — больше не напоминать (машинным — нужен снимок парка)
const GONE_KINDS = new Set(['hyp', 'swap', 'overdue', 'repair_late', 'repair_date', 'repair_ready', 'notissued', 'wsext', 'tax', 'regbook', 'regbooks', 'inventory', 'debt', 'cost', 'year']);
const CAR_KINDS = new Set(['overdue', 'repair_late', 'repair_date', 'repair_ready', 'notissued', 'wsext']);

// Догадки, у которых есть предупреждение в «Обзоре» (после внесения — проверить, ушло ли оно)
const WARN_KINDS = new Set(['status', 'field', 'link', 'merge', 'fleet']);

/** Ответ — список: «1. … 2. …» */
export function isList(text) {
  const n = [...String(text || '').matchAll(/(?:^|\s)([1-9])\s*[.)]\s*(?=[^\d\s])/g)].map((m) => Number(m[1]));
  return n.length >= 2 && n.every((x, i) => x === i + 1);
}

/** Ответили целым отчётом о другой операции («Rented …» на вопрос о брони). Тот же отчёт с исправлением — это ответ */
function ownReport(replies, id) {
  const asked = q.fullMsg.get(id);
  return replies.some((r) => {
    const kind = headOf(r.text);
    if (!['booking', 'issue', 'return', 'extension', 'changed'].includes(kind) || String(r.text).split('\n').filter((l) => l.trim()).length < 4) return false;
    const own = q.fullMsg.get(r.id);
    return !(asked && own && kind === headOf(asked.text) && sameRent(asked, own));
  });
}

/**
 * Ответ на вопрос по догадке → вариант (номер, «да / нет», иначе ИИ). Понят на 90% и больше — Аналитик вносит сам
 * (от своего имени, с пометкой, чей ответ) и через 10 минут проверяет «Обзор». Меньше — переспрашивает номером
 * (до 2 раз), потом «не понял ответ». Ответ в любом случае — заметкой к догадке (виден в её карточке)
 */
async function hypAnswer(row, d, replies, now) {
  const text = replies.map((r) => String(r.text || '').trim()).filter(Boolean).join('\n');
  const last = replies[replies.length - 1];
  const by = last.author_name || (last.author ? `+${last.author}` : '');
  d.answers = [...(d.answers || []), { at: last.ts, by, text: clip(text, 500) }];
  const group = d.fin ? await finGroupOf() : await groupOf();
  const quoted = last.quoted || quoteOf(last.id, last.author, last.text);
  const save = (state) => q.answered.run(state, clip(text, 300), last.id, last.ts, JSON.stringify(d), row.id);
  const { onGroupAnswer } = await import('./analystReason.js');
  onGroupAnswer(d.hypId, { at: last.ts, by, text });
  const r = q.hypRow.get(Number(d.hypId) || 0);
  if (!r || r.state !== 'open') {
    d.result = 'gone';
    save('answered');
    return;
  }
  const h = { ...r, data: parse(r.data, {}) };
  // Вместо ответа прислали новый отчёт («Rented …» на вопрос о брони): это отдельная операция. К старому отчёту его не
  // приклеиваем — иначе деньги посчитались бы дважды; спрашивать больше не о чем (решение 27.12)
  if (h.kind === 'obs' && h.data.messageId && ownReport(replies, h.data.messageId)) {
    q.hypGone.run(nowIso(), h.id);
    d.result = 'report';
    save('answered');
    console.log(`Analyst question ${row.key}: answered with a report of its own, nothing is added`);
    return;
  }
  const opts = d.opts?.length ? d.opts : await groupOptions(h).catch(() => []);
  if (isWsRent(h)) return wsRentAnswer(row, d, h, { text, by, group, quoted, save, now });
  // «Куда переносим?»: номер машины в ответе («#7051», «to 7051») — перенос на неё (решение 22.12)
  const ahead = isAhead(h);
  const noDate = h.kind === 'status' && h.data.mode === 'rent_nodate';
  // «1. Veloz #276 2. Staria #1193» — перечислили машины заказа, а не выбрали вариант 1: дописываем в отчёт
  const listed = h.kind === 'obs' && isList(text);
  const ans = (ahead ? await plateAnswer(h, text) : noDate ? untilAnswer(h, text, now) : null) || (opts.length && !listed ? await readAnswer(h, opts, row.question, text) : null);
  d.picked = ans ? { key: ans.key, pct: ans.pct, how: ans.how } : null;
  // «Другая машина» без номера, или названная занята — спросить номер (не больше REASKS раз)
  const pickAgain = async (head) => {
    d.reasks = (d.reasks || 0) + 1;
    const id = await post(group, `${head}\n${MARK(row.id)}`, quoted);
    if (id) d.pingIds = [...(d.pingIds || []), id];
    d.pingAt = new Date(now).toISOString();
    save('asked');
  };
  if (ahead && ans?.key === 'other' && ans.pct >= APPLY_PCT && (d.reasks || 0) < REASKS) {
    await pickAgain(isClash(h) ? `🚗 Which vehicle for the booking ${dm(h.data.b.from)}–${dm(h.data.b.to)}? Reply with its plate number, e.g. #7051.`
      : '🚗 Which vehicle do we move the booking to? Reply with its plate number, e.g. #7051.');
    console.log(`Analyst question ${row.key}: «another vehicle» without a plate, asked for the plate`);
    return;
  }
  // «Другие даты» без самих дат — попросить их; даты в ответе есть — отчёт прочитаем заново вместе с ним
  if (ans?.key === OTHER_DATES && !hasDate(text) && (d.reasks || 0) < REASKS) {
    await pickAgain('📅 What are the right dates? Reply like: 31.01 – 13.02.');
    console.log(`Analyst question ${row.key}: «other dates» without the dates, asked for them`);
    return;
  }
  // «Другая дата» без самой даты — попросить её
  if (noDate && ans?.key === 'r_other' && (d.reasks || 0) < REASKS) {
    await pickAgain('📅 Until what date is it rented? Reply like: until 10.01.');
    console.log(`Analyst question ${row.key}: «another date» without the date, asked for it`);
    return;
  }
  if (ans && ans.pct >= APPLY_PCT && ans.key !== OTHER_DATES) {
    const res = await applyAnswer(h, ans.key, by, text);
    d.result = res;
    const label = opts.find((o) => o.key === ans.key)?.label || (/^(?:to|a):/.test(ans.key) ? `the booking${isClash(h) ? ` ${dm(ans.key[0] === 'a' ? h.data.a.from : h.data.b.from)}–${dm(ans.key[0] === 'a' ? h.data.a.to : h.data.b.to)}` : ''} moved to #${ans.key.split(':')[1]}`
      : String(ans.key).startsWith('until:') ? `rented until ${dm(ans.key.slice(6))}` : ans.key);
    if (res === 'applied') {
      await answerSame(d, label, by, text);
      if (WARN_KINDS.has(h.kind)) d.verifyAt = new Date(now).toISOString();
      // В портале не хватает денег — сразу, что внести (решение 24.12): вопрос закрыт, заявки нет
      const lack = d.fin && h.kind === 'money' ? needOf(h.id) : null;
      const id = await post(group, d.fin ? `✅ ขอบคุณค่ะ บันทึกแล้ว: ${label}${lack ? `\n\n${needThai(lack)}` : ''}\n${MARK(row.id)}` : `✅ Thanks! Done: ${label}.\n${MARK(row.id)}`, quoted);
      if (lack) needSent(h.id, id, now);
    } else if (res === 'form') {
      // Нужна форма портала (выдача, бронь, скриншот) — внести может только человек
      await post(group, d.fin ? `✅ ขอบคุณค่ะ: ${label} — ต้องบันทึกในพอร์ทัลค่ะ\n${MARK(row.id)}`
        : `✅ Thanks: ${label}. This needs the portal form — please enter it in the portal.\n${MARK(row.id)}`, quoted);
    }
    if (res === 'busy' && (d.reasks || 0) < REASKS) {
      const what = /^(?:to|a):/.test(ans.key) ? `#${ans.key.split(':')[1]}` : 'That option';
      await pickAgain(`⚠️ ${what} is not free on these dates. Which vehicle then? Reply with the number or a plate.\n${optList(opts)}`);
      console.log(`Analyst question ${row.key}: answer → ${ans.key} is busy, asked again`);
      return;
    }
    save(['applied', 'form', 'gone'].includes(res) ? 'answered' : 'unclear');
    console.log(`Analyst question ${row.key}: answer → ${ans.key} (${ans.pct}%, ${ans.how}) → ${res}`);
    return;
  }
  // Вопрос по отчёту, а ответ — свой («dates 5–9 Jan»): дописать в отчёт, ИИ прочитает его заново вместе с ответом
  if (h.kind === 'obs' && h.data.messageId && text.length >= 3 && q.obsAsked.get(h.target).n < MAX_TRIES) {
    q.hypGone.run(nowIso(), h.id);
    addToReport(h.data.messageId, text);
    d.result = 'reread';
    save('answered');
    console.log(`Analyst question ${row.key}: own words, the report is read again`);
    return;
  }
  if ((d.reasks || 0) < REASKS && opts.length >= 2) {
    d.reasks = (d.reasks || 0) + 1;
    const head = d.fin ? '🤔 ขอโทษค่ะ ไม่แน่ใจว่าหมายถึงข้อไหน ช่วยตอบเป็นตัวเลขค่ะ:' : '🤔 Sorry, I\'m not sure which one you mean. Please reply with the number:';
    const id = await post(group, `${head}\n${optList(opts)}\n${MARK(row.id)}`, quoted);
    if (id) d.pingIds = [...(d.pingIds || []), id];
    d.pingAt = new Date(now).toISOString();
    save('asked');
    console.log(`Analyst question ${row.key}: answer not clear (${ans ? `${ans.key} ${ans.pct}%` : 'no option'}), asked again`);
    return;
  }
  d.result = 'unclear';
  save('unclear');
  console.log(`Analyst question ${row.key}: answer not clear`);
}

/** Ответ бухгалтера «клиент заплатил?» (debtAsk.js): запоминаем и благодарим; долг и деньги не меняются */
async function debtAnswer(row, d, [reply], now) {
  const by = reply.author_name || (reply.author ? `+${reply.author}` : '');
  d.answers = [...(d.answers || []), { at: reply.ts, by, text: clip(reply.text, 500) }];
  const save = (state) => q.answered.run(state, clip(reply.text, 300), reply.id, reply.ts, JSON.stringify(d), row.id);
  const said = readDebtAnswer(reply.text) || (d.debt ? null : await aiAnswer(row.question, DEBT_OPTS, reply.text).then((a) => (a?.pct >= APPLY_PCT ? a.key : null)));
  if (!said && !d.debt && (d.reasks || 0) < REASKS) {
    d.reasks = (d.reasks || 0) + 1;
    const id = await post(await finGroupOf(), `🤔 ขอโทษค่ะ ไม่แน่ใจว่าหมายถึงข้อไหน ช่วยตอบเป็นตัวเลขค่ะ:\n${optList(DEBT_OPTS)}\n${MARK(row.id)}`, reply.quoted);
    if (id) d.pingIds = [...(d.pingIds || []), id];
    d.pingAt = new Date(now).toISOString();
    return save('asked');
  }
  d.debt = said || d.debt || 'other';
  d.result = 'noted';
  // «Заплатил», а когда и куда — не написала: спросить один раз
  if (d.debt === 'paid' && !d.askedMore && !/\d/.test(reply.text.replace(/^\D{0,5}[1-3](?!\d)/, ''))) {
    d.askedMore = true;
    const id = await post(await finGroupOf(), `✅ ขอบคุณค่ะ จ่ายวันไหน ยอดเท่าไหร่ และเข้าบัญชีไหนคะ?\n${MARK(row.id)}`, reply.quoted);
    if (id) d.pingIds = [...(d.pingIds || []), id];
    d.pingAt = new Date(now).toISOString();
    return save('asked');
  }
  save('answered');
  await post(await finGroupOf(), `✅ ขอบคุณค่ะ บันทึกคำตอบแล้ว\n${MARK(row.id)}`, reply.quoted);
  console.log(`Analyst question ${row.key}: answer → ${d.debt}`);
}

/** Ответ бухгалтера «за какую технику этот расход?» (costAsk.js): запоминаем и благодарим; сам расход не меняется */
async function costAnswer(row, d, [reply], now) {
  const by = reply.author_name || (reply.author ? `+${reply.author}` : '');
  d.answers = [...(d.answers || []), { at: reply.ts, by, text: clip(reply.text, 500) }];
  const save = (state) => q.answered.run(state, clip(reply.text, 300), reply.id, reply.ts, JSON.stringify(d), row.id);
  const said = readCostAnswer(reply.text, d);
  // Своя машина, а номера нет или такого номера нет в парке; непонятно — переспросить один раз
  const again = said.key === null ? `🤔 ขอโทษค่ะ ไม่แน่ใจว่าหมายถึงข้อไหน ช่วยตอบเป็นตัวเลขหรือทะเบียนรถค่ะ:\n${optList(COST_OPTS)}`
    : said.key === 'company' && !said.cars.length ? (said.plate ? `🤔 ไม่พบทะเบียน ${said.plate} ในระบบ ช่วยเช็คทะเบียนอีกครั้งค่ะ` : '✅ ขอบคุณค่ะ ทะเบียนอะไรคะ?') : null;
  if (said.key) d.cost = said.key;
  if (again && !d.reasks) {
    d.reasks = 1;
    const id = await post(await finGroupOf(), `${again}\n${MARK(row.id)}`, reply.quoted);
    if (id) d.pingIds = [...(d.pingIds || []), id];
    d.pingAt = new Date(now).toISOString();
    return save('asked');
  }
  d.cars = said.cars.map((v) => `${v.clientModel || v.model || ''} #${v.plate}`.trim());
  d.cost = d.cost || 'other';
  d.result = 'noted';
  save('answered');
  await post(await finGroupOf(), `✅ ขอบคุณค่ะ บันทึกคำตอบแล้ว${d.cars.length ? `: ${d.cars.join(', ')}` : ''}\n${MARK(row.id)}`, reply.quoted);
  console.log(`Analyst question ${row.key}: answer → ${d.cost}${d.cars.length ? ` ${d.cars.join(', ')}` : ''}`);
}

/**
 * Ответ об аренде, которая есть только в Автопрокате (решение 25.12): клиент и сумма — вносит сам и пишет об этом,
 * «ошибка» — отмечает. Не хватает клиента или суммы — спрашивает только их (до REASKS раз)
 */
async function wsRentAnswer(row, d, h, { text, by, group, quoted, save, now }) {
  const r = await readWsRent(h, d.opts?.length ? d.opts : await groupOptions(h), row.question, text, d.rentAns || {});
  const say = (msg) => post(group, `${msg}\n${MARK(row.id)}`, quoted);
  const again = async (msg) => {
    d.reasks = (d.reasks || 0) + 1;
    const id = await say(msg);
    if (id) d.pingIds = [...(d.pingIds || []), id];
    d.pingAt = new Date(now).toISOString();
    save('asked');
    console.log(`Analyst question ${row.key}: rental only in Avtoprokat — asked again`);
  };
  const finish = (state, result) => {
    d.result = result;
    save(state);
    console.log(`Analyst question ${row.key}: rental only in Avtoprokat → ${result}`);
  };
  if (r.answer === 'mistake') {
    d.picked = { key: 'none', pct: 95, how: 'rent' };
    const res = await applyAnswer(h, 'none', by, text);
    if (res === 'applied') {
      d.verifyAt = new Date(now).toISOString();
      await say(`✅ Thanks! Noted: there was no such rental, it is a mistake in Avtoprokat. Please delete it there.`);
    }
    return finish(res === 'applied' || res === 'gone' ? 'answered' : 'unclear', res);
  }
  if (r.answer !== 'rented') {
    if ((d.reasks || 0) < REASKS) return again(`🤔 Sorry, I'm not sure I got it.\n${optList(d.opts)}\nReply like: «John, +66 81 234 5678, 11520 THB» or «2».`);
    return finish('unclear', 'unclear');
  }
  d.rentAns = { rented: true, name: r.name, phone: r.phone, sum: r.sum, free: r.free };
  if (!r.phone && !(r.name && (d.reasks || 0) >= REASKS)) {
    if ((d.reasks || 0) < REASKS) return again(`👍 Got it, it was rented. Who is the client? Please reply with the phone or nick${r.name ? '' : ' and the name'}${r.sum || r.free ? '' : ', and how much was paid'}.`);
    return finish('unclear', 'no_client');
  }
  if (!r.sum && !r.free && !d.askedSum && (d.reasks || 0) < REASKS) {
    d.askedSum = true;
    return again('👍 Thanks! And how much was paid for the rental? Reply with the amount in THB.');
  }
  let done;
  try { done = enterByAnswer(h.data, r, by, now); } catch (err) {
    // Конца аренды в Автопрокате не видно — внести может только человек в портале
    if (err.code === 'no_date') { await say('✅ Thanks! The return date is not visible in Avtoprokat — please enter this rental in the portal.'); return finish('answered', 'form'); }
    if (['gone', 'in_portal'].includes(err.code)) { await say('✅ Thanks! This rental is already in the portal.'); return finish('answered', 'gone'); }
    console.error(`Analyst question ${row.key}: rental not entered:`, err.message);
    return finish('unclear', 'error');
  }
  const { decideHypothesis, recordBookingAnswer } = await import('./analyst.js');
  await decideHypothesis(h.id, 'rent', { email: 'ai:analyst', name: `🔎 Аналитик по ответу ${clip(by, 60) || 'в группе'}` }, `ответ в группе: «${clip(text, 200)}»`, { formDone: true })
    .catch((err) => console.error(`Analyst: hypothesis #${h.id} not closed:`, err.code || err.message));
  d.picked = { key: 'rent', pct: 95, how: 'rent' };
  d.actionId = recordBookingAnswer(row.id, { mode: 'ws_rent', plate: h.data.plate, model: h.data.model, vehicleId: h.data.vehicleId, from: done.from, to: done.to, past: done.kind === 'past',
    client: r.name || r.phone, sum: r.sum || null, free: r.free, by, where: 'group', answer: clip(text, 200), undo: { eventId: done.eventId, check: done.check } });
  d.verifyAt = new Date(now).toISOString();
  await say(`✅ Thanks! Entered in the portal: ${carEn(h.data)}, rented ${dm(done.from)}–${dm(done.to)}${r.sum ? `, ${thbEn(r.sum)}` : r.free ? ', free of charge' : ''}.`);
  return finish('answered', 'applied');
}

/** Тот же вопрос был и по другому отчёту — записать ответ и туда (решение 25.12) */
async function answerSame(d, label, by, text) {
  for (const id of d.also || []) {
    const r = q.hypRow.get(Number(id) || 0);
    if (r?.state !== 'open') continue;
    const h = { ...r, data: parse(r.data, {}) };
    const o = (await groupOptions(h).catch(() => [])).find((x) => x.label === label);
    if (o) console.log(`Analyst question: same answer for hypothesis #${id} → ${await applyAnswer(h, o.key, by, text)}`);
  }
}

/**
 * «До какого числа аренда?» — дата в ответе («until 10.01», «10 Jan»), от сегодня и дальше: та же, что в вопросе, — «да»,
 * другая — «until:<дата>». Дат несколько или только прошлые («returned 05.12») — читает общий разбор
 */
function untilAnswer(h, text, now) {
  const ref = new Date(now);
  const said = [...String(text).matchAll(/(?<![\d.,/])\d{1,2}[./]\d{1,2}(?:[./]\d{2,4})?(?![\d/])/g)].map((m) => reportDate(m[0], ref));
  const today = todayIso(ref);
  const list = [...new Set(said.length ? said : [reportDate(text, ref)])].filter((x) => x && x >= today && x > (h.data.rentFrom || ''));
  if (list.length !== 1) return null;
  return { key: list[0] === h.data.wsUntil ? 'rent_ws' : `until:${list[0]}`, pct: 95, how: 'date' };
}

const isAhead = (h) => h?.kind === 'status' && movesBooking(h.data);
const isClash = (h) => isAhead(h) && h.data.case === 'clash';

// «The other booking», «первая бронь» — про ту, что была раньше
const OLD_WORDS = /\b(?:other|old|older|first|previous|earlier)\s+(?:booking|client|customer|one)\b|(?<!\p{L})(?:друг|стар|перв|прежн|прошл|ранн)\p{L}{0,4}\s+(?:бро|клиент)/iu;
/** Две брони: ответ с номером машины — про прежнюю бронь? Её назвали датой или словами */
function aboutOld(d, text) {
  const has = (x) => [x?.from, x?.to].some((day) => day && new RegExp(`(?<![\\d.,/])0?${Number(day.slice(8, 10))}[./]0?${Number(day.slice(5, 7))}(?!\\d)`).test(text));
  return (has(d.a) && !has(d.b)) || (!has(d.b) && OLD_WORDS.test(text));
}

// «Клиент отменил, на 1891 не нужно» — это не «перенести на 1891»: такой ответ читает общий разбор
const CANCEL_WORDS = /cancel|refus|no need|not need|don'?t need|отмен|отказ|не нужн|не надо|ยกเลิก/i;

/**
 * Номер машины парка в ответе (кроме самой машины вопроса): ровно одна такая — ответ «to:<номер>» 95%.
 * Номер пункта списка («2») сюда не попадает: номер машины — 3–5 цифр. Число сразу после названия модели
 * («ADV 350», «Forza 300») — модель, не номер машины. В ответе есть слова отмены — номер не толкуем
 */
export async function plateAnswer(h, text) {
  const src = twinText(text);
  if (CANCEL_WORDS.test(src)) return null;
  const found = [...src.matchAll(/(?:^|[^\d.:/-])(#?)(\d{3,5})(?![\d.:/-])/g)];
  if (!found.length) return null;
  const snap = await getPortalSnapshot().catch(() => null);
  const own = plateKey(h.data?.plate);
  const cars = snap?.cars || [];
  const keys = new Set(cars.map((c) => plateKey(c.plate)).filter((k) => k && k !== own));
  // «adv 350», «forza 300» — пары «слово число» из названий моделей парка
  const modelPairs = new Set(cars.flatMap((c) => [...String(c.model || '').matchAll(/(\p{L}+)\s*(\d{2,4})/gu)]
    .map((m) => `${m[1].toLowerCase()} ${m[2]}`)));
  const nums = found.filter((m) => {
    if (m[1]) return true;
    const word = src.slice(0, m.index + m[0].indexOf(m[2])).match(/(\p{L}+)\s*$/u)?.[1];
    return !(word && modelPairs.has(`${word.toLowerCase()} ${m[2]}`));
  }).map((m) => m[2]);
  const hit = [...new Set(nums.filter((n) => keys.has(n)))];
  if (hit.length !== 1) return null;
  // Назвали машину, с которой клиента пересадили: он вернётся на неё, а бронь остаётся здесь
  if (hit[0] === plateKey(h.data?.a?.swapFrom)) return { key: 'back', pct: 95, how: 'plate' };
  if (isClash(h) && aboutOld(h.data, src)) return { key: `a:${hit[0]}`, pct: 95, how: 'plate' };
  return { key: `to:${hit[0]}`, pct: 95, how: 'plate' };
}

/** Ответы на вопрос: на сам вопрос, на отчёт, о котором он, и на напоминания / «не понял» */
function repliesOf(row, d, reportId, seen) {
  // Отвечают и на фото отчёта: ответ на альбом — это ответ на отчёт (quotedReport.js)
  const ids = [...new Set([row.sent_id || '-', reportId || row.sent_id || '-', ...(albumOf(reportId) ? [albumOf(reportId)] : []), ...(d.pingIds || [])])];
  const out = new Map();
  for (let i = 0; i < ids.length; i += 2) for (const r of q.replies.all(ids[i], ids[i + 1] || ids[i], seen)) out.set(r.id, r);
  return [...out.values()].sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
}

/** Пора напоминать? 'ping' | 'expire' (напомнили, а ответа нет) | null */
export function pingDue(row, d, now) {
  // Вопрос админу в Telegram: не напоминаем, он ждёт на «Пульте» (решение 01.01)
  if (d.boss) return null;
  // Список техпаспортов ждёт до следующего; «выдана?» — без напоминаний: бронь закроется сама (решение 25.12)
  if (d.kind === 'regbooks') return null;
  // Год выпуска не срочный: не напоминаем, без ответа через три дня закрываем
  if (d.kind === 'year') return now - (Date.parse(row.asked_at || '') || now) > 3 * DAY_MS ? 'expire' : null;
  if (d.kind === 'notissued') return now - (Date.parse(row.asked_at || '') || now) > NOT_ISSUED_WAIT_MS ? 'expire' : null;
  const n = d.pings || 0;
  const since = Date.parse(d.pingAt || row.asked_at || '');
  if (!since) return null;
  if (n >= PINGS) return workingMinutes(since, now) >= PING_WORK_MIN ? 'expire' : null;
  // Последнее — в 12:00 следующего дня (вечером людям не до вопросов)
  if (n === PINGS - 1) return now >= nextDayNoon(todayIso(new Date(since))) ? 'ping' : null;
  return workingMinutes(since, now) >= PING_WORK_MIN ? 'ping' : null;
}

/**
 * Кого отметить @: бухгалтера (финансовая группа); автора отчёта, о котором вопрос; иначе автора последнего
 * отчёта по машине; иначе того, кто последним менял машину в портале (номер WhatsApp из «Доступов»)
 */
export function tagFor(row, d) {
  if (d.fin) return accountantTag();
  if (d.kind === 'repair_ready') { const m = tagOfEmail(d.mech); if (m) return m; }
  if (d.kind === 'inventory') return managerTag();
  const repId = row.fresh ? row.msg_id : d.reportId || d.msgId || d.msg || null;
  const rep = repId ? q.report.get(repId) : null;
  const own = rep && !String(rep.text || '').includes('[portal ') ? tagOf(rep.author) : null;
  if (own) return own;
  const pk = plateKey(row.plate || d.plate || '');
  if (!pk) return null;
  for (const [a, b] of [['issue', 'booking'], ['extension', 'return']]) {
    const r = q.lastReport.get(pk, a, b);
    const tg = r ? tagOf(r.author) : null;
    if (tg) return tg;
  }
  return tagOfEmail(q.lastEvent.get(pk)?.by_email);
}

/** Напоминание ответом на свой вопрос, с отметкой @ (считается в перерыв 2 часа, как новый вопрос) */
async function sendPing(row, d, now) {
  const group = d.fin ? await finGroupOf() : await groupOf();
  if (!group || !row.sent_id) return false;
  const n = (d.pings || 0) + 1;
  const tag = tagFor(row, d);
  const at = tag ? `@${tag.at} ` : '';
  const text = d.fin ? `🔔 ${at}เตือนอีกครั้ง: ช่วยตอบคำถามด้านบนด้วยค่ะ (ตอบกลับข้อความนั้น)\n${MARK(row.id)}`
    : `🔔 ${at}Reminder: please answer the question above — reply to it${d.kind === 'inventory' ? ` (${pingText(d)})` : ''}.\n${MARK(row.id)}`;
  const id = await post(group, text, { id: row.sent_id, fromMe: true, text: '' }, tag ? [tag.id] : []);
  if (!id) return false;
  d.pings = n;
  d.pingAt = new Date(now).toISOString();
  d.pingIds = [...(d.pingIds || []), id];
  d.tagged = tag?.at || null;
  q.setState.run('asked', JSON.stringify(d), row.id);
  spend(d.fin ? FIN_LAST_KEY : LAST_KEY, now);
  console.log(`Analyst question ${row.key}: reminder ${n} of ${PINGS}${tag ? ' with @' : ''}`);
  return true;
}

/** Просьбы «внесите в портал» бухгалтеру: в финансовую группу, в рабочее время, в общий с вопросами перерыв */
async function followMoney(now) {
  const group = await finGroupOf();
  if (!group) return 0;
  const last = Date.parse(db.getSetting(FIN_LAST_KEY) || '') || 0;
  // Бухгалтеру не пишем: внесённое закрывается молча
  const sent = await followNeeds({ work: accountantOn() && isWorkTime(now), free: now - last >= PAUSE_MS, post: (text, quotedId, tagged) => {
    const tag = tagged ? accountantTag() : null;
    return post(group, tag ? `@${tag.at} ${text}` : text, quotedId ? { id: quotedId, fromMe: true, text: '' } : null, tag ? [tag.id] : []);
  } }, now);
  if (sent) db.setSetting(FIN_LAST_KEY, new Date(now).toISOString());
  return sent;
}

/** «Сдали деньги?»: наличные сотрудников, которых бухгалтер не нашла (cashAsk.js) — в общий с вопросами перерыв группы */
async function followCashHand(now) {
  const workGroup = await groupOf();
  const finGroup = await finGroupOf();
  const side = (group, key) => (group ? {
    work: isWorkTime(now), free: now - (Date.parse(db.getSetting(key) || '') || 0) >= PAUSE_MS && !(key === LAST_KEY && workQuiet(now)),
    post: (text, quoted, tag) => post(group, text, quoted, tag ? [tag.id] : [])
  } : null);
  const sent = await followCash({ work: side(workGroup, LAST_KEY), fin: accountantOn() && accountantTag() ? side(finGroup, FIN_LAST_KEY) : null, accTag: accountantTag }, now);
  if (sent.work) spend(LAST_KEY, now);
  if (sent.fin) db.setSetting(FIN_LAST_KEY, new Date(now).toISOString());
  return sent.work + sent.fin;
}

/** «Кому перевели?»: перевод без получателя в отчёте (accountAsk.js) — рабочая группа, тот же перерыв */
async function followTransfers(now) {
  const group = await groupOf();
  if (!group) return 0;
  const sent = await followAccounts({ work: isWorkTime(now), free: now - (Date.parse(db.getSetting(LAST_KEY) || '') || 0) >= PAUSE_MS && !workQuiet(now),
    post: (text, quoted, tag) => post(group, text, quoted, tag ? [tag.id] : []) }, now);
  if (sent) spend(LAST_KEY, now);
  return sent;
}

/** День денег догадки (её отчёт бухгалтера) */
function moneyDay(kind, d = {}) {
  if (kind === 'pay') return d.pay?.day;
  if (kind === 'expense') return d.expense?.date;
  if (kind === 'money') return d.rental?.toDay;
  if (kind === 'twin') return d.group?.day || d.portals?.[0]?.day;
  if (kind === 'cash') return d.day;
  if (kind === 'invpay') return d.pay?.day;
  return null;
}
/** Деньги: сначала сверить с отчётом бухгалтера — её отчёт за этот день уже есть, или прошло 2 дня */
function accReady(h, now) {
  const day = String(moneyDay(h.kind, h.data) || '').slice(0, 10);
  if (!ISO_RE.test(day) || q.accDay.get(day)) return true;
  return now - Date.parse(`${day}T23:59:59+07:00`) > ACC_WAIT_MS;
}

/** Данные вопроса по догадке: текст, варианты с номерами, куда (рабочая группа или бухгалтер), сумма */
async function hypData(h0, { fin = false, prio = 2, by = null } = {}) {
  const { paramsOf, withStatusOptions } = await import('./analystReason.js');
  // Статус: варианты словами (свободна / в аренде до … / бронь …), а не «портал / Автопрокат» (решение 22.12)
  const h = h0.kind === 'status' ? await withStatusOptions(h0).catch(() => h0) : h0;
  const p = paramsOf(h.kind, h.data || {});
  // Сообщений может быть два (аренда и бронь) — вопрос отвечает на первое (аренду)
  const msg = String(p.msg || '').split(',')[0] || null;
  let opts = await groupOptions(h).catch(() => []);
  if (fin) opts = accOptionsThai(h, opts);
  return { kind: 'hyp', hypId: h.id, plate: p.plate || null, msg, what: carEn(h.data?.c || h.data?.rental || h.data || {}),
    body: fin ? accQuestionThai(h) : hypQuestionText(h), opts, fin, money: moneyOf(h.kind, h.data || {}), prio, by, ...(isWsRent(h) ? { wsRent: true } : {}) };
}

/**
 * Вопрос по догадке перед отправкой: свежие варианты и текст (вопрос ждёт в очереди днями — слова и факты могли
 * поменяться). «Куда переносим?» — свободные машины на сейчас (сохраняются в догадку: ответ читается по ним).
 * null — оставить как есть, false — не отправлять (выбирать уже не из чего)
 */
async function freshHypData(d, now) {
  const row = d.hypId ? q.hypRow.get(d.hypId) : null;
  if (!row || row.state !== 'open') return null;
  const h = { ...row, data: parse(row.data, {}) };
  if (movesBooking(h.data)) {
    const snap = await getPortalSnapshot().catch(() => null);
    if (snap?.cars) {
      const { aheadAlts, clashAlts } = await import('./analystBookings.js');
      const alt = h.data.case === 'clash' ? null : aheadAlts(h.data, snap.cars);
      h.data = !alt ? { ...h.data, ...clashAlts(h.data, snap.cars) } : { ...h.data, alts: alt.alts, combo: alt.combo, best: alt.alts[0] ? `to:${plateKey(alt.alts[0].plate)}` : alt.combo ? 'combo' : 'other' };
      q.setHypData.run(JSON.stringify(h.data), h.id);
    }
  }
  const next = await hypData(h, { fin: d.fin, prio: d.prio, by: d.by });
  if (next.opts.length < 2) return false;
  return { ...d, body: next.body, opts: next.opts, what: next.what };
}

/** Не ушли из-за непонятного текста, а теперь слова на месте — обратно в очередь. Сколько вернулось */
async function reviveUnclear(now) {
  let n = 0;
  for (const row of q.badText.all()) {
    const { badText, badAt, ...d } = parse(row.data, {});
    const fresh = d.kind === 'hyp' ? await freshHypData(d, now).catch(() => null) : null;
    const text = fresh ? oldText(row, fresh) : null;
    if (!text || unclearText(text)) continue;
    q.setState.run('queued', JSON.stringify(fresh), row.id);
    q.setText.run(text, JSON.stringify(fresh), row.id);
    n += 1;
  }
  return n;
}

/** Тексты вопросов, которые ждут в очереди, — по нынешним словам и фактам (их же видно во вкладке). Сколько поменялось */
export async function refreshQueued(now = Date.now()) {
  let n = await reviveUnclear(now);
  for (const row of q.inState.all('queued')) {
    const d = parse(row.data, {});
    if (d.kind !== 'hyp') continue;
    // «Куда переносим бронь?» — свободные машины подбираются при отправке, по Автопрокату на ту минуту
    const h = d.hypId ? q.hypRow.get(d.hypId) : null;
    if (h?.kind === 'status' && parse(h.data, {}).mode === 'book_overlap') continue;
    const fresh = await freshHypData(d, now).catch(() => null);
    if (!fresh) continue;
    const text = oldText(row, fresh);
    // Номер вопроса в метке появляется при отправке: сравниваем без неё
    const bare = (s) => String(s || '').replace(/\n\[portal[^\]]*\]\s*$/, '');
    if (bare(text) === bare(row.question)) continue;
    q.setText.run(text, JSON.stringify(fresh), row.id);
    n += 1;
  }
  return n;
}

const URGENT_DAYS = 7;
/**
 * Клиент приедет в ближайшие 7 дней, а его машина занята другим (брони и аренды пересекаются): день приезда —
 * такой вопрос первым, раньше тот, кто раньше приедет. '' — не срочно
 */
export function _urgentHyp(d, now) {
  const row = d.kind === 'hyp' && d.hypId ? q.hypRow.get(d.hypId) : null;
  if (row?.kind !== 'status' || row.state !== 'open') return '';
  const h = parse(row.data, {});
  if (h.mode !== 'book_overlap') return '';
  const today = todayIso(new Date(now));
  return [h.a, h.b].filter((x) => x?.kind === 'reserve' && x.from >= today && x.from <= addDaysIso(today, URGENT_DAYS))
    .map((x) => x.from).sort()[0] || '';
}

/** Вопрос об аренде, которая есть только в Автопрокате, — спросить без очереди */
function wsRentNow(d, now) {
  const row = d.hypId ? q.hypRow.get(d.hypId) : null;
  return Boolean(row) && row.state === 'open' && askNow({ kind: row.kind, data: parse(row.data, {}) }, now);
}

/** Открытые догадки без вопроса → в очередь (владелец их не разбирает, решение 22.12) */
async function hypCandidates(now) {
  const out = [];
  const acc = accountantOn();
  const finOk = acc ? Boolean(await finGroupOf()) && Boolean(accountantTag()) : canAskBoss();
  // Вопросы, которые уже ждут: такой же по другому отчёту второй раз не задаём
  const live = ['queued', 'asked'].flatMap((s) => q.inState.all(s)).map((row) => ({ row, d: parse(row.data, {}) })).filter((x) => x.d.kind === 'hyp' && !x.d.fin);
  const joined = new Set(live.flatMap((x) => x.d.also || []));
  for (const r of q.openHyps.all()) {
    const deal = `hyp:${r.id}`;
    // Аренда только в Автопрокате закончилась раньше, чем о ней спросили: вопрос — обратно в очередь (решение 25.12)
    if (r.kind === 'status' && r.rule === 'ws_only_rent' && q.requeue.run(deal).changes) continue;
    // Уже спрашивали (сам или по кнопке во вкладке) — второй раз сам не ставит
    if (q.hypCount.get(deal).n || joined.has(r.id)) continue;
    const h = { ...r, data: parse(r.data, {}) };
    if (oldMatter(h, now)) continue;
    const money = ACC_KINDS.has(h.kind);
    // Деньги — только бухгалтеру и только после её отчёта за тот день
    if (money && (!finOk || !accReady(h, now))) continue;
    // Мелочь и неизвестную сумму человеку не шлём: они видны во вкладке (решение 01.01)
    if (money && !acc && !worthAsking(h.kind, h.data)) continue;
    const data = await hypData(h, { fin: money });
    // Выбирать не из чего — догадка остаётся во вкладке
    if (data.opts.length < 2) continue;
    // Одно сообщение — один вопрос: о нём уже спросили — подождём ответа
    if (!money && h.kind === 'obs' && msgBusy(data.msg, h.data)) continue;
    if (!money) {
      const mine = out.find((x) => !x.data.fin && sameQuestion(x.data, data));
      if (mine) { mine.data.also = [...(mine.data.also || []), r.id]; continue; }
      const same = live.find((x) => sameQuestion(x.d, data));
      if (same) {
        same.d.also = [...(same.d.also || []), r.id];
        q.setState.run(same.row.state, JSON.stringify(same.d), same.row.id);
        continue;
      }
    }
    out.push({ key: `${deal}:1`, deal, data });
  }
  return out;
}

/** Вопрос в очереди стоит времени админа? */
function worthAskingRow(d) {
  const r = q.hypRow.get(Number(d.hypId) || 0);
  return !r || worthAsking(r.kind, parse(r.data, {}));
}

// Вопросы, которые отправляются прямо сейчас (askHypNow), — обход их не трогает
const sendingNow = new Set();

/**
 * Сомнение в отчёте, который только что прислали: вопрос автору сразу — ответом на его сообщение, без очереди и
 * перерыва, как уточнение свежего отчёта (решение 24.12). Не отправилось — обход попробует через 2 минуты
 */
export async function askHypNow(hypId, now = Date.now()) {
  if (!analystOn() || !analystTasks().questions || !(await groupOf())) return false;
  const r = q.hypRow.get(Number(hypId) || 0);
  const deal = `hyp:${Number(hypId) || 0}`;
  if (!r || r.state !== 'open' || q.hypCount.get(deal).n) return false;
  const data = { ...await hypData({ ...r, data: parse(r.data, {}) }, { prio: -1 }), now: true };
  if (data.opts.length < 2 || (r.kind === 'obs' && msgBusy(data.msg, parse(r.data, {})))) return false;
  const key = `${deal}:1`;
  sendingNow.add(key);
  try {
    q.add.run(nowIso(), key, deal, data.msg, data.plate, 0, oldText({ id: 0 }, data), JSON.stringify(data));
    if (isDry()) return true;
    return await askOld(q.byKey.get(key), data, now);
  } finally { sendingNow.delete(key); }
}

const dayGap = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / DAY_MS;
/**
 * Отчёт на две машины, а номера второй нет («2. Hyundai Staria 04.01–12.01»): берём из её брони — в портале или в
 * группе. Та же модель, те же дни (±1) и тот же телефон; телефона нет — дни точно те же. Подходит одна машина — ставим
 */
export function orderPlates(id) {
  const row = q.report.get(String(id));
  const data = parse(row?.data, {});
  const f = data.fields || {};
  const own = (f.blocks || []).filter((b) => b.own && !b.plate);
  // И у первой машины номера нет — ищем обе: иначе номер второй достался бы первой
  const main = (data.plates || []).some((p) => p.role === 'main');
  const open = own.length && !main ? [{ model: f.model, from: f.from, to: f.to }, ...own] : own;
  if (!open.length || open.some((b) => !b.model || !b.from || !b.to)) return false;
  const phone = phoneOf(f.contact);
  const hist = statusHistories();
  const cars = listVehicles().filter((v) => !isSold(v.plate));
  const plates = open.map((b) => {
    const fits = cars.filter((v) => sameModel(b.model, [v.clientModel, [v.brand, v.model].filter(Boolean).join(' '), v.model].filter(Boolean))
      && (hist.get(plateKey(v.plate))?.allBookings || []).some((x) => {
        if (x.cancelled || !x.from || !x.to || (x.src === 'group' && String(x.ref) === String(row.id))) return false;
        const who = phoneOf(x.client || x.contact);
        if (phone && who ? phone !== who : dayGap(x.from, b.from) + dayGap(x.to, b.to) > 0) return false;
        return dayGap(x.from, b.from) <= 1 && dayGap(x.to, b.to) <= 1;
      }));
    return fits.length === 1 ? fits[0].plate : null;
  });
  if (plates.some((p) => !p) || new Set(plates).size !== plates.length) return false;
  if (!main) amendReport(row.id, `#${plates.shift()}`);
  if (!amendReport(row.id, plates.map((p) => `#${p}`).join(' '))) return false;
  console.log(`Report ${row.id}: the second vehicle is taken from its booking`);
  invalidateStatuses();
  invalidateFleet();
  return true;
}

/**
 * Та же пересадка в другом отчёте этого клиента (бронь и потом выдача пишутся одним текстом): номер назвали в одном —
 * берём его и для другого, второй раз не спрашиваем. learn — взять номер для отчёта id, иначе — раздать из него
 */
function sharePart(id, { learn = false, now = Date.now() } = {}) {
  const row = q.report.get(String(id));
  const f = parse(row?.data, {}).fields || {};
  const phone = phoneOf(f.contact);
  if (!phone) return 0;
  const has = (data, open) => (parse(data, {}).fields?.blocks || []).filter((b) => b.same && Boolean(b.plate) !== open);
  let n = 0;
  for (const x of q.parted.all(row.id, new Date(now - 180 * DAY_MS).toISOString())) {
    if (phoneOf(parse(x.data, {}).fields?.contact) !== phone) continue;
    const [from, to] = learn ? [x, row] : [row, x];
    const want = has(to.data, true);
    const plates = want.map((w) => has(from.data, false).find((b) => b.from === w.from && b.to === w.to)?.plate);
    if (!want.length || plates.some((p) => !p)) continue;
    if (amendReport(to.id, plates.map((p) => `#${p}`).join(' '))) n += 1;
    if (learn && n) break;
  }
  if (n) { invalidateStatuses(); invalidateFleet(); }
  return n;
}

// Что из недостающего ИИ уже прочитал и просит подтвердить: вопрос «допишите» тогда лишний
const READ_AS = { plate: ['plate', 'parts'], part: ['parts'], dates: ['dFrom', 'dTo', 'parts'], to: ['dTo', 'parts'], rent: ['rent'], deposit: ['deposit'] };
/** О сообщении уже спросили: наш вопрос отвечает на то же — прежний снимаем (false), иначе ждём ответа (true) */
function msgBusy(msgId, d = null) {
  let busy = false;
  for (const row of msgId ? q.msgAsked.all(String(msgId), 0) : []) {
    const was = parse(row.data, {});
    const covered = d && row.fresh && was.missing?.length && was.missing.every((k) => (READ_AS[k] || []).some((x) => (d.diff || []).includes(x)));
    if (covered) q.setState.run('gone', JSON.stringify({ ...was, result: 'replaced' }), row.id); else busy = true;
  }
  return busy;
}

/** Вопрос об этом сообщении уже ждёт ответа */
export const askedAbout = (msgId) => q.msgAsked.all(String(msgId), 0).length > 0;

// Вопрос про номер машины или «что исправить?»: поправка номера на него ответила
const PLATE_Q_RE = /\bplate\b|\bwhich\s+(?:vehicle|car|bike|scooter|motorbike)\b|\bcorrect|\bfix/i;
/** Номер в отчёте поправили сами («Correction #7323») — вопросы о нём снимаем молча. ids — поправка и отчёт */
export function dropPlateQuestions(ids) {
  let n = 0;
  for (const id of ids) {
    for (const row of q.aboutMsg.all(id)) {
      const d = parse(row.data, {});
      const h = d.kind === 'hyp' && d.hypId ? q.hypRow.get(d.hypId) : null;
      const hd = h ? parse(h.data, {}) : null;
      const about = d.kind === 'msg' ? !d.cancel && PLATE_Q_RE.test(d.question || '')
        : h ? h.kind === 'obs' && (Boolean(hd.typo) || ((hd.diff || []).length > 0 && hd.diff.every((k) => ['plate', 'plateFrom', 'plateTo'].includes(k))))
          : row.fresh === 1 && d.missing?.length === 1 && d.missing[0] === 'plate';
      if (!about) continue;
      q.setState.run('gone', JSON.stringify({ ...d, result: 'corrected' }), row.id);
      if (h) q.hypGone.run(nowIso(), h.id);
      n += 1;
    }
  }
  return n;
}

/** Предупреждения «Обзора», к которым относится догадка (пусто — уже ушли) */
async function warningsOfHyp(hypId, problems) {
  const r = q.hypRow.get(Number(hypId) || 0);
  if (!r) return [];
  const { warningsOf } = await import('./analystOverview.js');
  return warningsOf(r.kind, r.target, parse(r.data, {}), problems);
}

/** Через 10 минут после внесения ответа: ушло ли предупреждение (не ушло — следующая догадка станет вопросом) */
async function verifyApplied(now, problemsNow) {
  const rows = q.toVerify.all(new Date(now - 2 * DAY_MS).toISOString())
    .map((row) => ({ row, d: parse(row.data, {}) }))
    .filter((x) => !x.d.verified && now - Date.parse(x.d.verifyAt) >= VERIFY_MS);
  if (!rows.length) return;
  const problems = await problemsNow();
  for (const { row, d } of rows) {
    const left = await warningsOfHyp(d.hypId, problems);
    d.verified = { at: new Date(now).toISOString(), gone: !left.length, left: left.slice(0, 3).map((p) => clip(p.title || p.code || '', 120)) };
    q.setState.run(row.state, JSON.stringify(d), row.id);
    console.log(`Analyst question ${row.key}: after the answer the warning is ${left.length ? 'still there' : 'gone'}`);
  }
}

/**
 * Ответ бухгалтера в финансовой группе (wabot.js → handleGroupReply): ответом на вопрос Аналитика,
 * на напоминание или на «не понял». true — это был ответ на вопрос
 */
export async function financeReply(body, now = Date.now()) {
  const qid = String(body.quotedId || '');
  const text = String(body.text || '').trim();
  if (!qid || !text || text.includes('[portal ')) return false;
  // Вопрос уже передан админу, а бухгалтер всё-таки ответила — принимаем, как раньше
  for (const row of ['asked', 'queued'].flatMap((s) => q.inState.all(s))) {
    const d = parse(row.data, {});
    if (!d.fin || (row.sent_id !== qid && !(d.pingIds || []).includes(qid))) continue;
    if ((d.seenIds || []).includes(String(body.id))) return false;
    d.seenIds = [...(d.seenIds || []), String(body.id)].slice(-20);
    const reply = { id: String(body.id || ''), ts: body.ts || new Date(now).toISOString(), author: String(body.author || '').replace(/\D/g, ''),
      author_name: body.authorName || null, text, quoted: { id: body.id, participant: body.authorJid || undefined, text: clip(text) } };
    await (d.kind === 'debt' ? debtAnswer : d.kind === 'cost' ? costAnswer : hypAnswer)(row, d, [reply], now);
    if (q.byId.get(row.id)?.state !== 'asked') closeBoss(row.id, reply.author_name);
    return true;
  }
  const quoted = { id: body.id, participant: body.authorJid || undefined, text: clip(text) };
  const answer = async (msg) => post(await finGroupOf(), msg, quoted);
  // «Всё пришло?» по чекам клиентов (автопилот) — раньше остальных: в вопросе своя метка
  return await payFinReply(qid, text, answer, now) || await cashFinReply(qid, text, answer, now) || needReply(qid, text, answer, now);
}

/* ------------------------------------------------------------ Ответ из портала */

/**
 * Владелец или админ уже знает ответ — отвечает прямо в карточке вопроса (вкладка «Аналитик», «Выясняет»):
 * тот же разбор, что у ответа в группе, но от его имени. Вопрос больше не задаётся (или не ждёт ответа в группе)
 */
const PORTAL_ACTIONS = {
  fresh: ['text'],
  overdue: ['returned', 'extended'],
  notissued: ['issued', 'cancelled', 'new_date'],
  wsext: ['yes', 'no'],
  swap: ['yes', 'no'],
  tax: ['date', 'not_yet'],
  regbook: ['none'],
  regbooks: [],
  year: [],
  inventory: [],
  debt: [],
  repair_date: ['until', 'done'],
  repair_late: ['until', 'done'],
  repair_ready: ['until', 'done'],
  noplate: ['plate'],
  msg: ['text']
};
const OPEN = new Set(['queued', 'asked', 'unclear']);
const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function answerInPortal(id, body, staff, now = Date.now()) {
  const row = q.byId.get(Number(id) || 0);
  if (!row) throw new HttpError(404, 'not_found');
  if (!OPEN.has(row.state)) throw new HttpError(409, 'not_open');
  const d = parse(row.data, {});
  const kind = kindOf(row, d);
  const action = String(body?.action || '');
  const by = staff.name || staff.email;
  const at = new Date(now).toISOString();
  const note = (text) => { d.answers = [...(d.answers || []), { at, by, text: clip(text, 300), portal: true }]; };
  const done = (state, text) => {
    note(text);
    d.portalBy = by;
    q.answered.run(state, clip(`${text} — ${by}, портал`, 300), null, at, JSON.stringify(d), row.id);
    return { state, result: d.result || null };
  };
  if (action === 'drop') { d.result = 'dropped'; return done('gone', 'больше не спрашивать'); }
  if (!(PORTAL_ACTIONS[kind] || []).includes(action)) throw new HttpError(400, 'bad_action');
  const date = ISO_RE.test(String(body?.date || '')) ? String(body.date) : null;

  if (kind === 'msg') {
    const text = String(body?.text || '').trim().slice(0, 1000);
    if (!text) throw new HttpError(400, 'text_required');
    if (!q.report.get(row.msg_id)) { q.setState.run('gone', JSON.stringify(d), row.id); return { state: 'gone' }; }
    if (d.cancel) {
      // «Какая бронь отменена?» — ответ из портала: снимаем её от имени ответившего
      const { answerCancel } = await import('./cancelReport.js');
      const r = await answerCancel(row.msg_id, d.cancel, text, by, now);
      if (r.again) throw new HttpError(400, 'cancel_not_clear');
      d.result = r.result;
      return done('answered', text);
    }
    await msgAnswer(row, d, text, now);
    return done('answered', text);
  }

  if (kind === 'fresh') {
    const text = String(body?.text || '').trim().slice(0, 1000);
    if (!text) throw new HttpError(400, 'text_required');
    const report = q.report.get(row.msg_id);
    if (!report) { q.setState.run('gone', JSON.stringify(d), row.id); return { state: 'gone' }; }
    const before = d.missing || missingOf(report.kind, parse(report.data, {}), report.text);
    const { left } = await fillReport(report, before, text, now);
    d.filled = [...new Set([...(d.filled || []), ...before.filter((k) => !left.includes(k))])];
    d.missing = left;
    if (!left.length) { d.result = 'filled'; return done('answered', text); }
    note(text);
    q.setState.run(row.state, JSON.stringify(d), row.id);
    return { state: row.state, missing: left };
  }

  if (kind === 'tax') {
    if (action === 'date') {
      if (!date) throw new HttpError(400, 'date_required');
      if (!d.vehicleId || !getVehicle(d.vehicleId)) throw new HttpError(409, 'no_vehicle');
      setVehicleDocs(d.vehicleId, { taxUntil: date }, staff.email);
      invalidateFleet();
      d.result = 'date';
      return done('answered', `tax until ${date}`);
    }
    d.result = 'not_yet';
    return done('answered', 'not yet');
  }

  // Бронь без госномера: выбрали машину в портале — дописать «#госномер» в отчёт группы
  if (kind === 'noplate') {
    const out = await setBookingPlate(d.msgId || row.msg_id, body?.plate, staff, now);
    return { state: out.missing.length ? row.state : 'answered', missing: out.missing };
  }

  // Техпаспорта нет (у лизинговой компании, в банке) — больше не спрашивать полгода
  if (kind === 'regbook') {
    d.result = 'none';
    return done('answered', 'техпаспорта нет');
  }

  // Просрочка, «выдана?», продление в Автопрокате — как ответ в группе, но от имени отвечающего
  if ((action === 'extended' || action === 'new_date' || action === 'until') && !date) throw new HttpError(400, 'date_required');
  const ans = { action, date: action === 'issued' ? (date && date <= todayIso(new Date(now)) ? date : null) : date };
  // «✖ Отменили»: почему (и вернули ли предоплату) — из поля рядом с кнопкой; пусто — «причина не названа»
  if (action === 'cancelled') ans.text = String(body?.text || '').trim().slice(0, 500);
  const snap = await getPortalSnapshot().catch(() => null);
  const result = await applyOld(row, d, ans, snap, { email: staff.email, name: by });
  if (result !== 'done' && result !== 'followup') throw new HttpError(409, result);
  d.action = action;
  d.date = ans.date;
  d.result = result;
  return done('answered', `${action}${ans.date ? ` ${ans.date}` : ''}${ans.text ? ` — ${ans.text}` : ''}`);
}

/* ------------------------------------------------------------ Обход */

let running = false;

/** Один проход: ответы, просрочка вопросов, новые вопросы (не больше одного нового за проход) */
export async function scanQuestions(now = Date.now()) {
  if (running || !analystOn() || !analystTasks().questions) return { off: true };
  if (!(await groupOf())) return { off: true, noGroup: true };
  running = true;
  try {
    const nowIsoStr = new Date(now).toISOString();
    const old = await oldCandidates(now);
    const snap = old.snap || null;
    // Список предупреждений «Обзора» — один раз за обход и только если нужен (очередь, проверка после ответа)
    let problemsP = null;
    const problemsNow = () => problemsP || (problemsP = import('./dashboard.js').then((m) => m.problemsCached('en', now)).catch(() => []));
    const { docAskOpen } = await import('./analystDocs.js');
    // 1. Ответы на заданные вопросы (финансовая группа отвечает сама — financeReply)
    const pings = [];
    const acc = accountantOn();
    for (const row of q.inState.all('asked')) {
      const d = parse(row.data, {});
      // Вопросы, которые ждали бухгалтера, — в очередь к админу (решение 01.01)
      if (d.fin && !d.boss && !acc) { q.setState.run('queued', JSON.stringify(d), row.id); continue; }
      if (!d.fin) {
        const seen = d.seenTs || row.asked_at;
        const asFresh = row.fresh || d.kind === 'noplate';
        const reportId = asFresh ? row.msg_id || d.msgId : d.reportId;
        // Ответ фото (без подписи) — только на вопрос о налоге: фото нового документа
        const replies = repliesOf(row, d, reportId, seen)
          .filter((r) => (String(r.text || '').trim() || (['tax', 'regbook', 'regbooks'].includes(d.kind) && r.media_count > 0)) && !String(r.text || '').includes('[portal '));
        if (replies.length) {
          d.seenTs = replies[replies.length - 1].ts;
          if (asFresh) await freshAnswer(row.msg_id ? row : { ...row, msg_id: d.msgId }, d, replies, now);
          else await oldAnswer(row, d, replies, snap, now);
          continue;
        }
      }
      // Дело уже решили (в портале, другим ответом) — не напоминать
      if (!row.fresh && GONE_KINDS.has(d.kind) && (snap || !CAR_KINDS.has(d.kind)) && !stillOpen(d, snap, now, docAskOpen)) {
        q.setState.run('gone', JSON.stringify(d), row.id);
        continue;
      }
      // Отчёт уже полный (дополнили в портале, исправили в группе) — не напоминать
      if (row.fresh && d.kind !== 'msg') {
        const r = q.report.get(row.msg_id);
        if (!r || r.status === 'ignored' || !missingOf(r.kind, parse(r.data, {}), r.text).length) {
          q.setState.run('gone', JSON.stringify(d), row.id);
          continue;
        }
      }
      // 2. Нет ответа: напоминание с @, потом «без ответа» — строкой в «Обзоре»
      const due = pingDue(row, d, now);
      if (due === 'expire') {
        if (!['notissued', 'year'].includes(d.kind)) d.noAnswer = true;
        q.setState.run('expired', JSON.stringify(d), row.id);
        console.log(`Analyst question ${row.key}: no answer${d.noAnswer ? ' after a reminder' : ''}`);
      } else if (due === 'ping') pings.push({ row, d });
    }
    await lateAnswers(snap, now).catch((err) => console.error('Analyst: late answers failed:', err.message));
    await verifyApplied(now, problemsNow).catch((err) => console.error('Analyst: check after answer failed:', err.message));
    // 3. Новые дела в очередь. Машину понятно по модели, цвету и датам — ставим её сразу, без вопроса (решение 26.12)
    await pickVehicles(now).catch((err) => console.error('Analyst: vehicle by model failed:', err.message));
    freshCandidates(now);
    for (const c of old.list || []) {
      const was = q.byKey.get(c.key);
      if (was) {
        // «Выдана?», поставленный в очередь раньше: теперь — ответом на отчёт об этой самой брони
        if (c.data.kind === 'notissued' && was.state === 'queued' && !parse(was.data, {}).dealId) q.setText.run(oldText({ id: 0 }, c.data), JSON.stringify({ ...c.data, prio: c.prio }), was.id);
        continue;
      }
      q.add.run(nowIsoStr, c.key, c.deal || `car:${plateKey(c.data.plate)}`, c.msgId || null, c.data.plate, 0, oldText({ id: 0 }, c.data), JSON.stringify({ ...c.data, prio: c.prio }));
    }
    await reviveUnclear(now).catch((err) => console.error('Analyst: questions with unclear text failed:', err.message));
    // Догадки — сами вопросом в группу (решение 22.12)
    for (const c of await hypCandidates(now).catch((err) => { console.error('Analyst: hypothesis questions failed:', err.message); return []; })) {
      if (q.byKey.get(c.key)) continue;
      q.add.run(nowIsoStr, c.key, c.deal, c.data.msg || null, c.data.plate || null, 0, oldText({ id: 0 }, c.data), JSON.stringify(c.data));
    }
    // Очередь: решённое или устаревшее — убрать
    const queued = q.inState.all('queued');
    for (const row of queued) {
      const d = parse(row.data, {});
      if (d.fin && !acc && d.kind === 'hyp' && d.prio !== -1 && !worthAskingRow(d)) { q.setState.run('gone', JSON.stringify({ ...d, small: true }), row.id); continue; }
      // Свежий — только пока отчёту меньше 2 часов; уточнение (после ответа) ждёт до суток
      const stale = d.kind === 'msg' ? (() => {
        const r = q.report.get(row.msg_id);
        // «Номера #7232 нет в парке», а номер уже исправили — спрашивать не о чем
        const plate = /^Plate #(\d+) is not in our fleet/.exec(d.question || '')?.[1];
        return !r || now - Date.parse(r.ts) > MSG_KEEP_MS || Boolean(plate && !(parse(r.data, {}).plates || []).some((p) => String(p.plate) === plate));
      })() : row.fresh ? (() => {
        const r = q.report.get(row.msg_id);
        const late = d.holdTill ? now > Date.parse(d.holdTill) : r && now - Date.parse(r.ts) > (d.next ? DAY_MS : FRESH_MS);
        return !r || late || !missingOf(r.kind, parse(r.data, {}), r.text).length;
      })()
        // Техпаспорта — списком, а не по одной машине; «выдана?» с предоплатой — отдельным вопросом с @
        : d.kind === 'regbook' || (d.kind === 'notissued' && !d.dealId && Boolean(q.byKey.get(`${row.key}:pay`))) || !stillOpen(d, snap, now, docAskOpen);
      if (stale) q.setState.run('gone', JSON.stringify(d), row.id);
    }
    sweepBoss();
    if (isDry()) return { asked: 0, dry: true };
    // 4. Свежий отчёт (сотрудник только что написал, чего-то не хватает) — уточнить сразу, в любое время
    //    и без перерыва: чем раньше, тем лучше (решение владельца 13.12)
    let asked = 0;
    for (const row of q.inState.all('queued')) {
      const d = parse(row.data, {});
      // Поставили в очередь разово, отчёт не свежий (holdTill) — спрашиваем в рабочее время
      if (d.holdTill && !isWorkTime(now)) continue;
      if (row.fresh ? await askFresh(row, d, now) : d.now && !sendingNow.has(row.key) && await askOld(row, d, now)) asked += 1;
    }
    // Бухгалтер ответил, а денег в портале ещё нет: внесли — закрыть, нет — попросить или напомнить (moneyNeeds.js)
    asked += await followMoney(now).catch((err) => { console.error('Analyst: money needs failed:', err.message); return 0; });
    // Наличные, которых бухгалтер не нашла: спросить того, кто их принял
    asked += await followCashHand(now).catch((err) => { console.error('Analyst: cash questions failed:', err.message); return 0; });
    // Перевод, а кому — в отчёте не написано: спросить автора («🏦 Счета»)
    asked += await followTransfers(now).catch((err) => { console.error('Analyst: account questions failed:', err.message); return 0; });
    // 5. Новый вопрос о прошлой сделке отвлекает менеджера: только в рабочее время и не чаще одного сообщения
    //    в 2 часа — напоминания тоже считаются (решение 22.12). Рабочая и финансовая группы — каждая своё
    if (!isWorkTime(now)) return { asked };
    // Налог — не больше 3 вопросов в день
    const dayStart = new Date(Date.parse(`${todayIso(new Date(now))}T00:00:00+07:00`)).toISOString();
    const taxFull = q.taxAsked.get(dayStart).n >= TAX_PER_DAY;
    // По одной машине — один вопрос: ждём ответа или уже спрашивали сегодня (решение 25.12)
    const busy = new Set([...q.platesAsked.all(dayStart).map((r) => r.plate), ...q.inState.all('asked').filter((r) => { const d = parse(r.data, {}); return !d.fin && d.kind !== 'regbook'; }).map((r) => r.plate)].map((p) => plateKey(p || '')).filter(Boolean));
    const canAsk = (x) => {
      if (x.d.fin || x.d.prio === -1) return true;   // бухгалтеру; «спросить в группе» по кнопке во вкладке
      if (x.d.kind === 'notissued' && now < nextDayNoon(x.d.from) + (STALE_ASK_DAYS - 1) * DAY_MS) return false;
      return !busy.has(plateKey(x.row.plate || x.d.plate || '') || '-');
    };
    // Аренда только в Автопрокате (идёт или закончилась не больше 3 дней назад): сразу, без очереди и перерыва —
    // пока помнят, кто брал (решение 25.12). Не больше одного такого вопроса за обход
    const rentNow = q.inState.all('queued').map((row) => ({ row, d: parse(row.data, {}) }))
      .find((x) => x.d.kind === 'hyp' && !x.d.fin && !x.d.now && canAsk(x) && wsRentNow(x.d, now));
    if (rentNow && await askOld(rentNow.row, rentNow.d, now)) asked += 1;
    // Инвентаризация не сошлась — тоже сразу: где машина, помнят сегодня, а не через неделю
    const stock = q.inState.all('queued').map((row) => ({ row, d: parse(row.data, {}) })).find((x) => x.d.kind === 'inventory');
    if (stock && await askOld(stock.row, stock.d, now)) asked += 1;
    // «За какую технику этот расход?» — владелец просил спросить сегодня: первым, без перерыва (решение 29.12)
    const cost = acc && q.inState.all('queued').map((row) => ({ row, d: parse(row.data, {}) })).find((x) => x.d.kind === 'cost');
    if (cost && await askOld(cost.row, cost.d, now)) asked += 1;
    // Деньги — админу: по одному, где больше сумма — раньше (ownerAsk.js)
    if (!acc && bossFree(now)) {
      const first = (d) => (d.prio === -1 || d.kind !== 'hyp' ? 0 : 1);
      const list = q.inState.all('queued').map((row) => ({ row, d: parse(row.data, {}) })).filter((x) => x.d.fin)
        .sort((a, b) => first(a.d) - first(b.d) || (b.d.money || 0) - (a.d.money || 0) || a.row.id - b.row.id);
      // Некритичное ИИ-диспетчер решает сам и сразу ('done'), человеку уходит не больше одного вопроса
      for (const x of list.slice(0, 8)) {
        const res = await askBossRow(x.row, x.d, now);
        if (res === 'sent') asked += 1;
        if (res !== 'done') break;
      }
    }
    let pause = false;
    for (const fin of acc ? [false, true] : [false]) {
      const last = Date.parse(db.getSetting(fin ? FIN_LAST_KEY : LAST_KEY) || '') || 0;
      if (now - last < PAUSE_MS) { pause = true; continue; }
      // Напоминание — раньше нового вопроса: тот вопрос старше
      const ping = pings.filter((x) => Boolean(x.d.fin) === fin).sort((a, b) => String(a.row.asked_at).localeCompare(String(b.row.asked_at)))[0];
      let list = q.inState.all('queued').filter((row) => !row.fresh).map((row) => ({ row, d: parse(row.data, {}) }))
        .filter((x) => Boolean(x.d.fin) === fin && !x.d.now && !(taxFull && x.d.kind === 'tax'));
      // Клиент скоро приедет, а машина занята — такой вопрос важнее напоминания
      const urgent = list.map((x) => ({ ...x, day: _urgentHyp(x.d, now) })).filter((x) => x.day)
        .sort((a, b) => a.day.localeCompare(b.day) || a.row.id - b.row.id)[0];
      if (urgent && await askOld(urgent.row, urgent.d, now)) { asked += 1; continue; }
      // «Клиент заплатил старый долг?» — просьба владельца: раньше напоминаний
      const debt = list.find((x) => x.d.kind === 'debt');
      if (debt && await askOld(debt.row, debt.d, now)) { asked += 1; continue; }
      // Год модели, о которой спросил клиент, — раз в день и раньше напоминаний: клиент ждёт ответа
      const year = list.find((x) => x.d.kind === 'year');
      if (year && await askOld(year.row, year.d, now)) { asked += 1; continue; }
      // Остальное может подождать: не больше WORK_DAY_MAX сообщений в день, в закрытый день — ни одного (решение 01.01)
      if (!fin && workQuiet(now)) { pause = true; continue; }
      // «Выдана?» — один раз и до срока, когда бронь закроется сама: раньше напоминаний, с предоплатой — первой
      const last1 = list.filter((x) => x.d.kind === 'notissued' && canAsk(x)).sort((a, b) => ((b.d.paid || 0) - (a.d.paid || 0)) || (a.row.id - b.row.id))[0];
      if (last1 && await askOld(last1.row, last1.d, now)) { asked += 1; continue; }
      if (ping) {
        if (await sendPing(ping.row, ping.d, now)) asked += 1;
        continue;
      }
      list = list.filter(canAsk);
      if (!list.length) continue;
      // Очередь: сначала то, что убирает предупреждения «Обзора», потом где больше денег, потом самое старое
      // (вопросы не по догадкам — сами из предупреждений)
      const problems = list.some((x) => x.d.kind === 'hyp') ? await problemsNow() : [];
      for (const x of list) x.warn = x.d.kind !== 'hyp' || (await warningsOfHyp(x.d.hypId, problems)).length > 0;
      const next = list.sort((a, b) => (b.warn - a.warn) || ((a.d.prio ?? 0) - (b.d.prio ?? 0))
        || ((b.d.money || 0) - (a.d.money || 0)) || (a.row.id - b.row.id))[0];
      if (await askOld(next.row, next.d, now)) asked += 1;
    }
    return { asked, ...(pause ? { pause: true } : {}) };
  } finally {
    running = false;
  }
}

/* ------------------------------------------------------------ Вопрос по гипотезе */

const thbEn = (n) => (n === null || n === undefined ? '—' : `${Number(n).toLocaleString('en-US')} THB`);
const carEn = (x) => [x?.model, x?.plate ? `#${x.plate}` : ''].filter(Boolean).join(' ');

/**
 * Вопрос в рабочую группу по гипотезе Аналитика — по-английски, без имён и телефонов клиентов
 * (только машина, даты, суммы и номера заявок)
 */
export function hypQuestionText(h) {
  const d = h.data || {};
  if (h.kind === 'status' && d.mode === 'service_done') return `${carEn(d)}: is the repair finished and is it free now? The portal still shows «service».`;
  if (h.kind === 'status' && d.mode === 'booking_dates') {
    // Только даты: какая бронь верная (без «портал / Автопрокат» — сотрудник знает факт, а не систему)
    const spans = [`${dm(d.portalFrom)}–${dm(d.portalTo)}`, `${dm(d.wsFrom)}–${d.wsTo ? dm(d.wsTo) : '…'}`];
    if (d.group && !d.eqP && !d.eqW) spans.push(`${dm(d.group.from)}–${dm(d.group.to)}`);
    const list = [...new Set(spans)].join(' or ');
    return `${carEn(d)}: which booking dates are right — ${list}?${d.touch ? ' Or are these two different bookings?' : ''} Or was the booking cancelled?`;
  }
  if (h.kind === 'status' && d.mode === 'book_overlap' && d.type === 'rent' && d.case === 'ahead') {
    // Аренда другого клиента поверх брони впереди (решение 22.12): куда переносим бронь — свободные машины в вариантах
    if (d.a?.swapFrom) return `${carEn(d)}: a client was moved here from #${d.a.swapFrom} and rides it until ${dm(d.a?.to)}. This vehicle is booked ${dm(d.b?.from)}–${dm(d.b?.to)} for another client. Will the client go back to #${d.a.swapFrom} before ${dm(d.b?.from)}, or where do we move the booking?`;
    return `${carEn(d)} is rented since ${dm(d.a?.from)} until ${dm(d.a?.to)}. It also has a booking ${dm(d.b?.from)}–${dm(d.b?.to)} for another client. Where do we move the booking?`;
  }
  // Повтор отчёта с той же предоплатой на другой машине (аренды поверх нет): перенесли или клиенту нужны обе
  if (h.kind === 'status' && d.mode === 'book_overlap' && d.case === 'moved' && !d.a) {
    return `${carEn(d)}: the same client with the same prepayment is now booked on #${d.elsewhere?.plate || '?'} (${dm(d.elsewhere?.from)}–${dm(d.elsewhere?.to)}). Was the booking ${dm(d.b?.from)}–${dm(d.b?.to)} on this vehicle moved there (cancel it here), or does the client take both vehicles?`;
  }
  if (h.kind === 'status' && d.mode === 'book_overlap' && d.type === 'rent' && d.case === 'noshow') {
    // Аренда — факт (решение 18.12): спрашиваем только про бронь
    return `${carEn(d)}: on ${dm(d.a?.from)} another client took it until ${dm(d.a?.to)}. What about the booking ${dm(d.b?.from)}–${dm(d.b?.to)}: the client did not come (cancel it), or does the client need another vehicle?`;
  }
  if (h.kind === 'status' && d.mode === 'book_overlap' && d.type === 'rent') {
    return `${carEn(d)}: booking ${dm(d.b?.from)}–${dm(d.b?.to)} overlaps the current rental ${dm(d.a?.from)}–${dm(d.a?.to)}. Did the same client take it earlier (booking done), or is it another client who needs a different vehicle?`;
  }
  // Новая бронь попала на чужую (решение 29.12): один прямой вопрос; брони различаем датами, без телефонов
  if (h.kind === 'status' && d.mode === 'book_overlap' && d.case === 'clash') {
    return `${carEn(d)} is booked for two clients on the same days: ${dm(d.b?.from)}–${dm(d.b?.to)} (new) and ${dm(d.a?.from)}–${dm(d.a?.to)} (booked earlier). Which booking gets another vehicle?`;
  }
  if (h.kind === 'status' && d.mode === 'book_overlap' && d.case === 'swap') {
    return `${carEn(d)} has bookings of two clients: ${dm(d.a?.from)}–${dm(d.a?.to)} and ${dm(d.b?.from)}–${dm(d.b?.to)}. Was the booking ${dm(d.b?.from)}–${dm(d.b?.to)} moved to #${d.swap?.plate || '?'}?`;
  }
  if (h.kind === 'status' && d.mode === 'book_overlap' && d.case === 'twin') {
    return `${carEn(d)}: the booking ${dm(d.a?.from)}–${dm(d.a?.to)} is written twice. Is it one booking of the same client, or are these two clients?`;
  }
  if (h.kind === 'status' && d.mode === 'book_overlap') {
    return `${carEn(d)}: two bookings overlap — ${dm(d.a?.from)}–${dm(d.a?.to)} and ${dm(d.b?.from)}–${dm(d.b?.to)}. Is one of them a duplicate (which dates are right), or are these two clients?`;
  }
  // Аренда без даты возврата: до какого числа (дата из Автопроката — без источника, решение 18.12)
  if (h.kind === 'status' && d.mode === 'rent_nodate') return `${carEn(d)}: the rental since ${dm(d.rentFrom)} has no return date. Is it until ${dm(d.wsUntil)}?`;
  if (h.kind === 'status' && d.mode === 'ws_rent') return wsRentQuestion(d);
  if (h.kind === 'status' && d.mode === 'ws_booking') return `${carEn(d)}: is there a booking ${d.from || '?'} – ${d.to || d.seen || '?'}? It is only in Avtoprokat, not in the portal.`;
  // Сотрудник знает факт, а не систему: «сейчас в аренде или свободна?»
  if (h.kind === 'status') return `${carEn(d)}: what is its status now — ${[...new Set([d.portalStatus, d.wsStatus].filter(Boolean).map((x) => statusWords({ status: x })))].join(' or ')}?`;
  if (h.kind === 'link') {
    const c = d.c || {};
    const reqs = (d.requests || []).slice(0, 3).map((r) => `#${r.id} ${r.model || ''} ${dm(r.from)}–${dm(r.to)}`.replace(/\s+/g, ' ').trim()).join('; ');
    return `${c.kind === 'rent' ? 'Rental' : 'Booking'} ${carEn(c)} ${dm(c.from)}–${dm(c.to)}: which client request is it? ${reqs}${reqs ? ' — or none of them?' : ''}`;
  }
  if (h.kind === 'merge') return `Requests ${(d.requests || []).map((r) => `#${r.id}`).join(', ')}: the same client? Merge into #${d.mainId}?`;
  if (h.kind === 'field' && d.mode === 'which') {
    return `The registration book photo${sourceWords(d.from).replace(/^registration book photo/, '')} shows plate ${d.bookPlate || '?'}. Which vehicle is it for?`;
  }
  if (h.kind === 'field') {
    const values = (d.values || []).filter((v) => String(v.value || '').trim()).slice(0, 4);
    if (isDocField(d.field)) {
      const src = values.length === 1 ? sourceWords(values[0].from, values[0].note) : '';
      return `${carEn(d)}: is the ${fieldWords(d.field)} valid until ${values.map((v) => valueWords(d.field, v.value)).join(' or ')}?${src ? ` We have: ${src}.` : ''}`;
    }
    if (values.length === 1) return `${carEn(d)}: is the ${fieldWords(d.field)} ${valueWords(d.field, values[0].value)}?`;
    return `${carEn(d)}: which ${fieldWords(d.field)} is right — ${values.map((v) => valueWords(d.field, v.value)).join(' or ')}?`;
  }
  if (h.kind === 'obs' && d.dateTypo) {
    const t = d.dateTypo;
    const span = (x) => `${x.from ? dm(x.from) : '…'}–${dm(x.to)}`;
    if (t.impossible) {
      const says = `${carEn(d)}: the report says ${span(t.was)}${t.n ? ` (${t.n} days)` : ''}, but the return can't be before the start.`;
      return `${says} ${t.options.length > 1 ? 'Which dates are right?' : `Is it ${span(t.now)}?`}`;
    }
    return `${carEn(d)}: the report of ${dm(todayIso(new Date(d.ts)))} says ${span(t.was)}. Is it ${span(t.now)} (wrong month)?`;
  }
  if (h.kind === 'obs' && d.typo?.other) {
    const what = `${{ pickup_task: 'pick-up task', extension: 'extension', return: 'return' }[d.kind] || 'report'} of ${dm(todayIso(new Date(d.ts)))}`;
    if (d.typo.swap) return `The ${what} says ${carEn({ model: d.typo.wasModel, plate: d.typo.was })}, but this client rented ${carEn({ model: d.model, plate: d.typo.now })}. Which one was it?`;
    return `The ${what} says ${carEn({ model: d.model, plate: d.typo.was })}, but this ${(d.typo.why || []).includes('client') ? 'client has' : 'rental looks like'} #${d.typo.now}. Is it #${d.typo.now}?`;
  }
  if (h.kind === 'obs' && d.typo?.pick) return `The report of ${dm(todayIso(new Date(d.ts)))} has no plate number. Is it ${carEn({ model: d.model, plate: d.typo.now })}?`;
  if (h.kind === 'obs' && d.typo?.model) {
    return `The report of ${dm(todayIso(new Date(d.ts)))} says ${d.record?.model || d.model} #${d.typo.was}, but #${d.typo.was} is another model. Is it #${d.typo.now}?`;
  }
  if (h.kind === 'obs' && d.typo) {
    return `${carEn({ model: d.record?.model || d.model })}: the report of ${dm(todayIso(new Date(d.ts)))} says #${d.typo.was}, but we have no such plate. Is it #${d.typo.now}?`;
  }
  if (h.kind === 'obs') return obsQuestion(d);
  if (h.kind === 'pay') {
    const p = d.pay || {};
    const list = (d.rentals || []).slice(0, 3).map((r) => `${carEn(r)} ${dm(r.fromDay)}–${dm(r.toDay)}`).join('; ');
    return `Payment ${thbEn(p.thb)} on ${dm(p.day)}${p.who ? ` (${clip(p.who, 40)})` : ''}: which rental is it for? ${list}${list ? ' — or not a rental?' : ''}`;
  }
  if (h.kind === 'expense') {
    const e = d.expense || {};
    const list = (d.cars || []).slice(0, 3).map(carEn).join(', ');
    return `Expense ${thbEn(e.thb)}${e.category ? ` (${e.category})` : ''} on ${dm(e.date)}: which car? ${list}${list ? ' — or not a car expense?' : ''}`;
  }
  if (h.kind === 'money') {
    const r = d.rental || {};
    return `${carEn(r)} rental ${dm(r.fromDay)}–${dm(r.toDay)}: contract ${thbEn(d.contract)}, group report ${thbEn(d.group)}, portal ${thbEn(d.received)}, accountant ${thbEn(d.acc)}. Which sum is right?`;
  }
  if (h.kind === 'invpay') return `Paid to an investor: ${thbEn(d.pay?.thb)} on ${dm(d.pay?.day)}${d.pay?.text ? ` («${clip(d.pay.text, 80)}»)` : ''}. Which investor?`;
  if (h.kind === 'cash' && d.mode === 'repair_cost') return `${carEn(d)} was in repair ${dm(d.from)}–${dm(d.to)}, no repair cost found. Were there any costs?`;
  // Карточки «Парка» против Автопроката (решение 22.12: 7920 Forza — «она ещё у нас?»)
  if (h.kind === 'fleet' && d.mode === 'nows') return `${carEn(d)} is not in Avtoprokat. Is it still ours?`;
  if (h.kind === 'fleet' && d.mode === 'nosheet') return `Avtoprokat has ${d.model || 'a vehicle'}${d.plate ? ` #${d.plate}` : ' without a plate'}, but the portal has no such card. Is it ours?`;
  if (h.kind === 'fleet' && d.mode === 'model') return `${carEn(d)}: Avtoprokat calls it «${d.wsModel || '?'}». Which name is right?`;
  return 'Please check this case.';
}

/**
 * «Проверь ещё → спросить в группе»: вопрос в очередь (вне очереди старых дел, но по правилам вопросов:
 * 10:00–19:00, перерыв 2 часа между вопросами о прошлых сделках). Уже спрошено и ждёт ответа — второй не ставим
 */
export async function queueHypQuestion(h, staff = null) {
  if (!analystOn() || !analystTasks().questions) throw new HttpError(409, 'questions_off');
  if (!(await groupOf())) throw new HttpError(409, 'no_group');
  const deal = `hyp:${h.id}`;
  const open = q.hypOpen.get(deal);
  if (open) return { questionId: open.id, state: open.state, already: true, dry: isDry() };
  // Деньги — бухгалтеру в финансовую группу (если она выбрана и бухгалтер есть в «Доступах»)
  const fin = ACC_KINDS.has(h.kind) && (accountantOn() ? Boolean(await finGroupOf()) && Boolean(accountantTag()) : canAskBoss());
  const data = await hypData(h, { fin, prio: -1, by: staff?.name || staff?.email || null });
  const n = q.hypCount.get(deal).n + 1;
  const info = q.add.run(nowIso(), `${deal}:${n}`, deal, data.msg, data.plate, 0, oldText({ id: 0 }, data), JSON.stringify(data));
  const now = Date.now();
  const last = Date.parse(db.getSetting(fin ? FIN_LAST_KEY : LAST_KEY) || '') || 0;
  return { questionId: Number(info.lastInsertRowid) || null, state: 'queued', dry: isDry(), workTime: isWorkTime(now),
    pauseUntil: now - last < PAUSE_MS ? new Date(last + PAUSE_MS).toISOString() : null };
}

/**
 * Разово (#440): ответы «отменили» / «новая дата» на «выдали?» за последние дни остались строкой ⚠ —
 * тогда Аналитик сам бронь не трогал. Сделать сейчас, если бронь ещё открыта (запланирована, ждёт, не выдана).
 * [«#7323 cancel → done»]
 */
export async function reapplyBookingAnswers(now = Date.now(), days = 14) {
  const snap = await getPortalSnapshot().catch(() => null);
  const rows = db.raw.prepare("SELECT * FROM analyst_questions WHERE state = 'answered' AND answered_at >= ? ORDER BY id")
    .all(new Date(now - days * DAY_MS).toISOString());
  const out = [];
  for (const row of rows) {
    const d = parse(row.data, {});
    if (d.kind !== 'notissued' || d.result !== 'followup' || !['cancelled', 'new_date'].includes(d.action)) continue;
    const last = (d.answers || [])[(d.answers || []).length - 1] || {};
    const who = last.portal || d.portalBy ? { email: BY.email, name: d.portalBy || last.by || '' } : null;
    const car = (snap?.cars || []).find((c) => plateKey(c.plate) === plateKey(d.plate)) || null;
    const vehicle = car?.vehicleId ? getVehicle(car.vehicleId) : null;
    const ans = { action: d.action, date: d.date || null, text: who ? String(row.answer || '').replace(/^cancelled\s*(—\s*)?/i, '') : last.text || row.answer || '' };
    const res = await bookingByAnswer(row, d, ans, car, vehicle, who).catch((err) => { console.error(`One-off #440 question ${row.id}:`, err.message); return 'error'; });
    if (res === 'done') {
      d.result = 'done';
      q.setState.run('answered', JSON.stringify(d), row.id);
    }
    out.push(`#${row.plate || '?'} ${d.action} → ${res}`);
  }
  return out;
}

/* ------------------------------------------------------------ ⚠ и вкладка */

/** ⚠ (продажи): непонятный ответ в группе; «отменили» / «новая дата» — внести в карточку */
export function questionProblems(tx, now = Date.now()) {
  if (!analystOn()) return [];
  const out = [];
  for (const row of q.since.all(new Date(now - UNCLEAR_SHOW_MS).toISOString())) {
    const d = parse(row.data, {});
    const target = { tab: 'fleet', q: row.plate || '' };
    const what = d.what || (row.plate ? `#${row.plate}` : '—');
    if (row.state === 'unclear') {
      // Ответ про налог — к документам (как само предупреждение о налоге), остальное — продажам
      const where = d.kind === 'tax' || d.kind === 'regbook' ? { group: 'docs' } : { dept: 'sales', group: 'bookings' };
      out.push({ ...where, code: 'analyst_unclear', level: 'warning', target,
        title: tx.t('analystQ.unclear', { what }), detail: tx.t('analystQ.unclearDetail', { answer: clip(row.answer, 200) }) });
    } else if (row.state === 'answered' && d.result === 'followup') {
      out.push({ dept: 'sales', group: 'bookings', code: 'analyst_followup', level: 'warning', target,
        title: tx.t(d.action === 'cancelled' ? 'analystQ.cancelled' : 'analystQ.newDate', { what, date: dm(d.date) }),
        detail: tx.t('analystQ.followupDetail', { answer: clip(row.answer, 200) }) });
    }
  }
  return out;
}

/** Для вкладки «🔎 Аналитик»: { questions: { on, list } } */
/** Вопрос в группе для вкладки и окна: без пометки [portal #…], в одну строку */
const kindOf = (r, d) => (d.kind === 'msg' ? 'msg' : r.fresh ? 'fresh' : d.kind || null);

function questionRow(r) {
  const d = parse(r.data, {});
  const kind = kindOf(r, d);
  // Свежий вопрос — к отчёту группы: его текст виден в карточке (на что отвечать)
  const rep = (r.fresh || d.kind === 'noplate') && r.msg_id ? q.report.get(r.msg_id) : null;
  return { id: r.id, at: r.asked_at || r.at, plate: r.plate || '', text: String(r.question || '').replace(/\n?\[portal[^\]]*\]\s*$/, '').replace(/\n/g, ' '),
    state: r.state, answer: r.answer || '', tries: d.tries || 0, task: d.task || null,
    kind, what: d.what || null, missing: d.missing || [], until: d.until || null, doneDay: d.doneDay || null, jobId: d.jobId || null,
    ...(d.kind === 'swap' ? { day: d.day, from: null, to: null } : { from: d.from || null, to: d.to || null }),
    wsUntil: d.wsUntil || null, portalUntil: d.portalUntil || null, hypId: d.hypId || null, vehicleId: d.vehicleId || null,
    msgId: r.fresh ? r.msg_id : d.reportId || d.msgId || d.msg || null, result: d.result || null,
    year: d.kind === 'year' ? { model: d.model, clients: d.clients || 0, cars: (d.items || []).length } : null,
    books: d.kind !== 'year' && d.items ? { items: d.items.map((x) => x.what), total: d.total || d.items.length, none: (d.none || []).length, read: d.books || 0 } : null, paid: d.paid || 0,
    opts: d.opts || null, fin: Boolean(d.fin), pings: d.pings || 0, noAnswer: Boolean(d.noAnswer), picked: d.picked || null, verified: d.verified || null,
    free: d.free ? { model: d.free.model, free: (d.free.free || []).slice(0, 8) } : null,
    debt: d.kind === 'debt' ? { thb: d.thb, cur: d.cur || null, day: d.day, answer: d.debt || null } : null,
    cost: d.kind === 'cost' ? { id: d.expense, thb: d.thb, part: d.part, day: d.day, answer: d.cost || null, cars: d.cars || [] } : null,
    answers: (d.answers || []).slice(-6).map((a) => ({ at: a.at, by: a.by || '', text: a.text || '', portal: Boolean(a.portal) })),
    report: rep ? { at: rep.ts, by: rep.author_name || '', text: String(rep.text || '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 700), kind: rep.kind } : null,
    actions: PORTAL_ACTIONS[kind] || [] };
}

export function questionsView() {
  const on = analystOn() && analystTasks().questions;
  const list = q.recent.all(60).filter((r) => r.state !== 'gone').slice(0, 40).map(questionRow);
  return { questions: { on, list } };
}

/** Вопрос, по ответу на который Аналитик что-то внёс (from: «answer:ID») — для окна «почему так решил» */
export function questionOfAnswer(from) {
  const m = /^answer:(\d+)$/.exec(String(from || ''));
  const r = m ? q.byId.get(Number(m[1])) : null;
  return r ? questionRow(r) : null;
}

let timer = null;
export function startAnalystQuestions() {
  if (timer) return;
  // Отмены броней — раньше вопросов и даже когда вопросы выключены (cancelReport.js)
  const run = () => import('./cancelReport.js').then((m) => m.scanCancels()).catch((err) => console.error('Cancel reports failed:', err.message))
    .then(() => scanQuestions()).catch((err) => console.error('Analyst questions failed:', err.message));
  setTimeout(run, 4 * 60 * 1000).unref();
  timer = setInterval(run, 2 * 60 * 1000);
  timer.unref();
}
