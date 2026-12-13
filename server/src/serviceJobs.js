/**
 * ============================================================================
 * Заявки механику — вкладка «🔧 Сервис» и мини-CRM механика в «Игре»
 * ============================================================================
 * Внешние заявки ставит сам портал (по срокам и фактам):
 *   maintenance — ТО по сервисной книжке: «пора» и «скоро» (vehicleCare.serviceState);
 *   repair      — в карточке «Нужен ремонт» или техника «в ремонте» (карточка или статус в «Парке», в т.ч. из WS) без заявки;
 *   prep        — подготовка к выдаче (бронь на ближайшие дни) — если включено в «Настройках».
 * Внутренние (task) — от сотрудников: владелец, админ, менеджер ставят задачу механику.
 * Налог и ОСАГО — работа менеджера, сюда не попадают.
 *
 * Этапы: new (новая) → accepted (принял) → work (в работе) → parts (ждёт запчасти) → done | lost.
 * «В работе» может поставить технике «в ремонте» (её нельзя выдать), «Готово» — вернуть «свободна»
 * и записать работу в сервисную книжку. Смену статуса техники делает портал (setStatusApplier).
 *
 * Права: «🔧 Сервис: меняет» — ведёт заявки по этапам (механик, владелец, админ);
 * «смотрит» — видит, ставит заявки механику, пишет комментарии (менеджер).
 * ============================================================================
 */

import * as db from './db.js';
import { HttpError, sendJson, readJson } from './http.js';
import { can } from './roles.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { activeStaff } from './access.js';
import { findStaff } from './staffUsers.js';
import { config } from './config.js';
import { telegramEnabled, sendMessage } from './telegram/api.js';
import { escapeHtml } from './format.js';
import { gReport as g } from './groupTexts.js';
import { taskNotify } from './internalRequests.js';
import { listVehicles, getVehicle, setRepair, keyOf } from './fleetStore.js';
import { getPortalSnapshot } from './fleet.js';
import { isSold } from './sold.js';
import { careIntervals, serviceState, addServiceRecord, CareError, WORKS } from './vehicleCare.js';
import { todayIso } from './dates.js';

export const JOB_STAGES = ['new', 'accepted', 'work', 'parts', 'done', 'lost'];
export const JOB_OPEN = ['new', 'accepted', 'work', 'parts'];
export const JOB_KINDS = ['task', 'maintenance', 'repair', 'prep'];
export const PRIORITIES = ['normal', 'high', 'urgent'];
export const PREP_TYPES = ['scooter', 'motorcycle', 'car'];
const DAY = 86400000;

export class JobError extends Error {
  constructor(code, status = 400) { super(code); this.code = code; this.status = status; }
}

let Q = null;
const q = () => Q || (Q = {
  get: db.raw.prepare('SELECT * FROM service_jobs WHERE id = ?'),
  byKey: db.raw.prepare('SELECT * FROM service_jobs WHERE auto_key = ?'),
  open: db.raw.prepare(`SELECT * FROM service_jobs WHERE stage IN ('new', 'accepted', 'work', 'parts') ORDER BY id`),
  recent: db.raw.prepare(`SELECT * FROM service_jobs WHERE stage IN ('new', 'accepted', 'work', 'parts') OR updated_at >= ? ORDER BY id DESC LIMIT 400`),
  insert: db.raw.prepare(`INSERT INTO service_jobs (kind, auto_key, vehicle_id, plate, title, details, info, due, priority, stage, stage_at,
      assignee_email, assignee_name, created_at, created_by_email, created_by_name, updated_at)
    VALUES (@kind, @auto_key, @vehicle_id, @plate, @title, @details, @info, @due, @priority, @stage, @at, @assignee_email, @assignee_name, @at, @by_email, @by_name, @at)`),
  info: db.raw.prepare('UPDATE service_jobs SET info = ?, due = ?, priority = ?, updated_at = updated_at WHERE id = ?'),
  edit: db.raw.prepare('UPDATE service_jobs SET vehicle_id = ?, plate = ?, title = ?, details = ?, due = ?, priority = ?, updated_at = ? WHERE id = ?'),
  assign: db.raw.prepare('UPDATE service_jobs SET assignee_email = ?, assignee_name = ?, updated_at = ? WHERE id = ?'),
  stage: db.raw.prepare('UPDATE service_jobs SET stage = ?, stage_at = ?, stage_by = ?, updated_at = ? WHERE id = ?'),
  repairSet: db.raw.prepare('UPDATE service_jobs SET repair_set = ? WHERE id = ?'),
  notes: db.raw.prepare('SELECT * FROM service_job_notes WHERE job_id = ? ORDER BY id'),
  note: db.raw.prepare('INSERT INTO service_job_notes (job_id, at, by_email, by_name, kind, text) VALUES (?, ?, ?, ?, ?, ?)'),
  bookSince: db.raw.prepare('SELECT 1 FROM vehicle_service WHERE vehicle_id = ? AND deleted = 0 AND at >= ? LIMIT 1')
});

