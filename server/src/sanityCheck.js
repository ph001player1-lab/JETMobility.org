/**
 * ============================================================================
 * 🌙 Ночная проверка здравого смысла (решение владельца 25.12)
 * ============================================================================
 * Каждую ночь портал ищет в своих данных то, чего не бывает, — ошибки, которые прошли мимо всех правил:
 *  - two_rents   одна машина в двух арендах в одни дни (дольше суток);
 *  - same_client один клиент «взял» две машины в одни дни за одни деньги, а номера отличаются одной цифрой;
 *  - dates       в отчёте дата «по» раньше даты «с», срок больше года или выдача за месяц до самого отчёта;
 *  - days        в отчёте «7 days», а между датами другое число дней;
 *  - one_day     бронь или выдача на один день за сумму больше обычной суточной;
 *  - price_day   цена за день в разы больше или меньше обычной у этой машины: лишний или пропущенный ноль;
 *  - total       аренда и доставка не складываются в «Total» отчёта;
 *  - deposit     вернули залога больше, чем взяли;
 *  - km          пробег меньше, чем был раньше, или вырос больше, чем на 1 500 км в день;
 *  - unknown     в отчёте машина, которой нет в парке;
 *  - money_day   у бухгалтера и в группе по одной машине за день разные суммы;
 *  - money_twice в сверке одни и те же деньги посчитаны дважды (сумма портала ровно вдвое больше, чем у бухгалтера);
 *  - money_cur   бухгалтер и отчёт группы называют одну и ту же сумму в рублях, долларах или евро, а записи не склеены;
 *  - swap_quiet  клиент вернул не ту машину, что числится в его аренде, а отчёта о замене нет;
 *  - rent_over   за аренду машины инвестора записано больше, чем она стоит по отчёту: в неё попал залог или доставка;
 *  - double      два одинаковых отчёта стали двумя карточками: та же машина, те же даты и сумма.
 * Находки — в журнале ошибок (area 'sanity'): каждая один раз, исчезла причина — закрывается сама. В группу и людям
 * ничего не отправляется (владелец 25.12: «такие простыни не выкатывают»).
 * ============================================================================
 */
import * as db from './db.js';
import { DAY_MS, bangkokDay, addDaysIso, nowIso } from './util.js';
import { recordOf } from './reportRecord.js';
import { REPORT_KINDS } from './reportLibrary.js';
import { rentCardsBetween, unissuedBookings } from './deals.js';
import { listVehicles, keyOf } from './fleetStore.js';
import { canonKey } from './plateAlias.js';
import { reconcile } from './finbot.js';
import { currencyRepeats } from './moneyTwins.js';
import { moneyEvents, unclearSwaps } from './investorLedger.js';

const DAYS_BACK = 60;
const MONEY_DAYS = 14;
const KM_PER_DAY = 1500;
// Высокий сезон и сутки вместо месяца меняют цену раза в три-четыре; в шесть — это уже лишний ноль
const PRICE_TIMES = 6;

let Q = null;
const q = () => Q || (Q = {
  rows: db.raw.prepare(`SELECT id, ts, author, text, kind, status, data FROM wa_messages WHERE source = 'live' AND repeat_of IS NULL AND status != 'ignored'
    AND kind IN (${REPORT_KINDS.map(() => '?').join(', ')}) AND ts > ? ORDER BY ts`),
  open: db.raw.prepare("SELECT id, key FROM error_log WHERE area = 'sanity' AND gone_at IS NULL"),
  put: db.raw.prepare(`INSERT INTO error_log (key, at, ts, area, type, source, message_id, plate, data) VALUES (?, ?, ?, 'sanity', ?, 'night', ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET data = excluded.data, gone_at = NULL`),
  gone: db.raw.prepare('UPDATE error_log SET gone_at = ? WHERE id = ?'),
  list: db.raw.prepare("SELECT * FROM error_log WHERE area = 'sanity' AND gone_at IS NULL ORDER BY ts DESC"),
  closed: db.raw.prepare("SELECT COUNT(*) n FROM error_log WHERE area = 'sanity' AND gone_at > ?")
});
const parse = (s, d) => { try { return JSON.parse(s) ?? d; } catch { return d; } };
const dayMs = (iso) => Date.parse(`${iso}T00:00:00Z`);
const daysBetween = (a, b) => Math.round((dayMs(b) - dayMs(a)) / DAY_MS);
const isoDay = (ms) => bangkokDay(ms);
const oneDigit = (a, b) => a.length === b.length && [...a].filter((c, i) => c !== b[i]).length === 1;

