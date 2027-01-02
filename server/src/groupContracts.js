/**
 * ============================================================================
 * Договоры из отчётов рабочей группы — на время перехода с Автопроката на портал
 * ============================================================================
 * Брони и аренды оформляли в Автопрокате, а в группу писали отчёт («Booking / Rented»
 * с ценой, залогом, клиентом). Здесь из этих отчётов собираем обычный договор портала
 * с отметкой «📥 из группы» — только то, что известно; чего нет — «нет данных», дописать
 * может сотрудник. Договор ничего не отправляет (ни клиенту, ни в группу) и в «Финансы»
 * не пишет: деньги уже посчитаны по отчётам группы.
 *
 *   Б. Разово: владелец или админ в «Документах» → «📥 Договоры из группы» видит текущие
 *      брони и аренды без договора (что заполнено, чего нет) и жмёт «Создать все» или по одной.
 *   В. Дальше сами, пока включена настройка: отчёт о брони → договор; выдача той же техники
 *      → этот договор дополняется; продление → дополнение к договору; правка сообщения в
 *      WhatsApp → договор обновляется (если сотрудник его ещё не правил); возврат → закрыт.
 *   Г. Без дублей: если на эти даты у техники уже есть договор портала — отчёт только связываем.
 *   Д. Форма возврата берёт залог из этого договора (сумма, валюта, как оставили).
 *
 * Связь «отчёт → договор» — таблица group_contracts (миграция 48).
 * ============================================================================
 */

import crypto from 'node:crypto';
import * as db from './db.js';
import { HttpError, sendJson, readJson } from './http.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { saveGroupContract, saveGroupAddendum, contractsFor, contractById, DocError } from './documents.js';
import { portalSnapshotNow } from './fleet.js';
import { statusHistories, contactOf, getEvent } from './vehicleStatus.js';
import { listVehicles } from './fleetStore.js';
import { isSold } from './sold.js';
import { checkoutTime } from './rentRules.js';
import { bookingForContract } from './opsRegistry.js';
import { DEPOSIT_CURRENCIES, helmetExtra } from './bookingExtras.js';
import { addDaysIso } from './util.js';
import { mainMoney } from './journal/parse.js';

const SETTING = 'groupContracts';
const PORTAL_MARK = '[portal ';
const DAY_MS = 86400000;
const BANGKOK_MS = 7 * 3600000;
const AUTO_KINDS = ['booking', 'issue', 'extension', 'return'];

const q = {
  mark: db.raw.prepare('SELECT * FROM group_contracts WHERE ref = ?'),
  put: db.raw.prepare(`INSERT INTO group_contracts (ref, doc_id, plate_key, kind, date_from, date_to, hash, state, at, by_email)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(ref) DO UPDATE SET doc_id = excluded.doc_id, plate_key = excluded.plate_key, kind = excluded.kind,
      date_from = excluded.date_from, date_to = excluded.date_to, hash = excluded.hash, state = excluded.state, at = excluded.at`),
  msg: db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?'),
  since: db.raw.prepare(`SELECT * FROM wa_messages WHERE ts >= ? AND kind IN (${AUTO_KINDS.map(() => '?').join(',')})
    AND status != 'ignored' AND instr(COALESCE(text, ''), '${PORTAL_MARK}') = 0 ORDER BY ts`)
};

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const keyOf = (plate) => String(plate || '').replace(/\D/g, '');
const isIso = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const bkk = (ts) => new Date(Date.parse(ts) + BANGKOK_MS).toISOString();
const hashOf = (row) => crypto.createHash('sha1').update(`${row.data || ''}|${row.edited_at || ''}|${row.status || ''}`).digest('hex').slice(0, 16);

/* ------------------------------------------------------------ Настройка */

/** { auto: договоры из новых отчётов сами, since: с какого момента (первый запуск — отчёты до него создаются кнопкой) } */
export function groupSettings() {
  const s = parse(db.getSetting(SETTING), null);
  if (s && s.since) return { auto: s.auto !== false, since: s.since };
  const fresh = { auto: true, since: new Date().toISOString() };
  db.setSetting(SETTING, JSON.stringify(fresh));
  return fresh;
}

function setAuto(auto) {
  const s = groupSettings();
  // Снова включили — отчёты, пришедшие пока было выключено, создаются кнопкой (как старые)
  const next = { auto: Boolean(auto), since: auto && !s.auto ? new Date().toISOString() : s.since };
  db.setSetting(SETTING, JSON.stringify(next));
  return next;
}

/* ------------------------------------------------------------ Техника */

