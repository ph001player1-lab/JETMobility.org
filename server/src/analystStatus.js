/**
 * ============================================================================
 * 🔎 Аналитик — вопросы о статусе словами (решение владельца 13.12)
 * ============================================================================
 * Владелец решает не «где верно — в портале или в Автопрокате», а какой статус у техники сейчас:
 * «✅ Свободна с 10.12, 18:55», «🔧 В сервисе до 15.12», «🔑 В аренде до 20.12», «📅 Бронь 15.12–23.12».
 * У каждого варианта — источники, которые за него (💬 рабочая группа, 🟦 портал, 🟧 Автопрокат).
 * Ответ меняет портал:
 *  - «свободна», а в портале ремонт — ремонт снят со времени сообщения группы (событие «свободна»,
 *    механику задача закрывается сама); «свободна», а в портале аренда или бронь — «Верно: Автопрокат»;
 *  - статус портала — «Верно: портал»;
 *  - аренды, брони или ремонта нет в портале — открывается обычное окно (выдача, бронь, смена статуса)
 *    с машиной и датами: клиента Аналитик не придумывает.
 * Правила:
 *  - rent_ends_repair — техника «в ремонте», а её после этого выдали клиенту и получили деньги за аренду
 *    (решение владельца 22.12): ремонт закончен, снимает сам. Конец ремонта — сообщение группы «repaired /
 *    ready» до выдачи, иначе день, когда механик закрыл заявку на ремонт, иначе день перед выдачей. Аренда
 *    без денег, бесплатная или без клиента ремонт не закрывает (вопрос в группу, как раньше);
 *  - group_service_done — в рабочей группе «ремонт закончен / готова / вернулась в офис» с номером после того,
 *    как техника встала в ремонт: снимает сам (95; Автопрокат ещё не «свободна» — 92). Сообщения, написанные
 *    уже после выдачи, не считаются: «свободна» после выдачи закрыла бы аренду;
 *  - ws_only_booking — бронь на будущее есть только в Автопрокате: внести в портал или «Брони нет»;
 *  - ws_only_rent — аренда сейчас идёт только в Автопрокате: внести по скриншоту (перенос) или «Аренды нет»;
 *  - даты брони в портале, Автопрокате и рабочей группе разные, бронь пересекается с арендой или другой
 *    бронью — analystBookings.js;
 *  - деньги как факты (решение владельца 16.12): аренда в портале открыта, срок прошёл, а залог уже вернули —
 *    «вернули» (money_return: сам — 92, если залог вернули в конце аренды, после этого её не продлевали, и
 *    Автопрокат не показывает аренду дальше; иначе спрашивает — 85; решение 25.12); оплатили
 *    продление, а в Автопрокате срок позже — «продлили до даты Автопроката» (money_extend, сам — 90);
 *  - rent_stale — аренда кончилась две недели назад и больше, продления нет ни в отчётах, ни в деньгах, а в
 *    Автопрокате техника свободна: возврат просто не отметили — закрывает сам последним днём аренды (92,
 *    решение 25.12);
 *  - rent_nodate — аренда в портале без даты возврата, а в Автопрокате у неё срок (решение владельца 18.12):
 *    «внести дату из Автопроката?» (вопрос — 85). Дата ложится исправлением отчёта группы, открывшего аренду
 *    (как «Изменить» в карточке аренды); в группу не пишем, «Отменить» возвращает как было.
 * ============================================================================
 */
import * as db from './db.js';
import { workingMinutes } from './util.js';
import { plateKey } from './fleet.js';
import { getWsSnapshot, wsCompareOn } from './ws/sync.js';
import { serviceDoneFor } from './journal/parse.js';
import { rentsSince, sameRent } from './deals.js';
import { reopenRepairJob } from './serviceJobs.js';
import { markWsMistake } from './wsMissing.js';
import { endedRentHyps, endedOf, wsRentValid } from './analystWsRent.js';
import { getVehicle, vehicleByPlate, setRepair, restoreRepair } from './fleetStore.js';
import { addStatusEvent, undoEvent, addCheck, lastCheckOf, repairStarts, statusHistories, ignoreWsBooking, getStatusFix, setStatusFix, clearStatusFix } from './vehicleStatus.js';
import { BOOKING_RULES, isBookingMode, bookingRuleProposals, bookingOptions, applyBookingOption, bookingRuleValid, bookingOptionOf } from './analystBookings.js';

export const STATUS_RULES = { rent_ends_repair: 95, group_service_done: 95, ws_only_booking: 60, ws_only_rent: 70, money_return: 85, money_extend: 90, rent_stale: 92, rent_nodate: 85, ...BOOKING_RULES };
const WAIT_MIN = 180;          // рабочих минут: бронь только в Автопрокате — ждём, вдруг её внесут в портал сами
const WS_BUSY_CONF = 92;       // «ремонт закончен» в группе, а в Автопрокате машина ещё не свободна — всё равно сам
const TEXT_MAX = 200;
const STALE_RENT_DAYS = 14;    // просрочка дольше, продления нет, в Автопрокате свободна — закрыть (решение 25.12)
const DAY_MS = 24 * 3600000;

