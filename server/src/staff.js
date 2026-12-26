/**
 * ============================================================================
 * Рабочая группа сотрудников (бот-ассистент)
 * ============================================================================
 * - /bind  — админ группы подключает её: сюда будут приходить заявки
 * - /test  — тестовая заявка, чтобы проверить кнопки
 * - /summary — сводка: брони впереди и проблемы (сама приходит в 10:00)
 * - /report — отчёт за день для группы: продажи и сервис (сам приходит в 19:30)
 * - кнопки «Беру» / «Не могу» под каждой заявкой
 * Тексты — на языке группы (groupTexts.js, по умолчанию русский).
 *
 * Позже здесь же ассистент будет разбирать сообщения «сдал / выдал / ремонт».
 * ============================================================================
 */

import { config } from './config.js';
import * as db from './db.js';
import { formatStaffRequest, escapeHtml } from './format.js';
import { t } from './i18n.js';
import { todayIso } from './dates.js';
import { tg, sendMessage, sendPhoto, inlineKeyboard, answerCallback, displayName, parseCommand } from './telegram/api.js';
import { sendMorningSummary } from './morning.js';
import { g } from './groupTexts.js';
import { withSender, isTestRequest } from './staffSender.js';
import { postRequestToWaGroup, noteTakenInWaGroup, noteInWaGroup, wabotSend, wabotSettings, waGroupChosen, linkReady, noteCardWaits, markStatusKnown, wordOf } from './wabot.js';
import { staffNameByTelegram } from './staffUsers.js';
import { logOut, firstName, setChatBlocked, chatByAddress, quietOf } from './botChats.js';
import { isStale } from './autoSend.js';

export function getStaffChatId() {
  return config.telegram.staffChatId || db.getSetting('staff_chat_id');
}

// Последняя неудачная отправка в группу (null — после неё всё ушло) — для окна «Проблемы»
let groupFailure = null;
export const staffGroupFailure = () => groupFailure;

/** Сообщение в рабочую группу с учётом сбоев */
export async function sendToStaffGroup(text, extra = {}) {
  const chatId = getStaffChatId();
  if (!chatId) throw new Error('Staff group is not bound');
  try {
    const message = await sendMessage(chatId, text, extra);
    groupFailure = null;
    return message;
  } catch (err) {
    groupFailure = { at: new Date().toISOString(), message: err.message };
    throw err;
  }
}

function isStaffChat(chatId) {
  const staffChatId = getStaffChatId();
  return Boolean(staffChatId) && String(staffChatId) === String(chatId);
}

function staffButtons(request) {
  if (request.status !== 'new') return { inline_keyboard: [] };
  return inlineKeyboard([[
    { text: g('btn.take'), callback_data: `take:${request.id}` },
    { text: g('btn.cant'), callback_data: `decline:${request.id}` }
  ]]);
}

/**
 * Новая заявка уходит в рабочую группу. Одно место
 * для заявок: если выбрана группа WhatsApp (бот компании) — туда, а в
 * Telegram-группу только при включённом «Дублировать заявки в Telegram»;
 * не ушла в WhatsApp (бот не на связи) — в Telegram, чтобы не потерялась.
 * Возвращает false, если ни одна группа ещё не подключена.
 */
export async function publishRequest(input) {
  // Написал сотрудник или агент — отметка в заявке и в карточке (staffSender.js)
  const request = withSender(input);
  // Сотрудник проверяет бота («тест») — заявка только в портале, группам не мешаем
  if (isTestRequest(request)) {
    console.log(`Request #${request.id}: staff test — not sent to the groups`);
    return true;
  }
  // Каждый канал отдельно: не дошла — запоминаем причину (видно в «Обзоре»)
  // Сервер только что запустился — секунду-другую ждём отметки бота. Не на связи — карточка уйдёт, как подключится
  let inWhatsApp = false;
  await linkReady(5000);
  if (waGroupChosen()) {
    try {
      inWhatsApp = await postRequestToWaGroup(request);
      if (!inWhatsApp) noteCardWaits(request.id);
    } catch (err) {
      console.error(`Request #${request.id}: WhatsApp group post failed:`, err.message);
      db.setPostError(request.id, 'wa', err.code || err.message);
    }
  }

  const chatId = getStaffChatId();
  if (!chatId) {
    if (!inWhatsApp) console.warn(`Request #${request.id}: no staff group yet (choose a WhatsApp group or send /bind in Telegram)`);
    return inWhatsApp;
  }
  if (inWhatsApp && !wabotSettings().telegramCopy) return true;
  try {
    const message = await sendToStaffGroup(formatStaffRequest(request), { reply_markup: staffButtons(request) });
    db.setStaffMessage(request.id, chatId, message.message_id);
    return true;
  } catch (err) {
    console.error(`Request #${request.id}: Telegram group post failed:`, err.message);
    db.setPostError(request.id, 'tg', err.message);
    return inWhatsApp;
  }
}

