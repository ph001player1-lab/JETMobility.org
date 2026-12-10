/**
 * Один запрос к Claude с фото и ответом строго по JSON-схеме — для распознавания
 * договора и «＋ Операция». Модель, ключ и бюджет — бота задачи («Настройки» →
 * «🤖 ИИ-боты»), расход — в ai_usage и в месячный лимит (itSettings.js).
 */

import Anthropic from '@anthropic-ai/sdk';
import { aiAllowed, recordAiUsage, aiBotKey, aiBotModel, aiBotOf, aiBotSettings } from '../itSettings.js';
import { withAdditions } from '../teamJobs.js';
import { timed } from '../metrics.js';

export class AiError extends Error {
  /** detail — текст ошибки от Claude (показываем сотруднику: по нему понятно, что не так) */
  constructor(code, detail = '') { super(code); this.code = code; this.detail = detail; }
}

// Запрос к Claude — не больше 32 МБ: фото сверх ~20 МБ не отправляем (до 20 фото с телефона по 2000 px влезают);
// одно фото — не больше 5 МБ
const MAX_PHOTOS_B64 = 20 * 1024 * 1024;
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

// Клиент на каждый ключ: у бота может быть свой ключ (ANTHROPIC_API_KEY_…), иначе — общий ANTHROPIC_API_KEY
const clients = new Map();
const claude = (bot = 'docs') => {
  const apiKey = aiBotKey(bot);
  // Клиент сам повторяет 429 и 5xx
  if (!clients.has(apiKey)) clients.set(apiKey, new Anthropic({ apiKey, timeout: 120_000, maxRetries: 2 }));
  return clients.get(apiKey);
};

/** Клиент Claude бота (для помощника портала — цикл с инструментами) */
export const claudeClient = (bot = 'assistant') => claude(bot);

/** Фото (по порядку, с подписью «Photo N») и текст → content для запроса */
export function photoContent(images, text) {
  const content = [];
  let total = 0;
  images.forEach((img, i) => {
    const size = String(img.data || '').length;
    // Номер фото — прежний (по нему ИИ подписывает, что на каком фото); слишком большое — без картинки
    if (!size || size * 0.75 > MAX_PHOTO_BYTES || total + size > MAX_PHOTOS_B64) {
      content.push({ type: 'text', text: `Photo ${i}: not sent (too large).` });
      return;
    }
    total += size;
    content.push({ type: 'text', text: `Photo ${i}:` });
    content.push({ type: 'image', source: { type: 'base64', media_type: img.type, data: img.data } });
  });
  content.push({ type: 'text', text });
  return content;
}

/** Текст ошибки от Claude — без лишнего (код, тип) */
function apiMessage(err) {
  const msg = err?.error?.error?.message || err?.message || '';
  return String(msg).replace(/\s+/g, ' ').trim().slice(0, 300);
}

/** Ошибка SDK → AiError с понятным кодом и текстом от Claude */
function aiErrorOf(err) {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) return new AiError('ai_bad_key');
  if (err instanceof Anthropic.RateLimitError) return new AiError('ai_busy');
  if (err instanceof Anthropic.APIConnectionError) return new AiError('ai_unreachable');
  if (err instanceof Anthropic.APIError) {
    const detail = apiMessage(err);
    console.error(`Claude error ${err.status}: ${detail}`);
    // 400 — «не принял фото» только если Claude говорит про картинку; иначе — общий отказ с его текстом
    if (err.status === 400) return new AiError(/image/i.test(detail) ? 'ai_bad_photo' : 'ai_bad_request', detail);
    if (err.status === 413) return new AiError('ai_too_big', detail);
    return new AiError('ai_failed', detail);
  }
  return err;
}

/** Станция схемы по задаче: ответы клиентам, деньги, остальное — портал */
export function aiMetricKey(purpose) {
  if (purpose === 'client_bot' || purpose === 'reply_check') return 'ai.bot';
  if (purpose === 'group_finance' || purpose === 'finance_photo' || purpose === 'finance_report') return 'ai.fin';
  // Переводчик переписки: сообщения клиентов — на язык сотрудника, ответы — на язык клиента
  if (purpose === 'chat_translate') return 'ai.tr';
  return 'ai.portal';
}

/** Запрос → разобранный JSON. Возвращает { result, model, usd } */
export async function askStructured(opts) {
  // Бот задачи: включён ли, ключ, общий лимит и его бюджет («Настройки» → «🤖 ИИ-боты»)
  const allowed = aiAllowed(opts.bot || opts.purpose || 'docs');
  if (!allowed.ok) throw new AiError(allowed.code);
  // Счётчик схемы: только запросы, ушедшие в Claude (выключенный ИИ — не вызов)
  return timed(aiMetricKey(opts.purpose), () => askOnce(opts));
}

async function askOnce({ system, content, schema, purpose, staff, model: wanted = null, effort = 'medium', bot: botId = null }) {
  // Модель — бота задачи («Настройки» → «🤖 ИИ-боты»; не выбрана — общая); задача может попросить свою
  // (например, подешевле для перевода)
  const bot = aiBotOf(botId || purpose || 'docs') || 'docs';
  const model = wanted || aiBotModel(bot);
  // «Глубина» бота из «Персонала» (не задана — как задумано для задачи)
  effort = aiBotSettings(bot).depth || effort;
  const params = {
    model,
    max_tokens: 16000,
    // «Дополнения от админа» к инструкции бота («Персонал» → карточка бота) — только в его задачах
    system: withAdditions(system, bot, purpose),
    output_config: { effort, format: { type: 'json_schema', schema } },
    messages: [{ role: 'user', content }]
  };
  // Opus и Sonnet: если фильтр безопасности ошибочно откажет — тот же запрос выполнит запасная модель
  const withFallback = model !== 'claude-haiku-5-5';
  const send = (fallback) => (fallback
    ? claude(bot).beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
    : claude(bot).messages.create(params));
  let response;
  try {
    response = await send(withFallback);
  } catch (err) {
    // Запрос с запасной моделью отклонён (400) — ещё раз тот же запрос без неё: эта возможность
    // может быть недоступна для ключа или модели
    if (!(withFallback && err instanceof Anthropic.BadRequestError)) throw aiErrorOf(err);
    console.error(`Claude 400 with fallbacks (${apiMessage(err)}) — retrying without`);
    try {
      response = await send(false);
    } catch (err2) {
      throw aiErrorOf(err2);
    }
  }
  // Кэш подсказки: запись — ×1.25 цены входа, чтение — ×0.1 (считаем как «обычные» токены по цене)
  const u = response.usage || {};
  const inputTokens = (u.input_tokens || 0) + Math.round((u.cache_creation_input_tokens || 0) * 1.25) + Math.round((u.cache_read_input_tokens || 0) * 0.1);
  const usd = recordAiUsage({ model, inputTokens, outputTokens: u.output_tokens || 0, purpose, by: staff?.email || null });
  if (response.stop_reason === 'refusal') throw new AiError('ai_refused');
  if (response.stop_reason === 'max_tokens') throw new AiError('ai_failed');
  const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  try {
    return { result: JSON.parse(text), model, usd };
  } catch {
    throw new AiError('ai_failed');
  }
}
