/**
 * ============================================================================
 * 🔎 Аналитик — даты будущих броней (шаг 2 плана, решение владельца 13.12)
 * ============================================================================
 * Бронь могут внести тремя путями: в портале (телефон или компьютер), отчётом в рабочей группе
 * (портал делает из него бронь) и в Автопрокате. Аналитик сверяет все три.
 *
 * 1. Даты брони в портале и в Автопрокате разные (booking_dates, «Обзор» → «Даты брони разные»).
 *    Через 3 рабочих часа (вдруг поправят сами) ищет в рабочей группе последнее сообщение о брони
 *    этой машины на эти дни («Booking», «Reschedule», даты в тексте):
 *    - сообщение группы = Автопрокат и оно новее брони портала — переносит бронь портала на эти даты сам (95);
 *      бронь с суммой из «＋ Операция» и дней стало другое число — спрашивает (сумму считал человек);
 *    - сообщение группы = портал, а Автопрокат с тех пор не менялся — «Верно: портал» (92);
 *    - иначе (Автопрокат менялся позже, в группе третьи даты, сообщения нет) — спрашивает владельца и админа;
 *    - брони только касаются (день сдачи одной — день выдачи другой) — скорее две разные брони: спрашивает,
 *      вариант «Две брони» открывает окно брони на даты Автопроката.
 * 2. В портале бронь пересекается с арендой или с другой бронью (booking_overlap, «Обзор»).
 *    Аренда главнее брони (решение владельца 18.12): выдача с отчётом и фото — факт, её Аналитик под сомнение
 *    не ставит, выясняет только, что стало с бронью. Сравнивает клиентов (телефон, иначе имя):
 *    - тот же клиент — бронь выполнена, взял раньше (сам, 92);
 *    - разные клиенты: клиент брони есть на другой машине на эти дни — бронь перенесли, эту отменяет (сам, 92);
 *      нигде нет и день выдачи брони прошёл — спрашивает «Клиент брони не пришёл: отменить бронь?»;
 *      день выдачи впереди — «нужна другая машина», предупреждение остаётся менеджеру (сам, 92);
 *    - клиент неизвестен — спрашивает («тот же клиент взял раньше» или «другой клиент»).
 *    Две брони на одни и те же даты одного клиента (общий ник Telegram, решение владельца 25.12: «@alina» в отчёте
 *    группы и «Юлия @alina» из Автопроката) — одна бронь двумя записями: объединяет сам (93), деньги не трогает.
 *    Остальные две брони — спрашивает: «дубль» (какая из двух верна) или «два клиента».
 *    Две брони разных клиентов поменяли машинами (решение владельца 24.12): новый отчёт — на машину старой брони,
 *    а в Автопрокате даты старой брони уже на другой такой же машине — переносит старую бронь туда сам (93),
 *    прежнюю бронь нового клиента там закрывает.
 *    Бронь легла на занятые дни, а такая же техника свободна на весь её срок (решение владельца 01.01.2027) — переносит
 *    туда сам (93) и пишет об этом в рабочую группу; выдача сегодня, мощный мотоцикл, комбо, готовый договор — спрашивает.
 *    Бронь из Автопроката без денег в портале (перенос по скриншоту) при переезде закрывает сам: предоплата
 *    записана отчётом группы. С деньгами в «＋ Операция» — спрашивает.
 *    Ответ запоминается: выполненная бронь уходит в аренду (bookingMarks), дубль — не бронь,
 *    отменённая — в booking_cancels с причиной (как «✖ Отменить бронь», в группу не пишет).
 * ============================================================================
 */
import * as db from './db.js';
import { workingMinutes } from './util.js';
import { HttpError } from './http.js';
import { plateKey, pricingNow, portalSnapshotNow } from './fleet.js';
import { saleStops } from './saleStop.js';
import { quotePlate } from './pricing.js';
import { seatsOf } from './combo.js';
import { markPrepaySeparate } from './prepaySeparate.js';
import { movesOfOp } from './cashMoves.js';
import {
  addBookingCheck, removeBookingCheck, editEvent, getEvent, setStatusFix, getStatusFix, clearStatusFix,
  setBookingMark, undoEvent, redoEvent, ignoreWsBooking, cancelledBookings, invalidateStatuses,
  addStatusEvent, freeOnDates, modelKey, statusHistories
} from './vehicleStatus.js';
import { spansFor } from './journal/parse.js';
import { monthHooks } from './apRegistry.js';
import { isPowerful } from './apPay.js';
import { compose, contactBlock, datesBlock, vehicleTitle } from './groupReport.js';

export const BOOKING_RULES = {
  booking_group_ws: 95, booking_group_portal: 92, booking_dates: 65, booking_overlap: 60,
  // Аренда ↔ бронь (решение 18.12): тот же клиент, бронь перенесли на другую машину, день выдачи впереди — сам; не пришёл — спрашивает
  // Выдача брони впереди (решение 22.12): сам не решает — вопрос в группу «куда переносим?» со свободными машинами
  booking_same_client: 92, booking_moved: 92, booking_ahead: 60, booking_noshow: 75,
  // Две брони поменялись машинами (решение 24.12): новая заняла машину старой, старая в Автопрокате уже на другой
  booking_swap: 93,
  // Одна бронь двумя записями: те же даты и тот же ник (решение 25.12)
  booking_twin: 93,
  // Новая бронь попала на чужую (решение 29.12): сам не решает — спрашивает автора сразу, кому дать другую машину
  booking_clash: 60,
  // На все дни брони свободна такая же техника (решение 01.01.2027): переносит сам, с отменой и сообщением в группу
  booking_same_car: 93
};
export const BOOKING_MODES = new Set(['booking_dates', 'book_overlap']);
export const isBookingMode = (d) => BOOKING_MODES.has(d?.mode);
const WAIT_MIN = 180;            // рабочих минут после изменения — вдруг поправят сами
const CLASH_WAIT_MS = 15 * 60000; // отчёт на машину другого клиента: ждать нечего, выдача может быть уже завтра утром
const BACK_MS = 90 * 86400000;   // сообщения группы — за 90 дней
const TEXT_MAX = 200;

// Модуль грузится и из vehicleStatus.js (по кругу через fleet.js) — константы оттуда сверху не берём
const q = {
  // Бронь отменил Аналитик (ответ «клиент не пришёл» или «перенесли»): та же запись, что «✖ Отменить бронь»
  cancel: db.raw.prepare(`INSERT OR IGNORE INTO booking_cancels (ref_key, refs, plate_key, plate, card_no, date_from, date_to, reason, comment,
    client_name, client_phone, crm_id, prepaid, by_email, by_name, at, refund) VALUES (?, ?, ?, ?, NULL, ?, ?, 'other', ?, ?, ?, NULL, 0, ?, ?, ?, ?)`),
  cancelByKey: db.raw.prepare('SELECT id FROM booking_cancels WHERE ref_key = ?'),
  // Договоры без выдачи (event_id пуст) — договор, подготовленный на бронь, в карточке вопроса
  drafts: db.raw.prepare("SELECT id, number, data FROM documents WHERE kind = 'contract' AND event_id IS NULL ORDER BY id DESC LIMIT 300"),
  uncancel: db.raw.prepare('DELETE FROM booking_cancels WHERE id = ?'),
  hyp: db.raw.prepare('SELECT 1 FROM analyst_hypotheses WHERE key = ?'),
  msgs: db.raw.prepare(`SELECT m.id, m.ts, m.kind, m.data, m.text, m.author_name FROM wa_messages m
    WHERE m.id IN (SELECT message_id FROM wa_message_plates WHERE (plate = ? OR plate = ?) AND role != 'mention')
      AND m.kind IN ('booking', 'reschedule') AND m.status != 'ignored' AND m.ts > ?
      AND instr(COALESCE(m.text, ''), '[portal #') = 0 ORDER BY m.ts DESC LIMIT 40`)
};

const clip = (s, n = TEXT_MAX) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const isIso = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const parse = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };
const BANGKOK_MS = 7 * 3600000;
const dayOf = (ms) => new Date(ms + BANGKOK_MS).toISOString().slice(0, 10);
const addDay = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const dayNum = (d) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86400000);
const msOf = (iso) => (iso ? Date.parse(iso) || 0 : 0);
const minDay = (...xs) => xs.filter(Boolean).sort()[0] || null;
const maxDay = (...xs) => xs.filter(Boolean).sort().pop() || null;

/* ------------------------------------------------------------ Даты в сообщении группы */

