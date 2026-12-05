/**
 * ============================================================================
 * Диалог с клиентом — общий для Telegram и WhatsApp
 * ============================================================================
 * Шаги: язык (EN / RU / TH / ZH, запоминается для чата) → тип техники →
 * даты → свободные модели с ценами → телефон (только в Telegram; в WhatsApp
 * номер уже известен) → заявка в рабочую группу и в Google-таблицу.
 *
 * Канал передаётся объектом chat:
 *   { channel, key (ключ сессии), id (куда отвечать), name, phone, ui }
 * где ui умеет: b(), esc(), send(), choices(), askPhone(), ack(),
 * closeChoices(), restartHint(lang).
 * ============================================================================
 */

import * as db from './db.js';
import { VEHICLE_TYPES, formatShortDate, formatThb, rentalDays } from './format.js';
import { parseDateRange } from './dates.js';
import { findAvailableModels, sheetsEnabled, wantedModelOffer, modelInText } from './fleet.js';
import { publishRequest } from './staff.js';
import { rememberChatRef, chatRefOf, chatSourceKnown, heardOptions, resolveHeard, rememberHeard } from './marketing.js';
import { LANGUAGES, LANGUAGE_PROMPT, LANGUAGE_LIST_BUTTON, normalizeLanguage, t } from './i18n.js';
import { noteBotChat } from './gameLive.js';
import { aiTurn, aiWanted, validDates } from './botAi.js';

// В списке WhatsApp максимум 10 строк: 9 моделей + «Помогите выбрать»
const MAX_MODEL_OPTIONS = 9;
const RESTART_WORDS = ['/start', 'start', 'старт', 'меню', 'menu', 'начать', 'เมนู', '菜单'];
const LANGUAGE_WORDS = ['/lang', 'lang', 'language', 'язык', 'ภาษา', '语言'];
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
const scriptLang = (text) => (/[Ѐ-ӿ]/.test(text) ? 'ru' : /[฀-๿]/.test(text) ? 'th' : /[一-鿿]/.test(text) ? 'zh' : /[a-z]{2,}\s+[a-z]{2,}/i.test(text) ? 'en' : null);
async function rememberWanted(chat, text) {
  if (String(text || '').length < 8) return;
  const found = await modelInText(text).catch(() => null);
  if (found) wanted.set(chat.key, { ...found, at: Date.now() });
}
const dm = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
const rangesText = (ranges) => ranges.map((r) => (r.from === r.to ? dm(r.from) : `${dm(r.from)}–${dm(r.to)}`)).join(', ');

function typeOptions(lang, chat) {
  const list = Object.keys(VEHICLE_TYPES).map((type) => ({ id: `type:${type}`, title: t(lang, `type_${type}`) }));
  // WhatsApp компании: постоянным клиентам (продлить, вопрос) — сразу к менеджеру
  if (chat?.managerOption) list.push({ id: 'manager:1', title: t(lang, 'talk_manager') });
  return list;
}

function firstWord(text) {
  return String(text || '').trim().toLowerCase().split(/\s|@/)[0];
}

