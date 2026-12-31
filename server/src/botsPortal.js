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
import { sendMessage, sendPhoto, sendMediaGroup, sendDocument, tg } from './telegram/api.js';
import { escapeHtml } from './format.js';
import { wabotStatus, wabotSettings, wabotSend, wabotSendFiles, wabotDelete, waLinked } from './wabot.js';
import { observerStatus } from './journal/observer.js';
import { finMessages } from './finbot.js';
import {
  chatByKey, chatForRequest, chatView, messagesOf, listChats, holdChat, releaseChat, heldBy,
  managerSign, firstName, leaderOf, todayCounts, waitingClients, workingMinutes, logOut, messageMedia,
  messageForDelete, canDeleteMessage, markDeleted, DELETE_MS, clientWrote
} from './botChats.js';
import { chatImageFile, chatFile, imageMime, docType, cleanFileName, MAX_FILE_BYTES } from './chatMedia.js';
import { clientDocs, clientDocPdf, DocError } from './documents.js';
import { CLIENT_STYLE_DEFAULT } from './botStyle.js';
import { directOf } from './requestDirect.js';
import { seesBoard, onBoardChat } from './monitor.js';
import { prepayOnlyView } from './crm.js';
import { isLeader, takeByReply } from './requestWork.js';
import { botAiSettings, saveBotAiSettings, botAiToday, botAiBlock, botBudget } from './botAi.js';
import { saveSalesTechnique, salesVersions, openSalesProposal, decideSalesProposal } from './botSales.js';
import { handoffStats, unknownQuestions, unknownChatKeys } from './botHandoff.js';
import { collectPeriod } from './dailyReports.js';
import { dealContext, dealOf } from './requestDeals.js';
import { sttHealth } from './stt.js';
import { reminderSettings, saveReminderSettings, upcomingReminders, recentReminders, remindersTick } from './botReminders.js';
import { aiSettings, AI_MODELS } from './itSettings.js';
import { STAFF_LANGS, translationsFor, replyLangOf, translateForClient, rememberTranslation } from './chatTranslate.js';
import { AiError } from './ai/claude.js';
import { draftsByRequest } from './siteDrafts.js';
import { adOfChat } from './marketing.js';
import { answerAfterRelease } from './guardAfter.js';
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
      client_stay, handover, handover_time, comment, merged_into, archived_at, client_phone, client_username`;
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
  const sites = draftsByRequest();
  return [...byId.values()].sort((a, b) => b.id - a.id).slice(0, 10).map((r) => headOf(r, sites));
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
const headOf = (r, sites = draftsByRequest()) => ({
  id: r.id, at: r.created_at, status: r.status, kind: r.kind || null, what: r.model || r.vehicle_type || '', from: r.date_from, to: r.date_to, takenBy: r.taken_by_name || null,
  open: ['new', 'taken'].includes(r.status) && !r.merged_into && !r.archived_at,
  merged: Boolean(r.merged_into),
  stay: r.client_stay || null, handover: r.handover || null, handoverTime: r.handover_time || null, comment: r.comment || null,
  // Бронь с сайта по коду: код и что клиент выбрал (siteDrafts.js)
  site: sites.get(Number(r.id)) || null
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

const consultantQ = {
  requests: db.raw.prepare(`SELECT * FROM requests WHERE created_at >= ? AND channel != 'test' AND merged_into IS NULL
    AND (sender IS NULL OR sender NOT IN ('staff', 'b2b'))`)
};
const BOOKED = new Set(['booked', 'confirmed', 'rent', 'done']);

/**
 * GET /api/staff/bots/consultant — цифры Консультанта за 7 и 30 дней: диалоги → заявки → брони,
 * передачи менеджеру (сразу, спросил «Передать?», согласился, отказался; по причинам),
 * сколько раз не знал ответа; последние такие вопросы (владелец и админ)
 */
/** Цифры Консультанта за days дней: диалоги, заявки, брони, передачи менеджеру (и для недельного разбора Продажника) */
export async function consultantPeriod(days, now = Date.now(), ctx = null) {
  const from = now - days * 86400000;
  const since = new Date(from).toISOString();
  const d = await collectPeriod({ from, to: now }, now);
  const deals = ctx || await dealContext();
  const requests = consultantQ.requests.all(since);
  const booked = requests.filter((r) => BOOKED.has(dealOf(r, deals).stage)).length;
  return { days, dialogs: d.marketing.dialogs, base: d.marketing.dialogsBase, withRequest: d.marketing.withRequest, leads: d.sales.leads, questions: d.sales.questions,
    booked, handoffs: handoffStats(since) };
}

export async function botsConsultant(staff, req, res) {
  needBoss(staff);
  const now = Date.now();
  const ctx = await dealContext();
  const periods = [];
  for (const days of [7, 30]) periods.push(await consultantPeriod(days, now, ctx));
  const unknown = unknownQuestions(new Date(now - 30 * 86400000).toISOString(), 20)
    .map((u) => ({ ...u, name: chatByKey(u.chatKey)?.name || null }));
  sendJson(res, 200, { periods, unknown });
}

/** GET /api/staff/bots/chats?filter=all|waiting|held|guard|unknown|wa|tg&q= */
export async function botsChats(staff, req, res, url) {
  needBoss(staff);
  const filter = String(url.searchParams.get('filter') || 'all');
  const q = String(url.searchParams.get('q') || '').trim().toLowerCase().slice(0, 60);
  const waiting = new Set(waitingClients(openRequestFor).filter((w) => w.minutes >= 0).map((w) => w.chat.chat_key));
  // ❓ Бот не знал ответа — переписки, где это было за 30 дней
  const unknown = filter === 'unknown' ? unknownChatKeys(new Date(Date.now() - 30 * 86400000).toISOString()) : null;
  const list = listChats(500)
    .filter((c) => (filter === 'waiting' ? waiting.has(c.chat_key) : filter === 'held' ? Boolean(heldBy(c.chat_key)) : filter === 'guard' ? Boolean(guardState(c.chat_key))
      : filter === 'unknown' ? unknown.has(c.chat_key)
      : filter === 'wa' ? c.channel === 'whatsapp' : filter === 'tg' ? c.channel === 'telegram' : true))
    .filter((c) => !q || [c.name, c.phone, c.chat_key, c.last_text].some((x) => String(x || '').toLowerCase().includes(q)))
    .slice(0, 200)
    .map((c) => ({ ...chatView(c), waiting: waiting.has(c.chat_key), request: openRequestFor(c)?.id || null, ad: Boolean(adOfChat(c.chat_key)) }));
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
    // Менеджер — только диалоги, у которых есть заявка, и клиенты с карточек вкладки «📺 ТВ»
    const c = chatByKey(key);
    if (!c || !can(staff, 'requests.view') || !(requestsOf(c).length || (seesBoard(staff) && onBoardChat(c.chat_key)))) throw new HttpError(403, 'owner_only');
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
    canWrite: clientWrote(chat) && ((chat.channel === 'whatsapp' && waLinked(chat.address)) || (chat.channel === 'telegram' && Boolean(config.telegram.token))),
    ...(clientWrote(chat) ? {} : { reason: 'not_written' }),
    tr: translationView(chat, messages, url.searchParams.get('tl'), staff),
    // 🛡 Охранник остановил бота или его заблокировали — решают владелец и админ
    guard: guardView(chat.chat_key), guardDecide: isOwnerOrAdmin(staff),
    // 📎: модели из заявок клиента (фото каталога), его договоры (кому открыты «Документы»), лимиты
    attach: attachInfo(chat, staff),
    // Клиент уже пропадал с брони — «⚠ Только по предоплате» (по телефону или нику)
    prepayOnly: prepayOnlyView(chatContact(chat)),
    // Клиент пришёл с рекламы «клик → WhatsApp»: какое объявление
    ad: adOfChat(chat.chat_key)
  });
}

/* ------------------------------------------------ 📎 Фото и файлы клиенту */

const MAX_PHOTOS = 10;
const MAX_FILES = 5;
const MAX_FILES_TOTAL = 24 * 1024 * 1024;
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

/** Телефон клиента этого чата: WhatsApp — номер чата, Telegram — если клиент его дал */
const chatPhone = (c) => c.phone || (/^wa:\d+$/.test(c.chat_key) ? `+${c.chat_key.slice(3)}` : null);

/** Телефон и @ник клиента этого чата (ник — из его заявок в Telegram): для метки «⚠ Только по предоплате» */
function chatContact(c) {
  const nicks = reqQ.byChat.all(String(c.address)).map((r) => r.client_username).filter(Boolean).map((u) => `@${String(u).replace(/^@/, '')}`);
  return [chatPhone(c), ...new Set(nicks)].filter(Boolean).join(' ');
}

function attachInfo(chat, staff) {
  const models = [...new Set(requestsOf(chat).map((r) => r.what).filter(Boolean))].slice(0, 5);
  return { models, docs: clientDocs(staff, chatPhone(chat)), maxPhotos: MAX_PHOTOS, maxFiles: MAX_FILES, maxFileMb: MAX_FILE_BYTES / 1024 / 1024 };
}

/** Фото каталога — только файлы сайта: внешние адреса портал не может переложить в JPEG */
const localPhoto = (src) => /^\/(img|uploads)\/[\w\-./]+$/.test(String(src || '')) && !String(src).includes('..');

/**
 * GET /api/staff/bots/chat/catalog?key | request & model= — «🏍 Фото модели из каталога»:
 * модели с фото и фото выбранной (те же, что на сайте). Права — как у самой переписки.
 */
export async function botsChatCatalog(staff, req, res, url) {
  const { chat } = resolveChat(staff, { key: url.searchParams.get('key'), request: url.searchParams.get('request') });
  if (!chat) throw new HttpError(404, 'no_chat');
  // Каталог сайта — динамический импорт: publicApi тянет за собой половину сервера
  const { getCatalog } = await import('./publicApi.js');
  const data = await getCatalog();
  const photosOf = (m) => (m.gallery || []).filter((g) => localPhoto(g.src)).map((g) => ({ src: g.src, thumb: localPhoto(g.thumb) ? g.thumb : g.src }));
  const models = (data.models || []).map((m) => ({ model: m.model, type: m.type, count: photosOf(m).length })).filter((m) => m.count);
  const want = String(url.searchParams.get('model') || '').trim().toLowerCase();
  const list = data.models || [];
  const found = !want ? null : list.find((m) => m.model.toLowerCase() === want)
    || list.find((m) => m.model.toLowerCase().includes(want) || want.includes(m.model.toLowerCase())) || null;
  sendJson(res, 200, { models, model: found?.model || null, photos: found ? photosOf(found) : [] });
}

/** Фото из запроса: data URL JPEG (портал сам уменьшает и переводит в JPEG) → [Buffer] */
function parseImages(body) {
  const list = [...(Array.isArray(body.images) ? body.images : []), ...(body.image ? [body.image] : [])];
  if (list.length > MAX_PHOTOS) throw new HttpError(400, 'too_many');
  return list.map((value) => {
    const m = /^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(value || ''));
    const buffer = m ? Buffer.from(m[1], 'base64') : null;
    if (!buffer || buffer.length > MAX_PHOTO_BYTES || imageMime(buffer) !== 'image/jpeg') throw new HttpError(400, 'bad_image');
    return buffer;
  });
}

/** Файлы из запроса ({ name, data: data URL }) и договоры клиента (id) → [{ buffer, name, mime, ext }] */
async function parseFiles(body, chat, staff) {
  const raw = Array.isArray(body.files) ? body.files : [];
  const docs = Array.isArray(body.docs) ? body.docs : [];
  if (raw.length + docs.length > MAX_FILES) throw new HttpError(400, 'too_many');
  const out = [];
  for (const f of raw) {
    const m = /^data:[\w.+/-]*;base64,([A-Za-z0-9+/=]+)$/.exec(String(f?.data || ''));
    const buffer = m ? Buffer.from(m[1], 'base64') : null;
    if (!buffer?.length) throw new HttpError(400, 'bad_file');
    if (buffer.length > MAX_FILE_BYTES) throw new HttpError(400, 'too_big');
    const name = cleanFileName(f.name);
    const type = docType(name, buffer);
    if (!type) throw new HttpError(400, 'bad_file');
    out.push({ buffer, name, ...type });
  }
  for (const id of docs) {
    try {
      const pdf = await clientDocPdf(staff, id, chatPhone(chat));
      out.push({ buffer: pdf.buffer, name: pdf.name, ext: 'pdf', mime: 'application/pdf' });
    } catch (err) {
      if (err instanceof DocError) throw new HttpError(err.code === 'not_client' ? 403 : err.code === 'pdf_unavailable' ? 503 : 400, err.code === 'not_client' ? 'doc_not_client' : err.code);
      throw err;
    }
  }
  if (out.reduce((sum, f) => sum + f.buffer.length, 0) > MAX_FILES_TOTAL) throw new HttpError(400, 'too_big');
  return out;
}

/**
 * Telegram: одно фото — фото, 2 и больше — альбомом (подпись у первого), файлы — документами.
 * Каждое ушедшее — в переписку портала. Первое не ушло — ошибка; не ушло потом — считаем.
 */
async function sendTelegramFiles(chat, { images, files, html, text }, staff) {
  let sent = 0;
  let failed = 0;
  const log = (extra, logText, extId) => logOut({ key: chat.chat_key, text: logText, who: 'manager', staff, extId, ...extra });
  const step = async (fn) => {
    try {
      await fn();
      sent += 1;
    } catch (err) {
      if (!sent) throw err;
      failed += 1;
      console.error(`Chat ${chat.chat_key}: attachment failed:`, err.message);
    }
  };
  if (images.length === 1) {
    await step(async () => {
      const r = await sendPhoto(chat.address, images[0], html, 'image/jpeg');
      log({ media: 'photo', image: images[0] }, text, r?.message_id ?? null);
    });
  } else if (images.length > 1) {
    await step(async () => {
      const list = await sendMediaGroup(chat.address, images, html);
      images.forEach((buffer, i) => log({ media: 'photo', image: buffer }, i === 0 ? text : '', list?.[i]?.message_id ?? null));
    });
  }
  for (const [i, f] of files.entries()) {
    const first = !images.length && i === 0;
    await step(async () => {
      const r = await sendDocument(chat.address, f.buffer, f.name, first ? html : '', f.mime);
      log({ media: 'document', file: { buffer: f.buffer, ext: f.ext, name: f.name } }, first ? text : '', r?.message_id ?? null);
    });
  }
  return { sent, failed };
}

/** Фото и файлы переписки видит тот, кому открыта сама переписка (менеджер — диалоги с заявкой) */
function needChatMedia(staff, m) {
  if (isOwnerOrAdmin(staff)) return;
  const c = chatByKey(m.chat_key);
  if (!c || !can(staff, 'requests.view') || !requestsOf(c).length) throw new HttpError(403, 'owner_only');
}

/** GET /api/staff/bots/file?id= — файл, который менеджер отправил клиенту (PDF — в окне, остальное — скачать) */
export async function botsFile(staff, req, res, url) {
  const m = messageMedia(url.searchParams.get('id'));
  if (!m?.media_ref) throw new HttpError(404, 'not_found');
  needChatMedia(staff, m);
  const file = chatFile(m.media_ref);
  if (!file) throw new HttpError(404, 'not_found');
  const name = cleanFileName(m.media_name || `file.${file.ext}`);
  res.writeHead(200, {
    'Content-Type': file.mime, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': `${file.ext === 'pdf' ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}`,
    ...(file.ext === 'pdf' ? {} : { 'Content-Security-Policy': "default-src 'none'; sandbox" })
  });
  fs.createReadStream(file.path).pipe(res);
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
  // Что было до решения: «Пропустить» остановленный диалог — бот ответит на пропущенное сам
  const stop = guardState(key);
  let view;
  try {
    view = decide(key, String(body.action || ''), staff);
  } catch (err) {
    if (err.code === 'bad_action') throw new HttpError(400, 'bad_action');
    throw err;
  }
  // after: 'bot' — отвечает бот, 'manager' — вопрос у менеджера, 'none' — отвечать не на что
  const after = body.action === 'release' ? await answerAfterRelease(stop).catch((err) => { console.error(`Bot guard: the missed messages of ${key} got no answer:`, err.message); return 'none'; }) : null;
  sendJson(res, 200, { ok: true, after, guard: view, ...guardList() });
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
  // Менеджер — только диалоги, у которых есть заявка (как сама переписка)
  needChatMedia(staff, m);
  const file = chatImageFile(m.media_ref);
  if (!file) throw new HttpError(404, 'not_found');
  res.writeHead(200, { 'Content-Type': file.mime, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
  fs.createReadStream(file.path).pipe(res);
}

/**
 * POST /api/staff/bots/chat/send { key | request, text, images, files, docs, translate, tl } —
 * сообщение клиенту от менеджера. translate — перевод включён: текст сначала переводим на язык
 * клиента (менеджер пишет на любом языке), клиенту уходит перевод, в переписке под ним — написанное
 * менеджером. Перевод не получился — ничего не отправляем (ошибка translate_failed).
 * 📎: images — до 10 фото (JPEG, data URL), files — файлы ({ name, data }), docs — id договоров
 * этого клиента; всего файлов до 5. Фото — альбомом, файлы — документами, текст — подписью.
 */
export async function botsChatSend(staff, req, res) {
  const body = await readJson(req, 40 * 1024 * 1024);
  const { chat, request } = resolveChat(staff, body);
  if (!chat) throw new HttpError(404, 'no_chat');
  // Первым с номера компании не пишем: клиент сам ни разу не писал в этот чат (CLAUDE.md)
  if (!clientWrote(chat)) throw new HttpError(409, 'not_written');
  let text = String(body.text || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ').trim().slice(0, 3000);
  // Вложения проверяем до перевода: не тратим перевод на то, что не уйдёт
  const images = parseImages(body);
  const files = await parseFiles(body, chat, staff);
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
  if (!text && !images.length && !files.length) throw new HttpError(400, 'empty');
  const lang = db.getChatLanguage(chat.chat_key) || 'en';
  // Клиенту — только имя (без почты и ника); нет имени в «Доступах» — просто «менеджер JET Mobility»
  const sign = managerSign(lang, firstName(staff.name));
  const meta = { who: 'manager', staff, logText: text };
  const attached = images.length + files.length;
  let failed = 0;
  try {
    if (chat.channel === 'whatsapp') {
      if (attached) failed = (await wabotSendFiles(chat.address, { images, files, caption: [`*${sign}*`, text].filter(Boolean).join('\n'), logText: text }, meta)).failed;
      else await wabotSend(chat.address, `*${sign}*\n${text}`, null, meta);
    } else {
      const html = `<b>${escapeHtml(sign)}</b>${text ? `\n${escapeHtml(text)}` : ''}`;
      if (attached) failed = (await sendTelegramFiles(chat, { images, files, html, text }, staff)).failed;
      else {
        const sent = await sendMessage(chat.address, html);
        // Telegram: журнал пишем здесь (бот-адаптер пишет только свои ответы); id — чтобы можно было удалить
        logOut({ key: chat.chat_key, text, who: 'manager', staff, extId: sent?.message_id ?? null });
      }
    }
  } catch (err) {
    console.error(`Chat ${chat.chat_key}: manager message failed:`, err.code || err.message);
    throw new HttpError(err.blocked ? 409 : 502, err.blocked ? 'client_blocked' : 'send_failed');
  }
  if (attached) console.log(`Chat ${chat.chat_key}: ${images.length} photo(s), ${files.length} file(s) from «${staff.name || staff.email}»${failed ? `, ${failed} not sent` : ''}`);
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
  sendJson(res, 200, { ok: true, messages: messagesOf(chat.chat_key, 300, viewerOf(staff)), chat: chatView(chatByKey(chat.chat_key), { contacts: can(staff, 'clients.view') }), took, ...(failed ? { failed } : {}), ...(took ? { lead, requests: requestsOf(chat) } : {}) });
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
  let review = null;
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
    if ('sales' in body) {
      // «🎯 Техника продаж» — пусто: стандартный текст; каждая правка — версия (кто, когда)
      saveSalesTechnique(String(body.sales ?? '').slice(0, 60000), staff.name || staff.email);
      console.log(`Client bot sales technique ${botAiSettings().salesCustom ? 'saved' : 'reset to default'} by ${staff.email}`);
    }
    if (body.salesProposal && typeof body.salesProposal === 'object') {
      // «💡 Продажник предлагает…» — «Принять» (новая версия техники) или «Отклонить»
      decideSalesProposal(body.salesProposal.id, String(body.salesProposal.decision || ''), staff);
      console.log(`Sales technique proposal ${body.salesProposal.id}: ${body.salesProposal.decision} by ${staff.email}`);
    }
    if (body.salesReview === true) {
      // «💡 Спросить Продажника сейчас» — тот же разбор, что по понедельникам (не ждать неделю)
      const { reviewSales } = await import('./salesReview.js');
      try {
        const r = await reviewSales(Date.now(), { askedBy: staff.email });
        review = { state: r.state, reason: r.reason || r.proposal?.reason || '' };
      } catch (err) {
        if (err instanceof AiError) review = { state: 'ai_error', reason: err.code || err.message };
        else throw err;
      }
      console.log(`Sales review on demand by ${staff.email}: ${review.state}`);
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
    salesLog: salesVersions(10),
    salesProposal: openSalesProposal(),
    ...(review ? { salesReview: review } : {}),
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
