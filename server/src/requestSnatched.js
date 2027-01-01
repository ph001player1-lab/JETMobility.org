/**
 * ============================================================================
 * «⛔ Вариант заняли» (решение владельца 22.12)
 * ============================================================================
 * Машину держит только бронь, заявка — нет (requestDeals.otherRequests). Поэтому бывает так: по открытой
 * заявке ещё не оформили бронь, а последнюю свободную машину её модели на её даты забронировал кто-то
 * другой. Раз в 10 минут проверяем открытые заявки («Новая» / «В работе», есть модель и даты, брони нет):
 *   свободных машин модели на даты не осталось, а занявшая бронь или аренда внесена ПОСЛЕ заявки →
 *   отметка «⛔ Вариант заняли — бронь Б-0131 (Джеки)» у заявки:
 *   • ведущему — один push и строка в «Мой день»;
 *   • в WhatsApp-группу заявок (ответом на карточку заявки) — сообщение с @ведущего, похожие свободные
 *     модели и комбо; заявку никто не взял — без @, «nobody has taken it»; ведёт агент — только портал;
 *     заявку агента ведёт менеджер — отмечаем менеджера (бот агентам не пишет);
 *   • в карточке заявки — варианты и кнопка «📨 Предложить клиенту» (готовый текст на языке клиента);
 *   • 2 рабочих часа без действий (сотрудник не писал клиенту, этап не меняли) — бот сам предлагает клиенту
 *     эти варианты в его же переписке и пишет в группу «🤖 Bot offered: …». Не пишет: агенту, сотруднику,
 *     B2B, при «📱 Ведут с личного номера», клиенту, который сам не писал на номер компании (CLAUDE.md),
 *     когда разговор держит менеджер или бота остановил охранник; окно 10:00–19:00. В WhatsApp — ещё и правила
 *     autoSend.js (клиент молчит больше 3 дней, не ответил на прошлое сообщение бота, просил не писать, лимит).
 *     И ещё (решение владельца 30.12): менеджер уже отвечал клиенту по этой заявке — бот молчит (humanAnswered);
 *     занявшая бронь — этого же клиента или его заявок, присоединённых «🔗 Объединить», — отметки нет (ownDeal);
 *     бронь с теми же датами день в день — отметка с подсказкой «проверьте, не этот ли клиент», бот молчит.
 * Бронь, занявшая машину, старше суток (например, при первой выкатке) — отметка тихая: без push, группы и бота.
 * Машина снова свободна, заявку забронировали, закрыли или даты прошли — отметка снимается сама.
 * ============================================================================
 */

import { autopilotLeads } from './apDealStore.js';
import * as db from './db.js';
import { t, normalizeLanguage } from './i18n.js';
import { config } from './config.js';
import { escapeHtml, formatShortDate, formatThb } from './format.js';
import { sendMessage as tgSend } from './telegram/api.js';
import { wabotSend, waMayAuto, noteInWaGroup } from './wabot.js';
import { noteInTgGroup } from './staff.js';
import { chatForRequest, clientWrote, heldBy, logOut } from './botChats.js';
import { guardStops } from './botGuard.js';
import { directOf } from './requestDirect.js';
import { lightDeals, notClient } from './requestDeals.js';
import { allowedPhone } from './botReminders.js';
import { autoSend, autoAllowed } from './autoSend.js';
import { pushSnatched } from './push.js';
import { takerEmail, activeStaff, staffByEmail } from './access.js';
import { isExternal } from './roles.js';
import { g, requestsLang } from './groupTexts.js';
import { getPortalSnapshot, freePlatesLike, findAvailableModels, pricingNow, plateKey } from './fleet.js';
import { quotePlate } from './pricing.js';
import { modelKey } from './vehicleStatus.js';
import { comboPlan, seatsOf } from './combo.js';
import { cardFor } from './deals.js';
import { matchOf } from './requestLinks.js';
import { tail9 } from './agentClients.js';
import { workingMinutes } from './util.js';