const nowIso = (now = Date.now()) => new Date(now).toISOString();
const nameOf = (staff) => String(staff?.name || staff?.email || '').slice(0, 80);
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ').trim().slice(0, max);
const parse = (s) => { try { return JSON.parse(s || 'null'); } catch { return null; } };
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const bkkDay = (ms) => new Date(ms + 7 * 3600000).toISOString().slice(0, 10);
const modelOf = (v) => (v ? v.clientModel || [v.brand, v.model].filter(Boolean).join(' ') : '');

/* ------------------------------------------------------------ Права */

export const canSeeJobs = (staff) => can(staff, 'service.view') || can(staff, 'service.edit');
export const canLeadJobs = (staff) => can(staff, 'service.edit');

function rights(row, staff) {
  const open = JOB_OPEN.includes(row.stage);
  const lead = canLeadJobs(staff);
  const own = row.created_by_email === staff.email;
  return {
    accept: lead && row.stage === 'new',
    work: lead && ['new', 'accepted', 'parts'].includes(row.stage),
    parts: lead && ['accepted', 'work'].includes(row.stage),
    done: lead && open,
    cancel: open && (lead || (own && row.kind === 'task')),
    edit: open && row.kind === 'task' && (own || isOwnerOrAdmin(staff)),
    assign: open && lead,
    comment: true
  };
}

/** Механики — кому можно поставить заявку: у роли «🔧 Сервис: меняет» (кроме владельца) */
export function mechanics() {
  return activeStaff().filter((s) => s.email && s.roleId !== 'owner' && can({ role: s.roleId }, 'service.edit'))
    .map((s) => ({ email: s.email, name: s.name || s.email })).sort((a, b) => a.name.localeCompare(b.name));
}

/** Механики без почты в «Доступах»: в портал не входят, заявку им не поставить — в «Кому» с подсказкой */
export function mechanicsNoEmail() {
  return activeStaff().filter((s) => !s.email && s.name && s.roleId !== 'owner' && can({ role: s.roleId }, 'service.edit'))
    .map((s) => s.name).sort((a, b) => a.localeCompare(b));
}

/* ------------------------------------------------------------ Подготовка к выдаче (настройка) */

const PREP_KEY = 'service.prep';
export const PREP_TEXT = 'Помыть, заправить, проверить давление шин, свет и тормоза, сфотографировать';

/**
 * «Подготовка к выдаче» — заявка механику перед бронью: on — включено; days — за сколько дней
 * до выдачи (0 — в день выдачи, 1 — накануне); types — какой технике; text — что сделать
 */
export function prepSettings() {
  let s = {};
  try { s = JSON.parse(db.getSetting(PREP_KEY) || '{}') || {}; } catch { /* по умолчанию */ }
  return {
    on: s.on === true,
    days: [0, 1, 2, 3].includes(s.days) ? s.days : 1,
    types: Array.isArray(s.types) ? PREP_TYPES.filter((t) => s.types.includes(t)) : [...PREP_TYPES],
    text: typeof s.text === 'string' && s.text.trim() ? s.text.trim().slice(0, 500) : PREP_TEXT
  };
}

export function setPrepSettings(input) {
  const cur = prepSettings();
  const days = input?.days === undefined ? cur.days : Number(input.days);
  if (![0, 1, 2, 3].includes(days)) throw new JobError('bad_days');
  const types = Array.isArray(input?.types) ? PREP_TYPES.filter((t) => input.types.includes(t)) : cur.types;
  if (!types.length) throw new JobError('no_types');
  const next = {
    on: input?.on === undefined ? cur.on : input.on === true,
    days, types,
    text: input?.text === undefined ? cur.text : clean(input.text, 500) || PREP_TEXT
  };
  db.setSetting(PREP_KEY, JSON.stringify(next));
  return next;
}

/* ------------------------------------------------------------ Внешние заявки (ставит портал) */

let lastSync = 0;
let syncing = null;

