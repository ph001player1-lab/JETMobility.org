/**
 * ============================================================================
 * Карточки: бронь (Б-0431), аренда (А-0412), сервис (С-0077)
 * ============================================================================
 * Каждая бронь, аренда и ремонт техники — своя карточка со сквозным номером
 * (свой счётчик у каждого вида): даты, клиент, откуда взялась, шаги, договор
 * и документы, деньги, история, ошибки. Руками карточки не заполняют — их
 * собирают из того, что уже есть в портале:
 *   — события статусов портала и «＋ Операция» (выдача, бронь, возврат, замена);
 *   — отчёты рабочей группы WhatsApp (выдача, продление, оплата, возврат, замена, бронь);
 *   — ремонт из карточки техники (журнал изменений «Парка»).
 * Хранится только «паспорт» карточки: номер, откуда она (первое событие) и выбор
 * при замене техники. Статусы, календарь, сайт и боты считаются как раньше.
 *
 * Замена техники посреди аренды — на выбор (в карточке аренды или в «＋ Операция»):
 *   continue — та же аренда продолжается на новой технике (одна карточка у обеих машин);
 *   new      — новая аренда со своим номером (ссылки «замена: из А-… / на А-…»).
 *
 * Ошибки — у своей карточки (прошлой, текущей или будущей): пересечение дат
 * (с какой карточкой), срок прошёл, бронь не выдана, нет клиента, возврат не
 * отмечен, нет акта возврата, долг по договору (суммы — тем, кому открыты оплаты).
 *
 *   GET  /api/staff/deals?vehicleId=        — карточки техники (было, сейчас, впереди)
 *   GET  /api/staff/deal?id= | ?no=А-0412   — карточка целиком
 *   GET  /api/staff/deals/find?q=           — поиск: номер, клиент, телефон, госномер
 *   POST /api/staff/deal/swap { id, mode }  — замена: та же аренда или новая
 * ============================================================================
 */
import { digits, addDaysIso, bangkokDay as dayOf } from './util.js';
import * as db from './db.js';
import { HttpError, sendJson, readJson } from './http.js';
import { can, canFixDeals, canDeleteDeals } from './roles.js';
import { statusHistories, cancelledBookings } from './vehicleStatus.js';
import { listVehicles, getVehicle } from './fleetStore.js';
import { isSold } from './sold.js';
import { plateKey, portalSnapshotNow, invalidateFleet } from './fleet.js';
import { contractFor, contractById, contractDocs } from './documents.js';
import { vehiclePayments } from './vehiclePay.js';
import { clientByContact } from './crm.js';
import { todayIso } from './dates.js';
import { cardAgent, refsOf, markOf, setMark, clearMark, agentsList, canSetAgent, canRemoveAgent, setDealResolver } from './agentMarks.js';
import { opsRights, bookingCalcOf } from './opsRegistry.js';
import { rentEndMs, isOverdue } from './rentRules.js';
import { bookingExtras } from './bookingExtras.js';
import { hiddenRefs, deletesOfPlate } from './statusHidden.js';
import { RENT_CATEGORIES } from './payCategories.js';
import { repairCostOf, costDays, COST_CATEGORY } from './repairCosts.js';

const DAY_MS = 86400000;
const CACHE_MS = 20 * 1000;
export const DEAL_KINDS = ['rent', 'booking', 'service'];
const SWAP_MODES = ['continue', 'new'];
// Прошлые ошибки «бронь не выдана» — только свежие (старые отчёты группы без пары не шумят)
const MISSED_DAYS = 14;

let Q = null;
// Запросы к таблицам других модулей (op_drafts, expenses) — при первом вызове, когда они уже созданы
const qq = () => Q || (Q = {
  rows: db.raw.prepare('SELECT * FROM deal_cards'),
  ins: db.raw.prepare('INSERT INTO deal_cards (kind, num, origin, plate_key, start_at, swap_mode, swap_by, swap_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
  setNum: db.raw.prepare('UPDATE deal_cards SET num = ? WHERE id = ?'),
  max: db.raw.prepare('SELECT COALESCE(MAX(num), 0) n FROM deal_cards WHERE kind = ?'),
  setSwap: db.raw.prepare('UPDATE deal_cards SET swap_mode = ?, swap_by = ?, swap_at = ? WHERE id = ?'),
  byOrigin: db.raw.prepare('SELECT * FROM deal_cards WHERE origin = ?'),
  repairs: db.raw.prepare(`SELECT id, at, by, plate, details FROM fleet_log WHERE action = 'update' AND instr(details, '"repair"') > 0 ORDER BY id`),
  undoneReserves: db.raw.prepare("SELECT * FROM vehicle_events WHERE kind = 'reserve' AND undone_at IS NOT NULL ORDER BY at"),
  serviceNotes: db.raw.prepare("SELECT * FROM vehicle_events WHERE kind IN ('service', 'free') AND undone_at IS NULL ORDER BY at"),
  op: db.raw.prepare('SELECT id, form, state, state_at, state_by, state_reason, state_info FROM op_drafts WHERE id = ?'),
  // Отметки «Бесплатно» (сверка аренд, rentRecon.js): аренда портала — ключ d<номер карточки>
  frees: db.raw.prepare('SELECT rental_key FROM rent_free')
});

const dayStart = (iso) => Date.parse(`${iso}T00:00:00+07:00`);
const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);
const parse = (text, fallback = null) => { try { return JSON.parse(text || 'null') ?? fallback; } catch { return fallback; } };
const phoneTail = (s) => digits(s).slice(-9);
const normName = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const clientOf = (c) => {
  if (!c) return null;
  const name = String(c.name || '').trim();
  const phone = String(c.phone || '').trim();
  return name || phone ? { name, phone } : null;
};

/* ------------------------------------------------------------------ Сбор */

/** Происхождение карточки брони. Клиент вернётся на эту же машину (part) — отдельная часть того же отчёта */
const bookingOrigin = (b, key) => `booking:${b.src}:${b.ref}:${key}${b.part ? `:${b.part}` : ''}`;

