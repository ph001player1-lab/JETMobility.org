/**
 * «💰 Мотивация» сотрудников продаж (вкладка «🪪 Персонал», только владелец и админ; решение 22.12).
 *
 * Схема: ставки (₿ за действие или % от суммы), сезонные множители по сезонам прайса,
 * командный план с фондом, недельные условия. Черновик можно править и сравнивать с утверждённой
 * схемой; утверждённая действует с даты «С какого дня» (раньше — только «сколько бы заработал»).
 *
 * За что (каждая строка видна в расшифровке):
 *   offHours  — заявку взяли в нерабочее окно (по умолчанию 07–10 и 19–23), пришла она тоже не в рабочее время;
 *   sale      — заявка в портале → выдача: ведущему заявки, % от аренды (с продлениями);
 *   walkIn    — аренда без заявки (клиент пришёл сам): тому, кто выдал;
 *   extras    — допы (доставка, шлемы, кресло): ведущему или выдавшему;
 *   issue / return / extension — оформил выдачу, возврат, продление (отчёт в группе или портал);
 *     в нерабочее время — × offHoursIssueX.
 * Сделка от агента (заявка агента, отметка «🤝 Агент», выдача с номером агента): за продажу и допы —
 * ничего, только оформление выдачи / возврата тому, кто оформил (решение владельца).
 *
 * Недельные условия (неделя пн–вс по Бангкоку):
 *   errors     — ошибка отдела продаж в «Обзоре», не исправленная за graceHours, на участниках сделки:
 *                их премия за эту неделю сгорает (снимки — таблица motivation_errors, раз в 30 минут);
 *   untaken    — новая заявка ждала «Беру» дольше minutes рабочих минут: случай на всех, кто был в этот
 *                день на работе и может брать заявки;
 *   unanswered — клиент взятой заявки ждал ответа дольше minutes рабочих минут: случай на ведущем.
 *   Режим: 'penalty' — штраф за каждый случай сверх allow (премия недели не уходит ниже 0);
 *          'gate'    — случаев больше allow → премия недели 0.
 * Месяц: monthResult — доля заявок человека с итогом (бронь, аренда, отказ, закрыта) ниже pct →
 *   премия за продажи и допы × factor. Командный план: выручка месяца ≥ плана сезона → фонд делится
 *   между участниками по доле их премии за продажи.
 */
import * as db from './db.js';
import { allStaff } from './access.js';
import { roleOf, can } from './roles.js';
import { HttpError, sendJson, readJson } from './http.js';
import { journalIndex, journalRange } from './teamJournal.js';
import { teamMetrics } from './teamMetrics.js';
import { opsBetween } from './opsRegistry.js';
import { listSeasons } from './price.js';
import { profitByDay } from './finance.js';
import { motivationRentals, portalAuthor } from './crm.js';
import { workingMinutes, bangkokDay, BANGKOK_MS, DAY_MS, nowIso } from './util.js';
import { teamRules } from './teamRules.js';
import { noReplyNeeded } from './thanksText.js';
import { chatForRequest } from './botChats.js';
import { creditedSource } from './marketing.js';
import { dealContext, dealOf } from './requestDeals.js';

const KEY = 'motivation.scheme';
// Когда начали записывать ошибки отдела продаж (первый снимок «Обзора»)
const ERR_SINCE_KEY = 'motivation.errorsSince';
export const RATE_KEYS = ['offHours', 'sale', 'walkIn', 'extras', 'issue', 'return', 'extension'];
const SALES_TYPES = new Set(['offHours', 'sale', 'walkIn', 'extras']);
// Кто по умолчанию не участвует: владелец и админ, агенты (у них комиссия), инвесторы
const EXCLUDED_ROLES = new Set(['admin', 'owner', 'agent', 'investor']);
const RESULT_STAGES = new Set(['booked', 'confirmed', 'rent', 'done', 'lost']);

export const DEFAULT_SCHEME = Object.freeze({
  rates: {
    offHours: { on: true, mode: 'fixed', value: 150 },
    sale: { on: true, mode: 'pct', value: 3 },
    walkIn: { on: true, mode: 'pct', value: 1.5 },
    extras: { on: true, mode: 'pct', value: 5 },
    issue: { on: true, mode: 'fixed', value: 100 },
    return: { on: true, mode: 'fixed', value: 100 },
    extension: { on: true, mode: 'fixed', value: 50 }
  },
  offHoursWindows: [{ from: '07:00', to: '10:00' }, { from: '19:00', to: '23:00' }],
  offHoursIssueX: 1.5,
  seasons: {},
  rules: {
    errors: { on: true, graceHours: 24, warnings: false },
    untaken: { on: true, minutes: 30, mode: 'penalty', amount: 50, allow: 0 },
    unanswered: { on: true, minutes: 30, mode: 'penalty', amount: 100, allow: 0 },
    monthResult: { on: true, pct: 90, factor: 0.5 }
  },
  people: {}
});

/* ------------------------------------------------------------------ Схема */

const num = (v, min, max, dflt) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n * 100) / 100)) : dflt;
};
const bool = (v, dflt) => (typeof v === 'boolean' ? v : dflt);
const hhmm = (v) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || '')) ? String(v) : null);
const minutesOf = (v) => { const m = hhmm(v); return m ? Number(m.slice(0, 2)) * 60 + Number(m.slice(3)) : null; };

