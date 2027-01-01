/**
 * ============================================================================
 * KOKON — WhatsApp-бот для клиентов (номер компании, например +66 98 227 6467)
 * ============================================================================
 * Подключается к номеру как «связанное устройство» (как WhatsApp Web) через
 * Baileys. Телефон с этим номером остаётся главным: менеджеры отвечают с него
 * или из WhatsApp Web, как обычно.
 *
 * Правила, чтобы номер не заблокировали и бот никому не мешал:
 *   - пишет ТОЛЬКО по команде бота-сервера (POST /send): ответ клиенту, который
 *     написал сам, и карточку заявки в выбранную рабочую группу. Рассылок нет;
 *   - перед ответом «печатает» 1–4 секунды, не чаще 25 сообщений в минуту;
 *   - не ставит «онлайн» (иначе телефон перестанет получать уведомления);
 *   - из групп читает только выбранную рабочую и передаёт боту-серверу только
 *     ответы на сообщения и короткие «+», «+14», «беру», «-» (так берут заявку);
 *   - сообщение, которое менеджер написал клиенту сам, передаёт боту-серверу —
 *     тогда бот в этом чате замолкает.
 *
 * Второй экземпляр этого же модуля (контейнер workphone, LINE=work) ведёт рабочий телефон: передаёт боту-серверу
 * личные чаты и все группы, кроме списка /skip; при привязке — прошлые переписки (history.js). Пока номер не привязан,
 * к WhatsApp не подключается: код появляется, когда в портале открыли «Рабочий телефон» (/wake).
 *
 * Связь с ботом — только внутри Docker-сети, с общим секретом INTERNAL_SECRET:
 *   wabot → бот:  http://bot:3001/internal/wabot/{message,status}
 *   бот → wabot:  http://wabot:3200/{status,send,delete,forward,react,config,pair,logout,relink}
 * ============================================================================
 */

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import makeWASocket, {
  useMultiFileAuthState, DisconnectReason, Browsers, normalizeMessageContent, getContentType, generateMessageIDV2, downloadMediaMessage,
  WAMessageStubType,
  fetchLatestWaWebVersion, fetchLatestBaileysVersion
} from 'baileys';
import QRCode from 'qrcode';
import { pickVersion, shouldResetRoute, parseGoodVersion, sameVersion, versionText } from './reconnect.js';
import { createSpool, postTo } from './spool.js';
import { deliveredIds } from './acks.js';
import { packHistory, historyRow } from './history.js';
import { CODE_MS, CODE_QR_MS, unfinished, isLinked, codeAlive, refusal } from './pairing.js';
import { unlinkReason } from './unlinked.js';

const DATA_DIR = process.env.DATA_DIR || '/data';
const AUTH_DIR = path.join(DATA_DIR, 'auth');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
// Последняя версия WhatsApp Web, с которой вход прошёл (reconnect.js)
const GOOD_VERSION_FILE = path.join(DATA_DIR, 'wa-version.json');
// Пока файла нет (первый запуск после обновления 14.12.2026) — версия, с которой бот входил до обрыва в тот день
const SEED_GOOD_VERSION = [2, 3000, 1058857603];
const BOT_URL = (process.env.BOT_INTERNAL_URL || 'http://bot:3001').replace(/\/+$/, '');
const SECRET = process.env.INTERNAL_SECRET || '';
const PORT = Number(process.env.PORT) || 3200;
// Какой номер ведёт этот экземпляр: null — номер компании, work — рабочий телефон
const LINE = process.env.LINE === 'work' ? 'work' : null;
const HEARTBEAT_MS = 2 * 60 * 1000;
// Сообщения старше этого (весь сервер был выключен) не берём. На то, что старше 3 часов, бот уже не ответит —
// сервер отдаст разговор менеджерам (server/src/inbox.js)
const MAX_AGE_MS = 2 * 86400 * 1000;
// «+» в группе, который пришёл, пока бот перезапускался, ещё имеет смысл в течение 30 минут
const GROUP_MAX_AGE_MS = 30 * 60 * 1000;
const RATE_PER_MINUTE = LINE ? 15 : 25;
// Столько рабочий телефон ждёт привязки после того, как в портале открыли код
const AWAKE_MS = 10 * 60 * 1000;

/* ------------------------------------------------------------ Журнал */

const log = (...args) => console.log(new Date().toISOString(), ...args);

/* ------------------------------------------- Журнал в памяти (диагностика) */

// Последние строки журнала — бот-сервер отдаёт их разработчику (bot.jetmobility.org/diag)
const logLines = [];
for (const [method, level] of [['log', 'INFO'], ['warn', 'WARN'], ['error', 'ERROR']]) {
  const original = console[method].bind(console);
  console[method] = (...args) => {
    original(...args);
    const text = args.map((a) => (typeof a === 'string' ? a : a instanceof Error ? a.message : JSON.stringify(a))).join(' ');
    // log() уже ставит время первым — уровень пишем после него
    const m = /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z) ?/.exec(text);
    logLines.push(`${m ? m[1] : new Date().toISOString()} ${level} ${m ? text.slice(m[0].length) : text}`);
    if (logLines.length > 3000) logLines.shift();
  };
}
const recentLog = (minutes) => {
  const since = new Date(Date.now() - minutes * 60000).toISOString();
  return logLines.filter((l) => l.slice(0, 24) >= since).join('\n');
};

// Baileys ждёт логгер в стиле pino; пишем только предупреждения и ошибки
const quiet = {
  level: 'warn',
  child() { return quiet; },
  trace() {}, debug() {}, info() {},
  warn(obj, msg) { console.warn('[wa]', msg || '', typeof obj === 'string' ? obj : obj?.err?.message || ''); },
  error(obj, msg) { console.error('[wa]', msg || '', typeof obj === 'string' ? obj : obj?.err?.message || ''); },
  fatal(obj, msg) { console.error('[wa:fatal]', msg || '', obj?.err?.message || ''); }
};

/* ---------------------------------------------------------- Настройки */

function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch {
    return { groupId: null, groupSubject: null };
  }
}

function saveConfig() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
}

let config = loadConfig();

const bangkokDay = (ms) => new Date(ms + 7 * 3600000).toISOString().slice(0, 10);

const state = {
  status: 'starting', // starting | idle (рабочий телефон не привязан, код не просили) | qr | connected | reconnecting | logged_out
  qrSvg: null,
  pairingCode: null,
  // До какой минуты код действует
  pairingUntil: null,
  me: null,
  // Последний полученный список групп — с диска: после перезапуска WhatsApp может
  // какое-то время не отдавать список («rate-overlimit»), а выбор групп в портале нужен сразу
  groups: Array.isArray(config.groups) ? config.groups : [],
  // Телефоны участников рабочей группы: им бот как клиентам не отвечает
  members: [],
  error: null,
  // Не на связи: код последнего обрыва, неудачных входов подряд, какой версией входим
  lastCode: null,
  attempts: 0,
  version: null,
  goodVersion: null,
  fallback: false,
  routeReset: false,
  connectedAt: null,
  lastInboundAt: null,
  today: { date: null, received: 0, sent: 0 },
  // Сообщения, которые WhatsApp не дал расшифровать (обычно досылает сам через минуту)
  undecrypted: []
};

function countToday(field) {
  const day = bangkokDay(Date.now());
  if (state.today.date !== day) state.today = { date: day, received: 0, sent: 0 };
  state.today[field]++;
}

