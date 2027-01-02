/**
 * 🧰 Чем бот отвечает сотрудникам и агентам (модуль «staff», решение владельца 01.01.2027): инструменты только на чтение
 * и проверка ответа кодом. ИИ пишет слова, а каждый госномер, дата и сумма в ответе должны быть в том, что вернул
 * портал, или в самом вопросе: checkAnswer. Не сошлось — ответ не уходит (apStaff.js).
 *
 * Чего здесь нет и не добавлять: денег компании, условий инвесторов и других агентов, телефонов клиентов.
 * Агенту — как на сайте: модели, цены и сколько свободно, без госномеров и чужих броней.
 */

import { betaTool } from '@anthropic-ai/sdk/helpers/beta/json-schema';
import * as db from './db.js';
import { bangkokDay, addDaysIso } from './util.js';
import { comboGrid, dateBoard, unitsLike, plateKey, getFleet } from './fleet.js';
import { busySpans } from './vehicleStatus.js';
import { vehicleColours, brandOf } from './vehicleNames.js';
import { listVehicles } from './fleetStore.js';
import { isStopped } from './saleStop.js';
import { fleetRows, dayNo } from './pultFacts.js';
import { getCatalog } from './publicApi.js';
import { datesFor } from './journal/parse.js';

const TYPES = ['scooter', 'motorcycle', 'car'];
const AHEAD_DAYS = 60;
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
/** Телефоны в текстах отчётов ИИ не показываем: ответ уходит в общую группу */
export const noPhones = (s) => String(s || '').replace(/\+?\d[\d\s()-]{8,}\d/g, '[phone]').replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]');

/* ------------------------------------------------------------ Факты */

/** Опечатка в одну букву: «Mwx» — это «Max» */
const near = (a, b) => {
  if (a === b) return true;
  if (a.length < 3 || Math.abs(a.length - b.length) > 1 || /\d/.test(a + b)) return false;
  let i = 0; while (i < Math.min(a.length, b.length) && a[i] === b[i]) i += 1;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i);
};
/**
 * Модели по словам человека: сначала как в отчётах (unitsLike), потом по полному названию из карточки («Ford Max» —
 * это «RANGER 4WD MAX»), потом вся марка («Ford»). [] — не поняли
 */