/* ------------------------------------------------------------ Отчёты */

// Сообщение, которое портал отправил сам: «[portal #51 · …]» — его числа взяты из портала, а не прочитаны
const PORTAL_MARK = /\[portal #(op)?\d+/i;

function reportFindings(rows, add, cardOf) {
  const fleet = new Set(listVehicles().map((v) => keyOf(v.plate)));
  const twins = new Map();
  const km = new Map();
  const prices = new Map();
  for (const row of rows) {
    const data = parse(row.data, {});
    const f = data.fields || {};
    const r = recordOf(row);
    const plate = r.main[0] || r.to || r.from || null;
    const put = (type, extra) => add({ key: `${type}:${row.id}`, type, ts: row.ts, messageId: row.id, plate, ...extra });
    const own = PORTAL_MARK.test(row.text);
    for (const p of own ? [] : data.plates || []) {
      if (p.role !== 'mention' && !fleet.has(canonKey(p.plate))) add({ key: `unknown:${row.id}:${p.plate}`, type: 'unknown', ts: row.ts, messageId: row.id, plate: p.plate, vars: { kind: row.kind } });
    }
    const term = ['booking', 'issue', 'extension'].includes(row.kind);
    if (term && r.dFrom && r.dTo) {
      const n = daysBetween(r.dFrom, r.dTo);
      if (n < 0 || n > 400 || (row.kind === 'issue' && daysBetween(r.dFrom, isoDay(Date.parse(row.ts))) > 30)) put('dates', { vars: { from: r.dFrom, to: r.dTo } });
      else if (!(f.blocks || []).length && Number(f.days) > 0 && (Number(f.days) < n - 1 || Number(f.days) > n + 2)) put('days', { vars: { from: r.dFrom, to: r.dTo, days: Number(f.days), n } });
      else if (n === 0 && r.rent && r.rent.currency === 'THB' && r.rent.amount > 6000) put('one_day', { vars: { from: r.dFrom, sum: r.rent.amount } });
      // Бесплатную и символическую аренду («100 thb») не сравниваем: это не ошибка в нуле
      if (n > 0 && plate && r.main.length === 1 && !r.parts && r.rent?.currency === 'THB' && r.rent.amount > 100) {
        const k = canonKey(plate);
        if (!prices.has(k)) prices.set(k, []);
        prices.get(k).push({ per: r.rent.amount / n, n, sum: r.rent.amount, put });
      }
    }
    const total = (f.money || []).filter((m) => m.key === 'total' || /^total\b/i.test(m.label || ''));
    const t = total.length === 1 && total[0].amounts?.[0];
    if (term && !own && t && t.currency === 'THB' && r.rent?.currency === 'THB' && !(f.money || []).some((m) => m.plate)) {
      const parts = (f.money || []).filter((m) => m.amounts?.[0]?.currency === 'THB' && !['total', 'received', 'booking_received', 'left', 'to_receive', 'deposit_received', 'extra_received'].includes(m.key) && m !== total[0]);
      const sums = parts.map((m) => m.amounts[0].amount);
      const base = r.rent.amount;
      // Любое сочетание строк с арендой даёт итог — всё сходится (залог в «Total» пишут по-разному)
      const rest = sums.filter((x, i) => i !== parts.findIndex((m) => m.amounts[0].amount === base));
      // «Total» пишут и до вычета предоплаты, и после
      const paid = [0, ...(f.money || []).filter((m) => ['received', 'booking_received'].includes(m.key) && m.amounts?.[0]?.currency === 'THB').map((m) => m.amounts[0].amount)];
      let ok = false;
      for (let mask = 0; mask < 2 ** Math.min(rest.length, 8) && !ok; mask += 1) {
        const sum = base + rest.reduce((s, x, i) => s + (mask >> i & 1 ? x : 0), 0);
        ok = paid.some((x) => Math.abs(sum - x - t.amount) <= 1);
      }
      if (!ok) put('total', { vars: { rent: base, total: t.amount } });
    }
    if (term && plate && r.dFrom && r.rent) {
      const k = [row.kind, canonKey(plate), r.dFrom, r.dTo, r.rent.amount, r.rent.currency].join('|');
      const was = twins.get(k);
      if (was && cardOf(was) && cardOf(row.id) && cardOf(was) !== cardOf(row.id)) put('double', { vars: { from: r.dFrom, to: r.dTo, sum: r.rent.amount, other: was } });
      else if (!was) twins.set(k, row.id);
    }
    for (const m of f.mileage || []) {
      const p = m.plate || (r.main.length === 1 ? r.main[0] : null);
      // «576.2 (trip km)» — счётчик поездки, а не пробег
      if (own || !p || !Number.isInteger(m.km) || m.km < 1000) continue;
      const k = canonKey(p);
      if (!km.has(k)) km.set(k, []);
      km.get(k).push({ km: m.km, ts: row.ts, id: row.id, plate: p });
    }
  }
  // Обычная цена — середина остальных аренд этой машины; сравнивать не с чем, если их меньше трёх
  for (const list of prices.values()) {
    for (const x of list) {
      const rest = list.filter((y) => y !== x).map((y) => y.per).sort((a, b) => a - b);
      if (rest.length < 3) continue;
      const usual = rest[Math.floor(rest.length / 2)];
      if (x.per >= usual * PRICE_TIMES || x.per * PRICE_TIMES <= usual) x.put('price_day', { vars: { sum: x.sum, days: x.n, per: Math.round(x.per), usual: Math.round(usual) } });
    }
  }
  // Пробег сравниваем с соседями: выбивается одно число — ошибка в нём, а не во всех следующих
  for (const list of km.values()) {
    let last = null;
    list.forEach((x, i) => {
      if (!last) { last = x; return; }
      const days = Math.max(1, (Date.parse(x.ts) - Date.parse(last.ts)) / DAY_MS);
      const low = x.km < last.km - 100;
      const high = x.km - last.km > KM_PER_DAY * days;
      if (!low && !high) { last = x; return; }
      const next = list[i + 1];
      // Следующий пробег подтверждает этот — ошиблись раньше
      const wrong = next && next.km >= x.km && next.km - x.km < KM_PER_DAY * 5 && low ? last : x;
      add({ key: `km:${wrong.id}:${wrong.plate}`, type: 'km', ts: wrong.ts, messageId: wrong.id, plate: wrong.plate, vars: { km: wrong.km, near: wrong === x ? last.km : x.km } });
      if (wrong === last) last = x;
    });
  }
}

/* ------------------------------------------------------------ Аренды */

const phoneOf = (c) => String(c.client?.phone || '').replace(/\D/g, '').slice(-9);
const clientKey = (c) => phoneOf(c) || String(c.client?.name || '').trim().toLowerCase();

function rentFindings(cards, now, add) {
  const byCar = new Map();
  for (const c of cards) {
    for (const p of c.parts) {
      if (p.start == null || p.start > now) continue;
      const k = keyOf(p.v.plate);
      if (!byCar.has(k)) byCar.set(k, []);
      byCar.get(k).push({ c, from: p.start, to: p.end ?? now, plate: p.v.plate });
    }
  }
  for (const list of byCar.values()) {
    for (const [i, a] of list.entries()) {
      for (const b of list.slice(i + 1)) {
        if (a.c === b.c || Math.min(a.to, b.to) - Math.max(a.from, b.from) <= DAY_MS) continue;
        const [x, y] = a.from <= b.from ? [a, b] : [b, a];
        add({ key: `two_rents:${[x.c.id, y.c.id].sort((m, n) => m - n).join('-')}`, type: 'two_rents', ts: new Date(y.from).toISOString(), plate: x.plate,
          vars: { a: x.c.num, aId: x.c.id, bId: y.c.id, aFrom: isoDay(x.from), aTo: isoDay(x.to), b: y.c.num, bFrom: isoDay(y.from), bTo: isoDay(y.to) } });
      }
    }
  }
  const starts = cards.filter((c) => clientKey(c)).map((c) => ({ c, key: clientKey(c), plate: c.parts[0].v.plate, from: c.start, to: c.parts[0].to || null }));
  for (const [i, a] of starts.entries()) {
    for (const b of starts.slice(i + 1)) {
      if (a.key !== b.key || Math.abs(a.from - b.from) > DAY_MS || !oneDigit(keyOf(a.plate), keyOf(b.plate))) continue;
      add({ key: `same_client:${[a.c.id, b.c.id].join('-')}`, type: 'same_client', ts: new Date(b.from).toISOString(), plate: b.plate, vars: { a: a.c.num, b: b.c.num, aId: a.c.id, bId: b.c.id, other: a.plate } });
    }
  }
}

/** Залог: взяли по отчёту о выдаче (или брони) и вернули по отчёту о возврате. Меньше — удержания, это бывает; больше — нет */
function depositFindings(cards, rows, add) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const c of cards) {
    const last = c.parts.at(-1);
    const back = last.closedBy?.src === 'group' && last.closedBy.kind === 'return' ? byId.get(last.closedBy.ref) : null;
    const given = back ? recordOf(back).deposit : null;
    if (!given) continue;
    const taken = c.parts.flatMap((p) => [p.opener, ...(p.steps || [])]).filter((s) => s?.src === 'group').map((s) => byId.get(s.ref)).filter(Boolean)
      .concat((c.bookings || []).flatMap((b) => (b.card?.parts || []).map((p) => byId.get(p.opener?.ref))).filter(Boolean))
      .map((r) => recordOf(r).deposit).filter(Boolean);
    if (!taken.length || !taken.every((x) => x.currency === given.currency) || taken.some((x) => x.amount >= given.amount)) continue;
    const sum = taken.reduce((s, x) => s + x.amount, 0);
    if (sum >= given.amount) continue;
    add({ key: `deposit:${back.id}`, type: 'deposit', ts: back.ts, messageId: back.id, plate: last.v.plate,
      vars: { num: c.num, id: c.id, taken: Math.max(...taken.map((x) => x.amount)), given: given.amount, currency: given.currency } });
  }
}

