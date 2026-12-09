/**
 * ============================================================================
 * Инспектор ⑤ — список механику в «🔧 Сервис» (ИИ-бот отдела «Сервис», по умолчанию Haiku)
 * ============================================================================
 * Решение владельца: Инспектор сам задач не ставит — только список. Механик по пункту ставит
 * задачу одной кнопкой («＋ Задача» — форма уже заполнена) или скрывает его. Автозадачи на ТО
 * и ремонт (serviceJobs.js) работают как раньше.
 *
 * Пункты (что разрешено роли «🔍 ИИ: Инспектор» во вкладке «Доступы»):
 *   - docs — налог/ОСАГО или КАСКО истёк или истекает за 14 дней;
 *   - mileage — техника ездила за 30 дней (отчёты о выдаче, возврате, замене в группе или
 *     операции портала), а пробег в карточке за 30 дней не обновляли. Если в отчёте группы
 *     пробег больше, чем в карточке, — кнопка «Записать» (пробег только вперёд);
 *   - damage — повреждения при возврате за 14 дней: из формы возврата портала («New damage»)
 *     и из заметок в отчётах о возврате в группе. Заметку читает ИИ (ai/inspector.js) — один
 *     раз; без признаков повреждения в тексте (регулярка ниже) ИИ не зовём.
 * Инспектор выключен (Персонал / «Настройки» → «🤖 ИИ-боты») — списка нет. Нет ключа ИИ или
 * исчерпан бюджет — налог, страховка, пробег и повреждения из формы портала всё равно видны.
 *
 * Таблицы: inspector_notes (что ИИ сказал о заметке), inspector_marks (скрыл / поставил задачу).
 * ============================================================================
 */

import * as db from './db.js';
import { HttpError, sendJson, readJson } from './http.js';
import { can } from './roles.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { aiRolePerms, AI_INSPECTOR_ROLE } from './access.js';
import { aiBotSettings, aiAllowed, aiBotModel } from './itSettings.js';
import { listVehicles, getVehicle, updateVehicleStats, keyOf } from './fleetStore.js';
import { isSold } from './sold.js';
import { docState } from './vehicleCare.js';
import { canSeeJobs, canLeadJobs } from './serviceJobs.js';
import { todayIso } from './dates.js';
import { readReturnNote } from './ai/inspector.js';

const DAY = 86400000;
export const DOC_DAYS = 14;
export const MILEAGE_DAYS = 30;
export const DAMAGE_DAYS = 14;
const TICK_MS = 10 * 60000;
const PER_TICK = 5;
const MAX_TRIES = 3;
// Ошибки, при которых заметка ждёт (бот выключен, нет ключа, лимит) — не «не удалось»
const WAIT_CODES = new Set(['ai_no_key', 'ai_limit', 'ai_bot_off', 'ai_bot_budget', 'ai_task_off']);
// Похоже на рассказ о состоянии техники — только такие заметки уходят ИИ
export const NOTE_RE = /\bnote\b|scratch|damag|broken|break|crack|dent|mirror|missing|\blost\b|bad condition|repair|\bfix|flat|puncture|tyre|tire|\blights?\b|brake|bump|accident|crash|\bfell\b|\bfall|chip|torn|stain|leak|noise|deduct|ขูด|เสีย|แตก|บุบ|ชน|царап|слом|повре|вмят|скол|разбит|трещ|авари|упал/i;

