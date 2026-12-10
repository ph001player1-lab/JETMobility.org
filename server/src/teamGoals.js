/**
 * ============================================================================
 * Цели ИИ-агентов на месяц и план/факт («🪪 Персонал» → карточка агента и «🏛 Совет»)
 * ============================================================================
 * Цель — показатель из списка отдела и план на месяц (1–5 целей у агента). Ставят владелец и админ:
 * на текущий и на следующий месяц. Факт портал считает сам — теми же сборщиками, что у вечерних
 * отчётов, «Показателей», «Логистики» и «Финансов»; в списке только то, что портал правда считает.
 *
 * Показатели бывают:
 *   sum  — накапливается за месяц (визиты, брони, выручка): прогноз = факт / прошедшие дни × дни месяца;
 *   rate — доля или среднее (конверсия, время до «Беру»): прогноз = факт;
 *   now  — состояние прямо сейчас (зависшие задачи, просроченный налог): только у текущего месяца.
 * dir: 'up' — чем больше, тем лучше (план — минимум); 'down' — чем меньше, тем лучше (план — потолок).
 * Статус: ok — прогноз выполняет план; risk — не хватает до 20 %; bad — больше.
 * Подсказка в поле плана — факт прошлого месяца (кроме now).
 * ============================================================================
 */
import * as db from './db.js';
import { HttpError } from './http.js';
import { collectPeriod } from './dailyReports.js';
import { profitByDay } from './finance.js';
import { checksBetween } from './finChecks.js';
import { teamMetrics } from './teamMetrics.js';
import { logisticsReport, dispatcherOn } from './logistics.js';
import { outsideAgents } from './agent.js';
import { bangkokDay, BANGKOK_MS } from './util.js';

const DAY_MS = 86400000;
export const MAX_GOALS = 5;
const CACHE_MS = 60 * 1000;
const PAST_CACHE_MS = 10 * 60 * 1000;

const sum = (list, f) => (list || []).reduce((s, x) => s + (Number(f(x)) || 0), 0);
const round = (n) => Math.round(Number(n) || 0);
const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);

/**
 * Показатели: unit — n | thb | pct | min | h | usd; get(data) → число или null (данных нет).
 * data — ленивые части месяца: rep (маркетинг, продажи, сервис), profit (дни), checks, metrics, logistics, agents
 */
