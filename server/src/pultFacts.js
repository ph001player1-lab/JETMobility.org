/**
 * 🧭 Факты для пульта диспетчера и тревог (решение владельца 01.01.2027): парк по дням, кто с кем говорит,
 * что происходит с каждой заявкой и бронью, кто из курьеров на смене. Только чтение: ничего не пишет и не решает.
 *
 * Главный источник — портал и рабочая группа (снимок парка gameDesk.js). День — по Пхукету, номера дней — от сегодня (0).
 */

import * as db from './db.js';
import { bangkokDay, digits, DAY_MS } from './util.js';
import { plateKey } from './fleet.js';
import { listVehicles } from './fleetStore.js';
import { docState, careOf, careIntervals } from './vehicleCare.js';
import { listChats, heldBy, chatForRequest, needsReply } from './botChats.js';
import { phoneKey } from './phoneMatch.js';
import { lightDeals } from './requestDeals.js';
import { senderOf } from './staffSender.js';
import { isWorkKey, workLine } from './waLine.js';
import { dealAt, dealsOfVehicle, bookingCards, bookingPaidThb } from './deals.js';
import { courierTasks, setTasksOff, isTaskOff } from './courierTasks.js';
import { deliveryTasks } from './deliveries.js';
import { pickupTasks } from './returnPlan.js';
import { jobOf, runsByJob } from './courierRuns.js';
import { activeStaff } from './access.js';
import { staffPhones } from './staffUsers.js';
import { listMessages, toEvent } from './journal/journal.js';
import { presenceOf } from './presence.js';
import { peopleOff } from './staffOff.js';
import { handRide } from './handRide.js';
import { openPromises } from './promises.js';
import { saleStops } from './saleStop.js';
import { monthHooks } from './apRegistry.js';

const HOUR = 3600000;
/** Сколько дней показываем вперёд */
export const AHEAD = 14;
/** Переписка «прямо сейчас» — сообщения за последние сутки */
const TALK_MS = 24 * HOUR;
/** Нет ни слова столько часов, а выдача скоро — движения нет */
export const QUIET_H = 48;

/** ISO-дата или время → номер дня от сегодня; «29 февраля» невисокосного года — 1 марта, а не ошибка */
export function dayNo(value, now = Date.now()) {
  if (!value) return null;
  const s = String(value);
  const day = s.includes('T') ? bangkokDay(Date.parse(s)) : s.slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  return Math.round((Date.UTC(+m[1], +m[2] - 1, +m[3]) - Date.parse(`${bangkokDay(now)}T00:00:00Z`)) / DAY_MS);
}

const clientOf = (c) => (typeof c === 'string' ? { name: c, phone: '' } : { name: c?.name || '', phone: c?.phone || '' });
const sameWho = (a, b) => {
  const x = clientOf(a), y = clientOf(b);
  if (x.phone && y.phone) return digits(x.phone).slice(-9) === digits(y.phone).slice(-9);
  return Boolean(x.name && y.name) && x.name.trim().toLowerCase() === y.name.trim().toLowerCase();
};

/* ------------------------------------------------------------ Парк */

/**
 * Машина для пульта: { id, plate, model, type, group, segs: [{ k: r|b|s, a, b, client, ref, ws }], until, tax, repairLate, clash }
 * group: fix — в сервисе; rent — у клиента; ask — срок прошёл, а возврат или выдача не записаны; book — выдача сегодня или завтра; free
 */
