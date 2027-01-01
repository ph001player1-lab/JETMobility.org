/**
 * ============================================================================
 * KOKON — наблюдатель рабочей группы WhatsApp (ТОЛЬКО ЧТЕНИЕ)
 * ============================================================================
 * Подключается к номеру-наблюдателю как «связанное устройство»
 * (как WhatsApp Web) через библиотеку Baileys. Читает сообщения ОДНОЙ
 * выбранной группы и передаёт их боту (журнал на сайте сотрудников).
 * Если админ выбрал и группу бухгалтера (финансовые отчёты) — читает и её,
 * отдельно: отчёты кассы идут боту для сверки с «Финансами» (/internal/fin/…).
 *
 * Правила, которые нельзя нарушать:
 *   - никогда ничего не отправляем (в коде нет ни одного sendMessage);
 *   - не ставим «онлайн», не отмечаем прочитанным;
 *   - сообщения других чатов этого номера (кроме двух выбранных групп) не читаем и никуда не передаём.
 *
 * Связь с ботом — только внутри Docker-сети, с общим секретом INTERNAL_SECRET:
 *   наблюдатель → бот:  http://bot:3001/internal/wa/{message,media,status}
 *   бот → наблюдатель:  http://observer:3100/{status,config,pair,logout}
 *                       (админ на сайте сотрудников: QR-код, выбор группы)
 * ============================================================================
 */

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import makeWASocket, {
  useMultiFileAuthState, DisconnectReason, Browsers, normalizeMessageContent, getContentType, downloadMediaMessage,
  WAMessageStubType, proto,
  fetchLatestWaWebVersion, fetchLatestBaileysVersion
} from 'baileys';
import QRCode from 'qrcode';
import { pickVersion, shouldResetRoute, parseGoodVersion, sameVersion, versionText } from './reconnect.js';
import { openSecret, secretStore, unpad } from './msgSecret.js';
import { createSpool, postTo } from './spool.js';

const DATA_DIR = process.env.DATA_DIR || '/data';
const AUTH_DIR = path.join(DATA_DIR, 'auth');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
// Последняя версия WhatsApp Web, с которой вход прошёл (reconnect.js)
const GOOD_VERSION_FILE = path.join(DATA_DIR, 'wa-version.json');
// Пока файла нет (первый запуск после обновления 14.12.2026) — версия, с которой Наблюдатель входил в тот день
const SEED_GOOD_VERSION = [2, 3000, 1058868746];
// Секреты недавних сообщений группы — чтобы прочитать правку «нового вида» и после перезапуска
const SECRETS_FILE = path.join(DATA_DIR, 'msg-secrets.json');
const BOT_URL = (process.env.BOT_INTERNAL_URL || 'http://bot:3001').replace(/\/+$/, '');
const SECRET = process.env.INTERNAL_SECRET || '';
const PORT = Number(process.env.PORT) || 3100;
const MAX_MEDIA_BYTES = 20 * 1024 * 1024;
const HEARTBEAT_MS = 2 * 60 * 1000;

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
  warn(obj, msg) {
    console.warn('[wa]', msg || '', typeof obj === 'string' ? obj : obj?.err?.message || '');
    // Запрос к WhatsApp не дождался ответа — сессия могла «подвиснуть» (сообщения перестают приходить)
    if (/timed out waiting for message/i.test(String(msg || obj || ''))) kick('a WhatsApp request timed out');
  },
  error(obj, msg) { console.error('[wa]', msg || '', typeof obj === 'string' ? obj : obj?.err?.message || ''); },
  fatal(obj, msg) { console.error('[wa:fatal]', msg || '', obj?.err?.message || ''); }
};

/* ---------------------------------------------------------- Настройки */

function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch {
    return { groupId: null, groupSubject: null, financeGroupId: null, financeGroupSubject: null };
  }
}

function saveConfig() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
}

let config = loadConfig();

/* ---------------------------------------- Секреты сообщений (правки «нового вида») */

