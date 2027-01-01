/**
 * ============================================================================
 * Финансы — только просмотр, по отчётам рабочей группы WhatsApp
 * ============================================================================
 * Источник — журнал (сообщения от наблюдателя и из выгрузок), не WS: от WS
 * компания планирует отказаться. Деньги берём из строк отчётов:
 *   «Rent: 3,500 THB / 109 USDT»  — одна сумма в двух валютах (берём THB);
 *   «Received: 300 euro + 2,000 THB» — сумма двух (складываем);
 *   «Booking received: 20,000 RUB (7,400 THB)» — получены рубли, в скобках THB.
 * В отчёте на несколько машин цена бывает и «за одну», и «итого» — по каждой
 * статье берём наибольшую сумму сообщения (итог), чтобы не задвоить.
 * Повтор того же отчёта (исправленный) — считаем один раз, последний.
 * Всё переводим в баты: по курсу дня (open.er-api.com, раз в 12 часов), без
 * связи — по последнему курсу или примерному.
 * ============================================================================
 */

import * as db from './db.js';
import { twinText } from './plateTwins.js';
import { amountsIn, parseNumber, blockOf, moneyParts, parseMessage } from './journal/parse.js';
import { nearest } from './journal/words.js';
import { bookedAsRent } from './rentTwins.js';
import { sameText, lidPhones, timesheet } from './journal/journal.js';
import { staffRates, allStaff } from './access.js';
import { isSold, soldList } from './sold.js';
import { groupStatusByPlate } from './journal/reconcile.js';
import { getFleet, plateKey } from './fleet.js';
import { staffPhones } from './staffUsers.js';
import { cashbookMeta, cashbookRows, PURPOSE_GROUP } from './cashbook.js';
import { itPaymentsBetween } from './itSettings.js';
import { portalExpensesBetween, portalMoneyRows } from './operations.js';
import { earnedPrepaidRows } from './cashMoves.js';
import { keptPrepaidRows, cancelledReports, reportClosed } from './keptPrepay.js';
import { waysOf } from './moneyWays.js';
import { portalBookingForecast } from './opsRegistry.js';
import { withoutPaidRefund, withoutDeskIssue, sameDeposit, countedPortalRows, countedDeskRows, twinMap, twinDecision } from './moneyTwins.js';
import { canonKey } from './plateAlias.js';
import { investorPlateKeys, investorProfitByDay } from './investor.js';
import { savePlans } from './loanPlan.js';
import { separateIds, separateStamp } from './prepaySeparate.js';
import { replacedRows } from './moneyReplaced.js';
import { findDebts, debtAnswers, DEBT_DAYS } from './debts.js';
import { joinNote } from './expenseNote.js';
import { changeKind } from './changeGiven.js';
import { markLive, ratesOn, saveFxDay } from './fxDays.js';

const DAY_MS = 86400000;
const BANGKOK_MS = 7 * 3600000;
export const MONEY_KINDS = ['booking', 'issue', 'extension', 'payment', 'return', 'changed', 'pickup_task'];
// Отчёт считаем: не убран — или это бронь без номера машины, снятая отчётом об отмене (cancelReport.js): деньги по ней пришли
export const COUNTED = "(status != 'ignored' OR json_extract(data, '$.cancelledBy') IS NOT NULL)";

/* ---------------------------------------------------------------- Курсы */

// Примерные курсы (батов за единицу) — пока не получили настоящие
const FALLBACK_RATES = { THB: 1, USD: 33, USDT: 33, EUR: 38, GBP: 44, RUB: 0.37, AUD: 22 };
const RATES_URL = 'https://open.er-api.com/v6/latest/THB';
const RATES_MAX_AGE_MS = 12 * 3600000;
let ratesLoading = null;

function storedRates() {
  try {
    return JSON.parse(db.getSetting('fx_rates') || 'null');
  } catch {
    return null;
  }
}

/** Обновить курсы в фоне (не чаще раза в 12 часов); ответ портала не ждёт */
function refreshRates() {
  const saved = storedRates();
  if (ratesLoading || (saved && Date.now() - Date.parse(saved.fetchedAt) < RATES_MAX_AGE_MS)) return;
  ratesLoading = fetch(RATES_URL, { signal: AbortSignal.timeout(8000) })
    .then((r) => r.json())
    .then((data) => {
      if (data?.result !== 'success' || !data.rates) return;
      // В ответе — сколько единиц валюты за 1 бат; нам нужно наоборот
      const rates = { THB: 1 };
      for (const code of ['USD', 'EUR', 'GBP', 'RUB', 'AUD']) if (data.rates[code]) rates[code] = Math.round((1 / data.rates[code]) * 10000) / 10000;
      rates.USDT = rates.USD;
      db.setSetting('fx_rates', JSON.stringify({ fetchedAt: new Date().toISOString(), rates }));
    })
    .catch((err) => console.error('FX rates update failed:', err.message))
    .finally(() => { noteToday(); ratesLoading = null; });
}

/** Курс сегодняшнего дня — тот, что портал знает утром: записываем один раз, дальше за этот день он не меняется */
function noteToday() {
  const saved = storedRates();
  if (saved && Date.now() - Date.parse(saved.fetchedAt) < DAY_MS) saveFxDay(bangkokIso(Date.now()), saved.rates);
}
/** Раз в час: обновить курс и записать его за сегодня (fxDays.js), даже если «Финансы» никто не открывал */
export function keepRates() {
  refreshRates();
  if (!ratesLoading) noteToday();
}

/** Сегодняшний курс. В расчётах по отчётам и записям его сам заменяет курс дня оплаты (ratesOn) */
export function currentRates() {
  const saved = storedRates();
  return saved ? { rates: markLive({ ...FALLBACK_RATES, ...saved.rates }), at: saved.fetchedAt, approximate: false }
    : { rates: markLive({ ...FALLBACK_RATES }), at: null, approximate: true };
}

/* ------------------------------------------------- Деньги из строки отчёта */

const round = (n) => Math.round(n);

/**
 * Строка «Rent: 3,500 THB / 109 USDT + 500 THB» → { thb, cash: [{ currency, amount }] }.
 * cash — в какой валюте деньги физически (для кассы): у «a / b» — бат, если он
 * есть; у «X (Y THB)» — первая сумма.
 */
export function valueOf(line, rates) {
  const body = line.includes(':') ? line.slice(line.indexOf(':') + 1) : line;
  let thb = 0;
  const cash = [];
  for (const part of body.split('+')) {
    const amounts = amountsIn(part);
    if (!amounts.length) continue;
    const thbAlt = amounts.find((a) => a.currency === 'THB');
    const physical = part.includes('(') ? amounts[0] : thbAlt || amounts[0];
    thb += thbAlt ? thbAlt.amount : physical.amount * (rates[physical.currency] || 0);
    cash.push({ currency: physical.currency, amount: physical.amount });
  }
  return { thb: round(thb), cash };
}

/** Наличная часть строки, где часть денег перевели: { thb, cash } — в той же оценке, что вся строка; не вперемешку — null */
function cashPart(item, rates) {
  const parts = moneyParts(item.text);
  if (!parts) return null;
  const value = (list) => list.reduce((s, p) => s + valueOf(p.text, rates).thb, 0);
  const hand = parts.filter((p) => p.cash);
  const all = value(parts);
  return { thb: all > 0 ? item.thb * (value(hand) / all) : item.thb, cash: hand.flatMap((p) => valueOf(p.text, rates).cash), by: hand.map((p) => receiverOf(p.text)).find(Boolean) || null };
}

// Статьи: начислено клиенту (выручка), получено, депозиты, возвраты, ожидается
const REVENUE_KINDS = new Set(['issue', 'extension', 'payment', 'changed']);
const IN_KEYS = ['booking_received', 'received', 'extra_received'];
const OUT_KEYS = ['returned', 'return_deposit'];

/**
 * Кто принял деньги: «… in cash by @~Weerapap», «by Nick», «transferred to @Alexey».
 * Имя — упоминание (@…) или одно слово после «by». Обрывки фраз не берём.
 */
// Слова-действия и прочее, что стоит после «to» и «by», но не имя: «(to collect)», «to recieve», «by transfer»
const NOT_NAME = ['cash', 'bank', 'transfer', 'transferring', 'the', 'customer', 'customers', 'client', 'clients', 'hotel', 'office', 'thb', 'usd', 'usdt', 'rub', 'eur', 'gbp', 'all', 'him', 'her', 'me', 'us', 'them', 'you', 'our', 'my', 'his',
  'collect', 'collected', 'receive', 'received', 'pay', 'paid', 'payment', 'return', 'returned', 'refund', 'refunded', 'deduct', 'deposit', 'rent', 'be', 'get', 'give', 'given', 'take', 'taken', 'send', 'sent', 'bring', 'pick', 'pickup',
  'deliver', 'delivery', 'check', 'confirm', 'book', 'booking', 'change', 'exchange', 'add', 'cover', 'extend', 'extension', 'account', 'card', 'wallet', 'accountant', 'accounting', 'owner', 'phone', 'mistake', 'tomorrow', 'today', 'now', 'later'];