let Q = null;
const q = () => Q || (Q = {
  marks: db.raw.prepare('SELECT * FROM inspector_marks'),
  mark: db.raw.prepare(`INSERT INTO inspector_marks (key, action, job_id, by_email, by_name, at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET action = excluded.action, job_id = excluded.job_id, by_email = excluded.by_email, by_name = excluded.by_name, at = excluded.at`),
  // Отчёты о возврате в группе за окно (не копии отчётов портала — у тех есть своя операция)
  returns: db.raw.prepare(`SELECT m.id, m.ts, m.text, m.author_name FROM wa_messages m
    WHERE m.kind = 'return' AND m.ts >= ? AND m.text NOT LIKE '%[portal #%' ORDER BY m.ts`),
  note: db.raw.prepare('SELECT * FROM inspector_notes WHERE msg_id = ?'),
  addNote: db.raw.prepare(`INSERT OR IGNORE INTO inspector_notes (msg_id, at, plate, status, tries) VALUES (?, ?, ?, ?, 0)`),
  queued: db.raw.prepare(`SELECT n.*, m.text FROM inspector_notes n JOIN wa_messages m ON m.id = n.msg_id
    WHERE n.status = 'queued' AND n.at >= ? ORDER BY n.at LIMIT ?`),
  noteDone: db.raw.prepare(`UPDATE inspector_notes SET status = 'done', damage = ?, ru = ?, en = ?, th = ?, model = ?, usd = ?, checked_at = ? WHERE msg_id = ?`),
  noteTry: db.raw.prepare(`UPDATE inspector_notes SET tries = tries + 1, status = CASE WHEN tries + 1 >= ? THEN 'failed' ELSE 'queued' END,
    error = ?, checked_at = ? WHERE msg_id = ?`),
  damages: db.raw.prepare(`SELECT * FROM inspector_notes WHERE status = 'done' AND damage = 1 AND at >= ? ORDER BY at DESC`),
  mainPlate: db.raw.prepare(`SELECT plate FROM wa_message_plates WHERE message_id = ? ORDER BY CASE role WHEN 'main' THEN 0 WHEN 'from' THEN 1 ELSE 2 END LIMIT 1`),
  // Ездила: отчёты о выдаче, возврате, замене в группе
  groupActive: db.raw.prepare(`SELECT p.plate, MAX(m.ts) AS ts FROM wa_messages m JOIN wa_message_plates p ON p.message_id = m.id
    WHERE m.kind IN ('issue', 'return', 'changed') AND m.ts >= ? GROUP BY p.plate`),
  // Пробег из отчётов группы (поле Mileage), новые сверху
  groupKm: db.raw.prepare(`SELECT m.id, m.ts, m.data FROM wa_messages m
    WHERE m.kind IN ('issue', 'return', 'changed') AND m.ts >= ? AND m.data LIKE '%"mileage"%' ORDER BY m.ts DESC`),
  msgPlates: db.raw.prepare('SELECT plate, role FROM wa_message_plates WHERE message_id = ?'),
  // Операции портала (выдача, возврат, замена) — тоже «ездила»; возврат — ещё и повреждения
  ops: db.raw.prepare(`SELECT id, form, state, staff_name, staff_email, COALESCE(done_at, updated_at) AS at FROM op_drafts
    WHERE status = 'done' AND COALESCE(done_at, updated_at) >= ?`),
  // Когда пробег в карточке меняли (карточка, операция, сервисная книжка)
  cardKm: db.raw.prepare(`SELECT plate, MAX(at) AS at FROM fleet_log WHERE details LIKE '%"mileage"%' GROUP BY plate`),
  counts: db.raw.prepare(`SELECT status, COUNT(*) AS n, COALESCE(SUM(usd), 0) AS usd, COALESCE(SUM(damage), 0) AS damage FROM inspector_notes WHERE at >= ? GROUP BY status`)
});

const nowIso = (now = Date.now()) => new Date(now).toISOString();
const parse = (s, fallback = null) => { try { return JSON.parse(s || 'null') ?? fallback; } catch { return fallback; } };
const bkkDay = (iso) => new Date(Date.parse(iso) + 7 * 3600000).toISOString().slice(0, 10);
const daysSince = (iso, now) => Math.max(0, Math.floor((now - Date.parse(iso)) / DAY));
const modelOf = (v) => v.clientModel || [v.brand, v.model].filter(Boolean).join(' ');
const brief = (v) => ({ id: v.id, plate: v.plate, name: modelOf(v), type: v.type, mileage: v.mileage ?? null });
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);

/* ------------------------------------------------------------ Включён ли и что разрешено */

