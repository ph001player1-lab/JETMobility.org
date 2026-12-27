/**
 * ============================================================================
 * Вкладка «Игра» — мир компании для всех сотрудников
 * ============================================================================
 * Владелец и админ видят всё (режим наблюдателя). Остальные — тот же мир, но
 * только то, что им положено по правам (worldFor): деньги компании — тем, кто
 * с ними работает; агенту и инвестору — только техника без номеров (инвестору —
 * свои машины целиком). Рабочее место роли — gameDesk.js.
 * Ничего не меняет — только читает то, что уже есть в портале, и отдаёт
 * «снимок мира» для анимации:
 *   — сотрудники: кто на работе (отметки «на месте» / «ушёл» в группе WhatsApp —
 *     как табель, и по факту действий: пришёл — первое действие, ушёл — нет действий
 *     2 часа днём или 30 минут после 19:00), когда было последнее действие (группа,
 *     статусы, документы, деньги, «＋ Операция», касание портала), кошелёк (наличные
 *     на руках — из «Финансов»); вне рабочего времени касание портала не из сети
 *     офиса — «вне офиса» (officeNet.js);
 *   — техника и статусы (как «Парк» и «Обзор»);
 *   — открытые заявки (без имён и телефонов клиентов);
 *   — касса: наличный приход за сегодня и залоги на руках (из «Финансов»);
 *   — кто сейчас на сайте и откуда, кто пишет ботам (gameLive.js, без личных данных);
 *   — события после прошлого запроса — для анимаций («кто что сделал»).
 * Портал опрашивает раз в несколько секунд: GET /api/staff/game/state?since=…
 * ============================================================================
 */

import { digits } from './util.js';
import { bodyOf, learnBodies } from './vehicleLook.js';
import * as db from './db.js';
import { HttpError, sendJson, readJson } from './http.js';
import { can, roleOf, isGuest } from './roles.js';
import { guestWorld } from './guestView.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { activeStaff, getRole, ADMIN_ROLE, GUEST_ROLE } from './access.js';
import { staffPhones } from './staffUsers.js';
import { staffDisplayName, phonesOf } from './staffNames.js';
import { getPortalSnapshot } from './fleet.js';
import { listVehicles } from './fleetStore.js';
import { parkingMap } from './parkings.js';
import { isSold } from './sold.js';
import { financeReport, profitByDay, plainProfit } from './finance.js';
import { allSources } from './marketing.js';
import { lidPhones, OPERATION_KINDS } from './journal/journal.js';
import { siteOnline, botChatsSince, botChatsActive } from './gameLive.js';
import { ledgerSnapshot } from './groupFinance.js';
import { LIMITS } from './dashboard.js';
import { presenceOf, workTouches } from './presence.js';
import { officeNets, isWorkTime } from './officeNet.js';

const BANGKOK_MS = 7 * 3600000;
// Лента игры — за последние 48 часов (старые события только в ленте, без анимаций)
const EVENTS_BACK_MS = 48 * 3600000;
const FEED_LIMIT = 400;
const LOG_LIMIT = 3000;
const FINANCE_CACHE_MS = 60000;
// «☕ Перерыв» в игре: дольше двух часов — уже не перерыв (забыли вернуться)
const BREAK_MAX_MS = 2 * 3600000;
// Уход — по факту: днём (до 19:00) — 2 часа без единого действия, после 19:00 — 30 минут
// (считая с 19:00 или с последнего действия, что позже). Время ухода — последнее действие
const DAY_IDLE_MS = 2 * 3600000;
const EVENING_GRACE_MS = 30 * 60000;
// Владелец и админ в игре — только около своих действий: час после каждого
const BOSS_WINDOW_MS = 60 * 60000;
// «Живой» персонаж: 15 минут без действий — ждёт (☕), 45 минут — «не на связи» (пляж)
const WAIT_MS = 15 * 60000;
const AWAY_MS = 45 * 60000;
// Работает в портале сейчас: вкладка на экране, пульс не старше 90 с, касание (клик, палец, клавиша,
// прокрутка, смена раздела) не старше минуты
const LIVE_PULSE_MS = 90000;
const LIVE_INPUT_MS = 60000;
// Текущее дело персонажа (фото техники, повреждение, сервис, клиент у стойки) — за последние 3 минуты
const ACT_MS = 3 * 60000;
// Фото выдачи и приёма рядом со сменой статуса (±5 минут) — это сама выдача, отдельной съёмкой не считаем
const PHOTO_NEAR_STATUS_MS = 5 * 60000;
// Сотрудники считаются раз в 3 секунды на всех (игру смотрят несколько человек сразу)
const STAFF_CACHE_MS = 3000;

const iso = (ms) => new Date(ms).toISOString();
const bangkokDay = (ms) => new Date(ms + BANGKOK_MS).toISOString().slice(0, 10);
const dayStartMs = (ms) => Date.parse(`${bangkokDay(ms)}T00:00:00+07:00`);
const low = (s) => String(s || '').trim().toLowerCase();

/** Роль в игре по роли в «Доступах» (свои роли — по названию); null — не персонаж */
export function gameRole(roleId) {
  if (roleId === ADMIN_ROLE) return 'admin';
  if (roleId === GUEST_ROLE) return null;
  const text = `${roleId} ${getRole(roleId)?.name || ''}`.toLowerCase();
  if (/owner|владел/.test(text)) return 'owner';
  if (/financ|финанс|бухг/.test(text)) return 'finance';
  if (/service|сервис|механ|ремонт/.test(text)) return 'service';
  if (/market|маркет|smm|реклам/.test(text)) return 'marketing';
  if (/courier|курьер|достав|выдач/.test(text)) return 'delivery';
  if (/agent|агент|invest|инвест|viewer|просмотр/.test(text)) return null;
  return 'manager';
}

const normType = (t) => {
  const v = low(t);
  if (/car|авто|машин/.test(v)) return 'car';
  if (/moto|мото|bike/.test(v)) return 'moto';
  return 'scooter';
};

/* ------------------------------------------------------------ Финансы (кэш) */

let finCache = null;
async function financeNow(now) {
  if (finCache && now - finCache.at < FINANCE_CACHE_MS) return finCache.data;
  let data = null;
  try {
    const day = bangkokDay(now);
    const r = await financeReport({ from: day, to: day }, now, {});
    data = {
      cashToday: Math.round(r.summary?.inCash || 0),
      revenueToday: Math.round(r.summary?.revenue || 0),
      depositsHeld: Math.round(r.deposits?.held || 0),
      depositCars: r.deposits?.cars || 0,
      holders: (r.cash?.holders || []).map((h) => ({ name: h.name, onHand: h.onHand, received: h.received, spent: h.spent, lastHandover: h.lastHandover }))
    };
  } catch (err) {
    console.error('Game finance failed:', err.message);
  }
  finCache = { at: now, data };
  return data;
}