function insertJob(fields, now) {
  const at = nowIso(now);
  const id = Number(q().insert.run({
    kind: fields.kind, auto_key: fields.key || null, vehicle_id: fields.vehicle?.id || null, plate: fields.vehicle?.plate || null,
    title: fields.title || null, details: fields.details || null, info: fields.info ? JSON.stringify(fields.info) : null,
    due: fields.due || null, priority: fields.priority || 'normal', stage: fields.stage || 'new', at,
    assignee_email: fields.assignee?.email || null, assignee_name: fields.assignee?.name || null,
    by_email: fields.by?.email || null, by_name: fields.by ? nameOf(fields.by) : null
  }).lastInsertRowid);
  q().note.run(id, at, fields.by?.email || null, fields.by ? nameOf(fields.by) : null, fields.kind === 'task' ? 'create' : 'auto', fields.stage === 'work' ? 'in_repair' : null);
  return q().get.get(id);
}

// Заявки по статусу «ремонт» в «Парке»: ключ svc:<техника>:<когда вошла в ремонт>; эпизоды — в настройке
const SVC_PREFIX = 'svc:';
const SVC_SEEN_KEY = 'service.svcSeen';
const isSvcKey = (key) => String(key || '').startsWith(SVC_PREFIX);
function svcSeen() {
  try {
    const m = JSON.parse(db.getSetting(SVC_SEEN_KEY) || '{}');
    return m && typeof m === 'object' && !Array.isArray(m) ? m : {};
  } catch { return {}; }
}

// Механик закрыл заявку «Ремонт», а технику оставил «в ремонте» (галочка «Техника свободна» снята):
// пока длится этот ремонт, новую заявку по технике не ставим. { vehicleId: когда закрыл }
const REPAIR_HOLD_KEY = 'service.repairHold';
function repairHold() {
  try {
    const m = JSON.parse(db.getSetting(REPAIR_HOLD_KEY) || '{}');
    return m && typeof m === 'object' && !Array.isArray(m) ? m : {};
  } catch { return {}; }
}

function autoClose(row, stage, code, now) {
  const at = nowIso(now);
  q().stage.run(stage, at, null, at, row.id);
  q().note.run(row.id, at, null, null, stage === 'done' ? 'auto_done' : 'auto_lost', code);
  console.log(`Service job S-${row.id} (${row.kind} #${row.plate || '—'}) auto ${stage}: ${code}`);
}

/**
 * Ремонт удалил админ (поставили по ошибке): авто-заявки «Ремонт» по этой технике снять («не нужна»).
 * Заявки, которые поставили люди, не трогаем
 */
export function dropAutoRepairJobs(vehicleId, now = Date.now()) {
  let n = 0;
  for (const row of q().open.all()) {
    if (row.kind !== 'repair' || row.vehicle_id !== Number(vehicleId) || !row.auto_key) continue;
    autoClose(row, 'lost', 'status_deleted', now);
    n += 1;
  }
  return n;
}

/**
 * Свести внешние заявки с фактами: новые — поставить, неактуальные — закрыть.
 * ТО: ключ — по «следующему ТО» (новая запись с маслом даёт новый ключ). Ушло из «пора/скоро» —
 * если в книжке после заявки есть запись, «готово», иначе новая заявка отменяется.
 * Ремонт: «Нужен ремонт» или «в ремонте» без открытой заявки по этой технике — новая заявка;
 * в карточке ремонт снят — заявка «готово». Статус «ремонт» в «Парке» (в т.ч. из WS) без заявки — заявка
 * «В ремонте» (одна на заход в ремонт), вышла из ремонта — «готово». Подготовка: брони на ближайшие дни (по настройке).
 */
