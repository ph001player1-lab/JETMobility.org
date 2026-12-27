/**
 * ============================================================================
 * Отчёты в Telegram: маркетинг, продажи, сервис (+ разбор диалогов ИИ)
 * ============================================================================
 * Каждый день в 19:30 по Бангкоку (время — в «Настройках» → «📊 Отчёты»):
 *   - лично админу (кому — там же; по умолчанию все админы; Telegram — кнопкой
 *     «🔗 Привязать мой Telegram» там же или Telegram ID в «Доступах»)
 *     три сообщения: 📣 Маркетинг, 💼 Продажи (с разбивкой по сотрудникам и разбором
 *     диалогов ИИ — почему клиенты ушли без заявки), 🔧 Сервис;
 *   - в рабочую группу — продажи и сервис общими цифрами: без денег, сотрудников и разбора.
 * По понедельникам (10:30) — итог прошлой недели (пн–вс) со сравнением с неделей раньше.
 *
 * Отчёт за день — с прошлого отчёта (обычно «вчера 19:30 → сегодня 19:30»), чтобы
 * вечер и ночь не выпадали; сайты — за сегодняшний день (их считаем по дням).
 * Цифры — только из портала: заявки, переписка, «＋ Операция», статусы, задачи механику.
 * В разбор ИИ уходит только текст переписки: без имён, телефоны и почты скрыты.
 *
 * Запросить вручную: «Прислать сейчас» в настройках (себе лично), /report — лично
 * боту (владелец и админ), /report в рабочей группе — версия для группы.
 * ============================================================================
 */

import crypto from 'node:crypto';
import * as db from './db.js';
import { config } from './config.js';
import { escapeHtml, formatThb } from './format.js';
import { DAY_MS, BANGKOK_MS, bangkokDay, workingMinutes } from './util.js';
import { siteStats, sitePeople, SITE_HOSTS } from './siteStats.js';
import { sourceByCode } from './marketing.js';
import { chatKeyOf, outOfCount } from './dialogKind.js';
import { opsBetween } from './opsRegistry.js';
import { payCategoryName } from './payCategories.js';
import { getPortalSnapshot } from './fleet.js';
import { twinMap } from './moneyTwins.js';
import { incomeNature } from './incomeNature.js';
import { bookingOutlook } from './dashboard.js';
import { listVehicles } from './fleetStore.js';
import { isSold } from './sold.js';
import { docState, serviceState } from './vehicleCare.js';
import { activeStaff } from './access.js';
import { sendMessage, telegramEnabled, telegramBotUsername } from './telegram/api.js';
import { getStaffChatId, sendToStaffGroup } from './staff.js';
import { gReport as g, gnReport as gn, groupLang, groupLocale } from './groupTexts.js';
import { analyzeDialogs } from './reportAi.js';
import { saveVerdicts } from './dialogs.js';
import { aiBotSettings } from './itSettings.js';
import { timed } from './metrics.js';
import { HttpError, sendJson, readJson } from './http.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { prepayReviewsBetween } from './prepayReviews.js';
import { draftCounts } from './siteDrafts.js';
import { isStaffDialog } from './staffSender.js';
import { observerAccuracy, accuracyLow, observerWeekTask } from './analystObserver.js';

export const LOST_KEYS = ['expensive', 'no_vehicle', 'no_answer', 'changed_mind', 'no_show', 'other'];
const DOCS_DAYS = 14;
const STALE_JOB_DAYS = 3;
// Telegram принимает до 4096 символов в сообщении
const MAX_TEXT = 3900;
const RECIPIENT_ROLES = ['admin', 'owner'];

const q = {
  requests: db.raw.prepare(`SELECT id, created_at, channel, kind, status, source_ref, site_host, heard_from, client_chat_id, client_phone, taken_at, taken_by_name
    FROM requests WHERE created_at >= ? AND created_at < ? AND channel != 'test' AND merged_into IS NULL AND (sender IS NULL OR sender NOT IN ('staff', 'b2b')) ORDER BY id`),
  taken: db.raw.prepare(`SELECT id, created_at, taken_at, taken_by_name FROM requests
    WHERE taken_at >= ? AND taken_at < ? AND channel != 'test' AND merged_into IS NULL AND (sender IS NULL OR sender NOT IN ('staff', 'b2b'))`),
  waiting: db.raw.prepare(`SELECT COUNT(*) n FROM requests WHERE status = 'new' AND channel != 'test' AND archived_at IS NULL AND merged_into IS NULL AND (sender IS NULL OR sender NOT IN ('staff', 'b2b'))`),
  lost: db.raw.prepare(`SELECT rs.request_id, rs.lost_reason, rs.stage_by FROM request_stages rs JOIN requests r ON r.id = rs.request_id
    WHERE rs.stage = 'lost' AND rs.stage_at >= ? AND rs.stage_at < ? AND r.channel != 'test' AND (r.sender IS NULL OR r.sender NOT IN ('staff', 'b2b'))`),
  dialogs: db.raw.prepare(`SELECT m.chat_key, c.channel, c.address, c.phone, c.created_at, MIN(m.at) first_at, MAX(m.at) last_at, COUNT(*) n
    FROM bot_messages m JOIN bot_chats c ON c.chat_key = m.chat_key
    WHERE m.who = 'client' AND m.at >= ? AND m.at < ? GROUP BY m.chat_key ORDER BY last_at`),
  refVisits: db.raw.prepare('SELECT COALESCE(SUM(n), 0) n FROM marketing_visits WHERE day >= ? AND day <= ?'),
  money: db.raw.prepare('SELECT id, dir, kind, category, thb, plate, note FROM cash_moves WHERE deleted_at IS NULL AND at >= ? AND at < ?'),
  jobs: db.raw.prepare('SELECT stage, stage_at, created_at FROM service_jobs')
};

const iso = (ms) => new Date(ms).toISOString();
const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const inc = (map, key, n = 1) => map.set(key, (map.get(key) || 0) + n);
const sorted = (map) => [...map].sort((a, b) => b[1] - a[1]);