const q = {
  msgs: db.raw.prepare(`SELECT m.id, m.ts, m.kind, m.author_name, m.text FROM wa_messages m
    WHERE m.id IN (SELECT message_id FROM wa_message_plates WHERE plate = ? OR plate = ?) AND m.status != 'ignored'
      AND m.ts > ? AND m.ts < ? AND instr(COALESCE(m.text, ''), '[portal ') = 0 ORDER BY m.ts LIMIT 300`),
  // Заявка на ремонт, которую закрыл человек (автозакрытие — без имени)
  jobDone: db.raw.prepare(`SELECT id, stage_at, stage_by FROM service_jobs WHERE kind = 'repair' AND vehicle_id = ? AND stage = 'done' AND stage_by IS NOT NULL
    AND stage_at > ? AND stage_at < ? ORDER BY stage_at DESC LIMIT 1`),
  jobCloser: db.raw.prepare("SELECT by_email FROM service_job_notes WHERE job_id = ? AND kind = 'stage_done' AND by_email IS NOT NULL ORDER BY id DESC LIMIT 1"),
  // Ремонт подтвердил человек: поменял «до» или снова поставил «в сервис» в карточке; «до» по ответу или сообщению
  // человека пишет сам Аналитик (без смены «в ремонте») — это тоже слово человека
  touchLog: db.raw.prepare(`SELECT MAX(at) AS at FROM fleet_log WHERE action = 'update' AND plate = ? AND at > ?
    AND ((by != 'ai:analyst' AND (instr(details, '"repairUntil"') > 0 OR instr(details, '"repair"') > 0))
      OR (by = 'ai:analyst' AND instr(details, '"repairUntil"') > 0 AND instr(details, '"repair"') = 0))`),
  serviceEvent: db.raw.prepare("SELECT MAX(at) AS at FROM vehicle_events WHERE plate_key = ? AND kind = 'service' AND undone_at IS NULL AND at > ?"),
  serviceMsgs: db.raw.prepare(`SELECT m.ts, m.text FROM wa_messages m WHERE m.id IN (SELECT message_id FROM wa_message_plates WHERE plate = ? OR plate = ?)
    AND m.kind = 'service' AND m.status != 'ignored' AND m.ts > ? AND instr(COALESCE(m.text, ''), '[portal ') = 0 ORDER BY m.ts DESC LIMIT 20`),
  jobMade: db.raw.prepare("SELECT MAX(created_at) AS at FROM service_jobs WHERE kind = 'repair' AND vehicle_id = ? AND auto_key IS NULL AND created_at > ?"),
  // «Отменить» снятие ремонта — правилами по этой машине или по сообщению группы (analystActs.js)
  undone: db.raw.prepare(`SELECT MAX(undone_at) AS at FROM analyst_actions WHERE state = 'undone' AND undone_at > ?
    AND ((target = ? AND rule IN ('rent_ends_repair', 'group_service_done', 'swap_back'))
      OR (rule = 'act_msg' AND json_extract(data, '$.mode') = 'repair_done' AND json_extract(data, '$.vehicleId') = ?))`)
};
let wsStateQ = null;

const clip = (s, n = TEXT_MAX) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);
const BANGKOK_MS = 7 * 3600000;
const dayOf = (ms) => new Date(ms + BANGKOK_MS).toISOString().slice(0, 10);
const addDay = (day, n) => new Date(Date.parse(day) + n * DAY_MS).toISOString().slice(0, 10);
const dm = (day) => `${String(day || '').slice(8, 10)}.${String(day || '').slice(5, 7)}`;

/** Когда в Автопрокате последний раз менялась машина (мс) */
function wsChangedMs(plate) {
  try {
    wsStateQ ||= db.raw.prepare('SELECT plate, MAX(updated_at) at FROM ws_car_state GROUP BY plate');
    const key = plateKey(plate);
    const row = wsStateQ.all().find((r) => plateKey(r.plate) === key);
    return row ? Date.parse(row.at) : null;
  } catch { return null; }
}

/** Отрезок Автопроката сейчас: { status, from, to } (to — последний день) */
function wsNow(plate, now = Date.now()) {
  const ws = getWsSnapshot();
  const car = (ws?.cars || []).find((c) => plateKey(c.plate) === plateKey(plate));
  if (!car) return null;
  const seg = (car.segments || []).find((s) => Date.parse(s.from) <= now && now < Date.parse(s.to) && s.kind !== 'free');
  const changed = wsChangedMs(plate);
  if (!seg) return { status: car.status || 'free', from: car.status === 'free' || !car.status ? iso(changed) : null, to: null };
  return { status: seg.kind, from: seg.from, to: dayOf(Date.parse(seg.to) - 1) };
}

/* ------------------------------------------------------------ Деньги как факты */

let moneyQ = null;
let moveQ = null;
/** Деньги в портале по машине после начала аренды: возврат залога и оплата продления (не отменённые) */
function moneyAfter(vehicleId, sinceIso) {
  moneyQ ||= db.raw.prepare(`SELECT id, at, kind, category, amount, currency, thb, by_name FROM cash_moves
    WHERE deleted_at IS NULL AND vehicle_id = ? AND at > ?
      AND ((dir = 'out' AND kind = 'deposit_refund') OR (dir = 'in' AND (kind = 'extension' OR category = 'extension')))
    ORDER BY at DESC, id DESC`);
  return moneyQ.all(Number(vehicleId) || 0, sinceIso);
}
/** Запись денег ещё есть (не отменена) */
function moveAlive(id) {
  moveQ ||= db.raw.prepare('SELECT 1 FROM cash_moves WHERE id = ? AND deleted_at IS NULL');
  return Boolean(id && moveQ.get(Number(id)));
}

