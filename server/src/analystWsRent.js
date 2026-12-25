/**
 * ============================================================================
 * 🔎 Аналитик — аренда, которая есть только в Автопрокате (решение владельца 25.12)
 * ============================================================================
 * Аренда идёт или уже закончилась, а в портале и рабочей группе её нет: ни клиента, ни оплаты (wsMissing.js).
 *  - вопрос в рабочей группе — сразу в рабочее время, без очереди и двухчасового перерыва (идёт сейчас или
 *    закончилась не больше 3 дней назад), с отметкой @ того, кто подтвердил аренду; старше — в общей очереди;
 *  - даты и слова — на минуту отправки: срок в Автопрокате могли поменять, пока вопрос ждал;
 *  - ответ «клиент, телефон, сколько заплатил» — Аналитик вносит аренду сам (в «Сделал сам» с «Отменить»),
 *    «ошибка» — отмечает «Ошибка в Автопрокате». Денег в «Финансы» не добавляет: оплату ищет «Сверка аренд».
 * ============================================================================
 */
import { DAY_MS, workingMinutes } from './util.js';
import { plateKey } from './fleet.js';
import { contactIn } from './journal/parse.js';
import { getVehicle } from './fleetStore.js';
import { activeStaff } from './access.js';
import { lastCheckOf } from './vehicleStatus.js';
import { endedWsRents, enterWsRent, wsRentStory } from './wsMissing.js';
import { ruleAnswer } from './analystAsk.js';

const ASK_NOW_DAYS = 3;
// Внесли в Автопрокат только что — даём 3 рабочих часа на отчёт в группе
const WAIT_MIN = 180;
const clip = (s, n = 300) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const dm = (iso) => (iso ? `${String(iso).slice(8, 10)}.${String(iso).slice(5, 7)}` : '…');
const carEn = (d) => [d.model, d.plate ? `#${d.plate}` : ''].filter(Boolean).join(' ');

export const isWsRent = (h) => h?.kind === 'status' && h.data?.mode === 'ws_rent';

/* ------------------------------------------------------------ Догадки */

/** Данные догадки по строке wsMissing.js */
const dataOf = (x, car = null) => ({ mode: 'ws_rent', plate: x.plate, model: x.model || '', vehicleId: x.vehicleId || null, from: x.from, fromOpen: Boolean(x.fromOpen),
  to: x.to, seen: x.seen, sig: x.sig, ...(x.ended ? { ended: true, alias: x.alias, startAt: x.startAt, endAt: x.endAt } : {}),
  portalStatus: car?.portalStatus || null, wsStatus: car?.wsStatus || null, best: 'rent' });

/** Законченные аренды только в Автопрокате → догадки (идущие — analystStatus.js, из снимка портала) */
export function endedRentHyps(cars, now, confidence) {
  return endedWsRents(now).filter((x) => workingMinutes(Date.parse(x.startAt), now) >= WAIT_MIN).map((x) => ({ key: x.sig, alias: x.alias, rule: 'ws_only_rent', kind: 'status', target: `car:${x.key}`, confidence,
    data: dataOf(x, cars.find((c) => plateKey(c.plate) === x.key)) }));
}

/** Законченная аренда этой догадки: подпись та же или та, под которой её начала не было видно */
export const endedOf = (d, now = Date.now()) => endedWsRents(now).find((x) => x.sig === d.sig || x.alias === d.sig) || null;

/** Догадка о ней ещё в силе: идёт и не внесена, или закончилась и не внесена */
export const wsRentValid = (d, car) => Boolean((car && !car.needsCheck && car.wsRent?.sig === d.sig) || endedOf(d));

/* ------------------------------------------------------------ Вопрос в группу */

/** Идёт сейчас или закончилась не больше 3 дней назад — спросить сразу */
export const askNow = (h, now = Date.now()) => isWsRent(h) && (!h.data.ended || now - Date.parse(h.data.endAt || '') <= ASK_NOW_DAYS * DAY_MS);

