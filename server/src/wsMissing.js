/**
 * ============================================================================
 * Аренды, которые есть только в Автопрокате, — пока их не внесут (решение владельца 25.12)
 * ============================================================================
 * Аренда, которая идёт в Автопрокате, а в портале её нет, видна в снимке (vehicleStatus.js → car.wsRent).
 * Раньше, как только она кончалась, она пропадала из списка «Только в Автопрокате» — ни клиента, ни денег
 * по ней так никто и не вносил. Теперь законченная аренда остаётся в списке, в предупреждениях и в вопросе
 * Аналитика, пока её не внесут (по скриншоту или ответом в группе) или не отметят «Ошибка в Автопрокате».
 *
 *   endedWsRents() — законченные с 11.12.2026: в портале на эти дни аренды нет, брони, которая ждёт выдачи, нет,
 *                    ошибкой не отмечена, «Верно: портал» во время аренды не нажимали;
 *   markWsMistake() / unmarkWsMistake() — «Ошибка в Автопрокате» и «Вернуть» (booking_checks, как «Брони нет»);
 *   wsRentStory()  — когда аренда появилась в Автопрокате и как менялся её конец (ws_history);
 *   enterWsRent()  — внести: идёт — аренда портала с часа выдачи, закончилась — прошлая аренда. Без отчёта
 *                    в группу и без новых денег: сумма — это цена аренды, оплату сверка ищет сама.
 * ============================================================================
 */
import * as db from './db.js';
import { wsCompareOn, getWsSnapshot } from './ws/sync.js';
import { plateKey, invalidateFleet } from './fleet.js';
import { listVehicles } from './fleetStore.js';
import { isSold } from './sold.js';
import { todayIso } from './dates.js';
import { wsRentsBetween, invalidateRentRecon } from './rentRecon.js';
import { rentCardsBetween, unissuedBookings, invalidateDeals } from './deals.js';
import * as vs from './vehicleStatus.js';

const DAY_MS = 86400000;
const HOUR_MS = 3600000;
const MIN_MS = 60000;
// С какого дня держим законченные: раньше — до переноса из Автопроката (решение 25.12), их сверяет «Сверка аренд»
export const KEEP_FROM = '2026-12-11';
const COVER_SHARE = 0.5;             // аренда портала закрывает половину срока (или сутки) — это она и есть
const SAME_START_MS = 1.5 * DAY_MS;  // начались почти одновременно — та же аренда, срок просто разный
const CACHE_MS = 60 * 1000;
const NOTE = 'Ошибка в Автопрокате: такой аренды не было';

let Q = null;
const q = () => Q || (Q = {
  marks: db.raw.prepare("SELECT * FROM booking_checks WHERE instr(sig, '|wsrent|') > 0"),
  mark: db.raw.prepare('SELECT * FROM booking_checks WHERE sig = ?'),
  add: db.raw.prepare(`INSERT INTO booking_checks (sig, plate_key, choice, by_email, by_name, at) VALUES (?, ?, 'portal', ?, ?, ?)
    ON CONFLICT(sig) DO UPDATE SET choice = excluded.choice, by_email = excluded.by_email, by_name = excluded.by_name, at = excluded.at`),
  del: db.raw.prepare('DELETE FROM booking_checks WHERE sig = ?'),
  checks: db.raw.prepare("SELECT at FROM vehicle_checks WHERE plate_key = ? AND choice = 'portal' AND status != 'rent' AND at >= ? AND at < ?"),
  hist: db.raw.prepare("SELECT at, seg_from, seg_to FROM ws_history WHERE plate = ? AND status = 'rent' AND seg_to IS NOT NULL AND at >= ? AND at <= ? ORDER BY at, id"),
  histFrom: db.raw.prepare('SELECT MIN(at) AS at FROM ws_history')
});

const dayOf = (ms) => todayIso(new Date(ms));
const dayStart = (d) => Date.parse(`${d}T00:00:00+07:00`);
const who = (staff) => staff?.name || staff?.email || '';
const iso = (ms) => new Date(ms).toISOString();
const over = (a, b, c, d) => Math.max(0, Math.min(b, d) - Math.max(a, c));

export class MissingError extends Error {
  constructor(code) { super(code); this.code = code; }
}