/** Конец последней аренды в Автопрокате (мс): уже прошёл и позже начала аренды портала */
function wsRentEnd(plate, sinceMs, now) {
  const car = (getWsSnapshot()?.cars || []).find((c) => plateKey(c.plate) === plateKey(plate));
  let end = null;
  for (const s of car?.segments || []) {
    const to = Date.parse(s.to);
    if (s.kind === 'rent' && to <= now && to > sinceMs && (!end || to > end)) end = to;
  }
  return end;
}

const moneyBrief = (m) => (m ? { id: m.id, at: m.at, amount: m.amount, currency: m.currency, thb: m.thb, by: m.by_name || null } : null);

export const MONEY_MODES = new Set(['money_return', 'money_extend', 'rent_stale']);

/**
 * Деньги как факты по машине из снимка портала: { key, rule, confidence, data } или null.
 * Аренда в портале открыта, срок прошёл, залог вернули после её начала — «вернули» (время — конец аренды в
 * Автопрокате, если он раньше возврата залога, иначе время возврата залога). Оплатили продление, в Автопрокате
 * срок позже — «продлили до даты Автопроката»
 */
export function moneyFact(car, now = Date.now(), wsOn = wsCompareOn()) {
  if (!car?.vehicleId || car.portalStatus !== 'rent' || car.holder?.kind !== 'rent' || !car.holder.from) return null;
  const start = Date.parse(car.holder.from);
  if (!Number.isFinite(start)) return null;
  const moves = moneyAfter(car.vehicleId, new Date(start).toISOString());
  const refund = moves.find((m) => m.kind === 'deposit_refund') || null;
  const ext = moves.find((m) => m.kind !== 'deposit_refund') || null;
  const key = plateKey(car.plate);
  const base = {
    plate: car.plate, model: car.model || '', vehicleId: car.vehicleId, portalStatus: 'rent', wsStatus: wsOn ? car.wsStatus || null : null,
    rentFrom: car.holder.from, until: car.until || null, refund: moneyBrief(refund), extension: moneyBrief(ext)
  };
  if (refund && car.overdue) {
    const wsFree = wsOn && car.wsStatus === 'free';
    const wsEnd = wsFree ? wsRentEnd(car.plate, start, now) : null;
    const refundAt = Date.parse(refund.at);
    const at = notBefore(car.plate, Math.min(wsEnd ? Math.min(wsEnd, refundAt) : refundAt, now), refundAt, now);
    // Залог вернули в конце аренды, после этого её не продлевали, и в Автопрокате она не идёт дальше — это возврат
    const atEnd = car.until && dayOf(refundAt) >= addDay(car.until, -1);
    const longer = (wsOn && car.wsStatus === 'rent') || extendedAt(car.plate) > refundAt;
    return { key: `moneyret:${key}:${refund.id}`, rule: 'money_return', confidence: !longer && (wsFree || atEnd) ? 92 : STATUS_RULES.money_return,
      data: { mode: 'money_return', ...base, wsEnd: iso(wsEnd), returnAt: iso(at), best: 'free' } };
  }
  // Две недели после срока: ни возврата, ни продления, ни денег за него, а в Автопрокате свободна — вернули,
  // отметить забыли. Возврат — последним днём аренды
  const days = car.overdue && car.until ? Math.round((Date.parse(dayOf(now)) - Date.parse(car.until)) / DAY_MS) : 0;
  if (days > STALE_RENT_DAYS && !ext && wsOn && car.wsStatus === 'free') {
    const wsEnd = wsRentEnd(car.plate, start, now);
    const planned = Date.parse(`${car.until}T16:00:00+07:00`);
    const at = notBefore(car.plate, Math.max(start + 3600000, wsEnd && Math.abs(wsEnd - planned) < 2 * DAY_MS ? wsEnd : planned), 0, now);
    return { key: `rentstale:${key}:${car.until}`, rule: 'rent_stale', confidence: STATUS_RULES.rent_stale,
      data: { mode: 'rent_stale', ...base, days, wsEnd: iso(wsEnd), returnAt: iso(at), best: 'free' } };
  }
  const dc = car.dateCheck;
  if (ext && wsOn && car.needsCheck && dc?.kind === 'ws_longer' && dc.wsUntil) {
    return { key: `moneyext:${key}:${dc.wsUntil}:${ext.id}`, rule: 'money_extend', confidence: STATUS_RULES.money_extend,
      data: { mode: 'money_extend', ...base, wsUntil: dc.wsUntil, portalUntil: dc.portalUntil || car.until || null, best: 'rent_ws' } };
  }
  return null;
}

/** Когда последний раз продлевали идущую аренду (отчёт или портал), мс; 0 — не продлевали */
function extendedAt(plate) {
  const r = statusHistories().get(plateKey(plate))?.rent;
  const steps = (r?.steps || []).filter((s) => s.kind === 'extension' || (s.kind === 'p_rent' && /^Extension\b/.test(String(s.note || ''))));
  return Math.max(0, ...steps.map((s) => s.ts || 0));
}

/**
 * Возврат — не раньше последнего события этой аренды (выдача, продление, оплата): иначе оно откроет её заново,
 * и машина останется «в аренде» (решение владельца 25.12, 8209 и 5313). Тогда — время возврата залога, если он
 * позже, иначе минута после события
 */
function notBefore(plate, at, refundAt, now) {
  const r = statusHistories().get(plateKey(plate))?.rent;
  const last = Math.max(0, r?.start || 0, ...(r?.steps || []).map((s) => s.ts || 0));
  if (at > last) return at;
  return Math.min(refundAt > last ? refundAt : last + 60000, Math.max(now, last + 1));
}