export const METRICS = {
  // 📣 Маркетолог
  visitors: { unit: 'n', agg: 'sum', dir: 'up', get: async (d) => sum((await d.rep()).marketing.hosts, (h) => h.visitors) },
  dialogs: { unit: 'n', agg: 'sum', dir: 'up', get: async (d) => (await d.rep()).marketing.dialogs },
  leads: { unit: 'n', agg: 'sum', dir: 'up', get: async (d) => (await d.rep()).marketing.leads },
  conv: { unit: 'pct', agg: 'rate', dir: 'up', get: async (d) => { const m = (await d.rep()).marketing; return pct(m.withRequest, m.dialogs); } },
  agentLeads: { unit: 'n', agg: 'sum', dir: 'up', get: async (d) => sum((await d.agents()).list, (a) => a.leads) },
  // 💼 Продажник
  taken: { unit: 'n', agg: 'sum', dir: 'up', get: async (d) => (await d.rep()).sales.taken },
  bookings: { unit: 'n', agg: 'sum', dir: 'up', get: async (d) => (await d.rep()).sales.bookings },
  bookingSum: { unit: 'thb', agg: 'sum', dir: 'up', get: async (d) => round((await d.rep()).sales.bookingSum) },
  rentIn: { unit: 'thb', agg: 'sum', dir: 'up', get: async (d) => round(((await d.rep()).sales.moneyIn.find(([c]) => c === 'rent') || [null, 0])[1]) },
  waitAvg: { unit: 'min', agg: 'rate', dir: 'down', get: async (d) => (await d.rep()).sales.waitAvg },
  lostPct: { unit: 'pct', agg: 'rate', dir: 'down', get: async (d) => { const s = (await d.rep()).sales; return pct(s.lost, s.leads); } },
  // 💰 Казначей
  revenue: { unit: 'thb', agg: 'sum', dir: 'up', get: async (d) => sum(await d.profit(), (x) => x.revenue) },
  profit: { unit: 'thb', agg: 'sum', dir: 'up', get: async (d) => sum(await d.profit(), (x) => x.revenue - x.expenses) },
  expenses: { unit: 'thb', agg: 'sum', dir: 'down', get: async (d) => sum(await d.profit(), (x) => x.expenses) },
  checkedPct: { unit: 'pct', agg: 'rate', dir: 'up', get: async (d) => d.checked() },
  // 👥 Кадровик
  tasksDone: { unit: 'n', agg: 'sum', dir: 'up', get: async (d) => sum((await d.metrics()).people, (p) => p.tasksDone) },
  workDays: { unit: 'n', agg: 'sum', dir: 'up', get: async (d) => (await d.metrics()).totals.workDays },
  overtime: { unit: 'h', agg: 'sum', dir: 'down', get: async (d) => { const t = (await d.logistics())?.totals; return t?.overtime == null ? null : round1(t.overtime); } },
  aiUsd: { unit: 'usd', agg: 'sum', dir: 'down', get: async (d) => round1((await d.metrics()).totals.aiUsd) },
  // 🔧 Механик
  jobsDone: { unit: 'n', agg: 'sum', dir: 'up', get: async (d) => (await d.rep()).service.jobsDone },
  jobsStaleNow: { unit: 'n', agg: 'now', dir: 'down', get: async (d) => (await d.rep()).service.jobsStale },
  inServiceNow: { unit: 'n', agg: 'now', dir: 'down', get: async (d) => (await d.rep()).service.inService },
  docsExpiredNow: { unit: 'n', agg: 'now', dir: 'down', get: async (d) => (await d.rep()).service.docs.filter((x) => x.level === 'expired').length },
  careDueNow: { unit: 'n', agg: 'now', dir: 'down', get: async (d) => (await d.rep()).service.care.due },
  // 🚚 Логист
  trips: { unit: 'n', agg: 'sum', dir: 'up', get: async (d) => (await d.logistics())?.totals.trips ?? null },
  offHours: { unit: 'n', agg: 'sum', dir: 'down', get: async (d) => (await d.logistics())?.totals.offHours ?? null },
  marks: { unit: 'n', agg: 'sum', dir: 'down', get: async (d) => (await d.logistics())?.totals.marks ?? null },
  noPhoto: { unit: 'n', agg: 'sum', dir: 'down', get: async (d) => (await d.logistics())?.totals.noPhoto ?? null }
};

/** Показатели отдела (в этом порядке — в списке «＋ Цель») */
export const DEPT_METRICS = {
  mkt: ['visitors', 'dialogs', 'leads', 'conv', 'agentLeads'],
  sales: ['leads', 'taken', 'bookings', 'bookingSum', 'rentIn', 'waitAvg', 'lostPct'],
  fin: ['revenue', 'profit', 'expenses', 'checkedPct'],
  hr: ['tasksDone', 'workDays', 'overtime', 'aiUsd'],
  svc: ['jobsDone', 'jobsStaleNow', 'inServiceNow', 'docsExpiredNow', 'careDueNow'],
  log: ['trips', 'offHours', 'overtime', 'marks', 'noPhoto']
};
const deptOf = (agentId) => (/^head_(mkt|sales|fin|hr|svc|log)$/.exec(String(agentId)) || [])[1] || null;

const q = {
  list: db.raw.prepare('SELECT metric, plan, at, by FROM agent_goals WHERE agent = ? AND month = ? ORDER BY pos, metric'),
  clear: db.raw.prepare('DELETE FROM agent_goals WHERE agent = ? AND month = ?'),
  add: db.raw.prepare('INSERT INTO agent_goals (agent, month, metric, plan, pos, at, by) VALUES (?, ?, ?, ?, ?, ?, ?)')
};

/* -------------------------------------------------------------- Месяцы */

/** Месяц по Пхукету: 'YYYY-MM' */
export const monthOf = (now = Date.now()) => bangkokDay(now).slice(0, 7);
export function shiftMonth(month, by) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return d.toISOString().slice(0, 7);
}
const isMonth = (v) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(v || ''));

/** Границы месяца: from/to (мс), fromDay/toDay, дней всего и прошло (текущий — по сегодня включительно) */
export function monthWindow(month, now = Date.now()) {
  const [y, m] = month.split('-').map(Number);
  const from = Date.UTC(y, m - 1, 1) - BANGKOK_MS;
  const end = Date.UTC(y, m, 1) - BANGKOK_MS;
  const days = Math.round((end - from) / DAY_MS);
  const state = now < from ? 'future' : now >= end ? 'past' : 'current';
  const to = state === 'current' ? now : end;
  const lastDay = new Date(Date.UTC(y, m - 1, days)).toISOString().slice(0, 10);
  const toDay = state === 'current' ? bangkokDay(now) : lastDay;
  const elapsed = state === 'past' ? days : state === 'future' ? 0 : Math.min(days, Math.floor((now - from) / DAY_MS) + 1);
  return { month, from, to, end, days, elapsed, state, fromDay: `${month}-01`, toDay };
}

