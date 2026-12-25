/**
 * ============================================================================
 * «Финансы» → «🔎 Сверка аренд»: сколько аренды месяца должны были принести и сколько денег записано
 * ============================================================================
 * Аренды — все, что шли в этом месяце и уже начались (закрытые и текущие), целиком:
 * карточки аренды портала (выдачи из портала и отчёты рабочей группы, продления — часть
 * той же аренды) и аренды, которые есть только в Автопрокате (окно синхронизации).
 *
 * Сколько должны были (по порядку):
 *   — договор: сумма + доплаты по дополнениям (продления); скидка до нуля — «бесплатно по договору»;
 *   — отчёты группы самой аренды (Rent, продления, доп. услуги);
 *   — сумма брони из «＋ Операция»;
 *   — тариф из «Прайса» на даты аренды.
 * Не по договору — всегда с пометкой: «договора нет» или «в договоре нет цены» (её видно и в
 * карточке аренды), чтобы такие аренды было легко найти.
 *
 * Сколько записано: касса портала по этой аренде и её броням (без залогов), отчёты группы
 * самой аренды (сумма минус «осталось заплатить»), предоплата брони, деньги без машины,
 * привязанные к аренде руками.
 * До 2 декабря оплату вносили в кассу Автопроката: чего нет в портале и группе, берём из неё
 * (rentCashbook.js) — в строке видно, сколько. Договора нет, а аренда там оплачена — это и есть цена.
 *
 *   🟢 paid — записано не меньше ожидаемого;  🟠 part — меньше, аренда идёт («оплатят при
 *   возврате») или недоплата;  🔴 none — аренда закончилась, денег нет (или есть только в
 *   Автопрокате);  ⚪ free — «Бесплатно» с причиной (партнёр, друг, тест-драйв, своя поездка).
 *
 * «Бесплатно» ставят владелец и админ сразу; менеджер и финансист — отметка ждёт подтверждения
 * владельца или админа (до этого статус не меняется).
 *
 *   GET  /api/staff/finance/rent-recon?month=YYYY-MM — владелец, админ, финансист
 *   POST /api/staff/rent-free { key, reason, comment }
 *   POST /api/staff/rent-free/approve { key }        — владелец, админ
 *   POST /api/staff/rent-free/remove { key }         — владелец, админ; автор — пока не подтвердили
 *   POST /api/staff/rent-link { payKey, rentalKey }  — деньги без машины → к аренде (пусто — отвязать)
 * ============================================================================
 */
import * as db from './db.js';
import { HttpError, sendJson, readJson } from './http.js';
import { can, canFixDeals } from './roles.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { rentCardsBetween, rentFacts, rentCardById } from './deals.js';
import { getFleet, plateKey } from './fleet.js';
import { quoteDetail } from './pricing.js';
import { moneyOf, currentRates } from './finance.js';
import { activeMoves } from './cashMoves.js';
import { RENT_CATEGORIES } from './payCategories.js';
import { getWsSnapshot, wsCompareOn } from './ws/sync.js';
import { historyRentsBetween, rentHistoryState } from './ws/rentHistory.js';
import { cashbookPays, cashbookSpan } from './rentCashbook.js';
import { listVehicles } from './fleetStore.js';
import { bangkokDay as dayOf, digits } from './util.js';
import { isWsMistake } from './wsMissing.js';

const DAY_MS = 86400000;
const CACHE_MS = 60 * 1000;
export const FREE_REASONS = ['partner', 'friend', 'test_drive', 'own', 'other'];
const LOOSE_KINDS = new Set(['booking', 'issue', 'extension']);
const SAME_START_MS = 3 * DAY_MS;      // аренда Автопроката и карточка портала начались рядом — одна и та же
const WS_LAG_MS = 2 * DAY_MS;          // отчёт группы об оплате из кассы Автопроката приходит до двух дней позже
const WS_PRICE_PART = 0.6;             // заплатили не меньше 60% тарифа — это и есть цена (скидка, срок короче)