export function syncJobs(cars = null, now = Date.now()) {
  const today = todayIso(new Date(now));
  const intervals = careIntervals();
  const vehicles = listVehicles().filter((v) => !isSold(v.plate));
  const byId = new Map(vehicles.map((v) => [v.id, v]));
  const byKey = new Map(vehicles.map((v) => [keyOf(v.plate), v]));
  const want = new Map();
  // Статус техники в «Парке» (действующий: портал, проверка или WS) — для заявок «В ремонте»
  const statusOf = new Map();
  const wsOnly = new Set();
  for (const c of Array.isArray(cars) ? cars : []) {
    const v = byKey.get(keyOf(c.plate));
    if (!v || !c.status) continue;
    statusOf.set(v.id, c.status);
    if (c.source?.kind === 'ws') wsOnly.add(v.id);
  }

  for (const v of vehicles) {
    const s = serviceState(v, today, intervals);
    if (s.level !== 'due' && s.level !== 'soon') continue;
    want.set(`to:${v.id}:${s.nextKm ?? ''}:${s.nextDate ?? ''}`, {
      kind: 'maintenance', vehicle: v,
      due: s.nextDate || (s.level === 'due' ? today : null),
      priority: s.level === 'due' ? 'high' : 'normal',
      info: { level: s.level, kmLeft: s.kmLeft, daysLeft: s.daysLeft, nextKm: s.nextKm, nextDate: s.nextDate, mileage: v.mileage ?? null }
    });
  }
  const prep = prepSettings();
  if (prep.on && Array.isArray(cars)) {
    const last = addDays(today, prep.days);
    for (const c of cars) {
      const v = byKey.get(keyOf(c.plate));
      if (!v || !prep.types.includes(v.type)) continue;
      for (const s of c.segments || []) {
        if (s.kind !== 'reserve') continue;
        const day = bkkDay(typeof s.from === 'number' ? s.from : Date.parse(s.from));
        if (day < today || day > last) continue;
        want.set(`prep:${v.id}:${day}`, { kind: 'prep', vehicle: v, due: day, priority: 'normal', info: { pickup: day, text: prep.text } });
      }
    }
  }

  let added = 0;
  let closed = 0;
  db.raw.exec('BEGIN');
  try {
    for (const [key, w] of want) {
      const was = q().byKey.get(key);
      if (!was) { insertJob({ ...w, key }, now); added++; continue; }
      if (JOB_OPEN.includes(was.stage)) q().info.run(JSON.stringify(w.info), w.due, w.priority, was.id);
    }
    const open = q().open.all();
    for (const row of open) {
      const v = byId.get(row.vehicle_id) || null;
      if (row.kind === 'maintenance' && row.auto_key && !want.has(row.auto_key)) {
        if (v && q().bookSince.get(v.id, row.created_at)) { autoClose(row, 'done', 'book', now); closed++; }
        else if (row.stage === 'new' || !v) { autoClose(row, 'lost', v ? 'gone' : 'no_vehicle', now); closed++; }
      }
      // Подготовка: брони не знаем (снимок парка не загрузился) — не трогаем
      if (row.kind === 'prep' && !want.has(row.auto_key) && (row.stage === 'new' || !v) && (!prep.on || Array.isArray(cars))) {
        const info = parse(row.info) || {};
        autoClose(row, 'lost', !prep.on ? 'prep_off' : info.pickup && info.pickup < today ? 'expired' : 'booking_gone', now); closed++;
      }
      if (row.kind === 'repair' && !v) { autoClose(row, 'done', 'no_vehicle', now); closed++; continue; }
      // Заявка по статусу «ремонт» в «Парке» — закрываем, когда техника вышла из ремонта (снимок не загрузился — не трогаем)
      if (row.kind === 'repair' && isSvcKey(row.auto_key)) {
        if (Array.isArray(cars) && statusOf.get(v.id) !== 'service') { autoClose(row, 'done', 'park', now); closed++; }
      } else if (row.kind === 'repair' && v.repair === 'ok') { autoClose(row, 'done', 'park', now); closed++; }
    }
    // Ремонт без заявки: по технике нет открытой заявки (кроме подготовки к выдаче)
    const busy = new Set(q().open.all().filter((r) => r.kind !== 'prep' && r.vehicle_id).map((r) => r.vehicle_id));
    // Закрытая механиком заявка не возвращается, пока длится тот же ремонт. Ремонт кончился —
    // «ремонт» снят в карточке и техника не «в ремонте» в «Парке» (снимка нет — по последнему известному)
    const hold = repairHold();
    const seenNow = svcSeen();
    let holdChanged = false;
    for (const id of Object.keys(hold)) {
      const v = byId.get(Number(id));
      const inService = Array.isArray(cars) ? statusOf.get(v?.id) === 'service' : Boolean(v && seenNow[v.id]);
      if (!v || (v.repair === 'ok' && !inService)) { delete hold[id]; holdChanged = true; }
    }
    for (const id of Object.keys(hold)) busy.add(Number(id));
    if (holdChanged) db.setSetting(REPAIR_HOLD_KEY, JSON.stringify(hold));
    for (const v of vehicles) {
      if ((v.repair !== 'needs_repair' && v.repair !== 'in_repair') || busy.has(v.id)) continue;
      insertJob({ kind: 'repair', key: `repair:${v.id}:${now}`, vehicle: v, priority: v.repair === 'needs_repair' ? 'high' : 'normal',
        stage: v.repair === 'in_repair' ? 'work' : 'new', info: { state: v.repair } }, now);
      busy.add(v.id);
      added++;
    }
    // Статус «ремонт» в «Парке» (из портала или из WS) без открытой заявки — заявка «В ремонте».
    // Одна на эпизод: когда техника вошла в ремонт, запоминаем; закрытая механиком заявка не возвращается,
    // пока техника не выйдет из ремонта. Снимок парка не загрузился — эпизоды не трогаем
    if (Array.isArray(cars)) {
      const seen = svcSeen();
      const next = {};
      for (const v of vehicles) {
        if (statusOf.get(v.id) !== 'service') continue;
        const since = seen[v.id] || nowIso(now);
        next[v.id] = since;
        const key = `${SVC_PREFIX}${v.id}:${since}`;
        if (busy.has(v.id) || q().byKey.get(key)) continue;
        insertJob({ kind: 'repair', key, vehicle: v, priority: 'normal', stage: 'work', info: { state: 'in_repair', src: wsOnly.has(v.id) ? 'ws' : 'park' } }, now);
        busy.add(v.id);
        added++;
      }
      db.setSetting(SVC_SEEN_KEY, JSON.stringify(next));
    }
    db.raw.exec('COMMIT');
  } catch (err) {
    db.raw.exec('ROLLBACK');
    throw err;
  }
  if (added || closed) console.log(`Service jobs: +${added} auto, ${closed} closed`);
  return { added, closed };
}