/* ------------------------------------------------------------ Настройки */

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DEFAULTS = { on: true, time: '19:30', weekly: true, weeklyTime: '10:30', group: true, ai: true };

export class ReportError extends Error {
  constructor(code) { super(code); this.code = code; }
}

/** { on, time, weekly, weeklyTime, group, ai, to: [id] | null } */
export function reportSettings() {
  const saved = parse(db.getSetting('reports_settings'), {}) || {};
  const out = { ...DEFAULTS };
  for (const k of ['on', 'weekly', 'group', 'ai']) if (typeof saved[k] === 'boolean') out[k] = saved[k];
  for (const k of ['time', 'weeklyTime']) if (TIME_RE.test(saved[k] || '')) out[k] = saved[k];
  out.to = Array.isArray(saved.to) ? saved.to.map(String).filter(Boolean) : null;
  return out;
}

export function saveReportSettings(input) {
  const s = reportSettings();
  const out = { ...s };
  for (const k of ['on', 'weekly', 'group', 'ai']) if (k in input) out[k] = Boolean(input[k]);
  for (const k of ['time', 'weeklyTime']) {
    if (!(k in input)) continue;
    const v = String(input[k] || '').trim();
    if (!TIME_RE.test(v)) throw new ReportError('bad_time');
    out[k] = v;
  }
  if ('to' in input) {
    if (input.to !== null && !Array.isArray(input.to)) throw new ReportError('bad_list');
    const allowed = new Set(candidates().map((c) => c.id));
    out.to = input.to === null ? null : [...new Set(input.to.map(String))].filter((id) => allowed.has(id));
  }
  db.setSetting('reports_settings', JSON.stringify(out));
  return reportSettings();
}

/** Telegram, привязанный ссылкой из портала: { почта: chat id } */
const linkedTelegram = () => parse(db.getSetting('reports_tg'), {}) || {};

/**
 * Кому можно слать отчёты: главные админы (из настроек сервера — в «Доступы» их не внести)
 * и владельцы и админы из «Доступов». Telegram — привязанный ссылкой, иначе из «Доступов».
 * id — строка: номер сотрудника или «main:почта».
 */
export function candidates() {
  const linked = linkedTelegram();
  const staff = activeStaff().filter((s) => RECIPIENT_ROLES.includes(s.roleId))
    .map((s) => ({ id: String(s.id), name: s.name || s.email, role: s.roleId, email: s.email || '', telegramId: String((s.email && linked[s.email]) || s.telegramId || '') }));
  const main = config.staff.extraEmails.filter((email) => !staff.some((s) => s.email === email))
    .map((email) => ({ id: `main:${email}`, name: email, role: 'admin', email, telegramId: String(linked[email] || '') }));
  return [...main, ...staff];
}

/* Привязка Telegram ссылкой: портал даёт t.me/<бот>?start=rep_<код>, человек жмёт «Start» —
   бот запоминает его чат для отчётов. Код — на 30 минут, один раз. */
const LINK_MS = 30 * 60 * 1000;

function reportLink(email) {
  const links = parse(db.getSetting('reports_links'), {}) || {};
  const now = Date.now();
  for (const [k, v] of Object.entries(links)) if (!(v?.until > now)) delete links[k];
  let link = links[email];
  if (!link || link.until - now < 5 * 60 * 1000) {
    link = { token: crypto.randomBytes(9).toString('base64url'), until: now + LINK_MS };
    links[email] = link;
  }
  db.setSetting('reports_links', JSON.stringify(links));
  return link.token;
}

/** /start rep_<код> лично боту — запомнить этот чат для отчётов; null — код не найден или устарел */
export function linkReportTelegram(token, chatId) {
  const links = parse(db.getSetting('reports_links'), {}) || {};
  const email = Object.keys(links).find((e) => links[e]?.token === String(token || '') && links[e].until > Date.now());
  if (!email || !chatId) return null;
  delete links[email];
  db.setSetting('reports_links', JSON.stringify(links));
  db.setSetting('reports_tg', JSON.stringify({ ...linkedTelegram(), [email]: String(chatId) }));
  console.log(`Reports: Telegram linked for ${email}`);
  return candidates().find((c) => c.email === email) || { email };
}

/** Получатели: выбранные в настройках, по умолчанию — все админы */
export function reportRecipients(settings = reportSettings()) {
  const list = candidates();
  return settings.to ? list.filter((c) => settings.to.includes(c.id)) : list.filter((c) => c.role === 'admin');
}

/* ------------------------------------------------------------ Период */

const dayStart = (ms) => Math.floor((ms + BANGKOK_MS) / DAY_MS) * DAY_MS - BANGKOK_MS;

/**
 * Период отчёта. day — с прошлого отчёта по расписанию (не раньше 48 ч назад; первый раз — сутки),
 * сайты — за сегодня. week — прошлая неделя пн–вс; prev — неделя до неё.
 */
export function reportWindow(kind, now = Date.now()) {
  if (kind === 'week') {
    const today = dayStart(now);
    const dow = (new Date(today + BANGKOK_MS).getUTCDay() + 6) % 7;
    const to = today - dow * DAY_MS;
    const from = to - 7 * DAY_MS;
    return { kind, from, to, now, siteFrom: bangkokDay(from), siteTo: bangkokDay(to - 1), prev: { from: from - 7 * DAY_MS, to: from } };
  }
  const last = Date.parse(db.getSetting('reports_daily_to') || '');
  const from = Number.isFinite(last) && last < now - 30 * 60000 && last > now - 48 * 3600000 ? last : now - DAY_MS;
  return { kind: 'day', from, to: now, now, siteFrom: bangkokDay(now), siteTo: bangkokDay(now) };
}

/* ------------------------------------------------------------ Сбор цифр */

const CHANNELS = ['telegram', 'whatsapp', 'site', 'agent'];
const channelOf = (c) => (CHANNELS.includes(c) ? c : 'other');

