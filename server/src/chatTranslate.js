/**
 * ============================================================================
 * Перевод переписки с клиентом (окно «Переписка» в портале)
 * ============================================================================
 * Менеджер читает чат на языке своего портала (ru / en / th): под сообщением на
 * другом языке — перевод серым. Отвечает на своём языке — перед отправкой видит
 * перевод на язык клиента и отправляет его (или свой текст как есть).
 *
 * Переводит Claude (быстрая модель). Перевод хранится в базе по тексту и языку:
 * одно и то же сообщение (например, приветствие бота) переводится один раз.
 * Сообщения переводятся в фоне — окно чата получает перевод при следующем обновлении.
 * ============================================================================
 */

import crypto from 'node:crypto';
import * as db from './db.js';
import { askStructured } from './ai/claude.js';
import { aiAllowed } from './itSettings.js';

export const STAFF_LANGS = ['ru', 'en', 'th'];
const NAME = { ru: 'Russian', en: 'English', th: 'Thai', zh: 'Chinese' };
const LAST_MESSAGES = 60;
const BATCH = 30;
const MAX_TEXT = 1500;
const RETRY_AFTER_ERROR_MS = 2 * 60000;

const q = {
  get: db.raw.prepare('SELECT text FROM chat_translations WHERE hash = ? AND lang = ?'),
  put: db.raw.prepare('INSERT OR REPLACE INTO chat_translations (hash, lang, text, at) VALUES (?, ?, ?, ?)')
};

const hashOf = (text) => crypto.createHash('sha1').update(String(text).trim()).digest('hex').slice(0, 32);

/** Письменность текста: ru (кириллица), th, zh, latin; null — букв нет (эмодзи, цифры) */
export function scriptOf(text) {
  const v = String(text || '');
  const count = (re) => (v.match(re) || []).length;
  const n = { ru: count(/[Ѐ-ӿ]/g), th: count(/[฀-๿]/g), zh: count(/[㐀-鿿]/g), latin: count(/[A-Za-zÀ-ɏ]/g) };
  const [best, letters] = Object.entries(n).sort((a, b) => b[1] - a[1])[0];
  return letters >= 2 ? best : null;
}

/**
 * Нужен ли перевод на язык сотрудника. Кириллица для русского, тайский для тайского — нет.
 * Латиница для английского — спрашиваем ИИ (может быть немецкий): он вернёт «уже на этом языке».
 */
function needs(text, lang) {
  // Команда меню бота («/language», «/start») — портал покажет её словами, переводить нечего
  if (/^\/[a-z_]+(@\w+)?$/i.test(String(text || '').trim())) return false;
  const s = scriptOf(text);
  if (!s) return false;
  return s !== lang;
}

/** Перевод из базы: строка — перевод, '' — перевод не нужен, undefined — ещё нет */
function cached(text, lang) {
  const row = q.get.get(hashOf(text), lang);
  return row ? row.text : undefined;
}

export function rememberTranslation(text, lang, translation) {
  q.put.run(hashOf(text), lang, String(translation || ''), new Date().toISOString());
}

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['items'],
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['i', 'same', 'text'],
        properties: { i: { type: 'integer' }, same: { type: 'boolean' }, text: { type: 'string' } }
      }
    }
  }
};

const SYSTEM = `You translate chat messages between a rental company in Phuket (scooters, motorbikes, cars) and its clients, so that a staff member can read them.
Translate every message into the target language: natural, short, the same meaning and tone. Keep emojis, numbers, prices, dates, request numbers (#12), model names, links and line breaks as they are. Do not add, explain or answer anything.
If a message is already in the target language, return "same": true and an empty "text".`;

const inFlight = new Set();
let pausedUntil = 0;

/** Перевести пачку текстов (в фоне) и сохранить в базу */
async function translateMissing(texts, lang, staff) {
  try {
    await translateParts(texts, lang, staff);
  } finally {
    for (const text of texts) inFlight.delete(`${lang}:${hashOf(text)}`);
  }
}

async function translateParts(texts, lang, staff) {
  for (let start = 0; start < texts.length; start += BATCH) {
    const part = texts.slice(start, start + BATCH);
    const list = part.map((text, i) => `<m i="${i}">${String(text).slice(0, MAX_TEXT)}</m>`).join('\n');
    try {
      const { result } = await askStructured({
        system: SYSTEM, schema: SCHEMA, purpose: 'chat_translate', staff, helper: true, effort: 'low',
        content: [{ type: 'text', text: `Target language: ${NAME[lang]}.\nMessages:\n${list}` }]
      });
      const got = new Map((result.items || []).map((x) => [Number(x.i), x]));
      part.forEach((text, i) => {
        const x = got.get(i);
        if (x) rememberTranslation(text, lang, x.same ? '' : String(x.text || '').trim());
      });
    } catch (err) {
      pausedUntil = Date.now() + RETRY_AFTER_ERROR_MS;
      console.error(`Chat translation (${lang}) failed:`, err.code || err.message);
      return;
    }
  }
}