/* -------------------------------------------------------------- Данные */

const cache = new Map();

/** Ленивые данные месяца — каждая часть считается один раз (и держится минуту, у прошлых — 10 минут) */
function monthData(month, now) {
  const win = monthWindow(month, now);
  const key = `${month}|${win.state}|${Math.floor(now / (win.state === 'past' ? PAST_CACHE_MS : CACHE_MS))}`;
  if (cache.has(key)) return cache.get(key);
  for (const k of cache.keys()) if (k.startsWith(`${month}|`)) cache.delete(k);
  const parts = new Map();
  const once = (name, fn) => () => {
    if (!parts.has(name)) parts.set(name, Promise.resolve().then(fn).catch((err) => { parts.delete(name); throw err; }));
    return parts.get(name);
  };
  const data = {
    win,
    rep: once('rep', () => collectPeriod({ from: win.from, to: win.to }, now)),
    profit: once('profit', () => profitByDay({ from: win.fromDay, to: win.toDay }, now)),
    metrics: once('metrics', () => teamMetrics({ from: win.fromDay, to: win.toDay }, now)),
    // Диспетчер ⑥ приостановлен — факта по курьерам нет
    logistics: once('logistics', () => (dispatcherOn() ? logisticsReport({ from: win.fromDay, to: win.toDay }, now) : null)),
    agents: once('agents', () => outsideAgents({ from: win.from, to: win.to }, now)),
    // Сверено с бухгалтером: доля прошедших дней месяца (по вчера) с отметкой «сверено»
    checked: once('checked', () => {
      const yesterday = bangkokDay(now - DAY_MS);
      const last = win.toDay < yesterday ? win.toDay : yesterday;
      if (last < win.fromDay) return null;
      const marks = checksBetween(win.fromDay, last);
      let all = 0;
      let done = 0;
      for (let t = Date.parse(`${win.fromDay}T00:00:00Z`); t <= Date.parse(`${last}T00:00:00Z`); t += DAY_MS) {
        all++;
        if (marks[new Date(t).toISOString().slice(0, 10)]?.done) done++;
      }
      return pct(done, all);
    })
  };
  cache.set(key, data);
  return data;
}

/** Факт показателя за месяц (null — не считается: нет данных или «сейчас» у не текущего месяца) */
async function factOf(metric, data) {
  const def = METRICS[metric];
  if (!def) return null;
  if (def.agg === 'now' && data.win.state !== 'current') return null;
  if (data.win.state === 'future') return null;
  try {
    const v = await def.get(data);
    return v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v);
  } catch (err) {
    console.error(`Goal metric ${metric} failed:`, err.message);
    return null;
  }
}

/** Прогноз на конец месяца и статус цели */
export function judge({ agg, dir }, plan, fact, win) {
  if (fact === null) return { forecast: null, status: 'none', pct: null };
  const forecast = agg === 'sum' && win.state === 'current' && win.elapsed ? (fact / win.elapsed) * win.days : fact;
  const f = round1(forecast);
  let status;
  if (dir === 'up') status = f >= plan ? 'ok' : f >= plan * 0.8 ? 'risk' : 'bad';
  else status = f <= plan ? 'ok' : f <= plan * 1.2 || (plan === 0 && f <= 1) ? 'risk' : 'bad';
  return { forecast: f, status, pct: plan ? Math.round((fact / plan) * 100) : null };
}

/* ------------------------------------------------------------- Чтение */

export function goalsOf(agentId, month) {
  return q.list.all(agentId, month).map((r) => ({ metric: r.metric, plan: r.plan, at: r.at, by: r.by || null }));
}

/** Цели агента на месяц с фактом, прогнозом и статусом */
export async function goalsFor(agentId, month, now = Date.now()) {
  const data = monthData(month, now);
  const list = goalsOf(agentId, month).filter((g) => METRICS[g.metric]);
  const goals = await Promise.all(list.map(async (g) => {
    const def = METRICS[g.metric];
    const fact = await factOf(g.metric, data);
    return { metric: g.metric, unit: def.unit, agg: def.agg, dir: def.dir, plan: g.plan, fact, ...judge(def, g.plan, fact, data.win) };
  }));
  const w = data.win;
  return { month, state: w.state, days: w.days, elapsed: w.elapsed, goals };
}