/** Деньги за день по машине: у бухгалтера одна сумма, в группе другая. Сегодня и вчера ещё могут дописать */
function moneyFindings(now, add) {
  for (const x of currencyRepeats(now - DAYS_BACK * DAY_MS)) {
    add({ key: `money_cur:${x.portalId}`, type: 'money_cur', ts: new Date(x.at).toISOString(), plate: x.plate, messageId: x.groupId, vars: { amount: x.amount, currency: x.currency, thb: x.thb } });
  }
  const to = addDaysIso(bangkokDay(now), -2);
  for (const d of reconcile({ from: addDaysIso(to, -MONEY_DAYS), to }, now).days) {
    for (const v of d.vehicles || []) {
      if (v.status !== 'diff') continue;
      const a = v.accountant || {};
      const g = v.portal || {};
      // Чем отличаются: только строки с разницей больше 3 % (курс доллара в группе и у бухгалтера чуть разный)
      const off = ['revenue', 'prepaid', 'deposit', 'returned'].filter((k) => Math.abs((a[k] || 0) - (g[k] || 0)) > Math.max(50, Math.max(a[k] || 0, g[k] || 0) * 0.03));
      if (!off.length) continue;
      const twice = off.every((k) => a[k] > 0 && Math.abs(g[k] - 2 * a[k]) <= a[k] * 0.05);
      add({ key: `money_day:${d.day}:${v.plate}`, type: twice ? 'money_twice' : 'money_day', ts: `${d.day}T12:00:00.000Z`, plate: v.plates[0],
        vars: { day: d.day, ...(v.plates.length > 1 ? { plates: v.plates } : {}), off: off.map((k) => ({ k, acc: Math.round(a[k] || 0), group: Math.round(g[k] || 0) })) } });
    }
  }
}

