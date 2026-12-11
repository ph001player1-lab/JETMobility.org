/**
 * ============================================================================
 * Вкладка «Боты» и чат с клиентом из портала
 * ============================================================================
 * Владелец и админ: сводка по ботам (клиентский бот WhatsApp и Telegram,
 * наблюдатель рабочей группы, финансовый бот), «Внимание» (заявки, которые
 * никто не взял; клиенты, которые ждут ответа человека), все диалоги
 * с клиентами и настройки (стиль общения для ИИ-менеджера).
 * Менеджер (кому открыты заявки): переписка по заявке — читать и писать
 * клиенту прямо из портала (с номера компании, с подписью «👤 Антон, менеджер»).
 * ============================================================================
 */

import fs from 'node:fs';
import { digits } from './util.js';
import { phoneKey, samePhone } from './phoneMatch.js';
import * as db from './db.js';
import { HttpError, sendJson, readJson } from './http.js';
import { can } from './roles.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { config } from './config.js';
import { sendMessage, sendPhoto, tg } from './telegram/api.js';
import { escapeHtml } from './format.js';
import { wabotStatus, wabotSettings, wabotSend, wabotSendImage, wabotDelete } from './wabot.js';
import { observerStatus } from './journal/observer.js';
import { finMessages } from './finbot.js';
import {
  chatByKey, chatForRequest, chatView, messagesOf, listChats, holdChat, releaseChat, heldBy,
  managerSign, firstName, leaderOf, todayCounts, waitingClients, workingMinutes, logOut, messageMedia,
  messageForDelete, canDeleteMessage, markDeleted, DELETE_MS, clientWrote
} from './botChats.js';
import { chatImageFile } from './chatMedia.js';
import { CLIENT_STYLE_DEFAULT } from './botStyle.js';
import { directOf } from './requestDirect.js';
import { isLeader, takeByReply } from './requestWork.js';
import { botAiSettings, saveBotAiSettings, botAiToday, botAiBlock, botBudget } from './botAi.js';
import { sttHealth } from './stt.js';
import { reminderSettings, saveReminderSettings, upcomingReminders, recentReminders, remindersTick } from './botReminders.js';
import { aiSettings, AI_MODELS } from './itSettings.js';
import { STAFF_LANGS, translationsFor, replyLangOf, translateForClient, rememberTranslation } from './chatTranslate.js';
import { AiError } from './ai/claude.js';
import { guardSettings, saveGuardSettings, guardLimits, guardList, guardView, guardState, decide, GUARD_REASONS } from './botGuard.js';

const STYLE_KEY = 'bots.client.style';
const NOT_TAKEN_MIN = 15;
const WAITING_MIN = 20;

const needBoss = (staff) => { if (!isOwnerOrAdmin(staff)) throw new HttpError(403, 'owner_only'); };

/** Открытая заявка клиента этого диалога (новая или взятая за 3 дня) */
function openRequestFor(c) {
  const since = new Date(Date.now() - 3 * 86400000).toISOString();
  const phone = c.phone || (/^wa:\d+$/.test(c.chat_key) ? `+${c.chat_key.slice(3)}` : null);
  return db.raw.prepare(`SELECT * FROM requests WHERE archived_at IS NULL AND channel != 'test'
      AND (client_chat_id = ? OR (? IS NOT NULL AND client_phone = ?))
      AND ((status = 'new' AND created_at >= ?) OR (status = 'taken' AND taken_at >= ?))
    ORDER BY id DESC LIMIT 1`).get(String(c.address), phone, phone, since, since) || null;
}

/** Новая заявка клиента, которую никто не взял: открыли переписку из неё — она, иначе — последняя новая */
function untakenRequestFor(c, request) {
  if (request?.status === 'new') return request;
  const phone = c.phone || (/^wa:\d+$/.test(c.chat_key) ? `+${c.chat_key.slice(3)}` : null);
  return db.raw.prepare(`SELECT * FROM requests WHERE status = 'new' AND archived_at IS NULL AND merged_into IS NULL AND channel != 'test'
      AND (client_chat_id = ? OR (? IS NOT NULL AND client_phone = ?))
    ORDER BY id DESC LIMIT 1`).get(String(c.address), phone, phone) || null;
}