const secrets = secretStore();
try { secrets.load(JSON.parse(fs.readFileSync(SECRETS_FILE, 'utf8'))); } catch { /* файла ещё нет */ }
let secretsTimer = null;
function saveSecretsSoon() {
  if (secretsTimer) return;
  secretsTimer = setTimeout(() => {
    secretsTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(SECRETS_FILE, JSON.stringify(secrets.toJSON()));
    } catch (err) { log('saving message secrets failed:', err.message); }
  }, 5000);
}

/** Все известные адреса автора сообщения: телефон и внутренний номер (@lid); своё — адреса этого номера */
function sendersOf(msg) {
  const own = msg.key.fromMe ? [sock?.user?.id, sock?.user?.lid] : [];
  return [msg.key.participant, msg.key.participantAlt, msg.participant, ...own].filter(Boolean);
}

/** Запомнить секрет сообщения: по нему расшифровывается его правка */
function rememberSecret(msg) {
  const secret = msg.message?.messageContextInfo?.messageSecret;
  if (msg.key?.id && secret?.length && secrets.put(msg.key.id, secret, sendersOf(msg))) saveSecretsSoon();
}

/**
 * Правка «нового вида» (secretEncryptedMessage, MESSAGE_EDIT): расшифровать секретом исходного сообщения.
 * Вернёт новый текст или null (исходного секрета нет или ключ не подошёл)
 */
async function readSecretEdit(msg, sem) {
  const target = sem.targetMessageKey?.id;
  const saved = secrets.get(target);
  if (!saved) return null;
  const senders = [...saved.senders, ...sendersOf(msg), sem.targetMessageKey?.participant].filter(Boolean);
  const plain = openSecret({ secret: saved.secret, origId: target, senders, payload: sem.encPayload, iv: sem.encIv });
  if (!plain) return null;
  for (const bytes of [plain, unpad(plain)]) {
    if (!bytes) continue;
    let decoded;
    try { decoded = proto.Message.decode(bytes); } catch { continue; }
    const content = normalizeMessageContent(decoded);
    // Внутри — либо сама правка (protocolMessage MESSAGE_EDIT), либо уже новое содержимое
    const pm = content?.protocolMessage;
    const edited = pm?.editedMessage ? normalizeMessageContent(pm.editedMessage) : content;
    const text = textOf(edited);
    if (!text) continue;
    const type = edited ? getContentType(edited) : null;
    return mentionsToPhones(text, type ? edited[type]?.contextInfo?.mentionedJid : null);
  }
  return null;
}

/** Сообщение незнакомого вида (без текста и фото) — в журнал, не чаще раза в час на вид: видно, если WhatsApp что-то поменял */
const unknownSeen = new Map();
function noteUnknown(where, type) {
  const last = unknownSeen.get(type) || 0;
  if (Date.now() - last < 3600e3) return;
  unknownSeen.set(type, Date.now());
  log(`${where}: message of type ${type} without text — nothing to read`);
}

const state = {
  status: 'starting', // starting | qr | connected | reconnecting | logged_out
  qrSvg: null,
  pairingCode: null,
  me: null,
  groups: [],
  error: null,
  connectedAt: null,
  lastMessageAt: null,
  forwarded: 0,
  // Сообщения группы, которые не удалось расшифровать (WhatsApp обычно досылает
  // их сам через несколько минут — тогда они отсюда пропадают)
  unreadable: [],
  // Сколько сообщений группы получено за день (по Бангкоку)
  today: { date: null, received: 0 }
};

const MAX_UNREADABLE = 50;
const bangkokDay = (ms) => new Date(ms + 7 * 3600000).toISOString().slice(0, 10);

function countReceived(ms) {
  const day = bangkokDay(ms);
  if (state.today.date !== day) state.today = { date: day, received: 0 };
  state.today.received++;
}

/* ------------------------------------------------------ Связь с ботом */

// Сообщения ждут сервер на диске (spool.js) и уходят строго по очереди: сначала текст, потом его фото
const post = postTo(BOT_URL, SECRET, 60000);
const spool = createSpool({
  dir: path.join(DATA_DIR, 'queue'), send: post, log,
  done: (item) => { if (item.pathname === '/internal/wa/message' && item.meta?.count) state.forwarded++; }
});