/** Для карточки агента: цели текущего (или выбранного) месяца, список показателей с фактом прошлого месяца */
export async function goalsView(agentId, month, now = Date.now()) {
  const dept = deptOf(agentId);
  if (!dept) throw new HttpError(400, 'unknown_agent');
  const cur = monthOf(now);
  const m = isMonth(month) ? month : cur;
  const prev = shiftMonth(m, -1);
  const prevData = monthData(prev, now);
  const catalog = await Promise.all(DEPT_METRICS[dept].map(async (id) => {
    const def = METRICS[id];
    return { id, unit: def.unit, agg: def.agg, dir: def.dir, last: def.agg === 'now' ? null : await factOf(id, prevData) };
  }));
  return {
    ...(await goalsFor(agentId, m, now)),
    months: [shiftMonth(cur, -1), cur, shiftMonth(cur, 1)],
    editable: m >= cur && m <= shiftMonth(cur, 1),
    catalog,
    prevGoals: goalsOf(agentId, prev).map(({ metric, plan }) => ({ metric, plan }))
  };
}

/** Цели всех шести агентов на текущий месяц — плитки «Совета» и ответы агентов */
export async function goalsSummary(agentIds, now = Date.now()) {
  const month = monthOf(now);
  const out = {};
  await Promise.all(agentIds.map(async (id) => { out[id] = await goalsFor(id, month, now); }));
  return out;
}

/** Текст для ИИ-агента: его цели на месяц (пусто — целей нет) */
export function goalsText(summary) {
  if (!summary || !summary.goals.length) return '';
  const lines = summary.goals.map((g) => `${g.metric} (${g.unit}, ${g.dir === 'up' ? 'more is better' : 'less is better'}, ${g.agg === 'sum' ? 'month total' : g.agg === 'rate' ? 'rate for the month' : 'state right now'}): plan ${g.plan}, fact ${g.fact ?? 'n/a'}, forecast for the month end ${g.forecast ?? 'n/a'}, status ${g.status}`);
  return `Goals for ${summary.month} (day ${summary.elapsed} of ${summary.days}):\n${lines.join('\n')}`;
}

/* ------------------------------------------------------------- Запись */

/** Цели агента на месяц — целиком (1–5; пустой список — убрать цели). Только текущий и следующий месяц */
export function saveGoals(agentId, month, goals, staff, now = Date.now()) {
  const dept = deptOf(agentId);
  if (!dept) throw new HttpError(400, 'unknown_agent');
  const cur = monthOf(now);
  if (!isMonth(month) || month < cur || month > shiftMonth(cur, 1)) throw new HttpError(400, 'bad_month');
  if (!Array.isArray(goals) || goals.length > MAX_GOALS) throw new HttpError(400, 'too_many_goals');
  const seen = new Set();
  const rows = goals.map((g) => {
    const metric = String(g?.metric || '');
    if (!DEPT_METRICS[dept].includes(metric)) throw new HttpError(400, 'bad_metric');
    if (seen.has(metric)) throw new HttpError(400, 'duplicate_metric');
    seen.add(metric);
    // «12,5» — это 12.5; пробелы в «150 000» не мешают
    const plan = Number(String(g?.plan ?? '').replace(/\s/g, '').replace(',', '.'));
    if (String(g?.plan ?? '').trim() === '' || !Number.isFinite(plan) || plan < 0 || plan > 1e9) throw new HttpError(400, 'bad_plan');
    if (METRICS[metric].unit === 'pct' && plan > 100) throw new HttpError(400, 'bad_plan');
    return { metric, plan: Math.round(plan * 100) / 100 };
  });
  const at = new Date(now).toISOString();
  const by = staff?.name && !String(staff.name).includes('@') ? staff.name : staff?.email || null;
  db.raw.exec('BEGIN');
  try {
    q.clear.run(agentId, month);
    rows.forEach((r, i) => q.add.run(agentId, month, r.metric, r.plan, i, at, by));
    db.raw.exec('COMMIT');
  } catch (err) {
    db.raw.exec('ROLLBACK');
    throw err;
  }
  return rows;
}

/** Для тестов: забыть посчитанное */
export function _resetGoalsCache() {
  cache.clear();
}
