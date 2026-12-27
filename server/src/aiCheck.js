/**
 * ============================================================================
 * «Проверить ИИ» («Настройки» → «🤖 ИИ-боты»): все анкеты, по которым портал
 * спрашивает Claude, — без фото, коротким запросом. Claude разбирает анкету так же,
 * как в работе: слишком сложную отклонит («The compiled grammar is too large») —
 * админ увидит это здесь, а не сотрудник на выдаче. Расход — копейки (в «ai_usage»
 * с пометкой ai_check), заодно Claude запоминает анкеты на сутки (первый настоящий
 * запрос — быстрее).
 *
 *   POST /api/staff/settings/ai/check → { items: [{ id, label, model, ok, error?, detail?, ms }] }
 * ============================================================================
 */

import { askStructured, AiError } from './ai/claude.js';
import { aiBotModel, SONNET } from './itSettings.js';
import { opSchemas } from './ai/operation.js';
import { CONTRACT_SCHEMA } from './ai/recognize.js';
import { FINBOT_SCHEMA } from './finbot.js';
import { LEDGER_SCHEMA, LEDGER_BATCH_SCHEMA } from './ai/groupFinance.js';
import { BOT_SCHEMA } from './botAi.js';
import { BODY_SCHEMA } from './vehicleLook.js';

const OP_LABEL = {
  booking: '＋ Операция: бронь', issue: '＋ Операция: выдача', return: '＋ Операция: возврат', swap: '＋ Операция: замена',
  extend: '＋ Операция: продление', service: '＋ Операция: сервис', expense: '＋ Операция: расход', income: '＋ Операция: приход',
  deposit_refund: '＋ Операция: возврат залога', payout: '＋ Операция: выплата', client: '＋ Операция: клиент с фото'
};

const SYSTEM = 'This is a technical check of the answer format; there is no real input. Return the shortest valid answer: empty strings, empty arrays, 0 for numbers, the first allowed value where a list of values is given.';

/** Что проверяем: анкета и модель — та же, что в работе */
function checks() {
  // Модель — бота «Распознавание и обработка» (или общая), у бота для клиентов — своя
  const main = aiBotModel('docs');
  // Деньги — у Счетовода ④ своя модель; учёт в группе на Opus идёт через Sonnet (как в groupFinance.js)
  const money = aiBotModel('ledger');
  return [
    ...opSchemas().map((x) => ({ id: x.id, label: OP_LABEL[x.id.slice(3)] || x.id, schema: x.schema, model: main })),
    { id: 'contract', label: 'Договор: «Заполнить по фото»', schema: CONTRACT_SCHEMA, model: main },
    { id: 'finbot', label: 'Финансы: дневной отчёт бухгалтера', schema: FINBOT_SCHEMA, model: money, bot: 'ledger' },
    { id: 'ledger', label: 'Финансы: деньги в рабочей группе', schema: LEDGER_SCHEMA, model: money, bot: 'ledger' },
    { id: 'ledger_batch', label: 'Финансы: сообщения группы пачкой', schema: LEDGER_BATCH_SCHEMA, model: money, bot: 'ledger' },
    { id: 'bot', label: 'Бот клиентов: ответ ИИ', schema: BOT_SCHEMA, model: aiBotModel('client'), bot: 'client' },
    { id: 'body', label: 'Игра: тип кузова по модели', schema: BODY_SCHEMA, model: SONNET, helper: true }
  ];
}

async function one(c, staff) {
  const started = Date.now();
  try {
    await askStructured({ system: SYSTEM, content: [{ type: 'text', text: 'Check.' }], schema: c.schema, purpose: 'ai_check', staff, model: c.model, helper: Boolean(c.helper), effort: 'low', bot: c.bot || 'docs' });
    return { id: c.id, label: c.label, model: c.model, ok: true, ms: Date.now() - started };
  } catch (err) {
    const code = err instanceof AiError ? err.code : 'failed';
    return { id: c.id, label: c.label, model: c.model, ok: false, error: code, detail: err.detail || (err instanceof AiError ? '' : String(err.message || '').slice(0, 200)), ms: Date.now() - started };
  }
}

/** Все анкеты, по 4 запроса сразу; без ключа или сверх лимита — сразу ответ без запросов */
export async function checkAiSchemas(staff) {
  const list = checks();
  const items = new Array(list.length);
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next++;
      items[i] = await one(list[i], staff);
      // Общий лимит исчерпан или на счёте нет денег — остальные не спрашиваем: ответ будет тот же.
      // Нет ключа, ключ не подходит, бот выключен или его бюджет исчерпан — это про один бот
      // (у ботов могут быть свои ключи), поэтому остальные анкеты проверяем дальше
      if (['ai_limit', 'ai_no_credit'].includes(items[i].error)) {
        for (let k = next; k < list.length; k++) items[k] = { id: list[k].id, label: list[k].label, model: list[k].model, ok: false, error: items[i].error, ms: 0 };
        next = list.length;
      }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  const bad = items.filter((x) => !x.ok);
  console.log(`AI check by ${staff?.email}: ${items.length - bad.length}/${items.length} ok${bad.length ? ` — failed: ${bad.map((x) => `${x.id} (${x.error})`).join(', ')}` : ''}`);
  return items;
}
