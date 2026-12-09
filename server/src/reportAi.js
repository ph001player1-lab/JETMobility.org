/**
 * Разбор переписки с клиентами для отчёта «Продажи» (dailyReports.js): чем кончился
 * каждый диалог (заявка, ушёл, ещё общаемся, не клиент), почему ушли, ошибки бота, совет.
 * Модель — бота ② «Распознавание и обработка» («Настройки» → «🤖 ИИ-боты»), расход — в его бюджет и общий лимит.
 * В ИИ уходит только текст сообщений: без имён клиентов; телефоны, почты и ники скрыты.
 */

import * as db from './db.js';
import { askStructured } from './ai/claude.js';
import { digits } from './util.js';
import { chatForRequest } from './botChats.js';
import { groupLang } from './groupTexts.js';

const MAX_MESSAGES = 40;
const MAX_MESSAGE_CHARS = 400;
const MAX_TOTAL_CHARS = 100000;
const OUTCOMES = ['request', 'left', 'talking', 'other'];
// Почему ушёл — коротким словом (вкладка «💬 Диалоги» считает их за любой период без ИИ)
export const CAUSES = ['price', 'no_vehicle', 'dates', 'deposit', 'documents', 'delivery', 'slow_answer', 'bot', 'just_price', 'other', 'unknown'];
const LANGUAGE = { ru: 'Russian', en: 'English' };

const q = {
  messages: db.raw.prepare(`SELECT at, who, text, media FROM bot_messages WHERE chat_key = ? AND at >= ? AND at < ? AND deleted_at IS NULL
    ORDER BY id DESC LIMIT ?`),
  requestsAround: db.raw.prepare(`SELECT id, created_at, channel, kind, client_chat_id, client_phone FROM requests
    WHERE created_at >= ? AND created_at < ? AND channel != 'test' AND merged_into IS NULL`)
};

/**
 * Скрыть контакты: почты, ники (@name) и телефоны. Телефон — 9–13 цифр с «+» или кодом
 * (0…, 66…, 7…, 8…); даты с точками и цены вида «15 000 – 20 000» не трогаем.
 */
export function maskContacts(text) {
  return String(text || '')
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]')
    .replace(/(^|[^\w])@[A-Za-z]\w{3,}/g, '$1[nick]')
    .replace(/\+?\d[\d\s()-]{7,}\d/g, (m) => {
      const d = digits(m);
      if (/\s[-–]\s/.test(m) || d.length < 9 || d.length > 13) return m;
      return m.trim().startsWith('+') || /^(0|66|7|8)/.test(d) ? '[phone]' : m;
    });
}

const WHO = { client: 'Client', bot: 'Bot', manager: 'Manager', system: 'System' };
const hhmm = (iso) => new Date(Date.parse(iso) + 7 * 3600000).toISOString().slice(11, 16);

/** Текст диалогов для ИИ: номер, канал, заявка, сообщения за период (последние 40) */
export function dialogsText(win, dialogs, requests) {
  // Заявки клиента: за период и за неделю до него (уже оставлял раньше)
  const byKey = new Map();
  const around = q.requestsAround.all(new Date(win.from - 7 * 86400000).toISOString(), new Date(win.to).toISOString());
  for (const r of [...around, ...requests]) {
    let key = null;
    try { key = chatForRequest(r)?.chat_key || null; } catch { key = null; }
    if (!key && digits(r.client_phone)) key = `wa:${digits(r.client_phone)}`;
    if (!key) continue;
    if (!byKey.has(key)) byKey.set(key, new Map());
    byKey.get(key).set(r.id, r);
  }
  const from = new Date(win.from - 12 * 3600000).toISOString();
  const to = new Date(win.to).toISOString();
  const blocks = [];
  // Свежие — первыми: если текста слишком много, обрежем самые старые диалоги
  for (const d of [...dialogs].reverse()) {
    const msgs = q.messages.all(d.chat_key, from, to, MAX_MESSAGES).reverse();
    const reqs = [...(byKey.get(d.chat_key)?.values() || [])];
    const inWin = reqs.filter((r) => Date.parse(r.created_at) >= win.from);
    const tags = [
      d.channel === 'telegram' ? 'Telegram' : d.channel === 'whatsapp' ? 'WhatsApp' : d.channel,
      Date.parse(d.created_at) >= win.from ? 'new client' : 'returning client',
      ...inWin.map((r) => (r.kind === 'question' ? `[ASKED FOR A MANAGER #${r.id}]` : `[REQUEST #${r.id}]`)),
      ...(inWin.length ? [] : reqs.map((r) => `[earlier request #${r.id}]`)),
      `last client message ${Math.max(0, Math.round((win.to - Date.parse(d.last_at)) / 60000))} min before the report`
    ];
    const lines = msgs.map((m) => {
      const body = m.text ? maskContacts(m.text).replace(/\s+/g, ' ').slice(0, MAX_MESSAGE_CHARS) : '';
      return `${hhmm(m.at)} ${WHO[m.who] || m.who}: ${body}${m.media ? ` [${m.media}]` : ''}`.trim();
    });
    blocks.push({ key: d.chat_key, upto: d.last_at, head: tags.join(' · '), lines });
  }
  let total = 0;
  const kept = [];
  for (const b of blocks) {
    const size = b.head.length + b.lines.reduce((s, l) => s + l.length + 1, 0);
    if (kept.length && total + size > MAX_TOTAL_CHARS) break;
    total += size;
    kept.push(b);
  }
  // Номера — по времени (старые первыми)
  return kept.reverse().map((b, i) => ({ n: i + 1, key: b.key, upto: b.upto, text: `### Dialog ${i + 1} · ${b.head}\n${b.lines.join('\n')}` }));
}

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['dialogs', 'reasons', 'botIssues', 'advice'],
  properties: {
    dialogs: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['n', 'outcome', 'cause', 'reason', 'botError'],
        properties: {
          n: { type: 'integer' }, outcome: { type: 'string', enum: OUTCOMES }, cause: { type: 'string', enum: ['', ...CAUSES] },
          reason: { type: 'string' }, botError: { type: 'string' }
        }
      }
    },
    reasons: {
      type: 'array',
      items: { type: 'object', additionalProperties: false, required: ['reason', 'count'], properties: { reason: { type: 'string' }, count: { type: 'integer' } } }
    },
    botIssues: { type: 'array', items: { type: 'string' } },
    advice: { type: 'array', items: { type: 'string' } }
  }
};

