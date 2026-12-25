/**
 * Показатели сотрудников — людей, ИИ и скрипта (вкладка «🪪 Персонал» → «📈 Показатели»).
 *
 * Ничего нового не записывает: считает по журналу действий (teamJournal.js), «＋ Операциям»,
 * заявкам и расходам ИИ за период (дни по Бангкоку, как в журнале).
 *
 * Учёт (настройка, по умолчанию — «по дням»):
 *   по дням — день засчитан, если в этот день было хоть что-то: отметка в группе, сообщение в рабочей
 *     группе, действие или касание портала (до 5 утра — ещё прошлый рабочий день, как у смен);
 *     стоимость = дни × ставка за день из «Доступов»;
 *   по часам — часы по отметкам «пришёл» / «ушёл» × ставка в час (как табель в «Финансах»).
 * Загрузка (в обоих режимах) — активные 15-минутные отрезки: касания портала (staffActivity.js),
 * действия из журнала и сообщения в рабочих группах; в часах в среднем за рабочий день и в % от
 * рабочего дня из «⚙ Правил» (по умолчанию 10:00–19:00).
 * Люди: ещё действия, заявки (взял, брони, отказы), среднее время до «Беру» в рабочих минутах,
 * сообщения клиентам, выдачи и возвраты, операции, задачи, сколько ИИ потратил на задачи человека.
 * ИИ: сколько раз работал, стоимость ($ и ≈ ฿), что сделал. Скрипт (охранник): остановки и решения.
 */
import * as db from './db.js';
import { config } from './config.js';
import { allStaff } from './access.js';
import { journalEvents, journalRange, journalIndex } from './teamJournal.js';
import { opsBetween } from './opsRegistry.js';
import { aiBotOf, AGENT_DEPTS } from './itSettings.js';
import { currentRates } from './finance.js';
import { HttpError, sendJson, readJson } from './http.js';
import { roleOf } from './roles.js';
import { workingMinutes, BANGKOK_MS } from './util.js';
import { activitySlots, slotOf } from './staffActivity.js';
import { teamRules } from './teamRules.js';
import { valuesSummary } from './vehicleValues.js';

const DAY_MS = 86400000;
const UNIT_KEY = 'team.metrics.unit';
export const UNITS = ['days', 'hours'];
/** Как считать время и стоимость людей: 'days' (по умолчанию) или 'hours' */
export const metricsUnit = () => (db.getSetting(UNIT_KEY) === 'hours' ? 'hours' : 'days');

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
  // любые сообщения сотрудников в рабочих группах (и фото, и заметки) — тоже работа
  groupMsgs: later(`SELECT ts, author, author_name FROM wa_messages WHERE ts > ? AND ts <= ? AND status != 'ignored'
    AND instr(COALESCE(text, ''), '[portal ') = 0`),
  botChats: later("SELECT COUNT(DISTINCT chat_key) chats, COUNT(*) n FROM bot_messages WHERE who = 'bot' AND at > ? AND at <= ?"),
  // Счетовод ④: сколько сообщений группы прочитал, в скольких нашёл деньги, сколько фото смотрел
  ledgerRead: later(`SELECT COUNT(*) n, SUM(CASE WHEN json_extract(result, '$.relevant') THEN 1 ELSE 0 END) money,
    SUM(COALESCE(photos, 0)) photos FROM fin_ai WHERE status IN ('done', 'ignored') AND ts > ? AND ts <= ?`),
  // Инспектор ⑤: сколько заметок о возврате прочитал ИИ и в скольких нашёл повреждение;
  // сколько задач механику поставили по его списку
  inspectorRead: later(`SELECT COUNT(*) n, COALESCE(SUM(damage), 0) damage FROM inspector_notes WHERE status = 'done' AND checked_at > ? AND checked_at <= ?`),
  inspectorTasks: later(`SELECT COUNT(*) n FROM inspector_marks WHERE action = 'task' AND at > ? AND at <= ?`),
  // …и сколько раз сам записал пробег из отчётов группы в карточку
  inspectorKm: later(`SELECT COUNT(*) n FROM fleet_log WHERE "by" = 'ai:inspector' AND at > ? AND at <= ?`),
  // Диспетчер ⑥: сколько сообщений курьеров прочитал ИИ и сколько из них важны диспетчеру
  dispatcherRead: later(`SELECT COUNT(*) n, COALESCE(SUM(relevant), 0) relevant FROM dispatcher_notes WHERE status = 'done' AND checked_at > ? AND checked_at <= ?`)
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
  return { days: new Set(), slots: new Set(), shifts: new Map(), actions: 0, taken: 0, booked: 0, lost: 0, waits: [], replies: 0,
    issues: new Set(), returns: new Set(), ops: 0, tasksSet: 0, tasksDone: 0, aiRuns: 0, aiUsd: 0 };
}

const slotKey = (ms) => { const s = slotOf(ms); return `${s.day}|${s.slot}`; };