/**
 * Заявки клиента (для шапки чата): последние 10. Для шапки ещё главное по заявке —
 * адрес доставки, как передать (доставка / самовывоз, время) и комментарий клиента;
 * open — заявка в работе (не закрыта, не в архиве, не присоединена к другой)
 */
const REQ_HEAD = `id, created_at, status, kind, model, vehicle_type, date_from, date_to, taken_by_name,
      client_stay, handover, handover_time, comment, merged_into, archived_at, client_phone`;
const reqQ = {
  byChat: db.raw.prepare(`SELECT ${REQ_HEAD} FROM requests WHERE channel != 'test' AND client_chat_id = ? ORDER BY id DESC LIMIT 10`),
  withPhone: db.raw.prepare(`SELECT ${REQ_HEAD} FROM requests WHERE channel != 'test' AND client_phone IS NOT NULL AND client_phone != '' ORDER BY id DESC LIMIT 3000`)
};

/** Заявки клиента этого чата: по адресу чата и по телефону (местный «081…» и «+66 81…» — один номер) */
function requestsOf(c) {
  const phone = c.phone || (/^wa:\d+$/.test(c.chat_key) ? `+${c.chat_key.slice(3)}` : null);
  const byId = new Map(reqQ.byChat.all(String(c.address)).map((r) => [r.id, r]));
  const tail = phoneKey(phone, true)?.tail;
  if (tail) {
    for (const r of reqQ.withPhone.all()) {
      if (!byId.has(r.id) && digits(r.client_phone).endsWith(tail) && samePhone(phone, r.client_phone, { aIntl: true })) byId.set(r.id, r);
    }
  }
  return [...byId.values()].sort((a, b) => b.id - a.id).slice(0, 10).map(headOf);
}

/**
 * Контакт клиента без переписки (заявка «только телефон»): телефон и почта — кому открыты контакты клиентов,
 * wa — номер для WhatsApp со своего телефона (местный 0XX… — с кодом 66), direct — отметка «Веду с личного номера»
 */
function contactOf(r, staff) {
  const open = can(staff, 'clients.view');
  const phone = String(r.client_phone || '').trim();
  const d = digits(phone);
  const email = /(?:^|\n)email: (\S+@\S+)/.exec(r.comment || '')?.[1] || '';
  return {
    phoneOnly: r.channel === 'site',
    hidden: !open && Boolean(phone || email),
    phone: open ? phone : '',
    wa: open && d.length >= 8 ? (/^0\d{8,9}$/.test(d) ? `66${d.slice(1)}` : d) : '',
    email: open ? email : '',
    status: r.status, mine: isLeader(r, staff), direct: directOf(r.id)
  };
}

/** Заявка для шапки чата (строка из requests) */
const headOf = (r) => ({
  id: r.id, at: r.created_at, status: r.status, kind: r.kind || null, what: r.model || r.vehicle_type || '', from: r.date_from, to: r.date_to, takenBy: r.taken_by_name || null,
  open: ['new', 'taken'].includes(r.status) && !r.merged_into && !r.archived_at,
  merged: Boolean(r.merged_into),
  stay: r.client_stay || null, handover: r.handover || null, handoverTime: r.handover_time || null, comment: r.comment || null
});