export function vehicleRow(car, v, now = Date.now()) {
  const segs = (car.plan || []).map((p) => ({
    k: p.kind === 'rent' ? 'r' : p.kind === 'reserve' ? 'b' : 's', a: dayNo(p.from, now), b: dayNo(p.to, now),
    client: p.client ? clientOf(p.client) : null, ref: p.ref ? `${p.src}:${p.ref}` : null, ws: p.src === 'ws', late: p.late ? dayNo(p.late, now) : null
  })).filter((s) => s.a !== null);
  const rent = segs.find((s) => s.k === 'r' && s.a <= 0 && (s.b === null || s.b >= 0)) || null;
  const lateRent = segs.find((s) => s.k === 'r' && s.b !== null && s.b < 0) || null;
  const next = segs.filter((s) => s.k === 'b' && s.a >= 0).sort((x, y) => x.a - y.a)[0] || null;
  const missed = segs.find((s) => s.k === 'b' && s.a < 0) || null;
  const fix = car.status === 'service' ? segs.find((s) => s.k === 's') || { k: 's', a: 0, b: null, late: null } : null;
  const group = fix ? 'fix' : lateRent || (car.status !== 'rent' && missed) ? 'ask' : car.status === 'rent' ? 'rent' : next && next.a <= 1 ? 'book' : 'free';
  const clash = [];
  for (const x of segs) for (const y of segs) {
    // День возврата и день выдачи следующему — не пересечение
    if (x === y || y.k !== 'b' || x.k === 's' || x.ws || y.ws || x.a > y.a || (x.a === y.a && segs.indexOf(x) > segs.indexOf(y))) continue;
    if (x.b !== null && x.b > y.a && !sameWho(x.client, y.client) && y.a >= -1) clash.push({ first: x, second: y });
  }
  // Помесячный клиент (monthPay.js): день следующей оплаты. Обычно он платит дальше — другим эту машину не предлагаем
  const month = monthHooks.of(car.plate, now);
  return {
    id: car.vehicleId, plate: String(car.plate || ''), month: month ? dayNo(month.next, now) : null, model: car.model || car.wsModel || '', type: v?.type || car.type || '', status: car.status, group, segs,
    until: rent?.b ?? lateRent?.b ?? null, next: next?.a ?? null, tax: v ? docState(v.taxUntil, bangkokDay(now)) : null, casco: v ? docState(v.cascoUntil, bangkokDay(now)) : null,
    care: v ? careOf(v, bangkokDay(now), careIntervals()).service : null, repairUntil: fix ? fix.late ?? fix.b : null, repairLate: Boolean(fix && fix.late !== null && fix.late < 0), clash
  };
}

/** Свободна весь срок: ни аренды, ни брони, ни ремонта. b — день возврата (в него можно выдать следующему) */
export function freeOn(row, a, b = a + 1) {
  if (row.group === 'fix' && (row.repairLate || row.repairUntil === null || row.repairUntil >= a)) return false;
  if (row.group === 'ask' && a <= 0) return false;
  return !row.segs.some((s) => s.k !== 's' && s.a < b && (s.b === null || s.b > a));
}

/** Чем заменить: сначала та же модель, потом тот же тип; только свободные весь срок. Другую модель, снятую с продажи, не предлагаем */
export function insteadOf(rows, row, a, b, limit = 3) {
  const stopped = new Set(saleStops().map((s) => s.model));
  const fits = rows.filter((x) => x.id !== row.id && x.type === row.type && (x.month ?? null) === null && freeOn(x, a, b) && (x.model === row.model || !stopped.has(x.model)));
  return [...fits.filter((x) => x.model === row.model), ...fits.filter((x) => x.model !== row.model)].slice(0, limit)
    .map((x) => ({ id: x.id, plate: x.plate, model: x.model, same: x.model === row.model }));
}

/**
 * Замена посреди аренды (решение владельца 01.01.2027): бронь начинается там, где кончается идущая аренда этого же клиента на
 * другой технике. Такой клиент уже катается — его бронь не «без предоплаты» и снимать её пульт не предлагает.
 * same — обе части из одного отчёта: сумма в нём за все дни, значит вторая часть оплачена вместе с первой.
 */
export function swapOf(rows, r, s) {
  if (s.k !== 'b') return null;
  const tail = digits(s.client?.phone).slice(-9);
  let near = null;
  for (const row of rows) {
    if (row.id === r.id) continue;
    for (const seg of row.segs) {
      if (seg.k !== 'r' || seg.b === null || Math.abs(seg.b - s.a) > 1) continue;
      if (s.ref && seg.ref === s.ref) return { row, seg, same: true };
      if (tail.length >= 7 && digits(seg.client?.phone).slice(-9) === tail) near = { row, seg, same: false };
    }
  }
  return near;
}
/** Сколько получили по аренде, частью которой стала эта бронь, ฿ */
export function swapPaid(sw, now = Date.now()) {
  if (!sw?.same) return 0;
  const day = new Date(Date.parse(`${bangkokDay(now)}T00:00:00Z`) + Math.min(0, sw.seg.b) * DAY_MS).toISOString().slice(0, 10);
  const at = dealAt(sw.row.id, 'rent', `${day}T12:00:00+07:00`, now);
  const m = at ? dealsOfVehicle(sw.row.id, { money: true, now })?.cards.find((c) => c.id === at.id)?.money : null;
  return Math.max(0, (m?.in || 0) - (m?.out || 0));
}