/** «меню», «start»… — клиент просит начать заново */
export function isRestartText(text) {
  return RESTART_WORDS.includes(firstWord(text));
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

async function askLanguage(chat) {
  db.saveSession(chat.key, { step: 'lang' });
  await chat.ui.choices(LANGUAGE_PROMPT, LANGUAGE_OPTIONS, { listButton: LANGUAGE_LIST_BUTTON, sectionTitle: 'Languages' });
}

/** Начало диалога: язык спрашиваем один раз, дальше он запомнен для этого чата */
async function startFlow(chat) {
  const lang = chatLanguage(chat);
  if (!lang) return askLanguage(chat);
  db.saveSession(chat.key, { step: 'type' });
  // Пришёл с сайта с моделью — напомним её; нет — подскажем сайт, где фото и свободные даты
  const w = wantedOf(chat.key);
  const [hello, ...rest] = t(lang, 'greeting').split('\n\n');
  const hint = w ? t(lang, 'from_site', { model: chat.ui.b(w.model) }) : t(lang, 'site_hint');
  await chat.ui.choices([hello, hint, ...rest].join('\n\n'), withLanguage(lang, typeOptions(lang, chat)));
}

function askPhone(chat, lang) {
  return chat.ui.askPhone(t(lang, 'ask_phone'), t(lang, 'phone_button'), t(lang, 'back'));
}

/** Шаг назад: тип → язык, даты → тип, модели → даты, «откуда узнали» → модели или даты… */
async function goBack(chat, lang, session) {
  switch (session?.step) {
    case 'type': return askLanguage(chat);
    case 'dates': return startFlow(chat);
    case 'model': return askDates(chat, lang, session);
    case 'heard': return session.modelShown ? offerModels(chat, lang, session) : askDates(chat, lang, session);
    case 'heard_agent':
    case 'heard_other': return askHeard(chat, lang, session);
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

/** Ответ записан — дальше телефон или сразу заявка */
async function afterHeard(chat, lang, session, answer) {
  rememberHeard(chat.key, answer);
  return afterModel(chat, lang, { ...session, heardCode: answer.code, heardText: answer.code ? null : answer.text, heardAsked: true });
}

async function chooseHeard(chat, lang, key) {
  const session = db.getSession(chat.key);
  if (!session || session.step !== 'heard') { await chat.ui.ack(); return startFlow(chat); }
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

function afterModel(chat, lang, session) {
  if (!session.heardAsked && !chatSourceKnown(chat.key)) return askHeard(chat, lang, session);
  if (chat.phone) return finishRequest(chat, lang, session, chat.phone);
  db.saveSession(chat.key, { ...session, step: 'contact' });
  return askPhone(chat, lang);
}

/**
 * После дат показываем свободные модели. Если таблица не подключена или
 * недоступна — заявку подберёт менеджер.
 */
async function offerModels(chat, lang, session) {
  const { ui } = chat;
  let options = [];
  if (sheetsEnabled) {
    try {
      options = (await findAvailableModels(session.vehicleType, session.dateFrom, session.dateTo)).slice(0, MAX_MODEL_OPTIONS);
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
      const isWanted = (o) => o.model.toLowerCase() === w.model.toLowerCase();
      if (offer.fully && options.some(isWanted)) {
        options = [...options.filter(isWanted), ...options.filter((o) => !isWanted(o))];
        note = t(lang, 'wanted_full', { model: ui.b(w.model) });
      } else {
        const rank = new Map(offer.similar.map((o, i) => [o.model, i]));
        options = options.filter((o) => !isWanted(o)).sort((a, b) => (rank.get(a.model) ?? 99) - (rank.get(b.model) ?? 99)).slice(0, MAX_MODEL_OPTIONS - 1);
        if (offer.partial) {
          const free = rangesText(offer.ranges);
          note = t(lang, 'wanted_partial', { model: ui.b(w.model), free, n: offer.freeDays, days: offer.days });
          // В заявке менеджеру: модель, когда она свободна, и что на остальные дни нужна замена
          partial = { model: `${w.model} (свободна ${free}; на остальные дни — замена)`, title: t(lang, 'wanted_choice', { model: w.model }), description: t(lang, 'wanted_choice_note', { free }) };
        } else note = t(lang, 'wanted_busy', { model: ui.b(w.model) });
      }
    } catch (err) {
      console.error('Wanted model check failed:', err.message);
    }
  }

  if (options.length === 0 && !partial) {
    await ui.send(`${note ? `${note}\n\n` : ''}${t(lang, 'none_available', { period })}`);
    return afterModel(chat, lang, session);
  }

  const offered = [...(partial ? [{ model: partial.model, total: null, plates: [] }] : []), ...options.map((o) => ({ model: o.model, total: o.price?.total || null, plates: o.freePlates }))];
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

async function finishRequest(chat, lang, session, phone, name = chat.name) {
  const request = db.createRequest({
    channel: chat.channel,
    clientChatId: chat.id,
    clientName: name,
    clientPhone: phone,
    vehicleType: session.vehicleType,
    dateFrom: session.dateFrom,
    dateTo: session.dateTo,
    model: session.model,
    estimateThb: session.estimateThb,
    freeUnits: session.freeUnits,
    lang,
    sourceRef: chatRefOf(chat.key) || session.heardCode || null,
    heardFrom: session.heardText || null
  });
  db.clearSession(chat.key);

  const { ui } = chat;
  const typeLabel = t(lang, `type_${request.vehicle_type}`);
  const what = request.model ? `${typeLabel} ${ui.esc(request.model)}` : typeLabel;
  const period = `${formatShortDate(request.date_from)} – ${formatShortDate(request.date_to)}`;
  await ui.send(
    `✅ ${ui.b(t(lang, 'request_title', { id: request.id }))}\n` +
      `${t(lang, 'request_summary', { what, period, days: rentalDays(request.date_from, request.date_to) })}\n\n` +
      t(lang, 'request_next', { restart: ui.restartHint(lang) }),
    { removeKeyboard: true }
  );

  await chat.afterRequest?.(request);
  await publishRequest(request);
}

/**
 * Текст от клиента. contact — номер, присланный кнопкой «Отправить мой
 * номер» в Telegram: { phone, name }.
 */
export async function handleClientText(chat, text, contact = null) {
  noteBotChat(chat);
  // Код источника из ссылки на бота («/start ref_КОД», «[ref:КОД]») — для вкладки «Маркетинг»
  try { rememberChatRef(chat.key, text); } catch (err) { console.error('Chat ref failed:', err.message); }
  await rememberWanted(chat, text);
  const word = firstWord(text);
  if (LANGUAGE_WORDS.includes(word)) return askLanguage(chat);

  const session = db.getSession(chat.key);
  if (session?.step === 'lang') {
    const code = languageFromText(text);
    if (code) return chooseLanguage(chat, code);
    // Написал не язык, а вопрос («Hi, need a scooter for a week») — ИИ поймёт язык и ответит
    if (await tryAi(chat, text, session)) return undefined;
    return askLanguage(chat);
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

    case 'heard':
      return askHeard(chat, lang, session);

    case 'heard_agent':
    case 'heard_other':
      if (!String(text || '').trim()) return askText(chat, lang, t(lang, session.step === 'heard_agent' ? 'ask_heard_agent' : 'ask_heard_other'));
      return afterHeard(chat, lang, session, resolveHeard(session.step === 'heard_agent' ? 'agent' : 'other', text));

    case 'contact': {
      const phone = contact?.phone || extractPhone(text);
      if (!phone) return askPhone(chat, lang);
      return finishRequest(chat, lang, session, phone, contact?.name || chat.name);
    }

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
  const current = chatLanguage(chat);
  const r = await aiTurn(chat, { session, lang: current, text, thread });
  if (!r) return false;
  // Язык: не выбран — берём язык сообщения; клиент перешёл на другой язык — продолжаем на нём
  let lang = normalizeLanguage(current || r.language);
  if (!current || (r.language !== current && scriptLang(text) === r.language)) {
    db.setChatLanguage(chat.key, r.language);
    lang = r.language;
  }
  const { ui } = chat;
  const reply = r.reply ? ui.esc(r.reply) : '';
  const base = session?.step === 'lang' ? null : session;

  if (r.intent === 'manager') {
    // Обращение уже у менеджеров: сообщение клиента они видят в группе — новый вопрос не нужен
    if (thread) {
      await ui.send(reply || t(lang, 'forwarded'));
      return r;
    }
    db.clearSession(chat.key);
    if (chat.onManager) await chat.onManager(lang, { reply, note: r.managerNote });
    else {
      // Telegram: вопрос менеджеру — карточкой в рабочую группу, как в WhatsApp
      const question = db.createRequest({
        channel: chat.channel, kind: 'question', clientChatId: chat.id, clientName: chat.name, clientPhone: chat.phone || null,
        lang, sourceRef: chatRefOf(chat.key) || null, comment: r.managerNote || null
      });
      await ui.send(reply || t(lang, 'manager_soon'));
      await publishRequest(question).catch((err) => console.error(`Question #${question.id}: publishing failed:`, err.message));
    }
    return r;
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
  else {
    db.saveSession(chat.key, { ...(base?.step === 'type' ? base : {}), step: 'type' });
    await ui.choices(reply, withLanguage(lang, typeOptions(lang, chat)));
  }
  return r;
}

async function chooseLanguage(chat, code) {
  if (!LANGUAGES[code]) return chat.ui.ack();
  db.setChatLanguage(chat.key, code);
  await chat.ui.ack();
  await chat.ui.closeChoices(LANGUAGES[code].title);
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
    freeUnits: option?.plates?.join(', ') || null
  };
  await chat.ui.ack();
  await chat.ui.closeChoices(option ? t(lang, 'you_chose', { what: chat.ui.b(option.model) }) : t(lang, 'help_ok'));
  return afterModel(chat, lang, next);
}

/** Нажатие кнопки или выбор в списке: lang:<код>, type:<тип>, model:<номер|any>, heard:<ответ>, manager:1, back:1 */
export async function handleClientChoice(chat, action, value) {
  noteBotChat(chat);
  if (action === 'lang') return chooseLanguage(chat, value);

  const lang = chatLanguage(chat);
  if (!lang) return askLanguage(chat);

  if (action === 'type') return chooseType(chat, lang, value);
  if (action === 'model') return chooseModel(chat, lang, value);
  if (action === 'heard') return chooseHeard(chat, lang, value);
  if (action === 'back') {
    await chat.ui.ack();
    await chat.ui.closeChoices();
    return goBack(chat, lang, db.getSession(chat.key));
  }
  if (action === 'manager' && chat.onManager) {
    db.clearSession(chat.key);
    return chat.onManager(lang);
  }
  return chat.ui.ack();
}
