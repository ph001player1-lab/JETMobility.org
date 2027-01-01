/**
 * ============================================================================
 * Табло в офис — jetmobility.org/tv (решение владельца 30.12)
 * ============================================================================
 * Как экран заказов на кухне ресторана: три колонки — заявки, выдача сегодня, возврат сегодня. Чем дольше ждут,
 * тем заметнее карточка: оранжевая, потом красная и мигает. Карточка уходит сама — по факту из портала или группы,
 * отмечать на табло ничего нельзя.
 *
 *   Карточка                 Оранжевая            Красная              Уходит, когда
 *   R новая заявка           ждёт 5 мин           ждёт 15 мин          взяли в портале или группе
 *   R бот зовёт человека     сразу                через 10 мин         менеджер ответил
 *   B выдача сегодня         за час, не готова    за 20 мин            отчёт о выдаче
 *   B клиент в офисе         сразу                ждёт 10 мин          отчёт о выдаче
 *   A возврат сегодня        время вышло          прошло 30 мин        отчёт о возврате или продлении
 *
 * Минуты ожидания заявок — рабочие (10:00–19:00): ночная заявка загорается утром, а не мигает всю ночь.
 *
 * Адрес короткий и без входа: его набирают пультом, смотреть может любой (решение владельца). Поэтому наружу
 * уходит только то, что собрано здесь по полям: номер карточки, модель, цвет, госномер, фото, время и статус.
 * Имён и телефонов клиентов, текста заявок, цен, залогов, долгов и имён сотрудников в ответе нет — проверяет
 * test/monitor.test.js. Госномера на табло владелец разрешил: менеджер ищет по ним машину.
 *
 * Вкладка «📺 ТВ» в портале (владелец, админ, менеджер; web/staff/tvboard.js) — те же карточки, но их можно нажать:
 * /api/staff/board добавляет к карточке, что открыть (заявка, переписка, сделка), и кнопку «Готова».
 */
import * as db from './db.js';
import { sendJson, readJson, HttpError, clientIp, rateLimiter } from './http.js';
import { workingMinutes, bangkokDay } from './util.js';
import { plateKey } from './fleet.js';
import { listVehicles } from './fleetStore.js';
import { vehicleColours } from './vehicleNames.js';
import { dayPlan, fleetNow, withPlaces, dayStart } from './gameDesk.js';
import { untakenNew, clientsWaiting } from './leadRoute.js';
import { chatByKey, chatForRequest } from './botChats.js';
import { directOf } from './requestDirect.js';
import { samePhone } from './phoneMatch.js';
import { getCatalog } from './publicApi.js';
import { saysArrived } from './botArrived.js';
import { handoverSaid } from './bookingWhen.js';
import { datesFor, serviceDoneOf } from './journal/parse.js';
import { tvVersion } from './site/assets.js';
import { roleOf } from './roles.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { monthHooks } from './apRegistry.js';

const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** Ожидание по взятой заявке старше суток — уже не «сейчас»: оно остаётся в портале («Ждут ответа») */
const WAIT_SHOWN_MS = DAY;
const CALL_SHOWN_MS = DAY;
/** «Я в офисе» — полтора часа, дальше человек уже ушёл или его обслужили */
const HERE_MS = 90 * MIN;

/* ------------------------------------------------------------ Слова на карточке: [английский, русский] */

const SAY = {
  new: ['new request', 'новая заявка'],
  wait: ['client is waiting', 'клиент ждёт'],
  bot: ['bot calls a manager', 'бот зовёт менеджера'],
  here: ['client is here', 'клиент в офисе'],
  ready: ['ready', 'готова'],
  ready_delivery: ['ready for delivery', 'готова, доставка'],
  office_out: ['office pick-up', 'заберут в офисе'],
  delivery: ['delivery', 'доставка'],
  pickup: ['pick-up', 'выдача'],
  office_back: ['to the office', 'вернут в офис'],
  collect: ['we collect it', 'забираем сами'],
  return: ['return', 'возврат'],
  yesterday: ['since yesterday', 'со вчера']
};
const TYPE_NAMES = { scooter: ['Scooter', 'Скутер'], motorcycle: ['Motorbike', 'Мотоцикл'], motorbike: ['Motorbike', 'Мотоцикл'], car: ['Car', 'Машина'] };
const QUESTION = ['Question', 'Вопрос'];
const REQUEST = ['Request', 'Заявка'];

