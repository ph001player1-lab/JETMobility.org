/**
 * Один запрос к Claude с фото и ответом строго по JSON-схеме — для распознавания
 * договора и «＋ Операция». Модель, ключ и бюджет — бота задачи («Настройки» →
 * «🤖 ИИ-боты»), расход — в ai_usage и в месячный лимит (itSettings.js).
 */

import Anthropic from '@anthropic-ai/sdk';
import { aiAllowed, recordAiUsage, noteNoCredit, aiBotKey, aiBotModel, aiBotOf, aiBotSettings, inputTokensOf, SONNET } from '../itSettings.js';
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

// Отказ из-за денег приходит по-разному: 402, а при пустом счёте и своём потолке расходов — 400 или 429 с текстом
const NO_CREDIT = /credit balance is too low|API usage limits|monthly spend cap|spend limit/i;
/** Claude отказал, потому что на счёте нет денег (или достигнут потолок расходов в кабинете Anthropic) */
export function outOfCredit(err) {
  if (!(err instanceof Anthropic.APIError)) return false;
  const e = err.error?.error || {};
  return err.status === 402 || e.type === 'billing_error' || e.details?.error_code === 'enforced_spend_limit_reached'
    || ([400, 403, 429].includes(err.status) && NO_CREDIT.test(apiMessage(err)));
}

/** Ошибка SDK → AiError с понятным кодом и текстом от Claude */
function aiErrorOf(err, bot = null) {
  if (outOfCredit(err)) {
    noteNoCredit(bot, apiMessage(err));
    return new AiError('ai_no_credit', apiMessage(err));
  }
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
  if (purpose === 'group_finance' || purpose === 'finance_photo' || purpose === 'finance_report' || purpose === 'vehicle_value') return 'ai.fin';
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

/** JSON-объект из текста ответа (от первой «{» до последней «}») */
export function jsonPart(text) {
  const s = String(text || '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  return a >= 0 && b > a ? s.slice(a, b + 1) : s;
}

/** Поиск в интернете: 10 $ за 1000 запросов поиска */
const WEB_SEARCH_USD = 0.01;
/** Сколько раз продолжать ответ, который сервер прервал на долгом поиске (pause_turn) */
const MAX_RESUMES = 4;
/** Extra (xhigh) думает долго: места под ответ больше (мысли тоже считаются) и ждём до 10 минут, а не 2 */
const MAX_TOKENS = 16000;
const EXTRA_TOKENS = 64000;
const EXTRA_TIMEOUT_MS = 600_000;

/** Текст обрезали посередине эмодзи — половинка знака ломает весь запрос (01.01.2027: «unpaired surrogate»). Чиним перед отправкой */
export const wholeText = (content) => (typeof content === 'string' ? content.toWellFormed()
  : Array.isArray(content) ? content.map((c) => (c?.type === 'text' && typeof c.text === 'string' ? { ...c, text: c.text.toWellFormed() } : c)) : content);

async function askOnce({ system, content, schema, purpose, staff, model: wanted = null, effort = 'medium', bot: botId = null, webSearch = null, helper = false }) {
  // Модель — бота задачи («Настройки» → «🤖 ИИ-боты»; не выбрана — общая); задача может попросить свою.
  // helper — мелкая подсобная задача (перевод переписки, сортировка фото, «нужен ли ответ»): всегда Sonnet
  const bot = aiBotOf(botId || purpose || 'docs') || 'docs';
  const model = wanted || (helper ? SONNET : aiBotModel(bot));
  // «Глубина» бота из «Персонала» (не задана — как задумано для задачи). Подсобная задача — всегда со своей
  // глубиной: на Low она стоит меньше, а думать там не о чем
  if (!helper && model === aiBotModel(bot)) effort = aiBotSettings(bot).depth || effort;
  const extra = effort === 'xhigh';
  const api = () => (extra ? claude(bot).withOptions({ timeout: EXTRA_TIMEOUT_MS }) : claude(bot));
  const params = {
    model,
    max_tokens: extra ? EXTRA_TOKENS : MAX_TOKENS,
    // «Дополнения от админа» к инструкции бота («Персонал» → карточка бота) — только в его задачах
    // С поиском в интернете ответ идёт текстом с цитатами — схему ответа не задаём (с цитатами её не
    // принимают), а просим JSON в тексте
    system: wholeText(withAdditions(webSearch ? `${system}\n\nОтветь только одним JSON-объектом по этой схеме, без текста до и после:\n${JSON.stringify(schema)}` : system, bot, purpose)),
    output_config: webSearch ? { effort } : { effort, format: { type: 'json_schema', schema } },
    messages: [{ role: 'user', content: wholeText(content) }]
  };
  // Поиск в интернете (например, объявления о продаже для рыночной оценки техники)
  if (webSearch) params.tools = [{ type: 'web_search_20260318', name: 'web_search', max_uses: webSearch.maxUses || 5 }];
  // Если фильтр безопасности ошибочно откажет — тот же запрос выполнит запасная модель
  const send = (fallback) => (fallback
    ? api().beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
    : api().messages.create(params));
  let useFallback = true;
  const sendOnce = async () => {
    try {
      return await send(useFallback);
    } catch (err) {
      // Запрос с запасной моделью отклонён (400) — ещё раз тот же запрос без неё: эта возможность
      // может быть недоступна для ключа или модели
      if (!(useFallback && err instanceof Anthropic.BadRequestError) || outOfCredit(err)) throw aiErrorOf(err, bot);
      console.error(`Claude 400 with fallbacks (${apiMessage(err)}) — retrying without`);
      useFallback = false;
      try {
        return await send(false);
      } catch (err2) {
        throw aiErrorOf(err2, bot);
      }
    }
  };
  let inputTokens = 0;
  let outputTokens = 0;
  let searches = 0;
  let response;
  let resumes = 0;
  let again = false;
  for (;;) {
    response = await sendOnce();
    const u = response.usage || {};
    inputTokens += inputTokensOf(u);
    outputTokens += u.output_tokens || 0;
    searches += u.server_tool_use?.web_search_requests || 0;
    // Изредка ответ не сходится со схемой — такой выбрасываем и один раз спрашиваем заново
    if (response.stop_reason === 'schema_enforcement_failed' && !again) {
      again = true;
      continue;
    }
    // Долгий поиск сервер прерывает (pause_turn): отправляем его ответ обратно — он продолжит с того места.
    // Прежние части не меняем и не выбрасываем: Sonnet 5.6 это проверяет
    if (response.stop_reason !== 'pause_turn' || resumes >= MAX_RESUMES) break;
    resumes += 1;
    params.messages = [...params.messages, { role: 'assistant', content: response.content }];
  }
  const usd = recordAiUsage({ model, inputTokens, outputTokens, purpose, by: staff?.email || null, extraUsd: searches * WEB_SEARCH_USD });
  if (response.stop_reason === 'refusal') throw new AiError('ai_refused');
  if (response.stop_reason === 'max_tokens' || response.stop_reason === 'schema_enforcement_failed') throw new AiError('ai_failed');
  const texts = response.content.filter((b) => b.type === 'text').map((b) => b.text);
  // Ответ по схеме — в последнем текстовом блоке (в прежнем бывает недописанный); с поиском текст разбит цитатами на части
  const text = webSearch ? texts.join('') : texts[texts.length - 1] || '';
  try {
    return { result: JSON.parse(webSearch ? jsonPart(text) : text), model, usd, searches };
  } catch {
    throw new AiError('ai_failed');
  }
}
