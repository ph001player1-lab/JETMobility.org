/**
 * ============================================================================
 * «🏭 Завод» — весь бизнес одной схемой (решение владельца 25.12). Видят владелец и админ
 * ============================================================================
 * Сайты → диалоги → заявки → брони → парк → выручка → расходы → чистый остаток. Экран открывается кнопкой
 * в «Обзоре», рисует его web/staff/factory.js (два вида: «Завод» и «Потоки»).
 * Своих цифр здесь нет: каждая берётся там же, где её показывает своя вкладка, —
 *   посетители — «Маркетинг» (Wix и свой счётчик), диалоги — ежедневный отчёт (dailyReports.js),
 *   этапы заявок — «Заявки» (requestDeals.js), аренды — карточки аренд (deals.js), парк — статусы портала,
 *   выручка, расходы, доля инвесторов — «Финансы» (finance.js), касса и счета — «Баланс» (balance.js),
 *   ошибки — ⚠ «Обзора» (dashboard.js), инвентаризация, вопросы Аналитика о деньгах (uncertainty.js).
 * Парк, ошибки и касса — всегда на сейчас, остальное — за выбранный период.
 * ============================================================================
 */

import * as db from './db.js';
import { HttpError, sendJson } from './http.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { rangeOf } from './marketing.js';
import { collectPeriod } from './dailyReports.js';
import { dealContext, dealOf, notClient, LOST_REASONS } from './requestDeals.js';
import { rentCardsBetween } from './deals.js';
import { linksByRequest } from './requestLinks.js';
import { requestRentals } from './crm.js';
import { listVehicles, keyOf, TYPES } from './fleetStore.js';
import { getPortalSnapshot, getFleet, plateKey } from './fleet.js';
import { tariffOn } from './pricing.js';
import { profitByDay, financeReport } from './finance.js';
import { cashFlow, computeBalance } from './balance.js';
import { uncertainty } from './uncertainty.js';
import { problemsCached } from './dashboard.js';
import { analystNotes, mergeSameCause } from './analystOverview.js';
import { analystOn } from './analyst.js';
import { lastFinished, openOf } from './inventory.js';
import { openOddities } from './sanityCheck.js';
import { wixSummary } from './wixStats.js';
import { sitePeople } from './siteStats.js';
import { BANGKOK_MS, workingMinutes, addDaysIso } from './util.js';
import { todayIso } from './dates.js';

const DAY_MS = 86400000;
const CACHE_MS = 60 * 1000;
const WIX_HOST = 'kokoncar.com';
const OWN_HOST = 'jetmobility.org';
const LIST_MAX = 60;

const iso = (ms) => new Date(ms).toISOString();
const dayOf = (ms) => iso(ms + BANGKOK_MS).slice(0, 10);
const round = (n) => Math.round(Number(n) || 0);
const sum = (list, f) => list.reduce((s, x) => s + (Number(f(x)) || 0), 0);
const share = (a, b) => (b > 0 ? a / b : null);

let Q = null;
const q = () => Q || (Q = {
  requests: db.raw.prepare("SELECT * FROM requests WHERE created_at >= ? AND created_at < ? AND merged_into IS NULL AND channel != 'test' ORDER BY id"),
  dialogsSince: db.raw.prepare("SELECT MIN(at) d FROM bot_messages WHERE who = 'client'"),
  jobs: db.raw.prepare("SELECT stage, created_at FROM service_jobs WHERE stage IN ('new', 'accepted', 'work', 'parts')")
});

/* ------------------------------------------------------------ Период */

