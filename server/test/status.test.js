// Статусы техники в портале: свободна → бронь → аренда → возврат; ремонт; свободна ли на даты
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const { addStatusEvent, portalSnapshot, freeOnDates, undoEvent } = await import('../src/vehicleStatus.js');

const DAY = 86400000;
const day = (ms) => new Date(ms + 7 * 3600000).toISOString().slice(0, 10);
const staff = { email: 'boss@test', name: 'Boss' };
const vehicle = { id: 1, plate: '1124' };
const t0 = Date.now();
const today = day(t0);
const plus = (n) => day(t0 + n * DAY);
let tick = 0;
const at = () => t0 + ++tick * 1000;
const car = (status = 'Free') => portalSnapshot([{ id: 1, plate: '1124', model: 'Honda Click 160', status }], at()).cars[0];
const code = (fn) => { try { fn(); return null; } catch (err) { return err.code; } };

test('ошибки ввода', () => {
  assert.equal(code(() => addStatusEvent(vehicle, { kind: 'sold' }, staff)), 'bad_status');
  assert.equal(code(() => addStatusEvent({ id: 2, plate: '' }, { kind: 'free' }, staff)), 'plate_required');
  assert.equal(code(() => addStatusEvent(vehicle, { kind: 'rent' }, staff)), 'date_required');
  assert.equal(code(() => addStatusEvent(vehicle, { kind: 'rent', to: plus(-1) }, staff)), 'date_past');
  assert.equal(code(() => addStatusEvent(vehicle, { kind: 'reserve', from: plus(5), to: plus(3) }, staff)), 'date_order');
});

test('новая техника без событий — свободна', () => {
  const c = car();
  assert.equal(c.status, 'free');
  assert.equal(c.freeWeek, true);
});

test('бронь на будущее: сейчас свободна, на даты брони — занята', () => {
  addStatusEvent(vehicle, { kind: 'reserve', from: plus(10), to: plus(12), clientName: 'Иван' }, staff, at());
  const c = car();
  assert.equal(c.status, 'free');
  assert.equal(c.nextBooking.from, plus(10));
  assert.equal(freeOnDates(c, plus(11), plus(11)), false);
  assert.equal(freeOnDates(c, plus(2), plus(5)), true);
  assert.equal(freeOnDates(c, plus(5), plus(10)), false, 'захватывает первый день брони');
});

test('аренда до даты: статус «в аренде», день возврата тоже занят', () => {
  const e = addStatusEvent(vehicle, { kind: 'rent', to: plus(3), clientName: 'Анна' }, staff, at());
  const c = car();
  assert.equal(c.status, 'rent');
  assert.equal(c.until, plus(3));
  assert.equal(c.holder.client.name, 'Анна');
  assert.equal(freeOnDates(c, plus(3), plus(3)), false);
  assert.equal(freeOnDates(c, plus(5), plus(6)), true);
  // Отмена выдачи — снова свободна
  undoEvent(e.id, staff);
  assert.equal(car().status, 'free');
});

test('аренда и возврат: после «free» свободна, бронь осталась', () => {
  addStatusEvent(vehicle, { kind: 'rent', to: plus(2) }, staff, at());
  assert.equal(car().status, 'rent');
  addStatusEvent(vehicle, { kind: 'free' }, staff, at());
  const c = car();
  assert.equal(c.status, 'free');
  assert.equal(c.nextBooking.from, plus(10));
});

test('«В ремонте» в карточке — статус «ремонт», на даты не свободна', () => {
  const c = car('In Repair');
  assert.equal(c.status, 'service');
  assert.equal(freeOnDates(c, plus(1), plus(2)), false);
  assert.equal(car('Needs Repair').needsRepair, true);
  assert.equal(freeOnDates(car('Needs Repair'), plus(1), plus(2)), false);
  assert.equal(today, day(t0));
});

test('брони и аренды дальше окна календаря (30 дней) тоже занимают технику', () => {
  const v = { id: 2, plate: '2233' };
  const snap = () => portalSnapshot([{ id: 2, plate: '2233', model: 'Honda X-ADV 750', status: 'Free' }], at()).cars[0];
  // Бронь начинается внутри окна и идёт дальше: хвост за окном тоже занят
  addStatusEvent(v, { kind: 'reserve', from: plus(27), to: plus(55) }, staff, at());
  // Бронь целиком за окном
  addStatusEvent(v, { kind: 'reserve', from: plus(70), to: plus(80) }, staff, at());
  const c = snap();
  assert.equal(freeOnDates(c, plus(40), plus(50)), false, 'хвост брони за окном');
  assert.equal(freeOnDates(c, plus(75), plus(76)), false, 'бронь целиком за окном');
  assert.equal(freeOnDates(c, plus(60), plus(65)), true);
  assert.equal(freeOnDates(c, plus(10), plus(100)), false, 'долгая аренда через обе брони');
  // Аренда до даты за окном
  const w = { id: 3, plate: '3344' };
  addStatusEvent(w, { kind: 'rent', to: plus(45), clientName: 'Long' }, staff, at());
  const r = portalSnapshot([{ id: 3, plate: '3344', model: 'Toyota Veloz', status: 'Free' }], at()).cars[0];
  assert.equal(freeOnDates(r, plus(40), plus(41)), false);
  assert.equal(freeOnDates(r, plus(47), plus(50)), true);
});