// Очередь в памяти — только чтобы фото, которое ещё скачивается, легло на диск сразу за своим сообщением
let queue = Promise.resolve();
const enqueue = (task) => {
  queue = queue.then(task).catch((err) => log('queue task failed:', err.message));
  return queue;
};

/** То, что устаревает само (связь, номера участников): не вышло — следующее всё равно свежее */
async function botRequest(pathname, body) {
  for (let attempt = 1; ; attempt++) {
    const r = await post(pathname, typeof body === 'function' ? body() : body, 'application/json');
    if (r.ok) return true;
    if (r.drop || attempt >= 12) { log(`bot ${pathname} failed: ${r.error}`); return false; }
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
    await botRequest('/internal/wa/status', statusNow);
  } while (statusAgain);
  statusBusy = false;
}
const statusNow = () => ({
  connected: state.status === 'connected',
  status: state.status,
  me: state.me,
  groupId: config.groupId,
  groupSubject: config.groupSubject,
  financeGroupId: config.financeGroupId || null,
  financeGroupSubject: config.financeGroupSubject || null,
  unreadable: state.unreadable,
  today: state.today
});

/* ------------------------------------------------------- Сообщения */

const digits = (jid) => String(jid || '').split('@')[0].split(':')[0].replace(/\D/g, '');

// Внутренний номер WhatsApp (LID) → телефон: из списка участников группы
// (на случай, если Baileys ещё не знает соответствия)
const lidToPhone = new Map();

/** Телефон по LID ('7302065160246@lid' → '66…'); null — если неизвестен */
async function phoneOfLid(lidJid) {
  try {
    const mapped = await sock?.signalRepository?.lidMapping?.getPNForLID(lidJid);
    if (mapped) return digits(mapped);
  } catch { /* нет соответствия */ }
  return lidToPhone.get(digits(lidJid)) || null;
}

/** Упоминания в тексте приходят как «@7302065160246» (LID) — заменяем на телефон */
async function mentionsToPhones(text, mentioned) {
  let out = text;
  for (const jid of mentioned || []) {
    if (!String(jid).endsWith('@lid')) continue;
    const phone = await phoneOfLid(jid);
    if (phone) out = out.split(`@${digits(jid)}`).join(`@${phone}`);
  }
  return out;
}

/** Номер автора: из @s.whatsapp.net; если пришёл только LID — спрашиваем соответствие у Baileys */
async function authorOf(msg) {
  // Своё сообщение (с телефона этого номера) — автор сам номер наблюдателя
  if (msg.key.fromMe && sock?.user?.id) return digits(sock.user.id);
  const candidates = [msg.key.participantAlt, msg.key.participant, msg.participant].filter(Boolean);
  const pn = candidates.find((j) => j.endsWith('@s.whatsapp.net'));
  if (pn) return digits(pn);
  const lid = candidates.find((j) => j.endsWith('@lid'));
  if (lid) return (await phoneOfLid(lid)) || `lid:${digits(lid)}`;
  return digits(candidates[0]) || 'unknown';
}

function textOf(content) {
  if (!content) return '';
  return content.conversation
    || content.extendedTextMessage?.text
    || content.imageMessage?.caption
    || content.videoMessage?.caption
    || content.documentMessage?.caption
    || content.documentWithCaptionMessage?.message?.documentMessage?.caption
    || '';
}

const SKIP_TYPES = new Set([
  'senderKeyDistributionMessage', 'reactionMessage', 'pollUpdateMessage', 'keepInChatMessage',
  'pinInChatMessage', 'messageContextInfo', 'encReactionMessage', 'stickerSyncRmrMessage'
]);

const toMs = (ts) => (typeof ts === 'number' ? ts : Number(ts?.toNumber?.() ?? ts)) * 1000;

/**
 * Группа бухгалтера (финансовые отчёты): только читаем — текст, фото и файлы отчётов
 * передаём боту для сверки с «Финансами». В журнал рабочей группы они не попадают.
 */
