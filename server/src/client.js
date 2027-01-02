/**
 * ============================================================================
 * Диалог с клиентом — общий для Telegram и WhatsApp
 * ============================================================================
 * Шаги: язык (EN / RU / TH / ZH, запоминается для чата) → тип техники →
 * даты → свободные модели с ценами → «откуда узнали» (один раз) →
 * как и когда нужна техника (доставка — куда и к какому времени, или сам
 * заберёт в офисе — во сколько; спрашиваем перед заявкой, не в начале) →
 * подтверждение: бот показывает, что именно уйдёт менеджеру (модель, даты,
 * сумма), и только после «Да» — заявка в рабочую группу. Без подтверждения
 * клиента заявки нет. Телефон не спрашиваем: в WhatsApp он известен, в
 * Telegram менеджер пишет по нику или из портала.
 *
 * Один клиент — одна открытая заявка (requestMerge.js): вопрос к менеджеру
 * при открытой заявке — комментарием в неё; бронь после вопроса — тот же
 * номер; новая бронь при открытой — клиент выбирает «заменить» или «ещё одна».
 *
 * Канал передаётся объектом chat:
 *   { channel, key (ключ сессии), id (куда отвечать), name, phone, ui }
 * где ui умеет: b(), esc(), send(), choices(), ack(), photo(),
 * closeChoices(), restartHint(lang).
 * ============================================================================
 */

import { kbText } from './kb.js';
import { dealStart, dealChoice, dealReply } from './apDeal.js';
import { clientCashReply } from './apClientCash.js';
import * as db from './db.js';
import { accidentReply, accidentOf } from './accidentTalk.js';
import { asksDiscount, discountStart, discountReply, discountPending, discountNote, agreedPrice } from './apDiscount.js';
import { VEHICLE_TYPES, formatShortDate, formatThb, rentalDays } from './format.js';
import { parseDateRange, todayIso } from './dates.js';
import { findAvailableModels, sheetsEnabled, wantedModelOffer, modelInText, modelFreeRanges, modelNames } from './fleet.js';
import { comboPlan, comboOf, comboPlates } from './combo.js';
import { publishRequest } from './staff.js';
import { rememberChatRef, chatRefOf, chatSourceKnown, heardOptions, resolveHeard, rememberHeard, heardKeyOfText, setRequestHeard } from './marketing.js';
import { LANGUAGES, LANGUAGE_PROMPT, LANGUAGE_LIST_BUTTON, normalizeLanguage, t } from './i18n.js';
import { noteBotChat } from './gameLive.js';
import { aiTurn, aiWanted, validDates, aiLeads, aiLeadTurn, aiReady, companyNumbers } from './botAi.js';
import { clientBookings, aiAccess } from './aiClientData.js';
import { modelPhoto, moreModelPhotos, modelInfo } from './botCards.js';
import { offHoursSince } from './util.js';
import { dayName, dayOffNow, dayOffSince, dayOffVars, isDayOff, saysDayOff } from './daysOff.js';
import { placeBooking, questionToOpen, mediaToOpen, openRequestOf, sameBooking, bookingLine, siteMessengerNote, siteDeliveryTime, botNote, attachCombo } from './requestMerge.js';
import { handoffGate, handoffAnswer, priorityOf, senderOfReason, logHandoff, logUnknown, linkUnknown, noteWithQuestions, unknownFor, questionsLine, pendingOf, setPending, clearPending, asksHuman, handedOver, passedQuestions, HANDOFF_REASONS } from './botHandoff.js';
import { draftCodeIn, draftByCode, claimDraft } from './siteDrafts.js';
import { g, requestsLang } from './groupTexts.js';
import { checkChange, changeNote } from './rentChange.js';
import { withoutSentences } from './daySpeak.js';
import { markStage } from './dialogs.js';
import { markRequestSender, isTestStart, isTestStop, isBareNumber, startClientTest, stopClientTest, TEST_HOURS } from './staffSender.js';
import { followupChoice, followupText } from './requestFollowup.js';
import { holdBurst, freeBurst } from './burst.js';
import { DEPOSIT_RULE } from './depositRule.js';
import { ZONE_RULE, ZONE_ASK, farDelivery } from './deliveryZone.js';
import { talking, humanTalk, draftFlaws, fixNote, withoutNumbers, withoutGreeting, withoutQuestion, latinWords, recentMessages, alike, REPEAT_MS, scriptOf } from './botOutgoing.js';
import { namedModels, pickedModel, chooseModel as decideModel } from './botPick.js';
import { cleanWhen, hasTime, joinWhen, whenForClient } from './botWhen.js';
import { stumbleIn, noteStumble, noteCalled } from './botStumbles.js';
import { saysArrived } from './botArrived.js';
import { agreesTo, numberOf } from './answerWords.js';

// В списке WhatsApp максимум 10 строк: 9 моделей + «Помогите выбрать»
const MAX_MODEL_OPTIONS = 9;
const RESTART_WORDS = ['/start', 'start', 'старт', 'меню', 'menu', 'начать', 'เมนู', '菜单'];
// /language — в меню Telegram; /lang — старое короткое имя команды, набранное руками, тоже работает
const LANGUAGE_WORDS = ['/language', '/lang', 'lang', 'language', 'язык', 'ภาษา', '语言'];
// «Назад» словом или «0» (в WhatsApp компании так подписан этот вариант)
const BACK_WORDS = ['0', 'назад', 'back', '/back', 'ย้อนกลับ', '返回'];
const DATE_EXAMPLE = '5.11 - 12.11';

const LANGUAGE_OPTIONS = Object.entries(LANGUAGES).map(([code, l]) => ({ id: `lang:${code}`, title: l.title }));

/**
 * Модель, выбранная на сайте: сайт пишет «Интересует Honda Click 160 с … по …». Помним её сутки
 * для этого чата — после дат бот скажет, свободна ли она (целиком, частично или занята).
 */
const WANTED_MS = 24 * 3600000;
const wanted = new Map();
const wantedOf = (key) => { const w = wanted.get(key); return w && Date.now() - w.at < WANTED_MS ? w : null; };
// Сообщение с сайта: «Интересует …» на любом из языков сайта (web/site/i18n.js, wa.model)
const SITE_WANT = /интересует|interested in|สนใจ|感兴趣/i;
async function rememberWanted(chat, text) {
  if (String(text || '').length < 8) return;
  const found = await modelInText(text).catch(() => null);
  if (found) wanted.set(chat.key, { ...found, site: SITE_WANT.test(text), at: Date.now() });
}
const dm = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;

/* ------------------------------------------------ Комбо: нужная модель на часть срока + замена (combo.js) */

/** Куски комбо для клиента: «• 01.03–07.03 — Honda ADV 350 (7 дн.) — 4 900 ฿» */
function comboLines(lang, ui, c) {
  return c.segments.map((s) => `• ${dm(s.from)}–${dm(s.to)} — ${ui.b(s.model)} (${t(lang, 'combo_days', { days: s.days })})${s.total ? ` — ${formatThb(s.total)}` : ''}`).join('\n');
}

/** Предложение комбо: сколько дней свободна нужная модель, куски, итог, залог, «привезём и заберём сами» */
function comboText(lang, ui, c) {
  return [
    t(lang, c.sameModel ? 'combo_same' : 'combo_offer', { model: ui.b(c.model), n: c.wantedDays, days: c.days }),
    comboLines(lang, ui, c),
    c.total ? t(lang, 'combo_total', { total: formatThb(c.total), days: c.days }) : t(lang, 'combo_price_later'),
    c.deposit ? t(lang, 'combo_deposit', { deposit: formatThb(c.deposit) }) : '',
    t(lang, 'combo_swap_note')
  ].filter(Boolean).join('\n');
}

// Граница слова после русских и тайских слов: \b в JS видит только латиницу
const COMBO_YES = /^(комбо|combo|согласен|согласна|fine|คอมโบ|组合)(?=$|[\s,.!)])/iu;
const COMBO_OTHER = /друг(ая|ую|ой|ие) модел|другую машин|another (model|vehicle|bike|car)|other model|รุ่นอื่น|换.*车型/iu;
const COMBO_DATES = /друг(ие|ое) (даты|дни|число)|other dates|different dates|another date|วันอื่น|换日期/iu;
/** Ответ словами на комбо: 'yes', 'other', 'dates' или null (вопрос, что-то другое) */
function comboAnswer(text) {
  const n = numberOf(text);
  if (n) return ['yes', 'other', 'dates'][n - 1] || null;
  if (agreesTo(text)) return 'yes';
  const v = String(text || '').trim().toLowerCase().replace(/[!.,]+$/u, '');
  if (!v || /[?？]/u.test(v)) return null;
  if (COMBO_OTHER.test(v)) return 'other';
  if (COMBO_DATES.test(v)) return 'dates';
  if (COMBO_YES.test(v) && v.split(/\s+/).length <= 5) return 'yes';
  return null;
}

/** Предложить комбо с вариантами: 1 — подходит, 2 — другая модель на все дни, 3 — другие даты */
async function offerCombo(chat, lang, state, combo) {
  db.saveSession(chat.key, { ...state, step: 'combo', combo, at: new Date().toISOString() });
  markStage(chat.key, 'options');
  await chat.ui.choices(`${comboText(lang, chat.ui, combo)}\n\n${t(lang, 'combo_choose')}`, withBack(lang, [
    { id: 'combo:yes', title: t(lang, 'combo_yes') },
    { id: 'combo:other', title: t(lang, 'combo_other') },
    { id: 'combo:dates', title: t(lang, 'combo_dates') }
  ]));
}

const comboSign = (c) => c.segments.map((s) => `${s.model}|${s.from}|${s.to}`).join(';');
/**
 * Комбо показали раньше, а технику с тех пор могли забронировать или снять с продажи. true — оно ещё собирается;
 * false — клиенту уже предложили новое (или модели на все дни)
 */
async function comboHolds(chat, lang, session) {
  const old = comboOf(session.combo);
  if (!old || !validDates(session.dateFrom, session.dateTo)) return true;
  let now;
  try { now = await comboPlan(old.model, session.dateFrom, session.dateTo, { vehicleType: session.vehicleType }); }
  catch (err) { console.error('Combo not checked again:', err.message); return true; }
  if (now && comboSign(now) === comboSign(old) && (!old.total || !now.total || old.total === now.total)) return true;
  await chat.ui.send(t(lang, 'combo_changed'));
  if (now) await offerCombo(chat, lang, session, old.total ? now : { ...now, total: null, deposit: null, segments: now.segments.map((x) => ({ ...x, total: null, perDay: null })) });
  else await offerModels(chat, lang, { vehicleType: session.vehicleType, dateFrom: session.dateFrom, dateTo: session.dateTo, noCombo: true });
  return false;
}

/** Ответ на комбо: подходит — к заявке (как и когда, подтверждение); другая модель — свободные на все дни; другие даты */
async function chooseCombo(chat, lang, value, { button = false } = {}) {
  const session = db.getSession(chat.key);
  const combo = comboOf(session?.combo);
  if (button) await chat.ui.ack();
  // Между предложением и ответом клиент успел спросить другое (шаг «ai») — его «1» всё ещё про это комбо
  if (!['combo', 'ai'].includes(session?.step) || !combo) {
    if (button) await chat.ui.closeChoices();
    return startFlow(chat);
  }
  if (value === 'yes') {
    if (button) await chat.ui.closeChoices(t(lang, 'you_chose', { what: t(lang, 'combo_yes') }));
    if (!await comboHolds(chat, lang, session)) return undefined;
    markStage(chat.key, 'model');
    return afterModel(chat, lang, { ...session, step: 'ai', model: combo.model, estimateThb: combo.total || null, freeUnits: comboPlates(combo), combo });
  }
  if (button) await chat.ui.closeChoices(t(lang, 'you_chose', { what: t(lang, value === 'dates' ? 'combo_dates' : 'combo_other') }));
  if (value === 'dates') {
    db.saveSession(chat.key, { step: 'dates', vehicleType: session.vehicleType, at: new Date().toISOString() });
    return askText(chat, lang, t(lang, 'ask_dates', { example: chat.ui.b(DATE_EXAMPLE) }));
  }
  // Другая модель на все дни — список свободных, комбо второй раз не предлагаем
  return offerModels(chat, lang, { vehicleType: session.vehicleType, dateFrom: session.dateFrom, dateTo: session.dateTo, noCombo: true });
}

/**
 * Комбо для ИИ: модель, о которой говорит клиент (выбранная, с сайта, названная), не свободна на весь срок,
 * а план комбо есть. Роль «🤖 ИИ-бот» без «Прайса» — без сумм (как список свободных)
 */
async function comboFor(chat, state, prefer, found) {
  if (!found?.free || !state.vehicleType || !validDates(state.dateFrom, state.dateTo) || !aiAccess().calendar) return null;
  for (const m of [...new Set(prefer.filter(Boolean).map(String))]) {
    // Свободна — не комбо
    if (found.free.some((o) => same(o.model, m))) return null;
    const plan = await comboPlan(m, state.dateFrom, state.dateTo, { vehicleType: state.vehicleType })
      .catch((err) => { console.error('Combo for the AI failed:', err.message); return null; });
    if (!plan) continue;
    if (aiAccess().price) return plan;
    return { ...plan, total: null, deposit: null, segments: plan.segments.map((x) => ({ ...x, total: null, perDay: null })) };
  }
  return null;
}

function typeOptions(lang, chat) {
  const list = Object.keys(VEHICLE_TYPES).map((type) => ({ id: `type:${type}`, title: t(lang, `type_${type}`) }));
  // WhatsApp компании: постоянным клиентам (продлить, вопрос) — сразу к менеджеру
  if (chat?.managerOption) list.push({ id: 'manager:1', title: t(lang, 'talk_manager') });
  return list;
}

function firstWord(text) {
  return String(text || '').trim().toLowerCase().split(/\s|@/)[0];
}

/** Кто клиент — для поиска его открытой заявки (requestMerge.js) */
const whoOfChat = (chat) => ({ channel: chat.channel, chatId: chat.id, phone: chat.phone || null, username: chat.username || null });

/** «меню», «start»… — клиент просит начать заново */
export function isRestartText(text) {
  return RESTART_WORDS.includes(firstWord(text));
}

/**
 * Короткая команда — цифра варианта, «старт», «назад», «язык»: бот отвечает на неё сразу,
 * не дожидаясь, допишет ли клиент ещё (см. burst.js), и не склеивает с другими сообщениями
 */
export function isCommandText(text) {
  const v = String(text || '').trim();
  return numberOf(v) !== null || isRestartText(v) || isBackText(v) || LANGUAGE_WORDS.includes(firstWord(v));
}

function isBackText(text) {
  return BACK_WORDS.includes(String(text || '').toLowerCase().replace(/[^\p{L}\p{N}/]+/gu, ' ').trim());
}

/** Вариант «◀️ Назад» — есть на каждом шаге, кроме выбора языка */
const backOption = (lang) => ({ id: 'back:1', title: t(lang, 'back'), back: true });
const withBack = (lang, options) => [...options, backOption(lang)];
// Первое меню: вместо «Назад» — «Язык» (шаг назад отсюда и есть выбор языка)
const withLanguage = (lang, options) => [...options, { ...backOption(lang), title: t(lang, 'change_language') }];

/** Вопрос, на который клиент отвечает текстом (даты, название отеля…), — с «Назад» */
function askText(chat, lang, text) {
  return chat.ui.choices(text, [backOption(lang)]);
}

function askDates(chat, lang, session) {
  db.saveSession(chat.key, { step: 'dates', vehicleType: session.vehicleType });
  return askText(chat, lang, t(lang, 'ask_dates', { example: chat.ui.b(DATE_EXAMPLE) }));
}

function chatLanguage(chat) {
  return db.getChatLanguage(chat.key);
}

// Язык можно и написать словом, а не нажать кнопку
const LANGUAGE_NAMES = {
  en: ['en', 'english', 'eng', 'английский', 'อังกฤษ', '英语', '英文'],
  ru: ['ru', 'russian', 'русский', 'рус', 'รัสเซีย', '俄语', '俄文'],
  th: ['th', 'thai', 'тайский', 'ไทย', 'ภาษาไทย', '泰语', '泰文'],
  zh: ['zh', 'cn', 'chinese', 'китайский', 'จีน', 'ภาษาจีน', '中文', '汉语', '中国']
};

function languageFromText(text) {
  const value = String(text || '').trim().toLowerCase();
  return Object.keys(LANGUAGE_NAMES).find((code) => LANGUAGE_NAMES[code].includes(value)) || null;
}

/**
 * Выбор языка. keep — сменить язык посреди разговора (команда /language): шаг разговора запомнен
 * (back) и после выбора вернётся — бот не начинает заново и не забывает открытую заявку.
 */
async function askLanguage(chat, { keep = false } = {}) {
  const prev = keep ? db.getSession(chat.key) : null;
  const back = prev?.step === 'lang' ? prev.back : prev?.step ? prev : null;
  db.saveSession(chat.key, back ? { step: 'lang', back } : { step: 'lang' });
  await chat.ui.choices(LANGUAGE_PROMPT, LANGUAGE_OPTIONS, { listButton: LANGUAGE_LIST_BUTTON, sectionTitle: 'Languages' });
}

/* ------------------------------------------------ Ночью (19:00–10:00 по Бангкоку)
 * Бот консультирует круглые сутки. Только когда клиента передают менеджеру или отправлена
 * заявка, ночью вместо «скоро свяжемся» — «работаем с 10 до 19, свяжемся в рабочее время».
 * День, когда офис не работает (daysOff.js), — так же, но словами «сегодня офис не работает». */

/** Начало нерабочего отрезка: закрытый день — с полуночи, ночь — с 19:00; рабочее время — null */
const offSince = (now) => { const day = dayOffNow(now); return day ? dayOffSince(day) : offHoursSince(now); };
/** Ночной текст, а в закрытый день вместо часов работы — «Сегодня, 31 декабря, наш офис не работает» */
function offText(lang, key, vars, now) {
  const text = t(lang, key, vars);
  const day = dayOffNow(now);
  return day ? text.replace(t(lang, 'hours_part'), t(lang, 'day_off_part', dayOffVars(day, lang))) : text;
}
const told = (chatKey, now) => db.setSetting(`offhours:${chatKey}`, new Date(now).toISOString());
/** Про часы работы этой ночью клиенту уже говорили */
function toldTonight(chatKey, now) {
  const since = offSince(now);
  const last = Date.parse(db.getSetting(`offhours:${chatKey}`) || '');
  return since !== null && Number.isFinite(last) && last >= since;
}