/** Источник заявки для отчёта: ссылка источника, сайт, ответ «откуда узнали» */
function sourceOf(r) {
  const s = r.source_ref ? sourceByCode(r.source_ref) : null;
  if (s) return s.name;
  // С сайта: форма или бронь с сайта, отправленная в WhatsApp / Telegram (siteDrafts.js)
  if (r.site_host) return r.site_host;
  const heard = String(r.heard_from || '').split(':')[0].trim();
  return heard || null;
}

function collectMarketing(win, requests, dialogs) {
  const site = siteStats(win.siteFrom, win.siteTo);
  // Посетители — люди за период (уникальные, без роботов и превью ссылок)
  const people = sitePeople(win.siteFrom, win.siteTo);
  const hosts = SITE_HOSTS.map((host) => ({
    host,
    visitors: people.byHost.get(host) || 0,
    views: site.views.filter((v) => v.host === host).reduce((s, v) => s + v.n, 0)
  }));
  const refs = new Map();
  for (const r of site.refs) if (r.value) inc(refs, r.value, r.n);
  const byChannel = new Map();
  for (const d of dialogs) inc(byChannel, channelOf(d.channel));
  const leads = requests.filter((r) => r.kind !== 'question');
  const sources = new Map();
  for (const r of leads) inc(sources, sourceOf(r) || '');
  const keys = new Set(requests.map(chatKeyOf).filter(Boolean));
  // Заявка уже была или клиент только нажал «Старт» — в долю «диалог → заявка» не входят
  const skip = [...outOfCount(dialogs, keys, win).values()];
  // Брони с сайта: дошли в WhatsApp / Telegram по коду, оставили только телефон, нажали и не отправили
  const drafts = draftCounts(iso(win.from), iso(win.to));
  const phoneOnly = leads.filter((r) => r.channel === 'site').length;
  return {
    siteBook: drafts.made || phoneOnly ? { ...drafts, phone: phoneOnly } : null,
    hosts,
    refs: sorted(refs).slice(0, 4),
    refVisits: q.refVisits.get(win.siteFrom, win.siteTo).n,
    dialogs: dialogs.length,
    freshClients: dialogs.filter((d) => Date.parse(d.created_at) >= win.from).length,
    byChannel: sorted(byChannel),
    leads: leads.length,
    questions: requests.length - leads.length,
    withRequest: dialogs.filter((d) => keys.has(d.chat_key)).length,
    // Диалоги, которые могли стать заявкой: доля считается от них
    dialogsBase: dialogs.length - skip.length,
    dialogsHad: skip.filter((x) => x.kind === 'had').length,
    dialogsEmpty: skip.filter((x) => x.kind === 'empty').length,
    sources: sorted(sources)
  };
}

function collectSales(win, requests, ops) {
  const fromIso = iso(win.from);
  const toIso = iso(win.to);
  const managers = new Map();
  const mgr = (name) => {
    const key = String(name || '').trim() || '—';
    if (!managers.has(key)) managers.set(key, { taken: 0, booked: 0, lost: 0 });
    return managers.get(key);
  };
  const taken = q.taken.all(fromIso, toIso);
  const waits = taken.map((r) => workingMinutes(Date.parse(r.created_at), Date.parse(r.taken_at)));
  for (const r of taken) mgr(r.taken_by_name).taken++;
  const bookings = ops.filter((o) => o.kind === 'booking' && o.state !== 'cancelled');
  for (const b of bookings) mgr(b.by).booked++;
  const lost = q.lost.all(fromIso, toIso);
  const lostBy = new Map();
  for (const l of lost) {
    inc(lostBy, LOST_KEYS.includes(l.lost_reason) ? l.lost_reason : 'other');
    mgr(l.stage_by).lost++;
  }
  const moneyIn = new Map();
  let deposits = 0;
  let refunds = 0;
  let sold = 0;
  // Выдачу, бронь, продление или возврат оформил сотрудник, а бухгалтер внесла те же деньги — один раз, по её записи (moneyTwins.js)
  const { deskByIssue, outLeft } = twinMap();
  for (const m of q.money.all(fromIso, toIso)) {
    if (deskByIssue.has(m.id)) continue;
    // Продажа техники — отдельной строкой; свои деньги со счёта в кассу — не приход
    const nature = m.kind === 'income' && m.category === 'other' ? incomeNature(m.note, m.plate)?.nature : null;
    if (nature === 'sale') sold += m.thb;
    if (nature && nature !== 'booking') continue;
    if (m.dir === 'in' && m.category === 'deposit') deposits += m.thb;
    else if (m.dir === 'in') inc(moneyIn, nature === 'booking' ? 'rent' : m.category, m.thb);
    if (m.dir === 'out' && m.kind === 'deposit_refund') refunds += outLeft.get(`pm${m.id}`) ?? m.thb;
  }
  return {
    leads: requests.filter((r) => r.kind !== 'question').length,
    questions: requests.filter((r) => r.kind === 'question').length,
    taken: taken.length,
    waitingNow: q.waiting.get().n,
    waitAvg: waits.length ? Math.round(waits.reduce((s, n) => s + n, 0) / waits.length) : null,
    waitMax: waits.length ? Math.max(...waits) : null,
    bookings: bookings.length,
    bookingSum: bookings.reduce((s, b) => s + (b.booking?.total || 0), 0),
    prepaid: bookings.reduce((s, b) => s + (b.booking?.prepaid || 0), 0),
    // Брони с предоплатой ниже правил компании (список владельцу и админу)
    prepayLow: prepayReviewsBetween(fromIso, toIso).length,
    issues: ops.filter((o) => o.src === 'event' && o.status === 'rent' && o.state === 'done').length,
    returns: ops.filter((o) => o.kind === 'return' && o.state === 'done').length,
    lost: lost.length,
    lostBy: sorted(lostBy),
    moneyIn: sorted(moneyIn),
    moneyTotal: [...moneyIn.values()].reduce((s, n) => s + n, 0),
    deposits,
    refunds,
    sold,
    managers: [...managers].filter(([name]) => name !== '—').sort((a, b) => (b[1].taken + b[1].booked) - (a[1].taken + a[1].booked))
  };
}

