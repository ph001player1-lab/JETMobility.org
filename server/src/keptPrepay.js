/**
 * ============================================================================
 * Предоплата отменённой брони: осталась у нас — значит, это выручка (решение владельца 27.12, #638)
 * ============================================================================
 * Ошибка была такой: бронь из отчёта рабочей группы (или перенесённую из Автопроката) отменяли, предоплату
 * оставляли себе, а в выручку она не попадала — код знал только брони, оплаченные в самом портале.
 *
 * Правило:
 *  - при любой отмене записано, что с предоплатой: осталась (kept), вернули (returned), вернули часть (partial),
 *    перешла в другую бронь или аренду клиента (moved) — booking_cancels.refund;
 *  - осталась — сумма становится выручкой в день отмены, откуда бы ни была бронь. Денег в этот день не приходит:
 *    они пришли раньше (как у earnedPrepaidRows в cashMoves.js);
 *  - каждая сумма — один раз. Откуда берём, по порядку: запись портала → отчёт группы → приход бухгалтера →
 *    касса Автопроката. Одно и то же в двух местах — одна сумма;
 *  - деньги, которые клиент уже «прокатал» (выдали ту же или другую машину), выручкой второй раз не станут.
 * ============================================================================
 */

import * as db from './db.js';
import { earnedRow } from './cashMoves.js';
import { prepaidLedger } from './finance.js';
import { sameClientOf } from './analystBookings.js';
import { cashbookMeta, PURPOSE_GROUP } from './cashbook.js';
import { canonKey } from './plateAlias.js';

const DAY_MS = 86400000;
const PREPAY_BACK_MS = 120 * DAY_MS;   // предоплату берут не раньше чем за столько до начала брони
const NEAR_RENT_MS = 14 * DAY_MS;      // аренда того же клиента рядом с датами брони — деньги ушли в неё
const NAMED_AGAIN_MS = 60 * DAY_MS;    // та же предоплата названа в новом отчёте клиента
const DESK_MS = 10 * DAY_MS;           // приход бухгалтера без клиента: рядом нет других сделок этой машины
const near = (a, b) => Math.abs(a - b) <= Math.max(100, b * 0.05);
const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const iso = (ms) => new Date(ms).toISOString();

const MOVED = /еренес|клиент взял #|\bmoved\b/iu;
const NOTHING = /дубл|по ошибке|duplicate/iu;

/** День отказа. В прошлый месяц не уходим: он уже посчитан и с инвесторами, и по премиям */
const monthOf = (ms) => iso(ms + 7 * 3600000).slice(0, 7);
const dayOf = (c) => {
  const at = Date.parse(c.at);
  const said = Date.parse(c.kept_at || '');
  return said < at && monthOf(said) === monthOf(at) ? said : at;
};

/** Что стало с предоплатой отменённой брони: kept | returned | partial | moved | none. Старые отмены — по словам причины */
export function fateOf(c) {
  if (c.refund) return c.refund;
  const text = String(c.comment || '');
  if (MOVED.test(text)) return 'moved';
  return NOTHING.test(text) ? 'none' : 'kept';
}

