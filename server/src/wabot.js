/**
 * ============================================================================
 * WhatsApp-бот для клиентов: связь с контейнером wabot
 * ============================================================================
 * Номер компании подключён в wabot как «связанное устройство». Здесь:
 *   - входящие от клиентов → общий диалог (client.js), ответ — через wabot;
 *   - заявка → карточкой в выбранную рабочую группу WhatsApp; сотрудник
 *     отвечает на неё «+» — заявка его (или «-» — не может);
 *   - бот отвечает всегда: если у клиента открытая заявка или вопрос
 *     («Связаться с менеджером» — тоже карточка в группе), бот говорит, кто
 *     ей занимается (когда это новость), и пересылает сообщение клиента
 *     с вложениями в рабочую группу; новая заявка — «старт» или «0».
 * Режимы: off — бот молчит; test — отвечает только тестовым номерам;
 * on — всем, кто написал (и сотрудникам тоже — так проще проверять).
 *
 * Внутренний API (порт 3001, общий секрет):
 *   POST /internal/wabot/status   { connected, status, me, groupId, members, … }
 *   POST /internal/wabot/message  { kind: client | manual | group, … }
 *   POST /internal/wabot/delivered { ids } — сообщения дошли до клиентов
 * Сайт сотрудников («Маркетинг» → «Офис» → WhatsApp-бот):
 *   GET  /api/staff/wabot, POST /api/staff/wabot/{settings,config,pair,logout}
 * ============================================================================
 */

import { autopilotLeads, AUTO_ID } from './apDealStore.js';
import { dealReply } from './apDeal.js';
import { clientCashReply } from './apClientCash.js';
import { returnReply } from './apReturns.js';
import { clientFile } from './apContract.js';
import { discountReply } from './apDiscount.js';
import { digits } from './util.js';
import { routeOf, onWork, isWork, lineKey, workLine } from './waLine.js';
import { config } from './config.js';
import { HttpError, sendJson, readJson } from './http.js';
import { can, roleOf } from './roles.js';
import * as db from './db.js';
import { accidentAnswer, handleClientText, handleClientChoice, isRestartText, isCommandText, answerInThread, tWork, hoursNote, withHours, modelOfCaption, pickByReply, staffTestCommand, pendingReply, leadInThread, askHeardAfterQuestion, heardStep } from './client.js';
import { collectBurst, flushBurst, absorbBurst } from './burst.js';
import { alike, REPEAT_MS } from './botOutgoing.js';
import { keepIncoming, doneIncoming, workOn, tooLate, lateIncoming } from './inbox.js';
import { noReplyNeeded } from './thanksText.js';
import { aiReady, aiLeads } from './botAi.js';
import { linkUnknown } from './botHandoff.js';
import { wabotUi, pickChoice, numberOf, menuWaits, clearChoices } from './channels/wabot.js';
import { formatStaffRequest, formatShortDate, escapeHtml } from './format.js';
import { t, normalizeLanguage } from './i18n.js';
import { g, useRequestsLang } from './groupTexts.js';
import { logClientIn, logOut, heldBy, waKey, noteTranscript, attachImageLater, botPhotoCaption, markDelivered, messagesOf } from './botChats.js';
import { staffDirect } from './apStaff.js';
import { guardIntake, guardStops, guardTranscript } from './botGuard.js';
import { sttConfigured, transcribe } from './stt.js';
import { staffPhones } from './staffUsers.js';
import { observerGroup, observerFinanceGroup } from './journal/observer.js';
import { count, timed } from './metrics.js';
import { marketingSettings, saveSettings as saveMarketingSettings, chatRefOf, rememberChatAd, hasSourceMark } from './marketing.js';
import { onRequestTaken, refreshStaffMessage, getStaffChatId, sendToStaffGroup, publishRequest } from './staff.js';
import { questionToOpen, botNote } from './requestMerge.js';
import { chatLead, clientWaits, untakenNew } from './leadRoute.js';
import { senderOf, markRequestSender, clientTestOf, sameMode, isTestRequest, isBareNumber } from './staffSender.js';
import { enqueueReport, drainOutbox, waitsForBot, outboxSize } from './waOutbox.js';
import { followupText } from './requestFollowup.js';

export const wabotConfigured = Boolean(config.internal.secret);
const STALE_MS = 6 * 60 * 1000;
// Заявка «открыта» (бот говорит её статус и пересылает сообщения клиента): новая или взятая за 3 дня
const OPEN_DAYS = 3;


const MODES = ['off', 'test', 'on'];

const status = {
  connected: false, status: null, me: null, groupId: null, groupSubject: null,
  members: new Set(), lastSeenAt: null, lastInboundAt: null, today: null, undecrypted: [],
  // Не на связи: причина обрыва, неудачных входов подряд, какой версией входит (wabot/src/reconnect.js)
  down: null
};


/* ---------------------------------------------------------- Настройки */

/** Идентификатор группы WhatsApp («…@g.us») или null */
const validGroup = (id) => (typeof id === 'string' && /^[\w.-]+@g\.us$/.test(id) ? id : null);

const REQUEST_LANGS = ['en', 'ru'];

export function wabotSettings() {
  let saved = {};
  try { saved = JSON.parse(db.getSetting('wabot_settings') || '{}') || {}; } catch { /* по умолчанию */ }
  return {
    mode: MODES.includes(saved.mode) ? saved.mode : 'off',
    testNumbers: Array.isArray(saved.testNumbers) ? saved.testNumbers : [],
    // Заявки и в Telegram-группу (по умолчанию — только в WhatsApp-группу)
    telegramCopy: saved.telegramCopy === true,
    // События парка (ручной статус в портале) → рабочая группа, которую читает наблюдатель.
    // Пишет этот же номер (бот для клиентов); отдельный номер — позже, отдельным ботом
    eventsGroup: validGroup(saved.eventsGroup),
    // Деньги из портала (расходы, приходы, залоги, выплаты, предоплаты) → группа бухгалтера;
    // не выбрана — как раньше, в рабочую группу
    financeGroup: validGroup(saved.financeGroup),
    // Язык сообщений о заявках для менеджеров (карточки, «взял / не могу», сообщения клиента,
    // заметка ИИ): по умолчанию английский — менеджеры говорят по-английски
    requestsLang: REQUEST_LANGS.includes(saved.requestsLang) ? saved.requestsLang : 'en'
  };
}
useRequestsLang(() => wabotSettings().requestsLang);


export function saveWabotSettings(input) {
  const cur = wabotSettings();
  const mode = MODES.includes(input.mode) ? input.mode : cur.mode;
  const testNumbers = input.testNumbers === undefined ? cur.testNumbers
    : [...new Set(String(input.testNumbers).split(/[,;\n]+/).map(digits).filter((n) => n.length >= 8 && n.length <= 15))].slice(0, 20);
  const telegramCopy = typeof input.telegramCopy === 'boolean' ? input.telegramCopy : cur.telegramCopy;
  const eventsGroup = input.eventsGroup !== undefined ? validGroup(input.eventsGroup) : cur.eventsGroup;
  const financeGroup = input.financeGroup !== undefined ? validGroup(input.financeGroup) : cur.financeGroup;
  const requestsLang = REQUEST_LANGS.includes(input.requestsLang) ? input.requestsLang : cur.requestsLang;
  db.setSetting('wabot_settings', JSON.stringify({ mode, testNumbers, telegramCopy, eventsGroup, financeGroup, requestsLang }));
  // «Маркетинг»: отвечает ли бот в WhatsApp — по этому режиму
  saveMarketingSettings({ bots: { wa: mode === 'on' } });
  return { mode, testNumbers, telegramCopy, eventsGroup, financeGroup, requestsLang };
}

/**
 * Отчёт портала в группу: текст, следом фото (с подписью — меткой портала, если она дана).
 * Бот не на связи — отчёт ждёт в очереди и уходит после подключения (waOutbox.js): 'queued'
 */
async function postToGroup(group, text, images = [], caption = null) {
  if (!group) return { status: 'off' };
  try {
    const id = (await wabotCall('POST', '/send', { to: group, text })).id;
    // Фото операции — следом за отчётом, как присылают менеджеры (не ждём: их может быть много)
    if (images.length) sendImagesTo(group, images, caption).catch(() => null);
    return { status: 'sent', id, images: images.length };
  } catch (err) {
    const code = err.code || err.message;
    if (waitsForBot(code)) {
      enqueueReport(group, text, images.length);
      console.error(`Portal report to a WhatsApp group queued: the bot is offline (${code})`);
      return { status: 'queued', error: code };
    }
    console.error('Portal report to a WhatsApp group failed:', code);
    return { status: 'failed', error: code };
  }
}

/**
 * Событие парка (ручной статус в портале) — в рабочую группу текстом отчёта.
 * { status: 'sent' | 'queued' | 'off' | 'failed', id?, error? }
 */
export function postFleetEvent(text, images = []) {
  return postToGroup(wabotSettings().eventsGroup, text, images);
}

// Метка портала из отчёта («[portal …]»): подпись к фото в группе бухгалтера — финансовый бот
// по ней видит, что это не отчёт кассы, и не разбирает
const markOf = (text) => String(text).split('\n').find((l) => l.startsWith('[portal ')) || null;

/**
 * Деньги из портала (расход, приход, возврат залога, выплата и их отмены) — в группу бухгалтера;
 * она не выбрана — в рабочую группу, как раньше
 */
export function postMoneyEvent(text, images = []) {
  const { financeGroup, eventsGroup } = wabotSettings();
  return financeGroup ? postToGroup(financeGroup, text, images, markOf(text)) : postToGroup(eventsGroup, text, images);
}

/**
 * Деньги внутри события парка (предоплата брони, оплата при выдаче и продлении, залог при возврате) —
 * копией в группу бухгалтера. Само событие с суммами остаётся в рабочей группе; без группы
 * бухгалтера копии нет.
 */
export function postMoneyCopy(text) {
  const { financeGroup, eventsGroup } = wabotSettings();
  if (!financeGroup || financeGroup === eventsGroup) return Promise.resolve({ status: 'off' });
  return postToGroup(financeGroup, text);
}

/* ------------------------------------------------------------ Состояние */

/** Для «Маркетинга», вкладки «Сервер» и оповещений */
export function wabotStatus(now = Date.now()) {
  const fresh = status.lastSeenAt && now - Date.parse(status.lastSeenAt) < STALE_MS;
  const lastOk = db.getSetting('wabot_last_ok');
  return {
    configured: wabotConfigured,
    connected: Boolean(fresh && status.connected),
    status: fresh ? status.status : status.lastSeenAt ? 'silent' : null,
    me: status.me,
    groupId: status.groupId,
    groupSubject: status.groupSubject,
    lastInboundAt: status.lastInboundAt,
    // Не расшифровались (WhatsApp досылает сам) — для диагностики
    undecrypted: status.undecrypted,
    // С какого времени WhatsApp отвечает «rate-overlimit» (null — не ограничивает)
    limitedAt: status.limitedAt || null,
    // Последний раз на связи (для оповещения «бот молчит»); null — ещё не подключали
    lastOkAt: lastOk || null,
    // Почему не на связи (для «Настроек» и лампы «Сервера»); на связи — null
    down: fresh && status.connected ? null : downOf(status.down || {}, lastOk),
    // Отчётов портала ждут бота
    outbox: outboxSize()
  };
}

