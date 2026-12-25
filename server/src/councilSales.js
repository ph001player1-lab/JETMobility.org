/**
 * ============================================================================
 * Продажник в «Совете»: переписка заявки и правила проверки «нужен ли ответ»
 * ============================================================================
 * Владелец или админ спрашивают Продажника «почему бот решил, что по заявке #72 ответ нужен?».
 * Чтобы ответить по делу, у него два инструмента (только у Продажника и только если роли агента
 * открыты «Заявки»):
 *   request_chat — заявка по номеру: этап, модель, даты, кто ведёт, отметка 📱; конец переписки без
 *     телефонов и ников (имя клиента не даём); что решала ИИ-проверка перед напоминанием в группу
 *     и почему; правила проверки сейчас (основа из программы + «Когда ответ не нужен» из карточки ①).
 *   propose_reply_rules — предложить новый текст «Когда ответ клиенту не нужен». Ничего не меняет:
 *     в карточке Консультанта ① появляется «💡 Продажник предлагает…» с кнопками «Применить» и
 *     «Отклонить» (решают владелец и админ, teamJobs.js decideProposal).
 *   sales_technique — текущая «🎯 Техника продаж» Консультанта ①, передачи менеджеру за 7 и 30 дней,
 *     вопросы, на которые бот не знал ответа.
 *   propose_sales_technique — предложить правку техники («💡 Продажник предлагает…», «Принять» /
 *     «Отклонить» в карточке Консультанта). Так же раз в неделю сам (salesReview.js).
 * ============================================================================
 */
import { betaTool } from '@anthropic-ai/sdk/helpers/beta/json-schema';
import * as db from './db.js';
import { can } from './roles.js';
import { chatForRequest, messagesOf } from './botChats.js';
import { chatTail } from './ai/replyCheck.js';
import { dealContext, dealOf } from './requestDeals.js';
import { directOf } from './requestDirect.js';
import { botAdditions, openProposal, proposeJob } from './teamJobs.js';
import { salesText, openSalesProposal, proposeSales } from './botSales.js';
import { handoffStats, unknownQuestions } from './botHandoff.js';
import { maskContacts } from './reportAi.js';

const json = (v) => JSON.stringify(v);
const q = {
  request: db.raw.prepare('SELECT * FROM requests WHERE id = ?'),
  chat: db.raw.prepare('SELECT no_reply_at, no_reply_by, no_reply_note FROM bot_chats WHERE chat_key = ?'),
  checks: db.raw.prepare('SELECT at, needs_reply, moved, reason FROM reply_checks WHERE request_id = ? ORDER BY id DESC LIMIT 10')
};

// Основа проверки словами (сама — в ai/replyCheck.js); агент объясняет по ней, а предлагает только дополнения
const BASE_RULES = `Base rules (in the program, not editable): the check runs when the person leading the request has not answered for 30 working minutes. It reads the end of the chat (a short Sonnet check).
• No reply needed ONLY if the client clearly closes the talk for now: thanks, agreement, "I'll write when we decide", "I'll think", goodbye.
• Reply needed if the client asks anything, asks for an action (book, send, hold, confirm, call), gives new details staff must act on, complains — or the check is not sure.
• If staff moved the talk to another messenger, a personal number or a call, the request gets the 📱 mark and the group is not told.
• If the AI is unavailable, the group is told without the check.`;

const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };

/** Инструменты Продажника (пусто — не Продажник или «Заявки» закрыты его роли) */
export function salesTools(agent, staff, person) {
  if (agent.id !== 'head_sales' || !can(staff, 'requests.view')) return [];
  return [
    betaTool({
      name: 'request_chat',
      description: 'One client request by its number (#72 → 72): stage, model, dates, who leads it, whether staff talks from a personal number (📱); the last messages of its chat (phones and nicks removed); what the AI reply check decided before the «client waits for an answer» group reminder and why; and the current rules of that check. Use it to explain why the bot or the check acted as it did.',
      inputSchema: { type: 'object', properties: { request: { type: 'integer', description: 'Request number' } }, required: ['request'], additionalProperties: false },
      run: async ({ request }) => {
        const r = q.request.get(Number(request) || 0);
        if (!r || r.channel === 'test') return json({ error: 'not_found' });
        let deal = null;
        try { deal = dealOf(r, await dealContext()); } catch { deal = null; }
        const chat = chatForRequest(r);
        const c = chat ? q.chat.get(chat.chat_key) : null;
        const note = c?.no_reply_note ? parse(c.no_reply_note) : null;
        const direct = directOf(r.id);
        return json({
          request: {
            number: r.id, created: r.created_at, channel: r.channel, status: r.status, stage: deal?.stage || null,
            model: r.model || null, from: r.date_from || null, to: r.date_to || null,
            leads: r.taken_by_name || null, takenAt: r.taken_at || null,
            personalNumber: direct ? direct.channel : null,
            booking: deal?.booking ? { vehicle: deal.booking.vehicle, from: deal.booking.from, to: deal.booking.to, state: deal.booking.state } : null,
            linked: deal?.linked ? { kind: deal.linked.kind, vehicle: deal.linked.vehicle, from: deal.linked.from, to: deal.linked.to } : null
          },
          chat: chat ? chatTail(messagesOf(chat.chat_key, 60), 60) : null,
          noReplyMark: c?.no_reply_at ? { at: c.no_reply_at, byAiCheck: c.no_reply_by === '@ai', reason: note?.ru || note?.en || null } : null,
          replyChecks: q.checks.all(r.id).map((x) => ({ at: x.at, decided: x.needs_reply == null ? 'AI unavailable — group told' : x.moved ? `moved to ${x.moved}` : x.needs_reply ? 'reply needed — group told' : 'no reply needed', reason: x.reason || null })),
          rules: { base: BASE_RULES, additions: botAdditions('client') || '(none yet)', openProposal: openProposal('client')?.text || null }
        });
      }
    }),
    betaTool({
      name: 'propose_reply_rules',
      description: 'Propose a new text for «When the client needs no reply» — the admin additions to the reply check of bot ① Консультант. The text REPLACES the current additions, so keep the lines that still apply. Write it in Russian, plain short lines. Nothing changes until the owner or admin presses «Применить» in the bot card. Use it only when the person asks to fix or improve the rules.',
      inputSchema: { type: 'object', properties: {
        text: { type: 'string', description: 'The full new additions text (Russian, up to 2000 characters)' },
        reason: { type: 'string', description: 'Why, one line in Russian' }
      }, required: ['text', 'reason'], additionalProperties: false },
      run: async ({ text, reason }) => {
        try {
          const p = proposeJob('client', { text, reason, byAgent: agent.id, askedBy: person?.email || null });
          return json({ ok: true, proposal: p.id, note: 'Shown in «Персонал» → Консультант ① → «Должностная инструкция» with «Применить» / «Отклонить».' });
        } catch (err) {
          return json({ error: err.code || 'failed' });
        }
      }
    }),
    betaTool({
      name: 'sales_technique',
      description: 'The current «🎯 Sales technique» of bot ① Консультант (how it leads clients to a booking and when it calls a manager), hand-overs to managers for the last 7 and 30 days by reason and the client questions the bot could not answer. Use it before discussing or proposing technique changes.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      run: async () => {
        const now = Date.now();
        const since = (days) => new Date(now - days * 86400000).toISOString();
        return json({
          technique: salesText(),
          openProposal: openSalesProposal()?.text || null,
          handoffs: { last7days: handoffStats(since(7)), last30days: handoffStats(since(30)) },
          unknownQuestions: unknownQuestions(since(30), 30).map((u) => ({ at: u.at, question: maskContacts(u.question).slice(0, 200) }))
        });
      }
    }),
    betaTool({
      name: 'propose_sales_technique',
      description: 'Propose a new «🎯 Sales technique» text for bot ① Консультант. The text REPLACES the whole technique, so keep what still works and edit only what the data shows. Russian, plain short lines, up to 6000 characters; never invent prices, discounts or rules. Nothing changes until the owner or admin presses «Принять» in the bot card. Use it when the person asks to improve the technique.',
      inputSchema: { type: 'object', properties: {
        text: { type: 'string', description: 'The full new technique (Russian)' },
        reason: { type: 'string', description: 'What you saw and what you changed, 1–3 short lines in Russian' }
      }, required: ['text', 'reason'], additionalProperties: false },
      run: async ({ text, reason }) => {
        try {
          const p = proposeSales({ text, reason, byAgent: agent.id, askedBy: person?.email || null });
          if (!p) return json({ ok: false, note: 'Same as the current technique — nothing to propose.' });
          return json({ ok: true, proposal: p.id, note: 'Shown in «Персонал» → Консультант ① → «🎯 Техника продаж» with «Принять» / «Отклонить».' });
        } catch (err) {
          return json({ error: err.code || 'failed' });
        }
      }
    })
  ];
}
