/**
 * ============================================================================
 * Справка ИИ-агенту о его команде — «🏛 Совет ИИ-агентов» (решение владельца, 11.12)
 * ============================================================================
 * Руководитель должен знать, кто у него в отделе и как каждый работает, — чтобы владелец
 * спрашивал руководителя, а не ходил выяснять к каждому боту.
 *   - teamBrief(dept, win) — подчинённые боты: как работают (словами), включены ли, модель и
 *     глубина, «Дополнения от админа», что сделали за период (из журнала действий) и свои цифры
 *     бота; люди отдела: роль, статус, есть ли вход и привязан ли WhatsApp (без телефонов и почт).
 *   - teamJournalTool — инструмент агента «team_journal»: действия команды за любой день или
 *     диапазон (до 31 дня, не больше 120 действий), без клиентов и текстов переписки.
 * Кто чей:
 *   Маркетолог — получает отчёт Консультанта ① (подчиняется он Продажнику);
 *   Продажник — Консультант ① и Охранник ⚙;
 *   Казначей — Счетовод ④;  Кадровик — Сканер ② и Наставник ③ (ими пользуются все отделы);
 *   Механик — Инспектор ⑤;  Логист — Диспетчер ⑥;
 *   Наблюдатель ⚙ — общий (читает группы WhatsApp для всех, подчиняется админу): его видят
 *   Казначей, Механик и Логист — их цифры идут из групп.
 * ============================================================================
 */

import * as db from './db.js';
import { allStaff, getRole, ADMIN_ROLE, aiRolePerms, AI_DOCS_ROLE, AI_LEDGER_ROLE, AI_INSPECTOR_ROLE, AI_DISPATCHER_ROLE, AI_ANALYST_ROLE, AI_ROLE } from './access.js';
import { aiBotSettings, aiAllowed, aiBotModel } from './itSettings.js';
import { AI_STAFF, deptOfRole, aiStatusOf } from './team.js';
import { botAdditions } from './teamJobs.js';
import { journalEvents } from './teamJournal.js';
import { observerStatus } from './journal/observer.js';
import { observerAccuracy } from './analystObserver.js';
import { guardSettings } from './botGuard.js';
import { betaTool } from '@anthropic-ai/sdk/helpers/beta/json-schema';

const DAY_MS = 86400000;
const MAX_DAYS = 31;
const MAX_EVENTS = 120;

const NAME = {
  client: 'Consultant ①', docs: 'Scanner ②', assistant: 'Mentor ③', ledger: 'Accountant-bot ④',
  inspector: 'Inspector ⑤', dispatcher: 'Dispatcher ⑥', analyst: 'Analyst ⑦', guard: 'Guard ⚙', observer: 'Observer ⚙'
};