const FIN_DOC = /^(application\/pdf|application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet|text\/csv)$/;
async function handleFinance(msg) {
  if (!msg.message) {
    // Не расшифровалось: Baileys сам попросит прислать ещё раз — пишем в журнал, чтобы было видно
    if (msg.messageStubType === WAMessageStubType.CIPHERTEXT) log(`finance group: message ${msg.key.id} not decrypted yet — waiting for WhatsApp to resend`);
    return;
  }
  const content = normalizeMessageContent(msg.message);
  if (!content) return;
  const type = getContentType(content);
  if (!type || SKIP_TYPES.has(type)) return;
  if (type === 'protocolMessage') {
    const pm = content.protocolMessage;
    if (pm?.type === 0 && pm.key?.id) enqueue(() => spool.add('/internal/fin/message', { op: 'revoke', id: pm.key.id }));
    return;
  }
  // Правка «нового вида» — не новое сообщение (сверке нужен исходный отчёт; пустым его не шлём)
  if (type === 'secretEncryptedMessage') return noteUnknown('finance group', type);
  const image = type === 'imageMessage' ? content.imageMessage : null;
  const doc = type === 'documentMessage' ? content.documentMessage
    : type === 'documentWithCaptionMessage' ? content.documentWithCaptionMessage?.message?.documentMessage : null;
  const mime = String((image || doc)?.mimetype || (image ? 'image/jpeg' : '')).split(';')[0].toLowerCase();
  const file = image || (doc && FIN_DOC.test(mime) ? doc : null);
  const message = {
    op: 'add', id: msg.key.id, ts: new Date(toMs(msg.messageTimestamp) || Date.now()).toISOString(),
    author: await authorOf(msg), authorName: msg.pushName || null, text: textOf(content),
    kind: image ? 'image' : file ? 'document' : 'text', fileName: doc?.fileName || null
  };
  log(`finance group: ${message.kind} from +${message.author}`);
  enqueue(async () => {
    spool.add('/internal/fin/message', message);
    if (!file) return;
    const size = Number(file.fileLength?.toNumber?.() ?? file.fileLength ?? 0);
    if (size > MAX_MEDIA_BYTES) return;
    try {
      const buffer = await downloadMediaMessage(msg, 'buffer', {}, { logger: quiet, reuploadRequest: sock.updateMediaMessage });
      spool.add(`/internal/fin/media?id=${encodeURIComponent(message.id)}&mime=${encodeURIComponent(mime)}`, buffer, { type: 'application/octet-stream' });
    } catch (err) {
      log('finance media download failed:', err.message);
    }
  });
}

