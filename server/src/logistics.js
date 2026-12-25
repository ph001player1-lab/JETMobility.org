/**
 * ============================================================================
 * Диспетчер ⑥ — вкладка «🚚 Логистика» (ИИ-бот отдела «Логистика», по умолчанию Sonnet)
 * ============================================================================
 * Решение владельца: отчёт только в портале, вкладку видят владелец и админ (позже — Логист).
 * По каждому курьеру (роль из отдела «Логистика») за период, по дням:
 *   - поездки — отчёты о выдаче, возврате и замене в рабочей группе (кроме копий отчётов
 *     портала) и такие же операции портала; поездка до начала или после конца рабочего дня —
 *     «вне рабочего времени»;
 *   - смена — начало («пришёл» или первое действие) и конец («ушёл» или последнее действие),
 *     часы, переработка сверх нормы из «⚙ Правил»; забытые отметки «пришёл» и «ушёл»;
 *   - отчёты без фото (через 30 минут после отчёта — фото успевают дойти);
 *   - сообщения курьера, которые портал не понял («задержусь», «еду на Карон») — их читает ИИ,
 *     один раз, только за последние 2 дня и без «спасибо», «ок» и приветствий.
 * Работа до 5 утра — ещё прошлый рабочий день (как в «Показателях»).
 * Что считать — роль «🚚 ИИ: Диспетчер» в «Доступах». Бот выключен — отчёта нет.
 * Таблица: dispatcher_notes (что ИИ сказал о сообщении курьера).
 * ============================================================================
 */

import * as db from './db.js';
import { HttpError, sendJson } from './http.js';
import { roleOf, can, isExternal } from './roles.js';
import { allStaff, aiRolePerms, AI_DISPATCHER_ROLE } from './access.js';
import { aiBotSettings, aiAllowed, aiBotModel } from './itSettings.js';
import { staffIndex } from './game.js';
import { journalRange, journalEvents } from './teamJournal.js';
import { deptOfRole } from './team.js';
import { getVehicle } from './fleetStore.js';
import { teamRules, offHours } from './teamRules.js';
import { BANGKOK_MS } from './util.js';
import { readCourierNote, NOTE_KINDS } from './ai/dispatcher.js';

const DAY_MS = 86400000;
const TAIL_MS = 5 * 3600000;          // до 5 утра — ещё прошлый рабочий день
const PHOTO_WAIT_MS = 30 * 60000;     // фото к отчёту приходят следом
const NOTE_DAYS = 2;                  // ИИ читает только свежие сообщения
const TICK_MS = 10 * 60000;
const PER_TICK = 10;
const MAX_TRIES = 3;
const WAIT_CODES = new Set(['ai_no_key', 'ai_limit', 'ai_bot_off', 'ai_bot_budget', 'ai_task_off']);
const TRIP_KINDS = ['issue', 'return', 'changed'];
const OP_TRIPS = { issue: 'issue', return: 'return', swap: 'changed' };
// Не для диспетчера: благодарности, «ок», приветствия, одни смайлы — ИИ не зовём
export const SKIP_RE = /^(ok(ay)?|ок(ей)?|оки|👍+|🙏+|thanks?( you)?|thank u|thx|спасибо|спс|good (morning|night|evening)|morning|доброе утро|добрый (день|вечер)|спокойной ночи|hi|hello|привет|yes|no|да|нет|ขอบคุณ(ครับ|ค่ะ|คะ)?|ครับ|ค่ะ|โอเค|สวัสดี(ครับ|ค่ะ)?)[\s!.)]*$/i;

