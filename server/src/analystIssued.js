/**
 * ============================================================================
 * Бронь без отчёта о выдаче, а техника была у клиента (решение владельца 25.12)
 * ============================================================================
 * 25.12 Аналитик закрыл как «не выдана» пять броней, хотя в Автопрокате на эти дни стояли аренды. Теперь перед
 * закрытием (analystStale.js) он ищет, что бронь всё-таки выдали:
 *  - аренда этой техники в Автопрокате началась в день брони (±1 день), и другой арендой портала она не объясняется;
 *  - отчёт группы об этой технике и этом клиенте: возврат, замена, задание её забрать или поменять.
 * Нашёл — бронь не закрывает, а вносит аренду: выдана в день брони, закончилась, как в Автопрокате (или как забрали).
 * Деньги не трогает. «↩ Отменить» убирает внесённую аренду.
 * ============================================================================
 */
import * as db from './db.js';
import { sameClientOf } from './analystBookings.js';
import { plateKey, invalidateFleet } from './fleet.js';
import { getWsSnapshot } from './ws/sync.js';
import { invalidateDeals, dealById } from './deals.js';
import { wsRentsBetween, invalidateRentRecon } from './rentRecon.js';
import { addStatusEvent, closeHiddenRent, undoEvent, getEvent, contactOf, statusHistories, invalidateStatuses, PORTAL_MARK } from './vehicleStatus.js';

const DAY_MS = 86400000;
const BANGKOK_MS = 7 * 3600000;
const HOUR_MS = 3600000;
const SAME_START_MS = 1.5 * DAY_MS;    // аренда портала началась рядом — это она и есть в Автопрокате
const AFTER_MS = 3 * DAY_MS;           // забрать могут и через пару дней после конца брони
const OPENS = new Set(['issue', 'changed', 'p_rent', 'p_past']);   // так аренда открывается сама по себе
const TAKEN = { return: 'main', pickup_task: 'main', changed: 'from', change_task: 'from' };   // роль техники, которую забирают

// Готовим при первом обращении: модули импортируют друг друга по кругу, и PORTAL_MARK при загрузке может быть ещё не готов
let Q = null;
const q = () => Q || (Q = {
  reports: db.raw.prepare(`SELECT m.id, m.ts, m.kind, m.data, p.plate, p.role FROM wa_messages m JOIN wa_message_plates p ON p.message_id = m.id
    WHERE m.kind IN (${Object.keys(TAKEN).map((k) => `'${k}'`).join(', ')}) AND m.status != 'ignored' AND m.ts >= ? AND m.ts < ?
      AND instr(m.text, '${PORTAL_MARK}') = 0 ORDER BY m.ts`),
  contact: db.raw.prepare('SELECT data FROM wa_messages WHERE id = ?')
});

const dayMs = (day) => Date.parse(`${day}T00:00:00+07:00`);
const dayOfMs = (ms) => new Date(ms + BANGKOK_MS).toISOString().slice(0, 10);
const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());
const ddmm = (ms) => dayOfMs(ms).slice(5).split('-').reverse().join('.');
const clientIn = (data) => { try { return contactOf(JSON.parse(data || '{}').fields?.contact); } catch { return null; } };
/** Когда бронь записали (последний отчёт о ней): аренда не может начаться раньше */
const bookedAt = (c) => Math.max(...c.parts.map((p) => p.start || 0));

/** Аренда в Автопрокате с дня брони, которой в портале нет: { from, to } или null */
function wsRent(c, v, ctx) {
  if (!ctx.ws) return null;
  const start = dayMs(c.from);
  // Аренда от самого начала снимка: когда началась на деле, неизвестно
  const edge = Date.parse(getWsSnapshot()?.windowFrom || '');
  const near = wsRentsBetween(start - DAY_MS, start + 2 * DAY_MS)
    .filter((x) => plateKey(x.plate) === plateKey(v.plate) && !(Math.abs(x.from - edge) <= 60000) && Math.abs(dayMs(dayOfMs(x.from)) - start) <= DAY_MS)
    .sort((a, b) => Math.abs(a.from - start) - Math.abs(b.from - start));
  return near.find((x) => !ctx.rents.some((r) => r.parts.some((p) => p.v.id === v.id && p.start != null && Math.abs(p.start - x.from) <= SAME_START_MS))) || null;
}

/** Отчёт группы, что эту технику у этого клиента забрали (или забирают): { id, kind, at } или null */
function groupReport(c, v) {
  const row = q().reports.all(iso(Math.max(dayMs(c.from), bookedAt(c))), iso(dayMs(c.to) + DAY_MS + AFTER_MS))
    .find((r) => TAKEN[r.kind] === r.role && plateKey(r.plate) === plateKey(v.plate) && sameClientOf(clientIn(r.data), c.client) === true);
  return row ? { id: row.id, kind: row.kind, at: Date.parse(row.ts) } : null;
}

/**
 * Внесённая аренда задела бы другую — сам не вносит, решают люди:
 *  - другая началась внутри этих дней или открыта продлением, оплатой, заданием забрать (такая открывается, только
 *    пока техника не в аренде);
 *  - техника была у прошлого клиента: он вернул её уже после дня брони.
 */