async function collectService(win, ops) {
  const snap = await getPortalSnapshot().catch(() => null);
  const cars = snap?.cars || [];
  const carName = (c) => `${c.model || c.wsModel || ''} #${c.plate}`.trim();
  const jobs = q.jobs.all();
  const open = jobs.filter((j) => ['new', 'accepted', 'work', 'parts'].includes(j.stage));
  const inWin = (at) => { const t = Date.parse(at); return t >= win.from && t < win.to; };
  const kept = new Map();
  for (const o of ops) if (o.kind === 'return' && o.state === 'done') for (const d of o.deductions || []) inc(kept, d.cat, d.thb);
  const today = bangkokDay(win.now);
  const docs = [];
  const care = { due: 0, soon: 0 };
  for (const v of listVehicles().filter((x) => !isSold(x.plate))) {
    for (const [doc, until] of [['tax', v.taxUntil], ['casco', v.cascoUntil]]) {
      const st = docState(until, today, DOCS_DAYS);
      if (st && st.level !== 'ok') docs.push({ car: `${v.clientModel || [v.brand, v.model].filter(Boolean).join(' ')} #${v.plate}`.trim(), doc, ...st });
    }
    const s = serviceState(v, today);
    if (s.level === 'due') care.due++;
    if (s.level === 'soon') care.soon++;
  }
  // Завтра (для дня) или ближайшие 7 дней (для недели) — по статусам портала сейчас
  const tomorrow = win.kind === 'day' ? bookingOutlook(win.now + DAY_MS)?.today || null : null;
  const ahead = win.kind === 'week' ? bookingOutlook(win.now)?.next7 || null : null;
  return {
    fleetOk: Boolean(snap),
    issues: ops.filter((o) => o.src === 'event' && o.status === 'rent' && o.state === 'done').length,
    returns: ops.filter((o) => o.kind === 'return' && o.state === 'done').length,
    overdue: cars.filter((c) => c.overdue).map(carName),
    inService: cars.filter((c) => c.status === 'service').length,
    jobsNew: jobs.filter((j) => inWin(j.created_at)).length,
    jobsDone: jobs.filter((j) => j.stage === 'done' && inWin(j.stage_at)).length,
    jobsOpen: open.length,
    jobsStale: open.filter((j) => Date.parse(j.created_at) < win.now - STALE_JOB_DAYS * DAY_MS).length,
    kept: sorted(kept),
    keptTotal: [...kept.values()].reduce((s, n) => s + n, 0),
    docs: docs.sort((a, b) => a.days - b.days),
    care,
    tomorrow,
    ahead
  };
}

/** Цифры за [from, to) без разбора ИИ */
async function collectNumbers(win) {
  const fromIso = iso(win.from);
  const toIso = iso(win.to);
  const requests = q.requests.all(fromIso, toIso);
  // Переписки сотрудников (курьер спросил про клиента) — не клиентские диалоги
  const dialogs = q.dialogs.all(fromIso, toIso).filter((d) => !isStaffDialog(d));
  const ops = opsBetween(fromIso, toIso);
  return {
    marketing: collectMarketing(win, requests, dialogs),
    sales: collectSales(win, requests, ops),
    service: await collectService(win, ops),
    requests,
    dialogs
  };
}

/**
 * Цифры маркетинга, продаж и сервиса за любой период [from, to) (мс) — для «🏛 Совета ИИ-агентов».
 * today — период «сегодня»: в сервисе ещё «завтра» (выдачи и возвраты по статусам портала).
 */
export async function collectPeriod({ from, to, today = false }, now = Date.now()) {
  const data = await collectNumbers({ kind: today ? 'day' : 'period', from, to, now, siteFrom: bangkokDay(from), siteTo: bangkokDay(Math.max(from, to - 1)) });
  return { marketing: data.marketing, sales: data.sales, service: data.service };
}

/** Всё для отчёта: цифры, у недели — ещё прошлая неделя для сравнения, разбор ИИ (если включён) */
export async function collectReport(win, { ai = false } = {}) {
  const data = await collectNumbers(win);
  // Неделя: точность Наблюдателя (Аналитик проверяет его записи) — Кадровику
  if (win.kind === 'week') {
    try { data.observer = observerAccuracy(new Date(win.from).toISOString(), new Date(win.to).toISOString()); } catch { data.observer = null; }
  }
  if (win.prev) {
    const p = await collectNumbers({ ...win, ...win.prev, prev: null, siteFrom: bangkokDay(win.prev.from), siteTo: bangkokDay(win.prev.to - 1) });
    data.prev = { marketing: p.marketing, sales: p.sales, service: p.service };
  }
  data.ai = ai ? await analyzeDialogs(win, data.dialogs, data.requests).then((r) => {
    // Вердикт по каждому диалогу — во вкладку «💬 Диалоги»
    try { saveVerdicts(r.verdicts, win.kind === 'week' ? 'week' : 'evening'); } catch (err) { console.error('Dialog verdicts not saved:', err.message); }
    return r;
  }).catch((err) => ({ error: err.code || 'ai_failed', detail: err.message })) : { off: true };
  return data;
}

/* ------------------------------------------------------------ Текст */

const fmtDay = (ms, opts) => new Date(ms + BANGKOK_MS).toLocaleDateString(groupLocale, { ...opts, timeZone: 'UTC' });
const fmtTime = (ms) => new Date(ms + BANGKOK_MS).toISOString().slice(11, 16);

function titleDate(win) {
  if (win.kind === 'week') {
    const last = win.to - DAY_MS;
    return g('rep.weekOf', { from: fmtDay(win.from, { day: 'numeric', month: 'short' }), to: fmtDay(last, { day: 'numeric', month: 'long' }) });
  }
  const d = fmtDay(win.now, { weekday: 'short', day: 'numeric', month: 'long' });
  return d.charAt(0).toUpperCase() + d.slice(1);
}

function periodLine(win) {
  if (win.kind === 'week') return '';
  const at = (ms) => `${fmtDay(ms, { day: 'numeric', month: 'short' })} ${fmtTime(ms)}`;
  return `<i>${escapeHtml(g('rep.period', { from: at(win.from), to: at(win.to) }))}</i>`;
}