/**
 * Почему бот не на связи: с какого времени (последний раз на связи), текст и код ошибки WhatsApp,
 * неудачных входов подряд, какой версией WhatsApp Web входит и что уже пробовал сам
 */
export function downOf(src, lastOk) {
  return {
    since: lastOk || null,
    error: src.error ? String(src.error).slice(0, 200) : null,
    code: Number(src.lastCode) || null,
    attempts: Math.max(0, Number(src.attempts) || 0),
    version: src.version ? String(src.version).slice(0, 30) : null,
    goodVersion: src.goodVersion ? String(src.goodVersion).slice(0, 30) : null,
    fallback: Boolean(src.fallback),
    routeReset: Boolean(src.routeReset)
  };
}

/** Отправить отчёты из очереди (бот снова на связи); через 5 секунд — бот успеет осмотреться */
function flushOutbox() {
  setTimeout(() => {
    drainOutbox({ send: (to, text) => wabotCall('POST', '/send', { to, text }) })
      .catch((err) => console.error('WhatsApp outbox failed:', err.message));
  }, 5000).unref?.();
}

/* ------------------------------------------------ Первые минуты после перезапуска */

// Рабочая группа — в настройке: сервер помнит её после перезапуска и не ждёт отметки бота (заявка №139, 26.12)
const GROUP_KEY = 'wabot_group';
const ASK_EVERY_MS = 3000;
const LINK_WAIT_MS = 3 * 60 * 1000;
let waiting = [];
// До какого времени ждём первой отметки бота; позже — не ждём: значит, бот и правда не на связи
let waitUntil = 0;

/** Бот уже отметился после запуска сервера? Нет — ждём (не дольше ms) и отвечаем, дождались ли */
export function linkReady(ms = LINK_WAIT_MS) {
  const left = Math.min(ms, waitUntil - Date.now());
  if (status.lastSeenAt || !(left > 0)) return Promise.resolve(Boolean(status.lastSeenAt));
  return new Promise((resolve) => {
    const timer = setTimeout(() => { waiting = waiting.filter((x) => x !== done); resolve(false); }, left);
    timer.unref?.();
    const done = () => { clearTimeout(timer); resolve(true); };
    waiting.push(done);
  });
}

function rememberGroup() {
  const json = JSON.stringify({ id: status.groupId, subject: status.groupSubject });
  if (db.getSetting(GROUP_KEY) !== json) db.setSetting(GROUP_KEY, json);
}

/**
 * Запуск сервера: вспомнить рабочую группу и сразу спросить бота, на связи ли он. Сам он отмечается раз в 2 минуты —
 * за это время «+139» и новая заявка терялись. Не отвечает — спрашиваем каждые 3 секунды, пока не отметится
 */
export function startWabotLink({ everyMs = ASK_EVERY_MS, forMs = LINK_WAIT_MS } = {}) {
  if (!wabotConfigured) return;
  try {
    const saved = JSON.parse(db.getSetting(GROUP_KEY) || 'null');
    if (saved?.id && !status.groupId) Object.assign(status, { groupId: String(saved.id), groupSubject: saved.subject || null });
  } catch { /* узнаем от бота */ }
  waitUntil = Date.now() + forMs;
  const ask = async () => {
    if (status.lastSeenAt) return;
    try {
      const live = await wabotCall('GET', '/status');
      // Пока спрашивали, бот отметился сам — его отметка свежее
      if (!status.lastSeenAt) saveStatus({ ...live, connected: live.status === 'connected' }, { sync: false });
      console.log(`WhatsApp bot after a restart: ${live.status}, group ${status.groupId ? 'known' : 'not chosen'}`);
    } catch {
      if (Date.now() < waitUntil) setTimeout(ask, everyMs).unref?.();
    }
  };
  ask();
}

const CARD_MAX_AGE_MS = 12 * 3600000;
const OFFLINE = 'WhatsApp-бот не на связи';
let posting = false;

/** Заявка не ушла карточкой в группу, потому что бот не был на связи: отметка, по ней карточка уйдёт позже */
export const noteCardWaits = (id) => db.setPostError(id, 'wa', OFFLINE);

/** Бот снова на связи: карточки новых заявок, которые его ждали (не старше 12 часов и ещё никем не взятые) */
export async function postWaitingCards(now = Date.now()) {
  if (posting) return 0;
  posting = true;
  let sent = 0;
  try {
    for (const { id, wa_post_error: why } of db.requestsWithoutWaCard(new Date(now - CARD_MAX_AGE_MS).toISOString())) {
      if (why !== OFFLINE && !waitsForBot(why)) continue;
      const request = db.getRequest(id);
      if (!request || request.status !== 'new' || request.wa_group_message_id || isTestRequest(request)) continue;
      try {
        if (!(await postRequestToWaGroup(request))) break;
        db.setPostError(id, 'wa', null);
        sent += 1;
        console.log(`Request #${id}: card sent to the WhatsApp group late — the bot was offline`);
      } catch (err) {
        console.error(`Request #${id}: late card failed:`, err.code || err.message);
        break;
      }
    }
  } finally { posting = false; }
  return sent;
}

function saveStatus(body, { sync = true } = {}) {
  Object.assign(status, {
    connected: Boolean(body.connected), status: String(body.status || ''),
    me: body.me?.id ? { id: digits(body.me.id), name: body.me.name ? String(body.me.name).slice(0, 80) : null } : null,
    groupId: body.groupId ? String(body.groupId) : null, groupSubject: body.groupSubject ? String(body.groupSubject).slice(0, 120) : null,
    members: new Set((Array.isArray(body.members) ? body.members : []).map(digits).filter(Boolean)),
    lastSeenAt: new Date().toISOString(), lastInboundAt: body.lastInboundAt || null,
    today: body.today?.date ? { date: String(body.today.date).slice(0, 10), received: Number(body.today.received) || 0, sent: Number(body.today.sent) || 0 } : null,
    undecrypted: Array.isArray(body.undecrypted) ? body.undecrypted.slice(-30) : [],
    limitedAt: body.limitedAt || null,
    down: body.connected ? null : downOf(body, null)
  });
  rememberGroup();
  for (const done of waiting.splice(0)) done();
  // Ответы в группе для скидок бот должен читать — сверяем список групп с настройками
  if (sync) syncWatch(Array.isArray(body.watch) ? body.watch : []);
  if (status.connected) {
    // Снова на связи — отчёты и карточки заявок, которые ждали бота, уходят в группы
    if (outboxSize()) flushOutbox();
    postWaitingCards().catch((err) => console.error('Waiting request cards failed:', err.message));
    db.setSetting('wabot_last_ok', status.lastSeenAt);
    // Номер для ссылок wa.me во вкладке «Маркетинг» — номер бота, если ещё не задан
    if (status.me?.id && !marketingSettings().waNumber) saveMarketingSettings({ waNumber: status.me.id });
  }
}

/**
 * Группы WhatsApp, где бот читает ответы (кроме рабочей). Группу для скидок убрали (скидки разбирают в портале,
 * решение владельца 11.12). Финансовая группа — ответы бухгалтера на вопросы Аналитика (решение 22.12):
 * бот видит только ответы (reply) на сообщения, остальное там читает Наблюдатель
 */
let watchSyncing = false;
export function syncWatch(current = null) {
  const fin = wabotSettings().financeGroup;
  const wanted = fin && fin !== status.groupId ? [fin] : [];
  if (current && JSON.stringify([...current].sort()) === JSON.stringify([...wanted].sort())) return;
  if (watchSyncing || !wabotConfigured) return;
  watchSyncing = true;
  wabotCall('POST', '/watch', { groups: wanted })
    .catch((err) => console.error('WhatsApp bot watch list not set:', err.code || err.message))
    .finally(() => { watchSyncing = false; });
}

/** Реакция на сообщение рабочей группы — вместо ещё одного сообщения (apDraft.js) */
export async function wabotReact(id, author, emoji = '👌') {
  const participant = String(author).startsWith('lid:') ? `${String(author).slice(4)}@lid` : `${digits(author)}@s.whatsapp.net`;
  return wabotCall('POST', '/react', { jid: wabotSettings().eventsGroup, id, participant, emoji });
}
/** Фото в группу одной плиткой */
export const wabotGroupPhotos = (group, images) => sendImagesTo(group, images);
/** Связь для ответов сотрудникам (apStaff.js): на связи ли, какая группа рабочая, номер бота */
export const staffLink = () => { const w = wabotStatus(); return { connected: w.connected, group: wabotSettings().eventsGroup, me: w.me }; };

/** Бот вступает в группу по ссылке-приглашению → { id, subject } */
export async function wabotJoinGroup(invite) {
  return wabotCall('POST', '/join', { invite: String(invite || '').slice(0, 200) });
}

/**
 * Фото (JPEG-буферы) в группу. Два и больше — альбомом: WhatsApp показывает их одной плиткой,
 * как фото, выбранные на телефоне разом. Альбом не начался (старый wabot, WhatsApp отказал) —
 * по одному, как раньше; фото альбома не ушло — шлём его ещё раз отдельно. Ошибка с одним фото
 * не мешает остальным. Подпись (метка портала в группе бухгалтера) — у каждого фото, как раньше.
 */
async function sendImagesTo(group, images, caption = null) {
  const list = images.slice(0, 20);
  let album = null;
  if (list.length >= 2) {
    try {
      album = (await wabotCall('POST', '/send-album', { to: group, count: list.length })).album || null;
    } catch (err) {
      console.error('Photo album to a WhatsApp group failed, sending one by one:', err.code || err.message);
    }
  }
  for (const buffer of list) {
    const body = { to: group, data: Buffer.from(buffer).toString('base64'), ...(caption ? { caption } : {}) };
    try {
      await wabotCall('POST', '/send-image', album ? { ...body, album } : body);
      continue;
    } catch (err) {
      console.error(album ? 'Album photo to a WhatsApp group failed, sending it alone:' : 'Photo to the work group failed:', err.code || err.message);
    }
    if (!album) continue;
    try {
      await wabotCall('POST', '/send-image', body);
    } catch (err) {
      console.error('Photo to the work group failed:', err.code || err.message);
    }
  }
}

/* --------------------------------------------------- Запросы к wabot */

