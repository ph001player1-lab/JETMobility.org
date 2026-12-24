/**
 * ============================================================================
 * Одни и те же деньги: запись «＋ Операция» в портале и отчёт рабочей группы
 * ============================================================================
 * Бухгалтер вносит в портал деньги по чекам (аренда, залог, предоплата, удержание),
 * а менеджер пишет в группу полный отчёт о выдаче или возврате с теми же деньгами.
 * Порядок бывает любой (чаще бухгалтер — первой). Считать надо один раз.
 *
 * Правило (само, без ИИ): та же машина, тот же день по Бангкоку (±1 день), сумма портала
 * равна части отчёта (аренда, допы, залог, предоплата, удержание, весь отчёт, отчёт без залога).
 * Тогда деньги считаются по отчёту группы (в нём разбивка), а запись портала становится
 * отметкой «✓ бухгалтер подтвердила». Поле записи портала (приход, выручка, залог) снимается,
 * только если отчёт группы сам посчитал не меньше — иначе деньги потерялись бы.
 * Наличные остаются у того, кто внёс в портал (бухгалтер): у автора отчёта они «сданы» ей.
 *
 * Решения людей и Аналитика — в money_twins: 'linked' (одни и те же, даже если суммы
 * немного разные) и 'apart' (разные деньги — правило эту пару больше не склеивает).
 * Данные не меняются: всё считается на лету, поэтому старые записи тоже склеиваются.
 * ============================================================================
 */

import * as db from './db.js';
import { portalMoneyRows } from './cashMoves.js';
// Взаимный импорт с finance.js: функции друг друга вызываются только внутри функций
import { MONEY_KINDS, withoutRepeats, moneyOf, currentRates } from './finance.js';

const DAY_MS = 86400000;
const BANGKOK_MS = 7 * 3600000;
const CACHE_MS = 30000;
// Отчёт группы ищем в пределах дня (±1) от записи портала
const NEAR_DAYS = 1;
const EXTRA_KEYS = ['delivery', 'pickup_fee', 'helmet_fee', 'box', 'child_seat', 'overtime', 'fuel_fee'];
// Порядок частей отчёта: что вероятнее для такой записи портала (раньше — лучше)
const ORDER = {
  deposit: ['deposit', 'left_deposit', 'in', 'received', 'total'],
  rent: ['rent', 'prepaid', 'booking_received', 'revenue', 'rent_delivery', 'extension', 'rest', 'rest_rent', 'left', 'other', 'received', 'in', 'total', 'net'],
  extras: [...EXTRA_KEYS, 'extras', 'left', 'revenue', 'received', 'extra_received', 'other', 'in', 'total', 'net']
};
// Части, после которых в том же отчёте другой части уже нет (они — весь отчёт)
const WHOLE = new Set(['in', 'total', 'net']);

const bangkokDay = (ms) => new Date(ms + BANGKOK_MS).toISOString().slice(0, 10);
const dayNum = (ms) => Math.floor((ms + BANGKOK_MS) / DAY_MS);
const digits = (p) => String(p || '').replace(/\D/g, '');
const round = (n) => Math.round(Number(n) || 0);
const near = (a, b) => Math.abs(a - b) <= 1;

let stmts = null;
function q() {
  if (stmts) return stmts;
  stmts = {
    decisions: db.raw.prepare('SELECT * FROM money_twins'),
    decision: db.raw.prepare('SELECT * FROM money_twins WHERE portal_id = ? AND group_id = ?'),
    put: db.raw.prepare(`INSERT INTO money_twins (portal_id, group_id, state, part, src, by_name, note, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(portal_id, group_id) DO UPDATE SET state = excluded.state, part = excluded.part, src = excluded.src, by_name = excluded.by_name, note = excluded.note, at = excluded.at`),
    drop: db.raw.prepare("DELETE FROM money_twins WHERE portal_id = ? AND group_id = ? AND state = 'linked'"),
    dropAny: db.raw.prepare('DELETE FROM money_twins WHERE portal_id = ? AND group_id = ?'),
    stamp: db.raw.prepare(`SELECT (SELECT COUNT(*) FROM cash_moves) AS a, (SELECT COALESCE(MAX(id), 0) FROM cash_moves) AS b,
      (SELECT COUNT(*) FROM cash_moves WHERE deleted_at IS NOT NULL) AS c, (SELECT COALESCE(MAX(rowid), 0) FROM wa_messages) AS d,
      (SELECT COUNT(*) FROM money_twins) AS e, (SELECT COALESCE(MAX(at), '') FROM money_twins) AS f`)
  };
  return stmts;
}

