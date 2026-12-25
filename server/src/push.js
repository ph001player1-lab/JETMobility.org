/**
 * ============================================================================
 * Уведомления на телефон и компьютер (Web Push) и «внимание» на вкладке браузера
 * ============================================================================
 * Сотрудник один раз нажимает в портале «🔔 Включить» — устройство подписывается
 * (на телефоне — в установленном приложении портала). Дальше уведомления приходят,
 * даже когда портал закрыт:
 *   • новая заявка — менеджерам сразу; админу и владельцу — если 15 минут рабочего времени
 *     (10:00–19:00) никто не взял: ночная заявка ждёт до утра, напоминание — в 10:15;
 *   • клиент написал после сообщения менеджера, пока менеджер ведёт разговор или когда его
 *     заявка взята — этому менеджеру и тому, кто ведёт заявку клиента (если клиенту писал
 *     другой — например, админ, — или заявку передали). В группу такие сообщения не идут
 *     (leadRoute.js: ведущему ещё и в Telegram, страховка «30 минут без ответа»);
 *   • заявку передали (портал, «🤝 Передать») — новому сотруднику; прежнему — кто теперь ведёт;
 *   • заявку взяли, а клиенту так и не написали (requestDeals.js silentOf): ведущему — через 1 рабочий
 *     час, админу и владельцу — через 3. Один раз на заявку;
 *   • бронь, которую Аналитик привязал к заявке, отменили или удалили — ведущему «Заявка ещё нужна?».
 * Нажали на уведомление — открывается портал: заявки или переписка с клиентом.
 *
 * Ключи VAPID (подпись сервера для служб уведомлений Google, Apple, Mozilla) создаются
 * один раз и хранятся в базе — настраивать ничего не нужно. Шифрование — по стандарту
 * Web Push (RFC 8291, aes128gcm) встроенным crypto, без сторонних библиотек.
 *
 * Раз в 15 секунд смотрим новые заявки и новые сообщения клиентов. Что уже отправлено —
 * в push_sent (после перезапуска не повторяем).
 *
 *   GET  /api/staff/push/key          — открытый ключ для подписки
 *   POST /api/staff/push/subscribe    — { subscription, lang } — подписать это устройство
 *   POST /api/staff/push/unsubscribe  — { endpoint }
 *   GET  /api/staff/attention         — для заголовка вкладки: новые заявки и мои ответы клиентов
 * ============================================================================
 */

import crypto from 'node:crypto';
import { config } from './config.js';
import * as db from './db.js';
import { nowIso, workingMinutes, offHoursSince } from './util.js';
import { HttpError, sendJson, readJson } from './http.js';
import { can, roleOf, isGuest } from './roles.js';
import { findStaff } from './staffUsers.js';
import { heldBy, needsReply, markNoReply, leaderOf } from './botChats.js';
import { noReplyNeeded } from './thanksText.js';
import { stopwatch } from './metrics.js';
import { waitingFor, dropWaiting } from './leadRoute.js';
import { guardPending } from './botGuard.js';

const SCAN_MS = 15 * 1000;
const BOSS_AFTER_MIN = 15;          // админу и владельцу — если заявку не взяли 15 минут рабочего времени
const NEW_REQUEST_FRESH_MS = 2 * 3600000;   // старые заявки (сервер был выключен) не присылаем
const LATE_WINDOW_MS = 24 * 3600000;   // ночную заявку, которую так и не взяли, напоминаем утром (10:15)
const REPLY_GAP_MS = 3 * 60000;     // клиент пишет подряд — одно уведомление в 3 минуты на чат
const REPLY_WINDOW_MS = 24 * 3600000;       // «мои ответы клиентов» на вкладке — за сутки
const MANAGER_FRESH_MS = 3 * 86400000;      // сообщение менеджера старше 3 дней — уже не «после менеджера»
const TTL_S = 6 * 3600;
const SILENT_SCAN_MS = 5 * 60000;    // «взял и молчит» — раз в 5 минут
const SILENT_PUSH_MS = 2 * 86400000; // взяли больше 2 суток назад — уже не шлём (push_sent хранит 3 дня)