/* ------------------------------------------------------ Связь с ботом */

// Сообщения клиентов и ответы в группе ждут сервер на диске (spool.js) и уходят строго по очереди —
// так сервер получает сообщения клиента в том же порядке
const post = postTo(BOT_URL, SECRET, 20000);
const spool = createSpool({
  dir: path.join(DATA_DIR, 'queue'), send: post, log,
  // Синие галочки — только если бот сам отвечает этому клиенту; иначе непрочитанное
  // остаётся непрочитанным на телефоне менеджера
  done: async (item, answer) => { if (answer?.read && item.meta?.key) await sock?.readMessages([item.meta.key]); }
});

/** То, что устаревает само (связь, «две галочки»): не вышло — следующее всё равно свежее */
async function botRequest(pathname, body) {
  for (let attempt = 1; ; attempt++) {
    const r = await post(pathname, typeof body === 'function' ? body() : body, 'application/json');
    if (r.ok) return r.answer;
    if (r.drop || attempt >= 12) { log(`bot ${pathname} failed: ${r.error}`); return null; }
    await new Promise((done) => setTimeout(done, Math.min(30000, 2000 * attempt)));
  }
}

// О связи сообщаем мимо очереди: серверу после запуска она нужна сразу, а не после всех сообщений
let statusBusy = false;
let statusAgain = false;
async function reportStatus() {
  if (statusBusy) { statusAgain = true; return; }
  statusBusy = true;
  do {
    statusAgain = false;
    await botRequest('/internal/wabot/status', statusNow);
  } while (statusAgain);
  statusBusy = false;
}
const statusNow = () => ({
  ...(LINE ? { line: LINE, groups: state.groups, skip: config.skip || [] } : {}),
  connected: state.status === 'connected',
  status: state.status,
  me: state.me,
  groupId: config.groupId,
  groupSubject: config.groupSubject,
  watch: config.watch || [],
  members: state.members,
  lastInboundAt: state.lastInboundAt,
  today: state.today,
  undecrypted: state.undecrypted,
  limitedAt: state.limitedAt || null,
  error: state.error,
  unlinked: config.unlinked || null,
  lastCode: state.lastCode,
  attempts: state.attempts,
  version: state.version,
  goodVersion: state.goodVersion,
  fallback: state.fallback,
  routeReset: state.routeReset
});

/* ------------------------------------------------------- Номера */

const digits = (jid) => String(jid || '').split('@')[0].split(':')[0].replace(/\D/g, '');
const lidToPhone = new Map();

async function phoneOfLid(lidJid) {
  try {
    const mapped = await sock?.signalRepository?.lidMapping?.getPNForLID(lidJid);
    if (mapped) return digits(mapped);
  } catch { /* нет соответствия */ }
  return lidToPhone.get(digits(lidJid)) || null;
}

/** Телефон собеседника в личном чате (или автора в группе); null — WhatsApp его не сообщил */
async function phoneOf(...jids) {
  const list = jids.filter(Boolean).map(String);
  const pn = list.find((j) => j.endsWith('@s.whatsapp.net'));
  if (pn) return digits(pn);
  const lid = list.find((j) => j.endsWith('@lid'));
  return lid ? phoneOfLid(lid) : null;
}

/* ------------------------------------------------------- Сообщения */

/**
 * Карточка рекламы «клик → WhatsApp» (Facebook / Instagram) из первого сообщения клиента:
 * какое объявление — номер, заголовок, площадка. Не реклама — null
 */
function adOf(ci) {
  const ad = ci?.externalAdReply;
  const conv = String(ci?.conversionSource || ci?.entryPointConversionSource || '');
  const app = String(ci?.entryPointConversionApp || ad?.sourceApp || '');
  const isAd = Boolean(ad && (ad.sourceType === 'ad' || ad.ctwaClid || ad.sourceId)) || /\bads?\b|ctwa/i.test(conv);
  if (!isAd) return null;
  const cut = (v, n) => String(v || '').trim().slice(0, n) || null;
  return {
    app: cut(app, 40), source: cut(conv, 40), adId: cut(ad?.sourceId, 64), title: cut(ad?.title, 200),
    body: cut(ad?.body, 300), url: cut(ad?.sourceUrl, 400), sourceType: cut(ad?.sourceType, 20)
  };
}

function textOf(content) {
  if (!content) return '';
  return content.conversation
    || content.extendedTextMessage?.text
    || content.imageMessage?.caption
    || content.videoMessage?.caption
    || content.documentMessage?.caption
    || content.documentWithCaptionMessage?.message?.documentMessage?.caption
    || content.buttonsResponseMessage?.selectedDisplayText
    || content.listResponseMessage?.title
    || '';
}

const SKIP_TYPES = new Set([
  'senderKeyDistributionMessage', 'reactionMessage', 'pollUpdateMessage', 'keepInChatMessage', 'protocolMessage',
  'pinInChatMessage', 'messageContextInfo', 'encReactionMessage', 'stickerSyncRmrMessage', 'callLogMesssage'
]);
const MEDIA_NAMES = {
  imageMessage: 'photo', videoMessage: 'video', audioMessage: 'voice', documentMessage: 'document', stickerMessage: 'sticker',
  locationMessage: 'location', liveLocationMessage: 'location', contactMessage: 'contact', contactsArrayMessage: 'contact'
};

const toMs = (ts) => (typeof ts === 'number' ? ts : Number(ts?.toNumber?.() ?? ts)) * 1000;
const isPersonal = (jid) => jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid');

// ID сообщений, которые отправил сам бот, — чтобы не принять их за ответ менеджера
const sentIds = new Set();
function rememberSent(id) {
  sentIds.add(id);
  if (sentIds.size > 2000) sentIds.delete(sentIds.values().next().value);
}
// Доставленные клиентам сообщения: копим 3 секунды и отдаём серверу пачкой, мимо очереди входящих
const delivered = new Set();
const deliveredTold = new Set();
let deliveredTimer = null;
function noteDelivered(ids) {
  for (const id of ids) if (!deliveredTold.has(id)) delivered.add(id);
  if (delivered.size && !deliveredTimer) deliveredTimer = setTimeout(sendDelivered, 3000);
}
async function sendDelivered() {
  const ids = [...delivered].slice(0, 300);
  // Сервер не ответил — отправим вместе со следующими
  if (await botRequest('/internal/wabot/delivered', { ids, line: LINE })) {
    for (const id of ids) { delivered.delete(id); deliveredTold.add(id); }
    while (deliveredTold.size > 2000) deliveredTold.delete(deliveredTold.values().next().value);
  }
  while (delivered.size > 2000) delivered.delete(delivered.values().next().value);
  deliveredTimer = null;
}
// Последние сообщения клиентов — чтобы переслать их вложения в рабочую группу
const recentMsgs = new Map();
function keepMessage(msg) {
  recentMsgs.set(msg.key.id, msg);
  if (recentMsgs.size > 300) recentMsgs.delete(recentMsgs.keys().next().value);
}

// WhatsApp иногда доставляет одно сообщение дважды — второй раз не передаём
const seenIds = new Set();
function firstTime(id) {
  if (!id || seenIds.has(id)) return false;
  seenIds.add(id);
  if (seenIds.size > 2000) seenIds.delete(seenIds.values().next().value);
  return true;
}

