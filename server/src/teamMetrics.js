/**
 * Показатели сотрудников — людей, ИИ и скрипта (вкладка «🪪 Персонал» → «📈 Показатели»).
 *
 * Ничего нового не записывает: считает по журналу действий (teamJournal.js), «＋ Операциям»,
 * заявкам и расходам ИИ за период (дни по Бангкоку, как в журнале).
 *
 * Люди: дни с действиями, часы по отметкам смены в рабочей группе («пришёл» / «ушёл»), действия,
 * заявки (взял, брони, отказы), среднее время до «Беру» в рабочих минутах, сообщения клиентам,
 * выдачи и возвраты, операции, задачи; стоимость = часы × ставка из «Доступов» (как зарплата по
 * табелю в «Финансах») и сколько ИИ потратил на задачи этого человека.
 * ИИ: сколько раз работал, стоимость ($ и ≈ ฿), что сделал. Скрипт (охранник): остановки и решения.
 */
import * as db from './db.js';
import { allStaff } from './access.js';
import { journalEvents, journalRange, journalIndex } from './teamJournal.js';
import { opsBetween } from './opsRegistry.js';
import { aiBotOf } from './itSettings.js';
import { currentRates } from './finance.js';
import { HttpError, sendJson } from './http.js';
import { roleOf } from './roles.js';
import { workingMinutes, BANGKOK_MS } from './util.js';

const DAY_MS = 86400000;

function later(sql) {
  let stmt = null;
  return { all: (...args) => { try { stmt ||= db.raw.prepare(sql); return stmt.all(...args); } catch (err) { console.error('Team metrics query failed:', err.message); return []; } } };
}

const q = {
  taken: later(`SELECT created_at, taken_at, taken_by_name FROM requests
    WHERE taken_at > ? AND taken_at <= ? AND channel != 'test' AND merged_into IS NULL`),
  lost: later(`SELECT rs.stage_by FROM request_stages rs JOIN requests r ON r.id = rs.request_id
    WHERE rs.stage = 'lost' AND rs.stage_at > ? AND rs.stage_at <= ? AND r.channel != 'test'`),
  aiByPerson: later(`SELECT by_email, COUNT(*) n, SUM(usd) usd FROM ai_usage
    WHERE at > ? AND at <= ? AND by_email IS NOT NULL AND COALESCE(purpose, '') != 'client_bot' GROUP BY by_email`),
  aiByPurpose: later('SELECT purpose, COUNT(*) n, SUM(usd) usd, COUNT(DISTINCT by_email) people FROM ai_usage WHERE at > ? AND at <= ? GROUP BY purpose'),
  aiPeople: later('SELECT purpose, by_email FROM ai_usage WHERE at > ? AND at <= ? AND by_email IS NOT NULL GROUP BY purpose, by_email'),
  botChats: later("SELECT COUNT(DISTINCT chat_key) chats, COUNT(*) n FROM bot_messages WHERE who = 'bot' AND at > ? AND at <= ?")
};

const round1 = (n) => Math.round(n * 10) / 10;
// Доллары — до сотых цента: задача ИИ часто стоит меньше цента
const usd = (n) => Math.round((n || 0) * 10000) / 10000;
// День по Бангкоку; конец смены до 5 утра — ещё прошлый рабочий день
const dayOf = (iso) => new Date(Date.parse(iso) + BANGKOK_MS).toISOString().slice(0, 10);
const shiftDayOf = (iso) => {
  const local = Date.parse(iso) + BANGKOK_MS;
  return new Date(new Date(local).getUTCHours() < 5 ? local - DAY_MS : local).toISOString().slice(0, 10);
};

function personRow() {
  return { days: new Set(), shifts: new Map(), actions: 0, taken: 0, booked: 0, lost: 0, waits: [], replies: 0,
    issues: new Set(), returns: new Set(), ops: 0, tasksSet: 0, tasksDone: 0, aiRuns: 0, aiUsd: 0 };
}