function vehicleOf(plate, model = '') {
  const key = keyOf(plate);
  if (!key) return null;
  const all = listVehicles().filter((v) => keyOf(v.plate) === key && !isSold(v.plate));
  if (all.length < 2) return all[0] || null;
  const m = String(model || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return (m && all.find((v) => `${v.brand || ''}${v.model || ''}`.toLowerCase().replace(/[^a-z0-9]/g, '').includes(m.slice(0, 5)))) || all[0];
}

/* ------------------------------------------------------------ Отчёт → поля договора */

// Второй заказ в отчёте (другая машина под чертой) — не в этот договор: берём деньги первого
const money = (f, key) => mainMoney(f).filter((m) => m.key === key);
const thbOf = (item) => item?.amounts?.find((a) => a.currency === 'THB')?.amount ?? null;
const oneThb = (f, key) => {
  for (const m of money(f, key)) {
    const v = thbOf(m);
    if (v !== null && v !== undefined) return v;
  }
  return null;
};

/** Время из «11am (13.12)», «14:30», «at 9 pm» → '11:00'; без времени — null */
export function timeOf(text) {
  const s = String(text || '').toLowerCase();
  let m = /\b([01]?\d|2[0-3]):([0-5]\d)\b/.exec(s);
  if (m) return `${m[1].padStart(2, '0')}:${m[2]}`;
  m = /\b(1[0-2]|0?[1-9])\s*(am|pm)\b/.exec(s);
  if (m) {
    const h = (Number(m[1]) % 12) + (m[2] === 'pm' ? 12 : 0);
    return `${String(h).padStart(2, '0')}:00`;
  }
  return null;
}

/**
 * Залог из отчёта: «Deposit received» (при выдаче) важнее «Deposit». «9,000 thb / 300 usd» —
 * на выбор (оба варианта — кнопками при возврате), «500 usd + 164 thb» — составной (основная часть
 * в договор, весь текст — подсказкой при возврате).
 */
export function depositFrom(f) {
  const item = money(f, 'deposit_received')[0] || money(f, 'deposit')[0];
  if (!item || !item.amounts?.length) return null;
  const amounts = item.amounts.filter((a) => DEPOSIT_CURRENCIES.includes(a.currency));
  const text = String(item.text || '').trim();
  if (!amounts.length) return { note: text };
  const composite = /\+/.test(text);
  const main = amounts[0];
  return {
    deposit: main.amount, depositCur: main.currency, depositMethod: item.transfer ? 'transfer' : 'cash',
    options: amounts.length > 1 && !composite ? amounts.map((a) => ({ amount: a.amount, cur: a.currency })) : null,
    note: composite ? text : '', received: item.key === 'deposit_received'
  };
}

/** Доп. услуги из отчёта: доставка, забор, шлемы, детское кресло, бокс и прочие строки с ценой */
function extrasFrom(f, withDelivery) {
  const out = [];
  const delivery = withDelivery ? null : oneThb(f, 'delivery');
  if (delivery !== null) out.push({ key: 'delivery', thb: delivery });
  const pickup = oneThb(f, 'pickup_fee');
  if (pickup !== null) out.push({ key: 'pickup', thb: pickup });
  const helmet = oneThb(f, 'helmet_fee');
  if (helmet) {
    const n = Math.max(1, Math.min(4, Number(f.helmets) || 1));
    const per = helmet / n;
    if (per === 500 || per === 800) out.push({ key: per === 500 ? 'helmet500' : 'helmet800', thb: per, qty: n });
    else out.push({ key: 'helmet', thb: helmet, qty: 1 });
  }
  for (const [key, text] of [['child_seat', 'Child seat'], ['box', 'Top box'], ['fuel_fee', 'Fuel'], ['overtime', 'Overtime']]) {
    const v = oneThb(f, key);
    if (v) out.push({ key: 'own', text, thb: v });
  }
  for (const m of money(f, 'other')) {
    const v = thbOf(m);
    const text = String(m.text || '').split(':')[0].trim();
    if (v && text && text.length <= 30 && !/deposit|total|receiv|left|paid|transfer|collect|id card|passport/i.test(text)) out.push({ key: 'own', text, thb: v });
  }
  return out;
}

/** Сколько клиент заплатил при выдаче (в ฿): «Received …» или «Total … (received …)»; залог в ฿ из суммы вычитаем */
function paidFrom(f, payTotal, dep) {
  const item = money(f, 'received')[0] || money(f, 'extra_received')[0]
    || money(f, 'total').find((m) => /\breceived\b|\bpaid\b/i.test(m.text) && !/to collect|will/i.test(m.text));
  let v = thbOf(item);
  if (!v) return null;
  if (dep?.depositCur === 'THB' && dep.deposit && payTotal && v > payTotal && v - dep.deposit >= 0) v -= dep.deposit;
  const method = item.transfer || /transfer|bank|card/i.test(item.text) ? 'Transfer' : 'Cash';
  return { paid: v, payMethod: method };
}

/**
 * Поля договора из одного отчёта группы. Возвращает { data, meta }: data — как из формы договора,
 * meta — что не помещается в договор (варианты залога, текст составного залога, предоплата без ฿).
 */
export function fromReport(row, vehicle) {
  const d = parse(row.data, {}) || {};
  const f = d.fields || {};
  const data = { vehicleId: vehicle?.id || null, lang: 'en', priceMode: 'full', renter: {} };
  const meta = {};
  const who = contactOf(f.contact);
  if (who) data.renter = { name: who.name || '', phone: who.phone || '' };
  // Даты: выдача — время отчёта (если отчёт в день начала), бронь — время из «Time»; возврат — в расчётный час
  const reportAt = bkk(row.ts);
  const from = isIso(f.from) ? f.from : row.kind === 'issue' ? reportAt.slice(0, 10) : null;
  let to = isIso(f.to) ? f.to : null;
  // Та же аренда, клиент пересядет на другую машину: оплата одна — и срок до конца последней
  for (const b of f.blocks || []) if (b.same && isIso(b.to) && (!to || b.to > to)) to = b.to;
  if (!to && from && Number(f.days) > 0) to = addDaysIso(from, Number(f.days) - 1);
  if (from) {
    const time = row.kind === 'issue' && reportAt.slice(0, 10) === from ? reportAt.slice(11, 16) : timeOf(f.time) || '12:00';
    data.from = `${from}T${time}`;
  }
  if (to) data.to = `${to}T${checkoutTime()}`;
  // Цена аренды в ฿ (с доставкой — «Rent + delivery»), иначе — за сутки × дни
  const rentItem = money(f, 'rent_delivery').find((m) => thbOf(m)) || money(f, 'rent').find((m) => thbOf(m));
  if (rentItem) data.baseTotal = thbOf(rentItem);
  else if (f.perDay?.currency === 'THB' && Number(f.days) > 0) data.baseTotal = f.perDay.amount * Number(f.days);
  data.extras = extrasFrom(f, rentItem?.key === 'rent_delivery');
  const dep = depositFrom(f);
  if (dep?.deposit) Object.assign(data, { deposit: dep.deposit, depositCur: dep.depositCur, depositMethod: dep.depositMethod });
  if (dep?.options) meta.depositOptions = dep.options;
  if (dep?.note) meta.depositNote = dep.note;
  const payTotal = (Number(data.baseTotal) || 0) + data.extras.reduce((s, x) => s + (Number(x.thb) || 0) * (Number(x.qty) || 1), 0);
  if (row.kind === 'issue') {
    const paid = paidFrom(f, payTotal, dep);
    if (paid) Object.assign(data, paid);
  }
  // Предоплата брони: сумма в ฿ («200 usdt (6,560 thb)» — берём баты); только в другой валюте — текстом
  const pre = money(f, 'booking_received')[0];
  if (pre) {
    const v = thbOf(pre);
    if (v) data.prepaid = v;
    else meta.prepaidNote = String(pre.text || '').trim();
  }
  if (f.location) data.pickupPlace = String(f.location).trim();
  // Шлемы: сколько — из отчёта; не сказано — 0 (чтобы при возврате не спросить несуществующие)
  if (vehicle?.type !== 'car') {
    const n = Math.max(0, Math.min(4, Math.round(Number(f.helmets) || 0)));
    data.equipment = [{ key: 'helmets', ok: n > 0, count: n }];
  }
  return { data, meta };
}

const empty = (v) => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length);

