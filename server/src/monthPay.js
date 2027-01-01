/**
 * 🔁 Помесячная оплата продлевает аренду (авиационная система, решение владельца 01.01.2027, план 3–11, п. 10).
 *
 * Что было: клиент платит за месяц, менеджер пишет в группу «Payment next month … Next payment: 1.02.27», а срок аренды в портале
 * оставался старым: машина «просрочена», Аналитик спрашивает «вернули?», сайт и бот предлагают её другим.
 * Теперь дата «следующей оплаты» становится сроком аренды. Деньги подтверждает владелец: вопрос в финансовой группе, в Telegram и
 * на пульте (apMoney.js). Без вопроса — только если подтверждать нечего: наличные у сотрудника, запись бухгалтера, старый отчёт.
 *
 *   wait — ждём «ок» владельца: машина уже занята до следующей оплаты, «вернули?» не спрашиваем, но в базе срок прежний;
 *   ok   — продлено: срок хранится исправлением самого отчёта (vehicleStatus.js), поправить можно в карточке машины;
 *   no   — деньги не пришли: срок прежний, на пульте красное;
 *   old  — после этого отчёта пришёл следующий.
 *
 * Помесячный клиент обычно платит дальше, поэтому для клиентов его машина занята ещё месяц после даты следующей оплаты (holds).
 * Сотрудники видят парк как есть.
 */
import * as db from './db.js';
import { nowIso, bangkokDay, addDaysIso, DAY_MS } from './util.js';
import { formatShortDate } from './format.js';
import { plateKey } from './fleet.js';
import { nextPayIn } from './journal/parse.js';
import { moneyOf, currentRates } from './finance.js';
import { transferLines } from './moneyWays.js';
import { statusHistories, getStatusFix, setStatusFix, invalidateStatuses } from './vehicleStatus.js';
import { vehicleByPlate } from './fleetStore.js';
import { vehicleModel } from './vehicleNames.js';
import { monthHooks } from './apRegistry.js';
import { openEvent, closeEvent, logEvent } from './apEvents.js';
import { sumText } from './apPay.js';
import { L, J } from './phrase.js';

const BACK_DAYS = 45;
/** Отчёт старше — деньги давно пришли, владельца не спрашиваем */
const OLD_DAYS = 7;
const HOLD_DAYS = 31;
const BOOK_DAYS = 3;

let Q = null;
const q = () => Q || (Q = {
  reports: db.raw.prepare(`SELECT id, ts, kind, author, author_name, text, data FROM wa_messages
    WHERE kind IN ('payment', 'extension') AND status = 'ok' AND repeat_of IS NULL AND ts >= ? ORDER BY ts`),
  report: db.raw.prepare('SELECT status, repeat_of FROM wa_messages WHERE id = ?'),
  byMsg: db.raw.prepare('SELECT * FROM month_pays WHERE message_id = ?'),
  byId: db.raw.prepare('SELECT * FROM month_pays WHERE id = ?'),
  add: db.raw.prepare(`INSERT OR IGNORE INTO month_pays (message_id, ts, plate, next_day, amount, currency, thb, author, state, at)
    VALUES (:msg, :ts, :plate, :next, :amount, :currency, :thb, :author, 'wait', :at)`),
  next: db.raw.prepare('UPDATE month_pays SET next_day = ? WHERE id = ?'),
  state: db.raw.prepare('UPDATE month_pays SET state = ?, how = ?, done_at = ?, done_by = ? WHERE id = ?'),
  asked: db.raw.prepare('UPDATE month_pays SET asked_id = ?, asked_at = ? WHERE id = ?'),
  older: db.raw.prepare("SELECT * FROM month_pays WHERE plate = ? AND ts < ? AND state IN ('wait', 'no')"),
  live: db.raw.prepare("SELECT * FROM month_pays WHERE state IN ('wait', 'ok', 'no') ORDER BY ts"),
  askedN: db.raw.prepare('SELECT COUNT(*) AS n FROM month_pays WHERE asked_at IS NOT NULL'),
  // Тот же платёж у бухгалтера: машина, сумма, дни рядом
  book: db.raw.prepare(`SELECT thb FROM cash_moves WHERE plate = ? AND dir = 'in' AND deleted_at IS NULL AND COALESCE(category, '') != 'deposit'
    AND by_name IS NOT NULL AND at BETWEEN ? AND ?`)
});

const parse = (v) => { try { return JSON.parse(v || '{}') || {}; } catch { return {}; } };
const idOf = (row) => `m${row.id}`;
const rowOf = (id) => q().byId.get(Number(String(id).replace(/^m/, '')));
const dayOf = (ts) => bangkokDay(Date.parse(ts));
/** Открытая аренда этой машины, начатая до отчёта */
function rentOf(plate, ts, now) {
  const rent = statusHistories(now).get(plate)?.rent;
  return rent && rent.start <= Date.parse(ts) ? rent : null;
}

