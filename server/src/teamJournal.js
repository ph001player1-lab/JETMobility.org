/**
 * Журнал действий каждого сотрудника — людей, ИИ и скрипта (вкладка «👥 Персонал» → «📜 Журнал»).
 *
 * Ничего нового не записывает: собирает следы, которые разделы портала уже хранят, — статусы техники,
 * отчёты в группе, документы, деньги, заявки и их этапы, ответы клиентам, фото, задачи, сервис, «Парк»,
 * клиенты, «Доступы», тикеты; ответы бота клиентам, задачи ИИ (распознавание, переводы, Помощник);
 * остановки охранника и решения по ним.
 *
 * Кто сделал — ключ сотрудника: p:<id> — человек из «Доступов» (p:main0 — главный админ из настроек
 * сервера), ai:<id> — ИИ-сотрудник, script:guard — охранник. Имена клиентов, телефоны и тексты
 * переписок в журнал не попадают: только что сделано, номер заявки, госномер и сумма.
 */
import * as db from './db.js';
import { config } from './config.js';
import { allStaff } from './access.js';
import { staffIndex, eventsBetween } from './game.js';
import { aiBotOf } from './itSettings.js';
import { HttpError, sendJson } from './http.js';
import { roleOf } from './roles.js';
import { bangkokDay } from './util.js';
import { analystEvents } from './analyst.js';

const LIMIT = 1500;           // строк в ответе (самые новые)
const SOURCE_LIMIT = 5000;    // строк из одного источника
const MAX_DAYS = 92;
const DAY_MS = 86400000;

/** Запрос готовится при первом вызове; нет таблицы (модуль не загружен) — пусто */
function later(sql) {
  let stmt = null;
  return { all: (...args) => { try { stmt ||= db.raw.prepare(sql); return stmt.all(...args); } catch (err) { console.error('Team journal query failed:', err.message); return []; } } };
}

const q = {
  reqNotes: later(`SELECT id, request_id, at, by_email, by_name, kind FROM request_notes
    WHERE at > ? AND at <= ? AND kind IN ('comment', 'handover', 'decline', 'release', 'merge') ORDER BY at DESC LIMIT ?`),
  taskNotes: later(`SELECT id, task_id, at, by_email, by_name, kind FROM internal_notes
    WHERE at > ? AND at <= ? AND kind NOT IN ('edit', 'archive', 'restore') ORDER BY at DESC LIMIT ?`),
  svcNotes: later(`SELECT id, job_id, at, by_email, by_name, kind FROM service_job_notes
    WHERE at > ? AND at <= ? AND by_email IS NOT NULL AND kind NOT IN ('edit', 'auto', 'auto_done', 'auto_lost') ORDER BY at DESC LIMIT ?`),
  fleet: later(`SELECT id, at, "by" who, plate, action FROM fleet_log WHERE at > ? AND at <= ? AND "by" NOT LIKE 'auto%' ORDER BY at DESC LIMIT ?`),
  crm: later('SELECT id, at, "by" who, kind FROM crm_notes WHERE at > ? AND at <= ? ORDER BY at DESC LIMIT ?'),
  access: later('SELECT id, at, "by" who, action FROM access_log WHERE at > ? AND at <= ? ORDER BY at DESC LIMIT ?'),
  tickets: later('SELECT id, created_at at, author_email, author_name, kind FROM tickets WHERE created_at > ? AND created_at <= ? ORDER BY created_at DESC LIMIT ?'),
  guard: later('SELECT id, chat_key, at, action, reason, detail, by_name FROM bot_guard_log WHERE at > ? AND at <= ? ORDER BY at DESC LIMIT ?'),
  // ответы бота клиентам — пачкой: один чат за 10 минут
  botReplies: later(`SELECT MIN(id) id, chat_key, MAX(at) at, COUNT(*) n FROM bot_messages
    WHERE who = 'bot' AND at > ? AND at <= ? GROUP BY chat_key, substr(at, 1, 15) ORDER BY at DESC LIMIT ?`),
  botErrors: later(`SELECT MIN(id) id, MAX(at) at, COUNT(*) n FROM bot_ai_log
    WHERE ok = 0 AND at > ? AND at <= ? GROUP BY substr(at, 1, 15) ORDER BY at DESC LIMIT ?`),
  // задачи ИИ — пачкой: одна задача для одного сотрудника за 10 минут
  aiTasks: later(`SELECT MIN(id) id, purpose, by_email, MAX(at) at, COUNT(*) n, SUM(usd) usd FROM ai_usage
    WHERE at > ? AND at <= ? AND COALESCE(purpose, '') != 'client_bot' GROUP BY purpose, by_email, substr(at, 1, 15) ORDER BY at DESC LIMIT ?`),
  // Для «Игры»: пробег, который записал Инспектор ⑤, и ответы ИИ-агентов в «Совете» (batch — «Спросить всех»)
  kmAuto: later(`SELECT id, at, plate FROM fleet_log WHERE at > ? AND at <= ? AND "by" = 'ai:inspector' ORDER BY at DESC LIMIT ?`),
  council: later(`SELECT id, agent, at, batch FROM council_messages WHERE role = 'assistant' AND at > ? AND at <= ? ORDER BY at DESC LIMIT ?`)
};

