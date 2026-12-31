/**
 * 🧾 Деньги словами и расходы по чекам (решение владельца 01.01.2027): сотруднику верим, показываем только то, что не сошлось.
 *   «заправил 744, 500» + фото чека → расход в «Финансах» от его имени; непонятно — один вопрос автору
 *   «отдал Джеки 20 000»           → деньги сразу на руках у Джеки; Джеки отвечает «ок»; молчит — один вопрос, потом пульт
 *   «передал Алексею»               → вопрос владельцу в вечернем сообщении о деньгах (apMoney.js), одним ответом на всё
 *   «у меня на руках 12 000»        → сверяем с расчётом (cashOnHand.js): сошлось — молчим, нет — строка на пульте
 *
 * Сообщения группы уже читает Счетовод (groupFinance.js, таблица fin_ai) — второй раз ИИ не тратим. Личный чат читаем здесь.
 * Отчёты о выдаче и возврате не трогаем: их деньги считает cashOnHand.js.
 */

import fs from 'node:fs';
import * as db from './db.js';
import { nowIso, digits, workingMinutes, bangkokDay, DAY_MS } from './util.js';
import { formatThb } from './format.js';
import { isOn } from './autopilot.js';
import { registerModule, onAction, groupMissing, wa, cashHooks } from './apRegistry.js';
import { openEvent, closeEvent, logEvent } from './apEvents.js';
import { aiAllowed, aiBotModel } from './itSettings.js';
import { activeStaff, allStaff, getRole } from './access.js';
import { currentRates, categoryOfText } from './finance.js';
import { cashOnHand, resolver, invalidateCash } from './cashOnHand.js';
import { looksLikeMoney, loadPhotos } from './groupFinance.js';
import { personIn } from './cashAsk.js';
import { vehicleByPlate } from './fleetStore.js';
import { plateKey } from './fleet.js';
import { mediaFile } from './journal/journal.js';
import { needsCar, carInNote } from './expenseCar.js';
import { personKey, langOf, mayWrite, readReply, inLang } from './apPeople.js';
import { say } from './apStaff.js';

const MODULE = 'receipts';
const CURSOR = 'autopilot_cash_cursor';
/** Старше не разбираем: включили модуль или был перерыв — прошлое записал бухгалтер */
const OLD_MS = 36 * 3600000;
/** Отчёты об операциях: их деньги считает cashOnHand.js, здесь — только разговоры и расходы */
const REPORTS = new Set(['booking', 'issue', 'extension', 'payment', 'return', 'changed', 'pickup_task', 'change_task', 'cancel']);
const WAIT_MIN = 120;
const LOST_PHOTO_MS = 6 * 3600000;

registerModule(MODULE, () => [...groupMissing(), ...(aiAllowed('group_finance').ok ? [] : ['ai'])]);

/** «Pick up at 11:00 … Deposit: 10 000», «to receive 5 000» — задание, а не полученные деньги */
const PLAN = /(?:^|\n)\s*(?:please\s+)?(?:pick ?up|collect|deliver)(?!\p{L})|\bto (?:receive|collect|return|pick|deliver)\b|(?<!\p{L})(?:забрать|получить|привезти|доставить)(?!\p{L})|ไปรับ|ต้องเก็บ/iu;
/** Наши: сотрудник из «Доступов» или владелец. Агенты и инвесторы рассчитываются отдельно, чужие в счёт не идут */
const ours = (p) => isOwner(p) || (p?.type === 'staff' && p.id && !['agent', 'investor'].includes(p.role) && getRole(p.role)?.perms?.agent_mode !== 'on');

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const low = (s) => String(s || '').trim().toLowerCase();
const num = (v) => Number(String(v ?? '').replace(/[^\d.]/g, '')) || 0;