const money = (n) => escapeHtml(formatThb(Math.round(n || 0)));
const list = (pairs, fmt) => pairs.map(([k, n]) => fmt(k, n)).join(' · ');
const catName = (cat) => escapeHtml(payCategoryName(cat, groupLang) || cat);
const refName = (v) => escapeHtml(v === 'прямой заход' ? g('rep.direct') : v);

/** Сравнение с прошлой неделей: « (было 12)» */
function was(cur, prev, fmt = String) {
  if (prev === undefined || prev === null) return '';
  if (cur === prev) return ` <i>${g('rep.same')}</i>`;
  const arrow = cur > prev ? '▲' : '▼';
  return ` <i>${arrow} ${g('rep.was', { n: fmt(prev) })}</i>`;
}

function minutes(n) {
  if (n === null) return '—';
  if (n < 60) return g('rep.min', { n });
  return g('rep.hm', { h: Math.floor(n / 60), m: n % 60 });
}

function cut(lines) {
  let text = lines.filter((l) => l !== null && l !== undefined).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT).replace(/\n[^\n]*$/, '')}\n…`;
  return text;
}

export function formatMarketing(win, data) {
  const m = data.marketing;
  const p = data.prev?.marketing;
  const lines = [g('rep.mkt.title', { date: escapeHtml(titleDate(win)) }), periodLine(win), ''];
  const visitors = m.hosts.reduce((s, h) => s + h.visitors, 0);
  if (m.hosts.some((h) => h.views || h.visitors)) {
    lines.push(`${g(win.kind === 'week' ? 'rep.sites' : 'rep.sitesToday')}${was(visitors, p && p.hosts.reduce((s, h) => s + h.visitors, 0))}`);
    for (const h of m.hosts) lines.push(`• ${escapeHtml(h.host)} — ${gn('rep.visitors', h.visitors)}, ${gn('rep.views', h.views)}`);
    if (m.refs.length) lines.push(g('rep.refs', { list: list(m.refs, (k, n) => `${refName(k)} ${n}`) }));
  } else {
    lines.push(g('rep.sitesNone'));
  }
  if (m.refVisits) lines.push(g('rep.refVisits', { n: m.refVisits }) + was(m.refVisits, p?.refVisits));
  lines.push('');
  if (m.dialogs) {
    lines.push(g('rep.dialogs', { n: m.dialogs, fresh: m.freshClients, channels: list(m.byChannel, (k, n) => `${g(`rep.ch.${k}`)} ${n}`) }) + was(m.dialogs, p?.dialogs));
  } else {
    lines.push(g('rep.dialogsNone'));
  }
  lines.push(g('rep.leads', { n: m.leads, q: m.questions }) + was(m.leads, p?.leads)
    + (m.dialogsBase ? g('rep.fromChats', { with: m.withRequest, chats: m.dialogsBase }) : ''));
  if (m.sources.length) lines.push(g('rep.sources', { list: list(m.sources, (k, n) => `${k ? escapeHtml(k) : g('rep.unknownSource')} ${n}`) }));
  if (m.siteBook) lines.push(g('rep.siteBook', m.siteBook));
  return cut(lines);
}

/** full — лично (с сотрудниками и разбором ИИ); иначе — для рабочей группы */
export function formatSales(win, data, full = true) {
  const s = data.sales;
  const p = data.prev?.sales;
  const lines = [g('rep.sales.title', { date: escapeHtml(titleDate(win)) }), periodLine(win), ''];
  lines.push(g('rep.newReq', { n: s.leads, q: s.questions }) + was(s.leads, p?.leads));
  lines.push(g('rep.taken', { n: s.taken, waiting: s.waitingNow }) + was(s.taken, p?.taken));
  if (s.waitAvg !== null) lines.push(g('rep.speed', { avg: minutes(s.waitAvg), max: minutes(s.waitMax) }) + was(s.waitAvg, p?.waitAvg ?? undefined, minutes));
  // Деньги — только лично: в группе их видят все сотрудники
  if (!s.bookings) lines.push(g('rep.bookingsNone') + was(0, p?.bookings));
  else if (!full) lines.push(g('rep.bookingsCount', { n: s.bookings }) + was(s.bookings, p?.bookings));
  else lines.push(g('rep.bookings', { n: s.bookings, sum: money(s.bookingSum), prepaid: s.prepaid ? g('rep.prepaid', { sum: money(s.prepaid) }) : '' }) + was(s.bookings, p?.bookings));
  if (full && s.prepayLow) lines.push(g('rep.prepayLow', { n: s.prepayLow }));
  lines.push(g('rep.issues', { issues: s.issues, returns: s.returns }) + was(s.issues, p?.issues));
  if (s.lost) lines.push(g('rep.lost', { n: s.lost, list: list(s.lostBy, (k, n) => `${g(`rep.lost.${k}`)} ${n}`) }) + was(s.lost, p?.lost));
  if (full) lines.push('');
  if (!full) { /* без денег */ } else if (s.moneyTotal || s.deposits) {
    lines.push(g('rep.moneyIn', { sum: money(s.moneyTotal) }) + was(s.moneyTotal, p?.moneyTotal, (n) => money(n)));
    if (s.moneyIn.length) lines.push(`   ${list(s.moneyIn, (k, n) => `${catName(k)} ${money(n)}`)}`);
    if (s.deposits) lines.push(g('rep.deposits', { sum: money(s.deposits) }));
  } else {
    lines.push(g('rep.moneyNone'));
  }
  if (full && s.sold) lines.push(g('rep.sold', { sum: money(s.sold) }));
  if (full && s.refunds) lines.push(g('rep.refunds', { sum: money(s.refunds) }));
  if (full && s.managers.length) {
    lines.push('', g('rep.managers'));
    for (const [name, x] of s.managers) {
      const parts = [x.taken && g('rep.mgr.taken', { n: x.taken }), x.booked && g('rep.mgr.booked', { n: x.booked }), x.lost && g('rep.mgr.lost', { n: x.lost })].filter(Boolean);
      lines.push(`• ${escapeHtml(name)}: ${parts.join(' · ')}`);
    }
  }
  if (full) lines.push('', ...formatAi(data.ai));
  return cut(lines);
}

export function formatAi(ai) {
  if (!ai || ai.off) return [g('rep.ai.off')];
  if (ai.error) return [g('rep.ai.failed', { why: g({ ai_no_key: 'rep.ai.noKey', ai_limit: 'rep.ai.limit', ai_no_credit: 'rep.ai.credit', ai_bot_off: 'rep.ai.botOff', ai_bot_budget: 'rep.ai.botBudget', ai_task_off: 'rep.ai.taskOff' }[ai.error] || 'rep.ai.error') })];
  if (!ai.total) return [g('rep.ai.none')];
  const parts = ['request', 'left', 'talking', 'other'].filter((k) => ai.counts[k]).map((k) => g(`rep.ai.${k}`, { n: ai.counts[k] }));
  const lines = [g('rep.ai.title', { n: ai.total, parts: parts.join(' · ') })];
  if (ai.reasons.length) {
    lines.push(g('rep.ai.why'));
    for (const r of ai.reasons) lines.push(`• ${escapeHtml(r.reason)} — ${r.count}`);
  }
  if (ai.botIssues.length) {
    lines.push(g('rep.ai.bot'));
    for (const b of ai.botIssues) lines.push(`• ${escapeHtml(b)}`);
  }
  if (ai.advice.length) {
    lines.push(g('rep.ai.advice'));
    for (const a of ai.advice) lines.push(`• ${escapeHtml(a)}`);
  }
  return lines;
}

export function formatService(win, data, full = true) {
  const s = data.service;
  const p = data.prev?.service;
  const lines = [g('rep.svc.title', { date: escapeHtml(titleDate(win)) }), periodLine(win), ''];
  lines.push(g('rep.svcMoves', { issues: s.issues, returns: s.returns }) + was(s.returns, p?.returns));
  if (!s.fleetOk) lines.push(g('rep.noFleet'));
  else {
    lines.push(s.overdue.length ? g('rep.overdue', { n: s.overdue.length, list: escapeHtml(s.overdue.slice(0, 5).join(', ')) + (s.overdue.length > 5 ? ' …' : '') }) : g('rep.overdueNone'));
    lines.push(g('rep.inService', { n: s.inService }));
  }
  lines.push(g('rep.jobs', { fresh: s.jobsNew, done: s.jobsDone, open: s.jobsOpen, stale: s.jobsStale ? g('rep.jobsStale', { n: s.jobsStale, days: STALE_JOB_DAYS }) : '' }) + was(s.jobsDone, p?.jobsDone));
  if (full && s.keptTotal) lines.push(g('rep.kept', { sum: money(s.keptTotal), list: list(s.kept, (k, n) => `${catName(k)} ${money(n)}`) }));
  if (s.docs.length) {
    lines.push('', g('rep.docs', { n: s.docs.length, days: DOCS_DAYS }));
    for (const d of s.docs.slice(0, 8)) {
      const date = `${d.until.slice(8, 10)}.${d.until.slice(5, 7)}`;
      lines.push(`• ${escapeHtml(d.car)}: ${g(`rep.doc.${d.doc}`)} ${g(d.level === 'expired' ? 'rep.docExpired' : 'rep.docUntil', { date })}`);
    }
    if (s.docs.length > 8) lines.push(g('sum.more', { n: s.docs.length - 8 }));
  }
  if (s.care.due || s.care.soon) lines.push(g('rep.care', { due: s.care.due, soon: s.care.soon }));
  if (s.tomorrow) lines.push('', g('rep.tomorrow', { pickups: s.tomorrow.pickups, returns: s.tomorrow.returns }));
  if (s.ahead) lines.push('', g('rep.ahead', { n: s.ahead.bookings }));
  lines.push('', `👉 ${escapeHtml(config.staff.url)}`);
  return cut(lines);
}

/** Неделя: точность Наблюдателя ниже 90 % — строка от Кадровика (лично владельцу и админу) */
export function formatObserver(win, data) {
  const a = data.observer;
  if (win.kind !== 'week' || !accuracyLow(a)) return '';
  return [`<b>${escapeHtml(g('rep.obsTitle'))}</b>`, escapeHtml(g('rep.obsLow', { pct: a.pct, ok: a.ok, of: a.ok + a.wrong + (a.missed || 0), wrong: a.wrong + (a.missed || 0) })),
    escapeHtml(g('rep.obsTask'))].join('\n');
}

/* ------------------------------------------------------------ Финансы (лично владельцу и админу) */

const num = (n) => new Intl.NumberFormat('ru-RU').format(Math.round(n || 0)).replace(/[\u00a0\u202f]/g, ' ');
const signed = (n) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${num(Math.abs(n))}`;
const ddmm = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
const span = (from, to) => (from === to ? ddmm(from) : `${Number(from.slice(8, 10))}–${ddmm(to)}`);