/** Подпись отметки «Ошибка в Автопрокате»: машина и день начала аренды (конец в Автопрокате могут и поменять) */
export const mistakeSig = (plate, from) => `${plateKey(plate)}|wsrent|${from}`;

/** Аренды портала этой машины за период: [{ from, to }] мс (идёт — до сейчас) */
function portalRents(fromMs, toMs, now) {
  const map = new Map();
  for (const c of rentCardsBetween(fromMs - SAME_START_MS, toMs + SAME_START_MS, now)) {
    for (const p of c.parts) {
      if (!map.has(p.v.id)) map.set(p.v.id, []);
      map.get(p.v.id).push({ from: p.span.from, to: p.span.to });
    }
  }
  return map;
}
/** Эти отрезки портала — та же аренда: закрывают сутки или половину срока, или начались почти одновременно */
const covers = (list, x) => {
  const len = Math.max(1, x.to - x.from);
  const sum = list.reduce((s, r) => s + over(r.from, r.to, x.from, x.to), 0);
  return sum >= Math.min(DAY_MS, len * COVER_SHARE) || list.some((r) => Math.abs(r.from - x.from) <= SAME_START_MS);
};

let cache = null;
export const invalidateWsMissing = () => { cache = null; };

/**
 * Законченные аренды только в Автопрокате: [{ sig, alias, kind: 'rent', plate, key, vehicleId, model, from, to, seen,
 * open: false, fromOpen: false, ended: true, startAt, endAt }]. alias — подпись, под которой аренда шла в списке,
 * когда её начало было раньше окна Автопроката («раньше 28.11»)
 */
export function endedWsRents(now = Date.now()) {
  if (!wsCompareOn()) return [];
  const snap = getWsSnapshot();
  // Отчёт группы, выдача, возврат — хронология машин новая, и список считаем заново; иначе — готовый (его спрашивают на каждую машину)
  const hist = vs.statusHistories(now);
  if (cache && cache.snap === snap && cache.hist === hist && now >= cache.at && now - cache.at < CACHE_MS) return cache.value;
  const since = dayStart(KEEP_FROM);
  const list = wsRentsBetween(since, now).filter((x) => x.to <= now && x.to >= since && x.from < x.to);
  const out = [];
  if (list.length) {
    const cars = new Map(listVehicles().filter((v) => v.status !== 'archived' && v.plate && !isSold(v.plate)).map((v) => [plateKey(v.plate), v]));
    const first = Math.min(...list.map((x) => x.from));
    const rents = portalRents(first, now, now);
    const waiting = new Map();
    for (const c of unissuedBookings(now)) {
      for (const p of c.parts) waiting.set(p.v.id, [...(waiting.get(p.v.id) || []), { from: p.span.from, to: p.span.to }]);
    }
    const marks = new Set(q().marks.all().map((m) => m.sig));
    for (const x of list) {
      const key = plateKey(x.plate);
      const v = cars.get(key);
      if (!v) continue;
      const from = dayOf(x.from);
      if (marks.has(mistakeSig(key, from))) continue;
      if (covers(rents.get(v.id) || [], x)) continue;
      // Бронь портала на эти дни ждёт выдачи: «выдали без отчёта» решает Аналитик по ней (analystIssued.js)
      if (covers(waiting.get(v.id) || [], x)) continue;
      // «Верно: портал» во время аренды: сотрудник уже сказал, что её нет. В день конца — не считается: её могли вернуть
      const lastDay = dayStart(dayOf(x.to - 1));
      if (q().checks.get(key, iso(x.from), iso(lastDay))) continue;
      out.push({ sig: `wsrent:${key}:${from}`, alias: `wsrent:${key}:open`, kind: 'rent', plate: v.plate, key, vehicleId: v.id,
        model: v.clientModel || `${v.brand || ''} ${v.model || ''}`.trim(), from, to: dayOf(x.to - 1), seen: dayOf(x.to - 1), open: false, fromOpen: false,
        ended: true, startAt: iso(x.from), endAt: iso(x.to) });
    }
  }
  cache = { at: now, snap, hist, value: out };
  return out;
}

/** Аренда Автопроката, которая идёт сейчас: { from, to } мс — начало из истории, если оно раньше окна снимка */
function runningRent(plate, now = Date.now()) {
  const key = plateKey(plate);
  return wsRentsBetween(now - 1, now + 1).find((x) => plateKey(x.plate) === key && x.from <= now && x.to > now) || null;
}