/** Перевести один текст и дождаться: бот пишет сотруднику на его языке (apPeople.js). Перевода нет — исходный текст */
export async function translateTo(text, lang) {
  if (!NAME[lang] || !needs(text, lang)) return text;
  if (cached(text, lang) === undefined && aiAllowed('chat_translate').ok) await translateParts([text], lang, null);
  return cached(text, lang) || text;
}

/**
 * Переводы последних сообщений чата на язык сотрудника: { [id]: перевод }, сколько ещё
 * переводится и почему перевода нет (ai_no_key, ai_limit…). Чего нет в базе — переводим в фоне.
 */
export function translationsFor(messages, lang, staff = null) {
  if (!STAFF_LANGS.includes(lang)) return { translations: {}, pending: 0, error: null };
  const out = {};
  const missing = new Map();
  for (const m of messages.slice(-LAST_MESSAGES)) {
    const text = String(m.text || '').trim();
    if (m.who === 'system' || !text) continue;
    // Сначала — сохранённый перевод (в т. ч. то, что менеджер написал до перевода своего ответа)
    const tr = cached(text, lang);
    if (tr !== undefined) {
      if (tr) out[m.id] = tr;
      continue;
    }
    if (needs(text, lang)) missing.set(hashOf(text), text);
  }
  const allowed = aiAllowed('chat_translate');
  if (!allowed.ok) return { translations: out, pending: 0, error: allowed.code };
  const fresh = [...missing].filter(([h]) => !inFlight.has(`${lang}:${h}`));
  if (fresh.length && Date.now() >= pausedUntil) {
    for (const [h] of fresh) inFlight.add(`${lang}:${h}`);
    translateMissing(fresh.map(([, text]) => text), lang, staff).catch(() => null);
  }
  return { translations: out, pending: missing.size, error: Date.now() < pausedUntil && missing.size ? 'ai_failed' : null };
}

/** Последнее сообщение клиента с буквами — по нему узнаём язык клиента */
const lastClientText = (messages) => [...messages].reverse().find((m) => m.who === 'client' && scriptOf(m.text))?.text || '';

/** Письменность клиента: по его последнему сообщению, иначе по языку чата у бота; null — не знаем */
function clientScriptOf(messages, chatLang) {
  return scriptOf(lastClientText(messages)) || (chatLang === 'zh' ? 'zh' : chatLang === 'ru' ? 'ru' : chatLang === 'th' ? 'th' : chatLang ? 'latin' : null);
}

/**
 * Ответ менеджера и язык клиента: known — язык клиента известен (ответ переведём при отправке),
 * differs — он отличается от языка портала сотрудника
 */
export function replyLangOf(messages, chatLang, staffLang) {
  const s = clientScriptOf(messages, chatLang);
  if (!s || !STAFF_LANGS.includes(staffLang)) return { known: Boolean(s), differs: false };
  // Латиница и английский портал — считаем, что одинаково (клиенту можно ответить по-английски)
  const differs = !(s === staffLang || (s === 'latin' && staffLang === 'en'));
  return { known: true, differs };
}

const REPLY_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['same', 'language', 'text'],
  properties: { same: { type: 'boolean' }, language: { type: 'string' }, text: { type: 'string' } }
};

/**
 * Ответ менеджера → на язык клиента. Язык клиента — по его последнему сообщению (образец),
 * иначе по языку чата. Ответ: { same, language (название языка на языке портала), text }
 */
export async function translateReply(text, { messages, chatLang, staffLang, staff }) {
  const sample = lastClientText(messages).slice(0, 400);
  const target = sample
    ? `the language of this client's message: «${sample}»`
    : (NAME[chatLang] || 'English');
  const { result } = await askStructured({
    system: `You translate a reply of a rental company manager (Phuket: scooters, motorbikes, cars) to the client. Translate into ${target}. Natural, friendly, the same meaning; keep emojis, numbers, prices, dates, model names and links. Do not add anything. If the reply is already in that language, return "same": true and the reply unchanged in "text". "language": the name of the target language, written in ${NAME[staffLang] || 'Russian'}.`,
    schema: REPLY_SCHEMA, purpose: 'chat_translate', staff, helper: true, effort: 'low',
    content: [{ type: 'text', text: `Manager's reply:\n${String(text).slice(0, 3000)}` }]
  });
  return { same: Boolean(result.same), language: String(result.language || '').slice(0, 40), text: String(result.text || '').trim().slice(0, 3000) };
}

/**
 * Перевод включён: ответ менеджера (на любом языке) — на язык клиента перед отправкой.
 * Без вызова ИИ, когда переводить нечего: язык клиента неизвестен, в ответе нет букв,
 * ответ написан тем же письмом, что и у клиента (кириллица, тайский, китайский).
 * Латиница — спрашиваем ИИ: английский и немецкий пишутся одинаково.
 * Ответ: { text — что отправить, translated — переведено ли }. Ошибка ИИ — исключение.
 */
export async function translateForClient(text, { messages, chatLang, staffLang, staff }) {
  const target = clientScriptOf(messages, chatLang);
  const own = scriptOf(text);
  if (!target || !own || (own === target && target !== 'latin')) return { text, translated: false };
  const out = await translateReply(text, { messages, chatLang, staffLang, staff });
  if (out.same || !out.text || out.text === text) return { text, translated: false };
  return { text: out.text, translated: true };
}