/**
 * 4-е сообщение: баланс коротко (balance.js balanceShort). Крупные суммы — в $, рядом — ฿;
 * поток — в ฿. За неделю (понедельник) — поток прошедшей недели против недели до неё.
 */
export function formatFinance(win, f) {
  if (!f) return '';
  const rate = Number(f.usd) || 0;
  const usd = (n) => escapeHtml(rate ? `${num(n / rate)} $` : formatThb(Math.round(n || 0)));
  const thb = (n) => escapeHtml(`${signed(n)} ฿`);
  const lines = [
    g('rep.fin.title', { date: escapeHtml(ddmm(f.day)) }),
    g('rep.fin.free', { usd: usd(f.free), thb: money(f.free) }),
    g('rep.fin.equity', { usd: usd(f.equity), thb: money(f.equity) }),
    '',
    g('rep.fin.assets', { money: usd(f.money), recv: usd(f.recv) }) + (f.old ? g('rep.fin.old', { old: usd(f.old) }) : ''),
    g('rep.fin.liab', { liab: usd(f.liab), vehicles: usd(f.vehicles) }),
    ''
  ];
  if (win.kind === 'week' && f.week) {
    lines.push(g('rep.fin.week', { flow: thb(f.week.change), work: escapeHtml(signed(f.week.work)), prev: thb(f.weekPrev.change) }));
  } else {
    lines.push(g('rep.fin.today', { flow: thb(f.today.change), work: escapeHtml(signed(f.today.work)) }));
  }
  lines.push(g('rep.fin.month', { period: escapeHtml(span(`${f.day.slice(0, 7)}-01`, f.day)), flow: thb(f.month.change),
    prevPeriod: escapeHtml(span(f.beforeFrom, f.beforeTo)), prev: thb(f.before.change) }));
  if (f.loansDue) lines.push(g('rep.fin.loans', { sum: money(f.loansDue) }));
  if (rate) lines.push(g('rep.fin.rate', { rate: escapeHtml(String(Math.round(rate * 100) / 100)) }));
  // 🎯 Неуверенность данных (решение 14.12): цель — ноль; за день, по понедельникам — за неделю и с начала месяца
  const u = f.uncertainty;
  if (u) {
    const week = win.kind === 'week';
    const base = week ? u.trend?.weekAgo : u.trend?.yesterday;
    lines.push('', g('rep.fin.unc', { thb: money(u.thb), n: u.questions })
      + (base ? g(week ? 'rep.fin.uncWeek' : 'rep.fin.uncDay', { ch: thb(u.thb - base.thb) }) : ''));
    const ms = u.trend?.monthStart;
    if (week && ms && ms.day !== f.day) lines.push(g('rep.fin.uncMonth', { date: escapeHtml(ddmm(ms.day)), ch: thb(u.thb - ms.thb) }));
    lines.push(g('rep.fin.uncGoal', { nf: money(u.notFound), nfN: u.notFoundN, err: u.errors, warn: u.warnings, miss: u.missing }));
  }
  return lines.join('\n');
}