test('календарь на свои даты: прошлая аренда и бронь дальше окна', () => {
  const v = { id: 4, plate: '4455' };
  const units = [{ id: 4, plate: '4455', model: 'Honda PCX', status: 'Free' }];
  // Аренда 40 дней назад: выдали и вернули через 3 дня
  const past = t0 - 40 * DAY;
  addStatusEvent(v, { kind: 'rent', to: day(past + 3 * DAY), clientName: 'Old' }, staff, past);
  addStatusEvent(v, { kind: 'free' }, staff, past + 3 * DAY);
  addStatusEvent(v, { kind: 'reserve', from: plus(200), to: plus(202), clientName: 'Far' }, staff, at());
  const plain = portalSnapshot(units, at()).cars[0].segments;
  assert.equal(plain.some((s) => s.client?.name === 'Old'), false, 'обычное окно — 20 дней назад');
  assert.equal(plain.some((s) => s.client?.name === 'Far'), false, 'и 180 вперёд (решение 18.12)');
  const back = portalSnapshot(units, at(), { from: t0 - 50 * DAY, to: t0 - 30 * DAY }).cars[0].segments;
  const old = back.find((s) => s.client?.name === 'Old');
  assert.ok(old, 'прошлая аренда видна');
  assert.equal(old.kind, 'rent');
  const ahead = portalSnapshot(units, at(), { from: t0 + 195 * DAY, to: t0 + 210 * DAY }).cars[0].segments;
  assert.ok(ahead.some((s) => s.kind === 'reserve' && s.client?.name === 'Far'), 'бронь через 200 дней видна');
  // Своё окно не портит общий кэш
  assert.equal(portalSnapshot(units, at()).cars[0].segments.some((s) => s.client?.name === 'Old'), false);
});

test('календарь: самая ранняя и самая поздняя запись по парку', () => {
  const v = { id: 5, plate: '5566' };
  const units = [{ id: 5, plate: '5566', model: 'Honda ADV 160', status: 'Free' }];
  const past = t0 - 400 * DAY;
  addStatusEvent(v, { kind: 'rent', to: day(past + 2 * DAY), clientName: 'Ancient' }, staff, past);
  addStatusEvent(v, { kind: 'free' }, staff, past + 2 * DAY);
  addStatusEvent(v, { kind: 'reserve', from: plus(300), to: plus(305), clientName: 'Later' }, staff, at());
  const snap = portalSnapshot(units, at());
  assert.ok(Date.parse(snap.calFirst) <= past, 'с аренды больше года назад');
  assert.ok(Date.parse(snap.calLast) >= t0 + 305 * DAY, 'до брони через 300 дней');
  // Своё окно — те же границы
  const win = portalSnapshot(units, at(), { from: t0, to: t0 + 10 * DAY });
  assert.equal(win.calFirst, snap.calFirst);
  assert.equal(win.calLast, snap.calLast);
});

test('клиент приехал раньше брони: его бронь внутри аренды выполнена; чужая бронь — пересечение', () => {
  const v = { id: 7, plate: '7007' };
  const snap = () => portalSnapshot([{ id: 7, plate: '7007', model: 'Royal Enfield Meteor 350', status: 'Free' }], at()).cars[0];
  addStatusEvent(v, { kind: 'reserve', from: plus(20), to: plus(40), clientName: 'Pavel', clientPhone: '+66 81 000 1111' }, staff, at());
  addStatusEvent(v, { kind: 'rent', to: plus(40), clientName: 'Pavel K', clientPhone: '081-000-1111' }, staff, at());
  let c = snap();
  assert.equal(c.status, 'rent');
  assert.equal(c.nextBooking, null, 'своя бронь закрыта выдачей');
  assert.deepEqual(c.conflicts, []);
  assert.equal(c.plan.filter((p) => p.kind === 'reserve').length, 0);
  // Чужая бронь на те же дни — осталась, это настоящее пересечение
  addStatusEvent(v, { kind: 'reserve', from: plus(25), to: plus(30), clientName: 'Other', clientPhone: '+66 82 000 2222' }, staff, at());
  c = snap();
  assert.equal(c.plan.filter((p) => p.kind === 'reserve').length, 1);
  assert.ok(c.conflicts.length > 0);
});

test('одинаковая бронь дважды (те же даты, тот же клиент или без клиента) — одна', () => {
  const v = { id: 8, plate: '8008' };
  const snap = () => portalSnapshot([{ id: 8, plate: '8008', model: 'Triumph Tracer 9', status: 'Free' }], at()).cars[0];
  addStatusEvent(v, { kind: 'reserve', from: plus(14), to: plus(19), clientName: 'Mira', clientPhone: '+7 900 000 33 44' }, staff, at());
  addStatusEvent(v, { kind: 'reserve', from: plus(14), to: plus(19), clientName: 'Mira', clientPhone: '89000003344' }, staff, at());
  addStatusEvent(v, { kind: 'reserve', from: plus(14), to: plus(19) }, staff, at());
  let c = snap();
  assert.equal(c.plan.filter((p) => p.kind === 'reserve').length, 1);
  assert.deepEqual(c.conflicts, []);
  // Те же даты, другой клиент — две брони и пересечение
  addStatusEvent(v, { kind: 'reserve', from: plus(14), to: plus(19), clientName: 'Leo', clientPhone: '+66 83 000 4444' }, staff, at());
  c = snap();
  assert.equal(c.plan.filter((p) => p.kind === 'reserve').length, 2);
  assert.ok(c.conflicts.length > 0);
});