const q = {
  subs: db.raw.prepare('SELECT * FROM push_subs'),
  subsOf: db.raw.prepare('SELECT * FROM push_subs WHERE email = ?'),
  upsert: db.raw.prepare(`INSERT INTO push_subs (endpoint, email, p256dh, auth, lang, ua, created_at)
    VALUES (:endpoint, :email, :p256dh, :auth, :lang, :ua, :at)
    ON CONFLICT(endpoint) DO UPDATE SET email = excluded.email, p256dh = excluded.p256dh, auth = excluded.auth,
      lang = excluded.lang, ua = excluded.ua, fails = 0`),
  drop: db.raw.prepare('DELETE FROM push_subs WHERE endpoint = ?'),
  dropOwn: db.raw.prepare('DELETE FROM push_subs WHERE endpoint = ? AND email = ?'),
  ok: db.raw.prepare('UPDATE push_subs SET last_ok = ?, fails = 0 WHERE endpoint = ?'),
  fail: db.raw.prepare('UPDATE push_subs SET fails = fails + 1 WHERE endpoint = ?'),
  sent: db.raw.prepare('SELECT at FROM push_sent WHERE key = ?'),
  mark: db.raw.prepare('INSERT INTO push_sent (key, at) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET at = excluded.at'),
  prune: db.raw.prepare('DELETE FROM push_sent WHERE at < ?'),
  newRequests: db.raw.prepare(`SELECT id, created_at, channel, kind, priority, model, vehicle_type, date_from, date_to, client_name
    FROM requests WHERE status = 'new' AND archived_at IS NULL AND channel != 'test' AND created_at >= ? ORDER BY id`),
  newCount: db.raw.prepare(`SELECT COUNT(*) n FROM requests WHERE status = 'new' AND archived_at IS NULL AND channel != 'test'`),
  maxMsg: db.raw.prepare('SELECT COALESCE(MAX(id), 0) id FROM bot_messages'),
  clientMsgs: db.raw.prepare(`SELECT id, chat_key, at, text, media FROM bot_messages WHERE who = 'client' AND id > ? ORDER BY id LIMIT 300`),
  before: db.raw.prepare(`SELECT who, by_email, by_name, at FROM bot_messages WHERE chat_key = ? AND id < ? AND who != 'client' ORDER BY id DESC LIMIT 1`),
  lastStaffMsg: db.raw.prepare(`SELECT who, by_email, at FROM bot_messages WHERE chat_key = ? AND who != 'client' ORDER BY id DESC LIMIT 1`),
  chat: db.raw.prepare('SELECT chat_key, name, phone, channel FROM bot_chats WHERE chat_key = ?'),
  lastClient: db.raw.prepare(`SELECT text, media, at FROM bot_messages WHERE chat_key = ? AND who = 'client' ORDER BY id DESC LIMIT 1`),
  waiting: db.raw.prepare(`SELECT chat_key, name, phone, channel, last_who, last_client_at, last_text, no_reply_at FROM bot_chats WHERE last_who = 'client' AND last_client_at >= ? ORDER BY last_client_at DESC LIMIT 200`)
};

/* ------------------------------------------------------------------ Тексты */