let Q = null;
const q = () => (Q ||= {
  cancels: db.raw.prepare('SELECT * FROM booking_cancels ORDER BY at'),
  // Бронь без номера машины: отменённый отчёт группы помечен прямо в нём (cancelReport.js)
  loose: db.raw.prepare("SELECT id, ts, data FROM wa_messages WHERE kind = 'booking' AND status = 'ignored' AND json_extract(data, '$.cancelledBy') IS NOT NULL"),
  event: db.raw.prepare('SELECT id, op_id, client_name, client_phone FROM vehicle_events WHERE id = ?'),
  opKept: db.raw.prepare(`SELECT COALESCE(SUM(CASE WHEN dir = 'in' THEN thb ELSE -thb END), 0) AS thb, COUNT(*) AS n FROM cash_moves
    WHERE op_id = ? AND deleted_at IS NULL AND kind IN ('booking', 'booking_refund')`),
  opState: db.raw.prepare('SELECT state FROM op_drafts WHERE id = ?'),
  eventKept: db.raw.prepare(`SELECT COALESCE(SUM(CASE WHEN dir = 'in' THEN thb ELSE -thb END), 0) AS thb, COUNT(*) AS n FROM cash_moves
    WHERE event_id = ? AND op_id IS NULL AND deleted_at IS NULL AND kind IN ('booking', 'booking_refund')`),
  report: db.raw.prepare('SELECT ts, data FROM wa_messages WHERE id = ?'),
  // Другие сделки машины рядом с приходом бухгалтера: чей он — уже не понять
  others: db.raw.prepare(`SELECT m.id FROM wa_messages m JOIN wa_message_plates p ON p.message_id = m.id AND p.role != 'mention'
    WHERE p.plate = ? AND m.kind IN ('booking', 'issue', 'changed', 'extension') AND m.status != 'ignored' AND m.ts >= ? AND m.ts < ?`),
  otherEvents: db.raw.prepare("SELECT id FROM vehicle_events WHERE plate = ? AND kind IN ('reserve', 'rent') AND at >= ? AND at < ?"),
  // Аренды рядом с датами брони: отчёты группы и портал
  issues: db.raw.prepare(`SELECT id, ts, data FROM wa_messages WHERE kind IN ('issue', 'changed') AND status != 'ignored' AND ts >= ? AND ts < ?`),
  rents: db.raw.prepare("SELECT id, client_name, client_phone FROM vehicle_events WHERE kind = 'rent' AND undone_at IS NULL AND at >= ? AND at < ?"),
  cash: db.raw.prepare(`SELECT id, ts, client, purpose, plate, income, expense, booking FROM fin_cashbook WHERE ts >= ? AND ts <= ? ORDER BY ts`)
});

/** Клиент для сравнения; «+000000000» — телефона нет */
function person(name, phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  const n = String(name || '').trim();
  const p = /[1-9]/.test(digits) ? digits : '';
  // В кассе и в карточке вместо имени часто телефон
  const inName = n.replace(/[^\d]/g, '');
  return { name: n, phone: p || (inName.length >= 8 && !/\p{L}/u.test(n) ? inName : '') };
}
const contactOf = (data) => { const c = parse(data, {}).fields?.contact; return person(c, (String(c || '').match(/\+?\d[\d\s()-]{7,}\d/) || [''])[0]); };
const same = (people, x) => people.some((p) => (p.name || p.phone) && sameClientOf(p, x) === true);

/** Отчёты о брони, снятой целиком (все машины отчёта): Map(id отчёта → { at, fate, back }) */
export function cancelledReports() {
  const byReport = new Map();
  let rows = [];
  try { rows = q().cancels.all(); } catch { return byReport; } // таблицы ещё нет
  for (const c of rows) {
    for (const ref of [c.ref_key, ...parse(c.refs, [])]) {
      const m = /^group:(.+):([^:]*)$/.exec(String(ref));
      if (!m) continue;
      const r = byReport.get(m[1]) || byReport.set(m[1], { at: 0, fates: new Set(), back: 0, keys: new Set() }).get(m[1]);
      r.at = Math.max(r.at, dayOf(c));
      r.fates.add(fateOf(c));
      r.keys.add(canonKey(m[2]));
      r.back += Number(c.refund_thb) || 0;
    }
  }
  for (const r of q().loose.all()) {
    const d = parse(r.data, {});
    byReport.set(r.id, { at: Date.parse(d.cancelledAt || r.ts), fates: new Set([d.cancelRefund?.mode || 'kept']), back: Number(d.cancelRefund?.amount) || 0, keys: null, loose: true });
  }
  return byReport;
}

/** Бронь этого отчёта снята со всех его машин, и деньги не перешли в другую бронь: предоплату клиенту мы больше не должны */
export function reportClosed(cancelled, id, plates) {
  const r = cancelled.get(String(id));
  if (!r || r.fates.has('moved')) return null;
  return !r.keys || plates.every((p) => r.keys.has(canonKey(p))) ? r : null;
}

const stampQ = () => JSON.stringify(db.raw.prepare('SELECT total_changes() AS n').get());
let cache = { stamp: null, at: 0, rows: [] };

/** Строки денег «предоплата отменённой брони осталась у компании» — кроме броней с деньгами в «＋ Операция» (cashMoves.js) */
export function keptPrepaidRows() {
  const stamp = stampQ();
  if (cache.stamp === stamp && Date.now() - cache.at < 30000) return cache.rows;
  let rows = [];
  try { rows = collect(); } catch (err) { console.error('Kept prepayments failed:', err.message); }
  cache = { stamp, at: Date.now(), rows };
  return rows;
}