/* ------------------------------------------------------------ Цвет карточки: 0 — спокойно, 1 — оранжевая, 2 — красная */

/** Заявки: сколько рабочих минут ждут */
export const requestLevel = (state, workMin, realMin = workMin) => (state === 'here' ? (realMin >= 10 ? 2 : 1)
  : state === 'bot' ? (workMin >= 10 ? 2 : 1) : workMin >= 15 ? 2 : workMin >= 5 ? 1 : 0);
/** Выдача: сколько минут до неё осталось; время не назвали — без цвета */
export const pickupLevel = (minLeft, ready) => (ready || minLeft === null ? 0 : minLeft <= 20 ? 2 : minLeft <= 60 ? 1 : 0);
/** Возврат: сколько минут прошло после срока */
export const returnLevel = (minAfter) => (minAfter >= 30 ? 2 : minAfter > 0 ? 1 : 0);

/* ------------------------------------------------------------ «Готова» — из рабочей группы */

const READY = /(?<!\p{L})(?:re+a?dy|готов[аоы]?)(?!\p{L})|พร้อม/iu;
const NOT_READY = /\?|(?<!\p{L})(?:not|never|will|when|until|before|after|tomorrow|need|needs|check|make|get|please|не|ещ[её]|буд\p{L}*|когда|если|после|завтра|нужн\p{L}*|проверь\p{L}*|подготовь\p{L}*)(?!\p{L})|ยังไม่|ไม่พร้อม/iu;
/** Механик или менеджер написал (или подписал фото), что машина готова: «7032 ready», «ADV 350 #7032 готова» */
export const saysReady = (text) => {
  const s = String(text || '').trim();
  return Boolean(s) && (serviceDoneOf(s) || (s.length <= 120 && READY.test(s) && !NOT_READY.test(s)));
};
/** Кнопка «Готова» в портале: { «номер|день»: { on, at, by } }, держим только сегодняшние */
const READY_KEY = 'board.ready';
const readyKey = (plate, day) => `${plateKey(plate)}|${day}`;
function readyMarks(day) {
  try { return Object.fromEntries(Object.entries(JSON.parse(db.getSetting(READY_KEY) || '{}')).filter(([k]) => k.endsWith(`|${day}`))); } catch { return {}; }
}
const namesPlate = (text, plate) => { const k = plateKey(plate).replace(/[^\p{L}\p{N}]/gu, ''); return Boolean(k) && new RegExp(`(?<![\\p{N}])${k}(?![\\p{N}])`, 'u').test(String(text)); };

/* ------------------------------------------------------------ Запросы */