const TEXTS = {
  ru: {
    handover: '🤝 Вам передали заявку №{id}', handoverQ: '🤝 Вам передали вопрос №{id}', handedAway: '↪️ Заявку №{id} теперь ведёт {name}',
    newRequest: '📨 Новая заявка №{id}', newQuestion: '❓ Вопрос клиента №{id}', late: '⏰ Заявку №{id} не взяли {min} мин',
    reply: '💬 Клиент ответил: {name}', client: 'клиент', on: '✅ Уведомления включены',
    silent: '⏰ Клиент ждёт: заявка №{id}', silentQ: '⏰ Клиент ждёт: вопрос №{id}', silentBody: 'Вы взяли её {age} назад и ещё не написали клиенту',
    silentBoss: '⏰ Заявка №{id}: {name} молчит', silentBossBody: 'Взял(а) {age} назад, клиенту не написал(а)', someone: 'сотрудник',
    fuYes: '🙋 Клиент ждёт ответа: заявка №{id}', fuYesBody: 'Бот спросил «аренда ещё актуальна?» — клиент: «да, жду ответа»',
    fuReopen: '↩️ Клиент снова написал: заявка №{id}', fuReopenBody: 'Заявка вернулась из архива в «В работе»',
    snatched: '⛔ Вариант заняли: заявка №{id}', snatchedBody: '{model} на {from}–{to} только что забронировали. Предложите клиенту другой вариант',
    h: '{n} ч', min: '{n} мин',
    onBody: 'Сюда будут приходить новые заявки и ответы клиентов.', site: 'Сайт', agent: 'Агент', photo: '📷 фото', voice: '🎤 голосовое', file: '📎 файл'
  },
  en: {
    handover: '🤝 Request #{id} was handed over to you', handoverQ: '🤝 Question #{id} was handed over to you', handedAway: '↪️ Request #{id} is now handled by {name}',
    newRequest: '📨 New request #{id}', newQuestion: '❓ Client question #{id}', late: '⏰ Request #{id} not taken for {min} min',
    reply: '💬 Client replied: {name}', client: 'client', on: '✅ Notifications are on',
    silent: '⏰ Client waiting: request #{id}', silentQ: '⏰ Client waiting: question #{id}', silentBody: 'You took it {age} ago and haven\'t written to the client yet',
    silentBoss: '⏰ Request #{id}: {name} is silent', silentBossBody: 'Took it {age} ago, hasn\'t written to the client', someone: 'a staff member',
    fuYes: '🙋 Client waiting for an answer: request #{id}', fuYesBody: 'The bot asked «is the rental still relevant?» — client: «yes, waiting for an answer»',
    fuReopen: '↩️ Client wrote again: request #{id}', fuReopenBody: 'The request is back from the archive, «In progress»',
    snatched: '⛔ Option taken: request #{id}', snatchedBody: '{model} for {from}–{to} was just booked. Offer the client another option',
    h: '{n} h', min: '{n} min',
    onBody: 'New requests and client replies will come here.', site: 'Website', agent: 'Agent', photo: '📷 photo', voice: '🎤 voice message', file: '📎 file'
  },
  th: {
    handover: '🤝 คุณได้รับคำขอ #{id}', handoverQ: '🤝 คุณได้รับคำถาม #{id}', handedAway: '↪️ ตอนนี้ {name} ดูแลคำขอ #{id}',
    newRequest: '📨 คำขอใหม่ #{id}', newQuestion: '❓ คำถามจากลูกค้า #{id}', late: '⏰ คำขอ #{id} ยังไม่มีคนรับ {min} นาที',
    reply: '💬 ลูกค้าตอบกลับ: {name}', client: 'ลูกค้า', on: '✅ เปิดการแจ้งเตือนแล้ว',
    silent: '⏰ ลูกค้ารออยู่: คำขอ #{id}', silentQ: '⏰ ลูกค้ารออยู่: คำถาม #{id}', silentBody: 'คุณรับไว้เมื่อ {age} ก่อน และยังไม่ได้ส่งข้อความถึงลูกค้า',
    silentBoss: '⏰ คำขอ #{id}: {name} ยังไม่ติดต่อลูกค้า', silentBossBody: 'รับไว้เมื่อ {age} ก่อน ยังไม่ได้ส่งข้อความถึงลูกค้า', someone: 'พนักงาน',
    fuYes: '🙋 ลูกค้ารอคำตอบ: คำขอ #{id}', fuYesBody: 'บอทถามว่า «ยังต้องการเช่าอยู่ไหม?» — ลูกค้าตอบ «ใช่ รอคำตอบอยู่»',
    fuReopen: '↩️ ลูกค้าเขียนมาอีกครั้ง: คำขอ #{id}', fuReopenBody: 'คำขอกลับจากที่เก็บถาวรเป็น «กำลังดำเนินการ»',
    snatched: '⛔ ตัวเลือกถูกจองไปแล้ว: คำขอ #{id}', snatchedBody: '{model} วันที่ {from}–{to} เพิ่งถูกจองไป เสนอตัวเลือกอื่นให้ลูกค้าด้วยค่ะ',
    h: '{n} ชม.', min: '{n} นาที',
    onBody: 'คำขอใหม่และคำตอบจากลูกค้าจะมาที่นี่', site: 'เว็บไซต์', agent: 'ตัวแทน', photo: '📷 รูปภาพ', voice: '🎤 ข้อความเสียง', file: '📎 ไฟล์'
  }
};
const T = (lang, key, vars = {}) => (TEXTS[lang] || TEXTS.ru)[key].replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));
const CH = { whatsapp: 'WhatsApp', telegram: 'Telegram', web: 'site', site: 'site', agent: 'agent', partner: 'agent' };
const dm = (d) => (d ? `${Number(d.slice(8, 10))}.${d.slice(5, 7)}` : '');

function requestPayload(r, lang, late = 0) {
  const ch = CH[r.channel] || r.channel || '';
  const parts = [ch === 'site' || ch === 'agent' ? T(lang, ch) : ch, r.model || r.vehicle_type || '', r.date_from ? `${dm(r.date_from)}–${dm(r.date_to)}` : '', r.client_name || ''];
  return {
    title: late ? T(lang, 'late', { id: r.id, min: late }) : T(lang, r.kind === 'question' ? 'newQuestion' : 'newRequest', { id: r.id }),
    body: parts.filter(Boolean).join(' · '),
    tag: `rq${r.id}`,
    url: '/?open=requests'
  };
}

/** Рабочее время молчания: «1 ч 20 мин», «45 мин» */
const ageText = (lang, minutes) => {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return [h ? T(lang, 'h', { n: h }) : '', m || !h ? T(lang, 'min', { n: m }) : ''].filter(Boolean).join(' ');
};