let Q = null;
const q = () => Q || (Q = {
  msgs: db.raw.prepare(`SELECT m.id, m.ts, m.author, m.author_name, m.kind, m.text, m.media_count, m.data,
      (SELECT plate FROM wa_message_plates p WHERE p.message_id = m.id ORDER BY CASE p.role WHEN 'main' THEN 0 WHEN 'to' THEN 1 ELSE 2 END LIMIT 1) AS plate
    FROM wa_messages m WHERE m.ts > ? AND m.ts <= ? AND m.status != 'ignored' ORDER BY m.ts`),
  waPhotos: db.raw.prepare('SELECT COUNT(*) n FROM wa_media WHERE report_id = ? OR message_id = ?'),
  ops: db.raw.prepare(`SELECT id, staff_email, staff_name, form, COALESCE(done_at, updated_at) AS at FROM op_drafts
    WHERE status = 'done' AND COALESCE(state, '') != 'cancelled' AND COALESCE(done_at, updated_at) > ? AND COALESCE(done_at, updated_at) <= ?`),
  // Выдача по договору (в группу уходит копия с меткой портала — её не считаем, считаем саму выдачу)
  issues: db.raw.prepare(`SELECT e.id, e.at, e.plate, e.by_email, e.by_name, e.doc_id, d.data FROM vehicle_events e LEFT JOIN documents d ON d.id = e.doc_id
    WHERE e.kind = 'rent' AND e.doc_id IS NOT NULL AND e.op_id IS NULL AND e.undone_at IS NULL AND e.at > ? AND e.at <= ?`),
  issuePhotos: db.raw.prepare("SELECT data FROM documents WHERE kind = 'photos' AND contract_id = ?"),
  opPhotos: db.raw.prepare(`SELECT COUNT(*) n FROM vehicle_media WHERE vehicle_id = ? AND kind IN ('issue', 'return', 'swap') AND at BETWEEN ? AND ?`),
  notesIn: db.raw.prepare('SELECT * FROM dispatcher_notes WHERE at > ? AND at <= ?'),
  note: db.raw.prepare('SELECT status FROM dispatcher_notes WHERE msg_id = ?'),
  addNote: db.raw.prepare('INSERT OR IGNORE INTO dispatcher_notes (msg_id, at, staff_id, status, tries) VALUES (?, ?, ?, ?, 0)'),
  fresh: db.raw.prepare(`SELECT id, ts, author, author_name, text FROM wa_messages
    WHERE kind = 'note' AND ts >= ? AND status != 'ignored' AND id NOT IN (SELECT msg_id FROM dispatcher_notes) ORDER BY ts`),
  queued: db.raw.prepare(`SELECT n.msg_id, m.text FROM dispatcher_notes n JOIN wa_messages m ON m.id = n.msg_id
    WHERE n.status = 'queued' AND n.at >= ? ORDER BY n.at LIMIT ?`),
  noteDone: db.raw.prepare(`UPDATE dispatcher_notes SET status = 'done', relevant = ?, kind = ?, ru = ?, en = ?, th = ?, model = ?, usd = ?, checked_at = ? WHERE msg_id = ?`),
  noteTry: db.raw.prepare(`UPDATE dispatcher_notes SET tries = tries + 1, status = CASE WHEN tries + 1 >= ? THEN 'failed' ELSE 'queued' END,
    error = ?, checked_at = ? WHERE msg_id = ?`)
});

const iso = (ms) => new Date(ms).toISOString();
const parse = (s, fallback = null) => { try { return JSON.parse(s || 'null') ?? fallback; } catch { return fallback; } };
const round1 = (n) => Math.round(n * 10) / 10;
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
/** Рабочий день по времени Пхукета; до 5 утра — ещё прошлый */
const workDay = (at) => {
  const local = Date.parse(at) + BANGKOK_MS;
  return new Date(new Date(local).getUTCHours() < 5 ? local - DAY_MS : local).toISOString().slice(0, 10);
};

/* ------------------------------------------------------------ Включён ли и что разрешено */

/** Что Диспетчеру разрешено его ролью: { trips, shifts, photos, notes } */
export function dispatcherTasks() {
  const perms = aiRolePerms(AI_DISPATCHER_ROLE);
  return { trips: perms.trips !== 'none', shifts: perms.shifts !== 'none', photos: perms.photos !== 'none', notes: perms.notes !== 'none' };
}

export const dispatcherOn = () => aiBotSettings('dispatcher').on;

/** Курьеры — сотрудники отдела «Логистика» (по роли в «Доступах») */
// Агент вне офиса, который сам выдаёт или принимает технику, тоже возит её клиентам: поездки — ему
const agentDriver = (s) => { const x = { role: s.roleId }; return isExternal(x) && (can(x, 'op_issue.edit') || can(x, 'op_return.edit')); };
export const couriers = () => allStaff().filter((s) => deptOfRole(s.roleId) === 'log' || agentDriver(s));

/* ------------------------------------------------------------ Отчёт */

/**
 * Курьер по строке «Courier: …» / «Кто вёз: …»: номер WhatsApp (8+ цифр), полное имя или
 * одно слово имени, если оно есть только у одного курьера. Не узнали — null.
 */
export function courierMatcher(list, idx) {
  const low = (v) => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return (raw) => {
    const v = low(raw);
    if (!v) return null;
    const digits = v.replace(/\D/g, '');
    if (digits.length >= 8) {
      const s = idx.byAuthor(digits, null);
      if (s && list.includes(s)) return s;
    }
    const full = list.filter((s) => low(s.name) === v);
    if (full.length === 1) return full[0];
    // Одно слово — имя или фамилия, если оно есть только у одного курьера
    if (v.includes(' ')) return null;
    const byWord = list.filter((s) => low(s.name).split(' ').includes(v));
    return byWord.length === 1 ? byWord[0] : null;
  };
}

