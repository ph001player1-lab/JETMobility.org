/**
 * ============================================================================
 * «Игра» — рабочее место роли
 * ============================================================================
 * Мир игры у всех один (game.js), а рабочее место у каждой роли своё:
 *   — деньги в верхней строке: касса и залоги (кто работает с деньгами компании),
 *     «на руках» (курьер), расход на ремонт (сервис), на рекламу (маркетолог),
 *     личный доход (агент, инвестор);
 *   — «Входящие» — одна очередь: ошибки, новые заявки клиентов, внутренние
 *     заявки мне, выдачи и возвраты сегодня, ремонт, новости агента и инвестора;
 *   — панель роли справа и приборы внизу.
 * Владелец и админ могут «смотреть как» любая роль (агент и инвестор — выбранный).
 * Ничего не меняет: только собирает то, что уже есть в портале.
 * Тексты — коды и цифры; подписи на языке портала собирает game.js (кроме
 * «Обзора»: его проблемы уже переведены на сервере).
 *
 * GET /api/staff/game/desk?as=<роль>&who=<id>&lang=<en|ru|th>
 * ============================================================================
 */

import * as db from './db.js';
import { HttpError, sendJson } from './http.js';
import { can, roleOf, canFixDeals, canServiceFix, isGuest } from './roles.js';
import { guestDesk } from './guestView.js';
import { ADMIN_ROLE } from './access.js';
import { gameAllowed, gameRole, moneyNow, walletOf, worldScope, setScopeResolver, homeRoleOf } from './game.js';
import { bookingExtras } from './bookingExtras.js';
import { getPortalSnapshot } from './fleet.js';
import { listVehicles } from './fleetStore.js';
import { isSold } from './sold.js';
import { dealContext, dealOf, isMine } from './requestDeals.js';
import { tasksFor } from './internalRequests.js';
import { jobsCrm, syncJobsSoon, canSeeJobs } from './serviceJobs.js';
import { problemsCached, workingMinutes, checkWaiting, isServiceCheck } from './dashboard.js';
import { moneyJournal } from './finbot.js';
import { marketingReport, allSources } from './marketing.js';
import { agentCabinetData } from './agent.js';
import { investorCabinetData, investorList, investorPlates } from './investor.js';
import { attentionList } from './botsPortal.js';
import { botChatsActive } from './gameLive.js';
import { dealAt } from './deals.js';
import { layoutsFor, saveMyLayout, saveRoleLayout } from './gameLayout.js';
import { courierTasks, taskOf } from './courierTasks.js';
import { whereTo } from './deliveries.js';
import { returnPlace } from './returnPlan.js';
import { bangkokDay } from './util.js';
import { staffPhones } from './staffUsers.js';
import { comboSwapTasks } from './opsRegistry.js';
import { wsAskItems } from './wsImport.js';
import { inventoryItems } from './inventory.js';

const BKK = 7 * 3600000;
const DAY = 86400000;
const INBOX_MAX = 14;
// Заявка ждёт дольше — карточка во «Входящих» мигает
const URGENT_MIN = 10;
// «Скоро ТО»: осталось меньше стольких км или дней
const SERVICE_KM = 500;
const SERVICE_DAYS = 7;

/** Роли рабочих мест (порядок — как в «Смотреть как») */
export const DESK_ROLES = ['owner', 'manager', 'finance', 'service', 'delivery', 'agent', 'investor', 'marketing'];

const bkkDay = (ms) => new Date(ms + BKK).toISOString().slice(0, 10);
export const dayStart = (ms) => Date.parse(`${bkkDay(ms)}T00:00:00+07:00`);
const low = (s) => String(s || '').trim().toLowerCase();
const minutesSince = (at, now) => Math.max(0, Math.round((now - Date.parse(at)) / 60000));
const round = (n) => Math.round(Number(n) || 0);
const typeOf = (t) => (/car|авто|машин/i.test(t || '') ? 'car' : /moto|мото|bike/i.test(t || '') ? 'moto' : 'scooter');

/** Рабочее место сотрудника: роль из «Доступов»; агент и инвестор — по привязке */
export function deskRoleOf(staff) {
  if (roleOf(staff) === ADMIN_ROLE) return 'admin';
  if (isGuest(staff)) return 'guest';
  const r = gameRole(roleOf(staff));
  if (r) return r;
  if (staff.sourceId) return 'agent';
  if (staff.investorPercent !== null && staff.investorPercent !== undefined) return 'investor';
  return 'viewer';
}
const isBoss = (role) => role === 'owner' || role === 'admin';

// Мир игры (game.js) спрашивает отсюда, что видно роли — так нет круговых импортов
// Агенту в анимациях — только свои клиенты: заявки по его ссылке (код источника) и его комиссия
const agentOf = (sourceId) => {
  const s = sourceId ? allSources().find((x) => x.id === Number(sourceId)) : null;
  return s ? { source: s.code, sourceId: s.id } : {};
};
setScopeResolver((staff, as = null, who = null) => {
  const own = deskRoleOf(staff);
  if (isBoss(own) && DESK_ROLES.includes(as) && as !== own && !(own === 'admin' && as === 'owner')) {
    const inv = as === 'investor' ? (who || investorList()[0]?.id || 0) : 0;
    const agent = as === 'agent' ? agentOf(who || agentSources()[0]?.id) : {};
    return { ...worldScope(staff, as, inv ? investorPlates(inv) : [], true), ...agent, viewAs: true };
  }
  const plates = own === 'investor' && staff.staffId ? investorPlates(staff.staffId) : [];
  return { ...worldScope(staff, own, plates), ...(own === 'agent' ? agentOf(staff.sourceId) : {}) };
});

/* ------------------------------------------------------------ Кэш */

const memo = new Map();
async function cached(key, ms, fn) {
  const hit = memo.get(key);
  const now = Date.now();
  if (hit && now - hit.at < ms) return hit.value;
  const value = await fn();
  memo.set(key, { at: now, value });
  return value;
}
/** Статус только что сменили с пульта: список техники собрать заново, не через 15 секунд */
export const forgetFleetNow = () => memo.delete('fleet');
/** Для тестов: забыть собранное. */
export const _forget = () => memo.clear();
async function safe(label, fn, fallback = null) {
  try { return await fn(); } catch (err) { console.error(`Game desk: ${label} failed:`, err.message); return fallback; }
}