/** «Внимание»: заявки, которые никто не взял; клиенты, которые ждут ответа человека */
export function attentionList(now = Date.now()) {
  const out = [];
  for (const r of db.listActiveRequests()) {
    if (r.status !== 'new') continue;
    const minutes = workingMinutes(Date.parse(r.created_at), now);
    if (minutes >= NOT_TAKEN_MIN) out.push({ kind: 'not_taken', level: minutes >= 60 ? 'error' : 'warning', minutes, requestId: r.id, client: r.client_name || '', at: r.created_at });
  }
  for (const w of waitingClients(openRequestFor, now)) {
    if (w.minutes < WAITING_MIN) continue;
    // Менеджер ведёт этого клиента со своего номера — ответ идёт там, не в чате бота
    if (w.request && directOf(w.request.id)) continue;
    out.push({
      kind: 'client_waiting', level: w.minutes >= 120 ? 'error' : 'warning', minutes: w.minutes, chatKey: w.chat.chat_key,
      client: w.chat.name || '', requestId: w.request?.id || null, heldBy: w.held?.name || w.request?.taken_by_name || null, at: w.chat.last_client_at
    });
  }
  return out.sort((a, b) => (a.level === b.level ? b.minutes - a.minutes : a.level === 'error' ? -1 : 1));
}

/** GET /api/staff/bots — сводка, «Внимание», последние диалоги */
export async function botsOverview(staff, req, res) {
  needBoss(staff);
  const wa = wabotStatus();
  sendJson(res, 200, {
    client: {
      wa: { configured: wa.configured, connected: wa.connected, status: wa.status, me: wa.me || null, group: wa.groupSubject || null },
      telegram: Boolean(config.telegram.token), mode: wabotSettings().mode, today: todayCounts(),
      ai: { on: botAiSettings().on, allowed: !botAiBlock(), reason: botAiBlock(), ...botAiToday() },
      voice: await sttHealth().then((h) => ({ on: Boolean(process.env.STT_URL), ready: Boolean(h?.ready), model: h?.model || null, error: h?.error || null, down: !h }))
    },
    observer: observerStatus(),
    finance: { group: observerStatus().financeGroupSubject || null, messages: finMessages(8) },
    attention: attentionList(),
    // 🛡 Охранник: кого остановил (ждут решения) и кого заблокировали
    guard: guardList(),
    styleSet: Boolean(db.getSetting(STYLE_KEY))
  });
}

/** GET /api/staff/bots/chats?filter=all|waiting|held|wa|tg&q= */
export async function botsChats(staff, req, res, url) {
  needBoss(staff);
  const filter = String(url.searchParams.get('filter') || 'all');
  const q = String(url.searchParams.get('q') || '').trim().toLowerCase().slice(0, 60);
  const waiting = new Set(waitingClients(openRequestFor).filter((w) => w.minutes >= 0).map((w) => w.chat.chat_key));
  const list = listChats(500)
    .filter((c) => (filter === 'waiting' ? waiting.has(c.chat_key) : filter === 'held' ? Boolean(heldBy(c.chat_key)) : filter === 'guard' ? Boolean(guardState(c.chat_key))
      : filter === 'wa' ? c.channel === 'whatsapp' : filter === 'tg' ? c.channel === 'telegram' : true))
    .filter((c) => !q || [c.name, c.phone, c.chat_key, c.last_text].some((x) => String(x || '').toLowerCase().includes(q)))
    .slice(0, 200)
    .map((c) => ({ ...chatView(c), waiting: waiting.has(c.chat_key), request: openRequestFor(c)?.id || null }));
  sendJson(res, 200, { chats: list });
}

/** Чат по ключу (владелец/админ) или по заявке (кому открыты заявки) */
function resolveChat(staff, { key, request }) {
  const boss = isOwnerOrAdmin(staff);
  if (request) {
    if (!boss && !can(staff, 'requests.view')) throw new HttpError(403, 'no_section_access');
    const r = db.getRequest(Number(request));
    if (!r) throw new HttpError(404, 'not_found');
    const c = chatForRequest(r);
    return { chat: c, request: r };
  }
  if (!boss) {
    // Менеджер — только диалоги, у которых есть заявка
    const c = chatByKey(key);
    if (!c || !can(staff, 'requests.view') || !requestsOf(c).length) throw new HttpError(403, 'owner_only');
    return { chat: c, request: null };
  }
  return { chat: chatByKey(key), request: null };
}