// Похоже на «взять / не могу»: «+», «+14», «беру», «-», «не могу 14»… — такие сообщения
// группы передаём боту-серверу и без ответа на карточку
const TAKE_LIKE = /^\s*(\+|➕|✋|👍|-|—|➖|беру|взял|взяла|возьму|take|taken|mine|รับ|не могу|не смогу|can'?t|cannot)/i;
/** Рабочий телефон читает все группы, кроме тех, что ведёт номер компании (/skip) */
const hears = (jid) => LINE === 'work' && jid.endsWith('@g.us') && !(config.skip || []).includes(jid);
const where = (jid) => (jid === config.groupId ? 'work group' : jid.endsWith('@g.us') ? 'other group' : 'client chat');

async function handleMessage(msg, type) {
  const jid = msg.key.remoteJid || '';
  if (!jid || jid === 'status@broadcast' || jid.endsWith('@newsletter') || jid.endsWith('@broadcast')) return;
  // Не расшифровалось: Baileys сам попросит отправителя прислать ещё раз — тогда обработаем
  if (msg.messageStubType === WAMessageStubType.CIPHERTEXT && !msg.message) {
    if (jid !== config.groupId && !isPersonal(jid) && !hears(jid)) return;
    if (!state.undecrypted.some((u) => u.id === msg.key.id)) {
      state.undecrypted.push({ id: msg.key.id, ts: new Date().toISOString(), where: where(jid) });
      if (state.undecrypted.length > 30) state.undecrypted.shift();
      log(`${where(jid)}: message ${msg.key.id} could not be decrypted (${msg.messageStubParameters?.[0] || 'no reason'}) — waiting for WhatsApp to resend`);
      reportStatus();
    }
    return;
  }
  const waiting = state.undecrypted.findIndex((u) => u.id === msg.key.id);
  if (waiting >= 0 && msg.message) {
    state.undecrypted.splice(waiting, 1);
    log(`${where(jid)}: message ${msg.key.id} decrypted after resend`);
    reportStatus();
  }
  const content = normalizeMessageContent(msg.message);
  if (!content) return;
  const kind = getContentType(content);
  // Лайк в личной переписке — короткое «ок» на вопрос с пульта (в рабочей группе лайки читает наблюдатель)
  if (kind === 'reactionMessage' && isPersonal(jid) && !msg.key.fromMe && content.reactionMessage?.key?.id && content.reactionMessage.text && firstTime(msg.key.id)) {
    spool.add('/internal/wabot/message', {
      line: LINE, kind: 'reaction', id: content.reactionMessage.key.id, emoji: String(content.reactionMessage.text).slice(0, 16),
      jid, phone: await phoneOf(jid, msg.key.remoteJidAlt), name: msg.pushName || null
    });
    return;
  }
  if (!kind || SKIP_TYPES.has(kind)) return;
  const ts = toMs(msg.messageTimestamp) || Date.now();
  const inner = content[kind] || {};

  // Рабочая группа: ответы на сообщения и короткие «+», «+14», «беру», «-».
  // Другие группы из списка сервера (например, для скидок) — только ответы на сообщения бота
  if (jid.endsWith('@g.us') && LINE) {
    if (!hears(jid) || sentIds.has(msg.key.id) || Date.now() - ts > MAX_AGE_MS || !firstTime(msg.key.id)) return;
    const own = Boolean(msg.key.fromMe);
    const author = own ? null : await phoneOf(msg.key.participantAlt, msg.key.participant, msg.participant);
    const group = state.groups.find((g) => g.id === jid);
    if (!own) { state.lastInboundAt = new Date().toISOString(); countToday('received'); }
    spool.add('/internal/wabot/message', {
      line: LINE, kind: 'chatgroup', groupId: jid, subject: group?.subject || '', id: msg.key.id, ts: new Date(ts).toISOString(), own,
      author, authorJid: msg.key.participant || null, authorName: msg.pushName || null, text: textOf(content).slice(0, 4000), media: MEDIA_NAMES[kind] || null
    });
    return;
  }
  if (jid.endsWith('@g.us')) {
    const watched = jid !== config.groupId && (config.watch || []).includes(jid);
    if (jid !== config.groupId && !watched) return;
    if (msg.key.fromMe) {
      if (!sentIds.has(msg.key.id)) log(`work group: own message ${msg.key.id} (from the company phone) — ignored`);
      return;
    }
    // «append» — сообщение пришло, пока бот был не на связи (перезапуск): свежие тоже берём
    if (type !== 'notify' && Date.now() - ts > GROUP_MAX_AGE_MS) {
      log(`work group: old message ${msg.key.id} delivered after reconnect — ignored`);
      return;
    }
    if (!firstTime(msg.key.id)) return;
    const quotedId = inner.contextInfo?.stanzaId || null;
    const text = textOf(content);
    const author = await phoneOf(msg.key.participantAlt, msg.key.participant, msg.participant);
    const takeLike = !watched && TAKE_LIKE.test(text) && text.length <= 40;
    log(`${watched ? 'other group' : 'work group'}: message from +${author || '?'} (${msg.pushName || '-'}), ${quotedId ? 'reply' : 'not a reply'}, ${kind}${takeLike ? `, «${text.trim().slice(0, 20)}»` : ''}${quotedId || takeLike ? ' → bot' : ''}`);
    if (!quotedId && !takeLike) return;
    spool.add('/internal/wabot/message', {
      kind: 'group', groupId: jid, id: msg.key.id, ts: new Date(ts).toISOString(), author, authorJid: msg.key.participant || null,
      authorName: msg.pushName || null, text: textOf(content).slice(0, 500), quotedId
    });
    return;
  }
  if (!isPersonal(jid)) return;

  // Менеджер написал клиенту сам (с телефона или из WhatsApp Web) — бот в этом чате замолкает
  if (msg.key.fromMe) {
    if (sentIds.has(msg.key.id)) return;
    const phone = await phoneOf(jid, msg.key.remoteJidAlt);
    // Фото с телефона компании — сервер заберёт его для переписки в портале (/media)
    if (MEDIA_NAMES[kind] === 'photo') keepMessage(msg);
    // Текст — для журнала переписки в портале (вкладка «Боты»)
    spool.add('/internal/wabot/message', { line: LINE, kind: 'manual', id: msg.key.id, ts: new Date(ts).toISOString(), jid, phone, text: textOf(content).slice(0, 4000), media: MEDIA_NAMES[kind] || null });
    return;
  }
  // «append» без fromMe — сообщение клиента, пришедшее, пока бот был не на связи
  if (Date.now() - ts > MAX_AGE_MS) return;
  if (!firstTime(msg.key.id)) {
    log(`duplicate delivery of ${msg.key.id} skipped`);
    return;
  }

  const phone = await phoneOf(jid, msg.key.remoteJidAlt);
  keepMessage(msg);
  state.lastInboundAt = new Date().toISOString();
  countToday('received');
  // Клиент ответил (свайпом) на сообщение: какое — id и подпись (фото модели от бота → точный выбор модели)
  const quotedId = inner.contextInfo?.stanzaId || null;
  const quoted = quotedId ? normalizeMessageContent(inner.contextInfo?.quotedMessage) : null;
  const message = {
    line: LINE, kind: 'client', id: msg.key.id, ts: new Date(ts).toISOString(), jid, phone,
    name: msg.pushName || null, text: textOf(content).slice(0, 6000), media: MEDIA_NAMES[kind] || null,
    quotedId, quotedText: quoted ? textOf(quoted).slice(0, 300) : '',
    quotedPhoto: quoted ? getContentType(quoted) === 'imageMessage' : false,
    quotedOwn: quotedId ? sentIds.has(quotedId) : false,
    // Клиент пришёл с рекламы «клик → WhatsApp» (карточка объявления над первым сообщением)
    ad: adOf(inner.contextInfo)
  };
  if (message.ad) log(`${where(jid)}: message from an ad (${message.ad.app || message.ad.source || 'ad'}${message.ad.adId ? `, ad ${message.ad.adId}` : ''})`);
  spool.add('/internal/wabot/message', message, { meta: { key: msg.key } });
}

/* -------------------------------------------------------- Отправка */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sentTimes = [];

/** Не больше RATE_PER_MINUTE сообщений в минуту на весь номер */
async function rateLimit() {
  for (;;) {
    const now = Date.now();
    while (sentTimes.length && now - sentTimes[0] > 60000) sentTimes.shift();
    if (sentTimes.length < RATE_PER_MINUTE) { sentTimes.push(now); return; }
    await sleep(60000 - (now - sentTimes[0]) + 50);
  }
}

const toJid = (to) => (String(to).includes('@') ? String(to) : `${digits(to)}@s.whatsapp.net`);

/**
 * Отметки @ в группе: номер («66810007401») → «66810007401@s.whatsapp.net», «lid:123» → «123@lid».
 * В тексте сообщения стоит «@<цифры>» — WhatsApp подсвечивает и шлёт уведомление этому человеку
 */
const mentionJid = (m) => {
  const s = String(m || '');
  if (s.includes('@')) return s;
  const n = s.replace(/\D/g, '');
  if (s.startsWith('lid:')) return n ? `${n}@lid` : null;
  return n.length >= 8 ? `${n}@s.whatsapp.net` : null;
};

async function sendText(to, text, quoted = null, mentions = []) {
  if (state.status !== 'connected' || !sock) throw Object.assign(new Error('not connected'), { code: 'not_connected' });
  const jid = toJid(to);
  const body = String(text || '').slice(0, 4000);
  if (!body.trim()) throw Object.assign(new Error('empty'), { code: 'empty' });
  await rateLimit();
  const personal = isPersonal(jid);
  // «Печатает…» как человек: дольше для длинных ответов, но не больше 4 секунд
  if (personal) {
    try { await sock.sendPresenceUpdate('composing', jid); } catch { /* не важно */ }
    await sleep(Math.min(4000, 900 + body.length * 18));
  }
  const messageId = generateMessageIDV2(sock.user?.id);
  rememberSent(messageId);
  const options = { messageId };
  if (quoted?.id) {
    options.quoted = { key: { remoteJid: jid, id: String(quoted.id), fromMe: Boolean(quoted.fromMe), participant: quoted.participant || undefined }, message: { conversation: String(quoted.text || '') } };
  }
  // Отметки @ — только в группах (сотрудникам рабочей и финансовой группы), не больше 5
  const tags = jid.endsWith('@g.us') ? [...new Set((Array.isArray(mentions) ? mentions : []).map(mentionJid).filter(Boolean))].slice(0, 5) : [];
  await sock.sendMessage(jid, tags.length ? { text: body, mentions: tags } : { text: body }, options);
  if (personal) {
    try { await sock.sendPresenceUpdate('paused', jid); } catch { /* не важно */ }
  }
  // Не держим номер «в сети», иначе телефон перестанет получать уведомления
  try { await sock.sendPresenceUpdate('unavailable'); } catch { /* не важно */ }
  countToday('sent');
  return messageId;
}

/**
 * Удалить у клиента своё сообщение («удалить у всех») — менеджер ошибся и удалил его в портале.
 * jid — тот же, куда сообщение ушло; WhatsApp сам не даёт удалить слишком старое.
 */
async function revoke(to, id) {
  if (state.status !== 'connected' || !sock) throw Object.assign(new Error('not connected'), { code: 'not_connected' });
  const jid = toJid(to);
  await rateLimit();
  await sock.sendMessage(jid, { delete: { remoteJid: jid, fromMe: true, id: String(id) } });
  try { await sock.sendPresenceUpdate('unavailable'); } catch { /* не важно */ }
  log(`message ${id} deleted for the client`);
}

/** Файл клиенту (PDF договора, акта, квитанции) — по кнопке сотрудника в портале */
async function sendDocument(to, fileName, mimetype, data, caption) {
  if (state.status !== 'connected' || !sock) throw Object.assign(new Error('not connected'), { code: 'not_connected' });
  const buffer = Buffer.from(String(data || ''), 'base64');
  if (!buffer.length || buffer.length > 16 * 1024 * 1024) throw Object.assign(new Error('bad file'), { code: 'bad_file' });
  await rateLimit();
  const messageId = generateMessageIDV2(sock.user?.id);
  rememberSent(messageId);
  await sock.sendMessage(toJid(to), {
    document: buffer, mimetype: mimetype || 'application/pdf',
    fileName: String(fileName || 'document.pdf').slice(0, 120), caption: String(caption || '').slice(0, 1000) || undefined
  }, { messageId });
  try { await sock.sendPresenceUpdate('unavailable'); } catch { /* не важно */ }
  countToday('sent');
  return messageId;
}

/**
 * Альбом: сначала «родитель» с числом фото, следом фото со ссылкой на него — WhatsApp показывает
 * их одной плиткой, как фото, выбранные на телефоне разом. Возвращает ключ родителя для /send-image.
 */
async function startAlbum(to, count) {
  if (state.status !== 'connected' || !sock) throw Object.assign(new Error('not connected'), { code: 'not_connected' });
  const n = Math.round(Number(count) || 0);
  if (n < 2 || n > 20) throw Object.assign(new Error('bad album'), { code: 'bad_album' });
  await rateLimit();
  const jid = toJid(to);
  const messageId = generateMessageIDV2(sock.user?.id);
  rememberSent(messageId);
  const sent = await sock.sendMessage(jid, { album: { expectedImageCount: n } }, { messageId });
  log(`album ${messageId} started: ${n} photos`);
  // Ключ родителя — как его вернул WhatsApp (в группе может быть и participant)
  const key = sent?.key || {};
  return { id: key.id || messageId, ...(key.participant ? { participant: key.participant } : {}) };
}

/** Фото (JPEG, base64) — в группу вместе с отчётом бота: так, как присылают менеджеры; album — фото альбома */
async function sendImage(to, data, caption, album = null) {
  if (state.status !== 'connected' || !sock) throw Object.assign(new Error('not connected'), { code: 'not_connected' });
  const buffer = Buffer.from(String(data || ''), 'base64');
  if (!buffer.length || buffer.length > 8 * 1024 * 1024) throw Object.assign(new Error('bad file'), { code: 'bad_file' });
  await rateLimit();
  const jid = toJid(to);
  const messageId = generateMessageIDV2(sock.user?.id);
  rememberSent(messageId);
  const content = { image: buffer, mimetype: 'image/jpeg', caption: String(caption || '').slice(0, 1000) || undefined };
  if (album?.id) content.albumParentKey = { remoteJid: jid, fromMe: true, id: String(album.id), ...(album.participant ? { participant: String(album.participant) } : {}) };
  await sock.sendMessage(jid, content, { messageId });
  countToday('sent');
  return messageId;
}

/** Переслать сообщение клиента (фото, видео, голосовое, файл…) — в рабочую группу */
async function forward(id, to) {
  if (state.status !== 'connected' || !sock) throw Object.assign(new Error('not connected'), { code: 'not_connected' });
  const msg = recentMsgs.get(id);
  if (!msg) throw Object.assign(new Error('message not found'), { code: 'not_found' });
  await rateLimit();
  const messageId = generateMessageIDV2(sock.user?.id);
  rememberSent(messageId);
  await sock.sendMessage(toJid(to), { forward: msg }, { messageId });
  countToday('sent');
  return messageId;
}

/** Реакция на сообщение в группе (✅ — «заявку взял(а)») */
async function react(jid, id, participant, emoji) {
  if (state.status !== 'connected' || !sock) throw Object.assign(new Error('not connected'), { code: 'not_connected' });
  await sock.sendMessage(jid, { react: { text: emoji, key: { remoteJid: jid, id, fromMe: false, participant: participant || undefined } } });
}

/* ---------------------------------------------------------- Группы */

// Список групп WhatsApp отдаёт не чаще раза в несколько секунд («rate-overlimit»):
// события групп собираем в один запрос и спрашиваем не чаще раза в 2 минуты; при отказе —
// повтор через минуту, потом реже (события групп этот срок не сокращают)
// Данные групп (участники) — кэш: без него Baileys спрашивает их у WhatsApp при каждой
// отправке в группу, и WhatsApp отвечает «rate-overlimit»
const groupCache = new Map();
let groupsTimer = null;
let groupsDueAt = 0;
let nextFetchAt = 0;
let groupsRetryMs = 60000;
const GROUPS_MIN_GAP_MS = 2 * 60000;
function scheduleGroups(delayMs = 5000) {
  const due = Math.max(Date.now() + delayMs, nextFetchAt);
  // Уже запланировано не позже — не переносим (иначе частые события откладывают запрос без конца)
  if (groupsTimer && groupsDueAt <= due) return;
  clearTimeout(groupsTimer);
  groupsDueAt = due;
  groupsTimer = setTimeout(async () => {
    groupsTimer = null;
    if (state.status !== 'connected') return;
    if (await refreshGroups()) reportStatus();
  }, Math.max(0, due - Date.now()));
}

async function refreshGroups() {
  try {
    const all = await sock.groupFetchAllParticipating();
    const members = [];
    for (const g of Object.values(all)) {
      groupCache.set(g.id, g);
      for (const p of g.participants || []) {
        const lid = [p.id, p.lid].find((j) => String(j || '').endsWith('@lid'));
        const phone = [p.phoneNumber, p.id].find((j) => String(j || '').endsWith('@s.whatsapp.net'));
        if (lid && phone) lidToPhone.set(digits(lid), digits(phone));
        if (g.id === config.groupId && phone) members.push(digits(phone));
      }
    }
    state.members = [...new Set(members)];
    state.groups = Object.values(all).map((g) => ({ id: g.id, subject: g.subject, size: g.participants?.length || 0 }))
      .sort((a, b) => a.subject.localeCompare(b.subject));
    const current = state.groups.find((g) => g.id === config.groupId);
    const renamed = Boolean(current && current.subject !== config.groupSubject);
    if (renamed) config.groupSubject = current.subject;
    if (renamed || JSON.stringify(config.groups || []) !== JSON.stringify(state.groups)) {
      config.groups = state.groups;
      saveConfig();
    }
    groupsRetryMs = 60000;
    nextFetchAt = Date.now() + GROUPS_MIN_GAP_MS;
    if (state.limitedAt) { state.limitedAt = null; log('WhatsApp no longer limits group requests'); }
    return true;
  } catch (err) {
    if (/rate-overlimit/i.test(err.message) && !state.limitedAt) state.limitedAt = new Date().toISOString();
    log(`groups fetch failed: ${err.message} — retry in ${Math.round(groupsRetryMs / 1000)} s`);
    nextFetchAt = Date.now() + groupsRetryMs;
    scheduleGroups(groupsRetryMs);
    groupsRetryMs = Math.min(groupsRetryMs * 2, 30 * 60000);
    return false;
  }
}

/* ---------------------------------------------------- Подключение */

let sock = null;
let retryMs = 2000;
let retryTimer = null;
// «Привязать заново» начинает новое поколение: вход, который уже начался, сокет не создаёт
let startGen = 0;
// Неудачных входов подряд (обрыв, а «вошли» не было) и был ли уже вход без адреса сервера (reconnect.js)
let fails = 0;
let routeResetDone = false;

function loadGoodVersion() {
  try {
    return parseGoodVersion(fs.readFileSync(GOOD_VERSION_FILE, 'utf8'));
  } catch {
    return SEED_GOOD_VERSION;
  }
}
/** Прошлые переписки рабочего телефона: WhatsApp присылает их частями сразу после привязки. Отдаём серверу одним разом */
let historyRows = [];
let historyTimer = null;
function keepHistory({ messages = [], contacts = [] }) {
  // Номера — из контактов: в переписках WhatsApp часто называет только внутренний адрес (LID)
  for (const c of contacts || []) {
    const ids = [c.id, c.lid, c.phoneNumber].filter(Boolean).map(String);
    const lid = ids.find((j) => j.endsWith('@lid')), pn = ids.find((j) => j.endsWith('@s.whatsapp.net'));
    if (lid && pn) lidToPhone.set(digits(lid), digits(pn));
  }
  for (const m of messages || []) {
    const jid = m.key?.remoteJid || '';
    if (!isPersonal(jid) && !hears(jid)) continue;
    const content = normalizeMessageContent(m.message);
    const kind = content && getContentType(content);
    if (!kind || SKIP_TYPES.has(kind)) continue;
    const row = historyRow(m, { text: textOf(content), media: MEDIA_NAMES[kind] || null, ts: toMs(m.messageTimestamp) });
    if (row) historyRows.push(row);
  }
  clearTimeout(historyTimer);
  // Ждём паузу в 15 секунд: имена и номера часто приходят последней частью. Накопилось много — отдаём сразу
  historyTimer = setTimeout(handHistory, historyRows.length > 40000 ? 0 : 15000);
}
async function handHistory() {
  const list = historyRows;
  historyRows = [];
  let n = 0;
  for (const items of packHistory(list)) {
    for (const x of items) if (x.jid) x.phone = await phoneOf(x.jid, x.alt).catch(() => null);
    n += items.length;
    spool.add('/internal/wabot/history', { line: LINE, items: items.map(({ alt, ...x }) => x) });
  }
  if (n) log(`history: ${n} past message(s) handed over`);
}

let goodVersion = loadGoodVersion();
state.goodVersion = versionText(goodVersion);

/** Запомнить рабочую версию (null — WhatsApp её больше не принимает) */
function saveGoodVersion(version) {
  if (version ? sameVersion(version, goodVersion) : !goodVersion) return;
  goodVersion = version;
  state.goodVersion = versionText(version);
  try {
    fs.writeFileSync(GOOD_VERSION_FILE, JSON.stringify({ version, at: new Date().toISOString() }));
  } catch (err) {
    log('cannot save the working WhatsApp version:', err.message);
  }
}

function scheduleStart(ms) {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    start().catch((err) => {
      log('start failed:', err.message);
      scheduleStart(60000);
    });
  }, ms);
}