// Запросы готовятся при первом обращении: таблицы помощника и расходов создают свои модули,
// а порядок импорта на чистой базе может быть любым
const SQL = {
  recent: `SELECT id, created_at, channel, kind, model, vehicle_type, date_from, date_to, status, taken_by_id, taken_by_name, taken_at,
      archived_at, client_name, source_ref
    FROM requests WHERE channel != 'test' AND merged_into IS NULL AND (created_at >= ? OR archived_at IS NULL) ORDER BY created_at DESC LIMIT 800`,
  // Последний комментарий или отметка по заявке — тоже «движение» (для зависших заявок)
  lastNote: 'SELECT request_id id, MAX(at) at FROM request_notes GROUP BY request_id',
  askedSince: "SELECT COUNT(*) n FROM assistant_messages WHERE role = 'user' AND at >= ?",
  // Маршрут курьера: форма брони (куда и к какому времени везти) и договор аренды (забрать у клиента)
  opForm: 'SELECT form FROM op_drafts WHERE id = ?',
  // Последняя выдача этой техники по договору (продление договор не меняет)
  rentDoc: `SELECT d.data FROM vehicle_events e JOIN documents d ON d.id = e.doc_id
    WHERE e.kind = 'rent' AND e.undone_at IS NULL AND e.plate = ? ORDER BY e.at DESC LIMIT 1`
};
const prepared = {};
const q = new Proxy({}, { get: (_, k) => (prepared[k] ||= db.raw.prepare(SQL[k])) });

/** Заявки за 31 день и все незакрытые в архив (как на доске «Заявки») — с этапом сделки */
const dealsNow = (now) => cached('deals', 30000, async () => {
  const ctx = await dealContext();
  return q.recent.all(new Date(now - 31 * DAY).toISOString()).map((r) => ({ r, deal: dealOf(r, ctx) }));
});

/** Техника сейчас (без проданной) */
export const fleetNow = () => cached('fleet', 15000, async () => {
  const snap = await getPortalSnapshot().catch(() => null);
  return (snap?.cars || []).filter((c) => !isSold(c.plate));
});

// «🔄 Ждём Автопрокат» (quiet) в Игру не идёт: это не ошибка, а ожидание Автопроката
const problemsNow = (lang, now) => problemsCached(lang, now).then((list) => list.filter((p) => !p.quiet));


const carBase = (c) => ({ plate: c.plate || '', model: c.model || c.wsModel || '', type: typeOf(c.type) });

// «После срока» (late) — та же аренда без возврата, не продолжение: возврат по плану в своё время виден
const rentGoesOn = (segs, s, to) => segs.some((o) => o !== s && !o.late && o.kind === 'rent' && Date.parse(o.from) <= to + 60000 && Date.parse(o.to) > to);

// Карточка брони или аренды для строки «Входящих» («возврат · А-0412» — открыть карточку)
const cardOf = (c, kind, at) => {
  if (!c.vehicleId) return null;
  try { return dealAt(c.vehicleId, kind, at); } catch { return null; }
};

/** Выдачи и возвраты за день (0 — сегодня, 1 — завтра…) — из статусов портала (бронь начинается, аренда заканчивается) */
export function dayPlan(cars, now, withClients, offset = 0) {
  const a = dayStart(now) + offset * DAY;
  const b = a + DAY;
  const out = [];
  for (const c of cars) {
    for (const s of c.segments || []) {
      const from = Date.parse(s.from);
      const to = Date.parse(s.to);
      // Клиент в статусе — объект { name, phone }: во «Входящие» и в план — только имя
      const client = withClients ? (typeof s.client === 'string' ? s.client : s.client?.name) || null : null;
      if (s.kind === 'reserve' && from >= a && from < b) {
        out.push({ kind: 'pickup', at: s.from, allDay: from === a, ...carBase(c), client, done: !offset && c.status === 'rent', dealCard: cardOf(c, 'reserve', s.from), opId: s.opId || null });
      }
      // Аренда продолжается сразу (проверка «Верно: WS» обрезает аренду портала, дальше идёт аренда из WS) — это не возврат
      if (s.kind === 'rent' && !s.late && to >= a && to < b && !rentGoesOn(c.segments, s, to)) {
        out.push({ kind: 'return', at: s.to, allDay: false, ...carBase(c), client, done: !offset && c.status !== 'rent', dealCard: cardOf(c, 'rent', s.to) });
      }
    }
  }
  return out.sort((x, y) => x.at.localeCompare(y.at));
}
const todayPlan = (cars, now, withClients) => dayPlan(cars, now, withClients, 0);

/* ------------------------------------------------------------ Воронка */

const WON = new Set(['booked', 'confirmed', 'rent', 'done']);
const inPeriod = (at, fromMs, now) => { const t = Date.parse(at || ''); return Number.isFinite(t) && t >= fromMs && t <= now; };
/**
 * Воронка за период — накопительно, по событиям: сколько заявок пришло, сколько взяли
 * в работу, сколько броней сделали, подтвердили, выдали, завершили и сколько отказов
 * случилось за период (а не «сколько сейчас на каждом этапе»). conv — доля заявок
 * периода, дошедших до брони и дальше.
 */
export function funnelOf(list, fromMs, now = Date.now()) {
  const counts = { new: 0, work: 0, booked: 0, confirmed: 0, rent: 0, done: 0, lost: 0 };
  const lost = {};
  let all = 0;
  let won = 0;
  for (const { r, deal } of list) {
    // Вопросы, заявки сотрудников и «🏢 B2B» (сотрудничество) — не клиентские сделки
    if (r.kind === 'question' || r.sender === 'staff' || r.sender === 'b2b') continue;
    const fresh = inPeriod(r.created_at, fromMs, now);
    if (fresh) { all++; if (WON.has(deal.stage)) won++; }
    if (fresh) counts.new++;
    if (inPeriod(r.taken_at, fromMs, now)) counts.work++;
    const bookedAt = deal.booking?.at || (deal.issue?.kind === 'reserve' ? deal.issue.at : null);
    if (inPeriod(bookedAt, fromMs, now)) counts.booked++;
    if (inPeriod(deal.confirmed?.at, fromMs, now)) counts.confirmed++;
    if (deal.issue?.kind === 'rent' && inPeriod(deal.issue.at, fromMs, now)) counts.rent++;
    if (deal.stage === 'done' && inPeriod(deal.issue?.to, fromMs, now)) counts.done++;
    if (deal.stage === 'lost' && inPeriod(deal.stageAt, fromMs, now)) {
      counts.lost++;
      const k = deal.lost?.reason || 'other';
      lost[k] = (lost[k] || 0) + 1;
    }
  }
  return { all, counts, lost, conv: all ? Math.round((won / all) * 100) : null };
}

/* ------------------------------------------------------------ Мини-CRM рабочего места */

const CRM_OPEN = ['new', 'work', 'b2b', 'booked', 'confirmed', 'rent'];
// Новая заявка столько ждёт — плашка краснеет; админу и владельцу она показывается только с этого момента
export const ALERT_BOSS_MIN = 15;
const monthStart = (now) => Date.parse(`${bkkDay(now).slice(0, 8)}01T00:00:00+07:00`);