const RANGE = /(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?\s*(?:-|–|—|to|till|until|до|по)\s*(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?/i;

/** «15.12 – 23.12» (или с годом) в тексте → { from, to }; год без указания — по дате сообщения */
export function rangeIn(text, ts) {
  const m = RANGE.exec(String(text || ''));
  if (!m) return null;
  const msgDay = dayOf(Date.parse(ts) || Date.now());
  const y0 = Number(msgDay.slice(0, 4));
  const day = (d, mo, y) => {
    const dd = Number(d);
    const mm = Number(mo);
    if (dd < 1 || dd > 31 || mm < 1 || mm > 12) return null;
    let yy = y ? Number(y) : y0;
    if (yy < 100) yy += 2000;
    const iso = `${yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    return Number.isNaN(Date.parse(iso)) ? null : { iso, own: Boolean(y) };
  };
  const a = day(m[1], m[2], m[3]);
  const b = day(m[4], m[5], m[6]);
  if (!a || !b) return null;
  let from = a.iso;
  let to = b.iso;
  // Декабрь → январь без года: январь — следующего года
  if (!a.own && dayNum(from) < dayNum(msgDay) - 60) from = `${Number(from.slice(0, 4)) + 1}${from.slice(4)}`;
  if (!b.own && to < from) to = `${Number(to.slice(0, 4)) + 1}${to.slice(4)}`;
  if (to < from || dayNum(to) - dayNum(from) > 370) return null;
  return { from, to };
}

/** Сообщение группы о брони: даты из полей отчёта («From / To») или из текста; аренда с пересадками — дни этой машины */
function msgDates(m, plate, days) {
  const f = parse(m.data).fields || {};
  if ((f.blocks || []).some((b) => b.same)) {
    const list = spansFor(f, plate).filter((x) => isIso(x.from) && isIso(x.to) && x.to >= x.from);
    return list.find((x) => x.to >= days[0] && x.from <= days[1]) || list[0] || null;
  }
  if (isIso(f.from) && isIso(f.to) && f.to >= f.from) return { from: f.from, to: f.to };
  return rangeIn(m.text, m.ts);
}

/**
 * Последнее сообщение группы о брони этой машины на эти дни (не отчёт другой брони портала)
 * days — [с, по], ref — отчёт, из которого сделана сама бронь портала (он тоже подходит)
 */
export function groupBookingMsg(car, days, ref, now = Date.now()) {
  const others = new Set((car.plan || []).filter((p) => p.src === 'group' && String(p.ref) !== String(ref)).map((p) => String(p.ref)));
  const rows = q.msgs.all(car.plate, plateKey(car.plate), new Date(now - BACK_MS).toISOString());
  // Бронь, отменённая с причиной («✖ Отменить бронь») — не довод «бронь есть»
  const cancelled = cancelledBookings();
  for (const m of rows) {
    if (others.has(String(m.id)) || cancelled.has(`group:${m.id}:${plateKey(car.plate)}`)) continue;
    const d = msgDates(m, car.plate, days);
    if (!d || d.to < days[0] || d.from > days[1]) continue;
    return { id: m.id, at: m.ts, by: m.author_name || null, kind: m.kind, from: d.from, to: d.to, text: clip(m.text) };
  }
  return null;
}

/* ------------------------------------------------------------ 1. Даты брони разные */

/** Вопрос или действие по одной проверке дат (c — из снимка: car.bookingChecks) */
function datesProposal(car, c) {
  const key = plateKey(car.plate);
  const wsEnd = c.wsTo || c.wsSeen;
  const days = [minDay(c.portalFrom, c.wsFrom), maxDay(c.portalTo, wsEnd)];
  const g = groupBookingMsg(car, days, c.src === 'group' ? c.ref : null);
  // Брони только касаются: день сдачи одной — день выдачи другой (или пересечение в 1 день)
  const overlap = dayNum(minDay(c.portalTo, wsEnd)) - dayNum(maxDay(c.portalFrom, c.wsFrom)) + 1;
  const touch = overlap <= 1;
  const eqP = Boolean(g && g.from === c.portalFrom && g.to === c.portalTo);
  const eqW = Boolean(g && g.from === c.wsFrom && (c.wsTo ? g.to === c.wsTo : g.to >= c.wsSeen));
  const tP = msOf(c.portalAt);
  const tW = msOf(c.wsAt);
  const tG = g ? msOf(g.at) : 0;
  const data = {
    mode: 'booking_dates', plate: car.plate, model: car.model || '', vehicleId: car.vehicleId || null, sig: c.sig, src: c.src, ref: c.ref,
    dups: c.dups || [], opId: c.opId || null, ...(c.multi ? { multi: true } : {}), portalFrom: c.portalFrom, portalTo: c.portalTo, portalAt: c.portalAt || null,
    wsFrom: c.wsFrom, wsTo: c.wsTo || null, wsSeen: c.wsSeen, wsAt: c.wsAt || null,
    group: g, msgId: g ? g.id : (c.src === 'group' ? c.ref : null), eqP, eqW, touch, days
  };
  const base = { key: `bkdates:${c.sig}`, kind: 'status', target: `car:${key}`, data };
  if (touch) return { ...base, rule: 'booking_dates', confidence: 60, ask: true, data: { ...data, best: 'two' } };
  if (g && eqW && tG > tP) {
    // Сумма брони посчитана человеком — дней стало больше или меньше: сам не переносит
    const sumMatters = Boolean(c.opId) && dayNum(g.to) - dayNum(g.from) !== dayNum(c.portalTo) - dayNum(c.portalFrom);
    return { ...base, rule: 'booking_group_ws', confidence: sumMatters ? 75 : BOOKING_RULES.booking_group_ws, ask: sumMatters, data: { ...data, best: 'ws', auto: 'ws' } };
  }
  if (g && eqP && (!tW || tW <= tG)) return { ...base, rule: 'booking_group_portal', confidence: BOOKING_RULES.booking_group_portal, data: { ...data, best: 'portal', auto: 'portal' } };
  if (g && eqP) return { ...base, rule: 'booking_dates', confidence: 65, ask: true, data: { ...data, best: 'ws' } };
  if (g && eqW) return { ...base, rule: 'booking_dates', confidence: 70, ask: true, data: { ...data, best: 'portal' } };
  if (g) return { ...base, rule: 'booking_dates', confidence: tG > Math.max(tP, tW) ? 75 : 60, ask: true, data: { ...data, best: tG > Math.max(tP, tW) ? 'group' : (tP >= tW ? 'portal' : 'ws') } };
  return { ...base, rule: 'booking_dates', confidence: 60, ask: true, data: { ...data, best: tP >= tW ? 'portal' : 'ws' } };
}

/* ------------------------------------------------------------ 2. Пересечения в портале */

const clientOf = (c) => (c && (c.name || c.phone) ? { name: String(c.name || '').trim().slice(0, 80), phone: String(c.phone || '').trim().slice(0, 40) } : null);
const itemOf = (p) => ({ kind: p.kind, src: p.src, ref: p.ref, from: p.from, to: p.to || null, at: p.at ? new Date(p.at).toISOString() : null, opId: p.opId || null,
  client: clientOf(p.client), docId: p.docId || null, ...(p.multi ? { multi: true } : {}), ...(p.swapFrom ? { swapFrom: p.swapFrom } : {}),
  ...(p.dups?.length ? { dups: p.dups.map((x) => ({ src: x.src, ref: x.ref, ...(x.opId ? { opId: x.opId } : {}) })) } : {}) });
const refOf = (x) => `${x.src}:${x.ref}`;
/** Бронь из «＋ Операция» — сама или её повтор (отчёт группы пришёл раньше, бронь портала стала повтором) */
const opOf = (b) => b?.opId || (b?.dups || []).find((x) => x.opId)?.opId || null;

/**
 * Операция брони, в которой есть деньги, — её закрывает человек в «Операциях». Перенос из Автопроката без платежей
 * в портале (предоплата записана отчётом группы) денег не держит — null, как бронь без операции
 */
function moneyOpOf(b) {
  const id = opOf(b);
  if (!id) return null;
  const r = oq().op.get(Number(id) || 0);
  if (!r || !parseJson(r.form, {})?.wsImport) return id;
  return movesOfOp(id).some((m) => !m.deleted_at) ? id : null;
}

/** Ник Telegram из имени или контакта: «Юлия @alina_01» → «alina_01»; почта — не ник */
export function nickOf(c) {
  const m = `${c?.name || ''} ${c?.phone || ''}`.match(/(?:^|[\s(,;:/])@([a-z][a-z0-9_]{3,31})(?![\w@.])/i);
  return m ? m[1].toLowerCase() : '';
}

/** Клиент для сравнения: 9 последних цифр телефона и слова имени */
function personOf(c) {
  if (!c) return null;
  const tail = String(c.phone || '').replace(/\D/g, '').slice(-9);
  const phone = tail.length >= 8 ? tail : '';
  const name = String(c.name || '').toLowerCase().replace(/[^\p{L}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  return phone || name ? { phone, name } : null;
}

/**
 * Тот же клиент? true / false / null (не понять: у одного нет ни телефона, ни имени).
 * Телефон у обоих — по телефону. Иначе по нику Telegram: одинаковый — тот же. Иначе по имени: одинаковое — тот же;
 * общее слово — не понять; разные — разные
 */
export function sameClientOf(x, y) {
  const a = personOf(x);
  const b = personOf(y);
  if (!a || !b) return null;
  if (a.phone && b.phone) return a.phone === b.phone;
  const nick = nickOf(x);
  if (nick && nick === nickOf(y)) return true;
  if (!a.name || !b.name) return null;
  if (a.name === b.name) return true;
  const words = new Set(a.name.split(' ').filter((w) => w.length >= 3));
  return b.name.split(' ').some((w) => words.has(w)) ? null : false;
}

/** Пары «бронь ↔ аренда» и «бронь ↔ бронь», которые пересекаются в портале (ремонт — отдельное предупреждение) */
export function overlapPairs(car) {
  const plan = car?.plan || [];
  const out = [];
  for (const [i, j] of car?.conflicts || []) {
    const a0 = plan[i];
    const b0 = plan[j];
    if (!a0 || !b0 || a0.kind === 'service' || b0.kind === 'service' || a0.src === 'ws' || b0.src === 'ws') continue;
    if (a0.kind !== 'reserve' && b0.kind !== 'reserve') continue;
    // Аренда ↔ бронь: a — аренда, b — бронь; две брони — по порядку дат
    const [a, b] = a0.kind === 'rent' ? [a0, b0] : b0.kind === 'rent' ? [b0, a0] : [a0, b0];
    const type = a.kind === 'rent' ? 'rent' : 'book';
    out.push({ type, a: itemOf(a), b: itemOf(b), key: [refOf(a), refOf(b)].join('|') });
  }
  return out;
}

/**
 * Клиент брони на другой машине (аренда или бронь на эти дни ± 3) — только по телефону: бронь перенесли.
 * cars — машины из снимка портала
 */
function bookedElsewhere(cars, car, b) {
  const me = personOf(b.client);
  if (!me?.phone) return null;
  const from = addDay(b.from, -3);
  const to = addDay(b.to || b.from, 3);
  for (const c of cars || []) {
    if (plateKey(c.plate) === plateKey(car.plate)) continue;
    for (const p of c.plan || []) {
      if (p.src === 'ws' || !['rent', 'reserve'].includes(p.kind)) continue;
      if (p.from > to || (p.to && p.to < from)) continue;
      if (personOf(p.client)?.phone !== me.phone) continue;
      return { plate: c.plate, model: c.model || '', vehicleId: c.vehicleId || null, kind: p.kind, from: p.from, to: p.to || null };
    }
  }
  return null;
}

/**
 * Клиент взял на эти дни несколько машин сразу: на компанию или комбо (решение 28.12). Другая его машина тогда — не перенос,
 * и снимать бронь нельзя. Признаки: у него на эти дни ещё 2 машины и больше, часть комбо, или обе брони внесли
 * в один приём (12 часов), даже если вторую уже выдали
 */
const TOGETHER_MS = 12 * 3600000;
function bookedTogether(car, b) {
  const me = personOf(b.client)?.phone;
  if (!me) return false;
  if (b.multi) return true;
  const from = addDay(b.from, -3);
  const to = addDay(b.to || b.from, 3);
  const hist = statusHistories();
  const own = plateKey(car.plate);
  const at = (hist.get(own)?.allBookings || []).find((x) => x.src === b.src && String(x.ref) === String(b.ref))?.at || msOf(b.at);
  const others = new Set();
  for (const [key, h] of hist) {
    if (key === own) continue;
    for (const x of h.allBookings || []) {
      if (x.cancelled || x.from > to || x.to < from || personOf(x.client || x.contact)?.phone !== me) continue;
      if (x.multi || (at && Math.abs(x.at - at) <= TOGETHER_MS)) return true;
      others.add(key);
    }
    if ([...(h.rents || []), ...(h.rent ? [h.rent] : [])].some((r) => dayOf(r.start) <= to && (!r.until || r.until >= from) && personOf(r.client || r.contact)?.phone === me)) others.add(key);
  }
  return others.size > 1;
}

/** Договор, подготовленный на бронь (не выдан): та же машина, начало в день брони ± сутки */
function bookingDraft(plate, b) {
  if (b.docId) return { id: b.docId, number: null };
  const key = plateKey(plate);
  for (const row of q.drafts.all()) {
    const d = parse(row.data);
    if (plateKey(d.plate) !== key || !d.from) continue;
    if (Math.abs(dayNum(String(d.from).slice(0, 10)) - dayNum(b.from)) <= 1) return { id: row.id, number: row.number || null };
  }
  return null;
}

/**
 * Такая же свободная техника на весь срок брони b — бронь переносится сама (решение владельца 01.01.2027). Только там, где
 * ошибиться нельзя: выдача не сегодня (технику уже готовят или везут), не комбо и не бронь на несколько машин, договора
 * на этот номер ещё нет. Мощные мотоциклы — всегда решение владельца
 */
function sameFree(d, b, cars, now) {
  if (!b?.from || !b.to || b.from <= dayOf(now) || b.multi) return null;
  const key = plateKey(d.plate);
  const me = cars.find((c) => plateKey(c.plate) === key);
  if (!me?.model || isPowerful(me.model, me.type) || isComboPart(b) || bookingDraft(d.plate, b)) return null;
  return aheadAlts({ ...d, a: {}, b }, cars).alts.find((c) => modelKey(c.model) === modelKey(me.model)) || null;
}

/**
 * Клиента пересадили сюда с другой машины и он ещё может на неё вернуться: та в ремонте или свободна на дни брони b.
 * Её уже отдали другому — пересадка насовсем, ждать обратной нечего
 */
function canGoBack(a, b, cars) {
  const first = a.swapFrom ? cars.find((c) => plateKey(c.plate) === plateKey(a.swapFrom)) : null;
  return Boolean(first) && !(first.plan || []).some((p) => p.src !== 'ws' && ['rent', 'reserve'].includes(p.kind) && p.from <= b.to && (!p.to || p.to >= b.from));
}

/** Часть брони-комбо: соседний кусок на другой машине, по одному их не переносят */
function isComboPart(b) {
  return [b, ...(b.dups || [])].some((x) => x?.src === 'portal' && (/🔀/u.test(getEvent(x.ref)?.note || '') || parseJson(oq().op.get(Number(x.opId) || 0)?.form, {})?.combo?.length > 1));
}

/** Аренда ↔ бронь: аренда — факт, выясняем только, что с бронью (решение 18.12) */
function rentOverlap(car, x, now, cars) {
  const key = plateKey(car.plate);
  const { a, b } = x;
  const rentMsg = a.src === 'group' ? a.ref : null;
  const bookMsg = b.src === 'group' ? b.ref : null;
  const data = {
    mode: 'book_overlap', v: 2, plate: car.plate, model: car.model || '', vehicleId: car.vehicleId || null, type: 'rent', pair: x.key, a, b,
    // Основание: сообщение об аренде (факт) и о брони (под вопросом) — оба в карточке вопроса
    rentMsg, bookMsg, msgId: rentMsg || bookMsg, days: [minDay(a.from, b.from), maxDay(a.to, b.to)], late: b.from < dayOf(now),
    bookDoc: bookingDraft(car.plate, b)
  };
  const base = { key: `bover2:${key}:${x.key}`, rule: 'booking_overlap', kind: 'status', target: `car:${key}` };
  const same = sameClientOf(a.client, b.client);
  if (same === true) return { ...base, rule: 'booking_same_client', confidence: BOOKING_RULES.booking_same_client, data: { ...data, case: 'same', best: 'done', auto: 'done' } };
  if (same === false) {
    const moved = bookedTogether(car, b) ? null : bookedElsewhere(cars, car, b);
    // Бронь из «＋ Операция» с деньгами отменяют только в «Операциях» — тогда вопрос с её номером
    // Ключ свой (решение 22.12): прежнее «нужна другая машина» по этой паре не мешает снять бронь, когда клиент нашёлся
    if (moved) {
      const op = moneyOpOf(b);
      return { ...base, key: movedKey(key, b), rule: 'booking_moved', confidence: BOOKING_RULES.booking_moved, ...(op ? { ask: true } : {}),
        data: { ...data, case: 'moved', elsewhere: moved, best: 'moved', ...(op ? {} : { auto: 'moved' }) } };
    }
    // День выдачи брони прошёл, клиента брони нигде нет — не пришёл. Обычно такую бронь Аналитик закрывает сам
    // (analystStale.js, решение 25.12); вопрос остаётся, когда за неё платили. Раньше 12:00 следующего дня — рано
    if (data.late && now < Date.parse(`${b.from}T12:00:00+07:00`) + 86400000) return null;
    if (data.late) return { ...base, rule: 'booking_noshow', confidence: BOOKING_RULES.booking_noshow, ask: true, data: { ...data, case: 'noshow', best: 'noshow' } };
    // Выдача впереди: брони нужна другая машина. Сам не решает (решение 22.12) — вопрос в рабочую группу
    // «куда переносим?» со свободными машинами (ключ свой: прежние «нужна другая машина» тоже станут вопросом)
    const alt = aheadAlts({ ...data, a, b }, cars);
    // Клиента пересадили сюда на время — он ещё вернётся на свою: переносить нечего
    const back = canGoBack(a, b, cars);
    const twin = back ? null : sameFree(data, b, cars, now);
    if (twin) {
      const to = `to:${plateKey(twin.plate)}`;
      return { ...base, key: `bahead:${key}:${x.key}`, rule: 'booking_same_car', confidence: BOOKING_RULES.booking_same_car,
        data: { ...data, case: 'ahead', alts: alt.alts, combo: alt.combo, best: to, auto: to, tell: true } };
    }
    return { ...base, key: `bahead:${key}:${x.key}`, rule: 'booking_ahead', confidence: BOOKING_RULES.booking_ahead, ask: true,
      data: { ...data, case: 'ahead', alts: alt.alts, combo: alt.combo, best: back ? 'back' : alt.alts[0] ? `to:${plateKey(alt.alts[0].plate)}` : alt.combo ? 'combo' : 'other' } };
  }
  // Клиента не понять: бронь внесли до выдачи и она внутри аренды — скорее тот же клиент приехал раньше
  const tA = msOf(a.at);
  const tB = msOf(b.at);
  const inside = b.from >= a.from && (!a.to || b.to <= addDay(a.to, 1));
  const best = tB && tA && tB <= tA && inside ? 'done' : 'other';
  return { ...base, confidence: best === 'done' ? 65 : 55, ask: true, data: { ...data, case: 'unknown', best } };
}

/* ------------------------------------------------------------ Куда перенести бронь */

const BIKES = new Set(['scooter', 'motorcycle']);
const MAX_ALTS = 3;

/**
 * Машина свободна в дни from..to, если не считать саму эту бронь (и её повторы): для второго куска комбо —
 * бронь вернётся на свою машину после аренды. Аренды, брони и ремонт портала; ремонт с флажком — занята
 */
function freeExcept(car, from, to, b) {
  if (!car || car.needsRepair) return false;
  const mine = new Set(b ? [refOf(b), ...(b.dups || []).map(refOf)] : []);
  return !(car.plan || []).some((p) => p.src !== 'ws' && ['rent', 'reserve', 'service'].includes(p.kind) && !mine.has(refOf(p))
    && p.from <= to && (!p.to || p.to >= from));
}

/**
 * Свободные на дни брони машины для вопроса «куда переносим?» (решение 22.12): та же модель → тот же вид
 * (машины — мест не меньше) → байки другого вида; ближе по цене; до 3, другие модели — по одной. Комбо — если аренда кончается раньше
 * брони: другая машина до конца аренды, дальше бронь возвращается на эту. cars — машины снимка портала
 */
export function aheadAlts(d, cars, pricing = pricingNow()) {
  const a = d.a || {};
  const b = d.b || {};
  const me = cars.find((c) => plateKey(c.plate) === plateKey(d.plate)) || null;
  const type = me?.type || null;
  const model = me?.model || d.model || '';
  const prices = new Map();
  const price = (c) => {
    const k = plateKey(c.plate);
    if (!prices.has(k)) prices.set(k, pricing && b.from && b.to ? quotePlate(pricing, k, b.from, b.to)?.perDay || 0 : 0);
    return prices.get(k);
  };
  const ref = me ? price(me) : 0;
  const fits = (c) => c.plate && plateKey(c.plate) !== plateKey(d.plate) && !c.needsRepair
    && (!type || c.type === type || (BIKES.has(type) && BIKES.has(c.type))) && (type !== 'car' || seatsOf(c.model) >= seatsOf(model));
  const rank = (c) => [modelKey(c.model) === modelKey(model) ? 0 : 1, c.type === type ? 0 : 1,
    ref && price(c) ? Math.abs(price(c) - ref) : 1e9, Number(String(c.plate).replace(/\D/g, '')) || 0];
  const byRank = (x, y) => { const p = rank(x); const r = rank(y); for (let i = 0; i < p.length; i += 1) if (p[i] !== r[i]) return p[i] - r[i]; return 0; };
  // Помесячная техника занята и после оплаченного месяца: клиент обычно продлевает (monthPay.js)
  const months = monthHooks.holds();
  const kept = (c) => { const h = months.get(plateKey(c.plate)); return Boolean(h && b.from && b.to && b.from <= h.to && b.to >= h.from); };
  // Другую модель, которую сейчас не продаём, на замену не называем
  const stopped = new Set(saleStops().map((x) => modelKey(x.model)));
  const offered = (c) => modelKey(c.model) === modelKey(model) || !stopped.has(modelKey(c.model));
  const pool = cars.filter((c) => fits(c) && !kept(c) && offered(c)).sort(byRank);
  const view = (c) => ({ plate: c.plate, model: c.model || '', vehicleId: c.vehicleId || null });
  // Та же модель — любые номера; другие модели — по одной машине: «три одинаковых скутера» — это не выбор
  const seen = new Set();
  const alts = b.from && b.to ? pool.filter((c) => freeOnDates(c, b.from, b.to)).filter((c) => {
    const k = modelKey(c.model);
    if (k === modelKey(model)) return true;
    return seen.has(k) ? false : Boolean(seen.add(k));
  }).slice(0, MAX_ALTS).map(view) : [];
  let combo = null;
  if (me && a.to && b.from && b.to && a.to >= b.from && a.to < b.to) {
    const back = addDay(a.to, 1);
    // Кусок до конца аренды — сначала машина, свободная не на весь срок: свободные целиком останутся для других
    const part = pool.filter((c) => freeOnDates(c, b.from, a.to));
    const sub = part.find((c) => !alts.some((x) => plateKey(x.plate) === plateKey(c.plate))) || part[0];
    if (sub && freeExcept(me, back, b.to, b)) {
      combo = { segs: [{ ...view(sub), from: b.from, to: a.to }, { ...view(me), from: back, to: b.to }] };
    }
  }
  return { alts, combo };
}

/* ------------------------------------------------------------ Две брони поменялись машинами */

const nearDay = (x, y) => Boolean(x && y) && Math.abs(dayNum(x) - dayNum(y)) <= 1;
const sameDays = (x, y) => nearDay(x.from, y.from) && nearDay(x.to, y.to);

/**
 * Обмен (решение владельца 24.12, случай 181 ↔ 5951): на машине пересеклись брони двух клиентов, новая — keep,
 * старая — move. В Автопрокате даты старой брони здесь уже не стоят, а стоят на другой такой же машине,
 * свободной в портале (не считая прежней брони нового клиента — её закрываем вместе). Машина нашлась одна — сам
 */
function swapOf(car, x, cars, wsOn) {
  if (!wsOn || !car.wsBook || sameClientOf(x.a.client, x.b.client) !== false) return null;
  const [keep, move] = msOf(x.a.at) >= msOf(x.b.at) ? [x.a, x.b] : [x.b, x.a];
  if (!move.from || !move.to || msOf(keep.at) <= msOf(move.at) || car.wsBook.some((w) => sameDays(w, move))) return null;
  const phone = personOf(keep.client)?.phone;
  const hits = [];
  for (const c of cars || []) {
    if (plateKey(c.plate) === plateKey(car.plate) || modelKey(c.model) !== modelKey(car.model) || c.needsRepair) continue;
    if (!(c.wsBook || []).some((w) => sameDays(w, move))) continue;
    // Прежняя бронь нового клиента на той машине — на его же дни
    const own = (c.plan || []).find((p) => p.kind === 'reserve' && p.src !== 'ws' && phone && personOf(p.client)?.phone === phone && sameDays(p, keep));
    if (freeExcept(c, move.from, move.to, own ? itemOf(own) : null)) hits.push({ c, own: own ? itemOf(own) : null });
  }
  if (hits.length !== 1) return null;
  const { c, own } = hits[0];
  const money = own ? moneyOpOf(own) : null;
  const key = plateKey(car.plate);
  return { key: `bswap:${key}:${x.key}`, rule: 'booking_swap', kind: 'status', target: `car:${key}`, confidence: BOOKING_RULES.booking_swap, ...(money ? { ask: true } : {}),
    data: { mode: 'book_overlap', case: 'swap', type: 'book', plate: car.plate, model: car.model || '', vehicleId: car.vehicleId || null, pair: x.key,
      a: keep, b: move, msgId: keep.src === 'group' ? keep.ref : null, days: [minDay(keep.from, move.from), maxDay(keep.to, move.to)],
      swap: { plate: c.plate, model: c.model || '', vehicleId: c.vehicleId || null, own }, best: 'swap', ...(money ? {} : { auto: 'swap' }) } };
}

/**
 * Одна бронь двумя записями: те же даты, клиент тот же по нику Telegram (телефона у одной из записей нет — портал сам
 * не узнал). Вторая по времени запись становится повтором первой, как при одинаковом телефоне (vehicleStatus.js)
 */
function twinOf(car, x) {
  if (x.a.from !== x.b.from || x.a.to !== x.b.to || sameClientOf(x.a.client, x.b.client) !== true) return null;
  const [first, second] = msOf(x.a.at) <= msOf(x.b.at) ? [x.a, x.b] : [x.b, x.a];
  const key = plateKey(car.plate);
  return { key: `btwin:${key}:${x.key}`, rule: 'booking_twin', kind: 'status', target: `car:${key}`, confidence: BOOKING_RULES.booking_twin,
    data: { mode: 'book_overlap', case: 'twin', type: 'book', plate: car.plate, model: car.model || '', vehicleId: car.vehicleId || null, pair: x.key,
      a: first, b: second, nick: nickOf(first.client) || null, msgId: x.a.src === 'group' ? x.a.ref : x.b.src === 'group' ? x.b.ref : null, days: [first.from, first.to], best: 'twin', auto: 'twin' } };
}

/** Бронь ещё не дали другую машину: брони двух клиентов на одни дни. «Аренда впереди» и «две брони» отвечают одинаково */
const MOVES = new Set(['ahead', 'clash']);
export const movesBooking = (d) => d?.mode === 'book_overlap' && MOVES.has(d.case);

/** Кому дать другую машину: свободные на дни новой брони (b) и прежней (a) — на сейчас */
export function clashAlts(d, cars) {
  const alts = aheadAlts(d, cars).alts.slice(0, 2);
  const altsA = aheadAlts({ ...d, a: d.b, b: d.a }, cars).alts.slice(0, 1);
  return { alts, altsA, best: alts[0] ? `to:${plateKey(alts[0].plate)}` : altsA[0] ? `a:${plateKey(altsA[0].plate)}` : 'other' };
}

/**
 * Новая бронь попала на чужую (решение 29.12): клиенты точно разные (телефоны не совпали), дни пересекаются.
 * Это не «дубль или два клиента?», а «кому дать другую машину?». a — кто записан раньше, b — новая бронь.
 * Дни почти те же — может быть и правка той же брони: тогда прежний вопрос. По старому вопросу второй раз не спрашиваем
 */
function clashOf(car, x, cars, now = Date.now()) {
  if (x.type !== 'book' || !personOf(x.a.client)?.phone || !personOf(x.b.client)?.phone || sameClientOf(x.a.client, x.b.client) !== false) return null;
  const key = plateKey(car.plate);
  if (sameDays(x.a, x.b) || q.hyp.get(`bover:${key}:${x.key}`)) return null;
  const [a, b] = msOf(x.a.at) <= msOf(x.b.at) ? [x.a, x.b] : [x.b, x.a];
  const data = { mode: 'book_overlap', case: 'clash', plate: car.plate, model: car.model || '', vehicleId: car.vehicleId || null, type: 'book', pair: x.key, a, b,
    msgId: b.src === 'group' ? b.ref : a.src === 'group' ? a.ref : null, days: [minDay(a.from, b.from), maxDay(a.to, b.to)] };
  const base = { key: `bclash:${key}:${[refOf(a), refOf(b)].sort().join('|')}`, kind: 'status', target: `car:${key}` };
  const alts = clashAlts(data, cars);
  // Такая же свободна — переезжает новая бронь; её выдают сегодня — прежняя, если до неё ещё есть время
  const twinB = sameFree(data, b, cars, now);
  const twinA = twinB ? null : sameFree(data, a, cars, now);
  if (twinB || twinA) {
    const auto = twinB ? `to:${plateKey(twinB.plate)}` : `a:${plateKey(twinA.plate)}`;
    return { ...base, rule: 'booking_same_car', confidence: BOOKING_RULES.booking_same_car, data: { ...data, ...alts, best: auto, auto, tell: true } };
  }
  return { ...base, rule: 'booking_clash', confidence: BOOKING_RULES.booking_clash, ask: true, data: { ...data, ...alts } };
}

/** Перед переносом: обе записи ещё на этой машине и всё ещё мешают друг другу (снимок свежий) */
export function stillClash(d, cars) {
  const car = (cars || []).find((c) => plateKey(c.plate) === plateKey(d.plate));
  return car && overlapPairs(car).some((x) => x.key === d.pair) ? car : null;
}

/** Что написать в рабочую группу о переносе, который сделали сами; back — перенос отменили. mark — метка портала */
export function movedText(d, { mark = null, back = false } = {}) {
  const o = bookingOptionOf(d, bookingOptions(d), d.auto);
  const b = o?.side === 'a' ? d.a : d.b;
  if (!o?.plate || !b) return '';
  const here = vehicleTitle(d.model, d.plate);
  const there = vehicleTitle(o.model, o.plate);
  return compose([
    ['Booking changed', back ? `${there} → ${here}` : `${here} → ${there}`], datesBlock(b.from, b.to), contactBlock(b.client?.name, b.client?.phone),
    back ? ['The booking is back on its first vehicle.']
      : [`#${d.plate} has another client on these days. #${o.plate} is the same model, free for the whole booking.`]
  ], mark);
}

/**
 * Бронь из этого сообщения группы легла на бронь другого клиента — вопрос по самой срочной из таких машин,
 * сразу после чтения отчёта (groupReader.js). cars — свежий снимок
 */
export function clashOfMessage(id, cars, now = Date.now()) {
  const out = [];
  for (const car of cars || []) {
    for (const x of overlapPairs(car)) {
      if (![x.a, x.b].some((p) => p.src === 'group' && String(p.ref) === String(id))) continue;
      const p = twinOf(car, x) ? null : clashOf(car, x, cars, now);
      if (p && p.data.b.src === 'group' && String(p.data.b.ref) === String(id)) out.push(p);
    }
  }
  const start = (p) => [p.data.a.from, p.data.b.from].sort().pop();
  return out.sort((x, y) => start(x).localeCompare(start(y)));
}

function overlapProposal(car, x, now, cars, wsOn) {
  if (x.type === 'rent') return rentOverlap(car, x, now, cars);
  const key = plateKey(car.plate);
  const twin = twinOf(car, x);
  if (twin) return twin;
  const swap = swapOf(car, x, cars, wsOn);
  if (swap) return swap;
  const clash = clashOf(car, x, cars, now);
  if (clash) return clash;
  // Две брони: новая — скорее исправление старой
  const best = msOf(x.b.at) >= msOf(x.a.at) ? 'keepB' : 'keepA';
  const groupRef = x.b.src === 'group' ? x.b.ref : x.a.src === 'group' ? x.a.ref : null;
  return {
    key: `bover:${key}:${x.key}`, rule: 'booking_overlap', kind: 'status', target: `car:${key}`, confidence: 60, ask: true,
    data: { mode: 'book_overlap', plate: car.plate, model: car.model || '', vehicleId: car.vehicleId || null, type: x.type, pair: x.key,
      a: x.a, b: x.b, msgId: groupRef, days: [minDay(x.a.from, x.b.from), maxDay(x.a.to, x.b.to)], best }
  };
}

/* ------------------------------------------------------------ Обход */

/** Предложения по броням машины: уверен — в out (сделает сам), нет — в hyps (вопрос). cars — все машины снимка */
export function bookingRuleProposals(car, now, out, hyps, cars = [], repeats = [], wsOn = true) {
  for (const c of car.bookingChecks || []) {
    // Клиент вернётся на эту же машину (part): даты этой части правит только человек или новый текст отчёта
    if (c.checked || c.part || workingMinutes(Date.parse(c.since), now) < WAIT_MIN) continue;
    const p = datesProposal(car, c);
    if (p.ask) { delete p.ask; hyps.push(p); } else out.push(p);
  }
  for (const x of overlapPairs(car)) {
    const last = Math.max(msOf(x.a.at), msOf(x.b.at));
    const early = last && workingMinutes(last, now) < WAIT_MIN;
    if (early && now - last < CLASH_WAIT_MS) continue;
    const p = overlapProposal(car, x, now, cars, wsOn);
    if (!p || (early && p.rule !== 'booking_same_car' && !(p.data?.case === 'clash' && p.data.b.src === 'group'))) continue;
    // Снятие брони «перенесена»: повторы её предоплаты — в данные, чтобы «↩ Отменить» вернул им деньги
    if (p.data?.case === 'moved' && p.data.b?.src === 'group') {
      const ids = (repeats || []).filter((r) => String(r.of) === String(p.data.b.ref)).map((r) => r.id);
      if (ids.length) p.data.repeatIds = ids;
    }
    if (p.ask) { delete p.ask; hyps.push(p); } else out.push(p);
  }
  const seen = new Set([...out, ...hyps].map((p) => p.key));
  for (const p of repeatMoves(car, now, cars, repeats)) {
    if (seen.has(p.key)) continue;
    if (p.ask) { delete p.ask; hyps.push(p); } else out.push(p);
  }
}

/* ------------------------------------------------------------ Клиента перенесли на другую машину */

/** Ключ «бронь снята — клиент на другой машине»: один на бронь, откуда бы ни узнали (пересечение или повтор отчёта) */
const movedKey = (key, b) => `bmoved:${key}:${refOf(b)}`;

/**
 * Повтор отчёта о брони с той же оплатой по другой машине (finance.js, решение 22.12): клиента перенесли,
 * а бронь по первому отчёту осталась. Снять её здесь с причиной «перенесена на #…». repeats — prepayRepeatPairs()
 */
function repeatMoves(car, now, cars, repeats) {
  const key = plateKey(car.plate);
  const out = [];
  if (!repeats?.length) return out;
  for (const p of car.plan || []) {
    if (p.kind !== 'reserve' || p.src !== 'group') continue;
    const r = repeats.find((x) => x.of === p.ref && plateKey(x.plate) && plateKey(x.plate) !== key);
    if (!r) continue;
    const other = (cars || []).find((c) => plateKey(c.plate) === plateKey(r.plate));
    // Новая бронь должна быть жива на той машине (не отменена)
    if (!other || !(other.plan || []).some((x) => x.src === 'group' && String(x.ref) === String(r.id) && ['reserve', 'rent'].includes(x.kind))) continue;
    const b = itemOf(p);
    // Новый отчёт позже и с той же даты начала (±1 день) — перенос, сам. Два отчёта подряд (может, две машины),
    // другая дата начала или бронь из «＋ Операция» — спросить
    const sameStart = Boolean(r.from && r.ofFrom && Math.abs(Date.parse(r.from) - Date.parse(r.ofFrom)) <= 86400000);
    const sure = r.later && sameStart && !moneyOpOf(b);
    const elsewhere = { plate: other.plate, model: other.model || r.model || '', vehicleId: other.vehicleId || null, kind: 'reserve', from: r.from, to: r.to, msgId: r.id };
    out.push({ key: movedKey(key, b), rule: 'booking_moved', kind: 'status', target: `car:${key}`, confidence: sure ? BOOKING_RULES.booking_moved : 70,
      ...(sure ? {} : { ask: true }),
      data: { mode: 'book_overlap', v: 2, plate: car.plate, model: car.model || '', vehicleId: car.vehicleId || null, type: 'rent', pair: null, a: null, b,
        rentMsg: null, bookMsg: b.ref, msgId: b.ref, days: [b.from, b.to || b.from], late: b.from < dayOf(now), bookDoc: bookingDraft(car.plate, b),
        case: 'moved', why: 'repeat', elsewhere, repeatIds: [r.id], best: 'moved', ...(sure ? { auto: 'moved' } : {}) } });
  }
  return out;
}

/* ------------------------------------------------------------ Варианты ответа */

const srcOf = (x) => (x.src === 'group' ? 'group' : 'portal');

/**
 * Варианты: [{ key, status, from, to, srcs, act }]. status — как показать (reserve — «Бронь с–по»,
 * two — «две разные брони», b_done / b_keep / b_other — ответы о пересечении); act — что сделает «Да»
 */
export function bookingOptions(d) {
  if (d.mode === 'book_overlap') {
    const { a, b } = d;
    if (d.type === 'rent') {
      const done = a ? { key: 'done', status: 'b_done', from: b.from, to: b.to, rent: { from: a.from, to: a.to }, srcs: [srcOf(a)], act: 'book_done' } : null;
      const other = { key: 'other', status: 'b_other', from: b.from, to: b.to, srcs: [srcOf(b)], act: 'book_other' };
      // Отменить бронь: из «＋ Операция» (может быть предоплата) — только в «Операциях» (op — её номер)
      const cancel = (key, status, extra = {}) => ({ key, status, from: b.from, to: b.to, rent: a ? { from: a.from, to: a.to } : null, srcs: a ? [srcOf(a)] : [srcOf(b)],
        act: moneyOpOf(b) ? 'form' : `book_${key}`, op: moneyOpOf(b), ...extra });
      if (d.case === 'ahead') return aheadOptions(d);
      if (d.case === 'moved' && d.elsewhere) {
        // Нашли по повтору отчёта (аренды поверх нет): снять здесь или это вторая машина того же клиента
        if (!a) return [cancel('moved', 'b_moved', { elsewhere: d.elsewhere }), { key: 'two', status: 'b_both', from: b.from, to: b.to, elsewhere: d.elsewhere, srcs: [], act: 'book_other' }];
        return [cancel('moved', 'b_moved', { elsewhere: d.elsewhere }), other, done];
      }
      if (d.case === 'noshow') return [cancel('noshow', 'b_noshow'), other, done];
      // Клиента не понять, а день выдачи брони прошёл — «не пришёл» тоже вариант
      return d.late ? [done, other, cancel('noshow', 'b_noshow')] : [done, other];
    }
    if (d.case === 'clash') return clashOptions(d);
    if (d.case === 'twin') {
      return [
        { key: 'twin', status: 'b_twin', from: a.from, to: a.to, srcs: [srcOf(a), srcOf(b)], act: 'book_twin' },
        { key: 'other', status: 'b_other', from: b.from, to: b.to, srcs: [], act: 'book_other' }
      ];
    }
    if (d.case === 'swap' && d.swap) {
      return [
        { key: 'swap', status: 'b_swap', from: b.from, to: b.to, keep: { from: a.from, to: a.to }, plate: d.swap.plate, model: d.swap.model, srcs: ['ws', srcOf(a)], act: 'book_swap' },
        { key: 'other', status: 'b_other', from: b.from, to: b.to, srcs: [], act: 'book_other' }
      ];
    }
    return [
      { key: 'keepA', status: 'b_keep', from: a.from, to: a.to, dup: { from: b.from, to: b.to }, srcs: [srcOf(a)], act: 'book_dup' },
      { key: 'keepB', status: 'b_keep', from: b.from, to: b.to, dup: { from: a.from, to: a.to }, srcs: [srcOf(b)], act: 'book_dup' },
      { key: 'other', status: 'b_other', from: minDay(a.from, b.from), to: maxDay(a.to, b.to), srcs: [], act: 'book_other' }
    ];
  }
  const g = d.group;
  const portalSrcs = ['portal', ...(d.eqP ? ['group'] : [])];
  // Бронь в Автопрокате дальше его окна (конец неизвестен): конец — из сообщения группы, иначе не раньше брони портала
  const wsTo = d.wsTo || (d.eqW && g ? g.to : maxDay(d.portalTo, d.wsSeen));
  const sum = Boolean(d.opId);
  const opts = [
    { key: 'portal', status: 'reserve', from: d.portalFrom, to: d.portalTo, srcs: portalSrcs, act: 'book_portal' },
    { key: 'ws', status: 'reserve', from: d.wsFrom, to: wsTo, srcs: ['ws', ...(d.eqW ? ['group'] : [])], act: 'book_move', sum }
  ];
  if (g && !d.eqP && !d.eqW) opts.push({ key: 'group', status: 'reserve', from: g.from, to: g.to, srcs: ['group'], act: 'book_move', sum });
  if (d.touch) opts.push({ key: 'two', status: 'two', from: d.wsFrom, to: d.wsTo || d.wsSeen, srcs: ['portal', 'ws'], act: 'form' });
  // Брони нет совсем: клиент отменил — бронь портала снимается, бронь Автопроката не учитывается.
  // Бронь из «＋ Операция» (может быть предоплата) — отменяется только в «Операциях» (op — её номер)
  opts.push({ key: 'none', status: 'b_none', from: d.portalFrom, to: d.portalTo, srcs: [], act: d.opId ? 'form' : 'book_cancel', op: d.opId || null });
  return opts;
}

/**
 * «Куда переносим?» (решение 22.12): свободные машины на весь срок, комбо (другая машина до конца аренды,
 * дальше эта), «другая — напишите номер», «клиент отменил». Бронь из «＋ Операция» отменяют в «Операциях»
 */
function aheadOptions(d) {
  const b = d.b || {};
  // Клиента пересадили сюда с другой машины (решение 28.12): вернётся на неё до брони — переносить нечего
  const back = d.a?.swapFrom ? [{ key: 'back', status: 'b_back', from: b.from, to: b.to, plate: d.a.swapFrom, srcs: [], act: 'book_other' }] : [];
  const opts = (d.alts || []).map((x) => ({ key: `to:${plateKey(x.plate)}`, status: 'b_to', from: b.from, to: b.to, plate: x.plate, model: x.model,
    vehicleId: x.vehicleId, srcs: [], act: 'book_plate' }));
  if (d.combo?.segs?.length === 2) opts.push({ key: 'combo', status: 'b_combo', from: b.from, to: b.to, segs: d.combo.segs, srcs: [], act: 'book_combo' });
  opts.push({ key: 'other', status: 'b_pick', from: b.from, to: b.to, srcs: [], act: 'book_other' });
  opts.push({ key: 'cancel', status: 'b_cancel', from: b.from, to: b.to, srcs: [], act: moneyOpOf(b) ? 'form' : 'book_dropped', op: moneyOpOf(b) });
  return [...back, ...opts];
}

/** «Кому дать другую машину?» — новой брони (b) или прежней (a, side: 'a'); кто-то отменил; другая машина — номером */
function clashOptions(d) {
  const { a, b } = d;
  const to = (x, c, side) => ({ key: `${side ? 'a' : 'to'}:${plateKey(c.plate)}`, status: 'b_to', from: x.from, to: x.to, plate: c.plate, model: c.model,
    vehicleId: c.vehicleId, srcs: [], act: 'book_plate', ...(side ? { side } : {}) });
  const drop = (x, key, side) => ({ key, status: 'b_cancel', from: x.from, to: x.to, srcs: [], act: moneyOpOf(x) ? 'form' : 'book_dropped', op: moneyOpOf(x), ...(side ? { side } : {}) });
  return [...(d.alts || []).map((c) => to(b, c)), ...(d.altsA || []).map((c) => to(a, c, 'a')), drop(a, 'dropA', 'a'), drop(b, 'cancel'),
    { key: 'other', status: 'b_pick', from: b.from, to: b.to, clash: true, srcs: [], act: 'book_other' }];
}

/**
 * Вариант по ответу: из списка; «to:<госномер>» другой машины (ответ «#7051» на «напишите номер») —
 * тоже, если она есть в снимке (свободна ли — проверит перенос)
 */
export function bookingOptionOf(d, options, answer) {
  const found = options.find((x) => x.key === answer);
  const m = /^(to|a):(\S+)$/.exec(String(answer || ''));
  if (found || !movesBooking(d) || !m || (m[1] === 'a' && d.case !== 'clash')) return found || null;
  const k = plateKey(m[2]);
  const side = m[1] === 'a' ? 'a' : null;
  const b = side ? d.a : d.b;
  const car = k ? (portalSnapshotNow()?.cars || []).find((c) => plateKey(c.plate) === k) : null;
  if (!car || plateKey(car.plate) === plateKey(d.plate)) return null;
  const known = options.find((x) => x.key === `${m[1]}:${k}`);
  if (known) return known;
  return { key: `${m[1]}:${k}`, ...(side ? { side } : {}), status: 'b_to', from: b?.from, to: b?.to, plate: car.plate, model: car.model || '', vehicleId: car.vehicleId || null, srcs: [], act: 'book_plate' };
}

const dmy = (x) => (isIso(x) ? `${x.slice(8, 10)}.${x.slice(5, 7)}` : '?');

/** Английская подпись варианта — для ИИ (analystReason) */
export function bookingLabel(o) {
  const span = `${o.from || '?'} – ${o.to || '?'}`;
  if (o.status === 'reserve') return `booking ${span}${o.act === 'book_portal' ? ' (as in the portal now)' : ' (move the portal booking to these dates)'}`;
  if (o.status === 'two') return `two different bookings: keep the portal one and add a second booking ${span} for another client`;
  if (o.status === 'b_done') return `booking ${span} is fulfilled: the same client took the vehicle earlier (current rental ${o.rent?.from || '?'} – ${o.rent?.to || '?'})`;
  if (o.status === 'b_keep') return `booking ${span} is right, the other booking ${o.dup?.from || '?'} – ${o.dup?.to || '?'} is a duplicate`;
  if (o.status === 'b_other') return 'different clients: the booking needs another vehicle (the manager moves it, nothing changes now)';
  if (o.status === 'b_noshow') return `the booking client did not come — another client took the vehicle (rental ${o.rent?.from || '?'} – ${o.rent?.to || '?'}): cancel the booking ${span}`;
  if (o.status === 'b_moved') return `the booking was moved to ${o.elsewhere?.plate || 'another vehicle'} (${o.elsewhere?.from || '?'} – ${o.elsewhere?.to || '?'}, same client phone): cancel the booking ${span} on this vehicle`;
  if (o.status === 'b_twin') return `one booking ${span} written twice: the same client, nothing changes in money`;
  if (o.status === 'b_swap') return `the bookings swapped vehicles: ${dmy(o.keep?.from)}–${dmy(o.keep?.to)} stays here, ${dmy(o.from)}–${dmy(o.to)} goes to ${[o.model, `#${o.plate}`].filter(Boolean).join(' ')}`;
  if (o.status === 'b_both') return `two vehicles: the same client keeps both bookings (${o.elsewhere?.plate || '?'} too), nothing changes`;
  if (o.status === 'b_none') return 'there is no booking at all: the client cancelled (remove it in the portal, ignore the Avtoprokat one). Pick it only if a fact says so';
  if (o.status === 'b_to') return `${[o.model, `#${o.plate}`].filter(Boolean).join(' ')} for the whole booking ${dmy(o.from)}–${dmy(o.to)}`;
  if (o.status === 'b_combo') {
    const [x, y] = o.segs || [];
    return `combo: ${[x?.model, `#${x?.plate}`].filter(Boolean).join(' ')} ${dmy(x?.from)}–${dmy(x?.to)}, then #${y?.plate} ${dmy(y?.from)}–${dmy(y?.to)}`;
  }
  if (o.status === 'b_back') return `this client goes back to #${o.plate} before ${dmy(o.from)}`;
  if (o.status === 'b_pick' && o.clash) return `another vehicle for the booking ${dmy(o.from)}–${dmy(o.to)} — write its plate number`;
  if (o.status === 'b_pick') return 'another vehicle — write its plate number';
  if (o.status === 'b_cancel') return `the client cancelled the booking ${dmy(o.from)}–${dmy(o.to)}`;
  return span;
}

/* ------------------------------------------------------------ Сделать и отменить */

/** Исправление брони из отчёта группы: у аренды с пересадками — только на эту машину */
const fixRef = (b, plate) => `${b.ref}${b.multi ? `:${plateKey(plate)}` : ''}`;

/** Перенести бронь портала (и её повторы) на даты: что было — для «Отменить» */
function moveBooking(d, from, to, by) {
  if (!isIso(from) || !isIso(to) || to < from || to < dayOf(Date.now())) return null;
  const refs = [{ src: d.src, ref: d.ref }, ...(d.dups || [])];
  const before = [];
  for (const r of refs) {
    if (r.src === 'portal') {
      const e = getEvent(r.ref);
      if (!e || e.undone_at || e.kind !== 'reserve') continue;
      before.push({ src: 'portal', ref: r.ref, from: e.date_from, to: e.date_to });
      editEvent(r.ref, { from, to });
    } else {
      const ref = fixRef({ ref: r.ref, multi: d.multi }, d.plate);
      const fix = getStatusFix(`group:${ref}`);
      before.push({ src: 'group', ref, fix: fix ? { from: fix.date_from, to: fix.date_to, clientName: fix.client_name, clientPhone: fix.client_phone } : null });
      setStatusFix(`group:${ref}`, { from, to, clientName: fix?.client_name, clientPhone: fix?.client_phone }, by);
    }
  }
  return before.length ? { moved: { from, to }, before } : null;
}

/**
 * Сделать вариант: car — из снимка портала, d — данные вопроса. Возвращает, что нужно для отмены
 * (null — сделать нечего). act 'form' — окно портала (его делает человек)
 */
export function applyBookingOption(o, { car, d: d0, by }) {
  // Две брони: вариант — про прежнюю бронь, а не про новую
  const d = o.side === 'a' ? { ...d0, a: d0.b, b: d0.a } : d0;
  if (o.act === 'book_portal') {
    addBookingCheck(car, d.sig, by);
    return { checkSig: d.sig };
  }
  if (o.act === 'book_move') return moveBooking(d, o.from, o.to, by);
  if (o.act === 'book_done') {
    const mark = refOf(d.b);
    setBookingMark(mark, 'done', by);
    return { mark };
  }
  if (o.act === 'book_twin') {
    const mark = refOf(d.b);
    setBookingMark(mark, 'twin', by, refOf(d.a));
    return { mark };
  }
  if (o.act === 'book_dup') {
    const dup = o.key === 'keepA' ? d.b : d.a;
    const mark = refOf(dup);
    setBookingMark(mark, 'dup', by);
    return { mark };
  }
  // «Клиенту нужны обе машины» на повтор предоплаты — две брони, предоплата второй снова в доходе
  if (o.act === 'book_other' && o.key === 'two' && d.why === 'repeat' && d.elsewhere?.msgId) {
    markPrepaySeparate(d.elsewhere.msgId);
    return { none: true, separate: d.elsewhere.msgId };
  }
  if (o.act === 'book_other') return { none: true };
  if (o.act === 'book_plate') return moveToPlate(car, d, o, by);
  if (o.act === 'book_swap') return swapBookings(car, d, by);
  if (o.act === 'book_combo') return moveToCombo(car, d, o, by);
  if (o.act === 'book_dropped') return cancelOverlapBooking(car, d, `Клиент отменил бронь (${by?.name || 'ответ Аналитику'})`, by);
  if (o.act === 'book_cancel') return cancelBooking(car, d, by);
  if (o.act === 'book_noshow') return cancelOverlapBooking(car, d, 'Клиент брони не пришёл — машину взял другой клиент (ответ Аналитику)', by);
  if (o.act === 'book_moved') {
    const why = d.why === 'repeat' ? 'тот же клиент и та же предоплата' : 'тот же телефон клиента';
    return cancelOverlapBooking(car, d, `Бронь перенесена на #${o.elsewhere?.plate || '?'} (${why}, Аналитик)`, by);
  }
  return null;
}

/**
 * Бронь, пересекающаяся с арендой другого клиента, отменена с причиной (как «✖ Отменить бронь»):
 * остаётся в истории машины серой, машину не занимает. В группу не пишет — факты там уже есть
 */
function cancelOverlapBooking(car, d, comment, by) {
  const b = d.b || {};
  const list = [b, ...(b.dups || [])];
  const id = cancelRefs(car, d, list, comment, by);
  return id ? { cancelId: id, ...closeOps(list, comment, by) } : null;
}

/** Операции снятой брони без денег (перенос из Автопроката) — тоже «отменена». { closedOps } — для «Отменить» */
function closeOps(list, comment, by) {
  const ids = [...new Set(list.map((x) => (x?.src === 'portal' ? getEvent(x.ref)?.op_id : null)).filter(Boolean))]
    .filter((id) => !moneyOpOf({ opId: id }) && oq().op.get(id)?.state === null);
  for (const id of ids) oq().setState.run('cancelled', new Date().toISOString(), by?.name || 'Аналитик', comment.slice(0, 200), JSON.stringify({ quiet: true }), id);
  return ids.length ? { closedOps: ids } : {};
}

/** Записи брони (сама бронь, её повторы) на этой машине — в booking_cancels одной строкой. id строки или null */
function cancelRefs(car, d, list, comment, by) {
  const b = d.b || {};
  const key = plateKey(car?.plate || d.plate);
  const refKey = (x) => (x.src === 'portal' ? `portal:${x.ref}` : `group:${x.ref}:${key}`);
  const keys = [...new Set(list.filter((x) => x?.ref).map(refKey))];
  if (!keys.length || q.cancelByKey.get(keys[0])) return null;
  q.cancel.run(keys[0], JSON.stringify(keys.slice(1)), key, car?.plate || d.plate, b.from || null, b.to || null, comment,
    b.client?.name || null, b.client?.phone || null, by?.email || null, by?.name || null, new Date().toISOString(),
    // Перенесли — предоплата ушла вместе с бронью; отказался или не пришёл — осталась у нас
    /перенесена/i.test(comment) ? 'moved' : 'kept');
  const row = q.cancelByKey.get(keys[0]);
  invalidateStatuses();
  return row?.id || null;
}

/* ---- Перенос брони на другую машину (ответ на «куда переносим?», решение 22.12). Сумму брони не меняет */

// Таблицу op_drafts создаёт operations.js — запросы готовим при первом обращении
let OQ = null;
const oq = () => OQ || (OQ = {
  op: db.raw.prepare('SELECT id, form, history, state FROM op_drafts WHERE id = ?'),
  setState: db.raw.prepare('UPDATE op_drafts SET state = ?, state_at = ?, state_by = ?, state_reason = ?, state_info = ? WHERE id = ?'),
  setForm: db.raw.prepare('UPDATE op_drafts SET form = ?, history = ? WHERE id = ?')
});
const parseJson = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const withTag = (note, tag) => [note, tag].filter(Boolean).join(' · ').slice(0, 300);

/** Машина из снимка портала, свободная на from..to; занята — HttpError 409 busy (вопрос переспросит) */
function freeTarget(plate, from, to) {
  const car = (portalSnapshotNow()?.cars || []).find((c) => plateKey(c.plate) === plateKey(plate));
  if (!car) throw new HttpError(409, 'gone');
  if (!freeOnDates(car, from, to)) throw new HttpError(409, 'busy');
  return car;
}

/** Бронь «＋ Операция»: машина и комбо в её форме, строка в истории. Что было — для «Отменить» */
function opMove(opId, { vehicleId, combo }, what, by) {
  const r = oq().op.get(Number(opId) || 0);
  if (!r) return null;
  const form = parseJson(r.form, {}) || {};
  const before = r.form;
  form.vehicleId = vehicleId;
  if (combo) form.combo = combo; else delete form.combo;
  const history = parseJson(r.history, []) || [];
  history.push({ at: new Date().toISOString(), by: by?.name || 'Аналитик', what: what.slice(0, 300) });
  oq().setForm.run(JSON.stringify(form), JSON.stringify(history.slice(-50)), r.id);
  return { id: r.id, form: before };
}

/** Бронь портала (событие), которую можно менять: не отменена и это бронь */
function liveReserve(b) {
  const e = b?.src === 'portal' ? getEvent(b.ref) : null;
  return e && !e.undone_at && e.kind === 'reserve' ? e : null;
}

/** «Forza 300 #7046 на весь срок»: бронь портала — на ту машину; из отчёта группы — новая бронь там, эта отменена */
function moveToPlate(car, d, o, by, target = null) {
  const b = d.b || {};
  // target — машину уже проверили (обмен броней: там только что закрыли прежнюю бронь)
  const t = target || freeTarget(o.plate, b.from, b.to);
  const from = car?.plate || d.plate;
  const tag = `↪ с #${from} (${by?.name || 'Аналитик'})`;
  const undo = { to: t.plate, moved: [], added: [], op: null, cancelId: null };
  // Бронь портала — сама бронь или её повтор под отчётом группы: её и переносим (с договором «＋ Операция»)
  const main = liveReserve(b) || (b.dups || []).map(liveReserve).find(Boolean) || null;
  if (main) {
    undo.moved.push({ id: main.id, plate: main.plate, from: main.date_from, to: main.date_to, note: main.note });
    editEvent(main.id, { plate: t.plate, note: withTag(main.note, tag) });
    if (main.op_id) undo.op = opMove(main.op_id, { vehicleId: t.vehicleId, combo: null }, `техника #${main.plate} → #${t.plate} (${by?.name || 'Аналитик'})`, by);
  } else {
    const e = addStatusEvent({ plate: t.plate }, { kind: 'reserve', from: b.from, to: b.to, clientName: b.client?.name, clientPhone: b.client?.phone, note: tag }, by);
    undo.added.push(e.id);
  }
  // Что осталось на этой машине (отчёт группы, повторы брони) — отменить с причиной
  const rest = [b, ...(b.dups || [])].filter((x) => !(main && x.src === 'portal' && String(x.ref) === String(main.id)));
  undo.cancelId = cancelRefs(car, d, rest, `Бронь перенесена на #${t.plate} (${by?.name || 'Аналитик'})`, by);
  return { moveTo: undo };
}

/**
 * Перестановка нескольких броней за один раз: list — [{ plate, from, phone, to }] (бронь этого клиента с этого дня — на
 * машину to). Брони по кругу (A → B → C → A) по одной не перенести: каждая следующая машина ещё занята. Поэтому сначала
 * проверяем все: бронь на месте, новая машина свободна, не считая броней из этого же списка. Хоть одна не подходит — не меняется ничего.
 * Возвращает [{ plate, to, moveTo }], бросает HttpError 409 (gone | busy) с номером машины
 */
export function rearrangeBookings(list, by) {
  const cars = portalSnapshotNow()?.cars || [];
  const carOf = (plate) => cars.find((c) => plateKey(c.plate) === plateKey(plate));
  const tail = (p) => String(p || '').replace(/\D/g, '').slice(-8);
  const fail = (code, plate) => { throw Object.assign(new HttpError(409, code), { plate }); };
  const steps = list.map((x) => {
    const car = carOf(x.plate), target = carOf(x.to);
    if (!car || !target) fail('gone', car ? x.to : x.plate);
    const b = (car.plan || []).find((p) => p.kind === 'reserve' && p.src !== 'ws' && p.from === x.from && tail(p.client?.phone || p.contact?.phone) === tail(x.phone));
    if (!b || !b.to) fail('gone', x.plate);
    return { car, target, b };
  });
  const moving = new Set(steps.flatMap(({ b }) => [refOf(b), ...(b.dups || []).map(refOf)]));
  for (const { target, b } of steps) {
    const busy = target.needsRepair || (target.plan || []).some((p) => p.src !== 'ws' && ['rent', 'reserve', 'service'].includes(p.kind) && !moving.has(refOf(p)) && p.from <= b.to && (!p.to || p.to >= b.from));
    if (busy) fail('busy', target.plate);
  }
  return steps.map(({ car, target, b }) => ({ plate: car.plate, to: target.plate, ...moveToPlate(car, { b, plate: car.plate }, { plate: target.plate }, by, target) }));
}

/** Обмен машинами: прежнюю бронь нового клиента на той машине закрыть, старую бронь — туда. Занята — 409 busy */
function swapBookings(car, d, by) {
  const { plate, own } = d.swap || {};
  const t = (portalSnapshotNow()?.cars || []).find((c) => plateKey(c.plate) === plateKey(plate));
  if (!t) throw new HttpError(409, 'gone');
  if (!freeExcept(t, d.b.from, d.b.to, own)) throw new HttpError(409, 'busy');
  const undo = {};
  // Её уже могли закрыть (правило «клиент брони на другой машине») — тогда только перенос
  if (own && liveHere(t, own)) {
    const comment = `Бронь перенесена на #${car?.plate || d.plate} (обмен машинами, ${by?.name || 'Аналитик'})`;
    const list = [own, ...(own.dups || [])];
    const id = cancelRefs(t, { plate: t.plate, b: own }, list, comment, by);
    if (id) Object.assign(undo, { swapCancel: id }, closeOps(list, comment, by));
  }
  return { ...undo, ...moveToPlate(car, d, { plate: t.plate }, by, t) };
}

/**
 * Комбо: первый кусок (до конца аренды) — на другой машине, второй — снова на этой.
 * Как комбо из «＋ Операция»: бронь — первый кусок на первой машине, второй кусок — бронь «🔀 combo» на этой
 */
function moveToCombo(car, d, o, by) {
  const b = d.b || {};
  const [s1, s2] = o.segs || [];
  if (!s1 || !s2) throw new HttpError(409, 'gone');
  const t = freeTarget(s1.plate, s1.from, s1.to);
  if (!freeExcept(car, s2.from, s2.to, b)) throw new HttpError(409, 'busy');
  const here = car?.plate || d.plate;
  const who = by?.name || 'Аналитик';
  const tag = `🔀 ↪ с #${here} (${who})`;
  const undo = { to: t.plate, combo: true, moved: [], added: [], op: null, cancelId: null, fixes: [] };
  // Бронь портала — сама бронь или её повтор под отчётом группы (с договором «＋ Операция»)
  const main = liveReserve(b) || (b.dups || []).map(liveReserve).find(Boolean) || null;
  const viaDup = Boolean(main) && !liveReserve(b);
  const segNote = `🔀 combo · ${[t.model, `#${t.plate}`].filter(Boolean).join(' ')} ${dmy(s1.from)}–${dmy(s1.to)}`;
  if (main) {
    undo.moved.push({ id: main.id, plate: main.plate, from: main.date_from, to: main.date_to, note: main.note });
    editEvent(main.id, { plate: t.plate, from: s1.from, to: s1.to, note: withTag(main.note, tag) });
    const e2 = addStatusEvent({ plate: here }, { kind: 'reserve', from: s2.from, to: s2.to, clientName: main.client_name, clientPhone: main.client_phone,
      note: segNote, opId: main.op_id || null }, by);
    undo.added.push(e2.id);
    if (main.op_id) {
      const days = (x) => Math.round((Date.parse(x.to) - Date.parse(x.from)) / 86400000) + 1;
      const seg = (x, c) => ({ from: x.from, to: x.to, days: days(x), vehicleId: c.vehicleId || null, plate: c.plate, model: c.model || '', perDay: null, total: null });
      undo.op = opMove(main.op_id, { vehicleId: t.vehicleId, combo: [seg(s1, t), seg(s2, car || { plate: here, vehicleId: d.vehicleId, model: d.model })] },
        `комбо: #${t.plate} ${dmy(s1.from)}–${dmy(s1.to)}, дальше #${here} ${dmy(s2.from)}–${dmy(s2.to)} (${who})`, by);
    }
  } else {
    // Бронь из отчёта группы: первый кусок — новая бронь на той машине, бронь из отчёта — на дни второго куска
    const e = addStatusEvent({ plate: t.plate }, { kind: 'reserve', from: s1.from, to: s1.to, clientName: b.client?.name, clientPhone: b.client?.phone, note: tag }, by);
    undo.added.push(e.id);
    const ref = fixRef(b, here);
    const fix = getStatusFix(`group:${ref}`);
    undo.fixes.push({ ref, fix: fix ? { from: fix.date_from, to: fix.date_to, clientName: fix.client_name, clientPhone: fix.client_phone } : null });
    setStatusFix(`group:${ref}`, { from: s2.from, to: s2.to, clientName: fix?.client_name ?? b.client?.name, clientPhone: fix?.client_phone ?? b.client?.phone }, by);
  }
  // Остальное на этой машине — отменить (бронь портала из повтора перенесена, тогда и сам отчёт группы)
  const rest = (viaDup ? [b, ...(b.dups || [])] : (b.dups || [])).filter((x) => !(main && x.src === 'portal' && String(x.ref) === String(main.id)));
  undo.cancelId = cancelRefs(car, d, rest, `Бронь перенесена комбо на #${t.plate} и #${here} (${who})`, by);
  return { moveTo: undo };
}

/** Отменить перенос: брони — на свою машину и даты, новые брони — убрать, форма операции — как была */
function undoMove(m, staff) {
  for (const x of m.moved || []) {
    try { editEvent(x.id, { plate: x.plate, from: x.from, to: x.to, note: x.note }); } catch (err) { console.error(`Analyst undo move #${x.id}:`, err.message); }
  }
  for (const id of m.added || []) {
    try { undoEvent(id, staff || { email: null, name: 'Аналитик' }); } catch (err) { console.error(`Analyst undo added #${id}:`, err.message); }
  }
  for (const f of m.fixes || []) {
    try { if (f.fix) setStatusFix(`group:${f.ref}`, f.fix, staff); else clearStatusFix(`group:${f.ref}`); } catch (err) { console.error(`Analyst undo fix ${f.ref}:`, err.message); }
  }
  if (m.op) oq().setForm.run(m.op.form, (oq().op.get(m.op.id) || {}).history || '[]', m.op.id);
  if (m.cancelId) q.uncancel.run(m.cancelId);
  invalidateStatuses();
}

/** «Брони нет»: снять бронь портала (и её повторы), бронь из отчёта группы — отметкой; бронь Автопроката не учитывать */
function cancelBooking(car, d, by) {
  const refs = [{ src: d.src, ref: d.ref }, ...(d.dups || [])];
  const cancelled = [];
  for (const r of refs) {
    if (r.src === 'portal') {
      const e = getEvent(r.ref);
      if (!e || e.undone_at || e.kind !== 'reserve') continue;
      undoEvent(r.ref, by);
      cancelled.push({ src: 'portal', ref: r.ref });
    } else {
      setBookingMark(`group:${r.ref}`, 'none', by);
      cancelled.push({ src: 'group', ref: r.ref });
    }
  }
  const plate = car?.plate || d.plate;
  const wsSig = d.wsFrom && plate ? ignoreWsBooking(plate, d.wsFrom, d.wsTo || 'open', by) : null;
  return cancelled.length || wsSig ? { cancelled, wsSig } : null;
}

/** Бронь ещё в плане машины (не отменена, не выдана) */
const liveHere = (car, b) => Boolean(b?.ref) && (car?.plan || []).some((p) => p.kind === 'reserve' && p.src === b.src && String(p.ref) === String(b.ref));

/** Отменить сделанное Аналитиком по брони: «Верно: портал», перенос дат, отметку брони */
export function undoBooking(d, staff) {
  if (d.checkSig) removeBookingCheck(d.checkSig);
  for (const b of d.before || []) {
    try {
      if (b.src === 'portal') editEvent(b.ref, { from: b.from, to: b.to });
      else if (b.fix) setStatusFix(`group:${b.ref}`, b.fix, staff);
      else clearStatusFix(`group:${b.ref}`);
    } catch (err) {
      console.error(`Analyst undo booking ${b.src}:${b.ref}:`, err.message);
    }
  }
  if (d.mark) setBookingMark(d.mark, null, staff);
  for (const c of d.cancelled || []) {
    try {
      if (c.src === 'portal') redoEvent(c.ref);
      else setBookingMark(`group:${c.ref}`, null, staff);
    } catch (err) {
      console.error(`Analyst undo cancel ${c.src}:${c.ref}:`, err.message);
    }
  }
  if (d.wsSig) removeBookingCheck(d.wsSig);
  if (d.moveTo) undoMove(d.moveTo, staff);
  for (const id of d.closedOps || []) oq().setState.run(null, null, null, null, null, id);
  if (d.swapCancel) {
    q.uncancel.run(d.swapCancel);
    invalidateStatuses();
  }
  if (d.cancelId) {
    q.uncancel.run(d.cancelId);
    invalidateStatuses();
  }
  // Владелец отменил «бронь перенесена» — значит, не перенос: повтор предоплаты по этой брони — своя бронь, деньги обе
  if (d.case === 'moved' && d.cancelId && d.b?.src === 'group') {
    for (const id of d.repeatIds || []) markPrepaySeparate(id);
  }
  if (d.separate) markPrepaySeparate(d.separate, false);
}

/** Вопрос ещё в силе? (даты всё ещё разные и не проверены; пересечение ещё есть) */
export function bookingRuleValid(d, car) {
  if (!car) return false;
  if (d.mode === 'booking_dates') return (car.bookingChecks || []).some((c) => c.sig === d.sig && !c.checked);
  // Аренда ↔ бронь: старые вопросы (без сравнения клиентов) — сняты, их заменит новый (решение 18.12)
  if (d.mode === 'book_overlap' && d.type === 'rent' && d.v !== 2) return false;
  // «Куда переносим?» — пока выдача брони впереди; день настал — вопрос «клиент не пришёл?» заменит этот
  if (d.mode === 'book_overlap' && d.case === 'ahead' && d.b?.from < dayOf(Date.now())) return false;
  // Клиента перенесли: в силе, пока бронь здесь жива
  if (d.mode === 'book_overlap' && d.case === 'moved') return liveHere(car, d.b);
  if (d.mode === 'book_overlap') return overlapPairs(car).some((x) => x.key === d.pair);
  return null;
}