/** Все брони, аренды и ремонты из хронологии техники — «эпизоды» (у каждого своё происхождение) */
function collect(now) {
  const hist = statusHistories(now);
  const vehicles = listVehicles().filter((v) => !isSold(v.plate));
  const byKey = new Map();
  for (const v of vehicles) { const k = plateKey(v.plate); if (k) byKey.set(k, v); }
  const eps = [];

  for (const [key, h] of hist) {
    const v = byKey.get(key);
    if (!v) continue;
    const rents = [...h.rents, ...(h.rent ? [{ ...h.rent, end: null }] : [])];
    for (const r of rents) {
      if (!r.opener) continue;
      eps.push({
        kind: 'rent', origin: `rent:${r.src}:${r.ref}:${key}`, key, v, start: r.start, end: r.end ?? null, until: r.until || null,
        src: r.src, ref: r.ref, client: clientOf(r.client || r.contact), docId: r.docId || null, fixed: Boolean(r.fixed),
        opener: r.opener, steps: r.steps || [r.opener], closedBy: r.closedBy || null,
        bookingOrigins: (r.bookings || []).map((b) => bookingOrigin(b, key)),
        // «＋ Прошлая аренда»: цена, причина, кто внёс
        past: r.past || null
      });
    }
    for (const b of h.allBookings || []) {
      eps.push({
        kind: 'booking', origin: bookingOrigin(b, key), part: b.part || null, key, v, start: b.at, from: b.from, to: b.to, src: b.src, ref: b.ref,
        client: clientOf(b.client || b.contact), docId: b.docId || null, fixed: Boolean(b.fixed), by: b.by || null, opId: b.opId || null, note: b.note || null,
        dups: b.dups || [], issued: b.issued ? { ts: b.issued.ts, origin: `rent:${b.issued.src}:${b.issued.ref}:${key}` } : null,
        same: Boolean(b.same), noDates: Boolean(b.noDates), swapWait: b.swapWait || null,
        // «✖ Отменить бронь» (bookingCancel.js): причина-код и комментарий
        cancelled: b.cancelled ? { ts: b.cancelled.ts, by: b.cancelled.by, reason: b.cancelled.comment || null, code: b.cancelled.code } : null
      });
    }
  }

  // Брони портала, снятые отменой операции — «отменена» (с причиной-кодом, если выбрали); выдачей по договору — «выдана»
  const cancels = cancelledBookings();
  for (const e of qq().undoneReserves.all()) {
    const v = byKey.get(e.plate_key);
    if (!v) continue;
    const op = e.op_id ? qq().op.get(e.op_id) : null;
    const info = parse(op?.state_info, {}) || {};
    const issuedDoc = op?.state === 'issued' ? Number(info.docId) || null : null;
    eps.push({
      kind: 'booking', origin: `booking:portal:${e.id}:${e.plate_key}`, key: e.plate_key, v, start: Date.parse(e.at), from: e.date_from, to: e.date_to || e.date_from,
      src: 'portal', ref: e.id, client: clientOf({ name: e.client_name, phone: e.client_phone }), docId: e.doc_id || null, fixed: Boolean(e.edited_at),
      by: e.by_name || e.by_email || null, opId: e.op_id || null, note: e.note || null,
      issued: issuedDoc ? { ts: Date.parse(op.state_at || e.undone_at), docId: issuedDoc, origin: null } : null,
      cancelled: issuedDoc ? null : (() => {
        const cx = cancels.get(`portal:${e.id}`);
        return { ts: Date.parse(e.undone_at), by: op?.state_by || e.undone_by || null, reason: cx ? cx.comment : op?.state_reason || null, code: cx?.code || null };
      })()
    });
  }

  // Ремонт: «в ремонте» в карточке техники (журнал «Парка») — от входа до выхода.
  // Удалённые админом (ремонт поставили по ошибке) — их записи журнала не считаем
  const open = new Map();
  const notes = qq().serviceNotes.all();
  const hidden = hiddenRefs();
  for (const r of qq().repairs.all()) {
    if (hidden.has(`log:${r.id}`)) continue;
    const m = /^(\S+)\s*→\s*(\S+)$/.exec(String(parse(r.details, {})?.repair || ''));
    const key = plateKey(r.plate);
    const v = byKey.get(key);
    if (!m || !v) continue;
    const ts = Date.parse(r.at);
    if (m[2] === 'in_repair' && !open.has(key)) {
      const ep = { kind: 'service', origin: `service:log:${r.id}:${key}`, key, v, start: ts, end: null, by: r.by, steps: [{ kind: 'repair_in', ts, by: r.by }], logIds: [r.id] };
      open.set(key, ep);
      eps.push(ep);
    } else if (m[1] === 'in_repair' && m[2] !== 'in_repair') {
      const ep = open.get(key) || (() => {
        // Ремонт начался до журнала (перенос из таблицы) — начало неизвестно
        const x = { kind: 'service', origin: `service:card:${key}:${v.id}`, key, v, start: null, end: null, steps: [], logIds: [] };
        eps.push(x);
        return x;
      })();
      ep.end = ts;
      ep.logIds.push(r.id);
      ep.steps.push({ kind: 'repair_out', ts, by: r.by });
      open.delete(key);
    }
  }
  for (const [key, v] of byKey) {
    if (v.repair === 'in_repair' && !open.has(key) && !eps.some((e) => e.origin === `service:card:${key}:${v.id}`)) {
      eps.push({ kind: 'service', origin: `service:card:${key}:${v.id}`, key, v, start: null, end: null, steps: [], logIds: [] });
    }
  }
  // Что делали в ремонте: записки статусов «в ремонт» / «из ремонта»
  for (const ep of eps) {
    if (ep.kind !== 'service') continue;
    const a = (ep.start ?? 0) - 60000;
    const b = (ep.end ?? now) + 60000;
    for (const e of notes) {
      const ts = Date.parse(e.at);
      if (e.plate_key !== ep.key || ts < a || ts > b || !e.note) continue;
      ep.steps.push({ kind: e.kind === 'service' ? 'p_service' : 'p_free', ts, by: e.by_name || e.by_email, note: e.note, src: 'portal', ref: e.id, opId: e.op_id || null });
      if (e.kind === 'service' && !ep.what) ep.what = e.note;
    }
    ep.steps.sort((x, y) => x.ts - y.ts);
  }

  // Бронь, выданная договором, → аренда по этому договору
  for (const b of eps) {
    if (b.kind !== 'booking' || !b.issued?.docId) continue;
    const r = eps.find((x) => x.kind === 'rent' && x.docId === b.issued.docId && x.start >= (b.start ?? 0) - DAY_MS);
    if (r) { b.issued.origin = r.origin; r.bookingOrigins.push(b.origin); }
  }

  // Бронь на несколько машин подряд одним отчётом («3114 до 01.12, дальше 2474», оплата одна) — одна карточка брони
  const refsOf = (b) => [b, ...(b.dups || [])].filter((x) => x.src === 'group').map((x) => String(x.ref));
  for (const b of eps) {
    if (b.kind !== 'booking' || !b.same) continue;
    const mine = new Set(refsOf(b));
    const before = eps.filter((a) => a !== b && a.kind === 'booking' && (a.key !== b.key || b.part) && a.to <= b.from && addDaysIso(a.to, 1) >= b.from && refsOf(a).some((x) => mine.has(x)));
    // Все дни совпали — брони могли бы сослаться друг на друга по кругу
    let up = before.length === 1 ? before[0] : null;
    while (up && up !== b) up = up.joins;
    if (before.length === 1 && !up) b.joins = before[0];
  }

  // Продление или новая дата в портале во время аренды — новое событие «аренда» закрывает прежнее.
  // Тот же договор, тот же клиент (или без клиента) — это та же аренда: часть той же карточки
  const closedByEvent = new Map();
  for (const a of eps) if (a.kind === 'rent' && a.closedBy?.kind === 'p_rent') closedByEvent.set(`${a.key}:${a.closedBy.ref}`, a);
  for (const b of eps) {
    if (b.kind !== 'rent' || b.opener.kind !== 'p_rent') continue;
    const a = closedByEvent.get(`${b.key}:${b.opener.ref}`);
    if (a && sameRental(a, b)) b.extends = a;
  }

  // Замена посреди аренды: старую аренду закрыла та же замена, что открыла новую
  const closedByRef = new Map();
  for (const a of eps) {
    if (a.kind !== 'rent' || !a.closedBy) continue;
    if (a.closedBy.kind === 'changed') closedByRef.set(`g:${a.closedBy.ref}:${a.closedBy.ts}`, a);
    if (a.closedBy.kind === 'p_free' && a.closedBy.opId) closedByRef.set(`op:${a.closedBy.opId}`, a);
  }
  for (const b of eps) {
    if (b.kind !== 'rent') continue;
    const o = b.opener;
    const a = o.kind === 'changed' && o.role === 'to' ? closedByRef.get(`g:${o.ref}:${o.ts}`)
      : o.kind === 'p_rent' && o.opId ? closedByRef.get(`op:${o.opId}`) : null;
    if (a && a !== b && a.key !== b.key) { b.swapFrom = a; a.swapTo = b; }
  }
  return eps;
}

/** Та же аренда: тот же договор, продление из «＋ Операция» или тот же клиент (у новой записи клиента нет — тоже она) */
function sameRental(a, b) {
  if (a.docId && b.docId) return a.docId === b.docId;
  if (/^Extension\b/.test(String(b.opener.note || ''))) return true;
  if (!b.client || !a.client) return true;
  const pa = phoneTail(a.client.phone);
  const pb = phoneTail(b.client.phone);
  if (pa && pb) return pa === pb;
  return normName(a.client.name) === normName(b.client.name);
}

/** Записи аренды из хронологии (statusHistories): b продолжает a — та же аренда того же клиента */
export const sameRent = (a, b) => sameRental({ docId: a.docId, client: clientOf(a.client || a.contact) }, { docId: b.docId, client: clientOf(b.client || b.contact), opener: b.opener });

/** Паспорта карточек: новым эпизодам — номер по порядку (старые — по дате начала) */
function sync(eps) {
  const rows = new Map(qq().rows.all().map((r) => [r.origin, r]));
  const fresh = eps.filter((e) => !rows.has(e.origin)).sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
  // Замена «новой арендой», а номера ещё нет (раньше была «та же аренда»)
  const needNum = eps.filter((e) => e.kind === 'rent' && e.swapFrom && rows.get(e.origin)?.swap_mode === 'new' && rows.get(e.origin)?.num == null);
  if (!fresh.length && !needNum.length) return rows;
  const now = new Date().toISOString();
  db.raw.exec('BEGIN');
  try {
    const next = Object.fromEntries(DEAL_KINDS.map((k) => [k, qq().max.get(k).n]));
    for (const e of fresh) {
      // Аренда после замены — по умолчанию та же аренда (без своего номера); продление — всегда часть аренды
      const merged = (e.kind === 'rent' && (e.swapFrom || e.extends)) || e.joins;
      const num = merged ? null : ++next[e.kind];
      const info = qq().ins.run(e.kind, num, e.origin, e.key, iso(e.start), null, null, null, now);
      rows.set(e.origin, { id: Number(info.lastInsertRowid), kind: e.kind, num, origin: e.origin, swap_mode: null });
    }
    for (const e of needNum) {
      const r = rows.get(e.origin);
      r.num = ++next.rent;
      qq().setNum.run(r.num, r.id);
    }
    db.raw.exec('COMMIT');
  } catch (err) {
    db.raw.exec('ROLLBACK');
    throw err;
  }
  return rows;
}

let cache = null;
export const invalidateDeals = () => { cache = null; };

/** Все карточки: Map(id → карточка), по технике, по номеру */
function build(now = Date.now()) {
  const hist = statusHistories(now);
  const snap = portalSnapshotNow();
  if (cache && cache.hist === hist && cache.snap === snap && now - cache.at < CACHE_MS) return cache.value;
  const eps = collect(now);
  const rows = sync(eps);
  for (const e of eps) {
    const r = rows.get(e.origin);
    e.id = r.id;
    e.num = r.num;
    e.swapMode = r.swap_mode === 'new' ? 'new' : 'continue';
  }
  const byOrigin = new Map(eps.map((e) => [e.origin, e]));
  // Аренда после замены «той же арендой» — часть карточки прежней аренды
  const rootOf = (e) => {
    let x = e;
    while (x.joins) x = x.joins;
    while (x.kind === 'rent' && (x.extends || (x.swapFrom && x.swapMode === 'continue'))) x = x.extends || x.swapFrom;
    return x;
  };
  const cards = new Map();
  for (const e of [...eps].sort((a, b) => (a.start ?? 0) - (b.start ?? 0) || (a.joins ? 1 : 0) - (b.joins ? 1 : 0) || String(a.from || '').localeCompare(String(b.from || '')))) {
    const root = rootOf(e);
    let c = cards.get(root.id);
    if (!c) { c = { id: root.id, kind: e.kind, num: root.num, parts: [] }; cards.set(root.id, c); }
    c.parts.push(e);
    e.card = c;
  }
  const today = dayOf(now);
  for (const c of cards.values()) shape(c, { today, now, byOrigin });
  wsDates(cards, snap, now);
  checkWs(cards, snap);
  bookingVsWs(cards, snap);
  overlaps(cards, today);
  for (const c of cards.values()) problems(c, { today, now });

  const byVehicle = new Map();
  for (const c of cards.values()) {
    for (const vid of new Set(c.parts.map((p) => p.v.id))) {
      if (!byVehicle.has(vid)) byVehicle.set(vid, []);
      byVehicle.get(vid).push(c);
    }
  }
  const value = { cards, byVehicle, at: now };
  cache = { hist, snap, at: now, value };
  return value;
}