let Q = null;
const q = () => Q || (Q = {
  frees: db.raw.prepare('SELECT * FROM rent_free'),
  free: db.raw.prepare('SELECT * FROM rent_free WHERE rental_key = ?'),
  putFree: db.raw.prepare('INSERT OR REPLACE INTO rent_free (rental_key, plate, reason, comment, by_email, by_name, at, approved_by, approved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
  approve: db.raw.prepare('UPDATE rent_free SET approved_by = ?, approved_at = ? WHERE rental_key = ?'),
  delFree: db.raw.prepare('DELETE FROM rent_free WHERE rental_key = ?'),
  links: db.raw.prepare('SELECT * FROM rent_pay_links'),
  putLink: db.raw.prepare('INSERT OR REPLACE INTO rent_pay_links (pay_key, rental_key, by_email, by_name, at) VALUES (?, ?, ?, ?, ?)'),
  delLink: db.raw.prepare('DELETE FROM rent_pay_links WHERE pay_key = ?'),
  msg: db.raw.prepare('SELECT id, ts, kind, author, author_name, text, data FROM wa_messages WHERE id = ?'),
  move: db.raw.prepare('SELECT * FROM cash_moves WHERE id = ? AND deleted_at IS NULL'),
  // Отчёты группы с деньгами, где госномера нет (упоминание — не в счёт)
  loose: db.raw.prepare(`SELECT m.id, m.ts, m.kind, m.author, m.author_name, m.text, m.data FROM wa_messages m
    WHERE m.kind IN ('booking', 'issue', 'extension', 'payment') AND m.status != 'ignored' AND instr(COALESCE(m.text, ''), '[portal ') = 0
      AND m.ts >= ? AND m.ts < ? AND NOT EXISTS (SELECT 1 FROM wa_message_plates p WHERE p.message_id = m.id AND p.role != 'mention')
    ORDER BY m.ts`)
});

const iso = (ms) => new Date(ms).toISOString();
const round = (x) => Math.round(Number(x) || 0);
const monthStartMs = (month) => Date.parse(`${month}-01T00:00:00+07:00`);
function nextMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}
export const isMonth = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s || ''));

/* ------------------------------------------------------------ Деньги */

// Госномер из фразы, а не машина отчёта: «Customer wants to change with Forza #…», «Deposit was transferred for BYD #…»
const MENTIONED = /\b(deposit|transfer\w*|customer|client|wants?|change\w*|needs?|note|for)\b/i;
/** Часть отчёта, которая относится к машинам этой аренды: одна сумма на две машины разных аренд — поровну */
function partOf(m, plates) {
  const list = m.plates.filter((p) => !MENTIONED.test(p.model || '')).map((p) => digits(p.plate));
  const own = list.filter((p) => plates.has(p));
  return own.length ? own.length / list.length : 1;
}

/**
 * Деньги одного отчёта группы: сколько начислено (аренда, услуги) и сколько записано полученным (без залога).
 * plates — машины этой аренды: в отчёте с двумя заказами берём деньги только её машин, одну сумму
 * за две машины («2 bikes … Rent: 28,320 thb») делим поровну (решение владельца 24.12)
 */
function groupMoney(row, rates, plates = null) {
  if (!row) return null;
  let m = null;
  try { m = moneyOf({ ...row, at: Date.parse(row.ts) }, rates); } catch { m = null; }
  if (!m) return null;
  if (plates && m.shares && !m.sameRent) {
    const own = m.shares.filter((x) => plates.has(digits(x.plate)));
    const sum = (k) => own.reduce((s, x) => s + x[k], 0);
    const charged = round(sum('revenue'));
    return { kind: row.kind, charged, received: Math.max(0, charged > 0 ? charged - round(sum('debt')) : round(sum('moneyIn')) - round(sum('deposit'))) };
  }
  const part = plates && !m.sameRent ? partOf(m, plates) : 1;
  const deposit = Math.max(m.deposit || 0, m.keys?.deposit_received || 0);
  const charged = round(m.revenue * part);
  // Начислено — минус «осталось заплатить»; без начисления — полученное минус залог
  const received = charged > 0 ? Math.max(0, charged - round(m.debt * part)) : Math.max(0, round((m.moneyIn - deposit) * part));
  return { kind: row.kind, charged, received: received || round(m.prepaid * part) };
}

/** Деньги без машины по ключу: m<id> — касса портала, g<id> — отчёт группы */
function payOf(key, rates) {
  if (/^m\d+$/.test(key)) {
    const m = q().move.get(Number(key.slice(1)));
    if (!m || m.dir !== 'in') return null;
    return { key, at: m.at, src: 'portal', kind: m.kind, thb: round(m.thb), who: m.by_name || m.by_email || '', method: m.method || null, note: String(m.note || m.party || '').slice(0, 160) };
  }
  if (/^g.+$/.test(key)) {
    const r = q().msg.get(key.slice(1));
    const g = groupMoney(r, rates);
    if (!r || !g?.received) return null;
    return { key, at: r.ts, src: 'group', kind: r.kind, thb: g.received, who: r.author_name || '', method: null, note: String(r.text || '').split('\n')[0].slice(0, 160) };
  }
  return null;
}