/** Задачи Инспектора по его роли: { docs, mileage, damage } — true / false */
export function inspectorTasks() {
  const perms = aiRolePerms(AI_INSPECTOR_ROLE);
  return { docs: perms.docs !== 'none', mileage: perms.mileage !== 'none', damage: perms.damage !== 'none' };
}

export const inspectorOn = () => aiBotSettings('inspector').on;

/* ------------------------------------------------------------ Пункты */

function docItems(vehicles, today) {
  const out = [];
  for (const v of vehicles) {
    for (const [doc, until] of [['tax', v.taxUntil], ['casco', v.cascoUntil]]) {
      const st = docState(until, today, DOC_DAYS);
      if (!st || st.level === 'ok') continue;
      out.push({ key: `docs:${doc}:${v.id}:${st.until}`, kind: 'docs', doc, vehicle: brief(v), until: st.until, days: st.days, level: st.level });
    }
  }
  return out.sort((a, b) => a.days - b.days);
}

/** Пробег в отчётах группы: plateKey → { km, day } (самый свежий) */
function groupMileage(since) {
  const out = new Map();
  for (const row of q().groupKm.all(since)) {
    const fields = parse(row.data, {})?.fields || {};
    const plates = q().msgPlates.all(row.id);
    const main = plates.find((p) => p.role === 'main')?.plate || plates[0]?.plate || null;
    for (const m of fields.mileage || []) {
      const key = keyOf(m.plate || main);
      const km = Math.round(Number(m.km));
      if (!key || !(km > 0) || out.has(key)) continue;
      out.set(key, { km, day: bkkDay(row.ts) });
    }
  }
  return out;
}

function mileageItems(vehicles, ops, now) {
  const since = nowIso(now - MILEAGE_DAYS * DAY);
  const active = new Map(q().groupActive.all(since).map((r) => [keyOf(r.plate), r.ts]));
  for (const op of ops) {
    if (!['issue', 'return', 'swap'].includes(op.form.kind) || op.state === 'cancelled') continue;
    for (const id of [op.form.vehicleId, op.form.newVehicleId].filter(Boolean)) {
      const v = vehicles.find((x) => String(x.id) === String(id));
      if (v && !(active.get(keyOf(v.plate)) >= op.at)) active.set(keyOf(v.plate), op.at);
    }
  }
  const card = new Map(q().cardKm.all().map((r) => [keyOf(r.plate), r.at]));
  const group = groupMileage(since);
  const out = [];
  for (const v of vehicles) {
    const key = keyOf(v.plate);
    if (!key || !active.has(key)) continue;
    const cardAt = card.get(key) || null;
    if (cardAt && cardAt >= since) continue;
    const g = group.get(key) || null;
    // В группе пробег не больше, чем в карточке, — карточка не отстала
    if (g && v.mileage !== null && v.mileage !== undefined && g.km <= v.mileage) continue;
    out.push({
      key: `mileage:${v.id}:${cardAt ? cardAt.slice(0, 10) : 'never'}`, kind: 'mileage', vehicle: brief(v),
      card: v.mileage ?? null, cardDays: cardAt ? daysSince(cardAt, now) : null, usedDay: bkkDay(active.get(key)),
      group: g, write: g && g.km > (v.mileage || 0) ? g.km : null
    });
  }
  return out.sort((a, b) => (b.write ? 1 : 0) - (a.write ? 1 : 0) || String(a.vehicle.plate).localeCompare(String(b.vehicle.plate)));
}