/** Что заплатили: { amount, currency, thb } и как — перевод или в руки */
function paidIn(r) {
  const { rates } = currentRates();
  const m = moneyOf(r, rates);
  const one = m.inCash?.length === 1 ? m.inCash[0] : null;
  return { got: m.moneyIn >= 1, amount: one ? one.amount : Math.round(m.moneyIn), currency: one ? one.currency : 'THB', thb: Math.round(m.moneyIn),
    moved: m.transferLike || (!m.cashLike && transferLines(r.text, rates).length > 0) };
}

/** Почему «ок» владельца не нужен; null — нужен */
function sure(row, paid, now) {
  const at = Date.parse(row.ts);
  if (now - at > OLD_DAYS * DAY_MS) return 'old';
  if (!paid.moved) return 'hand';
  const near = (x) => Math.abs(x.thb - paid.thb) <= Math.max(1, paid.thb * 0.02);
  const iso = (ms) => new Date(ms).toISOString();
  return q().book.all(row.plate, iso(at - BOOK_DAYS * DAY_MS), iso(at + BOOK_DAYS * DAY_MS)).some(near) ? 'book' : null;
}

/** Срок аренды — по дате следующей оплаты. Клиента и начало, исправленные в карточке, не трогаем */
function extend(row, by) {
  const ref = `group:${row.message_id}`;
  const old = getStatusFix(ref);
  setStatusFix(ref, { from: old?.date_from || null, to: row.next_day, clientName: old?.client_name || '', clientPhone: old?.client_phone || '' }, { name: by });
}

/** «Haval Jolion 4329» */
const unitOf = (plate) => { const v = vehicleByPlate(plate); return [v && vehicleModel(v), v?.plate || plate].filter(Boolean).join(' '); };

function accept(row, how, by) {
  q().state.run('ok', how, nowIso(), by, row.id);
  extend(row, by);
  closeEvent(`nomonth:${row.id}`, { by, answer: 'деньги пришли' });
  logEvent({ module: 'pay', kind: 'month_ok', title: L`Аренда продлена до ${formatShortDate(row.next_day)}: ${unitOf(row.plate)}`,
    text: L`Помесячная оплата${row.amount ? L`, ${sumText(row.amount, row.currency)}` : ''}.`, plate: row.plate, by });
}

/** Решать больше нечего: вопрос владельцу и красное снимаем сами */
function drop(row, why) {
  q().state.run('old', 'gone', nowIso(), null, row.id);
  invalidateStatuses();
  for (const key of [`nomonth:${row.id}`, row.asked_id]) if (key) closeEvent(key, { by: 'Портал', answer: why });
}

/** Прочитать новые отчёты о помесячной оплате. Возвращает, сколько аренд продлили без вопроса */
export function collectMonths(now = Date.now()) {
  let done = 0;
  for (const r of q().reports.all(new Date(now - BACK_DAYS * DAY_MS).toISOString())) {
    const next = nextPayIn(r.text, new Date(r.ts));
    const known = q().byMsg.get(r.id);
    if (!next) continue;
    if (known) {
      // Дату в сообщении исправили — срок за ней
      if (known.next_day !== next && ['wait', 'ok', 'no'].includes(known.state)) {
        q().next.run(next, known.id);
        if (known.state === 'ok') extend({ ...known, next_day: next }, known.done_by || 'Портал');
      }
      continue;
    }
    const plates = [...new Set((parse(r.data).plates || []).filter((p) => !['mention', 'from', 'later'].includes(p.role)).map((p) => plateKey(p.plate)).filter(Boolean))];
    const said = parse(r.data).fields || {};
    // Срок назвали прямо («To: …») — он уже в силе
    if (plates.length !== 1 || said.to) continue;
    const rent = rentOf(plates[0], r.ts, now);
    // Машина уже возвращена или срок и так дальше (договор на полгода с помесячной оплатой)
    if (!rent || (rent.until && rent.until >= next)) continue;
    const paid = paidIn(r);
    if (!paid.got) continue;
    q().add.run({ msg: r.id, ts: r.ts, plate: plates[0], next, amount: paid.amount, currency: paid.currency, thb: paid.thb, author: r.author_name || null, at: nowIso() });
    for (const x of q().older.all(plates[0], r.ts)) drop(x, 'пришла следующая оплата');
    const row = q().byMsg.get(r.id);
    const how = row && sure(row, paid, now);
    if (how) { accept(row, how, 'Портал'); done += 1; } else invalidateStatuses();
  }
  // Отчёт убрали или машину вернули — спрашивать больше не о чем
  for (const row of q().live.all().filter((x) => x.state !== 'ok')) {
    const r = q().report.get(row.message_id);
    if (r?.status === 'ok' && !r.repeat_of && rentOf(row.plate, row.ts, now)) continue;
    drop(row, 'аренда закончилась');
  }
  return done;
}

