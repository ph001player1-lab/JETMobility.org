/**
 * ============================================================================
 * Инспектор ⑤ — список механику в «🔧 Сервис» (ИИ-бот отдела «Сервис», по умолчанию Sonnet)
 * ============================================================================
 * Решение владельца: Инспектор сам задач не ставит — только список. Механик по пункту ставит
 * задачу одной кнопкой («＋ Задача» — форма уже заполнена) или скрывает его. Автозадачи на ТО
 * и ремонт (serviceJobs.js) работают как раньше.
 *
 * Пункты (что разрешено роли «🔍 ИИ: Инспектор» во вкладке «Доступы»):
 *   - docs — налог/ОСАГО или КАСКО истёк или истекает за 14 дней;
 *   - mileage — техника ездила за 30 дней (отчёты о выдаче, возврате, замене в группе или
 *     операции портала), а пробег в карточке за 30 дней не обновляли;
 *   - kmwarn — странный пробег за 14 дней (решение владельца: «отслеживать аномалии»):
 *       · рост больше, чем машина может проехать (KM_PER_DAY × дни; нет истории — в 3+ раза
 *         и больше чем на 10 000 км) — похоже на лишнюю цифру или не ту машину;
 *       · в отчёте группы или в операции пробег меньше, чем был в карточке (больше чем на 50 км).
 * Пробег из отчётов группы Инспектор записывает в карточку сам (autoWriteMileage): наибольший
 * из отчётов, если он больше карточки и не странный. Странный не записывает — показывает
 * пунктом kmwarn с кнопкой «Записать всё равно». Сотрудник вносит пробег в операции, в
 * сервисной книжке или в карточке — пишется как раньше (только вперёд; карточка в «Парке» —
 * любое число, это исправление), а странный рост Инспектор показывает предупреждением.
 *   - damage — повреждения при возврате за 14 дней: из формы возврата портала («New damage»)
 *     и из заметок в отчётах о возврате в группе. Заметку читает ИИ (ai/inspector.js) — один
 *     раз; без признаков повреждения в тексте (регулярка ниже) ИИ не зовём.
 * Инспектор выключен (его карточка во вкладке «Персонал») — списка нет. Нет ключа ИИ или
 * исчерпан бюджет — налог, страховка, пробег и повреждения из формы портала всё равно видны.
 *
 * Таблицы: inspector_notes (что ИИ сказал о заметке), inspector_marks (скрыл / поставил задачу).
 * ============================================================================
 */

import * as db from './db.js';
import { HttpError, sendJson, readJson } from './http.js';
import { can } from './roles.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { aiRolePerms, AI_INSPECTOR_ROLE, staffByEmail } from './access.js';
import { aiBotSettings, aiAllowed, aiBotModel } from './itSettings.js';
import { listVehicles, getVehicle, updateVehicleStats, keyOf } from './fleetStore.js';
import { isSold } from './sold.js';
import { docState } from './vehicleCare.js';
import { canSeeJobs, canLeadJobs, openPartsByVehicle } from './serviceJobs.js';
import { todayIso } from './dates.js';
import { readReturnNote } from './ai/inspector.js';