/** Показатели за период: { from, to, unit, days, usdRate, people, ai, script, totals } */
export async function teamMetrics({ from, to } = {}, now = Date.now()) {
  const unit = metricsUnit();
  // Рабочий день из «⚙ Правил» — 100 % загрузки
  const workDayH = teamRules().dayHours;
  const range = journalRange(from, to, now);
  const a = [new Date(range.fromMs).toISOString(), new Date(range.toMs).toISOString()];
  const [events, idx] = await Promise.all([journalEvents(range.fromMs, range.toMs), journalIndex()]);
  const actorOf = (email, name) => { const s = idx.byWho(email, name); return s ? `p:${s.id}` : null; };

  // Рабочий день: до 5 утра — ещё прошлый (как конец смены). Ночь после дня до начала периода — тот день,
  // в этот период не входит (иначе ночная смена 30-го засчитывалась бы и днём 1-го — дважды за два месяца)
  const addDay = (r, iso) => { const d = shiftDayOf(iso); if (d >= range.from) r.days.add(d); };
  const people = new Map();
  const row = (actor) => people.get(actor) || people.set(actor, personRow()).get(actor);
  const ai = { client: { runs: 0, usd: 0, chats: 0, replies: 0, requests: 0, errors: 0 }, docs: { runs: 0, usd: 0, people: 0, top: [] }, assistant: { runs: 0, usd: 0, people: 0 },
    ledger: { runs: 0, usd: 0, read: 0, money: 0, photos: 0 }, inspector: { runs: 0, usd: 0, read: 0, damage: 0, tasks: 0, km: 0 },
    dispatcher: { runs: 0, usd: 0, read: 0, relevant: 0 }, analyst: { runs: 0, usd: 0, done: 0, undone: 0 },
    // ИИ-агенты: ответы в «🏛 Совете ИИ-агентов» (кому — владелец и админ)
    ...Object.fromEntries(AGENT_DEPTS.map((d) => [`head_${d}`, { runs: 0, usd: 0, people: 0 }])) };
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
      addDay(r, e.at);
      continue;
    }
    r.actions++;
    addDay(r, e.at);
    r.slots.add(slotKey(Date.parse(e.at)));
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
    // Бронь, выданная по договору, получает состояние «issued» — это всё ещё бронь сотрудника
    if (op.state === 'cancelled') continue;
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

  // Активность: касания портала и любые сообщения в рабочих группах (отметки смены тоже)
  const byEmail = new Map();
  for (const s of allStaff()) if (s.email) byEmail.set(s.email.toLowerCase(), `p:${s.id}`);
  for (const x of mainAdmins()) byEmail.set(x.email, x.actor);
  for (const t of activitySlots(range.from, range.to)) {
    const actor = byEmail.get(t.email);
    if (!actor) continue;
    const r = row(actor);
    addDay(r, new Date(Date.parse(`${t.day}T00:00:00+07:00`) + t.slot * 15 * 60000).toISOString());
    r.slots.add(`${t.day}|${t.slot}`);
  }
  for (const m of q.groupMsgs.all(...a)) {
    const s = idx.byAuthor(m.author, m.author_name);
    if (!s) continue;
    const r = row(`p:${s.id}`);
    addDay(r, m.ts);
    r.slots.add(slotKey(Date.parse(m.ts)));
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
    if (!bot) continue; // «Проверить ИИ» — не работа бота
    const x = ai[bot] || ai.docs;
    x.runs += p.n;
    x.usd += p.usd || 0;
    if (bot === 'docs') docsPurposes.push({ purpose: p.purpose || 'other', n: p.n });
  }
  const helped = { docs: new Set(), assistant: new Set(), ...Object.fromEntries(AGENT_DEPTS.map((d) => [`head_${d}`, new Set()])) };
  for (const p of q.aiPeople.all(...a)) {
    const bot = aiBotOf(p.purpose || '');
    if (helped[bot]) helped[bot].add(String(p.by_email).toLowerCase());
  }
  for (const [id, set] of Object.entries(helped)) ai[id].people = set.size;
  ai.docs.top = docsPurposes.sort((x, y) => y.n - x.n).slice(0, 4);
  const led = q.ledgerRead.all(...a)[0] || {};
  ai.ledger.read = led.n || 0;
  ai.ledger.money = led.money || 0;
  ai.ledger.photos = led.photos || 0;
  // Рыночная оценка парка раз в полгода (поиск объявлений): сколько моделей, расход, последняя ошибка
  try { ai.ledger.values = valuesSummary(); } catch (err) { console.error('Values summary failed:', err?.message || err); }
  const ins = q.inspectorRead.all(...a)[0] || {};
  ai.inspector.read = ins.n || 0;
  ai.inspector.damage = ins.damage || 0;
  ai.inspector.tasks = q.inspectorTasks.all(...a)[0]?.n || 0;
  ai.inspector.km = q.inspectorKm.all(...a)[0]?.n || 0;
  for (const e of events) if (e.actor === 'ai:analyst' && e.type === 'analyst') { if (e.undone) ai.analyst.undone++; else ai.analyst.done++; }
  // 🎯 Цель Аналитика — к нулю: неуверенность в ฿, ⚠, пустые поля (последний подсчёт дня; решение 14.12)
  try { ai.analyst.goal = (await import('./uncertainty.js')).uncertaintyLatest(); } catch { ai.analyst.goal = null; }
  const dis = q.dispatcherRead.all(...a)[0] || {};
  ai.dispatcher.read = dis.n || 0;
  ai.dispatcher.relevant = dis.relevant || 0;
  const chats = q.botChats.all(...a)[0] || {};
  ai.client.chats = chats.chats || 0;
  ai.client.replies = chats.n || 0;

  // Ставки — из «Доступов» (в час и за день); у главных админов из настроек сервера ставок нет
  const rates = new Map(allStaff().map((s) => [`p:${s.id}`, { hour: s.rate || 0, day: s.dayRate || 0 }]));
  const peopleOut = [...people].map(([actor, r]) => {
    let hours = 0;
    let shiftDays = 0;
    for (const sh of r.shifts.values()) {
      if (sh.start && sh.end && sh.end > sh.start) { hours += (Date.parse(sh.end) - Date.parse(sh.start)) / 3600000; shiftDays++; }
    }
    const rate = rates.get(actor) || { hour: 0, day: 0 };
    const days = r.days.size;
    const activeHours = r.slots.size / 4;
    let pay = null;
    if (unit === 'days' && rate.day && days) pay = days * rate.day;
    if (unit === 'hours' && rate.hour && hours) pay = Math.round(hours * rate.hour);
    return {
      actor, days, dayList: [...r.days].sort(), hours: round1(hours), shiftDays, actions: r.actions,
      activeHours: round1(activeHours),
      loadHours: days ? round1(activeHours / days) : 0,
      loadPct: days ? Math.round((activeHours / days / workDayH) * 100) : 0,
      taken: r.taken, booked: r.booked, lost: r.lost,
      waitAvg: r.waits.length ? Math.round(r.waits.reduce((s, n) => s + n, 0) / r.waits.length) : null,
      replies: r.replies, issues: r.issues.size, returns: r.returns.size, ops: r.ops,
      tasksSet: r.tasksSet, tasksDone: r.tasksDone,
      rate: rate.hour, dayRate: rate.day, pay,
      aiRuns: r.aiRuns, aiUsd: usd(r.aiUsd)
    };
  }).sort((x, y) => y.actions - x.actions);

  const usdRate = currentRates().rates.USD || 33;
  const aiOut = Object.entries(ai).map(([id, x]) => ({ actor: `ai:${id}`, ...x, usd: usd(x.usd) }));
  const aiUsd = usd(aiOut.reduce((s, x) => s + x.usd, 0));
  const allWaits = [...people.values()].flatMap((r) => r.waits);
  return {
    from: range.from, to: range.to, unit,
    days: Math.max(1, Math.round((range.toMs - range.fromMs) / DAY_MS)),
    usdRate,
    people: peopleOut,
    ai: aiOut,
    script: [{ actor: 'script:guard', ...guard }],
    totals: {
      people: peopleOut.filter((p) => p.days).length,
      hours: round1(peopleOut.reduce((s, p) => s + p.hours, 0)),
      workDays: peopleOut.reduce((s, p) => s + p.days, 0),
      activeHours: round1(peopleOut.reduce((s, p) => s + p.activeHours, 0)),
      pay: peopleOut.reduce((s, p) => s + (p.pay || 0), 0),
      taken: peopleOut.reduce((s, p) => s + p.taken, 0),
      waitAvg: allWaits.length ? Math.round(allWaits.reduce((s, n) => s + n, 0) / allWaits.length) : null,
      aiRuns: aiOut.reduce((s, x) => s + x.runs, 0),
      aiUsd, aiThb: Math.round(aiUsd * usdRate),
      holds: guard.holds
    }
  };
}

/** Главные админы из настроек сервера: { email, actor } (в журнале — p:main0…) */
function mainAdmins() {
  return (config.staff.extraEmails || []).map((email, i) => ({ email: String(email).toLowerCase(), actor: `p:main${i}` }));
}

/** POST /api/staff/team/metrics/unit { unit: 'days' | 'hours' } — владелец и админ */
export async function teamMetricsUnitRoute(staff, req, res) {
  if (!['admin', 'owner'].includes(roleOf(staff))) throw new HttpError(403, 'forbidden');
  const body = await readJson(req);
  if (!UNITS.includes(body?.unit)) throw new HttpError(400, 'bad_unit');
  db.setSetting(UNIT_KEY, body.unit);
  sendJson(res, 200, { unit: metricsUnit() });
}

/** GET /api/staff/team/metrics?from&to — владелец и админ */
export async function teamMetricsRoute(staff, req, res, url) {
  if (!['admin', 'owner'].includes(roleOf(staff))) throw new HttpError(403, 'forbidden');
  const p = url.searchParams;
  sendJson(res, 200, await teamMetrics({ from: p.get('from'), to: p.get('to') }));
}