/** Дописать в target то, чего в нём нет, из source (выдача + бронь того же клиента) */
export function fill(target, source) {
  if (!source) return target;
  const out = { ...target, renter: { ...(target.renter || {}) } };
  for (const k of ['name', 'phone', 'passport', 'nationality', 'license', 'address']) {
    if (empty(out.renter[k]) && !empty(source.renter?.[k])) out.renter[k] = source.renter[k];
  }
  for (const k of ['from', 'to', 'baseTotal', 'extras', 'prepaid', 'pickupPlace', 'paid', 'payMethod', 'bookingOpId']) {
    if (empty(out[k]) && !empty(source[k])) out[k] = source[k];
  }
  if (empty(out.deposit) && !empty(source.deposit)) Object.assign(out, { deposit: source.deposit, depositCur: source.depositCur, depositMethod: source.depositMethod, depositTo: source.depositTo });
  const helmets = (x) => (x.equipment || []).find((e) => e.key === 'helmets');
  if (!helmets(out)?.count && helmets(source)?.count) out.equipment = source.equipment;
  return out;
}

/** Чего не хватает в договоре (для списка и отметок «нет данных») */
export function missingOf(data, meta = {}) {
  const miss = [];
  if (!data.renter?.name && !data.renter?.phone) miss.push('client');
  else if (!data.renter?.phone) miss.push('phone');
  if (!data.to) miss.push('dates');
  if (!Number(data.baseTotal)) miss.push('price');
  if (!Number(data.deposit)) miss.push('deposit');
  else if (meta.depositOptions) miss.push('deposit_choice');
  return miss;
}

