/**
 * ============================================================================
 * 🔎 Аналитик — брони, которые так и не выдали, закрывает сам (решение владельца 25.12)
 * ============================================================================
 * «Если бронь была, но в итоге не выдана — забиваем на неё»: менеджера старыми бронями не мучаем.
 * День выдачи (D) — начало брони. С 12:00 следующего дня Аналитик сначала ищет ответ сам:
 *  - took  — клиент брони на эти даты (±3 дня) взял другую технику (телефон тот же или полное имя);
 *  - other — эту технику на эти дни выдали другому клиенту;
 *  - freed — человек отметил её в портале свободной (не возврат прошлой аренды и не конец ремонта).
 * Нашёл — бронь закрыта без вопроса. Не нашёл — один вопрос в группу на второй день (D+2) в 12:00, без
 * напоминаний (analystQuestions.js). Нет ответа до конца третьего дня (D+3) — бронь закрыта «не выдана»
 * (time), техника свободна. Бронь с предоплатой: сам закрывает только «взял другую технику», иначе ждёт до конца
 * седьмого дня (вопрос — с отметкой @ автору). Старше двух недель — закрывает без вопроса.
 * Автопрокат показывает технику в аренде — по сроку не закрывает: скорее выдали без отчёта.
 *
 * Закрыть — то же, что «✖ Отменить бронь» с причиной «другое: не выдана …»: бронь в истории, технику не
 * держит, метки «⚠ Только по предоплате» клиенту нет, в группу не пишем. Деньги остаются в «Финансах» как есть.
 * Всё — в «Сделал сам» с «↩ Отменить». Отчёт о выдаче этому клиенту пришёл позже (или на старый вопрос
 * ответили «issued») — закрытие снимается само, и бронь становится «выдана».
 * ============================================================================
 */
import * as db from './db.js';
import { unissuedBookings, bookingPaidThb, rentCardsBetween, dealById } from './deals.js';
import { sameClientOf } from './analystBookings.js';
import { wsCompareOn } from './ws/sync.js';
import { plateKey } from './fleet.js';
import { todayIso } from './dates.js';
import { issuedProof } from './analystIssued.js';

const DAY_MS = 86400000;
const BANGKOK_MS = 7 * 3600000;
const SURE = 95;                       // уверенность правила booking_unissued (RULES в analyst.js)
export const STALE_ASK_DAYS = 2;       // вопрос «выдали?» — на второй день после дня выдачи, в 12:00
export const STALE_CLOSE_DAYS = 3;     // нет ответа до конца третьего дня — закрыть
export const STALE_PAID_DAYS = 7;      // с предоплатой — до конца седьмого
export const OLD_DAYS = 14;            // старше двух недель — никого не спрашиваем
const NEAR_DAYS = 3;                   // клиент взял другую технику: начало аренды — не дальше 3 дней от начала брони
const COMMON_PHONE = 8;                // номер у стольких карточек — общий (компании, агента), не клиента

const q = {
  frees: db.raw.prepare(`SELECT id, at, by_name, by_email FROM vehicle_events WHERE plate_key = ? AND kind = 'free' AND undone_at IS NULL
    AND at >= ? AND at <= ? AND by_email LIKE '%@%' ORDER BY at`),
  serviceEvent: db.raw.prepare("SELECT 1 FROM vehicle_events WHERE plate_key = ? AND kind = 'service' AND undone_at IS NULL AND at >= ? AND at <= ? LIMIT 1"),
  repairIn: db.raw.prepare(`SELECT 1 FROM fleet_log WHERE plate = ? AND action = 'update' AND details LIKE '%→ in_repair%' AND at >= ? AND at <= ? LIMIT 1`),
  question: db.raw.prepare(`SELECT state, asked_at, data FROM analyst_questions WHERE key = ? OR key = ? ORDER BY id DESC`),
  closed: db.raw.prepare("SELECT * FROM analyst_actions WHERE kind = 'bookans' AND rule = 'booking_unissued' AND state = 'applied' AND applied_at >= ? ORDER BY id")
};