/** Множитель сезона по названию, пока владелец не поставил свой: пик 0.8 … низкий 1.5 */
export function defaultSeasonMult(name) {
  const n = String(name || '').toLowerCase();
  if (/пик|peak/.test(n)) return 0.8;
  if (/высок|high/.test(n)) return 1;
  if (/средн|mid/.test(n)) return 1.2;
  if (/низк|low/.test(n)) return 1.5;
  return 1;
}

/** Привести схему к полному виду (неверные значения → по умолчанию) */
export function normalizeScheme(input = {}) {
  const d = DEFAULT_SCHEME;
  const src = input && typeof input === 'object' ? input : {};
  const rates = {};
  for (const k of RATE_KEYS) {
    const r = src.rates?.[k] || {};
    const mode = r.mode === 'pct' || r.mode === 'fixed' ? r.mode : d.rates[k].mode;
    rates[k] = { on: bool(r.on, d.rates[k].on), mode, value: num(r.value, 0, mode === 'pct' ? 100 : 100000, d.rates[k].value) };
  }
  const windows = (Array.isArray(src.offHoursWindows) ? src.offHoursWindows : d.offHoursWindows)
    .map((w) => ({ from: hhmm(w?.from), to: hhmm(w?.to) })).filter((w) => w.from && w.to && w.from !== w.to).slice(0, 4);
  const seasons = {};
  for (const s of listSeasons()) {
    const x = src.seasons?.[s.id] || {};
    seasons[s.id] = {
      mult: num(x.mult, 0, 5, defaultSeasonMult(s.name)),
      plan: num(x.plan, 0, 1e9, 0),
      fund: num(x.fund, 0, 1e8, 0)
    };
  }
  const rule = (k, fields) => {
    const r = src.rules?.[k] || {};
    const out = { on: bool(r.on, d.rules[k].on) };
    for (const [f, [min, max]] of Object.entries(fields)) out[f] = num(r[f], min, max, d.rules[k][f]);
    return out;
  };
  const errors = { ...rule('errors', { graceHours: [0, 168] }), warnings: bool(src.rules?.errors?.warnings, d.rules.errors.warnings) };
  const caseRule = (k) => ({ ...rule(k, { minutes: [5, 600], amount: [0, 100000], allow: [0, 100] }),
    mode: src.rules?.[k]?.mode === 'gate' ? 'gate' : src.rules?.[k]?.mode === 'penalty' ? 'penalty' : d.rules[k].mode });
  const people = {};
  for (const [id, v] of Object.entries(src.people || {})) if (/^\d+$/.test(id) && typeof v === 'boolean') people[id] = v;
  return {
    rates,
    offHoursWindows: windows,
    offHoursIssueX: num(src.offHoursIssueX, 1, 5, d.offHoursIssueX),
    seasons,
    rules: {
      errors,
      untaken: caseRule('untaken'),
      unanswered: caseRule('unanswered'),
      monthResult: rule('monthResult', { pct: [0, 100], factor: [0, 1] })
    },
    people
  };
}

function stored() {
  try {
    const s = JSON.parse(db.getSetting(KEY) || '{}') || {};
    return { draft: s.draft || null, approved: Array.isArray(s.approved) ? s.approved : [] };
  } catch { return { draft: null, approved: [] }; }
}
const save = (s) => db.setSetting(KEY, JSON.stringify(s));

/** Утверждённая схема (последняя) или null */
export function approvedScheme() {
  const a = stored().approved.at(-1);
  return a ? { ...a, scheme: normalizeScheme(a.scheme) } : null;
}

/** Черновик (если нет — копия утверждённой, если и её нет — по умолчанию) */
export function draftScheme() {
  const s = stored();
  if (s.draft) return { ...s.draft, scheme: normalizeScheme(s.draft.scheme) };
  return { scheme: approvedScheme()?.scheme || normalizeScheme(DEFAULT_SCHEME), by: null, at: null, fresh: true };
}

export function saveDraft(scheme, staff) {
  const s = stored();
  s.draft = { scheme: normalizeScheme(scheme), by: staff?.name || staff?.email || null, at: nowIso() };
  save(s);
  return draftScheme();
}

/** Утвердить черновик (или переданную схему) с даты since (YYYY-MM-DD, не раньше чем 92 дня назад) */
export function approveScheme(scheme, since, staff, now = Date.now()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(since || ''))) throw new HttpError(400, 'bad_date');
  if (since < bangkokDay(now - 92 * DAY_MS)) throw new HttpError(400, 'date_too_old');
  const s = stored();
  const norm = normalizeScheme(scheme || s.draft?.scheme || DEFAULT_SCHEME);
  s.approved = [...s.approved, { scheme: norm, since, by: staff?.name || staff?.email || null, at: nowIso() }].slice(-20);
  s.draft = null;
  save(s);
  return approvedScheme();
}

/* ------------------------------------------------------------- Время и сезоны */