/** Что известно (для списка): клиент, цена, залог, предоплата, доставка */
function filledOf(data) {
  const out = [];
  if (data.renter?.name || data.renter?.phone) out.push('client');
  if (Number(data.baseTotal)) out.push('price');
  if (Number(data.deposit)) out.push('deposit');
  if (Number(data.prepaid)) out.push('prepaid');
  if ((data.extras || []).length) out.push('extras');
  if (data.pickupPlace) out.push('place');
  return out;
}

/* ------------------------------------------------------------ Брони и аренды без договора (Б) */

const groupRow = (id) => (id ? q.msg.get(String(id)) || null : null);

/** Отчёты брони, которые выполнила эта аренда (их цена, залог, предоплата дописываются в договор) */
function bookingRowsOf(rent) {
  return (rent?.bookings || []).filter((b) => b.src === 'group').map((b) => groupRow(b.ref)).filter(Boolean);
}

/** Продления этой аренды из отчётов группы (по порядку) */
function extensionRowsOf(rent) {
  return (rent?.steps || []).filter((s) => s.src === 'group' && s.kind === 'extension').map((s) => groupRow(s.ref)).filter(Boolean);
}

/** Договор техники на эти даты (не закрытый, начало ± сутки) — чтобы не делать второй */
function existingContract(plate, from, to) {
  for (const id of contractsFor(plate, from, to || from)) {
    const c = contractById(id);
    if (!c || c.returned) continue;
    const start = String(c.data.from || '').slice(0, 10);
    if (!from || !start || Math.abs(Date.parse(start) - Date.parse(from)) <= DAY_MS) return c;
  }
  return null;
}

const refHash = (ref) => (ref.startsWith('group:') ? hashOf(groupRow(ref.slice(6)) || {}) : null);
const refOf = (car, p) => (p.src === 'group' ? `group:${p.ref}` : p.src === 'portal' ? `portal:${p.ref}` : `ws:${keyOf(car.plate)}:${p.from}`);

/** Поля договора для брони или аренды из плана техники: отчёт группы, событие портала или Автопрокат */
function fromPlan(car, p, hist) {
  const vehicle = { id: car.vehicleId, type: car.type };
  const kind = p.kind === 'rent' ? 'rent' : 'booking';
  let data;
  let meta = {};
  let extensions = [];
  const refs = [];
  if (p.src === 'group') {
    const row = groupRow(p.ref);
    if (!row) return null;
    ({ data, meta } = fromReport(row, vehicle));
    refs.push(`group:${row.id}`);
    if (kind === 'rent') {
      const rent = hist?.rent && String(hist.rent.ref) === String(p.ref) ? hist.rent : null;
      for (const b of bookingRowsOf(rent)) {
        const add = fromReport(b, vehicle);
        data = fill(data, add.data);
        meta = { ...add.meta, ...meta };
        refs.push(`group:${b.id}`);
      }
      extensions = extensionRowsOf(rent);
      // Аренду открыл не отчёт о выдаче (продление, оплата) — начало и конец берём из плана
      if (row.kind !== 'issue') { data.from = undefined; data.to = undefined; }
    }
  } else if (p.src === 'portal') {
    const e = getEvent(p.ref);
    if (!e) return null;
    data = { vehicleId: car.vehicleId, lang: 'en', priceMode: 'full', renter: { name: e.client_name || '', phone: e.client_phone || '' } };
    const b = e.op_id ? bookingForContract(e.op_id) : null;
    if (b) {
      const x = b.extras || {};
      Object.assign(data, {
        bookingOpId: b.opId, prepaid: b.prepaid || null, baseTotal: b.total || null,
        renter: { name: b.clientName || data.renter.name, phone: b.clientPhone || data.renter.phone, passport: b.clientPassport, nationality: b.clientNationality, license: b.clientLicense, address: b.clientAddress },
        ...(x.deposit ? { deposit: x.deposit, depositCur: x.depositCur || 'THB', depositMethod: 'cash' } : {}),
        pickupPlace: x.address || '',
        extras: [...(x.deliveryFee ? [{ key: 'delivery', thb: x.deliveryFee, ...(x.time ? { time: x.time } : {}) }] : []),
          ...(x.returnFee ? [{ key: 'pickup', thb: x.returnFee, ...(x.returnTime ? { time: x.returnTime } : {}) }] : []),
          ...(car.type !== 'car' && helmetExtra(x) ? [helmetExtra(x)] : [])]
      });
      if (x.time) data.from = `${p.from}T${x.time}`;
      if (car.type !== 'car' && x.helmets) data.equipment = [{ key: 'helmets', ok: true, count: x.helmets }];
    }
    refs.push(`portal:${p.ref}`);
  } else {
    data = { vehicleId: car.vehicleId, lang: 'en', priceMode: 'full', renter: {} };
    if (car.type !== 'car') data.equipment = [{ key: 'helmets', ok: false, count: 0 }];
  }
  // Клиент, исправленный в карточке техники, — важнее отчёта
  if (p.client && (p.client.name || p.client.phone) && p.src !== 'ws') {
    data.renter = { ...data.renter, ...(p.client.name ? { name: p.client.name } : {}), ...(p.client.phone ? { phone: p.client.phone } : {}) };
  }
  if (!data.from && p.from) data.from = `${p.from}T12:00`;
  if (!data.to && p.to) data.to = `${p.to}T${checkoutTime()}`;
  return { kind, data, meta, refs, extensions, planTo: p.to || null };
}