let Q = null;
const q = () => Q || (Q = {
  fresh: db.raw.prepare("SELECT * FROM fin_ai WHERE status = 'done' AND updated_at > ? AND ts > ? ORDER BY updated_at LIMIT 100"),
  of: db.raw.prepare('SELECT * FROM ap_cash WHERE message_id = ? ORDER BY n'),
  one: db.raw.prepare('SELECT * FROM ap_cash WHERE id = ?'),
  add: db.raw.prepare(`INSERT INTO ap_cash (message_id, n, ts, kind, from_name, to_name, amount, currency, thb, state, done_at, done_by, ref, note, data)
    VALUES (@message_id, @n, @ts, @kind, @from_name, @to_name, @amount, @currency, @thb, @state, @done_at, @done_by, @ref, @note, @data)`),
  drop: db.raw.prepare('DELETE FROM ap_cash WHERE message_id = ?'),
  put: db.raw.prepare('UPDATE ap_cash SET state = ?, done_at = ?, done_by = ?, note = COALESCE(?, note) WHERE id = ?'),
  asked: db.raw.prepare('UPDATE ap_cash SET asked_id = ?, asked_at = ?, data = ? WHERE id = ?'),
  ref: db.raw.prepare('UPDATE ap_cash SET ref = ? WHERE id = ?'),
  open: db.raw.prepare("SELECT * FROM ap_cash WHERE kind = 'handover' AND state = 'said' ORDER BY ts"),
  pairs: db.raw.prepare("SELECT * FROM ap_cash WHERE kind = 'handover' AND state IN ('said', 'ok') AND message_id != ? AND ts >= ? ORDER BY ts DESC"),
  asks: db.raw.prepare("SELECT * FROM ap_cash WHERE kind = 'expense' AND state = 'ask' ORDER BY ts"),
  words: db.raw.prepare("SELECT * FROM ap_cash WHERE kind IN ('handover', 'got', 'fix') AND ts >= ? ORDER BY ts, id"),
  message: db.raw.prepare('SELECT id, ts, author, text, kind, media_count FROM wa_messages WHERE id = ?'),
  replies: db.raw.prepare("SELECT id, ts, author, text FROM wa_messages WHERE quoted_id = ? AND TRIM(COALESCE(text, '')) != '' ORDER BY ts"),
  after: db.raw.prepare("SELECT id, ts, author, text FROM wa_messages WHERE author = ? AND ts > ? AND ts <= ? AND TRIM(COALESCE(text, '')) != '' ORDER BY ts LIMIT 1"),
  same: db.raw.prepare("SELECT id, plate, category FROM expenses WHERE deleted_at IS NULL AND date BETWEEN ? AND ? AND ABS(thb - ?) <= MAX(1, ? * 0.01)"),
  // Фото чека, которое не досталось ни одному сообщению с суммой (их читает Счетовод)
  receiptPhotos: db.raw.prepare(`SELECT w.id, w.ts, w.author, m.id AS media, m.mime FROM analyst_photo_reads a JOIN wa_media m ON m.id = a.media_id JOIN wa_messages w ON w.id = m.message_id
    WHERE a.kind = 'receipt' AND w.kind = 'media' AND m.report_id IS NULL AND m.sensitive = 0 AND w.ts BETWEEN ? AND ? AND NOT EXISTS (SELECT 1 FROM ap_cash c WHERE c.message_id = w.id)
      AND NOT EXISTS (SELECT 1 FROM fin_ai f, json_each(COALESCE(f.photo_ids, '[]')) j WHERE j.value = m.id AND f.ts BETWEEN ? AND ?) ORDER BY w.ts LIMIT 3`),
  beside: db.raw.prepare("SELECT text FROM wa_messages WHERE author = ? AND kind = 'note' AND ts BETWEEN ? AND ? AND TRIM(COALESCE(text, '')) != '' ORDER BY ts LIMIT 3")
});

const thbOf = (amount, currency) => {
  const cur = String(currency || 'THB').toUpperCase().replace('USDT', 'USD');
  return Math.round(amount * (cur === 'THB' ? 1 : Number(currentRates().rates[cur]) || 0));
};
const sumOf = (r) => (r.currency && r.currency !== 'THB' ? `${Number(r.amount).toLocaleString('en-US')} ${r.currency}` : formatThb(r.thb));
const near = (a, b) => Math.abs(a - b) <= Math.max(1, b * 0.01);
/** Расчёт и слова: до 5 % (не меньше 300 ฿) — это курс и мелочь, а не расхождение */
const close = (a, b) => Math.abs(a - b) <= Math.max(300, Math.max(a, b) * 0.05);
const isOwner = (p) => p?.type === 'owner' || p?.role === 'owner';
const named = (p) => (p && (p.type === 'staff' || isOwner(p)) ? p : null);
const nameOf = (p) => p?.name || null;

/* ------------------------------------------------------------ Разбор */

/**
 * Движения сообщения → строки ap_cash (без записи). author — кто написал (resolver), msg — { id, ts, kind }.
 * Деньги от клиента из отчёта о выдаче, возврате и брони сюда не попадают
 */
export function cashRows(result, author, msg, who = resolver()) {
  const out = [];
  if (!result?.relevant && !(result?.moves || []).length && !(result?.balances || []).length) return out;
  if (REPORTS.has(msg.kind)) return out;
  const person = (name) => (String(name || '').trim() ? who.fromName(name) : author);
  const plan = PLAN.test(String(msg.text || ''));
  const base = (m) => { const amount = num(m.amount), currency = String(m.currency || 'THB').toUpperCase(); return { amount, currency, thb: thbOf(amount, currency), note: String(m.note || '').slice(0, 300) || null }; };
  for (const m of result.moves || []) {
    const b = base(m);
    const cash = m.method !== 'card';
    const pay = m.purpose === 'salary' ? 'salary' : m.to === 'expense' ? m.category || 'other' : null;
    if (pay) {
      // Платил сотрудник, владелец из своих или касса офиса; со счёта — перевод
      const payer = m.from === 'owner' ? { type: 'owner', name: null } : m.from === 'staff' ? person(m.fromName) : null;
      const paid = isOwner(payer) ? 'owner' : payer ? 'staff' : m.from === 'op' ? 'op' : 'bank';
      out.push({ ...b, kind: 'expense', from: payer, to: m.purpose === 'salary' ? person(m.toName) : null, state: 'ask',
        data: { category: pay, plate: m.plate || '', paid, method: m.from === 'bank' || m.method === 'transfer' ? 'transfer' : m.method === 'card' ? 'card' : 'cash' } });
    } else if (plan) {
      // Задание забрать или привезти: деньги ещё у клиента
    } else if (cash && m.from === 'client' && (m.to === 'staff' || m.to === 'op') && b.thb > 0 && m.method !== 'transfer') {
      out.push({ ...b, kind: 'got', from: null, to: m.to === 'op' ? null : person(m.toName), state: m.to === 'op' ? 'off' : 'said', data: { dep: m.purpose === 'deposit', plate: m.plate || '' } });
    } else if (['op', 'owner'].includes(m.from) && m.to === 'staff' && b.thb > 0) {
      // Взял из кассы или дал владелец — «на бензин»: деньги теперь у сотрудника
      out.push({ ...b, kind: 'got', from: null, to: person(m.toName), state: 'said', data: { source: m.from } });
    } else if (m.from === 'staff' && ['staff', 'owner', 'op', 'dep', 'bank'].includes(m.to) && b.thb > 0) {
      const from = person(m.fromName);
      let to = m.to === 'owner' ? (m.toName ? who.fromName(m.toName) : { type: 'owner', name: null }) : m.to === 'staff' ? person(m.toName) : null;
      if (from && to && low(nameOf(from)) === low(nameOf(to))) continue;
      // Отдал бухгалтеру — это касса офиса
      const desk = to?.role === 'finance' || to?.type === 'office';
      if (desk) to = null;
      const target = desk ? 'op' : to && isOwner(to) ? 'owner' : m.to;
      out.push({ ...b, kind: 'handover', from, to: target === 'owner' ? { type: 'owner', name: nameOf(to) } : to, state: to ? 'said' : 'ok', data: { to: target } });
    }
  }
  // «У меня на руках»: разные валюты одного человека — одной суммой
  const have = new Map();
  for (const x of (result.balances || []).filter((y) => y.account === 'staff')) {
    const p = named(person(x.name)); if (!p) continue;
    const h = have.get(low(p.name)) || have.set(low(p.name), { kind: 'have', from: p, to: null, amount: 0, currency: 'THB', thb: 0, note: null, state: 'said', data: {} }).get(low(p.name));
    h.thb += thbOf(num(x.amount), x.currency); h.amount = h.thb;
  }
  return [...out, ...have.values()].map((r, n) => ({ ...r, n }));
}