/* ------------------------------------------------------------ Сотрудники */

/** Запрос, который готовится при первом вызове; нет таблицы — пусто (не роняем игру) */
function later(sql) {
  let stmt = null;
  return { all: (...args) => { try { stmt ||= db.raw.prepare(sql); return stmt.all(...args); } catch (err) { console.error('Game query failed:', err.message); return []; } } };
}

const q = {
  breaks: db.raw.prepare('SELECT email, since, ended_at FROM game_breaks WHERE since >= ? OR ended_at >= ?'),
  breakOn: db.raw.prepare('INSERT INTO game_breaks (email, since, ended_at) VALUES (?, ?, NULL) ON CONFLICT(email) DO UPDATE SET since = excluded.since, ended_at = NULL'),
  breakOff: db.raw.prepare('UPDATE game_breaks SET ended_at = ? WHERE email = ? AND ended_at IS NULL'),
  shifts: db.raw.prepare(`SELECT id, ts, author, author_name, kind FROM wa_messages
    WHERE kind IN ('shift_start', 'shift_end') AND status != 'ignored' AND ts >= ? ORDER BY ts`),
  // действия за сегодня: первое (first) и последнее (at) — в группе и в портале.
  // В группе — любое сообщение, и просто фото тоже: утром часто присылают только фото
  groupLast: db.raw.prepare('SELECT author, author_name, MIN(ts) first, MAX(ts) ts FROM wa_messages WHERE ts >= ? GROUP BY author'),
  eventsBy: db.raw.prepare('SELECT by_email email, by_name name, MIN(at) first, MAX(at) at FROM vehicle_events WHERE at >= ? GROUP BY by_email, by_name'),
  docsBy: db.raw.prepare('SELECT created_by email, created_name name, MIN(created_at) first, MAX(created_at) at FROM documents WHERE created_at >= ? GROUP BY created_by, created_name'),
  movesBy: db.raw.prepare('SELECT by_email email, by_name name, MIN(at) first, MAX(at) at FROM cash_moves WHERE at >= ? AND deleted_at IS NULL GROUP BY by_email, by_name'),
  expensesBy: db.raw.prepare('SELECT by_email email, by_name name, MIN(created_at) first, MAX(created_at) at FROM expenses WHERE created_at >= ? AND deleted_at IS NULL GROUP BY by_email, by_name'),
  draftsBy: db.raw.prepare('SELECT staff_email email, NULL name, MIN(updated_at) first, MAX(updated_at) at FROM op_drafts WHERE updated_at >= ? GROUP BY staff_email'),
  takenBy: db.raw.prepare("SELECT NULL email, taken_by_name name, MIN(taken_at) first, MAX(taken_at) at FROM requests WHERE taken_at >= ? GROUP BY taken_by_name"),
  // таблицы других модулей (заявки, задачи, «Парк») — готовим при первом запросе: их создают при загрузке тех модулей
  notesBy: later('SELECT by_email email, by_name name, MIN(at) first, MAX(at) at FROM request_notes WHERE at >= ? GROUP BY by_email, by_name'),
  tasksBy: later('SELECT by_email email, by_name name, MIN(at) first, MAX(at) at FROM internal_notes WHERE at >= ? GROUP BY by_email, by_name'),
  fleetBy: later(`SELECT "by" email, NULL name, MIN(at) first, MAX(at) at FROM fleet_log WHERE at >= ? AND "by" NOT LIKE 'auto%' GROUP BY "by"`),
  // фото техники в архив, ответы клиентам из портала, этапы сделок, проверки статусов, заметки в CRM
  mediaBy: later('SELECT NULL email, by_name name, MIN(at) first, MAX(at) at FROM vehicle_media WHERE at >= ? GROUP BY by_name'),
  repliesBy: later("SELECT by_email email, by_name name, MIN(at) first, MAX(at) at FROM bot_messages WHERE who = 'manager' AND at >= ? GROUP BY by_email, by_name"),
  stagesBy: later('SELECT stage_by email, stage_by name, MIN(stage_at) first, MAX(stage_at) at FROM request_stages WHERE stage_at >= ? GROUP BY stage_by'),
  checksBy: later('SELECT by_email email, by_name name, MIN(at) first, MAX(at) at FROM vehicle_checks WHERE at >= ? GROUP BY by_email, by_name'),
  crmBy: later('SELECT "by" email, NULL name, MIN(at) first, MAX(at) at FROM crm_notes WHERE at >= ? GROUP BY "by"'),
  // текущие дела (за последние минуты): что снимали, повреждения, ремонт, бронь у стойки
  actMedia: later('SELECT MIN(id) id, plate, kind, by_name, MAX(at) at, COUNT(*) n FROM vehicle_media WHERE at >= ? GROUP BY vehicle_id, kind, by_name ORDER BY at DESC LIMIT 40'),
  actMoves: db.raw.prepare("SELECT id, at, plate, by_email, by_name FROM cash_moves WHERE at >= ? AND category = 'damage' AND plate IS NOT NULL AND deleted_at IS NULL ORDER BY at DESC LIMIT 20"),
  actExpenses: db.raw.prepare("SELECT id, created_at at, plate, by_email, by_name FROM expenses WHERE created_at >= ? AND category IN ('repair', 'wash') AND plate IS NOT NULL AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 20"),
  actStatus: db.raw.prepare("SELECT id, plate, kind, by_email, by_name, at FROM vehicle_events WHERE at >= ? AND undone_at IS NULL AND kind != 'past' ORDER BY at DESC LIMIT 60"),
  // события для ленты и анимаций: (from, to], самые новые первыми
  evStatus: db.raw.prepare("SELECT id, plate, kind, by_email, by_name, at, undone_at FROM vehicle_events WHERE at > ? AND at <= ? AND kind != 'past' ORDER BY at DESC LIMIT ?"),
  // trip — доставка или забор у клиента (курьер едет за край карты)
  evGroup: db.raw.prepare(`SELECT m.id, m.ts, m.kind, m.author, m.author_name, GROUP_CONCAT(p.plate) plates,
    (instr(lower(m.text), 'deliver') > 0 OR instr(lower(m.text), 'pick up') > 0 OR instr(lower(m.text), 'pickup') > 0) trip FROM wa_messages m
    LEFT JOIN wa_message_plates p ON p.message_id = m.id AND p.role IN ('main', 'to')
    WHERE m.ts > ? AND m.ts <= ? AND m.status != 'ignored' AND m.kind IN (${[...OPERATION_KINDS, 'shift_start', 'shift_end'].map((k) => `'${k}'`).join(',')})
      AND instr(COALESCE(m.text, ''), '[portal ') = 0
    GROUP BY m.id ORDER BY m.ts DESC LIMIT ?`),
  evDocs: db.raw.prepare('SELECT id, kind, number, created_at, created_by, created_name FROM documents WHERE created_at > ? AND created_at <= ? ORDER BY created_at DESC LIMIT ?'),
  evMoves: db.raw.prepare('SELECT id, at, dir, kind, thb, method, plate, by_email, by_name FROM cash_moves WHERE at > ? AND at <= ? AND deleted_at IS NULL ORDER BY at DESC LIMIT ?'),
  evExpenses: db.raw.prepare('SELECT id, created_at, thb, category, method, by_email, by_name FROM expenses WHERE created_at > ? AND created_at <= ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT ?'),
  evRequests: db.raw.prepare("SELECT id, created_at, channel, kind, model, vehicle_type, source_ref FROM requests WHERE created_at > ? AND created_at <= ? AND channel != 'test' ORDER BY created_at DESC LIMIT ?"),
  evTaken: db.raw.prepare("SELECT id, taken_at, taken_by_name, channel, source_ref FROM requests WHERE taken_at > ? AND taken_at <= ? AND channel != 'test' ORDER BY taken_at DESC LIMIT ?"),
  // комиссия агенту начислена; новый источник в «Маркетинге» (пост, реклама, партнёр)
  evCommissions: later('SELECT key, source_id, request_id, amount, accrued_at FROM agent_commissions WHERE accrued_at > ? AND accrued_at <= ? ORDER BY accrued_at DESC LIMIT ?'),
  evPosts: later('SELECT id, name, kind, created_at FROM marketing_sources WHERE created_at > ? AND created_at <= ? ORDER BY created_at DESC LIMIT ?'),
  // фото техники — одной пачкой (одна операция); ответы клиентам — по чату за 10 минут; этап сделки
  evMedia: later('SELECT MIN(id) id, plate, kind, by_name, at, COUNT(*) n FROM vehicle_media WHERE at > ? AND at <= ? GROUP BY vehicle_id, kind, at, by_name ORDER BY at DESC LIMIT ?'),
  evReplies: later(`SELECT MIN(id) id, chat_key, by_email, by_name, MAX(at) at, COUNT(*) n FROM bot_messages
    WHERE who = 'manager' AND at > ? AND at <= ? GROUP BY chat_key, by_email, substr(at, 1, 15) ORDER BY at DESC LIMIT ?`),
  evStages: later('SELECT request_id, stage, stage_at, stage_by FROM request_stages WHERE stage_at > ? AND stage_at <= ? ORDER BY stage_at DESC LIMIT ?'),
  // проверка статуса: что верно — портал (отчёт группы, событие) или WS; кто и когда выбрал
  evChecks: later('SELECT id, plate_key, status, choice, portal_sig, by_email, by_name, at FROM vehicle_checks WHERE at > ? AND at <= ? ORDER BY at DESC LIMIT ?'),
  openRequests: db.raw.prepare(`SELECT id, created_at, channel, kind, model, vehicle_type, date_from, date_to, source_ref, site_host, status, taken_by_name, taken_at
    FROM requests WHERE channel != 'test' AND archived_at IS NULL AND (status = 'new' OR (status = 'taken' AND taken_at >= ?)) ORDER BY created_at DESC LIMIT 60`)
};