// Как работает каждый (для ИИ — по-английски; люди видят то же в карточке «Персонала»)
const HOW = {
  client: 'AI bot. Talks to clients in the company WhatsApp and Telegram bots 24/7: prices, free vehicles, delivery; shows 2–3 models with photos; collects dates, place and contact and sends a request to managers («Заявки» and the requests group). Follows the owner\'s «🎯 Sales technique»: answers most questions itself, hands a chat to a manager at once only when the client asks for a person, about a current rental or booking, or with a complaint; otherwise asks the client first. Bargaining clients become a request marked «💸 Торг». Writes only to clients who wrote first. Every evening AI reviews its dialogs: why people left without a request («Диалоги»).',
  guard: 'Script, no AI. Watches client chats with Consultant ①: too many messages per hour or per day, the same question again and again, bot-like or prompt-injection attempts. Polite short words («thank you», «ok») and a long message alone are fine. Then it holds the chat (the bot stops answering) and alerts the owner and admin, who release it (the bot answers what it missed) or block it for a day, week or month. No decision in 15 minutes and no sign of an attack — the client\'s question goes to the manager and to the office board.',
  docs: 'AI bot. Reads photos when staff press «Распознать»: passports, licences, contracts, expense receipts in «＋ Операция» and contracts, and pre-fills the fields — a person always checks and confirms. Also translates chats and the knowledge base. Used by every department.',
  assistant: 'AI bot. The staff helper in the portal (the ✨ button or the bar at the bottom): explains the portal and company rules, answers questions, can prepare an action that the employee confirms. Sees only what the asking employee may see.',
  ledger: 'AI bot. Reads every message of the work WhatsApp group, photos of receipts and transfers with a sum, and the accountant\'s report, and finds money: payments, deposits, expenses. Puts them into «Финансы» for reconciliation; doubtful ones wait for a person.',
  inspector: 'AI bot (mostly rules). Checks every vehicle: tax and insurance expiry; mileage from group reports and portal operations (writes the highest value into the vehicle card itself and warns on anomalies); damage words in return reports (AI reads them). Gives the mechanic a list in «🔧 Сервис».',
  dispatcher: 'AI bot (mostly rules). Builds the «🚚 Логистика» report from the work group and the portal, per courier and day: trips (issue, return and swap reports in the group and the same operations in the portal; a report line «Courier: name» / «Кто вёз» credits the courier who drove, otherwise the author of the report), shift marks «пришёл»/«ушёл», hours, overtime by the «⚙ Правила», trips outside working hours, reports without photos. Its AI reads courier messages the portal did not understand («задержусь», «еду на Карон»), only from the last 2 days. A courier is anyone whose role in «Доступы» belongs to Logistics; group messages are matched to him by the WhatsApp number in his card (or the same name) — without that his reports and marks are not counted, and a trip reported by someone else without a «Courier:» line counts as «unassigned».',
  analyst: 'AI bot (mostly rules). Reconciles the portal, the work WhatsApp group and Avtoprokat (WS) for every department. When sure (confidence not below the threshold, 90 by default) it acts itself and writes it to its journal with «Отменить»: links a booking or rental made outside a request to the open request (same model and dates, plate and dates, name plus model or dates; several open requests of one client — the latest one, the rest it offers to merge), marks «Верно: портал» when the group or a portal action and Avtoprokat differ for 3 working hours and Avtoprokat did not change after that, fills empty vehicle card fields (VIN, colour, mileage from contracts and returns, year from Avtoprokat). «Not in Avtoprokat», «Not in the portal fleet» and «Different model» warnings: it never edits cards itself — it looks for the vehicle in work group messages (by plate, without a plate by model), portal events and Avtoprokat and asks the owner with a conclusion (in use — enter in Avtoprokat, same vehicle under another plate, add the card, vehicle gone — archive). When not sure it asks the owner and admin (⚠ and the «🔎 Аналитик» tab). It learns: keeps accuracy per rule and a rule that people often correct loses 15 points. It also checks the Observer: 4 times a day (11:00, 14:00, 17:00, 20:00) its AI compares the Observer\'s records of work group messages of the last 2 days (kind, plates, dates) with the message text and fixes a wrong record when sure, otherwise asks the owner; records a person fixed it never touches. It never deletes, changes sums or what people entered, cancels bookings or writes to clients. A trial mode (plan only) can be switched on by the owner or admin. Also lists what is missing in vehicle cards.',
  observer: 'Script, no AI. The company\'s reader of the WhatsApp groups: it reads the work group and the accountant group (never writes) and passes every message, photo and edit to the portal. If it is offline, every number that comes from the groups stops updating. It is a program and can misread a report (wrong vehicle, wrong kind, wrong dates), so it belongs to the HR Officer: 4 times a day (11:00, 14:00, 17:00, 20:00) Analyst ⑦ compares its records of the last 2 days with the message text and fixes them (sure at 90 % or more) or asks the owner. Its accuracy (right / fixed records) is in its card; below 90 % for a week the HR Officer asks the admin to fix the reading rules.'
};

const MINE = {
  mkt: [['client', 'reports_to_you']],
  sales: [['client', 'subordinate'], ['guard', 'subordinate']],
  fin: [['ledger', 'subordinate'], ['observer', 'shared']],
  hr: [['docs', 'subordinate'], ['assistant', 'subordinate'], ['analyst', 'subordinate'], ['observer', 'subordinate']],
  svc: [['inspector', 'subordinate'], ['observer', 'shared']],
  log: [['dispatcher', 'subordinate'], ['observer', 'shared']]
};
// Люди отдела: Маркетологу — внештатные агенты уже в его цифрах, Кадровику — все люди в «Показателях»
const PEOPLE = { sales: true, fin: true, svc: true, log: true };

// Какие задачи у бота включены в «Доступах» (роль бота)
const ROLE_OF = { client: AI_ROLE, docs: AI_DOCS_ROLE, ledger: AI_LEDGER_ROLE, inspector: AI_INSPECTOR_ROLE, dispatcher: AI_DISPATCHER_ROLE, analyst: AI_ANALYST_ROLE };

let Q = null;
const q = () => Q || (Q = {
  notes: db.raw.prepare('SELECT status, relevant, COUNT(*) n FROM dispatcher_notes WHERE at > ? AND at <= ? GROUP BY status, relevant'),
  groupMsgs: db.raw.prepare("SELECT COUNT(*) n FROM wa_messages WHERE ts > ? AND ts <= ? AND status != 'ignored'"),
  guard: db.raw.prepare('SELECT action, COUNT(*) n FROM bot_guard_log WHERE at > ? AND at <= ? GROUP BY action'),
  analyst: db.raw.prepare("SELECT state, COUNT(*) n FROM analyst_actions WHERE applied_at > ? AND applied_at <= ? GROUP BY state"),
  analystPlan: db.raw.prepare("SELECT COUNT(*) n FROM analyst_actions WHERE state = 'planned'"),
  analystHyps: db.raw.prepare("SELECT COUNT(*) n FROM analyst_hypotheses WHERE state = 'open'")
});