/** Тип записи портала: залог, аренда или допы */
const typeOf = (m) => (m.deposit > 0 ? 'deposit' : m.rent > 0 ? 'rent' : 'extras');

/** Части отчёта группы с суммами: [[часть, ฿]] */
function partsOf(m) {
  const k = m.keys || {};
  const dep = k.deposit || k.deposit_received || 0;
  const out = {
    rent: m.rent, revenue: m.revenue, extras: m.extras, deposit: dep, prepaid: m.prepaid, in: m.moneyIn,
    net: dep > 0 ? m.moneyIn - dep : 0
  };
  // Остаток при выдаче: «Left amount … (received …)» и аренда минус предоплата — бухгалтер вносит именно эту сумму
  const pre = k.booking_received || 0;
  out.left = m.leftPaid || 0;
  out.rest = m.leftPaid && pre ? Math.max(0, m.revenue - pre) : 0;
  out.rest_rent = m.leftPaid && pre ? Math.max(0, m.rent - pre) : 0;
  out.left_deposit = out.left > out.rest && dep ? out.left - out.rest : 0;
  for (const key of ['booking_received', 'rent_delivery', 'extension', 'other', 'received', 'extra_received', 'total', ...EXTRA_KEYS]) out[key] = k[key] || 0;
  return out;
}

/** Часть отчёта — это весь его приход (400 € и там, и там): разница только в курсе */
const sameWhole = (part, m, v) => ['in', 'received'].includes(part) && Math.abs(v - m.moneyIn) <= 1;

/** Что отчёт группы посчитал сам (сколько можно снять с записи портала) */
const budgetOf = (m) => {
  const moneyIn = m.moneyIn || 0;
  // Заплачено всё (долга нет): приход — это аренда с услугами и залог без предоплаты; «400 usd» отчёт мог посчитать чуть дешевле
  const all = m.debt > 0 ? 0 : (m.revenue || 0) + (m.deposit || 0) - (m.keys?.booking_received || 0);
  return { moneyIn: Math.max(moneyIn, Math.min(all, moneyIn * 1.15)), revenue: m.revenue || 0, deposit: m.deposit || 0 };
};
// Одни деньги, а курс разный (залог 10 221 ฿ и 10 219 ฿): на последнюю запись в отчёте остаётся чуть меньше — это она же
const COVER_PART = 0.8;
const covers = (left, x) => x > 0 && left >= x * COVER_PART - 1;

/**
 * Какие поля записи портала снять (отчёт группы их уже посчитал): used — уже снято по этому отчёту.
 * Предоплата брони — не выручка до выдачи (выручку посчитает отчёт о выдаче) — снимается всегда.
 */
function coverOf(pm, part, g, used) {
  const b = budgetOf(g.m);
  const cover = {
    moneyIn: covers(b.moneyIn - used.moneyIn, pm.moneyIn),
    revenue: pm.revenue > 0 && (part === 'prepaid' || part === 'booking_received' || covers(b.revenue - used.revenue, pm.revenue)),
    deposit: covers(b.deposit - used.deposit, pm.deposit)
  };
  return cover;
}

/** Сколько всего отчёт может подтвердить (весь приход, или выручка + залог, или предоплата) */
const capOf = (m) => Math.max(m.moneyIn || 0, (m.revenue || 0) + (m.keys?.deposit || 0), m.prepaid || 0);

let cache = null;

/** Сбросить запомненное (после решения человека или Аналитика) */
export function invalidateTwins() {
  cache = null;
}

/**
 * Отчёты группы с деньгами рядом с записями портала: [{ id, at, ts, kind, author, author_name, m }].
 * Как в «Финансах»: без отчётов бота с меткой портала, без «не учитывать», повторы — один раз.
 */