const DAY = 86400000;
export const DOC_DAYS = 14;
// Сколько км в день машина может проехать — рост больше выглядит как ошибка
export const KM_PER_DAY = { scooter: 300, motorcycle: 500, car: 800 };
export const KM_DOWN_TOL = 50;
export const KM_WARN_DAYS = 14;
const KM_FREE_RATIO = 3;
const KM_FREE_MIN = 10000;
// Кто записал пробег в карточку (fleet_log.by) — Инспектор
export const INSPECTOR_BY = 'ai:inspector';
// Пробег пишут и роботы: Инспектор (из отчётов) и Аналитик (с фото панели) — их записи не «ручные»
const AI_KM = new Set([INSPECTOR_BY, 'ai:analyst']);
// Роботы сами пробег не уменьшают: запись вниз от их имени — ответ человека в группе или «↩ Отменить»
const byHuman = (h) => !AI_KM.has(h.by) || (h.old !== null && h.km !== null && h.km < h.old);
// Пробег с фото панели (решение владельца 27.12): до 1 000 км — «немного больше», дальше — не быстрее 200 км в день
export const KM_NEAR = 1000;
export const KM_PHOTO_DAY = 200;
const KM_OTHER_TOL = 10;
const KM_OTHER_DAYS = 3;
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
  // Пробег из отчётов группы — каждый отчёт (не копии отчётов портала: у тех своя операция), старые сверху
  waKm: db.raw.prepare(`SELECT m.id, m.ts, m.data, m.author_name FROM wa_messages m
    WHERE m.kind IN ('issue', 'return', 'changed') AND m.ts >= ? AND m.data LIKE '%"mileage"%' AND m.text NOT LIKE '%[portal #%' ORDER BY m.ts`),
  // История пробега в карточке: «было → стало», кто и когда
  kmLog: db.raw.prepare(`SELECT id, at, "by" who, plate, details FROM fleet_log WHERE instr(details, '"mileage"') > 0 ORDER BY id`),
  lastLog: db.raw.prepare('SELECT id FROM fleet_log WHERE plate = ? ORDER BY id DESC LIMIT 1'),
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
      group: g
    });
  }
  return out.sort((a, b) => String(a.vehicle.plate).localeCompare(String(b.vehicle.plate)));
}

/* ------------------------------------------------------------ Пробег: история, отчёты, странное */

const kmNum = (s) => (/^\d+$/.test(String(s || '').trim()) ? Number(String(s).trim()) : null);

/** История пробега в карточках: plateKey → [{ id, at, by, old, km }] по порядку */
function kmHistory() {
  const out = new Map();
  for (const r of q().kmLog.all()) {
    const key = keyOf(r.plate);
    const [a, b] = String(parse(r.details, {})?.mileage || '').split('→');
    if (!key || b === undefined) continue;
    if (!out.has(key)) out.set(key, []);
    out.get(key).push({ id: r.id, at: r.at, by: r.who, old: kmNum(a), km: kmNum(b) });
  }
  return out;
}

/** Что было в карточке до момента at: { km, at } (at — когда записали; null — неизвестно). own — своя запись операции */
function cardBefore(hist, at, current, own = null) {
  let before = null;
  let after = null;
  for (const h of hist || []) {
    if (own && h.id === own.id) continue;
    if (h.at < at) before = h;
    else if (!after) after = h;
  }
  if (before) return { km: before.km, at: before.at };
  if (own) return { km: own.old, at: null };
  if (after) return { km: after.old, at: null };
  return { km: current ?? null, at: null };
}

/** Рост пробега больше, чем машина могла проехать: { days } или null */
export function kmJump(type, base, km, at) {
  if (base?.km === null || base?.km === undefined || !(km > base.km)) return null;
  const grow = km - base.km;
  if (!base.at) return km > base.km * KM_FREE_RATIO && grow > KM_FREE_MIN ? { days: null } : null;
  const days = Math.max(1, Math.ceil((Date.parse(at) - Date.parse(base.at)) / DAY));
  return grow > (KM_PER_DAY[type] || KM_PER_DAY.motorcycle) * days ? { days } : null;
}