export async function fleetRows(now = Date.now()) {
  const byKey = new Map(listVehicles().map((v) => [plateKey(v.plate), v]));
  // gameDesk тянет за собой Игру и портал: берём при вызове, иначе модули ждут друг друга при загрузке
  const { fleetNow } = await import('./gameDesk.js');
  return (await fleetNow()).map((c) => vehicleRow(c, byKey.get(plateKey(c.plate)), now));
}

/* ------------------------------------------------------------ Кто пишет прямо сейчас */

/** Шаги клиента: 1 пишет, 2 выбирает модель, 3 место и допы (заявка), 4 реквизиты отправлены, 5 чек есть или бронь стоит */
export const STEPS = ['site', 'write', 'model', 'place', 'details', 'paid'];
const MODEL_STEPS = new Set(['model', 'combo', 'ai']);
const PLACE_STEPS = new Set(['when', 'confirm', 'phone', 'siteWhen', 'heard', 'heardAfter']);
const BOOKED = new Set(['booked', 'confirmed', 'rent', 'done']);

let Q = null;
const q = () => Q || (Q = {
  stages: db.raw.prepare('SELECT chat_key, stage FROM bot_funnel WHERE day >= ?'),
  apDeals: db.raw.prepare('SELECT * FROM ap_deals WHERE updated_at >= ?'),
  discounts: db.raw.prepare("SELECT * FROM ap_discounts WHERE state IN ('asked', 'promised', 'wait')"),
  said: db.raw.prepare("SELECT who, text, at FROM bot_messages WHERE chat_key = ? AND who != 'system' AND deleted_at IS NULL ORDER BY id DESC LIMIT 1"),
  author: db.raw.prepare("SELECT * FROM wa_messages WHERE ts >= ? AND author IS NOT NULL AND author != '' ORDER BY ts DESC")
});

function stepOf({ session, stages, deal, ap }) {
  if (ap && ['receipt', 'booked'].includes(ap.state)) return 5;
  if (deal && BOOKED.has(deal.stage)) return 5;
  if (ap && ['approve', 'way', 'details'].includes(ap.state)) return 4;
  if (ap && ['queue', 'again'].includes(ap.state)) return 3;
  if (deal || (session && PLACE_STEPS.has(session.step))) return 3;
  if (stages?.has('options') || stages?.has('model') || (session && MODEL_STEPS.has(session.step) && session.model)) return 2;
  return 1;
}

/** Последнее, что сказали люди или бот: служебные строки (охранник остановил, пропустил) — не разговор */
export function saidLast(c) {
  if (c.last_who !== 'system') return c;
  const m = q().said.get(c.chat_key);
  return m ? { ...c, last_who: m.who, last_text: m.text || '', last_at: m.at } : c;
}

/** Последнее слово: чья очередь. client — ждёт нас, us — ждём клиента */
export function turnOf(chat, now = Date.now()) {
  if (!chat) return { wait: 'none', since: null };
  const c = saidLast(chat);
  const wait = c.last_who === 'client' ? (needsReply(c) ? 'client' : 'us') : 'us';
  return { wait, since: Date.parse(c.last_at) || now };
}

const chatsByPhone = (chats) => {
  const map = new Map();
  for (const c of chats) {
    const k = phoneKey(c.phone || (/^wa:\d+$/.test(c.chat_key) ? `+${c.chat_key.slice(3)}` : ''), c.chat_key.startsWith('wa:'));
    if (k && !map.has(k.tail)) map.set(k.tail, c);
  }
  return (phone) => { const k = phoneKey(phone); return k ? map.get(k.tail) || null : null; };
};

/** Всё, что нужно для потоков, одним чтением: переписки, заявки с этапами, оплаты и скидки автопилота */
function talkContext(now) {
  const chats = listChats(1000);
  const requests = db.listActiveRequests().filter((r) => !r.archived_at && !r.merged_into && r.channel !== 'test');
  const deals = lightDeals(requests, now);
  const byChat = new Map();
  for (const r of requests) { const c = chatForRequest(r); if (c && !byChat.has(c.chat_key)) byChat.set(c.chat_key, r); }
  const stages = new Map();
  for (const s of q().stages.all(bangkokDay(now - 2 * DAY_MS))) { if (!stages.has(s.chat_key)) stages.set(s.chat_key, new Set()); stages.get(s.chat_key).add(s.stage); }
  const ap = q().apDeals.all(new Date(now - 60 * DAY_MS).toISOString());
  return { chats, requests, deals, byChat, stages, apByRequest: new Map(ap.map((x) => [x.request_id, x])), apByChat: new Map(ap.map((x) => [x.chat_key, x])),
    discounts: new Map(q().discounts.all().map((x) => [x.chat_key, x])), chatOfPhone: chatsByPhone(chats),
    // Бот обещал человека, а человек не ответил: клиент ждёт нас, что бы ни было с его первой заявкой
    owed: openPromises(now, { requests }) };
}