let q = null;
const stmts = () => {
  q ||= {
    said: db.raw.prepare("SELECT ts, text FROM wa_messages WHERE ts >= ? AND text IS NOT NULL AND length(text) <= 600"),
    calls: db.raw.prepare('SELECT chat_key, request_id, at FROM bot_stumbles WHERE called = 1 AND at >= ? ORDER BY at'),
    unknown: db.raw.prepare('SELECT chat_key, request_id, at FROM bot_unknown WHERE at >= ? AND request_id IS NOT NULL ORDER BY at'),
    // Охранник остановил бота, решения не было 15 минут — вопрос у менеджера (guardAfter.js)
    guarded: db.raw.prepare("SELECT chat_key, detail AS request_id, at FROM bot_guard_log WHERE action = 'asked' AND at >= ? AND detail IS NOT NULL ORDER BY at"),
    answered: db.raw.prepare("SELECT 1 FROM bot_messages WHERE chat_key = ? AND who = 'manager' AND at >= ? LIMIT 1"),
    request: db.raw.prepare('SELECT * FROM requests WHERE id = ?'),
    booked: db.raw.prepare(`SELECT m.ts, m.text, m.data FROM wa_message_plates p JOIN wa_messages m ON m.id = p.message_id
      WHERE p.plate = ? AND m.kind = 'booking' AND m.status != 'ignored' ORDER BY m.ts DESC LIMIT 12`),
    clientSaid: db.raw.prepare("SELECT chat_key, at, text FROM bot_messages WHERE who = 'client' AND at >= ? AND text IS NOT NULL ORDER BY at")
  };
  return q;
};
const iso = (ms) => new Date(ms).toISOString();

/* ------------------------------------------------------------ Кто пришёл в офис */

/** Чаты клиентов, которые сейчас в офисе: { key, at } — первое такое сообщение за полтора часа */
function arrivals(now) {
  const out = new Map();
  for (const m of stmts().clientSaid.all(iso(now - HERE_MS))) if (!out.has(m.chat_key) && saysArrived(m.text)) out.set(m.chat_key, Date.parse(m.at));
  return [...out].map(([key, at]) => ({ key, at, chat: chatByKey(key) }));
}
const phoneOfChat = (a) => a.chat?.phone || (/^wa:\d+$/.test(a.key) ? `+${a.key.slice(3)}` : '');
const isClientOf = (a, phone) => { const p = phoneOfChat(a); return Boolean(p && phone) && samePhone(p, phone, { aIntl: a.key.startsWith('wa:') }); };

/* ------------------------------------------------------------ Карточки */

/** R — заявки и клиенты, которым нужен человек */
function requestCards(now, here) {
  const cards = new Map();
  const put = (key, state, since, r, chat = null) => {
    const rank = { here: 3, bot: 2, wait: 1, new: 0 };
    const old = cards.get(key);
    if (!old || rank[state] > rank[old.state]) cards.set(key, { state, since, r: r || old?.r || null, chat: chat || old?.chat || null });
  };
  const open = (id) => { const r = id ? stmts().request.get(Number(id)) : null; return r && !r.archived_at && !r.merged_into && r.channel !== 'test' && r.sender !== 'staff' && !directOf(r.id) ? r : null; };
  const keyOf = (r, chat) => (r ? `r${r.id}` : `c${chat}`);

  for (const r of db.listActiveRequests()) if (untakenNew(r) && !directOf(r.id)) put(keyOf(r), 'new', Date.parse(r.created_at), r);
  for (const w of clientsWaiting(now)) {
    const since = Date.parse(w.since);
    if (now - since > WAIT_SHOWN_MS) continue;
    const id = w.request_id || w.leadRequestId;
    const r = open(id);
    if (id && !r) continue;
    put(keyOf(r, w.chat_key), 'wait', since, r, w.chat_key);
  }
  for (const c of [...stmts().calls.all(iso(now - CALL_SHOWN_MS)), ...stmts().unknown.all(iso(now - CALL_SHOWN_MS)), ...stmts().guarded.all(iso(now - CALL_SHOWN_MS))]) {
    const r = open(c.request_id);
    // Ответил в переписке или взял заявку после этого — человек уже занимается
    if (!r || (r.taken_at && r.taken_at >= c.at) || stmts().answered.get(c.chat_key, c.at)) continue;
    if (cards.get(keyOf(r))?.state !== 'bot') put(keyOf(r), 'bot', Date.parse(c.at), r, c.chat_key);
  }
  // Пришёл в офис, а выдачи сегодня на него нет: брони нет или она в другой день
  for (const a of here) {
    if (a.used) continue;
    const mine = [...cards.values()].find((c) => c.r && chatForRequest(c.r)?.chat_key === a.key)?.r
      || db.listActiveRequests().find((r) => !r.archived_at && chatForRequest(r)?.chat_key === a.key) || null;
    if ((mine?.taken_at && Date.parse(mine.taken_at) >= a.at) || stmts().answered.get(a.key, iso(a.at))) continue;
    put(keyOf(mine, a.key), 'here', a.at, mine, a.key);
  }

  return [...cards.values()].map(({ state, since, r, chat }) => {
    const [name, ru] = r?.model ? [r.model, ''] : r?.kind === 'question' ? QUESTION : TYPE_NAMES[r?.vehicle_type] || REQUEST;
    return {
      kind: 'R', code: r ? `R-${r.id}` : 'R', model: name, modelRu: ru, plate: '', colour: null, photoOf: r?.model || '',
      since, at: null, level: requestLevel(state, workingMinutes(since, now), Math.floor((now - since) / MIN)), say: state, order: since,
      link: { request: r?.id || null, chat, take: Boolean(r && untakenNew(r)), type: r?.model ? '' : r?.kind === 'question' ? 'question' : TYPE_NAMES[r?.vehicle_type] ? r.vehicle_type : 'request' }
    };
  });
}