/** Пробег, который называли: отчёты группы и операции портала с since: [{ src, ref, at, km, v, by, email }] */
function kmReadings(vehicles, ops, since) {
  const byKey = new Map(vehicles.map((v) => [keyOf(v.plate), v]));
  const out = [];
  for (const row of q().waKm.all(since)) {
    const fields = parse(row.data, {})?.fields || {};
    const plates = q().msgPlates.all(row.id);
    const main = plates.find((p) => p.role === 'main')?.plate || plates[0]?.plate || null;
    const seen = new Set();
    for (const m of fields.mileage || []) {
      const v = byKey.get(keyOf(m.plate || main));
      const km = Math.round(Number(m.km));
      if (!v || !(km > 0) || seen.has(v.id)) continue;
      seen.add(v.id);
      out.push({ src: 'wa', ref: row.id, at: row.ts, km, v, by: clean(row.author_name, 60) });
    }
  }
  for (const op of ops) {
    if (op.state === 'cancelled' || op.at < since) continue;
    const f = op.form;
    const pairs = f.kind === 'swap' ? [[f.vehicleId, f.mileage], [f.newVehicleId, f.newMileage]]
      : ['issue', 'return', 'service'].includes(f.kind) ? [[f.vehicleId, f.mileage]] : [];
    for (const [id, raw] of pairs) {
      const v = vehicles.find((x) => String(x.id) === String(id));
      const km = Math.round(Number(raw));
      if (v && km > 0) out.push({ src: 'op', ref: op.id, at: op.at, km, v, by: op.by, email: op.email });
    }
  }
  return out;
}