/** Текст «свяжемся»: ночью — его вариант с часами работы (key_night) */
export function tWork(chatKey, lang, key, vars = {}, now = Date.now()) {
  if (offSince(now) === null) return t(lang, key, vars);
  told(chatKey, now);
  return offText(lang, `${key}_night`, vars, now);
}

/**
 * Строка «работаем с 10 до 19, свяжемся в рабочее время» к ответу о передаче менеджеру
 * (ответ ИИ или «передал менеджеру»): днём и если в ответе часы уже есть — пусто.
 * once — не чаще раза за ночь (клиент пишет в открытую заявку несколько сообщений подряд).
 */
export function hoursNote(chatKey, lang, said = '', { once = false, now = Date.now() } = {}) {
  if (offSince(now) === null || humanTalk(chatKey, now)) return '';
  if (dayOffNow(now) ? saysDayOff(said) : /10[:.]00/.test(said)) { told(chatKey, now); return ''; }
  // Закрытый день: об этом клиенту уже сказали сегодня — к каждому ответу не добавляем
  if ((once || dayOffNow(now)) && toldTonight(chatKey, now)) return '';
  told(chatKey, now);
  return offText(lang, 'hours_line', {}, now);
}

/** Офис сегодня закрыт: первому сообщению клиента за день — строка об этом, дальше обычный ответ */
async function dayOffNotice(chat, lang, now = Date.now()) {
  const day = dayOffNow(now);
  if (!day || toldTonight(chat.key, now) || humanTalk(chat.key, now)) return;
  told(chat.key, now);
  await chat.ui.send(t(lang, 'day_off_hello', dayOffVars(day, lang)));
}
export const withHours = (chatKey, lang, reply, opts) => { const h = hoursNote(chatKey, lang, reply, opts); return h ? `${reply}\n\n${h}` : reply; };

/** Последнее сообщение бота — это же и только что (клиент нажал «старт» два раза) */
function justSaid(chat, text) {
  const last = recentMessages(chat.key, 10).find((m) => m.who !== 'client');
  return Boolean(last && last.who === 'bot' && Date.now() - Date.parse(last.at) < REPEAT_MS && alike(last.text, text) >= 0.95);
}

/** Начало диалога: язык спрашиваем один раз, дальше он запомнен для этого чата. hello — поздороваться в любом случае */
async function startFlow(chat, { hello: greet = false } = {}) {
  const lang = chatLanguage(chat);
  if (!lang) return askLanguage(chat);
  // ИИ ведёт разговор: приветствие без меню — дальше клиент пишет словами. Посреди разговора бот не здоровается заново
  if (leadOn(chat)) {
    db.saveSession(chat.key, { step: 'ai', at: new Date().toISOString() });
    if (!greet && (justSaid(chat, t(lang, 'lead_hello')) || justSaid(chat, t(lang, 'lead_ask')))) return undefined;
    await dayOffNotice(chat, lang);
    return chat.ui.send(t(lang, greet || !talking(chat.key) ? 'lead_hello' : 'lead_ask'));
  }
  db.saveSession(chat.key, { step: 'type' });
  await dayOffNotice(chat, lang);
  // Пришёл с сайта с моделью — напомним её; нет — подскажем сайт, где фото и свободные даты
  const w = wantedOf(chat.key);
  const [hello, ...rest] = t(lang, 'greeting').split('\n\n');
  const hint = w ? t(lang, 'from_site', { model: chat.ui.b(w.model) }) : t(lang, 'site_hint');
  await chat.ui.choices([hello, hint, ...rest].join('\n\n'), withLanguage(lang, typeOptions(lang, chat)));
}

/** Шаг назад: тип → язык, даты → тип, модели → даты, «откуда узнали» → модели или даты… */
async function goBack(chat, lang, session) {
  switch (session?.step) {
    case 'type': return askLanguage(chat);
    case 'dates': return startFlow(chat);
    case 'model':
    case 'combo': return askDates(chat, lang, session);
    case 'heard': return session.modelShown ? offerModels(chat, lang, session) : askDates(chat, lang, session);
    case 'heard_agent':
    case 'heard_other': return session.afterRequest ? showHeardLast(chat, lang, session.afterRequest) : askHeard(chat, lang, session);
    case 'when':
      // С вопроса «во сколько» — к выбору «доставка / заберу в офисе»; с него — к выбору модели (ИИ — «что поменять»)
      if (session.handover) return askWhen(chat, lang, { ...session, handover: null }, session.confirmPhone, session.confirmName);
      return editRequest(chat, lang, session);
    case 'phone': return askConfirm(chat, lang, session, session.confirmPhone, session.confirmName);
    case 'contact':
      if (session.heardAsked) return askHeard(chat, lang, session);
      return session.modelShown ? offerModels(chat, lang, session) : askDates(chat, lang, session);
    default: return startFlow(chat);
  }
}

function priceText(lang, option) {
  if (option.price?.total) {
    return t(lang, 'price_total', { perDay: formatThb(option.price.perDay), total: formatThb(option.price.total) });
  }
  if (option.price?.fromPerDay) return t(lang, 'price_from', { perDay: formatThb(option.price.fromPerDay) });
  return t(lang, 'price_unknown');
}

/** После выбора модели: в WhatsApp телефон уже есть — сразу заявка, в Telegram спрашиваем номер */
/** «Откуда вы о нас узнали?» — один раз, если клиент пришёл не по ссылке с кодом */
async function askHeard(chat, lang, session) {
  db.saveSession(chat.key, { ...session, step: 'heard' });
  const options = heardOptions().map((o) => ({ id: `heard:${o.key}`, title: typeof o.label === 'string' ? o.label : t(lang, o.label.text) }));
  await chat.ui.choices(t(lang, 'ask_heard'), withBack(lang, options), { listButton: t(lang, 'heard_list_button'), sectionTitle: t(lang, 'heard_list_button') });
}

/** Ответ записан — дальше телефон или сразу заявка; спрашивали после заявки — в заявку и «Спасибо» */
async function afterHeard(chat, lang, session, answer) {
  rememberHeard(chat.key, answer);
  if (session.afterRequest) return heardSaved(chat, lang, session.afterRequest, answer);
  return afterModel(chat, lang, { ...session, heardCode: answer.code, heardText: answer.code ? null : answer.text, heardAsked: true });
}

/**
 * «Откуда вы о нас узнали?» — последним вопросом, когда заявка уже ушла менеджерам (решение владельца 18.12:
 * посреди оформления вопрос сбивал клиента). Один раз на чат; источник уже известен (ссылка с кодом, агент,
 * ответ раньше) — не спрашиваем. Ответ — кнопкой, цифрой в WhatsApp или словами; не ответил — не переспрашиваем.
 */
export async function askHeardAfter(chat, lang, request) {
  if (!request?.id || request.source_ref || request.heard_from || chatSourceKnown(chat.key)) return;
  if (request.sender === 'staff') return;
  await showHeardLast(chat, lang, request.id);
}

/**
 * То же — когда менеджеру ушёл вопрос, а не бронь: таких обращений больше всего, и раньше у них источник
 * не спрашивали вовсе. Один раз на чат; не спрашиваем в срочном деле, у агентов, сотрудников и тех, кто
 * уже арендует. Разговор с ИИ не теряется: после ответа бот продолжает с того же места (keep)
 */
export async function askHeardAfterQuestion(chat, lang, request, { priority = null } = {}) {
  if (!request?.id || request.source_ref || request.heard_from || request.sender || chatSourceKnown(chat.key)) return false;
  if ((priority || request.priority) === 'urgent' || db.getSetting(`heard_asked:${chat.key}`)) return false;
  const bookings = await clientBookings(chat).catch(() => []);
  if (bookings?.length) return false;
  await showHeardLast(chat, lang, request.id, { text: 'ask_heard_wait', keep: db.getSession(chat.key) || null });
  return true;
}

/** Вопрос «откуда узнали» закрыт: разговор с ИИ, который шёл до него, продолжается */
function endHeard(chat) {
  const keep = db.getSession(chat.key)?.keep || null;
  if (keep) db.saveSession(chat.key, { ...keep, at: new Date().toISOString() });
  else db.clearSession(chat.key);
  return keep;
}

/**
 * WhatsApp: сообщение, пока открыт вопрос «откуда узнали». Ответ — записали (true); другое — вопрос снят,
 * сообщение идёт обычным путём: с открытой заявкой его видит ведущий (wabot.js)
 */
export async function heardStep(chat, text) {
  const session = db.getSession(chat.key);
  if (session?.step !== 'heardAfter') return false;
  if (await heardAfterAnswer(chat, session, text)) return true;
  endHeard(chat);
  return false;
}

/** Меню «откуда узнали» после заявки (без «Назад»: заявка уже ушла) */
async function showHeardLast(chat, lang, requestId, { text = 'ask_heard_last', keep = null } = {}) {
  db.saveSession(chat.key, { step: 'heardAfter', afterRequest: requestId, at: new Date().toISOString(), ...(keep ? { keep } : {}) });
  db.setSetting(`heard_asked:${chat.key}`, new Date().toISOString());
  const options = heardOptions().map((o) => ({ id: `heard:${o.key}`, title: typeof o.label === 'string' ? o.label : t(lang, o.label.text) }));
  await chat.ui.choices(t(lang, text), options, { listButton: t(lang, 'heard_list_button'), sectionTitle: t(lang, 'heard_list_button') });
}

async function heardSaved(chat, lang, requestId, answer) {
  endHeard(chat);
  try { setRequestHeard(requestId, answer); } catch (err) { console.error(`Heard answer for request ${requestId} not saved:`, err.message); }
  console.log(`Client bot: ${chat.key} heard about us — ${answer.code || answer.text} (request #${requestId})`);
  await chat.ui.send(t(lang, 'heard_thanks'));
}

/**
 * Ответ словами на «откуда узнали» после заявки. Похоже на ответ («из инстаграма», «друзья») — в заявку;
 * иначе (вопрос, «когда ответит менеджер», «спасибо») — false: вопрос снят, сообщение разбираем как обычно
 */
async function heardAfterAnswer(chat, session, text) {
  const key = heardKeyOfText(text);
  if (!key || !session.afterRequest) return false;
  const lang = normalizeLanguage(chatLanguage(chat));
  const answer = resolveHeard(key, text);
  rememberHeard(chat.key, answer);
  await heardSaved(chat, lang, session.afterRequest, answer);
  return true;
}

async function chooseHeard(chat, lang, key) {
  const session = db.getSession(chat.key);
  // Меню после заявки: клиент уже ответил или вопрос снят — просто «Спасибо», без нового разговора
  if (!session || !['heard', 'heardAfter'].includes(session.step)) {
    await chat.ui.ack();
    return session || !chatSourceKnown(chat.key) ? startFlow(chat) : chat.ui.send(t(lang, 'heard_thanks'));
  }
  const option = heardOptions().find((o) => o.key === key);
  if (!option) return chat.ui.ack();
  await chat.ui.ack();
  await chat.ui.closeChoices(t(lang, 'you_chose', { what: typeof option.label === 'string' ? option.label : t(lang, option.label.text) }));
  // Отель или агент — уточняем название; «Другое» — просим написать словами
  if (key === 'agent' || key === 'other') {
    db.saveSession(chat.key, { ...session, step: key === 'agent' ? 'heard_agent' : 'heard_other' });
    return askText(chat, lang, t(lang, key === 'agent' ? 'ask_heard_agent' : 'ask_heard_other'));
  }
  return afterHeard(chat, lang, session, resolveHeard(key));
}

/** Модель выбрана — сразу заявка на подтверждение («откуда узнали» — после заявки, askHeardAfter) */
function afterModel(chat, lang, session) {
  return askConfirm(chat, lang, session);
}

/**
 * После дат показываем свободные модели. Если таблица не подключена или
 * недоступна — заявку подберёт менеджер.
 */
async function offerModels(chat, lang, session) {
  const { ui } = chat;
  if (session.vehicleType && validDates(session.dateFrom, session.dateTo)) markStage(chat.key, 'dates');
  let options = [];
  let allFree = [];
  if (sheetsEnabled) {
    try {
      // Весь список: нужную клиенту модель ищем среди всех свободных, а показываем первые MAX_MODEL_OPTIONS.
      // Раньше список резали до проверки — дорогая свободная модель (Deepal S07, #105) выходила «занятой»
      allFree = await findAvailableModels(session.vehicleType, session.dateFrom, session.dateTo);
      options = allFree.slice(0, MAX_MODEL_OPTIONS);
    } catch (err) {
      console.error('Fleet lookup failed:', err.message);
      return afterModel(chat, lang, session);
    }
  } else {
    return afterModel(chat, lang, session);
  }

  const period = `${formatShortDate(session.dateFrom)} – ${formatShortDate(session.dateTo)}`;

  // Модель с сайта: свободна вся — первой; на 50% срока и больше — она на эти дни и замена
  // на остальные (менеджер устроит); меньше — похожие свободные первыми
  const w = wantedOf(chat.key);
  let note = '';
  let partial = null;
  if (w && (!w.type || w.type === session.vehicleType)) {
    try {
      const offer = await wantedModelOffer(w.model, session.dateFrom, session.dateTo, session.vehicleType);
      const name = offer.name || w.model;
      const isWanted = (o) => o.model.toLowerCase() === name.toLowerCase();
      const mine = allFree.find(isWanted);
      if (offer.fully && mine) {
        options = [mine, ...allFree.filter((o) => !isWanted(o))].slice(0, MAX_MODEL_OPTIONS);
        note = t(lang, w.site ? 'wanted_full' : 'wanted_free', { model: ui.b(name) });
      } else if (!offer.unknown && !offer.fully) {
        // Модели нет в парке (unknown) или по данным она свободна, но в списке её нет, — «занята» не пишем
        const rank = new Map(offer.similar.map((o, i) => [o.model, i]));
        options = options.filter((o) => !isWanted(o)).sort((a, b) => (rank.get(a.model) ?? 99) - (rank.get(b.model) ?? 99)).slice(0, MAX_MODEL_OPTIONS - 1);
        {
          // Свободна хотя бы треть срока — комбо: она на свободные дни, на остальные замена (решение владельца 22.12)
          const combo = session.noCombo ? null : await comboPlan(name, session.dateFrom, session.dateTo, { vehicleType: session.vehicleType })
            .catch((err) => { console.error('Combo failed:', err.message); return null; });
          if (combo) {
            note = comboText(lang, ui, combo);
            partial = { model: combo.model, total: combo.total, combo, title: t(lang, 'combo_choice', { model: name }), description: combo.total ? formatThb(combo.total) : t(lang, 'combo_price_later') };
          } else note = t(lang, 'wanted_busy', { model: ui.b(name) });
        }
      }
    } catch (err) {
      console.error('Wanted model check failed:', err.message);
    }
  }

  if (options.length === 0 && !partial) {
    await ui.send(`${note ? `${note}\n\n` : ''}${t(lang, 'none_available', { period })}`);
    return afterModel(chat, lang, session);
  }

  const offered = [...(partial ? [{ model: partial.model, total: partial.total || null, plates: [], combo: partial.combo || null }] : []), ...options.map((o) => ({ model: o.model, total: o.price?.total || null, plates: o.freePlates }))];
  db.saveSession(chat.key, {
    ...session,
    step: 'model',
    // Модели показывали — «Назад» с вопроса «откуда узнали» вернёт к ним
    modelShown: true,
    options: offered
  });

  const lines = options.map((o) => `• ${ui.b(o.model)} — ${priceText(lang, o)}`);
  const shift = partial ? 1 : 0;
  const choices = [
    ...(partial ? [{ id: 'model:0', title: partial.title, description: partial.description }] : []),
    ...options.map((o, i) => ({ id: `model:${i + shift}`, title: o.model, description: priceText(lang, o) }))
  ];
  choices.push({ id: 'model:any', title: t(lang, 'help_choose') });

  markStage(chat.key, 'options');
  // Варианты текстом (WhatsApp компании) уже содержат модель и цену — не повторяем их
  await ui.choices(
    `${note ? `${note}\n\n` : ''}${t(lang, 'available', { period, days: rentalDays(session.dateFrom, session.dateTo) })}\n\n` +
      `${ui.textChoices ? '' : `${lines.join('\n')}\n\n`}${t(lang, 'choose_model')}`,
    withBack(lang, choices),
    { listButton: t(lang, 'model_list_button') }
  );
}

function extractPhone(text) {
  const value = String(text || '').trim();
  const digits = value.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15 ? value : null;
}

/* ------------------------------------------------ Подтверждение заявки клиентом */

const CONFIRM_NO = /^(нет|не так|не то|не тот|не та|неверно|изменить|поменять|другую|другой|no|nope|change|wrong|ไม่|ไม่ใช่|不|不对|不是|修改)\b/u;
// \b не видит кириллицу и тайский: «нет» и «не так» без продолжения — тоже «изменить»
const CONFIRM_NO_ONLY = new Set(['нет', 'не так', 'не то', 'неверно', 'изменить', 'поменять', 'ไม่', 'ไม่ใช่', '不', '不对', '不是', '修改']);