/** Текущие брони и аренды без договора — список для владельца и админа */
export function backfillCandidates() {
  const snap = portalSnapshotNow();
  if (!snap) return null;
  const hists = statusHistories();
  const out = [];
  for (const car of snap.cars || []) {
    if (!car.vehicleId || isSold(car.plate)) continue;
    for (const p of car.plan || []) {
      if (!['rent', 'reserve'].includes(p.kind) || p.docId) continue;
      const ref = refOf(car, p);
      const mark = q.mark.get(ref);
      if (mark?.doc_id && contractById(mark.doc_id)) continue;
      if (existingContract(car.plate, p.from, p.to)) continue;
      const built = fromPlan(car, p, hists.get(keyOf(car.plate)));
      if (!built) continue;
      out.push({ ref, car, p, built });
    }
  }
  return out;
}

const briefOf = ({ ref, car, p, built }) => ({
  ref, plate: car.plate, model: car.model || '', kind: built.kind, from: p.from, to: p.to || null, src: p.src,
  client: built.data.renter?.name || built.data.renter?.phone || '',
  filled: filledOf(built.data), missing: missingOf(built.data, built.meta), extensions: built.extensions.length
});

/** Создать договор для одной брони или аренды из списка; продления — дополнениями */
function createFromCandidate(c, actor) {
  const { built, car, p, ref } = c;
  const group = {
    from: p.src, kind: built.kind, refs: built.refs, createdBy: actor?.name || null,
    // Аренда (из группы, портала или Автопроката) — техника уже у клиента: «Выдать» по договору не нужно
    ...(built.kind === 'rent' ? { issuedAt: new Date().toISOString() } : {}),
    ...(built.meta.depositOptions ? { depositOptions: built.meta.depositOptions } : {}),
    ...(built.meta.depositNote ? { depositNote: built.meta.depositNote } : {}),
    ...(built.meta.prepaidNote ? { prepaidNote: built.meta.prepaidNote } : {}),
    missing: missingOf(built.data, built.meta), manual: false
  };
  const id = saveGroupContract({ data: built.data, group }, actor);
  const now = new Date().toISOString();
  const key = keyOf(car.plate);
  q.put.run(ref, id, key, built.kind, p.from, p.to || null, refHash(ref), 'created', now, actor?.email || null);
  for (const r of built.refs.filter((x) => x !== ref)) q.put.run(r, id, key, 'booking', p.from, p.to || null, refHash(r), 'filled', now, actor?.email || null);
  // Продления — дополнениями к договору (новая дата возврата, доплата)
  let end = String(built.data.to || '').slice(0, 10);
  for (const row of built.extensions) {
    const ext = extensionOf(row);
    if (!ext || (end && ext.to <= end)) continue;
    const addId = saveGroupAddendum({ contractId: id, extension: ext.extension, date: bkk(row.ts).slice(0, 10) }, actor);
    q.put.run(`group:${row.id}`, addId, key, 'extension', ext.from || null, ext.to, hashOf(row), 'extended', now, actor?.email || null);
    end = ext.to;
  }
  // Конец аренды в плане позже (исправили в карточке) — дополнение без доплаты
  if (built.kind === 'rent' && built.planTo && end && built.planTo > end) {
    saveGroupAddendum({ contractId: id, extension: { newReturn: `${built.planTo}T${checkoutTime()}` }, date: new Date(Date.now() + BANGKOK_MS).toISOString().slice(0, 10) }, actor);
  }
  return id;
}

/** Продление из отчёта: новая дата возврата, доплата в ฿, оплачено ли */
function extensionOf(row) {
  const f = parse(row.data, {})?.fields || {};
  if (!isIso(f.to)) return null;
  const item = money(f, 'extension')[0];
  const price = thbOf(item);
  const paid = item && price && !/to collect|will/i.test(item.text) && (item.transfer || item.cash || /received|paid|transfer/i.test(item.text)) ? price : null;
  return {
    from: isIso(f.from) ? f.from : null, to: f.to,
    extension: { newReturn: `${f.to}T${checkoutTime()}`, extraPrice: price, paid, perDay: f.perDay?.currency === 'THB' ? f.perDay.amount : null }
  };
}