/** Начать с чистого листа: ключи входа стёрты, ждём новый QR-код */
function clearSession() {
  fs.rmSync(AUTH_DIR, { recursive: true, force: true });
  fails = 0;
  routeResetDone = false;
  Object.assign(state, {
    status: 'logged_out', me: null, qrSvg: null, pairingCode: null, pairingUntil: null, error: null, lastCode: null,
    attempts: 0, fallback: false, routeReset: false, connectedAt: null
  });
}

/**
 * Привязать номер заново (портал: «Отвязать номер» и «Привязать номер заново»): на связи — сначала
 * отвязываемся на телефоне; не на связи — просто закрываем. Ключи входа стираем, через секунду — QR-код
 */
async function relink(why) {
  log(`${why} requested by admin — removing the WhatsApp session`);
  startGen++;
  clearTimeout(retryTimer);
  retryTimer = null;
  const old = sock;
  sock = null;
  if (old) {
    if (state.status === 'connected') {
      await Promise.race([old.logout().catch(() => null), new Promise((r) => setTimeout(r, 5000))]);
    }
    try { old.end(undefined); } catch { /* уже закрыт */ }
  }
  clearSession();
  reportStatus();
  scheduleStart(1000);
}

/**
 * Версия WhatsApp Web, которой представляемся. Зашитая в библиотеку со временем устаревает —
 * тогда WhatsApp закрывает каждое подключение с кодом 405 и номер не может войти. Берём
 * актуальную с web.whatsapp.com (запасной путь — из репозитория Baileys), помним 6 часов;
 * после 405 — спрашиваем заново. Не удалось узнать — остаётся версия библиотеки.
 */
