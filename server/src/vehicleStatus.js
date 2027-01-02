/**
 * ============================================================================
 * Статусы техники — из портала (WS.Автопрокат только сверяется)
 * ============================================================================
 * Источники статуса (по времени, последнее главнее):
 *   - отчёты рабочей группы WhatsApp (журнал): выдача, продление, оплата,
 *     забрать, возврат, замена, бронь (с датами «From / To»);
 *   - события портала: ручная правка статуса в карточке (аренда до даты,
 *     свободна, бронь на даты, ремонт) — их же бот пишет в рабочую группу
 *     с меткой [portal #N], и такие сообщения журнал второй раз не считает;
 *   - «В ремонте» из карточки техники.
 * Из этого — «снимок» парка в том же виде, что был из WS (статус сейчас, когда
 * освободится, занятость на 180 дней): по нему работают «Парк», календарь,
 * «Обзор», утренняя сводка, сайт и боты (свободна ли техника на даты).
 *
 * Сверка с WS.Автопрокат (так решил владелец):
 *   - по технике нет данных в портале, а в WS она занята — статус из WS, «нужна проверка»;
 *   - портал и WS расходятся — «нужна проверка»;
 *   - проверяют владелец, админ и менеджеры: «Верно: портал» или «Верно: WS» (или ставят статус сами).
 *     Проверка действует, пока не изменится портал (отчёт, событие, ремонт) или статус в WS;
 *   - «Верно: WS» — ремонт и возврат записываются в сам портал (storeWsStatus, решение владельца 27.12): без
 *     Автопроката статус остаётся верным. От Автопроката отказываемся, новые правила к нему не привязывать;
 *   - WS вносят с опозданием: расхождение показываем как ошибку только через 3 рабочих часа
 *     (10:00–19:00) после последнего изменения в портале или в WS — checkSince, dashboard.js;
 *   - проверка не снимает предупреждение «в WS другое»: оно висит, пока WS не исправят;
 *   - пока не проверили, сайт и боты не предлагают технику, если хоть где-то она занята.
 * ============================================================================
 */

import { bangkokDay as dayOf, plainText, shiftMonths } from './util.js';
import * as db from './db.js';
import { freeFromAt, isFreeBetween } from './ws/timeline.js';
import { getWsSnapshot } from './ws/sync.js';
import { rentEndMs, isOverdue, checkoutTime } from './rentRules.js';
import { hiddenRefs } from './statusHidden.js';
import { compose, vehicleTitle, datesBlock, contactBlock, portalMark, ddmmyy, statusWords, statusUpdateReport, serviceReport, readyReport } from './groupReport.js';
import { getParking } from './parkings.js';
import { getVehicle, setRepair, restoreRepair } from './fleetStore.js';
import { datesFor, blockOf, againOf } from './journal/parse.js';
import { swapSteps } from './journal/swapPlan.js';
import { monthHooks } from './apRegistry.js';

const DAY_MS = 86400000;
const BANGKOK_MS = 7 * 3600000;
const WINDOW_BACK_DAYS = 20;
const WINDOW_DAYS = 180;
const CACHE_MS = 20 * 1000;
export const EVENT_KINDS = ['rent', 'free', 'reserve', 'service'];
const REPORT_KINDS = ['issue', 'return', 'changed', 'extension', 'payment', 'pickup_task', 'booking'];
export const PORTAL_MARK = '[portal #';

