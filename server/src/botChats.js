/**
 * ============================================================================
 * Переписка клиентов с ботами и менеджерами (вкладка «Боты», чат в заявке)
 * ============================================================================
 * Каждое сообщение клиента в WhatsApp (номер компании) и Telegram-боте, каждый
 * ответ бота и каждое сообщение менеджера из портала пишем сюда — чтобы владелец
 * и админ видели все диалоги, а менеджер отвечал клиенту прямо из портала.
 *   bot_chats    — диалог: канал, адрес (jid / chat id), имя, телефон, кто ведёт
 *   bot_messages — сообщения: кто (client / bot / manager / system), текст, время
 * «Взять разговор» — бот в этом чате молчит (до 12 часов или пока не вернут боту):
 * сообщения клиента видны в портале (и, если есть открытая заявка, в группе).
 * Сообщение менеджера уходит с номера компании (или из Telegram-бота) с подписью
 * «👤 Антон, менеджер JET Mobility» — клиент видит, что пишет человек.
 * ============================================================================
 */

import * as db from './db.js';
import { t, normalizeLanguage } from './i18n.js';

const HOLD_MS = 12 * 3600000;
const DAY_MS = 86400000;
const BKK_MS = 7 * 3600000;
/** Рабочие минуты (10:00–19:00 по Бангкоку) между from и to — как в «Обзоре» */
function workingMinutes(from, to) {
  let total = 0;
  for (let day = Math.floor((Math.max(from, to - 14 * DAY_MS) + BKK_MS) / DAY_MS) * DAY_MS - BKK_MS; day < to; day += DAY_MS) {
    const start = Math.max(from, day + 10 * 3600000);
    const end = Math.min(to, day + 19 * 3600000);
    if (end > start) total += end - start;
  }
  return Math.floor(total / 60000);
}
const digits = (s) => String(s || '').replace(/\D/g, '');

db.raw.exec(`
  CREATE TABLE IF NOT EXISTS bot_chats (
    chat_key      TEXT PRIMARY KEY,
    channel       TEXT NOT NULL,
    address       TEXT NOT NULL,
    name          TEXT,
    phone         TEXT,
    created_at    TEXT NOT NULL,
    last_at       TEXT NOT NULL,
    last_who      TEXT,
    last_text     TEXT,
    last_client_at TEXT,
    last_human_at TEXT,
    handled_by    TEXT,
    handled_email TEXT,
    handled_until TEXT
  );
  CREATE INDEX IF NOT EXISTS bot_chats_addr ON bot_chats (address);
  CREATE TABLE IF NOT EXISTS bot_messages (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_key  TEXT NOT NULL,
    at        TEXT NOT NULL,
    who       TEXT NOT NULL,
    by_email  TEXT,
    by_name   TEXT,
    text      TEXT,
    media     TEXT,
    ext_id    TEXT
  );
  CREATE INDEX IF NOT EXISTS bot_messages_chat ON bot_messages (chat_key, id);
`);