const notName = (w) => { const x = w.toLowerCase(); return NOT_NAME.includes(x) || (x.length >= 6 && Boolean(nearest(x, NOT_NAME.filter((n) => n.length >= 6)))); };
export function receiverOf(text) {
  const re = /\b(by|to)\s+(@[\u2068]?~?[^\n)(+,@\u2069]+?|[A-Za-z\u0E00-\u0E7F\u0400-\u04FF]{2,20}\b)(?=[\u2069]?\s*(?:\)|\+|,|$|\n|\.(?:\s|$)| (?:usdt|thb|usd|rub|eur|gbp|bank|wallet|account|card|by|in)\b))/gi;
  let company = null;
  for (const m of text.matchAll(re)) {
    const around = text.slice(Math.max(0, m.index - 60), m.index + m[0].length);
    if (!/(received|cash|transfer|paid)/i.test(around)) continue;
    // «by» — кто принял; «to» — только перевод, и в той же строке («transferred to …»): «(to collect)» под «by transfer» — не человек
    if (m[1].toLowerCase() === 'to' && !/transf\w*[^\n(),;]{0,40}$/i.test(text.slice(Math.max(0, m.index - 60), m.index))) continue;
    // «@Alexey Russian bank» — хвост про счёт к имени не относится
    const name = m[2].replace(/[^\p{L}\p{N}\s.'-]/gu, '').replace(/\s+(russian|thai|usdt|thb|rub|usd|bank|wallet|account|card)\b.*$/i, '').trim();
    if (!m[2].startsWith('@') && notName(name)) continue;
    if (name.length < 2 || name.length > 40) continue;
    // «Booking received … (transferred to company account)», ниже «Received: … (all in cash by @…)» — приняли люди, а не счёт
    if (/^compan|^компани/i.test(name)) { company ||= name; continue; }
    return name;
  }
  return company;
}

/* ------------------------------------------- Баты из самого отчёта (решение 22.12) */

// Строки, из которых складывается итог отчёта: «Rent: 38,920 thb/ 107,420 rub» + «Delivery: 500 thb/ 1,380 rub»
const PART_KEYS = ['rent', 'rent_delivery', 'delivery', 'extension', 'pickup_fee', 'helmet_fee', 'box', 'child_seat', 'overtime', 'fuel_fee'];
const bodyOf = (line) => (line.includes(':') ? line.slice(line.indexOf(':') + 1) : line);

/**
 * «Total: 108,800 rub (transferred…)» без бат, а в строках выше суммы есть и в батах, и в рублях: доход — в батах
 * по курсу самого отчёта (39 420 ฿), а не рубли по курсу дня (44 902 ฿). Рубли строк сходятся с итогом (±1%) —
 * баты строк как есть. Иначе (оплата части, опечатка «107,420 run») — сумма × курс отчёта (баты ÷ рубли строк,
 * где указаны обе валюты); курс отчёта дальше 30% от курса дня — не верим, считаем как раньше
 */
export function thbFromReport(items, item, rates = {}) {
  const total = amountsIn(bodyOf(item.text || ''));
  if (total.length !== 1 || total[0].currency === 'THB') return null;
  const { currency, amount } = total[0];
  const pairs = (keys) => items.filter((it) => it !== item && keys.includes(it.key)).map((it) => {
    const a = amountsIn(bodyOf(it.text || ''));
    const t = a.find((x) => x.currency === 'THB');
    const f = a.find((x) => x.currency === currency);
    return t && f ? { thb: t.amount, foreign: f.amount } : null;
  }).filter(Boolean);
  const sumOf = (list) => list.reduce((acc, x) => ({ thb: acc.thb + x.thb, foreign: acc.foreign + x.foreign }), { thb: 0, foreign: 0 });
  // Итог — аренда с доставкой и допами; бывает, что и с залогом
  for (const keys of [PART_KEYS, [...PART_KEYS, 'deposit']]) {
    const sum = sumOf(pairs(keys));
    if (sum.foreign && Math.abs(sum.foreign - amount) <= amount * 0.01) return sum.thb;
  }
  const all = sumOf(pairs([...PART_KEYS, 'deposit']));
  if (!all.foreign) return null;
  const rate = all.thb / all.foreign;
  const day = rates[currency];
  if (day && Math.abs(rate - day) > day * 0.3) return null;
  return amount * rate;
}

/* ------------------------------------------- Повтор предоплаты на другой машине (решение 22.12) */

// Клиента перенесли на другую машину, и менеджер прислал новый отчёт о брони с той же оплатой (тот же контакт,
// тот же итог): второй раз в доход не идёт. Сам отчёт остаётся — бронь на новой машине в силе.
// Перенос — когда новый отчёт пришёл позже (2 часа и больше) или первую бронь уже отменили; два отчёта подряд
// с той же оплатой — скорее две машины одному клиенту (обе предоплаты в доходе, Аналитик спросит).
// Сроки броней должны пересекаться: две брони подряд (1–14.12 и 15–28.12) с одинаковой предоплатой — разные деньги
const MOVE_BACK_MS = 30 * DAY_MS;
const MOVE_GAP_MS = 2 * 3600 * 1000;
// Первую бронь закрыли как перенос («Бронь перенесена на #…») — значит, второй отчёт был о той же предоплате.
// Отказ клиента, «не пришёл» и другие причины — не перенос: вторая бронь живая, её деньги остаются
let cancelledQ = null;
const firstMoved = (id) => {
  try {
    cancelledQ ||= db.raw.prepare(`SELECT 1 FROM booking_cancels WHERE ref_key LIKE 'group:' || ? || ':%'
      AND (comment LIKE '%еренесен%' OR comment LIKE '%moved%') LIMIT 1`);
    return Boolean(cancelledQ.get(String(id)));
  } catch { return false; }
};
// Сотрудник ответил «клиенту нужны обе машины» или владелец отменил снятие брони — две брони, деньги обе
// (prepaySeparate.js)
let prepayCache = { at: 0, map: new Map(), stamp: -1 };
const isoDay = (v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? String(v).slice(0, 10) : null);
const crosses = (x, y) => Boolean(x.from && x.to && y.from && y.to && x.from <= y.to && y.from <= x.to);
const phoneKey = (s) => { const d = String(s || '').replace(/\D/g, ''); return d.length >= 8 ? d.slice(-9) : null; };
const paidKey = (fields) => {
  for (const it of fields.money || []) {
    if (!['total', 'booking_received'].includes(it.key)) continue;
    if (it.key === 'total' && !/received|cash|transfer|paid/i.test(it.text || '')) continue;
    const a = amountsIn(bodyOf(it.text || ''));
    if (a.length) return a.map((x) => `${x.amount}${x.currency}`).sort().join('+');
  }
  return null;
};

/** Отчёт о брони — повтор предоплаты из отчёта по другой машине: id первого отчёта или null */
export function prepayRepeatOf(id, now = Date.now()) {
  if (now - prepayCache.at > 30000 || prepayCache.stamp !== separateStamp()) {
    const map = new Map();
    const seen = new Map();
    // Вся история, без окна: иначе первый отчёт старой пары «выпадает» и её повтор снова идёт в доход
    const rows = db.raw.prepare(`SELECT id, ts, data FROM wa_messages WHERE source = 'live' AND kind = 'booking' AND status != 'ignored'
      AND repeat_of IS NULL ORDER BY ts, id`).all();
    const stamp = separateStamp();
    const separate = separateIds();
    for (const r of rows) {
      let data;
      try { data = JSON.parse(r.data || '{}'); } catch { continue; }
      const f = data.fields || {};
      const phone = phoneKey(f.contact);
      const paid = paidKey(f);
      if (!phone || !paid) continue;
      const plates = [...new Set((data.plates || []).filter((p) => p.role !== 'mention' && p.role !== 'from').map((p) => plateKey(p.plate)))].sort().join(',');
      const key = `${phone}|${paid}`;
      const first = seen.get(key);
      const at = Date.parse(r.ts);
      const main = (data.plates || []).find((p) => p.role !== 'mention' && p.role !== 'from') || null;
      const span = { from: isoDay(f.from), to: isoDay(f.to) || isoDay(f.from) };
      if (first && at - first.at <= MOVE_BACK_MS && plates && first.plates !== plates && crosses(first, span)) {
        map.set(r.id, { id: r.id, of: first.id, at: r.ts, plate: main?.plate || null, model: main?.model || null, from: span.from, to: span.to,
          ofFrom: first.from, later: at - first.at >= MOVE_GAP_MS });
      } else seen.set(key, { id: r.id, at, plates, ...span });
    }
    for (const k of separate) map.delete(k);
    prepayCache = { at: now, map, stamp };
  }
  const hit = id ? prepayCache.map.get(id) : null;
  return hit && (hit.later || firstMoved(hit.of)) ? hit.of : null;
}

/** Все повторы предоплаты на другой машине: [{ id, of, at, plate, model, from, to, ofFrom, later }] (Аналитик закрывает бронь по первому) */
export function prepayRepeatPairs(now = Date.now()) {
  prepayRepeatOf('-', now);
  return [...prepayCache.map.values()];
}
export const resetPrepayRepeats = () => { prepayCache = { at: 0, map: new Map(), stamp: -1 }; };

/* ------------------------------------------- Замена повторяет оплату выдачи (решение владельца 25.12) */

const SWAP_BACK_MS = 14 * DAY_MS;
let swapQ = null;
const sameLine = (a, b) => a > 0 && b > 0 && Math.abs(a - b) <= b * 0.05;

/**
 * Выдали мотоцикл, на другой день клиент пересел, и в отчёте о замене — вся оплата ещё раз («Rent: 300 usd + 11,800 thb /
 * Delivery: 500 thb / Helmet: 800 thb / Received: 800 usd + 13,100 thb»). Строки, равные строкам выдачи прежней машины
 * (±5 %), уже посчитаны; новое — только шлем. Приход — без того, что получили при выдаче.
 * Меняет заказы отчёта; → { of, revenueAll, moneyIn, inItems, cashIn } или null (аренда в отчётах разная).
 */
function swapRepeat(row, data, { orders, moneyIn, inItems, cashIn }, rates) {
  const from = [...new Set((data.plates || []).filter((p) => p.role === 'from').map((p) => p.plate))];
  if (!from.length || orders.length !== 1) return null;
  swapQ ||= db.raw.prepare(`SELECT m.id, m.ts, m.kind, m.author, m.author_name, m.text, m.data FROM wa_messages m
    JOIN wa_message_plates p ON p.message_id = m.id AND p.role != 'mention' AND p.role != 'from'
    WHERE p.plate = ? AND m.kind = 'issue' AND m.status != 'ignored' AND m.ts < ? AND m.ts >= ? ORDER BY m.ts DESC LIMIT 1`);
  const at = row.ts ? Date.parse(row.ts) : row.at;
  const base = from.map((p) => swapQ.get(p, new Date(at).toISOString(), new Date(at - SWAP_BACK_MS).toISOString())).filter(Boolean)[0];
  if (!base) return null;
  const was = moneyOf(base, rates);
  const [o] = orders;
  const main = Math.max(was.keys.rent || 0, was.keys.rent_delivery || 0);
  if (!(o.rent > 0) || !sameLine(o.rent, main)) return null;
  const revenueAll = o.revenue;
  const all = o.revenue + o.deposit;
  const keysAll = Object.fromEntries(Object.entries(o.byKey).map(([k, v]) => [k, v.thb]));
  const seen = ['delivery', 'pickup_fee', 'helmet_fee', 'box', 'child_seat', 'overtime', 'fuel_fee'].filter((k) => sameLine(o.byKey[k]?.thb, was.keys[k]));
  o.rent = 0;
  o.extras = Math.max(0, o.extras - seen.reduce((s, k) => s + o.byKey[k].thb, 0));
  o.revenue = o.extras;
  if (sameLine(o.deposit, was.deposit)) { o.deposit = 0; seen.push('deposit'); }
  for (const k of ['rent', 'rent_delivery', ...seen]) delete o.byKey[k];
  // «Received» — вся оплата вместе с прежней: новое — остальное
  const whole = moneyIn > 0 && moneyIn + o.debt >= (all || revenueAll) * 0.95 && moneyIn >= was.moneyIn;
  if (!whole) return { of: base.id, revenueAll, keysAll, moneyIn, inItems, cashIn };
  const before = new Map();
  for (const c of was.inCash) before.set(c.currency, (before.get(c.currency) || 0) + c.amount);
  const items = inItems.map((i) => ({ ...i, cash: i.cash.map((c) => {
    const x = Math.min(c.amount, before.get(c.currency) || 0);
    before.set(c.currency, (before.get(c.currency) || 0) - x);
    return { ...c, amount: c.amount - x };
  }).filter((c) => c.amount > 0) }));
  return { of: base.id, revenueAll, keysAll, moneyIn: moneyIn - was.moneyIn, inItems: items, cashIn: Math.max(0, cashIn - was.cashIn) };
}

const spanDays = (from, to) => (from && to && to >= from ? Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1 : 0);

/**
 * «Left amount: 7,800 thb + 200 usd (received in cash by @…)» — остаток уже получен этой же строкой: это оплата,
 * а не долг (решение владельца 24.12). «to be received», «not received», «to collect» — ещё не получен
 */
const LEFT_PAID = /\b(received|paid)\b/i;
const LEFT_WAITS = /\b(not|isn'?t|will|to be|when|once|after|later|until|before|to collect|to receive)\b/i;
const leftPaid = (item) => Boolean(item && item.key === 'left' && LEFT_PAID.test(item.text) && !LEFT_WAITS.test(item.text));

/**
 * Остаток уже получен, хотя строка названа «Left amount» (решение владельца 27.12):
 * — «Received 600 euro» выше, а ниже — из чего они: «Rent left amount: 200 euro», «Deposit: 400 euro»;
 * — под остатком «Received by @… 209 thb + 300 usd (cash)»
 */
function leftInside(byKey, items, left) {
  if (items.some((i) => i.idx > left.idx && i.key === 'other' && /^received by\b/i.test(String(i.text || '').trim()))) return true;
  const got = byKey.received;
  const dep = byKey.deposit;
  const parts = left.thb + (dep?.thb || 0);
  return Boolean(got && dep && got.idx < left.idx && got.idx < dep.idx && Math.abs(got.thb - parts) <= parts * 0.03);
}

// Те же строки без двоеточия («Received 12,500 thb(cash)», «Left amount 550 thb + deposit») разбор кладёт в «прочее»
const PLAIN_KEYS = [['received', /^received\s+[~≈]?\d/i], ['left', /^left amount\s+[~≈]?\d/i], ['total', /^total\s+[~≈]?\d/i]];
const plainKey = (item) => (item.key === 'other' && PLAIN_KEYS.find(([, re]) => re.test(String(item.text || '').trim()))?.[0]) || item.key;

const IN_LABEL = { delivery: /deliver/i, pickup_fee: /pick/i, helmet_fee: /helmet/i, box: /\bbox/i, child_seat: /seat/i };

/**
 * Деньги обещаны, а не получены: «Total: 7,430 thb + 200 usd (customer will pay in cash)», «(to collect)», «will transfer»,
 * «No booking payments received». Слова cash и transfer в таком итоге — чем заплатят, а не приход
 */
const PROMISED = /\bwill (?:pay|transfer|be paid|give)\b|(?<!need )\bto collect\b|\bto be (?:paid|received|collected)\b|\bnot (?:yet )?(?:been )?(?:paid|received)\b|\bno (?:booking )?payments? received\b/i;
const ALL_PAID = /\ball (?:booking )?payments? (?:already )?received\b/i;
/** Итог отчёта ещё не оплачен: в самой строке, а у брони — и ниже в отчёте */
const totalPromised = (item, booking, text) => PROMISED.test(item.text) || (booking && PROMISED.test(text) && !ALL_PAID.test(text));

/**
 * Строки денег одного заказа отчёта: по каждой статье — наибольшая сумма (итог), в батах; долг — что осталось заплатить.
 * booking — отчёт о брони, text — весь отчёт: строка об оплате бывает отдельно от итога.
 * all — строки всего отчёта: по ним курс, когда общий итог на две машины только в чужой валюте
 */
function orderMoney(items, rates, { booking = false, text = '', all = items } = {}) {
  const byKey = {};
  // Итог только в чужой валюте, а в строках есть баты — баты из отчёта
  for (const item of items) {
    if (!['total', 'booking_received', 'received'].includes(item.key)) continue;
    const thb = thbFromReport(all, item, rates);
    if (thb) item.value = { ...item.value, thb: round(thb) };
  }
  for (const item of items) {
    const v = item.value;
    if (!v.thb) continue;
    const prev = byKey[item.key];
    if (!prev || v.thb > prev.thb) byKey[item.key] = { ...v, key: item.key, idx: item.idx, text: item.text || '', cash: v.cash, isCash: Boolean(item.cash), transfer: Boolean(item.transfer) };
  }
  // Долг клиента: «Left amount / To collect». Если ниже в отчёте «Received» — это оплата этого остатка
  const settled = leftPaid(byKey.left);
  const debtBase = settled ? null : byKey.left || byKey.to_receive || null;
  const paidAfterOf = (base) => items.filter((i) => i.idx > base.idx && (i.key === 'received' || i.key === 'extra_received')).reduce((s, i) => s + i.value.thb, 0);
  let debt = 0;
  if (debtBase && !leftInside(byKey, items, debtBase)) {
    const paidAfter = paidAfterOf(debtBase);
    debt = paidAfter >= debtBase.thb * 0.95 ? 0 : debtBase.thb - paidAfter;
  }
  const sum = (keys) => keys.reduce((s, k) => s + (byKey[k]?.thb || 0), 0);
  // Статьи как в кассе: «Оплата за аренду» (аренда, продление) и «доп. услуги»
  // (доставка, шлемы, детское кресло, бокс, топливо, переработка). «Rent + delivery» — в аренду.
  const rent = Math.max(byKey.rent?.thb || 0, byKey.rent_delivery?.thb || 0) + (byKey.extension?.thb || 0);
  // «Rent + deliver + box: 181 usdt» — доставка и бокс уже в этой сумме, отдельные строки её только расшифровывают
  // Но «Rent: 14 170 / Delivery: 800 / Rent + delivery: 304 usd» — это остаток: он меньше цены аренды, доставка в неё не входит (решение 27.12)
  const joint = (byKey.rent_delivery?.thb || 0) >= (byKey.rent?.thb || 0) ? byKey.rent_delivery : null;
  const label = /^[^:\d]*/.exec((joint || byKey.rent)?.text || '')?.[0] || '';
  const inRent = (k) => (k === 'delivery' && Boolean(joint)) || (label.includes('+') && Boolean(IN_LABEL[k]?.test(label)));
  const extras = sum(['delivery', 'pickup_fee', 'helmet_fee', 'box', 'child_seat', 'overtime', 'fuel_fee'].filter((k) => !inRent(k)));
  // Получено: «received / booking received / extra»; если их нет — «Total: … (received …)», но не «(will pay in cash)»
  let inItems = IN_KEYS.map((k) => byKey[k]).filter(Boolean);
  if (!sum(IN_KEYS) && byKey.total && /received|cash|transfer|paid/i.test(byKey.total.text) && !totalPromised(byKey.total, booking, text)) inItems = [byKey.total];
  // Остаток получен в своей строке — тоже приход (если эти деньги не названы ещё раз строкой «Received» ниже)
  if (settled && !inItems.includes(byKey.total) && paidAfterOf(byKey.left) < byKey.left.thb * 0.95) inItems = [...inItems, byKey.left];
  return { byKey, debtBase, debt, rent, extras, inItems, leftPaid: settled ? byKey.left.thb : 0 };
}

/**
 * Заказы отчёта: обычно один. Вторая машина под чертой со своими деньгами (money[].plate, а номера нет — money[].order,
 * parse.js) — отдельный заказ; если у первой машины денег нет, оплата одна на всех — заказ один
 */
function ordersOf(fields, items) {
  const map = new Map();
  for (const item of items) {
    const key = item.plate || (item.order ? `#${item.order}` : '');
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  }
  if (map.size < 2 || !map.has('')) return [{ plate: null, items }];
  return [...map].map(([key, list]) => {
    const n = key.startsWith('#') ? Number(key.slice(1)) : null;
    const block = n ? (fields.blocks || []).find((b) => b.own && b.order === n) || null : key ? blockOf(fields, key) : null;
    return { plate: n ? null : key || null, order: n, items: list, block, model: block?.model || null };
  });
}

/**
 * Строки на все машины отчёта сразу («Total: 135,140 rub», «Deposit … (for both cars)», «Received …»): приход, долг и
 * залог раздаём заказам. Сначала оплачены машины, которые выдали сейчас; что сверх них — предоплата за ту, что выдадут
 * позже (o.ahead), выручкой она станет в день её выдачи (решение владельца 27.12). Меняет заказы
 */
function shareJoint(joint, orders, { hasRevenue, issue }) {
  const now = orders.filter((o) => !o.booked);
  const next = orders.filter((o) => o.booked);
  const first = now[0] || orders[0];
  // Доставка и допы на весь отчёт — у первой машины
  if (joint.extras) {
    first.charge += joint.extras;
    if (hasRevenue) { first.extras += joint.extras; first.revenue += joint.extras; }
  }
  // Залог на все машины: выдали не все — берём залог выданной, пока в «Received» не названа вся общая сумма
  const dep = issue ? joint.byKey.deposit : null;
  if (dep) {
    const own = now.reduce((s, o) => s + o.deposit, 0);
    const named = amountsIn(dep.text || '');
    const whole = joint.inItems.some((i) => i.cash.some((c) => named.some((a) => a.currency === c.currency && a.amount === c.amount)));
    if (!own) first.deposit = dep.thb;
    else if (!next.length) for (const o of now) o.deposit = (dep.thb * o.deposit) / own;
    else if (whole) first.deposit += dep.thb - own;
    if (!own || (next.length && whole)) first.depCur = dep.cash;
    if (own && !next.length) for (const o of now) o.depCur = o === first ? dep.cash : [];
  }
  const sum = (list, f) => list.reduce((s, o) => s + (f(o) || 0), 0);
  const due = sum(now, (o) => o.revenue);
  const nextDue = sum(next, (o) => o.charge - o.ahead);
  let ahead = 0;
  if (nextDue > 0 && joint.moneyIn > 0) {
    const free = Math.max(0, joint.moneyIn + sum(now, (o) => o.moneyIn) - sum(now, (o) => o.deposit) - due);
    // Разница до 10 % — это курс, а не недоплата
    ahead = Math.min(nextDue, Math.max(0, nextDue - joint.debt), free >= nextDue * 0.9 ? nextDue : free);
  }
  for (const o of next) {
    const part = nextDue > 0 ? (ahead * (o.charge - o.ahead)) / nextDue : 0;
    o.ahead += part;
    o.moneyIn += part;
  }
  // Чего не хватает за будущую машину — ещё не долг: её отдадут, когда клиент заплатит
  const debt = Math.max(0, joint.debt - nextDue);
  const weight = (o) => (issue ? o.revenue + o.deposit : o.charge);
  const all = sum(now, weight);
  for (const o of now) {
    const part = all > 0 ? weight(o) / all : o === first ? 1 : 0;
    o.moneyIn += (joint.moneyIn - ahead) * part;
    o.debt += debt * part;
  }
}

/**
 * Доли машин в деньгах отчёта: [{ plate, revenue, rent, deposit, moneyIn, debt }] или null — поровну, как раньше.
 *   — два заказа: деньги каждого — его машине (машины первого заказа — поровну);
 *   — та же аренда с пересадкой (block.same): аренда — по дням, доставка и допы — первой машине,
 *     залог — последней (с ней его и вернут).
 */
function sharesOf(orders, fields, plates) {
  // Машина без номера («Forza300», номер ещё не написали) в долях не участвует: её деньги пока у остальных
  const same = (fields.blocks || []).filter((b) => b.same && b.plate);
  if (orders.length === 1 && same.length && plates[0]) {
    const o = orders[0];
    // «Total: 31 days» — весь срок, а не дни первой машины
    const span = spanDays(fields.from, fields.to);
    const said = Number(fields.days) || 0;
    const list = [{ plate: plates[0].plate, days: said && (!span || Math.abs(said - span) <= 1) ? said : span },
      ...same.map((b) => ({ plate: b.plate, days: Number(b.days) || spanDays(b.from, b.to) }))]
      // Клиент возвращается на ту же машину — её дни вместе
      .reduce((out, x) => {
        const at = out.find((y) => y.plate === x.plate);
        if (at) at.days = at.days && x.days ? at.days + x.days : 0; else out.push(x);
        return out;
      }, []);
    const days = list.reduce((s, x) => s + x.days, 0);
    if (!days || list.some((x) => !x.days)) return null;
    const revenue = o.revenue;
    // Залог в валюте по курсу чуть больше записанного в батах — всё сверх аренды и допов считаем залогом
    const depIn = o.deposit ? Math.max(0, o.moneyIn - revenue + o.debt) : 0;
    let left = o.rent;
    const end = same.at(-1).plate;
    return list.map((x, i) => {
      const last = i === list.length - 1;
      const rent = last ? left : round((o.rent * x.days) / days);
      left -= rent;
      const rev = rent + (i ? 0 : o.extras);
      const part = revenue > 0 ? rev / revenue : i ? 0 : 1;
      return { plate: x.plate, revenue: rev, rent, deposit: x.plate === end ? o.deposit : 0, moneyIn: (o.moneyIn - depIn) * part + (x.plate === end ? depIn : 0), debt: o.debt * part };
    });
  }
  if (orders.length < 2) return null;
  const own = new Set(orders.map((o) => o.plate).filter(Boolean));
  const firsts = plates.filter((p) => !own.has(p.plate));
  return orders.flatMap((o) => {
    // Заказ, у которого номер ещё не написали, чужой машине не достаётся: его деньги — только в итоге отчёта
    if (o.order) return [];
    const list = o.plate ? [{ plate: o.plate }] : firsts;
    return list.map((p) => ({ plate: p.plate, revenue: o.revenue / list.length, rent: o.rent / list.length, deposit: o.deposit / list.length, moneyIn: o.moneyIn / list.length, debt: o.debt / list.length }));
  });
}

/** Доля машины в деньгах отчёта: выручка (из неё аренда), залог, пришло, долг. Без разбивки в отчёте — поровну между машинами */
export function shareOf(m, plate) {
  const none = { plate, revenue: 0, rent: 0, deposit: 0, moneyIn: 0, debt: 0 };
  if (m.shares) return m.shares.find((x) => x.plate === plate) || none;
  const n = Math.max(1, m.plates.length);
  return { plate, revenue: m.revenue / n, rent: (m.rent || 0) / n, deposit: m.deposit / n, moneyIn: m.moneyIn / n, debt: m.debt / n };
}
/** Машины, которым идут деньги отчёта (с той, на которую клиент пересядет позже) */
export const moneyPlates = (m) => (m.shares ? m.shares.map((x) => x.plate) : m.plates.map((p) => p.plate));

/**
 * Деньги одного сообщения: по каждой статье — наибольшая сумма (итог), в батах; второй заказ под чертой — отдельно.
 * Валюта — по курсу дня отчёта (fxDays.js); курс, который назвали сами (не currentRates), — как есть
 */
export function moneyOf(row, anyRates) {
  const rates = ratesOn(row.ts || row.at, anyRates);
  const data = JSON.parse(row.data || '{}');
  const fields = data.fields || {};
  const items = (fields.money || []).map((item, idx) => ({ ...item, key: plainKey(item), idx, value: valueOf(item.text || '', rates) }));
  const plates = (data.plates || []).filter((p) => p.role !== 'mention' && p.role !== 'from' && p.role !== 'later').map((p) => {
    // У второй машины отчёта свои дни (для загрузки парка)
    const block = blockOf(fields, p.plate);
    const own = block?.from && block.to ? block : null;
    return { plate: p.plate, model: p.model, ...(own ? { from: own.from, to: own.to } : {}) };
  });
  const hasRevenue = REVENUE_KINDS.has(row.kind);
  const tomorrow = row.ts || row.at ? bangkokIso((row.ts ? Date.parse(row.ts) : row.at) + DAY_MS) : null;
  const issue = row.kind === 'issue' || row.kind === 'changed';
  const read = (list) => {
    const x = orderMoney(list, rates, { booking: row.kind === 'booking', text: row.text || '', all: items });
    x.moneyIn = x.inItems.reduce((s, i) => s + i.thb, 0);
    if (['issue', 'booking', 'changed', 'extension', 'payment'].includes(row.kind) && x.byKey.deposit_received) {
      x.moneyIn += x.byKey.deposit_received.thb;
      x.inItems.push(x.byKey.deposit_received);
    }
    return x;
  };
  const common = items.filter((i) => i.common);
  const orders = ordersOf(fields, items.filter((i) => !i.common)).map((o) => {
    const x = { ...o, ...read(o.items) };
    // Вторую машину выдадут позже («Hyundai Staria 04.01–12.01» в отчёте о выдаче 26.12): пока это бронь — ни выручки, ни залога,
    // ни долга. Что за неё уже заплатили — предоплата, даже если заплатили всё (решение владельца 27.12)
    x.charge = x.rent + x.extras;
    x.ahead = 0;
    const later = Boolean((o.plate || o.order) && o.block?.from && tomorrow && o.block.from > tomorrow);
    const booked = later && (row.kind === 'issue' || x.moneyIn < x.charge * 0.95);
    if (!hasRevenue || booked) { x.rent = 0; x.extras = 0; }
    if (booked) x.debt = 0;
    x.booked = booked && row.kind !== 'booking';
    if (x.booked) x.ahead = Math.min(x.moneyIn, x.charge);
    x.revenue = x.rent + x.extras;
    x.deposit = issue && !booked ? x.byKey.deposit?.thb || 0 : 0;
    x.depCur = x.deposit > 0 ? x.byKey.deposit?.cash || [] : [];
    return x;
  });
  const joint = common.length ? read(common) : null;
  if (joint) shareJoint(joint, orders, { hasRevenue, issue });
  const total = (f) => orders.reduce((s, o) => s + (f(o) || 0), 0);
  // Названное в отчёте — без заказов на потом; общие строки — без «Rent» и «Deposit», они уже есть у машин
  const named = orders.some((o) => o.booked) ? orders.filter((o) => !o.booked) : orders;
  const jointKeys = joint ? Object.fromEntries(Object.entries(joint.byKey).filter(([k]) => !(['rent', 'rent_delivery', 'deposit'].includes(k) && named.some((o) => o.byKey[k])) && !(k === 'total' && named.length < orders.length))) : {};
  const keySum = (k) => named.reduce((s, o) => s + (o.byKey[k]?.thb || 0), 0) + (jointKeys[k]?.thb || 0);
  let inItems = [...orders.flatMap((o) => o.inItems), ...(joint?.inItems || [])];
  let moneyIn = total((o) => o.moneyIn);
  // Наличными: строки с пометкой «cash»; без пометок — весь приход, если в отчёте наличные и нет перевода
  const cashLike = inItems.some((i) => i.isCash) || /\bcash\b/i.test(row.text);
  const transferLike = inItems.some((i) => i.transfer) || /transfer|bank|wallet/i.test(row.text);
  // «108,140 rub (transferred) + 500 usd (in cash)» — наличные только вторая часть (решение владельца 27.12)
  const handed = inItems.filter((i) => i.isCash).map((i) => ({ i, coins: cashPart(i, rates) }));
  let cashIn = handed.reduce((s, { i, coins }) => s + (coins ? coins.thb : i.thb), 0);
  const mixed = handed.some((h) => h.coins);
  if (!cashIn && cashLike && !transferLike) cashIn = moneyIn;
  // Клиент пересел, и в отчёте о замене ещё раз названа вся оплата выдачи: считаем только новое
  const swap = row.kind === 'changed' && row.id ? swapRepeat(row, data, { orders, moneyIn, inItems, cashIn }, rates) : null;
  const outItems = orders.map((o) => OUT_KEYS.map((k) => o.byKey[k]).filter(Boolean).sort((a, b) => b.thb - a.thb)[0]).filter(Boolean);
  const outItem = outItems[0];
  // Повтор предоплаты на другой машине: те же деньги уже пришли с первым отчётом
  const repeatOf = row.kind === 'booking' && row.id ? prepayRepeatOf(row.id) : null;
  if (repeatOf) {
    moneyIn = 0;
    inItems = [];
    cashIn = 0;
  }
  const debtNote = [...orders, ...(joint ? [joint] : [])].map((o) => (o.debtBase ? /\(([^)]{3,80})\)/.exec(o.debtBase.text)?.[1]?.trim() : null)).find(Boolean) || null;
  if (swap) ({ moneyIn, inItems, cashIn } = swap);
  const shares = repeatOf ? null : sharesOf(orders, fields, plates);
  // Весь приход отчёта о брони — предоплата, даже если строка названа «Total … (received)», а не «Booking received»
  const booked = row.kind === 'booking' && !repeatOf ? Math.max(keySum('booking_received'), moneyIn - keySum('deposit_received')) : keySum('booking_received');
  return {
    prepayRepeatOf: repeatOf || undefined,
    ...(row.kind === 'changed' ? { fromPlates: (data.plates || []).filter((p) => p.role === 'from').map((p) => p.plate) } : {}),
    // revenueAll, keysAll — всё, что названо в отчёте о замене (сверить с записями бухгалтера, moneyTwins.js)
    ...(swap ? { swapOf: swap.of, revenueAll: swap.revenueAll, keysAll: swap.keysAll } : {}),
    revenue: total((o) => o.revenue),
    rent: total((o) => o.rent),
    extras: total((o) => o.extras),
    moneyIn,
    inCash: inItems.flatMap((i) => i.cash),
    // Что именно отдали в руки, если часть денег перевели
    // и кто это взял: «108,140 rub (transferred to @А) + 500 usd (in cash by @Б)» — наличные у Б
    ...(mixed ? { inHand: handed.flatMap(({ i, coins }) => (coins ? coins.cash : i.cash)), handBy: handed.map((h) => h.coins?.by).find(Boolean) || null } : {}),
    cashLike,
    transferLike,
    cashIn,
    // «Return deposit» и «Returned» часто про одну и ту же сумму — берём большую
    moneyOut: row.kind === 'return' ? outItems.reduce((s, i) => s + i.thb, 0) : 0,
    outCur: row.kind === 'return' ? outItems.flatMap((i) => i.cash) : [],
    outText: row.kind === 'return' ? outItems.map((i) => i.text || '') : [],
    outCash: row.kind === 'return' && outItem ? outItem.isCash || (/\bcash\b/i.test(outItem.text) && !outItem.transfer) : false,
    deposit: total((o) => o.deposit),
    // Залог, как его взяли, по валютам («500 usd + 40,000 rub») — сравнить с записями бухгалтера (moneyTwins.js)
    depCur: orders.flatMap((o) => (o.deposit > 0 && o.depCur) || []),
    // Залог, названный в самом отчёте о возврате («Deposit: 650 usdt» / «Deposit received: …»)
    returnDeposit: row.kind === 'return' ? total((o) => o.byKey.deposit?.thb || o.byKey.deposit_received?.thb) : 0,
    left: keySum('left'),
    // Остаток, полученный в строке «Left amount … (received …)»
    leftPaid: total((o) => o.leftPaid) + (joint?.leftPaid || 0),
    debt: total((o) => o.debt),
    // «(will pay tomorrow)», «(at return)» — когда обещали доплатить
    debtNote,
    toReceive: keySum('to_receive'),
    toReturn: keySum('to_return'),
    bookingTotal: row.kind === 'booking' ? Math.max(total((o) => Math.max(o.byKey.total?.thb || 0, (o.byKey.rent?.thb || 0) + (o.byKey.delivery?.thb || 0))) + (joint?.byKey.delivery?.thb || 0), joint?.byKey.total?.thb || 0) : 0,
    prepaid: repeatOf ? 0 : booked,
    // Предоплата за машины этого же отчёта, которые выдадут позже: { ahead, next: [{ plate, model, from, to, thb }] }
    ...(orders.some((o) => o.booked) ? { ahead: total((o) => o.ahead), next: orders.filter((o) => o.booked).map((o) => ({ plate: o.plate, model: o.model || (data.plates || []).find((p) => p.plate === o.plate)?.model || null,
      from: o.block?.from || null, to: o.block?.to || null, charge: o.charge, thb: o.ahead })) } : {}),
    receiver: receiverOf(row.text),
    plates,
    from: fields.from || null,
    to: fields.to || null,
    // Доли машин, если в отчёте два заказа или пересадка в той же аренде (shareOf, moneyPlates)
    ...(shares ? { shares, sameRent: orders.length === 1 } : {}),
    keys: Object.fromEntries([...new Set([...named.flatMap((o) => Object.keys(o.byKey)), ...Object.keys(jointKeys)])].map((k) => [k, keySum(k)]))
  };
}

/* ------------------------------------------- Предоплата, которая уже пришла раньше (решение владельца 25.12) */

const BOOKED_BACK_MS = 300 * DAY_MS;
const RESENT_MS = 60 * DAY_MS;
// Клиент в отчёте — номер телефона, а без него ник («@nick»)
const clientKey = (s) => phoneKey(s) || (/[a-zа-яё0-9_]{4,}/i.test(String(s || '')) ? String(s).toLowerCase().replace(/[^a-zа-яё0-9_]/g, '') : null);
/** Дни каждой машины в отчёте о брони на несколько машин: [{ from, to }]; одна машина — пусто */
const spanCache = new Map();
function orderSpans(row) {
  const text = String(row.text || '');
  if ((text.match(/^\s*from\b/gim) || []).length < 2) return [];
  const key = `${row.id}|${text.length}`;
  if (spanCache.has(key)) return spanCache.get(key);
  if (spanCache.size > 2000) spanCache.clear();
  let out = [];
  try {
    const f = parseMessage(text, new Date(row.ts)).fields || {};
    out = [f, ...(f.blocks || [])].map((b) => ({ from: isoDay(b.from), to: isoDay(b.to) || isoDay(b.from) })).filter((b) => b.from);
  } catch { /* отчёт не разобрать — остаются дни из записи */ }
  spanCache.set(key, out);
  return out;
}
const nearPrepaid = (a, b) => Math.abs(a - b) <= Math.max(1, b * 0.05);
// Платили валютой: в двух отчётах об одной оплате баты чуть разные — курс дня брони и дня выдачи, а не доплата
const foreign = (list) => (list || []).some((c) => c.currency !== 'THB');
let paidCache = { at: 0, stamp: null, map: new Map(), got: [], named: [] };

/**
 * «Booking received: 10,000» в отчёте о выдаче и повторный отчёт о той же брони называют деньги, которые уже
 * пришли с первым отчётом о брони (или записью портала): Map(id отчёта → { thb — сколько уже посчитано раньше,
 * moneyIn — сколько из этого названо в приходе отчёта ещё раз }).
 * Клиент — по телефону или нику; без них — та же машина и та же сумма (или те же дни).
 */
const paidEarlier = () => paidState().map;
/**
 * Предоплаты по одной: got — { ids: отчёты об этих деньгах, own: машины первого, src: 'group' | 'portal', op, at, left — сколько ещё
 * не вошло в аренду }, named — где предоплату назвали ещё раз. Для предоплат отменённых броней (keptPrepay.js)
 */
export const prepaidLedger = () => { const { got, named } = paidState(); return { got, named }; };
function paidState() {
  const stamp = JSON.stringify(db.raw.prepare(`SELECT (SELECT COALESCE(MAX(rowid), 0) FROM wa_messages) AS a, (SELECT COUNT(*) FROM wa_messages) AS b, (SELECT COALESCE(MAX(id), 0) FROM cash_moves) AS c,
    (SELECT COUNT(*) FROM cash_moves WHERE deleted_at IS NOT NULL) AS d, (SELECT COUNT(*) FROM booking_cancels) AS e, (SELECT COALESCE(MAX(id), 0) FROM booking_cancels) AS f`).get());
  if (paidCache.stamp === stamp && Date.now() - paidCache.at < 30000) return paidCache;
  const { rates } = currentRates();
  const map = new Map();
  const got = []; // { ids, own, src, op, at, plates, phone, from, to, thb, left, keptAt }
  const named = [];
  const cancelled = cancelledReports();
  const separate = separateIds();
  const reports = withoutRepeats(db.raw.prepare(`SELECT id, ts, kind, author, author_name, text, data FROM wa_messages
    WHERE kind IN ('booking', 'issue', 'changed') AND ${COUNTED} AND instr(COALESCE(text, ''), '[portal ') = 0 ORDER BY ts`).all());
  const rows = [...reports, ...countedDeskRows().filter((r) => r.m.prepaid > 0)].sort((a, b) => a.at - b.at);
  const put = (id, x) => map.set(String(id), { thb: 0, moneyIn: 0, ...map.get(String(id)), ...x });
  /**
   * В отчёте о выдаче заплатили и за машину, которую выдадут позже: это новая предоплата за неё. Если её уже называли
   * в отчёте о брони той же машины (или тех же дней того же клиента) — второй раз не считаем
   */
  const payAhead = (row, m, phone, before) => {
    let known = 0;
    for (const n of m.next.filter((x) => x.thb >= 1)) {
      const key = plateKey(n.plate || '');
      const was = before.filter((x) => x.left > 0 && x.from && n.from && crosses(x, { from: n.from, to: n.to || n.from })
        && ((phone && x.phone === phone) || (key && x.plates.includes(key)))).reduce((s, x) => s + x.left, 0);
      const old = Math.min(n.thb, was);
      known += old;
      const thb = n.thb - old;
      if (thb < 1) continue;
      const own = n.plate ? [n.plate] : [];
      got.push({ ids: [String(row.id)], own, src: 'group', op: null, at: row.at, plates: own.map(plateKey), phone, from: n.from, to: n.to || n.from, thb, left: thb,
        keptAt: own.length ? reportClosed(cancelled, row.id, own)?.at || null : null });
    }
    if (known >= 1) put(row.id, { ahead: known });
  };
  for (const row of rows) {
    let m;
    try { m = row.m || moneyOf(row, rates); } catch { continue; }
    const booking = row.portal || row.kind === 'booking';
    // Та же оплата в отчёте о брони на другой машине: деньги считаем по первому, но бронь уже эта
    if (m.prepayRepeatOf) got.find((x) => x.ids.includes(String(m.prepayRepeatOf)))?.ids.push(String(row.id));
    if (booking && !(m.prepaid > 0)) continue;
    const contact = row.portal ? null : JSON.parse(row.data || '{}').fields?.contact;
    const phone = row.portal ? null : clientKey(contact);
    if (!row.portal && m.prepaid > 0) named.push({ id: String(row.id), at: row.at, thb: m.prepaid, client: { name: String(contact || ''), phone: phoneKey(contact) || '' } });
    const plates = [...m.plates.map((p) => plateKey(p.plate)), ...(m.fromPlates || []).map(plateKey)];
    const span = { from: m.from, to: m.to || m.from };
    const sameCar = (x) => x.plates.some((p) => plates.includes(p));
    // Заказ на две машины («1. … 2. …»): в прежней записи отчёта остались дни только одной из них — смотрим все
    const spans = [span, ...(booking && !row.portal ? orderSpans(row) : [])];
    const sameDays = (x) => !x.from || !span.from || [x, ...(x.spans || [])].some((a) => spans.some((b) => crosses(a, b)));
    const before = got.filter((x) => x.at < row.at && row.at - x.at <= (booking ? RESENT_MS : BOOKED_BACK_MS));
    if (booking) {
      let thb = 0;
      // Ту же бронь прислали ещё раз (на ту же машину или, позже, на другую): сумма прежняя или стала больше — доплатили
      if (!row.portal && !separate.has(String(row.id))) {
        const x = before.filter((y) => sameDays(y) && (!phone || !y.phone || y.phone === phone)
          && (sameCar(y) || (phone && y.phone === phone && row.at - y.at >= MOVE_GAP_MS))
          && (nearPrepaid(m.prepaid, y.thb) || (sameCar(y) && y.phone && y.phone === phone && m.prepaid > y.thb))).at(-1);
        if (x) {
          thb = foreign(m.inCash) && nearPrepaid(m.prepaid, x.thb) ? m.prepaid : Math.min(m.prepaid, x.thb);
          map.set(String(row.id), { thb, moneyIn: thb });
          x.plates = [...new Set([...x.plates, ...plates])];
          x.ids.push(String(row.id));
        }
      }
      if (m.prepaid - thb >= 1) {
        const own = m.plates.map((p) => p.plate);
        got.push({ ids: [String(row.id)], own, src: row.portal ? 'portal' : 'group', op: row.op || null, at: row.at, plates, phone, ...span, spans: spans.slice(1), thb: m.prepaid - thb, left: m.prepaid - thb,
          keptAt: row.portal ? null : reportClosed(cancelled, row.id, own)?.at || null });
      }
      continue;
    }
    // Выдача: сколько из её цены клиент заплатил при брони
    // Предоплата отменённой брони осталась у нас: в новую аренду клиента она входит, только если её там назвали
    const open = before.filter((x) => x.left > 0 && !(x.keptAt && x.keptAt < row.at && !(m.prepaid > 0 && nearPrepaid(x.left, m.prepaid))));
    let list = phone ? open.filter((x) => x.phone === phone && (m.prepaid > 0 || sameDays(x))) : [];
    if (!list.length) list = open.filter((x) => (!x.phone || !phone) && sameCar(x) && (m.prepaid > 0 ? nearPrepaid(x.left, m.prepaid) : x.from && span.from && crosses(x, span))).slice(-1);
    const due = m.revenue + m.deposit;
    const cap = m.prepaid > 0 ? m.prepaid : due;
    let used = 0;
    for (const x of list) {
      const part = Math.min(x.left, cap - used);
      if (part <= 0) break;
      x.left -= part;
      used += part;
    }
    if (m.ahead >= 1) payAhead(row, m, phone, before);
    if (!(used >= 1)) continue;
    if (m.prepaid > 0) {
      if (nearPrepaid(used, m.prepaid)) used = m.prepaid; // разница только в курсе
      put(row.id, { thb: used, moneyIn: used });
      continue;
    }
    // «Received: 19,500 (transferred)» повторяет отчёт о брони — в приходе выдачи эти деньги второй раз не считаем;
    // названы только новые деньги («Received: 400 euro in cash (deposit)») — приход остаётся как есть
    const again = m.moneyIn >= used * 0.95 && (m.moneyIn > (due - used) * 1.05
      || [m.keys.received, m.keys.total].some((v) => v > 0 && nearPrepaid(v, used)));
    const sameMoney = again && foreign(m.inCash) && nearPrepaid(m.moneyIn, used);
    put(row.id, { thb: used, moneyIn: sameMoney ? m.moneyIn : again ? used : 0 });
  }
  paidCache = { at: Date.now(), stamp, map, got, named };
  return paidCache;
}

/**
 * Деньги отчёта группы для сумм: без залога, возврат которого записала бухгалтер, и без предоплаты, уже
 * посчитанной раньше. prepaid — только новая предоплата (отчёт о брони), prepaidUsed — сколько полной цены
 * в отчёте о выдаче заплатили ещё при брони.
 */
export const countedReport = (row, rates) => withPaidEarlier(row, withoutPaidRefund(row.id, moneyOf(row, rates)));
export function withPaidEarlier(row, m) {
  if (!['booking', 'issue', 'changed'].includes(row.kind)) return m.prepaid ? { ...m, prepaid: 0 } : m;
  const booking = row.kind === 'booking';
  const was = paidEarlier().get(String(row.id));
  // Предоплата за вторую машину отчёта, которую выдадут позже, — новые деньги этого дня
  const ahead = booking ? 0 : Math.max(0, (m.ahead || 0) - (was?.ahead || 0));
  if (!was) return booking || !m.prepaid ? m : { ...m, prepaid: 0 };
  const left = Math.max(0, m.moneyIn - was.moneyIn);
  const moneyIn = left < Math.max(1, was.moneyIn * 0.01) ? 0 : left;
  return { ...m, moneyIn, cashIn: Math.min(m.cashIn, moneyIn), prepaid: booking ? Math.max(0, m.prepaid - was.thb) : 0, prepaidUsed: booking ? 0 : was.thb, ...(m.ahead ? { ahead } : {}) };
}
/**
 * Новая предоплата строки: отчёт о брони или деньги портала. В отчёте о выдаче «Booking received» — не новые деньги, а
 * оплата второй машины, которую выдадут позже (m.ahead), — новые
 */
export const newPrepaid = (row, m) => (row.portal || row.kind === 'booking' ? m.prepaid || 0 : m.ahead || 0);

/* ------------------------------------------- Расходы и сдача кассы в группе */

// Шаблоны для группы — чтобы со временем вести расходы и кассу без WS:
//   «Expense: 1,200 THB — Fuel — Honda ADV350 #5951 (cash)»
//   «Cash handover: 20,000 THB to @Alexey»
const EXPENSE_RE = /^(expense|расход)\s*[:\-–—]/i;
const HANDOVER_RE = /^(cash\s*)?hand\s?over\s*[:\-–—]|^сдача кассы\b|^сдал[аи]? кассу\b/i;

/** Статьи расходов: ключ, название, слова в сообщении «Expense:» */
const CATEGORIES = [
  // Первой: «аванс комиссии агенту» не должен уйти в зарплату
  ['agents', 'Комиссия агентам', /agent commission|комисси[яи] агент/i],
  // Платёж по кредиту за машину: уменьшает остаток долга («Финансы» → «Кредиты»), не операционный расход
  ['loan', 'Кредит', /\bloan|кредит|install?ment|рассрочк|leasing|лизинг|ไฟแนนซ์/i],
  ['overtime', 'Переработки сотрудников', /over ?time|переработ|сверхуроч/i],
  ['salary', 'Зарплата', /salary|зарплат|аванс/i],
  ['tax', 'Налоги', /\btax|налог/i],
  ['insurance', 'Страховки', /insur|страхов/i],
  ['ads', 'Реклама', /\bads?\b|advert|promo|facebook|google|instagram|tiktok|реклам/i],
  ['office', 'Офис', /office|electric|water bill|internet|офис|электр|интернет/i],
  ['wash', 'Мойка', /wash|мойк/i],
  ['fuel', 'Топливо', /fuel|\bgas\b|petrol|бензин|топлив/i],
  ['delivery', 'Доставка и такси', /taxi|grab|bolt|delivery|доставк|такси/i],
  ['repair', 'Ремонт и мастерская', /repair|workshop|mechanic|spare|parts?\b|tyres?\b|tires?\b|\boil\b|battery|brake|service|ремонт|запчаст|мастерск/i],
  ['owners', 'Выплаты владельцам машин', /owner|владел/i],
  ['it', 'IT и подписки', /hosting|domain|subscription|\bvps\b|хостинг|домен|подписк/i],
  ['refunds', 'Возвраты за аренду', /refund|возврат за аренду/i],
  ['vehicles', 'Покупка машин и взносы', /vehicle buy|purchase|down ?payment|покупк/i],
  ['personal', 'Личные (Алексей)', /personal|личн/i],
  // Ставит только правило сдачи (changeGiven.js): по одному слову в сообщении не узнать
  ['change', 'Сдача клиентам', /(?!)/],
  ['other', 'Прочее', /[\s\S]/]
];
export const CATEGORY_LABEL = Object.fromEntries(CATEGORIES.map(([k, l]) => [k, l]));
// Не расходы бизнеса (в прибыль не входят): покупка машин — вложения, кредит — возврат долга
// (в денежном потоке — отдельной строкой), личные — деньги владельца
const NOT_OPERATING = new Set(['vehicles', 'personal', 'loan', 'change']);
// Деньги сотрудникам — не расходы конкретной машины
const STAFF_PAY = new Set(['salary', 'overtime']);
// Статьи кассы WS → те же статьи
export const PURPOSE_CATEGORY = {
  Salary: 'salary', 'Sstaff Overtime': 'overtime', Tax: 'tax', 'Compulsory Insuarance': 'insurance', 'Fix Office': 'office',
  'car wash': 'wash', Fuel: 'fuel', TAXI: 'delivery', 'Workshop expences': 'repair', 'Workshop Tuning expences': 'repair',
  'payment to the owner': 'owners', 'Vehicle buy/deposit': 'vehicles', 'Indevidual Alex Money': 'personal', 'Возврат за аренду': 'refunds'
};
export const categoryOfText = (text) => CATEGORIES.find(([, , re]) => re.test(text))[0];
const isoOf = (ms) => new Date(ms).toISOString();

const REPEAT_MS = 6 * 3600000;
const CASH_NOTES_SQL = `SELECT id, ts, kind, author, author_name, text FROM wa_messages
    WHERE kind = 'note' AND status != 'ignored'
      AND (text LIKE '%expense%' OR text LIKE '%hand%over%' OR text LIKE '%расход%' OR text LIKE '%Расход%' OR text LIKE '%сда%' OR text LIKE '%Сда%')`;
const q = {
  cashNotesAll: db.raw.prepare(`${CASH_NOTES_SQL} ORDER BY ts`),
  cashNotesBetween: db.raw.prepare(`${CASH_NOTES_SQL} AND ts >= ? AND ts < ? ORDER BY ts`)
};

/**
 * Сообщения «Expense:» и «Cash handover:» из группы (по разбору это обычная переписка).
 * from/to (мс) — только за эти даты (по индексу, не вся история); повторы ищутся на 6 ч
 * в обе стороны — поэтому берём с запасом, лишнее отсекает вызывающий по датам.
 */
function groupCashNotes(anyRates, from = null, to = null) {
  const rows = from === null ? q.cashNotesAll.all() : q.cashNotesBetween.all(isoOf(from - REPEAT_MS), isoOf(to + REPEAT_MS));
  const notes = [];
  for (const row of withoutRepeats(rows)) {
    const body = String(row.text || '').replace(/[\p{Extended_Pictographic}️‎‏⁨⁩]/gu, '').trim();
    const first = body.split('\n')[0].trim();
    // Расход, внесённый в портале (бот пишет его в группу с меткой) — считаем из портала, не отсюда
    if (body.includes('[portal ')) continue;
    const type = EXPENSE_RE.test(first) ? 'expense' : HANDOVER_RE.test(first) ? 'handover' : null;
    if (!type) continue;
    const rates = ratesOn(row.at, anyRates);
    let value = valueOf(first, rates);
    if (!value.thb) {
      const lines = body.split('\n').slice(1).map((l) => valueOf(`x: ${l}`, rates));
      value = { thb: lines.reduce((s, v) => s + v.thb, 0), cash: lines.flatMap((v) => v.cash) };
    }
    if (!value.thb) continue;
    notes.push({
      id: row.id, at: row.at, type, author: row.author, author_name: row.author_name, thb: value.thb,
      // Текст расхода — для кабинета инвестора («что сделали»)
      text: body.replace(/\s+/g, ' ').slice(0, 200),
      inCash: type === 'handover' || /\bcash\b|наличн/i.test(body),
      plate: /#\s?(\d{2,5})\b/.exec(twinText(body))?.[1] || null,
      category: type === 'expense' ? categoryOfText(`${first.replace(EXPENSE_RE, '')} ${body}`) : null,
      to: /\bto\s+@?[⁨]?~?([^\n,()⁩@]{2,40}?)(?=\s*(?:$|\n|,|\(|\.|\s+(?:in|by|for)\b))/i.exec(first)?.[1]?.trim() || null
    });
  }
  return notes;
}

/** Статья сообщения «Expense:»; сдача клиенту — 'change', не расход (changeGiven.js) */
const noteCategory = (n) => (changeKind({ id: n.id, at: n.at, thb: n.thb, category: n.category, plate: n.plate, note: String(n.text || '').replace(/\[[^\]]*\]/g, ' ') }) ? 'change' : n.category);

/**
 * Расходы за [a, b): из кассы WS там, где она загружена, а вне её — из сообщений
 * «Expense:» в группе (чтобы не задвоить, пока пишут и туда, и туда).
 */
function expensesFor(a, b, cashMeta, notes) {
  const cashA = cashMeta ? Math.max(a, Date.parse(cashMeta.coveredFrom)) : 0;
  const cashB = cashMeta ? Math.min(b, Date.parse(cashMeta.coveredTo) + 60000) : 0;
  const hasCash = Boolean(cashMeta) && cashB > cashA;
  const cats = new Map();
  const add = (key, sum, source) => {
    const c = cats.get(key) || cats.set(key, { key, label: CATEGORY_LABEL[key], sum: 0, count: 0, ws: 0, group: 0, portal: 0 }).get(key);
    c.sum += sum;
    c.count++;
    c[source] += sum;
  };
  // Расходы по машине: ремонт отдельно, остальное (топливо, мойка, страховка, налог, такси, владельцу) — «прочие»
  const byPlate = new Map();
  // item — строка расхода для кабинета инвестора: { at, text, source }
  const plateCost = (plate, key, sum, item = null) => {
    if (!plate || NOT_OPERATING.has(key) || STAFF_PAY.has(key) || key === 'office' || key === 'ads' || key === 'it') return;
    const p = byPlate.get(plate) || byPlate.set(plate, { repair: 0, other: 0, items: [] }).get(plate);
    p[key === 'repair' ? 'repair' : 'other'] += sum;
    if (item && p.items.length < 100) p.items.push({ ...item, sum: round(sum), kind: key === 'repair' ? 'repair' : 'other', category: key });
  };
  const ws = { income: 0, depositsIn: 0, depositsOut: 0, transfers: 0, salaryPaid: 0, officeIn: 0, officeOut: 0, officeToOwner: 0, officeFromOwner: 0 };
  if (hasCash) {
    for (const r of cashbookRows(isoOf(cashA), isoOf(cashB))) {
      const group = PURPOSE_GROUP[r.purpose];
      // Касса офиса (счёт Office) — наличные: приход, расход, снято Алексею
      if (/^office$/i.test(String(r.account || '').trim())) {
        if (group === 'transfer') { ws.officeToOwner += r.expense; ws.officeFromOwner += r.income; } else { ws.officeIn += r.income; ws.officeOut += r.expense; }
      }
      if (group === 'transfer') { ws.transfers += r.expense - r.income; continue; }
      if (group === 'depositIn') { ws.depositsIn += r.income; continue; }
      if (group === 'depositOut') { ws.depositsOut += r.expense; continue; }
      ws.income += r.income;
      if (!r.expense) continue;
      const key = PURPOSE_CATEGORY[r.purpose] || 'other';
      add(key, r.expense, 'ws');
      if (key === 'salary') ws.salaryPaid += r.expense;
      plateCost(r.plate, key, r.expense, { at: r.ts, text: String(r.description || r.purpose || '').slice(0, 200), source: 'ws' });
    }
  }
  let groupReports = 0;
  for (const n of notes) {
    if (n.type !== 'expense' || n.at < a || n.at >= b || (hasCash && n.at >= cashA && n.at < cashB)) continue;
    groupReports++;
    const category = noteCategory(n);
    add(category, n.thb, 'group');
    plateCost(n.plate, category, n.thb, { at: isoOf(n.at), text: n.text || '', source: 'group' });
  }
  // Расходы по чекам из «＋ Операция» — как «Expense:» в группе: где загружена касса WS, там из неё
  let portalExpenses = 0;
  for (const e of portalExpensesBetween(a, b)) {
    if (hasCash && e.at >= cashA && e.at < cashB) continue;
    portalExpenses++;
    add(e.category, e.thb, 'portal');
    plateCost(e.plate, e.category, e.thb, { at: isoOf(e.at), text: e.text, source: 'portal' });
  }
  // Оплаты сервисов из «Настроек» (сервер, домены, подписки) — статья «IT и подписки»
  let portalPayments = 0;
  for (const p of itPaymentsBetween(a, b)) {
    portalPayments++;
    add('it', p.thb, 'portal');
  }
  const list = [...cats.values()].map((c) => ({ ...c, sum: round(c.sum), ws: round(c.ws), group: round(c.group), portal: round(c.portal) })).sort((x, y) => y.sum - x.sum);
  const categories = list.filter((c) => !NOT_OPERATING.has(c.key));
  return {
    cashFrom: hasCash ? isoOf(cashA) : null,
    cashTo: hasCash ? isoOf(cashB) : null,
    categories,
    notOperating: list.filter((c) => NOT_OPERATING.has(c.key)),
    total: categories.reduce((s, c) => s + c.sum, 0),
    groupReports,
    portalPayments,
    portalExpenses,
    ws: hasCash ? Object.fromEntries(Object.entries(ws).map(([k, v]) => [k, round(v)])) : null,
    byPlate
  };
}

/* ------------------------------------------------------ Кредиты по машинам */

/**
 * Кредиты по госномеру (вводит админ): платёж в месяц и остаток долга на день ввода.
 * Хранится { '5257': { monthly: 12000, remaining: 350000, setAt: '2026-12-14' } };
 * старая запись — просто число (платёж в месяц, остатка нет).
 */
function loanRecords() {
  let raw = {};
  try { raw = JSON.parse(db.getSetting('fin_loans') || '{}') || {}; } catch { raw = {}; }
  const out = {};
  for (const [plate, v] of Object.entries(raw)) {
    if (typeof v === 'number') { if (v > 0) out[plate] = { monthly: Math.round(v), remaining: null, setAt: null }; continue; }
    if (!v || typeof v !== 'object') continue;
    const monthly = Number(v.monthly) > 0 ? Math.round(v.monthly) : 0;
    const remaining = Number(v.remaining) >= 0 && v.remaining !== null && v.remaining !== '' ? Math.round(v.remaining) : null;
    if (monthly || remaining) out[plate] = { monthly, remaining, setAt: /^\d{4}-\d{2}-\d{2}$/.test(v.setAt || '') ? v.setAt : null };
  }
  return out;
}

/** Платёж по кредиту в месяц по госномеру: { '5257': 12000 } */
export function loans() {
  return Object.fromEntries(Object.entries(loanRecords()).filter(([, v]) => v.monthly).map(([p, v]) => [p, v.monthly]));
}

/**
 * Платежи «🏦 Кредит» по машинам за [a, b): расходы портала и «Expense:» в группе (касса WS статьи
 * кредита не знает). { '5257': [{ at, day, thb, text }] }
 */
export function loanPaymentsBetween(a, b) {
  const { rates } = currentRates();
  const out = {};
  const add = (plate, x) => { const k = canonKey(plate); if (k) (out[k] = out[k] || []).push(x); };
  for (const e of portalExpensesBetween(a, b)) if (e.category === 'loan') add(e.plate, { at: isoOf(e.at), day: bangkokIso(e.at), thb: round(e.thb), text: e.text, src: 'portal' });
  // В группе госномер пишут и без «#» («Expense: 12000 THB loan 5257») — берём номер из списка кредитов, не сумму
  const loanPlates = new Set(Object.keys(loanRecords()));
  const plateIn = (text) => (String(text || '').replace(/\d[\d\s,.]*\s*(?:thb|฿|бат\S*|usd|\$|rub|₽|руб\S*|eur|€)/gi, ' ')
    .match(/\b\d{2,5}\b/g) || []).find((x) => loanPlates.has(x)) || null;
  for (const n of groupCashNotes(rates, a, b)) {
    if (n.type !== 'expense' || n.category !== 'loan' || n.at < a || n.at >= b) continue;
    add(n.plate || plateIn(n.text), { at: isoOf(n.at), day: bangkokIso(n.at), thb: round(n.thb), text: n.text, src: 'group' });
  }
  return out;
}

/**
 * Кредиты на день asOf (YYYY-MM-DD, по умолчанию сегодня): остаток = введённый остаток −
 * платежи «🏦 Кредит» после дня ввода (до asOf включительно); asOf раньше дня ввода — плюс
 * платежи между ними. [{ plate, monthly, remaining, setRemaining, setAt, paidSince, paidMonth, payments }]
 */
export function loanDetails(asOf = null, now = Date.now()) {
  const day = asOf || bangkokIso(now);
  const recs = loanRecords();
  const plates = Object.keys(recs);
  if (!plates.length) return [];
  const sets = plates.map((p) => recs[p].setAt).filter(Boolean).sort();
  const first = [sets[0] || day, day, `${day.slice(0, 8)}01`].sort()[0];
  const pays = loanPaymentsBetween(dayStart(first), dayStart(day) + DAY_MS);
  const monthStart = `${day.slice(0, 8)}01`;
  return plates.map((plate) => {
    const r = recs[plate];
    const list = (pays[plate] || []).filter((x) => x.day <= day);
    const sumOf = (xs) => xs.reduce((s, x) => s + x.thb, 0);
    let remaining = null;
    if (r.remaining !== null) {
      // Платёж в день ввода уже учтён в введённом остатке
      const after = r.setAt ? sumOf(list.filter((x) => x.day > r.setAt)) : 0;
      const before = r.setAt && day < r.setAt ? sumOf((pays[plate] || []).filter((x) => x.day > day && x.day <= r.setAt)) : 0;
      remaining = Math.max(0, r.remaining - after + before);
    }
    return {
      plate, monthly: r.monthly, remaining, setRemaining: r.remaining, setAt: r.setAt,
      paidMonth: round(sumOf(list.filter((x) => x.day >= monthStart))),
      payments: list.slice(-12).reverse()
    };
  }).sort((a, b) => (b.remaining || 0) - (a.remaining || 0) || b.monthly - a.monthly);
}

/** Строка «5257 — 12 000 — 350 000»: госномер, платёж в месяц, остаток (необязательно) */
export function parseLoanLine(line) {
  const m = /^\s*#?\s*(\d{2,5})\b\s*[—–\-:;|/\t]?\s*(.*)$/.exec(String(line || ''));
  if (!m) return null;
  const rest = m[2].replace(/\s*(?:thb|฿|бат(?:ов)?)\b\.?/gi, ' ').trim();
  if (!rest) return null;
  // Числа разделены тире, «;», «|», «/» или табом; без них — пробелом (тогда «12 000» — одно число)
  let parts = rest.split(/\s*(?:[—–;|/\t]|\s-\s)\s*/).map((x) => x.trim()).filter(Boolean);
  if (parts.length === 1) {
    const toks = parts[0].split(/\s+/);
    parts = toks.length === 2 && /^\d{3}$/.test(toks[1]) ? [toks.join('')] : toks;
  }
  const monthly = parseNumber(parts[0]);
  const remaining = parts.length > 1 ? parseNumber(parts[1]) : null;
  if (!(monthly >= 0) && !(remaining >= 0)) return null;
  if (!(monthly > 0) && !(remaining > 0)) return null;
  return { plate: m[1], monthly: monthly > 0 ? Math.round(monthly) : 0, remaining: remaining !== null && remaining >= 0 ? Math.round(remaining) : null };
}

/**
 * Список «госномер — платёж в месяц — остаток» по строке. Остаток не указан — прежний остаток
 * машины (если был). День ввода остатка — сегодня, если остаток новый или изменился.
 */
export function saveLoans(text, by, now = Date.now()) {
  const was = loanRecords();
  const today = bangkokIso(now);
  const map = {};
  for (const line of String(text || '').split(/\r?\n/).slice(0, 300)) {
    const r = parseLoanLine(line);
    if (!r) continue;
    const old = was[r.plate];
    // Не указали остаток — оставляем прежний (с его днём ввода); указали тот же, что сейчас посчитан, — не трогаем
    let remaining = r.remaining;
    let setAt = remaining === null ? null : today;
    if (remaining === null && old?.remaining !== null && old?.remaining !== undefined) { remaining = old.remaining; setAt = old.setAt; }
    map[r.plate] = { monthly: r.monthly, remaining, setAt };
  }
  // Остаток, который портал уже уменьшил платежами, приходит из формы как посчитанный — не сдвигаем день ввода
  const now0 = Object.fromEntries(loanDetails(today, now).map((x) => [x.plate, x]));
  for (const [plate, v] of Object.entries(map)) {
    const cur = now0[plate];
    if (cur && v.setAt === today && cur.remaining !== null && cur.remaining === v.remaining && was[plate]?.setAt) {
      map[plate] = { ...v, remaining: was[plate].remaining, setAt: was[plate].setAt };
    }
  }
  db.setSetting('fin_loans', JSON.stringify(map));
  savePlans(Object.fromEntries(Object.entries(map).map(([p, v]) => [p, v.monthly])), today.slice(0, 7));
  console.log(`Finance loans saved by ${by}: ${Object.keys(map).length} vehicles`);
  return loans();
}

/* --------------------------------------------------- Зарплата по табелю */

function monthsBetween(fromDate, toDate) {
  const list = [];
  let [y, m] = fromDate.slice(0, 7).split('-').map(Number);
  const last = toDate.slice(0, 7);
  for (let i = 0; i < 24; i++) {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    list.push(key);
    if (key >= last) break;
    m++;
    if (m > 12) { m = 1; y++; }
  }
  return list;
}

/** Часы из табеля × ставка из «Доступов», по дням периода */
function salaryByTimesheet(from, to, phones) {
  const rates = staffRates();
  if (!rates.length) return { people: [], total: 0, ratesSet: 0 };
  const shownName = db.raw.prepare("SELECT author_name FROM wa_messages WHERE author = ? AND author_name IS NOT NULL AND author_name != '' ORDER BY ts DESC LIMIT 1");
  // В табеле человек — под именем из «Доступов» или из WhatsApp (если в «Доступах» имя — номер)
  const rateOf = new Map();
  for (const r of rates) {
    rateOf.set(r.name, r);
    if (r.whatsapp) rateOf.set(phones.get(r.whatsapp) || shownName.get(r.whatsapp)?.author_name || `+${r.whatsapp}`, r);
  }
  const people = new Map();
  for (const month of monthsBetween(from, to)) {
    for (const p of timesheet(month, phones).people) {
      const r = rateOf.get(p.name);
      if (!r) continue;
      const hours = Object.entries(p.days).filter(([d, v]) => d >= from && d <= to && v.hours).reduce((s, [, v]) => s + v.hours, 0);
      const row = people.get(r.name) || people.set(r.name, { name: r.name, hours: 0, rate: r.rate, sum: 0 }).get(r.name);
      row.hours += hours;
    }
  }
  const list = [...people.values()].map((p) => ({ ...p, hours: Math.round(p.hours * 10) / 10, sum: round(p.hours * p.rate) })).sort((a, b) => b.sum - a.sum);
  return { people: list, total: list.reduce((s, p) => s + p.sum, 0), ratesSet: rates.length };
}

/* -------------------------------------------------------- Прибыль по дням */

/**
 * Прибыль по дням периода (для «Игры»): выручка из отчётов группы и «＋ Операция»
 * (аренда, доплаты, ущерб — как в сводке «Финансов») минус операционные расходы.
 * Залоги не входят ни в выручку, ни в расходы. Дни после «сейчас» не считаем.
 * investors — доля инвесторов за день, из прибыли вычтена; видят её владелец и админ, остальным — plainProfit.
 */
export function profitByDay({ from, to }, now = Date.now()) {
  refreshRates();
  const { rates } = currentRates();
  const start = dayStart(from);
  // Дни — целиком, как в сводке «Финансов» (расходы по чекам стоят на полдень); но не позже сегодняшнего
  const end = Math.min(dayStart(to) + DAY_MS, dayStart(bangkokIso(now)) + DAY_MS);
  if (end <= start) return [];
  const rows = [...withoutRepeats(db.raw.prepare(`
    SELECT id, ts, kind, author, author_name, text, data FROM wa_messages
    WHERE kind IN (${MONEY_KINDS.map(() => '?').join(',')}) AND ${COUNTED} AND ts >= ? AND ts < ? AND instr(COALESCE(text, ''), '[portal ') = 0
    ORDER BY ts`).all(...MONEY_KINDS, isoOf(start), isoOf(end))),
  // Запись портала, которую подтверждает отчёт группы, — деньги уже в отчёте (moneyTwins.js)
  ...countedPortalRows().filter((r) => r.at >= start && r.at < end)];
  const revenue = new Map();
  for (const row of rows) {
    const m = row.m || moneyOf(row, rates);
    const d = bangkokIso(row.at);
    revenue.set(d, (revenue.get(d) || 0) + (m.revenue || 0));
  }
  const cashMeta = cashbookMeta();
  const notes = groupCashNotes(rates, start, end);
  // Доля инвесторов — не наша прибыль; выплаты им в расходах второй раз не вычитаем (investor.js)
  const inv = investorProfitByDay(bangkokIso(start), bangkokIso(end - 1), now);
  const days = [];
  for (let t = start; t < end; t += DAY_MS) {
    const d = bangkokIso(t);
    const exp = expensesFor(t, t + DAY_MS, cashMeta, notes);
    const rev = revenue.get(d) || 0;
    const share = inv.share.get(d) || 0;
    const payouts = inv.payouts.get(d) || 0;
    days.push({ day: d, revenue: round(rev), expenses: round(exp.total - payouts), investors: round(share), payouts: round(payouts), profit: round(rev - exp.total + payouts - share),
      expensesKnown: Boolean(exp.cashFrom || exp.groupReports || exp.portalExpenses || exp.portalPayments) });
  }
  return days;
}

/** Прибыль без строки «Доля инвесторов» — бухгалтеру и остальным, как раньше: выручка − расходы */
export const plainProfit = ({ investors = 0, payouts = 0, ...d }) => ({ ...d, expenses: d.expenses + payouts, profit: d.profit + investors - payouts });

/**
 * Деньги по дням для сверки с отчётом бухгалтера (finbot.js): выручка (аренда и услуги),
 * предоплаты броней, залоги взятые и возвращённые, расходы — и операции по машинам.
 * prepaid — предоплаты, полученные в этот день; prepaidUsed — часть выручки дня, оплаченная раньше бронью.
 * ways: true — у каждой операции ещё и части: наличные, переводы, оплачено раньше, долг (moneyWays.js).
 * sold — пришло за проданную технику, own — свои деньги со счёта в кассу: не выручка (incomeNature.js).
 * [{ day, revenue, prepaid, depositsIn, depositsOut, expenses, expensesAll, ops: [{ id, at, kind, plates, revenue, prepaid, deposit, out, portal }] }]
 */
export function moneyByDay({ from, to }, now = Date.now(), { ways = false } = {}) {
  refreshRates();
  const { rates } = currentRates();
  const start = dayStart(from);
  const end = Math.min(dayStart(to) + DAY_MS, dayStart(bangkokIso(now)) + DAY_MS);
  if (end <= start) return [];
  const rows = [...withoutRepeats(db.raw.prepare(`
    SELECT id, ts, kind, author, author_name, text, data FROM wa_messages
    WHERE kind IN (${MONEY_KINDS.map(() => '?').join(',')}) AND ${COUNTED} AND ts >= ? AND ts < ? AND instr(COALESCE(text, ''), '[portal ') = 0
    ORDER BY ts`).all(...MONEY_KINDS, isoOf(start), isoOf(end))),
  ...countedPortalRows().filter((r) => r.at >= start && r.at < end)];
  const { byGroup } = ways ? twinMap() : {};
  const people = ways ? allStaff() : null;
  const byDay = new Map();
  const dayOf = (d) => byDay.get(d) || byDay.set(d, { day: d, revenue: 0, prepaid: 0, prepaidUsed: 0, depositsIn: 0, depositsOut: 0, sold: 0, own: 0, ops: [] }).get(d);
  for (const row of rows) {
    // Возврат залога, который записала бухгалтер, — по её записи, отчёт группы второй раз не считаем
    const m = row.m || countedReport(row, rates);
    const prepaid = newPrepaid(row, m);
    if (!m.revenue && !m.deposit && !m.moneyOut && !prepaid && !m.sale && !m.own && !m.prepaidUsed) continue;
    const d = dayOf(bangkokIso(row.at));
    d.revenue += m.revenue;
    d.prepaid += prepaid;
    d.prepaidUsed += m.prepaidUsed || 0;
    d.depositsIn += m.deposit;
    d.depositsOut += m.moneyOut;
    d.sold += m.sale || 0;
    d.own += m.own || 0;
    d.ops.push({ id: row.id, at: isoOf(row.at), kind: row.kind, plates: m.plates.map((x) => x.plate), revenue: round(m.revenue), prepaid: round(prepaid),
      deposit: round(m.deposit), out: round(m.moneyOut), moneyIn: round(m.moneyIn), cash: Boolean(m.cashLike), transfer: Boolean(m.transferLike),
      portal: Boolean(row.portal), author: row.author_name || row.author || null, email: row.email || null, text: String(row.text || '').slice(0, 600),
      ...(ways ? { ways: waysOf(row, m, { prepaid, twins: byGroup.get(String(row.id)) || [], rates: ratesOn(row.at, rates), people }) } : {}),
      ...(m.sale || m.own ? { nature: m.sale ? 'sale' : 'own', text: row.note || '' } : {}), ...(row.early ? { early: row.early, text: row.note } : {}) });
  }
  const cashMeta = cashbookMeta();
  const notes = groupCashNotes(rates, start, end);
  const days = [];
  for (let t = start; t < end; t += DAY_MS) {
    const d = dayOf(bangkokIso(t));
    const exp = expensesFor(t, t + DAY_MS, cashMeta, notes);
    // Не операционные — для денежного потока: кредиты, покупка машин, личные владельца
    const notOp = (key) => round(exp.notOperating.find((c) => c.key === key)?.sum || 0);
    days.push({
      day: d.day, revenue: round(d.revenue), prepaid: round(d.prepaid), prepaidUsed: round(d.prepaidUsed), depositsIn: round(d.depositsIn), depositsOut: round(d.depositsOut),
      sold: round(d.sold), own: round(d.own),
      expenses: round(exp.total), expensesAll: round(exp.total + exp.notOperating.reduce((s, c) => s + c.sum, 0)),
      loan: notOp('loan'), vehicleBuy: notOp('vehicles'), personal: notOp('personal'),
      categories: exp.categories.map((c) => ({ key: c.key, label: c.label, sum: c.sum })), ops: d.ops
    });
  }
  return days;
}

/** Все «Expense:» группы (без копий портала) — для денег одной машины (vehicleMoney.js) */
export const expenseNotes = () => groupCashNotes(currentRates().rates).filter((n) => n.type === 'expense');

/** Сообщения группы «Expense:» и «Cash handover:» за [a, b) — для журнала денег */
export function cashNotesBetween(a, b) {
  const { rates } = currentRates();
  return groupCashNotes(rates, a, b).filter((n) => n.at >= a && n.at < b)
    .map((n) => ({ id: n.id, at: isoOf(n.at), type: n.type, thb: round(n.thb), text: n.text, plate: n.plate, category: n.category ? CATEGORY_LABEL[n.category] : null, author: n.author_name || n.author || null }));
}

/**
 * Для «Закрытия дня»: сообщения «Expense:» и «Cash handover:» за [a, b) по заданному курсу
 * (курс дня сохраняется при закрытии — суммы в валюте не «плывут»). categoryKey — ключ статьи.
 */
export function cashNotesAt(a, b, rates) {
  return groupCashNotes(rates, a, b).filter((n) => n.at >= a && n.at < b)
    .map((n) => ({ id: n.id, at: isoOf(n.at), type: n.type, thb: round(n.thb), text: n.text, plate: n.plate, categoryKey: n.category || null, inCash: n.inCash, to: n.to, author: n.author_name || n.author || null }));
}

/** Строки денег — отчёты группы и деньги портала — с fromMs до untilMs, по времени (для «Закрытия дня») */
export function moneyRowsBetween(fromMs, untilMs) {
  return [...withoutRepeats(db.raw.prepare(`
    SELECT id, ts, kind, author, author_name, text, data FROM wa_messages
    WHERE kind IN (${MONEY_KINDS.map(() => '?').join(',')}) AND ${COUNTED} AND ts >= ? AND ts < ? AND instr(COALESCE(text, ''), '[portal ') = 0
    ORDER BY ts`).all(...MONEY_KINDS, isoOf(fromMs), isoOf(untilMs))),
  ...[...portalMoneyRows().map(withoutDeskIssue), ...earnedPrepaidRows(), ...keptPrepaidRows()].filter((r) => r.at >= fromMs && r.at < untilMs)].sort((x, y) => x.at - y.at);
}

/** Одно и то же имя (кто внёс в портал и кто принял по отчёту) — без регистра и пробелов */
const sameName = (a, b) => Boolean(a && b) && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

/** Сумма части отчёта группы (для «склеено»: какая часть отчёта подтверждена) */
function partThb(m, part) {
  const k = m.keys || {};
  if (part === 'in') return m.moneyIn;
  if (part === 'net') return m.moneyIn - (k.deposit || k.deposit_received || 0);
  if (part === 'deposit') return k.deposit || k.deposit_received || 0;
  if (['rent', 'revenue', 'extras', 'prepaid'].includes(part)) return m[part];
  return k[part] || 0;
}

/** Владелец (Алексей): его наличные — не касса компании */
export const isOwnerName = (name) => /alex|алекс|boss|kokon|owner|владел/i.test(name || '');

/* -------------------------------------------------------------- Отчёт */

const bangkokIso = (ms) => new Date(ms + BANGKOK_MS).toISOString().slice(0, 10);
const dayStart = (isoDate) => Date.parse(`${isoDate}T00:00:00+07:00`);
// Хозяин денег, а не сотрудник: его наличные «на руках» не считаем
const isOwner = (name) => /alex|boss|kokon/i.test(name || '');

/** Повтор того же отчёта тем же автором в течение 6 часов — оставляем последний; бронь и выдача одной аренды — одна выручка */
export function withoutRepeats(rows) {
  const kept = [];
  for (const row of rows) {
    const at = Date.parse(row.ts);
    // Строки идут по времени: смотрим назад только последние 6 часов
    for (let i = kept.length - 1; i >= 0 && (!kept[i] || at - kept[i].at < 6 * 3600000); i--) {
      const k = kept[i];
      if (k && k.author === row.author && k.kind === row.kind && sameText(k.text, row.text)) { kept[i] = null; break; }
    }
    kept.push({ ...row, at });
  }
  const list = kept.filter(Boolean);
  // «Booking», записанный выдачей, при «Rented» той же аренды — бронь: выручка одна (rentTwins.js)
  const booked = bookedAsRent(list);
  return booked.size ? list.map((r) => (booked.has(r.id) ? { ...r, kind: 'booking' } : r)) : list;
}

/**
 * Отчёты, которые портал написал в группу сам («To collect: 2,600» в продлении): долг в них есть, а деньги —
 * в записях портала (portalMoneyRows), поэтому здесь приход не считаем
 */
const portalReports = (rates, now) => withoutRepeats(db.raw.prepare(`SELECT id, ts, kind, author, author_name, text, data FROM wa_messages
  WHERE kind IN ('issue', 'extension', 'payment', 'changed') AND status != 'ignored' AND ts >= ? AND instr(COALESCE(text, ''), '[portal ') > 0 ORDER BY ts`)
  .all(isoOf(now - DEBT_DAYS * DAY_MS))).map((row) => ({ row, m: { ...moneyOf(row, rates), moneyIn: 0 } }));

/** Долги клиентов на сегодня — тот же список, что в «Финансах» (для «Клиентов») */
export function openDebts(rates, now, who) {
  const rows = [...withoutRepeats(db.raw.prepare(`SELECT id, ts, kind, author, author_name, text, data FROM wa_messages
    WHERE kind IN (${MONEY_KINDS.map(() => '?').join(',')}) AND status != 'ignored' AND ts >= ? AND instr(COALESCE(text, ''), '[portal ') = 0 ORDER BY ts`)
    .all(...MONEY_KINDS, isoOf(now - DEBT_DAYS * DAY_MS))), ...countedPortalRows()].filter((r) => r.at >= now - DEBT_DAYS * DAY_MS)
    .map((row) => ({ row, m: row.m || countedReport(row, rates) }));
  return findDebts([...rows, ...portalReports(rates, now)].sort((a, b) => a.row.at - b.row.at), now, who);
}

/**
 * Проданные машины за всё время: выручка (касса WS там, где она загружена, вне её —
 * отчёты группы), покупка и расходы по кассе WS, цена продажи и итог.
 */
function soldVehicles(parsed, soldMap) {
  if (!soldMap.size) return [];
  const meta = cashbookMeta();
  const cashFrom = meta ? Date.parse(meta.coveredFrom) : Infinity;
  const cashTo = meta ? Date.parse(meta.coveredTo) + 60000 : -Infinity;
  const rows = new Map([...soldMap.keys()].map((plate) => [plate, { revenue: 0, purchase: 0, repair: 0, other: 0, first: null, last: null }]));
  const seen = (r, iso) => {
    if (!r.first || iso < r.first) r.first = iso;
    if (!r.last || iso > r.last) r.last = iso;
  };
  for (const { row, m } of parsed) {
    for (const plate of moneyPlates(m)) {
      const r = rows.get(plate);
      if (!r) continue;
      const share = shareOf(m, plate).revenue;
      seen(r, row.ts);
      if (share && (row.at < cashFrom || row.at >= cashTo)) r.revenue += share;
    }
  }
  if (meta) {
    for (const c of cashbookRows('0000', '9999')) {
      const r = c.plate && rows.get(c.plate);
      if (!r) continue;
      seen(r, c.ts);
      if (!r.vehicle && c.vehicle) r.vehicle = c.vehicle.replace(/\s*\(\d+\)\s*$/, '');
      const group = PURPOSE_GROUP[c.purpose];
      if (['rent', 'extras', 'prepaid'].includes(group)) r.revenue += c.income;
      else if (group === 'refund') r.revenue -= c.expense;
      else if (c.expense && group !== 'depositOut' && group !== 'transfer') {
        const key = PURPOSE_CATEGORY[c.purpose] || 'other';
        if (key === 'vehicles') r.purchase += c.expense;
        else if (key === 'repair') r.repair += c.expense;
        else if (!STAFF_PAY.has(key) && !['office', 'ads', 'personal'].includes(key)) r.other += c.expense;
      }
    }
  }
  return [...rows].map(([plate, r]) => {
    const sold = soldMap.get(plate);
    const out = { plate, model: sold.model || sold.wsModel || r.vehicle || null, soldOn: sold.soldOn, price: sold.price, revenue: round(r.revenue), purchase: round(r.purchase), repair: round(r.repair), other: round(r.other), first: r.first, last: r.last };
    return { ...out, result: out.revenue - out.purchase - out.repair - out.other + (out.price || 0) };
  }).sort((a, b) => String(b.soldOn || '').localeCompare(String(a.soldOn || '')) || b.revenue - a.revenue);
}

/**
 * Финансовый отчёт за период [from, to] (даты по Бангкоку, включительно).
 * Всё в батах (округлено), плюс наличные по валютам у тех, кто принял.
 */
export async function financeReport({ from, to }, now = Date.now(), { clientsVisible = false, timesheetVisible = false, investorsVisible = false } = {}) {
  refreshRates();
  const { rates, at: ratesAt, approximate } = currentRates();
  const start = dayStart(from);
  const end = dayStart(to) + DAY_MS;
  const days = Math.max(1, Math.round((end - start) / DAY_MS));
  // Все отчёты с деньгами: для периода, для загрузки машин (аренды до периода),
  // для наличных «на руках» и долгов (на сегодня)
  // Отчёты бота с меткой портала не считаем — эти деньги уже в портале (строки portalMoneyRows)
  const rows = [...withoutRepeats(db.raw.prepare(`
    SELECT id, ts, kind, author, author_name, text, data FROM wa_messages
    WHERE kind IN (${MONEY_KINDS.map(() => '?').join(',')}) AND ${COUNTED} AND ts < ? AND instr(COALESCE(text, ''), '[portal ') = 0
    ORDER BY ts`).all(...MONEY_KINDS, isoOf(Math.max(end, now + DAY_MS)))),
  // Запись портала, которую подтверждает отчёт группы (бухгалтер по чекам), — деньги считаются по отчёту
  ...countedPortalRows().filter((r) => r.at < Math.max(end, now + DAY_MS))].sort((a, b) => a.at - b.at);
  const twins = twinMap();
  const phones = await staffPhones();
  const who = (row) => phones.get(row.author) || row.author_name || (/^\d{8,}$/.test(row.author) ? `+${row.author}` : row.author);
  // Упоминание номером («@66…» или внутренний номер WhatsApp) → имя, под которым он пишет в группу
  const nameOf = db.raw.prepare("SELECT author_name FROM wa_messages WHERE author IN (?, ?) AND author_name IS NOT NULL AND author_name != '' ORDER BY ts DESC LIMIT 1");
  const lids = lidPhones();
  const receiverName = (name) => {
    if (!name || !/^\d{8,}$/.test(name)) return name;
    const phone = lids[name] || name;
    return phones.get(phone) || nameOf.get(phone, `lid:${name}`)?.author_name || (lids[name] ? `+${phone}` : `@${name}`);
  };

  // Сверка с кассой WS — там, где есть и касса, и отчёты группы
  const dataFrom = rows[0]?.ts || null;
  const cashMeta = cashbookMeta();
  const recStart = cashMeta && dataFrom ? Math.max(start, Date.parse(cashMeta.coveredFrom), Date.parse(dataFrom)) : null;
  const recEnd = cashMeta ? Math.min(end, Date.parse(cashMeta.coveredTo) + 60000) : null;
  const recOps = [];
  const notes = groupCashNotes(rates);

  const summary = { revenue: 0, rent: 0, extras: 0, prepaid: 0, prepaidUsed: 0, sold: 0, own: 0, moneyIn: 0, moneyOut: 0, depositsTaken: 0, reports: 0, inCash: 0, inTransfer: 0 };
  const months = new Map();
  const accounts = new Map();
  const monthOf = (at) => bangkokIso(at).slice(0, 7);
  const receivers = new Map();
  const operations = [];
  const revenueByPlate = new Map();
  const rentals = new Map();
  const forecast = { bookings: 0, total: 0, prepaid: 0, left: 0 };
  // Предоплаты всех будущих броней (без 30-дневного окна) — пассив в «💼 Балансе»
  const prepaidFuture = { sum: 0, count: 0, list: [] };
  const cancelled = cancelledReports();
  const today = bangkokIso(now);
  const in30 = bangkokIso(now + 30 * DAY_MS);
  const parsed = [];
  // Залоги: последний взятый по машине (для возврата без суммы залога в отчёте) и удержанное
  const lastDeposit = new Map();
  // Залог в валюте — по курсу дня возврата: взяли 500 $ и вернули 500 $ — разница курса не «удержано»
  const depositAt = (plate, at) => {
    const x = lastDeposit.get(plate);
    return x?.row ? shareOf(moneyOf(x.row, { ...ratesOn(at, rates) }), plate).deposit || x.thb : x?.thb || 0;
  };
  const withheld = { sum: 0, count: 0, noAmount: 0, list: [] };
  // Наличные у сотрудников: за период и за всё время (для «на руках»)
  const holders = new Map();
  const holder = (name) => holders.get(name) || holders.set(name, {
    name, received: 0, paidOut: 0, spent: 0, handed: 0, events: [], lastHandover: null, currencies: {}
  }).get(name);

  for (const row of rows) {
    const at = row.at;
    // Возврат залога, который записала бухгалтер, — по её записи (moneyTwins.js), отчёт группы второй раз не считаем
    const m = row.m || countedReport(row, rates);
    parsed.push({ row, m });
    const inPeriod = at >= start && at < end;
    // Периоды аренды по отчётам (для загрузки машин): выдача, продление, замена «куда»
    if (['issue', 'extension', 'changed', 'payment'].includes(row.kind) && m.from && m.to) {
      for (const p of m.plates) (rentals.get(p.plate) || rentals.set(p.plate, []).get(p.plate)).push([dayStart(p.from || m.from), dayStart(p.to || m.to)]);
    }
    // Брони на 30 дней вперёд — прогноз (по дате начала аренды, не по дате отчёта)
    // Повтор предоплаты (клиента перенесли на другую машину) — та же бронь, второй раз не считаем
    // Отменённая бронь в план не идёт, и её предоплату мы клиенту больше не должны (осталась у нас или вернули)
    const off = row.kind === 'booking' && !row.portal && m.from >= today ? reportClosed(cancelled, row.id, m.plates.map((p) => p.plate)) : null;
    if (row.kind === 'booking' && !off && !m.prepayRepeatOf && m.from && m.from >= today && m.from <= in30 && at >= now - 60 * DAY_MS) {
      forecast.bookings++;
      forecast.total += m.bookingTotal;
      forecast.prepaid += m.prepaid;
      forecast.left += m.left || Math.max(0, m.bookingTotal - m.prepaid);
    }
    if (row.kind === 'booking' && !off && m.prepaid && m.from && m.from >= today && at <= now && at >= now - 180 * DAY_MS) {
      prepaidFuture.sum += m.prepaid;
      prepaidFuture.count++;
      prepaidFuture.list.push({ src: 'group', id: row.id, plates: m.plates.map((p) => p.plate), from: m.from, prepaid: round(m.prepaid) });
    }
    // Заплатили и за машину, которую выдадут позже, — это тоже деньги клиента, пока её не отдали
    if (row.kind === 'issue' && m.ahead >= 1 && at <= now) {
      for (const n of m.next.filter((x) => x.thb >= 1 && x.from >= today)) {
        const thb = n.thb * Math.min(1, m.ahead / m.next.reduce((s, x) => s + x.thb, 0));
        prepaidFuture.sum += thb;
        prepaidFuture.count++;
        prepaidFuture.list.push({ src: 'group', id: row.id, plates: n.plate ? [n.plate] : [], from: n.from, prepaid: round(thb) });
      }
    }
    // Наличные: кто принял (или автор отчёта), кто вернул залог наличными
    // (кто — «by @…» в отчёте, иначе автор отчёта; одинаково для принятого и выданного)
    const cashHolder = receiverName(m.handBy || m.receiver) || who(row);
    if (m.cashIn && at <= now && !isOwner(cashHolder)) {
      const h = holder(cashHolder);
      h.events.push([at, m.cashIn]);
      if (inPeriod) {
        h.received += m.cashIn;
        for (const c of m.inHand || m.inCash) h.currencies[c.currency] = (h.currencies[c.currency] || 0) + c.amount;
      }
    }
    if (m.moneyOut && m.outCash && at <= now && !isOwner(cashHolder)) {
      const h = holder(cashHolder);
      h.events.push([at, -m.moneyOut]);
      if (inPeriod) h.paidOut += m.moneyOut;
    }
    // Бухгалтер внесла эти наличные в портал (подтвердила отчёт): у автора отчёта они уже сданы ей
    const confirmed = row.portal ? null : twins.byGroup.get(String(row.id));
    if (confirmed && m.cashIn && at <= now && !isOwner(cashHolder)) {
      let left = m.cashIn;
      for (const t of confirmed) {
        if (!t.cash || !t.cover.moneyIn || left <= 0) continue;
        const x = Math.min(t.thb, left);
        left -= x;
        if (sameName(t.by, cashHolder)) continue;
        const tAt = Math.max(at, Date.parse(t.at));
        if (tAt > now) continue;
        const h = holder(cashHolder);
        h.events.push([tAt, -x]);
        if (tAt >= start && tAt < end) h.handed += x;
      }
    }
    // Выдачу, бронь или продление оформил сотрудник в портале, а бухгалтер внесла эти деньги в кассу: у сотрудника они сданы
    const deskPaid = row.portal ? twins.deskByIssue.get(Number(String(row.id).slice(2))) : null;
    if (deskPaid?.some((t) => t.cash) && m.cashIn && !isOwner(cashHolder) && !sameName(deskPaid[0].by, cashHolder)) {
      const tAt = Math.max(at, ...deskPaid.map((t) => Date.parse(t.at)));
      if (tAt <= now) {
        const h = holder(cashHolder);
        h.events.push([tAt, -m.cashIn]);
        if (tAt >= start && tAt < end) h.handed += m.cashIn;
      }
    }
    // Удержано из залога: залог (из отчёта о возврате или из выдачи) минус возвращённое
    // Возврат, записанный и в группе, и бухгалтером, — один раз, по отчёту: в нём обе машины и весь залог
    const paidRefund = row.portal ? twins.outByPortal.get(Number(String(row.id).slice(2))) : null;
    if (paidRefund) {
      // Залог записан за машину до пересадки: он вернулся с другой — за этой его больше нет
      for (const p of m.plates) if (sameDeposit(lastDeposit.get(p.plate)?.thb, m.moneyOut) && !paidRefund.samePlate) lastDeposit.delete(p.plate);
    } else if (row.kind === 'return' && m.plates.length) {
      const dep = m.returnDeposit || m.plates.reduce((s, p) => s + depositAt(p.plate, at), 0);
      const back = m.moneyOutAll ?? m.moneyOut;
      if (inPeriod && dep) {
        if (!back) withheld.noAmount++;
        else if (dep - back >= 100) {
          withheld.sum += dep - back;
          withheld.count++;
          withheld.list.push({ id: row.id, ts: row.ts, plates: m.plates.map((p) => p.plate), deposit: round(dep), returned: round(back), withheld: round(dep - back), author: who(row) });
        }
      }
      for (const p of m.plates) lastDeposit.delete(p.plate);
    }
    if (m.deposit) for (const p of moneyPlates(m)) { const dep = shareOf(m, p).deposit; if (dep) lastDeposit.set(p, { thb: dep, row: !row.portal && foreign(m.depCur) ? row : null }); }

    if (!inPeriod) continue;
    const prepaid = newPrepaid(row, m);
    if (!row.portal && recStart !== null && at >= recStart && at < recEnd && (m.revenue || prepaid || m.deposit || m.moneyOutAll || m.moneyOut)) {
      recOps.push({ id: row.id, at, kind: row.kind, author: who(row), plates: m.plates.map((p) => p.plate), rent: m.rent, extras: m.extras, prepaid, deposit: m.deposit, out: m.moneyOutAll ?? m.moneyOut, shares: m.shares });
    }
    const refunds = twins.outByGroup.get(String(row.id));
    const byIssue = row.portal ? twins.issueByDesk.get(Number(String(row.id).slice(2))) : null;
    // Операция в портале, деньги которой внесла бухгалтер: сумма — в её записях
    const twinOut = row.twin?.part === 'issue' ? { twin: row.twin }
      : row.twin ? { twin: { groupId: row.twin.groupId, part: row.twin.part, src: row.twin.src, thb: row.twin.thb } }
      // Отчёт о возврате, залог из которого записала бухгалтер: сумма — в её записи
      : refunds ? { twin: { portalId: refunds[0].portalId, part: 'returned', src: refunds[0].src, thb: round(refunds.reduce((s, t) => s + t.thb, 0)), by: refunds[0].by } } : {};
    if (!m.revenue && !m.moneyIn && !m.moneyOut && !m.deposit && !prepaid && !m.prepaidUsed) {
      // Запись бухгалтера, которую целиком подтверждает отчёт группы (или отчёт о возврате, записанный бухгалтером): в списке видна, в суммах — нет
      if (twinOut.twin) {
        operations.push({ id: row.id, ts: row.ts, kind: row.kind, author: who(row), plates: m.plates.map((p) => p.plate),
          revenue: 0, moneyIn: 0, moneyOut: 0, deposit: 0, receiver: null, cash: m.cashLike, transfer: m.transferLike, keys: m.keys, ...twinOut });
      }
      continue;
    }
    summary.reports++;
    summary.revenue += m.revenue;
    summary.rent += m.rent;
    summary.extras += m.extras;
    summary.prepaid += prepaid;
    summary.prepaidUsed += m.prepaidUsed || 0;
    // Пришли, но не выручка: продажа техники и свои деньги со счёта (incomeNature.js)
    summary.sold += m.sale || 0;
    summary.own += m.own || 0;
    summary.moneyIn += m.moneyIn;
    summary.moneyOut += m.moneyOut;
    summary.depositsTaken += m.deposit;
    const month = months.get(monthOf(at)) || { month: monthOf(at), rent: 0, extras: 0, prepaid: 0, depositIn: 0, depositOut: 0, moneyIn: 0 };
    month.rent += m.rent;
    month.extras += m.extras;
    month.prepaid += prepaid;
    month.depositIn += m.deposit;
    month.depositOut += m.moneyOut;
    month.moneyIn += m.moneyIn;
    months.set(month.month, month);
    // Куда поступили деньги — как счета в кассе: наличные в офисе, счета Алексея по валютам
    if (m.moneyIn) {
      const receiver = receiverName(m.receiver) || '';
      const parts = m.inCash.map((c) => ({ ...c, thb: c.currency === 'THB' ? c.amount : c.amount * (ratesOn(at, rates)[c.currency] || 0) }));
      const partsTotal = parts.reduce((s, p) => s + p.thb, 0) || 1;
      for (const p of parts.length ? parts : [{ currency: 'THB', thb: m.moneyIn }]) {
        const share = parts.length ? (p.thb / partsTotal) * m.moneyIn : m.moneyIn;
        let account;
        if (/alex|boss/i.test(receiver)) account = `Alexey ${p.currency === 'USD' ? 'USDT/USD' : p.currency}`;
        else if (/kokon company|company/i.test(receiver)) account = 'Kokon Company THB';
        else if (receiver) account = 'Касса (наличные у сотрудников)';
        else if (m.transferLike && !m.cashLike) account = 'Переводы — счёт не указан';
        else account = 'Не указано';
        const a = accounts.get(account) || { account, thb: 0, currencies: {} };
        a.thb += share;
        a.currencies[p.currency] = (a.currencies[p.currency] || 0) + (p.amount || 0);
        accounts.set(account, a);
      }
    }
    if (m.moneyIn) {
      if (m.cashLike) summary.inCash += m.moneyIn;
      else if (m.transferLike) summary.inTransfer += m.moneyIn;
      const name = receiverName(m.receiver) || null;
      const r = receivers.get(name) || { name, thb: 0, count: 0, currencies: {} };
      r.thb += m.moneyIn;
      r.count++;
      for (const c of m.inCash) r.currencies[c.currency] = (r.currencies[c.currency] || 0) + c.amount;
      receivers.set(name, r);
    }
    // Выручка машины: её доля в отчёте, без разбивки — поровну
    if (m.revenue && m.plates.length) {
      for (const p of moneyPlates(m)) revenueByPlate.set(p, (revenueByPlate.get(p) || 0) + shareOf(m, p).revenue);
    }
    operations.push({
      id: row.id, ts: row.ts, kind: row.kind, author: who(row), plates: m.plates.map((p) => p.plate),
      revenue: m.revenue, moneyIn: m.moneyIn, moneyOut: m.moneyOut, deposit: m.deposit, receiver: receiverName(m.receiver),
      cash: m.cashLike, transfer: m.transferLike, keys: m.keys,
      ...(m.sale || m.own ? { nature: m.sale ? 'sale' : 'own', salePlate: m.salePlate } : {}),
      // Пояснение прихода и возврата залога из «＋ Операции»: «За что» и «Что произошло»
      ...(row.portal && ['income', 'deposit_refund'].includes(row.op) && (row.note || row.said) ? { note: joinNote(row.note, row.said) } : {}),
      ...(row.early ? { early: row.early } : {}),
      // «✓ подтверждено»: записи портала (бухгалтер по чекам) с теми же деньгами
      // или отчёт группы о возврате залога, который записала бухгалтер
      confirmed: confirmed ? confirmed.map((t) => ({ portalId: t.portalId, by: t.by, thb: t.thb, method: t.method, part: t.part, at: t.at, src: t.src, ...(t.note ? { note: t.note } : {}) }))
        : paidRefund ? [{ groupId: paidRefund.groupId, by: who(paidRefund.groupBy), thb: paidRefund.groupThb, method: paidRefund.method, part: 'returned', at: paidRefund.groupAt, src: paidRefund.src }]
          : byIssue ? [{ groupId: byIssue.groupId, by: who(byIssue.groupBy), thb: byIssue.groupThb, method: byIssue.method, part: 'issue', at: byIssue.groupAt, src: byIssue.src }] : undefined,
      ...twinOut
    });
  }

  // Сдача кассы и расходы наличными из группы («Cash handover:», «Expense: … cash»)
  for (const n of notes) {
    if (n.at > now) continue;
    const name = who(n);
    if (isOwner(name)) continue;
    if (n.type === 'handover') {
      const h = holder(name);
      h.events.push([n.at, null]);
      if (n.at >= start && n.at < end) h.handed += n.thb;
      h.lastHandover = Math.max(h.lastHandover || 0, n.at);
    } else if (n.inCash) {
      const h = holder(name);
      h.events.push([n.at, -n.thb]);
      if (n.at >= start && n.at < end) h.spent += n.thb;
    }
  }
  // Расходы наличными из «＋ Операция» — тоже потрачено из кассы сотрудника
  for (const e of portalExpensesBetween(0, now)) {
    // Из средств владельца — не из рук того, кто записал
    // Сдача, которой в записи прихода уже нет, — и на руках её не вычитаем второй раз
    if (e.method !== 'cash' || !e.by || isOwner(e.by) || e.ownerMoney || e.change === 'net') continue;
    const h = holder(e.by);
    h.events.push([e.at, -e.thb]);
    if (e.at >= start && e.at < end) h.spent += e.thb;
  }

  // Брони из «＋ Операция» — тоже в прогноз на 30 дней
  for (const b of portalBookingForecast()) {
    if (b.prepaid && b.from && b.from >= today) {
      prepaidFuture.sum += b.prepaid;
      prepaidFuture.count++;
      prepaidFuture.list.push({ src: 'portal', id: b.id || null, plates: b.plates || [], from: b.from, prepaid: round(b.prepaid) });
    }
    if (!b.from || b.from < today || b.from > in30) continue;
    forecast.bookings++;
    forecast.total += b.total;
    forecast.prepaid += b.prepaid;
    forecast.left += Math.max(0, b.total - b.prepaid);
  }

  // Возможный повтор: деньги уже записаны в портале (выдача, продление, приход), а кто-то ещё
  // написал их отчётом в группе — та же машина, в пределах 12 часов, та же сумма
  // Склеенные (moneyTwins.js) — уже не повтор; «Это разные деньги» — тоже не показываем
  const duplicates = [];
  const portalIn = parsed.filter(({ row, m }) => row.portal && !row.twin && m.moneyIn > 0 && m.plates.length);
  for (const { row, m } of parsed) {
    if (row.portal || !m.plates.length || !(m.moneyIn > 0 || m.revenue > 0 || m.deposit > 0) || row.at < start || row.at >= end) continue;
    const amounts = new Set([m.moneyIn, m.revenue, m.deposit, m.rent].filter((x) => x > 0).map(Math.round));
    const twin = portalIn.find(({ row: p, m: pm }) => Math.abs(p.at - row.at) < 12 * 3600000
      && pm.plates.some((x) => m.plates.some((y) => String(y.plate).replace(/\D/g, '') === String(x.plate).replace(/\D/g, '')))
      && amounts.has(Math.round(pm.moneyIn)) && twinDecision(String(p.id).slice(2), row.id)?.state !== 'apart');
    if (!twin) continue;
    // Какая часть отчёта совпала (для кнопки «Одни и те же деньги»)
    const x = Math.round(twin.m.moneyIn);
    const part = [['rent', m.rent], ['deposit', m.deposit], ['revenue', m.revenue], ['in', m.moneyIn]].find(([, v]) => Math.round(v) === x)?.[0] || 'in';
    duplicates.push({ groupId: row.id, portalId: twin.row.id, at: isoOf(row.at), portalAt: twin.row.ts, plate: twin.m.plates[0].plate, thb: round(twin.m.moneyIn), part, author: who(row), portalBy: twin.row.author });
  }
  // Склеено: запись портала подтверждает отчёт группы (за период — по времени отчёта или записи)
  const glued = [];
  for (const t of twins.byPortal.values()) {
    const g = twins.groups.get(t.groupId);
    const pAt = Date.parse(t.at);
    const gAt = Date.parse(t.groupAt);
    if (!((pAt >= start && pAt < end) || (gAt >= start && gAt < end))) continue;
    glued.push({ portalId: t.portalId, groupId: t.groupId, plate: t.plate, thb: t.thb, part: t.part, src: t.src, approx: Boolean(t.approx), method: t.method, note: t.note || '',
      portalAt: t.at, portalBy: t.by, at: t.groupAt, groupKind: t.groupKind, author: g ? who(g) : null, partThb: g ? round(partThb(g.m, t.part)) : null });
  }
  // Возвраты залога и выдачи в портале: посчитана запись бухгалтера, отчёт или выдача — подтверждение
  for (const t of [...twins.outByPortal.values(), ...twins.issueByDesk.values()]) {
    const pAt = Date.parse(t.at);
    const gAt = Date.parse(t.groupAt);
    if (!((pAt >= start && pAt < end) || (gAt >= start && gAt < end))) continue;
    glued.push({ portalId: t.portalId, groupId: t.groupId, plate: t.plate, thb: t.thb, part: t.part, op: t.op, src: t.src, approx: t.approx ?? Math.abs(t.thb - t.groupThb) > 1, method: t.method,
      portalAt: t.at, portalBy: t.by, at: t.groupAt, groupKind: t.groupKind, author: who(t.groupBy), partThb: t.groupThb, viaPortal: t.groupId.startsWith('pm') || undefined });
  }
  glued.sort((a, b) => String(b.at).localeCompare(String(a.at)));

  const debtList = findDebts([...parsed, ...portalReports(rates, now)].sort((a, b) => a.row.at - b.row.at), now, who);
  const asks = debtAnswers();
  const overdue = debtList.filter((d) => d.overdue);
  const upcoming = debtList.filter((d) => !d.overdue);

  // Депозиты на руках сейчас: машины в аренде по группе → депозит из их последней выдачи
  let depositsHeld = 0;
  let depositsHeldCars = 0;
  for (const [plate, g] of groupStatusByPlate()) {
    // Проданная машина «в аренде» по группе — просто не написали возврат
    if (g.status !== 'rent' || isSold(plate)) continue;
    const row = db.raw.prepare('SELECT id, kind, author, text, data, ts FROM wa_messages WHERE id = ?').get(g.id);
    if (!row) continue;
    const m = moneyOf(row, rates);
    // Аренда с пересадкой: залог вернут с последней машиной, а пока клиент на первой — он у нас за неё
    const dep = m.sameRent && m.plates[0]?.plate === plate ? m.deposit : shareOf(m, plate).deposit;
    if (!dep) continue;
    depositsHeld += dep;
    depositsHeldCars++;
  }

  // Расходы за период и за окно прибыли (где есть отчёты группы — выручка считается только там)
  const expenses = expensesFor(start, end, cashMeta, notes);
  const profitStart = dataFrom ? Math.max(start, dayStart(bangkokIso(Date.parse(dataFrom)))) : start;
  const profitExpenses = profitStart < end ? (profitStart === start ? expenses : expensesFor(profitStart, end, cashMeta, notes)) : null;
  const expensesKnown = Boolean(profitExpenses && (profitExpenses.cashFrom || profitExpenses.groupReports || profitExpenses.portalExpenses));
  const salary = salaryByTimesheet(from, to, phones);
  // Доля инвесторов — владельцу и админу (investorsVisible): из прибыли вычитается, их выплаты — не наш расход
  const invDays = investorsVisible && profitStart < end ? investorProfitByDay(bangkokIso(profitStart), bangkokIso(end - 1), now) : null;
  const totalOf = (map) => round([...(map || new Map()).values()].reduce((s, x) => s + x, 0));
  const investorsShare = totalOf(invDays?.share);
  const investorsPaid = totalOf(invDays?.payouts);

  // Машины: выручка, загрузка, ремонт и прочие расходы (касса WS, «Expense:»), кредит
  let fleetUnits = [];
  try {
    fleetUnits = (await getFleet()).units || [];
  } catch { /* без таблицы — только машины из отчётов */ }
  const loanMap = loans();
  const investorCars = investorPlateKeys();
  const vehicles = new Map();
  for (const u of fleetUnits) {
    const plate = plateKey(u.plate);
    if (plate) vehicles.set(plate, { plate, model: u.model || `${u.brand || ''} ${u.modelName || ''}`.trim() || null, type: u.type || null });
  }
  // Проданные — в таблице только если в периоде у них были аренды или расходы (с пометкой «продана»)
  const soldMap = new Map(soldList().map((r) => [r.plate, r]));
  for (const plate of new Set([...revenueByPlate.keys(), ...rentals.keys(), ...expenses.byPlate.keys(), ...Object.keys(loanMap)])) {
    if (vehicles.has(plate)) continue;
    const sold = soldMap.get(plate);
    if (sold && !revenueByPlate.has(plate) && !expenses.byPlate.has(plate) && !(rentals.get(plate) || []).some(([a, b]) => b > start && a < end)) continue;
    vehicles.set(plate, { plate, model: sold ? sold.model || sold.wsModel : null, type: null });
  }
  const vehicleRows = [...vehicles.values()].map((v) => {
    // Дни аренды в периоде: объединяем пересекающиеся периоды
    const spans = (rentals.get(v.plate) || []).map(([a, b]) => [Math.max(a, start), Math.min(b, end)]).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
    let rented = 0;
    let cursor = -Infinity;
    for (const [a, b] of spans) {
      const fromMs = Math.max(a, cursor);
      if (b > fromMs) rented += b - fromMs;
      cursor = Math.max(cursor, b);
    }
    const rentedDays = Math.round(rented / DAY_MS);
    const costs = expenses.byPlate.get(v.plate) || { repair: 0, other: 0, items: [] };
    const sold = soldMap.get(v.plate) || null;
    // Кредит проданной машины не начисляем; за машину инвестора — его расход, а не наш
    const loanMonthly = sold || investorCars.has(canonKey(v.plate)) ? 0 : loanMap[v.plate] || 0;
    const loan = round((loanMonthly * days) / 30.44);
    const revenue = round(revenueByPlate.get(v.plate) || 0);
    return {
      ...v, revenue, rentedDays, utilization: Math.min(100, Math.round((rentedDays / days) * 100)),
      repair: round(costs.repair), otherCosts: round(costs.other), loanMonthly, loan,
      costItems: (costs.items || []).sort((x, y) => String(x.at).localeCompare(String(y.at))),
      result: revenue - round(costs.repair) - round(costs.other) - loan,
      sold: sold ? { soldOn: sold.soldOn, price: sold.price } : null
    };
  }).sort((a, b) => b.revenue - a.revenue || b.rentedDays - a.rentedDays);

  // «На руках» — с последней сдачи кассы (считаем, что сдают всё). Кто сдачу ещё не
  // отмечает — цифры нет: без сдачи сумма только растёт и ничего не значит
  const holderRows = [...holders.values()].map((h) => {
    let onHand = null;
    if (h.lastHandover) {
      onHand = h.events.filter(([at, d]) => at > h.lastHandover && d !== null).reduce((s, [, d]) => s + d, 0);
    }
    return {
      name: h.name, received: round(h.received), paidOut: round(h.paidOut), spent: round(h.spent), handed: round(h.handed),
      currencies: h.currencies, lastHandover: h.lastHandover ? isoOf(h.lastHandover) : null, onHand: onHand === null ? null : round(onHand)
    };
  }).filter((h) => h.received || h.paidOut || h.spent || h.handed || h.onHand)
    .sort((a, b) => (b.onHand ?? -Infinity) - (a.onHand ?? -Infinity) || b.received - a.received);
  const team = holderRows.reduce((t, h) => ({
    received: t.received + h.received, paidOut: t.paidOut + h.paidOut, spent: t.spent + h.spent, handed: t.handed + h.handed
  }), { received: 0, paidOut: 0, spent: 0, handed: 0 });

  for (const k of Object.keys(summary)) summary[k] = round(summary[k]);
  const roundAll = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? round(v) : v]));
  const { byPlate, ...expensesOut } = expenses;
  return {
    period: { from, to, days },
    // Данные группы есть не с начала года — портал покажет, с какой даты
    dataFrom,
    cashbook: cashMeta,
    profit: {
      from: isoOf(profitStart), to: isoOf(end),
      revenue: summary.revenue,
      expenses: expensesKnown ? profitExpenses.total - investorsPaid : null,
      result: expensesKnown ? summary.revenue - profitExpenses.total + investorsPaid - investorsShare : null,
      ...(invDays ? { investors: investorsShare } : {}),
      expensesFrom: profitExpenses?.cashFrom || null,
      expensesTo: profitExpenses?.cashTo || null
    },
    wsCheck: recStart !== null && recEnd > recStart ? wsCheck(recStart, recEnd, recOps, clientsVisible) : null,
    expenses: { ...expensesOut, salary: { ...salary, people: timesheetVisible ? salary.people : [] } },
    cash: {
      holders: holderRows,
      team: { ...team, net: team.received - team.paidOut - team.spent - team.handed },
      handoverReports: notes.filter((n) => n.type === 'handover').length,
      expenseReports: notes.filter((n) => n.type === 'expense').length,
      office: expenses.ws ? { in: expenses.ws.officeIn, out: expenses.ws.officeOut, toOwner: expenses.ws.officeToOwner, fromOwner: expenses.ws.officeFromOwner } : null
    },
    months: [...months.values()].map(roundAll).sort((a, b) => a.month.localeCompare(b.month)),
    accounts: [...accounts.values()].map((a) => ({ ...a, thb: round(a.thb) })).sort((a, b) => b.thb - a.thb),
    rates: { rates, at: ratesAt, approximate },
    summary,
    receivers: [...receivers.values()].map((r) => ({ ...r, thb: round(r.thb) })).sort((a, b) => (a.name === null) - (b.name === null) || b.thb - a.thb),
    deposits: {
      held: round(depositsHeld), cars: depositsHeldCars, taken: summary.depositsTaken, returned: summary.moneyOut,
      withheld: round(withheld.sum), withheldCount: withheld.count, noAmount: withheld.noAmount,
      withheldList: withheld.list.sort((a, b) => b.withheld - a.withheld).slice(0, 30)
    },
    debts: {
      overdueSum: overdue.reduce((s, d) => s + d.amount, 0), overdueCount: overdue.length,
      // Для «💼 Баланса»: просрочка до 30 дней и старше (старше — «под вопросом», в капитал не входит)
      late30Sum: overdue.filter((d) => d.late <= 30).reduce((s, d) => s + d.amount, 0), late30Count: overdue.filter((d) => d.late <= 30).length,
      oldSum: overdue.filter((d) => d.late > 30).reduce((s, d) => s + d.amount, 0), oldCount: overdue.filter((d) => d.late > 30).length,
      upcomingSum: upcoming.reduce((s, d) => s + d.amount, 0), upcomingCount: upcoming.length,
      // ask — спросили бухгалтера «клиент заплатил?» и что ответила (debtAsk.js)
      list: debtList.slice(0, 60).map((x) => (asks.has(x.id) ? { ...x, ask: asks.get(x.id) } : x))
    },
    forecast: { ...forecast, total: round(forecast.total), prepaid: round(forecast.prepaid), left: round(forecast.left) },
    prepaidFuture: { sum: round(prepaidFuture.sum), count: prepaidFuture.count, list: prepaidFuture.list.sort((a, b) => a.from.localeCompare(b.from)).slice(0, 80) },
    duplicates: duplicates.slice(0, 30),
    glued: glued.slice(0, 60),
    gluedCount: glued.length,
    gluedSum: round(glued.reduce((x, t) => x + t.thb, 0)),
    // Бухгалтер внёс сумму заново, старую строку убрал из Daily Report — старая не считается (moneyReplaced.js)
    replaced: replacedRows(start, end),
    vehicles: vehicleRows,
    soldVehicles: soldVehicles(parsed, soldMap),
    loans: loanMap,
    // Кредиты с остатком долга (платёж в месяц, остаток, платежи «🏦 Кредит»)
    loanList: loanDetails(null, now),
    operations: operations.reverse().slice(0, 300)
  };
}