/** Кто ждёт машину в эти дни и чем заменить — строкой в вопрос владельцу */
async function calendarLine(row, now) {
  const { fleetRows, insteadOf, dayNo } = await import('./pultFacts.js');
  const rows = await fleetRows(now);
  const car = rows.find((x) => plateKey(x.plate) === row.plate);
  const end = dayNo(row.next_day, now);
  const hit = car?.segs.filter((s) => s.k === 'b' && s.a >= 0 && s.a < end).sort((a, b) => a.a - b.a)[0];
  if (!hit) return '';
  const alt = hit.b === null ? [] : insteadOf(rows, car, hit.a, hit.b).filter((x) => x.same);
  const day = formatShortDate(addDaysIso(bangkokDay(now), hit.a));
  return J([L`⚠ С ${day} её ждёт другой клиент.`, alt.length ? L`Такая же свободна: ${alt.map((x) => `${x.model} ${x.plate}`).join(', ')}.` : 'Такой же свободной нет.']);
}

/** О каких оплатах спросить владельца сейчас: [{ id, sum, cur, model, line, first }] */
export async function dueMonths(now = Date.now()) {
  const out = [];
  for (const row of q().live.all().filter((x) => x.state === 'wait' && !x.asked_at)) {
    const model = unitOf(row.plate);
    const warn = await calendarLine(row, now).catch((err) => { console.error('Month payment: calendar not checked:', err.message); return ''; });
    out.push({ id: idOf(row), sum: row.amount, cur: row.currency, model, plate: row.plate,
      line: J([L`${model}: ${sumText(row.amount, row.currency)}, помесячная оплата до ${formatShortDate(row.next_day)}.`, row.author ? L`Отчёт: ${row.author}, ${formatShortDate(dayOf(row.ts))}.` : '', warn]) });
  }
  return out;
}

const askedMonth = (id, eventId) => q().asked.run(eventId, nowIso(), rowOf(id).id);
const waitingMonth = (id) => rowOf(id)?.state === 'wait';

/** Ответ владельца. ok — продлеваем, иначе на пульте красное и аренда остаётся с прежним сроком. false — уже решено */
export function settleMonth(id, ok, by) {
  const row = rowOf(id);
  if (!row || !(row.state === 'wait' || (ok && row.state === 'no'))) return false;
  if (ok) { accept(row, 'owner', by || 'владелец'); return true; }
  q().state.run('no', 'owner', nowIso(), by || null, row.id);
  invalidateStatuses();
  openEvent({ module: 'pay', kind: 'nomonth', level: 'red', key: `nomonth:${row.id}`, again: true, plate: row.plate,
    title: L`Помесячная оплата не пришла: ${unitOf(row.plate)}, ${sumText(row.amount, row.currency)}`,
    text: L`Отчёт: ${row.author || 'группа'}, ${formatShortDate(dayOf(row.ts))}. Аренду не продлеваю. Попросите у клиента чек.`,
    data: { acts: [{ act: 'money', value: `ok:${idOf(row)}`, label: 'Деньги пришли', main: true }] } });
  return true;
}

/** Отчёты, по которым ждём «ок»: id → { to, at }. Хронология статусов держит по ним машину до следующей оплаты */
const pendingMonths = () => new Map(q().live.all().filter((x) => x.state === 'wait').map((x) => [x.message_id, { to: x.next_day, at: Date.parse(x.at) }]));

/** Помесячная аренда машины, пока её срок — день следующей оплаты: { next, state } или null */
export function monthOf(plate, now = Date.now()) {
  const key = plateKey(plate);
  const row = q().live.all().filter((x) => x.plate === key && x.state !== 'no').at(-1);
  return row && rentOf(key, row.ts, now)?.until === row.next_day ? { next: row.next_day, state: row.state } : null;
}

/** Дни, когда помесячные машины заняты для клиентов: номер → { from, to } */
function monthHolds(now = Date.now()) {
  const out = new Map();
  for (const key of new Set(q().live.all().map((x) => x.plate))) {
    const m = monthOf(key, now);
    if (m) out.set(key, { from: m.next, to: addDaysIso(m.next, HOLD_DAYS) });
  }
  return out;
}

Object.assign(monthHooks, { collect: collectMonths, due: dueMonths, asked: askedMonth, waiting: waitingMonth, settle: settleMonth, pending: pendingMonths, of: monthOf, holds: monthHolds, askedCount: () => q().askedN.get().n });