/** Свести не чаще раза в минуту (вкладка, игра, таймер) */
export async function syncJobsSoon(now = Date.now(), force = false) {
  if (!force && now - lastSync < 60000) return;
  if (syncing) return syncing;
  lastSync = now;
  syncing = (async () => {
    // Снимок парка — для подготовки к выдаче (брони) и заявок по статусу «ремонт»
    const cars = (await getPortalSnapshot().catch(() => null))?.cars || null;
    syncJobs(cars, now);
  })().catch((err) => console.error('Service jobs sync failed:', err.message)).finally(() => { syncing = null; });
  return syncing;
}

export function startServiceJobs() {
  setTimeout(() => syncJobsSoon(Date.now(), true), 90 * 1000).unref();
  setInterval(() => syncJobsSoon(Date.now(), true), 10 * 60 * 1000).unref();
}

/* ------------------------------------------------------------ Чтение */

const minutesSince = (at, now) => Math.max(0, Math.round((now - Date.parse(at)) / 60000));

export function jobView(row, staff, { vehicles, statuses, now = Date.now() } = {}) {
  const v = vehicles?.get(row.vehicle_id) || (row.vehicle_id ? getVehicle(row.vehicle_id) : null);
  const notes = q().notes.all(row.id);
  const moved = [row.stage_at, row.created_at, notes.length ? notes[notes.length - 1].at : null].filter(Boolean).sort().pop();
  return {
    id: row.id, kind: row.kind, auto: row.kind !== 'task',
    vehicleId: row.vehicle_id || null, plate: v?.plate || row.plate || null, model: modelOf(v), type: v?.type || null,
    vehicleStatus: statuses?.get(row.vehicle_id) || null, repair: v?.repair || null,
    title: row.title || '', details: row.details || '', info: parse(row.info),
    due: row.due || null, priority: row.priority, stage: row.stage, stageAt: row.stage_at, createdAt: row.created_at,
    from: row.created_by_name || row.created_by_email || null, fromEmail: row.created_by_email || null,
    to: row.assignee_name || row.assignee_email || null, toEmail: row.assignee_email || null,
    mine: Boolean(row.assignee_email) && row.assignee_email === staff.email, own: row.created_by_email === staff.email,
    idle: minutesSince(moved, now), repairSet: Boolean(row.repair_set),
    notes: notes.map((n) => ({ at: n.at, by: n.by_name || n.by_email || null, kind: n.kind, text: n.text || '' })),
    actions: rights(row, staff)
  };
}

/** Заявки: открытые и закрытые за 30 дней (вкладка) */
export function jobsFor(staff, { days = 30, statuses = null, now = Date.now() } = {}) {
  const vehicles = new Map(listVehicles().map((v) => [v.id, v]));
  return q().recent.all(nowIso(now - days * DAY)).map((r) => jobView(r, staff, { vehicles, statuses, now }));
}

/** Статус техники сейчас (free, rent, reserve, service…) по id — для кнопок «в ремонт» / «свободна» */
async function statusMap() {
  const snap = await getPortalSnapshot().catch(() => null);
  const vehicles = new Map(listVehicles().map((v) => [keyOf(v.plate), v.id]));
  return new Map((snap?.cars || []).map((c) => [vehicles.get(keyOf(c.plate)), c.status]).filter(([id]) => id));
}

/** Новых (не принятых) — значок на вкладке и баннер в игре */
export const newJobsCount = () => q().open.all().filter((r) => r.stage === 'new').length;

/* ------------------------------------------------------------ Оповещения (лично в Telegram) */

const staffLink = () => `${config.staff.url}/#service`;
const dueText = (due) => (due ? due.replace(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}:\d{2}))?.*$/, (m, y, mo, d, tm) => `${d}.${mo}${tm ? ` ${tm}` : ''}`) : '');
const vehicleLine = (row) => (row.plate ? `#${escapeHtml(row.plate)} ` : '');