function touchesOther(c, v, from, end, ref, ctx) {
  const mine = ctx.rents.flatMap((r) => r.parts).filter((p) => p.v.id === v.id && p.start != null && (!ref || p.opener?.ref !== ref)).sort((a, b) => a.start - b.start);
  const next = mine.find((p) => p.start > from);
  if (next && (next.start < (end ?? ctx.now) || !OPENS.has(next.opener?.kind))) return true;
  const prev = mine.findLast((p) => p.start <= from);
  const by = prev?.closedBy;
  if (!prev || (prev.end ?? Infinity) <= from + DAY_MS || !['return', 'changed', 'p_free'].includes(by?.kind)) return false;
  return !(by.src === 'group' && sameClientOf(clientIn(q().contact.get(by.ref)?.data), c.client) === true);
}

/**
 * Доказательство, что бронь выдали: { src: 'ws' | 'group', start, end, until, clash, ref?, kind?, wsFrom?, wsTo? } или null.
 * start и end — мс (end null — аренда ещё идёт); until — последний день аренды; clash — задела бы другую аренду
 */
export function issuedProof(c, ctx) {
  const v = c.parts[c.parts.length - 1].v;
  const w = wsRent(c, v, ctx);
  const g = groupReport(c, v);
  if (!w && !g) return null;
  // Выдали в час из Автопроката, иначе в расчётный час дня брони; бронь к этому времени уже записана
  const start = Math.max(w ? w.from : dayMs(c.from) + 16 * HOUR_MS, bookedAt(c) + 60000);
  let end = w ? w.to : null;
  // Забрали — в расчётный час того дня, если задание написали позже — через час после него
  if (g && (!end || g.at > end)) end = ['return', 'changed'].includes(g.kind) ? g.at : Math.max(dayMs(dayOfMs(g.at)) + 16 * HOUR_MS, g.at + HOUR_MS);
  if (start >= ctx.now || (end && end <= start)) return null;
  const over = end !== null && end <= ctx.now;
  return { src: w ? 'ws' : 'group', start, end: over ? end : null, until: over ? dayOfMs(end) : (w ? dayOfMs(w.to - 1) : c.to),
    clash: touchesOther(c, v, w ? w.from : dayMs(c.from) + 16 * HOUR_MS, over ? end : null, g?.id, ctx),
    wsFrom: w ? dayOfMs(w.from) : null, wsTo: w ? dayOfMs(w.to - 1) : null, ref: g?.id || null, kind: g?.kind || null, at: iso(g?.at ?? null) };
}

/** Чем закончилась внесённая аренда: { end, closer } */
const rentOf = (plate, eventId) => {
  invalidateStatuses();
  const h = statusHistories().get(plateKey(plate));
  const r = h?.rents.find((x) => x.src === 'portal' && x.ref === eventId);
  return r ? { end: r.end, closer: r.closedBy } : { end: null, closer: null };
};

/** Внести аренду по брони: дополняет data номерами событий для «↩ Отменить». false — бронь уже не та */
export function issueStale(d, staff) {
  const c = dealById(d.dealId);
  if (!c || c.kind !== 'booking' || !['waiting', 'missed'].includes(c.state)) return false;
  const v = c.parts[c.parts.length - 1].v;
  const why = d.src === 'ws' ? `в Автопрокате аренда ${ddmm(dayMs(d.wsFrom))}–${ddmm(dayMs(d.wsTo))}` : `отчёт в группе ${ddmm(Date.parse(d.at))}, что технику у клиента забирают`;
  const ev = addStatusEvent({ plate: v.plate }, { kind: 'rent', to: d.until < dayOfMs(d.start) ? dayOfMs(d.start) : d.until, clientName: c.client?.name || null, clientPhone: c.client?.phone || null,
    note: `По брони, отчёта о выдаче не было: ${why}` }, staff, d.start);
  d.events = [ev.id];
  // Аренда закончилась, а возврата в портале нет (или технику потом выдали другому) — закрыть днём из Автопроката
  if (d.end) {
    const { end, closer } = rentOf(v.plate, ev.id);
    const own = closer && ['return', 'changed', 'p_free'].includes(closer.kind)
      && (closer.src !== 'group' || sameClientOf(clientIn(q().contact.get(closer.ref)?.data), c.client) !== false);
    if (!own && (end == null || end > d.end + DAY_MS)) d.events.push(closeHiddenRent({ plate: v.plate }, staff, d.end, `Аренда по ${ddmm(d.end)}: ${why}, отчёта о возврате не было`).id);
  }
  invalidateDeals();
  invalidateFleet();
  invalidateRentRecon();
  console.log(`Analyst: booking #${v.plate} ${c.from} was issued (${d.src}), rent ${iso(d.start)} — ${d.end ? iso(d.end) : 'open'}`);
  return true;
}

/** «↩ Отменить»: убрать внесённую аренду — бронь снова ждёт выдачи (сам Аналитик её больше не вносит и не закрывает) */
export function undoIssued(d, staff) {
  for (const id of [...(d.events || [])].reverse()) if (!getEvent(id)?.undone_at) undoEvent(id, staff);
  invalidateDeals();
  invalidateFleet();
  invalidateRentRecon();
}

/** Внесённую аренду потом отменили в карточке — Аналитик ошибся */
export const issuedUndone = (d) => (d.events || []).some((id) => getEvent(id)?.undone_at);
