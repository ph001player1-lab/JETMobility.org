/**
 * ============================================================================
 * Сообщения клиента во взятой заявке — тому, кто ведёт, а не всей группе
 * ============================================================================
 * Решение владельца (вариант А):
 *   • «ведёт» — сотрудник держит разговор в портале («Взять разговор» или ответил клиенту)
 *     или ведёт заявку клиента (она взята). Никто не ведёт — сообщения в группу, как раньше;
 *   • ведущему — лично: в Telegram от бота (текст клиента, фото и файлы — пометкой,
 *     ссылка «Открыть переписку»), на телефон (push.js) и в 🔔 портала;
 *   • в рабочие группы — ничего, фото и файлы тоже не пересылаем (они видны в портале);
 *   • страховка: клиент ждёт ответа человека 30 минут рабочего времени (10:00–19:00
 *     по Бангкоку; ночью время не идёт) — одна строка в группу:
 *     «⏰ Клиент #62 ждёт ответа 30 мин (ведёт Имя)». Следующая — после ответа и нового ожидания.
 *     Перед этой строкой ИИ (Sonnet, бот ① Консультант) читает конец переписки: клиент попрощался
 *     до следующего раза («спасибо, как определимся — напишу») — в группу не пишем, в переписке
 *     «🤖 ИИ: ответ не нужен» с причиной. ИИ выключен, нет ключа или ИИ сомневается — пишем, как раньше;
 *   • «спасибо», «ок», 👍 и такие прощания (thanksText.js) ответа не ждут сразу — без ИИ.
 *
 * «Ждёт ответа человека» отмечают места, где бот передаёт сообщение менеджеру (markWaiting):
 * бот молчит (разговор держит сотрудник), бот сказал «передал менеджеру», клиент попросил
 * менеджера, прислал фото или файл. Ответ сотрудника в переписке, «Ответ не нужен» в 🔔,
 * закрытая или отданная заявка — ожидание снято.
 *
 * Новая заявка, которую ещё никто не взял (решение владельца 14.12): в группу — только её карточка.
 * Дальнейшие сообщения клиента, ответы бота, фото и файлы в группу не идут — они в портале
 * («Переписка», 🔔, «клиент написал» на карточке). Страховка: заявку никто не взял за 30 минут
 * рабочего времени — одна строка в группу «⏰ Заявку #89 ещё никто не взял (30 мин), клиент
 * дописал 2». Ночью рабочее время не идёт: по ночной заявке строка придёт в 10:30.
 *
 * Telegram-сообщение ведущему — по его Telegram ID из «Доступов» или по привязке
 * «🔗 Привязать мой Telegram» («Настройки» → «Отчёты»); бот пишет только тому, кто
 * хотя бы раз нажал у него «Start».
 * ============================================================================
 */

import * as db from './db.js';
import { config } from './config.js';
import { nowIso, workingMinutes, escapeHtml } from './util.js';
import { heldBy, leaderOf, chatByKey, chatForRequest, messagesOf, markNoReply, NO_REPLY_AI } from './botChats.js';
import { activeStaff } from './access.js';
import { directOf, setDirect, DIRECT_CHANNELS } from './requestDirect.js';
import { noReplyNeeded } from './thanksText.js';
import { handAt } from './handReply.js';
import { senderOf } from './staffSender.js';
import { sendMessage, telegramEnabled } from './telegram/api.js';
import { g } from './groupTexts.js';

export const WAIT_ALERT_MIN = 30;          // страховка: столько минут рабочего времени без ответа — строка в группу
const SCAN_MS = 15 * 1000;
const FRESH_MS = 2 * 3600000;              // сообщения старше (сервер был выключен) ведущему не шлём
const WAIT_MAX_MS = 3 * 86400000;          // ожидание старше трёх дней — забываем