/** Залог по машине уже вернули (или просрочка больше двух недель) — решает Аналитик, «вернули?» в группе не нужен */
export const moneyReturnKey = (car, now = Date.now()) => {
  const f = moneyFact(car, now);
  return f?.rule === 'money_return' || f?.rule === 'rent_stale' ? f.key : null;
};

/* ------------------------------------------------------------ «Ремонт закончен» */

/**
 * Выдачи этой техники клиентам, от ранних: [{ start, end|null }]. Продление или новая дата в портале закрывает
 * прежнюю запись и открывает новую — это та же выдача: клиент машину не возвращал
 */
function issuesOf(plate) {
  const h = statusHistories().get(plateKey(plate));
  const all = [...(h?.rents || []).filter((r) => !r.past), ...(h?.rent ? [{ ...h.rent, end: null }] : [])].sort((a, b) => a.start - b.start);
  const out = [];
  for (const r of all) {
    const prev = out.at(-1);
    const c = prev?.last.closedBy;
    const o = r.opener;
    if (c && o && c.src === o.src && c.ref === o.ref && o.kind !== 'changed' && sameRent(prev.last, r)) Object.assign(prev, { end: r.end ?? null, last: r });
    else out.push({ start: r.start, end: r.end ?? null, last: r });
  }
  return out;
}

/** Выдача, которая идёт сейчас и началась после начала ремонта: { start } или null */
const openIssue = (plate, start) => issuesOf(plate).find((x) => x.end === null && x.start > start) || null;

/**
 * Когда человек последний раз подтвердил, что ремонт идёт (мс; 0 — не подтверждал): поменял «до», снова «в сервис»
 * в портале или группе, поставил заявку на ремонт, отменил снятие ремонта. Всё, что говорило «готова» раньше, уже не верно
 */
function lastTouch(v, start) {
  const key = plateKey(v.plate);
  const from = iso(start);
  const msg = q.serviceMsgs.all(v.plate, key, from).find((m) => !serviceDoneFor(m.text, v.plate));
  return Math.max(0, ...[q.touchLog.get(v.plate, from).at, q.serviceEvent.get(key, from).at, msg?.ts, q.jobMade.get(v.id, from).at, q.undone.get(from, `car:${key}`, v.id).at]
    .filter(Boolean).map((x) => Date.parse(x)));
}

/**
 * Сообщение группы «ремонт закончен / готова / вернулась в офис» об этой машине между началом ремонта и before.
 * Первое такое; если после него написали новый отчёт «в сервис» — считаем с него
 */
function doneMessage(plate, start, before) {
  let hit = null;
  for (const m of q.msgs.all(plate, plateKey(plate), iso(start), iso(before))) {
    if (serviceDoneFor(m.text, plate)) hit ||= m;
    else if (m.kind === 'service') hit = null;
  }
  return hit;
}

/**
 * Техника в ремонте в портале, а в рабочей группе после начала ремонта (и до выдачи клиенту) написали «ремонт
 * закончен / готова к аренде» с её номером: { msg, start }. Нет начала ремонта в журнале — не угадываем
 */
export function serviceDoneMsg(car, v, starts = repairStarts(), now = Date.now()) {
  if (!v || v.repair !== 'in_repair' || !car) return null;
  const start = starts.get(plateKey(car.plate));
  if (!start) return null;
  const msg = doneMessage(car.plate, Math.max(start, lastTouch(v, start)), openIssue(car.plate, start)?.start || now + 60000);
  return msg ? { msg, start } : null;
}

/**
 * Техника «в ремонте», а её выдали клиенту и получили деньги за аренду — ремонт закончен:
 * { start, end (мс), src: 'group' | 'job' | 'issue', msg, job, rent } или null. Конец ремонта всегда раньше
 * этой выдачи. Клиент сейчас с машиной (аренда открыта; продление — не новая выдача), и ремонт после выдачи
 * никто не подтверждал
 */
export function rentAfterRepair(car, v, starts = repairStarts(), now = Date.now()) {
  if (!v || v.repair !== 'in_repair' || !car) return null;
  const start = starts.get(plateKey(car.plate));
  if (!start) return null;
  const first = openIssue(car.plate, start)?.start;
  if (!first || lastTouch(v, start) > first) return null;
  const rent = rentsSince(v.id, start, now).find((r) => r.open && r.client && !r.free && r.paid > 0);
  if (!rent) return null;
  const msg = doneMessage(car.plate, start, first);
  const job = msg ? null : q.jobDone.get(v.id, iso(start), iso(first)) || null;
  const end = msg ? Date.parse(msg.ts) : job ? Date.parse(job.stage_at) : dayBefore(first, start);
  return { start, end, src: msg ? 'group' : job ? 'job' : 'issue', msg, job, rent };
}

/** День перед выдачей, но не раньше начала ремонта */
const dayBefore = (issue, start) => Math.max(issue - DAY_MS, Math.min(start + 60000, issue - 1000));

/**
 * Механик закрыл заявку на ремонт, а техника так и осталась «в ремонте» (после закрытия «до» никто не менял):
 * { jobId, at, by, email } или null — Аналитик спросит механика «готова?» (analystQuestions.js)
 */
export function closedRepairJob(v, starts = repairStarts(), now = Date.now()) {
  if (!v || v.repair !== 'in_repair') return null;
  const start = starts.get(plateKey(v.plate));
  if (!start) return null;
  const job = q.jobDone.get(v.id, iso(start), iso(now + 1000));
  if (!job || lastTouch(v, start) > Date.parse(job.stage_at)) return null;
  return { jobId: job.id, at: job.stage_at, by: job.stage_by, email: q.jobCloser.get(job.id)?.by_email || null };
}