/** Показатели за период: { from, to, days, usdRate, people, ai, script, totals } */
export async function teamMetrics({ from, to } = {}, now = Date.now()) {
  const range = journalRange(from, to, now);
  const a = [new Date(range.fromMs).toISOString(), new Date(range.toMs).toISOString()];
  const [events, idx] = await Promise.all([journalEvents(range.fromMs, range.toMs), journalIndex()]);
  const actorOf = (email, name) => { const s = idx.byWho(email, name); return s ? `p:${s.id}` : null; };

  const people = new Map();
  const row = (actor) => people.get(actor) || people.set(actor, personRow()).get(actor);
  const ai = { client: { runs: 0, usd: 0, chats: 0, replies: 0, requests: 0, errors: 0 }, docs: { runs: 0, usd: 0, people: 0, top: [] }, assistant: { runs: 0, usd: 0, people: 0 } };
  const guard = { holds: 0, releases: 0, blocks: 0 };

  for (const e of events) {
    if (e.actor === 'script:guard') { if (e.type === 'guard_held') guard.holds++; continue; }
    if (e.actor === 'ai:client') {
      if (e.type === 'bot_request') ai.client.requests++;
      else if (e.type === 'ai_error') ai.client.errors += e.n || 1;
      continue;
    }
    if (!e.actor.startsWith('p:')) continue;
    const r = row(e.actor);
    if (e.type === 'shift_start' || e.type === 'shift_end') {
      const d = shiftDayOf(e.at);
      const sh = r.shifts.get(d) || r.shifts.set(d, { start: null, end: null }).get(d);
      if (e.type === 'shift_start' && (!sh.start || e.at < sh.start)) sh.start = e.at;
      if (e.type === 'shift_end' && (!sh.end || e.at > sh.end)) sh.end = e.at;
      r.days.add(d);
      continue;
    }
    r.actions++;
    r.days.add(dayOf(e.at));
    if (e.type === 'request_taken') r.taken++;
    else if (e.type === 'reply') r.replies += e.n || 1;
    else if (e.type === 'group') {
      // Отчёт в рабочей группе: выдача или возврат (одна машина за день — один раз)
      for (const p of e.plates?.length ? e.plates : ['?']) {
        if (e.kind === 'issue') r.issues.add(`${p}|${dayOf(e.at)}`);
        if (e.kind === 'return') r.returns.add(`${p}|${dayOf(e.at)}`);
      }
    } else if (e.type === 'task' || e.type === 'svc') {
      if (e.kind === 'create') r.tasksSet++;
      if (e.kind === 'stage_done') r.tasksDone++;
    } else if (e.type === 'guard_decide') {
      if (e.action === 'release') guard.releases++;
      else guard.blocks++;
    }
  }

  // «＋ Операция», выдачи по договору и статусы «Парка» — кто сделал
  for (const op of opsBetween(...a)) {
    if (op.state !== 'done') continue;
    const actor = actorOf(op.by, op.by);
    if (!actor) continue;
    const r = row(actor);
    const plate = op.plates?.[0] || op.vehicle?.plate || '?';
    const key = `${plate}|${dayOf(op.at)}`;
    if (op.src === 'op') r.ops++;
    if (op.kind === 'booking') r.booked++;
    if (op.kind === 'issue' || ((op.kind === 'contract' || op.kind === 'status') && op.status === 'rent')) r.issues.add(key);
    if (op.kind === 'return') r.returns.add(key);
  }

  for (const t of q.taken.all(...a)) {
    const actor = actorOf(null, t.taken_by_name);
    if (actor) row(actor).waits.push(workingMinutes(Date.parse(t.created_at), Date.parse(t.taken_at)));
  }
  for (const l of q.lost.all(...a)) {
    const actor = actorOf(l.stage_by, l.stage_by);
    if (actor) row(actor).lost++;
  }
  for (const u of q.aiByPerson.all(...a)) {
    const actor = actorOf(u.by_email, null);
    if (!actor) continue;
    const r = row(actor);
    r.aiRuns += u.n;
    r.aiUsd += u.usd || 0;
  }

  // ИИ-сотрудники: сколько раз работали и сколько стоили
  const docsPurposes = [];
  for (const p of q.aiByPurpose.all(...a)) {
    const bot = aiBotOf(p.purpose || '');
    const x = ai[bot] || ai.docs;
    x.runs += p.n;
    x.usd += p.usd || 0;
    if (bot === 'docs') docsPurposes.push({ purpose: p.purpose || 'other', n: p.n });
  }
  const helped = { docs: new Set(), assistant: new Set() };
  for (const p of q.aiPeople.all(...a)) {
    const bot = aiBotOf(p.purpose || '');
    if (helped[bot]) helped[bot].add(String(p.by_email).toLowerCase());
  }
  ai.docs.people = helped.docs.size;
  ai.assistant.people = helped.assistant.size;
  ai.docs.top = docsPurposes.sort((x, y) => y.n - x.n).slice(0, 4);
  const chats = q.botChats.all(...a)[0] || {};
  ai.client.chats = chats.chats || 0;
  ai.client.replies = chats.n || 0;

  // Ставки — из «Доступов» (в час); у главных админов из настроек сервера ставки нет
  const rates = new Map(allStaff().map((s) => [`p:${s.id}`, s.rate || 0]));
  const peopleOut = [...people].map(([actor, r]) => {
    let hours = 0;
    let shiftDays = 0;
    for (const sh of r.shifts.values()) {
      if (sh.start && sh.end && sh.end > sh.start) { hours += (Date.parse(sh.end) - Date.parse(sh.start)) / 3600000; shiftDays++; }
    }
    const rate = rates.get(actor) || 0;
    return {
      actor, days: r.days.size, hours: round1(hours), shiftDays, actions: r.actions,
      taken: r.taken, booked: r.booked, lost: r.lost,
      waitAvg: r.waits.length ? Math.round(r.waits.reduce((s, n) => s + n, 0) / r.waits.length) : null,
      replies: r.replies, issues: r.issues.size, returns: r.returns.size, ops: r.ops,
      tasksSet: r.tasksSet, tasksDone: r.tasksDone,
      rate, pay: rate && hours ? Math.round(hours * rate) : null,
      aiRuns: r.aiRuns, aiUsd: usd(r.aiUsd)
    };
  }).sort((x, y) => y.actions - x.actions);

  const usdRate = currentRates().rates.USD || 33;
  const aiOut = Object.entries(ai).map(([id, x]) => ({ actor: `ai:${id}`, ...x, usd: usd(x.usd) }));
  const aiUsd = usd(aiOut.reduce((s, x) => s + x.usd, 0));
  const allWaits = [...people.values()].flatMap((r) => r.waits);
  return {
    from: range.from, to: range.to,
    days: Math.max(1, Math.round((range.toMs - range.fromMs) / DAY_MS)),
    usdRate,
    people: peopleOut,
    ai: aiOut,
    script: [{ actor: 'script:guard', ...guard }],
    totals: {
      people: peopleOut.filter((p) => p.actions || p.hours).length,
      hours: round1(peopleOut.reduce((s, p) => s + p.hours, 0)),
      pay: peopleOut.reduce((s, p) => s + (p.pay || 0), 0),
      taken: peopleOut.reduce((s, p) => s + p.taken, 0),
      waitAvg: allWaits.length ? Math.round(allWaits.reduce((s, n) => s + n, 0) / allWaits.length) : null,
      aiRuns: aiOut.reduce((s, x) => s + x.runs, 0),
      aiUsd, aiThb: Math.round(aiUsd * usdRate),
      holds: guard.holds
    }
  };
}

/** GET /api/staff/team/metrics?from&to — владелец и админ */
export async function teamMetricsRoute(staff, req, res, url) {
  if (!['admin', 'owner'].includes(roleOf(staff))) throw new HttpError(403, 'forbidden');
  const p = url.searchParams;
  sendJson(res, 200, await teamMetrics({ from: p.get('from'), to: p.get('to') }));
}