function groupRowsAround(fromMs, toMs) {
  const { rates } = currentRates();
  const rows = withoutRepeats(db.raw.prepare(`
    SELECT id, ts, kind, author, author_name, text, data FROM wa_messages
    WHERE kind IN (${MONEY_KINDS.map(() => '?').join(',')}) AND status != 'ignored' AND ts >= ? AND ts < ? AND instr(COALESCE(text, ''), '[portal ') = 0
    ORDER BY ts`).all(...MONEY_KINDS, new Date(fromMs).toISOString(), new Date(toMs).toISOString()));
  const out = [];
  for (const row of rows) {
    let m;
    try { m = moneyOf(row, rates); } catch { continue; }
    if (!(m.moneyIn > 0 || m.revenue > 0 || m.deposit > 0 || m.prepaid > 0)) continue;
    const plates = m.plates.map((p) => digits(p.plate)).filter(Boolean);
    if (!plates.length) continue;
    out.push({ ...row, m, plates });
  }
  return out;
}

/**
 * Склейка сейчас: { byPortal: Map(id → twin), byGroup: Map(groupId → [twin]), groups: Map(groupId → row) }.
 * twin: { portalId, groupId, part, thb, src: 'rule'|'analyst'|'human', by, at, groupAt, cash, cover: { moneyIn, revenue, deposit }, approx }
 */
export function twinMap() {
  const s = q().stamp.get();
  const key = JSON.stringify(s);
  if (cache && cache.key === key && Date.now() - cache.at < CACHE_MS) return cache.map;
  const map = buildMap();
  cache = { key, at: Date.now(), map };
  return map;
}

function buildMap() {
  const portal = portalMoneyRows().filter((r) => r.m.moneyIn > 0 && r.m.plates.length && digits(r.m.plates[0].plate));
  const byPortal = new Map();
  const byGroup = new Map();
  const groups = new Map();
  if (!portal.length) return { byPortal, byGroup, groups };
  const from = Math.min(...portal.map((r) => r.at)) - (NEAR_DAYS + 1) * DAY_MS;
  const to = Math.max(...portal.map((r) => r.at)) + (NEAR_DAYS + 1) * DAY_MS;
  const rows = groupRowsAround(from, to);
  for (const g of rows) groups.set(String(g.id), g);
  const decisions = q().decisions.all();
  const apart = new Set(decisions.filter((d) => d.state === 'apart').map((d) => `${d.portal_id}|${d.group_id}`));
  const used = new Map(); // groupId → { parts: Set, moneyIn, revenue, deposit, sum }
  const usedOf = (id) => used.get(id) || used.set(id, { parts: new Set(), moneyIn: 0, revenue: 0, deposit: 0, sum: 0 }).get(id);
  const add = (p, g, part, src, extra = {}) => {
    const u = usedOf(String(g.id));
    const cover = coverOf(p.m, part, g, u);
    const t = {
      portalId: Number(String(p.id).slice(2)), groupId: String(g.id), part, thb: round(p.m.moneyIn), src, by: p.author || null,
      at: p.ts, groupAt: g.ts, groupKind: g.kind, plate: p.m.plates[0].plate, cash: p.m.cashIn > 0, method: p.m.cashLike ? 'cash' : 'transfer', cover, ...extra
    };
    u.parts.add(part);
    if (cover.moneyIn) u.moneyIn += p.m.moneyIn;
    if (cover.revenue) u.revenue += p.m.revenue;
    if (cover.deposit) u.deposit += p.m.deposit;
    u.sum += p.m.moneyIn;
    byPortal.set(t.portalId, t);
    (byGroup.get(t.groupId) || byGroup.set(t.groupId, []).get(t.groupId)).push(t);
  };
  const portalById = new Map(portal.map((p) => [Number(String(p.id).slice(2)), p]));

  // 1. Решения людей и Аналитика — первыми
  for (const d of decisions) {
    if (d.state !== 'linked') continue;
    const p = portalById.get(Number(d.portal_id));
    const g = groups.get(String(d.group_id));
    if (!p || !g || byPortal.has(Number(d.portal_id))) continue;
    add(p, g, d.part || 'in', d.src === 'analyst' ? 'analyst' : 'human', { approx: !near(partsOf(g.m)[d.part] || 0, p.m.moneyIn), decidedBy: d.by_name || null });
  }

  // 2. Правило: кандидаты (запись портала, отчёт, часть) — сначала тот же день, лучшая часть, ближе по времени
  const cands = [];
  for (const p of portal) {
    const pid = Number(String(p.id).slice(2));
    if (byPortal.has(pid)) continue;
    const plate = digits(p.m.plates[0].plate);
    const order = ORDER[typeOf(p.m)];
    const pDay = dayNum(p.at);
    for (const g of rows) {
      if (!g.plates.includes(plate) || apart.has(`${pid}|${g.id}`)) continue;
      const dd = Math.abs(dayNum(g.at) - pDay);
      if (dd > NEAR_DAYS) continue;
      const parts = partsOf(g.m);
      order.forEach((part, rank) => {
        if (parts[part] > 0 && near(parts[part], p.m.moneyIn)) cands.push({ p, pid, g, part, dd, rank, dt: Math.abs(g.at - p.at) });
      });
    }
  }
  cands.sort((a, b) => a.dd - b.dd || a.rank - b.rank || a.dt - b.dt);
  for (const c of cands) {
    if (byPortal.has(c.pid)) continue;
    const u = usedOf(String(c.g.id));
    // Часть уже подтверждена другой записью; после «весь отчёт» — больше ничего; не больше, чем в отчёте
    if (u.parts.has(c.part) || [...u.parts].some((x) => WHOLE.has(x)) || (WHOLE.has(c.part) && u.parts.size)) continue;
    if (u.sum + c.p.m.moneyIn > capOf(c.g.m) + 1) continue;
    add(c.p, c.g, c.part, 'rule');
  }
  return { byPortal, byGroup, groups };
}