/**
 * Где и когда выдаём: форма брони в портале, а чего в ней нет — отчёт группы об этой же брони (машина и первый день).
 * Место и время, которые перенос из Автопроката поставил сам, не считаем: лучше без времени, чем ложная тревога
 */
function whereTo(x) {
  if (x.kind !== 'pickup') return x;
  const p = x.place;
  const mine = { delivery: p && !p.placeGuess ? p.delivery : null, time: p && !p.timeGuess ? p.time : '' };
  if (mine.delivery !== null && mine.time) return x;
  const day = new Date(Date.parse(x.at) + 7 * HOUR).toISOString().slice(0, 10);
  for (const r of stmts().booked.all(String(x.plate))) {
    let fields = {};
    try { fields = JSON.parse(r.data || '{}')?.fields || {}; } catch { continue; }
    if (datesFor(fields, String(x.plate)).from !== day) continue;
    const said = handoverSaid(r.text, fields, day);
    // «Time: now» — везём сразу: время отчёта
    const time = said.time === 'now' ? new Date(Date.parse(r.ts) + 7 * HOUR).toISOString().slice(11, 16) : said.time;
    mine.delivery ??= said.delivery;
    mine.time ||= time;
    break;
  }
  return { ...x, place: mine.delivery === null && !mine.time ? null : mine };
}

/** Время выдачи или возврата: из формы брони («к 15:00»), иначе из статуса; выдача без времени — null */
function timeOf(x, now) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(x.place?.time || '');
  if (m) return dayStart(Date.parse(x.at)) + Number(m[1]) * HOUR + Number(m[2]) * MIN;
  return x.allDay || x.kind === 'pickup' ? null : Date.parse(x.at);
}

function deskCard(x, now, { colours, isReady, here, phoneOf }) {
  const out = x.kind === 'pickup';
  const at = timeOf(x, now);
  const base = {
    kind: out ? 'B' : 'A', code: x.dealCard?.num ? `${out ? 'B' : 'A'}-${x.dealCard.num}` : out ? 'B' : 'A',
    model: x.model, modelRu: '', plate: x.plate, colour: colours.get(plateKey(x.plate)) || null, photoOf: x.model, since: null, at,
    link: { deal: x.dealCard?.id || null }
  };
  if (!out) {
    const after = Math.floor((now - at) / MIN);
    return { ...base, level: returnLevel(after), order: at,
      say: dayStart(at) < dayStart(now) ? 'yesterday' : x.place ? (x.place.delivery ? 'collect' : 'office_back') : 'return' };
  }
  const came = here.find((a) => isClientOf(a, phoneOf(x)));
  if (came) {
    came.used = true;
    return { ...base, since: came.at, level: requestLevel('here', 0, Math.floor((now - came.at) / MIN)), say: 'here', order: came.at - DAY, link: { ...base.link, chat: came.key } };
  }
  const ready = isReady(x.plate);
  const place = (x.place?.delivery ?? null) === null ? 'pickup' : x.place.delivery ? 'delivery' : 'office_out';
  return { ...base, ready, level: pickupLevel(at === null ? null : Math.floor((at - now) / MIN), ready), order: at ?? dayStart(now) + DAY,
    say: ready ? (place === 'delivery' ? 'ready_delivery' : 'ready') : place };
}