const parse = (s) => { try { return JSON.parse(s) || {}; } catch { return {}; } };
const dayMs = (day) => Date.parse(`${day}T00:00:00+07:00`);
const dayOfMs = (ms) => new Date(ms + BANGKOK_MS).toISOString().slice(0, 10);
const iso = (ms) => new Date(ms).toISOString();
const tail = (c) => { const t = String(c?.phone || '').replace(/\D/g, '').slice(-9); return t.length >= 8 ? t : ''; };
const words = (c) => String(c?.name || '').trim().split(/\s+/).filter((w) => w.length >= 2).length;

/** Ключи вопроса «выдали?» по этой броне: обычный и с предоплатой (спрашивается заново, с отметкой @) */
export const questionKeys = (pk, from) => [`notissued:${pk}:${from}`, `notissued:${pk}:${from}:pay`];

/** Общие номера (компания, агент): по ним двух клиентов одним не считаем */
function commonPhones(rents, bookings) {
  const n = new Map();
  for (const c of [...rents, ...bookings]) { const t = tail(c.client); if (t) n.set(t, (n.get(t) || 0) + 1); }
  return new Set([...n].filter(([, x]) => x > COMMON_PHONE).map(([t]) => t));
}

/** Точно тот же клиент: общий телефон не считается, по одному имени («Alex») не узнать */
function surelySame(a, b, common) {
  const ta = tail(a);
  const tb = tail(b);
  if (ta && tb) return ta === tb && !common.has(ta);
  return sameClientOf(a, b) === true && words(a) >= 2;
}

/** День выдачи: начало брони (части, которую ещё не выдали); расчётный час следующего дня — тогда он */
function pickupDay(c, car) {
  const at = Date.parse(car?.pickupAt || '');
  const day = Number.isFinite(at) ? dayOfMs(at) : null;
  return day && day > c.due && dayMs(day) - dayMs(c.due) <= DAY_MS ? day : c.due;
}

/** Факты, что эту бронь не выдадут: { why, other?, at?, by? } или null */
function evidence(c, ctx) {
  const { rents, common, now, paid } = ctx;
  const v = c.parts[c.parts.length - 1].v;
  const start = dayMs(c.due);
  // Клиент взял другую технику на те же дни — не по своей второй брони на ту машину
  for (const r of rents) {
    if (r.parts.some((p) => p.v.id === v.id) || r.bookings?.length) continue;
    if (Math.abs(r.start - (start + DAY_MS / 2)) > (NEAR_DAYS + 0.5) * DAY_MS || !surelySame(r.client, c.client, common)) continue;
    const p = r.parts[0];
    return { why: 'took', other: { plate: p.v.plate, from: dayOfMs(r.start), num: r.num || null, dealId: r.id } };
  }
  // С предоплатой чужая аренда и «свободна» — ещё не ответ: клиенту нужна другая машина, спрашиваем
  if (paid > 0) return null;
  const nextNoon = start + DAY_MS * 1.5;
  // Выдали другому уже после дней брони — это ни о чём не говорит
  const lastMs = Math.min(now, dayMs(c.to) + DAY_MS);
  for (const r of rents) {
    const mine = r.parts.filter((p) => p.v.id === v.id && p.start != null);
    if (!mine.length || sameClientOf(r.client, c.client) !== false) continue;
    const hit = mine.find((p) => (p.start >= start && p.start <= lastMs) || (p.start <= nextNoon && (p.end ?? now) >= nextNoon));
    if (hit) return { why: 'other', other: { plate: v.plate, from: dayOfMs(hit.start), num: r.num || null, dealId: r.id } };
  }
  const pk = plateKey(v.plate);
  const since = iso(Math.max(start, c.start || 0));
  for (const e of q.frees.all(pk, since, iso(now))) {
    // Так отмечают и возврат прошлой аренды, и конец ремонта — это не про бронь
    const closes = rents.some((r) => r.parts.some((p) => p.v.id === v.id && p.closedBy?.src === 'portal' && p.closedBy.ref === e.id));
    if (closes || q.serviceEvent.get(pk, iso(start - OLD_DAYS * DAY_MS), e.at) || q.repairIn.get(v.plate, iso(start - OLD_DAYS * DAY_MS), e.at)) continue;
    return { why: 'freed', at: e.at, by: e.by_name || null };
  }
  return null;
}