const system = (lang) => `You review conversations between a vehicle rental company in Thailand (scooters, motorcycles, cars) and its clients. Clients write to the company's Telegram and WhatsApp bots; managers also answer from the staff portal ("Manager").
For every numbered dialog decide the outcome:
- "request": the client left a rental request (the dialog is tagged [REQUEST #…] or [ASKED FOR A MANAGER #…]) or clearly agreed a booking with a manager;
- "left": the client was interested but stopped writing without a request;
- "talking": still in progress — the last client message is recent (under about 2 hours) or a question is still open;
- "other": not a rental client (spam, partner, staff test, wrong chat, only a greeting).
For "left" give the most likely reason in a few words (price, no suitable vehicle, dates, deposit, documents, delivery, slow answer, the bot misunderstood, just asked the price…), using only what the dialog shows; if it does not show why, say so. For the other outcomes the reason may be empty.
"cause" — the same reason as one code: price, no_vehicle (nothing suitable or free), dates, deposit, documents, delivery, slow_answer (waited too long for an answer), bot (the bot misunderstood or answered wrongly), just_price (only asked the price), other, unknown (the dialog does not show why); empty unless the outcome is "left".
"botError" — if the bot made a mistake in this dialog (misunderstood, wrong or missing information, repeated itself, ignored a question), describe it in one short sentence with a short quote; otherwise empty.
Then: group the "left" reasons (same cause = one group, with the number of dialogs; biggest first); list concrete bot mistakes you saw — misunderstood question, wrong or missing information, repeated itself, ignored a question (at most 3, each with a short quote or example, mention the dialog number); give at most 2 short, practical pieces of advice for the owner based on these dialogs.
Write every text field in ${LANGUAGE[lang] || 'English'}. Only facts from the dialogs — never invent. Contacts are hidden as [phone], [email], [nick].`;

/**
 * Разбор ИИ: { total, counts: { request, left, talking, other }, reasons: [{ reason, count }], botIssues, advice,
 * verdicts: [{ key, upto, outcome, cause, reason, botError }], usd }.
 * Нет диалогов — total 0 (ИИ не зовём). Ошибка ИИ — исключение AiError (код ai_no_key, ai_limit…).
 */
export async function analyzeDialogs(win, dialogs, requests) {
  const items = dialogsText(win, dialogs, requests);
  const empty = { total: 0, counts: {}, reasons: [], botIssues: [], advice: [], verdicts: [], usd: 0 };
  if (!items.length) return empty;
  const period = win.kind === 'week' ? 'one week' : win.kind === 'manual' ? 'the selected period' : 'one day';
  const content = [{ type: 'text', text: `Conversations of ${period} (${items.length} dialogs):\n\n${items.map((x) => x.text).join('\n\n')}` }];
  const { result, usd } = await askStructured({ system: system(groupLang), content, schema: SCHEMA, purpose: 'daily_report', effort: 'medium' });
  const counts = { request: 0, left: 0, talking: 0, other: 0 };
  const seen = new Set();
  const clean = (s, max) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max);
  // Вердикт по каждому диалогу — для вкладки «💬 Диалоги» (dialogs.js хранит последний)
  const verdicts = [];
  for (const d of Array.isArray(result?.dialogs) ? result.dialogs : []) {
    if (!Number.isInteger(d?.n) || d.n < 1 || d.n > items.length || seen.has(d.n) || !OUTCOMES.includes(d.outcome)) continue;
    seen.add(d.n);
    counts[d.outcome]++;
    const item = items[d.n - 1];
    if (!item.key) continue;
    verdicts.push({
      key: item.key, upto: item.upto, outcome: d.outcome,
      cause: d.outcome === 'left' ? (CAUSES.includes(d.cause) ? d.cause : 'unknown') : '',
      reason: clean(d.reason, 200), botError: clean(d.botError, 300)
    });
  }
  return {
    total: items.length,
    counts,
    reasons: (Array.isArray(result?.reasons) ? result.reasons : [])
      .map((r) => ({ reason: clean(r?.reason, 160), count: Math.max(1, Number(r?.count) || 1) })).filter((r) => r.reason).slice(0, 6),
    botIssues: (Array.isArray(result?.botIssues) ? result.botIssues : []).map((s) => clean(s, 300)).filter(Boolean).slice(0, 3),
    advice: (Array.isArray(result?.advice) ? result.advice : []).map((s) => clean(s, 300)).filter(Boolean).slice(0, 2),
    verdicts,
    usd
  };
}