/* ------------------------------------------------------------ Новые отчёты сами (В) */

const mainPlates = (d) => (d.plates || []).filter((p) => p.role === 'main');
const canChange = (c) => c && c.source === 'group' && !c.issued && !c.signed && !c.data.group?.manual;

/** Один отчёт группы: бронь → договор, выдача → дополнить договор брони, продление → дополнение, возврат → закрыть */
export function applyReport(row) {
  const d = parse(row.data, {}) || {};
  const hash = hashOf(row);
  const ref = `group:${row.id}`;
  const mark = q.mark.get(ref);
  if (mark && mark.hash === hash) return mark.state;
  const now = new Date().toISOString();
  const plates = mainPlates(d);
  if (!plates.length) { q.put.run(ref, null, null, row.kind, null, null, hash, 'skipped', now, null); return 'skipped'; }
  let state = 'skipped';
  for (const pl of plates.slice(0, 1)) {
    const vehicle = vehicleOf(pl.plate, pl.model);
    const key = keyOf(pl.plate);
    if (!vehicle) { q.put.run(ref, null, key, row.kind, null, null, hash, 'skipped', now, null); continue; }
    const f = d.fields || {};
    const day = bkk(row.ts).slice(0, 10);
    if (row.kind === 'booking' || row.kind === 'issue') {
      const { data, meta } = fromReport(row, vehicle);
      const from = (data.from || '').slice(0, 10) || day;
      const to = (data.to || '').slice(0, 10) || null;
      const group = {
        from: 'group', ...(meta.depositOptions ? { depositOptions: meta.depositOptions } : {}), ...(meta.depositNote ? { depositNote: meta.depositNote } : {}),
        ...(meta.prepaidNote ? { prepaidNote: meta.prepaidNote } : {})
      };
      // В отчёте свой залог (при выдаче — «Deposit received»): прежний «на выбор» из брони больше не нужен
      if (depositFrom(f)) Object.assign(group, { depositOptions: meta.depositOptions || null, depositNote: meta.depositNote || null });
      // Отчёт уже в договоре (его поправили в WhatsApp) — обновляем, если договор ещё не трогали
      const own = mark?.doc_id ? contractById(mark.doc_id) : null;
      if (own) {
        if (canChange(own) && mark.state !== 'linked') {
          // Выдача — её данные важнее; бронь до выдачи — данные брони; бронь после выдачи — только недостающее
          const base = row.kind === 'issue' ? fill(data, own.data) : own.data.group?.issuedAt ? fill(own.data, data) : fill(data, { renter: own.data.renter });
          saveGroupContract({ id: own.id, data: base, group: { ...group, missing: missingOf(base, { ...own.data.group, ...group, ...meta }) } });
        }
        q.put.run(ref, own.id, key, row.kind, from, to, hash, mark.state, now, null);
        state = mark.state;
        continue;
      }
      const found = existingContract(vehicle.plate, from, to) || (row.kind === 'issue' ? bookingContractOf(key, row) : null);
      if (found && row.kind === 'issue' && found.source === 'group' && !found.issued && !found.data.group?.closedAt) {
        // Выдача по брони из группы: тот же договор, данные выдачи важнее, недостающее — из брони
        const issuedAt = row.ts;
        const refs = [...new Set([...(found.data.group?.refs || []), ref])];
        if (canChange(found)) {
          const merged = fill(data, found.data);
          saveGroupContract({ id: found.id, data: merged, group: { ...group, kind: 'rent', issuedAt, refs, missing: missingOf(merged, { ...found.data.group, ...group, ...meta }) } });
        } else saveGroupContract({ id: found.id, group: { kind: 'rent', issuedAt, refs } });
        q.put.run(ref, found.id, key, 'issue', from, to, hash, 'filled', now, null);
        state = 'filled';
        continue;
      }
      if (found) {
        // Договор портала (или из группы) на эти даты уже есть — отчёт только связываем
        q.put.run(ref, found.id, key, row.kind, from, to, hash, 'linked', now, null);
        state = 'linked';
        continue;
      }
      // Выдача без брони в портале: недостающее — из отчёта брони, которую выполнила эта аренда
      let full = data;
      const refs = [ref];
      if (row.kind === 'issue') {
        const rent = statusHistories().get(key)?.rent;
        if (rent && String(rent.ref) === String(row.id)) {
          for (const b of bookingRowsOf(rent)) { full = fill(full, fromReport(b, vehicle).data); refs.push(`group:${b.id}`); }
        }
      }
      if (!full.from && !full.to) { q.put.run(ref, null, key, row.kind, null, null, hash, 'skipped', now, null); continue; }
      const kind = row.kind === 'issue' ? 'rent' : 'booking';
      const id = saveGroupContract({ data: full, group: { ...group, kind, refs, ...(kind === 'rent' ? { issuedAt: row.ts } : {}), missing: missingOf(full, meta), manual: false } });
      q.put.run(ref, id, key, row.kind, from, to, hash, 'created', now, null);
      state = 'created';
      continue;
    }
    // Продление и возврат — только для договоров из группы (в портале их проводят через «＋ Операция»)
    const target = (() => {
      const from = isIso(f.from) ? f.from : day;
      for (const span of [[from, isIso(f.to) ? f.to : day], [addDaysIso(day, -3), day]]) {
        for (const id of contractsFor(vehicle.plate, span[0], span[1])) {
          const c = contractById(id);
          if (c && c.source === 'group' && !c.returned) return c;
        }
      }
      return null;
    })();
    if (!target) { q.put.run(ref, null, key, row.kind, null, null, hash, 'skipped', now, null); continue; }
    if (row.kind === 'extension') {
      const ext = extensionOf(row);
      if (!ext) { q.put.run(ref, target.id, key, row.kind, null, null, hash, 'skipped', now, null); continue; }
      const addId = saveGroupAddendum({ id: mark?.state === 'extended' ? mark.doc_id : null, contractId: target.id, extension: ext.extension, date: day });
      q.put.run(ref, addId, key, 'extension', ext.from, ext.to, hash, 'extended', now, null);
      state = 'extended';
    } else if (row.kind === 'return') {
      saveGroupContract({ id: target.id, group: { closedAt: row.ts, refs: [...new Set([...(target.data.group?.refs || []), ref])] } });
      q.put.run(ref, target.id, key, 'return', null, day, hash, 'closed', now, null);
      state = 'closed';
    }
  }
  return state;
}