/**
 * Сообщение «ремонт закончен», которое Наблюдатель записал не так (без машины или видом), уже сделало своё дело:
 * ремонт этой машины снят. Вопрос «какая запись верна» больше не нужен
 */
export function doneMsgApplied(d) {
  const plate = (d?.fix?.main || [])[0] || d?.plate;
  if (!plate || !['note', 'service'].includes(d?.fix?.kind) || !['note', 'service'].includes(d?.record?.kind)) return false;
  if ((d.diff || []).some((x) => x !== 'kind' && x !== 'plate') || !serviceDoneFor(d.text, plate)) return false;
  const v = vehicleByPlate(plate);
  return Boolean(v) && v.repair === 'ok';
}

/** Предложения: ремонт закончен (сам) и брони только в Автопрокате (вопрос). handled — номера */
export function statusRuleProposals(snap, now, out, hyps, handled, extra = {}) {
  const starts = repairStarts();
  const wsOn = wsCompareOn();
  for (const car of snap?.cars || []) {
    const key = plateKey(car.plate);
    const v = car.vehicleId ? getVehicle(car.vehicleId) : null;
    const base = v ? { mode: 'service_done', plate: car.plate, model: car.model || '', vehicleId: v.id, portalStatus: car.portalStatus,
      wsStatus: wsOn ? car.wsStatus : null, repairUntil: v.repairUntil || null, best: 'free' } : null;
    const msgData = (m) => (m ? { msgId: m.id, msgBy: m.author_name || null, text: clip(m.text) } : {});
    // Выдали клиенту и получили деньги — ремонт закончен (решение владельца 22.12)
    const rented = rentAfterRepair(car, v, starts, now);
    if (rented) {
      out.push({ key: `rentrepair:${key}:${rented.start}:${rented.rent.id}`, rule: 'rent_ends_repair', kind: 'status', target: `car:${key}`,
        confidence: STATUS_RULES.rent_ends_repair,
        data: { ...base, why: 'rent', msgAt: iso(rented.end), endSrc: rented.src, ...msgData(rented.msg),
          jobId: rented.job?.id || null, jobBy: rented.job?.stage_by || null, repairFrom: iso(rented.start),
          rent: { id: rented.rent.id, num: rented.rent.num, from: iso(rented.rent.start), client: rented.rent.client.name || null, paid: rented.rent.paid } } });
      handled.add(key);
      continue;
    }
    const done = serviceDoneMsg(car, v, starts, now);
    if (done) {
      const m = done.msg;
      const wsAgrees = !wsOn || !car.wsStatus || car.wsStatus === 'free';
      out.push({ key: `svcdone:${key}:${m.id}`, rule: 'group_service_done', kind: 'status', target: `car:${key}`,
        confidence: wsAgrees ? STATUS_RULES.group_service_done : WS_BUSY_CONF,
        data: { ...base, msgAt: m.ts, ...msgData(m), repairFrom: iso(done.start) } });
      handled.add(key);
      continue;
    }
    // Деньги как факты: залог вернули — «вернули», оплатили продление — «продлили» (до даты Автопроката)
    const mf = moneyFact(car, now, wsOn);
    if (mf) {
      const p = { key: mf.key, rule: mf.rule, kind: 'status', target: `car:${key}`, data: mf.data };
      (mf.confidence >= 90 ? out : hyps).push({ ...p, confidence: mf.confidence });
      handled.add(key);
      continue;
    }
    // Аренда без даты возврата, а в Автопрокате срок есть — «внести дату из Автопроката?» (решение 18.12).
    // Аренда в Автопрокате дальше окна (срока не видно) — только предупреждение: дату вносят в карточке аренды
    const nd = wsOn ? car.noDate : null;
    if (nd && !nd.open && nd.src === 'group' && nd.ref) {
      hyps.push({ key: `nodate:${key}:${nd.wsUntil}`, rule: 'rent_nodate', kind: 'status', target: `car:${key}`, confidence: STATUS_RULES.rent_nodate,
        data: { mode: 'rent_nodate', plate: car.plate, model: car.model || '', vehicleId: car.vehicleId || null, portalStatus: 'rent', wsStatus: car.wsStatus,
          rentFrom: nd.from, wsUntil: nd.wsUntil, src: nd.src, ref: nd.ref, best: 'rent_ws' } });
    }
    // Даты будущих броней (портал, Автопрокат, группа) и пересечения броней в портале
    bookingRuleProposals({ ...car, bookingChecks: wsOn ? car.bookingChecks : [] }, now, out, hyps, snap?.cars || [], extra.repeats || [], wsOn);
    if (!wsOn) continue;
    for (const b of car.wsOnly || []) {
      const since = wsChangedMs(car.plate);
      if (since && workingMinutes(since, now) < WAIT_MIN) continue;
      hyps.push({ key: `wsbook:${b.sig}`, rule: 'ws_only_booking', kind: 'status', target: `car:${key}`, confidence: STATUS_RULES.ws_only_booking,
        data: { mode: 'ws_booking', plate: car.plate, model: car.model || '', vehicleId: car.vehicleId || null, from: b.from, to: b.to, seen: b.seen, sig: b.sig,
          portalStatus: car.portalStatus, wsStatus: car.wsStatus, best: 'reserve' } });
    }
    // Аренда сейчас только в Автопрокате (решение 18.12): «Внести аренду?» — по скриншоту Автопроката
    // (перенос, как броней: клиент со скриншота, без отчёта в группу и без денег) или «Аренды нет»
    const wr = car.wsRent;
    if (wr && !car.needsCheck) {
      const since = wsChangedMs(car.plate);
      if (since && workingMinutes(since, now) < WAIT_MIN) continue;
      hyps.push({ key: wr.sig, rule: 'ws_only_rent', kind: 'status', target: `car:${key}`, confidence: STATUS_RULES.ws_only_rent,
        data: { mode: 'ws_rent', plate: car.plate, model: car.model || '', vehicleId: car.vehicleId || null, from: wr.from, fromOpen: Boolean(wr.fromOpen),
          to: wr.to, seen: wr.seen, sig: wr.sig, portalStatus: car.portalStatus, wsStatus: car.wsStatus, best: 'rent' } });
    }
  }
  // Уже закончилась, а в портал её не внесли (решение 25.12): спрашиваем, пока не внесут или не отметят ошибкой
  if (wsOn) hyps.push(...endedRentHyps(snap?.cars || [], now, STATUS_RULES.ws_only_rent));
}