const q = {
  maxMsg: db.raw.prepare('SELECT COALESCE(MAX(id), 0) id FROM bot_messages'),
  clientMsgs: db.raw.prepare(`SELECT id, chat_key, at, text, media FROM bot_messages WHERE who = 'client' AND id > ? ORDER BY id LIMIT 300`),
  waits: db.raw.prepare('SELECT * FROM lead_waits'),
  wait: db.raw.prepare('SELECT * FROM lead_waits WHERE chat_key = ?'),
  // Уже ждёт — оставляем первое время; но если сотрудник после него ответил (или «Ответ не нужен»),
  // это новое ожидание: иначе обход удалил бы старое, а новое сообщение клиента осталось бы без страховки
  addWait: db.raw.prepare(`INSERT INTO lead_waits (chat_key, request_id, since, alerted_at) VALUES (?, ?, ?, NULL)
    ON CONFLICT(chat_key) DO UPDATE SET since = excluded.since, request_id = excluded.request_id, alerted_at = NULL
    WHERE EXISTS (SELECT 1 FROM bot_messages m WHERE m.chat_key = lead_waits.chat_key AND m.who = 'manager' AND m.at >= lead_waits.since)
      OR EXISTS (SELECT 1 FROM bot_chats c WHERE c.chat_key = lead_waits.chat_key AND c.no_reply_at >= lead_waits.since)`),
  alerted: db.raw.prepare('UPDATE lead_waits SET alerted_at = ? WHERE chat_key = ?'),
  dropWait: db.raw.prepare('DELETE FROM lead_waits WHERE chat_key = ?'),
  staffSince: db.raw.prepare(`SELECT 1 FROM bot_messages WHERE chat_key = ? AND who = 'manager' AND at >= ? LIMIT 1`),
  noReply: db.raw.prepare('SELECT no_reply_at FROM bot_chats WHERE chat_key = ?'),
  request: db.raw.prepare('SELECT * FROM requests WHERE id = ?'),
  // Каждое решение ИИ-проверки — для Продажника в «Совете» (почему решила так); храним 60 дней
  check: db.raw.prepare('INSERT INTO reply_checks (chat_key, request_id, at, needs_reply, moved, reason) VALUES (?, ?, ?, ?, ?, ?)'),
  oldChecks: db.raw.prepare('DELETE FROM reply_checks WHERE at < ?'),
  note: db.raw.prepare('INSERT INTO request_notes (request_id, at, by_email, by_name, kind, text) VALUES (?, ?, ?, ?, ?, ?)'),
  clientSince: db.raw.prepare(`SELECT COUNT(*) n FROM bot_messages WHERE chat_key = ? AND who = 'client' AND at > ?`)
};

/** Когда заявку закрыли этапом («Отказ», «Завершена»), хотя её никто не брал; открыта — null. Закрытая никого не ждёт */
let closedStmt = null;
export function closedAt(id) {
  closedStmt ||= db.raw.prepare("SELECT stage_at FROM request_stages WHERE request_id = ? AND stage IN ('lost', 'done')");
  const row = closedStmt.get(Number(id) || 0);
  return row ? row.stage_at || '' : null;
}

/**
 * Новая клиентская заявка, которую ещё никто не взял: её карточка уже в группе, дальнейшие
 * сообщения клиента туда не шлём (они в портале). Заявки сотрудников (👷) — как раньше:
 * это разговор с командой.
 */
export const untakenNew = (r) => Boolean(r) && r.status === 'new' && !r.archived_at && !r.merged_into && r.sender !== 'staff' && r.channel !== 'test';

/* ------------------------------------------------------------------ Кто ведёт */

const same = (a, b) => Boolean(a) && Boolean(b) && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

/** Telegram для личных сообщений: привязка ссылкой («Отчёты») или Telegram ID из «Доступов» */
function telegramOf(email) {
  if (!email) return '';
  let linked = {};
  try { linked = JSON.parse(db.getSetting('reports_tg') || '{}') || {}; } catch { linked = {}; }
  const hit = Object.keys(linked).find((e) => same(e, email));
  if (hit) return String(linked[hit]);
  return String(activeStaff().find((s) => same(s.email, email))?.telegramId || '');
}

/**
 * Кто ведёт разговор с клиентом: держит его в портале или ведёт его заявку (взята).
 * { email, name, telegramId, requestId, held } или null — никто (тогда сообщения в группу).
 * Ведущий без почты в портале (взял в группе, а в «Доступах» его не нашли) — тоже null:
 * лично ему не дотянуться, пусть видит группа.
 */
export function chatLead(key) {
  const held = heldBy(key);
  const lead = leaderOf(key);
  const email = held?.email || lead?.email || null;
  if (!email) return null;
  return {
    email,
    name: held?.email ? held.name : lead.name,
    telegramId: telegramOf(email),
    requestId: lead?.requestId || null,
    held: Boolean(held?.email)
  };
}

/** Ведущий заявки (по её переписке): { ...chatLead, chatKey } или null — никто или переписки нет */
export function requestLead(request) {
  const c = chatForRequest(request);
  const lead = c ? chatLead(c.chat_key) : null;
  return lead ? { ...lead, chatKey: c.chat_key } : null;
}

/* ------------------------------------------------------------- Ждёт ответа */