/** Счётчик схемы: отправка клиенту / в группу, остальное — прочие запросы к боту */
function wabotMetricKey(pathname, body) {
  if (!pathname.startsWith('/send')) return 'wa.call';
  return String(body?.to || '').endsWith('@g.us') ? 'wa.out.group' : 'wa.out.client';
}

function wabotCall(method, pathname, body) {
  if (!wabotConfigured) return Promise.reject(new HttpError(503, 'wabot_not_configured'));
  return timed(wabotMetricKey(pathname, body), () => wabotRequest(method, pathname, body));
}

/** Запрос к WhatsApp-модулю. Адрес с приставкой «work/» — рабочий телефон, остальное — номер компании (waLine.js) */
async function wabotRequest(method, pathname, given) {
  const { work, body } = routeOf(given);
  const data = await lineRequest(work, method, pathname, body);
  return work && data.id ? { ...data, id: onWork(data.id) } : data;
}

/** Запрос к одной линии: work — рабочий телефон */
export async function lineRequest(work, method, pathname, body) {
  if (!wabotConfigured) throw new HttpError(503, 'wabot_not_configured');
  let response;
  try {
    response = await fetch(`${work ? config.internal.workUrl : config.internal.wabotUrl}${pathname}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Internal-Secret': config.internal.secret },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(90000)
    });
  } catch {
    throw new HttpError(503, 'wabot_unreachable');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new HttpError(response.status === 400 ? 400 : response.status === 409 ? 409 : 502, data.error || 'wabot_failed');
  return data;
}

/** Линия этого чата на связи: сообщение от сотрудника портала уйдёт */
export const waLinked = (address) => (isWork(address) ? workLine.connected() : wabotStatus().connected);
/** Бот может написать сюда сам (напоминание, вопрос): рабочий телефон — ещё и включён автопилот */
export const waMayAuto = (address) => waLinked(address) && (!isWork(address) || workLine.speaks());

/** Сообщение в WhatsApp от номера компании: клиенту (jid или номер) или в группу */
// Последняя неудачная отправка в группу (null — после неё всё ушло) — для «Обзора»
let groupFailure = null;
export const wabotGroupFailure = () => groupFailure;
/** Выбрана ли группа WhatsApp для заявок (по последнему отчёту бота) */
export const waGroupChosen = () => Boolean(status.groupId);

export async function wabotSend(to, text, quoted = null, meta = {}) {
  if (String(to).endsWith('@g.us')) {
    try {
      // meta.mentions — отметки @ сотрудников (номер или «lid:…»); в тексте — «@<цифры>»
      const mentions = Array.isArray(meta.mentions) ? meta.mentions.filter(Boolean).map(String).slice(0, 5) : [];
      const id = (await wabotCall('POST', '/send', { to, text, quoted, ...(mentions.length ? { mentions } : {}) })).id;
      if (!isWork(to)) groupFailure = null;
      return id;
    } catch (err) {
      if (!isWork(to)) groupFailure = { at: new Date().toISOString(), message: err.code || err.message };
      throw err;
    }
  }
  // Клиенту: в журнал переписки (вкладка «Боты») — бот, менеджер из портала (без подписи: имя видно в журнале)
  const id = (await wabotCall('POST', '/send', { to, text, quoted })).id;
  logOut({ address: to, channel: 'whatsapp', text: meta.logText ?? text, who: meta.who || 'bot', staff: meta.staff || null, extId: id, extTo: to, auto: meta.auto || null });
  return id;
}

/** Удалить у клиента сообщение номера компании («удалить у всех»): to — jid, куда оно ушло, id — его id */
export async function wabotDelete(to, id) {
  await wabotCall('POST', '/delete', { to, id });
}

/** PDF клиенту в WhatsApp (договор, акт, квитанция) — номер компании */
export async function wabotSendDocument(to, fileName, buffer, caption = '') {
  const id = (await wabotCall('POST', '/send-document', {
    to, fileName, mimetype: 'application/pdf', data: buffer.toString('base64'), caption
  })).id;
  if (!String(to).endsWith('@g.us')) logOut({ address: to, channel: 'whatsapp', text: caption || fileName, who: 'bot', media: 'document' });
  return id;
}

/**
 * Фото и файлы клиенту от менеджера из портала. Фото: одно — как раньше, 2 и больше — альбомом
 * (WhatsApp покажет их одной плиткой), подпись — у первого. Файлы — документами следом; если фото
 * нет, подпись — у первого файла. Альбом не начался — фото уходят по одному. Каждое ушедшее фото
 * и файл — в переписку портала (файл можно открыть). Первое не ушло — ошибка (клиенту ничего
 * не ушло); не ушло что-то потом — остальные отправляем, ответ — сколько не ушло.
 * images — [Buffer JPEG], files — [{ buffer, name, mime, ext }].
 */
export async function wabotSendFiles(to, { images = [], files = [], caption = '', logText = '' }, meta = {}) {
  const log = (extra, text, extId) => logOut({ address: to, channel: 'whatsapp', text, who: meta.who || 'manager', staff: meta.staff || null, extId, extTo: to, ...extra });
  let sent = 0;
  let failed = 0;
  let album = null;
  if (images.length >= 2) {
    try {
      album = (await wabotCall('POST', '/send-album', { to, count: images.length })).album || null;
    } catch (err) {
      console.error('Photo album to a client failed, sending one by one:', err.code || err.message);
    }
  }
  const step = async (fn) => {
    try {
      await fn();
      sent += 1;
    } catch (err) {
      if (!sent) throw err;
      failed += 1;
      console.error('Chat attachment to a client failed:', err.code || err.message);
    }
  };
  for (const [i, buffer] of images.entries()) {
    const first = i === 0;
    await step(async () => {
      const body = { to, data: buffer.toString('base64'), ...(first && caption ? { caption } : {}) };
      let id;
      try {
        id = (await wabotCall('POST', '/send-image', album ? { ...body, album } : body)).id;
      } catch (err) {
        if (!album) throw err;
        id = (await wabotCall('POST', '/send-image', body)).id;
      }
      log({ media: 'photo', image: buffer }, first ? logText : '', id);
    });
  }
  for (const [i, f] of files.entries()) {
    const first = !images.length && i === 0;
    await step(async () => {
      const id = (await wabotCall('POST', '/send-document', {
        to, fileName: f.name, mimetype: f.mime, data: f.buffer.toString('base64'), ...(first && caption ? { caption } : {})
      })).id;
      log({ media: 'document', file: { buffer: f.buffer, ext: f.ext, name: f.name } }, first ? logText : '', id);
    });
  }
  return { sent, failed };
}

/** Вложение сообщения (фото) из WhatsApp-бота: Buffer или null */
export async function waMedia(id) {
  const media = await wabotCall('POST', '/media', { id });
  return media?.data ? Buffer.from(String(media.data), 'base64') : null;
}

/** Фото клиенту (менеджер из портала): JPEG/PNG в base64, подпись */
export async function wabotSendImage(to, data, caption = '', meta = {}) {
  const id = (await wabotCall('POST', '/send-image', { to, data, caption })).id;
  logOut({ address: to, channel: 'whatsapp', text: meta.logText ?? caption, who: meta.who || 'bot', staff: meta.staff || null, media: 'photo', image: Buffer.from(String(data), 'base64'), extId: id, extTo: to });
  return id;
}

/* ------------------------------------------------- Диалог с клиентом */

function detectLanguage(text) {
  if (/[Ѐ-ӿ]/.test(text)) return 'ru';
  if (/[฀-๿]/.test(text)) return 'th';
  if (/[一-鿿]/.test(text)) return 'zh';
  // Латиницу не угадываем: это может быть и не английский — спросим язык
  return null;
}

// Явно английская фраза (а не просто «Ford Ranger» латиницей)
const ENGLISH = /\b(the|is|are|how|what|much|price|prices|cost|can|could|you|we|do|does|for|please|need|want|have|has|hi|hello|thanks|thank|when|where|which|available|rent|book|day|days|week|month|ok|okay|yes|no)\b/i;

/** Язык этого сообщения (не первого): ru/th/zh по письму, en — по английским словам; иначе null */
function messageLang(text) {
  const v = String(text || '');
  return detectLanguage(v) || (/[a-z]{2,}\s+[a-z]{2,}/i.test(v) && ENGLISH.test(v) ? 'en' : null);
}

/** Отвечает ли бот этому клиенту; null — нет (тогда отвечают люди с телефона) */
function acceptClient(body) {
  const phone = digits(body.phone);
  const jid = String(body.jid || '');
  if (!jid) return null;
  const key = lineKey(phone, jid);
  // Рабочий телефон: отвечает, пока включён его автопилот и этот чат не помечен «пусть молчит» (workPhone.js)
  if (isWork(jid)) return workLine.accepts(key) ? { key, phone, jid, name: body.name ? String(body.name).slice(0, 80) : '' } : null;
  const { mode, testNumbers } = wabotSettings();
  if (mode === 'off') return null;
  if (mode === 'test' && !(phone && testNumbers.includes(phone))) return null;
  // Бот не замолкает никогда: отвечает на любое сообщение
  return { key, phone, jid, name: body.name ? String(body.name).slice(0, 80) : '' };
}

// Последний ответ в чате: тот же вопрос второй раз подряд (клиент написал два
// сообщения, пока бот «печатал») не повторяем
const lastReply = new Map();

// Сообщения одного клиента обрабатываем по очереди (он может написать два подряд)
const chains = new Map();
function inChat(key, task) {
  const next = (chains.get(key) || Promise.resolve()).then(task).catch((err) => console.error('WhatsApp bot chat failed:', err.message));
  chains.set(key, next);
  next.finally(() => { if (chains.get(key) === next) chains.delete(key); });
  return next;
}

/** Очередь чата — и для сообщений, которые бот пишет сам (apChat.js) */
export const inWaChat = inChat;

/** Чат клиента без его сообщения: автопилот пишет сам, в уже начатую клиентом переписку (apChat.js) */
export function clientChatWa(row) {
  const phone = digits(row.phone) || (/^wa:\d+$/.test(row.chat_key) ? row.chat_key.slice(3) : '');
  const c = { key: row.chat_key, jid: row.address, phone, name: row.name || '' };
  const ui = wabotUi(c.key, async (text) => {
    lastReply.set(c.key, { text, at: Date.now() });
    await wabotSend(c.jid, text);
  }, (photo, caption) => wabotSendImage(c.jid, photo.toString('base64'), caption));
  return {
    channel: 'whatsapp', key: c.key, id: c.jid, name: c.name, phone: phone ? `+${phone}` : null, ui, managerOption: true,
    stopped: () => heldBy(c.key) || guardStops(c.key),
    afterRequest: (request) => db.setSetting(`wa_status:${c.key}`, statusSignature(request)),
    onManager: async (lang, ai = {}) => { await ui.send(await askManager(c, lang, ai)); }
  };
}

/**
 * Несколько сообщений подряд — один ответ на все (burst.js): обычный текст копим, пока клиент
 * пишет; цифру варианта, «старт», ссылку с сайта, фото и голосовое — сразу, но после накопленного.
 * Цифра, когда бот ничего не предлагал («А XMAX?» и следом «2» — две штуки), — обычные слова: читаем вместе с остальными
 */
function receiveClient(c, body, inId = null) {
  body = { ...body, gotAt: Date.now() };
  const text = String(body.text || '').trim();
  const answer = (bodies, direct, ids = []) => inChat(c.key, () => workOn(ids, async (more) => {
    // Пока клиент писал, разговор взял менеджер из портала — бот молчит (сообщения уже в портале);
    // или охранник остановил бота в этом диалоге
    if (heldBy(c.key) || (guardStops(c.key) && !staffOf(c))) return undefined;
    if (bodies.length === 1) return handleClient(c, bodies[0], more);
    // Несколько сообщений подряд — одним; ответ на фото (свайп) берём из последнего такого сообщения
    const quoted = [...bodies].reverse().find((b) => b.quotedId) || {};
    return handleClient(c, {
      ...bodies[bodies.length - 1], text: bodies.map((b) => String(b.text || '').trim()).join('\n'),
      quotedId: quoted.quotedId || null, quotedText: quoted.quotedText || '', quotedPhoto: Boolean(quoted.quotedPhoto), quotedOwn: Boolean(quoted.quotedOwn)
    }, more);
  }));
  const justNumber = numberOf(text) > 0 && !menuWaits(c.key);
  if (text && !body.media && (justNumber || !isCommandText(text)) && !hasSourceMark(text)) {
    collectBurst(c.key, body, answer, inId);
    return;
  }
  flushBurst(c.key);
  inChat(c.key, () => workOn(inId, (more) => handleClient(c, body, more)));
}

/**
 * Сообщение клиента принято и записано в переписку — отвечаем (или молчим, если разговор ведёт сотрудник).
 * inId — номер в inbox.js: сюда же сообщение приходит ещё раз, если сервер перезапустили до ответа
 */
function takeClient(c, body, inId = null) {
  const held = heldBy(c.key);
  if (held) {
    // Разговор ведёт менеджер из портала — бот молчит; сообщение видно в портале, ему — лично (leadRoute.js)
    console.log(`WhatsApp bot: ${c.key} is handled by «${held.name}» in the portal — bot is silent`);
    const thread = openThread(c);
    // Голосовое — тоже текстом (менеджер прочитает его в портале и в группе)
    inChat(c.key, () => workOn(inId, async () => {
      const withText = await withTranscript(c, body);
      if (thread) await forwardToGroup(c, thread, withText, { human: true }).catch((err) => console.error('WhatsApp bot: forwarding failed:', err.message));
      // Заявки нет, а разговор держит сотрудник — клиент ждёт его (страховка 30 минут)
      else clientWaits(c.key, withText);
    }));
    return;
  }
  // Сотрудник — охранник его не останавливает
  if (staffOf(c)) {
    receiveClient(c, body, inId);
    return;
  }
  // 🛡 Охранник: робот, попытка взломать бота или выведать чужие данные — бот молчит, решает админ
  // (не сработал — решение готово сразу, и порядок сообщений тот же, что без охранника)
  guardIntake(c.key, { text: body.media ? '' : String(body.text || '').trim() })
    .then((stop) => { if (stop) doneIncoming(inId); else receiveClient(c, body, inId); })
    .catch((err) => { console.error(`WhatsApp bot: guard failed for ${c.key}:`, err.message); receiveClient(c, body, inId); });
}

/** Запуск сервера (inbox.js): сообщения, на которые не успели ответить. Сначала ждём WhatsApp-бота */
export const wabotInbox = {
  wa: async (body, inId) => {
    if (!isWork(body.jid)) await linkReady();
    const c = acceptClient(body);
    if (c) takeClient(c, body, inId); else doneIncoming(inId);
  },
  wa_group: (body, inId) => workOn(inId, () => handleGroupReply(body)).catch((err) => console.error('WhatsApp group reply failed:', err.message)),
  // Бот уже не ответит (прошло больше 3 часов или не вышло дважды) — ведущему лично или вопросом в группу; клиенту не пишем
  people: async (body) => {
    const c = acceptClient(body);
    if (!c || staffOf(c) || clientWaits(c.key, body)) return;
    if (!body.media && noReplyNeeded(body.text)) return;
    await askManager(c, db.getChatLanguage(c.key) || 'en', { note: String(body.text || '').trim().slice(0, 500) || g(MEDIA_KEYS[body.media] || 'wa.media.other') });
  }
};

/**
 * Охранник отпустил бота («Пропустить»): ответить на то, что клиент написал, пока бот молчал (guardAfter.js).
 * false — бот этому номеру не отвечает (выключен или режим проверки)
 */
export function answerMissedWa(chat, text) {
  const c = acceptClient({ jid: chat.address, phone: chat.phone, name: chat.name });
  if (!c) return false;
  receiveClient(c, { jid: c.jid, phone: c.phone, name: c.name, text });
  return true;
}

const whoOf = (c) => [c.name, c.phone ? `+${c.phone}` : null].filter(Boolean).join(' · ') || c.jid;
/** «Заявка» / «Вопрос» (и «Заявку» — для «уже взял(а)») */
export const wordOf = (r, acc = false) => g(r?.kind === 'question' ? (acc ? 'word.questionAcc' : 'word.question') : (acc ? 'word.requestAcc' : 'word.request'));

/** Открытое обращение клиента: заявка или вопрос — новые или взятые за последние 3 дня */
function openThread(c) {
  // Сотрудник проверяет бота («тест») — только заявки этого теста; вне теста тестовые не берём
  const test = clientTestOf({ channel: 'whatsapp', phone: c.phone, chatId: c.jid });
  const since = test?.since || new Date(Date.now() - OPEN_DAYS * 86400000).toISOString();
  const request = db.openRequestForClient(c.jid, c.phone ? `+${c.phone}` : null, since, { skipTest: !test });
  return request && sameMode(request, test) ? { request } : null;
}

/**
 * «Связаться с менеджером» — вопрос: карточкой в рабочую группу, берут «+» как заявку.
 * Уже есть открытый вопрос — новый не создаём.
 */
async function askManager(c, lang, { reply = '', note = '', priority = 'question', sender = null, onNew = null } = {}) {
  // Ответ ИИ (если вопрос понял он) — вместо стандартного «менеджер скоро свяжется».
  // ИИ ведёт разговор — консультация продолжается и после вопроса: подсказка «старт / 0» не нужна
  const said = reply ? withHours(c.key, lang, reply) : tWork(c.key, lang, 'manager_soon');
  const answer = aiLeads() ? said : `${said}\n\n${t(lang, 'new_request_hint')}`;
  // Открытая заявка или вопрос клиента — вопрос комментарием в неё (новой карточки нет, requestMerge.js)
  const open = await questionToOpen({ channel: 'whatsapp', chatId: c.jid, phone: c.phone ? `+${c.phone}` : null }, note)
    .catch((err) => { console.error(`WhatsApp bot: question of ${c.key} not added to the open request:`, err.message); return null; });
  if (open) {
    db.raiseRequestPriority(open.id, priority);
    // Агент или предложение о сотрудничестве (ИИ понял по словам) — метка, если её ещё нет
    if (sender && !open.sender) markRequestSender(open.id, { kind: sender, note: '🤖' });
    linkUnknown(c.key, open.id);
    db.setSetting(`wa_status:${c.key}`, statusSignature(open));
    return answer;
  }
  const question = db.createRequest({
    channel: 'whatsapp', kind: 'question', clientChatId: c.jid, clientName: c.name,
    clientPhone: c.phone ? `+${c.phone}` : null, lang, sourceRef: chatRefOf(c.key) || null, comment: note || null, priority,
    sender, senderNote: sender ? '🤖' : null
  });
  linkUnknown(c.key, question.id);
  console.log(`WhatsApp bot: ${c.key} asked for a manager — question #${question.id}`);
  try {
    await publishRequest(question);
  } catch (err) {
    console.error(`Question #${question.id}: publishing failed:`, err.message);
  }
  // Статус «ждёт менеджера» клиент уже услышал — не повторяем его на следующем сообщении
  db.setSetting(`wa_status:${c.key}`, statusSignature(question));
  onNew?.(question);
  return answer;
}

const MEDIA_KEYS = { photo: 'wa.media.photo', video: 'wa.media.video', voice: 'wa.media.voice', document: 'wa.media.document', sticker: 'wa.media.sticker', location: 'wa.media.location', contact: 'wa.media.contact' };

/**
 * Сообщение клиента — в рабочую группу ответом на карточку заявки или вопроса.
 * Фото, видео, голосовые, файлы, геопозицию бот пересылает следом — менеджеры
 * видят их прямо в группе (телефон бота им недоступен).
 */
async function forwardToGroup(c, thread, body, { bot = '', note = '', human = false, first = false } = {}) {
  // Разговор ведёт сотрудник (держит его в портале или ведёт заявку) — группе не шлём, ни текст,
  // ни вложения: ему лично (leadRoute.js — Telegram, телефон, 🔔). human — клиент ждёт человека
  // (бот молчит или передал менеджеру): для страховки «30 минут без ответа — строка в группу»
  const lead = chatLead(c.key);
  if (lead) {
    if (human) clientWaits(c.key, body, thread.request.id);
    console.log(`WhatsApp bot: ${c.key} is handled by «${lead.name}» — message to them, not to the group`);
    return;
  }
  // Новую заявку ещё никто не взял: её карточка уже в группе, остальное — в портале («Переписка»,
  // 🔔, «клиент написал» на карточке). Что бот передал менеджеру — в историю заявки.
  // Через 30 рабочих минут без «Беру» — одна строка в группу (leadRoute.js). first — вложение
  // самой заявки (идёт следом за карточкой)
  const current = db.getRequest(thread.request.id) || thread.request;
  // Заявка из теста сотрудника («тест») — только в портале
  if (isTestRequest(current)) {
    if (note) botNote(current.id, g('merge.questionNote', { text: String(note).trim().slice(0, 300) }));
    console.log(`WhatsApp bot: ${c.key} wrote to test request #${current.id} — not sent to the group`);
    return;
  }
  // Оплату ведёт автопилот — группе знать не нужно; что бот не смог сам, остаётся в заявке
  if (autopilotLeads(current.id)) {
    if (note) botNote(current.id, g('merge.questionNote', { text: String(note).trim().slice(0, 300) }));
    return;
  }
  if (!first && untakenNew(current)) {
    if (note) botNote(current.id, g('merge.questionNote', { text: String(note).trim().slice(0, 300) }));
    console.log(`WhatsApp bot: ${c.key} wrote to new request #${current.id} — nobody took it yet, the message stays in the portal`);
    return;
  }
  const text = String(body.text || '').trim();
  const label = body.media ? g(MEDIA_KEYS[body.media] || 'wa.media.other') : '';
  const what = [label, text ? `«${text.slice(0, 1000)}»` : ''].filter(Boolean).join(' ') || '…';
  const r = thread.request;
  const cut = (v, n) => (v.length > n ? `${v.slice(0, n - 1)}…` : v);
  const line = [
    g('wa.clientWrote', { id: r.id, who: whoOf(c), text: what }),
    // Ответ ИИ — менеджеры видят, что клиенту уже сказали
    bot ? g('wa.botReplied', { text: `«${cut(String(bot).replace(/\*/g, '').trim(), 600)}»` }) : '',
    note ? g('wa.needsManager', { note: cut(String(note).trim(), 300) }) : ''
  ].filter(Boolean).join('\n');
  if (status.groupId && wabotStatus().connected) {
    const quoted = r.wa_group_id === status.groupId && r.wa_group_message_id
      ? { id: r.wa_group_message_id, fromMe: true, text: g(r.kind === 'question' ? 'card.question' : 'card.title', { id: r.id }).replace(/<[^>]+>/g, '') } : null;
    await wabotSend(status.groupId, line, quoted);
    if (body.media && body.id) {
      try {
        if (isWork(body.id)) await passMedia(body, status.groupId);
        else await wabotCall('POST', '/forward', { id: body.id, to: status.groupId });
      } catch (err) {
        console.error(`WhatsApp bot: attachment from ${c.key} not forwarded:`, err.code || err.message);
        await wabotSend(status.groupId, g('wa.mediaFailed', { id: r.id })).catch(() => null);
      }
    }
    return;
  }
  // WhatsApp-группы нет — в Telegram-группу (только текст), чтобы сообщение не потерялось
  if (getStaffChatId()) await sendToStaffGroup(escapeHtml(line));
}

/** Вложение, пришедшее на рабочий телефон, — в группу от номера компании */
async function passMedia(body, to) {
  const media = await wabotCall('POST', '/media', { id: body.id });
  const mime = String(media.mime || '').split(';')[0];
  if (/^image\/(jpeg|png)$/.test(mime)) return wabotCall('POST', '/send-image', { to, data: media.data, caption: '' });
  const ext = { 'application/pdf': 'pdf', 'video/mp4': 'mp4', 'audio/ogg': 'ogg', 'image/webp': 'webp' }[mime] || 'bin';
  return wabotCall('POST', '/send-document', { to, fileName: `${body.media || 'file'}.${ext}`, mimetype: mime || 'application/octet-stream', data: media.data });
}

/** Что клиент уже знает о своём обращении: номер, статус, кто взял */
const statusSignature = (r) => `${r.id}:${r.status}:${r.taken_by_name || ''}`;

/** Клиенту только что написали о заявке (например, «занимается Николай») — повторять это не нужно */
export function markStatusKnown(request) {
  db.setSetting(`wa_status:${lineKey(request.client_phone, request.client_chat_id)}`, statusSignature(request));
}

/**
 * Клиенту с открытой заявкой или вопросом. Статус («ждёт менеджера», «занимается
 * Николай») — только если для клиента это новость: первый раз и когда он изменился.
 * Иначе — «передал менеджеру ✅». Сообщение клиента — в группу.
 */
/** Статус обращения — если для клиента это новость (первый раз или изменился); иначе '' */
function statusNews(c, r, lang) {
  // «Занимается Автопилот» клиенту не говорим
  if (r.taken_by_id === AUTO_ID) return '';
  const signature = statusSignature(r);
  if (db.getSetting(`wa_status:${c.key}`) === signature) return '';
  db.setSetting(`wa_status:${c.key}`, signature);
  const name = `*${r.taken_by_name}*`;
  if (r.kind === 'question') return r.status === 'taken' ? t(lang, 'status_question_taken', { name }) : tWork(c.key, lang, 'status_manager');
  const what = [t(lang, `type_${r.vehicle_type}`), r.date_from && r.date_to ? `${formatShortDate(r.date_from)} – ${formatShortDate(r.date_to)}` : null].filter(Boolean).join(', ');
  return r.status === 'taken' ? t(lang, 'status_taken', { id: r.id, what, name }) : tWork(c.key, lang, 'status_new', { id: r.id, what });
}

async function statusReply(c, ui, thread, body) {
  const r = thread.request;
  const lang = normalizeLanguage(db.getChatLanguage(c.key) || r.lang);
  let forwarded = true;
  try {
    await forwardToGroup(c, thread, body, { human: true });
  } catch (err) {
    forwarded = false;
    console.error(`WhatsApp bot: forwarding ${c.key} to the group failed:`, err.message);
  }
  const parts = [];
  const statusLine = statusNews(c, r, lang);
  const news = Boolean(statusLine);
  if (news) parts.push(statusLine);
  // Ночью — «свяжемся в рабочее время» (раз за ночь; в новости о статусе часы уже могут быть)
  if (forwarded) parts.push(withHours(c.key, lang, t(lang, 'forwarded'), { once: true }));
  if (!leadsThread(r)) parts.push(t(lang, 'new_request_hint'));
  console.log(`WhatsApp bot: ${c.key} has open ${r.kind === 'question' ? 'question' : 'request'} #${r.id} (${r.status}) — ${news ? 'status sent' : 'short reply'}, message ${forwarded ? 'forwarded' : 'NOT forwarded'}`);
  ui.allowRepeat = true;
  await ui.send(parts.join('\n\n'));
}

/** Открытый вопрос (не заявка на бронь), а разговор ведёт ИИ: консультация идёт дальше */
const leadsThread = (r) => r?.kind === 'question' && aiLeads();

/**
 * Консультация внутри открытого вопроса: ИИ ведёт разговор как обычно (подбор, фото, бронь —
 * вопрос станет заявкой). Ответы бота клиенту — сразу (фото и текст по порядку), копия —
 * в группу или ведущему вместе с сообщением клиента. false — ИИ не ответил: как раньше.
 */
async function leadReply(c, ui, chat, thread, body, text) {
  const r = thread.request;
  const said = [];
  const { send, choices, photo } = ui;
  ui.send = async (v, ...rest) => { said.push(String(v || '')); return send(v, ...rest); };
  ui.choices = async (v, options) => { said.push(String(v || '')); return choices(v, options); };
  if (photo) ui.photo = async (img, caption, ...rest) => { said.push(String(caption || '')); return photo(img, caption, ...rest); };
  let ai = false;
  try {
    ai = await leadInThread(chat, text, { id: r.id, kind: r.kind });
  } catch (err) {
    console.error(`WhatsApp bot: AI consultation in open question of ${c.key} failed:`, err.message);
  } finally {
    ui.send = send;
    ui.choices = choices;
    if (photo) ui.photo = photo;
  }
  if (ai?.guarded) return true;
  if (!ai || !said.length) return false;
  const human = ai.intent === 'manager';
  // Вопрос стал заявкой на бронь — её карточка уже в группе, сообщение клиента не дублируем
  const now = db.getRequest(r.id);
  if (now && now.kind === 'question') {
    await forwardToGroup(c, thread, body, { bot: said.filter(Boolean).join('\n'), human })
      .catch((err) => console.error(`WhatsApp bot: forwarding ${c.key} to the group failed:`, err.message));
  }
  console.log(`WhatsApp bot: ${c.key} has open question #${r.id} — AI consultation goes on (${ai.intent})`);
  return true;
}

/**
 * Клиенту с открытой заявкой или вопросом отвечает ИИ: цены, условия, модели — сам,
 * к менеджеру — только когда нужен человек. Сообщение клиента и ответ бота — в группу.
 * ИИ выключен или не нужен (цифра, «ок», фото) — как раньше: «передал менеджеру».
 */
async function threadReply(c, ui, chat, thread, body) {
  const r = thread.request;
  const text = String(body.text || '').trim();
  // Отвечаем на языке последнего сообщения клиента, а не первого
  const said = messageLang(text);
  if (said && said !== db.getChatLanguage(c.key)) db.setChatLanguage(c.key, said);
  if (!text || !aiReady()) return statusReply(c, ui, thread, body);
  // Открытый вопрос, а разговор ведёт ИИ — консультация продолжается (подбор, фото, бронь)
  if (leadsThread(r) && await leadReply(c, ui, chat, thread, body, text)) return undefined;

  // Ответ ИИ — сначала в буфер: перед ним, если это новость, статус обращения
  const held = [];
  const { send, choices } = ui;
  ui.send = async (v) => { held.push({ text: v }); };
  ui.choices = async (v, options) => { held.push({ text: v, options }); };
  let ai = false;
  try {
    ai = await answerInThread(chat, text, { kind: r.kind, id: r.id, takenBy: r.status === 'taken' ? r.taken_by_name : null,
      model: r.kind === 'question' ? null : r.model || null, from: r.date_from || null, to: r.date_to || null });
  } catch (err) {
    console.error(`WhatsApp bot: AI in open thread of ${c.key} failed:`, err.message);
  } finally {
    ui.send = send;
    ui.choices = choices;
  }
  // 🛡 Охранник остановил бота — клиенту ничего, в группу ничего
  if (ai?.guarded) return undefined;
  if (!ai || !held.length) return statusReply(c, ui, thread, body);

  const lang = normalizeLanguage(db.getChatLanguage(c.key) || r.lang);
  const statusLine = statusNews(c, r, lang);
  if (statusLine) await send(statusLine);
  for (const m of held) await (m.options ? choices(m.text, m.options) : send(m.text));
  if (ai.intent === 'manager') {
    const hours = hoursNote(c.key, lang, held.map((m) => m.text).join('\n'), { once: true });
    const hint = leadsThread(r) ? '' : t(lang, 'new_request_hint');
    const line = [hours, hint].filter(Boolean).join('\n\n');
    if (line) await send(line);
  }
  try {
    await forwardToGroup(c, thread, body, { bot: held.map((m) => m.text).join('\n'), note: ai.intent === 'manager' ? ai.managerNote || '' : '', human: ai.intent === 'manager' });
  } catch (err) {
    console.error(`WhatsApp bot: forwarding ${c.key} to the group failed:`, err.message);
  }
  console.log(`WhatsApp bot: ${c.key} has open ${r.kind === 'question' ? 'question' : 'request'} #${r.id} — AI answered (${ai.intent})`);
}

/** Голосовое клиента → текст (внешний сервис, stt.js): бот отвечает на него, как на обычное сообщение */
async function withTranscript(c, body) {
  if (body.media !== 'voice' || String(body.text || '').trim() || !body.id || !sttConfigured()) return body;
  try {
    const media = await wabotCall('POST', '/media', { id: body.id });
    const text = await transcribe(Buffer.from(String(media.data || ''), 'base64'), media.mime || 'audio/ogg', db.getChatLanguage(c.key));
    if (!text) return body;
    noteTranscript(c.key, body.id, text);
    console.log(`WhatsApp bot: voice from ${c.key} recognized (${text.length} chars)`);
    return { ...body, text };
  } catch (err) {
    console.error(`WhatsApp bot: voice from ${c.key} not recognized:`, err.code || err.message);
    return body;
  }
}

/**
 * Клиент ответил (свайпом) на фото модели, которое прислал бот: какая это модель (из подписи «1️⃣ *MG3*»).
 * Подпись — из журнала переписки по id сообщения; нет в журнале — из самого ответа (если это фото от бота)
 */
function repliedModel(c, body) {
  if (!body.quotedId) return null;
  const caption = botPhotoCaption(c.key, body.quotedId) ?? (body.quotedPhoto && body.quotedOwn ? body.quotedText : null);
  return caption ? modelOfCaption(c.key, caption) : null;
}

/** Кто пишет по номеру (staffSender.js): сотрудник, агент или клиент (null) */
const writerOf = (c) => {
  try {
    return senderOf({ channel: 'whatsapp', phone: c.phone, chatId: c.jid }) || (isWork(c.jid) ? workLine.partner(c.key) : null);
  } catch (err) {
    console.error(`WhatsApp bot: staff check of ${c.key} failed:`, err.message);
    return null;
  }
};
/** Пишет сотрудник (курьер, механик…) */
const staffOf = (c) => { const who = writerOf(c); return who?.kind === 'staff' ? who : null; };
/** Пишет агент («Доступы» или отметка «🤝 Это агент») */
const agentOf = (c) => { const who = writerOf(c); return who?.kind === 'agent' ? who : null; };

/**
 * Сотрудник или агент пишет боту: без продаж, ИИ и напоминаний. Открытая заявка — сообщение в неё
 * (группе или тому, кто её ведёт); нет — новая заявка с отметкой «👷 Сотрудник» («🤝 Агент») и
 * короткий ответ «Принято, передал команде» («Спасибо, передали менеджеру»)
 */
async function staffInbound(c, ui, body, who) {
  const text = String(body.text || '').trim();
  const agent = who.kind === 'agent';
  // Ответ на вопрос или задание с пульта — в ту же карточку, а не новой заявкой (apTasks.js)
  if (!agent) {
    try {
      const { heardStaff } = await import('./apTasks.js');
      if (heardStaff({ phone: c.phone, chatKey: c.key, channel: isWork(c.jid) ? 'work' : 'bot', text, quotedId: body.quotedId || null, media: body.media || null, id: body.id || null, name: who.name || '' })) return undefined;
    } catch (err) { console.error(`Pult: answer of staff ${c.key} not read:`, err.message); }
  }
  // Автопилот «Ответы сотрудникам и агентам»: отвечает сам; не знает — прежний путь, заявка команде
  try {
    if (await staffDirect({ key: c.key, jid: c.jid, phone: c.phone, name: c.name }, body, who, { reply: (t) => wabotSend(c.jid, t), past: [...workLine.past(c.key), ...messagesOf(c.key, 12)].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)) })) return undefined;
  } catch (err) { console.error(`Autopilot staff: ${c.key} not answered:`, err.code || err.message); }
  // Рабочий телефон: коллеге не отвечаем «передал команде» — вопрос уже на пульте (apStaff.js)
  if (!agent && isWork(c.jid)) return undefined;
  // Только цифра или ответ на старое меню клиента — не вопрос команде: подсказка «напишите «тест»»,
  // заявку не создаём и в группу не шлём (агенту подсказки про «тест» нет — его цифра идёт менеджеру)
  if (!agent && !body.media && text && (isBareNumber(text) || pickChoice(c.key, text))) {
    console.log(`WhatsApp bot: staff ${c.key} answered a menu — hint, no request`);
    ui.allowRepeat = true;
    await ui.send(t(normalizeLanguage(messageLang(text) || db.getChatLanguage(c.key) || 'en'), 'staff_hint'));
    return undefined;
  }
  const thread = openThread(c);
  if (thread) {
    if (!thread.request.sender) markRequestSender(thread.request.id, who);
    await forwardToGroup(c, thread, body, { human: true })
      .catch((err) => console.error(`WhatsApp bot: forwarding staff ${c.key} failed:`, err.message));
    console.log(`WhatsApp bot: ${who.kind} ${c.key} wrote to open request #${thread.request.id}`);
    return undefined;
  }
  const lang = normalizeLanguage(messageLang(text) || db.getChatLanguage(c.key) || 'en');
  const label = body.media ? g(MEDIA_KEYS[body.media] || 'wa.media.other') : '';
  const request = db.createRequest({
    channel: 'whatsapp', kind: 'question', clientChatId: c.jid, clientName: c.name || who.name || null,
    clientPhone: c.phone ? `+${c.phone}` : null, lang, comment: text || label || null,
    sender: agent ? 'agent' : 'staff', senderNote: who.note || who.name || null
  });
  console.log(`WhatsApp bot: ${who.kind} ${c.key} wrote — request #${request.id}`);
  try {
    await publishRequest(request);
  } catch (err) {
    console.error(`Request #${request.id}: publishing failed:`, err.message);
  }
  // Вложение — следом за карточкой (менеджеры видят его в группе)
  if (body.media) await forwardToGroup(c, { request: db.getRequest(request.id) || request }, { ...body, text: '' }, { first: true }).catch(() => null);
  db.setSetting(`wa_status:${c.key}`, statusSignature(request));
  ui.allowRepeat = true;
  await ui.send(t(lang, agent ? 'agent_got' : 'staff_got'));
  return undefined;
}

