/**
 * Еженедельный разбор Продажника (ИИ-агент отдела продаж) — «🎯 Техника продаж» Консультанта ①.
 *
 * По понедельникам после 11:00 (Пхукет) Продажник смотрит неделю: сколько разговоров дошло до
 * заявки и брони, когда бот звал менеджера и почему, на какие вопросы бот не знал ответа, чем
 * закончились разговоры (разбор «💬 Диалогов»). Если видно, что технику стоит поправить, он
 * предлагает новый текст — в карточке Консультанта появляется «💡 Продажник предлагает…» с
 * кнопками «Принять» и «Отклонить». Сам ничего не меняет (botSales.js proposeSales).
 *
 * Раз в неделю: неделя отмечается в настройке sales.review.week (день понедельника) — и когда
 * менять нечего, и когда данных мало. ИИ выключен или нет ключа — пробуем на следующий час.
 */
import * as db from './db.js';
import { askStructured, AiError } from './ai/claude.js';
import { aiAllowed } from './itSettings.js';
import { bangkokDay, BANGKOK_MS } from './util.js';
import { salesText, proposeSales, openSalesProposal } from './botSales.js';
import { unknownQuestions } from './botHandoff.js';
import { consultantPeriod } from './botsPortal.js';
import { maskContacts } from './reportAi.js';

const AGENT = 'head_sales';
const WEEK_KEY = 'sales.review.week';
const FROM_HOUR = 11;
/** Меньше разговоров за неделю — выводов не делаем */
const MIN_DIALOGS = 5;
const DAY_MS = 86400000;

const q = {
  verdicts: db.raw.prepare('SELECT outcome, cause, reason, bot_error FROM dialog_verdicts WHERE at >= ? ORDER BY at DESC LIMIT 200'),
  decided: db.raw.prepare(`SELECT reason, status, decided_at FROM job_proposals WHERE staff_id = 'bot:client:sales' AND status IN ('applied', 'rejected')
    ORDER BY id DESC LIMIT 3`)
};

const SCHEMA = {
  type: 'object',
  properties: {
    change: { type: 'boolean', description: 'true — the technique should change; false — it works, leave it' },
    text: { type: 'string', description: 'The full new technique text in Russian (empty when change is false)' },
    reason: { type: 'string', description: 'Russian, 2–4 short lines: what you saw in the numbers and what you changed' }
  },
  required: ['change', 'text', 'reason'],
  additionalProperties: false
};

const SYSTEM = `You are «Продажник», the AI head of sales of a car, scooter and motorbike rental company in Phuket.
Once a week you review how the client chat bot ① «Консультант» sold last week and decide whether its «Sales technique» text needs edits.
The goal of the technique: as many started conversations as possible end in a booking, and managers spend as little time per client as possible. Most questions the bot answers itself; it hands over to a manager right away only when the client asks for a person, asks about a current rental or booking, or complains (this is also enforced in code).

Rules:
- Change only what last week's data shows: low share of requests or bookings, many hand-overs of one kind, repeated questions the bot could not answer, typical reasons why clients left, bot mistakes from the dialog review.
- Keep the owner's structure, numbering and wording where they work. Edit, do not rewrite.
- Never invent prices, discounts, deposits, rules or facts about the fleet. A question the bot could not answer is usually missing company knowledge, not a technique problem: say so in reason instead of making up an answer.
- Never include client names, phones, nicks or chat quotes.
- If the numbers are too thin or nothing clearly needs to change, return change=false.
- Do not propose again what the owner rejected recently unless the numbers clearly changed.
- text: the whole new technique in Russian, plain short lines, up to 6000 characters. reason: Russian, 2–4 short lines for the owner.`;

/** Данные недели для запроса ИИ */
async function weekFacts(now) {
  const since = new Date(now - 7 * DAY_MS).toISOString();
  const week = await consultantPeriod(7, now);
  const month = await consultantPeriod(30, now);
  const verdicts = q.verdicts.all(since);
  const counts = {};
  for (const v of verdicts) {
    const k = `${v.outcome}${v.cause ? `/${v.cause}` : ''}`;
    counts[k] = (counts[k] || 0) + 1;
  }
  const clean = (s, max) => maskContacts(String(s || '')).replace(/\s+/g, ' ').trim().slice(0, max);
  return {
    week, month,
    unknownQuestions: unknownQuestions(since, 30).map((u) => clean(u.question, 200)),
    dialogOutcomes: counts,
    dialogReasons: verdicts.filter((v) => v.reason).slice(0, 30).map((v) => `${v.outcome}${v.cause ? `/${v.cause}` : ''}: ${clean(v.reason, 200)}`),
    botMistakes: verdicts.filter((v) => v.bot_error).slice(0, 15).map((v) => clean(v.bot_error, 200)),
    recentDecisions: q.decided.all().map((d) => ({ status: d.status, at: d.decided_at, reason: clean(d.reason, 300) }))
  };
}

/** Понедельник этой недели (день по Пхукету) */
export function weekOf(now = Date.now()) {
  const local = new Date(now + BANGKOK_MS);
  const back = (local.getUTCDay() + 6) % 7;
  return bangkokDay(now - back * DAY_MS);
}

/**
 * Разбор недели. Ответ: { state: 'proposed' | 'same' | 'thin', proposal? }.
 * Ошибка ИИ — исключение (AiError): неделю не отмечаем, попробуем позже.
 */
export async function reviewSales(now = Date.now(), { askedBy = null } = {}) {
  const facts = await weekFacts(now);
  if ((facts.week.dialogs || 0) < MIN_DIALOGS) return { state: 'thin', facts };
  const content = [{ type: 'text', text: `Current «Sales technique» text:\n\n${salesText()}\n\nLast week (and last 30 days for comparison), JSON:\n${JSON.stringify(facts, null, 1)}` }];
  const { result } = await askStructured({ system: SYSTEM, content, schema: SCHEMA, purpose: `agent_sales`, bot: AGENT, effort: 'medium' });
  if (!result?.change || !String(result.text || '').trim()) return { state: 'same', reason: String(result?.reason || '') };
  const proposal = proposeSales({ text: result.text, reason: result.reason, byAgent: AGENT, askedBy });
  return proposal ? { state: 'proposed', proposal } : { state: 'same', reason: String(result.reason || '') };
}

/** Пора ли разбирать: понедельник с 11:00 и неделя ещё не разобрана */
export function reviewDue(now = Date.now()) {
  const local = new Date(now + BANGKOK_MS);
  if (local.getUTCDay() !== 1 || local.getUTCHours() < FROM_HOUR) return false;
  return db.getSetting(WEEK_KEY) !== weekOf(now);
}

async function tick(now = Date.now()) {
  if (!reviewDue(now) || !aiAllowed(AGENT).ok) return;
  try {
    const r = await reviewSales(now);
    db.setSetting(WEEK_KEY, weekOf(now));
    console.log(`Sales review: ${r.state}${r.proposal ? ` (proposal ${r.proposal.id})` : ''}`);
  } catch (err) {
    // Ключ, лимит, выключенный агент — попробуем через час; другое — тоже, но с логом
    if (!(err instanceof AiError)) console.error('Sales review failed:', err.message);
  }
}

export function startSalesReview() {
  setInterval(() => { tick().catch((err) => console.error('Sales review tick failed:', err)); }, 60 * 60 * 1000).unref();
  // После перезапуска в понедельник — не ждать час
  setTimeout(() => { tick().catch(() => {}); }, 5 * 60 * 1000).unref();
}

export { openSalesProposal };
