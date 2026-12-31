/**
 * ============================================================================
 * Переписка клиентов с ботами и менеджерами (вкладка «Боты», чат в заявке)
 * ============================================================================
 * Каждое сообщение клиента в WhatsApp (номер компании) и Telegram-боте, каждый
 * ответ бота и каждое сообщение менеджера из портала пишем сюда — чтобы владелец
 * и админ видели все диалоги, а менеджер отвечал клиенту прямо из портала.
 *   bot_chats    — диалог: канал, адрес (jid / chat id), имя, телефон, кто ведёт
 *   bot_messages — сообщения: кто (client / bot / manager / system), текст, время
 * «Взять разговор» — бот в этом чате молчит (2 часа или пока не вернут боту):
 * сообщения клиента видны в портале (и, если есть открытая заявка, в группе).
 * Сообщение менеджера уходит с номера компании (или из Telegram-бота) с подписью
 * «👤 Антон, менеджер JET Mobility» — клиент видит, что пишет человек.
 * Ошибся — «🗑 Удалить» в портале (автор или владелец/админ, до 48 часов): сообщение
 * удаляется у клиента (WhatsApp — «удалить у всех», Telegram — deleteMessage), а в
 * переписке остаётся зачёркнутым с пометкой «удалено» (для журнала и разбора).
 * ============================================================================
 */

import { digits, nowIso } from './util.js';
import { samePhone } from './phoneMatch.js';
import { lineKey, isWorkKey, workLine } from './waLine.js';
import * as db from './db.js';
import { t, normalizeLanguage } from './i18n.js';
import { saveChatImage, saveChatFile } from './chatMedia.js';
import { noReplyNeeded } from './thanksText.js';
import { asksStop } from './stopText.js';
import { takerEmail } from './access.js';
import { watchReach } from './telegram/api.js';

const HOLD_MS = 2 * 3600000;
// Удалить у клиента можно своё сообщение не старше 48 часов (Telegram-бот дольше не может)
export const DELETE_MS = 48 * 3600000;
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