let waVersion = null;
let waVersionAt = 0;
let versionStale = false;
async function currentWaVersion() {
  if (!versionStale && waVersion && Date.now() - waVersionAt < 6 * 3600 * 1000) return waVersion;
  for (const get of [fetchLatestWaWebVersion, fetchLatestBaileysVersion]) {
    try {
      const r = await get({ signal: AbortSignal.timeout(15000) });
      if (r?.isLatest && Array.isArray(r.version) && r.version.length === 3) {
        if (String(r.version) !== String(waVersion)) log(`WhatsApp Web version ${r.version.join('.')}`);
        waVersion = r.version;
        waVersionAt = Date.now();
        versionStale = false;
        return waVersion;
      }
    } catch { /* следующий источник */ }
  }
  return waVersion;
}

/** Номер привязан: ключи входа на диске есть */
const savedCreds = () => { try { return JSON.parse(fs.readFileSync(path.join(AUTH_DIR, 'creds.json'), 'utf8')); } catch { return null; } };
const hasSession = () => isLinked(savedCreds());
let awakeUntil = 0;
/** Номер, для которого ждём ввода кода; код уже запрашивают (второе нажатие не мешает первому) */
let codeFor = null;
let codeAsking = false;

/**
 * Код для привязки. Каждый раз — на новом соединении: оно живёт несколько минут, а остаток старого мог кончиться раньше,
 * чем код успеют переслать и ввести.
 */