/* ------------------------------------------------------------ Варианты ответа */

/** Даты статуса в портале: аренда — с выдачи до срока, бронь, ремонт — с начала до «до», свободна — с какого момента */
function portalDates(car, status) {
  if (!car) return {};
  const h = car.holder;
  if (status === 'rent') return { from: h?.kind === 'rent' ? h.from : null, to: car.until || h?.to || null };
  if (status === 'reserve') return { from: h?.from || null, to: h?.to || null };
  if (status === 'service') return { from: car.repair?.from || null, to: car.repair?.until || null };
  return { from: car.source?.at || null };
}

const STATUS_ORDER = ['free', 'service', 'rent', 'reserve'];

/**
 * Варианты: [{ key, status, from, to, srcs: ['group'|'portal'|'ws'], act }], act — что сделает «Да»:
 * portal (верно: портал), ws (верно: Автопрокат), end_service (снять ремонт), no_booking («Брони нет»),
 * form (открыть окно портала с машиной и датами)
 */
export function statusOptions(d, car, now = Date.now()) {
  if (isBookingMode(d)) return bookingOptions(d);
  if (d.mode === 'rent_stale') {
    return [
      { key: 'free', status: 'free', from: d.returnAt, to: null, srcs: ['ws'], act: 'return' },
      { key: 'rent', status: 'rent', from: d.rentFrom || null, to: d.until || null, srcs: ['portal'], act: 'keep' }
    ];
  }
  if (d.mode === 'money_return') {
    // «Вернули» — по возврату залога (и Автопрокату, если там свободна); «Ещё в аренде» — как в портале
    return [
      { key: 'free', status: 'free', from: d.returnAt, to: null, srcs: d.wsStatus === 'free' ? ['money', 'ws'] : ['money'], act: 'return' },
      { key: 'rent', status: 'rent', from: d.rentFrom || null, to: d.until || null, srcs: ['portal'], act: 'keep' }
    ];
  }
  if (d.mode === 'money_extend') {
    return [
      { key: 'rent_ws', status: 'rent', from: d.rentFrom || null, to: d.wsUntil, srcs: ['ws', 'money'], act: 'ws' },
      { key: 'rent_portal', status: 'rent', from: d.rentFrom || null, to: d.portalUntil, srcs: ['portal'], act: 'portal' }
    ];
  }
  if (d.mode === 'rent_nodate') {
    // «Да» — срок как в Автопрокате; другая дата — карточка техники (там «Изменить» у аренды)
    return [
      { key: 'rent_ws', status: 'rent', from: d.rentFrom || null, to: d.wsUntil, srcs: ['ws'], act: 'rent_until' },
      { key: 'r_other', status: 'r_other', from: d.rentFrom || null, to: null, srcs: [], act: 'card' }
    ];
  }
  if (d.mode === 'ws_rent') {
    // «Да» — окно переноса из Автопроката с этой арендой (скриншот), «Аренды нет» — «Верно: портал»
    return [
      { key: 'rent', status: 'rent', from: d.fromOpen ? null : d.from, to: d.to || null, srcs: ['ws'], act: 'shot' },
      { key: 'none', status: 'r_none', from: null, to: null, srcs: ['portal'], act: 'no_rent' }
    ];
  }
  if (d.mode === 'ws_booking') {
    return [
      { key: 'reserve', status: 'reserve', from: d.from, to: d.to || d.seen || null, srcs: ['ws'], act: 'form' },
      { key: 'none', status: 'none', from: d.from, to: d.to || d.seen || null, srcs: ['group', 'portal'], act: 'no_booking' }
    ];
  }
  const opts = [];
  const add = (o) => {
    if (!o.status) return;
    const same = opts.find((x) => x.status === o.status);
    if (!same) { opts.push({ key: o.status, ...o, srcs: [...o.srcs] }); return; }
    for (const s of o.srcs) if (!same.srcs.includes(s)) same.srcs.push(s);
    if (!same.from) same.from = o.from || null;
    if (!same.to) same.to = o.to || null;
  };
  const ps = car?.portalStatus || d.portalStatus || null;
  if (d.mode === 'service_done') add({ status: 'free', from: d.msgAt, to: null, srcs: ['group'] });
  if (ps) add({ status: ps, ...portalDates(car, ps), srcs: car?.source?.kind === 'group' && ps !== 'service' ? ['group', 'portal'] : ['portal'] });
  const wsOn = wsCompareOn();
  const w = wsOn && (car?.wsStatus || d.wsStatus) ? (wsNow(d.plate, now) || { status: car?.wsStatus || d.wsStatus }) : null;
  if (w) add({ status: car?.wsStatus || w.status, from: w.from, to: w.to, srcs: ['ws'] });
  for (const o of opts) {
    o.act = o.status === ps ? 'portal'
      : o.status === 'free' && ps === 'service' ? 'end_service'
        : o.status === 'free' && (ps === 'rent' || ps === 'reserve') && car?.wsStatus === 'free' ? 'ws'
          : 'form';
  }
  return opts.sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status));
}