function dayRow(day) {
  return { day, first: null, last: null, startMark: null, endMark: null, trips: [], notes: [], unread: 0 };
}

/**
 * Отчёт за период: { from, to, rules, tasks, couriers: [...], idle: [имена], totals, notes, unread }
 * from, to — YYYY-MM-DD (по умолчанию — сегодня).
 */
export async function logisticsReport({ from, to } = {}, now = Date.now()) {
  const rules = teamRules();
  const tasks = dispatcherTasks();
  const range = journalRange(from, to, now);
  const toMs = Math.min(range.toMs + TAIL_MS, now);
  const list = couriers();
  const idx = await staffIndex(list);
  const people = new Map();
  const rowOf = (s) => people.get(s.id) || people.set(s.id, { staff: s, days: new Map() }).get(s.id);
  const dayOf = (s, at) => {
    const day = workDay(at);
    if (day < range.from || day > range.to) return null;
    const r = rowOf(s);
    return r.days.get(day) || r.days.set(day, dayRow(day)).get(day);
  };
  const touch = (d, at) => {
    if (!d.first || at < d.first) d.first = at;
    if (!d.last || at > d.last) d.last = at;
  };

  // Кто вёз: курьер из строки «Courier:» в отчёте или из поля «Кто вёз» в портале — ему и поездка.
  // Без него — автор отчёта, если он курьер; иначе поездка «без курьера» (её видно в итогах)
  const courierOf = courierMatcher(list, idx);
  let unassigned = 0;
  const inRange = (at) => { const day = workDay(at); return day >= range.from && day <= range.to; };
  const trip = (who, at, t) => {
    const d = who ? dayOf(who, at) : null;
    if (d) {
      touch(d, at);
      d.trips.push({ at, ...t, off: offHours(at, rules), fresh: now - Date.parse(at) < PHOTO_WAIT_MS });
    }
    else if (!who && inRange(at)) unassigned += 1;
  };

  // Рабочая группа: всё, что писал курьер, — активность; отчёты — поездки; отметки — смена
  const authors = new Map();
  const byAuthor = (row) => {
    const k = `${row.author}|${row.author_name || ''}`;
    if (!authors.has(k)) authors.set(k, idx.byAuthor(row.author, row.author_name));
    return authors.get(k);
  };
  const a = [iso(range.fromMs), iso(toMs)];
  for (const m of q().msgs.all(...a)) {
    const s = byAuthor(m);
    const d = s && dayOf(s, m.ts);
    if (d) {
      touch(d, m.ts);
      if (m.kind === 'shift_start' && (!d.startMark || m.ts < d.startMark)) d.startMark = m.ts;
      if (m.kind === 'shift_end' && (!d.endMark || m.ts > d.endMark)) d.endMark = m.ts;
    }
    // Копии отчётов портала не считаем: поездку даёт сама операция портала (ниже)
    if (!TRIP_KINDS.includes(m.kind) || String(m.text || '').includes('[portal #')) continue;
    const named = courierOf(parse(m.data, {})?.fields?.courier);
    const photos = Math.max(Number(m.media_count) || 0, q().waPhotos.get(m.id, m.id).n);
    trip(named || s, m.ts, { kind: m.kind, plate: m.plate || null, src: 'wa', photos, ...(named && named !== s ? { by: 'named' } : {}) });
  }
  // Операции портала (возврат, замена): поездка — тому, кто вёз, иначе тому, кто провёл (если он курьер).
  // Выдача — по договору (ниже): черновик «выдачи» только создаёт договор
  for (const op of q().ops.all(...a)) {
    const s = idx.byWho(op.staff_email, op.staff_name);
    const form = parse(op.form, {}) || {};
    const d = s && dayOf(s, op.at);
    if (d) touch(d, op.at);
    const kind = OP_TRIPS[form.kind];
    if (!kind || kind === 'issue') continue;
    const v = form.vehicleId ? getVehicle(form.vehicleId) : null;
    const t = Date.parse(op.at);
    const photos = v ? q().opPhotos.get(v.id, iso(t - 15 * 60000), iso(t + 15 * 60000)).n : 0;
    const named = list.find((x) => String(x.id) === String(form.courierId || '')) || null;
    trip(named || s, op.at, { kind, plate: v?.plate || null, src: 'op', op: op.id, photos, ...(named && named !== s ? { by: 'named' } : {}) });
  }
  // Выдачи по договору (в группу уходит копия с меткой портала)
  for (const e of q().issues.all(...a)) {
    const s = idx.byWho(e.by_email, e.by_name);
    const c = parse(e.data, {}) || {};
    const named = list.find((x) => String(x.id) === String(c.courierId || '')) || null;
    let photos = 0;
    for (const r of q().issuePhotos.all(e.doc_id)) photos += (parse(r.data, {})?.photos || []).length;
    trip(named || s, e.at, { kind: 'issue', plate: e.plate || null, src: 'doc', doc: e.doc_id, photos, ...(named && named !== s ? { by: 'named' } : {}) });
  }
  // Остальные действия в портале — тоже начало и конец рабочего дня
  const actors = new Map(list.map((s) => [`p:${s.id}`, s]));
  for (const e of await journalEvents(range.fromMs, toMs)) {
    const s = actors.get(e.actor);
    const d = s && dayOf(s, e.at);
    if (d) touch(d, e.at);
  }
  // Что ИИ понял в сообщениях курьеров
  const notes = [];
  let unread = 0;
  for (const n of q().notesIn.all(...a)) {
    const s = list.find((x) => String(x.id) === String(n.staff_id));
    const d = s && dayOf(s, n.at);
    if (!d) continue;
    // В очереди, но старше 2 дней — ИИ его уже не прочтёт (бот был выключен или кончился лимит): не «непрочитано»
    if (n.status === 'queued') { if (n.at >= iso(now - NOTE_DAYS * DAY_MS)) { d.unread += 1; unread += 1; } continue; }
    if (n.status !== 'done' || !n.relevant) continue;
    const line = { at: n.at, kind: NOTE_KINDS.includes(n.kind) ? n.kind : 'other', ru: n.ru || '', en: n.en || '', th: n.th || '' };
    d.notes.push(line);
    notes.push({ ...line, day: d.day, staffId: s.id, name: s.name || s.email || '' });
  }

  const out = [];
  for (const { staff, days } of people.values()) {
    // Агент вне офиса — не в штате: смен «пришёл/ушёл» и переработок у него нет, только поездки
    const shifts = tasks.shifts && !agentDriver(staff);
    const dayList = [...days.values()].sort((x, y) => y.day.localeCompare(x.day)).map((d) => {
      const start = d.startMark || d.first;
      const end = d.endMark && d.endMark > start ? d.endMark : d.last;
      const hours = start && end ? round1((Date.parse(end) - Date.parse(start)) / 3600000) : 0;
      const trips = d.trips.sort((x, y) => x.at.localeCompare(y.at));
      return {
        day: d.day,
        start, end, hours,
        overtime: shifts ? round1(Math.max(0, hours - rules.overtimeHours)) : null,
        noStart: shifts ? !d.startMark : null,
        // Сегодня «ушёл» ещё впереди
        // «Ушёл» не отмечен — только за прошлые смены: ночью (до 5 утра) вчерашняя смена ещё идёт
        noEnd: shifts ? !d.endMark && d.day < workDay(iso(now)) : null,
        trips: tasks.trips ? trips.map(({ fresh, ...x }) => x) : [],
        noPhoto: tasks.photos ? trips.filter((x) => !x.photos && !x.fresh).length : null,
        notes: tasks.notes ? d.notes.sort((x, y) => x.at.localeCompare(y.at)) : [],
        unread: tasks.notes ? d.unread : 0
      };
    });
    const sum = (f) => dayList.reduce((s, d) => s + (f(d) || 0), 0);
    out.push({
      id: staff.id, name: staff.name || staff.email || '', roleId: staff.roleId, active: staff.active !== false,
      days: dayList.length,
      trips: sum((d) => d.trips.length),
      offHours: sum((d) => d.trips.filter((x) => x.off).length),
      hours: round1(sum((d) => d.hours)),
      overtime: shifts ? round1(sum((d) => d.overtime)) : null,
      overtimeDays: shifts ? dayList.filter((d) => d.overtime > 0).length : null,
      marks: shifts ? sum((d) => (d.noStart ? 1 : 0) + (d.noEnd ? 1 : 0)) : null,
      agent: agentDriver(staff),
      noPhoto: tasks.photos ? sum((d) => d.noPhoto) : null,
      notes: sum((d) => d.notes.length),
      dayList
    });
  }
  out.sort((x, y) => y.trips - x.trips || y.days - x.days || x.name.localeCompare(y.name));
  const seen = new Set(out.map((c) => c.id));
  const total = (k) => out.reduce((s, c) => s + (c[k] || 0), 0);
  return {
    from: range.from, to: range.to, rules, tasks,
    couriers: out,
    idle: list.filter((s) => s.active !== false && s.workStatus !== 'fired' && !seen.has(s.id)).map((s) => s.name || s.email || ''),
    totals: {
      couriers: out.length, trips: total('trips'), offHours: total('offHours'),
      overtime: tasks.shifts ? round1(total('overtime')) : null, marks: tasks.shifts ? total('marks') : null,
      noPhoto: tasks.photos ? total('noPhoto') : null, notes: tasks.notes ? notes.length : null,
      // Поездки, где не понять, кто вёз: отчёт написал не курьер и «Кто вёз» не указан
      unassigned: tasks.trips ? unassigned : null
    },
    notes: tasks.notes ? notes.sort((x, y) => y.at.localeCompare(x.at)).slice(0, 60) : [],
    unread: tasks.notes ? unread : 0
  };
}