const q = {
  chat: db.raw.prepare('SELECT * FROM bot_chats WHERE chat_key = ?'),
  byAddress: db.raw.prepare('SELECT * FROM bot_chats WHERE address = ? ORDER BY last_at DESC LIMIT 1'),
  upsert: db.raw.prepare(`INSERT INTO bot_chats (chat_key, channel, address, name, phone, created_at, last_at)
    VALUES (:key, :channel, :address, :name, :phone, :at, :at)
    ON CONFLICT(chat_key) DO UPDATE SET address = excluded.address,
      name = COALESCE(NULLIF(excluded.name, ''), bot_chats.name), phone = COALESCE(excluded.phone, bot_chats.phone)`),
  touch: db.raw.prepare(`UPDATE bot_chats SET last_at = :at, last_who = :who, last_text = :text,
    last_client_at = CASE WHEN :who = 'client' THEN :at ELSE last_client_at END,
    last_human_at = CASE WHEN :who = 'manager' THEN :at ELSE last_human_at END WHERE chat_key = :key`),
  add: db.raw.prepare('INSERT INTO bot_messages (chat_key, at, who, by_email, by_name, text, media, ext_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
  messages: db.raw.prepare('SELECT * FROM bot_messages WHERE chat_key = ? ORDER BY id DESC LIMIT ?'),
  list: db.raw.prepare('SELECT * FROM bot_chats ORDER BY last_at DESC LIMIT ?'),
  hold: db.raw.prepare('UPDATE bot_chats SET handled_by = ?, handled_email = ?, handled_until = ? WHERE chat_key = ?'),
  countSince: db.raw.prepare('SELECT who, COUNT(*) n, COUNT(DISTINCT chat_key) chats FROM bot_messages WHERE at >= ? GROUP BY who'),
  waiting: db.raw.prepare(`SELECT * FROM bot_chats WHERE last_who = 'client' AND last_client_at >= ? ORDER BY last_client_at`),
  transcript: db.raw.prepare('UPDATE bot_messages SET text = ? WHERE chat_key = ? AND ext_id = ?'),
  transcriptLast: db.raw.prepare(`UPDATE bot_chats SET last_text = ? WHERE chat_key = ? AND last_who = 'client'`)
};

const nowIso = () => new Date().toISOString();
const clean = (text, max = 4000) => String(text ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ').trim().slice(0, max);
/** HTML Telegram → обычный текст для журнала */
const plain = (html) => String(html || '').replace(/<br\s*\/?>/g, '\n').replace(/<[^>]+>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

/** Ключ диалога WhatsApp — как у бота: по телефону, иначе по адресу */
export const waKey = (phone, jid) => (digits(phone) ? `wa:${digits(phone)}` : `wa:${jid}`);

function record(key, who, text, { media = null, staff = null, extId = null } = {}) {
  const at = nowIso();
  const body = clean(text);
  q.add.run(key, at, who, staff?.email || null, staff ? String(staff.name || staff.email) : null, body, media, extId);
  q.touch.run({ key, at, who, text: (body || (media ? `[${media}]` : '')).slice(0, 200) });
}

/** Сообщение клиента (WhatsApp или Telegram) */
export function logClientIn({ channel, key, address, name = '', phone = null, text = '', media = null, extId = null }) {
  try {
    q.upsert.run({ key, channel, address: String(address), name: clean(name, 80), phone: phone ? clean(phone, 30) : null, at: nowIso() });
    record(key, 'client', text, { media, extId });
  } catch (err) {
    console.error('Chat log (in) failed:', err.message);
  }
}

/** Голосовое клиента распознано — текст в переписку (вместо пустого «🎤 голосовое») */
export function noteTranscript(key, extId, text) {
  try {
    const body = clean(text);
    q.transcript.run(body, key, String(extId));
    q.transcriptLast.run(`🎤 ${body}`.slice(0, 200), key);
  } catch (err) {
    console.error('Chat log (voice) failed:', err.message);
  }
}

/** Ответ клиенту: бот (по умолчанию), менеджер из портала или служебное сообщение */
export function logOut({ key = null, address = null, channel = null, text, who = 'bot', staff = null, media = null }) {
  try {
    let chatKey = key;
    if (!chatKey && address) chatKey = q.byAddress.get(String(address))?.chat_key || null;
    if (!chatKey && address && channel) {
      chatKey = channel === 'telegram' ? `tg:${address}` : waKey(String(address).endsWith('@s.whatsapp.net') ? String(address).split('@')[0] : null, address);
    }
    if (!chatKey) return;
    // Первым написали мы (клиент ещё не писал) — диалог заводим здесь
    if (!q.chat.get(chatKey) && address && channel) q.upsert.run({ key: chatKey, channel, address: String(address), name: '', phone: null, at: nowIso() });
    record(chatKey, who, plain(text), { staff, media });
  } catch (err) {
    console.error('Chat log (out) failed:', err.message);
  }
}

/** Ведёт ли менеджер этот разговор сейчас (тогда бот молчит) */
export function heldBy(key) {
  const c = q.chat.get(key);
  if (!c?.handled_by || !c.handled_until || Date.parse(c.handled_until) < Date.now()) return null;
  return { name: c.handled_by, email: c.handled_email, until: c.handled_until };
}

/** Взять разговор: бот молчит 12 часов (каждое сообщение менеджера продлевает) */
export function holdChat(key, staff) {
  q.hold.run(String(staff.name || staff.email), staff.email, new Date(Date.now() + HOLD_MS).toISOString(), key);
}
export function releaseChat(key) {
  q.hold.run(null, null, null, key);
}

export const chatByKey = (key) => q.chat.get(String(key || '')) || null;
export const chatByAddress = (address) => q.byAddress.get(String(address || '')) || null;

/** Диалог заявки: по адресу клиента (jid / chat id) или по телефону */
export function chatForRequest(r) {
  if (!r) return null;
  if (r.client_chat_id) {
    const byAddr = chatByAddress(r.client_chat_id);
    if (byAddr) return byAddr;
  }
  const phone = digits(r.client_phone);
  return phone ? chatByKey(`wa:${phone}`) : null;
}

export const chatView = (c, { contacts = true } = {}) => (c ? {
  key: c.chat_key, channel: c.channel, name: c.name || '', phone: contacts ? c.phone || (c.chat_key.startsWith('wa:') && /^wa:\d+$/.test(c.chat_key) ? `+${c.chat_key.slice(3)}` : '') : '',
  lastAt: c.last_at, lastWho: c.last_who, lastText: c.last_text || '', lastClientAt: c.last_client_at, lastHumanAt: c.last_human_at,
  heldBy: heldBy(c.chat_key)
} : null);

export function messagesOf(key, limit = 300) {
  return q.messages.all(String(key), Math.min(1000, limit)).reverse().map((m) => ({
    id: m.id, at: m.at, who: m.who, by: m.by_name || null, text: m.text || '', media: m.media || null
  }));
}

export const listChats = (limit = 200) => q.list.all(Math.min(1000, limit));

/** Подпись менеджера на языке клиента: «👤 Антон, менеджер JET Mobility:» */
export const managerSign = (lang, name) => (name
  ? t(normalizeLanguage(lang), 'manager_sign', { name })
  : t(normalizeLanguage(lang), 'manager_sign', { name: '\u0000' }).replace(/\u0000[,，]?\s*/, ''));

/** Сегодня: сообщений клиентов, ответов бота и менеджеров, диалогов */
export function todayCounts(now = Date.now()) {
  const dayStart = new Date(Date.parse(`${new Date(now + 7 * 3600000).toISOString().slice(0, 10)}T00:00:00+07:00`)).toISOString();
  const out = { client: 0, bot: 0, manager: 0, chats: 0 };
  for (const r of q.countSince.all(dayStart)) {
    out[r.who] = r.n;
    if (r.who === 'client') out.chats = r.chats;
  }
  return out;
}

/**
 * Клиент ждёт ответа человека: последнее сообщение — его, разговор ведёт менеджер
 * или у клиента открытая заявка (бот только переслал сообщение в группу).
 * minutes — рабочих минут (10:00–19:00 по Бангкоку) с его сообщения.
 */
export { workingMinutes };

export function waitingClients(openRequestFor, now = Date.now()) {
  const since = new Date(now - 7 * 86400000).toISOString();
  const out = [];
  for (const c of q.waiting.all(since)) {
    const held = heldBy(c.chat_key);
    const request = openRequestFor(c);
    if (!held && !request) continue;
    const minutes = workingMinutes(Date.parse(c.last_client_at), now);
    out.push({ chat: c, held, request, minutes });
  }
  return out;
}