/** Что Аналитик считает вероятнее: ключ варианта (старые вопросы — «portal» / «ws» → статус) */
export function bestKey(d, options) {
  const b = d.best;
  if (b === undefined || b === null) return null;
  if (isBookingMode(d)) return options.some((o) => o.key === String(b)) ? String(b) : null;
  const key = b === 'portal' ? d.portalStatus : b === 'ws' ? d.wsStatus : String(b);
  return options.some((o) => o.key === key) ? key : null;
}

/** Что впереди по машине: ближайшие брони (портал и только Автопрокат) */
export function nextOf(car, now = Date.now()) {
  const today = dayOf(now);
  return (car?.plan || []).filter((p) => p.kind === 'reserve' && p.from > today).slice(0, 3)
    .map((p) => ({ from: p.from, to: p.to || null, src: p.src === 'ws' ? 'ws' : 'portal', client: p.client ? clip(typeof p.client === 'object' ? p.client.name : p.client, 60) : null }));
}

/** Для вкладки: варианты словами, что вероятнее, что впереди по машине */
export function statusView(d, car, now = Date.now()) {
  const options = statusOptions(d, car, now);
  return { options, best: bestKey(d, options), next: nextOf(car, now), mode: d.mode || null, vehicleId: car?.vehicleId || d.vehicleId || null };
}

/** Ключ ответа → вариант (старые ответы «portal» / «ws» — тоже) */
export function optionOf(d, options, answer) {
  // Бронь: вариант из списка; «куда переносим?» — и госномер другой машины («#7051» на «напишите номер»)
  if (isBookingMode(d)) return bookingOptionOf(d, options, answer);
  const key = answer === 'portal' ? d.portalStatus : answer === 'ws' ? d.wsStatus : answer;
  const o = options.find((x) => x.key === key);
  if (o) return o;
  // Аренда без даты возврата, дату назвали сами («until 10.01») — как «да», только со своей датой
  const until = d.mode === 'rent_nodate' && /^until:(\d{4}-\d{2}-\d{2})$/.exec(String(answer))?.[1];
  if (until) return { ...options.find((x) => x.act === 'rent_until'), key: String(answer), to: until, srcs: ['group'] };
  // Старый вопрос: «ws» — Автопрокат прав, даже если сейчас статусы совпали иначе
  if (answer === 'ws') return { key: 'ws', status: d.wsStatus, act: 'ws', srcs: ['ws'] };
  if (answer === 'portal') return { key: 'portal', status: d.portalStatus, act: 'portal', srcs: ['portal'] };
  return null;
}

/* ------------------------------------------------------------ Сделать и отменить */

/**
 * Применить вариант: car — из снимка портала, d — данные вопроса, by — кто ({ email, name }).
 * Возвращает, что нужно для отмены. act 'form' сервер не делает (это окно портала) — HttpError у вызывающего
 */
export function applyStatusOption(o, { car, d, by, note }) {
  if (String(o.act).startsWith('book_')) return applyBookingOption(o, { car, d, by });
  if (o.act === 'portal') {
    if (car?.needsCheck) addCheck(car, 'portal', by, note);
    return { checkId: car?.needsCheck ? lastCheckOf(car.plate)?.id || null : null };
  }
  if (o.act === 'ws') {
    addCheck(car, 'ws', by, note);
    return { checkId: lastCheckOf(car.plate)?.id || null };
  }
  if (o.act === 'end_service') {
    const v = getVehicle(d.vehicleId || car?.vehicleId);
    if (!v || v.repair !== 'in_repair') return null;
    // Время — сообщения группы («ремонт закончен»), иначе сейчас
    let at = Math.min(Date.parse(d.msgAt || '') || Date.now(), Date.now());
    // Машина уже у клиента: «свободна» после выдачи закрыла бы его аренду. Выдали после начала ремонта — ремонт
    // закончился до выдачи (день перед ней). Конец ремонта попал внутрь аренды (идёт или уже закрыта) — только
    // снимаем отметку: событие «свободна» обрезало бы эту аренду
    const start = repairStarts().get(plateKey(v.plate)) || null;
    const issue = start ? openIssue(v.plate, start) : null;
    if (issue && at >= issue.start) at = dayBefore(issue.start, start);
    const during = issuesOf(v.plate).some((x) => x.start <= at && (x.end ?? Infinity) > at);
    const ev = during ? null : addStatusEvent(v, { kind: 'free', note }, by, at);
    const logId = setRepair(v.id, 'ok', by.email, undefined, new Date(at).toISOString());
    return { eventId: ev?.id || null, logId: logId || null, vehicleId: v.id, oldUntil: v.repairUntil || null, freeAt: new Date(at).toISOString(), closedAt: new Date().toISOString() };
  }
  if (o.act === 'no_rent') {
    // Аренды нет — «Ошибка в Автопрокате» (wsMissing.js); машина ещё «в аренде» — и «Верно: портал»
    const row = endedOf(d) || (car?.wsRent ? { plate: car.plate, from: d.from, fromOpen: Boolean(d.fromOpen) } : null);
    if (!row) return null;
    const m = markWsMistake(row, by, car);
    return { checkId: m.checkId, wsMistake: m.sig };
  }
  if (o.act === 'no_booking') {
    ignoreWsBooking(d.plate, d.from, d.to || 'open', by);
    return { sig: d.sig || null };
  }
  if (o.act === 'return') {
    // Возврат по деньгам: событие «свободна» со времени возврата (аренда в портале закрывается; в группу не пишем)
    const v = getVehicle(d.vehicleId || car?.vehicleId);
    if (!v) return null;
    // Не раньше последнего продления — иначе аренда осталась бы открытой
    const now = Date.now();
    const at = notBefore(v.plate, Math.min(Date.parse(o.from || d.returnAt || '') || now, now), 0, now);
    const ev = addStatusEvent(v, { kind: 'free', note: note || moneyNote(d) }, by, at);
    return { eventId: ev.id, vehicleId: v.id, freeAt: iso(at) };
  }
  // «Ещё в аренде» — портал не меняется; дальше Аналитик спросит в группе, как обычно
  if (o.act === 'keep') return { kept: true };
  if (o.act === 'rent_until') {
    // Срок аренды — исправлением отчёта группы, который её открыл (сам отчёт не меняется). Было исправление —
    // его даты начала и клиента сохраняем, для «Отменить» запоминаем, как было
    if (d.src !== 'group' || !d.ref || !/^\d{4}-\d{2}-\d{2}$/.test(String(o.to || ''))) return null;
    const ref = `group:${d.ref}`;
    const old = getStatusFix(ref);
    setStatusFix(ref, { from: old?.date_from || null, to: o.to, clientName: old?.client_name || '', clientPhone: old?.client_phone || '' }, by);
    return { fixRef: ref, until: o.to,
      oldFix: old ? { from: old.date_from || null, to: old.date_to || null, clientName: old.client_name || '', clientPhone: old.client_phone || '', by: old.by_name || '' } : null };
  }
  return null;
}