/** Поля карточки из её частей: даты, клиент, состояние, связи */
function shape(c, { today, now, byOrigin }) {
  const first = c.parts[0];
  const last = c.parts[c.parts.length - 1];
  c.vehicleId = last.v.id;
  c.client = last.client || c.parts.map((p) => p.client).find(Boolean) || null;
  c.docId = last.docId || c.parts.map((p) => p.docId).find(Boolean) || null;
  c.start = first.start;
  if (c.kind === 'rent') {
    c.end = last.end;
    c.until = last.until;
    c.open = last.end === null;
    // Конец по плану — последний день в расчётный час (или время из договора); «просрочено» — через 30 минут после.
    // Дни просрочки — каждый начатый день после срока
    c.planEnd = c.open && c.until ? rentEndMs(c.until, c.docId) : null;
    c.overdueDays = c.open && isOverdue(c.planEnd, now) ? Math.max(1, Math.ceil((now - c.planEnd) / DAY_MS)) : 0;
    const swappedOut = last.swapTo && last.swapTo.swapMode === 'new' ? last.swapTo : null;
    c.state = c.open ? (c.overdueDays ? 'overdue' : 'active') : swappedOut ? 'swapped' : 'closed';
    c.swapFrom = first.swapFrom && first.swapMode === 'new' ? first.swapFrom : null;
    c.swapTo = swappedOut;
    c.bookings = c.parts.flatMap((p) => p.bookingOrigins).map((o) => byOrigin.get(o)).filter(Boolean);
    // Аренду закрыла следующая выдача, а не возврат — возврат не отметили
    c.noReturn = !c.open && ['issue', 'p_rent'].includes(last.closedBy?.kind) && !swappedOut;
  } else if (c.kind === 'booking') {
    // Бронь на две машины подряд: срок — весь, состояние — по машине, которую ещё не выдали (выдали обе — по последней)
    const cur = c.parts.find((p) => !p.cancelled && !p.issued) || last;
    const given = c.parts.map((p) => p.issued?.origin).find(Boolean);
    c.from = first.from;
    c.to = last.to;
    c.due = cur.from;
    c.issuedTo = given ? byOrigin.get(given) || null : null;
    // Дат в отчёте нет: неделю ждём ответа автора — «впереди»; не ответили — как обычная не выданная бронь
    c.noDates = Boolean(cur.noDates && !cur.cancelled && !cur.issued);
    // Пересадка по плану, отчёта нет: о ней спрашивает Аналитик, «не выдана» тут не причина закрывать бронь
    c.swapWait = !cur.cancelled && !cur.issued ? cur.swapWait || null : null;
    const waits = c.noDates && now - cur.start < 7 * DAY_MS;
    c.state = cur.cancelled ? 'cancelled' : cur.issued ? 'issued' : waits ? 'planned' : cur.to < today ? 'missed' : cur.from <= today ? 'waiting' : 'planned';
    c.end = cur.cancelled ? cur.cancelled.ts : cur.issued ? first.issued?.ts ?? cur.issued.ts : null;
  } else {
    c.end = last.end;
    c.open = last.end === null;
    c.state = c.open ? 'active' : 'done';
    c.what = c.parts.map((p) => p.what).find(Boolean) || '';
    // Идёт: «ремонт до» из карточки техники (лента, окно карточки)
    c.until = c.open ? last.v.repairUntil || null : null;
  }
  // Время на технике: для ленты дат (у каждой части — своя техника)
  for (const p of c.parts) p.span = spanOf(c, p, now);
  c.from = c.from || dayOf(c.parts[0].span.from);
}

/** С какого по какое карточка занимает технику (для ленты дат) */
function spanOf(c, p, now) {
  if (c.kind === 'booking') return { from: dayStart(p.from), to: dayStart(p.to) + DAY_MS };
  if (c.kind === 'service') {
    const end = p.end ?? now;
    // Идёт: до конца дня «ремонт до» (карточка техники); дата прошла или её нет — до сейчас
    const planned = p.end === null && p.v.repairUntil ? dayStart(p.v.repairUntil) + DAY_MS : end;
    return { from: p.start ?? end - DAY_MS, to: Math.max(planned, end, (p.start ?? end) + 3600000) };
  }
  if (p.end !== null) return { from: p.start, to: Math.max(p.end, p.start + 3600000) };
  // Идёт: до конца дня возврата; срок прошёл — до сейчас
  const planned = p.until ? dayStart(p.until) + DAY_MS : now;
  return { from: p.start, to: Math.max(planned, now, p.start + 3600000) };
}

/**
 * В Автопрокате аренда длиннее, чем в портале (там продлили, в портал продление не внесли) — как в статусе техники:
 * проверили «Верно: Автопрокат» — срок карточки до конца аренды в WS (просрочка — от него), строка «продлён (проверено)»;
 * ещё не проверили — до конца аренды в WS это не просрочка, «внесите продление»
 */
function wsDates(cards, snap, now) {
  if (!snap) return;
  const cars = new Map(snap.cars.map((car) => [car.vehicleId, car]));
  for (const c of cards.values()) {
    if (c.kind !== 'rent' || !c.open) continue;
    const p = c.parts[c.parts.length - 1];
    const car = cars.get(p.v.id);
    const dc = car?.dateCheck;
    const wsEnd = dc?.kind === 'ws_longer' ? Date.parse(dc.wsEnd) : NaN;
    if (!Number.isFinite(wsEnd)) continue;
    // Та же аренда, что в статусе техники (текущая аренда портала)
    const rent = (car.plan || []).find((x) => x.kind === 'rent');
    if (!rent || rent.src !== p.src || String(rent.ref) !== String(p.ref)) continue;
    // «Верно: портал» — срок по порталу, просрочка остаётся
    const checked = car.source?.kind === 'check' && car.source.choice === 'ws';
    if (!checked && !car.needsCheck) continue;
    c.wsExtended = { until: dc.wsUntil, portalUntil: c.until || dc.portalUntil, checked };
    if (checked) {
      c.until = dc.wsUntil;
      c.planEnd = wsEnd;
      p.span = { from: p.span.from, to: Math.max(p.span.to, dayStart(dc.wsUntil) + DAY_MS) };
    }
    c.overdueDays = isOverdue(wsEnd, now) ? Math.max(1, Math.ceil((now - wsEnd) / DAY_MS)) : 0;
    c.state = c.overdueDays ? 'overdue' : 'active';
  }
}

/** «Верно: WS» — запись портала, которую проверка не учитывает (в занятости её нет) */
function checkWs(cards, snap) {
  if (!snap) return;
  const plans = new Map(snap.cars.map((car) => [car.vehicleId, new Set((car.plan || []).map((x) => `${x.kind}:${x.src}:${x.ref}:${x.part || ''}`))]));
  for (const c of cards.values()) {
    const p = c.parts[c.parts.length - 1];
    const live = (c.kind === 'rent' && c.open) || (c.kind === 'booking' && ['planned', 'waiting'].includes(c.state));
    const plan = plans.get(p.v.id);
    if (!live || !plan) continue;
    const k = `${c.kind === 'rent' ? 'rent' : 'reserve'}:${p.src}:${p.ref}:${p.part || ''}`;
    if (!plan.has(k)) c.wsOverride = true;
  }
}

/**
 * Бронь (впереди или сегодня) и статус техники: в Автопрокате у неё другие даты (wsDates — «Верно: Автопрокат» / «Верно: портал»)
 * и ремонт с датой «до» на те же дни (repairClash) — как в «Сейчас и впереди»
 */
function bookingVsWs(cards, snap) {
  if (!snap) return;
  const cars = new Map(snap.cars.map((car) => [car.vehicleId, car]));
  for (const c of cards.values()) {
    if (c.kind !== 'booking' || !['planned', 'waiting'].includes(c.state)) continue;
    for (const p of c.parts) {
      const car = cars.get(p.v.id);
      const plan = car?.plan || [];
      const i = plan.findIndex((x) => x.kind === 'reserve' && x.src === p.src && String(x.ref) === String(p.ref) && (x.part || null) === (p.part || null));
      if (i < 0) continue;
      if (plan[i].wsDates && !c.wsDates) { c.wsDates = plan[i].wsDates; c.wsPart = p; }
      const pair = (car.conflicts || []).find((x) => x.includes(i) && plan[x[0] === i ? x[1] : x[0]]?.kind === 'service');
      if (pair && !c.repairClash) c.repairClash = { until: plan[pair[0] === i ? pair[1] : pair[0]].to };
    }
  }
}

/** Пересечения: брони и аренда одной техники на одни дни (день смены — не пересечение) */
function overlaps(cards, today) {
  const byVeh = new Map();
  for (const c of cards.values()) {
    if (c.wsOverride) continue;
    const p = c.parts[c.parts.length - 1];
    const add = (part, range) => {
      if (!byVeh.has(part.v.id)) byVeh.set(part.v.id, []);
      byVeh.get(part.v.id).push({ c, range });
    };
    if (c.kind === 'rent' && c.open) add(p, [dayOf(p.start), c.until || '9999-12-31']);
    // Бронь на две машины подряд: у каждой — свои дни
    if (c.kind === 'booking' && ['planned', 'waiting'].includes(c.state)) for (const x of c.parts) if (!x.issued && !x.noDates && !x.cancelled) add(x, [x.from, x.to]);
  }
  for (const list of byVeh.values()) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        // Как в «Сейчас и впереди»: день возврата и выдачи — не пересечение
        const [af, at] = list[i].range;
        const [bf, bt] = list[j].range;
        if (!(af < bt && bf < at)) continue;
        (list[i].c.overlaps ||= []).push(list[j].c);
        (list[j].c.overlaps ||= []).push(list[i].c);
      }
    }
  }
}