/** Срочные сверху, среди равных — кто раньше */
const urgent = (a, b) => b.level - a.level || a.order - b.order;

/** Фото модели из каталога сайта — уменьшенное */
export async function photosNow() {
  const { models = [] } = await getCatalog().catch(() => ({}));
  const map = new Map();
  for (const m of models) { const src = m.gallery?.[0]?.thumb || m.photo; if (src) map.set(String(m.model).trim().toLowerCase(), src); }
  return (model) => map.get(String(model || '').trim().toLowerCase()) || '';
}

/** Всё табло: колонки и счётчики, со всеми полями карточек — наружу через boardNow и staffBoard */
async function build(now) {
  const cars = await fleetNow();
  const today = dayStart(now);
  // Помесячный клиент в день оплаты технику не возвращает (monthPay.js)
  const monthly = (x) => x.kind === 'return' && Boolean(monthHooks.of(x.plate, now));
  const plan = [...dayPlan(cars, now, false, 0).filter((x) => !x.done && !monthly(x)),
    // Вчерашний возврат, по которому отчёта нет: карточка не должна исчезнуть в полночь
    ...dayPlan(cars, now, false, -1).filter((x) => x.kind === 'return' && !monthly(x) && cars.some((c) => c.plate === x.plate && c.status === 'rent' && (c.segments || []).some((s) => s.kind === 'rent' && s.late)))];
  const colours = new Map(listVehicles().map((v) => [plateKey(v.plate), vehicleColours(v)[0] || null]));
  const said = stmts().said.all(iso(today - 12 * HOUR)).filter((r) => saysReady(r.text));
  const marks = readyMarks(bangkokDay(now));
  // Сказали в группе или нажали в портале — верно последнее
  const isReady = (plate) => {
    const mark = marks[readyKey(plate, bangkokDay(now))];
    const msg = said.filter((r) => namesPlate(r.text, plate)).map((r) => r.ts).sort().pop();
    return mark && !(msg > mark.at) ? mark.on : Boolean(msg);
  };
  const here = arrivals(now);
  // Телефон клиента брони — только чтобы узнать пришедшего; на табло не уходит
  const phoneOf = (x) => { const s = cars.find((c) => c.plate === x.plate)?.segments?.find((v) => v.kind === 'reserve' && v.from === x.at); return s?.client?.phone || ''; };
  const desk = withPlaces(plan).map(whereTo).map((x) => deskCard(x, now, { colours, isReady, here, phoneOf }));
  // Уже выдали: пришёл, получил и больше не ждёт
  const issued = cars.flatMap((c) => (c.segments || []).filter((s) => s.kind === 'rent' && !s.late && Date.parse(s.from) >= today && Date.parse(s.from) <= now));
  for (const a of here) if (issued.some((s) => isClientOf(a, s.client?.phone) && Date.parse(s.from) >= a.at - HOUR)) a.used = true;

  const photo = await photosNow();
  const full = (c) => ({ ...c, photo: photo(c.photoOf) });
  return {
    now, done: issued.length, requests: requestCards(now, here).sort(urgent).map(full),
    pickups: desk.filter((c) => c.kind === 'B').sort(urgent).map(full), returns: desk.filter((c) => c.kind === 'A').sort(urgent).map(full)
  };
}