/* ------------------------------------------------------------ ИИ читает сообщения курьеров */

/** Новые непонятые сообщения курьеров за 2 дня — в очередь или «не нужно» (спасибо, ок, привет) */
export async function queueNotes(now = Date.now()) {
  const list = couriers();
  if (!list.length) return 0;
  const idx = await staffIndex(list);
  let queued = 0;
  for (const m of q().fresh.all(iso(now - NOTE_DAYS * DAY_MS))) {
    const s = idx.byAuthor(m.author, m.author_name);
    if (!s) continue;
    const text = String(m.text || '').trim();
    const want = text.length >= 5 && !SKIP_RE.test(text) && /\p{L}/u.test(text);
    q().addNote.run(m.id, m.ts, String(s.id), want ? 'queued' : 'skip');
    if (want) queued += 1;
  }
  return queued;
}

/** Прочитать до PER_TICK сообщений. ai — для тестов */
export async function scanNotes(ai = readCourierNote, now = Date.now()) {
  if (!dispatcherOn() || !dispatcherTasks().notes) return { read: 0 };
  await queueNotes(now);
  let read = 0;
  for (const row of q().queued.all(iso(now - NOTE_DAYS * DAY_MS), PER_TICK)) {
    if (!aiAllowed('dispatcher_note').ok) break;
    try {
      const out = await ai({ text: row.text, model: aiBotModel('dispatcher') });
      const r = out.result || {};
      const relevant = r.relevant === true;
      q().noteDone.run(relevant ? 1 : 0, NOTE_KINDS.includes(r.kind) ? r.kind : 'other',
        relevant ? clean(r.ru, 140) : null, relevant ? clean(r.en, 140) : null, relevant ? clean(r.th, 140) : null,
        out.model || null, out.usd || 0, iso(now), row.msg_id);
      read += 1;
    } catch (err) {
      if (WAIT_CODES.has(err?.code)) break;
      console.error(`Dispatcher: note ${row.msg_id} failed:`, err?.message || err);
      q().noteTry.run(MAX_TRIES, String(err?.code || err?.message || 'failed').slice(0, 200), iso(now), row.msg_id);
    }
  }
  return { read };
}

