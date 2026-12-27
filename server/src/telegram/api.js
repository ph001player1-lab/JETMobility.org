/**
 * Тонкая обёртка над Telegram Bot API (https://core.telegram.org/bots/api).
 */

import crypto from 'node:crypto';
import { config } from '../config.js';
import { LANGUAGES, t } from '../i18n.js';
import { gReport as g } from '../groupTexts.js';
import { timed } from '../metrics.js';

export const telegramEnabled = Boolean(config.telegram.token);

/**
 * Секрет вебхука: Telegram присылает его в заголовке каждого запроса, так мы
 * отличаем настоящие обновления от чужих. Выводится из токена, чтобы не
 * заводить ещё одну переменную.
 */
export const webhookSecret = telegramEnabled
  ? crypto.createHash('sha256').update(`webhook:${config.telegram.token}`).digest('hex').slice(0, 48)
  : '';

const TIMEOUT_MS = 20000;
const PHOTO_TIMEOUT_MS = 60000;
const MAX_RETRY_AFTER_S = 30;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Запрос к Telegram с таймаутом. 429 «слишком часто»: Telegram сам говорит, через сколько
 * секунд можно снова (retry_after) — ждём и повторяем, до 2 раз и не дольше 30 с.
 */
/** Счётчик схемы: в личку (id > 0) или в группу (id < 0); без чата — прочие запросы */
function metricKey(chatId) {
  const id = Number(chatId);
  if (chatId == null || !Number.isFinite(id) || id === 0) return 'tg.out';
  return id < 0 ? 'tg.out.group' : 'tg.out.client';
}

/**
 * Клиент заблокировал бота (или удалил аккаунт) — написать ему нельзя, повторять бессмысленно (err.blocked).
 * Кто следит (botChats.js), узнаёт и об отказе, и о том, что сообщение снова дошло
 */
const BLOCKED = /blocked by the user|user is deactivated/i;
let onReach = null;
export const watchReach = (fn) => { onReach = fn; };

async function call(method, init, timeoutMs = TIMEOUT_MS, chatId = null) {
  const person = Number(chatId) > 0 && method.startsWith('send');
  try {
    const result = await timed(metricKey(chatId), () => callOnce(method, init, timeoutMs));
    if (person) onReach?.(chatId, true);
    return result;
  } catch (err) {
    if (person && err.blocked) onReach?.(chatId, false);
    throw err;
  }
}

/**
 * Сбой сети при подключении (нет связи, долгое соединение с Telegram): запрос до Telegram не дошёл,
 * повторить безопасно. Таймаут уже отправленного запроса сюда не входит — сообщение могло уйти.
 */
const NET_CODES = new Set(['ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET']);
export function isNetError(err) {
  const cause = err?.cause;
  if (err?.name !== 'TypeError' || !cause) return false;
  return NET_CODES.has(String(cause.code || '')) || (cause.errors || []).some((e) => NET_CODES.has(String(e?.code || '')));
}
/** Паузы перед повтором при сбое сети: 1 с и 3 с (в тестах — короче) */
export const NET_RETRY_MS = [1000, 3000];

async function fetchRetry(url, init) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetch(url, init());
    } catch (err) {
      if (!isNetError(err) || attempt >= NET_RETRY_MS.length) throw err;
      console.warn(`Telegram: network error (${err.cause?.code || err.cause?.errors?.[0]?.code || 'fetch failed'}), retry in ${NET_RETRY_MS[attempt]} ms`);
      await sleep(NET_RETRY_MS[attempt]);
    }
  }
}

async function callOnce(method, init, timeoutMs) {
  for (let attempt = 0; ; attempt++) {
    const response = await fetchRetry(`${config.telegram.apiBase}/bot${config.telegram.token}/${method}`, () => ({ ...init, signal: AbortSignal.timeout(timeoutMs) }));
    const data = await response.json().catch(() => ({}));
    if (data.ok) return data.result;
    const wait = Number(data.parameters?.retry_after || 0);
    if ((response.status === 429 || data.error_code === 429) && attempt < 2 && wait > 0 && wait <= MAX_RETRY_AFTER_S) {
      console.warn(`Telegram ${method}: too many requests, retry in ${wait} s`);
      await sleep(wait * 1000);
      continue;
    }
    const err = new Error(`Telegram ${method} failed: ${data.description || response.status}`);
    err.blocked = data.error_code === 403 && BLOCKED.test(data.description || '');
    throw err;
  }
}

export function tg(method, payload = {}) {
  return call(method, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }, TIMEOUT_MS, payload.chat_id);
}

export function sendMessage(chatId, text, extra = {}) {
  return tg('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', ...extra });
}

/** Файл из Telegram (голосовое клиента) по file_id → Buffer; null — не удалось или больше 20 МБ */
export async function downloadFile(fileId) {
  const file = await tg('getFile', { file_id: fileId });
  if (!file?.file_path || (file.file_size && file.file_size > 20 * 1024 * 1024)) return null;
  const response = await fetch(`${config.telegram.apiBase}/file/bot${config.telegram.token}/${file.file_path}`, { signal: AbortSignal.timeout(30000) });
  return response.ok ? Buffer.from(await response.arrayBuffer()) : null;
}

