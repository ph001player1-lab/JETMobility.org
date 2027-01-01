/**
 * 🛠 Действия карточки на пульте (решение владельца 01.01.2027): диспетчер решает на месте, не открывая других экранов.
 *
 * Каждое действие — { id, label, tone, does: [что произойдёт], fields, text: сообщение клиенту, run(values) → { title, undo } }.
 * Правила держит код, а не кнопка: перенос — только на технику, свободную все дни брони; комбо по кускам не двигаем; деньги
 * брони — фактом (остались у нас или вернули). Сделанное пишется в ap_acts с «Вернуть как было»; об изменении узнаёт группа.
 */

import * as db from './db.js';
import { nowIso } from './util.js';
import { HttpError } from './http.js';
import { dealById, invalidateDeals } from './deals.js';
import { invalidateFleet, portalSnapshotNow } from './fleet.js';
import { invalidateStatuses, undoEvent, StatusError } from './vehicleStatus.js';
import { getVehicle, restoreRepair, setVehicleParking } from './fleetStore.js';
import { closeBooking, undoCancelByAnswer, isComboBooking, refsOf, freeExcept } from './analystBookingAnswer.js';
import { applyBookingOption, undoBooking } from './analystBookings.js';
import { renewDoc, addMonths } from './vehicleCare.js';
import { listParkings } from './parkings.js';
import { applyVehicleStatus } from './serviceJobs.js';
import { setReady } from './monitor.js';
import { compose, contactBlock, datesBlock, portalMark, vehicleTitle } from './groupReport.js';
import { postFleetEvent } from './wabot.js';
import { L } from './phrase.js';
import { setTaskOff, setShift } from './pultFacts.js';
import { planOf, savePlan, restorePlan } from './returnPlan.js';
import { hideLead, showLead, notClientLead, clientAgain } from './workLeads.js';

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const full = (v) => `${v.model} ${v.plate}`;
const rub = (n) => `${new Intl.NumberFormat('ru-RU').format(Math.round(n || 0))} ฿`;
const dmy = (iso) => String(iso || '').split('-').reverse().join('.');