/**
 * Когда аренда появилась в Автопрокате и как менялся её конец (ws_history: запись при каждой смене текущего периода).
 * { startAt, endAt, seenAt, changes: [{ at, from, to }] } — время ISO. seenAt — когда увидели, если внесли задним числом
 * (аренда, внесённая заранее, в истории видна только с её начала — тогда не пишем). Аренды нет — null
 */
export function wsRentStory(row, now = Date.now()) {
  if (row.kind !== 'rent') return null;
  const run = row.ended ? { from: Date.parse(row.startAt), to: Date.parse(row.endAt) } : runningRent(row.plate, now);
  if (!run) return null;
  const rows = q().hist.all(plateKey(row.plate), iso(run.from), iso(Math.min(now, run.to + DAY_MS)))
    // Соседняя аренда того же дня: её отрезок кончился до начала этой
    .filter((h) => Date.parse(h.seg_to) > run.from);
  const base = Date.parse(q().histFrom.get()?.at || '') || 0;
  const first = rows[0] ? Date.parse(rows[0].at) : null;
  const seenAt = first && first - run.from > 20 * MIN_MS && first - base > HOUR_MS && Math.abs(Date.parse(rows[0].seg_from) - run.from) <= MIN_MS ? rows[0].at : null;
  // Конец у края окна Автопроката (90, потом 180 дней) двигается вместе с окном — это не изменение срока
  const edge = (h) => [90, 180].some((n) => Math.abs(Date.parse(h.seg_to) - Date.parse(h.at) - n * DAY_MS) <= 2 * DAY_MS);
  const changes = [];
  for (let i = 1; i < rows.length; i += 1) {
    const [a, b] = [rows[i - 1], rows[i]];
    if (Math.abs(Date.parse(a.seg_to) - Date.parse(b.seg_to)) <= MIN_MS || edge(a) || edge(b)) continue;
    changes.push({ at: b.at, from: a.seg_to, to: b.seg_to });
  }
  return { startAt: iso(run.from), endAt: iso(run.to), seenAt, changes: changes.slice(-3) };
}

/* ------------------------------------------------------------ «Ошибка в Автопрокате» */

/**
 * Аренды не было, в Автопрокате запись ошибочная. row — строка списка или { plate, from, fromOpen, ended }.
 * Аренда ещё идёт — и статус «Верно: портал» (car — машина из снимка портала). Возвращает { sig, checkId }
 */
export function markWsMistake(row, staff, car = null) {
  const run = row.fromOpen ? runningRent(row.plate) : null;
  const from = run ? dayOf(run.from) : row.from;
  const sig = mistakeSig(row.plate, from);
  q().add.run(sig, plateKey(row.plate), staff.email, who(staff), new Date().toISOString());
  let checkId = null;
  if (!row.ended && car && car.portalStatus !== car.wsStatus) {
    vs.addCheck(car, 'portal', staff, NOTE);
    checkId = vs.lastCheckOf(row.plate)?.id || null;
  }
  changed();
  console.log(`Vehicle ${row.plate}: Avtoprokat rental from ${from} marked as a mistake by ${staff.email}`);
  return { sig, checkId };
}

/** «Вернуть»: отметка снята, аренда снова в списке. Проверка «Верно: портал», поставленная вместе с ней, — тоже */
export function unmarkWsMistake(sig) {
  const m = String(sig || '').includes('|wsrent|') ? q().mark.get(sig) : null;
  if (!m) return false;
  q().del.run(sig);
  const last = vs.lastCheckOf(m.plate_key);
  if (last && last.choice === 'portal' && last.note === NOTE) vs.removeCheck(last.id);
  changed();
  return true;
}