/** Сообщение в группе Telegram ответом на карточку заявки (действие из портала) */
export async function noteInTgGroup(request, text) {
  if (!request?.staff_chat_id || !request.staff_message_id) return false;
  await sendMessage(request.staff_chat_id, escapeHtml(text), { reply_to_message_id: request.staff_message_id });
  return true;
}

/** Фото клиента — в Telegram-группу ответом на карточку заявки */
export async function imageInTgGroup(request, buffer, mime = 'image/jpeg') {
  if (!request?.staff_chat_id || !request.staff_message_id || !buffer) return false;
  await sendPhoto(request.staff_chat_id, buffer, '', mime, { reply_to_message_id: String(request.staff_message_id) });
  return true;
}

export async function refreshStaffMessage(request) {
  if (!request?.staff_chat_id || !request.staff_message_id) return;
  try {
    await tg('editMessageText', {
      chat_id: request.staff_chat_id,
      message_id: request.staff_message_id,
      text: formatStaffRequest(request),
      parse_mode: 'HTML',
      reply_markup: staffButtons(request)
    });
  } catch (err) {
    // Повторное нажатие той же кнопки не меняет текст — это не ошибка
    if (!String(err.message).includes('message is not modified')) throw err;
  }
}

/** Имя менеджера для клиента: первое слово («Джеки (LuckyJack)» → «Джеки»); нет имени — «JET Mobility» */
const nameForClient = (full) => firstName(full) || 'JET Mobility';

/**
 * Клиенту в чат с ботом (Telegram или WhatsApp компании): кто им занимается. key — текст
 * из i18n с {id} и {name}. true — ушло. Старые заявки через Kapso (только номер) — ответить некуда.
 */
async function tellClient(request, key) {
  if (!request.client_chat_id) return false;
  const name = nameForClient(request.taken_by_name);
  if (request.channel === 'telegram') {
    const text = t(request.lang, key, { id: request.id, name: `<b>${escapeHtml(name)}</b>` });
    await sendMessage(request.client_chat_id, text);
    logOut({ address: request.client_chat_id, channel: 'telegram', text });
    return true;
  }
  // Клиент писал на номер компании (WhatsApp-бот) — у него в чате адрес вида …@s.whatsapp.net
  if (request.channel === 'whatsapp' && String(request.client_chat_id).includes('@')) {
    await wabotSend(request.client_chat_id, t(request.lang, key, { id: request.id, name: `*${name}*` }));
    markStatusKnown(request);
    return true;
  }
  return false;
}

const takenKey = (r) => (r.kind === 'question' ? 'manager_taken_question' : 'manager_taken');
const handoverKey = (r) => (r.kind === 'question' ? 'manager_handover_question' : 'manager_handover');

async function notifyClientTaken(request) {
  // Клиент давно молчит, не получает сообщения или просил не писать — бот сам не пишет (autoSend.js)
  const chat = request.client_chat_id ? chatByAddress(request.client_chat_id) : null;
  if (quietOf(chat) || isStale(chat)) return;
  await tellClient(request, takenKey(request));
}

/**
 * Заявку взяли (кнопкой в Telegram или ответом «+» в группе WhatsApp):
 * обновить карточку, сказать клиенту, отметить в таблице и в другой группе
 */
// Кому ещё сообщить, что заявку взяли (например, агенту в его кабинет — agent.js)
const takenListeners = [];
export const addTakenListener = (fn) => { takenListeners.push(fn); };

/** tellClient: false — клиенту не писать «Вашей заявкой занимается…» (взяли ответом в переписке — ответ уже подписан именем) */
export async function onRequestTaken(request, via, { tellClient = true } = {}) {
  const steps = [
    ['Telegram card refresh', () => refreshStaffMessage(request)],
    ...(tellClient ? [['client notice', () => notifyClientTaken(request)]] : []),
    ...(via !== 'wa' ? [['WhatsApp group note', () => noteTakenInWaGroup(request, via)]] : []),
    // Взяли в портале — в группе Telegram ответом на карточку (карточка тоже обновится)
    ...(via === 'portal' ? [['Telegram group note', () => noteInTgGroup(request, g('wa.takenInPortal', { what: wordOf(request, true), id: request.id, name: request.taken_by_name }))]] : []),
    ...takenListeners.map((fn) => ['taken listener', () => fn(request)])
  ];
  for (const [what, step] of steps) {
    try {
      await step();
    } catch (err) {
      console.error(`Request #${request.id}: ${what} failed:`, err.message);
    }
  }
}

/**
 * Заявку передали другому сотруднику (портал, «🤝 Передать»): карточка в группе Telegram,
 * заметка в обеих группах; клиенту (если отметили) — кто теперь им занимается, переписка та же.
 * Была новой (админ сразу назначил) — клиенту как при «взяли». Сбой отправки передаче не мешает.
 * by — кто передал. Возвращает { told } — ушло ли клиенту.
 */