/** Кто есть кто: сотрудник по почте, имени или номеру WhatsApp; list — кого искать (по умолчанию — работающие) */
export async function staffIndex(list = activeStaff()) {
  const phones = await staffPhones();
  const lids = lidPhones();
  const byEmail = new Map(), byName = new Map(), byPhone = new Map();
  for (const s of list) {
    if (s.email) byEmail.set(low(s.email), s);
    if (s.name) byName.set(low(s.name), s);
    for (const p of s.phones || phonesOf(s.whatsapp)) byPhone.set(p, s);
  }
  const byAuthor = (author, authorName) => {
    const a = String(author || '');
    const phone = digits(lids[a] || a);
    return byPhone.get(phone) || byName.get(low(phones.get(phone) || phones.get(a))) || byName.get(low(authorName)) || null;
  };
  const byWho = (email, name) => byEmail.get(low(email)) || byName.get(low(name)) || null;
  return { list, byAuthor, byWho, lids };
}

function staffView(idx, now, finance) {
  const start = iso(dayStartMs(now));
  const shifts = new Map();
  for (const row of q.shifts.all(start)) {
    const s = idx.byAuthor(row.author, row.author_name);
    if (!s) continue;
    const st = shifts.get(s.id) || { since: null, left: null, present: false };
    if (row.kind === 'shift_start') { if (!st.since) st.since = row.ts; st.present = true; st.left = null; }
    else { st.present = false; st.left = row.ts; }
    shifts.set(s.id, st);
  }
  const last = new Map(), first = new Map();
  const bump = (s, from, at) => {
    if (!s || !at) return;
    if (!last.has(s.id) || at > last.get(s.id)) last.set(s.id, at);
    if (from && (!first.has(s.id) || from < first.get(s.id))) first.set(s.id, from);
  };
  for (const row of q.groupLast.all(start)) bump(idx.byAuthor(row.author, row.author_name), row.first, row.ts);
  for (const stmt of [q.eventsBy, q.docsBy, q.movesBy, q.expensesBy, q.draftsBy, q.takenBy, q.notesBy, q.tasksBy, q.fleetBy,
    q.mediaBy, q.repliesBy, q.stagesBy, q.checksBy, q.crmBy]) {
    for (const row of stmt.all(start)) bump(idx.byWho(row.email, row.name), row.first, row.at);
  }
  // Касание портала (клик, клавиша, палец, прокрутка, смена раздела) — тоже действие: человек работает.
  // Вне рабочего времени (до 10:00 и после 19:00), когда сеть офиса задана, — только из сети офиса:
  // касание из другой сети — «вне офиса» (дома, в дороге), в офисе его нет
  const endMs = dayStartMs(now) + LIMITS.workToHour * 3600000;
  const officeKnown = officeNets().length > 0;
  const presence = new Map();
  const remote = new Set();
  for (const s of idx.list) {
    const p = presenceOf(s.email, now);
    if (p) presence.set(s.id, p);
    // Касания, которые считаются работой, помнятся и после того, как вкладку закрыли (presence.js)
    const w = workTouches(s.email);
    if (w?.lastAt && w.lastAt >= Date.parse(start) && w.lastAt <= now) bump(s, iso(Math.max(w.firstAt || w.lastAt, Date.parse(start))), iso(w.lastAt));
    // Сейчас работает в портале не из сети офиса вне рабочего времени и из офиса полчаса ничего не трогал — вне офиса
    const inOffice = w?.inAt && now - w.inAt < EVENING_GRACE_MS;
    if (officeKnown && p && p.office === false && !isWorkTime(p.inputAt) && now - p.inputAt < EVENING_GRACE_MS && !inOffice) remote.add(s.id);
  }
  // Перерыв: начало и возвращение — тоже действия (человек на работе); идёт сейчас — «☕ на перерыве»
  const breaks = new Map();
  for (const row of q.breaks.all(start, start)) {
    const s = idx.byWho(row.email, null);
    if (!s) continue;
    bump(s, row.since, row.ended_at || row.since);
    if (!row.ended_at && now - Date.parse(row.since) < BREAK_MAX_MS) breaks.set(s.id, row.since);
  }
  // Активная смена: отметка «на месте» в группе или хоть одно действие сегодня (в портале или в рабочей группе).
  // Отметился «ушёл» после последнего действия — не на смене
  for (const [id, at] of last) {
    const st = shifts.get(id);
    if (st?.present) continue;
    if (st?.left && st.left >= at) continue;
    shifts.set(id, { since: st?.since && st.since < first.get(id) ? st.since : first.get(id) || at, left: null, present: true, byAction: true });
  }
  const wallets = new Map();
  for (const h of finance?.holders || []) {
    if (h.onHand === null || h.onHand === undefined) continue;
    const s = idx.byWho(null, h.name);
    if (s) wallets.set(s.id, h.onHand);
  }
  // Уход по факту: днём 2 часа без действий, после 19:00 — 30 минут. Время ухода — последнее действие.
  // Работает вне офиса (портал не из сети офиса вне рабочего времени) — в офисе его нет
  for (const [id, st] of shifts) {
    if (!st.present) continue;
    const lastMs = Math.max(last.has(id) ? Date.parse(last.get(id)) : 0, st.since ? Date.parse(st.since) : 0);
    const leaveAt = Math.min(lastMs + DAY_IDLE_MS, Math.max(lastMs, endMs) + EVENING_GRACE_MS);
    if (now < leaveAt && !remote.has(id)) continue;
    st.present = false;
    st.left = iso(lastMs);
    st.home = true;
  }
  const acts = actsNow(idx, now, presence);
  return idx.list.map((s) => {
    const sh = shifts.get(s.id);
    const role = gameRole(s.roleId);
    // Роли без персонажа — только по отметке «на месте» в группе
    if (!role && (!sh || sh.byAction)) return null;
    // Владелец и админ — свои фигурки, только около своих действий (час после каждого; после 19:00 — как все)
    if (role === 'owner' || role === 'admin') {
      const lastMs = last.has(s.id) ? Date.parse(last.get(s.id)) : 0;
      if (!sh?.present || now - lastMs > BOSS_WINDOW_MS) return null;
    }
    return {
      id: s.id, name: staffDisplayName(s, idx.lids), role: role || 'manager', roleName: s.roleId === ADMIN_ROLE ? 'Админ' : getRole(s.roleId)?.name || s.roleId,
      present: Boolean(sh?.present), since: sh?.since || null, left: sh?.left || null, home: Boolean(sh?.home), remote: remote.has(s.id),
      lastAction: last.get(s.id) || null, wallet: wallets.has(s.id) ? wallets.get(s.id) : null, avatar: s.avatar || null,
      onBreak: sh?.present && breaks.has(s.id) ? breaks.get(s.id) : null,
      ...liveMode({ present: Boolean(sh?.present), since: sh?.since, onBreak: sh?.present && breaks.has(s.id), lastAction: last.get(s.id) }, presence.get(s.id), acts.get(s.id), now)
    };
  }).filter(Boolean);
}

