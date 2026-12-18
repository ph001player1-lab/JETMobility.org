// Ремонт всегда с датой «до»: календарь, сайт и боты видят конец ремонта; ремонт пересекается с бронью — ошибка.
// Будущие брони: в портале и в Автопрокате (WS) пересекаются, а дни разные — «Даты брони разные»;
// «Верно: портал» касается только этой брони, а проверка статуса «сейчас» не прячет будущие брони WS
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/db.js');
const { addStatusEvent, portalSnapshot, addCheck, addBookingCheck, invalidateStatuses, StatusError } = await import('../src/vehicleStatus.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { bookingCheckWaiting } = await import('../src/dashboard.js');

const boss = { email: 'boss@test', name: 'Boss', role: 'admin' };
const at = (day, hm = '12:00') => Date.parse(`${day}T${hm}:00+07:00`);
const iso = (ms) => new Date(ms).toISOString();
const DAY = 86400000;

/** WS: снимок с окном 30 дней вперёд; cars — [{ plate, status, segments: [{ kind, from, to }] }] (мс) */
function ws(now, cars) {
  _setWsSnapshot({ updatedAt: iso(now), windowFrom: iso(now - 20 * DAY), windowTo: iso(now + 30 * DAY),
    cars: cars.map((c) => ({ id: `w${c.plate}`, plate: c.plate, model: 'Test', status: c.status || 'free',
      segments: (c.segments || []).map((s) => ({ kind: s.kind, from: iso(s.from), to: iso(Math.min(s.to, now + 30 * DAY)) })) })) });
  invalidateStatuses();
}
const snap = (unit, now) => { invalidateStatuses(); return portalSnapshot([unit], now).cars[0]; };

test('статус «Сервис» без даты «до» или с прошедшей датой не ставится', () => {
  const unit = { id: 1, plate: '7101', model: 'Test', status: 'Free' };
  const now = at('2026-12-10');
  assert.throws(() => addStatusEvent(unit, { kind: 'service' }, boss, now), (e) => e instanceof StatusError && e.code === 'repair_until_required');
  assert.throws(() => addStatusEvent(unit, { kind: 'service', to: '2026-12-09' }, boss, now), (e) => e.code === 'repair_until_past');
  const ev = addStatusEvent(unit, { kind: 'service', to: '2026-12-15' }, boss, now);
  assert.equal(ev.date_to, '2026-12-15');
});

test('ремонт до даты: в календаре до конца этого дня, потом свободна; без даты — «укажите», прошла — «срок прошёл»', () => {
  const now = at('2026-12-10');
  ws(now, []);
  let car = snap({ id: 2, plate: '7102', model: 'Test', status: 'In Repair', repairUntil: '2026-12-14' }, now);
  const svc = car.segments.find((s) => s.kind === 'service');
  assert.equal(svc.to, iso(at('2026-12-15', '00:00')), 'день «до» включительно');
  assert.deepEqual(car.repair, { until: '2026-12-14', from: null, late: false, noDate: false }, 'начало ремонта неизвестно — в журнале нет записи');
  assert.equal(car.plan.find((p) => p.kind === 'service').to, '2026-12-14');

  car = snap({ id: 3, plate: '7103', model: 'Test', status: 'In Repair' }, now);
  assert.deepEqual(car.repair, { until: null, from: null, late: false, noDate: true });
  assert.equal(car.plan.find((p) => p.kind === 'service').to, null);

  car = snap({ id: 4, plate: '7104', model: 'Test', status: 'In Repair', repairUntil: '2026-12-08' }, now);
  assert.equal(car.repair.late, true);
  const item = car.plan.find((p) => p.kind === 'service');
  assert.equal(item.to, '2026-12-10', 'срок прошёл — в календаре до сегодня');
  assert.equal(item.late, '2026-12-08');
});

test('ремонт дальше окна календаря — занятость «впереди»; ремонт пересекается с бронью — конфликт', () => {
  const now = at('2026-12-10');
  ws(now, []);
  // Окно — 180 дней вперёд (решение 18.12): ремонт до 20.07 уже за ним
  const unit = { id: 5, plate: '7105', model: 'Test', status: 'In Repair', repairUntil: '2027-07-20' };
  addStatusEvent(unit, { kind: 'reserve', from: '2026-12-30', to: '2027-01-08' }, boss, now - 3600000);
  const car = snap(unit, now);
  assert.ok(car.ahead.some((a) => a.to === iso(at('2027-07-21', '00:00'))), 'конец ремонта за окном виден в «впереди»');
  assert.equal(car.conflicts.length, 1);
  const kinds = car.conflicts[0].map((i) => car.plan[i].kind).sort();
  assert.deepEqual(kinds, ['reserve', 'service']);
});

test('ремонт без даты не сравниваем с бронями (конец неизвестен)', () => {
  const now = at('2026-12-10');
  ws(now, []);
  const unit = { id: 6, plate: '7106', model: 'Test', status: 'In Repair' };
  addStatusEvent(unit, { kind: 'reserve', from: '2026-12-20', to: '2026-12-22' }, boss, now - 3600000);
  assert.equal(snap(unit, now).conflicts.length, 0);
});

test('будущая бронь: в портале 30.12–08.01, в Автопрокате с 07.01 (дальше окна) — «Даты брони разные»', () => {
  const now = at('2026-12-10');
  const unit = { id: 7, plate: '7107', model: 'Test', status: 'Free' };
  addStatusEvent(unit, { kind: 'reserve', from: '2026-12-30', to: '2027-01-08' }, boss, now - 3600000);
  ws(now, [{ plate: '7107', segments: [{ kind: 'reserve', from: at('2027-01-07', '16:00'), to: at('2027-01-13', '16:00') }] }]);
  const car = snap(unit, now);
  assert.equal(car.bookingChecks.length, 1);
  const c = car.bookingChecks[0];
  assert.equal(c.portalFrom, '2026-12-30');
  assert.equal(c.portalTo, '2027-01-08');
  assert.equal(c.wsFrom, '2027-01-07');
  assert.equal(c.wsTo, null, 'в WS бронь идёт дальше окна');
  assert.equal(c.wsSeen, '2027-01-09');
  assert.equal(c.checked, null);
  const p = car.plan.find((x) => x.kind === 'reserve' && x.src !== 'ws');
  assert.equal(p.wsDates.sig, c.sig);
  assert.ok(car.segments.some((s) => s.ws && s.kind === 'reserve'), 'бронь WS видна в календаре пунктиром');
  // WS вносят с опозданием: первые 3 рабочих часа — «ждём»
  assert.equal(bookingCheckWaiting(c, Date.parse(c.since) + 60000), true);
  assert.equal(bookingCheckWaiting(c, Date.parse(c.since) + 2 * DAY), false);
});

test('«Верно: портал» — проверено, бронь WS не рисуем; поменялись даты в WS — проверка снова нужна', () => {
  const now = at('2026-12-10');
  const unit = { id: 8, plate: '7108', model: 'Test', status: 'Free' };
  addStatusEvent(unit, { kind: 'reserve', from: '2026-12-20', to: '2026-12-25' }, boss, now - 3600000);
  ws(now, [{ plate: '7108', segments: [{ kind: 'reserve', from: at('2026-12-22', '16:00'), to: at('2026-12-28', '16:00') }] }]);
  let car = snap(unit, now);
  assert.equal(car.bookingChecks[0].wsTo, '2026-12-28');
  assert.throws(() => addBookingCheck(car, 'nope', boss), (e) => e.code === 'nothing_to_check');
  addBookingCheck(car, car.bookingChecks[0].sig, boss);
  car = snap(unit, now);
  assert.equal(car.bookingChecks[0].checked.by, 'Boss');
  assert.ok(!car.segments.some((s) => s.ws), 'проверенная бронь WS в календаре не рисуется');
  assert.equal(car.plan.find((x) => x.src !== 'ws').wsDates.checked.by, 'Boss');

  ws(now, [{ plate: '7108', segments: [{ kind: 'reserve', from: at('2026-12-23', '16:00'), to: at('2026-12-28', '16:00') }] }]);
  car = snap(unit, now);
  assert.equal(car.bookingChecks[0].checked, null, 'в WS другие даты — снова проверка');
});

test('одинаковые дни брони в портале и в WS (в WS с часом) — не расхождение, пунктиром не дублируем', () => {
  const now = at('2026-12-10');
  const unit = { id: 9, plate: '7109', model: 'Test', status: 'Free' };
  addStatusEvent(unit, { kind: 'reserve', from: '2026-12-20', to: '2026-12-24' }, boss, now - 3600000);
  ws(now, [{ plate: '7109', segments: [{ kind: 'reserve', from: at('2026-12-20', '16:00'), to: at('2026-12-24', '16:00') }] }]);
  const car = snap(unit, now);
  assert.equal(car.bookingChecks.length, 0);
  assert.ok(!car.segments.some((s) => s.ws));
});

test('В: проверка «Верно: портал» про статус сейчас не прячет будущую бронь WS — она видна пунктиром', () => {
  const now = at('2026-12-10');
  const unit = { id: 10, plate: '7110', model: 'Test', status: 'In Repair', repairUntil: '2026-12-12' };
  // В WS машина сейчас в аренде (расхождение со статусом портала «сервис»), впереди — бронь
  ws(now, [{ plate: '7110', status: 'rent', segments: [
    { kind: 'rent', from: now - 5 * DAY, to: now + DAY },
    { kind: 'reserve', from: at('2026-12-20', '16:00'), to: at('2026-12-24', '16:00') }
  ] }]);
  let car = snap(unit, now);
  assert.equal(car.needsCheck, true);
  addCheck(car, 'portal', boss);
  car = snap(unit, now);
  assert.equal(car.needsCheck, false);
  assert.ok(!car.segments.some((s) => s.ws && s.kind === 'rent'), 'аренда WS «сейчас» спрятана проверкой');
  assert.ok(car.segments.some((s) => s.ws && s.kind === 'reserve'), 'будущая бронь WS осталась');
  assert.ok(car.plan.some((p) => p.src === 'ws' && p.kind === 'reserve'), 'и в плане карточки');
});