/** Ошибки и предупреждения карточки (без денег: долг считается в деньгах) */
function problems(c, { today, now }) {
  const out = [];
  const live = (c.kind === 'rent' && c.open) || (c.kind === 'booking' && ['planned', 'waiting'].includes(c.state)) || (c.kind === 'service' && c.open);
  for (const o of c.overlaps || []) out.push({ level: 'bad', code: 'overlap', with: o.id });
  if (c.kind === 'rent' && c.overdueDays) out.push({ level: 'bad', code: 'overdue', days: c.overdueDays });
  if (c.kind === 'booking' && c.state === 'waiting' && c.due < today) out.push({ level: 'bad', code: 'not_issued', since: c.due });
  if (c.kind === 'booking' && c.state === 'missed' && dayStart(c.to) > now - MISSED_DAYS * DAY_MS) out.push({ level: 'warn', code: 'missed' });
  if (c.kind === 'booking' && c.noDates) out.push({ level: 'warn', code: 'no_dates' });
  if (live && c.kind !== 'service' && !c.client && !c.docId) out.push({ level: 'warn', code: 'no_client' });
  if (c.kind === 'rent' && c.noReturn) out.push({ level: 'warn', code: 'no_return' });
  if (c.wsOverride) out.push({ level: 'info', code: 'ws_override' });
  if (c.repairClash) out.push({ level: 'bad', code: 'repair_overlap', until: c.repairClash.until });
  if (c.wsDates) {
    const x = c.wsDates;
    out.push({ level: x.checked ? 'info' : 'warn', code: 'ws_dates', from: c.wsPart?.from || c.from, to: c.wsPart?.to || c.to, wsFrom: x.from, wsTo: x.to, seen: x.seen, checked: x.checked || null });
  }
  if (c.wsExtended) {
    const x = c.wsExtended;
    out.push({ level: x.checked ? 'info' : 'warn', code: 'ws_extended', until: x.until, portalUntil: x.portalUntil, checked: x.checked });
  }
  c.problems = out;
}

/* ----------------------------------------------------------- Деньги */

/** Соседние ремонты этой машины: { nextStart, prevEnd } (null — не было) */
function repairsAround(parts, p) {
  const others = parts.filter((x) => x.c.kind === 'service' && x.p !== p && x.p.start != null).map((x) => x.p);
  const later = others.filter((x) => x.start > p.start).map((x) => x.start);
  const before = others.filter((x) => x.start < p.start && x.end != null).map((x) => x.end);
  return { nextStart: later.length ? Math.min(...later) : null, prevEnd: before.length ? Math.max(...before) : null };
}

/** Ремонт карточки для затрат: { cardId, num, vehicle, start, end|null, nextStart|null, prevEnd|null } */
function repairOfCard(c, byVehicle) {
  const p = c.parts[c.parts.length - 1];
  const parts = (byVehicle.get(p.v.id) || []).flatMap((x) => x.parts.filter((y) => y.v.id === p.v.id).map((y) => ({ c: x, p: y })));
  return { cardId: c.id, num: c.num, vehicle: p.v, start: c.start ?? null, end: c.end ?? null, ...repairsAround(parts, p) };
}

/** Ремонты (карточки «Сервис»), которые закончились в [fromMs, toMs], старые сверху — «были ли затраты?» */
export function repairsEnded(fromMs, toMs, now = Date.now()) {
  const { cards, byVehicle } = build(now);
  return [...cards.values()].filter((c) => c.kind === 'service' && c.end != null && c.end >= fromMs && c.end <= toMs)
    .sort((a, b) => a.end - b.end).map((c) => repairOfCard(c, byVehicle));
}

/** Сроки ремонтов машины: [{ start, end|null }] — расход после конца ремонта вероятнее не её (analystMoney.js) */
export function repairSpans(vehicleId, now = Date.now()) {
  return (build(now).byVehicle.get(Number(vehicleId)) || []).filter((c) => c.kind === 'service' && c.start != null)
    .map((c) => ({ start: c.start, end: c.end ?? null }));
}

/** Деньги техники → по карточкам: по операции, событию, договору, отчёту группы, иначе по времени */
function moneyByCard(vehicle, cards, now) {
  const parts = cards.flatMap((c) => c.parts.filter((p) => p.v.id === vehicle.id).map((p) => ({ c, p })));
  const out = new Map(cards.map((c) => [c.id, []]));
  const inSteps = (p, f) => (p.steps || []).some(f) || (p.closedBy && f(p.closedBy));
  for (const item of vehiclePayments(vehicle)) {
    // Бухгалтер могла внести деньги раньше или позже, чем сотрудник оформил бронь, — смотрим на время операции
    const t = Date.parse(item.dealAt || item.at);
    let hit = null;
    if (item.src === 'expense') {
      hit = parts.find(({ c, p }) => c.kind === 'service' && t >= (p.span.from - DAY_MS) && t <= (p.end ?? now) + 2 * DAY_MS);
      // Ремонт и запчасти — по дню расхода (бухгалтер вносит позже), как в строке «Затраты» карточки ремонта
      if (item.category === COST_CATEGORY && item.day) {
        hit = parts.find(({ c, p }) => {
          if (c.kind !== 'service' || p.start == null) return false;
          const near = repairsAround(parts, p);
          const d = costDays(p.start, p.end, near.nextStart, now, near.prevEnd);
          return item.day >= d.from && item.day <= d.to;
        }) || hit;
      }
    } else {
      hit = parts.find(({ c, p }) => (item.opId && (p.opId === item.opId || inSteps(p, (s) => s.opId === item.opId)))
        || (item.eventId && p.src === 'portal' && (p.ref === item.eventId || inSteps(p, (s) => s.src === 'portal' && s.ref === item.eventId)))
        || (item.messageId && ((p.src === 'group' && p.ref === item.messageId) || inSteps(p, (s) => s.src === 'group' && s.ref === item.messageId)))
        || (item.contractId && c.kind === 'rent' && c.docId === item.contractId));
      // Деньги за дни на этой машине пришли с отчётом о выдаче первой: карточка той же аренды (или брони, если ещё не пересел)
      if (!hit && item.later) {
        const has = (p) => inSteps(p, (s) => s.src === 'group' && s.ref === item.messageId) || [p, ...(p.dups || [])].some((x) => x.src === 'group' && x.ref === item.messageId);
        hit = parts.find(({ c }) => c.kind === 'rent' && c.parts.some(has)) || parts.find(({ c }) => c.kind === 'booking' && c.parts.some(has)) || null;
        if (!hit) continue;
      }
      if (!hit) {
        const booking = ['booking', 'booking_refund'].includes(item.kind);
        // Возврат залога и оплата продления приходят и позже (бухгалтер внёс на следующий день): до 3 дней после
        // конца аренды, пока на машине не началась следующая аренда (решение владельца 16.12, деньги как факты)
        const late = (item.category === 'deposit' && item.thb < 0) || item.kind === 'extension' || item.category === 'extension';
        const nextStarted = (p) => parts.some(({ c: c2, p: p2 }) => c2.kind === 'rent' && p2 !== p && p2.start > p.end && p2.start <= t);
        const after = (p) => p.end != null && t > p.end && t <= p.end + 3 * DAY_MS && !nextStarted(p);
        const fits = parts.filter(({ c, p }) => (booking ? c.kind === 'booking' : c.kind === 'rent')
          && (booking ? t >= p.start - 3600000 && t <= (c.end ?? p.span.to) + DAY_MS
            : t >= p.start - 6 * 3600000 && (t <= (p.end ?? now) + 18 * 3600000 || (late && after(p)))));
        // Несколько подходят (возврат и выдача в один день) — та, что началась ближе к оплате
        hit = fits.sort((a, b) => Math.abs(t - a.p.start) - Math.abs(t - b.p.start))[0] || null;
      }
    }
    if (hit) out.get(hit.c.id).push(item);
  }
  return out;
}

/** Итоги денег карточки: пришло, ушло, залог, сумма и долг по договору, бронь — сумма и предоплата */
function moneySum(c, items, contract, bookingTotal) {
  // Одни и те же деньги в отчёте группы и у бухгалтера — один раз: приход по отчёту, возврат залога по записи бухгалтера
  // Сдача, которой в записи прихода уже нет ('net'), — второй раз не вычитаем
  const counted = items.filter((x) => !x.twin?.counted && x.change !== 'net');
  const sum = (f) => Math.round(counted.filter(f).reduce((s, x) => s + x.thb, 0));
  const m = {
    in: sum((x) => x.thb > 0), out: -sum((x) => x.thb < 0),
    depositIn: sum((x) => x.thb > 0 && x.category === 'deposit'), depositOut: -sum((x) => x.thb < 0 && x.category === 'deposit'),
    expenses: -sum((x) => x.src === 'expense' && !x.change)
  };
  if (c.kind === 'booking') {
    m.total = bookingTotal || null;
    m.prepaid = sum((x) => ['booking', 'booking_refund'].includes(x.kind) || (x.src === 'group' && x.kind === 'booking'));
  }
  if (c.kind === 'rent' && contract) {
    const d = contract.data || {};
    m.total = Number(d.total) || null;
    m.deposit = Number(d.deposit) || null;
    m.discount = d.baseTotal && d.total && d.baseTotal > d.total ? Math.round(d.baseTotal - d.total) : null;
    // Долг по договору: сумма минус оплаты аренды по договору и предоплата брони (если её платили не по договору).
    // Договор из отчёта группы (выдан не в портале): деньги записаны отчётами группы, а не по договору — долг не считаем
    if (m.total && !(d.source === 'group' && !contract.issued)) {
      // Приход бухгалтера о той же выдаче, брони или продлении (viaIssue) — не вторая оплата
      const byContract = items.filter((x) => x.src === 'portal' && x.contractId === contract.id && x.category === 'rent' && x.thb > 0 && !x.viaIssue);
      const prepaidOutside = byContract.some((x) => x.kind === 'booking') ? 0 : Number(d.prepaid) || 0;
      const paid = byContract.reduce((s, x) => s + x.thb, 0) + prepaidOutside;
      m.paidRent = Math.round(paid);
      m.debt = Math.max(0, Math.round(m.total - paid));
    }
  }
  return m;
}