async function handleClient(c, rawBody, more = null) {
  const heard = await withTranscript(c, rawBody);
  // Голосовое: охранник проверяет и слова расшифровки (взлом бота, чужие данные)
  if (heard !== rawBody && await guardTranscript(c.key, { text: heard.text })) return undefined;
  // Своя копия: клиент может дописать, пока ИИ думает (absorb), — тогда здесь будет весь текст
  const body = { ...heard };
  // Пока ИИ думал и пока мы собирали ответ, разговор мог взять менеджер или бота остановил охранник — бот молчит
  const stopped = () => heldBy(c.key) || (guardStops(c.key) && !staffOf(c));
  const hushed = () => {
    if (!stopped()) return false;
    console.log(`WhatsApp bot: the answer to ${c.key} is not sent — the bot was stopped in this chat`);
    return true;
  };
  const ui = wabotUi(c.key, async (text) => {
    if (hushed()) return;
    const last = lastReply.get(c.key);
    // Тот же вопрос дважды подряд не повторяем (кроме «передал менеджеру» — его клиент ждёт на каждое сообщение)
    if (!ui.allowRepeat && last && alike(last.text, text) >= 0.97 && Date.now() - last.at < REPEAT_MS) {
      console.log(`WhatsApp bot: same reply to ${c.key} not repeated`);
      return;
    }
    lastReply.set(c.key, { text, at: Date.now() });
    if (lastReply.size > 2000) lastReply.delete(lastReply.keys().next().value);
    await wabotSend(c.jid, text);
  }, async (photo, caption) => (hushed() ? null : wabotSendImage(c.jid, photo.toString('base64'), caption)));
  const chat = {
    channel: 'whatsapp', key: c.key, id: c.jid, name: c.name, phone: c.phone ? `+${c.phone}` : null, ui,
    managerOption: true,
    // Клиент дописал, пока ИИ думал: забираем — ответим на всё одним сообщением (client.js, withAll)
    absorb: () => {
      const got = absorbBurst(c.key);
      if (!got) return null;
      if (more) more(got.ids); else got.ids.forEach(doneIncoming);
      const quoted = [...got.parts].reverse().find((b) => b.quotedId);
      if (quoted) chat.repliedTo = repliedModel(c, quoted);
      const extra = got.parts.map((b) => String(b.text || '').trim()).filter(Boolean).join('\n');
      body.text = [String(body.text || '').trim(), extra].filter(Boolean).join('\n');
      return extra;
    },
    stopped,
    // Новая заявка: клиент только что получил её номер — статус «ждёт менеджера» не повторяем
    afterRequest: (request) => db.setSetting(`wa_status:${c.key}`, statusSignature(request)),
    // Сотрудник начал или закончил «тест»: старое меню не в счёт
    onTestReset: () => clearChoices(c.key),
    onManager: async (lang, ai = {}) => {
      let question = null;
      await ui.send(await askManager(c, lang, { ...ai, onNew: (r) => { question = r; } }));
      // Новый вопрос ушёл менеджеру, источник неизвестен — «откуда узнали» (один раз)
      if (question) await askHeardAfterQuestion(chat, lang, question, { priority: ai.priority });
    }
  };
  const text = String(body.text || '').trim();
  // Ответ на фото модели: «хочу этот», «беру», 👍 — точный выбор; вопрос про неё — ИИ знает, про какую
  chat.repliedTo = repliedModel(c, body);
  try {
    // Сотрудник (курьер, механик…) — коротко, без продаж. «тест» — 2 часа бот говорит с ним как с
    // клиентом (меню, даты, модели), «стоп тест» — раньше (staffSender.js)
    const staff = staffOf(c);
    if (staff) {
      if (!body.media && await staffTestCommand(chat, text)) return undefined;
      if (!clientTestOf({ channel: 'whatsapp', phone: c.phone, chatId: c.jid })) return await staffInbound(c, ui, body, staff);
    }
    // Агент («Доступы» или «🤝 Это агент» в заявке) — без продаж и «Передать?»: сразу менеджеру
    const agent = staff ? null : agentOf(c);
    if (agent) return await staffInbound(c, ui, body, agent);
    // 🆘 Авария: отвечает код — все ли целы, место, фото, рабочий номер; без торга и обещаний (accidentTalk.js)
    if (await accidentAnswer(chat, { text, media: body.media || '' })) return undefined;
    // Бот спросил про скидку: какую хотите, забронируете ли сегодня (apDiscount.js) — и при открытой заявке
    if (text && await discountReply(chat, text)) return undefined;
    // Бот сверял наличные: «да», другая сумма (apClientCash.js)
    if (text && !body.media && await clientCashReply(chat, text)) return undefined;
    // Вечером спросили, привезёт технику или забирать: «привезу», «заберите в 12», «там же» (apReturns.js)
    if (text && ['', 'location'].includes(body.media || '') && await returnReply(chat, text)) return undefined;
    // Автопилот ведёт оплату (apDeal.js): чек — фото или PDF, «оплатил», другой способ, «пришлите реквизиты ещё раз»
    // Не чек — может быть паспорт или права к договору (apContract.js)
    if (['photo', 'document'].includes(body.media) && await clientFile(chat, { media: body.media, mime: body.mime || null, load: () => (body.id ? waMedia(body.id) : null) })) return undefined;
    if (text && !body.media && await dealReply(chat, text)) return undefined;
    // Бот спросил «Передать менеджеру?»: «да» — заявка, иначе разговор идёт дальше (botHandoff.js)
    if (text && await pendingReply(chat, text)) return undefined;
    if (chat.repliedTo && await pickByReply(chat, chat.repliedTo, text)) return undefined;
    const choice = text ? pickChoice(c.key, text, body.gotAt) : null;
    if (choice) return await handleClientChoice(chat, choice.action, choice.value);
    // Язык — по первому сообщению (кириллица, тайский, китайский)
    if (text && !db.getChatLanguage(c.key)) {
      const lang = detectLanguage(text);
      if (lang) {
        db.setChatLanguage(c.key, lang);
        if (db.getSession(c.key)?.step === 'lang') db.clearSession(c.key);
      }
    }
    // Бот спросил «аренда ещё актуальна?» (тихая заявка): «да», «нет», «уже взял» — ответ на вопрос;
    // клиент снова написал после архива «не ответил» — заявка опять «В работе» (requestFollowup.js)
    if (text && await followupText(chat, text)) return undefined;
    // Открытая заявка и не начат новый диалог: статус + сообщение — менеджеру.
    // «старт», «0» или ссылка с сайта, от агента («Code: K7M», «[ref:…]») — новая заявка
    const fresh = isRestartText(text) || text === '0' || hasSourceMark(text);
    // Бот спросил «откуда узнали»: ответ — в заявку; другое — вопрос снят, сообщение видит ведущий заявки
    if (!fresh && await heardStep(chat, text)) return undefined;
    const session = db.getSession(c.key);
    // Разговор с ИИ после вопроса менеджеру (шаг «ai») — тоже через открытое обращение:
    // сообщение клиента видят менеджеры, консультация продолжается
    if ((!session || session.step === 'ai') && !fresh) {
      const thread = openThread(c);
      if (thread) return await threadReply(c, ui, chat, thread, body);
    }
    if (!text && body.media) {
      const lang = db.getChatLanguage(c.key);
      if (lang && session) return await ui.send(t(lang, 'media_unsupported'));
    }
    // Номер пришёл раньше списка: ИИ видит его последним и принял бы за выбор — говорим прямо
    const early = !choice && numberOf(text) > 0 && body.gotAt && menuWaits(c.key);
    return await handleClientText(chat, early ? `${text} (written before the list of options was shown, not a choice from it)` : text);
  } finally {
    await ui.flush();
  }
}