/** Деньги месяца без машины (касса портала — аренда, бронь, продление; отчёты группы без госномера) */
function loosePays(fromMs, toMs, rates) {
  const out = [];
  for (const m of activeMoves()) {
    const t = Date.parse(m.at);
    if (!(t >= fromMs && t < toMs) || m.dir !== 'in' || m.vehicle_id || String(m.plate || '').trim()) continue;
    if (m.category === 'deposit' || !(LOOSE_KINDS.has(m.kind) || RENT_CATEGORIES.has(m.category))) continue;
    const p = payOf(`m${m.id}`, rates);
    if (p?.thb > 0) out.push(p);
  }
  for (const r of q().loose.all(iso(fromMs), iso(toMs))) {
    const p = payOf(`g${r.id}`, rates);
    if (p?.thb > 0) out.push(p);
  }
  return out.sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

/* ------------------------------------------------------------ Аренда */

/** Сколько должны были: договор → отчёты группы → бронь → тариф; не по договору — с пометкой */
function expectedOf({ contract, bookingTotal }, charged, tariff) {
  const d = contract?.data;
  if (d) {
    const total = Number(d.total) || 0;
    if (total > 0) return { thb: round(total + (contract.extraTotal || 0)), src: 'contract', price: null };
    if (d.discount && Number(d.baseTotal) > 0) return { thb: 0, src: 'contract_free', price: null, note: String(d.discount.reason || d.discount.comment || '') };
  }
  const price = contract ? 'no_price' : 'no_contract';
  if (charged > 0) return { thb: charged, src: 'group', price };
  if (bookingTotal > 0) return { thb: round(bookingTotal), src: 'booking', price };
  if (tariff?.total) return { thb: round(tariff.total), src: 'tariff', price, days: tariff.days, perDay: tariff.perDay };
  return { thb: null, src: 'unknown', price };
}

function statusOf(r) {
  if ((r.free && r.free.approved) || r.expected.src === 'contract_free' || r.expected.src === 'past_free') return 'free';
  const exp = r.expected.thb;
  const got = r.received;
  if (r.wsOnly && got <= 0) return 'none';
  if (exp == null) return got > 0 ? 'paid' : r.open ? 'part' : 'none';
  if (enough(got, exp)) return 'paid';
  if (r.open) return 'part';
  return got > 0 ? 'part' : 'none';
}

const freeView = (f) => (f ? { reason: f.reason, comment: f.comment || '', by: f.by_name || f.by_email || '', byEmail: f.by_email || '', at: f.at,
  approved: Boolean(f.approved_at), approvedBy: f.approved_by || null, approvedAt: f.approved_at || null } : null);

/** Тариф аренды: с дня выдачи по день возврата (идёт — по плановый), техника — первая в аренде */
function tariffOf(pricing, plate, fromDay, toDay) {
  if (!pricing || !plate || !fromDay || !toDay || toDay < fromDay) return null;
  try { return quoteDetail(pricing, plateKey(plate), fromDay, toDay); } catch { return null; }
}

/** Меньше ожидаемого больше чем на 100 ฿ и 2% — не хватает */
const enough = (got, exp) => got >= exp - Math.max(100, exp * 0.02);

/** Есть ли в портале карточка этой аренды Автопроката: та же техника, начало рядом (даже если вернули раньше и в другом месяце) */
function cardOfWs(ctx, plate, from) {
  if (!ctx.starts) {
    ctx.starts = new Map();
    for (const c of rentCardsBetween(0, ctx.now + DAY_MS, ctx.now)) {
      for (const p of c.parts) {
        if (p.start == null) continue;
        const k = plateKey(p.v.plate);
        if (!ctx.starts.has(k)) ctx.starts.set(k, []);
        ctx.starts.get(k).push(p.start);
      }
    }
  }
  return (ctx.starts.get(plateKey(plate)) || []).some((t) => Math.abs(t - from) <= SAME_START_MS);
}

/** Оплаты кассы Автопроката по всем арендам (карточки портала и аренды только из Автопроката), один раз на расчёт */
function cashbookOf(ctx) {
  if (ctx.cashbook) return ctx.cashbook;
  const span = cashbookSpan();
  if (!span) return (ctx.cashbook = { span: null, map: new Map() });
  const to = Math.min(span.to + 60 * DAY_MS, ctx.now);
  const list = rentCardsBetween(span.from, to, ctx.now)
    .flatMap((c) => c.parts.filter((p) => p.start != null).map((p) => ({ key: `d${c.id}`, plate: p.v.plate, start: p.start, end: p.end ?? null })));
  for (const x of wsRentsBetween(span.from, to)) {
    if (cardOfWs(ctx, x.plate, x.from)) continue;   // та же аренда в портале есть — её деньги у карточки
    list.push({ key: `ws:${plateKey(x.plate)}:${dayOf(x.from)}`, plate: x.plate, start: x.from, end: x.to > ctx.now ? null : x.to });
  }
  return (ctx.cashbook = { span, map: cashbookPays(list, span) });
}

/**
 * Чего в портале не хватает, но есть в кассе Автопроката: { thb, days } или null.
 * known — всё, что портал и группа знают об оплате этой аренды за время кассы: те же деньги второй раз не считаем
 */
function fromCashbook(ctx, key, expected, received, known) {
  if (expected.thb != null && enough(received, expected.thb)) return null;
  const { span, map } = cashbookOf(ctx);
  const x = map.get(key);
  if (!x) return null;
  const until = span.to + WS_LAG_MS;
  const before = known.reduce((s, k) => s + (Date.parse(k.at) <= until ? k.thb : 0), 0);
  let total = x.paid;
  const days = [...x.days];
  // Предоплата — если вместе с ней не выходит больше цены (иначе она уже внутри или за другую аренду)
  for (const p of x.prepaid) if (total + p.thb <= Math.max(expected.thb ?? 0, received) * 1.15) { total += p.thb; days.push(p.at); }
  const thb = round(total - before);
  return thb > 0 ? { thb, days } : null;
}

/** Цена неизвестна или только по тарифу, а в кассе Автопроката аренда оплачена — цена по кассе */
function expectedWithCashbook(ctx, expected, ws, received, endMs) {
  if (!ws || !['tariff', 'unknown'].includes(expected.src) || endMs == null || endMs > ctx.cashbook.span.to + DAY_MS) return expected;
  if (expected.thb != null && received < expected.thb * WS_PRICE_PART) return expected;
  return { thb: received, src: 'ws', price: expected.price };
}

/** Строка сверки по карточке аренды */
function rowOfCard(c, ctx) {
  const f = rentFacts(c, ctx.now, ctx.moneyCache);
  const plates = new Set(c.parts.map((p) => digits(p.v.plate)));
  const g = f.groupRefs.map((id) => q().msg.get(id)).map((row) => { const m = groupMoney(row, ctx.rates, plates); return m && { ...m, at: row.ts }; }).filter(Boolean);
  const charged = g.reduce((s, x) => s + x.charged, 0);
  const fromDay = dayOf(c.start);
  const toDay = c.end != null ? dayOf(c.end) : (c.until && c.until >= fromDay ? c.until : dayOf(ctx.now));
  const firstPlate = c.parts[0].v.plate;
  // Прошлая аренда (внесена задним числом): сумма — та, что внесли; 0 — бесплатно (причина обязательна). Договор важнее
  const past = c.parts[0].past;
  const expected = past && !past.unknown && !(f.contract?.data?.total > 0)
    ? (past.price > 0 ? { thb: past.price, src: 'past', price: null } : { thb: 0, src: 'past_free', price: null, note: past.reason || '' })
    : expectedOf(f, charged, f.contract?.data?.total > 0 || charged > 0 || f.bookingTotal ? null : tariffOf(ctx.pricing, firstPlate, fromDay, toDay));
  // Запись бухгалтера, которую подтверждает отчёт группы, — те же деньги (moneyTwins.js): один раз
  // Запись, которую отнесли к аренде отдельно (linkPay), считается там и только там
  const ofPortal = (list) => list.filter((x) => x.src === 'portal' && x.category !== 'deposit' && !x.twin?.counted && !ctx.linkOf.has(`m${x.moveId}`));
  const sumPortal = (list) => ofPortal(list).reduce((s, x) => s + x.thb, 0);
  const portal = sumPortal(f.items);
  const inBooking = f.bookingItems.filter((x) => x.src === 'group' && x.category !== 'deposit' && x.thb > 0);
  const bookingGroup = inBooking.reduce((s, x) => s + x.thb, 0);
  // Отчёт группы о выдаче — вся сумма аренды без остатка: предоплата брони в ней уже есть, второй раз не считаем
  // (решение 24.12). Но бывает, что в отчёте только остаток («Rent + delivery: 304 usd» после предоплаты) — тогда считаем
  const prepay = bookingGroup + sumPortal(f.bookingItems);
  const issued = g.some((x) => ['issue', 'changed'].includes(x.kind) && x.charged > 0);
  const prepaid = issued && !(expected.thb - charged >= prepay * 0.5) ? 0 : prepay;
  const key = `d${c.id}`;
  const linked = ctx.linkedTo.get(key) || [];
  const known = round(portal + prepaid + g.reduce((s, x) => s + x.received, 0) + linked.reduce((s, p) => s + p.thb, 0));
  // До 2 декабря оплату вносили в кассу Автопроката: чего нет в портале и группе — берём оттуда
  const ws = fromCashbook(ctx, key, expected, known, [...ofPortal(f.items), ...ofPortal(f.bookingItems), ...inBooking, ...g.map((x) => ({ at: x.at, thb: x.received })), ...linked]);
  const received = known + (ws?.thb || 0);
  // Дни, когда за аренду платили (и предоплата брони раньше выдачи), — в эти дни деньги ищем и у бухгалтера
  const payDays = [...new Set([...[...f.items, ...f.bookingItems].filter((x) => x.thb > 0 && x.category !== 'deposit').map((x) => x.at), ...linked.map((p) => p.at), ...(ws?.days || [])]
    .map((x) => dayOf(Date.parse(x))))].filter(Boolean).sort();
  const r = {
    key, id: c.id, num: c.num, wsOnly: false, vehicleId: f.row.vehicleId, plate: f.row.plate, model: f.row.model,
    client: f.row.client?.name || '', from: f.row.start, to: f.row.end, until: c.until || null, fromDay, toDay,
    open: Boolean(c.open), state: c.state, contract: f.contract ? { id: f.contract.id, number: f.contract.number, fromGroup: f.contract.data?.source === 'group' && !f.contract.issued } : null,
    // Замена в той же аренде: какая машина в какие дни (сверка со строками бухгалтера)
    cars: c.parts.map((p) => ({ plate: p.v.plate, fromDay: dayOf(p.start), toDay: p.end != null ? dayOf(p.end) : toDay })),
    expected: expectedWithCashbook(ctx, expected, ws, received, c.end), received, fromWs: ws?.thb || 0, charged, payDays, links: linked.map((p) => p.key), free: freeView(ctx.frees.get(key))
  };
  r.diff = r.expected.thb == null ? null : received - r.expected.thb;
  r.status = statusOf(r);
  return r;
}

/**
 * Аренды Автопроката, задевающие [fromMs, toMs): свежий снимок (20 дней назад, каждые 10 минут) +
 * история за год (раз в сутки) — для времени до начала снимка. Аренда, начатая до снимка и идущая
 * в нём, — одна: начало из истории, конец из снимка
 */
export function wsRentsBetween(fromMs, toMs, snap = getWsSnapshot(), history = historyRentsBetween(fromMs, toMs)) {
  const winFrom = snap?.windowFrom ? Date.parse(snap.windowFrom) : null;
  const byPlate = new Map();
  const add = (plate, from, to) => {
    const k = plateKey(plate);
    if (!k) return;
    if (!byPlate.has(k)) byPlate.set(k, { plate, list: [] });
    byPlate.get(k).list.push({ from, to });
  };
  for (const car of snap?.cars || []) {
    for (const seg of car.segments || []) if (seg.kind === 'rent') add(car.plate, Date.parse(seg.from), Date.parse(seg.to));
  }
  for (const h of history) {
    if (winFrom == null) { add(h.plate, h.from, h.to); continue; }
    if (h.from >= winFrom - 60000) continue; // это время снимок знает точнее
    const fresh = byPlate.get(h.plateKey)?.list.find((x) => Math.abs(x.from - winFrom) <= 60000 && h.to >= winFrom - 60000);
    if (fresh) fresh.from = h.from; // аренда идёт через начало снимка — начало берём из истории
    else add(h.plate, h.from, Math.min(h.to, winFrom));
  }
  const out = [];
  for (const { plate, list } of byPlate.values()) {
    for (const x of list) if (x.from < toMs && x.to > fromMs) out.push({ plate, from: x.from, to: x.to });
  }
  return out;
}

/** Аренды только в Автопрокате: аренда, на которую в портале нет аренды этой техники */
function wsOnlyRows(fromMs, toMs, cardsByVehicle, ctx) {
  if (!wsCompareOn()) return [];   // «Не сверять с Автопрокатом»
  const byKey = new Map(listVehicles().map((v) => [plateKey(v.plate), v]));
  const out = [];
  for (const seg of wsRentsBetween(fromMs, toMs)) {
    const v = byKey.get(plateKey(seg.plate));
    const a = seg.from;
    const b = seg.to;
    if (!v || a > ctx.now || isWsMistake(v.plate, a)) continue;
    const portal = (cardsByVehicle.get(v.id) || []).some((c) => c.start < b && (c.end ?? ctx.now) > a);
    if (portal || cardOfWs(ctx, v.plate, a)) continue;
    const fromDay = dayOf(a);
    const toDay = dayOf(Math.max(a, b - 1));
    const key = `ws:${plateKey(v.plate)}:${fromDay}`;
    const linked = ctx.linkedTo.get(key) || [];
    const known = round(linked.reduce((s, p) => s + p.thb, 0));
    const tariff = expectedOf({}, 0, tariffOf(ctx.pricing, v.plate, fromDay, toDay));
    const ws = fromCashbook(ctx, key, tariff, known, linked);
    const received = known + (ws?.thb || 0);
    const r = {
      key, id: null, num: null, wsOnly: true, vehicleId: v.id, plate: v.plate, model: v.clientModel || `${v.brand} ${v.model}`.trim(),
      client: '', from: iso(a), to: b <= ctx.now ? iso(b) : null, until: toDay, fromDay, toDay, open: b > ctx.now, state: b > ctx.now ? 'active' : 'closed',
      contract: null, expected: expectedWithCashbook(ctx, tariff, ws, received, b),
      received, fromWs: ws?.thb || 0, links: linked.map((p) => p.key), free: freeView(ctx.frees.get(key))
    };
    r.diff = r.expected.thb == null ? null : r.received - r.expected.thb;
    r.status = statusOf(r);
    out.push(r);
  }
  return out;
}

/** С какого дня в портале есть деньги (касса портала или отчёты рабочей группы): раньше — сверять не с чем */
function moneySince() {
  const a = db.raw.prepare('SELECT MIN(at) AS t FROM cash_moves WHERE deleted_at IS NULL').get()?.t || null;
  const b = db.raw.prepare('SELECT MIN(ts) AS t FROM wa_messages').get()?.t || null;
  // И касса Автопроката: до 2 декабря оплаты берём из неё
  const list = [a, b].filter(Boolean).map((x) => Date.parse(x)).concat(cashbookSpan()?.from ?? NaN).filter(Number.isFinite);
  return list.length ? dayOf(Math.min(...list)) : null;
}

async function context(now) {
  let pricing = null;
  try { pricing = (await getFleet()).pricing; } catch { pricing = null; }
  const { rates } = currentRates();
  const frees = new Map(q().frees.all().map((f) => [f.rental_key, f]));
  const linkedTo = new Map();
  const linkOf = new Map();
  for (const l of q().links.all()) {
    const p = payOf(l.pay_key, rates);
    if (!p) continue;
    linkOf.set(l.pay_key, l.rental_key);
    if (!linkedTo.has(l.rental_key)) linkedTo.set(l.rental_key, []);
    linkedTo.get(l.rental_key).push(p);
  }
  return { now, pricing, rates, frees, linkedTo, linkOf, moneyCache: new Map() };
}

const cache = new Map();
export const invalidateRentRecon = () => cache.clear();

/** Сверка аренд месяца 'YYYY-MM' */
export async function rentRecon(month, now = Date.now()) {
  if (!isMonth(month)) throw new HttpError(400, 'bad_month');
  const hit = cache.get(month);
  if (hit && now - hit.at < CACHE_MS) return hit.value;
  const fromMs = monthStartMs(month);
  const toMs = monthStartMs(nextMonth(month));
  const ctx = await context(now);
  const cards = fromMs <= now ? rentCardsBetween(fromMs, toMs, now) : [];
  const cardsByVehicle = new Map();
  for (const c of cards) {
    for (const vid of new Set(c.parts.map((p) => p.v.id))) {
      if (!cardsByVehicle.has(vid)) cardsByVehicle.set(vid, []);
      cardsByVehicle.get(vid).push(c);
    }
  }
  const rows = [...cards.map((c) => rowOfCard(c, ctx)), ...(fromMs <= now ? wsOnlyRows(fromMs, toMs, cardsByVehicle, ctx) : [])]
    .sort((a, b) => String(a.from).localeCompare(String(b.from)));
  // Деньги без машины за месяц: привязанные — с аренде, к которой привязали
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const loose = loosePays(fromMs, Math.min(toMs, now + DAY_MS), ctx.rates).map((p) => {
    const to = ctx.linkOf.get(p.key) || null;
    const r = to ? byKey.get(to) : null;
    return { ...p, linkedTo: to, linkedLabel: r ? { id: r.id, num: r.num, plate: r.plate, fromDay: r.fromDay } : null };
  });
  const count = (st) => rows.filter((r) => r.status === st).length;
  const sum = (list, f) => round(list.reduce((s, r) => s + (f(r) || 0), 0));
  const money = rows.filter((r) => r.status !== 'free');
  const value = {
    month, from: iso(fromMs), to: iso(toMs), now: iso(now), moneySince: moneySince(),
    wsHistory: (() => { const h = rentHistoryState(); return { from: h?.from || getWsSnapshot()?.windowFrom || null, at: h?.at || null }; })(),
    totals: {
      rentals: rows.length, paid: count('paid'), part: count('part'), none: count('none'), free: count('free'),
      pending: rows.filter((r) => r.free && !r.free.approved).length,
      noPrice: rows.filter((r) => r.expected.price).length,
      expected: sum(money, (r) => r.expected.thb), received: sum(money, (r) => r.received),
      missing: sum(money.filter((r) => r.expected.thb != null && r.status !== 'paid'), (r) => Math.max(0, r.expected.thb - r.received)),
      loose: loose.filter((p) => !p.linkedTo).length
    },
    rows, loose
  };
  cache.set(month, { at: now, value });
  return value;
}

/** Сверка одной аренды — для окна карточки (пометка «в договоре нет цены», «Бесплатно») */
export async function rentReconOfDeal(id, now = Date.now()) {
  const c = rentCardById(id, now);
  if (!c || c.start == null) return null;
  const ctx = await context(now);
  return rowOfCard(c, ctx);
}

/* ------------------------------------------------------- Права и маршруты */

const mayFree = (staff) => canFixDeals(staff) || can(staff, 'finance.view');
const byOf = (staff) => staff.name || staff.email;

/** Что сотрудник может сделать с отметкой «Бесплатно» этой аренды */
export function freeRights(staff, free) {
  const boss = isOwnerOrAdmin(staff);
  return {
    canFree: mayFree(staff) && !free,
    canApprove: boss && Boolean(free) && !free.approved,
    canRemove: Boolean(free) && (boss || (!free.approved && free.byEmail === staff.email))
  };
}

/** Аренда, которую отмечают: карточка портала (d<id>) или только в Автопрокате (ws:<госномер>:<день>) */
function rentalOf(key) {
  const s = String(key || '');
  if (/^d\d+$/.test(s)) {
    const c = rentCardById(Number(s.slice(1)));
    return c ? { key: s, plate: c.parts[c.parts.length - 1].v.plate } : null;
  }
  const m = /^ws:(\d{1,8}):(\d{4}-\d{2}-\d{2})$/.exec(s);
  return m ? { key: s, plate: m[1] } : null;
}

/* ------------------------------------------------ Для Аналитика ⑦ (analystMoney.js) */

/** Деньги без машины ещё есть (не отменены): ключ m<id> или g<id> */
export const payExists = (payKey) => Boolean(payOf(String(payKey || ''), currentRates().rates));
/** Аренда с таким ключом есть: d<id> или ws:<госномер>:<день> */
export const rentalExists = (key) => Boolean(rentalOf(key));
/** К какой аренде привязаны деньги: { rental_key, by_email, … } или null */
export const payLinkOf = (payKey) => db.raw.prepare('SELECT * FROM rent_pay_links WHERE pay_key = ?').get(String(payKey || '')) || null;
/** Привязать деньги к аренде (by — { email, name }) */
export function linkPay(payKey, rentalKey, by) {
  q().putLink.run(payKey, rentalKey, by.email, by.name, new Date().toISOString());
  invalidateRentRecon();
}
/** Отвязать деньги — только если они всё ещё у этой аренды; true — отвязал */
export function unlinkPay(payKey, rentalKey) {
  const l = payLinkOf(payKey);
  if (!l || l.rental_key !== rentalKey) return false;
  q().delLink.run(payKey);
  invalidateRentRecon();
  return true;
}

/** GET /api/staff/finance/rent-recon?month= */
export async function rentReconRoute(staff, req, res, url) {
  if (!can(staff, 'finance.view')) throw new HttpError(403, 'no_section_access');
  const month = url.searchParams.get('month') || dayOf(Date.now()).slice(0, 7);
  const data = await rentRecon(month);
  const rows = data.rows.map((r) => ({ ...r, ...freeRights(staff, r.free) }));
  sendJson(res, 200, { ...data, rows, reasons: FREE_REASONS, canLink: can(staff, 'finance.view'), boss: isOwnerOrAdmin(staff) });
}

/** POST /api/staff/rent-free { key, reason, comment } */
export async function rentFreeRoute(staff, req, res) {
  if (!mayFree(staff)) throw new HttpError(403, 'no_section_access');
  const body = await readJson(req);
  const rental = rentalOf(body.key);
  if (!rental) throw new HttpError(404, 'not_found');
  const reason = String(body.reason || '');
  if (!FREE_REASONS.includes(reason)) throw new HttpError(400, 'bad_reason');
  const comment = String(body.comment || '').trim().slice(0, 300);
  if (reason === 'other' && !comment) throw new HttpError(400, 'need_comment');
  const old = q().free.get(rental.key);
  if (old?.approved_at && !isOwnerOrAdmin(staff)) throw new HttpError(409, 'already_free');
  const now = new Date().toISOString();
  // Владелец и админ — сразу «бесплатно»; остальные — ждёт подтверждения
  const boss = isOwnerOrAdmin(staff);
  q().putFree.run(rental.key, rental.plate, reason, comment || null, staff.email, byOf(staff), now, boss ? byOf(staff) : null, boss ? now : null);
  invalidateRentRecon();
  console.log(`Rent ${rental.key}: marked free (${reason}) by ${staff.email}${boss ? '' : ', waits for owner/admin'}`);
  sendJson(res, 200, { ok: true, approved: boss });
}

/** POST /api/staff/rent-free/approve { key } */
export async function rentFreeApproveRoute(staff, req, res) {
  if (!isOwnerOrAdmin(staff)) throw new HttpError(403, 'owner_or_admin_only');
  const body = await readJson(req);
  const f = q().free.get(String(body.key || ''));
  if (!f) throw new HttpError(404, 'not_found');
  if (!f.approved_at) q().approve.run(byOf(staff), new Date().toISOString(), f.rental_key);
  invalidateRentRecon();
  console.log(`Rent ${f.rental_key}: free mark approved by ${staff.email}`);
  sendJson(res, 200, { ok: true });
}

/** POST /api/staff/rent-free/remove { key } */
export async function rentFreeRemoveRoute(staff, req, res) {
  const body = await readJson(req);
  const f = q().free.get(String(body.key || ''));
  if (!f) throw new HttpError(404, 'not_found');
  if (!freeRights(staff, freeView(f)).canRemove) throw new HttpError(403, 'owner_or_admin_only');
  q().delFree.run(f.rental_key);
  invalidateRentRecon();
  console.log(`Rent ${f.rental_key}: free mark removed by ${staff.email}`);
  sendJson(res, 200, { ok: true });
}

/** POST /api/staff/rent-link { payKey, rentalKey } — rentalKey пусто: отвязать */
export async function rentLinkRoute(staff, req, res) {
  if (!can(staff, 'finance.view')) throw new HttpError(403, 'no_section_access');
  const body = await readJson(req);
  const payKey = String(body.payKey || '');
  if (!payOf(payKey, currentRates().rates)) throw new HttpError(404, 'not_found');
  if (!body.rentalKey) {
    q().delLink.run(payKey);
  } else {
    const rental = rentalOf(body.rentalKey);
    if (!rental) throw new HttpError(404, 'not_found');
    q().putLink.run(payKey, rental.key, staff.email, byOf(staff), new Date().toISOString());
  }
  invalidateRentRecon();
  console.log(`Payment ${payKey}: ${body.rentalKey ? `linked to rent ${body.rentalKey}` : 'unlinked'} by ${staff.email}`);
  sendJson(res, 200, { ok: true });
}