/** Заметка к возврату по деньгам */
function moneyNote(d) {
  if (d.mode === 'rent_stale') return `🔎 Аналитик: аренда кончилась ${dm(d.until)}, ${d.days} дн. ни продления, ни возврата, в Автопрокате свободна`;
  const r = d.refund;
  return `🔎 Аналитик: залог вернули${r ? ` ${String(r.at).slice(0, 10)} (${r.amount} ${r.currency}${r.by ? `, ${r.by}` : ''})` : ''}${d.wsStatus === 'free' ? ', в Автопрокате свободна' : ''}`;
}

/** Отменить «снять ремонт» Аналитика: событие «свободна» отменено, ремонт — как был (с прежним «до») */
export function undoEndService(d, staff) {
  if (d.eventId) { try { undoEvent(d.eventId, staff); } catch { /* уже отменено */ } }
  // Возврат по деньгам: только событие «свободна» (ремонта не было)
  if (MONEY_MODES.has(d.mode)) return;
  const v = getVehicle(d.vehicleId);
  if (v && v.repair === 'ok') {
    restoreRepair(v.id, 'in_repair', d.oldUntil, { logId: d.logId, logBy: 'ai:analyst', by: staff.email });
    // Заявка, которая закрылась сама вместе с ремонтом, — снова в работе (с тем же механиком)
    if (d.closedAt) reopenRepairJob(v.id, d.closedAt, staff);
  }
}

/** Отменить «внести дату возврата»: исправление отчёта — как было (или убрать) */
export function undoRentUntil(d) {
  if (!d.fixRef) return;
  const o = d.oldFix;
  if (o) setStatusFix(d.fixRef, { from: o.from, to: o.to, clientName: o.clientName, clientPhone: o.clientPhone }, { name: o.by || '🔎 Аналитик' });
  else clearStatusFix(d.fixRef);
}

/** Вопрос ещё в силе? (ремонт ещё стоит и начался до сообщения; бронь только в Автопрокате ещё есть) */
export function statusRuleValid(d, car) {
  if (isBookingMode(d)) return bookingRuleValid(d, car);
  if (d.mode === 'service_done') {
    const v = getVehicle(d.vehicleId);
    if (!v || v.repair !== 'in_repair') return false;
    const start = repairStarts().get(plateKey(d.plate));
    return Boolean(start) && start < Date.parse(d.msgAt);
  }
  if (d.mode === 'ws_booking') return Boolean(car && (car.wsOnly || []).some((b) => b.sig === d.sig));
  if (d.mode === 'ws_rent') return wsRentValid(d, car);
  // Дату внесли (в карточке или ответом) или в Автопрокате срок другой — вопрос снят
  if (d.mode === 'rent_nodate') return Boolean(car?.noDate && !car.noDate.open && car.noDate.wsUntil === d.wsUntil);
  if (d.mode === 'money_return') {
    return Boolean(car && car.portalStatus === 'rent' && car.overdue && (car.until || null) === (d.until || null) && moveAlive(d.refund?.id));
  }
  if (d.mode === 'rent_stale') return Boolean(car && car.portalStatus === 'rent' && car.overdue && (car.until || null) === (d.until || null) && car.wsStatus === 'free');
  if (d.mode === 'money_extend') {
    return Boolean(car && car.needsCheck && car.dateCheck?.kind === 'ws_longer' && car.dateCheck.wsUntil === d.wsUntil && moveAlive(d.extension?.id));
  }
  return null;
}