const q = {
  chat: db.raw.prepare('SELECT * FROM bot_chats WHERE chat_key = ?'),
  byAddress: db.raw.prepare('SELECT * FROM bot_chats WHERE address = ? ORDER BY last_at DESC LIMIT 1'),
  byTail: db.raw.prepare("SELECT * FROM bot_chats WHERE chat_key LIKE 'wa:%' AND substr(chat_key, -9) = ? ORDER BY last_at DESC LIMIT 5"),
  upsert: db.raw.prepare(`INSERT INTO bot_chats (chat_key, channel, address, name, phone, created_at, last_at)
    VALUES (:key, :channel, :address, :name, :phone, :at, :at)
    ON CONFLICT(chat_key) DO UPDATE SET address = excluded.address,
      name = COALESCE(NULLIF(excluded.name, ''), bot_chats.name), phone = COALESCE(excluded.phone, bot_chats.phone)`),
  touch: db.raw.prepare(`UPDATE bot_chats SET last_at = :at, last_who = :who, last_text = :text,
    last_client_at = CASE WHEN :who = 'client' THEN :at ELSE last_client_at END,
    last_human_at = CASE WHEN :who = 'manager' THEN :at ELSE last_human_at END WHERE chat_key = :key`),
  clientSaid: db.raw.prepare("SELECT id FROM bot_messages WHERE chat_key = ? AND ext_id = ? AND who = 'client'"),
  add: db.raw.prepare('INSERT INTO bot_messages (chat_key, at, who, by_email, by_name, text, media, ext_id, media_ref, ext_to, media_name, auto) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
  forDelete: db.raw.prepare('SELECT id, chat_key, at, who, by_email, by_name, ext_id, ext_to, deleted_at FROM bot_messages WHERE id = ?'),
  markDeleted: db.raw.prepare('UPDATE bot_messages SET deleted_at = ?, deleted_by = ? WHERE id = ? AND deleted_at IS NULL'),
  setRef: db.raw.prepare('UPDATE bot_messages SET media_ref = ? WHERE id = ?'),
  one: db.raw.prepare('SELECT id, chat_key, media, media_ref, media_name FROM bot_messages WHERE id = ?'),
  messages: db.raw.prepare('SELECT * FROM bot_messages WHERE chat_key = ? ORDER BY id DESC LIMIT ?'),
  list: db.raw.prepare('SELECT * FROM bot_chats ORDER BY last_at DESC LIMIT ?'),
  hold: db.raw.prepare('UPDATE bot_chats SET handled_by = ?, handled_email = ?, handled_until = ? WHERE chat_key = ?'),
  noAuto: db.raw.prepare('UPDATE bot_chats SET no_auto_at = ? WHERE chat_key = ? AND no_auto_at IS NULL'),
  lastAuto: db.raw.prepare("SELECT auto AS kind, at FROM bot_messages WHERE chat_key = ? AND auto IS NOT NULL ORDER BY id DESC LIMIT 1"),
  delivered: db.raw.prepare("UPDATE bot_messages SET delivered_at = ? WHERE ext_id = ? AND delivered_at IS NULL AND who IN ('bot', 'manager')"),
  sentLast: db.raw.prepare(`SELECT at, delivered_at FROM bot_messages WHERE chat_key = ? AND who IN ('bot', 'manager') AND ext_id IS NOT NULL
    AND deleted_at IS NULL AND at > ? ORDER BY id DESC LIMIT 30`),
  deliveredAfter: db.raw.prepare("SELECT 1 FROM bot_messages WHERE at > ? AND delivered_at IS NOT NULL AND chat_key != ? LIMIT 1"),
  block: db.raw.prepare("UPDATE bot_chats SET blocked_at = ? WHERE channel = 'telegram' AND address = ? AND blocked_at IS NULL"),
  unblock: db.raw.prepare("UPDATE bot_chats SET blocked_at = NULL WHERE channel = 'telegram' AND address = ? AND blocked_at IS NOT NULL"),
  countSince: db.raw.prepare('SELECT who, COUNT(*) n, COUNT(DISTINCT chat_key) chats FROM bot_messages WHERE at >= ? GROUP BY who'),
  waiting: db.raw.prepare(`SELECT * FROM bot_chats WHERE last_who = 'client' AND last_client_at >= ? ORDER BY last_client_at`),
  transcript: db.raw.prepare('UPDATE bot_messages SET text = ? WHERE chat_key = ? AND ext_id = ?'),
  botPhoto: db.raw.prepare("SELECT text FROM bot_messages WHERE chat_key = ? AND ext_id = ? AND who = 'bot' AND media = 'photo' ORDER BY id DESC LIMIT 1"),
  transcriptLast: db.raw.prepare(`UPDATE bot_chats SET last_text = ? WHERE chat_key = ? AND last_who = 'client'`),
  // Сообщения клиента после последнего ответа (бота или человека)
  unanswered: db.raw.prepare(`SELECT text, media FROM bot_messages WHERE chat_key = ? AND who = 'client' AND deleted_at IS NULL
    AND id > COALESCE((SELECT MAX(id) FROM bot_messages WHERE chat_key = ? AND who != 'client'), 0) ORDER BY id DESC LIMIT 10`),
  noReply: db.raw.prepare('UPDATE bot_chats SET no_reply_at = last_client_at, no_reply_by = ?, no_reply_note = ? WHERE chat_key = ? AND last_who = \'client\'')
};

const clean = (text, max = 6000) => String(text ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ').trim().slice(0, max);
/** HTML Telegram → обычный текст для журнала */
const plain = (html) => String(html || '').replace(/<br\s*\/?>/g, '\n').replace(/<[^>]+>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

/** Ключ диалога WhatsApp — как у бота: по телефону, иначе по адресу */
export const waKey = lineKey;

/** Записать сообщение; ответ — его номер (к нему потом можно приложить фото) */
function record(key, who, text, { media = null, staff = null, extId = null, extTo = null, image = null, file = null, auto = null } = {}) {
  const at = nowIso();
  const body = clean(text);
  // file — { buffer, ext, name }: файл, который менеджер отправил клиенту (открыть его можно из переписки)
  const ref = image ? saveChatImage(image) : file ? saveChatFile(file.buffer, file.ext) : null;
  const ext = extId != null && extId !== '' ? String(extId) : null;
  const id = Number(q.add.run(key, at, who, staff?.email || null, staff ? String(staff.name || staff.email) : null, body, media, ext, ref, ext && extTo ? String(extTo) : null,
    file?.name ? String(file.name).slice(0, 120) : null, auto).lastInsertRowid);
  q.touch.run({ key, at, who, text: (body || (media ? `[${media}]` : '')).slice(0, 200) });
  return id;
}

/**
 * Фото к уже записанному сообщению: load() скачивает его (из Telegram или WhatsApp-бота)
 * — в фоне, ответ клиенту не ждёт. Не скачалось — в переписке останется «📷 фото».
 */
export function attachImageLater(messageId, load, what = 'photo') {
  if (!messageId) return;
  Promise.resolve().then(load).then((buffer) => {
    const ref = buffer ? saveChatImage(buffer) : null;
    if (ref) q.setRef.run(ref, Number(messageId));
  }).catch((err) => console.error(`Chat ${what} not downloaded:`, err.code || err.message));
}

/** Сообщение с фото: чат и ссылка на файл (для портала) */
export const messageMedia = (id) => q.one.get(Number(id)) || null;

/**
 * Клиент заблокировал бота в Telegram (blocked) или снова ему доступен. Узнаём из события Telegram, из отказа
 * при отправке и когда клиент написал сам. Пока заблокирован — бот сам ему не пишет (blocked_at в проверках «можно ли написать»)
 */
export function setChatBlocked(address, blocked) {
  try {
    const n = blocked ? q.block.run(nowIso(), String(address)).changes : q.unblock.run(String(address)).changes;
    if (n) console.log(`Chat tg:${address}: ${blocked ? 'the client blocked the bot — no more automatic messages' : 'the client is reachable again'}`);
    return n > 0;
  } catch (err) {
    console.error('Chat log (blocked) failed:', err.message);
    return false;
  }
}
watchReach((address, ok) => setChatBlocked(address, !ok));

/** Клиент попросил не писать («стоп») — бот больше не начинает разговор сам, только отвечает */
function noteStop(key, text) {
  if (!asksStop(text) || !q.noAuto.run(nowIso(), String(key)).changes) return;
  console.log(`Chat ${key}: the client asked not to be messaged — no more automatic messages`);
}

/** Последнее сообщение, которое бот начал сам: { kind, at } или null */
export const lastAuto = (key) => q.lastAuto.get(String(key || '')) || null;

const ACKS_KEY = 'wa.delivered_since';
/** WhatsApp сообщил, что сообщения дошли до клиентов (id в мессенджере) */
export function markDelivered(ids) {
  if (!db.getSetting(ACKS_KEY)) db.setSetting(ACKS_KEY, nowIso());
  const at = nowIso();
  let n = 0;
  for (const id of (Array.isArray(ids) ? ids : []).slice(0, 500)) n += Number(q.delivered.run(at, String(id)).changes);
  return n;
}

/**
 * WhatsApp: наше последнее сообщение не дошло больше суток (телефон выключен или клиент заблокировал номер).
 * Считаем только с тех пор, как бот сообщает о доставке, и только если более поздние сообщения другим клиентам
 * дошли — иначе дело в связи, а не в клиенте. Дошло или клиент написал — отметки больше нет. → время сообщения или null
 */
function undeliveredSince(c, now) {
  const from = db.getSetting(ACKS_KEY);
  if (!from) return null;
  const day = new Date(now - DAY_MS).toISOString();
  for (const m of q.sentLast.all(c.chat_key, [from, c.last_client_at || ''].sort().at(-1))) {
    if (m.delivered_at) return null;
    if (m.at < day) return q.deliveredAfter.get(m.at, c.chat_key) ? m.at : null;
  }
  return null;
}

/** Почему бот сам не пишет этому клиенту: { why: 'stop' | 'blocked' | 'undelivered', at } или null */
export function quietOf(c, now = Date.now()) {
  if (!c) return null;
  if (c.no_auto_at) return { why: 'stop', at: c.no_auto_at };
  if (c.channel === 'telegram') return c.blocked_at ? { why: 'blocked', at: c.blocked_at } : null;
  const at = c.channel === 'whatsapp' ? undeliveredSince(c, now) : null;
  return at ? { why: 'undelivered', at } : null;
}

/** Сообщение клиента (WhatsApp или Telegram). То же сообщение после перезапуска (inbox.js) второй раз не пишем */
export function logClientIn({ channel, key, address, name = '', phone = null, text = '', media = null, extId = null }) {
  try {
    const known = extId ? q.clientSaid.get(key, String(extId)) : null;
    if (known) return known.id;
    q.upsert.run({ key, channel, address: String(address), name: clean(name, 80), phone: phone ? clean(phone, 30) : null, at: nowIso() });
    if (channel === 'telegram') setChatBlocked(address, false);
    noteStop(key, text);
    return record(key, 'client', text, { media, extId });
  } catch (err) {
    console.error('Chat log (in) failed:', err.message);
    return null;
  }
}

/** Подпись фото, которое бот прислал в этот чат (по id сообщения в мессенджере); не фото бота — null */
export function botPhotoCaption(key, extId) {
  if (!key || !extId) return null;
  try {
    const row = q.botPhoto.get(String(key), String(extId));
    return row ? String(row.text || '') : null;
  } catch (err) {
    console.error('Chat log (photo lookup) failed:', err.message);
    return null;
  }
}

/** Голосовое клиента распознано — текст в переписку (вместо пустого «🎤 голосовое») */
export function noteTranscript(key, extId, text) {
  try {
    const body = clean(text);
    q.transcript.run(body, key, String(extId));
    q.transcriptLast.run(`🎤 ${body}`.slice(0, 200), key);
    noteStop(key, body);
  } catch (err) {
    console.error('Chat log (voice) failed:', err.message);
  }
}

/**
 * Ответ клиенту: бот (по умолчанию), менеджер из портала или служебное сообщение.
 * image — фото (Buffer), если ушло фото: сохраним, в переписке будет миниатюра. Ответ — номер сообщения.
 * extId — id сообщения в мессенджере, extTo — куда ушло (WhatsApp jid): по ним сообщение можно удалить у клиента
 * auto — бот написал сам, не в ответ клиенту: вид сообщения (autoSend.js)
 */
export function logOut({ key = null, address = null, channel = null, text, who = 'bot', staff = null, media = null, image = null, file = null, extId = null, extTo = null, auto = null }) {
  try {
    let chatKey = key;
    if (!chatKey && address) chatKey = q.byAddress.get(String(address))?.chat_key || null;
    if (!chatKey && address && channel) {
      chatKey = channel === 'telegram' ? `tg:${address}` : waKey(String(address).endsWith('@s.whatsapp.net') ? String(address).split('@')[0] : null, address);
    }
    if (!chatKey) return null;
    // Первым написали мы (клиент ещё не писал) — диалог заводим здесь
    if (!q.chat.get(chatKey) && address && channel) q.upsert.run({ key: chatKey, channel, address: String(address), name: '', phone: null, at: nowIso() });
    return record(chatKey, who, plain(text), { staff, media, image, file, extId, extTo, auto });
  } catch (err) {
    console.error('Chat log (out) failed:', err.message);
    return null;
  }
}

/** Ведёт ли менеджер этот разговор сейчас (тогда бот молчит) */
export function heldBy(key) {
  const c = q.chat.get(key);
  if (!c?.handled_by || !c.handled_until || Date.parse(c.handled_until) < Date.now()) return null;
  return { name: c.handled_by, email: c.handled_email, until: c.handled_until };
}

/** Взять разговор: бот молчит 2 часа (каждое сообщение менеджера продлевает) */
export function holdChat(key, staff) {
  q.hold.run(String(staff.name || staff.email), staff.email, new Date(Date.now() + HOLD_MS).toISOString(), key);
}
export function releaseChat(key) {
  q.hold.run(null, null, null, key);
}

export const chatByKey = (key) => q.chat.get(String(key || '')) || null;

/**
 * Клиент сам писал в этот чат. С номера компании в WhatsApp пишем только таким — решение владельца
 * (CLAUDE.md): за сообщения незнакомым номерам WhatsApp может заблокировать номер компании.
 * В Telegram бот и так может писать только тем, кто сам нажал «Start».
 */
export const clientWrote = (chat) => Boolean(chat) && (chat.channel !== 'whatsapp' || Boolean(chat.last_client_at));

/**
 * Чат этого номера на любой из двух линий (номер компании, рабочий телефон): писал на обе — тот, где писал позже.
 * Рабочий телефон не на связи — номер компании: иначе сообщение не уйдёт. Ответ уходит с той же линии (waLine.js)
 */
function eitherLine(n) {
  const list = [chatByKey(`wa:${n}`), chatByKey(`wa:work:${n}`)].filter(Boolean);
  const down = (c) => Number(isWorkKey(c.chat_key) && !workLine.connected());
  return list.sort((a, b) => down(a) - down(b) || String(b.last_client_at || '').localeCompare(String(a.last_client_at || '')))[0] || null;
}

/** Чат WhatsApp по телефону клиента, где клиент сам писал на номер компании (местный 0XX… — с кодом 66) */
export function writtenWaChat(phone) {
  const d = digits(phone);
  if (d.length < 8) return null;
  for (const n of new Set([d, /^0\d{8,9}$/.test(d) ? `66${d.slice(1)}` : d])) {
    const chat = eitherLine(n);
    if (chat && clientWrote(chat)) return chat;
  }
  return null;
}
export const chatByAddress = (address) => q.byAddress.get(String(address || '')) || null;

/** Диалог заявки: по адресу клиента (jid / chat id) или по телефону */
export function chatForRequest(r) {
  if (!r) return null;
  if (r.client_chat_id) {
    const byAddr = chatByAddress(r.client_chat_id);
    if (byAddr) return byAddr;
  }
  const phone = digits(r.client_phone);
  if (!phone) return null;
  const exact = [phone, /^0\d{8,9}$/.test(phone) ? `66${phone.slice(1)}` : null].filter(Boolean)
    .map(eitherLine).find(Boolean);
  if (exact) return exact;
  // Местный номер с сайта («081…», «81 …») — чат WhatsApp с кодом страны: по последним 9 цифрам
  if (phone.length < 8) return null;
  return q.byTail.all(phone.slice(-9)).find((c) => samePhone(r.client_phone, c.chat_key.replace(/^wa:(?:work:)?/, ''), { bIntl: true })) || null;
}

/** Кто отметил «Ответ не нужен», если это ИИ перед страховкой 30 минут (leadRoute.js) */
export const NO_REPLY_AI = '@ai';

export const chatView = (c, { contacts = true } = {}) => (c ? {
  key: c.chat_key, channel: c.channel, ...(isWorkKey(c.chat_key) ? { line: 'work' } : {}), name: c.name || '', phone: contacts ? c.phone || (c.chat_key.startsWith('wa:') && /^wa:\d+$/.test(c.chat_key) ? `+${c.chat_key.slice(3)}` : '') : '',
  lastAt: c.last_at, lastWho: c.last_who, lastText: c.last_text || '', lastClientAt: c.last_client_at, lastHumanAt: c.last_human_at,
  heldBy: heldBy(c.chat_key),
  // Бот сам клиенту не пишет: почему и с какого времени
  quiet: quietOf(c),
  // «Ответ не нужен» к последнему сообщению клиента: кто отметил (ИИ — NO_REPLY_AI) и почему
  noReply: c.no_reply_at && c.last_client_at && c.no_reply_at >= c.last_client_at
    ? { at: c.no_reply_at, by: c.no_reply_by || '', ai: c.no_reply_by === NO_REPLY_AI, note: noReplyNote(c.no_reply_note) } : null
} : null);

/**
 * Можно ли этому сотруднику удалить сообщение у клиента: сообщение менеджера из портала (есть id
 * в мессенджере), ещё не удалено, не старше 48 часов; удаляет автор, владелец или админ (boss)
 */
export function canDeleteMessage(m, viewer, now = Date.now()) {
  if (!m || !viewer || m.who !== 'manager' || !m.ext_id || m.deleted_at) return false;
  if (now - Date.parse(m.at) > DELETE_MS) return false;
  return Boolean(viewer.boss) || (Boolean(viewer.email) && m.by_email === viewer.email);
}

/**
 * Переписка (старые первыми). viewer — { email, boss }: тогда у сообщений, которые он может
 * удалить у клиента, canDelete. Удалённые остаются в истории: deleted — { at, by }.
 */
export function messagesOf(key, limit = 300, viewer = null) {
  return q.messages.all(String(key), Math.min(1000, limit)).reverse().map((m) => ({
    id: m.id, at: m.at, who: m.who, by: m.by_name || null, text: m.text || '', media: m.media || null,
    // Фото сохранено — портал покажет миниатюру (GET /api/staff/bots/photo?id=)
    photo: String(m.media_ref || '').startsWith('file:'),
    // Файл, отправленный клиенту, — его имя; открыть: GET /api/staff/bots/file?id=
    ...(String(m.media_ref || '').startsWith('doc:') ? { file: { name: m.media_name || 'file' } } : {}),
    deleted: m.deleted_at ? { at: m.deleted_at, by: m.deleted_by || null } : null,
    ...(viewer ? { canDelete: canDeleteMessage(m, viewer) } : {})
  }));
}

/** Сообщение для удаления: чат, автор, id в мессенджере (или null) */
export const messageForDelete = (id) => q.forDelete.get(Number(id)) || null;

/** Пометить «удалено» (текст и фото остаются для журнала); false — уже было удалено */
export function markDeleted(id, staff) {
  return q.markDeleted.run(nowIso(), String(staff?.name || staff?.email || '').slice(0, 80) || null, Number(id)).changes > 0;
}

export const listChats = (limit = 200) => q.list.all(Math.min(1000, limit));

/** Имя сотрудника для клиента: первое слово, без почты и ника в скобках («Джеки (LuckyJack)» → «Джеки») */
export const firstName = (full) => {
  const s = String(full || '').trim();
  return s.includes('@') ? '' : s.split(/\s+/)[0].replace(/[(),]/g, '');
};

// Взятая заявка ведёт диалог, пока она живая: не «Отказ»/«Завершена», взята за последние 30 дней или аренда ещё не кончилась
const leaderQ = db.raw.prepare(`SELECT r.id, r.taken_by_id, r.taken_by_name FROM requests r LEFT JOIN request_stages s ON s.request_id = r.id
  WHERE r.status = 'taken' AND r.archived_at IS NULL AND r.merged_into IS NULL AND r.channel != 'test'
  AND COALESCE(s.stage, '') NOT IN ('lost', 'done') AND (r.taken_at >= ? OR COALESCE(r.date_to, '') >= ?)
  AND (r.client_chat_id = ? OR (? IS NOT NULL AND r.client_phone = ?)) ORDER BY r.id DESC LIMIT 1`);
// Новая заявка того же клиента, которую ещё никто не взял, — её сообщения видит вся группа
const newerUntakenQ = db.raw.prepare(`SELECT id FROM requests WHERE status = 'new' AND archived_at IS NULL AND merged_into IS NULL
  AND channel != 'test' AND id > ? AND (client_chat_id = ? OR (? IS NOT NULL AND client_phone = ?)) LIMIT 1`);
const LEAD_DAYS = 30;

/**
 * Кто ведёт заявку клиента этого диалога (последняя взятая): { requestId, email, name } или null.
 * Ему — уведомления об ответах клиента, даже если клиенту писал кто-то другой (админ) или заявку передали.
 */
export function leaderOf(key, now = Date.now()) {
  const c = q.chat.get(String(key || ''));
  if (!c) return null;
  const phone = c.phone || (/^wa:\d+$/.test(c.chat_key) ? `+${c.chat_key.slice(3)}` : null);
  const since = new Date(now - LEAD_DAYS * 86400000).toISOString();
  const yesterday = new Date(now + 7 * 3600000 - 86400000).toISOString().slice(0, 10);
  const address = String(c.address || '');
  const r = leaderQ.get(since, yesterday, address, phone, phone);
  if (!r || newerUntakenQ.get(r.id, address, phone, phone)) return null;
  return { requestId: r.id, email: takerEmail(r.taken_by_id, r.taken_by_name), name: r.taken_by_name || '' };
}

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
    if (!needsReply(c)) continue;
    const held = heldBy(c.chat_key);
    const request = openRequestFor(c);
    if (!held && !request) continue;
    const minutes = workingMinutes(Date.parse(c.last_client_at), now);
    out.push({ chat: c, held, request, minutes });
  }
  return out;
}

/**
 * Ждёт ли последнее сообщение клиента ответа: нет, если клиент только поблагодарил
 * («спасибо», «ок», 👍 — все его сообщения после нашего ответа такие, без фото) или сотрудник
 * отметил «Ответ не нужен» (до нового сообщения клиента). c — строка bot_chats.
 */
export function needsReply(c) {
  if (!c || c.last_who !== 'client') return false;
  if (c.no_reply_at && c.no_reply_at >= c.last_client_at) return false;
  const list = q.unanswered.all(c.chat_key, c.chat_key);
  return !(list.length && list.every((m) => !m.media && noReplyNeeded(m.text)));
}

/**
 * «Ответ не нужен»: сообщение клиента больше не ждёт (новое сообщение — снова ждёт). true — отмечено.
 * note — почему (ИИ пишет причину одной строкой)
 */
export function markNoReply(key, staff, note = null) {
  return q.noReply.run(staff.name || staff.email, note ? String(note).slice(0, 600) : null, String(key)).changes > 0;
}

/** Причина «Ответ не нужен» от ИИ: { ru, en, th } (старое — строкой, тогда она для всех языков) */
function noReplyNote(text) {
  if (!text) return null;
  try {
    const v = JSON.parse(text);
    if (v && typeof v === 'object') return v;
  } catch { /* строка */ }
  return { ru: String(text) };
}