/** Баланс для отчёта; сбой — без финансового сообщения (остальные уходят) */
async function financeFor(win) {
  try {
    const { balanceShort } = await import('./balance.js');
    const week = win.kind === 'week' ? { from: bangkokDay(win.from), to: bangkokDay(win.to - DAY_MS) } : null;
    const f = await balanceShort(win.now, { week });
    if (!f) return f;
    // 🎯 Неуверенность данных — свежая на момент отчёта; сбой — финансы без этой строки
    let uncertainty = null;
    try {
      const m = await import('./uncertainty.js');
      m.invalidateUncertainty();
      uncertainty = await m.uncertaintyShort(win.now);
    } catch (err) { console.error('Report uncertainty failed:', err?.message || err); }
    return { ...f, uncertainty };
  } catch (err) {
    console.error('Report finance block failed:', err?.message || err);
    return null;
  }
}

/** Сообщения отчёта: лично — маркетинг, продажи, сервис, финансы (за неделю — ещё Кадровик, если Наблюдатель ошибается), в группу — продажи и сервис без денег, сотрудников и разбора */
export function reportTexts(win, data) {
  const hr = formatObserver(win, data);
  const fin = formatFinance(win, data.finance);
  return {
    personal: [formatMarketing(win, data), formatSales(win, data, true), formatService(win, data), ...(fin ? [fin] : []), ...(hr ? [hr] : [])],
    group: [formatSales(win, data, false), formatService(win, data, false)]
  };
}

/* ------------------------------------------------------------ Отправка */

function saveStatus(status) {
  db.setSetting('reports_last', JSON.stringify(status));
}

export const lastStatus = () => parse(db.getSetting('reports_last'), null);

/**
 * Собрать и отправить отчёт. kind — 'day' | 'week'.
 * only — { telegramId, name }: только этому человеку (кнопка, /report); group — и в рабочую группу.
 */
export async function sendReport(kind, { only = null, group = null, now = Date.now(), personal = true } = {}) {
  const settings = reportSettings();
  const win = reportWindow(kind, now);
  const people = personal ? (only ? [only] : reportRecipients(settings)) : [];
  const toGroup = group ?? (!only && settings.group);
  const data = await collectReport(win, { ai: settings.ai && people.some((p) => p.telegramId) });
  // Финансы — только в личные сообщения (владельцу и админу), в группу не уходят
  if (people.length) data.finance = await financeFor(win);
  const texts = reportTexts(win, data);
  // Неделя по расписанию: Наблюдатель ошибается — задача админу (раз в неделю)
  if (kind === 'week' && !only && personal && accuracyLow(data.observer)) {
    observerWeekTask(data.observer, bangkokDay(win.from)).catch((err) => console.error('Observer accuracy task failed:', err.message));
  }
  const status = { at: new Date(now).toISOString(), kind, manual: Boolean(only) || !personal, delivered: [], failed: [], group: null, ai: data.ai?.error || (data.ai?.off ? 'off' : 'ok') };
  const sentCount = new Map();
  for (const person of people) {
    if (!person.telegramId) { status.failed.push({ name: person.name, why: 'no_telegram_id' }); continue; }
    try {
      for (const text of texts.personal) {
        await sendMessage(person.telegramId, text, { disable_web_page_preview: true });
        sentCount.set(person, (sentCount.get(person) || 0) + 1);
      }
      status.delivered.push(person.name);
    } catch (err) {
      // Бот может написать только тому, кто хотя бы раз нажал у него «Старт»
      console.error(`Report to ${person.telegramId} failed:`, err.message);
      status.failed.push({ name: person.name, why: /chat not found|blocked|deactivated|initiate/i.test(err.message) ? 'no_start' : 'send_failed' });
    }
  }
  if (toGroup && getStaffChatId()) {
    try {
      for (const text of texts.group) await sendToStaffGroup(text, { disable_web_page_preview: true });
      status.group = 'sent';
    } catch (err) {
      console.error('Report to the staff group failed:', err.message);
      status.group = 'failed';
    }
  }
  if (personal) saveStatus(status);
  // Сбой сети — не дошедшим повторяем один раз через 5 минут (кто не нажал «Старт» у бота — не повторяем)
  const again = people.filter((p) => status.failed.some((f) => f.name === p.name && f.why === 'send_failed'))
    .map((p) => ({ ...p, skip: sentCount.get(p) || 0 }));
  if (again.length && !only) {
    const timer = setTimeout(() => { resend(again, texts.personal, status, personal).catch(() => {}); }, REPORT_RETRY_MS);
    timer.unref?.();
  }
  return { ...status, texts };
}