async function tell(email, text) {
  if (!telegramEnabled || !email || !taskNotify().dm) return;
  const who = await findStaff(email).catch(() => null);
  if (!who?.telegramId) return;
  await sendMessage(who.telegramId, `${text}\n\n${g('task.open', { link: staffLink() })}`, { disable_web_page_preview: true })
    .catch((err) => console.error(`Service job: Telegram to ${email} failed:`, err.message));
}

/** Новая внутренняя заявка — механику (не назначили — всем механикам) */
async function tellNew(row) {
  const text = g('svc.new', {
    id: row.id, from: escapeHtml(row.created_by_name || row.created_by_email || ''), vehicle: vehicleLine(row), title: escapeHtml(row.title || ''),
    due: row.due ? g('task.due', { due: dueText(row.due) }) : '', priority: row.priority === 'urgent' ? g('task.urgent') : row.priority === 'high' ? g('task.high') : ''
  });
  const to = row.assignee_email ? [row.assignee_email] : mechanics().map((m) => m.email);
  for (const email of to) if (email !== row.created_by_email) await tell(email, text);
}

/* ------------------------------------------------------------ Изменения */

// Портал ставит технике статус («в ремонте» / «свободна») — функцию даёт staffPortal (событие + отчёт в группу)
let applyStatus = null;
export const setStatusApplier = (fn) => { applyStatus = fn; };

function rowFor(staff, id) {
  if (!canSeeJobs(staff)) throw new JobError('no_section_access', 403);
  const row = q().get.get(Number(id) || 0);
  if (!row) throw new JobError('not_found', 404);
  return row;
}

function taskInput(body) {
  const title = clean(body?.title, 200);
  if (title.length < 3) throw new JobError('title_required');
  const due = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(String(body?.due || '')) ? String(body.due) : null;
  let vehicle = null;
  if (body?.vehicleId) {
    vehicle = getVehicle(body.vehicleId);
    if (!vehicle) throw new JobError('bad_vehicle');
  }
  const email = String(body?.assigneeEmail || '').trim().toLowerCase();
  const person = email ? mechanics().find((m) => m.email === email) : null;
  if (email && !person) throw new JobError('bad_assignee');
  return { title, details: clean(body?.details, 3000) || null, due, vehicle, person, priority: PRIORITIES.includes(body?.priority) ? body.priority : 'normal' };
}

/**
 * Заявка механику от Аналитика (поломка у клиента — после того как менеджер решил замену): один раз на ключ.
 * null — такая уже есть
 */
export async function createAutoJob({ key, vehicleId, title, details }, by, now = Date.now()) {
  if (key && q().byKey.get(key)) return null;
  const vehicle = vehicleId ? getVehicle(vehicleId) : null;
  const row = insertJob({ kind: 'task', key, vehicle, title: clean(title, 200), details: clean(details, 3000) || null, priority: 'high', by }, now);
  console.log(`Service job S-${row.id} by ${by?.email || '—'} (auto ${key || '—'})`);
  await tellNew(row);
  return row;
}

/** Новая заявка механику от сотрудника */
export async function createJob(staff, body, now = Date.now()) {
  if (!canSeeJobs(staff)) throw new JobError('no_section_access', 403);
  const v = taskInput(body);
  const row = insertJob({ kind: 'task', vehicle: v.vehicle, title: v.title, details: v.details, due: v.due, priority: v.priority, assignee: v.person, by: staff }, now);
  console.log(`Service job S-${row.id} by ${staff.email} → ${row.assignee_email || 'any mechanic'}`);
  await tellNew(row);
  return row;
}

export function editJob(staff, body, now = Date.now()) {
  const row = rowFor(staff, body?.id);
  if (!rights(row, staff).edit) throw new JobError('read_only', 403);
  const v = taskInput(body);
  q().edit.run(v.vehicle?.id || null, v.vehicle?.plate || null, v.title, v.details, v.due, v.priority, nowIso(now), row.id);
  if ((v.person?.email || null) !== (row.assignee_email || null)) q().assign.run(v.person?.email || null, v.person?.name || null, nowIso(now), row.id);
  q().note.run(row.id, nowIso(now), staff.email, nameOf(staff), 'edit', null);
  return q().get.get(row.id);
}

/** Кому: механик берёт себе или старший назначает */
export async function assignJob(staff, body, now = Date.now()) {
  const row = rowFor(staff, body?.id);
  if (!rights(row, staff).assign) throw new JobError('not_allowed', 403);
  const email = String(body?.assigneeEmail || '').trim().toLowerCase();
  const person = email ? mechanics().find((m) => m.email === email) || (email === staff.email ? { email, name: nameOf(staff) } : null) : null;
  if (email && !person) throw new JobError('bad_assignee');
  q().assign.run(person?.email || null, person?.name || null, nowIso(now), row.id);
  q().note.run(row.id, nowIso(now), staff.email, nameOf(staff), 'assign', person?.name || null);
  if (person && person.email !== staff.email && row.kind === 'task') await tellNew(q().get.get(row.id));
  return q().get.get(row.id);
}