async function handleMessage(msg) {
  if (config.financeGroupId && msg.key.remoteJid === config.financeGroupId) return handleFinance(msg);
  // Только выбранная рабочая группа. Сообщения «от себя» тоже берём: если
  // наблюдатель подключён к номеру сотрудника, его сообщения — часть журнала
  if (!config.groupId || msg.key.remoteJid !== config.groupId) return;
  const id = msg.key.id;
  // Не расшифровалось: Baileys сам попросит отправителя прислать ещё раз.
  // Запоминаем — если так и не придёт, админ увидит это в журнале и предупреждениях
  if (msg.messageStubType === WAMessageStubType.CIPHERTEXT && !msg.message) {
    if (id && !state.unreadable.some((u) => u.id === id)) {
      const ts = new Date(toMs(msg.messageTimestamp) || Date.now()).toISOString();
      const reason = String(msg.messageStubParameters?.[0] || '').slice(0, 80);
      state.unreadable.push({ id, ts, author: await authorOf(msg), reason });
      if (state.unreadable.length > MAX_UNREADABLE) state.unreadable.shift();
      log(`unreadable message ${id} at ${ts} (${reason}) — waiting for WhatsApp to resend`);
      reportStatus();
    }
    return;
  }
  const waiting = state.unreadable.findIndex((u) => u.id === id);
  if (waiting >= 0 && msg.message) {
    state.unreadable.splice(waiting, 1);
    log(`message ${id} recovered`);
    reportStatus();
  }
  const content = normalizeMessageContent(msg.message);
  if (!content) return;
  const type = getContentType(content);
  // Лайк вместо ответа: «ок» на вопрос или задание с пульта. Снятый лайк (пустой) — не сообщение
  if (type === 'reactionMessage') {
    const r = content.reactionMessage;
    if (!r?.key?.id || !r.text) return;
    const author = await authorOf(msg);
    enqueue(() => spool.add('/internal/wa/message', { op: 'reaction', id: r.key.id, emoji: String(r.text).slice(0, 16), author, authorName: msg.pushName || null }));
    return;
  }
  if (!type || SKIP_TYPES.has(type)) return;

  // Удаление и правка сообщения
  if (type === 'protocolMessage') {
    const pm = content.protocolMessage;
    if (pm?.type === 0 && pm.key?.id) enqueue(() => spool.add('/internal/wa/message', { op: 'revoke', id: pm.key.id }));
    if (pm?.type === 14 && pm.key?.id) {
      const edited = normalizeMessageContent(pm.editedMessage);
      const editedType = edited ? getContentType(edited) : null;
      const text = await mentionsToPhones(textOf(edited), editedType ? edited[editedType]?.contextInfo?.mentionedJid : null);
      log(`group: edit of ${pm.key.id} read`);
      enqueue(() => spool.add('/internal/wa/message', { op: 'edit', id: pm.key.id, text }));
    }
    return;
  }
  // Правка «нового вида»: исправленный текст зашифрован секретом исходного сообщения. Новым сообщением
  // её не считаем (раньше в журнал попадало пустое сообщение, а отчёт оставался в первой версии)
  if (type === 'secretEncryptedMessage') {
    const sem = content.secretEncryptedMessage;
    const target = sem?.targetMessageKey?.id;
    if (!target) return;
    if (sem.secretEncType !== proto.Message.SecretEncryptedMessage.SecretEncType.MESSAGE_EDIT) return noteUnknown('group', `${type}/${sem.secretEncType}`);
    const text = await readSecretEdit(msg, sem).catch(() => null);
    if (text) {
      log(`group: edit of ${target} read`);
      enqueue(() => spool.add('/internal/wa/message', { op: 'edit', id: target, text }));
    } else {
      log(`group: edit of ${target} could not be read${secrets.get(target) ? '' : ' (no secret of the original)'} — sent for review`);
      enqueue(() => spool.add('/internal/wa/message', { op: 'edit_unread', id: target }));
    }
    return;
  }
  rememberSecret(msg);

  const inner = content[type] || {};
  const media = type === 'imageMessage' || type === 'videoMessage';
  if (!media && type !== 'albumMessage' && !textOf(content)) noteUnknown('group', type);
  const message = {
    op: 'add',
    id: msg.key.id,
    ts: new Date(toMs(msg.messageTimestamp) || Date.now()).toISOString(),
    author: await authorOf(msg),
    authorName: msg.pushName || (msg.key.fromMe ? sock?.user?.name : null) || null,
    text: await mentionsToPhones(textOf(content), inner.contextInfo?.mentionedJid),
    mediaCount: media ? 1 : 0,
    quotedId: inner.contextInfo?.stanzaId || null,
    // Фото альбома ссылаются на «родителя» — по нему отчёт найдёт все фото
    albumId: content.messageContextInfo?.messageAssociation?.parentMessageKey?.id || null
  };
  state.lastMessageAt = message.ts;
  countReceived(Date.parse(message.ts));
  enqueue(async () => {
    spool.add('/internal/wa/message', message, { meta: { count: true } });
    if (!media) return;
    const size = Number(inner.fileLength?.toNumber?.() ?? inner.fileLength ?? 0);
    if (size > MAX_MEDIA_BYTES) return;
    try {
      const buffer = await downloadMediaMessage(msg, 'buffer', {}, { logger: quiet, reuploadRequest: sock.updateMediaMessage });
      const mime = inner.mimetype || (type === 'imageMessage' ? 'image/jpeg' : 'video/mp4');
      spool.add(`/internal/wa/media?id=${encodeURIComponent(message.id)}&mime=${encodeURIComponent(mime.split(';')[0])}`, buffer, { type: 'application/octet-stream' });
    } catch (err) {
      log('media download failed:', err.message);
    }
  });
}