/** Через сколько повторить отчёт тем, кому он не дошёл из-за сбоя сети */
export const REPORT_RETRY_MS = 5 * 60000;

/** Повтор отчёта не дошедшим (skip — сколько сообщений уже дошло): дошёл — из «не дошло» в «доставлено» */
export async function resend(people, texts, status, save = true) {
  for (const person of people) {
    try {
      for (const text of texts.slice(person.skip || 0)) await sendMessage(person.telegramId, text, { disable_web_page_preview: true });
      status.failed = status.failed.filter((f) => f.name !== person.name);
      status.delivered.push(person.name);
      console.log(`Report to ${person.telegramId}: delivered on retry`);
    } catch (err) {
      console.error(`Report to ${person.telegramId} failed again:`, err.message);
    }
  }
  if (save) saveStatus(status);
  return status;
}

/* ------------------------------------------------------------ Расписание */

const minuteOf = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
let busy = false;

/** Раз в минуту: пора ли дневной (каждый день) или недельный (понедельник) отчёт */
export async function reportsTick(now = Date.now()) {
  if (busy) return null;
  const s = reportSettings();
  if (!s.on) return null;
  const local = new Date(now + BANGKOK_MS);
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
  const day = bangkokDay(now);
  // Опоздали больше чем на 2 часа (сервер был выключен) — этот день пропускаем
  const due = (time) => minute >= minuteOf(time) && minute < minuteOf(time) + 120;
  let kind = null;
  if (s.weekly && local.getUTCDay() === 1 && due(s.weeklyTime) && db.getSetting('reports_weekly_day') !== day) kind = 'week';
  else if (due(s.time) && db.getSetting('reports_daily_day') !== day) kind = 'day';
  if (!kind) return null;
  busy = true;
  // Отметка — до отправки: сбой не повторяет разбор ИИ каждую минуту (виден в «Настройках»)
  db.setSetting(kind === 'week' ? 'reports_weekly_day' : 'reports_daily_day', day);
  try {
    const result = await timed('reports', () => sendReport(kind, { now }));
    return result;
  } catch (err) {
    console.error(`Report (${kind}) failed:`, err);
    saveStatus({ at: new Date(now).toISOString(), kind, manual: false, delivered: [], failed: [], group: null, error: String(err.message || err).slice(0, 200) });
    return null;
  } finally {
    // Следующий дневной отчёт — с этого момента (вечер и ночь не выпадают)
    if (kind === 'day') db.setSetting('reports_daily_to', new Date(now).toISOString());
    busy = false;
  }
}

export function startDailyReports() {
  if (!telegramEnabled) return;
  setInterval(() => { reportsTick().catch((err) => console.error('Reports tick failed:', err)); }, 60 * 1000).unref();
}

/** Владелец или админ по Telegram ID (для /report лично боту) */
export function recipientByTelegram(telegramId) {
  const id = String(telegramId || '');
  return id ? candidates().find((c) => c.telegramId === id) || null : null;
}


/* ------------------------------------------------------------ Портал */

function needBoss(staff) {
  if (!isOwnerOrAdmin(staff)) throw new HttpError(403, 'owner_or_admin_only');
}

/** Telegram сотрудника для отчётов: привязанный ссылкой или из «Доступов» */
const myTelegram = (staff) => String(candidates().find((c) => c.email && c.email === staff.email)?.telegramId || staff.telegramId || '').trim();

function settingsView(staff) {
  const settings = reportSettings();
  const to = new Set(reportRecipients(settings).map((c) => c.id));
  return {
    settings,
    people: candidates().map((c) => ({ id: c.id, name: c.name, role: c.role, telegram: Boolean(c.telegramId), on: to.has(c.id) })),
    meTelegram: Boolean(myTelegram(staff)),
    // Ссылка «🔗 Привязать мой Telegram» (бот должен быть известен — после getMe)
    linkUrl: telegramEnabled && telegramBotUsername() && staff.email ? `https://t.me/${telegramBotUsername()}?start=rep_${reportLink(staff.email)}` : null,
    groupBound: Boolean(getStaffChatId()),
    telegram: telegramEnabled,
    aiKey: aiBotSettings('daily_report').keySet,
    last: lastStatus()
  };
}

/** GET / POST /api/staff/settings/reports — настройки отчётов (владелец и админ) */
export async function reportsSettingsRoute(staff, req, res) {
  needBoss(staff);
  if (req.method === 'POST') {
    const body = await readJson(req, 16 * 1024);
    try {
      saveReportSettings(body || {});
    } catch (err) {
      if (err instanceof ReportError) throw new HttpError(400, err.code);
      throw err;
    }
    console.log(`Report settings by ${staff.email}: ${db.getSetting('reports_settings')}`);
  }
  sendJson(res, 200, settingsView(staff));
}

/** POST /api/staff/settings/reports/send { kind: 'day' | 'week' } — прислать отчёт себе лично сейчас */
export async function reportsSendRoute(staff, req, res) {
  needBoss(staff);
  const { kind } = await readJson(req, 4 * 1024);
  if (!telegramEnabled) throw new HttpError(400, 'telegram_off');
  const telegramId = myTelegram(staff);
  if (!telegramId) throw new HttpError(400, 'no_telegram_id');
  const result = await sendReport(kind === 'week' ? 'week' : 'day', { only: { name: staff.name || staff.email, telegramId }, group: false });
  sendJson(res, 200, { delivered: result.delivered.length > 0, failed: result.failed[0]?.why || null, ai: result.ai, ...settingsView(staff) });
}