/** GET /api/staff/bots/chat?key= | ?request= — переписка */
export async function botsChat(staff, req, res, url) {
  const { chat, request } = resolveChat(staff, { key: url.searchParams.get('key'), request: url.searchParams.get('request') });
  if (!chat) {
    // Заявка с сайта или клиент ещё не писал боту — переписки нет. Клиент оставил только телефон:
    // показываем его (кому открыты контакты) — звонить или писать со своего телефона, с номера компании первыми не пишем
    return sendJson(res, 200, {
      chat: null, messages: [], requests: request ? [headOf(request)] : [], canWrite: false, client: request?.client_name || '',
      reason: request ? (request.channel === 'site' ? 'site' : 'no_chat') : 'not_found',
      contact: request ? contactOf(request, staff) : null
    });
  }
  const contacts = can(staff, 'clients.view');
  const messages = messagesOf(chat.chat_key, 300, viewerOf(staff));
  sendJson(res, 200, {
    chat: chatView(chat, { contacts }), messages, requests: requestsOf(chat), lead: leadView(chat, request, staff),
    // С номера компании в WhatsApp — только в переписку, где клиент сам писал (CLAUDE.md)
    canWrite: clientWrote(chat) && ((chat.channel === 'whatsapp' && wabotStatus().connected) || (chat.channel === 'telegram' && Boolean(config.telegram.token))),
    ...(clientWrote(chat) ? {} : { reason: 'not_written' }),
    tr: translationView(chat, messages, url.searchParams.get('tl'), staff),
    // 🛡 Охранник остановил бота или его заблокировали — решают владелец и админ
    guard: guardView(chat.chat_key), guardDecide: isOwnerOrAdmin(staff)
  });
}

/**
 * GET /api/staff/bots/guard — 🛡 Охранник: настройки, кого остановил, кого заблокировали.
 * POST { settings } — сохранить настройки (владелец и админ)
 */
export async function botsGuard(staff, req, res) {
  needBoss(staff);
  if (req.method === 'POST') {
    const body = await readJson(req);
    try {
      saveGuardSettings(body.settings || {});
    } catch (err) {
      if (err.code === 'bad_number') throw new HttpError(400, 'bad_number', `${err.field}: ${err.min}–${err.max}`);
      throw err;
    }
    console.log(`Bot guard settings saved by ${staff.email}`);
  }
  sendJson(res, 200, { settings: guardSettings(), limits: guardLimits(), reasons: GUARD_REASONS, ...guardList() });
}

/** POST /api/staff/bots/guard/decide { key, action: release | day | week | month | forever } — решение по диалогу */
export async function botsGuardDecide(staff, req, res) {
  needBoss(staff);
  const body = await readJson(req);
  const key = String(body.key || '');
  if (!chatByKey(key)) throw new HttpError(404, 'not_found');
  let view;
  try {
    view = decide(key, String(body.action || ''), staff);
  } catch (err) {
    if (err.code === 'bad_action') throw new HttpError(400, 'bad_action');
    throw err;
  }
  sendJson(res, 200, { ok: true, guard: view, ...guardList() });
}

/**
 * Кто ведёт заявку клиента (над строкой ввода: «Заявку #47 ведёт Джеки»): открыли из заявки —
 * эту заявку, иначе — последнюю взятую. canTake — «Взять себе» (владелец и админ, если ведёт не он).
 */
function leadView(chat, request, staff) {
  const lid = request ? (request.status === 'taken' ? request.id : null) : leaderOf(chat.chat_key)?.requestId;
  const r = lid ? db.getRequest(lid) : null;
  if (!r || r.status !== 'taken' || r.archived_at || r.merged_into) return null;
  const mine = isLeader(r, staff);
  return { id: r.id, name: r.taken_by_name || '', mine, canTake: !mine && isOwnerOrAdmin(staff) };
}