/**
 * Режим персонажа — что он делает «вообще» (база), и текущее дело (act), если есть:
 *   break — ☕ перерыв (сам нажал); pc / phone — работает в портале с ПК / с телефона;
 *   still — портал открыт на экране, но давно не трогали (читает, разговаривает);
 *   work — делает что-то вне портала (группа WhatsApp, техника), портала не видно;
 *   wait — 15 минут без действий; away — 45 минут без действий.
 * live — что известно точно о портале (устройство, вкладка на экране, сколько секунд без касания,
 * раздел и открытая «＋ Операция»). act — дело за последние 3 минуты: fact — по записи в базе,
 * иначе только намерение (открыта «＋ Операция» с этой техникой).
 */
export function liveMode(st, p, act, now) {
  const live = p ? {
    dev: p.dev,
    active: p.vis && now - p.at < LIVE_PULSE_MS && now - p.inputAt < LIVE_INPUT_MS,
    open: p.vis && now - p.at < LIVE_PULSE_MS,
    idleSec: Math.max(0, Math.round((now - p.inputAt) / 1000)),
    tab: p.tab || null,
    op: p.op && p.vis && now - p.at < LIVE_PULSE_MS ? { kind: p.op.kind, vehicleId: p.op.vehicleId } : null
  } : null;
  if (!st.present) return { live, mode: 'home', act: null, idleMin: null };
  const times = [st.lastAction, st.since].map((x) => (x ? Date.parse(x) : 0));
  if (p) times.push(Math.min(p.inputAt, now));
  const lastMs = Math.max(...times);
  const idleMs = lastMs ? Math.max(0, now - lastMs) : 0;
  const idleMin = Math.floor(idleMs / 60000);
  let mode;
  if (st.onBreak) mode = 'break';
  else if (live?.active) mode = live.dev;
  else if (idleMs >= AWAY_MS) mode = 'away';
  else if (idleMs >= WAIT_MS) mode = 'wait';
  else if (live?.open) mode = 'still';
  else mode = 'work';
  // Дело важнее режима: только когда человек не на перерыве и не «не на связи»
  const { open, ...pub } = live || {};
  return { live: live ? pub : null, mode, act: mode === 'break' || mode === 'away' ? null : act || null, idleMin };
}