const BOT_CHANNELS = new Set(['whatsapp', 'telegram', 'wa', 'tg', 'wabot']);
const channelOf = (key) => (String(key || '').startsWith('tg:') ? 'telegram' : 'whatsapp');
// К ИИ-сотруднику: ① — бот для клиентов, ② — распознавание и обработка, ③ — Помощник, ④ — Счетовод, ⑤ — Инспектор, ⑥ — Диспетчер
const AI_OF_BOT = { client: 'client', docs: 'docs', assistant: 'assistant', ledger: 'ledger', inspector: 'inspector', dispatcher: 'dispatcher', analyst: 'analyst',
  // ИИ-агенты: ответы в «🏛 Совете ИИ-агентов»
  head_mkt: 'head_mkt', head_sales: 'head_sales', head_fin: 'head_fin', head_hr: 'head_hr', head_svc: 'head_svc', head_log: 'head_log' };

/** Указатель сотрудников: все из «Доступов» (и выключенные — их прошлые дела) + главные админы */
export async function journalIndex() {
  const main = (config.staff.extraEmails || []).map((email, i) => ({ id: `main${i}`, email, name: '', whatsapp: '' }));
  return staffIndex([...allStaff(), ...main]);
}

/**
 * Все действия за (fromMs, toMs], самые новые первыми: [{ id, at, actor, type, ...поля }].
 * Действия, автора которых не нашли среди сотрудников, в журнал не попадают.
 */