const bkkMinutes = (ms) => { const d = new Date(ms + BANGKOK_MS); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
const inWindow = (m, w) => {
  const a = minutesOf(w.from), b = minutesOf(w.to);
  return a < b ? m >= a && m < b : m >= a || m < b;
};
const inWindows = (ms, windows) => windows.some((w) => inWindow(bkkMinutes(ms), w));

/** В рабочее время из «⚙ Правил» (по умолчанию 10:00–19:00) */
function workHours() {
  const r = teamRules();
  return { from: minutesOf(r.dayFrom) ?? 600, to: minutesOf(r.dayTo) ?? 1140 };
}
const isWorkTime = (ms, wh) => { const m = bkkMinutes(ms); return m >= wh.from && m < wh.to; };

/** Неделя пн–вс по Бангкоку: понедельник 'YYYY-MM-DD' */
export function weekOf(day) {
  const ms = Date.parse(`${day}T00:00:00Z`);
  const dow = (new Date(ms).getUTCDay() + 6) % 7;
  return new Date(ms - dow * DAY_MS).toISOString().slice(0, 10);
}
const monthOf = (day) => day.slice(0, 7);
const daysInMonth = (month) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();

function seasonIndex() {
  const list = listSeasons();
  return (day) => {
    const md = day.slice(5, 10);
    return list.find((s) => s.periods.some((p) => {
      const a = String(p.from).slice(-5), b = String(p.to).slice(-5);
      return a <= b ? a <= md && md <= b : md >= a || md <= b;
    })) || null;
  };
}

/* ----------------------------------------------------------------- Данные */

function later(sql) {
  let stmt = null;
  return { all: (...args) => { try { stmt ||= db.raw.prepare(sql); return stmt.all(...args); } catch (err) { console.error('Motivation query failed:', err.message); return []; } } };
}

const q = {
  requests: later(`SELECT id, created_at, taken_at, taken_by_id, taken_by_name, channel, sender, status, merged_into, archived_at,
    source_ref, client_chat_id, client_phone FROM requests WHERE merged_into IS NULL AND channel != 'test'`),
  marks: later("SELECT request_id FROM agent_marks WHERE state = 'set' AND request_id IS NOT NULL"),
  reports: later(`SELECT id, ts, kind, author, author_name, text, data FROM wa_messages
    WHERE kind IN ('issue', 'return', 'extension') AND status != 'ignored' AND ts > ? AND ts <= ? ORDER BY ts`),
  plates: later('SELECT message_id, plate FROM wa_message_plates WHERE message_id IN (SELECT id FROM wa_messages WHERE kind IN (\'issue\', \'return\', \'extension\') AND ts > ? AND ts <= ?)'),
  chatMsgs: later('SELECT at, who, text, media FROM bot_messages WHERE chat_key = ? AND at > ? AND at <= ? ORDER BY at'),
  noReply: later('SELECT no_reply_at FROM bot_chats WHERE chat_key = ?'),
  checks: later('SELECT at, needs_reply FROM reply_checks WHERE request_id = ? AND needs_reply = 0 ORDER BY at'),
  direct: later('SELECT request_id, at FROM request_direct'),
  errors: later('SELECT * FROM motivation_errors WHERE last_at > ? AND first_at <= ?'),
  firstError: later('SELECT MIN(first_at) first FROM motivation_errors')
};

function write(sql) {
  let stmt = null;
  return { run: (...args) => { stmt ||= db.raw.prepare(sql); return stmt.run(...args); } };
}

const agentKind = (kind) => kind === 'agent' || kind === 'partner';

/** Заявка от агента: ссылка/реклама агента, отметка «🤝 Агент» или заявку внёс сам агент */
function agentRequests(rows) {
  const marked = new Set(q.marks.all().map((m) => m.request_id));
  const out = new Set();
  for (const r of rows) {
    if (r.sender === 'agent' || r.channel === 'agent' || marked.has(r.id)) { out.add(r.id); continue; }
    if (r.source_ref) {
      try { if (agentKind(creditedSource(r.source_ref)?.kind)) out.add(r.id); } catch { /* источник удалён */ }
    }
  }
  return out;
}

/** Ведущий заявки → сотрудник из «Доступов» (или null) */
function leaderOf(r, idx) {
  if (!r?.taken_by_id && !r?.taken_by_name) return null;
  const id = String(r.taken_by_id || '');
  if (id.startsWith('portal:')) return idx.byWho(id.slice(7), r.taken_by_name);
  if (id.startsWith('wa:')) return idx.byAuthor(id.slice(3), r.taken_by_name);
  return idx.byWho(null, r.taken_by_name);
}

/** Автор отчёта группы: сотрудник из метки портала или автор сообщения */
function reportAuthor(row, idx) {
  const portal = row.portalBy !== undefined ? row.portalBy : portalAuthor(row.text);
  if (portal) return idx.byWho(null, portal) || idx.byWho(portal, null);
  return idx.byAuthor(row.author, row.authorName ?? row.author_name);
}

/* ----------------------------------------------------------------- Расчёт */

/**
 * Расчёт за период [from, to] (дни Бангкока) по схеме scheme:
 * { from, to, scheme, since, people: [{ id, name, role, salary, bonus, gross, burned, penalties, items, weeks, months }],
 *   totals, plan: [{ month, plan, fact, fund, reached, complete }], revenue, notes }
 * since — с какого дня схема утверждена: строки раньше — «до утверждения» (в итог к выплате не входят).
 */
export async function motivationCalc({ from, to, scheme = null, since = null } = {}, now = Date.now()) {
  const range = journalRange(from, to, now);
  const sch = normalizeScheme(scheme || DEFAULT_SCHEME);
  const a = [new Date(range.fromMs).toISOString(), new Date(range.toMs).toISOString()];
  const inRange = (iso) => iso && iso > a[0] && iso <= a[1];
  const [idx, metrics, rentals] = await Promise.all([journalIndex(), teamMetrics({ from: range.from, to: range.to }, now), motivationRentals(now)]);
  const seasonOf = seasonIndex();
  const wh = workHours();
  const multOf = (day) => { const s = seasonOf(day); return s ? (sch.seasons[s.id]?.mult ?? defaultSeasonMult(s.name)) : 1; };
  const seasonName = (day) => seasonOf(day)?.name || null;

  // Участники: все сотрудники (и приостановленные — их прошлые дела), кроме владельца, админа, агентов, инвесторов
  // Роль у записи «Доступов» — roleId; права (roleOf, can) читают role
  const staffList = allStaff().map((s) => ({ ...s, role: s.roleId }));
  const included = (s) => {
    const own = sch.people[String(s.id)];
    if (typeof own === 'boolean') return own;
    return !EXCLUDED_ROLES.has(roleOf(s)) && !can(s, 'agent_mode.on');
  };
  const people = new Map();
  const personOf = (s) => {
    if (!s || !/^\d+$/.test(String(s.id))) return null;
    const full = staffList.find((x) => String(x.id) === String(s.id));
    if (!full || !included(full)) return null;
    if (!people.has(full.id)) people.set(full.id, { staff: full, items: [], cases: [] });
    return people.get(full.id);
  };
  const metricOf = new Map(metrics.people.map((p) => [p.actor, p]));

  const requests = q.requests.all();
  const reqById = new Map(requests.map((r) => [r.id, r]));
  const agentReq = agentRequests(requests);

  const add = (p, item) => {
    if (!p) return;
    const day = bangkokDay(Date.parse(item.at));
    const mult = multOf(day);
    const amount = Math.round((item.amount || 0) * mult * (item.x || 1));
    p.items.push({ ...item, day, week: weekOf(day), month: monthOf(day), season: seasonName(day), mult, amount,
      before: Boolean(since && day < since) });
  };
  const rate = (k) => (sch.rates[k].on ? sch.rates[k] : null);
  const money = (k, base) => { const r = rate(k); if (!r) return 0; return r.mode === 'pct' ? (base || 0) * r.value / 100 : r.value; };

  // 1. Продажи: аренды с выдачей в периоде
  const rentOfRequest = new Map();
  for (const r of rentals) if (r.requestId) rentOfRequest.set(r.requestId, (rentOfRequest.get(r.requestId) || 0) + (r.rent || 0));
  for (const r of rentals) {
    if (!inRange(r.startTs)) continue;
    const req = r.requestId ? reqById.get(r.requestId) : null;
    const isAgent = r.agent || (req && agentReq.has(req.id));
    const plate = r.plates?.[0] || null;
    const base = { at: r.startTs, plate, model: r.model, req: req?.id || null, active: r.active, rent: r.rent, extras: r.extras };
    if (isAgent) continue;   // сделка от агента — за продажу и допы ничего
    const issueReport = r.reports.find((x) => x.kind === 'issue') || r.reports[0];
    const seller = req ? leaderOf(req, idx) : reportAuthor(issueReport, idx);
    const p = personOf(seller);
    if (!p) continue;
    const type = req ? 'sale' : 'walkIn';
    if (rate(type) && (sch.rates[type].mode === 'fixed' || r.rent > 0)) add(p, { ...base, type, base: r.rent, amount: money(type, r.rent) });
    if (rate('extras') && r.extras > 0) add(p, { ...base, type: 'extras', base: r.extras, amount: money('extras', r.extras) });
  }

  // 2. Заявка взята в нерабочее окно (и пришла не в рабочее время)
  if (rate('offHours')) {
    for (const r of requests) {
      if (!inRange(r.taken_at) || r.sender === 'staff' || r.sender === 'b2b' || agentReq.has(r.id)) continue;
      const t = Date.parse(r.taken_at);
      if (!inWindows(t, sch.offHoursWindows) || isWorkTime(Date.parse(r.created_at), wh)) continue;
      const rent = rentOfRequest.get(r.id) || 0;
      if (sch.rates.offHours.mode === 'pct' && !rent) continue;
      add(personOf(leaderOf(r, idx)), { type: 'offHours', at: r.taken_at, req: r.id, base: rent, amount: money('offHours', rent) });
    }
  }

  // 3. Оформление: выдачи, возвраты, продления — отчёты группы и портал (одно действие — один раз)
  const seen = new Set();
  const platesOf = new Map();
  for (const x of q.plates.all(...a)) { if (!platesOf.has(x.message_id)) platesOf.set(x.message_id, []); platesOf.get(x.message_id).push(x.plate); }
  const acts = [];
  for (const row of q.reports.all(...a)) {
    let rent = 0;
    try { rent = Number(JSON.parse(row.data || '{}')?.money?.rent) || 0; } catch { /* без денег */ }
    acts.push({ kind: row.kind, at: row.ts, plates: platesOf.get(row.id) || [], who: reportAuthor(row, idx), base: rent, ref: row.id });
  }
  for (const op of opsBetween(...a)) {
    if (op.state === 'cancelled') continue;
    const kind = op.kind === 'issue' || ((op.kind === 'contract' || op.kind === 'status') && op.status === 'rent') ? 'issue'
      : op.kind === 'return' ? 'return' : op.kind === 'extend' ? 'extension' : null;
    if (!kind) continue;
    acts.push({ kind, at: op.at, plates: op.plates?.length ? op.plates : [op.vehicle?.plate].filter(Boolean), who: idx.byWho(op.by, op.by), base: op.moneyIn || 0, ref: op.id });
  }
  acts.sort((x, y) => (x.at < y.at ? -1 : 1));
  for (const act of acts) {
    if (!rate(act.kind)) continue;
    const day = bangkokDay(Date.parse(act.at));
    const keys = (act.plates.length ? act.plates : [`?${act.ref}`]).map((pl) => `${act.kind}|${pl}|${day}`);
    if (keys.every((k) => seen.has(k))) continue;
    keys.forEach((k) => seen.add(k));
    const late = !isWorkTime(Date.parse(act.at), wh);
    add(personOf(act.who), { type: act.kind, at: act.at, plate: act.plates[0] || null, base: act.base,
      amount: money(act.kind, act.base), x: late ? sch.offHoursIssueX : 1, late });
  }

  // 4. Недельные условия
  const notes = [];
  const presentOn = (p, day) => (metricOf.get(`p:${p.staff.id}`)?.dayList || []).includes(day);
  const canTake = (s) => can(s, 'requests.view') || can(s, 'requests.edit');
  if (sch.rules.untaken.on) {
    for (const r of requests) {
      if (!inRange(r.created_at) || ['staff', 'agent', 'b2b'].includes(r.sender) || r.channel === 'agent') continue;
      const end = r.taken_at ? Date.parse(r.taken_at) : r.archived_at ? Date.parse(r.archived_at) : Math.min(now, range.toMs);
      const waited = workingMinutes(Date.parse(r.created_at), end);
      if (waited <= sch.rules.untaken.minutes) continue;
      const day = bangkokDay(Date.parse(r.created_at));
      for (const s of staffList) {
        const p = included(s) && canTake(s) ? personOf(s) : null;
        if (p && presentOn(p, day)) p.cases.push({ rule: 'untaken', at: r.created_at, day, week: weekOf(day), req: r.id, minutes: waited });
      }
    }
  }
  if (sch.rules.unanswered.on) {
    const direct = new Set(q.direct.all().map((d) => d.request_id));
    for (const r of requests) {
      if (!r.taken_at || r.taken_at > a[1] || direct.has(r.id) || agentReq.has(r.id) || r.sender === 'staff' || r.sender === 'b2b') continue;
      const p = personOf(leaderOf(r, idx));
      if (!p) continue;
      const chat = chatForRequest(r);
      if (!chat) continue;
      const until = r.archived_at && r.archived_at < a[1] ? r.archived_at : a[1];
      const fromIso = r.taken_at > a[0] ? r.taken_at : a[0];
      if (until <= fromIso) continue;
      const cleared = [
        ...q.checks.all(r.id).map((c) => c.at),
        ...q.noReply.all(chat.chat_key).map((c) => c.no_reply_at).filter(Boolean)
      ];
      let waitFrom = null;
      const close = (endMs) => {
        if (!waitFrom) return;
        const clearedAt = cleared.find((c) => c >= waitFrom && Date.parse(c) <= endMs);
        const stop = clearedAt ? Date.parse(clearedAt) : endMs;
        const waited = workingMinutes(Date.parse(waitFrom), stop);
        if (waited > sch.rules.unanswered.minutes) {
          const day = bangkokDay(Date.parse(waitFrom));
          p.cases.push({ rule: 'unanswered', at: waitFrom, day, week: weekOf(day), req: r.id, minutes: waited });
        }
        waitFrom = null;
      };
      for (const m of q.chatMsgs.all(chat.chat_key, fromIso, until)) {
        if (m.who === 'client') {
          if (!waitFrom && (m.media || !noReplyNeeded(m.text))) waitFrom = m.at;
        } else if (m.who === 'manager') close(Date.parse(m.at));
      }
      close(Math.min(Date.parse(until), now));
    }
  }
  const errorsByPerson = new Map();
  if (sch.rules.errors.on) {
    const grace = sch.rules.errors.graceHours * 3600000;
    for (const e of q.errors.all(a[0], a[1])) {
      if (e.level !== 'error' && !sch.rules.errors.warnings) continue;
      const startMs = Date.parse(e.first_at) + grace;
      const endMs = Date.parse(e.last_at);
      if (endMs < startMs) continue;   // исправили вовремя
      let ids = [];
      try { ids = JSON.parse(e.people || '[]'); } catch { ids = []; }
      for (let ms = Math.max(startMs, range.fromMs); ms <= Math.min(endMs, range.toMs) + DAY_MS; ms += 7 * DAY_MS) {
        const week = weekOf(bangkokDay(Math.min(ms, endMs)));
        for (const id of ids) {
          const list = errorsByPerson.get(String(id)) || errorsByPerson.set(String(id), []).get(String(id));
          if (!list.some((x) => x.id === e.id && x.week === week)) list.push({ id: e.id, week, code: e.code, title: e.title, plate: e.plate, req: e.req, since: e.first_at, until: e.last_at, open: Boolean(e.open) });
        }
      }
    }
  }

  // 5. Итоги по людям: месяц (доля заявок с итогом), недели (ошибки, случаи), командный план
  const ctx = sch.rules.monthResult.on ? await dealContext().catch(() => null) : null;
  const revenueDays = profitByDay({ from: range.from, to: range.to }, now);
  const revenue = revenueDays.reduce((s, d) => s + (d.revenue || 0), 0);
  // Прибыль — как в «Финансах» и в Игре: выручка − расходы − доля инвесторов за те же дни
  const expenses = revenueDays.reduce((s, d) => s + (d.expenses || 0), 0);
  const profit = revenueDays.reduce((s, d) => s + (d.profit || 0), 0);
  const plan = teamPlan(sch, range, now, seasonOf);

  for (const s of staffList) {
    // Кто был на работе и может брать заявки — в списке, даже без премии (видно, что ему 0)
    const m = metricOf.get(`p:${s.id}`);
    if (m?.days && included(s) && (canTake(s) || m.issues || m.returns)) personOf(s);
  }
  const out = [];
  for (const p of people.values()) {
    const id = String(p.staff.id);
    const months = {};
    if (ctx) {
      const mine = requests.filter((r) => inRange(r.taken_at) && leaderOf(r, idx)?.id === p.staff.id && Date.parse(r.taken_at) < now - 3 * DAY_MS);
      for (const r of mine) {
        const mo = monthOf(bangkokDay(Date.parse(r.taken_at)));
        const x = months[mo] || (months[mo] = { taken: 0, result: 0 });
        x.taken++;
        let stage = null;
        try { stage = dealOf(r, ctx)?.stage; } catch { stage = null; }
        if (RESULT_STAGES.has(stage) || r.archived_at) x.result++;
      }
      for (const x of Object.values(months)) {
        x.pct = x.taken ? Math.round((x.result / x.taken) * 100) : 100;
        x.low = x.taken >= 3 && x.pct < sch.rules.monthResult.pct;
      }
      for (const it of p.items) if (SALES_TYPES.has(it.type) && months[it.month]?.low) { it.factor = sch.rules.monthResult.factor; it.amount = Math.round(it.amount * it.factor); }
    }
    const weeks = {};
    const weekRow = (w) => weeks[w] || (weeks[w] = { week: w, gross: 0, untaken: 0, unanswered: 0, errors: [], penalty: 0, burned: 0, bonus: 0 });
    for (const it of p.items) if (!it.before) weekRow(it.week).gross += it.amount;
    for (const c of p.cases) weekRow(c.week)[c.rule]++;
    for (const e of errorsByPerson.get(id) || []) weekRow(e.week).errors.push(e);
    for (const w of Object.values(weeks)) {
      if (w.errors.length) { w.burned = w.gross; w.why = 'errors'; }
      for (const rule of ['untaken', 'unanswered']) {
        const r = sch.rules[rule];
        if (!r.on || w[rule] <= r.allow) continue;
        if (r.mode === 'gate') { w.burned = w.gross; w.why ||= rule; } else w.penalty += (w[rule] - r.allow) * r.amount;
      }
      w.penalty = Math.min(w.penalty, Math.max(0, w.gross - w.burned));
      w.bonus = Math.max(0, w.gross - w.burned - w.penalty);
    }
    for (const it of p.items) if (weeks[it.week]?.burned && !it.before) it.burned = true;
    const gross = Object.values(weeks).reduce((s, w) => s + w.gross, 0);
    const burned = Object.values(weeks).reduce((s, w) => s + w.burned, 0);
    const penalties = Object.values(weeks).reduce((s, w) => s + w.penalty, 0);
    const salesBase = p.items.filter((it) => SALES_TYPES.has(it.type) && !it.before && !it.burned).reduce((s, it) => s + it.amount, 0);
    out.push({
      id: p.staff.id, name: p.staff.name, role: roleOf(p.staff), active: p.staff.active,
      salary: metricOf.get(`p:${id}`)?.pay ?? null, days: metricOf.get(`p:${id}`)?.days || 0,
      gross, burned, penalties, bonus: Math.max(0, gross - burned - penalties), salesBase,
      wouldBe: p.items.filter((it) => it.before).reduce((s, it) => s + it.amount, 0),
      items: p.items.sort((x, y) => (x.at < y.at ? 1 : -1)),
      cases: p.cases.sort((x, y) => (x.at < y.at ? 1 : -1)),
      weeks: Object.values(weeks).sort((x, y) => (x.week < y.week ? 1 : -1)),
      months: Object.entries(months).map(([month, x]) => ({ month, ...x })),
      errors: errorsByPerson.get(id) || []
    });
  }

  // Фонд плана: только за месяцы, которые закончились внутри периода и где план выполнен
  for (const m of plan) {
    if (!m.reached || !m.complete || !m.fund) continue;
    const share = out.map((p) => ({ p, base: p.items.filter((it) => it.month === m.month && SALES_TYPES.has(it.type) && !it.burned && !it.before).reduce((s, it) => s + it.amount, 0) }));
    const total = share.reduce((s, x) => s + x.base, 0);
    for (const { p, base } of share) {
      if (!base) continue;
      const amount = Math.round(m.fund * base / total);
      p.items.unshift({ type: 'plan', at: `${m.month}-${String(daysInMonth(m.month)).padStart(2, '0')}T12:00:00.000Z`, month: m.month, amount, base, share: Math.round(base / total * 100) });
      p.bonus += amount;
      p.planBonus = (p.planBonus || 0) + amount;
    }
  }
  out.sort((x, y) => y.bonus - x.bonus || (x.name || '').localeCompare(y.name || ''));
  for (const p of out) p.pctOfSalary = p.salary ? Math.round((p.bonus / p.salary) * 100) : null;
  // Ошибки записываются с обновления портала: раньше этой даты недели ими не проверены
  if (sch.rules.errors.on) {
    // С какого дня ошибки записываются: первый запуск записи (или самая ранняя ошибка)
    const first = db.getSetting(ERR_SINCE_KEY) || q.firstError.all()[0]?.first || null;
    if (!first) notes.push({ code: 'errors_soon', day: null });
    else if (bangkokDay(Date.parse(first)) > range.from) notes.push({ code: 'errors_since', day: bangkokDay(Date.parse(first)) });
  }
  const bonusTotal = out.reduce((s, p) => s + p.bonus, 0);
  return {
    from: range.from, to: range.to, since,
    scheme: sch,
    seasons: listSeasons().map((s) => ({ id: s.id, name: s.name, color: s.color })),
    people: out,
    plan,
    revenue: Math.round(revenue),
    expenses: Math.round(expenses),
    investors: Math.round(revenueDays.reduce((s, d) => s + (d.investors || 0), 0)),
    profit: Math.round(profit),
    totals: {
      bonus: bonusTotal,
      burned: out.reduce((s, p) => s + p.burned, 0),
      penalties: out.reduce((s, p) => s + p.penalties, 0),
      salary: out.reduce((s, p) => s + (p.salary || 0), 0),
      pctOfRevenue: revenue ? Math.round((bonusTotal / revenue) * 1000) / 10 : null,
      pctOfProfit: profit > 0 ? Math.round((bonusTotal / profit) * 1000) / 10 : null
    },
    notes
  };
}

/** Командный план по месяцам периода: план и фонд — по дням сезонов (доля дней сезона в месяце) */
function teamPlan(sch, range, now, seasonOf) {
  const months = [];
  for (let m = range.from.slice(0, 7); m <= range.to.slice(0, 7); m = nextMonth(m)) months.push(m);
  const today = bangkokDay(now);
  return months.map((month) => {
    const n = daysInMonth(month);
    let plan = 0, fund = 0;
    for (let d = 1; d <= n; d++) {
      const day = `${month}-${String(d).padStart(2, '0')}`;
      const s = seasonOf(day);
      const x = s ? sch.seasons[s.id] : null;
      if (x) { plan += x.plan / n; fund += x.fund / n; }
    }
    const end = `${month}-${String(n).padStart(2, '0')}`;
    const fact = plan ? profitByDay({ from: `${month}-01`, to: end }, now).reduce((s, d) => s + (d.revenue || 0), 0) : 0;
    return {
      month, plan: Math.round(plan), fund: Math.round(fund), fact: Math.round(fact),
      pct: plan ? Math.round((fact / plan) * 100) : null,
      reached: plan > 0 && fact >= plan,
      complete: end < today && end <= range.to
    };
  }).filter((m) => m.plan > 0);
}
const nextMonth = (m) => { const y = Number(m.slice(0, 4)), mo = Number(m.slice(5, 7)); return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`; };

/* ------------------------------------------- Ошибки отдела продаж: снимки и участники */

const qe = {
  open: later('SELECT * FROM motivation_errors WHERE open = 1'),
  insert: write(`INSERT INTO motivation_errors (key, code, level, title, plate, req, first_at, last_at, open, people)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`),
  touch: write('UPDATE motivation_errors SET last_at = ?, people = ?, level = ? WHERE id = ?'),
  close: write('UPDATE motivation_errors SET open = 0 WHERE id = ?'),
  reportsOf: later(`SELECT m.id, m.ts, m.kind, m.author, m.author_name, m.text FROM wa_messages m JOIN wa_message_plates p ON p.message_id = m.id
    WHERE p.plate = ? AND m.kind IN ('booking', 'issue', 'extension', 'return', 'changed') AND m.status != 'ignored' AND m.ts > ? ORDER BY m.ts DESC`),
  reqOne: later('SELECT * FROM requests WHERE id = ?')
};

const ERR_SKIP = new Set(['req_no_answer', 'req_not_delivered']);   // это уже «Не взяли» / доставка — не ошибка участника

/** Кто участвовал в сделке по машине: авторы отчётов текущей сделки, портал, ведущие заявок с этой машиной */
export async function dealPeople(plate, idx, rentals, now = Date.now()) {
  const ids = new Set();
  const since = new Date(now - 60 * DAY_MS).toISOString();
  // Отчёты по машине от новых к старым: текущая сделка — до прошлого возврата или до брони
  let dealFrom = since;
  const rows = qe.reportsOf.all(plate, since);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.kind === 'return' && i > 0) break;
    const s = reportAuthor(row, idx);
    if (s) ids.add(String(s.id));
    dealFrom = row.ts;
    if (row.kind === 'booking') break;
  }
  for (const op of opsBetween(dealFrom, new Date(now + 1000).toISOString())) {
    if (op.state === 'cancelled') continue;
    if (!(op.plates || []).includes(plate) && op.vehicle?.plate !== plate) continue;
    const s = idx.byWho(op.by, op.by);
    if (s) ids.add(String(s.id));
  }
  for (const r of rentals) {
    if (!r.requestId || !(r.plates || []).includes(plate) || (r.startTs || '') < dealFrom) continue;
    const req = qe.reqOne.all(r.requestId)[0];
    const s = req ? leaderOf(req, idx) : null;
    if (s) ids.add(String(s.id));
  }
  return [...ids];
}

/** Снимок ошибок отдела продаж из «Обзора» (раз в 30 минут): новые — открыть, старые — продлить, ушедшие — закрыть */
export async function snapshotSalesErrors(now = Date.now()) {
  if (!db.getSetting(ERR_SINCE_KEY)) db.setSetting(ERR_SINCE_KEY, new Date(now).toISOString());
  const { problemsCached, problemKey } = await import('./dashboard.js');
  const problems = (await problemsCached('ru', now)).filter((p) => p.category === 'sales' && !p.quiet && !ERR_SKIP.has(p.type));
  const [idx, rentals] = await Promise.all([journalIndex(), motivationRentals(now)]);
  const open = new Map(qe.open.all().map((e) => [e.key, e]));
  const at = new Date(now).toISOString();
  const seenKeys = new Set();
  for (const p of problems) {
    const key = problemKey(p);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const plate = p.plate || (p.target?.tab === 'fleet' ? p.target?.q : null) || null;
    let ids = [];
    if (p.req) {
      const req = qe.reqOne.all(p.req)[0];
      const s = req ? leaderOf(req, idx) : null;
      if (s) ids = [String(s.id)];
    } else if (plate) {
      ids = await dealPeople(plate, idx, rentals, now);
    }
    const row = open.get(key);
    if (row) {
      let old = [];
      try { old = JSON.parse(row.people || '[]'); } catch { old = []; }
      qe.touch.run(at, JSON.stringify([...new Set([...old, ...ids])]), p.level || 'warning', row.id);
      open.delete(key);
    } else {
      qe.insert.run(key, p.code || p.type || p.group, p.level || 'warning', String(p.title || '').slice(0, 200), plate, p.req || null, at, at, JSON.stringify(ids));
    }
  }
  for (const row of open.values()) qe.close.run(row.id);
  return { open: seenKeys.size };
}

let timer = null;
export function startMotivation() {
  if (timer) return;
  const run = () => snapshotSalesErrors().catch((err) => console.error('Motivation errors snapshot failed:', err.message));
  setTimeout(run, 120 * 1000).unref?.();
  timer = setInterval(run, 30 * 60 * 1000);
  timer.unref?.();
}

/* ------------------------------------------------------------------ Маршруты */

const boss = (staff) => { if (!['admin', 'owner'].includes(roleOf(staff))) throw new HttpError(403, 'forbidden'); };

/**
 * GET /api/staff/team/motivation?from&to&scheme=approved|draft&compare=1 — расчёт (владелец и админ).
 * Без утверждённой схемы считает по черновику. compare=1 — ещё итоги по второй схеме (для сравнения).
 */
export async function motivationRoute(staff, req, res, url) {
  boss(staff);
  const p = url.searchParams;
  const approved = approvedScheme();
  const draft = draftScheme();
  const which = p.get('scheme') === 'draft' || !approved ? 'draft' : 'approved';
  const main = which === 'approved' ? approved : draft;
  const result = await motivationCalc({ from: p.get('from'), to: p.get('to'), scheme: main.scheme, since: which === 'approved' ? approved.since : null });
  let compare = null;
  if (p.get('compare') === '1' && approved) {
    const other = which === 'approved' ? draft : approved;
    const r2 = await motivationCalc({ from: p.get('from'), to: p.get('to'), scheme: other.scheme, since: null });
    compare = { which: which === 'approved' ? 'draft' : 'approved', totals: r2.totals, people: r2.people.map((x) => ({ id: x.id, bonus: x.bonus, gross: x.gross })) };
  }
  sendJson(res, 200, {
    ...result, which,
    approved: approved ? { since: approved.since, by: approved.by, at: approved.at } : null,
    draft: { scheme: draft.scheme, by: draft.by, at: draft.at, fresh: Boolean(draft.fresh) },
    history: stored().approved.map((x) => ({ since: x.since, by: x.by, at: x.at })).reverse(),
    compare
  });
}

/** POST /api/staff/team/motivation/draft { scheme } — сохранить черновик */
export async function motivationDraftRoute(staff, req, res) {
  boss(staff);
  const body = await readJson(req);
  sendJson(res, 200, { draft: saveDraft(body?.scheme, staff) });
}

/** POST /api/staff/team/motivation/approve { since, scheme? } — утвердить с даты */
export async function motivationApproveRoute(staff, req, res) {
  boss(staff);
  const body = await readJson(req);
  const a = approveScheme(body?.scheme || null, body?.since, staff);
  sendJson(res, 200, { approved: { since: a.since, by: a.by, at: a.at } });
}