let running = false;
let soonTimer = null;
async function tick() {
  if (running) return;
  running = true;
  try { await scanNotes(); } catch (err) { console.error('Dispatcher scan failed:', err?.message || err); } finally { running = false; }
}

/** Открыли «Логистику» — прочитать новые сообщения вскоре */
function scanSoon() {
  if (soonTimer) return;
  soonTimer = setTimeout(() => { soonTimer = null; tick(); }, 3000);
  soonTimer.unref?.();
}

export function startDispatcher() {
  setTimeout(tick, 120000).unref?.();
  setInterval(tick, TICK_MS).unref?.();
}

/* ------------------------------------------------------------ API */

const isBoss = (staff) => ['admin', 'owner'].includes(roleOf(staff));

/** GET /api/staff/logistics?from&to — владелец и админ */
export async function logisticsRoute(staff, req, res, url) {
  if (!isBoss(staff)) throw new HttpError(403, 'forbidden');
  if (!dispatcherOn()) return sendJson(res, 200, { on: false, rules: teamRules() });
  const report = await logisticsReport({ from: url.searchParams.get('from'), to: url.searchParams.get('to') });
  const ai = aiAllowed('dispatcher_note');
  if (report.tasks.notes) scanSoon();
  sendJson(res, 200, { on: true, ...report, ai: { ok: ai.ok, code: ai.code || null } });
}