/* -------------------------------------------------------------- Вид */

const linkOf = (c) => (c ? { id: c.id, kind: c.kind, num: c.num, plate: c.parts[c.parts.length - 1].v.plate } : null);

/** Техника карточки по порядку: части подряд на одной машине (продления) — один отрезок */
function segmentsOf(parts) {
  const out = [];
  for (const p of parts) {
    const prev = out[out.length - 1];
    if (prev && prev.vehicleId === p.v.id) { prev.to = Math.max(prev.to, p.span.to); continue; }
    out.push({ vehicleId: p.v.id, plate: p.v.plate, from: p.span.from, to: p.span.to });
  }
  return out.map((x) => ({ ...x, from: iso(x.from), to: iso(x.to) }));
}

/** Строка карточки (лента и список в карточке техники, поиск, клиент) */
function brief(c, { vehicleId = null, contacts = false } = {}) {
  const parts = vehicleId ? c.parts.filter((p) => p.v.id === vehicleId) : c.parts;
  const span = { from: Math.min(...parts.map((p) => p.span.from)), to: Math.max(...parts.map((p) => p.span.to)) };
  const last = c.parts[c.parts.length - 1];
  // Бронь на двух машинах, часть на этой перенесли или отменили: здесь она отменена, на второй машине — действует
  const gone = vehicleId && c.kind === 'booking' && parts.length < c.parts.length && parts.length > 0 && parts.every((p) => p.cancelled);
  return {
    id: c.id, kind: c.kind, num: c.num, state: gone ? 'cancelled' : c.state,
    vehicleId: last.v.id, plate: last.v.plate, model: last.v.clientModel || `${last.v.brand} ${last.v.model}`.trim(),
    // Аренда на нескольких машинах (замена той же арендой): здесь — часть на этой технике
    vehicles: segmentsOf(c.parts),
    span: { from: iso(span.from), to: iso(span.to) },
    start: iso(c.start), end: iso(c.end ?? null), until: c.until || null,
    // Бронь на две машины подряд: в карточке техники — дни этой машины
    from: (c.kind === 'booking' && parts[0]?.from) || c.from || null, to: (c.kind === 'booking' && parts[parts.length - 1]?.to) || c.to || null,
    // Бронь без дат машину не занимает: вместо дат — «даты не указаны»
    noDates: Boolean(c.noDates),
    overdueDays: c.overdueDays || 0, planEnd: iso(c.planEnd ?? null), what: c.what || '',
    client: c.client ? { name: c.client.name, phone: contacts ? c.client.phone : '' } : null,
    docId: c.docId || null,
    swapFrom: linkOf(c.swapFrom?.card), swapTo: linkOf(c.swapTo?.card),
    issuedTo: linkOf(c.issuedTo?.card), bookings: [...new Set((c.bookings || []).map((b) => b.card))].map(linkOf),
    problems: (c.problems || []).map((x) => ({ ...x, with: x.with ? linkOf(build().cards.get(x.with)) : undefined })),
    wsOverride: Boolean(c.wsOverride),
    // В Автопрокате продлили (дата из WS): { until, portalUntil, checked } — «Внести продление» в карточке
    wsExtended: c.wsExtended || null,
    // Бронь: в Автопрокате другие даты { from, to|null, seen, sig, checked } — «Верно: Автопрокат» / «Верно: портал»
    wsDates: c.wsDates || null,
    // Бронь из «＋ Операция»: шлемы, детское кресло, куда и к какому времени доставить
    extras: c.kind === 'booking' ? extrasOf(last) : null,
    // Прошлая аренда, внесённая задним числом: { price, reason, note, by, at }
    past: c.kind === 'rent' && c.parts[0].past ? c.parts[0].past : null
  };
}

/** Аренда бесплатно: прошлая аренда за 0 ฿, отметка «Бесплатно» в сверке или договор со скидкой до 0 */
function isFreeRent(c, frees) {
  if (c.kind !== 'rent') return false;
  const past = c.parts[0].past;
  if (past) return past.price === 0 && !past.unknown;
  if (frees.has(`d${c.id}`)) return true;
  const d = contractOfCard(c)?.data;
  return Boolean(d && !(Number(d.total) > 0) && d.discount && Number(d.baseTotal) > 0);
}

/** Операция брони: своя или второй записи той же брони (отчёт группы + «＋ Операция») */
const bookingOpOf = (p) => p?.opId || (p?.dups || []).find((d) => d.opId)?.opId || null;

/** «Что ещё нужно» к брони — из формы операции брони (только брони портала) */
function extrasOf(p) {
  const opId = bookingOpOf(p);
  if (!opId) return null;
  const op = qq().op.get(opId);
  return op ? bookingExtras(parse(op.form, {}) || {}) : null;
}

/** История карточки: шаги всех частей, по времени */
function historyOf(c) {
  const rows = [];
  for (const p of c.parts) {
    if (c.kind === 'booking') {
      rows.push({ at: iso(p.start), kind: 'booked', by: p.by, src: p.src, from: p.from, to: p.to, note: p.note || '' });
      if (p.issued) rows.push({ at: iso(p.issued.ts), kind: 'issued', src: p.src });
      if (p.cancelled) rows.push({ at: iso(p.cancelled.ts), kind: 'cancelled', by: p.cancelled.by, note: p.cancelled.reason || '', code: p.cancelled.code || null });
      continue;
    }
    // Первый шаг части: продление той же аренды или выдача другой техники по замене («та же аренда»)
    const swapIn = p.swapFrom && c.parts.includes(p.swapFrom);
    (p.steps || []).forEach((s, i) => rows.push({ at: iso(s.ts), kind: i === 0 && p.extends ? 'p_extend' : i === 0 && swapIn ? 'swap_in' : s.kind,
      by: s.by || null, src: s.src || null, to: s.to || null, note: s.note || '', plate: p.v.plate, ref: s.ref ?? null }));
    // Часть закрыло продление (следующая часть той же аренды) — это не конец аренды; замену — «эту технику сдали»
    const next = c.parts[c.parts.indexOf(p) + 1];
    if (p.closedBy && !(next && next.extends === p)) {
      rows.push({ at: iso(p.closedBy.ts), kind: next && next.swapFrom === p ? 'end_changed' : `end_${p.closedBy.kind}`, by: p.closedBy.by || null, src: p.closedBy.src || null, note: p.closedBy.note || '', plate: p.v.plate });
    }
  }
  return rows.filter((r) => r.at).sort((a, b) => b.at.localeCompare(a.at));
}

/** Договор аренды: по ссылке из события, иначе — договор этой техники на эти даты */
function contractOfCard(c) {
  if (c.kind !== 'rent') return null;
  if (c.docId) return contractById(c.docId);
  const p = c.parts[0];
  const brief = contractFor(p.v.plate, dayOf(p.start), c.until || dayOf(c.end ?? Date.now()));
  // По датам — только если договор начинается в день выдачи (± сутки)
  if (!brief || !brief.from || Math.abs(dayStart(brief.from.slice(0, 10)) - dayStart(dayOf(p.start))) > DAY_MS) return null;
  return contractById(brief.id);
}