/** Прошлый такой же отрезок: месяц — те же числа месяца раньше, целый месяц — целиком, иначе — столько же дней до */
export function before(range) {
  const { fromDay, toDay } = range;
  if (range.month) {
    const [y, m] = fromDay.split('-').map(Number);
    const pm = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
    const lastOf = (mm) => new Date(Date.UTC(Number(mm.slice(0, 4)), Number(mm.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const full = toDay === lastOf(range.month);
    const to = full ? lastOf(pm) : `${pm}-${toDay.slice(8)}`;
    return { fromDay: `${pm}-01`, toDay: to > lastOf(pm) ? lastOf(pm) : to, month: full ? pm : null };
  }
  const days = Math.round((Date.parse(toDay) - Date.parse(fromDay)) / DAY_MS) + 1;
  return { fromDay: addDaysIso(fromDay, -days), toDay: addDaysIso(toDay, -days), month: null };
}

/* ------------------------------------------------------------ Вход: сайты и диалоги */

/** Люди на сайтах за дни. kokoncar.com — по Wix (считает давно), jetmobility.org — свой счётчик; since — с какого дня он есть */
function gatesOf(fromDay, toDay, refVisits) {
  const people = sitePeople(fromDay, toDay);
  const wix = wixSummary(fromDay, toDay);
  const byWix = wix.totals.people ?? (wix.totals.visitors || null);
  const hosts = [
    { host: WIX_HOST, n: byWix ?? (people.byHost.get(WIX_HOST) || 0), approx: byWix !== null && wix.totals.people === null,
      since: byWix !== null ? wix.since : people.since.get(WIX_HOST) || null },
    { host: OWN_HOST, n: people.byHost.get(OWN_HOST) || 0, approx: false, since: people.since.get(OWN_HOST) || null }
  ];
  // Счётчик появился позже начала периода — цифра неполная
  for (const h of hosts) h.late = !h.since || h.since > fromDay;
  return { total: sum(hosts, (h) => h.n), hosts, agents: refVisits, late: hosts.every((h) => h.late) };
}

/* ------------------------------------------------------------ Заявки и брони */

const DATES_PASSED = /даты прошли/i;
/** Причина отказа: записанная, «даты прошли» (бот закрыл сам) или «в архиве без причины» */
const lostKey = (d) => (!d.lost ? 'archive' : DATES_PASSED.test(d.lost.note) ? 'dates' : LOST_REASONS.includes(d.lost.reason) ? d.lost.reason : 'other');
const channelKey = (r) => (r.sender === 'agent' || r.channel === 'agent' ? 'agent' : ['whatsapp', 'telegram', 'site'].includes(r.channel) ? r.channel : 'other');
const GROUP_OF = { new: 'work', work: 'work', booked: 'booked', confirmed: 'booked', rent: 'rent', done: 'done', lost: 'lost' };

/** Заявки, созданные в период, и чем они закончились на сейчас: сумма групп всегда равна total */
export function requestsOf(rows, ctx) {
  const out = { total: 0, work: 0, booked: 0, rent: 0, done: 0, lost: 0, reached: 0, byChannel: {}, reasons: {}, open: [], waiting: [], lostIds: {}, waitAvg: null };
  const waits = [];
  for (const r of rows) {
    if (notClient(r)) continue;
    const d = dealOf(r, ctx);
    let g = GROUP_OF[d.stage] || 'work';
    // В архиве без брони и без причины — уже не в работе
    if (g === 'work' && r.archived_at) g = 'lost';
    out.total += 1;
    out[g] += 1;
    const ch = out.byChannel[channelKey(r)] || (out.byChannel[channelKey(r)] = { total: 0, reached: 0 });
    ch.total += 1;
    if (['booked', 'rent', 'done'].includes(g)) { out.reached += 1; ch.reached += 1; }
    if (r.taken_at) waits.push(workingMinutes(Date.parse(r.created_at), Date.parse(r.taken_at)));
    const short = { id: r.id, model: String(d.booking?.vehicle || r.model || '').replace(/\s*\(.*$/, '').slice(0, 60), type: r.vehicle_type || null, name: String(r.client_name || '').slice(0, 40), at: r.created_at };
    if (g === 'work') out.open.push({ ...short, fresh: d.stage === 'new', by: r.taken_by_name || '' });
    if (g === 'booked') out.waiting.push({ ...short, from: d.booking?.from || r.date_from || null });
    if (g === 'lost') {
      const key = lostKey(d.stage === 'lost' ? d : {});
      out.reasons[key] = (out.reasons[key] || 0) + 1;
      (out.lostIds[key] || (out.lostIds[key] = [])).push(r.id);
    }
  }
  out.open = out.open.reverse().slice(0, LIST_MAX);
  out.waiting = out.waiting.sort((a, b) => String(a.from || '9').localeCompare(String(b.from || '9'))).slice(0, LIST_MAX);
  if (waits.length) out.waitAvg = Math.round(sum(waits, (x) => x) / waits.length);
  return out;
}

/** Аренды, начатые за [a, b): по видам техники и сколько из них пришли через заявку */
async function rentsOf(a, b, now) {
  const all = rentCardsBetween(a, b, now);
  const cards = all.filter((c) => c.start >= a && c.start < b);
  const vehicles = new Map(listVehicles().map((v) => [v.id, v]));
  const linked = new Set([...linksByRequest().values()].flat().map((l) => l.ref));
  const owned = new Set();
  for (const x of (await requestRentals(now)).values()) for (const r of x.rentals) owned.add(r.key);
  const fromRequest = (c) => (c.parts || []).some((p) => (p.opener && linked.has(`${p.opener.src}:${p.opener.ref}`)))
    || [c.vehicleId, ...(c.parts || []).map((p) => p.vehicleId)].some((id) => {
      const plate = keyOf(vehicles.get(id)?.plate);
      return plate && [-1, 0, 1].some((n) => owned.has(`${plate}|${dayOf(c.start + n * DAY_MS)}`));
    });
  const byType = Object.fromEntries(TYPES.map((t) => [t, 0]));
  let viaRequest = 0;
  for (const c of cards) {
    const type = vehicles.get(c.vehicleId)?.type;
    if (type in byType) byType[type] += 1;
    if (fromRequest(c)) viaRequest += 1;
  }
  return { started: cards.length, ended: all.filter((c) => c.end != null && c.end >= a && c.end < b && c.end <= now).length, byType, viaRequest, direct: cards.length - viaRequest };
}

/* ------------------------------------------------------------ Парк сейчас */

async function fleetOf() {
  const cars = (await getPortalSnapshot().catch(() => null))?.cars || [];
  const pricing = (await getFleet().catch(() => null))?.pricing || null;
  const today = todayIso();
  const types = TYPES.map((type) => ({ type, total: 0, free: 0, rent: 0, reserve: 0, service: 0, idle: 0 }));
  const idle = { n: 0, thb: 0, noPrice: 0, models: new Map() };
  for (const c of cars) {
    const t = types.find((x) => x.type === c.type) || types[types.length - 1];
    t.total += 1;
    t[['free', 'rent', 'reserve', 'service'].includes(c.status) ? c.status : 'free'] += 1;
    if (c.status !== 'free') continue;
    // Простой — по самой низкой цене (последняя ступень срока): меньше точно не заработали бы
    const tiers = pricing ? tariffOn(pricing, plateKey(c.plate), today)?.tiers || [] : [];
    const price = Number([...tiers].reverse().find((x) => Number(x) > 0)) || 0;
    idle.n += 1;
    idle.thb += price;
    t.idle += price;
    if (!price) idle.noPrice += 1;
    const m = idle.models.get(c.model || c.plate) || idle.models.set(c.model || c.plate, { model: c.model || c.plate, type: t.type, n: 0, thb: 0 }).get(c.model || c.plate);
    m.n += 1;
    m.thb += price;
  }
  for (const t of types) t.idle = round(t.idle);
  return { total: cars.length, types, free: idle.n, rent: sum(types, (t) => t.rent), reserve: sum(types, (t) => t.reserve), service: sum(types, (t) => t.service),
    idle: { n: idle.n, thb: round(idle.thb), noPrice: idle.noPrice, models: [...idle.models.values()].map((m) => ({ ...m, thb: round(m.thb) })).sort((a, b) => b.thb - a.thb) } };
}

/* ------------------------------------------------------------ Деньги */

// Цеха расходов: в каждом — статьи «Финансов»
export const SHOPS = {
  service: ['repair', 'wash'],
  logistics: ['fuel', 'delivery'],
  staff: ['salary', 'overtime'],
  office: ['office', 'tax', 'insurance', 'it', 'ads'],
  partners: ['investors', 'owners', 'agents'],
  other: ['other', 'refunds']
};
const SHOP_OF = Object.fromEntries(Object.entries(SHOPS).flatMap(([shop, keys]) => keys.map((k) => [k, shop])));

/** Расходы по цехам: сумма цехов = расходы + доля инвесторов (как в строке «Чистый остаток») */
export function shopsOf(categories, { expenses, investors, payouts }) {
  const shops = Object.fromEntries(Object.keys(SHOPS).map((k) => [k, { key: k, thb: 0, items: [] }]));
  const add = (key, thb, count = null) => {
    if (!thb) return;
    const s = shops[SHOP_OF[key] || 'other'];
    s.thb += thb;
    s.items.push({ key, thb, count });
  };
  // Выплаты инвесторам — это их доля: второй раз не считаем (finance.js → profitByDay)
  for (const c of categories) add(c.key, c.key === 'owners' ? round(c.sum) - payouts : round(c.sum), c.count);
  add('investors', investors);
  // Округление по дням и по статьям может разойтись на несколько бат
  const gap = expenses + investors - sum(Object.values(shops), (s) => s.thb);
  if (gap) {
    const s = Object.values(shops).sort((x, y) => y.thb - x.thb)[0];
    if (Math.abs(gap) <= 50 && s.items.length) { s.thb += gap; s.items[0].thb += gap; } else add('other', gap);
  }
  for (const s of Object.values(shops)) s.items.sort((x, y) => y.thb - x.thb);
  return Object.values(shops);
}

async function moneyOf(fromDay, toDay, prev, now) {
  const total = (from, to) => {
    const days = profitByDay({ from, to }, now);
    const x = { revenue: round(sum(days, (d) => d.revenue)), expenses: round(sum(days, (d) => d.expenses)), payouts: round(sum(days, (d) => d.payouts)), profit: round(sum(days, (d) => d.profit)) };
    // Доля инвесторов — остатком: округление по дням не должно ломать «выручка − расходы − инвесторам = остаток»
    return { ...x, investors: x.revenue - x.expenses - x.profit };
  };
  const t = total(fromDay, toDay);
  const report = await financeReport({ from: fromDay, to: toDay }, now);
  const byType = TYPES.map((type) => ({ type, thb: round(sum((report.vehicles || []).filter((v) => v.type === type), (v) => v.revenue)) }));
  // Проданная техника и суммы без машины — отдельной строкой: виды техники и она вместе дают всю выручку
  const rest = t.revenue - sum(byType, (x) => x.thb);
  const shops = shopsOf(report.expenses?.categories || [], t);
  const flow = cashFlow(fromDay, toDay, now);
  return { ...t, byType, rest: Math.abs(rest) > 5 ? rest : 0, shops, owner: flow.owner, prev: prev ? { fromDay: prev.fromDay, toDay: prev.toDay, month: prev.month, ...total(prev.fromDay, prev.toDay) } : null };
}

/** Сейф: деньги компании сейчас — те же строки, что в «Балансе» */
async function safeOf(now) {
  const b = await computeBalance(todayIso(new Date(now)), now);
  const m = b.money;
  return { total: round(m.total), cash: m.cash, cashDay: m.cashDay, vault: m.safeThb, account: round(m.account), alexey: round(m.alexey), alexeyReady: Boolean(m.alexeyReady),
    staff: round(m.staffThb), free: b.free };
}

/* ------------------------------------------------------------ Ошибки по блокам */

/** Блок ⚠ «Обзора». Связь с WhatsApp и Telegram — диалоги, с Автопрокатом — парк; почта и сервер — не про эту схему */
function blockOf(p) {
  if (p.quiet) return null;
  if (p.group === 'website' || p.group === 'prices') return 'gates';
  if (p.group === 'system') return /^ws/i.test(p.code || '') ? 'fleet' : /^(wa|tg|telegram|bot|group)/i.test(p.code || '') || p.target?.tab === 'bots' ? 'dialogs' : null;
  if (p.group === 'requests') return 'requests';
  if (p.group === 'bookings') return 'bookings';
  if (p.group === 'reconcile' || p.group === 'data') return 'fleet';
  if (p.group === 'docs' || p.group === 'service') return 'service';
  return null;
}

/** Вопросы Аналитика без денег: про что они — в тот блок и идут */
const QUESTION_BLOCK = { link: 'requests', merge: 'requests', status: 'fleet', field: 'fleet', fleet: 'fleet', obs: 'fleet', act: 'fleet' };

/**
 * Лампы: красная — есть ошибки, жёлтая — только предупреждения и вопросы, зелёная — чисто.
 * list — строки ⚠ (те же, что в «Обзоре»), asks — вопросы и находки числом: { key, n, level }.
 */
export function blocksOf({ problems, inventory, unc, oddities, jobs, money, now }) {
  const keys = ['gates', 'dialogs', 'requests', 'bookings', 'fleet', 'money', ...Object.keys(SHOPS), 'safe'];
  const blocks = Object.fromEntries(keys.map((k) => [k, { errors: 0, warns: 0, list: [], asks: [] }]));
  for (const p of problems) {
    const b = blocks[blockOf(p)];
    if (!b) continue;
    // Строка целиком, как в «Обзоре»: с пометкой Аналитика и кнопками
    b.list.push(p);
  }
  const ask = (block, key, n, level = 'warning', extra = {}) => { if (n > 0) blocks[block].asks.push({ key, n, level, ...extra }); };
  if (inventory) ask('fleet', 'inventory', inventory.open, 'error', { at: inventory.at });
  for (const [kind, n] of Object.entries(unc?.noSum?.byKind || {})) ask(QUESTION_BLOCK[kind] || 'fleet', `q_${kind}`, n);
  ask('money', 'doubt', unc?.items?.length || 0, 'warning', { thb: unc?.thb || 0 });
  ask('money', 'odd', oddities.filter((o) => /^(money|total|deposit)/.test(o.type)).length);
  ask('fleet', 'odd_rents', oddities.filter((o) => /rent|days|km|unknown/.test(o.type)).length);
  ask('service', 'jobs_old', jobs.filter((j) => Date.parse(j.created_at) < now - 14 * DAY_MS).length);
  const other = money.shops.find((s) => s.key === 'other')?.items.find((x) => x.key === 'other');
  ask('other', 'no_category', other?.count || 0, 'warning', { thb: other?.thb || 0 });
  for (const b of Object.values(blocks)) {
    b.errors = b.list.filter((x) => x.level === 'error').length + sum(b.asks.filter((x) => x.level === 'error'), (x) => x.n);
    b.warns = b.list.filter((x) => x.level !== 'error').length + sum(b.asks.filter((x) => x.level !== 'error'), (x) => x.n);
    b.lamp = b.errors ? 'err' : b.warns ? 'warn' : 'ok';
    b.list = b.list.sort((x, y) => (x.level === 'error' ? 0 : 1) - (y.level === 'error' ? 0 : 1)).slice(0, LIST_MAX);
  }
  return blocks;
}

/* ------------------------------------------------------------ Узкое место */

// Ориентиры: доля, которая должна проходить дальше. Заявки — только те, по которым уже есть ответ (бронь или отказ)
export const NORMS = { gates: 0.05, dialogs: 0.35, requests: 0.5, free: 0.1, service: 0.1 };
const MIN_SAMPLE = { gates: 100, dialogs: 20, requests: 10 };

/**
 * Где застревает сильнее всего: шаг, который дальше всех от своего ориентира. Парк — узкое место, когда свободной
 * техники вида почти нет (спрос есть, сдавать нечего), ремонт — когда в нём стоит больше десятой части парка.
 * null — все шаги не хуже ориентира или данных за период мало (few).
 */
export function bottleneck({ gates, dialogs, requests, fleet }) {
  const steps = [];
  const step = (key, value, norm, data = {}) => { if (value !== null && Number.isFinite(value)) steps.push({ key, value, norm, score: value / norm, ...data }); };
  if (!gates.late && !dialogs.late && gates.total >= MIN_SAMPLE.gates) step('gates', share(dialogs.total, gates.total), NORMS.gates);
  if (dialogs.base >= MIN_SAMPLE.dialogs) step('dialogs', share(dialogs.withRequest, dialogs.base), NORMS.dialogs);
  const settled = requests.reached + requests.lost;
  if (settled >= MIN_SAMPLE.requests) step('requests', share(requests.reached, settled), NORMS.requests, { settled });
  for (const t of fleet.types) {
    const able = t.total - t.service;
    if (able >= 5) step('fleet', share(t.free, able), NORMS.free, { type: t.type });
  }
  if (fleet.total && fleet.service) steps.push({ key: 'service', value: fleet.service / fleet.total, norm: NORMS.service, score: NORMS.service / (fleet.service / fleet.total) });
  const worst = steps.sort((a, b) => a.score - b.score)[0] || null;
  const few = !steps.some((s) => ['gates', 'dialogs', 'requests'].includes(s.key));
  return { neck: worst && worst.score < 1 ? { ...worst, score: Math.round(worst.score * 100) / 100 } : null, few,
    steps: steps.map((s) => ({ ...s, value: Math.round(s.value * 1000) / 1000, score: Math.round(s.score * 100) / 100 })) };
}

/* ------------------------------------------------------------ Всё вместе */

async function build(period, lang, now) {
  const range = rangeOf(period, now);
  const a = range.from;
  const b = range.toDay === todayIso(new Date(now)) ? now + 1 : Date.parse(`${range.toDay}T00:00:00+07:00`) + DAY_MS;
  const prev = before(range);
  const [data, ctx, rents, fleet, money, safe, unc, all] = await Promise.all([
    collectPeriod({ from: a, to: b }, now), dealContext(), rentsOf(a, b, now), fleetOf(),
    moneyOf(range.fromDay, range.toDay, prev, now), safeOf(now), uncertainty(now), problemsCached(lang, now)
  ]);
  const problems = analystOn() ? mergeSameCause(analystNotes(all, lang)) : all;
  const mk = data.marketing;
  const requests = requestsOf(q().requests.all(iso(a), iso(b)), ctx);
  const since = q().dialogsSince.get()?.d;
  const dialogsSince = since ? dayOf(Date.parse(since)) : null;
  // Доля — от base: без тех, у кого заявка уже была, и пустых запусков (dialogKind.js)
  const dialogs = { total: mk.dialogs, base: mk.dialogsBase, had: mk.dialogsHad, empty: mk.dialogsEmpty, withRequest: mk.withRequest, without: mk.dialogsBase - mk.withRequest, fresh: mk.freshClients,
    byChannel: mk.byChannel.map(([key, n]) => ({ key, n })), since: dialogsSince, late: !dialogsSince || dialogsSince > range.fromDay };
  const gates = gatesOf(range.fromDay, range.toDay, mk.refVisits);
  const last = lastFinished(now, 14);
  const inventory = last ? { id: last.id, at: last.finishedAt, open: openOf(last.id).length } : null;
  const jobs = q().jobs.all();
  const oddities = openOddities();
  const blocks = blocksOf({ problems, inventory, unc, oddities, jobs, money, now });
  return {
    period: range.key, range: { fromDay: range.fromDay, toDay: range.toDay, days: range.days, month: range.month }, at: iso(now), norms: NORMS,
    gates, dialogs, requests, rents, fleet, money, safe,
    service: { cars: fleet.service, jobs: jobs.length },
    doubts: { thb: round(unc.thb), n: unc.items.length, parts: unc.parts },
    blocks, ...bottleneck({ gates, dialogs, requests, fleet })
  };
}

const cache = new Map();   // период и язык → { at, promise }
/** Схема за период (rangeOf: today, week, month, prev, r:…:…) */
export function factoryReport(period = 'month', lang = 'ru', now = Date.now()) {
  const key = `${rangeOf(period, now).key}|${lang}`;
  const hit = cache.get(key);
  if (hit && now >= hit.at && now - hit.at < CACHE_MS) return hit.promise;
  for (const [k, v] of cache) if (now - v.at >= CACHE_MS) cache.delete(k);
  const promise = build(period, lang, now).catch((err) => { cache.delete(key); throw err; });
  cache.set(key, { at: now, promise });
  return promise;
}
export const resetFactory = () => cache.clear();

/** GET /api/staff/factory?period=&lang= — владелец и админ */
export async function factoryRoute(staff, req, res, url) {
  if (!isOwnerOrAdmin(staff)) throw new HttpError(403, 'owner_or_admin_only');
  sendJson(res, 200, await factoryReport(url.searchParams.get('period') || 'month', url.searchParams.get('lang') || 'ru'));
}