/** Клиенты, сотрудники и агенты, которые писали за сутки: свежие сверху */
export function talksNow(ctx, now = Date.now()) {
  const from = new Date(now - TALK_MS).toISOString();
  const out = [];
  for (const c of ctx.chats) {
    const owed = ctx.owed?.get(c.chat_key) || null;
    if (c.last_at < from && !owed) continue;
    const who = senderOf({ channel: c.channel, phone: c.phone, chatId: c.address }) || (isWorkKey(c.chat_key) ? workLine.partner(c.chat_key) : null);
    const session = db.getSession(c.chat_key);
    const r = ctx.byChat.get(c.chat_key) || null;
    const deal = r ? ctx.deals.get(r.id) : null;
    const ap = ctx.apByChat.get(c.chat_key) || (r ? ctx.apByRequest.get(r.id) : null) || null;
    const from0 = dayNo(r?.date_from || session?.dateFrom || null, now);
    const issued = deal && ['rent', 'done'].includes(deal.stage);
    const held = heldBy(c.chat_key);
    out.push({
      key: c.chat_key, channel: c.channel, line: isWorkKey(c.chat_key) ? 'work' : null, name: c.name || '', kind: who ? who.kind : 'client', role: who?.note || '', step: who ? null : stepOf({ session, stages: ctx.stages.get(c.chat_key), deal, ap }),
      requestId: r?.id || null, model: r?.model || session?.model || session?.focus || '', from: from0, to: dayNo(r?.date_to || session?.dateTo || null, now),
      // Хочет на сегодня или завтра и ещё не получил — ему расчищаем дорогу первым
      today: !who && !issued && from0 === 0, tomorrow: !who && !issued && from0 === 1,
      ...turnOf(c, now), text: saidLast(c).last_text || '', at: Date.parse(c.last_at) || now, held: held ? held.name || held.by || true : null,
      discount: ctx.discounts.get(c.chat_key)?.state || null, issued: Boolean(issued),
      owed: who ? null : owed
    });
  }
  return out.sort((a, b) => Number(Boolean(b.owed)) - Number(Boolean(a.owed)) || Number(b.today) - Number(a.today) || b.at - a.at);
}

/* ------------------------------------------------------------ Движение: заявки и брони в работе */

/**
 * Каждая заявка в работе и каждая бронь на две недели вперёд: говорят ли с клиентом, кто кого ждёт, есть ли
 * подтверждение и деньги. still — движения нет: выдача в ближайшие 3 дня, а тишина дольше QUIET_H или переписки нет вовсе
 */