/** Клиент ждёт ответа человека (с этого момента — страховка 30 минут). Уже ждёт — не сдвигаем */
export function markWaiting(key, requestId = null, at = nowIso()) {
  if (!key) return;
  // Старое ожидание закрыл ответ с рабочего телефона: новое сообщение ждёт с себя, а не с того времени
  const old = q.wait.get(String(key));
  if (old && handAt(key) >= old.since) q.dropWait.run(String(key));
  q.addWait.run(String(key), requestId ? Number(requestId) : null, at);
}

/** «Ответ не нужен» в 🔔: клиент больше не ждёт. true — ожидание было */
export const dropWaiting = (key) => q.dropWait.run(String(key || '')).changes > 0;

/**
 * Сообщение клиента ждёт человека (бот молчит или передал менеджеру): разговор ведёт
 * сотрудник — с этого момента страховка 30 минут. «Спасибо», «ок», 👍 — ответа не ждут.
 * true — разговор ведёт сотрудник (значит, в группу это сообщение не шлём).
 */
export function clientWaits(key, { text = '', media = null } = {}, requestId = null) {
  const lead = chatLead(key);
  if (!lead) return false;
  if (media || !noReplyNeeded(text)) markWaiting(key, requestId || lead.requestId);
  return true;
}

/** Ожидание ещё в силе: сотрудник не ответил, «Ответ не нужен» не нажимали, ведущий есть */
function stillWaiting(w, now) {
  if (now - Date.parse(w.since) > WAIT_MAX_MS) return false;
  if (q.staffSince.get(w.chat_key, w.since) || handAt(w.chat_key) >= w.since) return false;
  const noReply = q.noReply.get(w.chat_key)?.no_reply_at;
  if (noReply && noReply >= w.since) return false;
  // Сотрудник пишет на рабочий телефон («Fuel 25% left») — это не клиент, который ждёт ответа
  if (!w.request_id) {
    const c = chatByKey(w.chat_key);
    if (c && senderOf({ channel: c.channel, phone: c.phone, chatId: c.address })?.kind === 'staff') return false;
  }
  return Boolean(chatLead(w.chat_key));
}

/** Все, кто сейчас ждёт ответа человека во взятых разговорах — для табло в офисе (monitor.js) */
export const clientsWaiting = (now = Date.now()) => q.waits.all().filter((w) => stillWaiting(w, now))
  .map((w) => ({ ...w, leadRequestId: chatLead(w.chat_key)?.requestId || null }));

/** Клиенты, которые ждут ответа этого сотрудника (для 🔔 и заголовка вкладки) */
export function waitingFor(email, now = Date.now()) {
  const out = [];
  for (const w of q.waits.all()) {
    if (!stillWaiting(w, now)) continue;
    if (same(chatLead(w.chat_key)?.email, email)) out.push(w);
  }
  return out;
}

/* ----------------------------------------------------- Ведущему — в Telegram */

const CH = { whatsapp: 'WhatsApp', telegram: 'Telegram' };
const MEDIA = { photo: 'photo', image: 'photo', video: 'video', voice: 'voice', audio: 'voice', document: 'document', file: 'document', sticker: 'sticker', location: 'location', contact: 'contact' };

function dmText(lead, c, msgs) {
  const media = (m) => (m.media ? g(MEDIA[m.media] ? `wa.media.${MEDIA[m.media]}` : 'wa.media.other') : '');
  const lines = msgs.map((m) => {
    const text = String(m.text || '').trim();
    return `• ${[media(m), text ? `«${escapeHtml(text.slice(0, 700))}»` : ''].filter(Boolean).join(' ') || '…'}`;
  });
  const who = escapeHtml(c?.name || c?.phone || g('lead.client'));
  const url = `${config.staff.url}/?open=${encodeURIComponent(`chat:${c.chat_key}`)}`;
  return [
    g('lead.dmTitle', { id: lead.requestId ? `#${lead.requestId} ` : '', who, channel: CH[c?.channel] || '' }),
    ...lines,
    '',
    `<a href="${escapeHtml(url)}">${g('lead.open')}</a>`
  ].join('\n');
}