export async function onRequestHandedOver(request, { by, tell, wasNew }) {
  let told = false;
  const note = g('wa.handedOver', { what: wordOf(request, true), id: request.id, to: request.taken_by_name, by });
  const steps = [
    ['Telegram card refresh', () => refreshStaffMessage(request)],
    ...(tell ? [['client notice', async () => { told = await tellClient(request, wasNew ? takenKey(request) : handoverKey(request)); }]] : []),
    ['WhatsApp group note', () => noteInWaGroup(request, note)],
    ['Telegram group note', () => noteInTgGroup(request, note)],
    ...(wasNew ? takenListeners.map((fn) => ['taken listener', () => fn(request)]) : [])
  ];
  for (const [what, step] of steps) {
    try {
      await step();
    } catch (err) {
      console.error(`Request #${request.id}: ${what} failed:`, err.message);
    }
  }
  return { told };
}

export async function handleStaffCallback(query, action, requestId) {
  if (!isStaffChat(query.message?.chat?.id)) return answerCallback(query);

  const request = db.getRequest(requestId);
  if (!request) return answerCallback(query, g('cb.notFound'));

  // Имя — из «Доступов» по Telegram ID; нет там — из профиля Telegram
  const name = (await staffNameByTelegram(query.from.id).catch(() => null)) || displayName(query.from);

  if (action === 'take') {
    if (!db.takeRequest(request.id, query.from.id, name)) {
      return answerCallback(query, g('cb.alreadyTaken', { name: db.getRequest(request.id).taken_by_name }));
    }
    const taken = db.getRequest(request.id);
    console.log(`Request #${taken.id} taken in the Telegram group by «${name}» (Telegram id ${query.from.id})`);
    await answerCallback(query, g('cb.yours', { id: taken.id }));
    await onRequestTaken(taken, 'tg');
    return;
  }

  if (action === 'decline') {
    if (request.status !== 'new') return answerCallback(query, g('cb.inWork'));
    await refreshStaffMessage(db.addDecline(request.id, name));
    return answerCallback(query, g('cb.thanks'));
  }

  return answerCallback(query);
}

async function bindGroup(msg) {
  if (config.telegram.staffChatId) {
    return sendMessage(msg.chat.id, g('bind.fromEnv'));
  }

  const member = await tg('getChatMember', { chat_id: msg.chat.id, user_id: msg.from.id });
  if (!['creator', 'administrator'].includes(member.status)) {
    return sendMessage(msg.chat.id, g('bind.adminOnly'));
  }

  db.setSetting('staff_chat_id', msg.chat.id);
  return sendMessage(msg.chat.id, g('bind.done'));
}

async function createTestRequest(msg) {
  if (!isStaffChat(msg.chat.id)) {
    return sendMessage(msg.chat.id, g('test.bindFirst'));
  }

  const start = new Date(`${todayIso()}T00:00:00Z`);
  const shift = (days) => new Date(start.getTime() + days * 86400000).toISOString().slice(0, 10);

  const request = db.createRequest({
    channel: 'test',
    clientName: g('test.client'),
    clientPhone: '+66 00 000 0000',
    vehicleType: 'scooter',
    dateFrom: shift(3),
    dateTo: shift(10),
    comment: g('test.by', { name: displayName(msg.from) })
  });
  await publishRequest(request);
}

export async function handleGroupMessage(msg) {
  // Группа стала супергруппой — у неё новый ID, переносим привязку
  if (msg.migrate_to_chat_id && isStaffChat(msg.chat.id) && !config.telegram.staffChatId) {
    db.setSetting('staff_chat_id', msg.migrate_to_chat_id);
    db.moveStaffChat(msg.chat.id, msg.migrate_to_chat_id);
    return;
  }

  const command = parseCommand(msg.text);
  if (command === 'bind') return bindGroup(msg);
  if (command === 'test') return createTestRequest(msg);
  if (command === 'summary' && isStaffChat(msg.chat.id)) return sendMorningSummary();
  // Отчёт за день — версия для группы (продажи общими цифрами и сервис, без разбора ИИ)
  if (command === 'report' && isStaffChat(msg.chat.id)) {
    // Подключаем при вызове: модуль отчётов сам зависит от staff.js
    const { sendReport } = await import('./dailyReports.js');
    return sendReport('day', { personal: false, group: true });
  }
}

export async function handleMyChatMember(update) {
  const isGroup = ['group', 'supergroup'].includes(update.chat.type);
  const wasOut = ['left', 'kicked'].includes(update.old_chat_member.status);
  const isIn = ['member', 'administrator'].includes(update.new_chat_member.status);

  // Личка: клиент заблокировал бота (kicked) или снова его включил (member)
  if (update.chat.type === 'private') setChatBlocked(update.chat.id, !isIn);

  if (isGroup && wasOut && isIn && !isStaffChat(update.chat.id)) {
    await sendMessage(update.chat.id, g('hello'));
  }
}