/**
 * Заявки для плиток этапов (менеджер, админ, владелец — одинаково, как доска «Заявки»):
 * открытые — все (кроме архива), завершённые и отказы — за последний месяц или неделю
 * (плитки «заверш.» и «отказ» считаются за выбранный период — это делает game.js).
 * moved — последнее движение по заявке (этап, бронь, выдача, комментарий): по нему
 * видно зависшие. mine — моя заявка (взял я). Имя клиента — тем, кому открыты заявки.
 */
export function crmOf(staff, ctx) {
  const { now, deals, viewAs } = ctx;
  const today = dayStart(now);
  const month = monthStart(now);
  const since = Math.min(month, now - 7 * DAY);
  const notes = new Map(safeRows(() => q.lastNote.all()).map((x) => [x.id, x.at]));
  const clients = can(staff, 'requests.view');
  const items = [];
  for (const { r, deal } of deals) {
    if (r.archived_at) continue;
    const closed = deal.stage === 'done' ? deal.issue?.to || deal.stageAt : deal.stage === 'lost' ? deal.stageAt : null;
    if (!CRM_OPEN.includes(deal.stage) && !(closed && Date.parse(closed) >= since)) continue;
    const b = deal.booking && deal.booking.state !== 'cancelled' ? deal.booking : null;
    const moved = [deal.stageAt, r.taken_at, r.created_at, notes.get(r.id)].filter(Boolean).sort().pop();
    items.push({
      id: r.id, ch: r.channel, q: r.kind === 'question', what: b?.vehicle || r.model || r.vehicle_type || '',
      from: b?.from || r.date_from || null, to: b?.to || r.date_to || null,
      stage: deal.stage, age: minutesSince(r.created_at, now), idle: minutesSince(moved, now),
      by: r.taken_by_name || null, mine: !viewAs && isMine(r, staff), client: clients ? r.client_name || null : null,
      end: deal.stage === 'rent' ? deal.issue?.to || null : null, closed,
      prepaid: round(b?.prepaid), lost: deal.lost?.reason || null
    });
  }
  const mineDeals = viewAs ? [] : deals.filter(({ r }) => isMine(r, staff));
  const periods = { day: today, week: now - 7 * DAY, month };
  const funnel = (list) => Object.fromEntries(Object.entries(periods).map(([k, from]) => [k, funnelOf(list, from, now)]));
  return {
    items,
    since: Object.fromEntries(Object.entries(periods).map(([k, v]) => [k, new Date(v).toISOString()])),
    today: bkkDay(now),
    funnel: { all: funnel(deals), mine: viewAs ? null : funnel(mineDeals) },
    canTake: !viewAs && can(staff, 'requests.view'),
    // «Мои / Все» — у каждого (по умолчанию «Все»: менеджеры взаимозаменяемы). В «смотреть как»
    // переключатель виден, но «Мои» не нажать — свои заявки у каждого сотрудника свои
    mineToggle: !viewAs,
    mineShow: true,
    alertMin: ALERT_BOSS_MIN
  };
}
function safeRows(fn) {
  try { return fn(); } catch (err) { console.error('Game desk: notes failed:', err.message); return []; }
}

/* ------------------------------------------------------------ Входящие */

const URGENCY = { error: 0, check: 0, overdue: 1, silent: 1, snatched: 1, request: 2, task: 3, repair: 4, inventory: 4, pickup: 5, return: 5, warning: 6, info: 7 };
/** requestsFirst — у менеджера заявки клиентов впереди ошибок: клиент ждёт ответа, ошибку можно поправить после */
function sortInbox(list, { requestsFirst = false } = {}) {
  const rank = (x) => (x.kind === 'error' ? (x.level === 'error' ? 0 : URGENCY.warning)
    : x.kind === 'request' ? (requestsFirst ? -1 : x.urgent ? 1 : URGENCY.request)
      // Клиент ждёт первого слова ведущего — у менеджера рядом с новыми заявками
      : x.kind === 'silent' || x.kind === 'snatched' ? (requestsFirst ? -1 : URGENCY.silent)
      : x.kind === 'task' ? (x.urgent ? 1 : URGENCY.task) : x.kind === 'return' && x.late ? 1 : URGENCY[x.kind] ?? 9);
  return list.sort((a, b) => rank(a) - rank(b) || String(a.at || '').localeCompare(String(b.at || ''))).slice(0, INBOX_MAX);
}

function requestItems(deals, now, canTake) {
  return deals.filter(({ r }) => r.status === 'new' && !r.archived_at).slice(0, 8).map(({ r }) => {
    const age = minutesSince(r.created_at, now);
    return { kind: 'request', id: r.id, at: r.created_at, channel: r.channel, question: r.kind === 'question', what: r.model || r.vehicle_type || '',
      from: r.date_from || null, to: r.date_to || null, age, urgent: age >= URGENT_MIN, take: canTake };
  });
}

/**
 * Взял заявку и молчит (requestDeals.js silentOf): клиенту ни слова ни из портала, ни с телефона
 * компании, отметки «📱 Веду с личного номера» нет. Своя — через 1 рабочий час; others — чужие,
 * когда молчание дошло до 3 рабочих часов (админу и владельцу)
 */
function silentItems(deals, mine, { others = false } = {}) {
  return deals.filter((x) => x.deal?.silent && (mine(x) || (others && x.deal.silent.boss))).slice(0, 5).map((x) => ({
    kind: 'silent', id: x.r.id, at: x.deal.silent.since, what: x.r.model || x.r.vehicle_type || '', question: x.r.kind === 'question',
    from: x.r.date_from || null, to: x.r.date_to || null, minutes: x.deal.silent.minutes, by: mine(x) ? null : x.r.taken_by_name || null, urgent: true
  }));
}

/**
 * «⛔ Вариант заняли» (requestSnatched.js): последнюю машину модели на даты заявки забронировали — ведущему
 * строка «предложите другой вариант». Тихие отметки (бронь старше суток, первая выкатка) сюда не идут
 */
function snatchedItems(deals, mine) {
  return deals.filter((x) => x.deal?.snatched && !x.deal.snatched.quiet && mine(x)).slice(0, 5).map((x) => {
    const s = x.deal.snatched;
    return { kind: 'snatched', id: x.r.id, at: s.at, what: s.model || x.r.model || '', from: s.from, to: s.to,
      by: s.by, alts: s.alts.length + (s.combo ? 1 : 0), bot: Boolean(s.bot), urgent: true };
  });
}

function taskItems(staff, now) {
  return tasksFor(staff).filter((t) => t.mine && (t.stage === 'new' || t.stage === 'work')).slice(0, 6).map((t) => {
    const overdue = Boolean(t.due && Date.parse(t.due.length <= 10 ? `${t.due}T23:59:59+07:00` : t.due) < now);
    return { kind: 'task', id: t.id, at: t.createdAt, title: t.title, from: t.from, due: t.due, stage: t.stage, urgent: overdue || t.priority === 'urgent', priority: t.priority };
  });
}