const iso = (ms) => new Date(ms).toISOString();
const usd = (n) => Math.round((Number(n) || 0) * 1000) / 1000;

/** Что бот сделал за период: действия по типам, задачи ИИ по видам, расход, последнее действие */
function workOf(actor, events) {
  const mine = events.filter((e) => e.actor === actor);
  const byType = {};
  const tasks = {};
  let spent = 0;
  for (const e of mine) {
    byType[e.type] = (byType[e.type] || 0) + 1;
    if (e.type === 'ai_task') {
      tasks[e.purpose] = (tasks[e.purpose] || 0) + (Number(e.n) || 1);
      spent += Number(e.usd) || 0;
    }
  }
  return { actions: mine.length, byType, ...(Object.keys(tasks).length ? { aiTasks: tasks } : {}), aiUsd: usd(spent), lastAt: mine[0]?.at || null };
}

/** Свои цифры бота за период (то, чего нет в журнале) */
function numbersOf(id, win, now) {
  const a = [iso(win.from), iso(Math.min(win.to, now))];
  try {
    if (id === 'dispatcher') {
      const out = { courierMessagesRead: 0, relevant: 0, waiting: 0, failed: 0 };
      for (const r of q().notes.all(...a)) {
        if (r.status === 'done') { out.courierMessagesRead += r.n; if (r.relevant) out.relevant += r.n; }
        if (r.status === 'queued') out.waiting += r.n;
        if (r.status === 'failed') out.failed += r.n;
      }
      return out;
    }
    if (id === 'analyst') {
      const out = { done: 0, undone: 0, planned: 0, openQuestions: 0 };
      for (const r of q().analyst.all(...a)) { if (r.state === 'applied') out.done += r.n; if (r.state === 'undone') out.undone += r.n; }
      out.planned = q().analystPlan.get()?.n || 0;
      out.openQuestions = q().analystHyps.get()?.n || 0;
      return out;
    }
    if (id === 'guard') {
      const out = { held: 0, released: 0, blocked: 0, passedToManager: 0 };
      for (const r of q().guard.all(...a)) {
        if (r.action === 'held') out.held += r.n;
        else if (r.action === 'release') out.released += r.n;
        else if (r.action === 'asked') out.passedToManager += r.n;
        else out.blocked += r.n;
      }
      return out;
    }
    if (id === 'observer') {
      const s = observerStatus(now);
      return { online: s.connected, link: s.link, lastMessageAt: s.lastMessageAt || null, messagesToday: s.today ?? null,
        groupMessagesInPeriod: q().groupMsgs.get(...a).n, unreadableKinds: Array.isArray(s.unreadable) ? s.unreadable.length : 0,
        accuracyChecks: observerAccuracy(...a) };
    }
  } catch (err) {
    console.error(`Team brief numbers ${id} failed:`, err.message);
  }
  return null;
}

/** Включённые задачи бота (роль бота в «Доступах»): { задача: on/none } или разделы, которые он видит */
function tasksOf(id) {
  const role = ROLE_OF[id];
  if (!role) return null;
  try { return aiRolePerms(role); } catch { return null; }
}

/** Карточка одного подчинённого */
function botBrief(id, relation, events, win, now) {
  const def = AI_STAFF.find((x) => x.id === id);
  const status = def ? aiStatusOf(def) : 'active';
  const base = { name: NAME[id], type: def?.kind === 'script' ? 'script' : 'ai_bot', relation, status, how: HOW[id] };
  if (def?.kind === 'script') {
    if (id === 'guard') base.on = guardSettings().on;
    return { ...base, work: workOf(`script:${id}`, events), numbers: numbersOf(id, win, now) };
  }
  const s = aiBotSettings(def.bot);
  const allowed = aiAllowed(def.bot);
  const additions = botAdditions(id);
  return {
    ...base,
    on: s.on, ready: allowed.ok, blockedBy: allowed.ok ? null : allowed.code,
    model: aiBotModel(def.bot), depth: s.depth || 'as_designed',
    tasks: tasksOf(id),
    ...(additions ? { adminAdditions: additions } : {}),
    work: workOf(`ai:${id}`, events),
    numbers: numbersOf(id, win, now)
  };
}