/**
 * Этап: { id, stage, note?, repair? (в работу — поставить «в ремонте»), free? (готово/отмена — «свободна»),
 * record?: { km, works, other } (готово — запись в сервисную книжку) }. Вернёт { row, warn? }
 */
export async function stageJob(staff, body, now = Date.now()) {
  const row = rowFor(staff, body?.id);
  const stage = JOB_STAGES.includes(body?.stage) ? body.stage : null;
  if (!stage || stage === 'new') throw new JobError('bad_stage');
  const r = rights(row, staff);
  const allowed = { accepted: r.accept, work: r.work, parts: r.parts, done: r.done, lost: r.cancel }[stage];
  if (!allowed) throw new JobError('not_allowed', 403);
  const note = clean(body?.note, 500) || null;
  const vehicle = row.vehicle_id ? getVehicle(row.vehicle_id) : null;
  // «В работе» с галочкой «в ремонт» — до какого дня ремонт (без даты статус «Сервис» не ставят)
  if (stage === 'work' && body?.repair === true && vehicle && !/^\d{4}-\d{2}-\d{2}$/.test(String(body.repairUntil || ''))) throw new JobError('repair_until_required');
  const label = `S-${row.id}${row.title ? `: ${clean(row.title, 120)}` : ''}`;
  let warn = null;
  let record = null;

  // Готово — запись в сервисную книжку (пробег и что сделали): ошибка ввода — этап не меняем
  if (stage === 'done' && vehicle && body?.record && typeof body.record === 'object') {
    const rec = body.record;
    const works = Array.isArray(rec.works) ? rec.works.filter((w) => WORKS.includes(w)) : [];
    const has = works.length || clean(rec.other, 120) || String(rec.km ?? '').trim();
    if (has) {
      try {
        record = addServiceRecord(vehicle.id, { day: todayIso(new Date(now)), km: rec.km, works, other: rec.other, note }, staff, `job:${row.id}`);
      } catch (err) {
        if (err instanceof CareError) throw new JobError(err.code);
        throw err;
      }
    }
  }
  const setStatus = async (kind, to) => {
    if (!vehicle || !applyStatus) return false;
    try {
      await applyStatus(staff, { vehicleId: vehicle.id, kind, note: label, ...(to ? { to } : {}) });
      return true;
    } catch (err) {
      console.error(`Service job S-${row.id}: status «${kind}» failed:`, err.code || err.message);
      warn = 'status_failed';
      return false;
    }
  };
  if (stage === 'work' && body?.repair === true && vehicle) {
    if (await setStatus('service', body.repairUntil)) q().repairSet.run(1, row.id);
  }
  if ((stage === 'done' || stage === 'lost') && vehicle) {
    // Отмена без галочки освобождает технику, только если она сейчас «в ремонте»: её могли уже выдать клиенту,
    // и тогда «свободна» закрыла бы чужую аренду
    const inService = async () => (await statusMap().catch(() => new Map())).get(vehicle.id) === 'service';
    const freeIt = body?.free === true || (body?.free !== false && stage === 'lost' && row.repair_set && await inService());
    if (freeIt) await setStatus('free');
    // Ремонт сделан (или не нужен) — отметку «Нужен ремонт» снимаем
    else if (row.kind === 'repair' && getVehicle(vehicle.id)?.repair === 'needs_repair') setRepair(vehicle.id, 'ok', staff.email);
    // Техника осталась «в ремонте» — по этому ремонту новую заявку не ставим (снимет проверка, когда ремонт кончится)
    if (!freeIt && row.kind === 'repair') db.setSetting(REPAIR_HOLD_KEY, JSON.stringify({ ...repairHold(), [vehicle.id]: nowIso(now) }));
  }
  const at = nowIso(now);
  q().stage.run(stage, at, nameOf(staff), at, row.id);
  if (stage === 'accepted' && !row.assignee_email && canLeadJobs(staff)) q().assign.run(staff.email, nameOf(staff), at, row.id);
  q().note.run(row.id, at, staff.email, nameOf(staff), `stage_${stage}`, [note, record ? `book:${record.id}` : null].filter(Boolean).join(' · ') || null);
  console.log(`Service job S-${row.id}: ${row.stage} → ${stage} by ${staff.email}`);
  // Готово или отменено — лично тому, кто поставил (если это не он сам)
  if ((stage === 'done' || stage === 'lost') && row.created_by_email && row.created_by_email !== staff.email) {
    await tell(row.created_by_email, g(stage === 'done' ? 'svc.done' : 'svc.cancelled', {
      id: row.id, who: escapeHtml(nameOf(staff)), vehicle: vehicleLine(row), title: escapeHtml(row.title || ''), note: note ? `\n«${escapeHtml(note)}»` : ''
    }));
  }
  return { row: q().get.get(row.id), warn, record };
}