async function linkCode(number) {
  startGen++;
  clearTimeout(retryTimer);
  retryTimer = null;
  const old = sock;
  sock = null;
  try { old?.end(undefined); } catch { /* уже закрыт */ }
  clearSession();
  codeFor = number;
  awakeUntil = Date.now() + AWAKE_MS;
  state.status = 'starting';
  scheduleStart(0);
  for (let i = 0; i < 120 && state.status !== 'qr'; i++) await new Promise((r) => setTimeout(r, 250));
  if (state.status !== 'qr' || !sock) { codeFor = null; throw Object.assign(new Error('WhatsApp did not answer'), { code: 'not_connected' }); }
  const asked = sock;
  let code;
  try { code = await asked.requestPairingCode(number); } catch (err) {
    codeFor = null;
    log('WhatsApp refused the link code:', err?.output?.statusCode || '', err.message);
    throw Object.assign(new Error(err.message), { code: refusal(err) });
  }
  // Что ответил телефон: без этого в журнале не видно, дошёл ли введённый код
  asked.ws?.on?.('CB:notification,type:link_code_companion_reg', (node) => {
    const stage = (Array.isArray(node?.content) ? node.content : []).find((n) => n?.tag === 'link_code_companion_reg')?.attrs?.stage;
    log(stage === 'primary_hello' ? 'link code entered on the phone' : `phone opened the link screen (${stage || 'no stage'})`);
  });
  Object.assign(state, { pairingCode: code, pairingTail: number.slice(-4), pairingUntil: new Date(Date.now() + CODE_MS).toISOString() });
  log('link code is ready');
  return { code, until: state.pairingUntil };
}
/** В портале открыли «Рабочий телефон»: пора показать код. Номер уже привязан — ничего не меняем */
function wake() {
  awakeUntil = Date.now() + AWAKE_MS;
  if (hasSession() || ['connected', 'qr', 'starting'].includes(state.status)) return;
  if (state.status === 'idle' || retryMs > 8000) {
    retryMs = 2000;
    state.status = 'starting';
    scheduleStart(0);
  }
}