const TICK_MS = 10 * 60000;
const HOUR_MS = 3600000;
const DAY_MS = 24 * HOUR_MS;
const BKK_MS = 7 * HOUR_MS;
const QUIET_AFTER_MS = DAY_MS;      // занявшая бронь старше суток — отметка без уведомлений
const BOT_AFTER_MIN = 120;          // 2 рабочих часа без действий — бот предлагает сам
const FROM_HOUR = 10;
const TO_HOUR = 19;
const MAX_ALTS = 3;
const BIKES = ['scooter', 'motorcycle'];
const BOT = { email: null, name: 'Бот' };

const q = {
  open: db.raw.prepare('SELECT * FROM request_snatched WHERE cleared_at IS NULL'),
  get: db.raw.prepare('SELECT * FROM request_snatched WHERE request_id = ?'),
  put: db.raw.prepare(`INSERT INTO request_snatched (request_id, at, model, date_from, date_to, plate, by_kind, by_no, by_name, by_client, by_at, alts, combo, offer, quiet, same_trip)
    VALUES (@request_id, @at, @model, @date_from, @date_to, @plate, @by_kind, @by_no, @by_name, @by_client, @by_at, @alts, @combo, @offer, @quiet, @same_trip)
    ON CONFLICT(request_id) DO UPDATE SET at = excluded.at, model = excluded.model, date_from = excluded.date_from, date_to = excluded.date_to,
      plate = excluded.plate, by_kind = excluded.by_kind, by_no = excluded.by_no, by_name = excluded.by_name, by_client = excluded.by_client,
      by_at = excluded.by_at, alts = excluded.alts, combo = excluded.combo, offer = excluded.offer, quiet = excluded.quiet, same_trip = excluded.same_trip,
      told_at = NULL, bot_at = NULL, cleared_at = NULL, cleared_why = NULL`),
  told: db.raw.prepare('UPDATE request_snatched SET told_at = ? WHERE request_id = ?'),
  culprit: db.raw.prepare(`UPDATE request_snatched SET plate = @plate, by_kind = @by_kind, by_no = @by_no, by_name = @by_name,
    by_client = @by_client, by_at = @by_at, quiet = @quiet, same_trip = @same_trip WHERE request_id = @request_id`),
  opts: db.raw.prepare('UPDATE request_snatched SET alts = ?, combo = ?, offer = ? WHERE request_id = ?'),
  bot: db.raw.prepare('UPDATE request_snatched SET bot_at = ? WHERE request_id = ?'),
  clear: db.raw.prepare('UPDATE request_snatched SET cleared_at = ?, cleared_why = ? WHERE request_id = ? AND cleared_at IS NULL'),
  joined: db.raw.prepare('SELECT * FROM requests WHERE merged_into = ?'),
  links: db.raw.prepare("SELECT request_id, plate FROM request_links WHERE state = 'linked' AND plate IS NOT NULL AND date_from <= ? AND COALESCE(date_to, date_from) >= ?"),
  stageOf: db.raw.prepare('SELECT stage_at FROM request_stages WHERE request_id = ?'),
  note: db.raw.prepare('INSERT INTO request_notes (request_id, at, by_email, by_name, kind, text) VALUES (?, ?, ?, ?, ?, ?)')
};