/** Сообщения клиентов (новые с прошлого обхода) — ведущему лично в Telegram, по одному сообщению на клиента */
async function dmNew(now) {
  const saved = db.getSetting('lead_msg_id');
  let last = saved != null && Number.isFinite(Number(saved)) ? Number(saved) : q.maxMsg.get().id;
  const first = last;
  const byChat = new Map();
  for (const m of q.clientMsgs.all(last)) {
    last = m.id;
    if (now - Date.parse(m.at) > FRESH_MS) continue;
    // «Спасибо», «ок», 👍 — ответа не ждут
    if (!m.media && noReplyNeeded(m.text)) continue;
    if (!byChat.has(m.chat_key)) byChat.set(m.chat_key, []);
    byChat.get(m.chat_key).push(m);
  }
  if (last !== first || saved == null) db.setSetting('lead_msg_id', String(last));
  if (!telegramEnabled) return;
  for (const [key, msgs] of byChat) {
    const lead = chatLead(key);
    if (!lead?.telegramId) continue;
    try {
      await sendMessage(lead.telegramId, dmText(lead, chatByKey(key), msgs), { disable_web_page_preview: true });
    } catch (err) {
      // Бот может написать только тому, кто хотя бы раз нажал у него «Start»
      console.error(`Lead message for ${key} not sent to ${lead.name}:`, err.message);
    }
  }
}

/* ------------------------------------------------------------ Страховка */

let announceFn = null;
async function announceLine(request, line) {
  if (!announceFn) announceFn = (await import('./requestMerge.js')).announce;
  return announceFn(request, line, { withCard: false });
}

let replyCheckFn = null;
/** ИИ: { needs_reply, ru, en, th } или null — ИИ недоступен (выключен, нет ключа, лимит, ошибка): тогда пишем в группу */
async function aiVerdict(key) {
  try {
    if (!replyCheckFn) replyCheckFn = (await import('./ai/replyCheck.js')).checkReply;
    const { result } = await replyCheckFn(messagesOf(key, 30));
    return result && typeof result.needs_reply === 'boolean' ? result : null;
  } catch (err) {
    console.error(`Reply check for ${key} skipped:`, err.code || err.message);
    return null;
  }
}

const MOVED_NOTE = {
  whatsapp: { ru: 'Разговор продолжили в WhatsApp', en: 'The talk moved to WhatsApp', th: 'ย้ายการคุยไปที่ WhatsApp' },
  telegram: { ru: 'Разговор продолжили в Telegram', en: 'The talk moved to Telegram', th: 'ย้ายการคุยไปที่ Telegram' },
  phone: { ru: 'Разговор продолжили по телефону', en: 'The talk moved to a phone call', th: 'ย้ายไปคุยทางโทรศัพท์' }
};

/**
 * ИИ-проверка заметила, что разговор ушёл из чата бота: «Ответ не нужен» с причиной, на заявке — отметка 📱
 * (от имени ведущего — он же её и снимет, если ошиблись) и запись в истории заявки «отметил ИИ»
 */
function movedOut(request, lead, channel, key) {
  markNoReply(key, { name: NO_REPLY_AI }, JSON.stringify(MOVED_NOTE[channel]));
  if (!lead?.email || directOf(request.id)) return;
  setDirect(request.id, { channel, contact: '' }, { email: lead.email, name: lead.name });
  q.note.run(request.id, nowIso(), null, NO_REPLY_AI, 'direct_ai', channel);
}

/** Запомнить решение ИИ-проверки (null — ИИ недоступен, тоже пишем: видно, что напомнили без проверки) */
function logCheck(key, requestId, verdict) {
  try {
    const moved = verdict && DIRECT_CHANNELS.includes(verdict.moved) ? verdict.moved : null;
    const reason = verdict ? String(verdict.ru || verdict.en || '').trim().slice(0, 160) : null;
    q.check.run(key, requestId, nowIso(), verdict ? (verdict.needs_reply ? 1 : 0) : null, moved, reason);
    q.oldChecks.run(new Date(Date.now() - 60 * 86400e3).toISOString());
  } catch (err) {
    console.error('Reply check log failed:', err.message);
  }
}