/** Перевод переписки на язык портала сотрудника (tl): переводы сообщений и нужен ли перевод ответа */
function translationView(chat, messages, tl, staff) {
  const lang = String(tl || '');
  if (!STAFF_LANGS.includes(lang)) return null;
  return { lang, ...translationsFor(messages, lang, staff), reply: replyLangOf(messages, db.getChatLanguage(chat.chat_key), lang) };
}

/** GET /api/staff/bots/photo?id= — фото из переписки (кому открыт этот чат) */
export async function botsPhoto(staff, req, res, url) {
  const m = messageMedia(url.searchParams.get('id'));
  if (!m?.media_ref) throw new HttpError(404, 'not_found');
  if (!isOwnerOrAdmin(staff)) {
    // Менеджер — только диалоги, у которых есть заявка (как сама переписка)
    const c = chatByKey(m.chat_key);
    if (!c || !can(staff, 'requests.view') || !requestsOf(c).length) throw new HttpError(403, 'owner_only');
  }
  const file = chatImageFile(m.media_ref);
  if (!file) throw new HttpError(404, 'not_found');
  res.writeHead(200, { 'Content-Type': file.mime, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
  fs.createReadStream(file.path).pipe(res);
}

/**
 * POST /api/staff/bots/chat/send { key | request, text, image, translate, tl } — сообщение клиенту
 * от менеджера. translate — перевод включён: текст сначала переводим на язык клиента (менеджер
 * пишет на любом языке), клиенту уходит перевод, в переписке под ним — написанное менеджером.
 * Перевод не получился — ничего не отправляем (ошибка translate_failed).
 */
export async function botsChatSend(staff, req, res) {
  const body = await readJson(req, 12 * 1024 * 1024);
  const { chat, request } = resolveChat(staff, body);
  if (!chat) throw new HttpError(404, 'no_chat');
  // Первым с номера компании не пишем: клиент сам ни разу не писал в этот чат (CLAUDE.md)
  if (!clientWrote(chat)) throw new HttpError(409, 'not_written');
  let text = String(body.text || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ').trim().slice(0, 3000);
  let original = '';
  if (body.translate && text && STAFF_LANGS.includes(body.tl)) {
    try {
      const out = await translateForClient(text, { messages: messagesOf(chat.chat_key, 40).filter((m) => !m.deleted), chatLang: db.getChatLanguage(chat.chat_key), staffLang: body.tl, staff });
      if (out.translated) {
        original = text;
        text = out.text;
      }
    } catch (err) {
      console.error(`Chat ${chat.chat_key}: reply translation failed:`, err.code || err.message);
      if (err instanceof AiError) throw new HttpError(502, 'translate_failed');
      throw err;
    }
  }
  const imageType = /^data:image\/(jpeg|png|webp);base64,/.exec(String(body.image || ''))?.[1] || null;
  const image = imageType ? String(body.image).split(',')[1] : null;
  if (!text && !image) throw new HttpError(400, 'empty');
  const lang = db.getChatLanguage(chat.chat_key) || 'en';
  // Клиенту — только имя (без почты и ника); нет имени в «Доступах» — просто «менеджер JET Mobility»
  const sign = managerSign(lang, firstName(staff.name));
  const meta = { who: 'manager', staff, logText: text };
  try {
    if (chat.channel === 'whatsapp') {
      if (image) await wabotSendImage(chat.address, image, [`*${sign}*`, text].filter(Boolean).join('\n'), meta);
      else await wabotSend(chat.address, `*${sign}*\n${text}`, null, meta);
    } else {
      const html = `<b>${escapeHtml(sign)}</b>${text ? `\n${escapeHtml(text)}` : ''}`;
      const sent = image ? await sendPhoto(chat.address, Buffer.from(image, 'base64'), html, `image/${imageType}`) : await sendMessage(chat.address, html);
      // Telegram: журнал пишем здесь (бот-адаптер пишет только свои ответы); id — чтобы можно было удалить
      logOut({ key: chat.chat_key, text, who: 'manager', staff, media: image ? 'photo' : null, image: image ? Buffer.from(image, 'base64') : null, extId: sent?.message_id ?? null });
    }
  } catch (err) {
    console.error(`Chat ${chat.chat_key}: manager message failed:`, err.code || err.message);
    throw new HttpError(502, 'send_failed');
  }
  // Отправлен перевод — в переписке под ним будет то, что менеджер написал на своём языке
  if (original) rememberTranslation(text, body.tl, original);
  // Ответил человек — разговор ведёт он (бот молчит 2 часа, каждое сообщение продлевает)
  holdChat(chat.chat_key, staff);
  console.log(`Chat ${chat.chat_key}: message from «${staff.name || staff.email}» (portal)`);
  // Ответил клиенту — значит взял: новая заявка, которую никто не взял, становится его (как «Беру»)
  let took = null;
  if (can(staff, 'requests.view') || isOwnerOrAdmin(staff)) {
    const r = untakenRequestFor(chat, request);
    if (r) {
      try {
        took = (await takeByReply(r.id, staff))?.id || null;
      } catch (err) {
        console.error(`Chat ${chat.chat_key}: taking request #${r.id} on reply failed:`, err.message);
      }
    }
  }
  const lead = took ? leadView(chat, db.getRequest(took), staff) : undefined;
  sendJson(res, 200, { ok: true, messages: messagesOf(chat.chat_key, 300, viewerOf(staff)), chat: chatView(chatByKey(chat.chat_key), { contacts: can(staff, 'clients.view') }), took, ...(took ? { lead, requests: requestsOf(chat) } : {}) });
}

/** Кто смотрит переписку — для «🗑 Удалить» у его сообщений (владелец и админ — у всех сообщений менеджеров) */
const viewerOf = (staff) => ({ email: staff.email || null, boss: isOwnerOrAdmin(staff) });

/**
 * POST /api/staff/bots/chat/delete { key | request, id } — удалить у клиента сообщение менеджера
 * (ошибся). Удалить можно своё (владелец, админ — любое) не старше 48 часов. У клиента сообщение
 * пропадает (WhatsApp — «удалить у всех», Telegram — deleteMessage); в переписке остаётся
 * с пометкой «удалено», кто и когда — для журнала и разбора. Не удалилось у клиента — пометки нет.
 */
export async function botsChatDelete(staff, req, res) {
  const body = await readJson(req);
  const { chat } = resolveChat(staff, body);
  if (!chat) throw new HttpError(404, 'no_chat');
  const m = messageForDelete(body.id);
  if (!m || m.chat_key !== chat.chat_key) throw new HttpError(404, 'not_found');
  if (m.deleted_at) throw new HttpError(409, 'already_deleted');
  if (!canDeleteMessage(m, viewerOf(staff))) {
    const late = m.who === 'manager' && m.ext_id && Date.now() - Date.parse(m.at) > DELETE_MS;
    throw new HttpError(late ? 409 : 403, late ? 'too_old' : 'not_yours');
  }
  try {
    if (chat.channel === 'whatsapp') await wabotDelete(m.ext_to || chat.address, m.ext_id);
    else {
      // Клиент сам уже удалил чат с ботом — у него сообщения и так нет
      await tg('deleteMessage', { chat_id: chat.address, message_id: Number(m.ext_id) })
        .catch((err) => { if (!/message to delete not found/i.test(err.message)) throw err; });
    }
  } catch (err) {
    console.error(`Chat ${chat.chat_key}: message ${m.id} not deleted for the client:`, err.code || err.message);
    throw new HttpError(502, 'delete_failed');
  }
  markDeleted(m.id, staff);
  console.log(`Chat ${chat.chat_key}: message ${m.id} (by ${m.by_name || m.by_email}) deleted for the client by «${staff.name || staff.email}»`);
  sendJson(res, 200, { ok: true, messages: messagesOf(chat.chat_key, 300, viewerOf(staff)) });
}

/** POST /api/staff/bots/chat/take | release { key | request } — взять разговор / вернуть боту */
export async function botsChatHold(staff, req, res, take) {
  const body = await readJson(req);
  const { chat } = resolveChat(staff, body);
  if (!chat) throw new HttpError(404, 'no_chat');
  if (take) holdChat(chat.chat_key, staff); else releaseChat(chat.chat_key);
  console.log(`Chat ${chat.chat_key}: ${take ? 'taken' : 'returned to the bot'} by «${staff.name || staff.email}»`);
  sendJson(res, 200, { ok: true, chat: chatView(chatByKey(chat.chat_key), { contacts: can(staff, 'clients.view') }) });
}

/** GET /api/staff/bots/settings — стиль общения клиентского бота (для ИИ-менеджера) */
export async function botsSettings(staff, req, res) {
  needBoss(staff);
  if (req.method === 'POST') {
    const body = await readJson(req, 256 * 1024);
    if ('style' in body) {
      const style = String(body.style ?? '').slice(0, 60000);
      db.setSetting(STYLE_KEY, style.trim() ? style : '');
      console.log(`Client bot style ${style.trim() ? 'saved' : 'reset to default'} by ${staff.email}`);
    }
    if (body.reminders && typeof body.reminders === 'object') {
      saveReminderSettings(body.reminders);
      console.log(`Client reminders saved by ${staff.email}: ${JSON.stringify(reminderSettings())}`);
    }
    if ('handoff' in body) {
      // «Когда передавать менеджеру» — пусто: стандартный список
      saveBotAiSettings({ handoff: String(body.handoff ?? '') });
      console.log(`Client bot hand-off rules ${botAiSettings().handoffCustom ? 'saved' : 'reset to default'} by ${staff.email}`);
    }
    if (body.ai && typeof body.ai === 'object') {
      // Только то, что прислали: из карточки Консультанта в «Персонале» приходит один «lead»
      const ai = body.ai;
      saveBotAiSettings({ ...('on' in ai ? { on: Boolean(ai.on) } : {}), ...('model' in ai ? { model: String(ai.model || '') } : {}),
        ...('lead' in ai ? { lead: Boolean(ai.lead) } : {}), ...('budgetUsd' in ai ? { budgetUsd: String(ai.budgetUsd ?? '') } : {}) });
      const now = botAiSettings();
      console.log(`Client bot AI settings saved by ${staff.email}: ${now.on ? 'on' : 'off'}, ${now.lead ? 'AI leads' : 'scripted menu'}, budget ${now.budgetUsd} $`);
    }
  }
  const saved = db.getSetting(STYLE_KEY) || '';
  sendJson(res, 200, {
    style: saved || CLIENT_STYLE_DEFAULT, custom: Boolean(saved), defaultLength: CLIENT_STYLE_DEFAULT.length,
    ai: { ...botAiSettings(), models: AI_MODELS.map((m) => ({ id: m.id, name: m.name })), defaultModel: aiSettings().model, allowed: !botAiBlock(), reason: botAiBlock(), spentUsd: botBudget().usd, commonLimitUsd: aiSettings().limitUsd },
    reminders: { ...reminderSettings(), upcoming: await upcomingReminders(), recent: recentReminders(20) }
  });
}

/** POST /api/staff/bots/reminders/run — «Отправить сейчас»: включённые напоминания, не дожидаясь вечера */
export async function botsRemindersRun(staff, req, res) {
  needBoss(staff);
  const sent = await remindersTick(Date.now(), { force: true });
  console.log(`Reminders sent now by ${staff.email}: ${sent}`);
  sendJson(res, 200, { ok: true, sent, reminders: { ...reminderSettings(), upcoming: await upcomingReminders(), recent: recentReminders(20) } });
}

/** Стиль общения для ИИ-менеджера: сохранённый в портале или стандартный (руководство Алексея) */
export const clientStyle = () => db.getSetting(STYLE_KEY) || CLIENT_STYLE_DEFAULT;

export { digits as _digits };