/** Ответ словами на «Всё верно?»: 'yes', 'no' или null (что-то другое — вопрос, другая модель) */
function confirmAnswer(text) {
  // 1 — «Да, отправить», 2 — «Изменить»: как в вариантах под карточкой
  const n = numberOf(text);
  if (n) return ['yes', 'no'][n - 1] || null;
  const v = String(text || '').toLowerCase().replace(/[!?.,;:()«»"']+/gu, ' ').trim();
  if (!v) return null;
  if (CONFIRM_NO.test(v) || CONFIRM_NO_ONLY.has(v)) return 'no';
  return agreesTo(text) ? 'yes' : null;
}

/** Как и когда клиент получает технику — на его языке (заметка для группы — на английском, botWhen.js) */
const whenLine = (lang, ui, s) => (s.handoverTime ? t(lang, s.handover === 'delivery' ? 'when_line_delivery' : s.handover === 'pickup' ? 'when_line_pickup' : 'when_line',
  { time: ui.esc(whenForClient({ said: s.handoverClient, own: s.handoverOwn, note: s.handoverTime }, lang, latinWords(s.handoverOwn || ''))) }) : '');

/** «🚗 Автомобиль MG ZS / 📅 23.01 – 06.02 (15 дн.) / 💰 ≈ 12 750 ฿» — что уйдёт менеджеру, строками */
function bookingCard(lang, ui, s) {
  const type = VEHICLE_TYPES[s.vehicleType] ? t(lang, `type_${s.vehicleType}`) : '';
  const days = validDates(s.dateFrom, s.dateTo) ? rentalDays(s.dateFrom, s.dateTo) : null;
  return [
    s.model ? `${type} ${ui.b(s.model)}`.trim() : `${type}${type ? ' — ' : ''}${t(lang, 'confirm_any_model')}`,
    days ? `📅 ${t(lang, 'confirm_period', { period: `${formatShortDate(s.dateFrom)} – ${formatShortDate(s.dateTo)}`, days })}` : '',
    comboOf(s.combo) ? `${t(lang, 'combo_card')}\n${comboLines(lang, ui, comboOf(s.combo))}` : '',
    s.estimateThb ? `💰 ≈ ${formatThb(s.estimateThb)}` : '',
    whenLine(lang, ui, s),
    // Выдача в день, когда офис не работает, — не обещаем
    isDayOff(s.dateFrom) ? t(lang, 'day_off_start', { date: dayName(s.dateFrom, lang) }) : ''
  ].filter(Boolean);
}
// Карточку клиент видел давно — показываем целиком ещё раз
const CARD_MS = 3600000;

/** Открытая заявка клиента одной строкой: «🚗 Автомобиль Ford EcoSport, 23.01 – 06.02» */
const openLine = (lang, ui, r) => [
  `${VEHICLE_TYPES[r.vehicle_type] ? t(lang, `type_${r.vehicle_type}`) : ''}${r.model ? ` ${ui.esc(r.model)}` : ''}`.trim(),
  r.date_from && r.date_to ? `${formatShortDate(r.date_from)} – ${formatShortDate(r.date_to)}` : ''
].filter(Boolean).join(', ');

/**
 * Перед заявкой — подтверждение: что именно уйдёт менеджеру. Заявка — только после «Да».
 * У клиента уже есть открытая бронь с другими данными — «заменить в #N» или «нужна ещё одна»;
 * точно такая же — напоминаем её номер, новой не будет.
 * Карточка — один раз: клиент спросил что-то и ответ дан (reply) — дальше только «Всё верно?»; поменялось —
 * только изменённые строки (за декабрь — 39 одинаковых карточек подряд).
 */
async function askConfirm(chat, lang, session, phone = chat.phone || null, name = chat.name, { reply = '' } = {}) {
  const { ui } = chat;
  // Просил скидку, когда модель ещё не выбрал, — теперь она известна
  if (await discountPending(chat, lang, session)) {
    db.saveSession(chat.key, { ...session, step: 'ai', at: new Date().toISOString() });
    return undefined;
  }
  // Согласованная руководством цена — одна на весь разговор и в заявке
  const agreed = agreedPrice(chat.key, session);
  if (agreed && session.estimateThb !== agreed.thb) session = { ...session, estimateThb: agreed.thb };
  const open = await openRequestOf(whoOfChat(chat)).catch((err) => { console.error(`Open request of ${chat.key} not checked:`, err.message); return null; });
  if (open && sameBooking(open, session)) {
    db.clearSession(chat.key);
    return ui.send(t(lang, 'request_exists', { id: open.id, what: openLine(lang, ui, open) }));
  }
  // Место за пределами Пхукета: туда не возим (deliveryZone.js). Говорим сразу и спрашиваем место на Пхукете
  if (session.handover !== 'pickup' && farDelivery(session.handoverTime || '')) {
    const { handoverTime, handoverOwn, handoverClient, ...rest } = session;
    db.saveSession(chat.key, { ...rest, handover: null, step: 'when', confirmPhone: phone, confirmName: name, openId: null, whenAsked: undefined, lead: session.lead || leadOn(chat) || undefined, at: new Date().toISOString() });
    return askText(chat, lang, `${ZONE_RULE[lang] || ZONE_RULE.en}\n\n${ZONE_ASK[lang] || ZONE_ASK.en}`);
  }
  // Перед заявкой — как и когда нужна техника (один раз за оформление; клиент уже сказал — не спрашиваем).
  // Место назвал, а время нет — спросим время, тоже один раз
  if (!session.handoverTime || (!session.whenAsked && !hasTime(`${session.handoverTime} ${session.handoverClient || ''} ${session.handoverOwn || ''}`))) {
    if (reply) await ui.send(reply);
    return askWhen(chat, lang, session, phone, name);
  }
  const other = open && open.kind !== 'question' ? open : null;
  const lines = bookingCard(lang, ui, session);
  const before = Array.isArray(session.card?.lines) && Date.now() - Date.parse(session.card.at || 0) < CARD_MS && (session.card.openId || null) === (other?.id || null) ? session.card.lines : null;
  const fresh = before ? lines.filter((l) => !before.includes(l)) : lines;
  // Поменялось всё (другой язык, другая техника на другие даты) — карточка целиком
  const whole = !before || (lines.length > 1 && fresh.length === lines.length);
  db.saveSession(chat.key, { ...session, step: 'confirm', confirmPhone: phone, confirmName: name, openId: other?.id || null, card: { lines, openId: other?.id || null, at: new Date().toISOString() }, at: new Date().toISOString() });
  const ask = t(lang, other ? 'confirm_ask_open' : 'confirm_ask');
  const text = [
    reply,
    ...(whole ? [t(lang, 'confirm_title'), lines.join('\n'), other ? t(lang, 'confirm_has_open', { id: other.id, what: openLine(lang, ui, other) }) : '']
      : fresh.length ? [`${t(lang, 'confirm_changed')}\n${fresh.join('\n')}`] : []),
    ask
  ].filter(Boolean).join('\n\n');
  const options = other
    ? [{ id: 'confirm:replace', title: t(lang, 'confirm_replace', { id: other.id }) }, { id: 'confirm:another', title: t(lang, 'confirm_another') }, { id: 'confirm:edit', title: t(lang, 'confirm_edit') }]
    : [{ id: 'confirm:yes', title: t(lang, 'confirm_yes') }, { id: 'confirm:edit', title: t(lang, 'confirm_edit') }];
  // «🙋 Позвать менеджера» — одной кнопкой: менеджер получит выбор клиента вопросом (или комментарием в открытую заявку)
  options.push({ id: 'confirm:manager', title: t(lang, 'confirm_manager') });
  return ui.choices(text, options);
}

/* ------------------------------------------------ Доставка или самовывоз и примерное время */

const HANDOVER = ['delivery', 'pickup'];
const DELIVERY_WORDS = /достав|привез|привоз|подвез|подвоз|в отель|deliver|bring|drop|ส่ง|送/iu;
const PICKUP_WORDS = /офис|заберу|забер[её]м|сам[аи]?\b|приеду|приедем|приду|придём|придем|office|pick|come|รับเอง|ไปรับ|ออฟฟิศ|自取|门店|到店|自己/iu;

/** Из слов клиента: доставка или самовывоз (непонятно или оба — null: менеджер прочитает сам) */
function handoverKind(text) {
  const d = DELIVERY_WORDS.test(text);
  const p = PICKUP_WORDS.test(text);
  return d === p ? null : d ? 'delivery' : 'pickup';
}

/**
 * Перед подтверждением заявки: как и когда клиенту нужна техника — доставка (куда и к какому времени)
 * или сам заберёт в офисе (во сколько). Ответ уходит менеджеру в заявке. Кнопка «доставка / заберу» —
 * затем «во сколько»; можно сразу написать словами. Разговор вёл ИИ — ответ разбирает он (aiLead).
 */
async function askWhen(chat, lang, session, phone = chat.phone || null, name = chat.name) {
  db.saveSession(chat.key, {
    ...session, step: 'when', confirmPhone: phone, confirmName: name, openId: null,
    // Про время спросим отдельно один раз: в первом ответе часто только место
    whenAsked: Boolean(session.whenAsked || session.handoverTime) || undefined,
    lead: session.lead || leadOn(chat) || undefined, at: new Date().toISOString()
  });
  // Куда привезти, клиент уже сказал — осталось время
  if (session.handoverTime) return askText(chat, lang, t(lang, 'when_ask_time'));
  if (HANDOVER.includes(session.handover)) return askText(chat, lang, t(lang, session.handover === 'delivery' ? 'when_ask_delivery' : 'when_ask_pickup'));
  const day = validDates(session.dateFrom, session.dateTo) ? t(lang, 'when_day', { date: formatShortDate(session.dateFrom) }) : '';
  return chat.ui.choices(t(lang, 'when_ask', { day }), withBack(lang, [
    { id: 'when:delivery', title: t(lang, 'when_delivery') },
    { id: 'when:pickup', title: t(lang, 'when_pickup') }
  ]));
}

/** Клиент ответил, как и когда — дальше карточка заявки на подтверждение */
function gotWhen(chat, lang, session, said, kind = null) {
  // Место назвал раньше, теперь время — вместе; слова клиента — и ему, и менеджеру
  const own = [String(said).trim(), session.handoverTime && !hasTime(session.handoverTime) ? session.handoverTime : ''].filter(Boolean).join(', ').slice(0, 300);
  const next = { ...session, handover: HANDOVER.includes(kind) ? kind : HANDOVER.includes(session.handover) ? session.handover : handoverKind(own), handoverTime: own, handoverOwn: own, handoverClient: null };
  return askConfirm(chat, lang, next, session.confirmPhone, session.confirmName);
}

/** Кнопка «🚚 Доставка» / «🏢 Заберу в офисе» — спрашиваем время (и место для доставки) */
async function chooseWhen(chat, lang, value) {
  const session = db.getSession(chat.key);
  await chat.ui.ack();
  if (session?.step !== 'when' || !HANDOVER.includes(value)) {
    // Кнопка со старого сообщения: заявка уже у менеджера — напомним номер
    await chat.ui.closeChoices();
    const open = await openRequestOf(whoOfChat(chat)).catch(() => null);
    if (open && open.kind !== 'question') return chat.ui.send(t(lang, 'request_exists', { id: open.id, what: openLine(lang, chat.ui, open) }));
    return undefined;
  }
  await chat.ui.closeChoices(t(lang, 'you_chose', { what: t(lang, value === 'delivery' ? 'when_delivery' : 'when_pickup') }));
  return askWhen(chat, lang, { ...session, handover: value }, session.confirmPhone, session.confirmName);
}

/** «✏️ Изменить»: ИИ — клиент пишет, что поменять; обычный бот — снова список моделей */
async function editRequest(chat, lang, session) {
  const keep = { ...session, model: null, estimateThb: null, freeUnits: null, combo: null, openId: null, confirmPhone: undefined, confirmName: undefined, at: new Date().toISOString() };
  if (leadOn(chat)) {
    db.saveSession(chat.key, { ...keep, step: 'ai' });
    return chat.ui.send(t(lang, 'confirm_edit_ask'));
  }
  if (keep.vehicleType && validDates(keep.dateFrom, keep.dateTo)) return offerModels(chat, lang, { ...keep, step: 'model' });
  return startFlow(chat);
}

/**
 * Ответ на «Всё верно?» — кнопкой (button) или словами. Шаг сразу помечаем «отправляется»:
 * двойное нажатие не создаст две заявки.
 */
async function confirmChoice(chat, lang, value, { button = false } = {}) {
  const session = db.getSession(chat.key);
  // Уже ждём номер (кнопка «Да» со старого сообщения) — та же просьба
  if (session?.step === 'phone') {
    if (button) { await chat.ui.ack(); await chat.ui.closeChoices(); }
    return askPhone(chat, lang, session, true);
  }
  if (session?.step !== 'confirm') {
    if (button) { await chat.ui.ack(); await chat.ui.closeChoices(); }
    // Кнопка со старого сообщения: заявка уже у менеджера — напомним номер; иначе — сначала
    const open = await openRequestOf(whoOfChat(chat)).catch(() => null);
    if (open && open.kind !== 'question') return chat.ui.send(t(lang, 'request_exists', { id: open.id, what: openLine(lang, chat.ui, open) }));
    // «Изменить» и «Позвать менеджера» понятны и без карточки
    if (value === 'edit' && leadOn(chat)) return editRequest(chat, lang, leadState(session));
    if (value === 'manager') {
      logHandoff(chat.key, 'client_asked', 'now');
      return handOver(chat, lang, '', '', leadOn(chat) ? leadState(session) : null, { priority: 'question' });
    }
    return startFlow(chat);
  }
  db.saveSession(chat.key, { ...session, step: 'sending' });
  if (button) { await chat.ui.ack(); await chat.ui.closeChoices(); }
  if (value === 'edit') return editRequest(chat, lang, session);
  if (value === 'manager') {
    const line = bookingLine({ model: session.model, vehicle_type: session.vehicleType, date_from: session.dateFrom, date_to: session.dateTo, estimate_thb: session.estimateThb });
    logHandoff(chat.key, 'client_asked', 'now');
    return handOver(chat, lang, '', g('merge.confirmManager', { line }), { ...session, step: 'ai', openId: null }, { priority: 'booking' });
  }
  const mode = session.openId && value === 'replace' ? 'replace' : session.openId && value === 'another' ? 'another' : 'auto';
  const phone = session.confirmPhone ?? chat.phone ?? null;
  // Telegram без ника и без номера — сначала просим номер (можно пропустить)
  if (needsPhone(chat, phone)) return askPhone(chat, lang, { ...session, sendMode: mode, phoneAsks: 0 });
  return finishRequest(chat, lang, session, phone, session.confirmName || chat.name, mode);
}

/* ------------------------------------------------ Номер в Telegram, если нет ника */

/**
 * Клиент Telegram без ника (@…) и без номера: менеджеру не написать ему со своего телефона.
 * После «Да, отправить» — одна просьба: кнопка Telegram «📱 Отправить мой номер» (номер в одно
 * нажатие) или «Пропустить» — тогда менеджер отвечает через переписку с ботом.
 */
const needsPhone = (chat, phone) => chat.channel === 'telegram' && !chat.username && !phone && typeof chat.ui.askContact === 'function';

function askPhone(chat, lang, session, again = false) {
  db.saveSession(chat.key, { ...session, step: 'phone', phoneAsks: (session.phoneAsks || 0) + 1, at: new Date().toISOString() });
  return chat.ui.askContact(t(lang, again ? 'ask_phone_again' : 'ask_phone_nonick'), { share: t(lang, 'phone_button'), skip: t(lang, 'phone_skip') });
}

const PHONE_SKIP = /^(пропустить|пропуск|не надо|не хочу|нет|skip|no|no thanks|ข้าม|ไม่|ไม่ต้อง|跳过|不用|不要)$/iu;

/** Ответ на просьбу о номере: кнопка «Отправить мой номер», номер словами или «Пропустить» — и заявка уходит */
function gotPhone(chat, lang, session, text, contact) {
  const phone = contact?.phone || extractPhone(text);
  const said = String(text || '').trim().replace(/[.!]+$/u, '').toLowerCase();
  const skip = PHONE_SKIP.test(said) || said === t(lang, 'phone_skip').toLowerCase();
  // Что-то другое (вопрос, фото) — ещё раз ту же просьбу; со второго раза заявка уходит и без номера
  if (!phone && !skip && (session.phoneAsks || 0) < 2) return askPhone(chat, lang, session, true);
  db.saveSession(chat.key, { ...session, step: 'sending' });
  return finishRequest(chat, lang, session, phone || null, session.confirmName || chat.name, session.sendMode || 'auto');
}

/**
 * Клиент подтвердил — заявка менеджерам. Открытая заявка клиента не дублируется:
 * вопрос становится заявкой, бронь заменяется или добавляется вторая (requestMerge.js).
 */
async function finishRequest(chat, lang, session, phone, name = chat.name, mode = 'auto') {
  let placed;
  try {
    placed = await placeBooking(whoOfChat(chat), {
      channel: chat.channel,
      clientChatId: chat.id,
      clientName: name,
      clientPhone: phone,
      clientUsername: chat.username || null,
      vehicleType: session.vehicleType,
      dateFrom: session.dateFrom,
      dateTo: session.dateTo,
      model: session.model,
      estimateThb: session.estimateThb,
      freeUnits: session.freeUnits,
      lang,
      sourceRef: chatRefOf(chat.key) || session.heardCode || null,
      heardFrom: session.heardText || null,
      handover: session.handover || null,
      handoverTime: session.handoverTime || null,
      // Чего бот не знал — менеджеру в заявке; срочность: 🔥 готов бронировать
      comment: questionsLine(unknownFor(chat.key)),
      priority: 'booking'
    }, { mode });
  } catch (err) {
    // Не записали — подтверждение остаётся, клиент может нажать ещё раз
    db.saveSession(chat.key, session);
    throw err;
  }
  const { request, how, post } = placed;
  db.raiseRequestPriority(request.id, 'booking');
  // Комбо (нужная модель + замена): куски по датам — в заявку и карточку группы (post ниже)
  if (!attachCombo(request, session.combo)) {
    db.setRequestCombo(request.id, null);
    request.combo = null;
  }
  if (how !== 'new' && how !== 'another') {
    const line = questionsLine(unknownFor(chat.key));
    if (line) botNote(request.id, line);
  }
  const deal = discountNote(chat.key, session);
  if (deal && how !== 'same') botNote(request.id, deal);
  linkUnknown(chat.key, request.id);
  markStage(chat.key, 'request');
  db.clearSession(chat.key);

  // Автопилот: оплата и бронь — ботом, менеджерам заявку не шлём (apDeal.js). Ошибка — обычный путь
  let auto = false;
  try { auto = await dealStart(chat, lang, request, session); } catch (err) { console.error(`Autopilot: request #${request.id} goes to managers:`, err.message); }
  if (auto) { await chat.afterRequest?.(db.getRequest(request.id) || request); return; }

  const { ui } = chat;
  const typeLabel = t(lang, `type_${request.vehicle_type}`);
  const what = request.model ? `${typeLabel} ${ui.esc(request.model)}` : typeLabel;
  const period = `${formatShortDate(request.date_from)} – ${formatShortDate(request.date_to)}`;
  if (how === 'same') {
    await ui.send(t(lang, 'request_exists', { id: request.id, what: openLine(lang, ui, request) }), { removeKeyboard: true });
  } else {
    await ui.send(
      `✅ ${ui.b(t(lang, how === 'replaced' ? 'request_updated_title' : 'request_title', { id: request.id }))}\n` +
        `${t(lang, 'request_summary', { what, period, days: rentalDays(request.date_from, request.date_to) })}\n\n` +
        tWork(chat.key, lang, 'request_next', { restart: ui.restartHint(lang) }),
      { removeKeyboard: true }
    );
  }

  await chat.afterRequest?.(request);
  await post();
  if (how !== 'same') await askHeardAfter(chat, lang, request);
}

/* ------------------------------------------------ Бронь с сайта через WhatsApp или Telegram */

// Сайт сохраняет черновик одновременно с открытием мессенджера: если код пришёл раньше — подождать
export const SITE_DRAFT_WAIT = { ms: 3000 };
// Ответ на «к какому времени привезти»: время, часть дня или «как можно скорее»
const TIME_HINT = /\d|утр|дн[её]м|вечер|обед|полдень|ночь|скорее|сразу|morning|noon|afternoon|evening|night|asap|soon|เช้า|บ่าย|เย็น|เที่ยง|ค่ำ|上午|下午|晚上|中午|早上/iu;

/**
 * Клиент прислал код брони с сайта. Заявка создаётся сразу обычным путём (карточка в группе, «Беру»,
 * переписка в портале); имя и номер — из мессенджера. Доставка — бот спрашивает, к какому времени привезти.
 * Тот же код из того же чата — напоминаем номер заявки. false — кода нет или он старый / из другого чата:
 * сообщение разбираем как обычно (в WhatsApp бронь написана словами — бот поймёт и так).
 */
async function bookFromSite(chat, code) {
  let draft = draftByCode(code);
  if (!draft && SITE_DRAFT_WAIT.ms) {
    await new Promise((resolve) => { setTimeout(resolve, SITE_DRAFT_WAIT.ms); });
    draft = draftByCode(code);
  }
  if (!draft || !draft.fresh) return false;
  const d = draft.data || {};
  // Вопрос из формы «Связаться с нами» → Telegram: отвечаем на него как на первое сообщение клиента
  if (d.kind === 'question') {
    if (draft.claimedAt || !d.message) return false;
    if (!chatLanguage(chat) && LANGUAGES[d.lang]) db.setChatLanguage(chat.key, d.lang);
    if (d.sourceRef) { try { rememberChatRef(chat.key, `[ref:${d.sourceRef}]`); } catch { /* метка не обязательна */ } }
    claimDraft(code, { chatKey: chat.key, channel: chat.channel, requestId: null });
    console.log(`Client bot: ${chat.key} sent site question ${code}`);
    await handleClientText(chat, d.message);
    return true;
  }
  if (!d.type || !d.model || !validDates(d.from, d.to)) return false;
  if (!chatLanguage(chat) && LANGUAGES[d.lang]) db.setChatLanguage(chat.key, d.lang);
  const lang = normalizeLanguage(chatLanguage(chat) || d.lang);
  const { ui } = chat;
  if (draft.claimedAt) {
    if (draft.chatKey !== chat.key) return false;
    const r = draft.requestId ? db.getRequest(draft.requestId) : null;
    if (!r) return false;
    await ui.send(t(lang, 'request_exists', { id: r.id, what: openLine(lang, ui, r) }));
    return true;
  }
  // Метка источника с сайта — и для заявки, и для чата (следующие брони этого клиента)
  if (d.sourceRef) { try { rememberChatRef(chat.key, `[ref:${d.sourceRef}]`); } catch { /* метка не обязательна */ } }
  let placed = await placeBooking(whoOfChat(chat), {
    channel: chat.channel,
    clientChatId: chat.id,
    clientName: chat.name,
    clientPhone: chat.phone || null,
    clientUsername: chat.username || null,
    vehicleType: d.type,
    dateFrom: d.from,
    dateTo: d.to,
    model: d.model,
    estimateThb: d.estimateThb || null,
    freeUnits: d.freeUnits || null,
    lang,
    sourceRef: d.sourceRef || chatRefOf(chat.key) || null,
    siteHost: d.host || null,
    stay: d.stay || null,
    comment: d.message || null,
    handover: d.handover || null,
    handoverTime: d.handoverTime || null,
    // Бронь с сайта: модель и даты выбраны — 🔥 готов бронировать
    priority: 'booking'
  });
  db.raiseRequestPriority(placed.request.id, 'booking');
  // Клиент выбрал на сайте комбо: куски по датам — в заявку и карточку группы
  const combo = attachCombo(placed.request, d.combo) ? comboOf(d.combo) : null;
  const request = siteMessengerNote(placed, { via: chat.channel, stay: d.stay, comment: d.message, host: d.host });
  placed = { ...placed, request };
  claimDraft(code, { chatKey: chat.key, channel: chat.channel, requestId: request.id });
  markStage(chat.key, 'request');
  db.clearSession(chat.key);
  console.log(`Client bot: ${chat.key} sent site booking ${code} → request #${request.id} (${placed.how})`);

  if (placed.how === 'same') {
    await ui.send(t(lang, 'request_exists', { id: request.id, what: openLine(lang, ui, request) }), { removeKeyboard: true });
  } else {
    const typeLabel = t(lang, `type_${request.vehicle_type}`);
    const what = request.model ? `${typeLabel} ${ui.esc(request.model)}` : typeLabel;
    const lines = [
      `✅ ${ui.b(t(lang, placed.how === 'replaced' ? 'request_updated_title' : 'request_title', { id: request.id }))}`,
      t(lang, 'request_summary', { what, period: `${formatShortDate(request.date_from)} – ${formatShortDate(request.date_to)}`, days: rentalDays(request.date_from, request.date_to) }),
      combo ? `${t(lang, 'combo_card')}\n${comboLines(lang, ui, combo)}` : '',
      request.estimate_thb ? t(lang, 'site_price', { price: formatThb(request.estimate_thb) }) : '',
      d.stay ? t(lang, 'site_place', { place: ui.esc(d.stay) }) : ''
    ].filter(Boolean);
    if (d.handover === 'delivery') {
      // Доставка: к какому времени привезти — ответ уйдёт в заявку (siteWhenAnswer)
      db.saveSession(chat.key, { step: 'siteWhen', requestId: request.id, at: new Date().toISOString() });
      await ui.send(`${lines.join('\n')}\n\n${t(lang, 'site_when', { date: formatShortDate(request.date_from) })}`, { removeKeyboard: true });
    } else {
      await ui.send(`${lines.join('\n')}\n\n${tWork(chat.key, lang, 'request_next', { restart: ui.restartHint(lang) })}`, { removeKeyboard: true });
    }
  }
  await chat.afterRequest?.(request);
  await placed.post();
  return true;
}

/** Ответ на «к какому времени привезти» по брони с сайта: время — в заявку и в группу; true — принято */
async function siteWhenAnswer(chat, session, text) {
  db.clearSession(chat.key);
  const said = String(text || '').trim();
  if (!said || said.length > 150 || !TIME_HINT.test(said) || !session.requestId) return false;
  const request = await siteDeliveryTime(session.requestId, said);
  if (!request) return false;
  const lang = normalizeLanguage(chatLanguage(chat));
  await chat.ui.send(`${t(lang, 'site_when_saved', { time: chat.ui.esc(said) })}\n\n${tWork(chat.key, lang, 'request_next', { restart: chat.ui.restartHint(lang) })}`);
  return true;
}

/* ------------------------------------------------ Исправление выбора словами */

/** Модели, которые бот показал клиенту */
const shownOf = (session) => [...new Set([...(session?.shown || []), ...(session?.lastShown || []), ...(session?.options || []).map((o) => o?.model)].filter(Boolean))];

/** Клиент назвал одну из показанных моделей («нет, я выбрала mgzs», «форза 300») — какую; иначе null (botPick.js) */
function shownModelIn(text, session) {
  const hits = namedModels(text, shownOf(session));
  return hits.length === 1 ? hits[0] : null;
}

/** Показанные модели, которые названы в тексте (ответ бота) */
const shownModelsIn = (text, session) => namedModels(text, shownOf(session));

/** Клиент выбрал другую из показанных моделей (не вопрос про неё). ИИ не ведёт разговор — достаточно названия */
const otherPicked = (chat, text, session) => {
  const model = pickedModel(text, shownOf(session)) || (leadOn(chat) || /[?？]/u.test(text) ? null : shownModelIn(text, session));
  return model && !same(model, session.model) ? model : null;
};

/* --------------------------- Выбор модели: «Хочу этот» без кнопок (WhatsApp) */

const PICK_KEYCAPS = ['1️⃣', '2️⃣', '3️⃣'];
const KEYCAP_RE = /[0-9]\uFE0F?\u20E3|🔟/gu;
// Слова, из которых состоит просто выбор: «хочу этот», «беру», «давайте его», «this one», «I'll take it»
const PICK_FILLER = new Set([
  'хочу', 'хотим', 'хотела', 'хотел', 'хотелось', 'бы', 'давай', 'давайте', 'вот', 'этот', 'эту', 'эта', 'это', 'этого', 'его', 'её', 'ее',
  'него', 'неё', 'нее', 'тот', 'ту', 'та', 'беру', 'берём', 'берем', 'возьму', 'возьмём', 'возьмем', 'мне', 'нам', 'пожалуйста', 'плиз',
  'ок', 'окей', 'да', 'ага', 'угу', 'отлично', 'супер', 'класс', 'хорошо', 'норм', 'нормально', 'подходит', 'нравится', 'понравился',
  'понравилась', 'понравилось', 'выбираю', 'выбрала', 'выбрал', 'выбрали', 'бронирую', 'бронируем', 'забронируйте', 'забронировать',
  'оформляем', 'оформите', 'оформить', 'тогда', 'ладно', 'можно', 'и', 'же', 'я', 'мы', 'вариант', 'машину', 'машинку', 'машина',
  'байк', 'скутер', 'мотоцикл', 'авто',
  'i', 'we', 'want', 'wanna', 'would', 'like', 'love', 'take', 'll', 'will', 'this', 'that', 'it', 'one', 'the', 'please', 'pls', 'ok',
  'okay', 'yes', 'yeah', 'yep', 'sure', 'book', 'go', 'with', 'great', 'perfect', 'good', 'nice', 'cool', 'fine', 'choose', 'chose',
  'pick', 'then', 'let', 's', 'me', 'us', 'd', 'option', 'car', 'bike', 'scooter', 'motorbike'
]);
// Тайский и китайский пишутся без пробелов: «เอาคันนี้ค่ะ», «就要这辆吧» — слово целиком из этих кусочков
const PICK_PIECES = /เอา|คัน|อัน|นี้|ค่ะ|ครับ|คะ|จ้า|โอเค|ได้|เลย|ชอบ|จอง|就|要|这|辆|个|我|好|的|吧|可以|订/gu;
const PICK_EMOJI = /[✅👍👌🙏🔥💯]/u;

/** «Хочу этот», «беру», «да», «this one», 👍 — только выбор: без вопроса, без названия и без других слов */
export function isPickWords(text) {
  const v = String(text || '').trim().toLowerCase();
  if (!v || v.length > 60 || /[?？]/u.test(v)) return false;
  const words = v.match(/[\p{L}\p{M}\p{N}]+/gu) || [];
  if (!words.length) return PICK_EMOJI.test(v);
  return words.every((w) => PICK_FILLER.has(w) || !w.replace(PICK_PIECES, ''));
}

/** Модель по подписи фото от бота («1️⃣ *MG3*\n…»): первая строка — одна из показанных клиенту моделей */
export function modelOfCaption(chatKey, caption) {
  const line = String(caption || '').split('\n')[0].replace(KEYCAP_RE, ' ').trim();
  return line ? shownModelIn(line, db.getSession(chatKey)) : null;
}

/** «1 или 2», «1, 2 или 3» */
function orList(lang, items) {
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join(normalizeLanguage(lang) === 'zh' ? '、' : ', ')} ${t(lang, 'or')} ${items[items.length - 1]}`;
}

/** «Хочу этот», а показано несколько машин и непонятно, какую, — бот спрашивает, а не угадывает */
async function askWhich(chat, lang, models) {
  const options = models.slice(0, 3).map((m, i) => ({ id: Buffer.byteLength(`pick:${m}`) <= 64 ? `pick:${m}` : `pick:${i}`, title: m }));
  await chat.ui.choices(t(lang, 'pick_which'), options);
}

/**
 * WhatsApp: клиент ответил (свайпом) на фото модели. «Хочу этот», «беру», 👍 или название этой модели —
 * точный выбор, как кнопка «Хочу этот» в Telegram, без ИИ. Вопрос про эту машину — дальше ИИ (он знает, про какую).
 * true — выбор принят.
 */
export async function pickByReply(chat, model, text) {
  const session = db.getSession(chat.key);
  const lang = chatLanguage(chat);
  if (!lang || !model || !pickable(session)) return false;
  if (!isPickWords(text) && pickedModel(text, [model]) !== model) return false;
  noteBotChat(chat);
  console.log(`Client bot: ${chat.key} replied to the photo of ${model} — picked`);
  await switchModel(chat, normalizeLanguage(lang), session, model);
  return true;
}

/** Клиент выбрал (кнопкой «Хочу этот» или словами) другую машину — свободна ли, и дальше к подтверждению */
async function switchModel(chat, lang, given, model) {
  // Модель другого вида («скутер», а выбрал машину) — ищем среди её вида, а не говорим «занята»
  const type = (await modelInText(model).catch(() => null))?.type;
  const session = type && VEHICLE_TYPES[type] && type !== given.vehicleType ? { ...given, vehicleType: type } : given;
  if (!validDates(session.dateFrom, session.dateTo)) return askModelDates(chat, lang, session, model, type);
  const aiPath = !!session.lead || ['ai', 'confirm'].includes(session.step);
  const { free, freeError } = await freeFor(session, [model], { role: aiPath, chat });
  // Наличие проверить не вышло — это не «занята»: заявку с этой моделью проверит менеджер
  const pick = (free || []).find((o) => same(o.model, model)) || (freeError ? { model } : null);
  if (!pick) {
    if (session.step === 'when') {
      // Вопрос «как и когда» остаётся — выбранная раньше модель тоже
      await chat.ui.send(t(lang, 'pick_taken', { model: chat.ui.b(model) }));
      return askWhen(chat, lang, session, session.confirmPhone, session.confirmName);
    }
    db.saveSession(chat.key, { ...session, step: session.step === 'confirm' ? 'ai' : session.step, model: null });
    return chat.ui.send(t(lang, 'pick_taken', { model: chat.ui.b(model) }));
  }
  markStage(chat.key, 'model');
  await chat.ui.send(t(lang, 'you_chose', { what: chat.ui.b(pick.model) }));
  const next = { ...session, model: pick.model, estimateThb: pick.total || null, freeUnits: pick.plates?.join(', ') || null };
  if (session.lead || ['ai', 'confirm'].includes(session.step)) return bookModel(chat, lang, { ...next, step: 'ai' }, pick, null);
  return afterModel(chat, lang, next);
}

/** Клиент выбрал модель, а даты неизвестны (кнопка под старым фото) — спрашиваем даты, модель помним */
async function askModelDates(chat, lang, session, model, type = null) {
  const kind = type || (await modelInText(model).catch(() => null))?.type || session?.vehicleType || null;
  wanted.set(chat.key, { model, type: kind, at: Date.now() });
  const lead = leadOn(chat);
  db.saveSession(chat.key, { ...(lead ? leadState(session) : {}), step: lead ? 'ai' : 'dates', ...(kind ? { vehicleType: kind } : {}), dateFrom: undefined, dateTo: undefined, model: null, focus: model, at: new Date().toISOString() });
  const ask = t(lang, 'pick_dates', { model: chat.ui.b(model), example: chat.ui.b(DATE_EXAMPLE) });
  return lead ? chat.ui.send(ask) : askText(chat, lang, ask);
}

/**
 * Текст от клиента. contact — номер, присланный кнопкой «Отправить мой
 * номер» в Telegram: { phone, name }.
 */
export async function handleClientText(chat, text, contact = null) {
  noteBotChat(chat);
  // Бот спросил про скидку: какую хотите, забронируете ли сегодня (WhatsApp разбирает это раньше, в wabot.js)
  // 🆘 Авария — раньше торга и всего остального (WhatsApp разбирает это раньше, в wabot.js)
  if (chat.channel === 'telegram' && await accidentAnswer(chat, { text })) return undefined;
  if (chat.channel === 'telegram' && (await discountReply(chat, text) || await clientCashReply(chat, text) || await dealReply(chat, text))) return undefined;
  // Код источника из ссылки на бота («/start ref_КОД», «[ref:КОД]») — для вкладки «Маркетинг»
  try { rememberChatRef(chat.key, text); } catch (err) { console.error('Chat ref failed:', err.message); }
  // Бот спросил «Передать менеджеру?»: «да» — заявка; другое — разговор идёт дальше (botHandoff.js)
  if (await pendingReply(chat, text)) return undefined;
  // Telegram: ответ текстом на «аренда ещё актуальна?» (WhatsApp разбирает это раньше, в wabot.js)
  if (chat.channel === 'telegram' && await followupText(chat, text)) return undefined;
  // Бронь с сайта: «Код заявки: JM-…» в WhatsApp или «/start bk_…» в Telegram — заявка из черновика (siteDrafts.js)
  const siteCode = draftCodeIn(text);
  if (siteCode && await bookFromSite(chat, siteCode)) return undefined;
  await rememberWanted(chat, text);
  const word = firstWord(text);
  if (LANGUAGE_WORDS.includes(word)) return askLanguage(chat, { keep: Boolean(chatLanguage(chat)) });

  let session = db.getSession(chat.key);
  // Бот спросил, к какому времени привезти по брони с сайта: время — в заявку; другое — разбираем как обычно
  if (session?.step === 'siteWhen' && !RESTART_WORDS.includes(word) && await siteWhenAnswer(chat, session, text)) return undefined;
  // Последний вопрос «откуда узнали» (заявка уже ушла): ответ — в заявку; другое — вопрос снят, разбираем как обычно
  if (session?.step === 'heardAfter') {
    if (!RESTART_WORDS.includes(word) && await heardAfterAnswer(chat, session, text)) return undefined;
    session = endHeard(chat);
  }
  // Клиент видит заявку и «Всё верно?»: да — отправляем; нет — меняем; назвал другую модель — она; иначе ИИ
  if (session?.step === 'confirm' && chatLanguage(chat) && !RESTART_WORDS.includes(word) && !isBackText(text)) {
    const lang = normalizeLanguage(chatLanguage(chat));
    const answer = confirmAnswer(text);
    if (answer === 'yes' && !session.openId) return confirmChoice(chat, lang, 'yes');
    if (answer === 'no') return confirmChoice(chat, lang, 'edit');
    const model = otherPicked(chat, text, session);
    if (model) return switchModel(chat, lang, session, model);
    if (leadOn(chat) && await aiLead(chat, text, session)) return undefined;
    return askConfirm(chat, lang, session, session.confirmPhone, session.confirmName);
  }
  // Бот предложил комбо: «подходит» — к заявке, «другая модель» — список на все дни, «другие даты»; другое — ИИ или снова комбо
  if (session?.step === 'combo' && chatLanguage(chat) && !RESTART_WORDS.includes(word) && !isBackText(text)) {
    const lang = normalizeLanguage(chatLanguage(chat));
    const answer = comboAnswer(text);
    if (answer) return chooseCombo(chat, lang, answer);
    if (!await comboHolds(chat, lang, session)) return undefined;
    if (leadOn(chat) && await aiLead(chat, text, session)) return undefined;
    if (comboOf(session.combo)) return offerCombo(chat, lang, session, comboOf(session.combo));
  }
  // Бот попросил номер (Telegram без ника): номер, «Пропустить» или «Назад»
  if (session?.step === 'phone' && chatLanguage(chat) && !RESTART_WORDS.includes(word)) {
    const lang = normalizeLanguage(chatLanguage(chat));
    if (isBackText(text)) return goBack(chat, lang, session);
    return gotPhone(chat, lang, session, text, contact);
  }
  // Бот спросил «откуда узнали», а клиент поправил выбор («нет, я выбрала MG ZS») — без ИИ, сразу на ту модель
  if (session?.step === 'ai' && session.askedHeard && session.model && chatLanguage(chat) && !RESTART_WORDS.includes(word)) {
    const model = otherPicked(chat, text, session);
    if (model) return switchModel(chat, normalizeLanguage(chatLanguage(chat)), session, model);
  }
  // ИИ ведёт весь разговор (botAi.js); не смог — дальше обычный бот
  if (leadOn(chat) && !RESTART_WORDS.includes(word) && await aiLead(chat, text, session)) return undefined;
  if (session?.step === 'lang') {
    const code = languageFromText(text);
    if (code) return chooseLanguage(chat, code);
    // Написал не язык, а вопрос («Hi, need a scooter for a week») — ИИ поймёт язык и ответит
    if (await tryAi(chat, text, session)) return undefined;
    return askLanguage(chat, { keep: true });
  }
  if (RESTART_WORDS.includes(word)) return startFlow(chat);
  if (!session || !chatLanguage(chat)) {
    if (await tryAi(chat, text, session)) return undefined;
    return startFlow(chat);
  }

  const lang = normalizeLanguage(chatLanguage(chat));
  if (isBackText(text)) return goBack(chat, lang, session);

  switch (session.step) {

    case 'type':
      if (await tryAi(chat, text, session)) return undefined;
      return chat.ui.choices(t(lang, 'choose_please'), withLanguage(lang, typeOptions(lang, chat)));

    case 'dates': {
      const result = parseDateRange(text);
      if (result.error) {
        // «на неделю с завтра», «а сколько стоит?» — ИИ
        if (await tryAi(chat, text, session)) return undefined;
        return chat.ui.send(t(lang, `date_${result.error}`, { example: chat.ui.b(DATE_EXAMPLE) }));
      }
      return offerModels(chat, lang, { ...session, dateFrom: result.from, dateTo: result.to });
    }

    case 'model':
      if (await tryAi(chat, text, session)) return undefined;
      return chat.ui.send(t(lang, 'choose_model_above'));

    case 'heard': {
      // Вместо ответа «откуда узнали» клиент поправил выбор («нет, я выбрала MG ZS»)
      const model = otherPicked(chat, text, session);
      if (model) return switchModel(chat, lang, session, model);
      return askHeard(chat, lang, session);
    }

    case 'heard_agent':
    case 'heard_other': {
      // После заявки клиент вместо названия спросил о другом — вопрос снят, отвечает ИИ (или обычный бот)
      if (session.afterRequest && (/[?？]/u.test(text || '') || String(text || '').trim().length > 120)) {
        db.clearSession(chat.key);
        if (leadOn(chat) && await aiLead(chat, text, null)) return undefined;
        if (await tryAi(chat, text, null)) return undefined;
        return chat.ui.send(tWork(chat.key, lang, 'request_next', { restart: chat.ui.restartHint(lang) }));
      }
      if (!String(text || '').trim()) return askText(chat, lang, t(lang, session.step === 'heard_agent' ? 'ask_heard_agent' : 'ask_heard_other'));
      const model = otherPicked(chat, text, session);
      if (model) return switchModel(chat, lang, { ...session, step: 'heard' }, model);
      return afterHeard(chat, lang, session, resolveHeard(session.step === 'heard_agent' ? 'agent' : 'other', text));
    }

    case 'when': {
      const said = String(text || '').trim();
      // Геопозиция или фото без подписи — просим словами (сама точка видна менеджеру в переписке)
      if (!said) return askWhen(chat, lang, session, session.confirmPhone, session.confirmName);
      const model = otherPicked(chat, text, session);
      if (model) return switchModel(chat, lang, session, model);
      // Вопрос вместо ответа («а доставка платная?») — ответит ИИ, и снова тот же вопрос
      if (/[?？]/.test(said) && !/\d/.test(said) && await tryAi(chat, text, session)) return undefined;
      return gotWhen(chat, lang, session, said);
    }

    case 'sending':
      // Заявка как раз отправляется (клиент написал в ту же секунду) — ответ придёт следом
      return undefined;

    case 'ai':
      // ИИ не ответил — обычный бот продолжает с того, что уже известно
      if (session.vehicleType && validDates(session.dateFrom, session.dateTo)) return offerModels(chat, lang, { vehicleType: session.vehicleType, dateFrom: session.dateFrom, dateTo: session.dateTo });
      if (session.vehicleType) return askDates(chat, lang, session);
      db.saveSession(chat.key, { step: 'type' });
      return chat.ui.choices(t(lang, 'choose_please'), withLanguage(lang, typeOptions(lang, chat)));

    case 'contact':
      // Шаг «телефон» остался от старых версий бота — заявку оформляем и без номера (после подтверждения)
      return askConfirm(chat, lang, session, contact?.phone || extractPhone(text) || chat.phone || null, contact?.name || chat.name);

    default:
      return startFlow(chat);
  }
}

/* ---------------------------------------------- ИИ на нестандартные сообщения */

/**
 * У клиента открытая заявка или вопрос у менеджеров (WhatsApp). ИИ всё равно отвечает
 * сам, что может (цены, условия, модели); к менеджеру — только когда нужен человек.
 * thread — { kind, id, takenBy }. Ответ: результат ИИ или false (тогда — короткое
 * «передал менеджеру», как раньше).
 */
export async function answerInThread(chat, text, thread) {
  if (!aiWanted(text)) return false;
  return tryAi(chat, text, null, { thread });
}

/**
 * Клиент написал что-то нестандартное — отвечает ИИ (botAi.js), дальше снова обычный бот.
 * false — ИИ не звали или он недоступен: отвечает обычный бот, как раньше.
 * Иначе — результат ИИ (intent, reply, managerNote).
 */
async function tryAi(chat, text, session, { thread = null } = {}) {
  if (!aiWanted(text)) return false;
  if (await atOffice(chat, text)) return { intent: 'manager', reply: '', managerNote: '' };
  if (await stumbledAgain(chat, text)) return { intent: 'manager', reply: '', managerNote: '' };
  chat.unknown = null;
  chat.handed = false;
  const r = await withAll(chat, text, (said) => aiReply(chat, said, session, { thread }));
  if (!r && aiReady() && noteStumble(chat.key, 'no_ai')) {
    await callHuman(chat, text);
    return { intent: 'manager', reply: '', managerNote: '' };
  }
  if (r && !r.guarded) await passUnknown(chat, thread);
  return r;
}

async function aiReply(chat, text, session, { thread = null } = {}) {
  const current = chatLanguage(chat);
  const r = await careful(chat, (fix) => aiTurn(chat, { session, lang: current, text, thread, fix }), { current, text });
  if (!r) return false;
  // 🛡 Охранник остановил бота (ИИ заметил попытку) — клиенту уже ответили, дальше решает админ
  if (r.guarded) return r;
  const lang = adoptLanguage(chat, current, r.language, text);
  const { ui } = chat;
  const reply = r.reply ? ui.esc(r.reply) : '';
  const base = session?.step === 'lang' ? null : session;

  // Чего бот не знал — в список «Бот не знал ответа» и сразу менеджеру (passUnknown)
  noteUnknown(chat, r.unknownQuestion, lang);
  if (chat.stuck) { await callHuman(chat, text); return { ...r, intent: 'manager', managerNote: '' }; }
  await dayOffNotice(chat, lang);
  if (r.intent === 'manager' || r.intent === 'offer_manager') {
    // Сразу к менеджеру — только просьба о человеке, текущая аренда, жалоба; иначе «Передать?» (botHandoff.js)
    const how = await managerTurn(chat, lang, r, null, { text, thread });
    return { ...r, intent: how === 'now' ? 'manager' : 'offer_manager' };
  }
  if (r.intent === 'restart') {
    if (reply) await ui.send(reply);
    db.clearSession(chat.key);
    await startFlow(chat);
    return r;
  }
  if (r.intent === 'booking') {
    const type = VEHICLE_TYPES[r.vehicleType] ? r.vehicleType : base?.vehicleType || null;
    const dates = validDates(r.dateFrom, r.dateTo) || validDates(base?.dateFrom, base?.dateTo);
    if (r.model) wanted.set(chat.key, { model: r.model, type, at: Date.now() });
    if (type && dates) {
      if (reply) await ui.send(reply);
      await offerModels(chat, lang, { ...(base || {}), step: 'model', options: undefined, vehicleType: type, dateFrom: dates.from, dateTo: dates.to });
      return r;
    }
    if (type) {
      db.saveSession(chat.key, { step: 'dates', vehicleType: type });
      await askText(chat, lang, reply || t(lang, 'ask_dates', { example: ui.b(DATE_EXAMPLE) }));
      return r;
    }
    if (dates) {
      db.saveSession(chat.key, { step: 'type', dateFrom: dates.from, dateTo: dates.to });
      await ui.choices(reply || t(lang, 'choose_please'), withLanguage(lang, typeOptions(lang, chat)));
      return r;
    }
  }
  if (!reply) return false;
  // Обращение у менеджеров — просто ответ, без меню «что арендовать»
  if (thread) {
    await ui.send(reply);
    return r;
  }
  // Ответ на вопрос — и снова меню текущего шага (даты, список моделей или «что арендовать»)
  if (base?.step === 'dates') await askText(chat, lang, reply);
  else if (base?.step === 'model') await ui.send(reply);
  else if (base?.step === 'when') {
    await ui.send(reply);
    await askWhen(chat, lang, base, base.confirmPhone, base.confirmName);
  }
  else {
    db.saveSession(chat.key, { ...(base?.step === 'type' ? base : {}), step: 'type' });
    await ui.choices(reply, withLanguage(lang, typeOptions(lang, chat)));
  }
  return r;
}

/** Язык ответа: не выбран — язык сообщения; клиент перешёл на другой язык — продолжаем на нём */
const turnLanguage = (current, language, text) => (!current || (language !== current && scriptOf(text) === language) ? language : normalizeLanguage(current));
function adoptLanguage(chat, current, language, text) {
  const lang = turnLanguage(current, language, text);
  if (!current || lang !== current) db.setChatLanguage(chat.key, lang);
  return lang;
}

// Метку «🤝 Агент» или «🏢 B2B» поставил бот (по словам ИИ): менеджер проверит и снимет «🙋 Это клиент»
const BOT_SENDER_NOTE = '🤖';

/**
 * Вопрос менеджеру: WhatsApp — карточкой в группу (wabot.js), Telegram — вопросом в рабочую группу.
 * priority — срочность заявки (🆘 текущая аренда, 🔥 бронь, 💸 торг, ❓ вопрос); к заметке —
 * вопросы, на которые бот не знал ответа.
 */
async function handOver(chat, lang, reply, note, keep = null, { priority = 'question', sender = null } = {}) {
  // Разговор с ИИ продолжается (тип, даты, показанные модели) — после вопроса менеджеру клиент
  // может выбрать машину, и бот не начнёт заново (иначе два ответа подряд и новый список).
  // WhatsApp: следующие сообщения идут через открытый вопрос (wabot.js), консультация — та же
  if (keep) db.saveSession(chat.key, { ...keep, step: 'ai', at: new Date().toISOString() });
  else db.clearSession(chat.key);
  const full = noteWithQuestions(note, chat.key);
  if (chat.onManager) return chat.onManager(lang, { reply, note: full, priority, sender });
  await chat.ui.send(reply ? withHours(chat.key, lang, reply) : tWork(chat.key, lang, 'manager_soon'));
  const question = await questionForManager(chat, full, { lang, priority, sender });
  if (question) await askHeardAfterQuestion(chat, lang, question, { priority });
}

/** Вопрос клиента — менеджеру: комментарием в открытую заявку (null) или новым вопросом в рабочую группу (он сам). Клиенту не пишет */
export async function questionForManager(chat, full, { lang = db.getChatLanguage(chat.key) || 'en', priority = 'question', sender = null } = {}) {
  // Открытая заявка клиента есть — вопрос комментарием в неё (новой карточки нет)
  const open = await questionToOpen(whoOfChat(chat), full).catch((err) => { console.error(`Question of ${chat.key} not added to the open request:`, err.message); return null; });
  if (open) {
    db.raiseRequestPriority(open.id, priority);
    // Пишет агент или предлагают сотрудничество (ИИ понял по словам) — метка, если её ещё нет
    if (sender && !open.sender) markRequestSender(open.id, { kind: sender, note: BOT_SENDER_NOTE });
    linkUnknown(chat.key, open.id);
    return null;
  }
  const question = db.createRequest({
    channel: chat.channel, kind: 'question', clientChatId: chat.id, clientName: chat.name, clientPhone: chat.phone || null,
    clientUsername: chat.username || null, lang, sourceRef: chatRefOf(chat.key) || null, comment: full, priority,
    sender, senderNote: sender ? BOT_SENDER_NOTE : null
  });
  linkUnknown(chat.key, question.id);
  await publishRequest(question).catch((err) => console.error(`Question #${question.id}: publishing failed:`, err.message));
  return question;
}

/** Проверка замены для менеджера: та же строка второй раз в заявку не идёт */
const changeTold = new Map();
function newChangeNote(chat) {
  const note = changeNote(chat.change, requestsLang());
  if (!note || changeTold.get(chat.key) === note) return '';
  if (changeTold.size > 500) changeTold.clear();
  changeTold.set(chat.key, note);
  return note;
}

/**
 * ИИ хочет менеджера (intent «manager») или предлагает его («offer_manager»). Сразу — только когда
 * код подтверждает: клиент просит человека, вопрос по его текущей аренде или брони, жалоба
 * (или клиент уже видел «Передать?»). Иначе — вопрос «Передать?», заявка только после «да».
 * keep — что известно о брони (разговор ведёт ИИ). Ответ: 'now' или 'offer'.
 */
async function managerTurn(chat, lang, r, keep, { text = '', thread: given = null } = {}) {
  const { ui } = chat;
  // 💸 Скидка на автопилоте: решает руководство, а не менеджер (apDiscount.js)
  if (!accidentOf(chat.key) && (r.handoffReason === 'bargain' || asksDiscount(text))) {
    const state = keep || leadState(db.getSession(chat.key));
    if (await discountStart(chat, lang, { text, state: { ...state, model: state.model || r.model || null } })) {
      db.saveSession(chat.key, { ...state, step: 'ai', at: new Date().toISOString() });
      chat.lastIntent = 'answer';
      return 'offer';
    }
  }
  // WhatsApp: консультация внутри открытого вопроса (leadInThread) — он уже у менеджеров
  const thread = given || chat.inThread || null;
  const offered = chat.offered || null;
  // Что проверил код (обе машины, следующие брони, доплата) — менеджеру вместе с вопросом
  const checked = newChangeNote(chat);
  if (checked) r = { ...r, managerNote: [r.managerNote, checked].filter(Boolean).join('\n') };
  const reason = HANDOFF_REASONS.includes(r.handoffReason) ? r.handoffReason : '';
  let ownBooking = Boolean(thread);
  if (!ownBooking && reason === 'current_rental') {
    const bookings = await clientBookings(chat).catch(() => []);
    ownBooking = Boolean(bookings?.length) || Boolean(await openRequestOf(whoOfChat(chat)).catch(() => null));
  }
  // «Передать?» второй раз не спрашиваем: клиент уже видел вопрос, или менеджер уже занимается им
  const seen = Boolean(thread) || (handedOver(chat.key) && Boolean(await openRequestOf(whoOfChat(chat)).catch(() => null)));
  const gate = r.intent === 'manager' ? handoffGate({ reason, text, ownBooking, pending: Boolean(offered) }) : offered || seen ? 'now' : 'offer';
  if (gate === 'now') {
    chat.handed = true;
    // «Передал менеджеру» клиент ждёт на каждый свой вопрос
    ui.allowRepeat = true;
    const why = reason || offered?.reason || (asksHuman(text) ? 'client_asked' : 'other');
    logHandoff(chat.key, why, offered ? 'accepted' : 'now', { asked: Boolean(offered) });
    chat.lastIntent = 'manager';
    // Вопрос «Передать?» из ответа ИИ убираем: уже передано
    const said = r.intent === 'manager' ? r.reply : [withoutQuestion(r.reply), t(lang, seen ? 'manager_sees' : 'forwarded')].filter(Boolean).join('\n\n');
    const reply = said ? ui.esc(said) : '';
    if (thread) {
      // Обращение уже у менеджеров: сообщение клиента они видят (ведущий, «Переписка» портала) — новый вопрос не нужен
      if (thread.id) {
        db.raiseRequestPriority(thread.id, priorityOf(why));
        if (senderOfReason(why) && !thread.sender) markRequestSender(thread.id, { kind: senderOfReason(why), note: BOT_SENDER_NOTE });
        const line = noteWithQuestions(r.managerNote, chat.key);
        if (line) { botNote(thread.id, line); linkUnknown(chat.key, thread.id); }
      }
      await ui.send(withHours(chat.key, lang, reply || t(lang, 'forwarded'), { once: true }));
      return 'now';
    }
    await handOver(chat, lang, reply, r.managerNote, keep, { priority: priorityOf(why), sender: senderOfReason(why) });
    return 'now';
  }
  // Сначала спросить клиента: «Передать?» — заявка только после «да». Причину ИИ сохраняем:
  // «продлить аренду» без найденной брони после «да» всё равно 🆘 (бронь могла быть не на этот номер)
  const offerReason = reason || 'other';
  if (r.intent === 'manager') console.log(`Client bot: ${chat.key} — the AI wanted a manager (${reason || 'no reason'}), the code did not confirm it — asking the client first`);
  setPending(chat.key, { reason: offerReason, note: r.managerNote || '' });
  logHandoff(chat.key, offerReason, 'offered', { asked: true });
  chat.lastIntent = 'offer_manager';
  if (keep) db.saveSession(chat.key, { ...keep, step: 'ai', at: new Date().toISOString() });
  await ui.send(r.intent === 'offer_manager' && r.reply ? ui.esc(r.reply) : t(lang, offerReason === 'bargain' ? 'offer_bargain' : 'offer_manager'));
  return 'offer';
}

/**
 * Бот спросил «Передать менеджеру?»: «да» — заявка (торг с известными типом и датами — бронь
 * с пометкой «💸 Торг»); «нет» или другое — предложение снято, разговор идёт дальше
 * (chat.offered: в этом ходе клиент уже видел вопрос). true — ответили здесь.
 */
export async function pendingReply(chat, text) {
  const pending = pendingOf(chat.key);
  if (!pending) return false;
  clearPending(chat.key);
  const answer = handoffAnswer(text);
  // «Нет» — предложение снято; иначе (вопрос, уточнение) ответ клиента ещё может быть согласием
  if (answer !== 'no') chat.offered = pending;
  if (answer === 'no') logHandoff(chat.key, pending.reason, 'declined', { asked: true });
  if (answer !== 'yes') return false;
  logHandoff(chat.key, pending.reason, 'accepted', { asked: true });
  const lang = normalizeLanguage(chatLanguage(chat) || 'en');
  const session = db.getSession(chat.key);
  const state = leadState(session);
  const note = pending.reason === 'bargain' ? g('bot.bargain', { text: pending.note || '—' }) : pending.note;
  chat.lastIntent = 'manager';
  if (pending.reason === 'bargain' && state.vehicleType && validDates(state.dateFrom, state.dateTo)) await bargainRequest(chat, lang, state, note);
  else await handOver(chat, lang, '', note, leadOn(chat) ? state : null, { priority: priorityOf(pending.reason), sender: senderOfReason(pending.reason) });
  return true;
}

/** Клиент торгуется и согласился на менеджера: заявка на бронь (модель, даты) с пометкой «💸 Торг» */
async function bargainRequest(chat, lang, state, note) {
  const comment = noteWithQuestions(note, chat.key);
  const { request, how, post } = await placeBooking(whoOfChat(chat), {
    channel: chat.channel, clientChatId: chat.id, clientName: chat.name, clientPhone: chat.phone || null, clientUsername: chat.username || null,
    vehicleType: state.vehicleType, dateFrom: state.dateFrom, dateTo: state.dateTo, model: state.model || state.focus || null,
    estimateThb: state.estimateThb || null, freeUnits: state.freeUnits || null, lang,
    sourceRef: chatRefOf(chat.key) || state.heardCode || null, heardFrom: state.heardText || null,
    handover: state.handover || null, handoverTime: state.handoverTime || null, comment, priority: 'bargain'
  });
  db.raiseRequestPriority(request.id, 'bargain');
  if (how !== 'new' && comment) botNote(request.id, comment);
  linkUnknown(chat.key, request.id);
  markStage(chat.key, 'request');
  db.clearSession(chat.key);
  console.log(`Client bot: ${chat.key} — bargain, request #${request.id} (${how})`);
  await chat.ui.send(withHours(chat.key, lang, t(lang, 'bargain_sent', { id: request.id })), { removeKeyboard: true });
  await chat.afterRequest?.(request);
  await post();
}

/**
 * Пишет сотрудник (Telegram; WhatsApp — wabot.js): без продаж, ИИ и напоминаний.
 * Открытая заявка — сообщение в неё (без ответа: сотрудник знает, что его читают);
 * нет — новая заявка с отметкой «👷 Сотрудник» и короткий ответ «Принято, передал команде»
 */
const staffLang = (chat, said) => normalizeLanguage(/[а-яё]/i.test(said) ? 'ru' : /[\u0e00-\u0e7f]/.test(said) ? 'th' : /[\u4e00-\u9fff]/.test(said) ? 'zh' : chatLanguage(chat) || 'en');

/**
 * 🧪 Сотрудник проверяет бота как клиент: «тест» — 2 часа бот говорит с ним как с клиентом
 * (меню, даты, модели, ИИ), «стоп тест» — раньше (staffSender.js). true — это была команда теста.
 * Для WhatsApp и Telegram: chat — как для handleClientText
 */
export async function staffTestCommand(chat, text) {
  const said = String(text || '').trim();
  const start = isTestStart(said);
  if (!start && !isTestStop(said)) return false;
  const who = whoOfChat(chat);
  const lang = staffLang(chat, said);
  // Начинаем с чистого листа: старое меню и шаг разговора — не в счёт
  db.clearSession(chat.key);
  chat.onTestReset?.();
  if (chat.ui) chat.ui.allowRepeat = true;
  if (!start) {
    stopClientTest(who);
    console.log(`Staff ${chat.key}: client test stopped`);
    await chat.ui.send(t(lang, 'staff_test_off'));
    return true;
  }
  startClientTest(who);
  // Язык — как у клиента: по слову «тест» (кириллица, тайский, китайский); латиница — бот спросит
  if (!chatLanguage(chat) && /[а-яё\u0e00-\u0e7f\u4e00-\u9fff]/i.test(said)) db.setChatLanguage(chat.key, lang);
  console.log(`Staff ${chat.key}: client test started`);
  await chat.ui.send(t(lang, 'staff_test_on', { hours: TEST_HOURS }));
  await startFlow(chat, { hello: true });
  return true;
}

export async function staffMessage(chat, text, who) {
  const said = String(text || '').trim();
  const lang = staffLang(chat, said);
  const agent = who.kind === 'agent';
  chat.ui.allowRepeat = true;
  // Только цифра (ответ на старое меню клиента) — не вопрос команде: подсказка, заявку не создаём
  // (агенту подсказки про «тест» нет — его сообщение идёт менеджеру)
  if (!agent && isBareNumber(said)) {
    console.log(`Staff ${chat.key}: bare number — hint, no request`);
    await chat.ui.send(t(lang, 'staff_hint'));
    return undefined;
  }
  const open = await questionToOpen(whoOfChat(chat), said).catch((err) => { console.error(`Staff ${chat.key}: not added to the open request:`, err.message); return null; });
  if (open) {
    if (!open.sender) markRequestSender(open.id, who);
    return undefined;
  }
  const request = db.createRequest({
    channel: chat.channel, kind: 'question', clientChatId: chat.id, clientName: chat.name || who.name || null, clientPhone: chat.phone || null,
    clientUsername: chat.username || null, lang, comment: said || null, sender: agent ? 'agent' : 'staff', senderNote: who.note || who.name || null
  });
  console.log(`${agent ? 'Agent' : 'Staff'} ${chat.key} wrote — request #${request.id}`);
  await publishRequest(request).catch((err) => console.error(`Request #${request.id}: publishing failed:`, err.message));
  await chat.ui.send(t(lang, agent ? 'agent_got' : 'staff_got'));
  return undefined;
}

/* ------------------------------------------------ Фото и файлы к открытой заявке */

const MEDIA_QUIET_MS = 3000;
const mediaBatches = new Map();

/**
 * Фото, видео, файл или геопозиция от клиента с открытой заявкой (права, паспорт, место
 * подачи): бот их не читает — отдаём менеджеру (запись в заявку, сообщение и фото в группу)
 * и отвечаем «Фото получили, передали менеджеру». Альбом из нескольких фото — один ответ.
 * Клиент посреди нового оформления (меню, даты, подтверждение) или открытой заявки нет — false.
 * item: { media: 'photo' | 'video' | 'document' | 'location', caption, image: Promise<Buffer|null> }.
 * Для каналов, где ui.send отправляет сразу (Telegram).
 */
export async function mediaForManager(chat, item) {
  const session = db.getSession(chat.key);
  if (session && session.step !== 'ai') return false;
  let batch = mediaBatches.get(chat.key);
  if (!batch) {
    batch = { items: [], timer: null, open: openRequestOf(whoOfChat(chat)).catch(() => null) };
    mediaBatches.set(chat.key, batch);
  }
  batch.items.push(item);
  const open = await batch.open;
  clearTimeout(batch.timer);
  batch.timer = setTimeout(() => {
    if (mediaBatches.get(chat.key) === batch) mediaBatches.delete(chat.key);
    if (open) mediaToManager(chat, batch.items, open).catch((err) => console.error(`Media of ${chat.key} not passed to the manager:`, err.message));
  }, MEDIA_QUIET_MS);
  batch.timer.unref?.();
  return Boolean(open);
}

async function mediaToManager(chat, items, open) {
  const lang = normalizeLanguage(chatLanguage(chat) || open.lang);
  const photos = items.filter((i) => i.media === 'photo').length;
  // «Получили» клиент ждёт на каждое фото
  chat.ui.allowRepeat = true;
  await chat.ui.send(withHours(chat.key, lang, t(lang, photos === items.length ? 'photo_forwarded' : 'media_forwarded'), { once: true }));
  const kinds = new Map();
  for (const i of items) kinds.set(i.media, (kinds.get(i.media) || 0) + 1);
  const what = [...kinds].map(([kind, n]) => `${g(`wa.media.${kind}`)}${n > 1 ? ` (${n})` : ''}`).join(', ');
  const caption = [...new Set(items.map((i) => String(i.caption || '').trim()).filter(Boolean))].join(' / ');
  const images = (await Promise.all(items.map((i) => Promise.resolve(i.image).catch(() => null)))).filter(Boolean);
  await mediaToOpen(open, { what, caption, images });
}

/* ------------------------------------------------ Один ответ на всё и проверка перед отправкой */

/** Клиент дописал, пока ИИ думал, — думаем заново, сразу над всем */
class MoreSaid extends Error { constructor(text) { super('the client wrote more'); this.text = text; } }
/** Пока ИИ думал, разговор взял менеджер или бота остановил охранник — бот молчит */
class Hushed extends Error {}
const MORE_TIMES = 2;

/**
 * Ход ИИ над всем, что клиент написал: пока он думает, новые сообщения копятся (burst.js), а не становятся вторым
 * ответом. До первой отправки клиенту ход можно начать заново. Канал даёт chat.absorb() — забрать дописанное,
 * chat.stopped() — боту уже нельзя отвечать
 */
async function withAll(chat, text, turn) {
  let said = text;
  holdBurst(chat.key);
  try {
    for (let i = 0; ; i += 1) {
      chat.canAbsorb = i < MORE_TIMES;
      try {
        return await turn(said);
      } catch (err) {
        if (err instanceof Hushed) {
          console.log(`Client bot AI: ${chat.key} — a manager took the chat while the AI was thinking, the bot is silent`);
          chat.lastIntent = 'guard';
          return { guarded: true, intent: 'guard' };
        }
        if (!(err instanceof MoreSaid)) throw err;
        console.log(`Client bot AI: ${chat.key} — the client wrote more while the AI was thinking, answering everything at once`);
        said = `${said}\n${err.text}`;
      }
    }
  } finally {
    chat.canAbsorb = false;
    freeBurst(chat.key);
  }
}

async function think(chat, promise) {
  const r = await promise;
  if (!r || r.guarded) return r;
  if (chat.stopped?.()) throw new Hushed();
  const more = chat.canAbsorb ? chat.absorb?.() : null;
  if (more) throw new MoreSaid(more);
  return r;
}

/** Модели парка и слова клиента — их латиницей писать можно на любом языке */
async function latinOf(chat, text) {
  const models = await modelNames().catch(() => []);
  return latinWords(models, text, recentMessages(chat.key, 20).filter((m) => m.who === 'client').map((m) => m.text));
}

/**
 * Ответ ИИ через сторожа (botOutgoing.js): не тот язык, английские слова, почти тот же текст второй раз — один раз
 * просим переписать. Приветствие посреди разговора убирает код. ask(fix) — вызов ИИ
 */
async function careful(chat, ask, { current, text }) {
  // Просит заменить технику или перенести день: сначала календарь (rentChange.js), потом ответ
  chat.change = await checkChange(chat, text).catch((err) => { console.error(`Change check of ${chat.key} failed:`, err.message); return null; });
  let r = await think(chat, ask(null));
  if (!r || r.guarded) return r;
  const allowed = await latinOf(chat, text);
  // Разрешённые номера: из правил компании, телефон клиента и то, что он написал сам
  // Телефоны компании и экстренные — свои: без них ответ «позвоните нам по номеру …» уходил с пустым местом (02.01)
  const numbers = [kbText('client'), companyNumbers(), chat.phone, text, ...recentMessages(chat.key, 20).filter((m) => m.who === 'client').map((m) => m.text)];
  const before = lastBotText(chat, []);
  const check = () => draftFlaws(chat.key, { reply: r.reply, outro: r.outro || '', pitches: (r.options || []).map((o) => o.pitch) }, turnLanguage(current, r.language, text),
    { allowed, numbers, client: text, before, repeat: !['show', 'search', 'photos', 'dates', 'combo', 'restart'].includes(r.intent),
      change: ['answer', 'manager', 'offer_manager'].includes(r.intent) ? chat.change : null });
  let flaws = check();
  if (flaws.length) {
    console.log(`Client bot AI: ${chat.key} — draft not sent (${flaws.map((f) => f.rule + (f.words ? `: ${f.words.join(', ')}` : '')).join('; ')}), asking the AI to rewrite`);
    const again = await think(chat, ask(fixNote(r.reply, flaws, turnLanguage(current, r.language, text))));
    if (again?.guarded) return again;
    if (again) { r = again; flaws = check(); }
  }
  // Чужой номер счёта клиенту не уйдёт, даже если ИИ повторил его второй раз
  const strange = flaws.find((f) => f.rule === 'number');
  if (strange) {
    r.reply = withoutNumbers(r.reply, strange.numbers);
    if (r.outro) r.outro = withoutNumbers(r.outro, strange.numbers);
    r.options = (r.options || []).map((o) => ({ ...o, pitch: withoutNumbers(o.pitch, strange.numbers) }));
  }
  // Неподходящий день клиент не увидит: предложение убираем, вместо него — «менеджер проверит и напишет»
  const wrong = flaws.find((f) => f.rule === 'day');
  if (wrong) {
    const lang = turnLanguage(current, r.language, text);
    const closed = wrong.days.find((d) => d.why === 'closed');
    if (r.outro) r.outro = withoutSentences(r.outro, wrong.days);
    r.reply = [withoutSentences(r.reply, wrong.days), closed ? t(lang, 'day_closed_check', { date: dayName(closed.day, lang) }) : t(lang, 'change_check')].filter(Boolean).join('\n\n');
  }
  // Залог рублёвым переводом не принимаем: обещание убираем, вместо него — само правило (depositRule.js)
  const deposit = flaws.find((f) => f.rule === 'deposit')?.deposit;
  if (deposit) {
    if (r.outro) r.outro = withoutSentences(r.outro, deposit);
    r.options = (r.options || []).map((o) => ({ ...o, pitch: withoutSentences(o.pitch, deposit) }));
    r.reply = [withoutSentences(r.reply, deposit), DEPOSIT_RULE[turnLanguage(current, r.language, text)] || DEPOSIT_RULE.en].filter(Boolean).join('\n\n');
  }
  // Возим только по Пхукету: обещание привезти на острова или «уточню у менеджера» убираем, вместо него — само правило (deliveryZone.js)
  const zone = flaws.find((f) => f.rule === 'zone')?.zone;
  if (zone) {
    if (r.outro) r.outro = withoutSentences(r.outro, zone);
    r.options = (r.options || []).map((o) => ({ ...o, pitch: withoutSentences(o.pitch, zone) }));
    r.reply = [withoutSentences(r.reply, zone), ZONE_RULE[turnLanguage(current, r.language, text)] || ZONE_RULE.en].filter(Boolean).join('\n\n');
  }
  // И со второго раза почти то же самое — бот застрял: два раза подряд — зовём человека
  chat.stuck = flaws.some((f) => f.rule === 'repeat') && noteStumble(chat.key, 'repeat', r.reply);
  if (talking(chat.key)) r.reply = withoutGreeting(r.reply);
  return r;
}

/** Последнее, что сказал бот (или менеджер): одно сообщение, а моделей в нём нет — всё с прошлого сообщения клиента */
function lastBotText(chat, models) {
  const list = recentMessages(chat.key, 20);
  const from = list.findIndex((m) => m.who !== 'client');
  if (from < 0) return '';
  const said = [];
  for (let i = from; i < list.length && list[i].who !== 'client'; i += 1) said.push(list[i].text || '');
  return namedModels(said[0], models).length ? said[0] : said.join('\n');
}

/* ------------------------------------------------ Бот не знает или не справляется — менеджер */

/** Вопрос, на который бот не знал ответа: в журнал (один раз) и запомнить — после ответа он уйдёт менеджеру */
function noteUnknown(chat, question, lang) {
  const q = String(question || '').trim();
  // Этот вопрос сегодня уже у менеджера — второй раз не передаём
  if (!q || passedQuestions(chat.key).some((x) => alike(x, q) >= 0.7)) return;
  if (!unknownFor(chat.key).some((x) => alike(x, q) >= 0.7)) logUnknown(chat.key, q, lang);
  chat.unknown = q;
}

/**
 * Чего бот не знал — сразу менеджеру (решение владельца 30.12): раньше вопрос ждал заявки, и за месяц 86 вопросов
 * остались без ответа. Клиент уже услышал «уточню у менеджера»; ожидание видно на мониторе в офисе
 */
async function passUnknown(chat, thread = null) {
  const q = chat.unknown;
  chat.unknown = null;
  // Менеджеру уже передали в этом же ходе (вместе с этим вопросом) или заявка только что ушла с ним
  if (!q || chat.handed) return;
  const line = questionsLine(unknownFor(chat.key));
  if (!line) return;
  try {
    // Обращение WhatsApp, внутри которого идёт разговор, — запись туда; иначе открытая заявка или новый вопрос
    if (thread?.id && !(await openRequestOf(whoOfChat(chat)).catch(() => null))) {
      botNote(thread.id, line);
      linkUnknown(chat.key, thread.id);
      return;
    }
    const question = await questionForManager(chat, line, { priority: 'question' });
    // Клиенту о новом вопросе уже сказали — статус «ждёт менеджера» не повторяем
    if (question) chat.afterRequest?.(question);
    console.log(`Client bot: ${chat.key} — the bot did not know the answer, the question went to the managers${question ? ` (#${question.id})` : ''}`);
  } catch (err) {
    console.error(`Unknown question of ${chat.key} not passed to the managers:`, err.message);
  }
}

/** «Вы меня не поняли», тот же вопрос ещё раз — второй сбой подряд: true — позвали менеджера */
async function stumbledAgain(chat, text) {
  const kind = stumbleIn(chat.key, text);
  if (!kind || !noteStumble(chat.key, kind, text)) return false;
  await callHuman(chat, text);
  return true;
}

/**
 * Клиент пишет, что он в офисе: коротко отвечаем и зовём менеджера, карточка на табло загорается (monitor.js).
 * Второй раз за полчаса то же самое не повторяем — дальше отвечает обычный разговор
 */
const HERE_AGAIN_MS = 30 * 60000;
async function atOffice(chat, text) {
  if (!saysArrived(text)) return false;
  const said = recentMessages(chat.key, 30).filter((m) => m.who === 'client' && Date.now() - Date.parse(m.at) < HERE_AGAIN_MS && saysArrived(m.text));
  if (said.length > 1) return false;
  const lang = normalizeLanguage(chatLanguage(chat) || scriptOf(text) || 'en');
  console.log(`Client bot: ${chat.key} — the client is in the office, calling a manager`);
  chat.lastIntent = 'manager';
  chat.handed = true;
  // Офис закрыт — «менеджер подойдёт через минуту» было бы неправдой
  const closed = dayOffNow();
  if (closed) told(chat.key, Date.now());
  await chat.ui.send(closed ? t(lang, 'at_office_off', dayOffVars(closed, lang)) : withHours(chat.key, lang, t(lang, 'at_office')));
  const question = await questionForManager(chat, noteWithQuestions(g('bot.at_office'), chat.key), { lang, priority: 'booking' })
    .catch((err) => { console.error(`Manager not called for ${chat.key}:`, err.message); return null; });
  if (question) chat.afterRequest?.(question);
  return true;
}

/** Разговор не получается — зовём менеджера сами (botStumbles.js): клиент знает, что ответит человек */
/** 🆘 Авария у клиента: отвечает код, менеджеру — срочно (accidentTalk.js). true — ответили здесь */
export async function accidentAnswer(chat, { text = '', media = '' }) {
  const lang = normalizeLanguage(scriptOf(text) || chatLanguage(chat) || 'en');
  return accidentReply(chat, { text, media }, { lang, tell: async (note) => {
    const question = await questionForManager(chat, note, { lang, priority: 'urgent' });
    if (question) chat.afterRequest?.(question);
    logHandoff(chat.key, 'current_rental', 'now', { requestId: question?.id || null });
  } });
}

async function callHuman(chat, text) {
  const lang = normalizeLanguage(chatLanguage(chat) || scriptOf(text) || 'en');
  console.log(`Client bot: ${chat.key} — two failures in a row, calling a manager`);
  chat.lastIntent = 'manager';
  chat.handed = true;
  await chat.ui.send(withHours(chat.key, lang, t(lang, 'called_manager')));
  const note = noteWithQuestions(g('bot.stumbled', { text: String(text || '').trim().slice(0, 200) || '—' }), chat.key);
  const question = await questionForManager(chat, note, { lang, priority: 'question' }).catch((err) => { console.error(`Manager not called for ${chat.key}:`, err.message); return null; });
  if (question) chat.afterRequest?.(question);
  const open = question || await openRequestOf(whoOfChat(chat)).catch(() => null);
  noteCalled(chat.key, open?.id || null);
  logHandoff(chat.key, 'other', 'now', { requestId: open?.id || null });
}

/* ------------------------------------------------ ИИ ведёт весь разговор */

// ИИ ошибся (таймаут, сбой API) — 10 минут этот чат ведёт обычный бот, чтобы клиент не застрял
const LEAD_PAUSE_MS = 10 * 60000;
const LEAD_STATE_MS = 24 * 3600000;
// Шаги, на которых разговор может вести ИИ; «откуда узнали» (меню) — тоже, если разговор вёл ИИ
// («нет, я выбрала другую» поймёт он). Ответ на «Другое…» словами — у обычного бота.
const LEAD_STEPS = new Set(['ai', 'lang', 'type', 'dates', 'model', 'confirm', 'combo']);
const leadStep = (session) => !session || LEAD_STEPS.has(session.step) || (session.lead && ['heard', 'when'].includes(session.step));
const leadPaused = new Map();
// Все свободные модели (раньше — 12 самых дешёвых, и дорогие бот считал занятыми); предел — от слишком длинного списка
const MAX_FREE_FOR_AI = 40;
const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

function leadOn(chat) {
  const at = leadPaused.get(chat.key);
  if (at && Date.now() - at < LEAD_PAUSE_MS) return false;
  return aiLeads();
}

function pauseLead(chat) {
  leadPaused.set(chat.key, Date.now());
  if (leadPaused.size > 2000) leadPaused.delete(leadPaused.keys().next().value);
}

/** Что известно о брони: из разговора с ИИ (за сутки) или из шагов обычного бота */
function leadState(session) {
  if (['ai', 'confirm', 'combo'].includes(session?.step) || (session?.lead && ['heard', 'when'].includes(session.step))) {
    return Date.now() - Date.parse(session.at || 0) < LEAD_STATE_MS ? { ...session, step: 'ai' } : { step: 'ai' };
  }
  const out = { step: 'ai' };
  if (session?.vehicleType && VEHICLE_TYPES[session.vehicleType]) out.vehicleType = session.vehicleType;
  if (validDates(session?.dateFrom, session?.dateTo)) Object.assign(out, { dateFrom: session.dateFrom, dateTo: session.dateTo });
  return out;
}

/**
 * Свободные на даты модели с точной суммой, залогом и описанием (для ИИ и подписей под фото).
 * prefer — модели, о которых говорит клиент (выбранная, со страницы сайта, названная в сообщении): они первыми.
 */
async function freeFor(state, prefer = [], { role = true, chat = null } = {}) {
  if (!state.vehicleType || !validDates(state.dateFrom, state.dateTo)) return { free: null };
  // Роль «🤖 ИИ-бот»: «Календарь» закрыт — наличие не проверяем (подбор — менеджеру); «Прайс» закрыт — без сумм и залогов.
  // Кнопочный бот (без ИИ) роль не касается — у него всё как раньше
  const access = role ? aiAccess() : { calendar: true, price: true };
  if (!sheetsEnabled || !access.calendar) return { free: null, freeError: true };
  try {
    const days = rentalDays(state.dateFrom, state.dateTo);
    const wanted = new Set(prefer.filter(Boolean).map((m) => String(m).trim().toLowerCase()));
    // Свободна — по календарю (бронь, аренда, ремонт); заявки машину не держат (решение владельца 22.12)
    const all = await findAvailableModels(state.vehicleType, state.dateFrom, state.dateTo);
    const list = [...all.filter((o) => wanted.has(o.model.toLowerCase())), ...all.filter((o) => !wanted.has(o.model.toLowerCase()))].slice(0, MAX_FREE_FOR_AI);
    const free = await Promise.all(list.map(async (o) => {
      const info = await modelInfo(o.model);
      const agreed = chat ? agreedPrice(chat.key, { model: o.model, dateFrom: state.dateFrom, dateTo: state.dateTo }) : null;
      return {
        model: o.model, days,
        total: access.price ? agreed?.thb || o.price?.total || null : null,
        perDay: access.price ? (agreed ? Math.round(agreed.thb / days) : o.price?.perDay || o.price?.fromPerDay || null) : null,
        // Залог — как в калькуляторе «Прайса»: по сезону дня выдачи; нет в прайсе — с карточки модели
        deposit: access.price ? o.price?.deposit || info?.deposit || null : null,
        units: o.units ?? o.freePlates.length,
        plates: o.freePlates,
        about: info?.description || ''
      };
    }));
    return { free };
  } catch (err) {
    console.error('Fleet lookup for the AI failed:', err.message);
    return { free: null, freeError: true };
  }
}

/** Варианты «откуда узнали» для ИИ: ключ — подпись по-английски */
const heardList = () => heardOptions().map((o) => ({ key: o.key, label: typeof o.label === 'string' ? o.label : t('en', o.label.text) }));

/**
 * Сообщение клиента — ИИ ведёт разговор: выясняет тип и даты, показывает 2–3 подходящие
 * свободные модели фото с суммой и залогом, принимает выбор словами и передаёт заявку.
 * false — ИИ не смог (тогда отвечает обычный бот).
 */
async function aiLead(chat, text, session) {
  if (!String(text || '').trim()) return false;
  if (!leadStep(session)) return false;
  // Язык словом на шаге «язык» — обычный бот (ИИ не нужен)
  if (session?.step === 'lang' && languageFromText(text)) return false;
  // «Я в офисе» (код на табло) — зовём менеджера сразу
  if (await atOffice(chat, text)) return true;
  // «Вы меня не поняли» второй раз подряд — зовём менеджера, а не пробуем снова
  if (await stumbledAgain(chat, text)) return true;
  // Просит скидку на выбранную модель — отвечает код, без ИИ (модель или даты неизвестны — сначала их выясняет ИИ)
  if (String(text).length <= 120 && asksDiscount(text) && chatLanguage(chat)) {
    const state = leadState(session);
    if ((state.model || state.focus) && validDates(state.dateFrom, state.dateTo) && await discountStart(chat, normalizeLanguage(chatLanguage(chat)), { text, state })) return true;
  }
  chat.unknown = null;
  chat.handed = false;
  const ok = await withAll(chat, text, (said) => leadTurn(chat, said, session));
  if (!ok) {
    if (!aiReady() || !noteStumble(chat.key, 'no_ai')) return false;
    await callHuman(chat, text);
    return true;
  }
  if (!ok.guarded) await passUnknown(chat, chat.inThread || null);
  return true;
}

/** ИИ написал «проверьте карточку ниже», «confirm the request below» — значит, карточка должна прийти сейчас */
const PROMISED_CARD = /(?<!\p{L})(?:(?:card|request|booking|details)(?!\p{L})[^.!?\n]{0,45}\bbelow|below[^.!?\n]{0,20}(?:card|request)|(?:карточк|заявк)\p{L}*[^.!?\n]{0,45}ниже|ниже[^.!?\n]{0,30}(?:карточк|заявк)|confirm the (?:request |booking )?card)/iu;
export const promisesCard = (text) => PROMISED_CARD.test(String(text || ''));

async function leadTurn(chat, text, session) {
  const current = chatLanguage(chat);
  const state = leadState(session);
  // Клиент видит заявку на подтверждение (или меню «откуда узнали») — ИИ знает об этом
  const awaitingConfirm = session?.step === 'confirm';
  // Бот спросил, как и когда нужна техника (доставка или самовывоз, время) — ждём ответ
  const awaitingWhen = session?.step === 'when';
  const sourceUnknown = !chatSourceKnown(chat.key);
  // Брони клиента, который пишет (роль «🤖 ИИ-бот»: только его — чат, номер, ник; без личных данных)
  const bookings = await clientBookings(chat).catch((err) => { console.error('Client bookings for the AI failed:', err.message); return undefined; });
  // О какой машине разговор сейчас («этот» = она): клиент ответил на её фото, назвал её, или бот рассказывал про неё
  const named = shownModelIn(text, session);
  const focusBefore = chat.repliedTo || named || state.focus || null;
  const ctx = { lang: current, text, wantedModel: wantedOf(chat.key)?.model || null, sourceUnknown, heardList: sourceUnknown ? heardList() : [], bookings, repliedTo: chat.repliedTo || null };
  // Модели, о которых говорит клиент, — первыми в списке свободных
  const prefer = [state.model, ctx.wantedModel, (await modelInText(text).catch(() => null))?.model];
  let found = await freeFor(state, prefer, { chat });
  // Нужная модель свободна только часть срока — комбо (решение владельца 22.12): ИИ предлагает его (intent «combo»)
  let combo = await comboFor(chat, state, prefer, found);
  let r = await careful(chat, (fix) => aiLeadTurn(chat, { ...ctx, state: { ...state, awaitingConfirm, awaitingWhen }, ...found, combo, fix }), { current, text });
  if (!r) { pauseLead(chat); return false; }
  if (r.guarded) { chat.lastIntent = 'guard'; return true; }
  const lang = adoptLanguage(chat, current, r.language, text);
  const { ui } = chat;
  chat.lastIntent = r.intent;
  // Чего бот не знал — в список «Бот не знал ответа» и сразу менеджеру (passUnknown)
  noteUnknown(chat, r.unknownQuestion, lang);
  // Второй раз подряд нечего добавить к прошлому ответу — дальше человек
  if (chat.stuck) { await callHuman(chat, text); return true; }
  await dayOffNotice(chat, lang);

  // Что стало известно: тип, даты, пожелания. Сменился тип или даты — выбор и показанное сначала
  const next = { ...state, step: 'ai', at: new Date().toISOString() };
  if (r.vehicleType) next.vehicleType = r.vehicleType;
  const dates = validDates(r.dateFrom, r.dateTo);
  if (dates) Object.assign(next, { dateFrom: dates.from, dateTo: dates.to });
  if (r.wishes) next.wishes = r.wishes;
  // Клиент сказал, как и когда нужна техника (на вопрос бота или сам) — в заявку
  // Заметка — менеджерам на языке группы, handoverClient — клиенту на его языке; «сегодня», «время не указано» — лишние
  const note = cleanWhen(r.handoverTime) || (awaitingWhen ? String(r.handoverTime || '').trim() : '');
  if (note) {
    // Место назвал раньше, теперь — только время: в заявке нужно и то и другое
    const when = joinWhen(state.handoverTime, note);
    const added = when !== note;
    const own = [String(text).trim(), added ? state.handoverOwn : ''].filter(Boolean).join(', ').slice(0, 300);
    Object.assign(next, { handover: r.handover || handoverKind(when) || state.handover || null, handoverTime: when,
      handoverClient: (added ? joinWhen(state.handoverClient, r.handoverClient) : cleanWhen(r.handoverClient)) || null,
      handoverOwn: awaitingWhen ? own : when === state.handoverTime ? state.handoverOwn || null : null });
  }
  const changed = next.vehicleType !== state.vehicleType || next.dateFrom !== state.dateFrom || next.dateTo !== state.dateTo;
  next.focus = focusBefore;
  if (changed) Object.assign(next, { model: null, shown: [], lastShown: [], focus: null, combo: null });
  if (next.vehicleType && validDates(next.dateFrom, next.dateTo)) markStage(chat.key, 'dates');

  if (r.intent === 'manager' || r.intent === 'offer_manager') {
    await managerTurn(chat, lang, r, next, { text });
    return true;
  }
  if (r.intent === 'restart') {
    db.saveSession(chat.key, { step: 'ai', at: next.at });
    await ui.send(r.reply ? ui.esc(r.reply) : t(lang, talking(chat.key) ? 'lead_ask' : 'lead_hello'));
    return true;
  }

  // Тип и даты только что стали известны (или сменились): проверяем наличие и спрашиваем ИИ снова, что показать
  if (changed && next.vehicleType && validDates(next.dateFrom, next.dateTo) && r.intent !== 'photos') {
    found = await freeFor(next, prefer, { chat });
    combo = await comboFor(chat, next, prefer, found);
    if (found.freeError) {
      // Наличие не проверить — заявку подберёт менеджер
      db.saveSession(chat.key, next);
      if (r.reply) await ui.send(ui.esc(r.reply));
      await finishLead(chat, lang, { ...next, model: null });
      return true;
    }
    const intro = r.reply && r.intent !== 'search' ? r.reply : '';
    const second = await careful(chat, (fix) => aiLeadTurn(chat, { ...ctx, lang, state: next, ...found, combo, justSearched: true, fix }), { current: lang, text });
    if (second?.guarded) return true;
    if (chat.stuck) { db.saveSession(chat.key, next); await callHuman(chat, text); return true; }
    if (!second) {
      // Второй ход не получился — обычный список моделей с ценами
      pauseLead(chat);
      if (intro) await ui.send(ui.esc(intro));
      await offerModels(chat, lang, { vehicleType: next.vehicleType, dateFrom: next.dateFrom, dateTo: next.dateTo });
      return true;
    }
    // Клиенту — один ответ: текст второго хода, а если он пустой — первого (иначе два похожих сообщения подряд)
    r = second.reply ? second : { ...second, reply: intro };
    if (r.intent === 'manager' || r.intent === 'offer_manager') {
      await managerTurn(chat, lang, r, next, { text });
      return true;
    }
  }

  // «Когда свободна модель?» — календарь этой модели на 60 дней, и ИИ отвечает ещё раз уже с датами
  if (r.intent === 'dates') {
    const md = r.model && aiAccess().calendar ? await modelFreeRanges(r.model, todayIso(), 60).catch((err) => { console.error('Model free dates failed:', err.message); return null; }) : null;
    const second = md ? await careful(chat, (fix) => aiLeadTurn(chat, { ...ctx, lang, state: next, ...found, combo, modelDates: md, fix }), { current: lang, text }) : null;
    if (second?.guarded) return true;
    if (chat.stuck) { db.saveSession(chat.key, next); await callHuman(chat, text); return true; }
    r = second && second.intent !== 'dates' ? (second.reply ? second : { ...second, reply: r.reply }) : { ...r, intent: 'answer' };
    if (r.intent === 'manager' || r.intent === 'offer_manager') {
      await managerTurn(chat, lang, r, next, { text });
      return true;
    }
  }

  // ИИ предлагает комбо — точный текст с кусками, ценами и вариантами 1 / 2 / 3 шлёт система
  if (r.intent === 'combo') {
    if (combo) {
      if (r.reply) await ui.send(ui.esc(r.reply));
      await offerCombo(chat, lang, { ...next, lead: true }, combo);
      return true;
    }
    r = { ...r, intent: 'answer' };
  }

  // Бот рассказал про одну из показанных машин (фото, календарь, ответ про неё) — «этот» теперь она
  if (['photos', 'dates'].includes(r.intent) && r.model) next.focus = r.model;
  else if (r.intent === 'answer' && !named && !chat.repliedTo) {
    const said = shownModelsIn(r.reply, next);
    if (said.length === 1) [next.focus] = said;
    else if (said.length > 1) next.focus = null;
  }

  const free = found.free || [];
  // Клиент берёт предложенное комбо, или ИИ пообещал карточку ниже: карточка уходит тем же ответом. Раньше бот писал
  // «подтвердите карточку ниже», а карточки не было, и клиент подтверждал снова и снова (02.01.2027)
  const plan = comboOf(next.combo);
  const inPlan = plan && !free.some((o) => same(o.model, r.model)) && (!r.model || same(r.model, plan.model) || plan.segments.some((x) => same(x.model, r.model)));
  const promised = promisesCard(r.reply);
  if (inPlan && !awaitingWhen && (r.intent === 'book' || promised)) {
    if (r.reply) await ui.send(ui.esc(r.reply));
    db.saveSession(chat.key, { ...next, step: 'combo' });
    await chooseCombo(chat, lang, 'yes');
    return true;
  }
  // Какую модель берёт клиент — по порядку botPick.js: фото, на которое ответил; название в его словах; модель, о которой
  // бот спросил только что; модель ИИ; машина, о которой шёл разговор. Непонятно — спрашиваем, а не угадываем
  if (r.intent === 'book' && !awaitingWhen) {
    const pick = decideModel({
      text, words: isPickWords(text), repliedTo: chat.repliedTo || null, known: free.map((o) => o.model), shown: next.lastShown?.length ? next.lastShown : shownOf(next),
      botSaid: lastBotText(chat, shownOf(next)), focus: state.focus || null, aiModel: r.model || null, chosen: state.model || null
    });
    if (pick?.ask) {
      console.log(`Client bot AI: ${chat.key} «${text.slice(0, 40)}» — several models in the talk, asking which one`);
      db.saveSession(chat.key, next);
      await askWhich(chat, lang, pick.ask);
      return true;
    }
    if (pick?.model && !same(pick.model, r.model)) {
      console.log(`Client bot AI: ${chat.key} «${text.slice(0, 40)}» → ${r.model || '—'}, taking ${pick.model} (${pick.why})`);
      db.saveSession(chat.key, next);
      await switchModel(chat, lang, next, pick.model);
      return true;
    }
  }
  // Ответ на «как и когда» — к подтверждению заявки (та же модель; другую — через «book» ниже)
  // (модель может быть пустой — «подберёт менеджер»)
  if (awaitingWhen && next.handoverTime && (r.intent === 'book' || !state.handoverTime || hasTime(r.handoverTime)) && !changed && (!r.model || same(r.model, session.model)) && !['show', 'search', 'photos'].includes(r.intent)) {
    await askConfirm(chat, lang, { ...next, model: session.model, estimateThb: session.estimateThb, freeUnits: session.freeUnits }, session.confirmPhone, session.confirmName, { reply: ui.esc(r.reply || '') });
    return true;
  }
  if ((r.intent === 'show' || r.intent === 'search') && free.length) return presentOptions(chat, lang, next, free, r);
  // Выбор модели; ответ на «откуда узнали» после выбора — тоже к заявке
  const answeredHeard = next.model && next.askedHeard && (r.heard || r.heardText) && r.intent !== 'show';
  if (r.intent === 'book' || answeredHeard) {
    const pick = free.find((o) => same(o.model, r.model || next.model));
    // Выбрали модель, свободную на все дни, — комбо больше не нужно
    if (pick || found.freeError) return bookModel(chat, lang, { ...next, combo: null }, pick || null, r);
  }
  if (r.intent === 'photos' && r.model) return morePhotos(chat, lang, next, r);
  if (promised && !awaitingWhen && !awaitingConfirm && next.model) {
    const pick = free.find((o) => same(o.model, next.model));
    if (pick) return bookModel(chat, lang, { ...next, combo: null }, pick, r);
  }
  // Ответили на вопрос, а бот ждёт «как и когда» — вопрос остаётся (ИИ задал его снова в ответе)
  if (awaitingWhen && !changed) {
    db.saveSession(chat.key, { ...next, step: 'when', model: session.model, estimateThb: session.estimateThb, freeUnits: session.freeUnits });
    if (r.reply) await ui.send(ui.esc(r.reply));
    else await askWhen(chat, lang, { ...session, ...next, model: session.model }, session.confirmPhone, session.confirmName);
    return true;
  }
  // Ответили на вопрос, а заявка ждёт подтверждения — снова «Всё верно?» с кнопками
  if (awaitingConfirm && session.model && !changed) {
    await askConfirm(chat, lang, { ...session, ...next, model: session.model, estimateThb: session.estimateThb, freeUnits: session.freeUnits }, session.confirmPhone, session.confirmName, { reply: ui.esc(r.reply || '') });
    return true;
  }
  // Ответили на вопрос при предложенном комбо — номера 1 / 2 / 3 действуют дальше
  if (session?.step === 'combo' && !changed && comboOf(next.combo)) next.step = 'combo';
  db.saveSession(chat.key, next);
  // Пустой ответ ИИ (модель не из списка и т. п.) — клиент без ответа не остаётся
  if (r.reply) await ui.send(ui.esc(r.reply));
  else if (free.length) await ui.send(t(lang, 'pick_more'));
  else if (next.vehicleType && !next.dateFrom) await ui.send(t(lang, 'ask_dates', { example: ui.b(DATE_EXAMPLE) }));
  else await ui.send(t(lang, 'lead_ask'));
  return true;
}

/**
 * WhatsApp: у клиента открытый вопрос у менеджеров, а разговор ведёт ИИ — консультация продолжается
 * (подбор, фото, бронь: вопрос станет заявкой на бронь). false — ИИ не ведёт разговор или не смог.
 * Ответ: { intent } — что сделал бот (manager — клиент ждёт человека).
 */
export async function leadInThread(chat, text, thread) {
  if (!leadOn(chat) || !String(text || '').trim()) return false;
  const session = db.getSession(chat.key);
  chat.lastIntent = null;
  chat.inThread = thread || null;
  const ok = await aiLead(chat, text, session && leadStep(session) ? session : null);
  return ok ? { intent: chat.lastIntent || 'answer', guarded: chat.lastIntent === 'guard' } : false;
}

/** 2–3 варианта: каждый — фото с моделью, суммой за срок, ценой за день, залогом и фразой ИИ */
async function presentOptions(chat, lang, state, free, r) {
  const { ui } = chat;
  let picks = [];
  for (const o of r.options) {
    const f = free.find((x) => same(x.model, o.model));
    if (f && !picks.some((p) => p.f === f)) picks.push({ f, pitch: o.pitch });
  }
  if (!picks.length) picks = free.slice(0, 3).map((f) => ({ f, pitch: '' }));
  picks = picks.slice(0, 3);
  markStage(chat.key, 'dates');
  markStage(chat.key, 'options');
  const shown = [...new Set([...(state.shown || []), ...picks.map((p) => p.f.model)])];
  db.saveSession(chat.key, { ...state, shown, lastShown: picks.map((p) => p.f.model), focus: null });
  // WhatsApp без кнопок: фото с номерами 1️⃣ 2️⃣ 3️⃣ — цифра, название или ответ на фото дают точный выбор
  const numbered = Boolean(ui.textChoices) && picks.length > 1;

  if (r.reply) await ui.send(ui.esc(r.reply));
  for (const [i, { f, pitch }] of picks.entries()) {
    const caption = [
      `${numbered ? `${PICK_KEYCAPS[i]} ` : ''}${ui.b(f.model)}`,
      f.total ? t(lang, 'card_price', { total: formatThb(f.total), days: f.days, perDay: formatThb(f.perDay) }) : t(lang, 'price_unknown'),
      f.deposit ? t(lang, 'card_deposit', { sum: formatThb(f.deposit) }) : '',
      pitch ? ui.esc(pitch) : ''
    ].filter(Boolean).join('\n');
    if (ui.photo) {
      const photo = ui.photos ? await modelPhoto(f.model) : null;
      // В кнопке — сама модель (не номер в списке: после «покажи ещё» номера сдвигаются); Telegram — до 64 байт
      const id = Buffer.byteLength(`pick:${f.model}`) <= 64 ? `pick:${f.model}` : `pick:${i}`;
      await ui.photo(photo, caption, { button: { id, title: t(lang, 'want_this') } });
    } else await ui.send(caption);
  }
  const outro = r.outro ? ui.esc(r.outro) : t(lang, 'pick_more');
  if (!numbered) {
    await ui.send(outro);
    return true;
  }
  await ui.send(`${outro}\n${t(lang, 'pick_reply_hint', { nums: orList(lang, picks.map((_, i) => String(i + 1))) })}`);
  ui.pickSet?.(picks.map((p) => p.f.model));
  return true;
}

/** Ещё фото модели (галерея сайта; нет — карточка) */
async function morePhotos(chat, lang, state, r) {
  const { ui } = chat;
  db.saveSession(chat.key, state);
  if (r.reply) await ui.send(ui.esc(r.reply));
  let photos = ui.photos ? await moreModelPhotos(r.model, 3) : [];
  if (!photos.length && ui.photos) photos = [await modelPhoto(r.model)].filter(Boolean);
  for (const photo of photos) await ui.photo(photo, ui.b(r.model));
  if (!photos.length) await ui.send(t(lang, 'no_photos'));
  return true;
}

/** Ответ «откуда узнали» от ИИ (ключ из списка + слова клиента) → источник для «Маркетинга» */
function heardFromAi(r) {
  if (!r.heard && !r.heardText) return null;
  const key = heardOptions().some((o) => o.key === r.heard) ? r.heard : 'other';
  return resolveHeard(key, r.heardText || r.heard);
}

/**
 * Клиент выбрал модель (словами или кнопкой «Хочу этот») — заявка на подтверждение клиенту.
 * Сам сказал, откуда узнал о нас, — запоминаем (спрашивать не будем)
 */
async function bookModel(chat, lang, state, pick, r) {
  const { ui } = chat;
  const next = {
    ...state,
    step: 'ai',
    model: pick?.model || null,
    estimateThb: pick?.total || null,
    freeUnits: pick?.plates?.join(', ') || null
  };
  if (next.model) markStage(chat.key, 'model');
  const heard = r ? heardFromAi(r) : null;
  if (heard) {
    rememberHeard(chat.key, heard);
    Object.assign(next, { heardCode: heard.code, heardText: heard.code ? null : heard.text });
  }
  // «Откуда узнали» здесь не спрашиваем — последним вопросом после заявки (askHeardAfter)
  await askConfirm(chat, lang, next, chat.phone || null, chat.name, { reply: ui.esc(r?.reply || '') });
  // true обязательно: иначе aiLead вернёт пустое и обычный бот снова покажет список моделей
  return true;
}

/** Автопилот решил за человека (скидка) — разговор сразу идёт к оформлению этой модели */
export function continueBooking(chat, lang, state, said) {
  const { ui } = chat;
  return askConfirm(chat, lang, { ...state, step: 'ai' }, chat.phone || state.confirmPhone || null, chat.name || state.confirmName || null, { reply: ui.esc(said) });
}

/** Заявка менеджерам — после подтверждения клиента (телефон не спрашиваем: в WhatsApp он известен, в Telegram — ник и чат в портале) */
function finishLead(chat, lang, state) {
  return askConfirm(chat, lang, state, chat.phone || null);
}

/** Кнопка «Хочу этот» под фото (Telegram): в кнопке — модель; у старых кнопок номер — тогда модель из подписи под фото */
const PICK_STEPS = new Set(['ai', 'heard', 'heard_agent', 'heard_other', 'when', 'confirm']);
/** Сейчас можно выбрать показанную модель: идёт подбор (тип и даты известны) */
function pickable(session) {
  return Boolean(session && PICK_STEPS.has(session.step) && session.vehicleType && validDates(session.dateFrom, session.dateTo));
}
async function pickShown(chat, lang, value) {
  let session = db.getSession(chat.key);
  await chat.ui.ack();
  let model = value;
  if (/^\d+$/.test(String(value))) {
    const caption = String(chat.ui.pressedText?.() || '').split('\n')[0].trim();
    model = shownModelIn(caption, session) || (caption ? (await modelInText(caption).catch(() => null))?.model : session?.lastShown?.[Number(value)]) || null;
  }
  if (!model) return startFlow(chat);
  if (!pickable(session)) {
    // Кнопка под старым фото: заявка уже есть — те же даты (бот предложит заменить или добавить); нет — спрашиваем даты
    const open = await openRequestOf(whoOfChat(chat)).catch(() => null);
    if (!open || open.kind === 'question' || !validDates(open.date_from, open.date_to)) return askModelDates(chat, lang, session, model);
    if (same(open.model, model)) return chat.ui.send(t(lang, 'request_exists', { id: open.id, what: openLine(lang, chat.ui, open) }));
    session = { step: 'ai', vehicleType: open.vehicle_type, dateFrom: open.date_from, dateTo: open.date_to, at: new Date().toISOString() };
  }
  // Эта модель уже выбрана, бот ждёт ответа: второе нажатие подряд — молча, позже — тот же вопрос
  if (same(session.model, model) && ['when', 'confirm'].includes(session.step)) {
    if (Date.now() - Date.parse(session.at || 0) < 60000) return undefined;
    return (session.step === 'when' ? askWhen : askConfirm)(chat, lang, session, session.confirmPhone, session.confirmName);
  }
  return switchModel(chat, lang, session, model);
}

async function chooseLanguage(chat, code) {
  if (!LANGUAGES[code]) return chat.ui.ack();
  const back = db.getSession(chat.key)?.back || null;
  db.setChatLanguage(chat.key, code);
  await chat.ui.ack();
  await chat.ui.closeChoices(LANGUAGES[code].title);
  // Открытая заявка — не здороваемся заново: язык сменён, заявка у менеджера
  const open = await openRequestOf(whoOfChat(chat)).catch((err) => { console.error(`Open request of ${chat.key} not checked:`, err.message); return null; });
  if (open) {
    if (back) db.saveSession(chat.key, back);
    else if (leadOn(chat)) db.saveSession(chat.key, { step: 'ai', at: new Date().toISOString() });
    else db.clearSession(chat.key);
    return chat.ui.send(t(code, 'lang_open', { lang: LANGUAGES[code].title, id: open.id }));
  }
  // Сменил язык посреди разговора — продолжаем с того же места
  if (back) {
    db.saveSession(chat.key, back);
    return chat.ui.send(t(code, 'lang_continue', { lang: LANGUAGES[code].title }));
  }
  return startFlow(chat);
}

async function chooseType(chat, lang, vehicleType) {
  if (!VEHICLE_TYPES[vehicleType]) return chat.ui.ack();

  // Даты клиент уже назвал (понял ИИ) — сразу свободные модели
  const known = db.getSession(chat.key);
  if (known?.step === 'type' && validDates(known.dateFrom, known.dateTo)) {
    await chat.ui.ack();
    await chat.ui.closeChoices(t(lang, 'you_chose', { what: t(lang, `type_${vehicleType}`) }));
    return offerModels(chat, lang, { vehicleType, dateFrom: known.dateFrom, dateTo: known.dateTo });
  }
  db.saveSession(chat.key, { step: 'dates', vehicleType });
  await chat.ui.ack();
  await chat.ui.closeChoices(t(lang, 'you_chose', { what: t(lang, `type_${vehicleType}`) }));
  await askText(chat, lang, t(lang, 'ask_dates', { example: chat.ui.b(DATE_EXAMPLE) }));
}

async function chooseModel(chat, lang, value) {
  const session = db.getSession(chat.key);
  if (!session || session.step !== 'model') {
    await chat.ui.ack();
    return startFlow(chat);
  }

  const option = value === 'any' ? null : session.options?.[Number(value)];
  if (value !== 'any' && !option) return chat.ui.ack();

  const next = {
    ...session,
    options: undefined,
    model: option?.model || null,
    estimateThb: option?.total || null,
    freeUnits: option?.combo ? comboPlates(option.combo) : option?.plates?.join(', ') || null,
    // Комбо (нужная модель + замена) или обычный выбор
    combo: option?.combo || null
  };
  await chat.ui.ack();
  if (option) markStage(chat.key, 'model');
  await chat.ui.closeChoices(option ? t(lang, 'you_chose', { what: chat.ui.b(option.model) }) : t(lang, 'help_ok'));
  return afterModel(chat, lang, next);
}

/** Нажатие кнопки или выбор в списке: lang:<код>, type:<тип>, model:<номер|any>, heard:<ответ>, pick:<модель>,
 * when:<delivery|pickup>, confirm:<yes|edit|replace|another>, manager:1, back:1 */
export async function handleClientChoice(chat, action, value) {
  noteBotChat(chat);
  if (action === 'lang') return chooseLanguage(chat, value);
  // Ответ на вопрос бота по тихой заявке «аренда ещё актуальна?» (requestFollowup.js)
  if (action === 'fu') return followupChoice(chat, value);
  // Способ оплаты (автопилот)
  if (action === 'pay') return dealChoice(chat, value);

  const lang = chatLanguage(chat);
  if (!lang) return askLanguage(chat);

  if (action === 'type') return chooseType(chat, lang, value);
  if (action === 'model') return chooseModel(chat, lang, value);
  if (action === 'combo') return chooseCombo(chat, normalizeLanguage(lang), value, { button: true });
  if (action === 'heard') return chooseHeard(chat, lang, value);
  if (action === 'pick') return pickShown(chat, lang, value);
  if (action === 'when') return chooseWhen(chat, normalizeLanguage(lang), value);
  if (action === 'confirm') return confirmChoice(chat, normalizeLanguage(lang), value, { button: true });
  if (action === 'back') {
    await chat.ui.ack();
    await chat.ui.closeChoices();
    return goBack(chat, lang, db.getSession(chat.key));
  }
  if (action === 'manager' && chat.onManager) {
    db.clearSession(chat.key);
    logHandoff(chat.key, 'client_asked', 'now');
    return chat.onManager(lang, { note: noteWithQuestions('', chat.key) });
  }
  return chat.ui.ack();
}