/**
 * Договор брони, которую выполнила эта выдача (клиент приехал раньше или позже на день-два):
 * бронь из группы, по которой уже сделан договор
 */
function bookingContractOf(key, row) {
  const rent = statusHistories().get(key)?.rent;
  if (!rent || String(rent.ref) !== String(row.id)) return null;
  for (const b of (rent.bookings || []).filter((x) => x.src === 'group')) {
    const m = q.mark.get(`group:${b.ref}`);
    const c = m?.doc_id ? contractById(m.doc_id) : null;
    if (c && !c.returned) return c;
  }
  return null;
}

/** Новые отчёты группы с момента включения настройки */
export function scanGroupContracts() {
  const s = groupSettings();
  if (!s.auto) return { done: 0 };
  let done = 0;
  for (const row of q.since.all(s.since, ...AUTO_KINDS)) {
    const mark = q.mark.get(`group:${row.id}`);
    if (mark && mark.hash === hashOf(row)) continue;
    try {
      applyReport(row);
      done++;
    } catch (err) {
      console.error(`Group contract from report ${row.id}:`, err.message);
      q.put.run(`group:${row.id}`, null, null, row.kind, null, null, hashOf(row), 'error', new Date().toISOString(), null);
    }
  }
  return { done };
}

/* ------------------------------------------------------------ Бронь перенесли — договор следом */

// Договор, по которому ещё никто не работал: не выдан, не подписан, без актов, его не правил человек
const draftRows = db.raw.prepare(`SELECT id, data FROM documents d WHERE kind = 'contract' AND event_id IS NULL AND json_extract(data, '$.source') = 'group'
  AND json_extract(data, '$.group.kind') = 'booking' AND substr(json_extract(data, '$.from'), 1, 10) >= ?`);
const movedHere = db.raw.prepare("SELECT * FROM vehicle_events WHERE kind = 'reserve' AND undone_at IS NULL AND instr(note, ?) > 0 AND date_to >= ?");
const tailOf = (phone) => String(phone || '').replace(/\D/g, '').slice(-9);
const dayGap = (a, b) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY_MS;

/** Где теперь бронь этого черновика: событие портала по ссылке или бронь с отметкой «↪ с #номер» (перенос пульта и Аналитика) */
function bookingOfDraft(d, today) {
  const ref = (d.group?.refs || []).map((r) => /^portal:(\d+)$/.exec(r)?.[1]).filter(Boolean).at(-1);
  const own = ref ? getEvent(Number(ref)) : null;
  if (own) return own.kind === 'reserve' && !own.undone_at ? own : null;
  const day = d.from.slice(0, 10), tail = tailOf(d.renter?.phone);
  const list = movedHere.all(`↪ с #${d.plate} `, today).filter((e) => dayGap(e.date_from, day) <= 1 && (!tail || !e.client_phone || tailOf(e.client_phone) === tail));
  return list.length === 1 ? list[0] : null;
}