export async function journalEvents(fromMs, toMs) {
  const idx = await journalIndex();
  const a = [new Date(fromMs).toISOString(), new Date(toMs).toISOString(), SOURCE_LIMIT];
  const person = (email, name) => { const s = idx.byWho(email, name); return s ? `p:${s.id}` : null; };
  const out = [];
  const push = (actor, e) => { if (actor) out.push({ ...e, actor }); };

  // Что уже видно в ленте «Игры»: статусы, группа, документы, деньги, заявки, фото, ответы, этапы, проверки
  for (const e of eventsBetween(idx, fromMs, toMs, SOURCE_LIMIT)) {
    const { staffId, who, ...rest } = e;
    if (e.type === 'request') {
      // Заявку из переписки оформил бот для клиентов; с сайта, от агента — не сотрудник
      if (BOT_CHANNELS.has(String(e.channel || '').toLowerCase())) push('ai:client', { id: e.id, at: e.at, type: 'bot_request', requestId: e.requestId, channel: /tele|tg/i.test(e.channel) ? 'telegram' : 'whatsapp' });
      continue;
    }
    if (['commission', 'post', 'chat'].includes(e.type) || staffId === null || staffId === undefined) continue;
    push(`p:${staffId}`, rest);
  }
  for (const r of q.reqNotes.all(...a)) push(person(r.by_email, r.by_name), { id: `rn${r.id}`, at: r.at, type: 'req_note', kind: r.kind, requestId: r.request_id });
  for (const r of q.taskNotes.all(...a)) push(person(r.by_email, r.by_name), { id: `tn${r.id}`, at: r.at, type: 'task', kind: r.kind, taskId: r.task_id });
  for (const r of q.svcNotes.all(...a)) push(person(r.by_email, r.by_name), { id: `sn${r.id}`, at: r.at, type: 'svc', kind: r.kind, jobId: r.job_id });
  for (const r of q.fleet.all(...a)) {
    // Пробег из отчётов группы в карточку записал Инспектор ⑤
    if (r.who === 'ai:inspector') push('ai:inspector', { id: `fl${r.id}`, at: r.at, type: 'km_auto', plate: r.plate || null });
    else push(person(r.who, r.who), { id: `fl${r.id}`, at: r.at, type: 'fleet', action: r.action, plate: r.plate || null });
  }
  for (const r of q.crm.all(...a)) push(person(r.who, r.who), { id: `cn${r.id}`, at: r.at, type: 'crm', kind: r.kind === 'note' ? 'note' : 'edit' });
  for (const r of q.access.all(...a)) push(person(r.who, r.who), { id: `al${r.id}`, at: r.at, type: 'access', action: r.action });
  for (const r of q.tickets.all(...a)) push(person(r.author_email, r.author_name), { id: `tk${r.id}`, at: r.at, type: 'ticket', kind: r.kind });
  for (const r of q.guard.all(...a)) {
    // Остановил охранник (скрипт); пропустил или заблокировал — владелец или админ.
    // Подробность — только число (сколько сообщений, знаков): текст клиента в журнал не идёт
    const d = /^\d+$/.test(String(r.detail || '')) ? r.detail : '';
    if (r.action === 'asked') push('script:guard', { id: `gl${r.id}`, at: r.at, type: 'guard_asked', channel: channelOf(r.chat_key), requestId: Number(r.detail) || null });
    else if (r.action === 'held') push('script:guard', { id: `gl${r.id}`, at: r.at, type: 'guard_held', reason: r.reason, d, channel: channelOf(r.chat_key) });
    else push(person(null, r.by_name), { id: `gl${r.id}`, at: r.at, type: 'guard_decide', action: r.action, channel: channelOf(r.chat_key) });
  }
  for (const r of q.botReplies.all(...a)) push('ai:client', { id: `br${r.id}`, at: r.at, type: 'bot_reply', channel: channelOf(r.chat_key), n: r.n });
  for (const r of q.botErrors.all(...a)) push('ai:client', { id: `be${r.id}`, at: r.at, type: 'ai_error', n: r.n });
  // Аналитик ⑦: что сделал сам (привязал, «Верно: портал», заполнил поле) — с отменой
  for (const r of analystEvents(a[0], a[1], SOURCE_LIMIT)) push('ai:analyst', { id: r.id, at: r.at, type: 'analyst', kind: r.kind, rule: r.rule, ...(r.undone ? { undone: true } : {}) });
  for (const r of q.aiTasks.all(...a)) {
    const bot = aiBotOf(r.purpose || '');
    if (!bot) continue; // «Проверить ИИ» — не работа бота
    const ai = AI_OF_BOT[bot] || 'docs';
    const forWho = person(r.by_email, null);
    push(`ai:${ai}`, { id: `ai${r.id}`, at: r.at, type: 'ai_task', purpose: r.purpose || 'other', n: r.n, usd: Math.round((r.usd || 0) * 1000) / 1000, ...(forWho ? { for: forWho } : {}) });
  }
  return out.sort((x, y) => String(y.at).localeCompare(String(x.at)));
}

/**
 * Действия ИИ-сотрудников и скрипт-ботов для «Игры» за (fromMs, toMs], новые первыми:
 * [{ id, at, type: 'robot', robot, act, channel?, plate?, forId?, batch? }]. Только факты из тех же
 * записей, что и журнал «Персонала»: нет записи — робот стоит на месте. Текстов и имён клиентов нет.
 * act: reply / error (Консультант), held / released / blocked (Охранник), km (Инспектор записал пробег),
 * task (Сканер, Наставник, Счетовод, Диспетчер, Инспектор: forId — для кого из сотрудников), council (ИИ-агент ответил в «Совете»)
 */