/** Сколько у человека на руках по расчёту портала на момент ts */
function calcFor(name, untilMs) {
  const book = cashOnHand(currentRates().rates, untilMs);
  return book ? Math.round(book.people.find((p) => low(p.name) === low(name))?.thb || 0) : null;
}

/** Кто что записал из сообщения: { rows } — строки ap_cash после записи; ask — чего не хватает расходу */
export async function takeCash(row, result, { photos = [], receipt = null, now = Date.now() } = {}) {
  const who = resolver();
  const author = who.fromPhone(row.author);
  if (!ours(author)) return { rows: [], author };
  const before = q().of.all(row.message_id);
  const list = cashRows(result, author, { id: row.message_id, ts: row.ts, kind: row.kind, text: row.text }, who);
  if (before.length) {
    // Сообщение исправили: те же суммы — ничего не делаем; другие — прежнее убираем и записываем заново
    const sig = (r) => `${r.kind}:${r.thb}:${low(r.from_name ?? nameOf(r.from))}:${low(r.to_name ?? nameOf(r.to))}`;
    if (before.map(sig).join() === list.map(sig).join() || before.some((r) => r.state === 'ok' && r.done_by)) return { rows: [], author };
    const { dropExpenseById } = await import('./operations.js');
    for (const r of before) if (/^expense:\d+$/.test(r.ref || '')) dropExpenseById(r.ref.split(':')[1], { email: 'autopilot' });
    q().drop.run(row.message_id);
  }
  const rows = [];
  for (const r of list) {
    if (r.kind === 'expense') r.data.by = nameOf(author);
    if (r.kind === 'expense' && !vehicleByPlate(r.data.plate)) r.data.plate = carInNote(row.text)?.plate || '';
    let { state } = r;
    let doneBy = null, ref = null;
    if (r.kind === 'handover' && r.to) {
      const mine = low(nameOf(author)) === low(nameOf(r.to)) || (isOwner(r.to) && isOwner(author));
      const twin = q().pairs.all(row.message_id, new Date(Date.parse(row.ts) - 3 * DAY_MS).toISOString())
        .find((x) => low(x.from_name) === low(nameOf(r.from)) && (low(x.to_name) === low(nameOf(r.to)) || (isOwner(r.to) && x.to_name === null && parse(x.data, {}).to === 'owner')) && parse(x.data, {}).said !== (mine ? 'to' : 'from'));
      r.data.said = mine ? 'to' : 'from';
      if (mine) { state = 'ok'; doneBy = nameOf(author) || 'владелец'; }
      if (twin && near(r.thb, twin.thb)) {
        // Второе сообщение о тех же деньгах: первое подтверждено, это не считаем
        if (twin.state === 'said') settle(twin, true, nameOf(author));
        state = 'off'; ref = `same:${twin.id}`;
      } else if (twin && mine && twin.state === 'said') { differs(twin, `${nameOf(author) || 'Владелец'} говорит ${sumOf(r)}`); state = 'off'; ref = `same:${twin.id}`; }
    }
    const saved = { message_id: row.message_id, n: r.n, ts: row.ts, kind: r.kind, from_name: nameOf(r.from), to_name: nameOf(r.to), amount: r.amount, currency: r.currency, thb: r.thb, state,
      done_at: state === 'ok' ? nowIso() : null, done_by: doneBy, ref, note: r.note, data: JSON.stringify(r.data) };
    const id = Number(q().add.run(saved).lastInsertRowid);
    invalidateCash();
    rows.push(q().one.get(id));
    if (r.kind === 'expense') rows[rows.length - 1] = await expense(q().one.get(id), { author, photos, receipt, now });
    if (r.kind === 'have') rows[rows.length - 1] = checkHave(q().one.get(id));
  }
  return { rows, author };
}

/* ------------------------------------------------------------ «У меня на руках» */