/**
 * Договор-черновик следует за бронью (02.01.2027, авиационная система). Случай: бронь перенесли на другую машину и продлили, а в
 * договоре остались прежний номер и прежний срок. Номер, техника и даты — как у брони; клиент, цена и залог — только если их
 * не было. Возвращает номера исправленных договоров
 */
export function draftsFollow(now = Date.now()) {
  const today = bkk(new Date(now).toISOString()).slice(0, 10);
  const done = [];
  for (const row of draftRows.all(today)) {
    const d = parse(row.data, {});
    const e = bookingOfDraft(d, today);
    if (!e) continue;
    const moved = keyOf(e.plate) !== keyOf(d.plate);
    const dates = e.date_from !== d.from.slice(0, 10) || (e.date_to && e.date_to !== String(d.to || '').slice(0, 10));
    if (!(moved || dates) || !canChange(contractById(row.id))) continue;
    const vehicle = vehicleOf(e.plate);
    if (!vehicle) continue;
    const plan = fromPlan({ vehicleId: vehicle.id, type: vehicle.type, plate: vehicle.plate }, { kind: 'booking', src: 'portal', ref: e.id, from: e.date_from, to: e.date_to }, null);
    if (!plan) continue;
    const next = fill({
      ...d, vehicleId: vehicle.id, vehicleType: vehicle.type,
      ...(moved ? { model: '', plate: '', color: '', vin: '', mileage: null } : {}),
      from: dates ? plan.data.from : d.from, to: dates ? plan.data.to : d.to,
      // Сумма из этой же брони: другие даты — другая сумма
      ...(dates && d.bookingOpId && d.bookingOpId === plan.data.bookingOpId ? { baseTotal: plan.data.baseTotal } : {})
    }, plan.data);
    const refs = [...new Set([...(d.group?.refs || []), `portal:${e.id}`])];
    saveGroupContract({ id: row.id, data: next, group: { refs, missing: missingOf(next, { depositOptions: d.group?.depositOptions }) } });
    q.put.run(`portal:${e.id}`, row.id, keyOf(vehicle.plate), 'booking', e.date_from, e.date_to || null, null, 'filled', new Date(now).toISOString(), null);
    console.log(`Contract draft ${row.id} follows its booking: #${d.plate} → #${vehicle.plate}, ${e.date_from} – ${e.date_to || '?'}`);
    done.push(row.id);
  }
  return done;
}

let timer = null;
export function startGroupContracts() {
  if (timer) return;
  groupSettings();
  const run = () => {
    try { scanGroupContracts(); } catch (err) { console.error('Group contracts scan failed:', err.message); }
    try { draftsFollow(); } catch (err) { console.error('Contract drafts do not follow the bookings:', err.message); }
  };
  setTimeout(run, 90 * 1000).unref();
  timer = setInterval(run, 2 * 60 * 1000);
  timer.unref();
}

/* ------------------------------------------------------------ Маршруты */

function needBoss(staff) {
  if (!isOwnerOrAdmin(staff)) throw new HttpError(403, 'owner_or_admin_only');
}

/** GET /api/staff/docs/group — текущие брони и аренды без договора + настройка */
export async function docsGroupList(staff, req, res) {
  needBoss(staff);
  const list = backfillCandidates();
  sendJson(res, 200, { ready: Boolean(list), settings: groupSettings(), items: (list || []).map(briefOf) });
}

/** POST /api/staff/docs/group/create { refs: [...] } или { all: true } — создать договоры */
export async function docsGroupCreate(staff, req, res) {
  needBoss(staff);
  const body = await readJson(req);
  const list = backfillCandidates();
  if (!list) throw new HttpError(503, 'fleet_not_loaded');
  const want = body.all ? null : new Set((Array.isArray(body.refs) ? body.refs : []).map(String));
  const actor = { email: staff.email, name: staff.name || staff.email };
  let created = 0;
  const failed = [];
  for (const c of list) {
    if (want && !want.has(c.ref)) continue;
    try {
      createFromCandidate(c, actor);
      created++;
    } catch (err) {
      failed.push({ ref: c.ref, plate: c.car.plate, error: err instanceof DocError ? err.code : 'error' });
      console.error(`Group contract ${c.ref}:`, err.message);
    }
  }
  console.log(`Group contracts: ${created} created by ${staff.email}${failed.length ? `, ${failed.length} failed` : ''}`);
  sendJson(res, 200, { ok: true, created, failed });
}

/** POST /api/staff/docs/group/settings { auto } — договоры из новых отчётов группы: включить / выключить */
export async function docsGroupSettings(staff, req, res) {
  needBoss(staff);
  const body = await readJson(req);
  sendJson(res, 200, { ok: true, settings: setAuto(body.auto !== false) });
}