/* ---------------------------------------------------------- Группы */

let refreshTimer = null;
// И раз в 30 минут — на случай пропущенных событий
setInterval(() => { if (state.status === 'connected') scheduleRefresh(); }, 30 * 60000).unref();
let lastRefreshAt = 0;
function scheduleRefresh() {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => { refreshTimer = null; refreshGroups(); }, Math.max(5000, lastRefreshAt + 2 * 60000 - Date.now()));
}

async function refreshGroups() {
  lastRefreshAt = Date.now();
  try {
    const all = await sock.groupFetchAllParticipating();
    const watched = [];
    for (const g of Object.values(all)) {
      for (const p of g.participants || []) {
        const lid = [p.id, p.lid].find((j) => String(j || '').endsWith('@lid'));
        const phone = [p.phoneNumber, p.id].find((j) => String(j || '').endsWith('@s.whatsapp.net'));
        if (lid && phone) {
          lidToPhone.set(digits(lid), digits(phone));
          if (g.id === config.groupId) watched.push([digits(lid), digits(phone)]);
        }
      }
    }
    // Боту — соответствие внутренних номеров и телефонов только участников рабочей группы:
    // так упоминания «@7302065160246» в старых сообщениях и выгрузках станут именами
    if (watched.length) botRequest('/internal/wa/lids', { pairs: watched });
    state.groups = Object.values(all).map((g) => ({ id: g.id, subject: g.subject, size: g.participants?.length || 0 }))
      .sort((a, b) => a.subject.localeCompare(b.subject));
    // Название группы могли сменить — обновим, но выбор оставим тем же
    const current = state.groups.find((g) => g.id === config.groupId);
    if (current && current.subject !== config.groupSubject) {
      config.groupSubject = current.subject;
      saveConfig();
    }
    const fin = config.financeGroupId && state.groups.find((g) => g.id === config.financeGroupId);
    if (fin && fin.subject !== config.financeGroupSubject) {
      config.financeGroupSubject = fin.subject;
      saveConfig();
    }
  } catch (err) {
    log('groups fetch failed:', err.message);
  }
}

/* ---------------------------------------------------- Подключение */

let sock = null;
let retryMs = 2000;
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
let goodVersion = loadGoodVersion();

/** Запомнить рабочую версию (null — WhatsApp её больше не принимает) */
function saveGoodVersion(version) {
  if (version ? sameVersion(version, goodVersion) : !goodVersion) return;
  goodVersion = version;
  try {
    fs.writeFileSync(GOOD_VERSION_FILE, JSON.stringify({ version, at: new Date().toISOString() }));
  } catch (err) {
    log('cannot save the working WhatsApp version:', err.message);
  }
}

/**
 * Сторож соединения. Бывает, что WhatsApp держит связь (пинги идут), но сообщения не доставляет
 * до следующего подключения: так отчёты бухгалтера пришли на 40 минут позже, сразу после того,
 * как WhatsApp сам оборвал связь. Поэтому переподключаемся сами (это 2–3 секунды, сообщения
 * за это время WhatsApp досылает): если запрос к WhatsApp не дождался ответа или если
 * днём 45 минут не пришло ни одного сообщения. Не чаще раза в 10 минут.
 */
let lastUpsertAt = Date.now();
let lastKick = 0;
function kick(reason) {
  if (!sock || state.status !== 'connected' || Date.now() - lastKick < 10 * 60000) return;
  lastKick = Date.now();
  log(`reconnecting: ${reason}`);
  try { sock.end(new Error(`reconnect: ${reason}`)); } catch { /* уже закрыто */ }
}
setInterval(() => {
  const hour = new Date(Date.now() + 7 * 3600000).getUTCHours();
  const connectedFor = state.connectedAt ? Date.now() - Date.parse(state.connectedAt) : 0;
  if (hour >= 9 && hour < 23 && connectedFor > 30 * 60000 && Date.now() - lastUpsertAt > 45 * 60000) kick('no messages for 45 minutes');
}, 5 * 60000).unref();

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