/** Доля инвестора считается с аренды — лишнее в ней стоит компании денег: чужие дни, залог или доставка в строке аренды */
function investorFindings(rows, now, add) {
  const since = addDaysIso(bangkokDay(now), -DAYS_BACK);
  for (const x of unclearSwaps(since)) add({ key: `swap_quiet:${x.ref}`, type: 'swap_quiet', ts: `${x.back}T12:00:00.000Z`, plate: x.key, messageId: x.ref, vars: { other: x.other } });
  const close = (a, b) => Boolean(a && b) && Math.abs(daysBetween(a, b)) <= 1;
  const reports = rows.map((row) => recordOf(row)).filter((r) => r.dFrom && r.dTo && r.rent?.currency === 'THB');
  for (const v of listVehicles()) {
    if (!v.investorId) continue;
    const key = canonKey(v.plate);
    const paid = new Map();
    for (const e of moneyEvents(v.plate).income) {
      if (e.type !== 'rent' || !e.from || !e.to || e.day < since) continue;
      const k = `${e.from}|${e.to}`;
      paid.set(k, (paid.get(k) || 0) + e.thb);
    }
    for (const [k, sum] of paid) {
      const [from, to] = k.split('|');
      const cost = Math.max(0, ...reports.filter((r) => [...r.main, r.to].some((p) => p && canonKey(p) === key) && close(r.dFrom, from) && close(r.dTo, to)).map((r) => r.rent.amount));
      if (cost && sum > cost * 1.05 + 100) add({ key: `rent_over:${key}:${from}`, type: 'rent_over', ts: `${from}T12:00:00.000Z`, plate: v.plate, vars: { from, to, sum: Math.round(sum), cost } });
    }
  }
}