/** Лампочки «ошибки · просрочено · боты»: боты — по факту (бот WhatsApp, наблюдатель группы, рабочая группа) */
const BOT_DOWN = new Set(['wabotDown', 'wabotUnlinked', 'wabotGroupFailed', 'waDown', 'groupFailed']);
const lampsOf = (problems, cars, { bots = true } = {}) => ({
  k: 'lamps',
  errors: problems.filter((p) => p.level === 'error').length,
  overdue: cars.filter((c) => c.overdue).length,
  // Сбой ботов — дело админа и владельца; менеджеру лампочку не показываем
  ...(bots ? { botsOk: !problems.some((p) => BOT_DOWN.has(p.code)) } : {})
});

/* Брони и аренды за сегодня — по фактам: брони «＋ Операция» (не отменённые) и выданные договоры */
let QT = null;
const qt = () => QT || (QT = {
  bookings: db.raw.prepare(`SELECT staff_email AS email FROM op_drafts WHERE status = 'done' AND COALESCE(done_at, updated_at) >= ?
    AND json_extract(form, '$.kind') = 'booking' AND (state IS NULL OR state = 'issued')`),
  rents: db.raw.prepare(`SELECT e.by_email AS email FROM vehicle_events e JOIN documents d ON d.kind = 'contract' AND d.event_id = e.id
    WHERE e.kind = 'rent' AND e.undone_at IS NULL AND e.at >= ?`)
});
/** email — чьи (null — всех: «смотреть как менеджер») */
export function dealsToday(since, email = null) {
  const mine = (rows) => rows.filter((r) => !email || String(r.email || '').toLowerCase() === email.toLowerCase()).length;
  const from = new Date(since).toISOString();
  return { bookings: mine(qt().bookings.all(from)), rents: mine(qt().rents.all(from)) };
}
/** Ошибки, которые надо исправить (заявки — не здесь: они у менеджера отдельными карточками) */
// «Нужна проверка статуса» — своей карточкой с выбором (checkItems), не общей ошибкой
const errorItems = (problems) => problemItems(problems.filter((p) => p.level === 'error' && p.group !== 'requests' && p.code !== 'needs_check'), null, 3);

/**
 * Проверка статуса: портал (отчёт группы или событие) и WS расходятся дольше 3 рабочих часов
 * (или аренда только в WS, а отчёта в группе нет) — карточка с обеими версиями и выбором
 * «Верно: группа / WS». Выбирают владелец, админ и менеджеры (can); остальным — только показ
 */
function checkItems(cars, now, { can: may = false, clients = false } = {}) {
  // Сделка версии: что сейчас (или ближайшее) с этим статусом — даты и клиент
  const dealOf = (c, status, ws) => {
    if (!status || status === 'free') return {};
    const list = (c.plan || []).filter((p) => p.kind === status && (p.src === 'ws') === ws);
    const p = list.find((x) => x.active) || list[0];
    return p ? { from: p.from || null, to: p.to || null, client: clients ? p.client?.name || null : null } : {};
  };
  return cars.filter((c) => c.needsCheck && !checkWaiting(c, now)).slice(0, 4).map((c) => {
    const wsOnly = c.source?.kind === 'ws';
    return {
      kind: 'check', ...carBase(c), vehicleId: c.vehicleId, at: c.checkSince, wsOnly, can: may, dateCheck: c.dateCheck || null,
      age: c.checkSince ? workingMinutes(Date.parse(c.checkSince), now) : null,
      portal: wsOnly ? null : { status: c.portalStatus, side: c.source?.kind === 'group' ? 'group' : c.source?.kind === 'card' ? 'card' : 'portal',
        by: c.source?.by || null, at: c.source?.at || null, ...dealOf(c, c.portalStatus, false) },
      ws: { status: c.wsStatus, ...dealOf(c, c.wsStatus, true) }
    };
  });
}

function problemItems(problems, categories, max = 3) {
  return problems.filter((p) => !categories || categories.includes(p.category)).slice(0, max)
    .map((p) => ({ kind: 'error', level: p.level === 'error' ? 'error' : 'warning', title: p.title, detail: p.detail || '', target: p.target || null }));
}

function soonItems(plan, now, hours = 4) {
  const until = now + hours * 3600000;
  // Возврат: время прошло, а техника всё ещё «в аренде» — опаздывает (клиент не вернул, продлили без отметки
  // или вернули, но не отметили). Красным, вверху; завтра станет «Срок аренды прошёл»
  return plan.filter((x) => !x.done && (x.allDay || Date.parse(x.at) <= until)).slice(0, 4)
    .map((x) => (x.kind === 'return' && Date.parse(x.at) < now ? { ...x, late: true, urgent: true, lateMin: Math.round((now - Date.parse(x.at)) / 60000) } : { ...x }));
}

/* ------------------------------------------------------------ Рабочие места */

async function bossDesk(staff, ctx) {
  const { now, lang, cars, scope } = ctx;
  const problems = await safe('problems', () => problemsNow(lang, now), []);
  const plan = todayPlan(cars, now, false);
  const rent = cars.filter((c) => c.status === 'rent').length;
  const money = scope.cash ? await safe('money', () => moneyNow(now, { investors: true })) : null;
  const today = dayStart(now);
  return {
    // Заявки (новые и «нет ответа») разбирает менеджер — у админа и владельца их во «Входящих» нет
    inbox: [
      ...checkItems(cars, now, { can: canFixDeals(staff), clients: can(staff, 'clients.view') }),
      ...errorItems(problems),
      // Заявку ведёт сам админ или владелец, а дата выдачи прошла без брони — тоже ему
      // Взяли заявку и 3 рабочих часа молчат (своя — через час)
      ...silentItems(ctx.deals || [], ({ r }) => !ctx.viewAs && isMine(r, staff), { others: true }),
      ...snatchedItems(ctx.deals || [], ({ r }) => !ctx.viewAs && isMine(r, staff)),
      ...taskItems(staff, now),
      ...soonItems(plan, now)
    ],
    panel: {
      kind: 'boss',
      // Заявки — мини-CRM, как у менеджера: плитки этапов, карточки; воронка — строкой за период
      crm: crmOf(staff, ctx),
      bots: {
        chats: botChatsActive(now).active,
        attention: (await safe('attention', () => attentionList(now), [])).length,
        asked: await safe('asked', () => q.askedSince.get(new Date(today).toISOString()).n, 0)
      }
    },
    gauges: [
      { k: 'occupancy', v: cars.length ? Math.round((rent / cars.length) * 100) : 0, n: rent, of: cars.length },
      ...(money ? [
        { k: 'revenueToday', v: round(money.profit?.today?.revenue) },
        // Прибыль = выручка − расходы за месяц (как в «Финансах»); выручка — второй строкой плитки
        { k: 'profitMonth', v: round(money.profit?.total?.profit), today: round(money.profit?.today?.profit), rev: round(money.profit?.total?.revenue), exp: round(money.profit?.total?.expenses), inv: round(money.profit?.total?.investors) }
      ] : []),
      lampsOf(problems, cars)
    ]
  };
}