function checkHave(r) {
  const calc = calcFor(r.from_name, Date.parse(r.ts) + 1000);
  const key = `cash:have:${low(r.from_name)}`;
  if (calc === null || close(r.thb, calc)) {
    q().put.run('ok', nowIso(), null, null, r.id);
    closeEvent(key, { answer: 'сошлось' });
    return q().one.get(r.id);
  }
  db.raw.prepare('UPDATE ap_cash SET state = ?, data = ? WHERE id = ?').run('differs', JSON.stringify({ calc }), r.id);
  openEvent({ module: MODULE, kind: 'cash', level: 'yellow', key, again: true, title: `Не сошлось на руках: ${r.from_name}`,
    text: `Говорит ${formatThb(r.thb)}, по отчётам ${formatThb(calc)}. Разница ${formatThb(Math.abs(r.thb - calc))}.`,
    data: { acts: [{ act: 'cash', value: `trust:${r.id}`, label: 'Верить сотруднику', main: true }, { act: 'cash', value: `done:${r.id}`, label: 'Разобрался' }] } });
  return q().one.get(r.id);
}

/* ------------------------------------------------------------ Передача денег */

function settle(r, ok, by) {
  q().put.run(ok ? 'ok' : 'off', nowIso(), by || null, null, r.id);
  invalidateCash();
  closeEvent(`cash:move:${r.id}`, { by, answer: ok ? 'принял' : 'не было' });
}
const moveText = (r) => `${r.from_name || 'Сотрудник'} → ${r.to_name || 'владелец'}: ${sumOf(r)}`;
function differs(r, why) {
  q().put.run('differs', null, null, why, r.id);
  openEvent({ module: MODULE, kind: 'cash', level: 'yellow', key: `cash:move:${r.id}`, again: true, title: 'Передача денег не сошлась', text: `${moveText(r)}. ${why}.`,
    data: { acts: [{ act: 'cash', value: `ok:${r.id}`, label: 'Деньги передали', main: true }, { act: 'cash', value: `no:${r.id}`, label: 'Не передавали' }] } });
}

/** Ответы получателя: цитатой к сообщению о передаче или к вопросу бота */
function readConfirms() {
  const who = resolver();
  let n = 0;
  for (const r of q().open.all()) {
    for (const x of [r.message_id, r.asked_id].filter(Boolean).flatMap((id) => q().replies.all(id))) {
      const p = who.fromPhone(x.author);
      if (!(r.to_name ? low(p.name) === low(r.to_name) : isOwner(p))) continue;
      const said = readReply(x.text);
      const other = [...String(x.text).matchAll(/\d[\d.,\s]*\d/g)].map((m) => num(m[0].replace(/[\s,]/g, ''))).find((v) => v >= 100 && !near(v, r.amount));
      if (other) differs(r, `${p.name || 'Владелец'} говорит ${other.toLocaleString('en-US')}`); else if (said === 'ok') settle(r, true, p.name); else if (said === 'no' || /не получал|не брал|didn.?t (?:get|receive|take)|not received|ไม่ได้รับ/iu.test(x.text)) differs(r, `${p.name || 'Владелец'}: не получал`); else continue;
      n += 1; break;
    }
  }
  return n;
}

const phoneOf = (name) => { const s = activeStaff().find((x) => low(x.name) === low(name)); return (s?.phones || []).map(digits).find((p) => p.length >= 8) || null; };

/** Получатель молчит два рабочих часа — один вопрос; не ответил и на него до завтра — строка на пульте */
async function askConfirms(now) {
  const { group } = wa.link();
  for (const r of q().open.all()) {
    if (!r.to_name || parse(r.data, {}).to === 'owner') continue;
    const phone = phoneOf(r.to_name), key = personKey(phone);
    if (!r.asked_at) {
      if (workingMinutes(Date.parse(r.ts), now) < WAIT_MIN) continue;
      if (phone && mayWrite(key, now) && !String(r.message_id).startsWith('d:')) {
        const src = q().message.get(r.message_id);
        const id = await say({ place: 'group', to: group, key, kind: 'cash', lang: langOf(key, phone).lang, mentions: [phone], raw: false,
          text: `@${phone} did you get ${sumOf(r)} from ${r.from_name || 'your colleague'}? Reply «ok».`, quote: src ? { id: src.id, participant: `${digits(src.author)}@s.whatsapp.net`, text: String(src.text || '').slice(0, 200) } : null }, now);
        q().asked.run(id, new Date(now).toISOString(), r.data, r.id);
      } else if (workingMinutes(Date.parse(r.ts), now) >= 2 * WAIT_MIN) q().asked.run(null, new Date(now).toISOString(), r.data, r.id);
      continue;
    }
    if (bangkokDay(Date.parse(r.asked_at)) !== bangkokDay(now) && new Date(now + 7 * 3600000).getUTCHours() >= 10) {
      openEvent({ module: MODULE, kind: 'cash', level: 'yellow', key: `cash:move:${r.id}`, title: `Не подтвердил деньги: ${r.to_name}`, text: `${moveText(r)}. Бот спрашивал, ответа нет.`,
        data: { acts: [{ act: 'cash', value: `ok:${r.id}`, label: 'Деньги передали', main: true }, { act: 'cash', value: `no:${r.id}`, label: 'Не передавали' }] } });
    }
  }
}

/* ------------------------------------------------------------ Расход */

const CAT = { fuel: 'топливо', repair: 'ремонт', wash: 'мойка', delivery: 'доставка', office: 'офис', insurance: 'страховка', tax: 'налог', ads: 'реклама', it: 'связь и программы', salary: 'зарплата', overtime: 'переработка',
  owners: 'владельцам', refunds: 'возврат клиенту', agents: 'агентам', loan: 'кредит', vehicles: 'покупка техники', personal: 'личное', other: 'прочее' };
const PAY_STAFF = new Set(['salary', 'overtime']);