const iso = (ms) => new Date(ms).toISOString();
const ms = (v) => { const n = typeof v === 'number' ? v : Date.parse(v || ''); return Number.isFinite(n) ? n : 0; };
const bkkDay = (now) => new Date(now + BKK_MS).toISOString().slice(0, 10);
const bkkHour = (now) => new Date(now + BKK_MS).getUTCHours();
/** Рабочее время (10–19 по Пхукету): уведомления и бот — только в нём, ночью отметка ждёт утра */
const workTime = (now) => { const h = bkkHour(now); return h >= FROM_HOUR && h < TO_HOUR; };
const culpritRow = (id, c, quiet) => ({
  request_id: id, plate: c.plate, by_kind: c.kind, by_no: c.no ? String(c.no) : null, by_name: c.by || c.clientName || null,
  by_client: c.clientName || null, by_at: iso(c.at), quiet: quiet ? 1 : 0, same_trip: c.sameTrip ? 1 : 0
});
const json = (text, fallback) => { try { return JSON.parse(text || ''); } catch { return fallback; } };
const note = (id, kind, text, at) => q.note.run(Number(id), iso(at), BOT.email, BOT.name, kind, text ? String(text).slice(0, 600) : null);
const cleanModel = (m) => String(m || '').replace(/\s*\(.*$/, '').trim();
const PFX = { ru: { booking: 'Б', rent: 'А' }, en: { booking: 'B', rent: 'R' } };

/** Номер карточки брони или аренды на языке текста: «Б-0131» / «B-0131» */
export const cardNo = (kind, no, lang = 'ru') => (no ? `${(PFX[lang] || PFX.en)[kind] || ''}-${String(no).padStart(4, '0')}` : '');

/** Отметка в удобном виде (карточка заявки, «Мой день», тесты) */
export function snatchedView(row) {
  if (!row) return null;
  return {
    at: row.at, model: row.model, from: row.date_from, to: row.date_to, plate: row.plate,
    by: { kind: row.by_kind, no: row.by_no ? Number(row.by_no) : null, name: row.by_name || '', client: row.by_client || '', at: row.by_at },
    alts: json(row.alts, []), combo: json(row.combo, null), offer: row.offer || '', quiet: Boolean(row.quiet), sameTrip: Boolean(row.same_trip),
    told: row.told_at || null, bot: row.bot_at || null
  };
}

/** Открытые отметки: Map id заявки → вид (для requestDeals.dealOf) */
export function snatchedMap() {
  return new Map(q.open.all().map((row) => [row.request_id, snatchedView(row)]));
}

/* ------------------------------------------------------------- Кто ведёт заявку */

/** Ведущий заявки: почта, имя, агент ли он, номер WhatsApp для @ (null — заявку никто не взял) */
export function leaderOf(r) {
  if (r.status !== 'taken') return null;
  const id = String(r.taken_by_id || '');
  const email = takerEmail(r.taken_by_id, r.taken_by_name);
  const low = String(email || '').toLowerCase();
  const staff = low ? activeStaff().find((s) => String(s.email || '').toLowerCase() === low) || null : null;
  const wa = (id.startsWith('wa:') ? id.slice(3) : String(staff?.whatsapp || '').split(/[,;/]+/)[0]).replace(/\D/g, '');
  return {
    email: email || null, name: r.taken_by_name || staff?.name || '',
    agent: Boolean(staff && isExternal({ ...staff, role: staff.roleId })),
    wa: wa.length >= 8 ? wa : null
  };
}

/* ---------------------------------------------------------- Что заняло машину */

/** Заявка и всё, что к ней присоединили («🔗 Объединить»): контакты и переписки одного клиента */
const familyOf = (r) => [r, ...q.joined.all(r.id)];

/**
 * Занявшая бронь — этого же клиента: сходится телефон, ник или имя у самой заявки или у присоединённых к ней;
 * либо бронь уже привязана к заявке этого клиента (в брони бывает телефон напарника)
 */
function ownDeal(client, deal, r) {
  const family = familyOf(r);
  const his = (c) => family.some((x) => { try { return Boolean(matchOf(c, x)); } catch { return false; } });
  if (his({ phone: tail9(client?.phone) || '', nick: '', name: String(client?.name || '') })) return true;
  const ids = new Set(family.map((x) => x.id));
  return q.links.all(deal.to || deal.from, deal.from).filter((l) => plateKey(l.plate) === plateKey(deal.plate)).some((l) => {
    if (ids.has(l.request_id)) return true;
    const x = db.getRequest(l.request_id);
    return Boolean(x) && his({ phone: tail9(x.client_phone) || '', nick: String(x.client_username || '').replace(/^@/, '').toLowerCase(), name: '' });
  });
}

/**
 * Бронь или аренда, из-за которой заняли последнюю свободную машину: у каждой машины берём первую запись на даты
 * заявки, «заняли» — машина, ставшая занятой последней. Она была занята ещё до заявки, её увёл ремонт или
 * бронь самого клиента — это не «вариант заняли» (null)
 */
export function culpritOf(plates, r, snap) {
  const created = ms(r.created_at);
  const keys = new Set(plates.map(plateKey));
  // По каждой машине — с какого момента она занята на даты заявки: первая бронь, аренда или ремонт на эти даты.
  // «Заняли» — та машина, что стала занята последней; если и она была занята ещё до заявки — свободной не было вовсе.
  let last = null;
  for (const car of snap?.cars || []) {
    if (!keys.has(plateKey(car.plate))) continue;
    let first = null;
    for (const p of car.plan || []) {
      if (!['rent', 'reserve', 'service'].includes(p.kind)) continue;
      if (!(p.from <= r.date_to && (p.to || '9999-12-31') >= r.date_from)) continue;
      // Когда машину пообещали: аренда по старой брони или правка старой брони — не «заняли после заявки».
      // Время неизвестно (Автопрокат, ремонт из карточки) — считаем, что занята давно
      const at = ms(p.madeAt ?? p.at) || 0;
      if (!first || at < first.at) {
        first = { kind: p.kind === 'rent' ? 'rent' : p.kind === 'reserve' ? 'booking' : 'service', at, from: p.from, to: p.to || null, plate: car.plate, client: p.client || null };
      }
    }
    if (!first || first.at <= created) continue;
    if (!last || first.at > last.at) last = first;
  }
  // Последнюю машину увёл ремонт — не «заняли»
  if (!last || last.kind === 'service') return null;
  let c = null;
  try { c = cardFor(last.kind, [last.plate], last.from); } catch { c = null; }
  const cl = c?.client || c?.parts?.[0]?.client || (last.client && typeof last.client === 'object' ? last.client : { name: last.client || '' });
  // Бронь того же клиента (телефон, ник, имя) — его же сделка, а не «заняли»
  if (ownDeal(cl, last, r)) return null;
  // Номер карточки и кто внёс: «Б-0131 (Джеки)» — имя сотрудника, а не почта
  const byRaw = String(c?.parts?.[0]?.by || '');
  let who = byRaw;
  if (byRaw.includes('@')) { try { who = staffByEmail(byRaw)?.name || byRaw; } catch { who = byRaw; } }
  // Та же машина и те же дни, что в заявке: возможно, это он же, только записан на другой телефон (напарник, жена)
  return { ...last, no: c?.num || null, by: String(who || ''), clientName: String(cl?.name || ''), sameTrip: last.from === r.date_from && last.to === r.date_to };
}

/* --------------------------------------------------------------- Альтернативы */

const perDayOf = (price) => price?.perDay || price?.fromPerDay || 0;

/**
 * Похожие свободные модели на весь срок (то, что видят клиенты): машины — не меньше мест, ближе по цене;
 * байки — тот же вид, ближе по цене, мало — добавляем другой вид байков. До 3
 */
export async function alternativesFor(model, type, from, to, refPerDay = 0) {
  const want = modelKey(model);
  const seats = type === 'car' ? seatsOf(model) : 0;
  const pick = (list) => list.filter((o) => modelKey(o.model) !== want && (!seats || seatsOf(o.model) >= seats));
  let list = pick(await findAvailableModels(type, from, to)).map((o) => ({ ...o, own: 1 }));
  if (BIKES.includes(type) && list.length < MAX_ALTS) {
    const other = BIKES.find((x) => x !== type);
    list = [...list, ...pick(await findAvailableModels(other, from, to))];
  }
  const near = (o) => (refPerDay && perDayOf(o.price) ? Math.abs(perDayOf(o.price) - refPerDay) : Number.MAX_SAFE_INTEGER - perDayOf(o.price));
  // Просил скутер — сначала скутеры: на мотоцикл нужны другие права
  return list.sort((a, b) => (b.own || 0) - (a.own || 0) || near(a) - near(b)).slice(0, MAX_ALTS).map((o) => ({
    model: o.model, perDay: o.price?.perDay || null, fromPerDay: o.price?.fromPerDay || null, total: o.price?.total || null, free: o.units || o.freePlates?.length || 1
  }));
}

/** Комбо по нужной модели (часть срока — она, остальное — замена), коротко */
async function comboFor(model, type, from, to) {
  const plan = await comboPlan(model, from, to, { vehicleType: type }).catch(() => null);
  if (!plan || plan.sameModel) return null;
  return { days: plan.days, total: plan.total, segments: plan.segments.map((s) => ({ model: s.model, from: s.from, to: s.to, days: s.days, perDay: s.perDay, wanted: s.wanted })) };
}

/* ------------------------------------------------------------------- Тексты */

const price = (n) => formatThb(Math.round(Number(n) || 0));
const dm = (d) => formatShortDate(d);

/** Строка варианта для клиента: «• MG ZS — 1 580 ฿/сутки, 44 240 ฿ за 28 дн.» */
function altLine(lang, a, days) {
  if (a.perDay && a.total) return t(lang, 'sn_line', { model: a.model, perDay: price(a.perDay), total: price(a.total), days });
  if (a.perDay || a.fromPerDay) return t(lang, 'sn_line_from', { model: a.model, perDay: price(a.perDay || a.fromPerDay) });
  return `• ${a.model}`;
}

const comboParts = (combo) => combo.segments.map((s) => `${s.model} ${dm(s.from)}–${dm(s.to)}`).join(' → ');

/** Готовый текст клиенту на его языке (кнопка «📨 Предложить клиенту» и сообщение бота) */
export function offerText(lang, { model, from, to, alts, combo, self = false }) {
  const days = Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1;
  // self — бот оформляет бронь сам (автопилот): менеджера не обещаем и не говорим, что технику «только что» забрали
  const lines = [t(lang, self ? 'sn_offer_head_self' : 'sn_offer_head', { model: cleanModel(model), from: dm(from), to: dm(to) })];
  if (alts.length) lines.push(t(lang, 'sn_offer_alts'), ...alts.map((a) => altLine(lang, a, days)));
  if (combo) lines.push(t(lang, combo.total ? 'sn_offer_combo' : 'sn_offer_combo_nototal', { parts: comboParts(combo), total: price(combo.total) }));
  lines.push(t(lang, alts.length || combo ? (self ? 'sn_offer_ask_self' : 'sn_offer_ask') : 'sn_offer_none'));
  return lines.join('\n');
}

/** Список вариантов для группы: «MG ZS 1 580 ฿/day, Ford EcoSport 1 380 ฿/day» */
function altsShort(alts) {
  return alts.map((a) => (a.perDay || a.fromPerDay ? g('sn.alt', { model: a.model, perDay: price(a.perDay || a.fromPerDay) }) : a.model)).join(', ');
}

/** Сообщение в группу заявок: что заняли, кого просим, что свободно, что будет дальше */
export function groupText(r, mark, leader, { bot = true } = {}) {
  const lang = requestsLang();
  const by = [cardNo(mark.by.kind, mark.by.no, lang), mark.by.name ? `(${mark.by.name})` : ''].filter(Boolean).join(' ');
  const lines = [
    g('sn.head', { id: r.id, model: cleanModel(mark.model), from: dm(mark.from), to: dm(mark.to) }),
    g(mark.by.kind === 'rent' ? 'sn.by_rent' : 'sn.by', { plate: mark.plate || '', card: by || '—' }),
    leader?.wa ? g('sn.ask', { tag: `@${leader.wa}` }) : leader ? g('sn.ask', { tag: leader.name || '' }) : g('sn.nobody'),
    mark.sameTrip ? g('sn.same') : '',
    mark.alts.length ? g('sn.free', { list: altsShort(mark.alts) }) : g('sn.nofree')
  ];
  if (mark.combo) lines.push(g('sn.combo', { parts: comboParts(mark.combo) }));
  if (bot) lines.push(g('sn.botlater'));
  return lines.filter(Boolean).join('\n');
}

/* ------------------------------------------------------------- Переписка клиента */

/** Можно ли сейчас написать в эту переписку: клиент писал сам, бот не остановлен, канал работает */
function reachable(chat) {
  if (!chat?.address || !clientWrote(chat) || heldBy(chat.chat_key) || guardStops(chat.chat_key)) return false;
  if (chat.channel === 'telegram') return Boolean(config.telegram.token);
  if (chat.channel !== 'whatsapp' || !waMayAuto(chat.address)) return false;
  const phone = chat.phone || (/^wa:\d+$/.test(chat.chat_key) ? chat.chat_key.slice(3) : '');
  return allowedPhone(phone);
}

/** Бот может предлагать клиенту сам: клиентская заявка (не агент, не сотрудник, не B2B), без «📱 Ведут с личного номера» */
const botMay = (r) => !notClient(r) && r.sender !== 'agent' && !['agent', 'partner', 'test'].includes(r.channel) && !directOf(r.id);

/**
 * Менеджер уже писал клиенту по этой заявке (в любой из его переписок, и до отметки тоже): что происходит с машиной,
 * он знает лучше бота — «вариант заняли» клиенту не уходит (решение владельца 30.12: ложный отказ по заявке 153)
 */
export const humanAnswered = (r) => familyOf(r).some((x) => {
  let chat = null;
  try { chat = chatForRequest(x); } catch { chat = null; }
  return ms(chat?.last_human_at) > Math.min(ms(r.created_at), ms(x.created_at));
});

/**
 * Бот сам предложит варианты через 2 рабочих часа: можно по заявке, ведёт не агент, менеджер клиенту ещё не отвечал,
 * и клиент сам писал на номер компании (в переписку, где клиент не писал, бот не пишет — правило проекта). mark —
 * отметка: бронь с теми же днями бот клиенту не называет. Для подсказок в группе и карточке
 */
export function botWillOffer(r, mark = null) {
  if (!r || mark?.sameTrip || !botMay(r) || leaderOf(r)?.agent || humanAnswered(r)) return false;
  let chat = null;
  try { chat = chatForRequest(r); } catch { chat = null; }
  return Boolean(chat?.address && clientWrote(chat) && autoAllowed(chat, 'offer'));
}

const langOf = (chat, r) => normalizeLanguage((chat && db.getChatLanguage(chat.chat_key)) || r.lang || 'en');

async function sendToClient(chat, text) {
  if (chat.channel === 'whatsapp') return wabotSend(chat.address, text, null, { auto: 'offer' });
  const sent = await tgSend(chat.address, escapeHtml(text));
  logOut({ key: chat.chat_key, text, who: 'bot', extId: sent?.message_id ?? null, auto: 'offer' });
  return sent;
}

/**
 * Похожие варианты и комбо для заявки на сегодня. Вид техники — по занятой машине из снимка
 * (у заявки он бывает пустым или общим «bike»)
 */
async function optionsFor(r, model, plate, shot, pricing) {
  const known = (x) => (x === 'car' || BIKES.includes(x) ? x : null);
  const type = known((shot?.cars || []).find((c) => plateKey(c.plate) === plateKey(plate))?.type) || known(r.vehicle_type) || null;
  const ref = pricing && plate ? quotePlate(pricing, plateKey(plate), r.date_from, r.date_to)?.perDay || 0 : 0;
  const alts = type ? await alternativesFor(model, type, r.date_from, r.date_to, ref).catch(() => []) : [];
  const combo = type ? await comboFor(model, type, r.date_from, r.date_to) : null;
  return { alts, combo };
}

/* --------------------------------------------------------------------- Обход */

/** Заявка, у которой вообще может быть «вариант заняли»: открыта, есть модель и даты, даты не прошли */
function candidate(r, deal, today) {
  if (!r || r.merged_into || r.archived_at || r.kind === 'question' || notClient(r) || r.channel === 'test' || autopilotLeads(r.id)) return false;
  if (!deal || !['new', 'work'].includes(deal.stage)) return false;
  if ((deal.booking && deal.booking.state !== 'cancelled') || deal.linked || deal.contract || deal.issue) return false;
  return Boolean(r.model && /^\d{4}-\d{2}-\d{2}$/.test(r.date_from || '') && /^\d{4}-\d{2}-\d{2}$/.test(r.date_to || '') && r.date_to >= today);
}

/** Уведомить: push ведущему, сообщение в группу заявок (с @ведущего; ведёт агент — только портал) */
async function tell(r, mark, now) {
  const leader = leaderOf(r);
  if (leader?.email) await pushSnatched(leader.email, r, mark).catch((err) => console.error(`Snatched push #${r.id} failed:`, err.message));
  if (!leader?.agent) {
    const text = groupText(r, mark, leader, { bot: botWillOffer(r, mark) });
    const meta = leader?.wa ? { mentions: [leader.wa] } : {};
    await noteInWaGroup(r, text, meta).catch((err) => console.error(`Snatched: WhatsApp group note #${r.id} failed:`, err.message));
    await noteInTgGroup(r, text.replace(/@\d+/g, leader?.name || '')).catch((err) => console.error(`Snatched: Telegram group note #${r.id} failed:`, err.message));
  }
  q.told.run(iso(now), r.id);
  note(r.id, 'sn_mark', [cardNo(mark.by.kind, mark.by.no), mark.by.name].filter(Boolean).join(' '), now);
}

/** Было ли действие после отметки: сотрудник писал клиенту, меняли этап */
function actedSince(r, sinceMs) {
  const chat = chatForRequest(r);
  if (ms(chat?.last_human_at) > sinceMs) return true;
  return ms(q.stageOf.get(r.id)?.stage_at) > sinceMs;
}

/** 2 рабочих часа без действий — бот предлагает клиенту сам (если можно) и пишет в группу */
async function botOffer(r, mark, now) {
  const chat = chatForRequest(r);
  // Заявку ведёт агент — только портал: клиенту агента бот сам не пишет
  if (mark.sameTrip || !botMay(r) || leaderOf(r)?.agent || humanAnswered(r) || !reachable(chat)) return false;
  const lang = langOf(chat, r);
  const text = offerText(lang, mark);
  if (await autoSend(chat.chat_key, 'offer', () => sendToClient(chat, text), now)) return false;
  q.bot.run(iso(now), r.id);
  note(r.id, 'sn_bot', text, now);
  const line = g('sn.bot', { id: r.id, list: mark.alts.length ? altsShort(mark.alts) : mark.combo ? comboParts(mark.combo) : '—' });
  await noteInWaGroup(r, line).catch((err) => console.error(`Snatched: WhatsApp group bot note #${r.id} failed:`, err.message));
  await noteInTgGroup(r, line).catch((err) => console.error(`Snatched: Telegram group bot note #${r.id} failed:`, err.message));
  console.log(`Snatched: request #${r.id} — bot offered alternatives to ${chat.chat_key}`);
  return true;
}

let running = false;
/**
 * Обход (раз в 10 минут): новые отметки, снятие отметок, предложение ботом. force — без окна 10–19 (тесты).
 * → { marked, quiet, cleared, offered }
 */
export async function snatchedTick(now = Date.now(), { force = false, snap = null } = {}) {
  const out = { marked: 0, quiet: 0, cleared: 0, offered: 0 };
  if (running) return out;
  running = true;
  try {
    const today = bkkDay(now);
    const open = new Map(q.open.all().map((row) => [row.request_id, row]));
    const list = db.listActiveRequests();
    const byId = new Map(list.map((r) => [r.id, r]));
    const deals = lightDeals(list, now);
    const shot = snap || await getPortalSnapshot().catch(() => null);
    if (!shot) return out;
    const pricing = pricingNow();

    // Снять: заявки уже нет среди открытых, забронировали, закрыли, даты прошли
    for (const id of [...open.keys()]) {
      const r = byId.get(id);
      const deal = deals.get(id);
      if (candidate(r, deal, today)) continue;
      q.clear.run(iso(now), !r ? 'closed' : deal?.booking || deal?.linked ? 'booked' : r.date_to < today ? 'dates' : 'stage', id);
      open.delete(id);
      out.cleared += 1;
    }

    for (const r of list) {
      if (!candidate(r, deals.get(r.id), today)) continue;
      const res = freePlatesLike(r.model, r.date_from, r.date_to, shot);
      let had = open.get(r.id);
      // В заявке сменили модель или даты — старая отметка уже не про неё: снимаем и смотрим заново
      if (had && (modelKey(had.model) !== modelKey(res.model || r.model) || had.date_from !== r.date_from || had.date_to !== r.date_to)) {
        q.clear.run(iso(now), 'changed', r.id);
        open.delete(r.id);
        out.cleared += 1;
        had = null;
      }
      if (!res.units.length) {
        if (had) { q.clear.run(iso(now), 'model', r.id); out.cleared += 1; }
        continue;
      }
      if (res.free.length) {
        if (had) { q.clear.run(iso(now), 'free', r.id); out.cleared += 1; }
        continue;
      }
      if (had) {
        // Пересчитать, что заняло машину: данные могли поправить. Бот ещё не писал — держим отметку честной
        if (!had.bot_at) {
          const now2 = culpritOf(res.units, r, shot);
          if (!now2) { q.clear.run(iso(now), 'none', r.id); out.cleared += 1; continue; }
          if (plateKey(now2.plate) !== plateKey(had.plate) || now2.kind !== had.by_kind || String(now2.no || '') !== String(had.by_no || '') || Boolean(now2.sameTrip) !== Boolean(had.same_trip)) {
            // Занявшая бронь старше суток на момент отметки — отметка тихая (повторно не уведомляем)
            q.culprit.run(culpritRow(r.id, now2, had.quiet || ms(had.at) - now2.at > QUIET_AFTER_MS));
            had = q.get.get(r.id);
          }
        }
        const mark = snatchedView(had);
        // Отметку сделали ночью — ведущему и в группу пишем утром, в рабочее время
        if (!mark.quiet && !mark.told && (force || workTime(now))) {
          try { await tell(r, mark, now); } catch (err) { console.error(`Snatched: notice #${r.id} failed:`, err.code || err.message); }
          continue;
        }
        // Уже отметили: 2 рабочих часа без действий — бот предлагает сам (только по отметке с уведомлением)
        if (!mark.quiet && mark.told && !mark.bot && (force || workTime(now))
          && workingMinutes(ms(mark.told), now) >= BOT_AFTER_MIN && !actedSince(r, ms(mark.told)) && botWillOffer(r, mark)) {
          try {
            // Варианты — на сейчас: за эти часы их могли забронировать
            const fresh = await optionsFor(r, mark.model, mark.plate, shot, pricing);
            const freshMark = { ...mark, ...fresh };
            q.opts.run(JSON.stringify(fresh.alts), fresh.combo ? JSON.stringify(fresh.combo) : null, offerText(langOf(chatForRequest(r), r), freshMark), r.id);
            if (await botOffer(r, freshMark, now)) out.offered += 1;
          } catch (err) { console.error(`Snatched: bot offer #${r.id} failed:`, err.code || err.message); }
        }
        continue;
      }
      const culprit = culpritOf(res.units, r, shot);
      if (!culprit) continue;
      const { alts, combo } = await optionsFor(r, res.model || r.model, culprit.plate, shot, pricing);
      const quiet = now - culprit.at > QUIET_AFTER_MS;
      const base = { model: res.model || r.model, from: r.date_from, to: r.date_to, alts, combo };
      const row = {
        request_id: r.id, at: iso(now), model: base.model, date_from: r.date_from, date_to: r.date_to, plate: culprit.plate,
        by_kind: culprit.kind, by_no: culprit.no ? String(culprit.no) : null, by_name: culprit.by || culprit.clientName || null,
        by_client: culprit.clientName || null, by_at: iso(culprit.at), alts: JSON.stringify(alts), combo: combo ? JSON.stringify(combo) : null,
        offer: offerText(langOf(chatForRequest(r), r), base), quiet: quiet ? 1 : 0, same_trip: culprit.sameTrip ? 1 : 0
      };
      q.put.run(row);
      out.marked += 1;
      if (quiet) { out.quiet += 1; continue; }
      // Ночью не пишем: отметка видна в портале сразу, уведомления — в 10:00
      if (!force && !workTime(now)) continue;
      try { await tell(r, snatchedView(q.get.get(r.id)), now); } catch (err) { console.error(`Snatched: notice #${r.id} failed:`, err.code || err.message); }
      console.log(`Snatched: request #${r.id} — ${base.model} ${r.date_from}–${r.date_to} taken by ${culprit.kind} ${culprit.no || ''} (${culprit.plate})`);
    }
    return out;
  } finally {
    running = false;
  }
}

export function startSnatched() {
  setTimeout(() => snatchedTick().catch((err) => console.error('Snatched tick failed:', err.message)), 90 * 1000).unref();
  setInterval(() => snatchedTick().catch((err) => console.error('Snatched tick failed:', err.message)), TICK_MS).unref();
}

/* -------------------------------------------- Подсказка в форме брони (operations.js) */

/**
 * Бронь этой машины заберёт у заявки последнюю свободную единицу её модели: после неё свободных на даты
 * заявки не останется. plate — машина брони; заявка — { model, from, to } из otherRequests
 */
export function takesLast(other, plate, snap) {
  if (!snap || !plate || !other?.from || !other?.to) return false;
  const res = freePlatesLike(other.model, other.from, other.to, snap);
  return res.free.length === 1 && plateKey(res.free[0]) === plateKey(plate);
}

export const _test = { candidate, BOT_AFTER_MIN };