/** Текущие дела сотрудников (за последние 3 минуты): id → { id, kind, plate, at, fact } — самое свежее */
function actsNow(idx, now, presence) {
  const from = iso(now - ACT_MS);
  const out = new Map();
  const put = (s, act) => {
    if (!s) return;
    const prev = out.get(s.id);
    // факт важнее намерения; из двух фактов — свежее
    if (!prev || (act.fact && !prev.fact) || (act.fact === prev.fact && act.at > prev.at)) out.set(s.id, act);
  };
  // Смена статуса рядом с фото: такие фото — часть выдачи / приёма, их показывает сама сцена выдачи
  const statuses = q.actStatus.all(iso(now - ACT_MS - PHOTO_NEAR_STATUS_MS));
  const nearStatus = (plate, at) => statuses.some((e) => low(e.plate) === low(plate) && Math.abs(Date.parse(e.at) - Date.parse(at)) <= PHOTO_NEAR_STATUS_MS);
  for (const r of q.actMedia.all(from)) {
    if (!r.plate) continue;
    if ((r.kind === 'issue' || r.kind === 'return') && nearStatus(r.plate, r.at)) continue;
    put(idx.byWho(null, r.by_name), { id: `vm${r.id}`, kind: r.kind === 'service' ? 'service' : 'photo', plate: r.plate, at: r.at, fact: true, n: r.n });
  }
  for (const r of q.actMoves.all(from)) put(idx.byWho(r.by_email, r.by_name), { id: `cm${r.id}`, kind: 'damage', plate: r.plate, at: r.at, fact: true });
  for (const r of q.actExpenses.all(from)) put(idx.byWho(r.by_email, r.by_name), { id: `ex${r.id}`, kind: 'service', plate: r.plate, at: r.at, fact: true });
  for (const e of statuses) {
    if (e.kind !== 'reserve' || e.at < from) continue;
    put(idx.byWho(e.by_email, e.by_name), { id: `ve${e.id}`, kind: 'counter', plate: e.plate, at: e.at, fact: true });
  }
  // Открыта «＋ Операция»: бронь — клиент у стойки; с техникой — осматривает и снимает её (условно, пока не подтвердили)
  for (const s of idx.list) {
    const p = presence.get(s.id);
    if (!p?.op || !p.vis || now - p.at > LIVE_PULSE_MS) continue;
    const kind = p.op.kind === 'booking' ? 'counter' : p.op.kind === 'service' ? 'service' : p.op.vehicleId ? 'photo' : null;
    if (!kind) continue;
    put(s, { id: `op:${p.op.kind}:${p.op.vehicleId || 0}:${p.opAt}`, kind, op: p.op.kind, vehicleId: p.op.vehicleId, plate: null, at: iso(p.opAt), fact: false });
  }
  return out;
}

/* ------------------------------------------------------------ Техника */

// Выдача или возврат по плану в ближайший час (или прошедший час, если ещё не сделано): бронь начинается,
// аренда заканчивается. В игре это задача у тех, кто выдаёт и принимает: они не уходят на пляж
const PLAN_WINDOW_MS = 60 * 60000;
function planSoon(c, now) {
  let best = null;
  const segs = c.segments || [];
  for (const s of segs) {
    const kind = s.kind === 'reserve' ? 'pickup' : s.kind === 'rent' && !s.late ? 'return' : null;
    if (!kind) continue;
    const at = kind === 'pickup' ? s.from : s.to;
    const t = Date.parse(at || '');
    if (!Number.isFinite(t) || Math.abs(t - now) > PLAN_WINDOW_MS) continue;
    // уже выдали — техника в аренде; уже приняли — не в аренде; аренда сразу продолжается — это не возврат
    if (kind === 'pickup' && c.status === 'rent') continue;
    if (kind === 'return' && (c.status !== 'rent'
      || segs.some((o) => o !== s && !o.late && o.kind === 'rent' && Date.parse(o.from) <= t + 60000 && Date.parse(o.to) > t))) continue;
    if (!best || t < Date.parse(best.at)) best = { kind, at };
  }
  return best;
}

async function fleetView() {
  const now = Date.now();
  let snap = null;
  try { snap = await getPortalSnapshot(); } catch (err) { console.error('Game fleet failed:', err.message); }
  const list = listVehicles();
  const colors = new Map(list.map((v) => [v.id, v.color || '']));
  // Кузов для картинки: выбран в «Парке» или по модели; незнакомые модели — раз в час спросим у ИИ (в фоне)
  const bodies = new Map(list.map((v) => [v.id, v.body || v.bodyAuto]));
  learnBodies(list.map((v) => ({ type: v.type, model: v.clientModel || `${v.brand} ${v.model}`.trim() }))).catch(() => {});
  // Внешняя парковка (у знакомого): где стоит, когда свободна
  const places = parkingMap();
  const parkingOf = new Map(list.filter((v) => v.parkingId && places.get(v.parkingId)).map((v) => {
    const p = places.get(v.parkingId);
    return [v.id, { id: p.id, name: p.name, person: p.person || '', phone: p.phone || '', inUse: p.inUse }];
  }));
  return (snap?.cars || []).filter((c) => !isSold(c.plate)).map((c) => ({
    id: c.id, vehicleId: c.vehicleId || null, plate: c.plate || '', model: c.model || c.wsModel || '', type: normType(c.type), status: c.status || 'free',
    until: c.holder?.to || c.until || null, client: c.holder?.client || null, holderKind: c.holder?.kind || null,
    overdue: Boolean(c.overdue), needsRepair: Boolean(c.needsRepair), color: colors.get(c.vehicleId) || '',
    body: bodies.get(c.vehicleId) || bodyOf(normType(c.type), c.model || c.wsModel || '', null),
    parking: parkingOf.get(c.vehicleId) || null,
    plan: planSoon(c, now)
  }));
}

/* ------------------------------------------------------------ Сайт и боты */

function siteView(now) {
  const live = siteOnline(now);
  const names = new Map(allSources().flatMap((s) => [[low(s.code), s.name], [low(s.short), s.name]]));
  const label = (src) => {
    if (src.startsWith('ref:')) return names.get(low(src.slice(4))) || `ссылка ${src.slice(4)}`;
    if (src.startsWith('utm:')) return `реклама: ${src.slice(4)}`;
    return src;
  };
  const merged = new Map();
  for (const s of live.sources) { const k = label(s.name); merged.set(k, (merged.get(k) || 0) + s.n); }
  return { online: live.online, sources: [...merged].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n), sites: live.sites, devices: live.devices };
}

/* ------------------------------------------------------------ События */

