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
 *
 * Залог бывает записан частями: отчёт о выдаче двух машин — один, а бухгалтер вносит залог за каждую
 * («500 usd + 40,000 rub» → четыре записи). Части сравниваем по валютам (depositParts).
 *
 * Выдача, бронь или продление, оформленные в портале: деньги записал сотрудник, а бухгалтер внесла их ещё раз своим
 * приходом. Считаем записи бухгалтера (решение владельца 25.12), операция их подтверждает: deskByIssue, issueByDesk (issueTwins).
 *
 * Возврат залога — наоборот: считаем запись бухгалтера (решение владельца 25.12), а отчёт группы
 * о том же возврате её подтверждает. Один и тот же залог 200 $ в группе и у бухгалтера выходил разной
 * суммой в батах, и сверка складывала оба. Отдельные карты: outByPortal, outByGroup (см. refundTwins).
 *
 * Одна аренда — одна выручка (решение владельца 25.12):
 *   — предоплата брони («Booking») — не выручка: выручку посчитает отчёт о выдаче, в нём вся цена;
 *   — при выдаче бухгалтер вносит не полную цену, а доплату — это часть того же отчёта (restParts);
 *   — отчёт прислали через несколько дней после выдачи — сверяем с днём выдачи «From …» (lateDay);
 *   — продление или остаток оплатили позже — деньги за ту же аренду (paidLater);
 *   — запись без номера машины или залог в «Прочем» без пояснения — по точной сумме (otherDeposits, looseTwins).
 *
 * Бронь (решение владельца 26.12): залог и доставка, которые по ней ещё только должны получить, — не деньги,
 * с полученными их не сравниваем (dueParts). Залог на выбор — «10,000 thb / 300 usd», «9.000 thb (300$)» —
 * сверяем в той валюте, в которой его взяли (namedChoice).
 * Аренда в двух валютах — «Rent: 17,820 thb / 48,830 rub», заплатили рублями: у бухгалтера те же рубли, а баты по
 * её курсу другие. Узнаём по рублям, выручка — из отчёта (namedRent, решение 27.12).
 * Предоплата брони в валюте — «Booking received: 13,440 rub (~4,800 thb)», а у бухгалтера 13 440 ₽ по её курсу это 5 574 ฿:
 * узнаём по той же сумме валюты, бухгалтер вносит её и на несколько дней раньше или позже (namedBooking, решение 29.12).
 * Бухгалтер внёс сумму заново, а старую строку убрал из Daily Report — старая запись «заменена» (moneyReplaced.js).
 * ============================================================================
 */

import * as db from './db.js';
import { twinText } from './plateTwins.js';
import { portalMoneyRows, earnedPrepaidRows } from './cashMoves.js';
import { keptPrepaidRows } from './keptPrepay.js';
import { amountsIn } from './journal/parse.js';
import { fixLabel, fixWords, unmix } from './journal/words.js';
// Взаимный импорт с finance.js: функции друг друга вызываются только внутри функций
import { MONEY_KINDS, COUNTED, withoutRepeats, moneyOf, currentRates } from './finance.js';
import { saysBooking } from './incomeNature.js';
import { joinNote } from './expenseNote.js';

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
  extras: [...EXTRA_KEYS, 'extras', 'left', 'revenue', 'received', 'extra_received', 'other', 'in', 'total', 'net'],
  // Предоплата брони: «Booking received: …» или весь приход отчёта о брони («Total: 15,000 thb (received)»)
  booking: ['booking_received', 'prepaid', 'in', 'received', 'total', 'left', 'other']
};
// Части, после которых в том же отчёте другой части уже нет (они — весь отчёт)
const WHOLE = new Set(['in', 'total', 'net']);

const bangkokDay = (ms) => new Date(ms + BANGKOK_MS).toISOString().slice(0, 10);
const dayNum = (ms) => Math.floor((ms + BANGKOK_MS) / DAY_MS);
const digits = (p) => String(p || '').replace(/\D/g, '');
const round = (n) => Math.round(Number(n) || 0);
const near = (a, b) => Math.abs(a - b) <= 1;
const isoNum = (iso) => Math.floor(Date.parse(`${iso}T00:00:00Z`) / DAY_MS);
// Отчёт о выдаче или продлении прислали позже, но не больше чем на столько
const LATE_ISSUE_DAYS = 7;
const LATE_NEAR = NEAR_DAYS + 1;