export function wsRentQuestion(d) {
  const span = d.fromOpen ? `${d.to ? `until ${dm(d.to)}` : 'now'}` : `${dm(d.from)}–${d.to ? dm(d.to) : '…'}`;
  const state = d.ended ? `Avtoprokat had a rental ${span}, it is over` : `Avtoprokat shows it rented ${span}`;
  return `${carEn(d)}: ${state}, but there is no issue report, client or payment for it. Who ${d.ended ? 'rented' : 'is renting'} it and how much was paid?`;
}

export const wsRentOptions = (d) => [
  { key: 'rent', label: `${d.ended ? 'it was rented' : 'it is rented'} — write the client's name, phone and the amount paid` },
  { key: 'none', label: `${d.ended ? 'there was no such rental' : 'it is not rented'} — a mistake in Avtoprokat` }
];

/** Сотрудник портала → отметка @ по номеру WhatsApp из «Доступов» */
const tagOfStaff = (s) => {
  const n = String(s?.whatsapp || '').split(/[,;/]+/)[0].replace(/\D/g, '');
  return n.length >= 8 ? { id: n, at: n } : null;
};
/** Кого отметить: кто нажал «Верно: Автопрокат» (подтвердил аренду); null — решает общий порядок (автор отчёта) */
export function wsRentTag(d) {
  const c = lastCheckOf(d.plate);
  if (c?.choice !== 'ws' || !c.by_email) return null;
  return tagOfStaff(activeStaff().find((s) => String(s.email || '').toLowerCase() === String(c.by_email).toLowerCase()));
}
/** Ни отчёта, ни проверки по машине — любой менеджер */
export const managerTag = () => tagOfStaff(activeStaff().find((s) => s.roleId === 'manager' && s.workStatus !== 'fired' && String(s.whatsapp || '').replace(/\D/g, '').length >= 8));

/* ------------------------------------------------------------ Разбор ответа */