/** Деньги портала для «Финансов»: у склеенных записей снято то, что уже посчитал отчёт группы */
export function countedPortalRows() {
  const { byPortal } = twinMap();
  return portalMoneyRows().map((r) => {
    const t = byPortal.get(Number(String(r.id).slice(2)));
    if (!t) return r;
    const m = { ...r.m };
    // Приход — по отчёту группы; наличные остаются у того, кто внёс в портал (cashIn не трогаем)
    if (t.cover.moneyIn) m.moneyIn = 0;
    if (t.cover.revenue) { m.revenue = 0; m.rent = 0; m.extras = 0; }
    if (t.cover.deposit) m.deposit = 0;
    return { ...r, m, twin: t };
  });
}

/** Решение: одни и те же деньги (src — 'analyst' или 'human') */
export function linkTwin(portalId, groupId, part, src, by, note = null) {
  q().put.run(Number(portalId), String(groupId), 'linked', part || null, src, by || null, note, new Date().toISOString());
  invalidateTwins();
}

/** Решение: разные деньги — правило эту пару больше не склеивает */
export function splitTwin(portalId, groupId, by, note = null) {
  q().put.run(Number(portalId), String(groupId), 'apart', null, 'human', by || null, note, new Date().toISOString());
  invalidateTwins();
}

/** Отменить склейку Аналитика или человека (правило снова решает само); any — и «разные деньги» тоже */
export function clearTwin(portalId, groupId, any = false) {
  const ok = q()[any ? 'dropAny' : 'drop'].run(Number(portalId), String(groupId)).changes > 0;
  invalidateTwins();
  return ok;
}

export const twinDecision = (portalId, groupId) => q().decision.get(Number(portalId), String(groupId)) || null;

/* ------------------------------------------------------------ Для Аналитика: почти совпало */

const CUR_TOL = 0.04;
// 400 € — весь приход отчёта и вся запись портала: это одни деньги, каким бы ни был курс
const WHOLE_CUR_TOL = 0.15;

/**
 * Пары, которые правило не склеило, но похожи (для Аналитика): та же машина ±1 день,
 * сумма отличается не больше чем на 15 %, или две записи портала вместе — часть отчёта.
 * [{ portals: [row], group, part, partThb, diff, conf, rule, why }]
 */