async function start() {
  // Рабочий телефон не привязан и код никто не ждёт: WhatsApp лишний раз не тревожим
  if (LINE && !hasSession() && Date.now() > awakeUntil) {
    if (state.status !== 'idle') { Object.assign(state, { status: 'idle', qrSvg: null, pairingCode: null, pairingUntil: null }); reportStatus(); }
    return;
  }
  const gen = startGen;
  // Код так и не ввели — с незаконченной записью WhatsApp не пустит: начинаем с чистого листа
  if (unfinished(savedCreds())) clearSession();
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  const { state: auth, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const latest = await currentWaVersion();
  // Пока ждали — номер начали привязывать заново: этот вход уже не нужен
  if (gen !== startGen) return;
  // С новой версией несколько раз подряд не входит — рабочая (reconnect.js)
  const { version, fallback } = pickVersion({ latest, good: goodVersion, fails });
  if (fallback && !state.fallback) log(`login fails with ${versionText(latest)} — trying the working version ${versionText(version)}`);
  Object.assign(state, { version: versionText(version), fallback });
  // И так не входит — один раз за обрыв без сохранённого адреса сервера WhatsApp: он выберет другой
  if (shouldResetRoute({ fails, resetDone: routeResetDone })) {
    routeResetDone = true;
    state.routeReset = true;
    if (auth.creds.routingInfo) {
      delete auth.creds.routingInfo;
      await saveCreds();
    }
    log('login keeps failing — logging in without the saved WhatsApp server address');
  }
  sock = makeWASocket({
    ...(version ? { version } : {}),
    auth,
    logger: quiet,
    // По коду WhatsApp привязывает только обычный браузер, поэтому рабочий телефон и номер по коду — «Google Chrome»
    browser: LINE || codeFor ? Browsers.macOS('Chrome') : Browsers.ubuntu('Jet Mobility Bot'),
    ...(codeFor ? { qrTimeout: CODE_QR_MS } : {}),
    markOnlineOnConnect: false,
    // Рабочий телефон: вся история, которую WhatsApp согласен отдать при привязке
    syncFullHistory: Boolean(LINE),
    ...(LINE ? { shouldSyncHistoryMessage: () => true } : {}),
    generateHighQualityLinkPreview: false,
    cachedGroupMetadata: async (jid) => groupCache.get(jid),
    getMessage: async () => undefined
  });
  const current = sock;
  let opened = false;

  // Ключи пишет только текущий сокет: старый после «Привязать заново» не вернёт стёртую сессию
  current.ev.on('creds.update', () => (current === sock ? saveCreds() : null));

  current.ev.on('connection.update', async (update) => {
    if (current !== sock) return;
    if (update.qr) {
      state.status = 'qr';
      state.qrSvg = await QRCode.toString(update.qr, { type: 'svg', margin: 1 });
      reportStatus();
    }
    if (update.connection === 'open') {
      opened = true;
      codeFor = null;
      retryMs = 2000;
      fails = 0;
      routeResetDone = false;
      if (version) saveGoodVersion(version);
      Object.assign(state, {
        status: 'connected', qrSvg: null, pairingCode: null, pairingUntil: null, error: null, lastCode: null,
        attempts: 0, fallback: false, routeReset: false,
        connectedAt: new Date().toISOString(),
        me: { id: digits(current.user?.id), name: current.user?.name || null, ...(LINE ? { lid: digits(current.user?.lid) || null } : {}) }
      });
      if (config.unlinked) { const { unlinked, ...rest } = config; config = rest; saveConfig(); }
      log(`connected as ${state.me.id}${version ? ` (WhatsApp Web ${versionText(version)})` : ''}`);
      try { await current.sendPresenceUpdate('unavailable'); } catch { /* не важно */ }
      reportStatus();
      // Сразу после входа WhatsApp сам синхронизирует группы — свой запрос чуть позже
      scheduleGroups(15000);
    }
    if (update.connection === 'close') {
      const code = update.lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        // Причину помним на диске, пока номер не привяжут снова: вместе с сессией она раньше пропадала
        config = { ...config, unlinked: unlinkReason(update.lastDisconnect?.error) };
        saveConfig();
        log(`logged out (${code} ${config.unlinked.type || config.unlinked.reason || 'no reason'}) — waiting for a new link`);
        codeFor = null;
        clearSession();
        reportStatus();
        scheduleStart(3000);
        return;
      }
      // Ждали ввода кода и не дождались: это не поломка, через пару секунд снова QR
      if (codeFor && code !== DisconnectReason.restartRequired && !isLinked(auth.creds)) {
        log('link code was not entered in time', code || '', update.lastDisconnect?.error?.message || '');
        codeFor = null;
        clearSession();
        reportStatus();
        scheduleStart(1000);
        return;
      }
      // Вход не прошёл (после привязки по QR WhatsApp сам просит переподключиться — это не неудача)
      if (!opened && code !== DisconnectReason.restartRequired) fails++;
      Object.assign(state, {
        status: 'reconnecting', error: update.lastDisconnect?.error?.message || null, lastCode: code || null, attempts: fails
      });
      reportStatus();
      // 405 — WhatsApp не принимает версию: узнаём актуальную и пробуем почти сразу;
      // не приняли рабочую — больше её не предлагаем
      if (code === 405) {
        if (fallback) {
          log(`WhatsApp no longer accepts the working version ${versionText(version)}`);
          saveGoodVersion(null);
        } else if (!versionStale) {
          versionStale = true;
          retryMs = Math.min(retryMs, 10000);
        }
      }
      log(`connection closed (${code || 'no code'}), retry in ${Math.round(retryMs / 1000)} s${fails ? ` · failed logins in a row: ${fails}` : ''}`);
      scheduleStart(retryMs);
      retryMs = Math.min(retryMs * 2, 5 * 60 * 1000);
    }
  });

  current.ev.on('messages.upsert', ({ messages, type }) => {
    if (type !== 'notify' && type !== 'append') return;
    for (const msg of messages) {
      // Диагностика: что пришло из рабочей группы (без текста)
      if (msg.key?.remoteJid && msg.key.remoteJid === config.groupId && !sentIds.has(msg.key.id)) {
        log(`work group upsert ${type}: ${msg.key.id} fromMe=${Boolean(msg.key.fromMe)} stub=${msg.messageStubType || 0} content=${Object.keys(msg.message || {}).join(',') || '-'}`);
      }
      handleMessage(msg, type).catch((err) => log('message failed:', err.message));
    }
  });

  if (LINE) current.ev.on('messaging-history.set', (h) => { try { keepHistory(h); } catch (err) { log('history failed:', err.message); } });
  current.ev.on('groups.upsert', (list) => { for (const g of list || []) if (g?.id) groupCache.set(g.id, g); scheduleGroups(); });
  // Сюда же приходит эхо нашего запроса списка групп (Baileys шлёт groups.update после
  // groupFetchAllParticipating) — новый запрос отсюда давал бесконечный круг раз в ~10 с,
  // и WhatsApp отвечал «rate-overlimit». Поэтому здесь только обновляем кэш и названия.
  current.ev.on('groups.update', (list) => {
    let renamed = false;
    for (const u of list || []) {
      if (!u?.id) continue;
      if (groupCache.has(u.id)) groupCache.set(u.id, { ...groupCache.get(u.id), ...u });
      const g = state.groups.find((x) => x.id === u.id);
      if (g && u.subject && u.subject !== g.subject) { g.subject = u.subject; renamed = true; }
    }
    if (renamed) {
      const work = state.groups.find((g) => g.id === config.groupId);
      if (work) config.groupSubject = work.subject;
      config.groups = state.groups;
      saveConfig();
      reportStatus();
    }
  });
  // «Доставлено» — серверу: не дошло за сутки — бот этому клиенту сам больше не пишет
  current.ev.on('messages.update', (list) => noteDelivered(deliveredIds(list)));
  // Состав группы поменялся — данные из кэша устарели
  current.ev.on('group-participants.update', ({ id }) => { if (id) groupCache.delete(id); scheduleGroups(); });
}

/* ----------------------------------------------- HTTP для бота (внутри) */

function authorized(req) {
  const given = Buffer.from(String(req.headers['x-internal-secret'] || ''));
  const expected = Buffer.from(SECRET);
  return SECRET && given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

function readJson(req, limit = 20000) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > limit) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch { resolve({}); } });
  });
}

const send = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