/** Карточка целиком: всё из строки + история, договор и документы, деньги, ошибки по деньгам */
async function full(c, { contacts, money, now = Date.now() }) {
  const out = brief(c, { contacts });
  out.history = historyOf(c);
  const contract = contractOfCard(c);
  if (contract) {
    out.contract = { id: contract.id, number: contract.number, from: contract.data.from || null, to: contract.data.to || null, end: contract.end, returned: contract.returned,
      docs: contractDocs(contract.id) };
    if (c.kind === 'rent' && !c.open && !contract.returned && c.parts[c.parts.length - 1].closedBy?.kind !== 'changed') {
      out.problems.push({ level: 'warn', code: 'no_act' });
    }
  }
  // Бронь из «＋ Операция»: сумма брони (предоплата — в деньгах)
  const last = c.parts[c.parts.length - 1];
  // Откуда карточка (кнопки этапа 2: отмена и правка брони — через «Операции»)
  out.src = last.src || null;
  out.ref = last.ref ?? null;
  out.opId = last.opId || null;
  const bookingTotal = c.kind === 'booking' && last.opId ? Number(parse(qq().op.get(last.opId)?.form, {})?.total) || null : null;
  // Закрытая аренда за последние 60 дней — залог ещё у нас? (кнопка «Вернуть залог»; сумма — только с правом на деньги)
  const recentClosed = c.kind === 'rent' && !c.open && (c.end ?? now) > now - 60 * DAY_MS;
  if (money || recentClosed) {
    const items = [];
    for (const vid of new Set(c.parts.map((p) => p.v.id))) {
      const v = getVehicle(vid);
      if (v) items.push(...(moneyByCard(v, (build().byVehicle.get(vid) || []), now).get(c.id) || []));
    }
    items.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const sum = moneySum(c, items, contract, bookingTotal);
    if (recentClosed && contract) {
      out.depositHeld = sum.depositIn > 0 ? sum.depositIn - sum.depositOut > 50 : Number(contract.data?.deposit) > 0 && !sum.depositOut;
    }
    if (money) {
      out.money = { ...sum, items: items.map(({ moveId, opId, eventId, contractId, expenseId, messageId, ...x }) => x) };
      if (c.kind === 'service') out.repairCost = repairCostOf(getVehicle(last.v.id) || last.v, repairOfCard(c, build(now).byVehicle), now);
      if (out.money.debt > 50) out.problems.push({ level: 'warn', code: 'debt', sum: out.money.debt });
    }
  }
  // Клиент в CRM — ссылкой
  if (c.client?.phone) {
    try { out.crmId = (await clientByContact(c.client.phone))?.id || null; } catch { out.crmId = null; }
  }
  // Поправить даты и клиента — как в карточке техники (бронь или аренда из портала или отчёта группы)
  out.edit = c.kind !== 'service' && !(c.kind === 'booking' && c.parts.length > 1) && ['portal', 'group'].includes(last.src) && !(c.kind === 'booking' && ['cancelled', 'issued'].includes(c.state))
    ? { src: last.src, ref: last.ref, kind: c.kind === 'rent' ? 'rent' : 'reserve', vehicleId: last.v.id, open: c.kind === 'rent' ? c.open : true,
      from: c.kind === 'rent' ? dayOf(last.start) : c.from, to: c.kind === 'rent' ? c.until : c.to }
    : null;
  // Замены техники в этой аренде: «та же аренда» (части карточки) или «новая» (ссылки на соседнюю карточку).
  // id — паспорт аренды после замены: по нему переключают выбор
  const swaps = [];
  if (c.kind === 'rent') {
    c.parts.forEach((p, i) => { if (i > 0 && p.swapFrom) swaps.push(p); });
    if (c.parts[0].swapFrom && c.parts[0].swapMode === 'new') swaps.unshift(c.parts[0]);
    if (last.swapTo && last.swapTo.swapMode === 'new') swaps.push(last.swapTo);
  }
  out.swaps = swaps.map((p) => ({ id: p.id, mode: p.swapMode, from: p.swapFrom.v.plate, to: p.v.plate, at: iso(p.start) }));
  return out;
}

/** Ошибки по деньгам и акту — в строке тоже (лента и список техники) */
function briefWithMoney(c, opts, moneyMap) {
  const out = brief(c, opts);
  if (moneyMap) {
    const items = moneyMap.get(c.id) || [];
    const m = moneySum(c, items, null, null);
    out.money = { in: m.in, out: m.out };
  }
  return out;
}

/* ---------------------------------------------------------- Выборки */

/** Карточки техники: от новых к старым; плюс плановое ТО и записи только из WS */
export function dealsOfVehicle(vehicleId, { contacts = false, money = false, now = Date.now() } = {}) {
  const v = getVehicle(vehicleId);
  if (!v) return null;
  const { byVehicle } = build(now);
  const list = byVehicle.get(v.id) || [];
  const moneyMap = money ? moneyByCard(v, list, now) : null;
  const frees = new Set(qq().frees.all().map((r) => r.rental_key));
  const freeIds = new Set(list.filter((c) => isFreeRent(c, frees)).map((c) => c.id));
  const cards = list.map((c) => ({ ...briefWithMoney(c, { vehicleId: v.id, contacts }, moneyMap), free: freeIds.has(c.id) }))
    .sort((a, b) => b.span.from.localeCompare(a.span.from));
  // «Аренд всего: N, из них бесплатных: M» — над лентой в карточке техники
  const stats = { rents: cards.filter((c) => c.kind === 'rent').length, free: freeIds.size };
  // Плановое ТО (дата в карточке техники) — впереди, без номера
  const plan = v.nextServiceDate && v.nextServiceDate > todayIso() && v.repair !== 'in_repair'
    ? { kind: 'service_plan', from: v.nextServiceDate, km: v.nextServiceKm ?? null } : null;
  // Только в WS: на эти дни в портале ничего (как «Сейчас и впереди»)
  const car = portalSnapshotNow()?.cars.find((x) => x.vehicleId === v.id);
  const wsOnly = (car?.plan || []).filter((p) => p.src === 'ws').map((p) => ({ kind: p.kind, from: p.from, to: p.to, active: p.active }));
  // Удалённые админом (поставили по ошибке): номер, даты, кто, когда, почему
  return { vehicleId: v.id, plate: v.plate, now: iso(now), cards, plan, wsOnly, deleted: deletesOfPlate(plateKey(v.plate)), stats };
}

/** Все карточки аренд и броней с клиентами и деньгами, новые первыми — для копии в Excel (dataSheet.js) */
export function allDeals(now = Date.now()) {
  const { cards, byVehicle } = build(now);
  const money = new Map();
  for (const [vid, list] of byVehicle) {
    const v = getVehicle(vid);
    // Аренда на двух машинах: деньги с каждой
    for (const [id, items] of v ? moneyByCard(v, list, now) : []) money.set(id, [...(money.get(id) || []), ...items]);
  }
  return [...cards.values()].filter((c) => c.kind !== 'service').map((c) => briefWithMoney(c, { contacts: true }, money))
    .sort((a, b) => b.span.from.localeCompare(a.span.from));
}

/**
 * Чем занята техника по дням — для календаря инвестора и «📊 Отчёта по машине» (investor.js): аренды, брони, ремонты,
 * как на ленте в её карточке (выданная бронь — внутри аренды; отменённые и невыданные не показываем).
 * [{ id, kind, from, to, active, overdue, noReturn, open? }] — дни по Бангкоку включительно, без клиентов; null — карточек у
 * техники нет (продана). noReturn — день возврата никто не отметил; open — аренда идёт, даты возврата нет (to — сегодня).
 */
export function vehicleSpans(vehicleId, now = Date.now()) {
  const v = getVehicle(vehicleId);
  if (!v || isSold(v.plate)) return null;
  const out = [];
  for (const c of build(now).byVehicle.get(v.id) || []) {
    if (c.kind === 'booking' && !['planned', 'waiting'].includes(c.state)) continue;
    // Часть брони перенесли на другую технику — эту машину она больше не занимает
    const segments = segmentsOf(c.kind === 'booking' ? c.parts.filter((p) => !p.cancelled) : c.parts);
    for (const [i, x] of segments.entries()) {
      if (x.vehicleId !== v.id) continue;
      // Идёт сейчас: открытая аренда или ремонт, и техника в ней — последняя (не заменили)
      const last = i === segments.length - 1;
      const active = c.kind !== 'booking' && c.open && last;
      const from = dayOf(Date.parse(x.from));
      let to = dayOf(Date.parse(x.to) - 1);
      // Возврат не отметили: аренду закрыла следующая выдача, замена на эту технику или сверка с Автопрокатом —
      // день возврата неизвестен, считаем до даты по договору
      const by = c.parts[c.parts.length - 1].closedBy;
      const noReturn = c.kind === 'rent' && last && !c.open && (c.noReturn || (by?.kind === 'changed' && by.role === 'to') || (by?.kind === 'p_free' && /^Верно: Автопрокат/.test(by.note || '')));
      if (noReturn && c.until && c.until >= from && c.until < to) to = c.until;
      out.push({ id: c.id, kind: c.kind, from, to, active, overdue: active && c.overdueDays > 0, noReturn: Boolean(noReturn), ...(active && c.kind === 'rent' && !c.until ? { open: true } : {}) });
    }
  }
  return out.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
}

/** Почему карточку нельзя удалить кнопкой «Удалить» (null — можно): бронь из «＋ Операция» — «✖ Отменить» */
export function deleteBlock(c) {
  const last = c.parts[c.parts.length - 1];
  if (c.kind === 'booking' && c.state === 'cancelled') return 'already_cancelled';
  if (c.kind === 'booking' && last.opId) return 'op_booking';
  return null;
}

/* ------------------------------------------- Сверка аренд (rentRecon.js) */

/** Аренды, которые шли в эти дни и уже начались: карточки целиком (все части, все машины) */
export function rentCardsBetween(fromMs, toMs, now = Date.now()) {
  return [...build(now).cards.values()]
    .filter((c) => c.kind === 'rent' && c.start != null && c.start <= now && c.start < toMs && (c.end ?? now) >= fromMs)
    .sort((a, b) => a.start - b.start);
}

/** Брони, день выдачи которых настал или прошёл, а отчёта о выдаче нет: «ждёт выдачи» и «не выдана» (analystStale.js) */
export function unissuedBookings(now = Date.now()) {
  return [...build(now).cards.values()].filter((c) => c.kind === 'booking' && ['waiting', 'missed'].includes(c.state))
    .sort((a, b) => a.due.localeCompare(b.due) || a.id - b.id);
}

/** Сколько денег пришло по брони, ฿ (предоплата — как в карточке брони) */
export function bookingPaidThb(c, now = Date.now()) {
  const last = c.parts[c.parts.length - 1];
  const v = getVehicle(last.v.id);
  if (!v) return 0;
  // Обещанное («will pay in cash») сюда не попадает: moneyOf не считает его приходом
  const got = moneyByCard(v, build(now).byVehicle.get(v.id) || [], now).get(c.id) || [];
  const m = moneySum(c, got, null, null);
  return Math.max(0, m.in - m.out);
}