async function managerDesk(staff, ctx) {
  const { now, cars, deals, viewAs } = ctx;
  const today = dayStart(now);
  // Ошибки — как у админа: менеджер их и исправляет (бронь не выдана, нужна проверка статуса…)
  const problems = await safe('problems', () => problemsNow(ctx.lang, now), []);
  const mineOf = ({ r }) => (viewAs ? r.status === 'taken' : isMine(r, staff));
  const takenToday = deals.filter((x) => mineOf(x) && x.r.taken_at && Date.parse(x.r.taken_at) >= today);
  // Ответ клиенту — только рабочие часы (10:00–19:00), как в «Обзоре»: заявка, пришедшая ночью и взятая утром, — не «10 часов ожидания»
  const answer = takenToday.length
    ? Math.round(takenToday.reduce((s, x) => s + workingMinutes(Date.parse(x.r.created_at), Date.parse(x.r.taken_at)), 0) / takenToday.length) : null;
  const made = await safe('dealsToday', () => dealsToday(today, viewAs ? null : staff.email), { bookings: 0, rents: 0 });
  const free = { car: 0, scooter: 0, moto: 0 };
  for (const c of cars) if (c.status === 'free') free[typeOf(c.type)]++;
  const withClients = can(staff, 'clients.view');
  const plan = todayPlan(cars, now, withClients);
  const canTake = !viewAs && can(staff, 'requests.view');
  // План на завтра и послезавтра (как «ближайшие 48 ч» в «Обзоре») — внизу, рядом с приборами
  const ahead = [1, 2].map((n) => ({ day: bkkDay(dayStart(now) + n * DAY), items: dayPlan(cars, now, withClients, n) }));
  return {
    inbox: [
      ...requestItems(deals, now, canTake),
      ...silentItems(deals, mineOf),
      ...snatchedItems(deals, mineOf),
      ...taskItems(staff, now),
      ...cars.filter((c) => c.overdue).slice(0, 2).map((c) => ({ kind: 'error', level: 'error', code: 'overdue', ...carBase(c) })),
      ...checkItems(cars, now, { can: canFixDeals(staff), clients: withClients }),
      // Ошибки отдела продаж (сервис, сайт и IT разбирают другие — решение владельца)
      ...errorItems(problems.filter((p) => p.category === 'sales')),
      // Бронь перенесли из Автопроката, а места выдачи или шлемов не было — уточнить у клиента за 2 дня до выдачи
      ...(await safe('wsAsk', () => wsAskItems(now, withClients), [])).map((x) => ({ ...x, model: x.vehicle })),
      ...(await safe('inventory', () => inventoryItems(now), [])),
      ...soonItems(plan, now)
    ],
    panel: {
      kind: 'manager',
      crm: crmOf(staff, ctx),
      today: plan.slice(0, 8),
      free
    },
    gauges: [
      { k: 'answer', v: answer },
      { k: 'bookedToday', v: made.bookings, rent: made.rents },
      // «Свободно сейчас» убрали: оно есть в блоке «Парк» слева; вместо — общая цифра ошибок
      lampsOf(problems, cars, { bots: false }),
      { k: 'ahead', days: ahead }
    ]
  };
}

async function financeDesk(staff, ctx) {
  const { now, cars } = ctx;
  const day = bkkDay(now);
  const money = await safe('money', () => moneyNow(now));
  const j = await safe('journal', () => cached('journal', 60000, () => moneyJournal(day, now)));
  const groupItems = (j?.feed || []).filter((x) => x.src === 'group');
  const income = groupItems.filter((x) => x.type === 'vehicle' && x.money && (x.money.received || x.money.revenue || x.money.deposit))
    .map((x) => ({ at: x.at, title: x.title, plates: x.plates, sum: round(x.money.received || (x.money.revenue + x.money.deposit)), deposit: round(x.money.deposit), method: x.method }));
  const returned = groupItems.filter((x) => x.type === 'vehicle' && x.money && x.money.returned)
    .map((x) => ({ at: x.at, title: x.title, plates: x.plates, sum: round(x.money.returned) }));
  const expenses = groupItems.filter((x) => x.type === 'expense').map((x) => ({ at: x.at, title: x.category || x.title, plates: x.plates, sum: round(x.thb) }));
  const sum = (list) => list.reduce((s, x) => s + x.sum, 0);
  const plan = todayPlan(cars, now, false);
  return {
    inbox: [
      ...(j && j.counts?.diff ? [{ kind: 'error', level: 'error', code: 'recon', n: j.counts.diff }] : []),
      ...taskItems(staff, now),
      ...soonItems(plan.filter((x) => x.kind === 'return'), now)
    ],
    panel: {
      kind: 'finance',
      day,
      status: j?.status || 'no_report',
      income: income.slice(-12),
      returned: returned.slice(-8),
      expenses: expenses.slice(-8),
      totals: { income: sum(income), returned: sum(returned), expenses: sum(expenses) },
      diff: j?.counts?.diff || 0,
      source: money?.source || 'none'
    },
    gauges: money ? [
      { k: 'safeOp', v: round(money.cashToday) },
      { k: 'safeDep', v: round(money.depositsHeld) },
      { k: 'profitToday', v: round(money.profit?.today?.profit) },
      { k: 'profitMonth', v: round(money.profit?.total?.profit), rev: round(money.profit?.total?.revenue), exp: round(money.profit?.total?.expenses) }
    ] : []
  };
}