http.createServer(async (req, res) => {
  if (!authorized(req)) return send(res, 403, { error: 'forbidden' });
  const url = new URL(req.url, 'http://wabot');
  try {
    if (req.method === 'GET' && url.pathname === '/status') {
      const live = codeAlive(state.pairingUntil);
      return send(res, 200, { ...state, pairingCode: live ? state.pairingCode : null, pairingUntil: live ? state.pairingUntil : null, waiting: spool.size(), groupId: config.groupId, groupSubject: config.groupSubject });
    }
    if (req.method === 'GET' && url.pathname === '/logs') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(recentLog(Math.min(10080, Number(url.searchParams.get('minutes')) || 60)));
    }
    if (req.method === 'POST' && url.pathname === '/send') {
      const { to, text, quoted, mentions } = await readJson(req);
      if (!to) return send(res, 400, { error: 'no_recipient' });
      return send(res, 200, { id: await sendText(to, text, quoted, mentions) });
    }
    if (req.method === 'POST' && url.pathname === '/delete') {
      const { to, id } = await readJson(req);
      if (!to || !id) return send(res, 400, { error: 'bad_delete' });
      await revoke(String(to), String(id));
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/send-document') {
      // Файл клиенту из переписки портала — до 16 МБ (в base64 это около 22 МБ)
      const { to, fileName, mimetype, data, caption } = await readJson(req, 24 * 1024 * 1024);
      if (!to || !data) return send(res, 400, { error: 'bad_document' });
      return send(res, 200, { id: await sendDocument(String(to), fileName, mimetype, data, caption) });
    }
    if (req.method === 'POST' && url.pathname === '/send-album') {
      const { to, count } = await readJson(req);
      if (!to) return send(res, 400, { error: 'bad_album' });
      return send(res, 200, { album: await startAlbum(String(to), count) });
    }
    if (req.method === 'POST' && url.pathname === '/send-image') {
      const { to, data, caption, album } = await readJson(req, 12 * 1024 * 1024);
      if (!to || !data) return send(res, 400, { error: 'bad_file' });
      return send(res, 200, { id: await sendImage(String(to), data, caption, album && typeof album === 'object' ? album : null) });
    }
    // Вложение клиента (голосовое — для распознавания речи): из последних сообщений
    if (req.method === 'POST' && url.pathname === '/media') {
      const { id } = await readJson(req);
      const msg = recentMsgs.get(String(id || ''));
      if (!msg || !sock) return send(res, 404, { error: 'not_found' });
      const content = normalizeMessageContent(msg.message);
      const media = content?.[getContentType(content)] || {};
      const buffer = await downloadMediaMessage(msg, 'buffer', {}, { logger: quiet, reuploadRequest: sock.updateMediaMessage });
      return send(res, 200, { mime: media.mimetype || null, seconds: Number(media.seconds) || null, data: buffer.toString('base64') });
    }
    if (req.method === 'POST' && url.pathname === '/forward') {
      const { id, to } = await readJson(req);
      if (!id || !to) return send(res, 400, { error: 'bad_forward' });
      return send(res, 200, { id: await forward(String(id), String(to)) });
    }
    if (req.method === 'POST' && url.pathname === '/react') {
      const { jid, id, participant, emoji } = await readJson(req);
      if (!jid || !id) return send(res, 400, { error: 'bad_reaction' });
      await react(String(jid), String(id), participant, String(emoji || '✅'));
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/watch') {
      // Группы, где бот читает ответы на свои сообщения (кроме рабочей) — задаёт сервер
      const { groups } = await readJson(req);
      config.watch = (Array.isArray(groups) ? groups : []).map(String).filter((g) => g.endsWith('@g.us')).slice(0, 5);
      saveConfig();
      log(`watching replies in ${config.watch.length} more group(s)`);
      reportStatus();
      return send(res, 200, { ok: true, watch: config.watch });
    }
    if (req.method === 'POST' && url.pathname === '/skip') {
      // Рабочий телефон: группы, которые ведёт номер компании, — их сообщения не читаем
      const { groups } = await readJson(req);
      config.skip = (Array.isArray(groups) ? groups : []).map(String).filter((g) => g.endsWith('@g.us')).slice(0, 30);
      saveConfig();
      log(`not reading ${config.skip.length} group(s) of the company number`);
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/wake') {
      if (LINE) wake();
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/join') {
      // Вступить в группу по ссылке-приглашению (chat.whatsapp.com/…) — просит админ в портале
      const { invite } = await readJson(req);
      const code = String(invite || '').trim().match(/(?:chat\.whatsapp\.com\/(?:invite\/)?)?([A-Za-z0-9]{10,40})\/?$/)?.[1];
      if (!code) return send(res, 400, { error: 'bad_invite' });
      if (!sock || state.status !== 'connected') return send(res, 409, { error: 'not_connected' });
      let info;
      try { info = await sock.groupGetInviteInfo(code); } catch (err) {
        log(`invite check failed: ${err.message}`);
        return send(res, 400, { error: 'bad_invite' });
      }
      let id = info?.id;
      if (!state.groups.some((g) => g.id === id)) {
        try { id = (await sock.groupAcceptInvite(code)) || id; } catch (err) {
          log(`join by invite failed: ${err.message}`);
          return send(res, 400, { error: 'join_failed' });
        }
        log(`joined group «${info?.subject || id}» by invite`);
      }
      if (!state.groups.some((g) => g.id === id)) {
        state.groups = [...state.groups, { id, subject: info?.subject || id, size: info?.participants?.length || info?.size || 0 }].sort((a, b) => a.subject.localeCompare(b.subject));
        config.groups = state.groups;
        saveConfig();
      }
      scheduleGroups(10000);
      reportStatus();
      return send(res, 200, { id, subject: info?.subject || state.groups.find((g) => g.id === id)?.subject || '' });
    }
    if (req.method === 'POST' && url.pathname === '/config') {
      const { groupId } = await readJson(req);
      if (!groupId) {
        config = { ...config, groupId: null, groupSubject: null };
      } else {
        const group = state.groups.find((g) => g.id === groupId);
        if (!group) return send(res, 400, { error: 'unknown_group' });
        config = { ...config, groupId: group.id, groupSubject: group.subject };
      }
      saveConfig();
      log(config.groupId ? `requests go to «${config.groupSubject}»` : 'no work group');
      reportStatus();
      scheduleGroups(2000);
      return send(res, 200, { ok: true, groupId: config.groupId, groupSubject: config.groupSubject });
    }
    if (req.method === 'POST' && url.pathname === '/pair') {
      // Вход по коду вместо QR: «Связанные устройства → Связать по номеру телефона»
      const { phone } = await readJson(req);
      const number = String(phone || '').replace(/\D/g, '');
      if (number.length < 8 || state.status === 'connected' || hasSession()) return send(res, 400, { error: 'not_waiting_for_link' });
      if (codeAsking) return send(res, 409, { error: 'code_is_coming' });
      codeAsking = true;
      try { return send(res, 200, await linkCode(number)); } finally { codeAsking = false; }
    }
    if (req.method === 'POST' && (url.pathname === '/logout' || url.pathname === '/relink')) {
      // «Отвязать номер» (на связи) и «Привязать номер заново» (не входит): одно и то же — новый QR-код
      awakeUntil = Date.now() + (url.pathname === '/logout' ? 0 : AWAKE_MS);
      await relink(url.pathname === '/logout' ? 'unlink' : 're-link');
      return send(res, 200, { ok: true });
    }
    return send(res, 404, { error: 'not_found' });
  } catch (err) {
    if (['not_connected', 'empty', 'code_limit', 'code_refused'].includes(err.code)) return send(res, 409, { error: err.code });
    if (err.code === 'not_found') return send(res, 404, { error: 'not_found' });
    if (err.code === 'bad_file') return send(res, 400, { error: 'bad_file' });
    log(`${url.pathname} failed:`, err.message);
    return send(res, 500, { error: 'internal_error' });
  }
}).listen(PORT, () => log(`wabot listening on ${PORT}${LINE ? ` · line ${LINE}` : ''}`));

if (!SECRET) log('WARNING: INTERNAL_SECRET is not set — the bot will not accept messages');
setInterval(reportStatus, HEARTBEAT_MS).unref();
spool.start();
// Раз в полчаса — свежий список групп и участников
setInterval(() => scheduleGroups(0), 30 * 60000).unref();
start().catch((err) => {
  log('start failed:', err.message);
  process.exit(1);
});
process.on('SIGTERM', () => process.exit(0));
// Ошибка в фоне без catch — в журнал, работаем дальше; неожиданное исключение — выходим, Docker перезапустит
process.on('unhandledRejection', (err) => log('unhandled rejection:', err?.stack || err));
process.on('uncaughtException', (err) => { log('uncaught exception — restarting:', err?.stack || err); process.exit(1); });