async function start() {
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  const { state: auth, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const latest = await currentWaVersion();
  // С новой версией несколько раз подряд не входит — рабочая (reconnect.js)
  const { version, fallback } = pickVersion({ latest, good: goodVersion, fails });
  if (fallback) log(`login fails with ${versionText(latest)} — trying the working version ${versionText(version)}`);
  // И так не входит — один раз за обрыв без сохранённого адреса сервера WhatsApp: он выберет другой
  if (shouldResetRoute({ fails, resetDone: routeResetDone })) {
    routeResetDone = true;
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
    browser: Browsers.ubuntu('JetRental Journal'),
    markOnlineOnConnect: false,
    // Полную историю не тянем. Начальную синхронизацию оставляем: без неё Baileys
    // не узнаёт соответствие номеров и LID (сессия становится нестабильной).
    // Сами сообщения истории (событие messaging-history.set) мы не читаем —
    // историю админ загружает из «Экспорта чата».
    syncFullHistory: false,
    generateHighQualityLinkPreview: false,
    getMessage: async () => undefined
  });
  const current = sock;
  let opened = false;

  current.ev.on('creds.update', saveCreds);

  current.ev.on('connection.update', async (update) => {
    if (current !== sock) return;
    if (update.qr) {
      state.status = 'qr';
      state.qrSvg = await QRCode.toString(update.qr, { type: 'svg', margin: 1 });
    }
    if (update.connection === 'open') {
      opened = true;
      retryMs = 2000;
      fails = 0;
      routeResetDone = false;
      if (version) saveGoodVersion(version);
      lastUpsertAt = Date.now();
      Object.assign(state, {
        status: 'connected', qrSvg: null, pairingCode: null, error: null,
        connectedAt: new Date().toISOString(),
        me: { id: digits(current.user?.id), name: current.user?.name || null }
      });
      log(`connected as ${state.me.id}`);
      await refreshGroups();
      reportStatus();
    }
    if (update.connection === 'close') {
      const code = update.lastDisconnect?.error?.output?.statusCode;
      state.error = update.lastDisconnect?.error?.message || null;
      if (code === DisconnectReason.loggedOut) {
        // Устройство отвязали на телефоне — начинаем заново с новым QR-кодом
        log('logged out — waiting for a new link');
        state.status = 'logged_out';
        state.me = null;
        fs.rmSync(AUTH_DIR, { recursive: true, force: true });
        fails = 0;
        routeResetDone = false;
        reportStatus();
        setTimeout(start, 3000);
        return;
      }
      // Вход не прошёл (после привязки по QR WhatsApp сам просит переподключиться — это не неудача)
      if (!opened && code !== DisconnectReason.restartRequired) fails++;
      state.status = 'reconnecting';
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
      setTimeout(start, retryMs);
      retryMs = Math.min(retryMs * 2, 5 * 60 * 1000);
    }
  });

  current.ev.on('messages.upsert', ({ messages, type }) => {
    lastUpsertAt = Date.now();
    if (type !== 'notify' && type !== 'append') return;
    for (const msg of messages) {
      handleMessage(msg).catch((err) => log('message failed:', err.message));
    }
  });

  // Добавили в новую группу — список групп спросим, но не чаще раза в 2 минуты
  current.ev.on('groups.upsert', () => scheduleRefresh());
  // Новые участники — их внутренние номера (LID) → телефоны; тоже не чаще раза в 2 минуты
  current.ev.on('group-participants.update', () => scheduleRefresh());
  // groups.update приходит и как эхо нашего же запроса списка групп (Baileys шлёт его после
  // groupFetchAllParticipating): запрос отсюда шёл по кругу без остановки, и WhatsApp
  // отвечал «rate-overlimit». Здесь только обновляем названия групп.
  current.ev.on('groups.update', (list) => {
    for (const u of list || []) {
      const g = state.groups.find((x) => x.id === u?.id);
      if (g && u.subject) g.subject = u.subject;
      if (u?.id === config.groupId && u.subject && u.subject !== config.groupSubject) { config.groupSubject = u.subject; saveConfig(); }
    }
  });
}

/* ----------------------------------------------- HTTP для бота (внутри) */