/* ------------------------------------------------------- Сверка с кассой WS */

const CHECK_KEYS = [
  ['rent', 'Оплата за аренду'],
  ['extras', 'Оплата за доп. услуги'],
  ['prepaid', 'Предоплата за заявку/бронь'],
  ['depositIn', 'Внесение залога'],
  ['depositOut', 'Возврат залога']
];
const MATCH_MS = 3 * DAY_MS;
const roundValues = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, round(v)]));

/**
 * Сверка за окно [a, b): по статьям, месяцам, машинам и операциям.
 * Операции: оплата в кассе по брони (н/д) ↔ отчёт в группе по той же машине ±3 дня.
 */
function wsCheck(a, b, groupOps, clientsVisible) {
  const ws = cashbookRows(new Date(a).toISOString(), new Date(b).toISOString());
  const empty = () => Object.fromEntries(CHECK_KEYS.map(([k]) => [k, 0]));
  const wsSum = empty();
  const grSum = empty();
  const months = new Map();
  const monthRow = (m) => months.get(m) || months.set(m, { month: m, ws: empty(), group: empty() }).get(m);
  const plates = new Map();
  const plateRow = (p, vehicle) => plates.get(p) || plates.set(p, { plate: p, vehicle: vehicle || null, ws: 0, group: 0 }).get(p);

  for (const r of ws) {
    const key = PURPOSE_GROUP[r.purpose];
    if (!key || !(key in wsSum)) continue;
    const value = key === 'depositOut' ? r.expense : r.income;
    wsSum[key] += value;
    monthRow(bangkokIso(Date.parse(r.ts)).slice(0, 7)).ws[key] += value;
    if (r.plate && ['rent', 'extras', 'prepaid'].includes(key)) plateRow(r.plate, r.vehicle).ws += value;
  }
  for (const o of groupOps) {
    const vals = { rent: o.rent, extras: o.extras, prepaid: o.prepaid, depositIn: o.deposit, depositOut: o.out };
    const mr = monthRow(bangkokIso(o.at).slice(0, 7));
    for (const [k] of CHECK_KEYS) { grSum[k] += vals[k]; mr.group[k] += vals[k]; }
    // Выручка машины по группе: аренда + доп. услуги (предоплата входит в аренду при выдаче)
    for (const p of o.shares ? o.shares.map((x) => x.plate) : o.plates) plateRow(p).group += o.shares ? o.shares.find((x) => x.plate === p).revenue : (o.rent + o.extras) / Math.max(1, o.plates.length);
  }

  // Операции: брони кассы (аренда, залог, предоплата) ↔ отчёты группы по той же машине
  const bookings = new Map();
  for (const r of ws) {
    const key = PURPOSE_GROUP[r.purpose];
    if (!['rent', 'prepaid', 'depositIn', 'extras'].includes(key) || !r.income) continue;
    const id = r.booking || `${r.plate || r.vehicle}|${r.ts.slice(0, 10)}`;
    const bk = bookings.get(id) || bookings.set(id, { booking: r.booking, plate: r.plate, vehicle: r.vehicle, client: r.client, ts: r.ts, times: [], sum: 0 }).get(id);
    bk.times.push(Date.parse(r.ts));
    bk.sum += r.income;
  }
  const usedGroup = new Set();
  const wsOnly = [];
  for (const bk of bookings.values()) {
    const match = groupOps.find((o) => o.plates.includes(bk.plate) && bk.times.some((t) => Math.abs(t - o.at) <= MATCH_MS));
    if (match) {
      for (const o of groupOps) if (o.plates.includes(bk.plate) && bk.times.some((t) => Math.abs(t - o.at) <= MATCH_MS)) usedGroup.add(o.id);
      continue;
    }
    wsOnly.push({ ts: bk.ts, plate: bk.plate, vehicle: bk.vehicle, booking: bk.booking, client: clientsVisible ? bk.client : null, sum: round(bk.sum) });
  }
  const groupOnly = groupOps
    .filter((o) => !usedGroup.has(o.id) && (o.rent + o.extras + o.prepaid + o.deposit) > 0)
    .filter((o) => !o.plates.length || !ws.some((r) => r.plate && o.plates.includes(r.plate) && Math.abs(Date.parse(r.ts) - o.at) <= MATCH_MS))
    .map((o) => ({ id: o.id, ts: new Date(o.at).toISOString(), kind: o.kind, author: o.author, plates: o.plates, sum: round(o.rent + o.extras + o.prepaid + o.deposit) }));

  const byDiff = (x, y) => Math.abs(y.ws - y.group) - Math.abs(x.ws - x.group);
  return {
    from: new Date(a).toISOString(),
    to: new Date(b).toISOString(),
    categories: CHECK_KEYS.map(([k, label]) => ({ key: k, label, ws: round(wsSum[k]), group: round(grSum[k]) })),
    months: [...months.values()].sort((x, y) => x.month.localeCompare(y.month))
      .map((m) => ({ month: m.month, ws: roundValues(m.ws), group: roundValues(m.group) })),
    vehicles: [...plates.values()].map((v) => ({ ...v, ws: round(v.ws), group: round(v.group) }))
      .filter((v) => Math.abs(v.ws - v.group) >= 500).sort(byDiff).slice(0, 25),
    wsOnly: wsOnly.sort((x, y) => y.sum - x.sum).slice(0, 60),
    wsOnlyCount: wsOnly.length,
    wsOnlySum: round(wsOnly.reduce((s, x) => s + x.sum, 0)),
    groupOnly: groupOnly.sort((x, y) => y.sum - x.sum).slice(0, 60),
    groupOnlyCount: groupOnly.length,
    groupOnlySum: round(groupOnly.reduce((s, x) => s + x.sum, 0))
  };
}