/** Карточка для телевизора: только перечисленные поля — адрес открытый */
const show = (c) => ({
  code: c.code, model: c.model, modelRu: c.modelRu, plate: c.plate, colour: c.colour,
  photo: c.photo, since: c.since, at: c.at, ready: Boolean(c.ready), level: c.level, say: SAY[c.say]
});
const view = (b, fn) => ({ now: b.now, v: tvVersion(), requests: b.requests.map(fn), pickups: b.pickups.map(fn), returns: b.returns.map(fn), done: b.done });
export const boardNow = async (now = Date.now()) => view(await build(now), show);
/** Карточка для портала: то же и что по ней открыть; слово статуса — ключом, переводит портал */
export const staffBoard = async (now = Date.now()) => view(await build(now), (c) => ({ ...show(c), say: c.say, link: c.link }));

/* ------------------------------------------------------------ Открытый адрес: GET /api/public/board */

const limiter = rateLimiter(60 * 1000, 120);
const CACHE_MS = 5000;
let cache = null;
/** Ответ один на все телевизоры: собираем не чаще раза в 5 секунд, сколько бы экранов ни смотрело */
export async function boardRoute(req, res) {
  if (!limiter.hit(clientIp(req))) throw new HttpError(429, 'too_many_requests');
  if (!cache || Date.now() - cache.at > CACHE_MS) {
    const mine = { at: Date.now(), data: null };
    mine.data = boardNow();
    cache = mine;
    mine.data.catch(() => { if (cache === mine) cache = null; });
  }
  const data = await cache.data;
  sendJson(res, 200, { ...data, now: Date.now() }, { 'X-Robots-Tag': 'noindex, nofollow' });
}

/* ------------------------------------------------------------ Вкладка «📺 ТВ»: GET /api/staff/board, POST /api/staff/board/ready */

export const seesBoard = (staff) => isOwnerOrAdmin(staff) || roleOf(staff) === 'manager';
/**
 * Клиент пришёл в офис или ждёт ответа, а заявки у него ещё нет: переписку с карточки менеджер открывает тоже.
 * Остальные диалоги без заявки, как и раньше, — только владельцу и админу (botsPortal.js, resolveChat)
 */
const CHAT_OPEN_MS = 12 * HOUR;
const fromBoard = new Map();
export const onBoardChat = (key) => (fromBoard.get(String(key || '')) || 0) > Date.now();
export async function staffBoardRoute(staff, req, res) {
  if (!seesBoard(staff)) throw new HttpError(403, 'manager_only');
  const data = await staffBoard();
  const now = Date.now();
  for (const [key, until] of fromBoard) if (until <= now) fromBoard.delete(key);
  for (const c of [...data.requests, ...data.pickups]) if (c.link.chat && !c.link.request) fromBoard.set(c.link.chat, now + CHAT_OPEN_MS);
  sendJson(res, 200, { ...data, now });
}

/** Отметка «готова» на сегодня: её ставят вкладка «📺 ТВ» и пульт */
export function setReady(plate, on, staff) {
  const day = bangkokDay(Date.now());
  db.setSetting(READY_KEY, JSON.stringify({ ...readyMarks(day), [readyKey(plate, day)]: { on, at: iso(Date.now()), by: staff.name || staff.email } }));
  cache = null;
}

/** «Готова» / «Не готова» — кнопкой в портале: табло и вкладка меняются сразу, в группу ничего не уходит */
export async function boardReadyRoute(staff, req, res) {
  if (!seesBoard(staff)) throw new HttpError(403, 'manager_only');
  const body = await readJson(req);
  const plate = String(body?.plate || '').trim();
  if (!plate || !listVehicles().some((v) => plateKey(v.plate) === plateKey(plate))) throw new HttpError(404, 'no_vehicle');
  setReady(plate, Boolean(body.on), staff);
  sendJson(res, 200, { ok: true });
}
