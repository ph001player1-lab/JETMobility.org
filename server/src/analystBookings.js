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
 * 2. В портале бронь пересекается с арендой или с другой бронью (booking_overlap, «Обзор»):
 *    спрашивает — «бронь выполнена: тот же клиент взял раньше», «дубль» (какая из двух верна)
 *    или «другой клиент — нужна другая машина» (тогда предупреждение остаётся менеджеру).
 *    Ответ запоминается (vehicleStatus.bookingMarks): выполненная бронь уходит в аренду, дубль — не бронь.
 * ============================================================================
 */
import * as db from './db.js';
import { workingMinutes } from './util.js';
import { plateKey } from './fleet.js';
import {
  addBookingCheck, removeBookingCheck, editEvent, getEvent, setStatusFix, getStatusFix, clearStatusFix,
  setBookingMark, undoEvent, redoEvent, ignoreWsBooking, cancelledBookings
} from './vehicleStatus.js';

export const BOOKING_RULES = { booking_group_ws: 95, booking_group_portal: 92, booking_dates: 65, booking_overlap: 60 };
export const BOOKING_MODES = new Set(['booking_dates', 'book_overlap']);
export const isBookingMode = (d) => BOOKING_MODES.has(d?.mode);
const WAIT_MIN = 180;            // рабочих минут после изменения — вдруг поправят сами
const BACK_MS = 90 * 86400000;   // сообщения группы — за 90 дней
const TEXT_MAX = 200;

// Модуль грузится и из vehicleStatus.js (по кругу через fleet.js) — константы оттуда сверху не берём
const q = {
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

/** Сообщение группы о брони: даты из полей отчёта («From / To») или из текста */
function msgDates(m) {
  const f = parse(m.data).fields || {};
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
    const d = msgDates(m);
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
    dups: c.dups || [], opId: c.opId || null, portalFrom: c.portalFrom, portalTo: c.portalTo, portalAt: c.portalAt || null,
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

const itemOf = (p) => ({ kind: p.kind, src: p.src, ref: p.ref, from: p.from, to: p.to || null, at: p.at ? new Date(p.at).toISOString() : null, opId: p.opId || null });
const refOf = (x) => `${x.src}:${x.ref}`;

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

function overlapProposal(car, x) {
  const key = plateKey(car.plate);
  const tA = msOf(x.a.at);
  const tB = msOf(x.b.at);
  let best;
  let confidence;
  if (x.type === 'rent') {
    // Бронь внесли до выдачи и она внутри аренды — скорее тот же клиент приехал раньше
    const inside = x.b.from >= x.a.from && (!x.a.to || x.b.to <= addDay(x.a.to, 1));
    best = tB && tA && tB <= tA && inside ? 'done' : 'other';
    confidence = best === 'done' ? 65 : 55;
  } else {
    // Две брони: новая — скорее исправление старой
    best = tB >= tA ? 'keepB' : 'keepA';
    confidence = 60;
  }
  const groupRef = x.b.src === 'group' ? x.b.ref : x.a.src === 'group' ? x.a.ref : null;
  return {
    key: `bover:${key}:${x.key}`, rule: 'booking_overlap', kind: 'status', target: `car:${key}`, confidence, ask: true,
    data: { mode: 'book_overlap', plate: car.plate, model: car.model || '', vehicleId: car.vehicleId || null, type: x.type, pair: x.key,
      a: x.a, b: x.b, msgId: groupRef, days: [minDay(x.a.from, x.b.from), maxDay(x.a.to, x.b.to)], best }
  };
}

/* ------------------------------------------------------------ Обход */

/** Предложения по броням машины: уверен — в out (сделает сам), нет — в hyps (вопрос) */
export function bookingRuleProposals(car, now, out, hyps) {
  for (const c of car.bookingChecks || []) {
    if (c.checked || workingMinutes(Date.parse(c.since), now) < WAIT_MIN) continue;
    const p = datesProposal(car, c);
    if (p.ask) { delete p.ask; hyps.push(p); } else out.push(p);
  }
  for (const x of overlapPairs(car)) {
    const last = Math.max(msOf(x.a.at), msOf(x.b.at));
    if (last && workingMinutes(last, now) < WAIT_MIN) continue;
    const p = overlapProposal(car, x);
    delete p.ask;
    hyps.push(p);
  }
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
      return [
        { key: 'done', status: 'b_done', from: b.from, to: b.to, rent: { from: a.from, to: a.to }, srcs: [srcOf(a)], act: 'book_done' },
        { key: 'other', status: 'b_other', from: b.from, to: b.to, srcs: [srcOf(b)], act: 'book_other' }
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

/** Английская подпись варианта — для ИИ (analystReason) */
export function bookingLabel(o) {
  const span = `${o.from || '?'} – ${o.to || '?'}`;
  if (o.status === 'reserve') return `booking ${span}${o.act === 'book_portal' ? ' (as in the portal now)' : ' (move the portal booking to these dates)'}`;
  if (o.status === 'two') return `two different bookings: keep the portal one and add a second booking ${span} for another client`;
  if (o.status === 'b_done') return `booking ${span} is fulfilled: the same client took the vehicle earlier (current rental ${o.rent?.from || '?'} – ${o.rent?.to || '?'})`;
  if (o.status === 'b_keep') return `booking ${span} is right, the other booking ${o.dup?.from || '?'} – ${o.dup?.to || '?'} is a duplicate`;
  if (o.status === 'b_other') return 'different clients: the booking needs another vehicle (the manager moves it, nothing changes now)';
  if (o.status === 'b_none') return 'there is no booking at all: the client cancelled (remove it in the portal, ignore the Avtoprokat one). Pick it only if a fact says so';
  return span;
}

/* ------------------------------------------------------------ Сделать и отменить */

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
      const fix = getStatusFix(`group:${r.ref}`);
      before.push({ src: 'group', ref: r.ref, fix: fix ? { from: fix.date_from, to: fix.date_to, clientName: fix.client_name, clientPhone: fix.client_phone } : null });
      setStatusFix(`group:${r.ref}`, { from, to, clientName: fix?.client_name, clientPhone: fix?.client_phone }, by);
    }
  }
  return before.length ? { moved: { from, to }, before } : null;
}

/**
 * Сделать вариант: car — из снимка портала, d — данные вопроса. Возвращает, что нужно для отмены
 * (null — сделать нечего). act 'form' — окно портала (его делает человек)
 */
export function applyBookingOption(o, { car, d, by }) {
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
  if (o.act === 'book_dup') {
    const dup = o.key === 'keepA' ? d.b : d.a;
    const mark = refOf(dup);
    setBookingMark(mark, 'dup', by);
    return { mark };
  }
  if (o.act === 'book_other') return { none: true };
  if (o.act === 'book_cancel') return cancelBooking(car, d, by);
  return null;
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
}

/** Вопрос ещё в силе? (даты всё ещё разные и не проверены; пересечение ещё есть) */
export function bookingRuleValid(d, car) {
  if (!car) return false;
  if (d.mode === 'booking_dates') return (car.bookingChecks || []).some((c) => c.sig === d.sig && !c.checked);
  if (d.mode === 'book_overlap') return overlapPairs(car).some((x) => x.key === d.pair);
  return null;
}