/* ---------------------------------------------- Рабочая группа WhatsApp */

// «Взять»: «+», «+14», «беру 14», «#14 беру»… Без ответа на карточку сообщение должно быть
// ТОЛЬКО этим (иначе «+66 81…» с номером телефона приняли бы за заявку #66)
const TAKE_WORD = '(?:\\+|➕|беру|взял|взяла|возьму|take|taken|mine|รับ)';
// 👍 и ✋ — «взять» только в ответ на карточку: просто 👍 в группе — обычное «ок»
const TAKE_REPLY_WORD = '(?:\\+|➕|✋|👍|беру|взял|взяла|возьму|take|taken|mine|รับ)';
const DECLINE_WORD = '(?:-|—|➖|не могу|не смогу|can\'?t|cannot)';
const NUM = '\\s*#?\\s*(\\d{1,6})?\\s*[!.)]*\\s*';
const TAKE_START = new RegExp(`^\\s*${TAKE_REPLY_WORD}`, 'i');
const DECLINE_START = new RegExp(`^\\s*${DECLINE_WORD}`, 'i');
const TAKE_ONLY = new RegExp(`^\\s*${TAKE_WORD}${NUM}$`, 'i');
const DECLINE_ONLY = new RegExp(`^\\s*${DECLINE_WORD}${NUM}$`, 'i');
const OPEN_HOURS = 3;