/** Чего не хватает расходу: amount | what | plate | payee */
function lacks(r, d) {
  if (!(r.thb > 0)) return 'amount';
  if (PAY_STAFF.has(d.category) && !d.staffId) return 'payee';
  if (d.category === 'personal' || ((d.category === 'other' || !d.category) && !String(r.note || '').trim())) return d.told ? null : 'what';
  // Ремонт, налог и страховка — всегда за конкретную машину; топливо и мойку записываем и без номера
  if ((d.category === 'repair' || needsCar(d.category, r.note)) && !vehicleByPlate(d.plate) && !d.noCar) return 'plate';
  return null;
}
const QUESTION = {
  amount: 'I see the expense, but not the sum. How much was it?', what: 'What was {s} for? If it is for a vehicle, write its number too.',
  plate: '{s}, {c}: which vehicle? Write the number.', payee: '{s}: who got this money? Write the name.'
};
const CAT_EN = { tax: 'road tax', insurance: 'insurance', repair: 'repair', fuel: 'fuel' };

/** Записать расход от имени того, кто платил, или спросить недостающее — один раз */
async function expense(r, { author, photos = [], receipt = null, now = Date.now() }) {
  const d = parse(r.data, {});
  if (PAY_STAFF.has(d.category) && !d.staffId) { const s = r.to_name ? allStaff().find((x) => low(x.name) === low(r.to_name) && x.active !== false) : null; if (s) d.staffId = s.id; }
  const need = lacks(r, d);
  if (need) { d.need = need; if (photos.length) d.photos = photos; return ask(r, d, author, now); }
  const car = vehicleByPlate(d.plate);
  const day = bangkokDay(Date.parse(r.ts));
  const span = (n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
  const twin = q().same.all(span(-3), span(3), r.thb, r.thb).find((x) => (!x.plate && !car) || (x.plate && car && plateKey(x.plate) === plateKey(car.plate)) || (x.category === d.category && (!x.plate || !car)));
  if (twin) { q().ref.run(`twin:${twin.id}`, r.id); q().put.run('ok', nowIso(), null, null, r.id); return q().one.get(r.id); }
  // Из кассы офиса — не из денег того, кто написал: в «Финансах» платит «Office», автор — в пояснении
  const office = d.paid === 'op', payer = r.from_name || nameOf(author);
  const by = office ? null : allStaff().find((x) => low(x.name) === low(payer));
  const { addExpense } = await import('./operations.js');
  try {
    const e = await addExpense({ amount: String(r.amount), currency: r.currency === 'USDT' ? 'USD' : r.currency, category: d.category || 'other', method: d.method || 'cash', date: day, note: [r.note, office && nameOf(author)].filter(Boolean).join(' · '), vehicleId: car?.id || null,
      staffId: d.staffId || null, noCar: needsCar(d.category, r.note) ? d.noCar || null : null, ownerMoney: d.paid === 'owner' && d.category !== 'owners', quiet: true },
    { email: by?.email || 'autopilot', name: office ? 'Office' : payer || 'Autopilot' }, receipt || firstPhoto(photos.length ? photos : d.photos || []));
    q().ref.run(`expense:${e.id}`, r.id);
    q().put.run('ok', nowIso(), null, null, r.id);
    invalidateCash();
    logEvent({ module: MODULE, kind: 'expense', title: `Записал расход: ${formatThb(r.thb)}, ${CAT[d.category] || 'прочее'}${car ? `, ${car.clientModel || car.model} ${car.plate}` : ''}`, text: `${r.from_name || nameOf(author) || ''}: ${r.note || ''}`, plate: car?.plate });
  } catch (err) {
    if (err.code === 'car_required') { d.need = 'plate'; return ask(r, d, author, now); }
    if (err.code === 'note_required') { d.need = 'what'; return ask(r, d, author, now); }
    throw err;
  }
  return q().one.get(r.id);
}

function firstPhoto(ids) {
  for (const id of ids) { try { const f = mediaFile(id); if (f) return fs.readFileSync(f.path); } catch (err) { console.error('Autopilot cash: receipt photo not read:', err.message); } }
  return null;
}

/** Вопрос автору: цитатой его сообщения, на его языке. Не ответил до завтра — на пульт */
async function ask(r, d, author, now) {
  db.raw.prepare("UPDATE ap_cash SET state = 'ask', data = ? WHERE id = ?").run(JSON.stringify(d), r.id);
  if (r.asked_at || String(r.message_id).startsWith('d:')) return q().one.get(r.id);
  const src = q().message.get(r.message_id);
  const { group } = wa.link();
  const text = question(r, d);
  const key = personKey(src?.author);
  if (!src || !group || !mayWrite(key, now)) return q().one.get(r.id);
  const id = await say({ place: 'group', to: group, key, kind: 'cash', lang: langOf(key, src.author).lang, text, quote: { id: src.id, participant: `${digits(src.author)}@s.whatsapp.net`, text: String(src.text || '').slice(0, 200) } }, now);
  q().asked.run(id, new Date(now).toISOString(), JSON.stringify(d), r.id);
  return q().one.get(r.id);
}
export const question = (r, d) => QUESTION[d.need].replace('{s}', r.thb > 0 ? sumOf(r) : 'It').replace('{c}', CAT_EN[d.category] || 'expense');

/** Ответ на вопрос о расходе → дописать; null — это не ответ */
export function fillExpense(r, text) {
  const d = parse(r.data, {});
  const t = String(text || '').trim();
  const patch = {};
  const car = (t.match(/(?<!\d)\d{2,4}(?!\d)/g) || []).map((x) => vehicleByPlate(x)).find(Boolean);
  if (d.need === 'amount') {
    const v = /(\d[\d\s,]*(?:\.\d+)?)\s*(k|к)?/iu.exec(t); if (!v) return null;
    patch.amount = num(v[1].replace(/[\s,]/g, '')) * (v[2] ? 1000 : 1);
    if (!(patch.amount > 0)) return null;
  } else if (d.need === 'plate') {
    if (car) d.plate = car.plate; else if (/личн|own|personal|my (?:bike|car|scooter)|ส่วนตัว/iu.test(t)) d.noCar = 'private'; else if (/не за машин|not (?:for )?(?:a )?(?:vehicle|car|bike)|company|компани|ไม่ใช่รถ/iu.test(t)) d.noCar = 'company'; else return null;
  } else if (d.need === 'payee') {
    const s = personIn(t, activeStaff()); if (!s) return null;
    d.staffId = s.id;
  } else {
    if (!/\p{L}{2,}/u.test(t) || readReply(t)) return null;
    patch.note = t.slice(0, 300); d.told = 1;
    if (d.category === 'other' || !d.category) d.category = categoryOfText(t) || 'other';
    if (car) d.plate = car.plate;
  }
  return { ...patch, data: d };
}

async function applyFill(r, fill, author, now) {
  const amount = fill.amount || r.amount;
  db.raw.prepare('UPDATE ap_cash SET amount = ?, thb = ?, note = COALESCE(?, note), data = ? WHERE id = ?').run(amount, thbOf(amount, r.currency), fill.note || null, JSON.stringify(fill.data), r.id);
  return expense(q().one.get(r.id), { author, now });
}

async function readExpenseAnswers(now) {
  const who = resolver();
  for (const r of q().asks.all()) {
    if (String(r.message_id).startsWith('d:')) continue;
    const src = q().message.get(r.message_id);
    if (!r.asked_id || !src) { if (src && !r.asked_at) await ask(r, parse(r.data, {}), who.fromPhone(src.author), now); continue; }
    // Цитатой — кто угодно; без цитаты — следующее же сообщение автора в течение часа
    const next = q().after.get(src.author, r.asked_at, new Date(Date.parse(r.asked_at) + 3600000).toISOString());
    const said = [...q().replies.all(r.asked_id), ...(next ? [next] : [])];
    for (const x of said) {
      const fill = fillExpense(r, x.text);
      if (fill) { await applyFill(r, fill, who.fromPhone(src.author), now); await react(x.id, x.author); break; }
    }
    const cur = q().one.get(r.id);
    if (cur.state === 'ask' && bangkokDay(Date.parse(r.asked_at)) !== bangkokDay(now)) {
      openEvent({ module: MODULE, kind: 'cash', level: 'yellow', key: `cash:exp:${r.id}`, title: `Расход без ответа: ${r.thb > 0 ? sumOf(r) : 'сумма не видна'}`, text: `${who.fromPhone(src.author).name || ''}: «${String(src.text || 'фото чека').slice(0, 200)}». Спросил: ${{ amount: 'сколько', what: 'за что', plate: 'какая машина', payee: 'кому' }[parse(cur.data, {}).need]}.`,
        data: { own: 'cash', ownHint: 'Ответ за сотрудника', ownGo: 'Записать', row: r.id, acts: [{ act: 'cash', value: `skip:${r.id}`, label: 'Не записывать' }] } });
    } else if (cur.state !== 'ask') closeEvent(`cash:exp:${r.id}`, { answer: 'записано' });
  }
}

const staffNames = () => activeStaff().filter((s) => /\p{L}/u.test(s.name || '') && !['investor', 'agent'].includes(s.roleId)).map((s) => ({ name: s.name, role: s.roleId }));
const phuket = (ms) => new Date(ms + 7 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
const tries = new Map();

/** Фото чека без слов о деньгах (рядом разве что номер машины): читаем само фото. Чек узнаёт Аналитик при разборе фото */
async function lostReceipts(now) {
  const iso = (ms) => new Date(ms).toISOString();
  for (const p of q().receiptPhotos.all(iso(now - LOST_PHOTO_MS), iso(now - 6 * 60000), iso(now - LOST_PHOTO_MS - DAY_MS), iso(now))) {
    const author = resolver().fromPhone(p.author);
    if (!named(author) || author.role === 'finance' || (tries.get(p.media) || 0) >= 3) continue;
    tries.set(p.media, (tries.get(p.media) || 0) + 1);
    const at = Date.parse(p.ts), images = loadPhotos([{ id: p.media, mime: p.mime }]);
    if (!images.length) continue;
    const text = q().beside.all(p.author, iso(at - 5 * 60000), iso(at + 5 * 60000)).map((x) => x.text).join('\n').slice(0, 600);
    try {
      const { result } = await read({ text, author: author.name, authorRole: author.role || '', at: phuket(at), kind: 'note', quoted: null, staffList: staffNames(), model: aiBotModel('ledger'), images });
      const moves = (result?.moves || []).filter((m) => m.to === 'expense');
      // Не расход (перевод клиента, счёт не наш) — запоминаем, чтобы не читать второй раз
      if (!moves.length) q().add.run({ message_id: p.id, n: 0, ts: p.ts, kind: 'photo', from_name: author.name, to_name: null, amount: null, currency: null, thb: null, state: 'off', done_at: nowIso(), done_by: null, ref: null, note: null, data: '{}' });
      else await takeCash({ message_id: p.id, ts: p.ts, author: p.author, kind: 'note', text }, { relevant: true, moves }, { photos: [p.media], now });
    } catch (err) { console.error(`Autopilot cash: receipt photo ${p.media} not read:`, err.code || err.message); }
  }
}

/* ------------------------------------------------------------ Раз в минуту */

let react = async (id, author) => { try { await (await import('./wabot.js')).wabotReact(id, author); } catch { /* реакция — вежливость */ } };
/** Тестам */
export function setCashReact(fn) { react = fn; }

let busy = false;
export async function cashTick(now = Date.now()) {
  if (busy) return 0;
  if (!isOn(MODULE)) { if (db.getSetting(CURSOR)) db.setSetting(CURSOR, ''); return 0; }
  busy = true;
  let n = 0;
  try {
    let after = db.getSetting(CURSOR);
    if (!after) { after = new Date(now).toISOString(); db.setSetting(CURSOR, after); }
    for (const row of q().fresh.all(after, new Date(now - OLD_MS).toISOString())) {
      db.setSetting(CURSOR, row.updated_at);
      try {
        const { rows } = await takeCash(row, parse(row.result, {}), { photos: parse(row.photo_ids, []), now });
        // Записали — знак 👌 на сообщении вместо ответа словами
        if (rows.some((r) => ['ok', 'said'].includes(r.state))) { n += 1; const src = q().message.get(row.message_id); if (src) await react(src.id, src.author); }
      } catch (err) { console.error(`Autopilot cash: message ${row.message_id} not recorded:`, err.code || err.message); }
    }
    readConfirms();
    await askConfirms(now);
    await readExpenseAnswers(now);
    await lostReceipts(now);
  } finally { busy = false; }
  return n;
}

onAction('cash', async ({ event, value, who }) => {
  const [what, id] = String(value).startsWith('own:') ? ['own', event?.data?.row] : String(value).split(':');
  const r = q().one.get(Number(id) || 0);
  if (!r) { closeEvent(event.id, { by: who?.name || null, answer: 'уже решено' }); return 'Уже решено'; }
  const by = who?.name || null;
  if (what === 'own') {
    const fill = fillExpense(r, String(value).slice(4));
    if (!fill) return { text: 'Не понял. Напишите сумму, номер машины или за что.', keep: true };
    const cur = await applyFill(r, fill, resolver().fromPhone(q().message.get(r.message_id)?.author), Date.now());
    if (cur.state === 'ask') return { text: `Ещё нужно: ${{ amount: 'сумма', what: 'за что', plate: 'номер машины', payee: 'кому' }[parse(cur.data, {}).need]}.`, keep: true };
    closeEvent(event.id, { by, answer: 'записано' });
    return 'Записал расход.';
  }
  if (what === 'skip') { q().put.run('off', nowIso(), by, null, r.id); closeEvent(event.id, { by, answer: 'не записывать' }); return 'Хорошо, не записываю.'; }
  if (what === 'ok' || what === 'no') { settle(r, what === 'ok', by); closeEvent(event.id, { by, answer: what === 'ok' ? 'передали' : 'не передавали' }); return what === 'ok' ? 'Записал: деньги передали.' : 'Записал: денег не передавали.'; }
  if (what === 'trust') {
    // Верим сотруднику: разница записана поправкой, дальше считаем от его суммы
    const diff = r.thb - (calcFor(r.from_name, null) ?? r.thb);
    if (diff) q().add.run({ message_id: `fix:${r.id}`, n: 0, ts: nowIso(), kind: 'fix', from_name: diff < 0 ? r.from_name : null, to_name: diff > 0 ? r.from_name : null, amount: Math.abs(diff), currency: 'THB', thb: Math.abs(diff), state: 'ok', done_at: nowIso(), done_by: by, ref: null, note: 'Поправка: как сказал сотрудник', data: '{}' });
    invalidateCash();
  }
  q().put.run('ok', nowIso(), by, null, r.id);
  closeEvent(event.id, { by, answer: what === 'trust' ? 'верим сотруднику' : 'разобрался' });
  return what === 'trust' ? 'Записал, как сказал сотрудник.' : 'Закрыл.';
});

/* ------------------------------------------------------------ Вечер: одно сообщение о деньгах (apMoney.js) */

const own = (id) => q().one.get(Number(String(id).slice(1)) || 0);
Object.assign(cashHooks, {
  /** Что добавить к вечернему вопросу: { items — передачи владельцу, foot — у кого сколько на руках и сколько расходов } */
  evening(now) {
    if (!isOn(MODULE)) return null;
    const items = q().open.all().filter((r) => parse(r.data, {}).to === 'owner').map((r) => ({ id: `h${r.id}`, sum: r.amount, cur: r.currency, model: r.from_name || '', line: `${r.from_name || 'Сотрудник'} передал(а) вам ${sumOf(r)}` }));
    const book = cashOnHand(currentRates().rates);
    const hands = (book?.staff || []).filter((p) => p.thb >= 300).map((p) => `${p.name} ${formatThb(p.thb)}`);
    const day = bangkokDay(now);
    const spent = db.raw.prepare("SELECT COUNT(*) n, COALESCE(SUM(thb), 0) thb FROM ap_cash WHERE kind = 'expense' AND ref LIKE 'expense:%' AND ts >= ?").get(new Date(Date.parse(`${day}T00:00:00+07:00`)).toISOString());
    return { items, foot: [hands.length ? `На руках: ${hands.join(', ')}.` : '', spent.n ? `Расходы по чекам за день: ${spent.n} на ${formatThb(spent.thb)}.` : ''].filter(Boolean).join('\n') };
  },
  waiting: (id) => own(id)?.state === 'said',
  settle(id, ok, by) { const r = own(id); if (!r || r.state !== 'said') return false; if (ok) settle(r, true, by); else differs(r, 'Владелец: не получал'); return true; }
});

/* Слова сотрудников — в расчёт «на руках» (cashOnHand.js) */
cashHooks.words = (fromIso) => q().words.all(fromIso).map((r) => ({ id: r.id, message: r.message_id, kind: r.kind, state: r.state, at: Date.parse(r.ts), ts: r.ts, from: r.from_name, to: r.to_name, thb: r.thb, ref: r.ref, note: r.note, data: parse(r.data, {}) }));

/* ------------------------------------------------------------ Личный чат */

const SAID = {
  en: { got: 'Recorded: you received {s}.', expense: 'Recorded the expense: {s}{c}.', handover: 'Recorded: you gave {s} to {t}.', same: 'You have {s}. The reports say the same.', differs: 'Recorded: you have {s}. By the reports it is {x}. We will look at it, nothing to do now.', office: 'the office', owner: 'the owner', bank: 'the company account' },
  ru: { got: 'Записал: ты принял(а) {s}.', expense: 'Записал расход: {s}{c}.', handover: 'Записал: передано {s}, получил(а) {t}.', same: 'На руках {s}. По отчётам так же.', differs: 'Записал: на руках {s}. По отчётам {x}. Разберёмся, сейчас ничего делать не нужно.', office: 'офис', owner: 'владелец', bank: 'счёт компании' },
  th: { got: 'บันทึกแล้ว: รับเงิน {s}', expense: 'บันทึกค่าใช้จ่ายแล้ว: {s}{c}', handover: 'บันทึกแล้ว: ส่งเงิน {s} ให้ {t}', same: 'มีเงินอยู่ {s} ตรงกับรายงาน', differs: 'บันทึกแล้ว: มีเงินอยู่ {s} แต่ตามรายงานคือ {x} เดี๋ยวตรวจให้ ตอนนี้ยังไม่ต้องทำอะไร', office: 'ออฟฟิศ', owner: 'เจ้าของ', bank: 'บัญชีบริษัท' }
};
/** Что записали — словами сотруднику */
export function saidText(r, lang = 'en') {
  const L = SAID[lang] || SAID.en, d = parse(r.data, {});
  const fill = (s, o) => s.replace(/\{(\w)\}/g, (_, k) => o[k] ?? '');
  if (r.kind === 'expense') { const car = vehicleByPlate(d.plate); return fill(L.expense, { s: sumOf(r), c: car ? `, ${car.clientModel || car.model} #${car.plate}` : '' }); }
  if (r.kind === 'have') return fill(r.state === 'differs' ? L.differs : L.same, { s: formatThb(r.thb), x: formatThb(d.calc || 0) });
  if (r.kind === 'handover') return fill(L.handover, { s: sumOf(r), t: r.to_name || (d.to === 'owner' ? L.owner : d.to === 'bank' ? L.bank : L.office) });
  return fill(L.got, { s: sumOf(r) });
}

let read = async (args) => (await import('./ai/groupFinance.js')).readGroupFinance(args);
/** Тестам */
export function setCashAi(fn) { read = fn; }

/** Слова сотрудника — о деньгах (или ответ на наш вопрос о расходе) */
export function wantsCash(author, text, now = Date.now()) {
  return Boolean(waitingFor(resolver().fromPhone(author).name, now)) || looksLikeMoney({ text, kind: 'note' });
}
const waitingFor = (name, now) => q().asks.all().filter((r) => String(r.message_id).startsWith('d:') && low(parse(r.data, {}).by) === low(name) && now - Date.parse(r.ts) < 3600000).at(-1) || null;

/**
 * Сотрудник написал о деньгах боту лично. true — записали и ответили. images — фото чека [{ type, data }].
 * Недостающее спрашиваем тут же; ответ читает следующее сообщение
 */
export async function cashDirect({ who, author, text, id, images = [], out, now = Date.now() }) {
  if (!isOn(MODULE) || !text) return false;
  const lang = langOf(who.key, author).lang;
  const tell = async (rows) => {
    const open = rows.find((r) => r.state === 'ask');
    const parts = [...rows.filter((r) => r.state !== 'ask' && r.state !== 'off').map((r) => saidText(r, lang)), ...(open ? [await inOwn(question(open, parse(open.data, {})), lang)] : [])];
    if (parts.length) await out(parts.join('\n'), { kind: 'cash', ask: false });
    return parts.length > 0;
  };
  const person = resolver().fromPhone(author);
  const wait = waitingFor(person.name, now);
  if (wait) {
    const fill = fillExpense(wait, text);
    if (fill) return tell([await applyFill(wait, fill, person, now)]);
  }
  if (!looksLikeMoney({ text, kind: 'note' })) return false;
  const { result } = await read({ text, author: person.name, authorRole: person.role || '', at: phuket(now), kind: 'note', quoted: null, staffList: staffNames(), model: aiBotModel('ledger'), images });
  const receipt = images[0] ? Buffer.from(images[0].data, 'base64') : null;
  const { rows } = await takeCash({ message_id: `d:${id}`, ts: new Date(now).toISOString(), author, kind: 'note', text }, result, { receipt, now });
  return rows.length ? tell(rows) : false;
}
const inOwn = async (text, lang) => (lang === 'en' ? text : inLang(text, lang));

/* ------------------------------------------------------------ Пульт и запуск */

/** Для пульта: у кого сколько на руках (видно и в ручном режиме — по отчётам) */
export function cashNow() {
  const book = cashOnHand(currentRates().rates);
  return book ? { total: book.total, people: book.staff.map((p) => ({ name: p.name, thb: p.thb })) } : null;
}

export function startCash() {
  setInterval(() => cashTick().catch((err) => console.error('Autopilot cash failed:', err.message)), 60000).unref();
}