/** Странный пробег за KM_WARN_DAYS */
function kmWarnItems(vehicles, ops, now, hist) {
  const since = nowIso(now - KM_WARN_DAYS * DAY);
  const out = [];
  for (const r of kmReadings(vehicles, ops, since)) {
    const h = hist.get(keyOf(r.v.plate)) || [];
    // Операция сама записала этот пробег — сравниваем с тем, что было до неё
    const own = r.src === 'op' ? h.find((x) => x.km === r.km && x.by === r.email && x.at <= r.at && x.at >= nowIso(Date.parse(r.at) - 30 * 60000)) : null;
    const base = cardBefore(h, r.at, r.v.mileage, own);
    if (base.km === null || base.km === undefined) continue;
    const item = { kind: 'kmwarn', src: r.src, ref: r.ref, vehicle: brief(r.v), km: r.km, card: base.km, day: bkkDay(r.at), by: r.by, at: r.at };
    if (r.km < base.km - KM_DOWN_TOL) {
      // Карточку потом исправили вниз — уже не «меньше карточки»
      if ((r.v.mileage ?? 0) > r.km + KM_DOWN_TOL) out.push({ ...item, key: `km:${r.src}:${r.ref}:${r.v.id}`, type: 'down' });
      continue;
    }
    // Рост, который записали в карточку, — из истории карточки ниже
    if (r.src !== 'wa') continue;
    const j = kmJump(r.v.type, base, r.km, r.at);
    if (j && (r.v.mileage ?? 0) < r.km) out.push({ ...item, key: `km:wa:${r.ref}:${r.v.id}`, type: 'jump', days: j.days, write: r.km });
  }
  // Записали в карточку большой рост (операция, сервисная книжка, карточка, «Записать всё равно» — отмечен)
  for (const v of vehicles) {
    const list = hist.get(keyOf(v.plate)) || [];
    list.forEach((h, i) => {
      if (h.at < since || h.by === INSPECTOR_BY || h.km === null || h.old === null) return;
      const j = kmJump(v.type, { km: h.old, at: i > 0 ? list[i - 1].at : null }, h.km, h.at);
      // Карточку потом исправили — предупреждение больше не нужно
      if (!j || (v.mileage ?? 0) < h.km) return;
      out.push({ key: `km:log:${h.id}`, kind: 'kmwarn', type: 'jump', src: 'log', ref: h.id, vehicle: brief(v), km: h.km, card: h.old, days: j.days,
        day: bkkDay(h.at), by: staffName(h.by), at: h.at });
    });
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

const staffName = (email) => clean(staffByEmail(email)?.name || '', 60);

/**
 * Записать в карточки пробег из отчётов группы: по каждой машине — наибольший из отчётов за
 * MILEAGE_DAYS, если он больше карточки и рост не странный. Возвращает [{ vehicleId, plate, km }]
 */
export function autoWriteMileage(now = Date.now()) {
  if (!inspectorOn() || !inspectorTasks().mileage) return [];
  const vehicles = listVehicles().filter((v) => !isSold(v.plate));
  const hist = kmHistory();
  const best = new Map();
  // Человек поменял пробег в карточке позже отчёта — его число главнее (например, исправил ошибку вниз)
  const manualAt = new Map();
  for (const [key, list] of hist) {
    const last = list.filter(byHuman).map((h) => h.at).sort().pop();
    if (last) manualAt.set(key, last);
  }
  for (const r of kmReadings(vehicles, [], nowIso(now - MILEAGE_DAYS * DAY))) {
    if (!(r.km > (r.v.mileage ?? 0))) continue;
    if (r.at <= (manualAt.get(keyOf(r.v.plate)) || '')) continue;
    if (kmJump(r.v.type, cardBefore(hist.get(keyOf(r.v.plate)), r.at, r.v.mileage), r.km, r.at)) continue;
    if (!best.has(r.v.id) || best.get(r.v.id).km < r.km) best.set(r.v.id, r);
  }
  const done = [];
  for (const r of best.values()) {
    if (updateVehicleStats(r.v.id, { mileage: r.km }, INSPECTOR_BY)) done.push({ vehicleId: r.v.id, plate: r.v.plate, km: r.km });
  }
  if (done.length) console.log(`Inspector: mileage from the group: ${done.map((d) => `${d.plate}=${d.km}`).join(', ')}`);
  return done;
}

/**
 * Можно ли записать в карточку пробег km с фото панели, снятого в момент at (Аналитик):
 *  'near' — немного больше карточки · 'ok' — карточка пустая или машина могла столько проехать ·
 *  'jump' — скачок слишком большой · 'lower' — в карточке уже было больше, когда сделали фото ·
 *  'not_higher' — не больше карточки (фото старше записи) · 'manual_later' — человек правил пробег позже
 */
export function kmWriteCheck(v, km, at) {
  if (!v || !(km > 0)) return 'not_higher';
  const list = kmHistory().get(keyOf(v.plate)) || [];
  const manual = list.filter(byHuman).map((h) => h.at).sort().pop() || '';
  if (String(at || '') <= manual) return 'manual_later';
  if (v.mileage === null || v.mileage === undefined) return 'ok';
  if (km <= v.mileage) return km < v.mileage && !list.some((h) => h.at >= String(at || '')) ? 'lower' : 'not_higher';
  const base = cardBefore(list, at, v.mileage);
  if (kmJump(v.type, base, km, at)) return 'jump';
  const grow = km - (base.km ?? v.mileage);
  if (grow <= KM_NEAR) return 'near';
  const days = base.at ? Math.max(1, Math.ceil((Date.parse(at) - Date.parse(base.at)) / DAY)) : 0;
  return grow <= KM_PHOTO_DAY * days ? 'ok' : 'jump';
}

/**
 * Кто ещё называл такой пробег: [{ id, km, at }] из отчётов группы, форм портала и карточек за последние дни.
 * В отчёт часто попадает фото панели соседней машины — это не её пробег
 */
export function kmSaid(now = Date.now(), days = 60) {
  const since = nowIso(now - days * DAY);
  const vehicles = listVehicles();
  const byKey = new Map(vehicles.map((v) => [keyOf(v.plate), v]));
  const out = kmReadings(vehicles, recentOps(now), since).map((r) => ({ id: r.v.id, km: r.km, at: r.at }));
  for (const [key, list] of kmHistory()) {
    const v = byKey.get(key);
    if (v) for (const h of list) if (h.km && h.at >= since) out.push({ id: v.id, km: h.km, at: h.at });
  }
  return out;
}

/** Машина, у которой в те же дни был такой же пробег (±10 км): id или null */
export function kmOfOther(said, vehicleId, km, at) {
  const t = Date.parse(at);
  const hit = said.find((x) => x.id !== vehicleId && Math.abs(x.km - km) <= KM_OTHER_TOL && Math.abs(Date.parse(x.at) - t) <= KM_OTHER_DAYS * DAY);
  return hit ? hit.id : null;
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
    id: r.id, at: r.at, state: r.state || 'done', by: r.staff_name || r.staff_email || '', email: r.staff_email || '', form: parse(r.form, {}) || {}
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
    ...(tasks.mileage ? kmWarnItems(vehicles, ops, now, kmHistory()) : []),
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
  // Детали, которые уже заказаны («🛒 Заказ запчастей»): их нехватка — не новое повреждение клиента
  const parts = openPartsByVehicle();
  const idByPlate = new Map(listVehicles().map((v) => [keyOf(v.plate), v.id]));
  const knownOf = (plate) => (parts.get(idByPlate.get(keyOf(plate || ''))) || []).flatMap((o) => o.items.map((x) => x.name));
  for (const row of q().queued.all(nowIso(now - DAMAGE_DAYS * DAY), PER_TICK)) {
    if (!aiAllowed('inspector_note').ok) break;
    try {
      const out = await ai({ text: row.text, model: aiBotModel('inspector'), known: knownOf(row.plate) });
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
  try { autoWriteMileage(); } catch (err) { console.error('Inspector mileage failed:', err?.message || err); }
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
  if (!/^(docs|mileage|damage|km):/.test(k)) throw new HttpError(400, 'bad_key');
  q().mark.run(k, action, jobId, staff?.email || null, who(staff), nowIso(now));
}

/**
 * «Записать всё равно»: странный рост из отчёта группы — в карточку (только вперёд и только
 * число из списка Инспектора). Пункт и сама запись в истории карточки дальше не предупреждают
 */
export function writeMileage(staff, list) {
  if (!canWriteKm(staff)) throw new HttpError(403, 'no_rights');
  const want = new Map((Array.isArray(list) ? list : []).slice(0, 120).map((x) => [String(x?.vehicleId || ''), Math.round(Number(x?.km))]));
  const current = inspectorItems().items.filter((x) => x.kind === 'kmwarn' && x.write);
  const done = [];
  for (const [id, km] of want) {
    // Только число, которое Инспектор сам нашёл в отчёте (не любое из браузера)
    const item = current.find((x) => String(x.vehicle.id) === id && x.write === km);
    if (!(km > 0) || !item) continue;
    const v = getVehicle(id);
    if (!v || !updateVehicleStats(v.id, { mileage: km }, staff.email)) continue;
    markItem(item.key, 'write', staff);
    const logId = q().lastLog.get(v.plate)?.id;
    if (logId) markItem(`km:log:${logId}`, 'write', staff);
    done.push({ vehicleId: v.id, plate: v.plate, km });
  }
  if (done.length) console.log(`Inspector: mileage written by ${staff.email}: ${done.map((d) => `${d.plate}=${d.km}`).join(', ')}`);
  return done;
}

/* ------------------------------------------------------------ API */

/** GET /api/staff/service/inspector — список Инспектора для «🔧 Сервис» */
export async function inspectorRoute(staff, req, res) {
  if (!canSeeJobs(staff)) throw new HttpError(403, 'no_section_access');
  if (!inspectorOn()) return sendJson(res, 200, { on: false, items: [] });
  // Свежий пробег из отчётов — в карточки сразу, не дожидаясь проверки раз в 10 минут
  try { autoWriteMileage(); } catch (err) { console.error('Inspector mileage failed:', err?.message || err); }
  const { items, tasks } = inspectorItems();
  const ai = aiAllowed('inspector_note');
  if (tasks.damage) scanSoon();
  sendJson(res, 200, {
    on: true, items, tasks, ai: { ok: ai.ok, code: ai.code || null },
    can: { hide: canHide(staff), task: canSeeJobs(staff), mileage: canWriteKm(staff) },
    days: { docs: DOC_DAYS, mileage: MILEAGE_DAYS, damage: DAMAGE_DAYS, kmwarn: KM_WARN_DAYS }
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