export async function commentJob(staff, body, now = Date.now()) {
  const row = rowFor(staff, body?.id);
  const text = clean(body?.text, 2000);
  if (!text) throw new JobError('empty');
  q().note.run(row.id, nowIso(now), staff.email, nameOf(staff), 'comment', text);
  q().stage.run(row.stage, row.stage_at, row.stage_by, nowIso(now), row.id);
  const other = staff.email === row.assignee_email ? row.created_by_email : row.assignee_email;
  if (other && other !== staff.email) await tell(other, g('svc.comment', { id: row.id, who: escapeHtml(nameOf(staff)), text: escapeHtml(text.slice(0, 500)) }));
  return q().get.get(row.id);
}

/* ------------------------------------------------------------ Игра: мини-CRM механика */

/** Заявки для плиток этапов: открытые и закрытые за неделю (короткие поля) */
export function jobsCrm(staff, { viewAs = false, now = Date.now() } = {}) {
  const vehicles = new Map(listVehicles().map((v) => [v.id, v]));
  const today = todayIso(new Date(now));
  const items = q().recent.all(nowIso(now - 7 * DAY)).map((row) => {
    const v = vehicles.get(row.vehicle_id);
    const info = parse(row.info) || {};
    const dueDay = row.due ? row.due.slice(0, 10) : null;
    return {
      id: row.id, kind: row.kind, plate: v?.plate || row.plate || '', model: modelOf(v), type: v?.type || null,
      title: row.title || '', info, due: row.due || null, overdue: Boolean(dueDay && dueDay < today && JOB_OPEN.includes(row.stage)),
      priority: row.priority, stage: row.stage, age: minutesSince(row.created_at, now), idle: minutesSince(row.stage_at, now),
      closed: JOB_OPEN.includes(row.stage) ? null : row.stage_at, by: row.assignee_name || null, from: row.created_by_name || null,
      mine: !viewAs && Boolean(row.assignee_email) && row.assignee_email === staff.email
    };
  });
  return { items, today, since: nowIso(now - 7 * DAY), lead: !viewAs && canLeadJobs(staff), mineToggle: !viewAs };
}

/* ------------------------------------------------------------ API */

async function handle(res, fn, staff) {
  try {
    const out = await fn();
    const row = out?.row || out;
    sendJson(res, 200, { ok: true, id: row?.id || null, warn: out?.warn || null, job: row?.id ? jobView(q().get.get(row.id), staff) : null });
  } catch (err) {
    if (err instanceof JobError) return sendJson(res, err.status, { error: err.code });
    throw err;
  }
}

/** GET /api/staff/service — заявки механику, механики, мои права */
export async function jobsRoute(staff, req, res) {
  if (!canSeeJobs(staff)) throw new HttpError(403, 'no_section_access');
  await syncJobsSoon();
  const statuses = await statusMap();
  sendJson(res, 200, {
    jobs: jobsFor(staff, { statuses }), mechanics: mechanics(), noEmail: mechanicsNoEmail(), me: staff.email, lead: canLeadJobs(staff),
    boss: isOwnerOrAdmin(staff), prep: prepSettings().on, works: WORKS, today: todayIso()
  });
}
// Новая задача из списка Инспектора ⑤ — пункт списка закрыт (функцию даёт staffPortal)
let onCreated = null;
export const setJobCreatedHook = (fn) => { onCreated = fn; };
export const jobsSave = async (staff, req, res) => {
  const body = await readJson(req, 32 * 1024);
  return handle(res, async () => {
    if (body.id) return editJob(staff, body);
    const row = await createJob(staff, body);
    if (onCreated && body.inspectorKey) onCreated(staff, body, row);
    return row;
  }, staff);
};
export const jobsStage = async (staff, req, res) => { const body = await readJson(req, 16 * 1024); return handle(res, () => stageJob(staff, body), staff); };
export const jobsAssign = async (staff, req, res) => { const body = await readJson(req, 4 * 1024); return handle(res, () => assignJob(staff, body), staff); };
export const jobsComment = async (staff, req, res) => { const body = await readJson(req, 16 * 1024); return handle(res, () => commentJob(staff, body), staff); };