/** Фото (менеджер из портала, бот — техника) — файлом, с подписью в HTML; extra — reply_markup и т. п. */
export async function sendPhoto(chatId, buffer, caption = '', mime = 'image/jpeg', extra = {}) {
  const form = new FormData();
  form.set('chat_id', String(chatId));
  for (const [key, value] of Object.entries(extra)) form.set(key, typeof value === 'string' ? value : JSON.stringify(value));
  if (caption) {
    form.set('caption', caption.slice(0, 1024));
    form.set('parse_mode', 'HTML');
  }
  form.set('photo', new Blob([buffer], { type: mime }), mime === 'image/png' ? 'photo.png' : 'photo.jpg');
  return call('sendPhoto', { method: 'POST', body: form }, PHOTO_TIMEOUT_MS, chatId);
}

/**
 * Несколько фото одним альбомом (2–10, JPEG) — подпись у первого. Ответ Telegram — список
 * отправленных сообщений (по одному на фото), id нужны, чтобы менеджер мог удалить ошибку.
 */
export async function sendMediaGroup(chatId, buffers, caption = '') {
  const form = new FormData();
  form.set('chat_id', String(chatId));
  const media = buffers.slice(0, 10).map((buffer, i) => {
    form.set(`photo${i}`, new Blob([buffer], { type: 'image/jpeg' }), `photo${i}.jpg`);
    return { type: 'photo', media: `attach://photo${i}`, ...(i === 0 && caption ? { caption: caption.slice(0, 1024), parse_mode: 'HTML' } : {}) };
  });
  form.set('media', JSON.stringify(media));
  return call('sendMediaGroup', { method: 'POST', body: form }, PHOTO_TIMEOUT_MS * 3, chatId);
}

/** Файл документом (PDF, Word, Excel…) — с именем, как его увидит клиент, подпись в HTML */
export async function sendDocument(chatId, buffer, fileName, caption = '', mime = 'application/octet-stream', { silent = false } = {}) {
  const form = new FormData();
  form.set('chat_id', String(chatId));
  if (silent) form.set('disable_notification', 'true');
  if (caption) {
    form.set('caption', caption.slice(0, 1024));
    form.set('parse_mode', 'HTML');
  }
  form.set('document', new Blob([buffer], { type: mime }), String(fileName || 'file').slice(0, 120));
  return call('sendDocument', { method: 'POST', body: form }, PHOTO_TIMEOUT_MS * 3, chatId);
}

export function inlineKeyboard(rows) {
  return { inline_keyboard: rows };
}

/** Нажатие кнопки: Telegram ждёт ответа около минуты. Опоздали (сервер перезапускался) — не ошибка: главное — сам ответ в чате */
export function answerCallback(query, text) {
  return tg('answerCallbackQuery', { callback_query_id: query.id, ...(text ? { text } : {}) }).catch((err) => {
    if (/query is too old|query ID is invalid/i.test(err.message)) return null;
    throw err;
  });
}

/** Имя пользователя Telegram для показа сотрудникам: «Николай Б.» или @username */
export function displayName(user) {
  const full = [user.first_name, user.last_name].filter(Boolean).join(' ');
  return full || (user.username ? `@${user.username}` : String(user.id));
}

let botUsername = '';
/** Имя бота в Telegram (после запуска сервера) — для вкладки «Настройки» */
export const telegramBotUsername = () => botUsername;

/**
 * '/bind@JetRental_bot extra' → 'bind'. Команды, адресованные другому боту
 * в той же группе, игнорируем.
 */
export function parseCommand(text) {
  if (!text || !text.startsWith('/')) return null;
  const [command, mention] = text.trim().split(/\s+/)[0].slice(1).split('@');
  if (mention && botUsername && mention.toLowerCase() !== botUsername.toLowerCase()) return null;
  return command.toLowerCase();
}

/** Регистрирует вебхук и меню команд при старте сервера. */
export async function setupTelegram() {
  const me = await tg('getMe');
  botUsername = me.username;

  await tg('setWebhook', {
    url: `${config.publicBaseUrl}/webhooks/telegram`,
    secret_token: webhookSecret,
    allowed_updates: ['message', 'callback_query', 'my_chat_member']
  });

  // Меню команд в личке: по умолчанию по-английски, для ru/th/zh — на языке приложения Telegram
  for (const lang of [null, ...Object.keys(LANGUAGES)]) {
    await tg('setMyCommands', {
      commands: [
        { command: 'start', description: t(lang, 'cmd_start') },
        { command: 'language', description: t(lang, 'cmd_lang') }
      ],
      scope: { type: 'all_private_chats' },
      ...(lang ? { language_code: lang } : {})
    });
  }
  await tg('setMyCommands', {
    commands: [
      { command: 'bind', description: g('cmd.bind') },
      { command: 'test', description: g('cmd.test') },
      { command: 'summary', description: g('cmd.summary') },
      { command: 'report', description: g('cmd.report') }
    ],
    scope: { type: 'all_group_chats' }
  });
}