/** Аренды машин инвесторов дороже договора — для закрытия сверки: [{ plate, vars: { from, to, sum, cost } }] */
export function rentOver(now = Date.now()) {
  const out = [];
  investorFindings(q().rows.all(...REPORT_KINDS, new Date(now - DAYS_BACK * DAY_MS).toISOString()), now, (x) => { if (x.type === 'rent_over') out.push(x); });
  return out;
}

/* ------------------------------------------------------------ Проход */

/** Все находки сейчас, без записи: [{ key, type, ts, plate, messageId, vars }] */
export function findOddities(now = Date.now()) {
  const out = new Map();
  const add = (x) => { if (!out.has(x.key)) out.set(x.key, x); };
  const rows = q().rows.all(...REPORT_KINDS, new Date(now - DAYS_BACK * DAY_MS).toISOString());
  const step = (name, fn) => { try { return fn(); } catch (err) { console.error(`Sanity check (${name}) failed:`, err.message); return null; } };
  const cards = step('cards', () => rentCardsBetween(now - DAYS_BACK * DAY_MS, now + DAY_MS, now)) || [];
  // Какая карточка открыта каким сообщением: два одинаковых отчёта страшны, только если это две карточки
  const opened = new Map();
  for (const c of [...cards, ...(step('bookings', () => unissuedBookings(now)) || [])]) for (const p of c.parts) if (p.opener?.src === 'group') opened.set(p.opener.ref, c);
  const cardOf = (messageId) => opened.get(messageId) || opened.get([...opened.keys()].find((k) => String(k).startsWith(`${messageId}|`))) || null;
  step('reports', () => reportFindings(rows, add, cardOf));
  step('rents', () => rentFindings(cards, now, add));
  step('deposits', () => depositFindings(cards, rows, add));
  step('money', () => moneyFindings(now, add));
  step('investors', () => investorFindings(rows, now, add));
  return [...out.values()];
}

/** Ночной проход: новые находки — в журнал, исчезнувшие закрываются: { open, fresh, closed } */
export function runSanity(now = Date.now()) {
  const found = findOddities(now);
  const was = new Map(q().open.all().map((r) => [r.key, r.id]));
  const at = nowIso();
  let fresh = 0;
  db.transaction(() => {
    for (const x of found) {
      const key = `sanity:${x.key}`;
      if (!was.delete(key)) fresh += 1;
      q().put.run(key, at, x.ts, x.type, x.messageId || null, x.plate ? keyOf(x.plate) : null, JSON.stringify({ vars: x.vars || {} }));
    }
    for (const id of was.values()) q().gone.run(at, id);
  });
  if (fresh || was.size) console.log(`Sanity check: ${found.length} open, ${fresh} new, ${was.size} gone`);
  return { open: found.length, fresh, closed: was.size };
}

export const openOddities = () => q().list.all().map((r) => ({ id: r.id, at: r.at, ts: r.ts, type: r.type, messageId: r.message_id, plate: r.plate, vars: parse(r.data, {}).vars || {} }));
export const closedOddities = (days = 30) => q().closed.get(new Date(Date.now() - days * DAY_MS).toISOString()).n;