export function movement(rows, ctx, now = Date.now()) {
  const out = [];
  const seen = new Set();
  const cards = new Map(bookingCards(now).map((c) => [c.id, c]));
  const reqOf = new Map();
  for (const r of ctx.requests) {
    const d = ctx.deals.get(r.id);
    if (d?.linked?.ref) reqOf.set(`${d.linked.ref}|${digits(d.linked.plate)}`, r);
    if (d?.booking && d.booking.state !== 'cancelled') reqOf.set(`plate|${digits(d.booking.plate)}|${d.booking.from}`, r);
  }
  const add = (x) => {
    const { chat } = x;
    const owed = chat ? ctx.owed?.get(chat.chat_key) : null;
    const t = owed ? { wait: 'client', since: owed.since } : turnOf(chat, now);
    const quietH = t.since ? Math.floor((now - t.since) / HOUR) : null;
    const soon = x.from !== null && x.from <= 3;
    out.push({ ...x, chat: chat ? chat.chat_key : null, wait: t.wait, since: t.since, quietH, text: chat ? saidLast(chat).last_text || '' : '', still: soon && (quietH === null || quietH >= QUIET_H) && !x.confirmed });
  };
  for (const v of rows) for (const s of v.segs) {
    if (s.k !== 'b' || s.a < 0 || s.a >= AHEAD) continue;
    const day = new Date(Date.parse(`${bangkokDay(now)}T00:00:00Z`) + s.a * DAY_MS).toISOString().slice(0, 10);
    const r = (s.ref && reqOf.get(`${s.ref}|${digits(v.plate)}`)) || reqOf.get(`plate|${digits(v.plate)}|${day}`) || null;
    if (r) seen.add(r.id);
    const deal = r ? ctx.deals.get(r.id) : null;
    const link = v.id ? dealAt(v.id, 'reserve', `${day}T12:00:00+07:00`) : null;
    const card = link ? cards.get(link.id) : null;
    const ap = r ? ctx.apByRequest.get(r.id) : null;
    let paid = 0;
    const sw = swapOf(rows, v, s);
    try { paid = (card ? bookingPaidThb(card, now) : 0) || swapPaid(sw, now); } catch { paid = 0; }
    add({ kind: 'booking', dealId: link?.id || null, num: link?.num || null, requestId: r?.id || null, plate: v.plate, model: v.model, vehicleId: v.id, name: s.client?.name || r?.client_name || '',
      from: s.a, to: s.b, stage: deal?.stage || 'booked', confirmed: Boolean(deal?.confirmed), paid, swap: sw ? { plate: sw.row.plate, model: sw.row.model, same: sw.same } : null, receipt: Boolean(ap?.receipt_at), money: ap?.money || null,
      chat: (r && chatForRequest(r)) || ctx.chatOfPhone(s.client?.phone) });
  }
  for (const r of ctx.requests) {
    if (seen.has(r.id) || r.kind === 'question' || r.sender === 'staff' || r.sender === 'b2b') continue;
    const deal = ctx.deals.get(r.id);
    if (!['new', 'work', 'booked', 'confirmed'].includes(deal?.stage)) continue;
    const from = dayNo(r.date_from, now);
    if (from !== null && from < -1) continue;
    const ap = ctx.apByRequest.get(r.id);
    add({ kind: 'request', dealId: null, num: null, requestId: r.id, plate: deal?.booking?.plate || '', model: r.model || '', vehicleId: null, name: r.client_name || '', from, to: dayNo(r.date_to, now), stage: deal.stage,
      confirmed: Boolean(deal.confirmed), paid: Number(deal.booking?.prepaid) || 0, receipt: Boolean(ap?.receipt_at), money: ap?.money || null, chat: chatForRequest(r) });
  }
  return out.sort((a, b) => (a.from ?? 99) - (b.from ?? 99) || Number(b.still) - Number(a.still) || (b.since || 0) - (a.since || 0));
}

/* ------------------------------------------------------------ Курьеры */

const COURIER_ROLES = new Set(['courier', 'delivery']);
const low = (s) => String(s || '').trim().toLowerCase();

// Отметил диспетчер: смена на сегодня и снятые задания группы
const SHIFTS = 'pult_shifts', TASKS_OFF = 'pult_tasks_off';
const saved = (key, empty) => { try { return JSON.parse(db.getSetting(key)) ?? empty; } catch { return empty; } };
/** «Сегодня на смене» / «не работает»: сильнее, чем сообщения в группе; завтра забывается */
export function setShift(staffId, day, on, staff) {
  const old = saved(SHIFTS, {});
  db.setSetting(SHIFTS, JSON.stringify({ day, by: staff?.name || null, on: { ...(old.day === day ? old.on : {}), [staffId]: Boolean(on) } }));
}
/** Снять задание группы с пульта и маршрута (или вернуть) */
export function setTaskOff(id, off) {
  const list = saved(TASKS_OFF, []).filter((x) => x !== String(id));
  db.setSetting(TASKS_OFF, JSON.stringify([...list, ...(off ? [String(id)] : [])].slice(-200)));
}
setTasksOff(() => saved(TASKS_OFF, []));

/**
 * Смена начинается утром (решение владельца 01.01.2027): кто писал в 00:30, закончил вчера, а не вышел сегодня. До первого
 * утреннего сообщения курьер не на смене; ночью на смене — кто писал только что
 */
const MORNING_H = 6;
const NIGHT_ON_MS = 2 * HOUR;
export const shiftFrom = (now) => { const six = Date.parse(`${bangkokDay(now)}T00:00:00+07:00`) + MORNING_H * HOUR; return now >= six ? six : now - NIGHT_ON_MS; };