async function serviceDesk(staff, ctx) {
  const { now, cars } = ctx;
  // Ошибки отдела «Сервис»: налог и страховка, проверки статуса со словом «сервис» (их решает и механик)
  const problems = await safe('problems', () => problemsNow(ctx.lang, now), []);
  const repairs = cars.filter((c) => c.status === 'service' || c.needsRepair).map((c) => {
    const seg = (c.segments || []).find((s) => s.kind === 'service' && Date.parse(s.from) <= now);
    return { ...carBase(c), status: c.status, needs: Boolean(c.needsRepair) && c.status !== 'service', since: seg ? seg.from : null };
  });
  const soonDate = bkkDay(now + SERVICE_DAYS * DAY);
  const maintenance = listVehicles().filter((v) => !isSold(v.plate)).map((v) => {
    const kmLeft = v.nextServiceKm && v.mileage !== null ? v.nextServiceKm - v.mileage : null;
    const date = v.nextServiceDate || null;
    return { plate: v.plate, model: v.clientModel || [v.brand, v.model].filter(Boolean).join(' '), type: typeOf(v.type), kmLeft, date };
  }).filter((v) => (v.kmLeft !== null && v.kmLeft <= SERVICE_KM) || (v.date && v.date <= soonDate))
    .sort((a, b) => (a.kmLeft ?? 1e9) - (b.kmLeft ?? 1e9)).slice(0, 6);
  const plan = todayPlan(cars, now, false);
  // Мини-CRM механика: заявки «🔧 Сервис» по этапам (как заявки у менеджера)
  await safe('jobsSync', () => syncJobsSoon(now));
  const crm = await safe('jobs', () => jobsCrm(staff, { viewAs: ctx.viewAs, now }));
  return {
    inbox: [
      ...repairs.filter((r) => r.needs).slice(0, 3).map((r) => ({ kind: 'repair', ...r })),
      ...checkItems(cars.filter(isServiceCheck), now, { can: canFixDeals(staff) || canServiceFix(staff) }),
      ...errorItems(problems.filter((p) => p.category === 'service')),
      ...(await safe('inventory', () => inventoryItems(now), [])),
      ...taskItems(staff, now),
      ...soonItems(plan.filter((x) => x.kind === 'return'), now),
      ...maintenance.filter((m) => m.kmLeft !== null && m.kmLeft <= 0).slice(0, 2).map((m) => ({ kind: 'error', level: 'warning', code: 'service_due', ...m }))
    ],
    panel: { kind: 'service', repairs, maintenance, returns: plan.filter((x) => x.kind === 'return').slice(0, 6), jobs: crm, canOpen: canSeeJobs(staff) },
    gauges: [
      { k: 'onLine', v: cars.filter((c) => c.status !== 'service').length, of: cars.length },
      { k: 'inRepair', v: cars.filter((c) => c.status === 'service').length },
      { k: 'needsRepair', v: repairs.filter((r) => r.needs).length },
      { k: 'serviceSoon', v: maintenance.length }
    ]
  };
}

/**
 * Куда ехать курьеру: выдача — из формы брони (доставка или «заберёт в офисе», адрес, время);
 * возврат — из договора аренды и его брони (забрать у клиента, адрес, время). Нет данных — пусто
 */
function placeOf(x) {
  const parse = (t) => { try { return JSON.parse(t || '{}') || {}; } catch { return {}; } };
  const formOf = (id) => (id ? parse(q.opForm.get(id)?.form) : null);
  try {
    if (x.kind === 'pickup') {
      const e = x.opId ? bookingExtras(formOf(x.opId) || {}) : null;
      if (!e) return null;
      // Перенос из Автопроката места и времени не знает: «в офисе» и «12:00» там стоят, пока человек не поправил
      const ws = formOf(x.opId)?.wsImport;
      return { delivery: e.handover ? e.handover === 'delivery' : Boolean(e.address || e.deliveryFee), address: e.address || '', time: e.time || '',
        ...(ws && e.handover !== 'delivery' && !ws.placeFrom ? { placeGuess: true } : {}), ...(ws && e.time === ws.startTime ? { timeGuess: true } : {}) };
    }
    // Сказал клиент или решил диспетчер — это новее договора (returnPlan.js)
    const own = returnPlace(x.plate, bangkokDay(Date.parse(x.at)));
    const doc = parse(q.rentDoc.get(x.plate)?.data);
    const pick = (doc.extras || []).find((v) => v.key === 'pickup');
    const e = doc.bookingOpId ? bookingExtras(formOf(doc.bookingOpId) || {}) : null;
    // Забор оплачен в договоре: второй раз деньги за него не берём
    const paid = Boolean(pick || e?.returnPickup);
    if (own) return { ...own, address: own.address || (own.delivery ? e?.address || '' : ''), ...(paid ? { fee: 0 } : {}) };
    if (!paid) return null;
    return { delivery: true, address: e?.address || '', time: e?.returnTime || pick?.time || '', fee: 0 };
  } catch (err) {
    console.error('Game desk: place failed:', err.message);
    return null;
  }
}
export const withPlaces = (list) => list.map((x) => ({ ...x, place: placeOf(x) }));

/** Выдачи из группы: место, время и «@» курьера — из отчёта о брони (deliveries.js) */
async function routeOf(list) {
  const phones = await staffPhones().catch(() => new Map());
  return withPlaces(list).map(whereTo).map(({ report, ...x }) => {
    if (!report || !x.place?.delivery) return x;
    const t = taskOf(report.row, phones, false);
    return { ...x, place: { ...x.place, address: x.place.address || t.location }, who: t.assignees };
  });
}

async function deliveryDesk(staff, ctx) {
  const { now, cars, viewAs } = ctx;
  const withClients = can(staff, 'clients.view');
  const plan = await routeOf(todayPlan(cars, now, withClients));
  const wallet = viewAs ? null : await safe('wallet', () => walletOf(staff.name, now));
  const done = plan.filter((x) => x.done).length;
  // Задания из рабочей группы «To pick up / To change» с @курьером — свои и никому не поручённые;
  // владелец и админ («смотреть как») видят все с именем курьера
  const group = await safe('courierTasks', () => courierTasks({ who: viewAs ? null : staff.name || null, now, cars, withClients }), []);
  // Замены по брони-комбо на сегодня и завтра — тоже задание «To change» (никому не поручено: берёт любой курьер)
  const combo = await safe('comboSwapTasks', () => comboSwapTasks(now, withClients).map((x) => ({ ...x, kind: 'task', mine: false, nobody: true })), []);
  const tasks = [...combo, ...group];
  return {
    inbox: [...taskItems(staff, now), ...soonItems(plan, now)],
    // Маршрут на сегодня и что на завтра — по времени, с адресом доставки или забора
    panel: { kind: 'delivery', route: plan.slice(0, 12), tasks, tomorrow: (await routeOf(dayPlan(cars, now, withClients, 1))).slice(0, 12) },
    gauges: [
      { k: 'route', v: done, of: plan.length },
      { k: 'wallet', v: wallet ? wallet.op : null, dep: wallet ? wallet.dep : null }
    ]
  };
}

async function marketingDesk(staff, ctx) {
  const { now, deals } = ctx;
  const report = await safe('marketing', () => cached('mkt', 300000, () => marketingReport('week', now)));
  const sources = (report?.sources || []).filter((s) => s.active && (s.metrics.leads || s.metrics.cost))
    .sort((a, b) => b.metrics.leads - a.metrics.leads).slice(0, 6)
    .map((s) => ({ name: s.name, kind: s.kind, leads: s.metrics.leads, booked: s.metrics.booked, cost: round(s.metrics.cost) }));
  const week = deals.filter(({ r }) => r.kind !== 'question' && Date.parse(r.created_at) >= now - 7 * DAY);
  const asks = new Map();
  for (const { r } of week) { const k = String(r.model || r.vehicle_type || '').trim(); if (k) asks.set(k, (asks.get(k) || 0) + 1); }
  const f = funnelOf(deals, now - 7 * DAY, now);
  // Брони, сделанные за неделю (воронка накопительная: этапы не суммируем)
  const won = f.counts.booked;
  const cost = (report?.sources || []).reduce((s, x) => s + (x.active ? x.metrics.cost || 0 : 0), 0);
  const today = dayStart(now);
  return {
    inbox: [...taskItems(staff, now), ...problemItems(await safe('problems', () => problemsNow(ctx.lang, now), []), ['marketing'], 3)],
    panel: {
      kind: 'marketing',
      sources,
      asks: [...asks].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([what, n]) => ({ what, n })),
      lostExpensive: f.lost.expensive || 0
    },
    gauges: [
      { k: 'leadsToday', v: deals.filter(({ r }) => r.kind !== 'question' && Date.parse(r.created_at) >= today).length },
      { k: 'conv', v: f.conv },
      { k: 'costPerBooking', v: won && cost ? round(cost / won) : null }
    ]
  };
}