/** «Не выдана: …» — причина в карточке брони (слов «перенесена», «ошибка», «дубль» здесь быть не должно) */
function commentOf(f, days) {
  if (f.why === 'took') return `Не выдана: клиент взял #${f.other.plate}`;
  if (f.why === 'other') return 'Не выдана: технику выдали другому клиенту';
  if (f.why === 'freed') return `Не выдана: технику отметили свободной${f.by ? ` (${f.by})` : ''}`;
  return `Не выдана: отчёта о выдаче нет ${days} дн.`;
}

/** Что ответили на «выдали?»: { asked: мс | null, busy } — busy: сказали «выдали» или «перенесли», решают люди */
function asked(pk, from) {
  let at = null;
  let busy = false;
  for (const r of q.question.all(...questionKeys(pk, from))) {
    const d = parse(r.data);
    if (r.asked_at) at = Math.max(at || 0, Date.parse(r.asked_at));
    if (r.state === 'answered' && ['issued', 'new_date', 'cancelled'].includes(d.action) && d.result === 'followup') busy = true;
  }
  return { at, busy };
}

/** Общие данные обхода */
function context(snap, now) {
  const bookings = unissuedBookings(now);
  const oldest = bookings.reduce((m, c) => Math.min(m, dayMs(c.due)), now);
  // Общие номера видно только на длинной истории
  const rents = bookings.length ? rentCardsBetween(Math.min(oldest, now - 90 * DAY_MS) - 5 * DAY_MS, now + DAY_MS, now) : [];
  return { bookings, rents, common: commonPhones(rents, bookings), cars: new Map((snap?.cars || []).map((c) => [c.vehicleId, c])), ws: wsCompareOn(), now };
}