/** Карточка заявки из HTML Telegram → разметка WhatsApp */
export function htmlToWa(html) {
  return String(html)
    .replace(/<b>([\s\S]*?)<\/b>/g, '*$1*')
    .replace(/<i>([\s\S]*?)<\/i>/g, '_$1_')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}

/** Новая заявка → карточкой в рабочую группу WhatsApp; false — группа не выбрана или бот не на связи */
export async function postRequestToWaGroup(request) {
  if (!wabotConfigured || !status.groupId || !wabotStatus().connected) return false;
  const id = await wabotSend(status.groupId, `${htmlToWa(formatStaffRequest(request))}\n\n${g('wa.takeHint', { id: request.id })}`);
  db.setWaGroupMessage(request.id, status.groupId, id);
  return true;
}

/** Заявку взяли в Telegram или на сайте — пишем об этом и в группу WhatsApp (ответом на карточку) */
export async function noteTakenInWaGroup(request, via = 'tg') {
  if (!request.wa_group_id || !request.wa_group_message_id || !wabotStatus().connected) return;
  await wabotSend(request.wa_group_id, g(via === 'portal' ? 'wa.takenInPortal' : 'wa.takenElsewhere', { what: wordOf(request, true), id: request.id, name: request.taken_by_name }),
    { id: request.wa_group_message_id, fromMe: true, text: g('card.title', { id: request.id }).replace(/<[^>]+>/g, '') });
}