let Q = null;
const q = () => Q || (Q = {
  add: db.raw.prepare('INSERT INTO ap_acts (at, card, act, title, text, plate, undo, by_email, by_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
  one: db.raw.prepare('SELECT * FROM ap_acts WHERE id = ?'),
  card: db.raw.prepare('SELECT * FROM ap_acts WHERE card = ? AND at >= ? ORDER BY id DESC LIMIT 10'),
  done: db.raw.prepare('UPDATE ap_acts SET undone_at = ?, undone_by = ? WHERE id = ? AND undone_at IS NULL')
});

let toGroup = postFleetEvent;
/** Для тестов: свой путь в группу */
export const setGroupPost = (fn) => { toGroup = fn; };
const tell = (text) => Promise.resolve(toGroup(text)).catch((err) => console.error('Pult: group not told:', err.message));

/** После любого изменения: статусы, сделки, парк и список проблем считаются заново */
export async function freshen() {
  invalidateStatuses();
  invalidateDeals();
  invalidateFleet();
  (await import('./gameDesk.js')).forgetFleetNow();
  (await import('./dashboard.js')).resetProblemsCache();
}

/* ------------------------------------------------------------ Бронь */

const OPEN = ['planned', 'waiting', 'missed'];
/** Бронь этой карточки ещё жива? Пока карточку смотрели, её могли снять или выдать */
function live(dealId) {
  const c = dealById(dealId);
  if (!c || c.kind !== 'booking' || !OPEN.includes(c.state)) throw new HttpError(409, 'gone');
  return c;
}
const carNow = (vehicleId) => {
  const car = (portalSnapshotNow()?.cars || []).find((c) => c.vehicleId === vehicleId);
  if (!car) throw new HttpError(409, 'gone');
  return car;
};
const bookingOf = (c) => {
  const [main, ...dups] = refsOf(c);
  if (!main) throw new HttpError(409, 'gone');
  return { src: main.src, ref: main.ref, from: c.from, to: c.to, client: c.client || null, dups };
};
const who = (staff) => ({ email: staff.email, name: staff.name || staff.email });

const REASONS = [['ours', 'мы отменили'], ['refused', 'клиент отказался'], ['gone', 'клиент не отвечает'], ['other', 'другое']];
/** Снять бронь. clash — эти дни нужны другому клиенту: первой причиной «мы отменили» */
export function cancelAct(env, r, p, { clash = false } = {}) {
  const combo = p.card && isComboBooking(p.card);
  return {
    id: `cancel:${p.dealId}`, label: clash ? L`Снять бронь: ${p.name}` : 'Отменить бронь', tone: 'bad', needs: 'text',
    paid: Boolean(p.paid || p.receipt || p.swap?.same),
    does: [
      L`Бронь ${full(r)}, ${p.dates} снимется${combo ? ' целиком, со всей техникой комбо' : ', дни освободятся'}.`,
      p.paid ? L`Предоплата ${rub(p.paid)}: выберите, вернули её или она осталась у нас.` : 'Предоплаты по ней нет, деньги не меняются.',
      'В рабочую группу уйдёт отчёт об отмене.'
    ],
    fields: [
      { name: 'code', type: 'select', label: 'Почему', value: clash ? 'ours' : 'refused', options: REASONS },
      ...(p.paid ? [{ name: 'refund', type: 'select', label: 'Предоплата', value: clash ? 'returned' : 'kept', options: [['kept', 'осталась у нас'], ['returned', 'вернули клиенту']] }] : [])
    ],
    text: env.toClient(p, clash && !p.paid ? 'dropped' : 'cancelled', { car: full(r), o: p.a }),
    run: async (v, staff) => {
      const c = live(p.dealId);
      const code = REASONS.some(([k]) => k === v.code) ? v.code : 'other';
      const res = await closeBooking(c, { code, comment: L`Пульт: ${REASONS.find(([k]) => k === code)[1]}`, refund: { mode: p.paid && v.refund === 'returned' ? 'returned' : 'kept' } }, { staff: who(staff), quiet: false });
      return { title: L`Бронь снята: ${p.name}, ${full(r)}, ${p.dates}`, undo: { t: 'cancel', u: res.undo, say: `Booking ${vehicleTitle(r.model, r.plate)} is valid again` } };
    }
  };
}

/** Перенести бронь на свободную технику: сначала та же модель. alt — insteadOf() */
export function moveAct(env, r, p, alt) {
  if (!alt.length || (p.card && isComboBooking(p.card))) return null;
  const same = alt[0].same;
  return {
    id: `move:${p.dealId}`, label: L`Перенести на ${full(alt[0])}: ${p.name}`, needs: 'text',
    does: [
      L`Бронь ${p.name}, ${p.dates} уйдёт с ${full(r)} на ${same ? 'такую же' : 'другую'} технику, свободную на все дни.`,
      ...(same ? [] : ['Модель другая: сначала спросите клиента, согласен ли.']), 'Даты, сумма и предоплата останутся прежними.', 'В рабочую группу уйдёт отчёт о замене.'
    ],
    fields: [{ name: 'plate', type: 'select', label: 'На какую', value: alt[0].plate, options: alt.map((x) => [x.plate, x.same ? full(x) : L`${full(x)} (другая модель)`]) }],
    text: env.toClient(p, 'moved', { car: full(r), o: p.a }, { by: 'plate', map: alt.map((x) => [x.plate, { to: full(x) }]) }),
    run: async (v, staff) => {
      const to = alt.find((x) => x.plate === v.plate);
      if (!to) throw new HttpError(409, 'busy');
      const c = live(p.dealId);
      const res = applyBookingOption({ act: 'book_plate', plate: to.plate }, { car: carNow(r.id), d: { plate: r.plate, vehicleId: r.id, model: r.model, b: bookingOf(c) }, by: who(staff) });
      if (!res) throw new HttpError(409, 'gone');
      return { title: L`Бронь перенесена: ${p.name}, ${full(r)} → ${full(to)}`, undo: { t: 'book', u: res, say: `Booking is back on ${vehicleTitle(r.model, r.plate)}` },
        group: (mark) => compose([['Booking changed', `${vehicleTitle(r.model, r.plate)} → ${vehicleTitle(to.model, to.plate)}`], datesBlock(c.from, c.to), contactBlock(c.client?.name, c.client?.phone)], mark) };
    }
  };
}

/** Поменять даты брони: новые дни проверяет код */
export function datesAct(env, r, p) {
  if (!p.card || isComboBooking(p.card)) return null;
  return {
    id: `dates:${p.dealId}`, label: 'Поменять даты брони', needs: 'text',
    does: [L`У брони ${p.name} на ${full(r)} станут новые даты.`, 'Если техника в эти дни занята, портал не даст сохранить.', 'В рабочую группу уйдёт отчёт об изменении.'],
    fields: [{ name: 'from', type: 'date', label: 'С', value: p.card.from }, { name: 'to', type: 'date', label: 'По', value: p.card.to || p.card.from }],
    text: env.toClient(p, 'dates', { car: full(r) }),
    run: async (v, staff) => {
      if (!ISO.test(v.from || '') || !ISO.test(v.to || '') || v.to < v.from || v.to < env.today) throw new HttpError(400, 'bad_dates');
      const c = live(p.dealId);
      const car = carNow(r.id);
      if (!freeExcept(car, v.from, v.to, c.from)) throw new HttpError(409, 'busy');
      const b = bookingOf(c);
      const res = applyBookingOption({ act: 'book_move', from: v.from, to: v.to }, { car, d: { ...b, plate: r.plate }, by: who(staff) });
      if (!res?.moved) throw new HttpError(409, 'gone');
      return { title: L`Даты брони: ${p.name}, ${full(r)}, ${dmy(v.from)} – ${dmy(v.to)}`, undo: { t: 'book', u: { before: res.before }, say: `Booking ${vehicleTitle(r.model, r.plate)}: the dates are as before` },
        group: (mark) => compose([['Booking changed', vehicleTitle(r.model, r.plate)], datesBlock(v.from, v.to), contactBlock(c.client?.name, c.client?.phone)], mark) };
    }
  };
}

/* ------------------------------------------------------------ Техника */

/** «Готова» / «Не готова» на сегодня: меняется и на табло в офисе */
export const readyAct = (r, ready) => ({
  id: 'ready', label: ready ? 'Ещё не готова' : 'Отметить готовой', quick: true,
  does: [ready ? 'На табло в офисе снова будет «готовим».' : 'На табло в офисе появится «готова».'],
  run: async (v, staff) => { setReady(r.plate, !ready, staff); return { title: `${full(r)}: ${ready ? 'ещё не готова' : 'готова'}`, undo: { t: 'ready', plate: r.plate, on: ready } }; }
});

const plusDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
/** Смена статуса — той же дорогой, что в «Парке»: событие, карточка, отчёт в группу */
async function setStatus(r, body, staff, title) {
  const was = getVehicle(r.id);
  if (!was) throw new HttpError(409, 'gone');
  const res = await applyVehicleStatus(staff, { vehicleId: r.id, ...body });
  return { title, undo: { t: 'status', event: res.event.id, vehicle: r.id, repair: was.repair, until: was.repairUntil || null, say: `${vehicleTitle(r.model, r.plate)}: the last status is cancelled` } };
}
export function repairAct(env, r, { label = 'Поставить в ремонт', note = '', days = 3 } = {}) {
  return {
    id: 'repair', label,
    does: [L`${full(r)} до этого дня нельзя будет выдать: её не предложат ни бот, ни сайт.`, 'В рабочую группу уйдёт отчёт «Service».'],
    fields: [{ name: 'to', type: 'date', label: 'До какого дня', value: plusDays(env.today, days) }, { name: 'note', type: 'text', label: 'Что делаем', value: note }],
    run: (v, staff) => {
      if (!ISO.test(v.to || '') || v.to < env.today) throw new HttpError(400, 'bad_dates');
      return setStatus(r, { kind: 'service', to: v.to, note: String(v.note || '').slice(0, 200) }, staff, L`${full(r)}: ремонт до ${dmy(v.to)}`);
    }
  };
}
export const fixedAct = (r) => ({
  id: 'fixed', label: 'Уже на ходу',
  does: [L`${full(r)} станет свободной, её снова можно выдавать.`, 'В рабочую группу уйдёт отчёт «Ready for rent».'],
  run: (v, staff) => setStatus(r, { kind: 'free' }, staff, L`${full(r)}: на ходу`)
});

export function taxAct(env, r) {
  const v = getVehicle(r.id);
  const old = v?.taxUntil || null;
  const next = addMonths(old && old > plusDays(env.today, -180) ? old : env.today, 12);
  return {
    id: 'tax', label: 'Продлили: новый срок',
    does: [L`У ${full(r)} срок налога и ОСАГО станет новым, напоминания прекратятся.`],
    fields: [{ name: 'until', type: 'date', label: 'Налог и ОСАГО до', value: next }],
    run: async (x, staff) => {
      if (!ISO.test(x.until || '') || x.until <= env.today) throw new HttpError(400, 'bad_dates');
      renewDoc({ vehicleId: r.id, doc: 'tax', until: x.until }, who(staff));
      return { title: L`${full(r)}: налог и ОСАГО до ${dmy(x.until)}`, undo: { t: 'tax', vehicle: r.id, until: old } };
    }
  };
}

export function parkingAct(r) {
  const places = listParkings().filter((p) => !p.archived);
  const v = getVehicle(r.id);
  if (!places.length || !v) return null;
  return {
    id: 'parking', label: 'Записать, где стоит',
    does: ['Место появится в карточке техники, курьер и механик его увидят.'],
    fields: [{ name: 'place', type: 'select', label: 'Где стоит', value: String(v.parkingId || ''), options: [['', 'у офиса'], ...places.map((p) => [String(p.id), p.name])] }],
    run: async (x, staff) => {
      setVehicleParking(r.id, Number(x.place) || null, staff.email);
      return { title: L`${full(r)}: стоит ${places.find((p) => String(p.id) === String(x.place))?.name || 'у офиса'}`, undo: { t: 'parking', vehicle: r.id, place: v.parkingId || null } };
    }
  };
}

/* ------------------------------------------------------------ Курьеры */

export const taskOffAct = (t) => ({
  id: `taskoff:${t.id}`, label: L`Снять задание: ${t.model} ${t.plate}`,
  does: ['Задание исчезнет с пульта и из маршрута.', t.run ? 'Курьеру, который едет, бот через 10 минут напишет, что ехать не нужно.' : 'В группу ничего не уйдёт: если курьер уже едет, напишите ему.'],
  run: async (v, staff) => { setTaskOff(t.id, true, staff); return { title: L`Задание снято: ${t.model} ${t.plate}`, undo: { t: 'task', id: t.id } }; }
});
export const shiftAct = (p, day) => ({
  id: 'shift', label: p.shift ? 'Сегодня не работает' : 'Сегодня на смене', quick: true,
  does: ['Отметка только на сегодня.'],
  run: async (v, staff) => { setShift(p.id, day, !p.shift, staff); return { title: `${p.name}: ${p.shift ? 'сегодня не работает' : 'на смене'}`, undo: { t: 'shift', id: p.id, day, on: p.shift } }; }
});

/** Клиент с рабочего телефона: ответ не нужен. alsoBot — тот же разговор отмечен и в «Ждут ответа» */
export const noReplyAct = (key, name, alsoBot = null) => ({
  id: 'noreply', label: 'Ответ не нужен', quick: true, does: ['Строка исчезнет, пока клиент не напишет снова.'],
  run: async (v, staff) => { hideLead(key, staff); if (alsoBot) await alsoBot(staff); return { title: L`${name}: ответ не нужен`, undo: { t: 'lead', chat: key } }; }
});
export const notClientAct = (key, name) => ({
  id: 'notclient', label: 'Это не клиент', does: ['Эта переписка больше не появится в списке.', 'Бот с рабочего телефона в ней писать не будет.'],
  run: async (v, staff) => ({ title: L`${name}: это не клиент`, undo: { t: 'notclient', chat: key, was: notClientLead(key, staff) } })
});

/* ------------------------------------------------------------ Сделать, вернуть */

/** Выполнить действие карточки и записать его. Возвращает { id, title } */
export async function runAct(card, act, values, staff) {
  let done;
  try { done = await act.run(values, staff); } catch (err) {
    if (err instanceof HttpError) throw err;
    if (err instanceof StatusError || /^[a-z_]+$/.test(String(err.code || ''))) throw new HttpError(409, err.code);
    throw err;
  }
  const id = Number(q().add.run(nowIso(), card.key, act.id, done.title, null, card.plate || null, done.undo ? JSON.stringify(done.undo) : null, staff.email || null, staff.name || staff.email || null).lastInsertRowid);
  if (done.group) await tell(done.group(portalMark(`pult${id}`, staff.name || staff.email)));
  await freshen();
  return { id, title: done.title };
}

/** Возврат: забираем у клиента или привезёт сам. Забираем — у курьера появится задание, и на пульте оно тоже (returnPlan.js) */
export const fetchAct = (r, day, { time = '', place = '', fee = 0, name = '', again = false }) => ({
  id: 'retplan:pickup', label: again ? 'Поменять время или место' : 'Забираем у клиента',
  does: [L`Появится задание «Забрать»: ${full(r)}, ${dmy(day)}.`, 'При включённом автопилоте «Курьеры» бот сам отправит его курьеру. Клиенту ничего не уйдёт.'],
  fields: [{ name: 'time', type: 'time', label: 'Во сколько', value: /^\d\d:\d\d$/.test(time) ? time : '' }, { name: 'place', type: 'text', label: 'Откуда', value: place }, { name: 'fee', type: 'text', label: 'Взять за забор, ฿ (0 — ничего)', value: String(fee ?? 0) }],
  run: async (v, staff) => {
    const where = String(v.place || '').trim().slice(0, 200), sum = Number(String(v.fee ?? '').replace(/[^\d]/g, '')) || 0;
    if (!where) throw new HttpError(400, 'bad_place');
    const before = planOf(r.plate, day);
    savePlan({ plate: r.plate, day, state: 'pickup', time: /^\d\d:\d\d$/.test(v.time || '') ? v.time : null, place: where, fee: Math.min(sum, 20000), said: null, by_name: staff.name || staff.email || null });
    return { title: L`${full(r)}: забираем у клиента ${[v.time, where].filter(Boolean).join(', ')}`, undo: { t: 'retplan', plate: r.plate, day, before } };
  }
});
export const bringAct = (r, day) => ({
  id: 'retplan:office', label: 'Клиент привезёт сам', quick: true,
  does: ['Курьера не отправляем, вопрос с пульта уйдёт. Клиенту ничего не уйдёт.'],
  run: async (v, staff) => {
    const before = planOf(r.plate, day);
    savePlan({ plate: r.plate, day, state: 'office', time: null, place: null, fee: null, said: null, by_name: staff.name || staff.email || null });
    return { title: L`${full(r)}: клиент привезёт сам`, undo: { t: 'retplan', plate: r.plate, day, before } };
  }
});

const UNDO = {
  retplan: (u) => restorePlan(u.plate, u.day, u.before),
  cancel: (u, staff) => undoCancelByAnswer(u.u, staff),
  book: (u, staff) => undoBooking(u.u, staff),
  status: (u, staff) => { undoEvent(u.event, staff); restoreRepair(u.vehicle, u.repair, u.until, { by: staff.email }); },
  ready: (u, staff) => setReady(u.plate, u.on, staff),
  tax: (u, staff) => renewDoc({ vehicleId: u.vehicle, doc: 'tax', until: u.until }, staff),
  parking: (u, staff) => setVehicleParking(u.vehicle, u.place, staff.email),
  task: (u, staff) => setTaskOff(u.id, false, staff),
  shift: (u, staff) => setShift(u.id, u.day, u.on, staff),
  lead: (u) => showLead(u.chat),
  notclient: (u) => clientAgain(u.chat, u.was)
};
/** «Вернуть как было»: один раз, и группа узнаёт, что прежний отчёт не действует */
export async function undoAct(id, card, staff) {
  const row = q().one.get(Number(id) || 0);
  if (!row || row.card !== card || !row.undo || row.undone_at) throw new HttpError(409, 'gone');
  const u = JSON.parse(row.undo);
  try { await UNDO[u.t](u, who(staff)); } catch (err) {
    if (err instanceof HttpError) throw err;
    console.error(`Pult: act ${row.id} not undone:`, err.code || err.message);
    throw new HttpError(409, 'gone');
  }
  q().done.run(nowIso(), staff.name || staff.email || null, row.id);
  if (u.say) await tell(compose([['Correction', u.say]], portalMark(`pult${row.id}`, staff.name || staff.email)));
  await freshen();
  return row.title;
}

/** Что уже сделали с этой карточкой за сутки */
export const actsDone = (card, now = Date.now()) => q().card.all(card, new Date(now - 86400000).toISOString())
  .map((a) => ({ id: a.id, at: a.at, title: a.title, by: a.by_name, undo: Boolean(a.undo) && !a.undone_at, undone: Boolean(a.undone_at) }));