export async function robotEvents(fromMs, toMs, limit = 300) {
  const idx = await journalIndex();
  const a = [new Date(fromMs).toISOString(), new Date(toMs).toISOString(), limit];
  const out = [];
  const add = (robot, e) => out.push({ type: 'robot', robot, ...e });
  for (const r of q.botReplies.all(...a)) add('client', { id: `br${r.id}`, at: r.at, act: 'reply', channel: channelOf(r.chat_key) });
  for (const r of q.botErrors.all(...a)) add('client', { id: `be${r.id}`, at: r.at, act: 'error' });
  for (const r of q.guard.all(...a)) add('guard', { id: `gl${r.id}`, at: r.at, act: r.action === 'held' || r.action === 'asked' ? 'held' : r.action === 'release' ? 'released' : 'blocked' });
  for (const r of q.kmAuto.all(...a)) add('inspector', { id: `fl${r.id}`, at: r.at, act: 'km', plate: r.plate || null });
  for (const r of analystEvents(a[0], a[1], limit)) add('analyst', { id: r.id, at: r.at, act: 'task' });
  for (const r of q.aiTasks.all(...a)) {
    const bot = aiBotOf(r.purpose || '');
    if (!bot) continue;
    const robot = AI_OF_BOT[bot] || 'docs';
    // Ответы ИИ-агентов — по сообщениям «Совета» (там видно и «Спросить всех»)
    if (robot.startsWith('head_')) continue;
    const s = idx.byWho(r.by_email, null);
    add(robot, { id: `ai${r.id}`, at: r.at, act: 'task', ...(s ? { forId: s.id } : {}) });
  }
  for (const r of q.council.all(...a)) if (AI_OF_BOT[r.agent]) add(r.agent, { id: `cm${r.id}`, at: r.at, act: 'council', ...(r.batch ? { batch: r.batch } : {}) });
  return out.sort((x, y) => String(y.at).localeCompare(String(x.at)));
}

/** Период по дням Бангкока: from, to — YYYY-MM-DD; по умолчанию — сегодня */
export function journalRange(fromDay, toDay, now = Date.now()) {
  const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : null);
  const today = bangkokDay(now);
  const from = day(fromDay) || today;
  const to = day(toDay) || from;
  if (to < from) throw new HttpError(400, 'date_order');
  const fromMs = Date.parse(`${from}T00:00:00+07:00`);
  const toMs = Math.min(Date.parse(`${to}T00:00:00+07:00`) + DAY_MS, now);
  if ((toMs - fromMs) / DAY_MS > MAX_DAYS + 1) throw new HttpError(400, 'range_too_long');
  return { from, to, fromMs: fromMs - 1, toMs };
}

/**
 * Журнал за период: { from, to, events (новые сверху, не больше LIMIT), more, counts }.
 * who — ключ одного сотрудника (p:12, ai:client, script:guard); kind — person / ai / script.
 * counts — сколько действий у каждого за период (до фильтров), для списка «Кто».
 */
export async function teamJournal({ from, to, who = '', kind = '' } = {}, now = Date.now()) {
  const range = journalRange(from, to, now);
  const all = await journalEvents(range.fromMs, range.toMs);
  const counts = {};
  for (const e of all) counts[e.actor] = (counts[e.actor] || 0) + 1;
  const prefix = { person: 'p:', ai: 'ai:', script: 'script:' }[kind] || '';
  const list = all.filter((e) => (!who || e.actor === who) && (!prefix || e.actor.startsWith(prefix)));
  return { from: range.from, to: range.to, events: list.slice(0, LIMIT), more: list.length > LIMIT, total: list.length, counts };
}

/** GET /api/staff/team/journal?from&to&who&kind — владелец и админ */
export async function teamJournalRoute(staff, req, res, url) {
  if (!['admin', 'owner'].includes(roleOf(staff))) throw new HttpError(403, 'forbidden');
  const p = url.searchParams;
  sendJson(res, 200, await teamJournal({ from: p.get('from'), to: p.get('to'), who: String(p.get('who') || '').slice(0, 40), kind: p.get('kind') || '' }));
}