function authorized(req) {
  const given = Buffer.from(String(req.headers['x-internal-secret'] || ''));
  const expected = Buffer.from(SECRET);
  return SECRET && given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

function readJson(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 10000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch { resolve({}); } });
  });
}

const send = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

http.createServer(async (req, res) => {
  if (!authorized(req)) return send(res, 403, { error: 'forbidden' });
  const url = new URL(req.url, 'http://observer');
  try {
    if (req.method === 'GET' && url.pathname === '/status') {
      return send(res, 200, { ...state, waiting: spool.size(), groupId: config.groupId, groupSubject: config.groupSubject,
        financeGroupId: config.financeGroupId || null, financeGroupSubject: config.financeGroupSubject || null });
    }
    if (req.method === 'GET' && url.pathname === '/logs') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(recentLog(Math.min(10080, Number(url.searchParams.get('minutes')) || 60)));
    }
    if (req.method === 'POST' && url.pathname === '/config') {
      const body = await readJson(req);
      // Группа бухгалтера (финансовые отчёты): пусто — больше не читать
      if ('financeGroupId' in body) {
        if (!body.financeGroupId) {
          config = { ...config, financeGroupId: null, financeGroupSubject: null };
          log('finance group: not watched');
        } else {
          const fin = state.groups.find((g) => g.id === body.financeGroupId);
          if (!fin) return send(res, 400, { error: 'unknown_group' });
          if (fin.id === config.groupId) return send(res, 400, { error: 'same_group' });
          config = { ...config, financeGroupId: fin.id, financeGroupSubject: fin.subject };
          log(`finance group «${fin.subject}»`);
        }
        saveConfig();
        reportStatus();
        return send(res, 200, { ok: true, financeGroupId: config.financeGroupId, financeGroupSubject: config.financeGroupSubject });
      }
      const { groupId } = body;
      const group = state.groups.find((g) => g.id === groupId);
      if (!group) return send(res, 400, { error: 'unknown_group' });
      if (group.id === config.financeGroupId) return send(res, 400, { error: 'same_group' });
      config = { ...config, groupId: group.id, groupSubject: group.subject };
      saveConfig();
      log(`watching group «${group.subject}»`);
      reportStatus();
      return send(res, 200, { ok: true, groupId: config.groupId, groupSubject: config.groupSubject });
    }
    if (req.method === 'POST' && url.pathname === '/pair') {
      // Вход по коду вместо QR: «Связанные устройства → Связать по номеру телефона»
      const { phone } = await readJson(req);
      const number = String(phone || '').replace(/\D/g, '');
      if (state.status !== 'qr' || number.length < 8) return send(res, 400, { error: 'not_waiting_for_link' });
      state.pairingCode = await sock.requestPairingCode(number);
      return send(res, 200, { code: state.pairingCode });
    }
    if (req.method === 'POST' && url.pathname === '/logout') {
      log('logout requested by admin');
      try { await sock.logout(); } catch { /* уже отключён */ }
      return send(res, 200, { ok: true });
    }
    return send(res, 404, { error: 'not_found' });
  } catch (err) {
    log(`${url.pathname} failed:`, err.message);
    return send(res, 500, { error: 'internal_error' });
  }
}).listen(PORT, () => log(`observer listening on ${PORT}`));

if (!SECRET) log('WARNING: INTERNAL_SECRET is not set — the bot will not accept messages');
setInterval(reportStatus, HEARTBEAT_MS).unref();
spool.start();
start().catch((err) => {
  log('start failed:', err.message);
  process.exit(1);
});
// Остановка: фото, которые прямо сейчас скачиваются, успевают лечь на диск (Docker ждёт 10 секунд)
process.on('SIGTERM', () => { Promise.race([queue, new Promise((r) => setTimeout(r, 7000))]).then(() => process.exit(0)); });
// Ошибка в фоне без catch — в журнал, работаем дальше; неожиданное исключение — выходим, Docker перезапустит
process.on('unhandledRejection', (err) => log('unhandled rejection:', err?.stack || err));
process.on('uncaughtException', (err) => { log('uncaught exception — restarting:', err?.stack || err); process.exit(1); });