/** Люди отдела: роль, статус, есть ли вход и WhatsApp — без телефонов и почт */
function peopleOf(dept) {
  return allStaff().filter((s) => deptOfRole(s.roleId) === dept).map((s) => ({
    name: s.name || '(no name)',
    role: s.roleId === ADMIN_ROLE ? 'admin' : getRole(s.roleId)?.name || s.roleId,
    status: s.active === false ? 'access_off' : s.workStatus || 'active',
    portalLogin: Boolean(s.connected),
    // Без номера WhatsApp в карточке отчёты и отметки в группе узнаются только по имени
    whatsappInCard: Boolean(String(s.whatsapp || '').replace(/\D/g, ''))
  }));
}

/** Справка агенту о его команде за период win ({ from, to } мс) */
export async function teamBrief(dept, win, now = Date.now()) {
  const list = MINE[dept] || [];
  let events = [];
  try { events = await journalEvents(win.from - 1, Math.min(win.to, now)); } catch (err) { console.error('Team brief journal failed:', err.message); }
  const team = list.map(([id, relation]) => botBrief(id, relation, events, win, now));
  return { team, ...(PEOPLE[dept] ? { people: peopleOf(dept) } : {}) };
}

/* ------------------------------------------------------------ Журнал команды (инструмент) */

// Чьи действия видит агент: его боты и люди его отдела (Кадровик — всех людей)
function actorsOf(dept) {
  const bots = new Set((MINE[dept] || []).map(([id]) => (['guard', 'observer'].includes(id) ? `script:${id}` : `ai:${id}`)));
  const names = new Map();
  for (const s of allStaff()) if (dept === 'hr' || deptOfRole(s.roleId) === dept) names.set(`p:${s.id}`, s.name || '(no name)');
  for (const k of bots) names.set(k, NAME[k.split(':')[1]]);
  return names;
}

// Только эти поля — без клиентов, телефонов и текстов
const FIELDS = ['type', 'kind', 'action', 'purpose', 'channel', 'requestId', 'taskId', 'jobId', 'n', 'reason', 'docNumber', 'stage'];

const dayOk = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));

/**
 * Инструмент агента: действия его команды за день или диапазон.
 * canPlate — видит ли агент «Парк» (тогда с госномерами), canMoney — «Финансы» (тогда с расходом ИИ)
 */
export function teamJournalTool(dept, { canPlate = false, canMoney = false, now = Date.now(), bangkokDay } = {}) {
  return betaTool({
    name: 'team_journal',
    description: `Actions of your team for any past day or range (up to ${MAX_DAYS} days): your bots and the people of your department${dept === 'hr' ? ' (for you: all people)' : ''}. Newest first, at most ${MAX_EVENTS}. Use it to see what exactly a subordinate did and when. No client data in it.`,
    inputSchema: { type: 'object', properties: {
      from: { type: 'string', description: 'First day YYYY-MM-DD (Phuket time)' },
      to: { type: 'string', description: 'Last day YYYY-MM-DD (Phuket time); same as from for one day' },
      who: { type: 'string', description: 'Optional: one name from your team (as in your team brief)' }
    }, required: ['from', 'to'], additionalProperties: false },
    run: async ({ from, to, who }) => {
      if (!dayOk(from) || !dayOk(to) || from > to || to > bangkokDay(now)) return JSON.stringify({ error: 'bad_period', detail: 'YYYY-MM-DD, from ≤ to, not in the future' });
      const fromMs = Date.parse(`${from}T00:00:00+07:00`);
      const toMs = Math.min(Date.parse(`${to}T00:00:00+07:00`) + DAY_MS, now);
      if ((toMs - fromMs) / DAY_MS > MAX_DAYS) return JSON.stringify({ error: 'too_long', detail: `At most ${MAX_DAYS} days` });
      const names = actorsOf(dept);
      const want = String(who || '').trim().toLowerCase();
      let list = [];
      try {
        list = (await journalEvents(fromMs - 1, toMs)).filter((e) => names.has(e.actor) && (!want || names.get(e.actor).toLowerCase().includes(want)));
      } catch (err) {
        return JSON.stringify({ error: 'failed', detail: err.message });
      }
      const events = list.slice(0, MAX_EVENTS).map((e) => {
        const out = { at: e.at, who: names.get(e.actor) };
        for (const k of FIELDS) if (e[k] !== undefined && e[k] !== null && e[k] !== '') out[k] = e[k];
        if (canPlate && e.plate) out.plate = e.plate;
        if (canMoney && e.usd) out.aiUsd = e.usd;
        return out;
      });
      return JSON.stringify({ from, to, total: list.length, shown: events.length, events });
    }
  });
}