/**
 * Сообщение рабочей группы (wabot передаёт только ответы на сообщения и короткие
 * «+», «+14», «беру», «-»). Какая заявка: ответ на карточку → её; «+14» → №14;
 * просто «+» → единственная невзятая за последние 3 часа (несколько — спросим номер).
 */
async function handleGroupReply(body) {
  // Сразу после перезапуска: ждём отметки бота, а не пропускаем ответ (заявка №139: «+139» потерялся)
  if (!(await linkReady())) console.error(`WhatsApp group: a reply came, but the bot has not reported its status yet (group ${status.groupId ? 'known' : 'unknown'})`);
  const groupId = status.groupId;
  // Финансовая группа: ответ бухгалтера на вопрос Аналитика (analystQuestions.js)
  const fin = wabotSettings().financeGroup;
  if (fin && body.groupId === fin && body.groupId !== groupId) {
    const { financeReply } = await import('./analystQuestions.js');
    // Пока разбора ответов бухгалтера нет — ответ просто пропускаем
    if (typeof financeReply === 'function') await financeReply(body);
    return;
  }
  if (body.groupId && body.groupId !== groupId) {
    console.log(`WhatsApp group: a reply from another group skipped${groupId ? '' : ' — the work group is not chosen'}`);
    return;
  }
  const text = String(body.text || '').trim();
  const author = digits(body.author);
  let name = body.authorName ? String(body.authorName).slice(0, 80) : author ? `+${author}` : 'WhatsApp';
  try { name = (await staffPhones()).get(author) || name; } catch { /* имя из WhatsApp */ }
  const who = `«${name}» (+${author || '?'}, WhatsApp name «${body.authorName || '-'}»)`;
  const reply = { id: body.id, participant: body.authorJid || undefined, text };
  const say = (key, params) => wabotSend(groupId, g(key, params), reply).catch((err) => console.error('WhatsApp group reply failed:', err.message));

  const carded = body.quotedId ? db.requestByWaGroupMessage(String(body.quotedId)) : null;
  // Ответ на карточку: «+» или «беру…» в начале. Без ответа: сообщение — только «+» / «+14» / «-14»
  const only = text.match(TAKE_ONLY) || text.match(DECLINE_ONLY);
  const isTake = carded ? TAKE_START.test(text) : TAKE_ONLY.test(text);
  const isDecline = !isTake && (carded ? DECLINE_START.test(text) : DECLINE_ONLY.test(text));
  if (!isTake && !isDecline) {
    if (body.quotedId) console.log(`WhatsApp group: reply from ${who} is not «+» / «-» — ignored`);
    return;
  }
  const number = only?.[1] ? Number(only[1]) : null;
  const since = new Date(Date.now() - OPEN_HOURS * 3600000).toISOString();
  const open = groupId ? db.openRequestsInWaGroup(groupId, since) : [];
  const list = open.map((r) => `#${r.id}`).join(', ');

  let request = carded;
  if (!request && number) {
    request = db.getRequest(number);
    if (!request || request.channel === 'test') {
      console.log(`WhatsApp group: ${who} wrote «${text}» — no request #${number}`);
      if (isTake) await say(open.length ? 'wa.notFound' : 'wa.noneOpen', { id: number, list });
      return;
    }
  }
  if (!request) {
    if (open.length === 1) [request] = open;
    else if (open.length > 1) {
      console.log(`WhatsApp group: ${who} wrote «${text}» — several new requests (${list}), asked which one`);
      if (isTake) await say('wa.pickOne', { list, first: open[0].id });
      return;
    } else {
      // Невзятых нет: если заявку только что взяли — скажем кто, иначе молчим («+» мог быть о другом)
      const recent = isTake && groupId ? db.recentlyTakenInWaGroup(groupId, new Date(Date.now() - 15 * 60000).toISOString())[0] : null;
      console.log(`WhatsApp group: ${who} wrote «${text}» — no new requests${recent ? `, #${recent.id} taken by «${recent.taken_by_name}»` : ''}`);
      if (recent) await say('wa.alreadyTaken', { what: wordOf(recent, true), id: recent.id, name: recent.taken_by_name });
      return;
    }
  }

  if (isTake) {
    if (!db.takeRequest(request.id, `wa:${author}`, name)) {
      const cur = db.getRequest(request.id);
      console.log(`Request #${request.id}: «${text}» from ${who} — already taken by «${cur?.taken_by_name}» (${cur?.taken_by_id})`);
      if (cur?.status === 'taken') await say('wa.alreadyTaken', { what: wordOf(cur, true), id: cur.id, name: cur.taken_by_name });
      return;
    }
    console.log(`Request #${request.id} taken in the WhatsApp group by ${who}, ${carded ? 'reply to the card' : number ? `by number «${text}»` : `plain «${text}» (the only new request)`}`);
    await say('wa.taken', { what: wordOf(request), id: request.id, name });
    await onRequestTaken(db.getRequest(request.id), 'wa');
    return;
  }
  if (request.status !== 'new') return;
  const updated = db.addDecline(request.id, name);
  console.log(`Request #${request.id}: ${who} can't take it`);
  await wabotCall('POST', '/react', { jid: groupId, id: body.id, participant: body.authorJid, emoji: '👌' })
    .catch((err) => console.error('WhatsApp reaction failed:', err.message));
  await refreshStaffMessage(updated).catch((err) => console.error('Telegram card refresh failed:', err.message));
}

/* ---------------------------------------------------- Внутренний API */

export async function handleWabotInternal(req, res, url) {
  // Прошлые переписки рабочего телефона: WhatsApp отдаёт их один раз, при привязке
  if (url.pathname === '/internal/wabot/history') {
    const body = await readJson(req, 256 * 1024);
    if (body.line === 'work') (await import('./workPhone.js')).workHistory(body.items);
    return sendJson(res, 200, { ok: true });
  }
  if (url.pathname === '/internal/wabot/status') {
    const body = await readJson(req, 64 * 1024);
    if (body.line === 'work') await (await import('./workPhone.js')).workStatus(body); else saveStatus(body);
    return sendJson(res, 200, { ok: true });
  }
  // Сообщения дошли до клиентов («две галочки»)
  if (url.pathname === '/internal/wabot/delivered') {
    const { ids, line } = await readJson(req);
    markDelivered(line === 'work' && Array.isArray(ids) ? ids.map(onWork) : ids);
    return sendJson(res, 200, { ok: true });
  }
  if (url.pathname === '/internal/wabot/message') {
    const body = await readJson(req, 64 * 1024);
    if (body.line === 'work') return (await import('./workPhone.js')).workMessage(body, res);
    if (['client', 'group', 'manual'].includes(body.kind)) count(`wa.in.${body.kind}`);
    if (body.kind === 'manual') {
      // Очередь WhatsApp-бота повторяет, если не дождалась ответа: второй раз не записываем
      if (body.id && !db.markEventProcessed(`wabot-own:${body.id}`)) return sendJson(res, 200, { ok: true });
      // Кто-то написал клиенту с телефона бота — только отмечаем: бот не замолкает никогда
      console.log(`WhatsApp bot: a message to ${digits(body.phone) ? `+${digits(body.phone)}` : body.jid} was typed on the bot phone`);
      // В журнал переписки — от «📱 WhatsApp» (написали с телефона компании или из WhatsApp Web)
      if (body.jid) {
        const logged = logOut({ key: waKey(body.phone, body.jid), address: body.jid, channel: 'whatsapp', text: body.text || '', media: body.media || null, who: 'manager', staff: { name: '📱 WhatsApp' } });
        if (body.media === 'photo' && body.id) attachImageLater(logged, () => waMedia(body.id), 'photo (company phone)');
      }
      return sendJson(res, 200, { ok: true });
    }
    if (body.kind === 'group') {
      const inId = keepIncoming('wa_group', `wag:${body.id || Date.now()}`, null, body);
      sendJson(res, 200, { ok: true });
      if (inId === 0) return undefined;
      workOn(inId, () => handleGroupReply(body)).catch((err) => console.error('WhatsApp group reply failed:', err.message));
      return undefined;
    }
    if (body.kind === 'client') return clientMessage(body, res);
    if (body.kind === 'reaction') {
      const { heardReaction } = await import('./apTasks.js');
      return sendJson(res, 200, { ok: heardReaction({ id: String(body.id || ''), emoji: body.emoji, author: body.phone, name: String(body.name || '').slice(0, 80) }) });
    }
    return sendJson(res, 400, { error: 'bad_kind' });
  }
  return sendJson(res, 404, { error: 'not_found' });
}

/** Сообщение клиента (любая из двух линий): в журнал переписки, потом — ответ */
export function clientMessage(body, res) {
  // Повторная доставка того же сообщения — уже ответили
  if (body.id && !db.markEventProcessed(`wabot:${body.id}`)) {
    console.log(`WhatsApp bot: message ${body.id} already handled`);
    return sendJson(res, 200, { ok: true, read: false });
  }
  // Каждое сообщение клиента — в журнал переписки (даже если бот этому номеру не отвечает)
  const key = waKey(body.phone, body.jid);
  // Клиент написал с рекламы (карточка объявления): объявление и источник — для «Маркетинга» и агента
  if (body.ad && typeof body.ad === 'object') {
    try {
      const code = rememberChatAd(key, body.ad);
      console.log(`WhatsApp bot: ${key.slice(0, 6)}… came from an ad${body.ad.adId ? ` ${String(body.ad.adId).slice(0, 30)}` : ''} → source ${code || 'none (no «Реклама» source)'}`);
    } catch (err) { console.error('WhatsApp bot: ad not saved:', err.message); }
  }
  if (body.jid) {
    const logged = logClientIn({ channel: 'whatsapp', key, address: body.jid, name: body.name || '', phone: digits(body.phone) ? `+${digits(body.phone)}` : null, text: body.text || '', media: body.media || null, extId: body.id || null });
    // Фото клиента — сохраняем, пока WhatsApp-бот его помнит (в портале — миниатюра)
    if (body.media === 'photo' && body.id) attachImageLater(logged, () => waMedia(body.id), `photo from ${key}`);
  }
  const c = acceptClient(body);
  // Ответ клиенту — следом; до него сообщение лежит в inbox: перезапуск сервера его не сотрёт
  const inId = c ? keepIncoming('wa', `wa:${body.id || `${key}:${Date.now()}`}`, c.key, body) : null;
  // Отвечаем сразу: что бот ответит клиенту, решено; сам ответ — следом
  const late = Boolean(inId) && tooLate(body.ts);
  sendJson(res, 200, { ok: true, read: Boolean(c) && !late });
  // Пролежало больше 3 часов, пока сервер не работал: бот уже не отвечает, разговор — менеджерам
  if (late) {
    console.log(`WhatsApp bot: message ${body.id} waited since ${String(body.ts).slice(0, 16)} — left to people`);
    lateIncoming(inId);
  } else if (c && inId !== 0) takeClient(c, body, inId);
  return undefined;
}

/* ------------------------------------------- Сайт сотрудников (Маркетинг) */

function needEdit(staff) {
  if (!can(staff, 'marketing.edit')) throw new HttpError(403, 'read_only');
}

/**
 * Список групп бота: живой — запоминаем; пустой (WhatsApp временно не отдаёт список
 * после перезапуска) — показываем последний известный, чтобы выбор групп не «слетал»
 */
function groupsForPortal(live) {
  const list = Array.isArray(live) ? live : [];
  if (list.length) {
    const json = JSON.stringify(list);
    if (db.getSetting('wabot_groups_seen') !== json) db.setSetting('wabot_groups_seen', json);
    return { groups: list, groupsStale: false };
  }
  let seen = [];
  try { seen = JSON.parse(db.getSetting('wabot_groups_seen') || '[]'); } catch { /* нет */ }
  return { groups: Array.isArray(seen) ? seen : [], groupsStale: true };
}

export async function wabotPortalStatus(staff, req, res) {
  if (!can(staff, 'marketing.view')) throw new HttpError(403, 'no_section_access');
  const base = {
    settings: wabotSettings(), canEdit: can(staff, 'marketing.edit'), members: status.members.size, today: status.today,
    // «Привязать номер заново» — только владелец и админ; отчётов ждут бота
    canRelink: canRelink(staff), outbox: outboxSize(),
    // Рабочая группа наблюдателя — подсказка, куда писать события парка; группа бухгалтера — куда деньги
    observerGroup: observerGroup(),
    financeGroup: observerFinanceGroup()
  };
  let live;
  try {
    live = await wabotCall('GET', '/status');
  } catch (err) {
    return sendJson(res, 200, { ...base, ...wabotStatus(), reachable: false, error: err.code });
  }
  sendJson(res, 200, {
    ...base,
    reachable: true,
    down: live.status === 'connected' ? null : downOf(live, db.getSetting('wabot_last_ok')),
    status: live.status,
    qr: live.qrSvg ? `data:image/svg+xml;base64,${Buffer.from(live.qrSvg).toString('base64')}` : null,
    pairingCode: live.pairingCode,
    me: live.me,
    ...groupsForPortal(live.groups),
    limitedAt: live.limitedAt || null,
    groupId: live.groupId,
    groupSubject: live.groupSubject,
    lastInboundAt: live.lastInboundAt,
    today: live.today
  });
}

export async function wabotPortalSettings(staff, req, res) {
  needEdit(staff);
  const result = saveWabotSettings(await readJson(req));
  console.log(`WhatsApp bot mode «${result.mode}», Telegram copy ${result.telegramCopy ? 'on' : 'off'}, fleet events ${result.eventsGroup ? 'on' : 'off'}, money ${result.financeGroup ? 'to the finance group' : 'to the work group'} set by ${staff.email}`);
  sendJson(res, 200, { ok: true, settings: result });
}

export async function wabotPortalConfig(staff, req, res) {
  needEdit(staff);
  const { groupId } = await readJson(req);
  const result = await wabotCall('POST', '/config', { groupId: groupId ? String(groupId) : null });
  status.groupId = result.groupId || null;
  status.groupSubject = result.groupSubject || null;
  rememberGroup();
  sendJson(res, 200, result);
}

export async function wabotPortalPair(staff, req, res) {
  needEdit(staff);
  const { phone } = await readJson(req);
  sendJson(res, 200, await wabotCall('POST', '/pair', { phone: String(phone || '') }));
}

const canRelink = (staff) => roleOf(staff) === 'owner' || can(staff, 'access.admin');

/**
 * «Привязать номер заново» (бот давно не на связи): стереть сессию WhatsApp на сервере и показать
 * QR-код. Только владелец и админ. Отчёты в очереди остаются и уйдут после привязки
 */
export async function wabotPortalRelink(staff, req, res) {
  if (!canRelink(staff)) throw new HttpError(403, 'owner_or_admin_only');
  console.log(`WhatsApp bot re-link started by ${staff.email}`);
  db.setSetting('wabot_last_ok', '');
  sendJson(res, 200, await wabotCall('POST', '/relink'));
}

export async function wabotPortalLogout(staff, req, res) {
  needEdit(staff);
  console.log(`WhatsApp bot unlinked by ${staff.email}`);
  // Отвязали нарочно — оповещение «бот не на связи» не нужно
  db.setSetting('wabot_last_ok', '');
  sendJson(res, 200, await wabotCall('POST', '/logout'));
}

/** Сообщение в рабочей группе WhatsApp ответом на карточку заявки (действие из портала) */
/** Фото клиента (например, из Telegram) — в WhatsApp-группу заявки */
export async function imageInWaGroup(request, buffer) {
  if (!request?.wa_group_id || !request.wa_group_message_id || !buffer || !wabotStatus().connected) return false;
  await wabotCall('POST', '/send-image', { to: request.wa_group_id, data: buffer.toString('base64'), caption: '' });
  return true;
}

export async function noteInWaGroup(request, text, meta = {}) {
  if (!request?.wa_group_id || !request.wa_group_message_id || !wabotStatus().connected) return false;
  // meta.mentions — отметки @ сотрудников (номер), в тексте «@<цифры>» (requestSnatched.js: @ведущего)
  await wabotSend(request.wa_group_id, text, { id: request.wa_group_message_id, fromMe: true, text: g('card.title', { id: request.id }).replace(/<[^>]+>/g, '') }, meta);
  return true;
}