let stmts = null;
function q() {
  if (stmts) return stmts;
  stmts = {
    decisions: db.raw.prepare('SELECT * FROM money_twins'),
    finance: db.raw.prepare("SELECT lower(email) AS email FROM access_staff WHERE role_id = 'finance' AND email IS NOT NULL AND email != ''"),
    swaps: db.raw.prepare(`SELECT m.ts, f.plate AS f, t.plate AS t FROM wa_messages m
      JOIN wa_message_plates f ON f.message_id = m.id AND f.role = 'from' JOIN wa_message_plates t ON t.message_id = m.id AND t.role IN ('to', 'main')
      WHERE m.kind = 'changed' AND m.status != 'ignored' AND m.ts >= ? AND m.ts < ?`),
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

/** Тип записи портала: залог, предоплата брони, аренда или допы */
const typeOf = (m) => (m.deposit > 0 ? 'deposit' : m.prepaid > 0 ? 'booking' : m.rent > 0 ? 'rent' : 'extras');

/**
 * Что в отчёте о брони только названо, а получат при выдаче: { deposit, extras } — true, если ещё не получено.
 * Залог получен, когда так и написано («Deposit received») или пришло всё: и аренда, и залог.
 */
function dueParts(m) {
  if (!m.booking) return { deposit: false, extras: false };
  const k = m.keys || {};
  const got = m.moneyIn || 0;
  const total = m.bookingTotal || 0;
  return { deposit: !(k.deposit_received > 0) && got < total + (k.deposit || 0) - 1, extras: got < total - 1 };
}

/** Залог, который отчёт подтверждает: у брони — только уже полученный */
const depositOf = (m, k = m.keys || {}) => (dueParts(m).deposit ? 0 : k.deposit || k.deposit_received || 0);

/** Части отчёта группы с суммами: [[часть, ฿]] */
function partsOf(m) {
  const k = m.keysAll || m.keys || {};
  const due = dueParts(m);
  const dep = depositOf(m, k);
  const out = {
    rent: m.swapOf ? Math.max(k.rent || 0, k.rent_delivery || 0) : m.rent, revenue: m.revenueAll ?? m.revenue, extras: m.extras, deposit: dep, prepaid: m.prepaid, in: m.moneyIn,
    net: dep > 0 ? m.moneyIn - dep : 0
  };
  // Остаток при выдаче: «Left amount … (received …)» и аренда минус предоплата — бухгалтер вносит именно эту сумму
  const pre = k.booking_received || 0;
  out.left = m.leftPaid || 0;
  out.rest = m.leftPaid && pre ? Math.max(0, m.revenue - pre) : 0;
  out.rest_rent = m.leftPaid && pre ? Math.max(0, m.rent - pre) : 0;
  out.left_deposit = out.left > out.rest && dep ? out.left - out.rest : 0;
  for (const key of ['booking_received', 'rent_delivery', 'extension', 'other', 'received', 'extra_received', 'total', ...EXTRA_KEYS]) out[key] = k[key] || 0;
  if (due.extras) for (const key of EXTRA_KEYS) out[key] = 0;
  return out;
}

/** Часть отчёта — это весь его приход (400 € и там, и там): разница только в курсе */
const sameWhole = (part, m, v) => ['in', 'received'].includes(part) && Math.abs(v - m.moneyIn) <= 1;

/** Что отчёт группы посчитал сам (сколько можно снять с записи портала) */
const budgetOf = (m) => {
  const moneyIn = m.moneyIn || 0;
  // Заплачено всё (долга нет): приход — это аренда с услугами и залог без предоплаты; «400 usd» отчёт мог посчитать чуть дешевле
  const all = m.debt > 0 ? 0 : (m.revenue || 0) + (m.deposit || 0) - (m.keys?.booking_received || 0);
  // Замена повторяет оплату выдачи: её строки уже посчитаны в отчёте о выдаче (revenueAll — сколько названо в этом)
  return { moneyIn: Math.max(moneyIn, Math.min(all, moneyIn * 1.15)), revenue: m.revenueAll ?? (m.revenue || 0), deposit: m.deposit || 0 };
};
// Одни деньги, а курс разный (залог 10 221 ฿ и 10 219 ฿): на последнюю запись в отчёте остаётся чуть меньше — это она же
const COVER_PART = 0.8;
// Аренду 660 $ бухгалтер посчитала по своему курсу и «заняла» чуть больше отчёта — доставке 15 $ места всё равно хватает
const RATE_SLACK = 0.03;
const covers = (left, x) => x > 0 && left >= x * COVER_PART - 1;

/**
 * Какие поля записи портала снять (отчёт группы их уже посчитал): used — уже снято по этому отчёту.
 * Предоплата брони — не выручка до выдачи (выручку посчитает отчёт о выдаче) — снимается всегда:
 * её уже посчитал отчёт о брони, а в отчёте о выдаче она внутри полной цены.
 */
function coverOf(pm, part, g, used) {
  const b = budgetOf(g.m);
  const cover = {
    moneyIn: covers(b.moneyIn - used.moneyIn, pm.moneyIn),
    revenue: pm.revenue > 0 && (g.kind === 'booking' || part === 'prepaid' || part === 'booking_received' || covers(b.revenue - used.revenue + b.revenue * RATE_SLACK, pm.revenue)),
    deposit: covers(b.deposit - used.deposit, pm.deposit),
    prepaid: pm.prepaid > 0
  };
  return cover;
}

/** Сколько всего отчёт может подтвердить (весь приход, или выручка + залог, или предоплата) */
const capOf = (m) => Math.max(m.moneyIn || 0, (m.revenueAll ?? (m.revenue || 0)) + (dueParts(m).deposit ? 0 : m.keys?.deposit || 0), m.prepaid || 0);

let cache = null;

/** Сбросить запомненное (после решения человека или Аналитика) */
export function invalidateTwins() {
  cache = null;
}

/**
 * Отчёты группы с деньгами рядом с записями портала: [{ id, at, ts, kind, author, author_name, m }].
 * Как в «Финансах»: без отчётов бота с меткой портала, без «не учитывать», повторы — один раз.
 * rows — с приходом, outs — отчёты о возврате, где вернули залог (отчёт бывает и там, и там).
 */
function groupRowsAround(fromMs, toMs) {
  const { rates } = currentRates();
  const rows = withoutRepeats(db.raw.prepare(`
    SELECT id, ts, kind, author, author_name, text, data FROM wa_messages
    WHERE kind IN (${MONEY_KINDS.map(() => '?').join(',')}) AND ${COUNTED} AND ts >= ? AND ts < ? AND instr(COALESCE(text, ''), '[portal ') = 0
    ORDER BY ts`).all(...MONEY_KINDS, new Date(fromMs).toISOString(), new Date(toMs).toISOString()));
  const out = [];
  const outs = [];
  for (const row of rows) {
    let m;
    try { m = moneyOf(row, rates); } catch { continue; }
    if (row.kind === 'booking') m.booking = true;
    // Замена: бухгалтер иногда пишет доплату на прежнюю машину
    const plates = [...m.plates.map((p) => digits(p.plate)), ...(m.fromPlates || []).map(digits)].filter(Boolean);
    if (!plates.length) continue;
    if (m.moneyOut > 0) outs.push({ ...row, m, plates });
    if (m.moneyIn > 0 || m.revenue > 0 || m.revenueAll > 0 || m.deposit > 0 || m.prepaid > 0) out.push({ ...row, m, plates });
  }
  return { rows: out, outs };
}

/** День выдачи или продления по отчёту («From …»), если отчёт прислали позже: 19.12 выдали, отчёт — 23.12 */
function lateDay(g) {
  if (!['issue', 'extension', 'changed'].includes(g.kind) || !g.m.from) return null;
  const said = isoNum(g.m.from);
  const sent = dayNum(g.at);
  return said < sent && sent - said <= LATE_ISSUE_DAYS ? said : null;
}
/** Сколько дней между записью и отчётом; запоздавший отчёт — LATE_NEAR (после всех обычных), дальше — Infinity */
function daysApart(p, g) {
  const day = dayNum(p.at);
  const dd = Math.abs(dayNum(g.at) - day);
  if (dd <= NEAR_DAYS) return dd;
  const late = lateDay(g);
  return late !== null && Math.abs(late - day) <= NEAR_DAYS ? LATE_NEAR : Infinity;
}

/**
 * Склейка сейчас: { byPortal: Map(id → twin), byGroup: Map(groupId → [twin]), groups: Map(groupId → row) }.
 * twin: { portalId, groupId, part, thb, src: 'rule'|'analyst'|'human', by, at, groupAt, cash, cover: { moneyIn, revenue, deposit, prepaid }, approx, note }
 * Возвраты залога — отдельно: outByPortal, outByGroup, outLeft (см. refundTwins).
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
  const money = portalMoneyRows().filter((r) => !r.m.sale && !r.m.own);
  const all = money.filter((r) => r.m.plates.length && digits(r.m.plates[0].plate));
  // Бухгалтер не указала машину («Deposit 15,000», «Box 500»)
  const loose = money.filter((r) => r.m.moneyIn > 0 && !r.m.plates.length);
  const portal = all.filter((r) => r.m.moneyIn > 0);
  const refunds = all.filter((r) => r.m.moneyOut > 0);
  const byPortal = new Map();
  const byGroup = new Map();
  const groups = new Map();
  if (!portal.length && !refunds.length) return { byPortal, byGroup, groups, ...noIssues(), ...NO_REFUNDS };
  const times = [...portal, ...refunds].map((r) => r.at);
  const from = Math.min(...times) - (LATE_DAYS + 1) * DAY_MS;
  const to = Math.max(...times) + (LATE_ISSUE_DAYS + 1) * DAY_MS;
  const { rows, outs } = groupRowsAround(from, to);
  for (const g of rows) groups.set(String(g.id), g);
  const decisions = q().decisions.all();
  const apart = new Set(decisions.filter((d) => d.state === 'apart').map((d) => `${d.portal_id}|${d.group_id}`));
  const used = new Map(); // groupId → { parts: Set, moneyIn, revenue, deposit, sum }
  const usedOf = (id) => used.get(id) || used.set(id, { parts: new Set(), moneyIn: 0, revenue: 0, deposit: 0, sum: 0 }).get(id);
  const add = (p, g, part, src, { cover = coverOf(p.m, part, g, usedOf(String(g.id))), ...extra } = {}) => {
    const u = usedOf(String(g.id));
    const t = {
      portalId: Number(String(p.id).slice(2)), groupId: String(g.id), part, thb: round(p.m.moneyIn), src, by: p.author || null,
      at: p.ts, groupAt: g.ts, groupKind: g.kind, plate: p.m.plates[0]?.plate || g.m.plates[0]?.plate || null, cash: p.m.cashIn > 0, method: p.m.cashLike ? 'cash' : 'transfer', money: p.m.inCur?.[0] || null, cover, note: joinNote(p.note, p.said), ...extra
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
    for (const g of rows) {
      if (!g.plates.includes(plate) || apart.has(`${pid}|${g.id}`)) continue;
      if (!(p.m.deposit > 0) && namedBooking(g, p.m.inCur?.[0]) && Math.abs(dayNum(g.at) - dayNum(p.at)) <= LATE_DAYS) {
        cands.push({ p, pid, g, part: g.m.keys?.booking_received > 0 ? 'booking_received' : 'prepaid', dd: Math.min(Math.abs(dayNum(g.at) - dayNum(p.at)), LATE_NEAR), rank: 0, dt: Math.abs(g.at - p.at), named: true });
        continue;
      }
      const dd = daysApart(p, g);
      if (dd > LATE_NEAR) continue;
      const parts = partsOf(g.m);
      order.forEach((part, rank) => {
        if (parts[part] > 0 && near(parts[part], p.m.moneyIn)) cands.push({ p, pid, g, part, dd, rank, dt: Math.abs(g.at - p.at) });
      });
      // «Rent: 17,820 thb / 48,830 rub» — клиент заплатил рублями, а курс у бухгалтера другой: это та же аренда
      if (p.m.rent > 0 && namedRent(g, p.m.inCur?.[0])) cands.push({ p, pid, g, part: 'rent', dd, rank: 0, dt: Math.abs(g.at - p.at) });
    }
  }
  cands.sort((a, b) => a.dd - b.dd || a.rank - b.rank || a.dt - b.dt);
  for (const c of cands) {
    if (byPortal.has(c.pid)) continue;
    const u = usedOf(String(c.g.id));
    // Часть уже подтверждена другой записью; после «весь отчёт» — больше ничего; не больше, чем в отчёте
    if (u.parts.has(c.part) || [...u.parts].some((x) => WHOLE.has(x)) || (WHOLE.has(c.part) && u.parts.size)) continue;
    // Валюта совпала до единицы — это те же деньги, а баты у бухгалтера по другому курсу: приход считаем по отчёту
    if (c.named) {
      add(c.p, c.g, c.part, 'rule', { cover: { moneyIn: true, revenue: c.p.m.revenue > 0, deposit: false, prepaid: c.p.m.prepaid > 0 } });
      continue;
    }
    if (u.sum + c.p.m.moneyIn > capOf(c.g.m) + 1) continue;
    add(c.p, c.g, c.part, 'rule');
  }

  // 3. Залог по частям: за каждую машину отчёта и в каждой валюте отдельно
  const ctx = { portal, portalById, rows, apart, byPortal, byGroup, usedOf, add };
  depositParts(ctx);
  // 4. Залог в «Прочем» без пояснения, доплата вместо полной цены, продление и остаток, оплаченные позже
  otherDeposits(ctx);
  restParts(ctx);
  paidLater(ctx);
  const issues = issueTwins(portal, apart, byPortal);
  // 5. Записи без номера машины — по точной сумме того же дня
  looseTwins({ ...ctx, loose, issues });
  return { byPortal, byGroup, groups, ...issues, ...refundTwins(refunds, outs, decisions, apart, { from, to }) };
}

/* ------------------------------------------- Одна аренда — одна выручка (решение владельца 25.12) */

const RENT_KINDS = new Set(['issue', 'extension', 'changed', 'payment']);
const isIncome = (p) => p.op === 'income';
// Это не доплата за аренду, а отдельные деньги: ущерб, топливо, забор и переработка прошлого клиента
const OWN_MONEY = /damage|fuel|petrol|fine|pick-?\s?up|over-?\s?time|late|ущерб|топлив|штраф|забор/i;
const OWN_CATEGORY = new Set(['damage', 'fuel', 'fine', 'overtime']);
const restOfRent = (p) => isIncome(p) && p.m.revenue > 0 && !OWN_CATEGORY.has(p.category) && !OWN_MONEY.test(p.note || '');
// Сумма чуть больше остатка — курс или округление
const REST_TOL = 0.03;
// Продление бухгалтер записала меньше отчёта (4 600 и 4 950) — то же продление
const EXTENSION_TOL = 0.15;
// Сколько дней после конца аренды ещё ждём оплату продления или остатка
const PAID_LATER_DAYS = 3;

/** «Прочее» 500 $ без пояснения в день выдачи, где залог — 500 $: это залог, а не выручка */
function otherDeposits({ portal, rows, apart, byPortal, usedOf, add }) {
  for (const p of portal) {
    const pid = pmId(p);
    if (byPortal.has(pid) || !isIncome(p) || p.category !== 'other' || String(p.note || '').trim()) continue;
    const [c] = p.m.inCur;
    const g = rows.filter((x) => x.plates.includes(digits(p.m.plates[0].plate)) && daysApart(p, x) <= NEAR_DAYS && !apart.has(`${pid}|${x.id}`)
      && x.m.deposit - usedOf(String(x.id)).deposit > x.m.deposit * 0.5 && (x.m.depCur || []).some((d) => d.currency === c.currency && Math.abs(d.amount - c.amount) <= 1))
      .sort((a, b) => Math.abs(a.at - p.at) - Math.abs(b.at - p.at))[0];
    if (!g) continue;
    const u = usedOf(String(g.id));
    add(p, g, 'deposit', 'rule', { cover: { moneyIn: covers(budgetOf(g.m).moneyIn - u.moneyIn, p.m.moneyIn), revenue: true, deposit: false, prepaid: false } });
    u.revenue -= p.m.revenue; // это залог: аренду отчёта он не подтверждает
    u.deposit += p.m.moneyIn;
  }
}

/**
 * Доплата при выдаче: в отчёте полная цена (28 560 + 800), а бухгалтер вносит то, что пришло сейчас
 * (18 560 + 440 — без предоплаты 10 000). Та же машина и день, не больше неподтверждённого остатка;
 * с отчётом уже совпала другая её запись, либо сумма и есть остаток. Продление — ещё и до 15 % меньше.
 */
function restParts({ portal, rows, apart, byPortal, byGroup, usedOf, add }) {
  const restOf = (g) => budgetOf(g.m).revenue - (g.kind === 'extension' ? 0 : g.m.keys?.booking_received || 0) - usedOf(String(g.id)).revenue;
  const cands = [];
  for (const p of portal) {
    if (byPortal.has(pmId(p)) || !restOfRent(p)) continue;
    const plate = digits(p.m.plates[0].plate);
    for (const g of rows) {
      if (!RENT_KINDS.has(g.kind) || !g.plates.includes(plate) || apart.has(`${pmId(p)}|${g.id}`)) continue;
      const dd = daysApart(p, g);
      if (dd > LATE_NEAR) continue;
      // Деньги пришли в день, когда машину вернул прошлый клиент, а выдали её позже: это его доплата, а не новая аренда
      if (dayNum(p.at) < dayNum(g.at) && rows.some((x) => x.kind === 'return' && x.plates.includes(plate) && dayNum(x.at) === dayNum(p.at))) continue;
      cands.push({ p, g, dd, dt: Math.abs(g.at - p.at) });
    }
  }
  cands.sort((a, b) => a.dd - b.dd || b.p.m.revenue - a.p.m.revenue || a.dt - b.dt);
  for (const { p, g } of cands) {
    if (byPortal.has(pmId(p))) continue;
    const rest = restOf(g);
    const v = p.m.revenue;
    if (!(rest > 0) || v > rest * (1 + REST_TOL) + 1) continue;
    const known = (byGroup.get(String(g.id)) || []).length > 0;
    const whole = v >= rest * (1 - (g.kind === 'extension' && p.m.rent > 0 ? EXTENSION_TOL : REST_TOL)) - 1;
    if (known || whole) add(p, g, p.m.rent > 0 ? (g.kind === 'extension' ? 'extension' : 'rent') : 'extras', 'rule', { approx: true, rest: true });
  }
}

/**
 * Продление записали отчётом («to collect»), а заплатили позже, при возврате; или остаток аренды доплатили
 * через несколько дней. Выручка уже посчитана отчётом. Если с этой записью совпал отчёт о возврате,
 * её приход уже снят, а выручку снимаем по продлению.
 */
function paidLater({ portal, rows, apart, byPortal, usedOf, add }) {
  const issues = rows.filter((g) => g.kind === 'issue');
  for (const p of [...portal].sort((a, b) => a.at - b.at)) {
    const pid = pmId(p);
    const twin = byPortal.get(pid);
    if (!restOfRent(p) || !(p.m.rent > 0 || /left|rest|остат/i.test(p.note || '')) || twin?.cover.revenue) continue;
    const plate = digits(p.m.plates[0].plate);
    const v = p.m.revenue;
    const fits = rows.map((g) => {
      if (!RENT_KINDS.has(g.kind) || !g.plates.includes(plate) || g.at > p.at + DAY_MS || apart.has(`${pid}|${g.id}`)) return null;
      const end = g.m.to ? isoNum(g.m.to) : dayNum(g.at) + 30;
      if (dayNum(p.at) > end + PAID_LATER_DAYS) return null;
      // После этого отчёта машину выдали уже другому клиенту
      if (issues.some((x) => x !== g && x.at > g.at && x.at < p.at && x.plates.includes(plate))) return null;
      const left = budgetOf(g.m).revenue - usedOf(String(g.id)).revenue;
      const unpaid = g.kind === 'extension' && g.m.moneyIn < g.m.revenue * 0.5 ? left : Math.min(left, Math.max(g.m.debt || 0,
        /left|rest|остат/i.test(p.note || '') ? g.m.revenue + g.m.deposit - g.m.moneyIn : 0));
      if (!(unpaid > 0) || v > unpaid * (1 + REST_TOL) + 1 || v < unpaid * (g.kind === 'extension' ? 0.5 : 0.95) - 1) return null;
      return { g, diff: Math.abs(unpaid - v) };
    }).filter(Boolean).sort((a, b) => a.diff - b.diff || b.g.at - a.g.at)[0];
    if (!fits) continue;
    if (twin) {
      twin.cover.revenue = true;
      twin.paysFor = String(fits.g.id);
      usedOf(String(fits.g.id)).revenue += v;
    } else add(p, fits.g, fits.g.kind === 'extension' ? 'extension' : 'left', 'rule', { approx: true, later: true });
  }
}

const NOTE_KEYS = [[/box/i, 'box'], [/helmet|шлем/i, 'helmet_fee'], [/seat|кресл/i, 'child_seat'], [/deliver|достав/i, 'delivery'], [/pick/i, 'pickup_fee']];

/** Записи бухгалтера без номера машины: залог или услуга на точную сумму того же дня, если такой отчёт (или выдача в портале) один */
function looseTwins({ loose, portal, rows, apart, byPortal, usedOf, add, issues }) {
  const finance = loose.length ? deskEmails() : null;
  for (const p of loose) {
    const pid = pmId(p);
    if (!isIncome(p) || !finance.has(String(p.email || '').toLowerCase())) continue;
    const [c] = p.m.inCur;
    const same = (x) => x && x.currency === c.currency && Math.abs(x.amount - c.amount) <= 1;
    const today = (x) => dayNum(x.at) === dayNum(p.at);
    const key = p.m.deposit > 0 ? 'deposit' : p.m.extras > 0 ? NOTE_KEYS.find(([re]) => re.test(p.note || ''))?.[1] : null;
    if (!key) continue;
    const groups = rows.filter((g) => {
      const u = usedOf(String(g.id));
      if (!today(g) || apart.has(`${pid}|${g.id}`) || u.parts.has(key)) return false;
      return key === 'deposit' ? g.m.deposit > 0 && !(u.deposit > 0) && (g.m.depCur || []).some(same) : near(g.m.keys?.[key] || 0, p.m.moneyIn) && !(u.revenue > g.m.revenue - p.m.revenue + 1);
    });
    const desk = key !== 'deposit' ? [] : portal.filter((r) => r.op === 'issue' && r.m.deposit > 0 && today(r) && same(r.m.inCur[0]) && !byPortal.has(pmId(r)) && !issues.deskByIssue.has(pmId(r)));
    if (groups.length + desk.length !== 1) continue;
    if (groups.length) { add(p, groups[0], key, 'rule', { noPlate: true }); continue; }
    const [first] = desk;
    const t = { portalId: pid, groupId: `pm${pmId(first)}`, part: 'issue', thb: round(p.m.moneyIn), groupThb: round(first.m.moneyIn), op: first.op, approx: false, src: 'rule', by: p.author || null,
      at: p.ts, groupAt: first.ts, groupKind: first.op, groupBy: { author: first.author, author_name: first.author_name || null },
      plate: first.m.plates[0].plate, cash: p.m.cashIn > 0, method: p.m.cashLike ? 'cash' : 'transfer', noPlate: true };
    issues.deskByIssue.set(pmId(first), [t]);
    issues.issueByDesk.set(pid, t);
  }
}

// Строка отчёта про одну часть денег: «Rent: 32,110 thb/ 937 usd», «Залог: 500 $», «Total: 1,437 usd». Подпись — и с опечаткой
const PART_LINES = [['rent', /^(?:rent|аренда)/], ['deposit', /^(?:deposit|залог|депозит)/], ['extension', /^(?:extension|extend|продлен)/], ['total', /^(?:total|итог)/], ['received', /^(?:received|получ)/]];
const LINE_OF = { rent: 'rent', rent_delivery: 'rent', deposit: 'deposit', extension: 'extension', in: 'total', total: 'total', received: 'received' };
function partAmounts(g, line) {
  const re = PART_LINES.find(([k]) => k === line)?.[1];
  for (const l of re ? String(g.text || '').split('\n') : []) {
    const label = fixLabel(fixWords(unmix(l.split(':')[0]).toLowerCase().replace(/[^a-zа-яё ]/g, '').trim()));
    const all = re.test(label) ? amountsIn(l) : [];
    if (all.length) return all;
  }
  return [];
}
/** Сколько за эту часть написано в отчёте в этой валюте: { amount, currency } или null */
export const saidInReport = (g, part, currency) => partAmounts(g, LINE_OF[part]).find((a) => a.currency === currency) || null;

/** Одно число — другое с двумя соседними цифрами местами: 937 и 973. Двузначные — слишком похожи */
export function swappedDigits(x, y) {
  const a = String(Math.round(x));
  const b = String(Math.round(y));
  if (a.length !== b.length || a.length < 3 || a === b) return false;
  const i = [...a].findIndex((c, n) => c !== b[n]);
  return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
}

/** В строке залога на выбор («15,000 thb / 500 usd», «9.000 thb (300$)») названа ровно эта сумма этой валюты */
const CHOICE = /\/|\bor\b|\(\s*[$€₽฿]?\s*\d[\d\s.,]*(?:[$€₽฿]|usdt?|eur|euro|rub|thb|baht)?\s*\)/i;
const namedChoice = (text, currency, amount) => String(text || '').split('\n').some((l) => /^\s*deposit\b/i.test(l) && CHOICE.test(l)
  && amountsIn(l).some((a) => a.currency === currency && Math.abs(a.amount - amount) <= 1));

/** В строке аренды рядом с её ценой в ฿ названа ровно эта сумма другой валюты: «Rent: 17,820 thb / 48,830 rub» */
const namedRent = (g, c) => Boolean(c) && c.currency !== 'THB' && g.m.rent > 0 && String(g.text || '').split('\n').some((l) => {
  if (!/^\s*(?:rent|аренда)/i.test(l) || !CHOICE.test(l)) return false;
  const all = amountsIn(l);
  return all.some((a) => a.currency === 'THB' && near(a.amount, g.m.rent)) && all.some((a) => a.currency === c.currency && Math.abs(a.amount - c.amount) <= 1);
});

// Деньги только обещаны: «will transfer», «to receive», «not received», «to collect», «не получили», «должен перевести»
const NOT_YET = /not (?:yet )?rec[ei]{1,2}ved|to (?:receive|collect|pay)|will (?:pay|transfer|send)|не получ|переведёт|переведет|должен|должна/i;

/** Отчёт о брони называет ровно эту полученную сумму валюты: «Booking received: 13,440 rub (transferred to …) (~4,800 thb)» */
const namedBooking = (g, c) => Boolean(c) && c.currency !== 'THB' && g.kind === 'booking' && g.m.prepaid > 0 && String(g.text || '').split('\n').some((l) =>
  /rec[ei]{1,2}ved|prepa|получ|предоплат/i.test(l) && !NOT_YET.test(l) && amountsIn(l).some((a) => a.currency === c.currency && Math.abs(a.amount - c.amount) <= 1));

/**
 * Ночная проверка: приход бухгалтера в валюте, который ни с чем не склеился, а отчёт группы о той же машине рядом
 * называет ту же сумму той же валюты, — похоже на одни деньги дважды: [{ portalId, groupId, plate, at, currency, amount, thb }].
 * Залог не смотрим: 300 $ и 500 $ берут с каждого клиента.
 */
export function currencyRepeats(sinceMs) {
  const map = twinMap();
  const out = [];
  const rows = portalMoneyRows().filter((r) => !r.m.sale && !r.m.own && r.m.moneyIn > 0 && !(r.m.deposit > 0) && r.at >= sinceMs && r.m.inCur?.[0] && r.m.inCur[0].currency !== 'THB' && r.m.plates.length);
  if (!rows.length) return out;
  const apart = new Set(q().decisions.all().filter((d) => d.state === 'apart').map((d) => `${d.portal_id}|${d.group_id}`));
  for (const r of rows) {
    const portalId = Number(String(r.id).slice(2));
    if (map.byPortal.has(portalId)) continue;
    const { currency, amount } = r.m.inCur[0];
    const plate = digits(r.m.plates[0].plate);
    for (const g of map.groups.values()) {
      if (!g.plates.includes(plate) || Math.abs(dayNum(g.at) - dayNum(r.at)) > LATE_DAYS || apart.has(`${portalId}|${g.id}`)) continue;
      if (!String(g.text || '').split('\n').some((l) => !NOT_YET.test(l) && amountsIn(l).some((a) => a.currency === currency && Math.abs(a.amount - amount) <= 1))) continue;
      out.push({ portalId, groupId: g.id, plate, at: r.at, currency, amount, thb: round(r.m.moneyIn) });
      break;
    }
  }
  return out;
}

/**
 * Взятый залог, который бухгалтер записала частями: отчёт о выдаче двух машин (залог за каждую)
 * или залог в двух валютах (запись на каждую). Та же машина, ±1 день, та же валюта, не больше, чем
 * осталось в отчёте. Приход — по отчёту группы, поэтому записала меньше, чем в отчёте, — не страшно.
 */
function depositParts({ portal, portalById, rows, apart, byPortal, byGroup, usedOf, add }) {
  const state = new Map(); // id отчёта → { whole, left: Map(валюта → сколько) }
  const take = (left, p) => {
    const { currency, amount } = p.m.inCur[0];
    if (left.has(currency)) left.set(currency, Math.max(0, left.get(currency) - amount));
    else left.clear(); // записала в другой валюте — сколько осталось в этой, уже не сказать
  };
  const stateOf = (g) => {
    const id = String(g.id);
    if (state.has(id)) return state.get(id);
    const whole = new Map();
    for (const c of g.m.depCur || []) whole.set(c.currency, (whole.get(c.currency) || 0) + c.amount);
    const st = { whole, left: new Map(whole) };
    for (const t of byGroup.get(id) || []) if (t.cover.deposit) take(st.left, portalById.get(t.portalId));
    state.set(id, st);
    return st;
  };
  /** 0 — вся сумма этой валюты, 1 — часть (одна из машин); null — не этот залог */
  const fit = (p, g) => {
    const two = new Set(g.plates).size > 1;
    const { whole, left } = stateOf(g);
    const { currency, amount } = p.m.inCur[0];
    // «Deposit: 15,000 thb / 500 usd» — на выбор клиента: взяли 500 $, а залог в отчёте посчитан как 15 000 ฿
    if (!whole.has(currency) && left.size && !usedOf(String(g.id)).deposit && namedChoice(g.text, currency, amount)) return 0;
    if (!two && whole.size < 2) return null; // одна машина и одна валюта — это правило выше и Аналитик
    const rest = left.get(currency) || 0;
    if (!(rest > 0)) return null;
    if (Math.abs(amount - whole.get(currency)) <= 1) return amount <= rest + 1 ? 0 : null;
    return two && amount <= rest * (1 + REFUND_TOL) + 1 ? 1 : null;
  };
  const cands = [];
  for (const p of portal) {
    const pid = pmId(p);
    if (byPortal.has(pid) || !(p.m.deposit > 0)) continue;
    const plate = digits(p.m.plates[0].plate);
    for (const g of rows) {
      if (!(g.m.deposit > 0) || !g.plates.includes(plate) || apart.has(`${pid}|${g.id}`)) continue;
      const dd = Math.abs(dayNum(g.at) - dayNum(p.at));
      const how = dd > NEAR_DAYS ? null : fit(p, g);
      if (how !== null) cands.push({ p, pid, g, dd, how, dt: Math.abs(g.at - p.at) });
    }
  }
  cands.sort((a, b) => a.dd - b.dd || a.how - b.how || a.dt - b.dt);
  for (const c of cands) {
    if (byPortal.has(c.pid) || fit(c.p, c.g) === null) continue;
    // Отчёт сам посчитал этот залог — иначе запись бухгалтера остаётся
    if (!coverOf(c.p.m, 'deposit', c.g, usedOf(String(c.g.id))).deposit) continue;
    add(c.p, c.g, 'deposit', 'rule');
    take(stateOf(c.g).left, c.p);
  }
}

/* ------------------------------------------- Выдача, бронь, продление в портале и приход бухгалтера */

const noIssues = () => ({ deskByIssue: new Map(), issueByDesk: new Map() });
// Операции сотрудника, деньги которых бухгалтер вносит ещё раз
const STAFF_OPS = new Set(['issue', 'booking', 'extension']);
// Аренда в договоре и у бухгалтера расходится не больше чем на столько (13 470 и 12 630 + 500) — это одни деньги
const ISSUE_TOL = 0.15;
// Сколько записей бухгалтера перебираем для одной выдачи (аренда, доставка, шлемы…)
const ISSUE_ROWS = 6;
// Предоплату бухгалтер пишет в «Прочее» с пометкой Booking; «Прочее» без пояснения тоже подходит, а «Helmet» — нет
const BOOKING_NOTE = /book|pre-?pa|จอง|มัดจำ|брон|предоплат/i; // и с опечатками — saysBooking
const fitsBooking = (e) => e.m.rent > 0 || e.m.prepaid > 0 || (e.category === 'other' && (!String(e.note || '').trim() || BOOKING_NOTE.test(e.note) || saysBooking(e.note)));

/** Почта бухгалтеров: их записи — касса */
const deskEmails = () => new Set(q().finance.all().map((x) => x.email));

/**
 * Выдача по договору в портале (аренда 13 470, залог 15 000) и приход, который о ней же внесла
 * бухгалтер (аренда 12 630 + доставка 500). Та же машина, ±1 день; аренда с услугами — сочетание её записей,
 * ближайшее по сумме (до 15 %), залог — та же сумма в той же валюте (или разница только в курсе).
 * Оплата продления — как аренда при выдаче. Предоплата брони — только точная сумма: в те же дни за эту
 * машину может платить другой клиент, у которого она сейчас. У бухгалтера она часто в «Прочем» — считаем её арендой.
 * → { deskByIssue: Map(id строки сотрудника → [twin]), issueByDesk: Map(id записи бухгалтера → twin) }
 */
function issueTwins(portal, apart, byPortal) {
  const free = portal.filter((r) => !byPortal.has(pmId(r)));
  const issues = free.filter((r) => STAFF_OPS.has(r.op));
  if (!issues.length) return noIssues();
  const finance = deskEmails();
  const desk = free.filter((r) => r.op === 'income' && finance.has(String(r.email || '').toLowerCase()));
  if (!desk.length) return noIssues();
  // Одна выдача — одна или несколько строк: аренда с услугами вместе, залог отдельно. Бронь и продление — по одной
  const packs = new Map();
  for (const r of issues) {
    const own = r.op !== 'issue' || r.m.deposit > 0;
    const key = [r.contractId || '', r.eventId || '', digits(r.m.plates[0].plate), own ? `${r.op}:${pmId(r)}` : 'rent'].join('|');
    (packs.get(key) || packs.set(key, []).get(key)).push(r);
  }
  const cands = [];
  for (const rows of packs.values()) {
    const [first] = rows;
    const plate = digits(first.m.plates[0].plate);
    const deposit = first.m.deposit > 0;
    const exact = deposit || first.op === 'booking';
    const sum = rows.reduce((s, r) => s + r.m.moneyIn, 0);
    const days = (e) => Math.abs(dayNum(first.at) - dayNum(e.at));
    const near = desk.filter((e) => digits(e.m.plates[0].plate) === plate && e.m.deposit > 0 === deposit && days(e) <= NEAR_DAYS
      && !rows.some((r) => apart.has(`${pmId(e)}|pm${pmId(r)}`)))
      .sort((a, b) => days(a) - days(b) || Math.abs(a.at - first.at) - Math.abs(b.at - first.at)).slice(0, ISSUE_ROWS);
    const push = (list, diff) => cands.push({ rows, list, sum, diff, dd: Math.max(...list.map(days)) });
    if (exact) {
      const mine = first.m.inCur[0];
      for (const e of near) {
        const [c] = e.m.inCur;
        if (!c || !mine || (!deposit && !fitsBooking(e))) continue;
        if (c.currency === mine.currency ? Math.abs(c.amount - mine.amount) <= 1 : sameDeposit(sum, e.m.moneyIn)) push([e], Math.abs(e.m.moneyIn - sum));
      }
      continue;
    }
    const rent = rows.some((r) => r.m.rent > 0);
    for (let mask = 1; mask < 2 ** near.length; mask += 1) {
      const list = near.filter((_, i) => mask >> i & 1);
      const diff = Math.abs(list.reduce((s, e) => s + e.m.moneyIn, 0) - sum);
      if (diff <= sum * ISSUE_TOL && (!rent || list.some((e) => e.m.rent > 0))) push(list, diff);
    }
  }
  cands.sort((a, b) => a.dd - b.dd || a.diff - b.diff || a.list.length - b.list.length);
  const deskByIssue = new Map();
  const issueByDesk = new Map();
  for (const { rows, list, sum, diff } of cands) {
    if (deskByIssue.has(pmId(rows[0])) || list.some((e) => issueByDesk.has(pmId(e)))) continue;
    const [first] = rows;
    const twins = list.map((e) => ({
      portalId: pmId(e), groupId: `pm${pmId(first)}`, part: 'issue', thb: round(e.m.moneyIn), groupThb: round(sum), op: first.op, approx: diff > 1, src: 'rule', by: e.author || null,
      at: e.ts, groupAt: first.ts, groupKind: first.op, groupBy: { author: first.author, author_name: first.author_name || null },
      plate: e.m.plates[0].plate, cash: e.m.cashIn > 0, method: e.m.cashLike ? 'cash' : 'transfer'
    }));
    for (const r of rows) deskByIssue.set(pmId(r), twins);
    for (const t of twins) issueByDesk.set(t.portalId, t);
  }
  return { deskByIssue, issueByDesk };
}

/**
 * Строка выдачи, брони или продления, деньги которой внесла и бухгалтер: из сумм убираем, считаем по её записям. Наличные (cashIn)
 * остаются у того, кто их взял, — пока не сдал. Предоплата брони, внесённая бухгалтером любой статьёй, — предоплата,
 * как в брони. Запись без номера машины получает его из выдачи. Остальные строки — без изменений.
 */
export function withoutDeskIssue(r) {
  const { deskByIssue, issueByDesk } = twinMap();
  const paid = STAFF_OPS.has(r.op) && deskByIssue.get(pmId(r));
  if (!paid) {
    const via = issueByDesk.get(pmId(r));
    if (via?.op === 'booking') return { ...r, category: 'rent', m: { ...r.m, prepaid: r.m.prepaid + r.m.revenue, revenue: 0, rent: 0, extras: 0 } };
    return via && !r.m.plates.length ? { ...r, m: { ...r.m, plates: [{ plate: via.plate, model: null }] } } : r;
  }
  return { ...r, m: { ...r.m, moneyIn: 0, revenue: 0, rent: 0, extras: 0, deposit: 0, prepaid: 0 },
    twin: { portalId: paid[0].portalId, part: 'issue', op: r.op, src: paid[0].src, by: paid[0].by, thb: paid.reduce((s, t) => s + t.thb, 0), own: round(r.m.moneyIn) } };
}

/* ------------------------------------------------------------ Возврат залога */

const NO_REFUNDS = { outByPortal: new Map(), outByGroup: new Map(), outLeft: new Map() };
// Возврат описали позже, но с датой возврата («Date: 07.12.26») — день берём из отчёта, не старше этого
const LATE_DAYS = 4;
// Сумма бухгалтера больше отчёта (или отчёт недобрал) не больше чем на столько — это тот же возврат
const REFUND_TOL = 0.15;
// Валюты разные (в группе доллары, у бухгалтера баты) — сравниваем в батах, разница только в курсе
const REFUND_CUR_TOL = 0.05;
// Залог взяли за первую машину, а вернули с той, на которую пересели: пересадку ищем за столько дней
const SWAP_DAYS = 60;

const pmId = (r) => Number(String(r.id).slice(2));
/** День возврата: из отчёта («Date: …»), если отчёт прислали не позже LATE_DAYS, иначе — когда прислали */
function refundDay(g) {
  const sent = dayNum(g.at);
  const said = g.m.from ? Math.floor(Date.parse(`${g.m.from}T00:00:00Z`) / DAY_MS) : NaN;
  return said <= sent && sent - said <= LATE_DAYS ? said : sent;
}

/**
 * Возвраты залога, записанные дважды: запись бухгалтера и отчёт группы (или возврат, который менеджер
 * оформил в портале). Та же машина, ±1 день, та же сумма в той же валюте; отчёт на две машины —
 * несколько записей, пока отчёт не покрыт целиком. Считается запись бухгалтера.
 * → { outByPortal: Map(id → twin), outByGroup: Map(groupId → [twin]), outLeft: Map(groupId → ฿, что бухгалтер не записала) }
 */
function refundTwins(refunds, outs, decisions, apart, { from, to }) {
  if (!refunds.length) return NO_REFUNDS;
  const finance = deskEmails();
  const isDesk = (r) => finance.has(String(r.email || '').toLowerCase());
  // Возврат, который сотрудник оформил в портале сам, — такой же отчёт, как в группе (id «pm…»)
  const reports = [...outs, ...refunds.filter((r) => !isDesk(r)).map((r) => ({ ...r, plates: [digits(r.m.plates[0].plate)] }))];
  const { rates } = currentRates();
  // «#5951 → #284»: залог записан за первую машину, а вернули его с последней
  const cameFrom = new Map();
  for (const x of q().swaps.all(new Date(from - SWAP_DAYS * DAY_MS).toISOString(), new Date(to).toISOString())) {
    const key = digits(x.t);
    if (key && digits(x.f) && digits(x.f) !== key) (cameFrom.get(key) || cameFrom.set(key, []).get(key)).push({ plate: digits(x.f), at: Date.parse(x.ts) });
  }
  /** Машины, за которые мог быть этот залог, кроме названных в отчёте: до пересадки и упомянутая в строке «Returned» */
  const otherPlates = (g) => {
    const set = new Set();
    for (const p of g.plates) for (const x of cameFrom.get(p) || []) if (x.at <= g.at && g.at - x.at <= SWAP_DAYS * DAY_MS) set.add(x.plate);
    for (const t of g.m.outText || []) for (const x of twinText(t).matchAll(/#\s*(\d{2,5})\b/g)) set.add(x[1]);
    for (const p of g.plates) set.delete(p);
    return set;
  };
  const state = new Map(reports.map((g) => {
    const cur = new Map();
    for (const c of g.m.outCur || []) cur.set(c.currency, (cur.get(c.currency) || 0) + c.amount);
    const worth = [...cur].reduce((s, [c, a]) => s + a * (c === 'THB' ? 1 : rates[c] || 0), 0);
    return [String(g.id), { g, cur, whole: new Map(cur), worth, others: otherPlates(g), day: refundDay(g) }];
  }));
  /** Какую долю отчёта (0…1) бухгалтер ещё не записала */
  const leftShare = (st) => (st.worth > 0 ? [...st.cur].reduce((s, [c, a]) => s + a * (c === 'THB' ? 1 : rates[c] || 0), 0) / st.worth : 0);
  /** Подходит ли запись к отчёту сейчас: 0 — вся сумма, 1 — часть, 2 — другая валюта; null — нет */
  const fit = (p, st) => {
    const { currency, amount } = p.m.outCur[0];
    const rest = st.cur.get(currency) || 0;
    if (rest > 0) {
      if (Math.abs(amount - st.whole.get(currency)) <= 1) return amount <= rest + 1 ? 0 : null;
      return amount <= rest * (1 + REFUND_TOL) + 1 ? 1 : null;
    }
    if (st.whole.has(currency)) return null;
    const thb = st.g.m.moneyOut * leftShare(st);
    return thb > 0 && Math.abs(p.m.moneyOut - thb) <= thb * REFUND_CUR_TOL ? 2 : null;
  };
  const outByPortal = new Map();
  const outByGroup = new Map();
  const add = (p, st, src, extra = {}) => {
    const { currency, amount } = p.m.outCur[0];
    const before = leftShare(st);
    if (st.cur.has(currency)) st.cur.set(currency, Math.max(0, st.cur.get(currency) - amount));
    else st.cur.clear();
    const covered = st.g.m.moneyOut * (before - leftShare(st));
    const t = { portalId: pmId(p), groupId: String(st.g.id), part: 'returned', out: true, thb: round(p.m.moneyOut), groupThb: round(covered), src, by: p.author || null,
      at: p.ts, groupAt: st.g.ts, groupKind: 'return', groupBy: { author: st.g.author, author_name: st.g.author_name || null }, plate: p.m.plates[0].plate,
      samePlate: st.g.plates.includes(digits(p.m.plates[0].plate)), cash: p.m.outCash, method: p.m.outCash ? 'cash' : 'transfer', ...extra };
    outByPortal.set(t.portalId, t);
    (outByGroup.get(t.groupId) || outByGroup.set(t.groupId, []).get(t.groupId)).push(t);
  };
  const byId = new Map(refunds.map((p) => [pmId(p), p]));
  for (const d of decisions) {
    const p = d.state === 'linked' && byId.get(Number(d.portal_id));
    const st = p && state.get(String(d.group_id));
    if (st && !outByPortal.has(pmId(p))) add(p, st, d.src === 'analyst' ? 'analyst' : 'human', { decidedBy: d.by_name || null });
  }
  const cands = [];
  for (const p of refunds) {
    if (outByPortal.has(pmId(p))) continue;
    const plate = digits(p.m.plates[0].plate);
    for (const st of state.values()) {
      const { g } = st;
      if (g.id === p.id || apart.has(`${pmId(p)}|${g.id}`)) continue;
      // Два возврата в портале: один — бухгалтера, другой оформил сотрудник
      if (g.portal && !isDesk(p)) continue;
      const own = g.plates.includes(plate);
      const dd = Math.abs(st.day - dayNum(p.at));
      if ((!own && !st.others.has(plate)) || dd > NEAR_DAYS) continue;
      const how = fit(p, st);
      if (how === null) continue;
      // Два возврата в портале и другая машина (до пересадки) — только точная сумма той же валюты;
      // в отчёте на две машины другая — ровно остаток после первой (проверяем, когда дойдёт очередь)
      if (g.portal && (!own || how !== 0)) continue;
      if (!own && how !== 0 && !(how === 1 && g.plates.length > 1)) continue;
      cands.push({ p, st, dd, own, how, dt: Math.abs(g.at - p.at) });
    }
  }
  cands.sort((a, b) => b.own - a.own || a.dd - b.dd || a.how - b.how || a.dt - b.dt);
  for (const c of cands) {
    if (outByPortal.has(pmId(c.p)) || fit(c.p, c.st) === null) continue;
    const { currency, amount } = c.p.m.outCur[0];
    if (!c.own && Math.abs(amount - (c.st.cur.get(currency) || 0)) > 1) continue;
    add(c.p, c.st, 'rule');
  }
  // Остаток отчёта: до 15 % — округление или другой курс, тот же возврат; больше — вторая машина, её бухгалтер не записала
  const outLeft = new Map();
  for (const id of outByGroup.keys()) {
    const st = state.get(id);
    const share = leftShare(st);
    outLeft.set(id, share <= REFUND_TOL ? 0 : st.g.m.moneyOut * share);
  }
  return { outByPortal, outByGroup, outLeft };
}

/** Вернули именно этот залог: взяли и вернули одну сумму (разница — только курс) */
export const sameDeposit = (taken, back) => taken > 0 && Math.abs(taken - back) <= taken * REFUND_CUR_TOL;

/** Деньги отчёта о возврате без того, что уже записала бухгалтер (moneyOutAll — сколько в самом отчёте) */
export function withoutPaidRefund(id, m) {
  if (!m.moneyOut) return m;
  const left = twinMap().outLeft.get(String(id));
  return left === undefined ? m : { ...m, moneyOut: left, moneyOutAll: m.moneyOut };
}

/**
 * Возврат залога из отчёта — по машинам: [{ plate, own, thb, twin? }]. twin — эту часть записала бухгалтер:
 * plate — машина в её записи, own — машина в отчёте (до пересадки залог был за другой).
 * Отчёт на две машины без разбивки — поровну между теми, которых в записях бухгалтера нет.
 */
export function refundParts(row, m) {
  if (!m.moneyOut) return [];
  const { outByGroup, outLeft } = twinMap();
  const list = outByGroup.get(String(row.id)) || [];
  const left = list.length ? outLeft.get(String(row.id)) : m.moneyOut;
  const plates = m.plates.map((p) => p.plate);
  const free = plates.filter((p) => !list.some((t) => digits(t.plate) === digits(p)));
  const parts = list.map((t) => ({ plate: t.plate, own: t.samePlate ? t.plate : free.shift() || plates[0], thb: t.groupThb, twin: t }));
  if (left > 0) {
    const to = free.length ? free : plates.length ? plates : [''];
    for (const plate of to) parts.push({ plate, own: plate, thb: left / to.length });
  }
  return parts;
}

/** Деньги портала для «Финансов»: у склеенных записей снято то, что уже посчитал отчёт группы; и предоплаты, ставшие выручкой */
export const countedPortalRows = () => [...countedDeskRows(), ...earnedPrepaidRows(), ...keptPrepaidRows()];

/** Только записанные в портале деньги — без предоплат, ставших выручкой (их считают по этим же строкам) */
export function countedDeskRows() {
  const { byPortal } = twinMap();
  return portalMoneyRows().map((r) => {
    if (r.m.moneyOut) return { ...r, m: withoutPaidRefund(r.id, r.m) };
    const t = byPortal.get(Number(String(r.id).slice(2)));
    if (!t) return withoutDeskIssue(r);
    const m = { ...r.m };
    // Приход — по отчёту группы; наличные остаются у того, кто внёс в портал (cashIn не трогаем)
    if (t.cover.moneyIn) m.moneyIn = 0;
    if (t.cover.revenue) { m.revenue = 0; m.rent = 0; m.extras = 0; }
    if (t.cover.deposit) m.deposit = 0;
    if (t.cover.prepaid) m.prepaid = 0;
    if (!m.plates.length && t.plate) m.plates = [{ plate: t.plate, model: null }];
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
 * В сумме переставлены две цифры («937 usd» вместо 973), а залог этого отчёта у бухгалтера сошёлся, — одна оплата (решение 30.12).
 * [{ portals: [row], group, part, partThb, diff, conf, rule, why }]
 */
export function nearTwins(fromMs) {
  const map = twinMap();
  const portal = portalMoneyRows().filter((r) => r.at >= fromMs && r.m.moneyIn > 0 && !r.m.sale && r.m.plates.length && digits(r.m.plates[0].plate)
    && !map.byPortal.has(pmId(r)) && !map.deskByIssue.has(pmId(r)) && !map.issueByDesk.has(pmId(r)));
  if (!portal.length) return [];
  // Залоги первыми: совпавший залог подтверждает аренду с опечаткой в сумме
  portal.sort((a, b) => Number(b.m.deposit > 0) - Number(a.m.deposit > 0));
  const apart = new Set(q().decisions.all().filter((d) => d.state === 'apart').map((d) => `${d.portal_id}|${d.group_id}`));
  const raw = new Map(db.raw.prepare(`SELECT id, amount, currency FROM cash_moves WHERE id IN (${portal.map(() => '?').join(',')})`)
    .all(...portal.map((r) => Number(String(r.id).slice(2)))).map((x) => [x.id, x]));
  const out = [];
  const taken = new Set();
  const single = new Map(); // лучшая пара каждой записи; неуверенные — после проверки «две записи вместе»
  const groupsNear = (p) => [...map.groups.values()].filter((g) => g.plates.includes(digits(p.m.plates[0].plate)) && Math.abs(dayNum(g.at) - dayNum(p.at)) <= NEAR_DAYS);
  // Сколько отчёт ещё может подтвердить
  const room = (g) => capOf(g.m) - (map.byGroup.get(String(g.id)) || []).reduce((s, t) => s + t.thb, 0);
  const depositOk = (g) => (map.byGroup.get(String(g.id)) || []).some((t) => t.cover?.deposit > 0) || out.some((x) => x.group === g && x.part === 'deposit');
  const typoIn = (p, g) => {
    const [c] = p.m.inCur || [];
    const said = c && p.m.rent > 0 && g.m.rent > 0 ? saidInReport(g, 'rent', c.currency) : null;
    return Boolean(said) && swappedDigits(said.amount, c.amount) && depositOk(g);
  };
  for (const p of portal) {
    const pid = Number(String(p.id).slice(2));
    const order = ORDER[typeOf(p.m)];
    const r = raw.get(pid) || {};
    let best = null;
    for (const g of groupsNear(p)) {
      if (apart.has(`${pid}|${g.id}`) || room(g) < p.m.moneyIn * (1 - 0.15)) continue;
      const parts = partsOf(g.m);
      if (typoIn(p, g) && !(best?.conf >= 94)) {
        best = { portals: [p], group: g, part: 'rent', partThb: round(g.m.rent), diff: round(p.m.moneyIn - g.m.rent), conf: 94, rule: 'twin_typo', why: ['swap', ...(dayNum(g.at) === dayNum(p.at) ? ['sameDay'] : [])] };
        continue;
      }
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