/** «Взял и молчит»: ведущему — «Клиент ждёт», админу и владельцу — кто молчит */
function silentPayload(r, silent, lang, boss) {
  const age = ageText(lang, silent.minutes);
  const base = requestPayload(r, lang);
  return {
    title: boss ? T(lang, 'silentBoss', { id: r.id, name: r.taken_by_name || T(lang, 'someone') }) : T(lang, r.kind === 'question' ? 'silentQ' : 'silent', { id: r.id }),
    body: [T(lang, boss ? 'silentBossBody' : 'silentBody', { age }), base.body].filter(Boolean).join(' · ').slice(0, 160),
    tag: `rqs${r.id}`,
    url: `/?open=${encodeURIComponent(`request:${r.id}`)}`
  };
}

function replyPayload(chat, m, lang) {
  const media = { photo: 'photo', image: 'photo', voice: 'voice', audio: 'voice' }[m.media] || (m.media ? 'file' : null);
  const text = String(m.text || '').replace(/\s+/g, ' ').trim();
  return {
    title: T(lang, 'reply', { name: chat?.name || chat?.phone || T(lang, 'client') }),
    body: (text || (media ? T(lang, media) : '')).slice(0, 160),
    tag: `chat:${m.chat_key}`,
    url: `/?open=${encodeURIComponent(`chat:${m.chat_key}`)}`
  };
}

/* ------------------------------------------------------------- VAPID и шифрование */

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const fromB64u = (s) => Buffer.from(String(s || ''), 'base64url');

let keys = null;
/** Ключи сервера: создаются один раз, хранятся в базе */
export function vapidKeys() {
  if (keys) return keys;
  let saved = null;
  try { saved = JSON.parse(db.getSetting('push_vapid') || 'null'); } catch { saved = null; }
  if (!saved?.pub || !saved?.priv) {
    const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const jwk = pair.publicKey.export({ format: 'jwk' });
    saved = { pub: b64u(Buffer.concat([Buffer.from([4]), fromB64u(jwk.x), fromB64u(jwk.y)])), priv: b64u(pair.privateKey.export({ format: 'der', type: 'pkcs8' })) };
    db.setSetting('push_vapid', JSON.stringify(saved));
  }
  keys = { pub: saved.pub, priv: crypto.createPrivateKey({ key: fromB64u(saved.priv), format: 'der', type: 'pkcs8' }) };
  return keys;
}

/**
 * Прочитать данные, зашифрованные открытым ключом сервера (его отдаёт /push/key): личные данные для разовых правок
 * в открытом репозитории. Запись: разовый ключ P-256 (65 байт) + iv (12) + метка (16) + шифр AES-256-GCM
 */
export function openSealed(text) {
  const raw = fromB64u(text);
  const k = vapidKeys();
  const eph = raw.subarray(0, 65);
  const publicKey = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(eph.subarray(1, 33)), y: b64u(eph.subarray(33, 65)) }, format: 'jwk' });
  const secret = crypto.diffieHellman({ privateKey: k.priv, publicKey });
  const key = Buffer.from(crypto.hkdfSync('sha256', secret, Buffer.concat([eph, fromB64u(k.pub)]), 'kokon one-off sealed', 32));
  const d = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(65, 77));
  d.setAuthTag(raw.subarray(77, 93));
  return Buffer.concat([d.update(raw.subarray(93)), d.final()]).toString('utf8');
}

/** Подпись запроса к службе уведомлений (RFC 8292): JWT ES256 на 12 часов */
export function vapidHeader(endpoint, now = Date.now()) {
  const k = vapidKeys();
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64u(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: config.staff.url }));
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${body}`), { key: k.priv, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${k.pub}`;
}

/**
 * Шифрование сообщения для устройства (RFC 8291 + RFC 8188, aes128gcm, одна запись).
 * salt и serverKey — только для проверки по примеру из RFC; обычно создаются заново.
 */