/**
 * Факты аренды для сверки: строка, договор, деньги этой аренды и её броней (как в карточке),
 * сумма брони из «＋ Операция», отчёты группы самой аренды (выдача, продления, оплаты, возврат).
 * moneyCache — деньги по технике на весь расчёт (одна выборка на машину)
 */
export function rentFacts(c, now = Date.now(), moneyCache = new Map()) {
  const moneyOfCard = (card) => {
    const items = [];
    for (const vid of new Set(card.parts.map((p) => p.v.id))) {
      if (!moneyCache.has(vid)) {
        const v = getVehicle(vid);
        moneyCache.set(vid, v ? moneyByCard(v, build(now).byVehicle.get(vid) || [], now) : new Map());
      }
      items.push(...(moneyCache.get(vid).get(card.id) || []));
    }
    return items;
  };
  const bookings = [...new Set((c.bookings || []).map((b) => b.card).filter(Boolean))];
  const bookingTotal = bookings.map((b) => {
    const opId = b.parts[b.parts.length - 1].opId;
    return opId ? Number(parse(qq().op.get(opId)?.form, {})?.total) || null : null;
  }).find(Boolean) || null;
  const groupRefs = new Set();
  for (const p of c.parts) {
    for (const s of [p.opener, ...(p.steps || [])]) if (s?.src === 'group' && s.ref != null) groupRefs.add(s.ref);
    if (p.closedBy?.src === 'group' && p.closedBy.kind === 'return') groupRefs.add(p.closedBy.ref);
  }
  const items = moneyOfCard(c);
  // Возврат закрыли в портале раньше отчёта группы — деньги из отчёта о возврате всё равно этой аренды
  for (const x of items) if (x.src === 'group' && x.kind === 'return' && x.messageId) groupRefs.add(x.messageId);
  return { row: brief(c), contract: contractOfCard(c), items, bookingItems: bookings.flatMap(moneyOfCard), bookingTotal, groupRefs: [...groupRefs] };
}

/** Оплачено за аренду (без залога): деньги портала, отчёты группы (выручка без долга), предоплата её брони */
function rentPaidThb(c, now) {
  const f = rentFacts(c, now);
  return [...f.items, ...f.bookingItems].reduce((s, x) => {
    if (x.twin?.counted) return s;
    if (x.src === 'group') return s + (x.kind === 'booking' ? Math.max(0, x.thb) : x.rentPaid || 0);
    return x.src === 'portal' && RENT_CATEGORIES.has(x.category) ? s + x.thb : s;
  }, 0);
}

/**
 * Аренды техники, начатые после этого момента, от ранних к поздним (без внесённых задним числом):
 * { id, num, start (мс, выдача этой машины), open, client, free, paid — оплачено за аренду в ฿ }.
 * По ним Аналитик понимает, что ремонт закончен: машину выдали клиенту и получили деньги (analystStatus.js)
 */
export function rentsSince(vehicleId, sinceMs, now = Date.now()) {
  const id = Number(vehicleId) || 0;
  const frees = new Set(qq().frees.all().map((r) => r.rental_key));
  return (build(now).byVehicle.get(id) || [])
    .filter((c) => c.kind === 'rent' && !c.parts[0].past)
    // Замена техники в той же аренде: берём только части на этой машине. Продление — не новая выдача
    .map((c) => {
      const own = c.parts.filter((p) => p.v.id === id && p.start != null && p.start <= now);
      const given = own.filter((p) => !p.extends && p.start > sinceMs).map((p) => p.start);
      const start = given.length ? Math.min(...given) : null;
      return { c, start, open: start !== null && own.some((p) => p.start >= start && p.end === null) };
    })
    .filter((x) => x.start !== null)
    .sort((a, b) => a.start - b.start)
    .map(({ c, start, open }) => ({ id: c.id, num: c.num, start, open, client: c.client?.name || c.client?.phone ? { name: c.client.name || '', phone: c.client.phone || '' } : null,
      free: isFreeRent(c, frees), paid: Math.round(rentPaidThb(c, now)) }));
}

/** Внутренняя карточка аренды по id (для сверки в окне карточки) */
export const rentCardById = (id, now = Date.now()) => {
  const c = dealById(id, now);
  return c && c.kind === 'rent' ? c : null;
};