/** Кого смотреть: агент — источник, инвестор — сотрудник с долей */
function agentSources() {
  return allSources().filter((s) => s.active && ['agent', 'partner', 'agency'].includes(s.kind)).map((s) => ({ id: s.id, name: s.name }));
}

async function agentDesk(staff, ctx) {
  const { now, viewAs, who } = ctx;
  const url = new URL('http://desk/?prices=0');
  if (viewAs) url.searchParams.set('source', String(who));
  const d = await agentCabinetData(staff, url);
  const month = bkkDay(now).slice(0, 7);
  const day = bkkDay(now);
  const accMonth = d.accruals.filter((a) => bkkDay(Date.parse(a.at)).slice(0, 7) === month);
  const income = accMonth.reduce((s, a) => s + a.amount, 0);
  const todayIncome = d.accruals.filter((a) => bkkDay(Date.parse(a.at)) === day).reduce((s, a) => s + a.amount, 0);
  const clients = d.requests.slice(0, 8).map((r) => ({
    id: r.id, name: r.clientName || '', what: r.model || r.vehicleType || '', stage: r.stage,
    earned: round(r.rentals.filter((x) => x.accrued).reduce((s, x) => s + x.commission, 0)),
    waiting: round(r.rentals.filter((x) => !x.accrued).reduce((s, x) => s + x.commission, 0))
  }));
  const fresh = d.accruals.filter((a) => now - Date.parse(a.at) < 2 * DAY).slice(0, 3)
    .map((a) => ({ kind: 'info', code: 'accrued', at: a.at, what: a.model, sum: round(a.amount) }));
  const newToday = d.requests.filter((r) => bkkDay(Date.parse(r.createdAt)) === day).length;
  const won = d.requests.filter((r) => ['rental', 'booked'].includes(r.stage)).length;
  return {
    inbox: [
      ...fresh,
      ...(newToday ? [{ kind: 'info', code: 'leads', n: newToday }] : []),
      ...(d.commission.balance > 0 ? [{ kind: 'info', code: 'balance', sum: round(d.commission.balance) }] : [])
    ],
    panel: {
      kind: 'agent', source: d.source.name, percent: d.commission.percent, income: round(income), balance: round(d.commission.balance),
      pending: round(d.commission.pending), clients, visits: d.visits.days30, rentals: accMonth.length,
      byMonth: lastMonths(d.accruals.map((a) => ({ month: bkkDay(Date.parse(a.at)).slice(0, 7), amount: a.amount })), month)
    },
    money: [{ k: 'income', v: round(income) }, { k: 'today', v: round(todayIncome) }],
    gauges: [
      { k: 'today', v: round(todayIncome) },
      { k: 'conv', v: d.requests.length ? Math.round((won / d.requests.length) * 100) : null },
      { k: 'percent', v: d.commission.percent }
    ]
  };
}

/** Суммы за последние 3 месяца (для столбиков дохода) */
function lastMonths(items, current) {
  const months = [];
  for (let i = 2; i >= 0; i--) {
    const [y, m] = current.split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    months.push(d.toISOString().slice(0, 7));
  }
  return months.map((month) => ({ month, amount: round(items.filter((x) => x.month === month).reduce((s, x) => s + x.amount, 0)) }));
}

async function investorDesk(staff, ctx) {
  const { now, viewAs, who } = ctx;
  const url = new URL('http://desk/');
  if (viewAs) url.searchParams.set('staff', String(who));
  const d = await investorCabinetData(staff, url);
  const byPlate = new Map(d.rows.map((r) => [low(r.plate), r]));
  const cars = d.fleet.map((v) => {
    const r = byPlate.get(low(v.plate)) || {};
    return { plate: v.plate, model: v.model, type: typeOf(v.type), status: v.status, until: v.until || null, revenue: round(r.revenue), amount: round(r.amount) };
  });
  const month = bkkDay(now).slice(0, 7);
  return {
    inbox: [
      ...cars.filter((c) => c.status === 'service').map((c) => ({ kind: 'info', code: 'repair', plate: c.plate, model: c.model })),
      ...cars.filter((c) => c.status === 'rent' && c.until).slice(0, 3).map((c) => ({ kind: 'info', code: 'rented', plate: c.plate, model: c.model, until: c.until })),
      ...(d.money.balance > 0 ? [{ kind: 'info', code: 'balance', sum: round(d.money.balance) }] : [])
    ],
    panel: {
      kind: 'investor', name: d.investor.name, percent: d.investor.percent, expected: round(d.money.expected), balance: round(d.money.balance),
      cars, byMonth: lastMonths(d.history, month).map((x) => (x.month === month ? { ...x, amount: round(d.money.expected) } : x))
    },
    money: [{ k: 'income', v: round(d.money.expected) }, { k: 'balance', v: round(d.money.balance) }],
    gauges: [
      { k: 'busy', v: cars.length ? Math.round((cars.filter((c) => c.status === 'rent').length / cars.length) * 100) : 0, n: cars.filter((c) => c.status === 'rent').length, of: cars.length },
      { k: 'income', v: round(d.money.expected) },
      { k: 'balance', v: round(d.money.balance) }
    ]
  };
}

/** «Просмотр»: роль без места в игре (например, агент без источника) — только мир и занятость парка, без заявок, ошибок и денег */
async function viewerDesk(staff, { cars }) {
  const rent = cars.filter((c) => c.status === 'rent').length;
  return {
    inbox: [{ kind: 'info', code: 'no_role' }],
    panel: { kind: 'viewer' },
    gauges: [{ k: 'occupancy', v: cars.length ? Math.round((rent / cars.length) * 100) : 0, n: rent, of: cars.length }]
  };
}

const DESKS = {
  owner: bossDesk, admin: bossDesk, viewer: viewerDesk,
  manager: managerDesk, finance: financeDesk, service: serviceDesk, delivery: deliveryDesk, marketing: marketingDesk,
  agent: agentDesk, investor: investorDesk
};