function collect() {
  const all = q().cancels.all();
  const loose = q().loose.all();
  if (!all.length && !loose.length) return [];
  const { got, named } = prepaidLedger();
  const cancelled = cancelledReports();
  const used = new Set();
  const out = [];
  const add = (id, at, thb, plate, by, extra = {}) => {
    if (!(thb >= 1)) return;
    out.push({ ...earnedRow(`earned:${id}`, { at: iso(at), thb: Math.round(thb), plate, by_name: by || null }, 'kept', 'предоплата отменённой брони осталась у компании'), ...extra });
  };
  const inCash = cashReader();

  // Одна бронь — одна запись: отмена в портале и отмена её отчёта группы пишутся отдельно
  const deals = new Map();
  for (const c of all) {
    const key = `${c.plate_key || c.plate}|${c.date_from}`;
    const d = deals.get(key) || deals.set(key, { list: [], events: new Set(), reports: new Set() }).get(key);
    d.list.push(c);
    for (const ref of [c.ref_key, ...parse(c.refs, [])]) {
      const p = /^portal:(\d+)$/.exec(String(ref));
      const g = /^group:(.+):[^:]*$/.exec(String(ref));
      if (p) d.events.add(Number(p[1])); else if (g) d.reports.add(g[1]);
    }
  }

  for (const d of deals.values()) {
    const last = d.list[d.list.length - 1];
    const fates = d.list.map(fateOf);
    if (fates.some((f) => ['moved', 'returned', 'none'].includes(f))) continue;
    const at = Math.min(...d.list.map((c) => dayOf(c)));
    const back = Math.max(0, ...d.list.map((c) => Number(c.refund_thb) || 0));
    const id = `bc${d.list[0].id}`;
    // 1. Деньги портала: «＋ Операция» — их считает earnedPrepaidRows; статус из «Парка» — здесь
    const events = [...d.events].map((e) => q().event.get(e)).filter(Boolean);
    let desk = 0;
    let hasDesk = false;
    let own = 0;
    for (const op of new Set(events.map((e) => e.op_id).filter(Boolean))) {
      const m = q().opKept.get(op);
      if (!m.n) continue;
      hasDesk = true;
      // Операцию закрыли — её деньги уже считает earnedPrepaidRows; бронь сняли, а операция осталась открытой — считаем здесь
      if (q().opState.get(op)?.state) desk += m.thb; else own += m.thb;
    }
    for (const e of events) { const m = q().eventKept.get(e.id); if (m.n) { own += m.thb; hasDesk = true; } }
    add(id, at, own, last.plate, last.by_name);
    desk += own;
    const people = [...d.list.map((c) => person(c.client_name, c.client_phone)), ...events.map((e) => person(e.client_name, e.client_phone)),
      ...[...d.reports].map((r) => contactOf(q().report.get(r)?.data))].filter((p) => p.name || p.phone);

    // 2. Отчёты группы: новая предоплата брони, которую не «прокатали»
    let group = 0;
    let counted = false;
    for (const x of got.filter((g) => g.src === 'group' && g.ids.some((i) => d.reports.has(i)))) {
      counted = true;
      if (used.has(x)) continue;
      // Тот же платёж назван и в живой брони клиента (перенесли на другую машину) — деньги там
      if (!x.ids.every((i) => reportClosed(cancelled, i, x.own))) continue;
      used.add(x);
      group += x.left;
    }
    if (hasDesk) { if (group > desk && !near(group, desk)) add(`${id}g`, at, group - desk - back, last.plate, last.by_name); continue; }
    if (counted) { add(`${id}g`, at, group - back, last.plate, last.by_name, { wsCounted: inCash.has(last.plate, group, people, at) }); continue; }

    // 3. «Booking» бухгалтера на эту машину, если рядом с ним нет других сделок
    const since = Math.min(at, ...[...d.reports].map((r) => Date.parse(q().report.get(r)?.ts || '') || Infinity)) - DAY_MS;
    const entry = got.filter((g) => g.src === 'portal' && g.op === 'income' && !used.has(g) && g.left >= 1 && g.at >= since && g.at <= at + DAY_MS
      && g.plates.includes(canonKey(last.plate)) && alone(g, last.plate, d));
    if (entry.length === 1) { used.add(entry[0]); add(`${id}m`, at, entry[0].left - back, last.plate, last.by_name); continue; }

    // 4. Касса Автопроката: предоплата этого клиента за эту машину, пока портал её ещё не вёл
    if (!people.length) continue;
    const cash = inCash.of(last.plate, people, Date.parse(last.date_from || last.at) - PREPAY_BACK_MS, at);
    if (!(cash.thb >= 1) || rented(people, cash.at, last, at, d)) continue;
    if (named.some((n) => n.at > cash.at && n.at - at < NAMED_AGAIN_MS && !d.reports.has(n.id) && near(n.thb, cash.thb) && same(people, n.client))) continue;
    add(`${id}c`, at, cash.thb - back, last.plate, last.by_name, { wsCounted: true });
  }

  // Бронь без номера машины: деньги только в её отчёте
  for (const r of loose) {
    const c = cancelled.get(r.id);
    if (!c || ![...c.fates].every((f) => f === 'kept' || f === 'partial')) continue;
    for (const x of got.filter((g) => g.src === 'group' && g.ids.includes(r.id) && !used.has(g))) {
      if (!x.ids.every((i) => reportClosed(cancelled, i, x.own))) continue;
      used.add(x);
      add(`msg:${r.id}`, c.at, x.left - c.back, x.own[0] || null, null);
    }
  }
  return out;

  /** Приход бухгалтера точно за эту бронь: других броней и выдач машины рядом нет */
  function alone(g, plate, d) {
    const a = iso(g.at - DESK_MS);
    const b = iso(g.at + DESK_MS);
    return !q().others.all(plate, a, b).some((m) => !d.reports.has(m.id)) && !q().otherEvents.all(plate, a, b).some((e) => !d.events.has(e.id));
  }
}