/** Номер «А-0412», «R-412», «b431», «С-77» → { kind, num } */
export function parseDealNo(text) {
  const m = /^\s*([А-ЯA-Z])\s*[-–—№#]?\s*0*(\d{1,7})\s*$/i.exec(String(text || ''));
  if (!m) return null;
  const letter = m[1].toUpperCase();
  const kind = 'АAR'.includes(letter) ? 'rent' : 'БB'.includes(letter) ? 'booking' : 'СCS'.includes(letter) ? 'service' : null;
  return kind ? { kind, num: Number(m[2]) } : null;
}

/** Карточки всех броней (cancelReport.js): и открытые, и снятые */
export const bookingCards = (now = Date.now()) => [...build(now).cards.values()].filter((c) => c.kind === 'booking');

export function dealById(id, now = Date.now()) {
  const { cards } = build(now);
  const c = cards.get(Number(id));
  if (c) return c;
  // Часть «той же аренды» после замены — открываем всю аренду
  for (const x of cards.values()) if (x.parts.some((p) => p.id === Number(id))) return x;
  return null;
}

export function dealByNo(text, now = Date.now()) {
  const n = parseDealNo(text);
  if (!n) return null;
  for (const c of build(now).cards.values()) if (c.kind === n.kind && c.num === n.num) return c;
  return null;
}

/** Поиск карточек: номер, имя клиента, телефон, госномер */
export function findDeals(text, { contacts = false, limit = 20, now = Date.now() } = {}) {
  const s = String(text || '').trim();
  if (s.length < 2) return [];
  const byNo = dealByNo(s, now);
  if (byNo) return [brief(byNo, { contacts })];
  const name = normName(s);
  const tail = digits(s);
  const out = [];
  for (const c of build(now).cards.values()) {
    const hit = (c.client?.name && name.length >= 3 && normName(c.client.name).includes(name))
      || (tail.length >= 4 && contacts && c.client?.phone && digits(c.client.phone).includes(tail))
      || (tail.length >= 3 && c.parts.some((p) => digits(p.v.plate) === tail));
    if (hit) out.push(c);
  }
  return out.sort((a, b) => (b.start ?? 0) - (a.start ?? 0)).slice(0, limit).map((c) => brief(c, { contacts }));
}

/**
 * Карточка аренды или брони по машине и дню (кабинет агента, «Маркетинг»): у аренды — день выдачи,
 * у брони — её первый день; ±1 день, ближайшая. Нет — null
 */
export function cardFor(kind, plates, day, now = Date.now()) {
  const keys = new Set((plates || []).map(plateKey).filter(Boolean));
  // День — один или несколько (дата в договоре и день выдачи): берём ближайшую карточку
  const ats = (Array.isArray(day) ? day : [day]).map((d) => Date.parse(`${d}T00:00:00Z`)).filter(Number.isFinite);
  if (!keys.size || !ats.length) return null;
  let best = null;
  for (const c of build(now).cards.values()) {
    if (c.kind !== kind || !c.parts.some((p) => keys.has(plateKey(p.v.plate)))) continue;
    const first = Date.parse(`${kind === 'rent' ? dayOf(c.parts[0].start) : c.from || dayOf(c.parts[0].span.from)}T00:00:00Z`);
    const gap = Math.min(...ats.map((at) => Math.abs(first - at)));
    if (gap <= DAY_MS && (!best || gap < best.gap)) best = { c, gap };
  }
  return best ? best.c : null;
}

/** Номер и даты карточки для чужих глаз (кабинет агента): без денег, договора и контактов */
export function cardLink(c) {
  if (!c) return null;
  return { id: c.id, kind: c.kind, num: c.num, start: iso(c.start ?? null), end: iso(c.end ?? null), until: c.until || null,
    from: c.from || null, to: c.to || null, bookings: [...new Set((c.bookings || []).map((b) => b.card))].map(linkOf).filter(Boolean) };
}

/** Карточки клиента (CRM): по телефонам и имени */
export function dealsOfClient(phones = [], name = '', { contacts = false, now = Date.now() } = {}) {
  const tails = new Set(phones.map(phoneTail).filter((p) => p.length >= 8));
  const nm = normName(name);
  const out = [];
  for (const c of build(now).cards.values()) {
    if (!c.client) continue;
    const t = phoneTail(c.client.phone);
    if ((t && tails.has(t)) || (!t && nm.length > 3 && normName(c.client.name) === nm)) out.push(c);
  }
  return out.sort((a, b) => (b.start ?? 0) - (a.start ?? 0)).slice(0, 60).map((c) => brief(c, { contacts }));
}

/** Карточка на технике в этот момент (для «Игры» и календаря): аренда или бронь */
export function dealAt(vehicleId, kind, at, now = Date.now()) {
  const list = build(now).byVehicle.get(Number(vehicleId)) || [];
  const t = Date.parse(at);
  const k = kind === 'reserve' ? 'booking' : kind;
  const spans = (c) => c.parts.filter((p) => p.v.id === Number(vehicleId) && t >= p.span.from - 3600000 && t <= p.span.to + 3600000);
  // На одни дни бывает несколько карточек: отменённая и живая, конец одной и начало другой. Сначала живая, потом — чьё
  // начало или конец ближе к этому моменту (решение владельца 02.01.2027: на табло стояли номера отменённых броней)
  const far = (c) => Math.min(...spans(c).flatMap((p) => [Math.abs(t - p.span.from), Math.abs(t - p.span.to)]));
  const [hit] = list.filter((c) => c.kind === k && spans(c).length)
    .sort((a, b) => Number(a.state === 'cancelled') - Number(b.state === 'cancelled') || far(a) - far(b));
  return hit ? { id: hit.id, kind: hit.kind, num: hit.num } : null;
}

/** Замена посреди аренды: та же аренда (continue) или новая (new) — по паспорту аренды после замены */
export function setSwapMode(partId, mode, staff) {
  if (!SWAP_MODES.includes(mode)) throw new HttpError(400, 'bad_mode');
  const { cards } = build();
  let part = null;
  for (const c of cards.values()) for (const p of c.parts) if (p.id === Number(partId) && p.swapFrom) part = p;
  if (!part) throw new HttpError(404, 'not_found');
  qq().setSwap.run(mode, staff.name || staff.email, new Date().toISOString(), part.id);
  invalidateDeals();
  return dealById(part.id);
}

/** «＋ Операция» → Замена: выбор записываем в паспорт новой аренды сразу (до первого показа) */
export function presetSwapMode(eventId, plate, mode, staff) {
  if (!SWAP_MODES.includes(mode)) return;
  const key = plateKey(plate);
  const origin = `rent:portal:${eventId}:${key}`;
  const row = qq().byOrigin.get(origin);
  const now = new Date().toISOString();
  if (row) qq().setSwap.run(mode, staff.name || staff.email, now, row.id);
  else qq().ins.run('rent', mode === 'new' ? qq().max.get('rent').n + 1 : null, origin, key, now, mode, staff.name || staff.email, now, now);
  invalidateDeals();
}

/* ------------------------------------------------------------ Маршруты */

const mayView = (staff) => can(staff, 'fleet.view') || can(staff, 'fleet.edit') || can(staff, 'crm.view') || can(staff, 'docs.view') || can(staff, 'docs.edit');
// Деньги сделки видят все, кто работает с клиентами (менеджер, курьер, финансист, владелец); общие кассы — нет
const opts = (staff) => ({ contacts: can(staff, 'clients.view'), money: can(staff, 'finance.view') || can(staff, 'fleet.edit') || can(staff, 'clients.view') });
const need = (staff) => { if (!mayView(staff)) throw new HttpError(403, 'no_section_access'); };

/** GET /api/staff/deals?vehicleId= */
export async function dealsRoute(staff, req, res, url) {
  need(staff);
  const data = dealsOfVehicle(url.searchParams.get('vehicleId'), opts(staff));
  if (!data) throw new HttpError(404, 'not_found');
  sendJson(res, 200, { ...data, canMoney: opts(staff).money, canEdit: can(staff, 'fleet.edit'), canFix: canFixDeals(staff) });
}

/** GET /api/staff/deal?id= | ?no= */
export async function dealRoute(staff, req, res, url) {
  need(staff);
  const id = url.searchParams.get('id');
  const c = id ? dealById(id) : dealByNo(url.searchParams.get('no'));
  if (!c) throw new HttpError(404, 'not_found');
  const card = await full(c, opts(staff));
  // Бронь из портала: отменить и поменять технику — как во вкладке «Операции» (те же права)
  if (card.kind === 'booking' && card.src === 'portal' && ['planned', 'waiting', 'missed'].includes(card.state)) card.ops = opsRights(`ev${card.ref}`, staff);
  // Бронь из отчёта группы: «✖ Отменить бронь» с причиной (bookingCancel.js) — менеджер, владелец, админ
  if (card.kind === 'booking' && card.src === 'group' && ['planned', 'waiting', 'missed'].includes(card.state) && canFixDeals(staff)) card.cancel = { reasons: ['gone', 'refused', 'ours', 'other'], prepaid: Math.round(bookingPaidThb(c)) };
  // Аренда: откуда сумма («в договоре нет цены» — видно всем), «Бесплатно» с причиной; суммы — тем, кому открыты оплаты
  if (card.kind === 'rent') card.recon = await reconForCard(c.id, staff);
  // Удалить статус (поставили по ошибке) — только админ; бронь из «＋ Операция» — «✖ Отменить»
  if (canDeleteDeals(staff)) card.del = { block: deleteBlock(c) };
  // Бронь «от агента»: кто агент, вопрос «какой агент?», кнопки (agentMarks.js)
  card.agent = agentOfCard(c, staff);
  // Бронь из «＋ Операция»: «🧮 Расчёт» — аренда по сезонам, допы, сколько взять (комиссия — владельцу, админу, агенту)
  if (card.kind === 'booking') {
    const opId = bookingOpOf(c.parts[c.parts.length - 1]);
    const calc = opId ? bookingCalcOf(opId, staff) : null;
    if (calc) card.calc = opts(staff).money ? calc : null;
  }
  sendJson(res, 200, { card, canMoney: opts(staff).money, canEdit: can(staff, 'fleet.edit'), canFix: canFixDeals(staff) });
}

/* ------------------------------------------------------- Бронь «от агента» */

/** Отметка агента у карточки; аренда без своей отметки — по брони, из которой выдана (только посмотреть) */
function agentOfCard(c, staff) {
  if (!['booking', 'rent'].includes(c.kind)) return null;
  const a = cardAgent(refsOf(c.parts[0]), staff);
  if (c.kind === 'rent' && a && a.state !== 'set') {
    for (const b of c.bookings || []) {
      const m = markOf(refsOf(b.card?.parts?.[0]));
      if (m?.state === 'set') return { ...a, state: 'set', name: m.agent_name, how: m.how, by: m.set_by_name, at: m.set_at, viaBooking: true, canSet: false, canRemove: false, agents: [] };
    }
  }
  return a;
}

// Номер карточки по ссылке отметки — для push «Какой агент?» и строки в «Обзоре»
setDealResolver((ref) => {
  try {
    for (const c of build().cards.values()) if (['booking', 'rent'].includes(c.kind) && refsOf(c.parts[0]).includes(ref)) return c.id;
  } catch { /* карточки не собрались — без ссылки */ }
  return null;
});

/**
 * POST …/deal/agent { id, agent: id сотрудника-агента | 'none' } — бронь «от агента».
 * Ставят (и отвечают на вопрос) менеджеры, владелец, админ; снимают и меняют поставленную — владелец и админ
 */
export async function dealAgentRoute(staff, req, res) {
  need(staff);
  const body = await readJson(req);
  const c = dealById(body.id);
  if (!c || !['booking', 'rent'].includes(c.kind)) throw new HttpError(404, 'not_found');
  const refs = refsOf(c.parts[0]);
  if (!refs.length) throw new HttpError(400, 'no_ref');
  const cur = markOf(refs);
  if (cur?.state === 'set' ? !canRemoveAgent(staff) : !canSetAgent(staff)) throw new HttpError(403, 'read_only');
  const by = { email: staff.email, name: staff.name || staff.email };
  const ref = cur?.ref || refs[refs.length - 1];
  if (body.agent === 'none') {
    clearMark(ref, by, cur?.state === 'ask' ? 'answer' : 'removed');
  } else {
    const agent = agentsList().find((a) => Number(a.id) === Number(body.agent));
    if (!agent) throw new HttpError(400, 'unknown_agent');
    markDealAgent(c, agent, by, cur?.state === 'ask' ? 'answer' : 'manual');
  }
  sendJson(res, 200, { ok: true, agent: agentOfCard(c, staff) });
}

/** Агент на карточке брони или аренды (кнопка «🤝 Агент», разовые правки): отметка на её ссылке */
export function markDealAgent(c, agent, by, how = 'manual') {
  const refs = refsOf(c?.parts?.[0]);
  if (!refs.length) throw new HttpError(400, 'no_ref');
  const ref = markOf(refs)?.ref || refs[refs.length - 1];
  const first = c.parts[0];
  const last = c.parts[c.parts.length - 1];
  return setMark({
    ref, kind: c.kind === 'rent' ? 'issue' : 'booking', plates: [...new Set(c.parts.map((p) => p.v.plate))],
    model: last.v.clientModel || `${last.v.brand} ${last.v.model}`.trim(),
    from: c.kind === 'rent' ? dayOf(first.start) : c.from, to: c.kind === 'rent' ? (c.until || (c.end ? dayOf(c.end) : null)) : c.to,
    contact: c.client?.phone || null, clientName: c.client?.name || null
  }, agent, by, how);
}

/** Сверка аренды для окна карточки (rentRecon.js — подгружаем при надобности: он сам читает карточки) */
async function reconForCard(id, staff) {
  try {
    const { rentReconOfDeal, freeRights } = await import('./rentRecon.js');
    const r = await rentReconOfDeal(id);
    if (!r) return null;
    const money = opts(staff).money;
    const { thb, ...src } = r.expected;
    return { key: r.key, status: r.status, expected: money ? r.expected : src, received: money ? r.received : null,
      free: r.free, ...freeRights(staff, r.free) };
  } catch (err) {
    console.error(`Rent recon for deal ${id} failed:`, err.message);
    return null;
  }
}

/** GET /api/staff/deals/find?q= */
export async function dealsFindRoute(staff, req, res, url) {
  need(staff);
  sendJson(res, 200, { items: findDeals(url.searchParams.get('q'), opts(staff)) });
}

/** POST /api/staff/deal/swap { id, mode } — id: паспорт аренды после замены */
export async function dealSwapRoute(staff, req, res) {
  if (!can(staff, 'fleet.edit')) throw new HttpError(403, 'read_only');
  const body = await readJson(req);
  const c = setSwapMode(body.id, body.mode, staff);
  invalidateFleet();
  console.log(`Deal swap ${body.id}: «${body.mode}» by ${staff.email}`);
  sendJson(res, 200, { ok: true, id: c?.id || null });
}