/** События игры за (fromMs, toMs] — по времени; limit — сколько самых новых из каждого источника (и для журнала «Персонала») */
export function eventsBetween(idx, fromMs, toMs, limit) {
  const out = [];
  const a = [iso(fromMs), iso(toMs), limit];
  const who = (s) => (s ? { staffId: s.id, who: s.name } : { staffId: null, who: null });
  for (const r of q.evStatus.all(...a)) out.push({ id: `ve${r.id}`, at: r.at, type: 'status', status: r.kind, plate: r.plate, ...(r.undone_at ? { cancelled: true } : {}), ...who(idx.byWho(r.by_email, r.by_name)) });
  for (const r of q.evGroup.all(...a)) {
    const s = idx.byAuthor(r.author, r.author_name);
    out.push({ id: `wa${r.id}`, at: r.ts, type: r.kind === 'shift_start' || r.kind === 'shift_end' ? r.kind : 'group', kind: r.kind, plates: r.plates ? String(r.plates).split(',') : [], ...(r.trip ? { trip: true } : {}), ...who(s), who: s?.name || r.author_name || null });
  }
  for (const r of q.evDocs.all(...a)) out.push({ id: `dc${r.id}`, at: r.created_at, type: 'doc', kind: r.kind, number: r.number, ...who(idx.byWho(r.created_by, r.created_name)) });
  for (const r of q.evMoves.all(...a)) out.push({ id: `cm${r.id}`, at: r.at, type: 'money', dir: r.dir, kind: r.kind, thb: Math.round(r.thb || 0), method: r.method, plate: r.plate || null, ...who(idx.byWho(r.by_email, r.by_name)) });
  for (const r of q.evExpenses.all(...a)) out.push({ id: `ex${r.id}`, at: r.created_at, type: 'expense', thb: Math.round(r.thb || 0), category: r.category, method: r.method, ...who(idx.byWho(r.by_email, r.by_name)) });
  for (const r of q.evRequests.all(...a)) out.push({ id: `rq${r.id}`, at: r.created_at, type: 'request', requestId: r.id, channel: r.channel, kind: r.kind || null, what: r.model || r.vehicle_type || '', src: r.source_ref || null });
  for (const r of q.evTaken.all(...a)) out.push({ id: `rt${r.id}`, at: r.taken_at, type: 'request_taken', requestId: r.id, channel: r.channel, src: r.source_ref || null, ...who(idx.byWho(null, r.taken_by_name)), who: r.taken_by_name || null });
  for (const r of q.evCommissions.all(...a)) out.push({ id: `ac${r.key}`, at: r.accrued_at, type: 'commission', thb: Math.round(r.amount || 0), sourceId: r.source_id, requestId: r.request_id });
  for (const r of q.evPosts.all(...a)) out.push({ id: `ms${r.id}`, at: r.created_at, type: 'post', name: r.name, kind: r.kind });
  for (const c of botChatsSince(fromMs)) if (c.at <= toMs) out.push({ id: `ch${c.at}${c.key}`, at: iso(c.at), type: 'chat', channel: c.channel, key: c.key });
  for (const r of q.evMedia.all(...a)) out.push({ id: `vm${r.id}`, at: r.at, type: 'photo', kind: r.kind, plate: r.plate || null, n: r.n, ...who(idx.byWho(null, r.by_name)), who: idx.byWho(null, r.by_name)?.name || r.by_name || null });
  for (const r of q.evReplies.all(...a)) {
    const channel = String(r.chat_key || '').startsWith('tg:') ? 'telegram' : 'whatsapp';
    out.push({ id: `bm${r.id}`, at: r.at, type: 'reply', channel, n: r.n, ...who(idx.byWho(r.by_email, r.by_name)), who: idx.byWho(r.by_email, r.by_name)?.name || r.by_name || null });
  }
  for (const r of q.evStages.all(...a)) out.push({ id: `rs${r.request_id}:${r.stage_at}`, at: r.stage_at, type: 'stage', requestId: r.request_id, stage: r.stage, ...who(idx.byWho(r.stage_by, r.stage_by)), who: idx.byWho(r.stage_by, r.stage_by)?.name || r.stage_by || null });
  for (const r of q.evChecks.all(...a)) {
    // Чья версия была в портале: отчёт группы или событие портала (side — не src: src из ленты убирают)
    const side = r.choice === 'ws' ? 'ws' : String(r.portal_sig || '').startsWith('group:') ? 'group' : String(r.portal_sig || '').startsWith('none') ? 'none' : 'portal';
    out.push({ id: `vc${r.id}`, at: r.at, type: 'check', plate: r.plate_key, status: r.status, side, ...who(idx.byWho(r.by_email, r.by_name)), who: idx.byWho(r.by_email, r.by_name)?.name || r.by_name || null });
  }
  return out.sort((x, y) => String(x.at).localeCompare(String(y.at)));
}

/**
 * GET /api/staff/game/log?from=YYYY-MM-DD&to=YYYY-MM-DD — журнал игры за любой период (по дням
 * Бангкока): всё, что видно в ленте, новые сверху. Владелец и админ.
 */
/** «Игра» открыта: админу — всегда, остальным — если админ не снял галочку «Игра» в «Доступах» */
export const gameAllowed = (staff) => Boolean(staff) && (roleOf(staff) === ADMIN_ROLE || staff.game !== false);
const needGame = (staff) => { if (!gameAllowed(staff)) throw new HttpError(403, 'no_game'); };

/**
 * Свой рабочий экран «🏠 Мой день» (вкладка портала, решение владельца): менеджер, механик и курьер
 * («🏠 Мой маршрут»). У владельца и админа — «Обзор», у финансиста и маркетолога — свои вкладки,
 * у агента и инвестора — кабинет. Роли нет или роль ИИ-бота — экрана нет
 */
export const HOME_ROLES = ['manager', 'service', 'delivery'];
export function homeRoleOf(staff) {
  if (!staff) return null;
  const id = roleOf(staff);
  if (!id || id === 'none' || id === ADMIN_ROLE || /^ai_/.test(id)) return null;
  if (staff.sourceId || (staff.investorPercent !== null && staff.investorPercent !== undefined) || can(staff, 'agent_mode.on')) return null;
  const r = gameRole(id);
  return HOME_ROLES.includes(r) ? r : null;
}

export async function gameLog(staff, req, res, url) {
  needGame(staff);
  if (!can(staff, 'game.view')) throw new HttpError(403, 'no_section_access');
  const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : null);
  const now = Date.now();
  const today = bangkokDay(now);
  const from = day(url.searchParams.get('from')) || today;
  const to = day(url.searchParams.get('to')) || from;
  if (to < from) throw new HttpError(400, 'date_order');
  const fromMs = Date.parse(`${from}T00:00:00+07:00`) - 1;
  const toMs = Math.min(Date.parse(`${to}T00:00:00+07:00`) + 86400000 - 1, now);
  const idx = await staffIndex();
  const all = eventsBetween(idx, fromMs, toMs, LOG_LIMIT + 1).reverse();
  sendJson(res, 200, { from, to, events: all.slice(0, LOG_LIMIT), more: all.length > LOG_LIMIT });
}