const MISTAKE = /\b(mistake|error|wrong entry|no (?:such )?rent(?:al)?|not rented|never rented|was(?:n'?t| not) rented|nobody|no one)\b|ошибк|не был[оа]? (?:в )?аренд|никто не|аренды не было|ผิดพลาด|ไม่มีการเช่า|ไม่ได้เช่า/i;
const FREE = /\b(free of charge|for free|no charge|without payment|friend)\b|бесплатн|ฟรี/i;
const CUR = '(?:thb|baht|bath|฿|บาท|бат\\S*)';

/**
 * Телефон в ответе и текст без него. Сумма часто идёт сразу за номером («+66812345678 11 520») — берём группы цифр,
 * пока номер не станет полным: 11 цифр с плюсом, 10 — местный («081…»)
 */
export function splitPhone(text) {
  const s = String(text || '');
  // Сначала — с плюсом, потом местный «0…», потом просто длинное число (но не суммы подряд: «5000 3000 1000»)
  const m = s.match(/\+\s?\d(?:[\s().-]{0,2}\d)*/) || s.match(/(?<![\d#.,/])0\d(?:[\s().-]{0,2}\d){7,}/) || s.match(/(?<![\d#.,/])\d(?:[\s()-]{0,2}\d){9,}/);
  if (!m) return { phone: null, rest: s };
  if (/^\d/.test(m[0]) && !m[0].startsWith('0') && m[0].split(/\D+/).filter((g) => /^\d{1,3}00$/.test(g)).length > 1) return { phone: null, rest: s };
  const full = m[0].startsWith('0') ? 10 : 11;
  let n = 0;
  let end = 0;
  for (const g of m[0].matchAll(/\d+/g)) {
    n += g[0].length;
    end = g.index + g[0].length;
    if (n >= full) break;
  }
  if (n < 9 || n > 15) return { phone: null, rest: s };
  return { phone: m[0].slice(0, end).replace(/\s+/g, ' ').trim(), rest: `${s.slice(0, m.index)} ${s.slice(m.index + end)}` };
}

/** Сумма в батах из ответа: «11,520 THB», «paid 11 520», «11.5k», отдельной строкой. Другая валюта и телефон — не она */
export function amountIn(text, plate = '') {
  let s = splitPhone(text).rest.replace(/#\s*\d{3,5}\b/g, ' ')
    .replace(/\b\d{1,2}[./]\d{1,2}(?:[./]\d{2,4})?\b/g, ' ').replace(/(?:[$€£₽]\s*\d[\d\s,.]*|\d[\d\s,.]*\s*(?:usdt?|eur|rub|[$€£₽]|руб\S*))/gi, ' ');
  const num = (raw, k) => {
    const v = k ? Number(raw.replace(/\s/g, '').replace(',', '.')) * 1000 : Number(raw.replace(/[\s,]/g, '').replace(/\.(?=\d{3}\b)/g, ''));
    return Number.isFinite(v) && v >= 50 && v <= 5000000 && String(Math.round(v)) !== String(plate) ? Math.round(v) : null;
  };
  const N = '(\\d{1,3}(?:[ ,.]\\d{3})+|\\d+(?:[.,]\\d+)?)';
  for (const re of [`${N}\\s*(k)?\\s*${CUR}`, `(?:paid|pay|total|amount|rent|received|price|sum|оплат\\S*|заплат\\S*|сумм\\S*|จ่าย)[^\\d\\n]{0,20}${N}\\s*(k)?\\b`, `${N}\\s*(k)\\b`]) {
    const m = s.match(new RegExp(re, 'i'));
    const v = m ? num(m[1], m[2]) : null;
    if (v) return v;
  }
  // Одно число от 300 и больше само по себе: «Ivan, +7 …, 11520»
  s = s.replace(/^\s*[12]\s*[.)\-–:,]?\s+/, ' ');
  const rest = [...s.matchAll(new RegExp(N, 'g'))].map((m) => num(m[1], '')).filter((v) => v && v >= 300);
  return rest.length === 1 ? rest[0] : null;
}

/** Имя правилом: «Client: Ivan», «Ivan Petrov, +7 …», «Ivan +7 …». null — не видно */
export function nameIn(text) {
  const letters = "[\\p{L}][\\p{L}'.-]*(?:\\s+[\\p{L}][\\p{L}'.-]*){0,3}";
  const s = String(text || '').replace(/^\s*(?:[12]\s*[.)\-–:,]?\s+)?(?:yes|да)?[\s,.:-]*/i, '');
  const m = s.match(new RegExp(`(?:client(?:'s)?(?: name)?|customer|name|клиент|имя|ชื่อ)\\s*(?:is|was)?\\s*[:\\-–]?\\s*(${letters})`, 'iu'))
    || s.match(new RegExp(`^\\s*(${letters})\\s*[,;:\\-–\\n]?\\s*(?=\\+?\\d|@|t\\.me|\\()`, 'u'));
  const name = clip(m?.[1] || '', 60);
  return name && !/\b(it|was|is|rented|rent|paid|phone|contact|tel|the|by|client|customer|yes|no|dont|don't|know)\b/i.test(name) ? name : null;
}

const SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: { answer: { type: 'string', enum: ['rented', 'mistake', 'unclear'] }, name: { type: 'string' }, phone: { type: 'string' }, amount_thb: { type: 'number' }, confidence: { type: 'number' } },
  required: ['answer', 'name', 'phone', 'amount_thb', 'confidence']
};
const digits = (s) => String(s || '').replace(/\D/g, '');

/** ИИ читает ответ своими словами. Телефон и сумму берём, только если эти цифры есть в самом ответе */
async function aiRead(question, text) {
  try {
    const { askStructured } = await import('./ai/claude.js');
    const { result: r } = await askStructured({
      system: `Staff of a car and bike rental company answer (English, Russian or Thai, often brief) a question from the company bot: a rental exists only in the booking calendar, who rented the vehicle and how much was paid, or is the calendar entry a mistake.
Return answer: "rented" (it really was or is rented), "mistake" (there was no such rental), "unclear" (asks back, doesn't know, unrelated).
name — the client's name as written, "" if absent (never a staff member the answer is addressed to). phone — phone or @nick as written, "" if absent. amount_thb — rent paid in THB, 0 if absent or in another currency. confidence 0–100 for "answer". Never guess.`,
      content: [{ type: 'text', text: `Question:\n${clip(question, 900)}\n\nAnswer: ${clip(text, 600)}` }],
      schema: SCHEMA, purpose: 'analyst_answer', bot: 'analyst', effort: 'medium', staff: null
    });
    const all = digits(text);
    const amount = Math.round(Number(r?.amount_thb) || 0);
    const phone = clip(r?.phone, 40);
    const name = clip(r?.name, 60);
    return {
      answer: Number(r?.confidence) >= 90 ? r.answer : 'unclear',
      name: name && String(text).toLowerCase().includes(name.toLowerCase().split(' ')[0]) ? name : null,
      phone: phone && (phone.startsWith('@') ? String(text).toLowerCase().includes(phone.toLowerCase()) : digits(phone).length >= 8 && all.includes(digits(phone))) ? phone : null,
      sum: amount >= 50 && (all.includes(String(amount)) || /\d\s*k\b/i.test(text)) ? amount : null
    };
  } catch (err) {
    console.error('Analyst: rental answer AI failed:', err.code || err.message);
    return null;
  }
}

/**
 * Ответ на вопрос → { answer: 'rented' | 'mistake' | 'unclear', name, phone, sum, free }.
 * was — что уже ответили раньше (спросили сумму отдельно — имя и телефон помним)
 */
export async function readWsRent(h, opts, question, text, was = {}) {
  const src = String(text || '').trim();
  const pick = src.length <= 60 || /^\s*[12]\s*(?:[.)\-–:,]|\s|$)/.test(src) ? ruleAnswer({ kind: 'status', data: {} }, opts, src.slice(0, 60)) : null;
  const phone = splitPhone(src).phone || contactIn(src);
  const sum = amountIn(src, digits(h.data.plate));
  const free = FREE.test(src);
  const out = { answer: null, name: phone ? nameIn(src) : null, phone, sum, free };
  if (pick?.key === 'none' || (!phone && !pick && MISTAKE.test(src))) return { answer: 'mistake', name: null, phone: null, sum: null, free: false };
  if (phone || pick?.key === 'rent' || ((was.phone || was.rented) && (sum || free))) out.answer = 'rented';
  // Имя не видно или ответ своими словами — читает ИИ
  if (!out.answer || (phone && !out.name && !was.name) || (phone && !sum && !free && /\d/.test(src.replace(phone, '')))) {
    const ai = await aiRead(question, src);
    if (ai) {
      if (!out.answer) out.answer = ai.answer;
      if (out.answer === 'mistake') return { answer: 'mistake', name: null, phone: null, sum: null, free: false };
      out.name ||= ai.name;
      out.phone ||= ai.phone;
      out.sum ||= ai.sum;
    }
  }
  return { answer: out.answer || 'unclear', name: out.name || was.name || null, phone: out.phone || was.phone || null, sum: out.sum || was.sum || null, free: out.free || Boolean(was.free) };
}

/* ------------------------------------------------------------ Внести */

/**
 * Аренда по ответу сотрудника. Возвращает { eventId, kind, check, from, to } или бросает ошибку с code:
 * 'no_date' — конца в Автопрокате не видно (нужна форма), 'gone' — аренды уже нет, 'in_portal' — внесли раньше
 */
export function enterByAnswer(d, r, by, now = Date.now()) {
  const ended = endedOf(d, now);
  const row = ended || { kind: 'rent', plate: d.plate };
  const story = wsRentStory(row.ended ? row : { ...row, kind: 'rent' }, now);
  const vehicle = getVehicle(d.vehicleId);
  if (!story || !vehicle) throw Object.assign(new Error('gone'), { code: 'gone' });
  if (!ended && !d.to) throw Object.assign(new Error('no_date'), { code: 'no_date' });
  const [startMs, endMs] = [Date.parse(story.startAt), Date.parse(story.endAt)];
  const day = (ms) => new Date(ms + 7 * 3600000).toISOString().slice(0, 10);
  const [from, to] = [day(startMs), day(endMs - 1)];
  const paid = r.sum ? `, оплачено ${r.sum.toLocaleString('ru-RU')} ฿` : r.free ? ', бесплатно' : '';
  const res = enterWsRent({ vehicle, from, to, startMs, endMs, contact: { name: r.name, phone: r.phone }, sum: r.sum, free: r.free,
    note: `🔎 Аренда из Автопроката, внесена по ответу в группе (${clip(by, 60) || 'сотрудник'})${endMs > now ? paid : ''}` },
  { email: 'ai:analyst', name: `🔎 Аналитик по ответу ${clip(by, 60) || 'в группе'}` }, now);
  return { ...res, from, to };
}