/** Отметки «Ошибка в Автопрокате» за N дней: [{ sig, plate, model, from, to, by, at }] */
export function wsMistakes(days = 30, now = Date.now()) {
  const since = iso(now - days * DAY_MS);
  const list = q().marks.all().filter((m) => m.at >= since);
  if (!list.length) return [];
  const cars = new Map(listVehicles().map((v) => [plateKey(v.plate), v]));
  const froms = list.map((m) => dayStart(m.sig.split('|')[2])).filter(Number.isFinite);
  const rents = froms.length ? wsRentsBetween(Math.min(...froms) - DAY_MS, now + DAY_MS) : [];
  return list.map((m) => {
    const from = m.sig.split('|')[2];
    const v = cars.get(m.plate_key);
    const x = rents.find((r) => plateKey(r.plate) === m.plate_key && dayOf(r.from) === from);
    return { sig: m.sig, plate: v?.plate || m.plate_key, model: v ? v.clientModel || v.model || '' : '', from, to: x ? dayOf(x.to - 1) : null, by: m.by_name || m.by_email, at: m.at };
  }).sort((a, b) => b.at.localeCompare(a.at));
}

/** Эта аренда Автопроката (машина и начало, мс) отмечена ошибкой — сверка аренд её не ждёт */
export function isWsMistake(plate, fromMs) {
  return Boolean(q().mark.get(mistakeSig(plate, dayOf(fromMs))));
}

function changed() {
  invalidateWsMissing();
  vs.invalidateStatuses();
  invalidateDeals();
  invalidateFleet();
  invalidateRentRecon();
}

/* ------------------------------------------------------------ Внести аренду */

/**
 * Аренда из Автопроката → портал. x: { vehicle, from, to (дни), startMs?, endMs?, contact: { name, phone }, sum, note }.
 * Идёт — событие «аренда» с часа выдачи до даты возврата (старая проверка «Верно: Автопрокат» больше не нужна);
 * закончилась — «прошлая аренда» с ценой sum (не знаем — цена по прайсу; free — бесплатно). Возвращает { eventId, kind, check }
 */
export function enterWsRent(x, staff, now = Date.now()) {
  const { vehicle } = x;
  const start = Number.isFinite(x.startMs) ? x.startMs : dayStart(x.from) + 12 * HOUR_MS;
  const end = Number.isFinite(x.endMs) ? x.endMs : dayStart(x.to) + 16 * HOUR_MS;
  if (start > now) throw new MissingError('rent_future');
  if (end <= start && x.to < x.from) throw new MissingError('date_order');
  const seg = { from: start, to: Math.max(end, start + HOUR_MS) };
  // Уже внесли (договор, отчёт в группе) — второй раз не вносим
  if (covers(portalRents(seg.from, Math.min(seg.to, now), now).get(vehicle.id) || [], { ...seg, to: Math.min(seg.to, now) })) throw new MissingError('in_portal');
  const name = x.contact?.name || x.contact?.phone || '';
  const base = { clientName: name, clientPhone: x.contact?.phone || '', note: x.note };
  let ev;
  let check = null;
  const kind = end <= now ? 'past' : 'rent';
  if (kind === 'past') {
    const sum = Math.round(Number(x.sum) || 0);
    ev = vs.addPastRent(vehicle, { ...base, from: x.from, to: x.to > dayOf(now) ? dayOf(now) : x.to, ...(sum > 0 ? { price: sum } : x.free ? { price: 0, reason: 'бесплатно — по ответу сотрудника' } : { priceUnknown: true }) }, staff, now);
  } else {
    // Проверка «Верно: Автопрокат» больше не нужна: аренда теперь в портале. Для «Отменить» — запоминаем её
    const last = vs.lastCheckOf(vehicle.plate);
    const chk = last && last.choice === 'ws' ? last : null;
    ev = vs.addStatusEvent(vehicle, { kind: 'rent', to: x.to, ...base }, staff, start);
    vs.setEventWa(ev.id, 'off');
    vs.markEventCorrection(ev.id);
    if (chk) {
      vs.removeCheck(chk.id);
      check = { plate_key: chk.plate_key, status: chk.status, choice: chk.choice, portal_sig: chk.portal_sig, ws_sig: chk.ws_sig, note: chk.note,
        by_email: chk.by_email, by_name: chk.by_name, at: chk.at };
    }
  }
  changed();
  return { eventId: ev.id, kind, check };
}

/** Отменить внесённую аренду: событие отменено, проверка — как была */
export function undoWsRent({ eventId, check }, staff) {
  let ok = true;
  try { vs.undoEvent(eventId, staff); } catch { ok = false; }
  if (ok && check) vs.restoreCheck(check);
  changed();
  return ok;
}