export function nearTwins(fromMs) {
  const map = twinMap();
  const portal = portalMoneyRows().filter((r) => r.at >= fromMs && r.m.moneyIn > 0 && r.m.plates.length && digits(r.m.plates[0].plate)
    && !map.byPortal.has(Number(String(r.id).slice(2))));
  if (!portal.length) return [];
  const apart = new Set(q().decisions.all().filter((d) => d.state === 'apart').map((d) => `${d.portal_id}|${d.group_id}`));
  const raw = new Map(db.raw.prepare(`SELECT id, amount, currency FROM cash_moves WHERE id IN (${portal.map(() => '?').join(',')})`)
    .all(...portal.map((r) => Number(String(r.id).slice(2)))).map((x) => [x.id, x]));
  const out = [];
  const taken = new Set();
  const single = new Map(); // лучшая пара каждой записи; неуверенные — после проверки «две записи вместе»
  const groupsNear = (p) => [...map.groups.values()].filter((g) => g.plates.includes(digits(p.m.plates[0].plate)) && Math.abs(dayNum(g.at) - dayNum(p.at)) <= NEAR_DAYS);
  // Сколько отчёт ещё может подтвердить
  const room = (g) => capOf(g.m) - (map.byGroup.get(String(g.id)) || []).reduce((s, t) => s + t.thb, 0);
  for (const p of portal) {
    const pid = Number(String(p.id).slice(2));
    const order = ORDER[typeOf(p.m)];
    const r = raw.get(pid) || {};
    let best = null;
    for (const g of groupsNear(p)) {
      if (apart.has(`${pid}|${g.id}`) || room(g) < p.m.moneyIn * (1 - 0.15)) continue;
      const parts = partsOf(g.m);
      for (const part of order) {
        const v = parts[part];
        if (!(v > 0)) continue;
        const diff = Math.abs(v - p.m.moneyIn) / v;
        let conf = 0;
        let rule = '';
        const why = [];
        // Та же сумма в валюте (курс посчитан по-разному)
        if (r.currency && r.currency !== 'THB' && (g.m.inCash || []).some((c) => c.currency === r.currency && Math.abs(c.amount - r.amount) <= 1) && diff <= (sameWhole(part, g.m, v) ? WHOLE_CUR_TOL : CUR_TOL)) {
          conf = 96; rule = 'twin_cur'; why.push('currency');
        } else if (diff <= 0.015) { conf = 92; rule = 'twin_near'; why.push('near'); }
        else if (diff <= 0.05) { conf = 85; rule = 'twin_close'; why.push('close'); }
        else if (diff <= 0.15) { conf = 75; rule = 'twin_far'; why.push('far'); }
        if (!conf) continue;
        if (dayNum(g.at) === dayNum(p.at)) why.push('sameDay');
        if (!best || conf > best.conf || (conf === best.conf && Math.abs(g.at - p.at) < Math.abs(best.group.at - p.at))) {
          best = { portals: [p], group: g, part, partThb: round(v), diff: round(p.m.moneyIn - v), conf, rule, why };
        }
        if (conf >= 90) break; // похоже, но не точно — может, точнее совпадёт другая часть отчёта
      }
    }
    if (best) single.set(pid, best);
    if (best?.conf >= 90) { out.push(best); taken.add(pid); }
  }
  // Две записи портала вместе — часть отчёта (аренда двумя переводами; одна сумма на две машины отчёта — по записи на машину)
  const left = portal.filter((p) => !taken.has(Number(String(p.id).slice(2))));
  for (let i = 0; i < left.length; i++) {
    for (let j = i + 1; j < left.length; j++) {
      const a = left[i];
      const b = left[j];
      const plateB = digits(b.m.plates[0].plate);
      if (Math.abs(dayNum(a.at) - dayNum(b.at)) > NEAR_DAYS) continue;
      const sum = a.m.moneyIn + b.m.moneyIn;
      for (const g of groupsNear(a)) {
        if (!g.plates.includes(plateB)) continue;
        const ids = [a, b].map((p) => Number(String(p.id).slice(2)));
        if (ids.some((id) => apart.has(`${id}|${g.id}`)) || room(g) < sum - 1) continue;
        const parts = partsOf(g.m);
        const part = ORDER.rent.concat(ORDER.extras, ORDER.deposit).find((k) => parts[k] > 0 && near(parts[k], sum))
          || ['rent_delivery', 'rent', 'revenue'].find((k) => parts[k] > 0 && Math.abs(parts[k] - sum) <= parts[k] * 0.015);
        if (!part) continue;
        const diff = round(sum - parts[part]);
        out.push({ portals: [a, b], group: g, part, partThb: round(parts[part]), diff: Math.abs(diff) <= 1 ? 0 : diff, conf: Math.abs(diff) <= 1 ? 93 : 91, rule: 'twin_sum', why: ['sum2'] });
        taken.add(ids[0]);
        taken.add(ids[1]);
        break;
      }
      if (taken.has(Number(String(a.id).slice(2)))) break;
    }
  }
  for (const [pid, best] of single) if (!taken.has(pid)) out.push(best);
  return out;
}

export { bangkokDay as twinDay };