/** Одна бронь: выдали (внести аренду), закрывать (и почему), спросить или ждать — { c, pk, day, age, paid, ask, close, issue } */
function judge(c, ctx) {
  const { now } = ctx;
  const v = c.parts[c.parts.length - 1].v;
  const car = ctx.cars.get(v.id) || null;
  const pk = plateKey(v.plate);
  const day = pickupDay(c, car);
  const age = Math.floor((dayMs(dayOfMs(now)) - dayMs(day)) / DAY_MS);
  const out = { c, v, car, pk, day, age, paid: 0, ask: false, close: null, issue: null };
  // «Поменяем 1 января», а отчёта о пересадке нет: об этом — свой вопрос (swapWait.js), бронь не закрываем
  if (c.swapWait) return out;
  // Раньше 12:00 следующего дня решать рано: на выдачу есть весь день
  if (now < dayMs(day) + DAY_MS * 1.5) return out;
  out.paid = bookingPaidThb(c, now);
  const f = evidence(c, { ...ctx, paid: out.paid });
  // Бронь выдали, только отчёта нет (аренда в Автопрокате, задание забрать) — не закрывать, а внести аренду
  const p = issuedProof(c, ctx);
  // Клиент взял другую технику: эту выдали, только если до той (сначала взял эту, потом поменял)
  if (p && (f?.why !== 'took' || (p.end && ctx.rents.find((r) => r.id === f.other.dealId)?.start >= p.end - DAY_MS))) {
    // Ещё в аренде и бронь свежая — сначала спросить «выдали?», как раньше
    if (!p.clash && (p.end || p.src === 'group' || age >= OLD_DAYS)) return { ...out, issue: p };
    // Дни заняты другой арендой портала — не закрывать и не вносить: решают люди (свежую — спросить)
    if (p.clash) return { ...out, ask: age < OLD_DAYS && !asked(pk, c.from).busy && now >= dayMs(day) + (STALE_ASK_DAYS + 0.5) * DAY_MS };
  }
  if (f) { out.close = { ...f, days: age }; return out; }
  const a = asked(pk, c.from);
  const waitDays = out.paid > 0 ? STALE_PAID_DAYS : STALE_CLOSE_DAYS;
  let until = dayMs(day) + (waitDays + 1) * DAY_MS;
  if (age < OLD_DAYS) {
    if (a.busy) return out;
    if (ctx.ws && car?.wsStatus === 'rent') return { ...out, ask: now >= dayMs(day) + (STALE_ASK_DAYS + 0.5) * DAY_MS };
    // Бронь ещё держит технику: спросили позже второго дня — ждём до конца следующего дня после вопроса;
    // вопрос застрял в очереди (или вопросы выключены) — ещё 3 дня
    if (c.state === 'waiting') until = Math.max(until, a.at ? dayMs(dayOfMs(a.at)) + 2 * DAY_MS : until + 3 * DAY_MS);
    // Про бронь, срок которой уже весь прошёл, спрашиваем, только если за неё платили
    out.ask = now >= dayMs(day) + (STALE_ASK_DAYS + 0.5) * DAY_MS && (c.state === 'waiting' || out.paid > 0);
  }
  if (now >= until) { out.close = { why: 'time', days: age }; out.ask = false; }
  return out;
}

/** Предложения «закрыть невыданную бронь» (analyst.js → scanAnalyst). combo — брони-комбо, их сам не закрывает */
export function staleProposals(snap, now, out, isCombo = () => false) {
  const ctx = context(snap, now);
  for (const c of ctx.bookings) {
    const j = judge(c, ctx);
    if ((!j.close && !j.issue) || isCombo(c)) continue;
    const last = c.parts[c.parts.length - 1];
    if (j.issue) {
      out.push({ key: `issued:${j.pk}:${c.from}:${last.src}:${last.ref}`, rule: 'booking_issued', kind: 'bookans', target: `car:${j.pk}`, confidence: SURE,
        data: { mode: 'issued', plate: j.v.plate, vehicleId: j.v.id, model: j.car?.model || '', dealId: c.id, from: c.from, to: c.to, prepaid: Math.round(j.paid),
          no: c.num ? `Б-${String(c.num).padStart(4, '0')}` : null, ...j.issue } });
      continue;
    }
    const f = j.close;
    out.push({ key: `stale:${j.pk}:${c.from}:${last.src}:${last.ref}`, rule: 'booking_unissued', kind: 'bookans', target: `car:${j.pk}`, confidence: SURE,
      data: { mode: 'stale', plate: j.v.plate, vehicleId: j.v.id, model: j.car?.model || '', dealId: c.id, from: c.from, to: c.to, why: f.why, days: f.days,
        other: f.other || null, freedAt: f.at || null, freedBy: f.by || null, prepaid: Math.round(j.paid), code: 'other', refund: 'kept', comment: commentOf(f, f.days),
        no: c.num ? `Б-${String(c.num).padStart(4, '0')}` : null } });
  }
}

/** Невыданные брони, о которых пора спросить: [{ dealId, vehicleId, plate, from, to, paid, client, msgId }] (analystQuestions.js) */
export function staleQuestions(snap, now = Date.now()) {
  const ctx = context(snap, now);
  const out = [];
  for (const c of ctx.bookings) {
    const j = judge(c, ctx);
    if (j.ask && !j.close && !j.issue) out.push({ dealId: c.id, vehicleId: j.v.id, plate: j.v.plate, from: c.from, to: c.to, paid: Math.round(j.paid), client: c.client || null, msgId: lastReport(c) });
  }
  return out;
}