function damageItems(vehicles, ops, now) {
  const since = nowIso(now - DAMAGE_DAYS * DAY);
  const byKey = new Map(vehicles.map((v) => [keyOf(v.plate), v]));
  const out = [];
  // Форма возврата в портале: «Новые повреждения» — без ИИ
  for (const op of ops) {
    if (op.form.kind !== 'return' || op.state === 'cancelled' || op.at < since) continue;
    const list = (Array.isArray(op.form.damages) ? op.form.damages : []).map((d) => clean(d?.text, 200)).filter(Boolean);
    if (!list.length) continue;
    const v = vehicles.find((x) => String(x.id) === String(op.form.vehicleId));
    if (!v) continue;
    out.push({ key: `damage:op:${op.id}`, kind: 'damage', src: 'op', vehicle: brief(v), day: bkkDay(op.at), by: op.by, texts: list, at: op.at });
  }
  // Заметки в отчётах группы — что сказал ИИ
  for (const n of q().damages.all(since)) {
    const v = byKey.get(keyOf(n.plate));
    if (!v) continue;
    out.push({ key: `damage:wa:${n.msg_id}`, kind: 'damage', src: 'wa', vehicle: brief(v), day: bkkDay(n.at), ai: { ru: n.ru || '', en: n.en || '', th: n.th || '' }, at: n.at });
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

function recentOps(now) {
  return q().ops.all(nowIso(now - MILEAGE_DAYS * DAY)).map((r) => ({
    id: r.id, at: r.at, state: r.state || 'done', by: r.staff_name || r.staff_email || '', form: parse(r.form, {}) || {}
  }));
}

/** Весь список Инспектора (без скрытых и тех, по которым уже поставили задачу) */
export function inspectorItems(now = Date.now()) {
  const tasks = inspectorTasks();
  const vehicles = listVehicles().filter((v) => !isSold(v.plate));
  const ops = recentOps(now);
  const today = todayIso(new Date(now));
  const marks = new Map(q().marks.all().map((m) => [m.key, m]));
  const items = [
    ...(tasks.docs ? docItems(vehicles, today) : []),
    ...(tasks.mileage ? mileageItems(vehicles, ops, now) : []),
    ...(tasks.damage ? damageItems(vehicles, ops, now) : [])
  ];
  return { items: items.filter((x) => !marks.has(x.key)), tasks };
}

/* ------------------------------------------------------------ ИИ читает заметки о возврате */

/** Новые отчёты о возврате — в очередь (с признаками повреждения) или «не нужно» */
export function queueNotes(now = Date.now()) {
  let queued = 0;
  for (const m of q().returns.all(nowIso(now - DAMAGE_DAYS * DAY))) {
    if (q().note.get(m.id)) continue;
    const plate = q().mainPlate.get(m.id)?.plate || null;
    const want = Boolean(plate) && NOTE_RE.test(m.text || '');
    q().addNote.run(m.id, m.ts, plate, want ? 'queued' : 'skip');
    if (want) queued += 1;
  }
  return queued;
}

/** Прочитать до PER_TICK заметок. ai — для тестов */
export async function scanNotes(ai = readReturnNote, now = Date.now()) {
  if (!inspectorOn() || !inspectorTasks().damage) return { read: 0 };
  queueNotes(now);
  let read = 0;
  for (const row of q().queued.all(nowIso(now - DAMAGE_DAYS * DAY), PER_TICK)) {
    if (!aiAllowed('inspector_note').ok) break;
    try {
      const out = await ai({ text: row.text, model: aiBotModel('inspector') });
      const r = out.result || {};
      const damage = r.damage === true;
      q().noteDone.run(damage ? 1 : 0, damage ? clean(r.ru, 140) : null, damage ? clean(r.en, 140) : null, damage ? clean(r.th, 140) : null,
        out.model || null, out.usd || 0, nowIso(), row.msg_id);
      read += 1;
    } catch (err) {
      if (WAIT_CODES.has(err?.code)) break;
      console.error(`Inspector: note ${row.msg_id} failed:`, err?.message || err);
      q().noteTry.run(MAX_TRIES, String(err?.code || err?.message || 'failed').slice(0, 200), nowIso(), row.msg_id);
    }
  }
  return { read };
}

let running = false;
let soonTimer = null;
async function tick() {
  if (running) return;
  running = true;
  try { await scanNotes(); } catch (err) { console.error('Inspector scan failed:', err?.message || err); } finally { running = false; }
}

/** Открыли список — прочитать новые заметки вскоре (не чаще раза в минуту) */
function scanSoon() {
  if (soonTimer) return;
  soonTimer = setTimeout(() => { soonTimer = null; tick(); }, 3000);
  soonTimer.unref?.();
}

export function startInspector() {
  setTimeout(tick, 90000).unref?.();
  setInterval(tick, TICK_MS).unref?.();
}

/** Для «Показателей»: заметки за период — прочитано ИИ, найдено повреждений, расход */
export function inspectorStats(fromIso) {
  const rows = q().counts.all(fromIso);
  const done = rows.find((r) => r.status === 'done') || { n: 0, usd: 0, damage: 0 };
  return { read: done.n, damage: done.damage, usd: Math.round(rows.reduce((s, r) => s + r.usd, 0) * 100) / 100 };
}

/* ------------------------------------------------------------ Действия */

const canHide = (staff) => canLeadJobs(staff) || isOwnerOrAdmin(staff);
const canWriteKm = (staff) => canLeadJobs(staff) || isOwnerOrAdmin(staff) || can(staff, 'fleet.edit');
const who = (staff) => String(staff?.name || staff?.email || '').slice(0, 80);

/** Пункт закрыт: скрыли или поставили по нему задачу (jobId) */
export function markItem(key, action, staff, jobId = null, now = Date.now()) {
  const k = clean(key, 160);
  if (!/^(docs|mileage|damage):/.test(k)) throw new HttpError(400, 'bad_key');
  q().mark.run(k, action, jobId, staff?.email || null, who(staff), nowIso(now));
}

/** Записать пробег из отчёта группы в карточку (только вперёд и только тот, что в списке) */
export function writeMileage(staff, list) {
  if (!canWriteKm(staff)) throw new HttpError(403, 'no_rights');
  const want = new Map((Array.isArray(list) ? list : []).slice(0, 120).map((x) => [String(x?.vehicleId || ''), Math.round(Number(x?.km))]));
  const current = new Map(inspectorItems().items.filter((x) => x.kind === 'mileage' && x.write).map((x) => [String(x.vehicle.id), x.write]));
  const done = [];
  for (const [id, km] of want) {
    // Только число, которое Инспектор сам нашёл в отчёте (не любое из браузера)
    if (!(km > 0) || current.get(id) !== km) continue;
    const v = getVehicle(id);
    if (v && updateVehicleStats(v.id, { mileage: km }, staff.email)) done.push({ vehicleId: v.id, plate: v.plate, km });
  }
  if (done.length) console.log(`Inspector: mileage written by ${staff.email}: ${done.map((d) => `${d.plate}=${d.km}`).join(', ')}`);
  return done;
}

/* ------------------------------------------------------------ API */

/** GET /api/staff/service/inspector — список Инспектора для «🔧 Сервис» */
export async function inspectorRoute(staff, req, res) {
  if (!canSeeJobs(staff)) throw new HttpError(403, 'no_section_access');
  if (!inspectorOn()) return sendJson(res, 200, { on: false, items: [] });
  const { items, tasks } = inspectorItems();
  const ai = aiAllowed('inspector_note');
  if (tasks.damage) scanSoon();
  sendJson(res, 200, {
    on: true, items, tasks, ai: { ok: ai.ok, code: ai.code || null },
    can: { hide: canHide(staff), task: canSeeJobs(staff), mileage: canWriteKm(staff) },
    days: { docs: DOC_DAYS, mileage: MILEAGE_DAYS, damage: DAMAGE_DAYS }
  });
}

/** POST /api/staff/service/inspector/hide { key } */
export async function inspectorHide(staff, req, res) {
  if (!canHide(staff)) throw new HttpError(403, 'no_rights');
  const body = await readJson(req, 4 * 1024);
  markItem(body?.key, 'hide', staff);
  sendJson(res, 200, { ok: true });
}

/** POST /api/staff/service/inspector/mileage { items: [{ vehicleId, km }] } */
export async function inspectorMileage(staff, req, res) {
  const body = await readJson(req, 32 * 1024);
  const done = writeMileage(staff, body?.items);
  sendJson(res, 200, { ok: true, done });
}