/**
 * Курьеры: на смене — с утра писал в рабочую группу или открыт портал. Задания — из группы («To pick up», «To change»),
 * доставки броней (deliveries.js) и возвраты, которые забираем сами (returnPlan.js), на сегодня и завтра. Кто ответил «ок» на
 * задание бота (apCouriers.js), тот и едет, даже если в отчёте отмечен другой. failed — список неполный. done — отчёт «Accepted» по этой машине уже есть (такое задание
 * courierTasks не отдаёт)
 */
export async function couriersNow(cars, now = Date.now()) {
  const today = Date.parse(`${bangkokDay(now)}T00:00:00+07:00`);
  const phones = await staffPhones().catch(() => new Map());
  const last = new Map();
  for (const m of q().author.all(new Date(today - DAY_MS).toISOString())) {
    let name = '';
    try { name = toEvent(m, phones, false).author || ''; } catch { continue; }
    if (name && !last.has(low(name))) last.set(low(name), Date.parse(m.ts));
  }
  let failed = false;
  const group = await courierTasks({ now, cars, withClients: true }).catch((err) => { failed = true; console.error('Pult: courier tasks failed:', err.message); return []; });
  const { dayPlan, withPlaces } = await import('./gameDesk.js');
  let bring = [];
  try {
    const plan = [0, 1].flatMap((n) => withPlaces(dayPlan(cars, now, true, n)).map((x) => ({ ...x, day: n })));
    bring = [...deliveryTasks(plan, { phones }), ...pickupTasks(plan, { taken: new Set(group.map((t) => plateKey(t.plate))), now })].filter((t) => !isTaskOff(t.id));
  } catch (err) { failed = true; console.error('Pult: deliveries failed:', err.message); }
  const tasks = [...group, ...bring].sort((a, b) => a.day - b.day || Number(b.now) - Number(a.now) || (a.at || '99').localeCompare(b.at || '99'));
  const runs = runsByJob(now);
  for (const t of tasks) {
    t.job = jobOf(t, now);
    const r = runs.get(t.job);
    // Никто не отозвался в группе, а клиенту уже написали «еду» или задание переслали курьеру
    if (t.nobody && !t.day && !['taken', 'asked'].includes(r?.state)) { t.hand = handRide(t, now); if (t.hand) t.nobody = false; }
    if (!r || r.state === 'hand') continue;
    t.run = { id: r.id, state: r.state, by: r.taken_by || '', at: r.taken_at || r.at, asked: r.data.names || [] };
    if (r.state === 'taken' && r.taken_by) { t.assignees = [r.taken_by]; t.nobody = false; }
  }
  const from = shiftFrom(now);
  const sh = saved(SHIFTS, {});
  const marks = sh.day === bangkokDay(now) ? sh.on : {};
  const off = new Set([...peopleOff(now).values()].map((x) => x.id));
  const people = activeStaff().filter((s) => COURIER_ROLES.has(s.roleId)).map((s) => {
    const at = last.get(low(s.name)) || null;
    const p = s.email ? presenceOf(s.email, now) : null;
    return { id: s.id, name: /^name\W*$/i.test(String(s.name || '').trim()) ? '' : s.name || s.email, at: Math.max(at || 0, p?.inputAt || 0) || null, off: off.has(s.id), shift: marks[s.id] ?? (!off.has(s.id) && Boolean((at && at >= from) || p)), tasks: tasks.filter((t) => t.assignees.some((a) => low(a) === low(s.name))).map((t) => t.id) };
  });
  return { people, tasks: tasks.map((t) => ({ id: t.id, msg: t.msg || t.id, vehicleId: cars.find((c) => c.plate === t.plate)?.vehicleId || null, ts: t.ts, task: t.task, day: t.day, now: t.now, plate: t.plate, model: t.model, plateTo: t.plateTo, modelTo: t.modelTo, time: t.time, location: t.location, money: t.money, helmets: t.helmets,
    contact: t.contact || '', notes: t.notes || [], at: t.at || '', job: t.job, run: t.run || null, who: t.assignees, nobody: t.nobody, hand: t.hand || null })), failed };
}

/** Последние отчёты группы за сегодня: сколько выдали и приняли */
export function reportsToday(now = Date.now()) {
  const from = new Date(Date.parse(`${bangkokDay(now)}T00:00:00+07:00`)).toISOString();
  const count = { rented: 0, return: 0, booking: 0 };
  for (const m of listMessages({ kinds: Object.keys(count), from, limit: 300 })) count[m.kind] = (count[m.kind] || 0) + 1;
  return count;
}

export { talkContext };