/** Отчёт группы об этой брони (последний) — вопрос идёт ответом на него */
function lastReport(c) {
  const refs = c.parts.flatMap((p) => [p, ...(p.dups || [])]).filter((x) => x.src === 'group' && x.ref);
  return refs.length ? String(refs[refs.length - 1].ref) : null;
}

/** Бронь ещё не выдана и не отменена (перед закрытием и для открытых вопросов) */
export function staleOpen(d, now = Date.now()) {
  const c = dealById(d.dealId, now);
  return Boolean(c) && c.kind === 'booking' && ['waiting', 'missed'].includes(c.state) && !c.swapWait;
}

/** Закрыть бронь: дополняет data тем, что нужно для «↩ Отменить». false — уже выдана или отменена */
export async function closeStale(d, staff, now = Date.now()) {
  const c = dealById(d.dealId, now);
  if (!staleOpen(d, now)) return false;
  const { closeBooking } = await import('./analystBookingAnswer.js');
  // Клиент взял другую технику: в отчёте группы о той выдаче — полная цена, и предоплата уже в ней.
  // Выдали договором портала — там только доплата, предоплата остаётся выручкой по этой брони
  const other = d.why === 'took' ? dealById(d.other?.dealId, now) : null;
  d.refund = d.why === 'took' && other?.parts?.[0]?.src !== 'portal' ? 'moved' : 'kept';
  const res = await closeBooking(c, { code: 'other', comment: d.comment, refund: { mode: d.refund }, keptAt: d.freedAt || null }, { staff, quiet: true }, now);
  d.undo = res.undo;
  d.no ||= res.no;
  console.log(`Analyst: booking #${d.plate} ${d.from} closed as not issued (${d.why})`);
  return true;
}

/**
 * Закрытые «не выдана», по которым потом пришёл отчёт о выдаче этому же клиенту: [{ action, data }].
 * Отчёт написан после закрытия, аренда началась в дни брони, клиент не другой
 */
export function issuedAfterClose(now = Date.now()) {
  const rows = q.closed.all(iso(now - 60 * DAY_MS));
  if (!rows.length) return [];
  const rents = rentCardsBetween(now - 60 * DAY_MS, now + DAY_MS, now);
  const out = [];
  for (const a of rows) {
    const d = parse(a.data);
    if (d.why === 'took') continue;
    const c = dealById(d.dealId, now);
    if (!c || c.state !== 'cancelled') continue;
    const closedAt = Date.parse(a.applied_at || a.at);
    const hit = rents.find((r) => r.parts.some((p) => p.v.id === d.vehicleId && p.opener?.ts > closedAt && ['issue', 'p_rent', 'changed'].includes(p.opener.kind)
      && p.start >= dayMs(d.from) - DAY_MS && p.start < dayMs(d.to) + 2 * DAY_MS) && sameClientOf(r.client, c.client) !== false);
    if (hit) out.push({ action: a, data: d });
  }
  return out;
}

/** Действие «закрыл невыданную бронь» по машине и дню брони (для позднего ответа «issued»): строка или null */
export function closedActionOf(plate, from, now = Date.now()) {
  const pk = plateKey(plate);
  return q.closed.all(iso(now - 60 * DAY_MS)).find((a) => { const d = parse(a.data); return plateKey(d.plate) === pk && d.from === from; }) || null;
}

/** Старше двух недель? day — YYYY-MM-DD или время ISO */
export const olderThanAsk = (day, now = Date.now()) => {
  const s = String(day || '');
  if (!/^\d{4}-\d{2}-\d{2}/.test(s)) return false;
  const d = s.length > 10 ? dayOfMs(Date.parse(s)) : s.slice(0, 10);
  return (dayMs(todayIso(new Date(now))) - dayMs(d)) / DAY_MS > OLD_DAYS;
};