/** Ждёт 30 минут рабочего времени — одна строка в группу; ожидание закончилось — убираем */
async function checkWaits(now) {
  for (const w of q.waits.all()) {
    if (!stillWaiting(w, now)) { q.dropWait.run(w.chat_key); continue; }
    if (w.alerted_at) continue;
    const min = workingMinutes(Date.parse(w.since), now);
    if (min < WAIT_ALERT_MIN) continue;
    const lead = chatLead(w.chat_key);
    const request = (w.request_id && q.request.get(w.request_id)) || (lead?.requestId && q.request.get(lead.requestId)) || null;
    q.alerted.run(nowIso(), w.chat_key);
    // Менеджер говорит с клиентом со своего номера (📱) — портал его ответов не видит, не тревожим
    if (!request || directOf(request.id)) continue;
    // Перед строкой в группу — ИИ: клиент попрощался до следующего раза? Тогда ответ не нужен
    const verdict = await aiVerdict(w.chat_key);
    logCheck(w.chat_key, request.id, verdict);
    // Разговор ушёл из чата бота (менеджер написал клиенту в WhatsApp, позвонит…) — отметка 📱 и тишина
    if (verdict && DIRECT_CHANNELS.includes(verdict.moved)) {
      movedOut(request, lead, verdict.moved, w.chat_key);
      q.dropWait.run(w.chat_key);
      console.log(`Request #${request.id}: AI says the talk moved to ${verdict.moved} — marked 📱, the group is not told`);
      continue;
    }
    if (verdict && !verdict.needs_reply) {
      // Причина на языках портала: { ru, en, th }
      const reason = Object.fromEntries(['ru', 'en', 'th'].map((l) => [l, String(verdict[l] || '').trim().slice(0, 120)]).filter(([, v]) => v));
      markNoReply(w.chat_key, { name: NO_REPLY_AI }, Object.keys(reason).length ? JSON.stringify(reason) : null);
      q.dropWait.run(w.chat_key);
      console.log(`Request #${request.id}: AI says the client needs no reply — the group is not told`);
      continue;
    }
    const c = chatByKey(w.chat_key);
    const who = String(c?.name || request.client_name || '').replace(/[<>&]/g, '').trim();
    const line = g('lead.waitGroup', { id: request.id, who, min, name: lead.name || '—' }).replace(/\s{2,}/g, ' ');
    try {
      await announceLine(request, line);
      console.log(`Request #${request.id}: the client waits ${min} working min for ${lead.name} — told the group`);
    } catch (err) {
      console.error(`Request #${request.id}: waiting note to the group failed:`, err.message);
    }
  }
}

const UNTAKEN_KEY = 'untaken_alerted';

/** Заявки, о которых группе уже напомнили «никто не взял»; null — ещё ни разу не считали (первый обход) */
function untakenDone() {
  try {
    const v = JSON.parse(db.getSetting(UNTAKEN_KEY) || 'null');
    return Array.isArray(v) ? new Set(v.map(Number)) : null;
  } catch {
    return null;
  }
}

/**
 * Новую заявку никто не взял за 30 минут рабочего времени — одна строка в группу (ответом на её
 * карточку). После обновления портала (первый обход) уже опоздавшие заявки только запоминаем:
 * пачки старых напоминаний не будет.
 */
async function checkUntaken(now) {
  const saved = untakenDone();
  const done = saved || new Set();
  const keep = new Set();
  for (const r of db.listActiveRequests().filter((x) => untakenNew(x) && closedAt(x.id) === null)) {
    if (done.has(r.id)) { keep.add(r.id); continue; }
    const at = Date.parse(r.created_at);
    if (!Number.isFinite(at) || now - at > WAIT_MAX_MS) continue;
    const min = workingMinutes(at, now);
    if (min < WAIT_ALERT_MIN) continue;
    keep.add(r.id);
    if (!saved) continue;
    // Менеджер ведёт клиента со своего номера (📱) или держит переписку — заявкой уже занимаются
    if (directOf(r.id) || requestLead(r)) continue;
    const c = chatForRequest(r);
    const n = c ? q.clientSince.get(c.chat_key, r.created_at).n : 0;
    const who = String(c?.name || r.client_name || '').replace(/[<>&]/g, '').trim();
    const line = g(n ? 'lead.untakenMore' : 'lead.untaken', { id: r.id, who, min, n }).replace(/\s{2,}/g, ' ');
    try {
      await announceLine(r, line);
      console.log(`Request #${r.id}: nobody took it for ${min} working min — told the group`);
    } catch (err) {
      console.error(`Request #${r.id}: «not taken» note to the group failed:`, err.message);
    }
  }
  db.setSetting(UNTAKEN_KEY, JSON.stringify([...keep]));
}

/* ---------------------------------------------------------------- Обход */

let busy = false;
export async function leadScan(now = Date.now()) {
  if (busy) return;
  busy = true;
  try {
    await dmNew(now);
    await checkWaits(now);
    await checkUntaken(now);
  } catch (err) {
    console.error('Lead route scan failed:', err.message);
  } finally {
    busy = false;
  }
}

let timer = null;
export function startLeadRoute() {
  if (timer) return;
  timer = setInterval(() => { leadScan(); }, SCAN_MS);
  timer.unref?.();
}