export function encryptPayload(sub, payload, { salt = crypto.randomBytes(16), serverKey = null } = {}) {
  const uaPublic = fromB64u(sub.keys.p256dh);
  const authSecret = fromB64u(sub.keys.auth);
  if (uaPublic.length !== 65 || authSecret.length < 16) throw new Error('bad subscription keys');
  const ecdh = crypto.createECDH('prime256v1');
  if (serverKey) ecdh.setPrivateKey(serverKey); else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const hkdf = (ikm, s, info, len) => Buffer.from(crypto.hkdfSync('sha256', ikm, s, info, len));
  const ikm = hkdf(shared, authSecret, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32);
  const cek = hkdf(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  // Одна (последняя) запись: текст + разделитель 0x02
  const sealed = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const head = Buffer.alloc(21);
  salt.copy(head, 0);
  head.writeUInt32BE(4096, 16);
  head.writeUInt8(asPublic.length, 20);
  return Buffer.concat([head, asPublic, sealed]);
}

/** Отправить одно уведомление на одно устройство; устройство отписалось — убрать подписку */
async function sendOne(sub, data) {
  // Счётчик схемы: устройство отписалось (404/410) — не ошибка сервера
  const done = stopwatch('push');
  try {
    const body = encryptPayload({ keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(data));
    const res = await fetch(sub.endpoint, {
      method: 'POST',
      headers: { TTL: String(TTL_S), Urgency: 'high', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', Authorization: vapidHeader(sub.endpoint) },
      body,
      signal: AbortSignal.timeout(15000)
    });
    if (res.status === 404 || res.status === 410) { done(true); q.drop.run(sub.endpoint); console.log(`Push: device of ${sub.email} unsubscribed — removed`); return false; }
    if (!res.ok) { done(false, `HTTP ${res.status}`); q.fail.run(sub.endpoint); console.error(`Push to ${sub.email} failed: HTTP ${res.status}`); return false; }
    done(true);
    q.ok.run(nowIso(), sub.endpoint);
    return true;
  } catch (err) {
    done(false, err);
    q.fail.run(sub.endpoint);
    console.error(`Push to ${sub.email} failed:`, err.message);
    return false;
  }
}

/** Всем устройствам сотрудника; make(lang) — текст на языке устройства */
async function sendTo(email, make) {
  // Сотрудника сделали гостем, а телефон остался подписан: гостю уведомления не приходят
  if (isGuest(await staffOf(email))) return 0;
  const subs = q.subsOf.all(email);
  await Promise.all(subs.map((s) => sendOne(s, make(s.lang || 'ru'))));
  return subs.length;
}

/** Одному сотруднику на все его устройства (вопрос «какой агент?» автору отчёта); make(lang) — текст */
export async function pushToStaff(email, make) {
  if (!email) return 0;
  return sendTo(email, make);
}

/** Владельцу и админу на все их устройства (охранник бота и т. п.); make(lang) — текст */
export async function pushToBosses(make) {
  if (!q.subs.all().length) return 0;
  const { bosses } = await subscribers();
  let n = 0;
  for (const email of bosses) n += await sendTo(email, make);
  return n;
}

/* ----------------------------------------------------------------- Кому */

const staffCache = new Map();   // почта → { staff, at }: роль читаем не чаще раза в минуту
let lookup = findStaff;
async function staffOf(email) {
  const hit = staffCache.get(email);
  if (hit && Date.now() - hit.at < 60000) return hit.staff;
  let staff = null;
  try { staff = await lookup(email); } catch { staff = hit?.staff || null; }
  staffCache.set(email, { staff, at: Date.now() });
  return staff;
}
const isBoss = (staff) => ['admin', 'owner'].includes(roleOf(staff)) || can(staff, 'access.admin');
const seesRequests = (staff) => isBoss(staff) || can(staff, 'requests.view');

/** Подписанные сотрудники по ролям: менеджеры (сразу) и админ с владельцем (через 15 минут) */
async function subscribers() {
  const emails = [...new Set(q.subs.all().map((s) => s.email))];
  const out = { managers: [], bosses: [] };
  for (const email of emails) {
    const staff = await staffOf(email);
    if (!staff) continue;
    if (roleOf(staff) === 'manager' && can(staff, 'requests.view')) out.managers.push(email);
    else if (isBoss(staff)) out.bosses.push(email);
  }
  return out;
}

/** Одна и та же почта (регистр не важен) */
const same = (a, b) => Boolean(a) && Boolean(b) && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

const wasSent = (key) => Boolean(q.sent.get(key));
const markSent = (key) => q.mark.run(key, nowIso());

/* ---------------------------------------------------------------- Обход */

let busy = false;
export async function scan(now = Date.now()) {
  if (busy) return;
  busy = true;
  try {
    if (!q.subs.all().length) {
      // Подписок нет — только сдвигаем «последнее сообщение» и отмечаем заявки, чтобы потом не прислать старое
      const max = String(q.maxMsg.get().id);
      if (db.getSetting('push_msg_id') !== max) db.setSetting('push_msg_id', max);
      for (const r of q.newRequests.all(new Date(now - LATE_WINDOW_MS).toISOString())) { markSent(`rq:${r.id}`); if (workingMinutes(Date.parse(r.created_at), now) >= BOSS_AFTER_MIN) markSent(`rqb:${r.id}`); }
      return;
    }
    const who = await subscribers();
    // 1) новые заявки
    for (const r of q.newRequests.all(new Date(now - LATE_WINDOW_MS).toISOString())) {
      if (!wasSent(`rq:${r.id}`)) {
        // ❓ Вопрос, пришедший ночью, — не будим: пуш утром, в 10:00 (🆘 🔥 💸 — сразу)
        const nightQuestion = (r.priority ? r.priority === 'question' : r.kind === 'question') && offHoursSince(Date.parse(r.created_at)) != null;
        if (nightQuestion && offHoursSince(now) != null) continue;
        // Старые (сервер был выключен) — не присылаем, только отмечаем
        if (!nightQuestion && now - Date.parse(r.created_at) > NEW_REQUEST_FRESH_MS) { markSent(`rq:${r.id}`); continue; }
        markSent(`rq:${r.id}`);
        for (const email of who.managers) await sendTo(email, (lang) => requestPayload(r, lang));
      }
      // Ждёт ли заявка дольше 15 минут — по рабочему времени: ночью и до 10:00 не напоминаем
      const age = workingMinutes(Date.parse(r.created_at), now);
      if (age >= BOSS_AFTER_MIN && !wasSent(`rqb:${r.id}`)) {
        markSent(`rqb:${r.id}`);
        for (const email of who.bosses) await sendTo(email, (lang) => requestPayload(r, lang, age));
      }
    }
    // 2) клиент написал после менеджера (или пока менеджер ведёт разговор) — этому менеджеру
    const saved = db.getSetting('push_msg_id');
    let last = saved != null && Number.isFinite(Number(saved)) ? Number(saved) : q.maxMsg.get().id;
    const first = last;
    const msgs = q.clientMsgs.all(last);
    for (const m of msgs) {
      last = m.id;
      // «Спасибо», «ок», 👍 — ответа не ждут, на телефон не шлём
      if (!m.media && noReplyNeeded(m.text)) continue;
      const to = new Set();
      const prev = q.before.get(m.chat_key, m.id);
      const afterManager = prev?.who === 'manager' && prev.by_email && now - Date.parse(prev.at) < MANAGER_FRESH_MS;
      const held = heldBy(m.chat_key);
      // Заявку клиента ведёт сотрудник — ему всегда (в группу сообщения взятых заявок не идут — leadRoute.js);
      // писавшему — если он и ведёт (или ведёт разговор сейчас)
      const lead = leaderOf(m.chat_key)?.email || null;
      if (!afterManager && !held?.email && !lead) continue;
      if (afterManager && (!lead || same(prev.by_email, lead))) to.add(prev.by_email);
      if (held?.email) to.add(held.email);
      if (lead && ![...to].some((e) => same(e, lead))) to.add(lead);
      const chat = q.chat.get(m.chat_key);
      for (const email of to) {
        const key = `cm:${m.chat_key}:${email}`;
        const at = q.sent.get(key)?.at;
        if (at && now - Date.parse(at) < REPLY_GAP_MS) continue;
        markSent(key);
        await sendTo(email, (lang) => replyPayload(chat, m, lang));
      }
    }
    if (last !== first || saved == null) db.setSetting('push_msg_id', String(last));
    // 3) взяли заявку и молчат — раз в 5 минут
    if (now - silentAt >= SILENT_SCAN_MS) {
      silentAt = now;
      await silentScan(now, who);
    }
    q.prune.run(new Date(now - 3 * 86400000).toISOString());
  } catch (err) {
    console.error('Push scan failed:', err.message);
  } finally {
    busy = false;
  }
}

let silentAt = 0;
/** Ведущему — через 1 рабочий час молчания, админу и владельцу — через 3; один раз на заявку */
async function silentScan(now, who) {
  const { silentRequests, settleCancelledLinks } = await import('./requestDeals.js');
  // Привязанную бронь отменили с причиной «клиент пропал / отказался» — заявка в «Отказ» сама (без вопросов)
  try { settleCancelledLinks(now); } catch (err) { console.error('Cancelled linked bookings failed:', err.message); }
  for (const { r, silent, leader } of silentRequests(now)) {
    if (now - Date.parse(silent.since) > SILENT_PUSH_MS) continue;
    if (leader && !wasSent(`sl:${r.id}`)) {
      markSent(`sl:${r.id}`);
      await sendTo(leader, (lang) => silentPayload(r, silent, lang, false));
    }
    if (silent.boss && !wasSent(`slb:${r.id}`)) {
      markSent(`slb:${r.id}`);
      for (const email of who.bosses) if (!same(email, leader)) await sendTo(email, (lang) => silentPayload(r, silent, lang, true));
    }
  }
}

let timer = null;
export function startPush() {
  if (timer) return;
  vapidKeys();
  timer = setInterval(() => { scan(); }, SCAN_MS);
  timer.unref?.();
}

/* ------------------------------------------------------------- Для портала */

/** GET /api/staff/push/key */
export async function pushKey(staff, req, res) {
  sendJson(res, 200, { key: vapidKeys().pub });
}

/** POST /api/staff/push/subscribe { subscription, lang } — и сразу пробное уведомление */
export async function pushSubscribe(staff, req, res) {
  const body = await readJson(req);
  const sub = body.subscription || {};
  const endpoint = String(sub.endpoint || '');
  if (!/^https:\/\/[^\s]+$/.test(endpoint) || endpoint.length > 1000 || !sub.keys?.p256dh || !sub.keys?.auth) throw new HttpError(400, 'bad_subscription');
  if (fromB64u(sub.keys.p256dh).length !== 65 || fromB64u(sub.keys.auth).length < 16) throw new HttpError(400, 'bad_subscription');
  const lang = TEXTS[body.lang] ? body.lang : 'ru';
  const fresh = !q.subsOf.all(staff.email).some((s) => s.endpoint === endpoint);
  q.upsert.run({ endpoint, email: staff.email, p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth), lang, ua: String(req.headers['user-agent'] || '').slice(0, 200), at: nowIso() });
  let ok = true;
  if (fresh || body.test) ok = await sendOne({ endpoint, email: staff.email, p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth) }, { title: T(lang, 'on'), body: T(lang, 'onBody'), tag: 'push-on', always: true, url: '/' });
  if (fresh) console.log(`Push: ${staff.email} turned notifications on (${ok ? 'test sent' : 'test failed'})`);
  sendJson(res, 200, { ok: true, test: ok });
}

/** Для «Доступов»: у кого из сотрудников включены уведомления — почта → { devices, lastOk, fails } */
export function pushDevices() {
  const out = new Map();
  for (const s of q.subs.all()) {
    const key = String(s.email).toLowerCase();
    const d = out.get(key) || { devices: 0, lastOk: null, fails: 0, apps: [] };
    d.devices += 1;
    if (s.last_ok && (!d.lastOk || s.last_ok > d.lastOk)) d.lastOk = s.last_ok;
    d.fails = Math.max(d.fails, s.fails || 0);
    const app = browserOf(s.ua);
    if (app && !d.apps.includes(app)) d.apps.push(app);
    out.set(key, d);
  }
  return out;
}

/**
 * Браузер устройства по его подписи (User-Agent) — чтобы админ видел, где включены уведомления:
 * у Samsung Internet свои настройки уведомлений, не как в Chrome
 */
export function browserOf(ua = '') {
  const s = String(ua || '');
  if (!s) return '';
  const os = /iphone|ipad|ipod/i.test(s) ? 'iPhone' : /android/i.test(s) ? 'Android'
    : /windows/i.test(s) ? 'Windows' : /mac os x|macintosh/i.test(s) ? 'Mac' : /linux/i.test(s) ? 'Linux' : '';
  const app = /SamsungBrowser\//.test(s) ? 'Samsung Internet'
    : /EdgA?\/|EdgiOS\//.test(s) ? 'Edge'
      : /OPR\/|Opera/.test(s) ? 'Opera'
        : /YaBrowser\//.test(s) ? 'Yandex'
          : /Firefox\/|FxiOS\//.test(s) ? 'Firefox'
            : /CriOS\/|Chrome\//.test(s) ? 'Chrome'
              : /Safari\//.test(s) ? 'Safari' : '';
  return [app, os].filter(Boolean).join(' · ');
}

/** POST /api/staff/push/unsubscribe { endpoint } */
export async function pushUnsubscribe(staff, req, res) {
  const body = await readJson(req);
  q.dropOwn.run(String(body.endpoint || ''), staff.email);
  sendJson(res, 200, { ok: true });
}

/**
 * GET /api/staff/attention — что ждёт этого сотрудника (для заголовка вкладки, значка приложения и 🔔):
 * requests — новые заявки (как число на вкладке «Заявки»), replies — клиенты, которые ответили ему
 * (после его сообщения или пока он ведёт разговор) и ещё ждут ответа. «Спасибо», «ок», 👍 и
 * отмеченные «Ответ не нужен» не считаются.
 */
export async function attention(staff, req, res) {
  sendJson(res, 200, attentionFor(staff));
}

export function attentionFor(staff, now = Date.now()) {
  const requests = seesRequests(staff) ? q.newCount.get().n : 0;
  const replies = [];
  for (const c of q.waiting.all(new Date(now - REPLY_WINDOW_MS).toISOString())) {
    const held = heldBy(c.chat_key);
    const last = q.lastStaffMsg.get(c.chat_key);
    const afterManager = last?.who === 'manager' && last.by_email && now - Date.parse(last.at) < MANAGER_FRESH_MS;
    if (!held && !afterManager) continue;
    // Как уведомления: тот, кто ведёт разговор; кто ведёт заявку; писавший — если заявку ведёт он (или её никто не ведёт)
    const lead = leaderOf(c.chat_key)?.email || null;
    const mine = same(held?.email, staff.email) || same(lead, staff.email) || (afterManager && !lead && same(last.by_email, staff.email));
    if (mine && needsReply(c)) {
      replies.push({ key: c.chat_key, name: c.name || c.phone || '', channel: c.channel, at: c.last_client_at, text: String(c.last_text || '').slice(0, 120) });
    }
  }
  // Клиент взятой заявки ждёт ответа ведущего, хотя бот ему уже что-то ответил («передал менеджеру»)
  for (const w of waitingFor(staff.email, now)) {
    if (replies.some((r) => r.key === w.chat_key)) continue;
    const c = q.chat.get(w.chat_key);
    const m = q.lastClient.get(w.chat_key);
    if (!c || !m) continue;
    const media = { photo: 'photo', image: 'photo', voice: 'voice', audio: 'voice' }[m.media] || (m.media ? 'file' : null);
    replies.push({ key: c.chat_key, name: c.name || c.phone || '', channel: c.channel, at: m.at, text: String(m.text || (media ? T('ru', media) : '')).slice(0, 120) });
  }
  // Охранник остановил бота — решают владелец и админ
  const guard = isBoss(staff) ? guardPending().map((g) => ({ key: g.key, name: g.name, channel: g.channel, at: g.at, reason: g.reason, detail: g.detail, text: String(g.sample || '').slice(0, 120) })) : [];
  return { requests, replies, guard, total: requests + replies.length + guard.length };
}

/** POST /api/staff/attention/no-reply { key } — «Ответ не нужен»: клиент больше не ждёт (до нового сообщения) */
export async function attentionNoReply(staff, req, res) {
  const key = String((await readJson(req)).key || '');
  // Отметить можно свой разговор (тот, что в моём списке); владелец и админ — любой
  if (!isBoss(staff) && !attentionFor(staff).replies.some((r) => r.key === key)) throw new HttpError(403, 'not_yours');
  // Ответ не нужен — и ожидание ведущего снято (страховка «30 минут» по нему не сработает)
  const done = [markNoReply(key, staff), dropWaiting(key)].some(Boolean);
  if (done) console.log(`Chat ${key}: no reply needed (${staff.email})`);
  sendJson(res, 200, { ok: true, done, ...attentionFor(staff) });
}

/**
 * Заявку передали (портал, «🤝 Передать»): новому сотруднику — «Вам передали заявку №…»
 * (что за заявка, кто передал и комментарий); прежнему — кто её теперь ведёт. Себе не шлём.
 */
export async function pushHandover(request, { to, from, by, byName, comment }) {
  const tasks = [];
  if (to && !same(to, by)) {
    tasks.push(sendTo(to, (lang) => {
      const p = requestPayload(request, lang);
      const note = [byName, comment].filter(Boolean).join(': ');
      return { ...p, title: T(lang, request.kind === 'question' ? 'handoverQ' : 'handover', { id: request.id }), body: [p.body, note].filter(Boolean).join(' · ').slice(0, 160), tag: `rqh${request.id}` };
    }));
  }
  if (from && !same(from, by) && !same(from, to)) {
    tasks.push(sendTo(from, (lang) => ({ ...requestPayload(request, lang), title: T(lang, 'handedAway', { id: request.id, name: request.taken_by_name || '' }), tag: `rqh${request.id}` })));
  }
  await Promise.all(tasks);
}

/**
 * Бот спросил клиента по тихой заявке (requestFollowup.js): «да, жду ответа» (kind 'yes') или клиент
 * снова написал после архива ('reopen') — ведущему на все его устройства
 */
export async function pushFollowup(email, request, kind) {
  if (!email) return 0;
  const key = kind === 'reopen' ? 'fuReopen' : 'fuYes';
  return sendTo(email, (lang) => ({ ...requestPayload(request, lang), title: T(lang, key, { id: request.id }), body: T(lang, `${key}Body`), tag: `rqf${request.id}` }));
}

/** «⛔ Вариант заняли» (requestSnatched.js): машину заявки забронировали — ведущему один push */
export async function pushSnatched(email, request, mark) {
  if (!email) return 0;
  const dm = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : '');
  const model = String(mark.model || request.model || '').replace(/\s*\(.*$/, '').trim();
  return sendTo(email, (lang) => ({ ...requestPayload(request, lang), title: T(lang, 'snatched', { id: request.id }),
    body: T(lang, 'snatchedBody', { model, from: dm(mark.from), to: dm(mark.to) }), tag: `rqs${request.id}` }));
}

/** Для сводки «⚠ Новые ошибки отдела» (problemPush.js): почты с подписками, сотрудник по почте, отправка */
export const pushEmails = () => [...new Set(q.subs.all().map((s) => s.email))];
export const pushStaff = (email) => staffOf(email);
export const pushToEmail = (email, make) => sendTo(email, make);

/** Для тестов: кто есть кто (вместо доступов из базы и таблицы) */
export const _test = { setStaffLookup(fn) { lookup = fn; staffCache.clear(); } };