const q = {
  reports: db.raw.prepare(`
    SELECT m.id, m.ts, m.kind, m.data, m.author_name, p.plate, p.role
    FROM wa_message_plates p JOIN wa_messages m ON m.id = p.message_id
    WHERE m.kind IN (${REPORT_KINDS.map(() => '?').join(',')}) AND m.status != 'ignored' AND p.role != 'mention'
      AND instr(m.text, '${PORTAL_MARK}') = 0
    ORDER BY m.ts`),
  events: db.raw.prepare('SELECT * FROM vehicle_events WHERE undone_at IS NULL ORDER BY at'),
  cancels: db.raw.prepare('SELECT id, ref_key, refs, reason, comment, by_name, by_email, at FROM booking_cancels'),
  event: db.raw.prepare('SELECT * FROM vehicle_events WHERE id = ?'),
  addEvent: db.raw.prepare(`INSERT INTO vehicle_events (plate_key, plate, kind, date_from, date_to, note, by_email, by_name, at, client_name, client_phone, doc_id, op_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  ofOp: db.raw.prepare('SELECT * FROM vehicle_events WHERE op_id = ? ORDER BY id'),
  redo: db.raw.prepare('UPDATE vehicle_events SET undone_at = NULL, undone_by = NULL WHERE id = ?'),
  editEvent: db.raw.prepare('UPDATE vehicle_events SET plate_key = ?, plate = ?, date_from = ?, date_to = ?, note = ?, client_name = ?, client_phone = ?, edited_at = ? WHERE id = ?'),
  // «Прошлая аренда» (внесена задним числом) — не действие с техникой сейчас: в «Операциях» и последних событиях её нет
  between: db.raw.prepare("SELECT * FROM vehicle_events WHERE at >= ? AND at < ? AND kind != 'past' ORDER BY at DESC"),
  markFix: db.raw.prepare('UPDATE vehicle_events SET edited_at = ? WHERE id = ?'),
  undo: db.raw.prepare('UPDATE vehicle_events SET undone_at = ?, undone_by = ? WHERE id = ? AND undone_at IS NULL'),
  setWa: db.raw.prepare('UPDATE vehicle_events SET wa_status = ?, wa_error = ? WHERE id = ?'),
  lastEvents: db.raw.prepare("SELECT * FROM vehicle_events WHERE plate_key = ? AND undone_at IS NULL AND kind != 'past' ORDER BY id DESC LIMIT ?"),
  addPast: db.raw.prepare(`INSERT INTO vehicle_events (plate_key, plate, kind, date_from, date_to, note, by_email, by_name, at, client_name, client_phone, price, reason)
    VALUES (?, ?, 'past', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  checks: db.raw.prepare('SELECT * FROM vehicle_checks ORDER BY id'),
  // Когда техника встала в ремонт: последняя запись «… → in_repair» журнала «Парка» (начало сервиса в календаре)
  repairLog: db.raw.prepare(`SELECT plate, at, details FROM fleet_log WHERE action = 'update' AND instr(details, '"repair"') > 0 ORDER BY id`),
  bookingChecks: db.raw.prepare('SELECT * FROM booking_checks'),
  addBookingCheck: db.raw.prepare(`INSERT INTO booking_checks (sig, plate_key, choice, by_email, by_name, at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(sig) DO UPDATE SET choice = excluded.choice, by_email = excluded.by_email, by_name = excluded.by_name, at = excluded.at`),
  fixes: db.raw.prepare('SELECT * FROM status_fixes'),
  fix: db.raw.prepare('SELECT * FROM status_fixes WHERE ref = ?'),
  fixDel: db.raw.prepare('DELETE FROM status_fixes WHERE ref = ?'),
  removeBookingCheck: db.raw.prepare('DELETE FROM booking_checks WHERE sig = ?'),
  fixSet: db.raw.prepare(`INSERT INTO status_fixes (ref, date_from, date_to, client_name, client_phone, by_name, at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(ref) DO UPDATE SET date_from = excluded.date_from, date_to = excluded.date_to, client_name = excluded.client_name,
      client_phone = excluded.client_phone, by_name = excluded.by_name, at = excluded.at`),
  addCheck: db.raw.prepare(`INSERT INTO vehicle_checks (plate_key, status, choice, portal_sig, ws_sig, note, by_email, by_name, at, done)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  getCheck: db.raw.prepare('SELECT * FROM vehicle_checks WHERE id = ?'),
  keepCheck: db.raw.prepare('UPDATE vehicle_checks SET portal_sig = ?, done = ? WHERE id = ?'),
  lastRepairAt: db.raw.prepare(`SELECT MAX(at) AS at FROM fleet_log WHERE plate = ? AND action = 'update' AND instr(details, '"repair"') > 0`),
  lastCheck: db.raw.prepare('SELECT * FROM vehicle_checks WHERE plate_key = ? ORDER BY id DESC LIMIT 1'),
  checksAfter: db.raw.prepare('SELECT * FROM vehicle_checks WHERE plate_key = ? AND id > ? ORDER BY id'),
  removeCheck: db.raw.prepare('DELETE FROM vehicle_checks WHERE id = ?')
};

// Когда в WS последний раз менялся статус или период машины (journal/wsHistory.js) — таблицу создаёт миграция
let wsChangedQ = null;
function wsChangedAt() {
  try {
    wsChangedQ ||= db.raw.prepare('SELECT plate, MAX(updated_at) at FROM ws_car_state GROUP BY plate');
    return new Map(wsChangedQ.all().map((r) => [String(r.plate || '').replace(/\D/g, ''), Date.parse(r.at)]));
  } catch {
    return new Map();
  }
}

const keyOf = (plate) => String(plate || '').replace(/\D/g, '');

/** Конец аренды в WS: цепочка отрезков «аренда» подряд, в которую попадает now (мс); null — сейчас не аренда */
function wsRentEnd(segs, now, kind = 'rent') {
  const rents = segs.filter((x) => x.kind === kind).sort((a, b) => a.from - b.from);
  if (!rents.some((x) => x.from <= now && now < x.to)) return null;
  let end = now;
  for (const x of rents) if (x.from <= end + 60000 && x.to > end) end = x.to;
  return end;
}
/** Начало цепочки отрезков «аренда» в WS, в которую попадает сейчас (мс), или null */
function wsRentStart(segs, now, kind = 'rent') {
  const rents = segs.filter((x) => x.kind === kind).sort((a, b) => b.from - a.from);
  if (!rents.some((x) => x.from <= now && now < x.to)) return null;
  let start = now;
  for (const x of rents) if (x.from < start && x.to >= start - 60000) start = x.from;
  return start;
}
const dayStart = (iso) => Date.parse(`${iso}T00:00:00+07:00`);
const isIso = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(v));
const parseJson = (text) => { try { return JSON.parse(text || '{}'); } catch { return {}; } };

/* ------------------------------------------------------- Хронология техники */

let cache = null;
let histCache = null;
export const invalidateStatuses = () => { cache = null; histCache = null; };

/** Хронология всей техники (для карточек брони, аренды, сервиса): та же, по которой считаются статусы */
export function statusHistories(now = Date.now()) {
  if (histCache && now - histCache.at < CACHE_MS) return histCache.value;
  histCache = { at: now, value: histories() };
  return histCache.value;
}

/** «Contact: +66 81 234 5678 Ivan» из отчёта группы → { name, phone } */
export function contactOf(text) {
  // Телефон из WhatsApp или iPhone приходит с «неразрывными» дефисами и невидимыми знаками — иначе номер обрезался
  const s = plainText(text).replace(/\s+/g, ' ').trim();
  if (!s) return null;
  const m = /(\+?\d[\d\s()-]{6,}\d)/.exec(s);
  const phone = m ? m[1].replace(/[\s()-]/g, '') : '';
  const name = (m ? s.replace(m[1], ' ') : s).replace(/@\S+/g, (x) => (phone ? '' : x)).replace(/\s+/g, ' ').trim();
  return phone || name ? { name, phone } : null;
}

/** Клиент брони или аренды: последние 9 цифр телефона и имя (без регистра и лишних пробелов) */
function personOf(x) {
  const c = x?.client || x?.contact || null;
  if (!c) return null;
  const phone = String(c.phone || '').replace(/\D/g, '').slice(-9);
  const name = String(c.name || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return phone || name ? { phone, name } : null;
}
/** Тот же клиент: по телефону, если он есть у обоих; иначе по имени */
function sameClient(a, b) {
  const x = personOf(a);
  const y = personOf(b);
  if (!x || !y) return false;
  if (x.phone && y.phone) return x.phone === y.phone;
  return Boolean(x.name && y.name && x.name === y.name);
}

/**
 * Точно другой клиент: у обоих есть телефон, номера разные, и имена не совпадают. Чего-то не хватает — не понять (false).
 * Те же даты у брони и выдачи (±1 день) — тот же заказ с другим номером (муж и жена, номер агента), не «другой»
 */
function otherClient(b, it) {
  const x = personOf(b);
  const y = personOf(it);
  if (!x?.phone || !y?.phone || x.phone.length < 8 || y.phone.length < 8 || x.phone === y.phone) return false;
  if (x.name && x.name === y.name) return false;
  const near = (p, r) => p && r && Math.abs(Date.parse(p) - Date.parse(r)) <= DAY_MS;
  return !(near(b.from, it.from || dayOf(it.ts)) && near(b.to, it.to));
}

/**
 * Срок и клиент на новой машине после пересадки, если в отчёте их не написали (решение владельца 28.12: байк после
 * пересадки остался «в аренде без даты возврата»). Дата из отчёта или из карточки всегда главнее.
 * Комбо — отдельно: там пересадки запланированы, у второй машины своя бронь этого клиента на эти дни, и срок — её.
 * Иначе срок прежней аренды: клиент только сменил машину. Прошедший срок не переносим — продлил ли клиент, неизвестно.
 */
function swapTerms(it, st, before) {
  const one = before.length && before.every((x) => x.until === before[0].until) ? before[0] : null;
  const who = { ...(it.client || it.contact || !one ? {} : { client: one.client || null, contact: one.contact || null }),
    // С какой машины пересел — для предупреждения «дальше она забронирована» («Обзор»)
    ...(before.length === 1 ? { swapFrom: before[0].plate } : {}) };
  if (it.to) return who;
  const day = dayOf(it.ts);
  const me = { ...it, ...who };
  const combo = st.bookings.find((b) => b.from <= addDays(day, 1) && b.to >= day && (sameClient(b, me) || (one && sameClient(b, one)) || ((b.multi || COMBO_NOTE.test(b.note || '')) && !otherClient(b, me))));
  if (combo) return { ...who, to: combo.to };
  return one?.until && one.until >= day ? { ...who, to: one.until } : who;
}
// Брони комбо, внесённые в портале, — с этой пометкой (opsRegistry.js)
const COMBO_NOTE = /🔀|\bcombo\b/i;

/**
 * День пересадки прошёл, а отчёта о ней нет (решение владельца 02.01: 7032 и 7376 стояли на табло зря).
 * Пока менеджер не ответил «поменяли?», клиент ездит на первой машине до конца всей аренды, вторая — за ним
 */
function waitSwaps(byPlate, plans) {
  const today = dayOf();
  const refs = (x) => [x, ...(x?.dups || [])].filter((d) => d?.src === 'group').map((d) => d.ref);
  for (const p of plans.values()) {
    for (const s of p.steps) {
      if (s.done || today <= s.day) continue;
      const a = byPlate.get(s.from);
      const book = byPlate.get(s.to)?.bookings.find((b) => b.from >= s.day && b.to <= s.end && refs(b).includes(p.id));
      if (!a?.rent || !book || ![a.rent, ...a.rent.bookings].some((x) => refs(x).includes(p.id))) continue;
      const wait = { from: s.from, to: s.to, day: s.day, end: s.end, refs: [...new Set([...(book.swapWait?.refs || []), ...refs(book), ...refs(a.rent), ...a.rent.bookings.flatMap(refs)])] };
      if (!a.rent.until || a.rent.until <= addDays(s.day, 1)) a.rent.until = s.end;
      a.rent.swapWait = wait;
      book.swapWait = wait;
    }
  }
}

/** Все события по госномерам (отчёты группы + события портала) → состояние каждой техники */
function histories() {
  const items = [];
  // Исправления из карточки техники: даты и клиент брони или аренды из отчёта группы
  const fixes = new Map(q.fixes.all().map((f) => [f.ref, f]));
  // Удалённые админом (аренда или бронь из отчёта группы — ошибка): отчёт по этой технике не считаем
  const hidden = hiddenRefs();
  // Ответы Аналитику о брони, которая пересекается с арендой или другой бронью: «выполнена» (клиент взял раньше)
  // или «дубль» (та же бронь второй раз, с другими датами) — bookingMarks()
  const marks = bookingMarks();
  // Брони, отменённые с причиной («✖ Отменить бронь»): остаются в истории машины, но её не занимают
  const cancels = cancelledBookings();
  // Помесячная оплата ждёт «ок» владельца: клиент ездит дальше, до следующей оплаты техника занята (monthPay.js)
  const paying = monthHooks.pending();
  // Отчёты, где пересадка на другую машину записана заранее («поменяем 1 января»)
  const plans = new Map();
  for (const r of q.reports.all(...REPORT_KINDS)) {
    if (hidden.has(`group:${r.id}:${keyOf(r.plate)}`)) continue;
    if (['booking', 'issue'].includes(r.kind) && r.data.includes('"blocks"')) {
      if (!plans.has(r.id)) plans.set(r.id, { id: r.id, ts: Date.parse(r.ts), by: r.author_name || null, fields: parseJson(r.data).fields || {}, plates: [] });
      plans.get(r.id).plates.push({ plate: r.plate, role: r.role });
    }
    // Отчёт о нескольких машинах: у каждой свои даты (новая машина — даты аренды, старая — своё продление)
    const f = { ...(parseJson(r.data).fields || {}) };
    // Та же аренда с пересадкой на эту машину: её бронь — часть брони первой машины (deals.js)
    const block = blockOf(f, r.plate);
    const again = againOf(f, r.plate);
    // Аренда с пересадками: у каждой машины свои дни, даты исправления всего отчёта — только для первой
    const multi = (f.blocks || []).some((b) => b.same);
    Object.assign(f, datesFor(f, r.plate));
    // Возврат раньше выдачи — ошибка в отчёте, Аналитик её выясняет: пока держим машину до того же числа ближайшего
    // месяца, а не один день (решение 26.12). Прошедшие аренды не трогаем
    if (isIso(f.from) && isIso(f.to) && f.to < f.from) {
      const end = [1, 2, 3].map((n) => shiftMonths(f.to, n)).find((d) => d && d >= f.from);
      if (end && end >= dayOf()) f.to = end;
    }
    // Исправление — на весь отчёт или только на одну его машину (group:<id>:<номер>); есть оба — верно последнее
    const whole = fixes.get(`group:${r.id}`);
    const fix = [whole && block?.same ? { ...whole, date_from: null, date_to: null } : whole, fixes.get(`group:${r.id}:${keyOf(r.plate)}`)].filter(Boolean).sort((a, b) => b.at.localeCompare(a.at))[0];
    const contact = fix && (fix.client_name || fix.client_phone) ? { name: fix.client_name || '', phone: fix.client_phone || '' } : contactOf(f.contact);
    // Второй заказ в отчёте о выдаче: эту машину выдадут позже — пока это бронь на её дни, а не аренда
    const later = r.role === 'later';
    const pay = fix?.date_to ? null : paying.get(r.id);
    items.push({ plate: r.plate, ts: Date.parse(r.ts), kind: later ? 'booking' : r.kind, role: later ? 'main' : r.role, same: Boolean(block?.same),
      from: isIso(fix?.date_from) ? fix.date_from : isIso(f.from) ? f.from : null, to: isIso(fix?.date_to) ? fix.date_to : isIso(f.to) ? f.to : pay?.to || null,
      src: 'group', ref: r.id, by: r.author_name || null, contact, fixed: Boolean(fix), multi,
      // Исправление из карточки: начало аренды и с какого момента прежние отчёты не меняют дату возврата
      fixAt: fix ? Date.parse(fix.at) : pay?.at || null, fixFrom: isIso(fix?.date_from) ? fix.date_from : null });
    // Клиент вернётся на эту же машину («4596, потом 284, потом снова 4596»): её дни — вторая бронь того же отчёта
    if (['booking', 'issue'].includes(r.kind) && ['main', 'later'].includes(r.role)) {
      for (const b of again) {
        items.push({ plate: r.plate, ts: Date.parse(r.ts), kind: 'booking', role: 'main', same: Boolean(b.same), part: b.n, multi, from: b.from, to: b.to,
          src: 'group', ref: r.id, by: r.author_name || null, contact, fixed: false, fixAt: null, fixFrom: null });
      }
    }
  }
  for (const e of q.events.all()) {
    const client = e.client_name || e.client_phone ? { name: e.client_name || '', phone: e.client_phone || '' } : null;
    items.push({ plate: e.plate_key, ts: Date.parse(e.at), kind: `p_${e.kind}`, role: 'main', from: e.date_from, to: e.date_to, src: 'portal', ref: e.id, by: e.by_name || e.by_email, client, docId: e.doc_id || null,
      fixed: Boolean(e.edited_at), fixAt: e.edited_at ? Date.parse(e.edited_at) : null, fixFrom: e.kind === 'rent' && isIso(e.date_from) ? e.date_from : null,
      opId: e.op_id || null, note: e.note || null,
      past: e.kind === 'past' ? { price: Number(e.price) || 0, unknown: e.price === null, reason: e.reason || '', note: e.note || '', by: e.by_name || e.by_email, at: e.at } : null });
  }
  for (const p of plans.values()) {
    p.steps = swapSteps(p.fields, p.plates);
    // «Поменяли?» — «да»: пересадка состоялась, хотя отчёта о ней не было
    for (const s of p.steps) {
      if (!s.done) continue;
      const at = { ts: Math.max(dayStart(s.done) + 12 * 3600000, p.ts + 60000), kind: 'changed', src: 'group', ref: p.id, by: p.by, contact: contactOf(p.fields.contact), from: null };
      items.push({ ...at, plate: s.from, role: 'from', to: null }, { ...at, plate: s.to, role: 'to', to: s.end });
    }
  }
  // Пересадка: сначала машина, с которой пересели (её аренда даёт срок и клиента), потом — на которую
  const taken = (it) => (it.kind === 'changed' && it.role === 'to' ? 1 : 0);
  items.sort((a, b) => a.ts - b.ts || taken(a) - taken(b));

  const byPlate = new Map();
  // Прежние аренды пересадок: отчёт → [{ plate, until, client, contact }]
  const swapped = new Map();
  const stateOf = (plate) => {
    if (!byPlate.has(plate)) byPlate.set(plate, { rent: null, rents: [], bookings: [], undated: [], allBookings: [], last: null, log: [] });
    return byPlate.get(plate);
  };
  // Шаг для карточек брони, аренды и сервиса: что было, когда, кто, откуда
  const stepOf = (it) => ({ kind: it.kind, ts: it.ts, src: it.src, ref: it.ref, by: it.by || null, to: it.to || null, role: it.role, opId: it.opId || null, note: it.note || null });
  for (const it of items) {
    if (!it.plate) continue;
    const st = stateOf(it.plate);
    // Закрытая аренда: для занятости — с/по и клиент; для карточек — вся аренда (откуда, шаги, чем закрыли)
    const close = (at = it.ts) => {
      if (!st.rent) return;
      st.rents.push({ ...st.rent, from: st.rent.start, to: at, client: st.rent.client || st.rent.contact || null, end: at, closedBy: stepOf(it) });
      st.rent = null;
    };
    const open = () => {
      close();
      // Кто арендует: событие портала (клиент, договор) или отчёт группы (клиент — по CRM)
      // Начало аренды — время отчёта или исправленная дата (полдень)
      st.rent = { start: it.fixFrom ? dayStart(it.fixFrom) + 12 * 3600000 : it.ts, until: it.to, src: it.src, ref: it.ref, client: it.client || null, contact: it.contact || null,
        docId: it.docId || null, fixed: it.fixed || false, fixAt: it.fixAt || null, opener: stepOf(it), steps: [stepOf(it)], bookings: [],
        ...(it.swapFrom ? { swapFrom: it.swapFrom } : {}) };
      // Выдача по брони: бронь на эти дни выполнена. Выдали другому клиенту — чужая бронь остаётся живой вместе
      // с её предоплатой (решение владельца 24.12: бронь клиента пропала, когда байк выдали другому)
      const day = dayOf(it.ts);
      const done = [...st.bookings.filter((b) => b.from <= addDays(day, 1) && b.to >= addDays(day, -1) && !otherClient(b, it)),
        // Бронь без дат: этому клиенту (или клиент не назван) технику выдали — выполнена
        ...st.undated.filter((b) => !otherClient(b, it))];
      for (const b of done) { b.issued = { ts: it.ts, src: it.src, ref: it.ref }; st.rent.bookings.push(b); }
      st.bookings = st.bookings.filter((b) => !done.includes(b));
      st.undated = st.undated.filter((b) => !done.includes(b));
    };
    // Прошлая аренда (внесена задним числом): закрытая аренда на свои даты — в календаре, карточках и сверке денег.
    // Текущий статус она не трогает: ни открытой аренды, ни «последнего события»
    if (it.kind === 'p_past') {
      if (!isIso(it.from) || !isIso(it.to)) continue;
      const a = dayStart(it.from) + 12 * 3600000;
      const b = Math.max(dayStart(it.to) + 12 * 3600000, a + 12 * 3600000);
      const step = stepOf(it);
      st.rents.push({ start: a, from: a, to: b, end: b, until: it.to, src: 'portal', ref: it.ref, client: it.client || null, contact: null,
        docId: null, fixed: false, fixAt: null, opener: step, steps: [step], bookings: [], closedBy: null, past: it.past });
      continue;
    }
    // «Accepted #5145 (changed from #4407)»: на этой машине клиент ездил раньше — её аренда кончилась, самое позднее
    // в свой срок (решение владельца 25.12). Другой клиент — не трогаем
    if (it.role === 'from' && it.kind !== 'changed') {
      if (!st.rent || otherClient(st.rent, it)) continue;
      const last = Math.max(st.rent.start, ...st.rent.steps.map((s) => s.ts));
      const planned = isIso(st.rent.until) ? dayStart(st.rent.until) + 16 * 3600000 : it.ts;
      close(Math.min(it.ts, Math.max(planned, last + 60000)));
      st.last = { kind: it.kind, at: new Date(it.ts).toISOString(), src: it.src, by: it.by || null, ref: it.ref };
      st.log.push(st.last);
      continue;
    }
    switch (it.kind) {
      case 'issue': case 'p_rent': st.closedFix = null; open(); break;
      case 'extension': case 'payment': case 'pickup_task':
        // Возврат отмечен в карточке задним числом — отчёты, написанные до исправления, аренду не открывают
        if (!st.rent && st.closedFix && it.ts < st.closedFix) break;
        if (st.rent) {
          // Дату возврата, исправленную в карточке, меняют только отчёты после исправления — или исправленные позже неё сами
          if (it.to && (!st.rent.until || it.to > st.rent.until) && !(st.rent.fixAt && Math.max(it.ts, it.fixAt || 0) < st.rent.fixAt)) st.rent.until = it.to;
          if (!st.rent.client && !st.rent.contact && it.contact) st.rent.contact = it.contact;
          st.rent.steps.push(stepOf(it));
        } else open();
        break;
      case 'return': close(); break;
      case 'p_free': close(); st.closedFix = it.fixAt || null; break;
      case 'changed':
        if (it.role === 'from') {
          if (st.rent && !otherClient(st.rent, it)) swapped.set(it.ref, [...(swapped.get(it.ref) || []), { plate: it.plate, until: st.rent.until, client: st.rent.client, contact: st.rent.contact }]);
          close();
        } else if (it.role === 'to') {
          Object.assign(it, swapTerms(it, st, swapped.get(it.ref) || []));
          open();
        }
        break;
      case 'booking': case 'p_reserve':
        if (it.role === 'main' || it.src === 'portal') {
          // Дубль другой брони или «брони нет — отменили» (ответ Аналитику) — не бронь
          if (['dup', 'none'].includes(marks[`${it.src}:${it.ref}`]?.kind)) break;
          const from = it.from || dayOf(it.ts);
          const cx = cancels.get(it.src === 'group' ? `group:${it.ref}:${keyOf(it.plate)}` : `portal:${it.ref}`) || null;
          const b = { from, to: it.to && it.to >= from ? it.to : from, at: it.ts, src: it.src, ref: it.ref, client: it.client || null, contact: it.contact || null, docId: it.docId || null, fixed: it.fixed || false,
            by: it.by || null, opId: it.opId || null, note: it.note || null, fixAt: it.fixAt || null, cancelled: cx, same: it.same || false,
            // Отчёт о брони без дат машину не занимает: какие дни — неизвестно (решение 27.12), даты спросит Аналитик
            ...(it.src === 'group' && !it.from ? { noDates: true } : {}),
            // Дни на машинах одной аренды с пересадками; part — клиент возвращается на эту же машину (какая часть)
            ...(it.multi ? { multi: true } : {}), ...(it.part ? { part: it.part } : {}) };
          // Та же бронь второй раз (те же даты, клиент тот же или не указан) — одна бронь.
          // Отменённая и новая на те же даты (клиент вернулся) — разные брони
          // «Одна бронь двумя записями» (Аналитик узнал клиента по нику, решение 25.12) — тоже одна: деньги и фото обеих на месте
          const mark = marks[`${b.src}:${b.ref}`];
          const same = (x) => mark?.kind === 'twin' && mark.of === `${x.src}:${x.ref}`;
          const twin = st.allBookings.find((x) => x.from === b.from && x.to === b.to && Boolean(x.cancelled) === Boolean(cx) && (!personOf(x) || !personOf(b) || sameClient(x, b) || same(x)));
          if (twin) {
            // Имя полнее — из второй записи («@nick» → «Имя @nick»)
            if (same(twin) && !twin.client && b.client) twin.client = b.client;
            (twin.dups ||= []).push({ src: b.src, ref: b.ref, ...(b.opId ? { opId: b.opId } : {}) });
            if (b.same) twin.same = true;
            if (!twin.client && !twin.contact) { twin.client = b.client; twin.contact = b.contact; }
            break;
          }
          // Отменённая — только в истории (карточка брони «отменена»), машину не занимает
          if (!cx) (b.noDates ? st.undated : st.bookings).push(b);
          st.allBookings.push(b);
        }
        break;
      default: break;
    }
    // Клиент приехал раньше брони и взял технику на те же дни: его бронь внутри аренды — выполнена
    if (st.rent && st.rent.until && st.bookings.length) {
      const startDay = dayOf(st.rent.start);
      // …или владелец ответил Аналитику «бронь выполнена — клиент взял раньше» (бронь начинается внутри аренды)
      const mine = st.bookings.filter((b) => b.from >= addDays(startDay, -1) && (
        (sameClient(b, st.rent) && b.to <= addDays(st.rent.until, 1))
        || (marks[`${b.src}:${b.ref}`]?.kind === 'done' && b.from <= addDays(st.rent.until, 1))));
      for (const b of mine) { b.issued = { ts: st.rent.opener.ts, src: st.rent.src, ref: st.rent.ref }; st.rent.bookings.push(b); }
      if (mine.length) st.bookings = st.bookings.filter((b) => !mine.includes(b));
    }
    st.last = { kind: it.kind, at: new Date(it.ts).toISOString(), src: it.src, by: it.by || null, ref: it.ref };
    st.log.push(st.last);
    if (st.log.length > 8) st.log.shift();
  }
  waitSwaps(byPlate, plans);
  // Прошлой арендой внесли ту, которой не хватало: бронь этого клиента (или без контакта), которая начиналась
  // в тот же день (±1), — выдана
  for (const st of byPlate.values()) {
    for (const r of st.rents) {
      if (!r.past || !st.bookings.length) continue;
      const done = st.bookings.filter((b) => Math.abs(dayStart(b.from) - dayStart(dayOf(r.start))) <= DAY_MS
        && !otherClient(b, { client: r.client, from: dayOf(r.start), to: r.until }));
      for (const b of done) { b.issued = { ts: r.start, src: 'portal', ref: r.ref }; r.bookings.push(b); }
      if (done.length) st.bookings = st.bookings.filter((b) => !done.includes(b));
    }
  }
  return byPlate;
}

function addDays(iso, n) {
  return new Date(dayStart(iso) + n * DAY_MS + BANGKOK_MS).toISOString().slice(0, 10);
}

/**
 * «Снимок» парка из портала — тот же вид, что был из WS:
 * { updatedAt, windowFrom, windowTo, cars: [{ id, plate, model, wsModel, type, status, freeFrom, freeWeek, segments, … }] }.
 * units — техника из fleet.js (без архива): plate, type, model, wsName, status (In Repair / Needs Repair / Free).
 */
/** Начало ремонта по технике: Map(ключ номера → мс последнего входа в «в ремонте»; вышла из ремонта — нет) */
export function repairStarts() {
  const out = new Map();
  for (const r of q.repairLog.all()) {
    let d;
    try { d = JSON.parse(r.details); } catch { continue; }
    const m = /^(\S+)\s*→\s*(\S+)$/.exec(String(d?.repair || ''));
    const key = keyOf(r.plate);
    if (!m || !key) continue;
    if (m[2] === 'in_repair') { if (m[1] !== 'in_repair') out.set(key, Date.parse(r.at)); }
    else out.delete(key);
  }
  return out;
}

export function portalSnapshot(units, now = Date.now(), win = null, { ws: wsOverride } = {}) {
  // wsOverride — свой снимок WS (счётчик «Есть только в Автопрокате» при выключенной сверке); в кэш не идёт
  const own = wsOverride !== undefined;
  const ws = own ? wsOverride : getWsSnapshot();
  if (!win && !own && cache && now - cache.at < CACHE_MS && cache.units === units && cache.ws === ws) return cache.snapshot;
  // win — свои даты для календаря ({ from, to } в мс): прошлое и дальше месяца вперёд; в общий кэш не идёт
  const windowFrom = win ? win.from : now - WINDOW_BACK_DAYS * DAY_MS;
  const windowTo = win ? win.to : now + WINDOW_DAYS * DAY_MS;
  // Статусы — по свежей хронологии (как раньше); её же берут карточки брони, аренды и сервиса
  const hist = histories();
  histCache = { at: now, value: hist };
  const wsByPlate = new Map((ws?.cars || []).map((c) => [keyOf(c.plate), c]));
  const checks = new Map(q.checks.all().map((c) => [c.plate_key, c]));
  const bookingOk = new Map(q.bookingChecks.all().map((c) => [c.sig, c]));
  const wsWinTo = ws?.windowTo ? Date.parse(ws.windowTo) : null;
  const wsChanged = ws ? wsChangedAt() : new Map();
  const repairFrom = repairStarts();
  // Самая ранняя и самая поздняя запись по всему парку (аренды, брони, отрезки WS) — для календаря:
  // «Вся история» и докуда листать вперёд
  let first = Infinity;
  let last = -Infinity;
  const seen = (from, to) => { if (Number.isFinite(from)) first = Math.min(first, from); if (Number.isFinite(to)) last = Math.max(last, to); };
  const cars = units.filter((u) => u.plate || u.model).map((u) => {
    const h = hist.get(keyOf(u.plate)) || { rent: null, rents: [], bookings: [], last: null, log: [] };
    const segments = [];
    for (const r of h.rents) if (r.to > windowFrom) segments.push({ kind: 'rent', from: Math.max(r.from, windowFrom), to: r.to, client: r.client || null });
    let overdue = false;
    let until = null;
    let planEnd = null;
    // Отрезки текущей аренды (cur) — до конца по плану; срок прошёл, а возврата нет — дальше «после срока» (late)
    const rentSegs = (end) => {
      const from = Math.max(h.rent.start, windowFrom);
      const client = h.rent.client || h.rent.contact || null;
      if (end !== null && now >= end) {
        // Занята по факту, пока не отметят возврат: план до срока, дальше — «после срока»
        return [...(end > from ? [{ kind: 'rent', from, to: end, client, cur: true }] : []),
          { kind: 'rent', from: Math.max(end, from), to: windowTo, client, late: true, cur: true }];
      }
      return [{ kind: 'rent', from, to: end !== null ? Math.min(end, windowTo) : windowTo, client, cur: true }];
    };
    if (h.rent) {
      until = h.rent.until;
      // Конец по плану — последний день в расчётный час (или время из договора), rentRules.js
      const end = rentEndMs(until, h.rent.docId);
      planEnd = end;
      overdue = isOverdue(end, now);
      segments.push(...rentSegs(end));
    }
    const bookings = h.bookings.filter((b) => dayStart(b.to) + DAY_MS > now && dayStart(b.from) < windowTo).sort((a, b) => a.from.localeCompare(b.from));
    for (const b of bookings) segments.push({ kind: 'reserve', from: Math.max(dayStart(b.from), windowFrom), to: Math.min(dayStart(b.to) + DAY_MS, windowTo), client: b.client || b.contact || null, opId: b.opId || null });
    // Ремонт из карточки — до конца дня «Ремонт до»; дата прошла, а техника ещё в ремонте — до конца сегодня
    // (сегодня не свободна, механику — «срок ремонта прошёл»); без даты — до конца окна, как раньше
    const repairUntil = u.status === 'In Repair' && isIso(u.repairUntil) ? u.repairUntil : null;
    const repairEnd = repairUntil ? Math.max(dayStart(repairUntil), dayStart(dayOf(now))) + DAY_MS : null;
    // Начало — когда поставили «в ремонте» (журнал «Парка»), не «сейчас»: календарь и «Аналитик» видят настоящие даты
    const repairStart = u.status === 'In Repair' ? Math.min(repairFrom.get(keyOf(u.plate)) ?? Infinity, now - 60000) : null;
    if (u.status === 'In Repair') segments.push({ kind: 'service', from: Math.max(repairStart, windowFrom), to: repairEnd === null ? windowTo : Math.min(repairEnd, windowTo), card: true });
    segments.sort((a, b) => a.from - b.from);
    const portalStatus = statusOf(segments, now);

    // Сверка с WS и ручная проверка (см. начало файла)
    const key = keyOf(u.plate);
    const w = key ? wsByPlate.get(key) : null;
    const wsStatus = w ? w.status : null;
    // Отрезки из WS помечены: в календаре они пунктиром — «только в Автопрокате»
    const wsSegs = w ? (w.segments || []).map((x) => ({ kind: x.kind, from: Date.parse(x.from), to: Date.parse(x.to), ws: true })) : [];
    // Бронь в портале — по дням, без часов (с 00:00 первого дня до конца последнего), в Автопрокате — с часом:
    // в первый день до её часа в WS (и в последний — после) «бронь» против «свободна» — одно и то же, не расхождение
    const bookingDay = portalStatus === 'reserve' && wsStatus === 'free' && sameDayBooking(segments, wsSegs, now);
    // Час выдачи текущей брони портала (она по дням, без часа): из Автопроката, если там бронь (или аренда)
    // начинается в тот же день, иначе — расчётный час. По нему «Бронь не выдана», а не с 00:00
    const curBooking = segments.find((x) => x.kind === 'reserve' && x.from <= now && now < x.to);
    const pickupAt = curBooking ? pickupOf(curBooking.from, wsSegs) : null;
    // Будущие брони: портал против Автопроката. Пересекаются, а дни разные — «Даты брони разные» (bookingChecks);
    // «Верно: портал» — подпись в booking_checks (бронь портала и даты в WS; поменялось — проверка снова нужна).
    // Совпавшие и проверенные брони WS дальше не рисуем; брони портала за окном WS (180 дней) не сравниваем
    const wsBook = wsSegs.filter((x) => x.kind === 'reserve' && x.from > now)
      .map((x) => ({ seg: x, from: dayOf(x.from), to: dayOf(x.to - 1), open: wsWinTo !== null && x.to >= wsWinTo - 60000 }));
    const wsHidden = new Set();
    const bookingChecks = [];
    // Бронь Автопроката, которая совпала с одной бронью портала, с другой бронью портала не сравниваем
    // (две брони подряд: день сдачи одной — день выдачи другой — не «даты разные»)
    const sameAs = (b, x) => x.from === b.from && (x.open ? b.to >= x.to : x.to === b.to);
    const matched = new Set(wsBook.filter((x) => bookings.some((b) => sameAs(b, x))).map((x) => x.seg));
    // Одну бронь Автопроката сравниваем с одной бронью портала — с той, у которой больше общих дней: соседняя, что
    // задевает её на день-два, — другой заказ (спор двух броней виден отдельно, как пересечение)
    const common = (b, x) => Math.min(dayStart(b.to), dayStart(x.to)) - Math.max(dayStart(b.from), dayStart(x.from));
    const closest = (list, score) => list.reduce((m, y) => (m === null || score(y) > score(m) ? y : m), null);
    const pairOf = new Map(wsBook.map((x) => [x.seg, closest(bookings.filter((b) => x.from <= b.to && b.from <= x.to), (b) => common(b, x))]));
    for (const b of bookings) {
      if (wsWinTo === null || dayStart(b.from) >= wsWinTo) continue;
      const same = wsBook.find((x) => sameAs(b, x));
      if (same) { wsHidden.add(same.seg); continue; }
      const x = closest(wsBook.filter((y) => !matched.has(y.seg) && pairOf.get(y.seg) === b), (y) => common(b, y));
      if (!x) continue;
      const sig = `${key}|${b.src}:${b.ref}|${b.from}|${b.to}|${x.from}|${x.open ? 'open' : x.to}`;
      const ok = bookingOk.get(sig);
      if (ok) wsHidden.add(x.seg);
      // portalAt — когда бронь портала внесли или поправили, wsAt — когда в Автопрокате последний раз меняли машину (Аналитик)
      const portalAt = Math.max(b.at || 0, b.fixAt || 0);
      bookingChecks.push({ sig, src: b.src, ref: b.ref, portalFrom: b.from, portalTo: b.to, wsFrom: x.from, wsTo: x.open ? null : x.to, wsSeen: x.to,
        since: new Date(Math.max(portalAt, wsChanged.get(key) || 0) || now).toISOString(),
        portalAt: portalAt ? new Date(portalAt).toISOString() : null, wsAt: wsChanged.get(key) ? new Date(wsChanged.get(key)).toISOString() : null,
        opId: b.opId || null, ...(b.multi ? { multi: true } : {}), ...(b.part ? { part: b.part } : {}),
        dups: (b.dups || []).map((d) => ({ src: d.src, ref: d.ref, ...(d.opId ? { opId: d.opId } : {}) })),
        checked: ok ? { by: ok.by_name || ok.by_email, at: ok.at } : null });
    }
    // Будущее в Автопрокате (кроме совпавшего с бронью портала и проверенного «Верно: портал») — в календаре пунктиром
    // и в занятости, даже когда сейчас портал и WS совпадают или проверено «Верно: портал» (проверка — только про сейчас)
    // Бронь только в Автопрокате, которую владелец или админ отметил «Брони нет» (Аналитик) — не рисуем и не занимаем
    const wsNone = new Set(wsBook.filter((x) => bookingOk.get(wsOnlySig(key, x.from, x.open ? 'open' : x.to))).map((x) => x.seg));
    for (const s of wsNone) wsHidden.add(s);
    // Будущие брони только в Автопрокате (в портале на эти дни брони нет) — Аналитик спрашивает, вносить ли
    const wsOnly = wsBook.filter((x) => !wsHidden.has(x.seg) && !bookings.some((b) => x.from <= b.to && b.from <= x.to))
      .map((x) => ({ from: x.from, to: x.open ? null : x.to, seen: x.to, sig: wsOnlySig(key, x.from, x.open ? 'open' : x.to) }));
    const wsAhead = wsSegs.filter((x) => x.from > now && !wsHidden.has(x));
    for (const r of h.rents) seen(r.from, r.to);
    if (h.rent) seen(h.rent.start, planEnd ?? now);
    for (const b of h.bookings) if (dayStart(b.to) + DAY_MS > now) seen(dayStart(b.from), dayStart(b.to) + DAY_MS);
    for (const x of wsSegs) seen(x.from, x.to);
    const portalHas = Boolean(h.last) || u.status === 'In Repair';
    // Дата возврата: и в портале, и в WS аренда, а конец разный (продлили только в одном месте).
    // Конец в WS — конец цепочки отрезков «аренда», в которую попадает сейчас; дальше окна WS — день конца окна
    const wsEnd = h.rent && h.rent.until && portalStatus === 'rent' && wsStatus === 'rent' ? wsRentEnd(wsSegs, now) : null;
    const wsOpen = wsEnd !== null && ws?.windowTo && wsEnd >= Date.parse(ws.windowTo) - 60000;
    const wsUntil = wsEnd === null ? null : dayOf(wsEnd - 1);
    const portalUntil = h.rent ? h.rent.until : null;
    const dateCase = wsUntil === null ? null
      : wsUntil > portalUntil ? 'ws_longer' : wsUntil < portalUntil && !wsOpen ? 'portal_longer' : null;
    // «Нужен ремонт» на занятость не влияет (в отличие от «В ремонте») — подпись проверки от него не зависит:
    // снятый флажок (техника заехала в сервис) проверку не сбрасывает. Старые подписи с «Needs Repair» — то же, что «Free».
    // Расходится дата возврата — в подписи WS и день конца аренды в WS: проверка — на эти даты
    const portalSig = `${h.last ? `${h.last.src}:${h.last.ref}` : 'none'}|${u.status === 'In Repair' ? 'In Repair' : 'Free'}`;
    const wsSig = dateCase ? `rent@${wsUntil}` : wsStatus || 'none';
    const chk = checks.get(key);
    // «Верно: портал» — в силе, только пока в портале то же, что было при проверке: событие задним числом
    // (возврат, закрытая аренда) подпись портала не меняет, а статус меняет — старая проверка его не подменяет
    // «Верно: Автопрокат» — «свободна»: ответ человека в силе и тогда, когда данных Автопроката нет совсем (решение 27.12)
    const checked = chk && String(chk.portal_sig).replace(/\|Needs Repair$/, '|Free') === portalSig
      && (chk.ws_sig === wsSig || (!wsStatus && chk.choice === 'ws' && chk.status === 'free'))
      && (chk.choice !== 'portal' || chk.status === portalStatus) ? chk : null;
    const both = () => [...segments, ...wsSegs].sort((a, b) => a.from - b.from);
    let status = portalStatus;
    let effective = segments;
    let needsCheck = false;
    let source = h.last ? { kind: h.last.src, by: h.last.by, at: h.last.at } : { kind: 'none' };
    // «Верно: WS»: что было в портале на момент проверки — неверно (аренда без возврата, бронь, ремонт из карточки
    // обрезаем на проверке), занятость из WS — подтверждена: в календаре сплошной полосой, без «нужна проверка»
    const wsRightAt = checked && checked.status !== portalStatus ? Date.parse(checked.at) : null;
    if (checked) {
      status = checked.status;
      // «Верно: портал» — занятость по порталу; «Верно: WS» — по WS и тому, что в портале впереди
      if (wsRightAt === null) effective = segments;
      else {
        const cut = segments.flatMap((x) => (x.card ? [] : x.from <= wsRightAt && wsRightAt < x.to ? (x.from < wsRightAt ? [{ ...x, to: wsRightAt }] : []) : [x]));
        effective = [...cut, ...wsSegs.map((x) => ({ ...x, ok: true }))].sort((a, b) => a.from - b.from);
      }
      source = { kind: 'check', by: checked.by_name || checked.by_email, at: checked.at, choice: checked.choice };
    } else if (portalHas) {
      if (wsStatus && wsStatus !== portalStatus && !bookingDay) { needsCheck = true; effective = both(); }
    } else if (wsStatus && wsStatus !== 'free') {
      // В портале по технике ничего нет, а в WS она занята — берём из WS и просим проверить
      status = wsStatus;
      needsCheck = true;
      effective = both();
      source = { kind: 'ws' };
    } else {
      // Нет данных в портале, в WS свободна — свободна (будущие брони WS тоже учитываем)
      effective = both();
      if (wsStatus) source = { kind: 'ws' };
    }
    if (dateCase && checked?.choice === 'ws') {
      // «Верно: Автопрокат» — аренда до даты из WS: срок, возврат по плану и просрочка — по ней
      for (let i = segments.length - 1; i >= 0; i--) if (segments[i].cur) segments.splice(i, 1);
      segments.push(...rentSegs(wsEnd));
      segments.sort((a, b) => a.from - b.from);
      until = wsUntil;
      planEnd = wsEnd;
      overdue = isOverdue(wsEnd, now);
    } else if (dateCase && !checked) {
      needsCheck = true;
      if (dateCase === 'ws_longer') {
        // В WS продлили: до конца аренды в WS это не просрочка — занята по WS (пунктиром), «внесите продление»
        for (let i = segments.length - 1; i >= 0; i--) if (segments[i].late) segments.splice(i, 1);
        overdue = false;
      }
      effective = both();
    }
    // Только портал (проверено «Верно: портал» или сейчас совпадает) — плюс будущее из WS (см. выше)
    // Отмеченное «Брони нет» (Аналитик) не рисуем и при расхождении статусов
    const wsInPlan = effective === segments ? wsAhead : wsSegs.filter((x) => !wsNone.has(x));
    if (effective === segments && wsAhead.length) effective = [...segments, ...wsAhead].sort((a, b) => a.from - b.from);
    // С какого момента расхождение: последнее изменение в портале (отчёт, событие), в WS или момент, когда статус
    // в портале стал нынешним сам по времени (бронь по дням началась в 00:00) — что позже
    const checkSince = needsCheck
      ? Math.max(h.last ? Date.parse(h.last.at) || 0 : 0, wsChanged.get(key) || 0, statusSince(segments, now) || 0) || null : null;
    const freeFrom = freeFromAt(effective, now, windowTo);
    // У кого техника: текущая аренда, иначе бронь сейчас или ближайшая
    // «Верно: WS» — аренда и бронь портала, шедшие в момент проверки, не считаются
    const stale = (from, to) => wsRightAt !== null && from <= wsRightAt && wsRightAt < to;
    const rentNow = h.rent && !stale(h.rent.start, Infinity) ? h.rent : null;
    const live = bookings.filter((b) => !stale(dayStart(b.from), dayStart(b.to) + DAY_MS));
    const bookingNow = live.find((b) => dayStart(b.from) <= now) || null;
    const holderOf = (x, kind, from) => (x ? { kind, from, to: x.until ?? x.to ?? null, src: x.src, ref: x.ref, client: x.client, contact: x.contact || null, docId: x.docId } : null);
    const holder = rentNow ? holderOf(rentNow, 'rent', dayOf(rentNow.start))
      : holderOf(bookingNow || live.find((b) => dayStart(b.from) > now), 'reserve', (bookingNow || live.find((b) => dayStart(b.from) > now))?.from);
    // Занятость дальше окна календаря (аренда до даты позже окна, брони через месяц и больше) —
    // для проверки «свободна ли на даты» (бот, заявки): календарь её не рисует, а занятость есть
    const ahead = [];
    if (rentNow && planEnd !== null && planEnd > windowTo && !overdue) ahead.push({ kind: 'rent', from: windowTo, to: planEnd });
    if (repairEnd !== null && repairEnd > windowTo && wsRightAt === null) ahead.push({ kind: 'service', from: windowTo, to: repairEnd });
    for (const b of h.bookings) {
      const from = dayStart(b.from);
      const to = dayStart(b.to) + DAY_MS;
      if (to > windowTo && to > now && !stale(from, to)) ahead.push({ kind: 'reserve', from: Math.max(from, windowTo), to });
    }
    // Аренда без даты возврата, а в Автопрокате у неё срок (решение владельца 18.12): Аналитик предлагает внести
    // дату из Автопроката. open — аренда в Автопрокате идёт дальше окна: настоящего срока не видно
    const ndEnd = rentNow && !rentNow.until && portalStatus === 'rent' && wsStatus === 'rent' && wsRightAt === null ? wsRentEnd(wsSegs, now) : null;
    const noDate = ndEnd === null ? null : {
      wsUntil: dayOf(ndEnd - 1), wsEnd: new Date(ndEnd).toISOString(), open: Boolean(ws?.windowTo) && ndEnd >= Date.parse(ws.windowTo) - 60000,
      from: dayOf(rentNow.start), src: rentNow.src, ref: rentNow.ref
    };
    // Аренда сейчас только в Автопрокате: в портале её нет совсем (ни открытой, ни «Верно: портал»). Переносится
    // по скриншоту, как брони (wsImport.js, решение владельца 18.12). fromOpen — начало раньше окна WS: дня не видно
    const wrStart = !h.rent && wsStatus === 'rent' && !(checked && checked.choice === 'portal') ? wsRentStart(wsSegs, now) : null;
    const wrEnd = wrStart === null ? null : wsRentEnd(wsSegs, now);
    const wrFromOpen = wrStart !== null && Boolean(ws?.windowFrom) && wrStart <= Date.parse(ws.windowFrom) + 60000;
    const wrToOpen = wrEnd !== null && Boolean(ws?.windowTo) && wrEnd >= Date.parse(ws.windowTo) - 60000;
    // «Ошибка в Автопрокате» (wsMissing.js): такой аренды не было — срок в Автопрокате могут менять, отметка держится за начало
    const wrMistake = wrStart !== null && bookingOk.has(`${key}|wsrent|${dayOf(wrStart)}`);
    const wsRent = wrStart === null || wrEnd === null || wrMistake ? null : {
      from: dayOf(wrStart), fromOpen: wrFromOpen, to: wrToOpen ? null : dayOf(wrEnd - 1), seen: dayOf(wrEnd - 1),
      sig: `wsrent:${key}:${wrFromOpen ? 'open' : dayOf(wrStart)}`
    };
    // Отрезки WS — в плане, только пока они участвуют в занятости (проверка «верно: портал» убирает те, что сейчас)
    const { plan, conflicts } = planOf(h, bookings, u, wsInPlan, now, wsRightAt);
    // Бронь портала, у которой в Автопрокате другие даты — в карточке: какие даты там и проверено ли
    for (const c of bookingChecks) {
      const p = plan.find((x) => x.kind === 'reserve' && x.src === c.src && String(x.ref) === String(c.ref) && x.from === c.portalFrom);
      if (p) p.wsDates = { from: c.wsFrom, to: c.wsTo, seen: c.wsSeen, sig: c.sig, checked: c.checked };
    }
    return {
      id: u.id, vehicleId: u.id, plate: u.plate, model: u.model || '', wsModel: u.wsName || '', type: u.type || null,
      status, portalStatus, wsStatus, needsCheck, checkSince: checkSince ? new Date(checkSince).toISOString() : null,
      // Проверили (или портал прав), а в WS всё ещё другое — пока WS не исправят
      wsMismatch: Boolean(wsStatus) && !needsCheck && !bookingDay && (status !== wsStatus || Boolean(dateCase && checked?.choice === 'portal')),
      // Дата возврата в портале и в WS разная: ws_longer — в WS продлили, portal_longer — в WS аренда короче
      // wsEnd — конец аренды в WS (для карточки аренды: «Верно: Автопрокат» — срок до него)
      dateCheck: dateCase ? { kind: dateCase, portalUntil, wsUntil, wsEnd: new Date(wsEnd).toISOString() } : null,
      // Аренда без даты возврата: срок в Автопрокате (null — дата есть или в Автопрокате не аренда)
      noDate,
      // Аренда сейчас только в Автопрокате (в портале её нет) — перенос по скриншоту
      wsRent,
      source, portalSig, wsSig,
      freeFrom: freeFrom === null ? null : freeFrom === Infinity ? 'later' : new Date(freeFrom).toISOString(),
      freeWeek: isFreeBetween(effective, now, now + 7 * DAY_MS),
      // Заехала в сервис (и это не под вопросом) — «нужен ремонт» выполнен: предупреждение не показываем, флажок снимается (repairDone)
      needsRepair: u.status === 'Needs Repair' && !(status === 'service' && !needsCheck), repairDone: u.status === 'Needs Repair' && status === 'service' && !needsCheck, overdue: Boolean(rentNow) && overdue && status === 'rent', until: rentNow ? until : null,
      // Возврат по плану (последний день в расчётный час или время из договора)
      returnAt: rentNow && planEnd !== null ? new Date(planEnd).toISOString() : null,
      pickupAt: pickupAt === null ? null : new Date(pickupAt).toISOString(),
      nextBooking: live.find((b) => dayStart(b.from) > now) || null,
      last: h.last, history: [...h.log].reverse(), deposit: null, tariffs: [], holder,
      segments: effective.map((x) => ({ kind: x.kind, from: new Date(x.from).toISOString(), to: new Date(x.to).toISOString(), ...(x.client ? { client: x.client } : {}), ...(x.ws ? { ws: true } : {}), ...(x.ok ? { ok: true } : {}), ...(x.late ? { late: true } : {}), ...(x.opId ? { opId: x.opId } : {}) })),
      ahead: ahead.map((x) => ({ kind: x.kind, from: new Date(x.from).toISOString(), to: new Date(x.to).toISOString() })),
      plan, conflicts, bookingChecks, wsOnly,
      // Все будущие брони этой машины в Автопрокате (и совпавшие с портальными) — Аналитику для обмена броней
      wsBook: wsBook.map((x) => ({ from: x.from, to: x.open ? null : x.to })),
      // Ремонт: до какого дня; дата прошла, а техника ещё в ремонте; в ремонте без даты (указать)
      repair: u.status === 'In Repair' && wsRightAt === null
        ? { until: repairUntil, from: repairFrom.has(keyOf(u.plate)) ? new Date(repairStart).toISOString() : null,
          late: Boolean(repairUntil) && repairUntil < dayOf(now), noDate: !repairUntil } : null
    };
  });
  const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);
  const snapshot = { updatedAt: new Date(now).toISOString(), windowFrom: new Date(windowFrom).toISOString(), windowTo: new Date(windowTo).toISOString(), cars, source: 'portal',
    calFirst: iso(first), calLast: iso(last) };
  if (!win && !own) cache = { at: now, units, ws, snapshot };
  return snapshot;
}

/**
 * Когда технику на эти дни пообещали клиенту: у аренды по брони — время самой ранней её брони,
 * у аренды без брони — выдача. (В `at` у аренды — выдача, у брони — и правка; для «вариант заняли» нужно это.)
 */
function madeAtOf(rent) {
  const booked = (rent.bookings || []).map((b) => b.at || 0).filter(Boolean);
  return booked.length ? Math.min(...booked) : (rent.opener?.ts || rent.start || null);
}

/**
 * Всё, что у техники сейчас и впереди: текущая аренда, брони, ремонт — с клиентом и откуда
 * (портал, отчёт группы, только WS). Бронь не может пересекаться с арендой или другой бронью —
 * такие пары в conflicts (день смены — возврат утром, выдача днём — не пересечение).
 */
function planOf(h, bookings, u, wsSegs, now, wsRightAt = null) {
  const plan = [];
  const today = dayOf(now);
  const who = (x) => x.client || x.contact || null;
  // Проверили «Верно: WS» — аренда, брони и ремонт портала, что шли в момент проверки, в плане не показываем
  const wrong = (from, to) => wsRightAt !== null && from <= wsRightAt && wsRightAt < to;
  if (wsRightAt !== null) {
    bookings = bookings.filter((b) => !wrong(dayStart(b.from), dayStart(b.to) + DAY_MS));
  }
  if (h.rent && !wrong(h.rent.start, Infinity)) plan.push({ kind: 'rent', from: dayOf(h.rent.start), to: h.rent.until || null, src: h.rent.src, ref: h.rent.ref, client: who(h.rent), docId: h.rent.docId || null, fixed: h.rent.fixed || false, active: true, startTs: h.rent.start, at: h.rent.opener?.ts || h.rent.start, madeAt: madeAtOf(h.rent), ...(h.rent.swapFrom ? { swapFrom: h.rent.swapFrom } : {}) });
  for (const b of bookings) plan.push({ kind: 'reserve', from: b.from, to: b.to, src: b.src, ref: b.ref, client: who(b), docId: b.docId || null, fixed: b.fixed || false, active: b.from <= today, at: Math.max(b.at || 0, b.fixAt || 0) || null, madeAt: b.at || null, opId: b.opId || null, ...(b.multi ? { multi: true } : {}), ...(b.part ? { part: b.part } : {}), ...(b.dups?.length ? { dups: b.dups } : {}) });
  if (u.status === 'In Repair' && wsRightAt === null) {
    const until = isIso(u.repairUntil) ? (u.repairUntil < today ? today : u.repairUntil) : null;
    plan.push({ kind: 'service', from: today, to: until, src: 'card', ref: null, client: null, active: true, ...(until && until !== u.repairUntil ? { late: u.repairUntil } : {}) });
  }
  const days = (p) => [p.from, p.to || '9999-12-31'];
  const cross = (a, b) => { const [af, at] = days(a); const [bf, bt] = days(b); return af < bt && bf < at; };
  // Только в WS (в портале на эти дни ничего) — тоже показываем: клиента нет, бронь нужно внести в портал
  for (const s of wsSegs) {
    if (s.to <= now || !['rent', 'reserve', 'service'].includes(s.kind)) continue;
    const item = { kind: s.kind, from: dayOf(Math.max(s.from, now - DAY_MS * 400)), to: dayOf(s.to - 1), src: 'ws', ref: null, client: null, active: s.from <= now };
    if (!plan.some((p) => p.src !== 'ws' && (cross(p, item) || (p.from === item.from)))) plan.push(item);
  }
  plan.sort((a, b) => a.from.localeCompare(b.from) || (a.kind === 'rent' ? -1 : 1));
  const conflicts = [];
  for (let i = 0; i < plan.length; i++) {
    for (let j = i + 1; j < plan.length; j++) {
      const a = plan[i], b = plan[j];
      if (a.src === 'ws' || b.src === 'ws') continue;
      // Ремонт с датой «до» — пересекается с арендой или бронью в те же дни (день окончания ремонта — тоже занят);
      // ремонт без даты не сравниваем (его конец неизвестен — «Укажите, до какого числа ремонт»)
      const svc = a.kind === 'service' ? a : b.kind === 'service' ? b : null;
      if (svc) {
        const other = svc === a ? b : a;
        if (other.kind === 'service' || !svc.to || !other.to) continue;
        if (other.from <= svc.to && svc.from <= other.to && !(other.kind === 'rent' && other.to === svc.from)) {
          conflicts.push([i, j]); a.conflict = true; b.conflict = true;
        }
        continue;
      }
      if (a.to && b.to && cross(a, b)) { conflicts.push([i, j]); a.conflict = true; b.conflict = true; }
    }
  }
  return { plan, conflicts };
}

/** Событие — исправление из карточки (возврат задним числом): отмечаем, когда его сделали */
export const markEventCorrection = (id) => { q.markFix.run(new Date().toISOString(), Number(id)); invalidateStatuses(); };

/** Исправить бронь или аренду из отчёта группы: даты и клиент (поверх отчёта, отчёт не меняется). ref — group:<id> или group:<id>:<номер> */
export function setStatusFix(ref, input, staff) {
  const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) || null;
  const from = isIso(input.from) ? input.from : null;
  const to = isIso(input.to) ? input.to : null;
  if (from && to && to < from) throw new StatusError('date_order');
  q.fixSet.run(String(ref), from, to, clean(input.clientName, 100), clean(input.clientPhone, 40), staff.name || staff.email, new Date().toISOString());
  invalidateStatuses();
}

/** Статус сейчас по занятости: аренда главнее ремонта, ремонт главнее брони */
function statusOf(segments, now) {
  const nowSegs = segments.filter((x) => x.from <= now && now < x.to);
  return ['rent', 'service', 'reserve'].find((k) => nowSegs.some((x) => x.kind === k)) || 'free';
}

/**
 * С какого момента статус в портале такой, как сейчас (по отрезкам: бронь по дням началась в 00:00, аренда
 * кончилась и техника освободилась). Ремонт из карточки — отрезок «с минуту назад», по нему момент неизвестен: null
 */
function statusSince(segments, now) {
  if (segments.some((x) => x.card && x.from <= now && now < x.to)) return null;
  const cur = statusOf(segments, now);
  const marks = [...new Set(segments.flatMap((x) => [x.from, x.to]))].filter((t) => t <= now).sort((a, b) => b - a);
  for (const t of marks) if (statusOf(segments, t - 1) !== cur) return t;
  return null;
}

/** Час выдачи брони, которая в портале с 00:00 дня dayFrom: начало брони или аренды в WS в тот же день, иначе расчётный час */
function pickupOf(dayFrom, wsSegs) {
  const w = wsSegs.filter((x) => ['reserve', 'rent'].includes(x.kind) && x.from >= dayFrom && x.from < dayFrom + DAY_MS)
    .sort((a, b) => a.from - b.from)[0];
  return w ? w.from : Date.parse(`${dayOf(dayFrom)}T${checkoutTime()}:00+07:00`);
}

/**
 * Сейчас в портале бронь по дням, а в Автопрокате та же бронь начнётся сегодня позже (или сразу аренда)
 * либо кончилась сегодня раньше. Другие статусы в портале сейчас (аренда, ремонт) — не этот случай
 */
function sameDayBooking(segments, wsSegs, now) {
  const today = dayStart(dayOf(now));
  const tomorrow = today + DAY_MS;
  const covering = segments.filter((x) => x.from <= now && now < x.to);
  if (covering.some((x) => x.kind !== 'reserve')) return false;
  return covering.some((r) => wsSegs.some((x) =>
    (r.from === today && ['reserve', 'rent'].includes(x.kind) && x.from > now && x.from < tomorrow)
    || (r.to === tomorrow && x.kind === 'reserve' && x.to <= now && x.to >= today)));
}

/**
 * Ручная проверка (владелец, админ): choice 'portal' | 'ws' — какой источник прав.
 * car — из portalSnapshot (её подписи источников запоминаем: изменится источник — проверка снимется).
 */
/** Даты брони в портале и в Автопрокате разные — «Верно: портал» (по подписи из снимка: бронь и даты в WS) */
export function addBookingCheck(car, sig, staff) {
  const c = (car.bookingChecks || []).find((x) => x.sig === sig);
  if (!c) throw new StatusError('nothing_to_check');
  q.addBookingCheck.run(c.sig, keyOf(car.plate), 'portal', staff.email, staff.name || staff.email, new Date().toISOString());
  invalidateStatuses();
  console.log(`Vehicle ${car.plate}: booking dates checked by ${staff.email} — portal is right (${c.portalFrom}–${c.portalTo}, WS ${c.wsFrom}–${c.wsTo || '…'})`);
  return c;
}

/** Убрать «Верно: портал» по датам брони (Аналитик отменил своё действие) */
export function removeBookingCheck(sig) {
  q.removeBookingCheck.run(String(sig));
  invalidateStatuses();
}

/** Исправление брони или аренды из отчёта группы (что было — для «Отменить» Аналитика) */
export const getStatusFix = (ref) => q.fix.get(String(ref)) || null;
/** Убрать исправление: снова даты и клиент из самого отчёта */
export function clearStatusFix(ref) {
  q.fixDel.run(String(ref));
  invalidateStatuses();
}

/**
 * Брони, о которых владелец или админ ответил Аналитику: { 'src:ref': { kind: 'done' | 'dup', at, by } }.
 * done — бронь выполнена (тот же клиент взял технику раньше, бронь внутри аренды), dup — дубль другой брони,
 * none — брони нет (клиент отменил), twin — та же бронь второй записью (of — первая): в карточке они вместе
 */
export function bookingMarks() {
  try { return JSON.parse(db.getSetting('analyst.booking_marks') || '{}') || {}; } catch { return {}; }
}
export function setBookingMark(ref, kind, staff, of = null) {
  const all = bookingMarks();
  if (kind) all[String(ref)] = { kind, at: new Date().toISOString(), by: staff?.name || staff?.email || null, ...(of ? { of: String(of) } : {}) };
  else delete all[String(ref)];
  db.setSetting('analyst.booking_marks', JSON.stringify(all));
  invalidateStatuses();
}

/**
 * Брони, отменённые с причиной (bookingCancel.js): ключ group:<id сообщения>:<номер> или portal:<id события>
 * (и вторые отчёты той же брони — дубли) → { id, at, by, code, comment }
 */
export function cancelledBookings() {
  const map = new Map();
  let rows = [];
  try { rows = q.cancels.all(); } catch { return map; }
  for (const r of rows) {
    const x = { id: r.id, ts: Date.parse(r.at), by: r.by_name || r.by_email || null, code: r.reason, comment: r.comment || null };
    map.set(r.ref_key, x);
    for (const k of parseList(r.refs)) if (!map.has(k)) map.set(k, x);
  }
  return map;
}
const parseList = (text) => { try { const a = JSON.parse(text || '[]'); return Array.isArray(a) ? a.map(String) : []; } catch { return []; } };

/** Подпись брони «только в Автопрокате» (для «Брони нет»): номер и даты в WS */
export const wsOnlySig = (plate, from, to) => `${keyOf(plate)}|wsonly|${from}|${to || 'open'}`;

/** «Брони нет»: бронь есть только в Автопрокате, в портал её не вносим — календарь и занятость её не учитывают */
export function ignoreWsBooking(plate, from, to, staff) {
  const sig = wsOnlySig(plate, from, to);
  q.addBookingCheck.run(sig, keyOf(plate), 'portal', staff.email, staff.name || staff.email, new Date().toISOString());
  invalidateStatuses();
  console.log(`Vehicle ${plate}: Avtoprokat-only booking ${from}–${to || '…'} marked «no booking» by ${staff.email}`);
  return sig;
}

/** Отрезки техники в Автопрокате: [{ kind, from, to }] (мс) */
const wsSegsOf = (key, ws) => ((ws?.cars || []).find((c) => keyOf(c.plate) === key)?.segments || [])
  .map((x) => ({ kind: x.kind, from: Date.parse(x.from), to: Date.parse(x.to) }));

/**
 * «Верно: Автопрокат» — записываем сам статус в портал (решение владельца 27.12: от Автопроката отказываемся, ответ
 * человека не должен пропасть вместе с ним). Без отчёта в группу:
 *  - в портале аренда без возврата, а её нет — закрываем (closeAt, иначе сейчас);
 *  - в Автопрокате ремонт — «в ремонте» в карточке: начало и «Ремонт до» оттуда (конца не видно — без даты);
 *  - ремонта в Автопрокате нет, а в карточке стоит — снимаем.
 * Аренду только из Автопроката так не перенести: клиента и суммы там не видно (wsImport.js, wsMissing.js).
 * Возвращает { portalSig, done }: подпись портала после записи и что сделано — для «Отменить»
 */
function storeWsStatus(car, staff, closeAt = null) {
  const now = Date.now();
  let [last, repair = 'Free'] = String(car.portalSig || '').split('|');
  const done = {};
  // Аренду закрываем в самом портале: проверка её только прячет, и следующее событие портала (бронь) вернуло бы её
  // просроченной. Подпись портала — уже с событием закрытия, чтобы проверка осталась в силе
  if (car.portalStatus === 'rent' && car.wsStatus !== 'rent') {
    const ev = closeHiddenRent(car, staff, closeAt ?? now, 'Верно: Автопрокат — аренда в портале закрыта (исправление)');
    last = `portal:${ev.id}`;
    done.eventId = ev.id;
  }
  const v = getVehicle(car.vehicleId);
  const inRepair = v?.repair === 'in_repair';
  if (v && (car.wsStatus === 'service') !== inRepair) {
    const old = { vehicleId: v.id, oldRepair: v.repair, oldUntil: v.repairUntil || null, by: staff.email };
    if (inRepair) done.logId = setRepair(v.id, 'ok', staff.email);
    else {
      const ws = getWsSnapshot();
      const segs = wsSegsOf(keyOf(car.plate), ws);
      const end = wsRentEnd(segs, now, 'service');
      const open = end === null || (Boolean(ws?.windowTo) && end >= Date.parse(ws.windowTo) - 60000);
      // Ремонт — после последнего события портала и прошлого ремонта: их он не перекрывает
      const from = Math.max(wsRentStart(segs, now, 'service') ?? now, (Date.parse(car.last?.at || '') || 0) + 60000,
        (Date.parse(q.lastRepairAt.get(v.plate)?.at || '') || 0) + 60000, done.eventId ? (closeAt ?? now) + 60000 : 0);
      done.logId = setRepair(v.id, 'in_repair', staff.email, open ? null : dayOf(end - 1), new Date(Math.min(from, now)).toISOString());
    }
    Object.assign(done, old, { repair: inRepair ? 'ok' : 'in_repair' });
    repair = inRepair ? 'Free' : 'In Repair';
  }
  return { portalSig: `${last}|${repair}`, done: Object.keys(done).length ? JSON.stringify(done) : null };
}

/** Проверка расхождения с Автопрокатом: «Верно: портал» или «Верно: Автопрокат» (тогда статус записан в портал) */
export function addCheck(car, choice, staff, note = '', closeAt = null) {
  if (!['portal', 'ws'].includes(choice)) throw new StatusError('bad_choice');
  if (choice === 'ws' && !car.wsStatus) throw new StatusError('no_ws');
  const status = choice === 'ws' ? car.wsStatus : car.portalStatus;
  const { portalSig, done } = choice === 'ws' ? storeWsStatus(car, staff, closeAt) : { portalSig: car.portalSig, done: null };
  q.addCheck.run(keyOf(car.plate), status, choice, portalSig, car.wsSig, String(note || '').trim().slice(0, 300) || null,
    staff.email, staff.name || staff.email, new Date().toISOString(), done);
  if (choice === 'ws' && car.wsStatus === 'rent') dropWsMistake(car.plate);
  invalidateStatuses();
  console.log(`Vehicle ${car.plate}: status checked by ${staff.email} — «${choice}» is right (${status})`);
  return status;
}

/**
 * Прежний ответ «Верно: Автопрокат», который держался только на Автопрокате, — записать в портал (oneOffFixes.js).
 * Кто и когда ответил, не меняется. closeAt — когда на деле кончилась аренда (нет — время ответа).
 * Возвращает новый статус портала или null, если записывать нечего
 */
export function storeOldCheck(car, staff, closeAt = null) {
  const chk = q.lastCheck.get(keyOf(car.plate));
  if (car.source?.kind !== 'check' || chk?.choice !== 'ws' || car.portalStatus === car.wsStatus) return null;
  const { portalSig, done } = storeWsStatus(car, staff, closeAt ?? Date.parse(chk.at));
  if (!done) return null;
  q.keepCheck.run(portalSig, done, chk.id);
  invalidateStatuses();
  console.log(`Vehicle ${car.plate}: the answer of ${chk.by_name || chk.by_email} is stored in the portal (${car.wsStatus})`);
  return car.wsStatus;
}

/** Ремонт, который есть только в Автопрокате и на который никто не отвечал, — в карточку (oneOffFixes.js) */
export function storeWsRepair(car, staff) {
  if (car.wsStatus !== 'service' || car.portalStatus !== 'free') return false;
  return Boolean(storeWsStatus(car, staff).done);
}

/**
 * «Верно: Автопрокат» по идущей аренде — прежняя отметка «Ошибка в Автопрокате» о ней больше не действует.
 * Начало раньше окна Автопроката — отметка стоит на настоящем начале: последняя из них не позже края окна
 */
function dropWsMistake(plate) {
  const key = keyOf(plate);
  const ws = getWsSnapshot();
  const start = wsRentStart(wsSegsOf(key, ws), Date.now());
  if (start === null) return;
  const day = dayOf(start);
  const open = Boolean(ws.windowFrom) && start <= Date.parse(ws.windowFrom) + 60000;
  const sig = q.bookingChecks.all().map((c) => c.sig).filter((x) => x.startsWith(`${key}|wsrent|`))
    .filter((x) => (open ? x.split('|')[2] <= day : x.split('|')[2] === day)).sort().pop();
  if (sig) q.removeBookingCheck.run(sig);
}

/** Последняя проверка техники (номер записи — чтобы Аналитик мог отменить свою) */
export const lastCheckOf = (plate) => q.lastCheck.get(keyOf(plate)) || null;

/** Проверки техники после записи id (кто поправил Аналитика) */
export const checksAfter = (plate, id) => q.checksAfter.all(keyOf(plate), Number(id) || 0);

/** Вернуть снятую проверку (отменили перенос аренды из Автопроката): та же запись, что была */
export function restoreCheck(c) {
  if (!c?.plate_key || !['portal', 'ws'].includes(c.choice)) return;
  q.addCheck.run(c.plate_key, c.status, c.choice, c.portal_sig, c.ws_sig, c.note || null, c.by_email, c.by_name, c.at, null);
  invalidateStatuses();
}

/** Убрать проверку («Отменить» у Аналитика): и то, что она записала в портал, — как было */
export function removeCheck(id, staff = { email: 'system', name: 'Портал' }) {
  const chk = q.getCheck.get(Number(id) || 0);
  if (!chk) return false;
  const d = parseJson(chk.done);
  if (d.eventId && !getEvent(d.eventId)?.undone_at) undoEvent(d.eventId, staff);
  // Ремонт с тех пор поменяли (закончили, поставили другой срок) — не трогаем
  if (d.logId && getVehicle(d.vehicleId)?.repair === d.repair) restoreRepair(d.vehicleId, d.oldRepair, d.oldUntil, { logId: d.logId, logBy: d.by, by: staff.email });
  q.removeCheck.run(chk.id);
  invalidateStatuses();
  return true;
}

/**
 * Закрыть аренду в портале задним числом (at, мс) — исправление: без отчёта в группу; отчёты группы,
 * написанные до исправления, аренду снова не открывают
 */
export function closeHiddenRent(car, staff, at, note) {
  const ev = addStatusEvent({ plate: car.plate }, { kind: 'free', note }, staff, Math.min(at, Date.now()));
  q.markFix.run(new Date().toISOString(), ev.id);
  invalidateStatuses();
  return ev;
}

/** Событие меняет то, что с техникой сейчас: выдача, возврат, ремонт — да; бронь — только если начинается сегодня или раньше */
export const changesNow = (input, now = Date.now()) => input.kind !== 'reserve' || (isIso(input.from) && input.from <= dayOf(now));

/**
 * После события портала расхождение с WS осталось: кто поставил статус «сейчас», тот и проверил («Верно: портал»).
 * Бронь на будущие даты сейчас ничего не меняет — прежняя проверка остаётся с тем же выбором (событие сменило
 * подпись портала), а без прежней проверки расхождение ждёт проверки, как и до брони.
 * before / after — техника из снимка до и после события
 */
export function confirmAfterEvent(before, after, input, staff, note) {
  if (!after?.needsCheck) return null;
  if (changesNow(input)) return addCheck(after, 'portal', staff, note);
  const choice = before?.source?.kind === 'check' ? before.source.choice : null;
  if (!['portal', 'ws'].includes(choice)) return null;
  try {
    return addCheck(after, choice, staff, `${note} · бронь на будущие даты, проверка сохранена`);
  } catch (err) {
    if (err instanceof StatusError) return null;
    throw err;
  }
}

/**
 * Свободна ли техника на даты [from, to] (ГГГГ-ММ-ДД): не в ремонте, не «нужен ремонт»,
 * нет аренды (день возврата тоже занят — так надёжнее), брони и ремонта в эти дни.
 */
export function freeOnDates(car, from, to, exceptOpId = null) {
  return freeChecker(car, exceptOpId)(from, to);
}

/** То же для многих дат подряд (подбор, календарь): отрезки машины разбираются один раз */
export function freeChecker(car, exceptOpId = null) {
  if (car.needsRepair) return () => false;
  // exceptOpId — бронь, которую сейчас правят: её собственные дни не мешают
  const segs = busySegments(car).filter((s) => !(exceptOpId && s.opId === exceptOpId));
  return (from, to = from) => isFreeBetween(segs, dayStart(from), dayStart(to) + DAY_MS);
}

/** Чем занята: аренды, брони и ремонт, в том числе дальше окна календаря (ahead) — время в мс */
const busySegments = (car) => [...car.segments, ...(car.ahead || [])].map((s) => ({ ...s, from: Date.parse(s.from), to: Date.parse(s.to) }));

/**
 * Дни машины с from по to для мини-календаря («Что свободно на даты»): [[вид, первый день, последний день]],
 * дни — номера от from (0 — сам from). День занят по тому же правилу, что freeOnDates: календарь и «свободна» не
 * разойдутся. Вид: rent — аренда, reserve — бронь, service — ремонт (и «нужен ремонт» с сегодняшнего дня).
 * Соседние аренды разных клиентов — отдельными отрезками; клиентов в ответе нет.
 */
export function busySpans(car, from, to, today = dayOf(Date.now())) {
  const segs = busySegments(car).sort((a, b) => a.from - b.from || a.to - b.to);
  const start = dayStart(from);
  const days = Math.round((dayStart(to) - start) / DAY_MS) + 1;
  const repairFrom = car.needsRepair ? Math.max(0, Math.round((dayStart(today) - start) / DAY_MS)) : Infinity;
  const out = [];
  let prev = null;
  for (let i = 0; i < days; i += 1) {
    const a = start + i * DAY_MS;
    // Возврат и новая выдача в один день — день за той, что началась раньше; но если прежняя тянется, её отрезок не рвём
    const here = segs.filter((s) => s.from < a + DAY_MS && s.to > a);
    const seg = here.includes(prev) ? prev : here[0] || (i >= repairFrom ? car : null);
    if (seg && seg === prev) out[out.length - 1][2] = i;
    else if (seg) out.push([seg === car ? 'service' : ['rent', 'reserve', 'service'].includes(seg.kind) ? seg.kind : 'rent', i, i]);
    prev = seg;
  }
  return out;
}

/** Модель для сравнения с WS: буквы и цифры без пробелов, без «(1019)» в конце названия */
export const modelKey = (value) => String(value || '').replace(/\s*\(\d+\)\s*$/, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

// Названия, которые портал выучил по отчётам: «Yamaha Filano» — это Yamaha Grand Filano (dictionary.js)
let modelNames = new Map();
export const setModelNames = (map) => { modelNames = map || new Map(); };

/** То же без выученных названий: одно входит в другое («Honda Click 160» ≈ «HONDA CLICK 160») */
export function sameModelPlain(wsModel, names) {
  const ws = modelKey(wsModel);
  const list = names.map(modelKey).filter(Boolean);
  return !ws || !list.length || list.some((n) => n.includes(ws) || ws.includes(n));
}
/** Названия из WS, отчётов и портала — про одну модель */
export function sameModel(wsModel, names) {
  if (sameModelPlain(wsModel, names)) return true;
  const known = modelNames.get(modelKey(wsModel));
  return Boolean(known) && names.some((n) => known.has(modelKey(n)));
}

/* --------------------------------------------------- Ручная правка статуса */

export class StatusError extends Error {
  constructor(code) { super(code); this.code = code; }
}

/**
 * Событие портала: { kind: rent|free|reserve|service, from?, to?, note? }.
 * rent — с сегодня до даты «to»; reserve — на даты from–to; free — вернули (аренда закрыта);
 * service — в ремонт (флаг ставит вызывающий в карточке). Возвращает событие.
 */
/**
 * «Когда фактически выдали»: ISO-время в прошлом → мс; пусто или «сейчас» (меньше 5 минут назад) → null;
 * в будущем или не время → undefined (ошибка). Ограничения «не раньше N дней» нет — решение владельца 13.12
 */
export function actualIssueAt(value, now = Date.now()) {
  if (value === undefined || value === null || value === '') return null;
  const ms = Date.parse(String(value));
  if (!Number.isFinite(ms) || ms > now + 60000) return undefined;
  return now - ms < 5 * 60000 ? null : ms;
}

export function addStatusEvent(vehicle, input, staff, now = Date.now()) {
  const kind = EVENT_KINDS.includes(input.kind) ? input.kind : null;
  if (!kind) throw new StatusError('bad_status');
  const key = keyOf(vehicle.plate);
  if (!key) throw new StatusError('plate_required');
  const today = dayOf(now);
  let from = null;
  let to = null;
  if (kind === 'rent') {
    to = isIso(input.to) ? input.to : null;
    if (!to) throw new StatusError('date_required');
    if (to < today) throw new StatusError('date_past');
  }
  // Ремонт — до какого дня (включительно): без даты не ставят, календарь, сайт и боты видят конец ремонта
  if (kind === 'service') {
    to = isIso(input.to) ? input.to : null;
    if (!to) throw new StatusError('repair_until_required');
    if (to < today) throw new StatusError('repair_until_past');
  }
  if (kind === 'reserve') {
    from = isIso(input.from) ? input.from : null;
    to = isIso(input.to) ? input.to : null;
    if (!from || !to) throw new StatusError('date_required');
    if (to < from) throw new StatusError('date_order');
    if (to < today) throw new StatusError('date_past');
  }
  const note = String(input.note ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 300) || null;
  // Клиент мог прийти целиком ({ name, phone }) — берём имя и телефон, а не «[object Object]»
  const plain = (v, key) => (v && typeof v === 'object' ? v[key] : v);
  const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) || null;
  input = { ...input, clientName: plain(input.clientName, 'name'), clientPhone: plain(input.clientPhone, 'phone') ?? (input.clientName && typeof input.clientName === 'object' ? input.clientName.phone : undefined) };
  // Клиент — для выдачи и брони (кто арендует; номер — в отчёт группы строкой Contact, по ней CRM найдёт клиента)
  const withClient = kind === 'rent' || kind === 'reserve';
  const info = q.addEvent.run(key, vehicle.plate, kind, from, to, note, staff.email, staff.name || staff.email, new Date(now).toISOString(),
    withClient ? clean(input.clientName, 100) : null, withClient ? clean(input.clientPhone, 40) : null, Number(input.docId) || null, Number(input.opId) || null);
  invalidateStatuses();
  console.log(`Vehicle ${vehicle.plate}: status «${kind}» set in the portal by ${staff.email}`);
  return q.event.get(Number(info.lastInsertRowid));
}

/**
 * «＋ Прошлая аренда» в карточке техники: аренда, которой нет в портале (была до перехода, тест, для своих).
 * input: { from, to, clientName?, clientPhone?, price, reason?, note? }. Даты — в прошлом (to ≤ сегодня), from ≤ to;
 * цена — целые баты ≥ 0 (0 — бесплатно, тогда причина обязательна). priceUnknown — цену не знаем (аренда из
 * Автопроката, wsMissing.js): сверка ждёт сумму по прайсу. Пересечение с другими арендами проверяет вызывающий
 */
export function addPastRent(vehicle, input, staff, now = Date.now()) {
  const key = keyOf(vehicle.plate);
  if (!key) throw new StatusError('plate_required');
  const from = isIso(input.from) ? input.from : null;
  const to = isIso(input.to) ? input.to : null;
  if (!from || !to) throw new StatusError('date_required');
  if (to < from) throw new StatusError('date_order');
  if (to > dayOf(now)) throw new StatusError('past_future');
  const raw = String(input.price ?? '').replace(/[\s,]/g, '');
  if (!input.priceUnknown && !/^\d{1,7}$/.test(raw)) throw new StatusError('price_required');
  const price = input.priceUnknown ? null : Number(raw);
  const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) || null;
  const reason = clean(input.reason, 200);
  if (price === 0 && !reason) throw new StatusError('reason_required');
  const info = q.addPast.run(key, vehicle.plate, from, to, clean(input.note, 300), staff.email, staff.name || staff.email, new Date(now).toISOString(),
    clean(input.clientName, 100), clean(input.clientPhone, 40), price, reason);
  invalidateStatuses();
  console.log(`Vehicle ${vehicle.plate}: past rent ${from}…${to} added by ${staff.email}`);
  return q.event.get(Number(info.lastInsertRowid));
}

export const setEventWa = (id, status, error = null) => q.setWa.run(status, error, id);
export const getEvent = (id) => q.event.get(Number(id) || 0) || null;
export const recentEvents = (plate, n = 5) => q.lastEvents.all(keyOf(plate), n).map((e) => ({
  id: e.id, kind: e.kind, from: e.date_from, to: e.date_to, note: e.note || '', by: e.by_name || e.by_email, at: e.at, wa: e.wa_status, waError: e.wa_error,
  client: e.client_name || '', docId: e.doc_id || null
}));

/** Отменить событие портала (ошибочная выдача из договора и т. п.): статусы считаются без него */
export function undoEvent(id, staff) {
  const e = getEvent(id);
  if (!e || e.undone_at) throw new StatusError('not_found');
  q.undo.run(new Date().toISOString(), staff.name || staff.email, e.id);
  invalidateStatuses();
  console.log(`Vehicle ${e.plate}: portal event #${e.id} («${e.kind}») undone by ${staff.email}`);
  return e;
}

/** События операции (и отменённые) */
export const eventsOfOp = (opId) => q.ofOp.all(Number(opId) || 0);
/** События портала за период (новые сверху) — для вкладки «Операции» */
export const eventsBetween = (fromIso, toIso) => q.between.all(fromIso, toIso);
/** Вернуть отменённое событие (отменили отмену выдачи и т. п.) */
export function redoEvent(id) {
  q.redo.run(Number(id));
  invalidateStatuses();
}

/** Поменять бронь или аренду: техника, даты, клиент, заметка — то же событие */
export function editEvent(id, input, now = Date.now()) {
  const e = getEvent(id);
  if (!e || e.undone_at) throw new StatusError('not_found');
  const plate = input.plate || e.plate;
  const key = keyOf(plate);
  if (!key) throw new StatusError('plate_required');
  const from = input.from === undefined ? e.date_from : (isIso(input.from) ? input.from : null);
  const to = input.to === undefined ? e.date_to : (isIso(input.to) ? input.to : null);
  if (e.kind === 'reserve') {
    if (!from || !to) throw new StatusError('date_required');
    if (to < from) throw new StatusError('date_order');
    if (to < dayOf(now)) throw new StatusError('date_past');
  }
  if (e.kind === 'rent' && !to) throw new StatusError('date_required');
  // Прошлая аренда остаётся прошлой: обе даты, по порядку, не позже сегодня
  if (e.kind === 'past') {
    if (!from || !to) throw new StatusError('date_required');
    if (to < from) throw new StatusError('date_order');
    if (to > dayOf(now)) throw new StatusError('past_future');
  }
  const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) || null;
  q.editEvent.run(key, plate, from, to, input.note === undefined ? e.note : clean(input.note, 300),
    input.clientName === undefined ? e.client_name : clean(input.clientName, 100), input.clientPhone === undefined ? e.client_phone : clean(input.clientPhone, 40),
    new Date(now).toISOString(), e.id);
  invalidateStatuses();
  return getEvent(e.id);
}

/** Выдачу внесли позже, чем выдали («Когда фактически выдали»): «13.12.2026 10:00», иначе '' */
export function issuedLater(e) {
  if (e.kind !== 'rent' || !e.at || Date.now() - Date.parse(e.at) <= 30 * 60000) return '';
  const t = new Date(Date.parse(e.at) + 7 * 3600000).toISOString();
  return `${t.slice(8, 10)}.${t.slice(5, 7)}.${t.slice(0, 4)} ${t.slice(11, 16)}`;
}

/**
 * Текст для рабочей группы — шаблоном отчётов людей (groupReport.js), с меткой портала последней строкой.
 * extra — строки подробностей отдельным блоком: сообщения с меткой журнал и разбор денег пропускают,
 * так что деньги в них не посчитаются ещё раз
 */
/** Где стоит свободная техника — словами для группы: стоянка или офис */
const placeWords = (v) => (v?.parkingId ? getParking(v.parkingId)?.name || 'parking' : 'office');

/** Что было с техникой по снимку портала — словами для «Was:» (rented to …, booked …, in service …, free (office)) */
// Клиент в снимке — строка (отчёт группы, Автопрокат) или { name, phone } (портал)
const holderName = (h) => {
  // Клиент и контакт бывают строкой или { name, phone } (контакт — «@ник» из отчёта группы)
  const word = (x) => (x && typeof x === 'object' ? x.name || x.phone || null : x || null);
  return word(h?.client) || word(h?.contact);
};

export function carWords(car, vehicle) {
  if (!car) return '';
  const h = car.holder;
  const st = car.portalStatus || car.status;
  if (st === 'rent') return statusWords({ kind: 'rent', client: holderName(h), to: car.until || h?.to || null });
  if (st === 'reserve') return statusWords({ kind: 'reserve', client: holderName(h), from: h?.from || null, to: h?.to || null });
  if (st === 'service') return statusWords({ kind: 'service', to: vehicle?.repairUntil || null });
  if (st === 'free') return statusWords({ kind: 'free', place: placeWords(vehicle) });
  return '';
}

/**
 * Смена статуса без выдачи и возврата — сообщение в рабочую группу в виде, как пишут люди:
 * с причиной — «Status update» (сейчас / было / причина), «в ремонт» — «Service», из ремонта — «Ready for rent»,
 * иначе — обычный отчёт события. vehicle — карточка до смены (для «Was:»), before — снимок портала до смены.
 */
export function statusChangeText(e, vehicle, before, reason = '', who = null) {
  const name = vehicle?.clientModel || `${vehicle?.brand || ''} ${vehicle?.model || ''}`.trim();
  const title = vehicleTitle(name, e.plate);
  const mark = portalMark(e.id, who || e.by_name || e.by_email);
  if (reason) {
    const now = e.kind === 'free' ? statusWords({ kind: 'free', place: placeWords(vehicle) })
      : statusWords({ kind: e.kind, client: e.client_name, from: e.date_from, to: e.date_to });
    const contact = e.kind === 'rent' || e.kind === 'reserve' ? { name: e.client_name, phone: e.client_phone } : null;
    return statusUpdateReport({ title, now, was: carWords(before, vehicle), reason, contact, mark });
  }
  if (e.kind === 'service') return serviceReport({ title, until: e.date_to, note: e.note, mark });
  if (e.kind === 'free' && (before?.portalStatus === 'service' || vehicle?.repair === 'in_repair')) return readyReport({ title, note: e.note, mark });
  return eventReport(e, name);
}

/** Смене статуса вручную нужна причина: «Свободна» у машины в аренде или брони, «Аренда» и «Бронь» без договора */
export const statusNeedsReason = (kind, before) => kind === 'rent' || kind === 'reserve'
  || (kind === 'free' && ['rent', 'reserve'].includes(before?.portalStatus || before?.status));

export function eventReport(e, vehicleName, extra = []) {
  const head = { rent: 'Rented', free: 'Accepted', reserve: 'Booking', service: 'Service' }[e.kind];
  const later = issuedLater(e);
  return compose([
    [head, vehicleTitle(vehicleName, e.plate)],
    e.kind === 'service' ? [e.date_to ? `Until: ${ddmmyy(e.date_to)}` : null]
      : [...datesBlock(e.date_from, e.date_to), later ? `Issued: ${later} (entered later)` : null],
    (extra || []).filter(Boolean).map(String),
    [e.note || null],
    contactBlock(e.client_name, e.client_phone)
  ], portalMark(e.id, e.by_name || e.by_email));
}