/** Клиент всё-таки взял технику рядом с датами брони: предоплата ушла в ту аренду */
function rented(people, from, c, at, d) {
  const a = iso(Math.max(from, Date.parse(c.date_from || c.at) - NEAR_RENT_MS));
  const b = iso(Math.max(at, Date.parse(c.date_from || c.at)) + NEAR_RENT_MS);
  return q().issues.all(a, b).some((m) => !d.reports.has(m.id) && same(people, contactOf(m.data)))
    || q().rents.all(a, b).some((e) => same(people, person(e.client_name, e.client_phone)));
}

/** Предоплаты кассы Автопроката */
function cashReader() {
  const meta = cashbookMeta();
  const rows = meta ? q().cash.all('0000', '9999') : [];
  const from = meta ? Date.parse(meta.coveredFrom) : Infinity;
  const to = meta ? Date.parse(meta.coveredTo) + 60000 : -Infinity;
  const mine = (r, plate, people) => canonKey(r.plate) === canonKey(plate) && same(people, person(r.client, ''));
  return {
    /** Сколько предоплаты этого клиента осталось в кассе: без возвратов и без оплаченных после неё аренд */
    of(plate, people, since, until) {
      const list = rows.filter((r) => { const t = Date.parse(r.ts); return t >= since && t <= until && r.plate && mine(r, plate, people); });
      const pre = list.filter((r) => PURPOSE_GROUP[r.purpose] === 'prepaid' && r.income > 0);
      if (!pre.length) return { thb: 0 };
      if (list.some((r) => PURPOSE_GROUP[r.purpose] === 'rent' && r.income > 0 && r.ts > pre[0].ts)) return { thb: 0 };
      const back = list.filter((r) => PURPOSE_GROUP[r.purpose] === 'refund').reduce((s, r) => s + (r.expense || 0), 0);
      return { thb: pre.reduce((s, r) => s + r.income, 0) - back, at: Date.parse(pre[0].ts) };
    },
    /** Эта предоплата есть и в кассе: деньги одной машины (vehicleMoney.js) уже посчитали её там */
    has(plate, thb, people, until) {
      return rows.some((r) => { const t = Date.parse(r.ts); return t >= from && t < to && t <= until && ['prepaid', 'rent'].includes(PURPOSE_GROUP[r.purpose])
        && r.plate && canonKey(r.plate) === canonKey(plate) && near(r.income, thb) && (!people.length || !r.client || sameClientOf(people[0], person(r.client, '')) !== false); });
    }
  };
}