/** Свой кошелёк — сколько на руках операционных денег и залогов (кто с деньгами не работает — пусто) */
async function walletMoney(staff, viewAs, now) {
  if (viewAs) return [];
  const w = await safe('wallet', () => walletOf(staff.name, now));
  if (!w) return [];
  return [{ k: 'walletOp', v: round(w.op) }, ...(w.dep === null || w.dep === undefined ? [] : [{ k: 'walletDep', v: round(w.dep) }])];
}

/** Касса и залоги компании — в верхней строке у финансиста */
async function cashMoney(now) {
  const m = await safe('money', () => moneyNow(now));
  return m ? [{ k: 'cash', v: round(m.cashToday) }, { k: 'deps', v: round(m.depositsHeld) }] : [];
}

/** Владелец и админ: вместо двух касс — свободные деньги и собственный капитал (как в Telegram в 19:30) */
async function bossMoney(now) {
  const s = await safe('balance', async () => (await import('./balance.js')).balanceShortCached(now));
  if (!s) return cashMoney(now);
  const usd = (n) => (s.usd ? Math.round(n / s.usd) : null);
  return [{ k: 'free', v: round(s.free), usd: usd(s.free) }, { k: 'equity', v: round(s.equity), usd: usd(s.equity) }];
}

/**
 * GET /api/staff/home?lang=&as= — свой рабочий экран «🏠 Мой день» (вкладка портала): то же, что рабочее
 * место роли в Игре, без карты. Менеджер, механик, курьер; галочка «Игра» не нужна. Владелец и админ
 * могут посмотреть экран роли (as=manager|service|delivery) — без своих заявок и кошелька.
 * Смен («на смене с …») и перерыва здесь нет — решение владельца: смены видны только в Игре
 */
export async function homeDesk(staff, req, res, url) {
  const now = Date.now();
  const mine = homeRoleOf(staff);
  const boss = isBoss(deskRoleOf(staff));
  const asked = url.searchParams.get('as');
  const role = boss && ['manager', 'service', 'delivery'].includes(asked) ? asked : mine;
  if (!role) throw new HttpError(403, 'no_home');
  const viewAs = role !== mine;
  // После своего действия («✋ Беру», «✋ Принял») — заявки без 30-секундного кэша, сразу на новом этапе
  if (url.searchParams.get('fresh') === '1') memo.delete('deals');
  const lang = ['en', 'ru', 'th'].includes(url.searchParams.get('lang')) ? url.searchParams.get('lang') : 'en';
  const scope = worldScope(staff, deskRoleOf(staff), []);
  const [cars, deals] = await Promise.all([fleetNow(), safe('deals', () => dealsNow(now), [])]);
  const desk = await DESKS[role](staff, { now, lang, cars, deals, scope, viewAs, who: null });
  sendJson(res, 200, {
    role, viewAs,
    me: { name: staff.name || staff.email || '' },
    money: await walletMoney(staff, viewAs, now),
    inbox: sortInbox(desk.inbox || [], { requestsFirst: role === 'manager' }),
    panel: desk.panel,
    gauges: desk.gauges || []
  });
}

/** GET /api/staff/game/desk?as=&who=&lang= */
/** POST /api/staff/game/layout — своя расстановка блоков: для своей роли, у админа и владельца — и для «смотреть как» */
export async function gameLayoutSave(staff, req, res) {
  if (!gameAllowed(staff)) throw new HttpError(403, 'no_game');
  const own = deskRoleOf(staff);
  return saveMyLayout(staff, req, res, { allowed: (role) => role === own || (isBoss(own) && DESK_ROLES.includes(role)) });
}

/** POST /api/staff/game/layout/role — стандарт расстановки для роли (админ и владелец) */
export async function gameLayoutRole(staff, req, res) {
  if (!gameAllowed(staff)) throw new HttpError(403, 'no_game');
  return saveRoleLayout(staff, req, res, { boss: isBoss(deskRoleOf(staff)) });
}

export async function gameDesk(staff, req, res, url) {
  if (!gameAllowed(staff)) throw new HttpError(403, 'no_game');
  const now = Date.now();
  const own = deskRoleOf(staff);
  if (own === 'guest') {
    return sendJson(res, 200, { role: own, own, boss: false, viewAs: false, roles: [], who: null, me: { name: '' }, layout: { mine: null, role: null }, ...guestDesk(await fleetNow()) });
  }
  const boss = isBoss(own);
  const asked = url.searchParams.get('as');
  const role = boss && DESK_ROLES.includes(asked) ? asked : own;
  const viewAs = role !== own && !(own === 'admin' && role === 'owner');
  const lang = ['en', 'ru', 'th'].includes(url.searchParams.get('lang')) ? url.searchParams.get('lang') : 'en';

  // Агент и инвестор при «смотреть как» — выбранный (по умолчанию первый)
  let who = null;
  if (viewAs && role === 'agent') {
    const list = agentSources();
    const id = Number(url.searchParams.get('who')) || list[0]?.id || 0;
    if (!list.some((s) => s.id === id)) throw new HttpError(404, 'no_agents');
    who = { id, list };
  }
  if (viewAs && role === 'investor') {
    const list = investorList().map((p) => ({ id: p.id, name: p.name }));
    const id = Number(url.searchParams.get('who')) || list[0]?.id || 0;
    if (!list.some((p) => p.id === id)) throw new HttpError(404, 'no_investors');
    who = { id, list };
  }

  const scope = worldScope(staff, own, []);
  const outsider = role === 'agent' || role === 'investor';
  const [cars, deals] = outsider ? [[], []] : await Promise.all([fleetNow(), safe('deals', () => dealsNow(now), [])]);
  const ctx = { now, lang, cars, deals, scope, viewAs, who: who?.id ?? null };
  const desk = await DESKS[role](staff, ctx);

  // Деньги в верхней строке: касса — руководству, финансисту и менеджеру (если им видны деньги компании)
  // Деньги в верхней строке: касса и залоги компании — владельцу, админу и финансисту;
  // остальным сотрудникам — только свой кошелёк; агенту и инвестору — свой доход (из их рабочего места)
  let money = desk.money || [];
  if (['owner', 'admin'].includes(role)) money = await bossMoney(now);
  else if (role === 'finance') money = await cashMoney(now);
  else if (!['agent', 'investor'].includes(role)) money = await walletMoney(staff, viewAs, now);

  sendJson(res, 200, {
    role, own, boss, viewAs,
    // «Смотреть как» агента и инвестора — только когда в портале есть хоть один
    roles: boss ? DESK_ROLES.filter((r) => !(r === 'agent' && !agentSources().length) && !(r === 'investor' && !investorList().length)) : [],
    who: who ? { id: who.id, list: who.list } : null,
    me: { name: staff.name || staff.email || '' },
    money,
    inbox: sortInbox(desk.inbox || [], { requestsFirst: role === 'manager' }),
    // Расстановка блоков на компьютере: своя (для этой роли) и стандарт роли
    layout: layoutsFor(staff, role),
    panel: desk.panel,
    gauges: desk.gauges || []
  });
}