/**
 * Прибыль по дням с начала месяца (кэш на минуту). withInvestors — доля инвесторов вычтена и показана
 * (владелец и админ); остальным — как раньше, выручка − расходы
 */
const profitCache = {};
function profitNow(now, withInvestors) {
  const hit = profitCache[withInvestors];
  if (hit && now - hit.at < FINANCE_CACHE_MS) return hit.data;
  let data = null;
  try {
    const today = bangkokDay(now);
    const days = profitByDay({ from: `${today.slice(0, 8)}01`, to: today }, now).map((d) => (withInvestors ? d : plainProfit(d)));
    const sum = (k) => days.reduce((s, d) => s + d[k], 0);
    const last = days[days.length - 1] || { revenue: 0, expenses: 0, profit: 0, expensesKnown: false };
    data = {
      month: today.slice(0, 7),
      today: { revenue: last.revenue, expenses: last.expenses, profit: last.profit, expensesKnown: last.expensesKnown, ...(withInvestors ? { investors: last.investors || 0 } : {}) },
      total: { revenue: sum('revenue'), expenses: sum('expenses'), profit: sum('profit'), expensesKnown: days.some((d) => d.expensesKnown), ...(withInvestors ? { investors: sum('investors') } : {}) },
      days: days.map((d) => ({ day: d.day, profit: d.profit, revenue: d.revenue, expenses: d.expenses, ...(withInvestors ? { investors: d.investors || 0 } : {}) }))
    };
  } catch (err) {
    console.error('Game profit failed:', err.message);
  }
  profitCache[withInvestors] = { at: now, data };
  return data;
}
/** Бухгалтерская сверка: когда была последняя (саму проверку сделаем позже) */
function auditView(now) {
  const last = db.getSetting('fin_audit_at') || null;
  const month = bangkokDay(now).slice(0, 7);
  return { last, month, done: Boolean(last && bangkokDay(Date.parse(last)).slice(0, 7) === month) };
}
/**
 * Два «сейфа» в игре — это все деньги компании, а не только ящики в офисе:
 * операционные = операционный сейф офиса + операционные деньги на руках у сотрудников,
 * залоги = залоговый сейф + залоги на руках (у курьеров и т. п.). Из «ИИ-кассы»;
 * пока в ней пусто — из отчёта «Финансов» (наличный приход за сегодня и залоги на руках).
 */
function gameFinance(finance, now, investors = false) {
  let ai = null;
  try { ai = ledgerSnapshot(); } catch (err) { console.error('Game ledger failed:', err.message); }
  const common = { profit: profitNow(now, investors), audit: auditView(now) };
  if (ai?.ready) {
    return {
      source: 'ai', cashToday: ai.totals.op, depositsHeld: ai.totals.dep, office: { op: ai.op, dep: ai.dep },
      onHand: { op: ai.totals.op - ai.op, dep: ai.totals.dep - ai.dep }, wallets: [], ...common
    };
  }
  if (!finance) return { source: 'none', cashToday: 0, depositsHeld: 0, wallets: [], ...common };
  return { source: 'report', cashToday: finance.cashToday, depositsHeld: finance.depositsHeld, wallets: [], ...common };
}

/** Кассы и прибыль «сейчас» — как в игре (для «Финансов»): операционная, залоговая, прибыль за день и месяц */
export async function moneyNow(now = Date.now(), { investors = false } = {}) {
  return gameFinance(await financeNow(now), now, investors);
}

/**
 * Кошелёк сотрудника — сколько у него на руках: { op, dep } (операционные и залоги) или null,
 * если он с деньгами не работает. По «ИИ-кассе» — раздельно; по отчёту бухгалтера — только операционные.
 */
export async function walletOf(name, now = Date.now()) {
  const key = low(name);
  if (!key) return null;
  try {
    const ai = ledgerSnapshot();
    if (ai?.ready) {
      // people — все, кто принимал наличные: сдал всё — кошелёк есть, но пустой
      const p = (ai.people || ai.staff || []).find((x) => low(x.name) === key);
      return p ? { op: Math.round(p.op), dep: Math.round(p.dep) } : null;
    }
  } catch (err) { console.error('Game wallet (ledger) failed:', err.message); }
  const finance = await financeNow(now);
  const h = (finance?.holders || []).find((x) => low(x.name) === key);
  return h && h.onHand !== null && h.onHand !== undefined ? { op: h.onHand, dep: null } : null;
}

/**
 * Что из мира видит роль (рабочее место сотрудника — gameDesk.js):
 *   full — владелец и админ, всё;
 *   cash — деньги компании (сейфы, прибыль, движения денег);
 *   requests — клиентские заявки и чаты ботов; site — посетители сайта;
 *   outsider — агент и инвестор: ни сотрудников, ни заявок, техника без номеров;
 *   plates — номера своих машин инвестора (их видно целиком).
 */
export function worldScope(staff, deskRole, plates = [], viewAs = false) {
  // «Смотреть как»: мир глазами роли — по самой роли, без прав того, кто смотрит
  if (viewAs) {
    if (deskRole === 'owner' || deskRole === 'admin') return { full: true, cash: true, requests: true, site: true, outsider: false, plates: [] };
    const out = deskRole === 'agent' || deskRole === 'investor';
    return { full: false, outsider: out, cash: deskRole === 'finance', requests: !out && deskRole !== 'viewer', site: deskRole === 'marketing', plates: plates.map(low) };
  }
  if (can(staff, 'game.view')) return { full: true, cash: true, requests: true, site: true, outsider: false, plates: [] };
  const outsider = deskRole === 'agent' || deskRole === 'investor';
  return {
    full: false,
    outsider,
    // Деньги компании (сейфы, выручка, прибыль, движения денег) — только владельцу, админу и финансисту
    cash: !outsider && deskRole === 'finance',
    requests: !outsider && can(staff, 'requests.view'),
    site: !outsider && (deskRole === 'marketing' || can(staff, 'marketing.view')),
    plates: plates.map(low)
  };
}

const MONEY_EVENTS = new Set(['money', 'expense', 'commission']);
const REQUEST_EVENTS = new Set(['request', 'request_taken', 'chat', 'reply', 'stage']);
const SITE_EVENTS = new Set(['post']);
/**
 * Агент и инвестор видят в анимациях только своё: агент — своих клиентов (заявки по его ссылке,
 * «взяли в работу», начисленная комиссия), инвестор — оплаты аренды своей техники (без сумм и имён)
 */
