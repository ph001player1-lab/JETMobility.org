/**
 * Один запрос к Claude с фото и ответом строго по JSON-схеме — для распознавания
 * договора и «＋ Операция». Модель — из «Настройки» → «Модель ИИ», расход —
 * в ai_usage и в месячный лимит (itSettings.js).
 */

import Anthropic from '@anthropic-ai/sdk';
import { aiSettings, aiAllowed, recordAiUsage } from '../itSettings.js';

export class AiError extends Error {
  constructor(code) { super(code); this.code = code; }
}

let client = null;
const claude = () => {
  // Ключ — ANTHROPIC_API_KEY из /opt/kokon/.env; клиент сам повторяет 429 и 5xx
  if (!client) client = new Anthropic({ timeout: 120_000, maxRetries: 2 });
  return client;
};

/** Клиент Claude (для помощника портала — цикл с инструментами) */
export const claudeClient = () => claude();

/** Фото (по порядку, с подписью «Photo N») и текст → content для запроса */
export function photoContent(images, text) {
  const content = [];
  images.forEach((img, i) => {
    content.push({ type: 'text', text: `Photo ${i}:` });
    content.push({ type: 'image', source: { type: 'base64', media_type: img.type, data: img.data } });
  });
  content.push({ type: 'text', text });
  return content;
}

/** Запрос → разобранный JSON. Возвращает { result, model, usd } */
export async function askStructured({ system, content, schema, purpose, staff, model: wanted = null, effort = 'medium' }) {
  const allowed = aiAllowed();
  if (!allowed.ok) throw new AiError(allowed.code);
  // Модель — из «Настроек»; задача может попросить свою (например, подешевле для текста)
  const model = wanted || aiSettings().model;
  const params = {
    model,
    max_tokens: 16000,
    system,
    output_config: { effort, format: { type: 'json_schema', schema } },
    messages: [{ role: 'user', content }]
  };
  let response;
  try {
    // Opus и Sonnet: если фильтр безопасности ошибочно откажет — тот же запрос выполнит запасная модель
    response = model === 'claude-haiku-5-5'
      ? await claude().messages.create(params)
      : await claude().beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) throw new AiError('ai_bad_key');
    if (err instanceof Anthropic.RateLimitError) throw new AiError('ai_busy');
    if (err instanceof Anthropic.APIConnectionError) throw new AiError('ai_unreachable');
    if (err instanceof Anthropic.APIError) {
      console.error(`Claude error ${err.status}: ${err.message}`);
      throw new AiError(err.status === 400 ? 'ai_bad_photo' : 'ai_failed');
    }
    throw err;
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