export function modelsByWords(words, units) {
  const like = unitsLike(words, units);
  if (like.length) return new Set(like.map((u) => u.model));
  const said = (String(words).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []);
  if (!said.length) return new Set();
  const cards = new Map(listVehicles().map((v) => [plateKey(v.plate), `${v.brand || ''} ${v.model || ''} ${v.clientModel || ''}`.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []]));
  const nameOf = (u) => cards.get(plateKey(u.plate)) || String(u.model || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const full = units.filter((u) => said.every((w) => nameOf(u).some((x) => near(w, x))));
  if (full.length) return new Set(full.map((u) => u.model));
  const brands = said.map(brandOf).filter(Boolean);
  return new Set(brands.length ? units.filter((u) => nameOf(u).some((x) => brands.includes(brandOf(x)))).map((u) => u.model) : []);
}

/**
 * Что свободно на даты (день возврата входит, как в «Прайсе»): модели со штуками, ценой за срок и залогом.
 * plates — ещё и госномера с цветом и днём, до которого машина свободна (следующая бронь); агенту — нет.
 */
export async function freeOnDates({ from, to, type = null, words = '' }, { plates = true, now = Date.now() } = {}) {
  if (!isDay(from) || !isDay(to) || to < from) return { error: 'bad_dates' };
  if (from < bangkokDay(now)) return { error: 'date_in_the_past', today: bangkokDay(now) };
  const last = to === from ? addDaysIso(to, 1) : to;
  const grid = await comboGrid(from, last, { staff: plates });
  const wanted = words ? modelsByWords(words, grid.units) : null;
  if (wanted && !wanted.size) return { error: 'model_not_found', models: [...new Set(grid.units.map((u) => u.model).filter(Boolean))].sort() };
  const today = bangkokDay(now);
  const rows = dateBoard(grid, from, last).filter((r) => (!type || r.type === type) && (!wanted || wanted.has(r.model)));
  const models = rows.map((r) => ({
    model: r.model, type: r.type, free: r.units.length, inFleet: r.count,
    priceForPeriod: r.price?.total || null, perDay: r.price?.perDay || r.price?.fromPerDay || null, deposit: r.price?.deposit || null,
    ...(r.units.length ? {} : { firstFreeDay: r.freeFrom || null }),
    // Сотрудник видит парк как есть, но знает, что клиентам эту модель сейчас не предлагаем
    ...(plates && isStopped(r.model, now) ? { notForSaleNow: 'do not offer this model to clients until the ban is lifted' } : {}),
    ...(plates && r.units.length ? { units: r.cars.filter((x) => x.free).map((x) => {
      const next = busySpans(x.car, addDaysIso(last, 1), addDaysIso(last, AHEAD_DAYS), today)[0];
      return { plate: String(x.unit.plate), colour: vehicleColours(x.unit).join('/') || null, nextBookingFrom: next ? addDaysIso(last, 1 + next[1]) : null };
    }) } : {})
  })).sort((a, b) => Number(b.free > 0) - Number(a.free > 0) || (a.priceForPeriod || 1e9) - (b.priceForPeriod || 1e9));
  const freeTotal = Object.fromEntries(TYPES.filter((t) => !type || t === type).map((t) => [t, models.filter((m) => m.type === t).reduce((n, m) => n + m.free, 0)]));
  return { from, to: last, days: Math.round((Date.parse(last) - Date.parse(from)) / 86400000) + 1, freeTotal, models };
}

const STATUS = { fix: 'in service', rent: 'with a client', ask: 'the period is over, but the return or the pick-up is not recorded', book: 'free now, pick-up today or tomorrow', free: 'free now' };
const isoOf = (n, now) => (n === null || n === undefined ? null : addDaysIso(bangkokDay(now), n));

/** Машина по номеру или названию: где сейчас, до какого дня, ближайшие брони; имена клиентов — только сотруднику */
export async function vehicleFacts(query, { names = true, now = Date.now(), rows = null } = {}) {
  const list = rows || await fleetRows(now);
  const raw = String(query || '').trim();
  const key = plateKey(raw.replace(/^.*#/, ''));
  let hit = list.filter((r) => plateKey(r.plate) === key);
  if (!hit.length) {
    const { units } = await getFleet();
    const named = modelsByWords(raw, units);
    const like = new Set(units.filter((u) => named.has(u.model)).map((u) => plateKey(u.plate)));
    hit = list.filter((r) => like.has(plateKey(r.plate)));
  }
  if (!hit.length) return { error: 'not_found' };
  const { units } = await getFleet();
  const unit = new Map(units.map((u) => [plateKey(u.plate), u]));
  return { today: bangkokDay(now), vehicles: hit.slice(0, 25).map((r) => ({
    plate: r.plate, model: r.model, type: r.type, colour: vehicleColours(unit.get(plateKey(r.plate)) || {}).join('/') || null, now: STATUS[r.group],
    until: isoOf(r.group === 'fix' ? r.repairUntil : r.until, now),
    plan: r.segs.filter((s) => s.b === null || s.b >= 0).slice(0, 8).map((s) => ({ what: { r: 'rent', b: 'booking', s: 'service' }[s.k], from: isoOf(s.a, now), to: isoOf(s.b, now), ...(names && s.client?.name ? { client: s.client.name } : {}) }))
  })) };
}

let Q = null;
const q = () => Q || (Q = {
  reports: db.raw.prepare(`SELECT m.ts, m.kind, m.text, m.data FROM wa_message_plates p JOIN wa_messages m ON m.id = p.message_id
    WHERE p.plate = ? AND m.status != 'ignored' AND m.ts >= ? AND m.kind IN ('booking', 'issue', 'return', 'extension', 'changed', 'pickup_task', 'change_task', 'service', 'cancel')
    ORDER BY m.ts DESC LIMIT ?`)
});

/** Последние отчёты группы об этой машине: сколько взять, куда и когда везти — словами отчёта, без телефонов */
export function groupReports(plate, { limit = 4, now = Date.now() } = {}) {
  const rows = q().reports.all(String(plate).replace(/^.*#/, '').trim(), new Date(now - 60 * 86400000).toISOString(), limit);
  return rows.length ? { plate, reports: rows.map((r) => ({ day: bangkokDay(Date.parse(r.ts)), kind: r.kind, text: noPhones(r.text).slice(0, 900) })) } : { error: 'no_reports' };
}

/** Выдачи и возвраты дня: с временем, местом и суммой «To collect» из отчёта о брони */
export async function dayPlan(day, { names = true, now = Date.now(), rows = null } = {}) {
  if (!isDay(day)) return { error: 'bad_date' };
  const n = dayNo(day, now);
  const pickups = [], returns = [];
  for (const r of rows || await fleetRows(now)) for (const s of r.segs) {
    if (s.k === 'b' && s.a === n) {
      const said = q().reports.all(r.plate, new Date(now - 90 * 86400000).toISOString(), 12).filter((m) => m.kind === 'booking')
        .find((m) => datesFor(parse(m.data, {}).fields || {}, r.plate).from === day);
      const f = said ? parse(said.data, {}).fields || {} : {};
      pickups.push({ plate: r.plate, model: r.model, client: (names && s.client?.name) || null, returnOn: isoOf(s.b, now), time: f.time || null, place: f.location ? noPhones(f.location) : null,
        money: (f.money || []).map((m) => m.text).slice(0, 8), helmets: f.helmets ?? null, vehicleNow: STATUS[r.group] });
    }
    if (s.k === 'r' && s.b === n) returns.push({ plate: r.plate, model: r.model, client: (names && s.client?.name) || null });
  }
  return { day, pickups, returns };
}

/** Что написано о модели на сайте: места, багажник, мощность — на вопросы «пять человек поместятся?» */
export async function modelFacts(words) {
  const { units } = await getFleet();
  const names = modelsByWords(words, units);
  const { models } = await getCatalog();
  const hit = models.filter((m) => names.has(m.model)).slice(0, 4);
  return hit.length ? { models: hit.map((m) => ({ model: m.model, type: m.type, perDay: m.perDay, perDayWeek: m.perDayWeek, perDayMonth: m.perDayMonth, deposit: m.deposit, description: String(m.description || '').slice(0, 1200) })) }
    : { error: 'model_not_found' };
}

/* ------------------------------------------------------------ Инструменты для ИИ */

const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const DAY = { type: 'string', description: 'YYYY-MM-DD, Phuket date' };

/** facts — сюда складывается всё, что вернул портал: по нему проверяется ответ */
export function workTools(facts, { agent = false, names = !agent, now = Date.now(), extra = [] } = {}) {
  const run = (fn) => async (input) => {
    const out = JSON.stringify(await fn(input));
    facts.push(out);
    return out.slice(0, 30000);
  };
  const list = [
    ['free_on_dates', `Free vehicles for dates (return day included): models with the number of free units, price for the whole period, price per day and deposit in THB${agent ? '' : ', plate numbers with colour and the day of the next booking'}. Use words for a model or brand («ADV 350», «Ford»), type for scooters, motorcycles or cars.`,
      obj({ from: DAY, to: DAY, type: { type: 'string', enum: TYPES }, words: { type: 'string' } }, ['from', 'to']), (i) => freeOnDates(i, { plates: !agent, now })],
    ['model_info', 'Facts about a model from our website: seats, engine, luggage, equipment, prices per day.', obj({ words: { type: 'string' } }, ['words']), (i) => modelFacts(i.words)]
  ];
  if (!agent) list.push(
    ['vehicle', 'One vehicle by plate, or all vehicles of a model: where it is now, until which day, next bookings.', obj({ query: { type: 'string', description: 'plate number or model words' } }, ['query']), (i) => vehicleFacts(i.query, { names, now })],
    ['day_plan', 'Pick-ups and returns of one day: vehicle, client name, time, place, what to collect.', obj({ day: DAY }, ['day']), (i) => dayPlan(i.day, { names, now })],
    ['group_reports', 'The latest work-group reports about a vehicle (booking, issue, return): time, place, what to collect or return.', obj({ plate: { type: 'string' } }, ['plate']), (i) => Promise.resolve(groupReports(i.plate, { now }))]
  );
  return [...list, ...extra].map(([name, description, inputSchema, fn]) => betaTool({ name, description, inputSchema, run: run(fn) }));
}

/* ------------------------------------------------------------ Проверка ответа кодом */

const MONTHS = [['jan', 'янв', 'มกราคม', 'ม.ค.'], ['feb', 'фев', 'กุมภาพันธ์', 'ก.พ.'], ['mar', 'мар', 'มีนาคม', 'มี.ค.'], ['apr', 'апр', 'เมษายน', 'เม.ย.'], ['may', 'мая', 'พฤษภาคม', 'พ.ค.', 'май'],
  ['jun', 'июн', 'มิถุนายน', 'มิ.ย.'], ['jul', 'июл', 'กรกฎาคม', 'ก.ค.'], ['aug', 'авг', 'สิงหาคม', 'ส.ค.'], ['sep', 'сен', 'กันยายน', 'ก.ย.'], ['oct', 'окт', 'ตุลาคม', 'ต.ค.'], ['nov', 'ноя', 'พฤศจิกายน', 'พ.ย.'], ['dec', 'дек', 'ธันวาคม', 'ธ.ค.']];
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const MONTH = MONTHS.flat().map(esc).join('|');
const monthNo = (s) => MONTHS.findIndex((names) => names.some((n) => String(s).toLowerCase().startsWith(n))) + 1;
const DATES = [
  [/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g, (m) => [m[3], m[2]]],
  // «04.01.27», «4/1», «31.01-25.02»: день и месяц; «1.5 months» — не дата (месяц одной цифрой после точки — только с годом)
  [/(?<![\d.])(\d{1,2})[./](\d{2})(?:[./](?:20)?\d{2})?(?![\d])/g, (m) => [m[1], m[2]]],
  [/(?<![\d.])(\d{1,2})[./](\d{1,2})[./](?:20)?\d{2}(?!\d)/g, (m) => [m[1], m[2]]],
  // «4–12 January», «с 4 по 12 января»
  [new RegExp(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:-|–|to|по|до|ถึง)\\s*(\\d{1,2})(?:st|nd|rd|th)?\\s*(${MONTH})[a-zа-я]*`, 'giu'), (m) => [[m[1], monthNo(m[3])], [m[2], monthNo(m[3])]], true],
  [new RegExp(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s+)?(${MONTH})[a-zа-я]*`, 'giu'), (m) => [m[1], monthNo(m[2])]],
  [new RegExp(`(${MONTH})[a-z]*\\s+(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)`, 'giu'), (m) => [m[2], monthNo(m[1])]]
];
const dm = (d, m) => (Number(d) >= 1 && Number(d) <= 31 && Number(m) >= 1 && Number(m) <= 12 ? `${Number(d)}.${Number(m)}` : null);

/** Даты текста — «день.месяц»; rest — текст без них (числа дат не принять за сумму) */
export function datesIn(text) {
  const days = new Set();
  let rest = String(text || '');
  for (const [re, get, pair] of DATES) rest = rest.replace(re, (...a) => {
    const got = get(a);
    const list = (pair ? got : [got]).map(([d, m]) => dm(d, m));
    if (list.some((x) => !x)) return a[0];
    list.forEach((x) => days.add(x));
    return ' ';
  });
  return { days, rest };
}

/** Целые числа текста: «26 100», «26,100» и «26100» — одно и то же; время, проценты и доли — не считаем */
export function numbersIn(text) {
  const s = String(text || '').replace(/(?<!\d)\d{1,2}[:.]\d{2}\s*(?:am|pm|น\.?)?(?![\d])/gi, ' ').replace(/(?<!\d)\d{1,2}\s*(?:am|pm)\b/gi, ' ');
  const out = new Set();
  for (const m of s.matchAll(/\d{1,3}(?:[ ,\u00a0\u202f']\d{3})+(?!\d)|\d+/g)) out.add(Number(m[0].replace(/\D/g, '')));
  return out;
}

const MONEY_TALK = /\b(?:investors?|profit|revenue|turnover|net income)\b|инвестор|прибыл|выручк|оборот компании|นักลงทุน|กำไร/iu;

/**
 * Ответ ИИ против фактов. facts — строки, которые вернули инструменты; question — вопрос и то, на что он отвечает.
 * [] — всё сошлось; иначе что именно не из портала.
 */
export function checkAnswer(answer, { facts = [], question = '', now = Date.now(), agent = false, models = [] } = {}) {
  const bad = [];
  const base = `${facts.join('\n')}\n${question}`;
  const known = datesIn(base);
  for (const k of [0, 1, -1]) { const [, m, d] = addDaysIso(bangkokDay(now), k).split('-'); known.days.add(`${Number(d)}.${Number(m)}`); }
  const said = datesIn(answer);
  for (const d of said.days) if (!known.days.has(d)) bad.push(`date ${d}`);
  const nums = numbersIn(base);
  for (const n of numbersIn(said.rest)) if (n >= 10 && !nums.has(n)) bad.push(`number ${n}`);
  // Госномер — только тот, что вернул портал, и у своей модели: «ADV 350 #7032», а не «XMAX #7032»
  const cars = new Map();
  for (const f of facts) for (const m of f.matchAll(/"plate":"([^"]+)"/g)) cars.set(plateKey(m[1]), null);
  for (const f of facts) for (const m of f.matchAll(/"plate":"([^"]+)","model":"([^"]+)"/g)) cars.set(plateKey(m[1]), m[2]);
  for (const f of facts) for (const x of parse(f, {}).models || []) for (const u of x.units || []) cars.set(plateKey(u.plate), x.model);
  const plates = [...String(answer).matchAll(/[#№]\s?([\p{L}\p{N}-]{1,10})/gu)].map((m) => m[1]);
  for (const p of plates) {
    if (agent) bad.push(`plate ${p}`);
    else if (!cars.has(plateKey(p)) && !new RegExp(`(?<!\\d)${esc(p)}(?!\\d)`).test(question)) bad.push(`plate ${p}`);
  }
  const names = [...new Set([...models, ...[...cars.values()].filter(Boolean)])];
  for (const line of String(answer).split('\n')) {
    const here = [...line.matchAll(/[#№]\s?([\p{L}\p{N}-]{1,10})/gu)].map((m) => cars.get(plateKey(m[1]))).filter(Boolean);
    const called = names.filter((n) => line.toLowerCase().includes(n.toLowerCase()));
    // В строке одна машина, а названа другая модель. «Honda ADV 350» внутри длинного названия — не другая
    if (here.length && called.length && !here.some((m) => called.some((c) => c === m || m.includes(c) || c.includes(m)))) bad.push(`model of ${line.trim().slice(0, 60)}`);
  }
  if (MONEY_TALK.test(answer)) bad.push('company money');
  if (/\+?\d[\d\s()-]{8,}\d/.test(String(answer).replace(/https?:\/\/\S+/g, '').replace(/\d[\d.\s]*[-–]\s*\d[\d.]*/g, ' '))) bad.push('phone');
  return bad;
}