function outsiderEvents(events, scope, mine) {
  const out = [];
  const src = low(scope.source);
  for (const e of events) {
    if (src && (e.type === 'request' || e.type === 'request_taken') && low(e.src) === src) {
      out.push({ id: e.id, at: e.at, type: e.type, requestId: e.requestId, channel: e.channel, kind: e.kind || null, what: e.what || '', mine: true });
    } else if (scope.sourceId && e.type === 'commission' && e.sourceId === scope.sourceId) {
      out.push({ id: e.id, at: e.at, type: 'commission', thb: e.thb, requestId: e.requestId, mine: true });
    } else if (e.type === 'money' && e.dir === 'in' && e.plate && mine.has(low(e.plate))) {
      out.push({ id: e.id, at: e.at, type: 'money', dir: 'in', plate: e.plate, mine: true });
    }
  }
  return out;
}
/** Снимок мира — только то, что положено роли (scope из worldScope) */
function worldFor(world, scope, me) {
  if (scope.full) return world;
  const mine = new Set(scope.plates);
  const cars = world.cars.map((c) => {
    if (!scope.outsider || mine.has(low(c.plate))) return { ...c, client: scope.outsider ? null : c.client, ...(mine.has(low(c.plate)) ? { mine: true } : {}) };
    // Чужая техника для агента и инвестора: только вид, цвет и статус
    return { id: c.id, plate: '', model: '', type: c.type, status: c.status, until: null, client: null, holderKind: null, overdue: false, needsRepair: false, color: c.color, parking: null };
  });
  return {
    ...world,
    // Раздел портала, где сейчас сотрудник, — только владельцу и админу
    staff: scope.outsider ? [] : world.staff.map((s) => ({ ...s, wallet: scope.cash || s.id === me ? s.wallet : null, live: s.live ? { ...s.live, tab: null } : null })),
    cars,
    requests: scope.requests ? world.requests : [],
    finance: scope.cash ? world.finance : { source: 'none', hidden: true, cashToday: 0, depositsHeld: 0, wallets: [] },
    site: scope.site ? world.site : { online: 0, sources: [], sites: [], devices: [] },
    chats: scope.requests ? world.chats : { active: 0, byChannel: {} },
    events: scope.outsider ? outsiderEvents(world.events, scope, mine)
      : world.events.filter((e) => (scope.cash || !MONEY_EVENTS.has(e.type)) && (scope.requests || !REQUEST_EVENTS.has(e.type)) && (scope.site || !SITE_EVENTS.has(e.type)))
        .map(({ src, sourceId, ...e }) => e)
  };
}

let staffCache = null;
function staffCached(idx, now, finance) {
  if (staffCache && now - staffCache.at < STAFF_CACHE_MS && now >= staffCache.at) return staffCache.data;
  const data = staffView(idx, now, finance);
  staffCache = { at: now, data };
  return data;
}

/** Кто на смене в момент now (для тестов и проверок) */
export async function staffNow(now = Date.now()) {
  return staffView(await staffIndex(), now, null);
}

// Рабочее место (gameDesk.js) подключает роль и свои машины инвестора, чтобы не было круговых импортов
let scopeOf = (staff) => worldScope(staff, null);
export const setScopeResolver = (fn) => { scopeOf = fn; };
/** Что видно этому сотруднику в «Игре» (с учётом «смотреть как») — и для карточки робота */
export const gameScope = (staff, as = null, who = null) => scopeOf(staff, as, who);
// Роботы (ИИ-сотрудники и скрипт-боты) — из gameRobots.js, по той же причине
let robotsOf = async () => null;
export const setRobotsProvider = (fn) => { robotsOf = fn; };

/** GET /api/staff/game/state?since=ISO — мир игры (всем сотрудникам, по правам роли) */
export async function gameState(staff, req, res, url) {
  needGame(staff);
  const now = Date.now();
  const sinceParam = Date.parse(url.searchParams.get('since') || '');
  const sinceMs = Number.isFinite(sinceParam) ? Math.max(sinceParam, now - EVENTS_BACK_MS) : now - EVENTS_BACK_MS;
  const idx = await staffIndex();
  const [finance, cars] = await Promise.all([financeNow(now), fleetView()]);
  // Гость: карта, техника и фигурки без имён — денег, заявок, переписок и ленты в ответе нет
  if (isGuest(staff)) return sendJson(res, 200, guestWorld({ now: iso(now), cursor: iso(now), day: bangkokDay(now), staff: staffCached(idx, now, finance), cars }));
  const todayStart = iso(dayStartMs(now));
  // as, who — «смотреть как» у владельца и админа (тот же выбор, что на рабочем месте)
  const scope = await scopeOf(staff, url.searchParams.get('as'), Number(url.searchParams.get('who')) || null);
  const meId = scope.viewAs ? null : idx.list.find((s) => low(s.email) === low(staff.email))?.id ?? null;
  let robots = null;
  try { robots = await robotsOf(staff, scope, sinceMs, now); } catch (err) { console.error('Game robots failed:', err.message); }
  // Владелец и админ (не «смотреть как»): вместо двух касс — итоги баланса коротко, как в Telegram в 19:30
  const boss = !scope.viewAs && isOwnerOrAdmin(staff);
  const fin = gameFinance(finance, now, boss);
  if (boss) {
    try { fin.short = await (await import('./balance.js')).balanceShortCached(now); } catch (err) { console.error('Game balance failed:', err?.message || err); }
  }
  sendJson(res, 200, worldFor({
    now: iso(now),
    cursor: iso(now),
    day: bangkokDay(now),
    scope: { full: scope.full, cash: scope.cash, requests: scope.requests, outsider: scope.outsider, me: meId },
    staff: staffCached(idx, now, finance),
    cars,
    requests: q.openRequests.all(todayStart).map((r) => ({
      id: r.id, at: r.created_at, channel: r.channel, kind: r.kind || null, what: r.model || r.vehicle_type || '',
      from: r.date_from, to: r.date_to, status: r.status, takenBy: r.taken_by_name || null, takenAt: r.taken_at || null, site: r.site_host || null
    })),
    finance: fin,
    site: siteView(now),
    chats: botChatsActive(now),
    events: eventsBetween(idx, sinceMs, now, FEED_LIMIT),
    robots
  }, scope, meId));
}

/** POST /api/staff/game/break { on } — свой «☕ Перерыв»: персонаж идёт на диван или шезлонг, «Вернулся» — снова за работу */
export async function gameBreak(staff, req, res) {
  needGame(staff);
  const body = await readJson(req);
  const at = iso(Date.now());
  if (body.on) q.breakOn.run(low(staff.email), at); else q.breakOff.run(at, low(staff.email));
  sendJson(res, 200, { ok: true, onBreak: body.on ? at : null });
}
