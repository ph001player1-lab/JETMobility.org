// Бронь в портале — по дням (без часов), в Автопрокате — с часом (с 16:00). В первый день брони до её часа
// в Автопрокате и в последний день после него «бронь» против «свободна» — не расхождение, проверки нет.
// Ожидание 3 рабочих часа считается с момента, когда расхождение началось (бронь по дням — с 00:00), а не с отчёта
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/db.js');
await import('../src/opsRegistry.js');
const { addStatusEvent, portalSnapshot, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { checkWaiting } = await import('../src/dashboard.js');

const boss = { email: 'boss@test', name: 'Boss', role: 'admin' };
const at = (day, hm) => Date.parse(`${day}T${hm}:00+07:00`);
const iso = (ms) => new Date(ms).toISOString();

/** WS: у машины отрезки [{ kind, from, to }] (мс); статус — какой отрезок идёт сейчас */
function ws(plate, segs, now) {
  const cur = segs.find((x) => x.from <= now && now < x.to);
  _setWsSnapshot({ updatedAt: iso(now), windowFrom: iso(now - 20 * 86400000), windowTo: iso(now + 30 * 86400000),
    cars: [{ id: `w${plate}`, plate, model: 'Test', status: cur ? cur.kind : 'free', segments: segs.map((x) => ({ kind: x.kind, from: iso(x.from), to: iso(x.to) })) }] });
  invalidateStatuses();
}
const snap = (unit, now) => { invalidateStatuses(); return portalSnapshot([unit], now).cars[0]; };
const book = (unit, from, to) => addStatusEvent(unit, { kind: 'reserve', from, to }, boss, at('2026-12-09', '17:52'));

test('первый день брони: в Автопрокате бронь с 16:00 — утром это не расхождение', () => {
  const unit = { id: 1, plate: '8301', model: 'Test', status: 'Free' };
  book(unit, '2026-12-10', '2026-12-19');
  const segs = [{ kind: 'reserve', from: at('2026-12-10', '16:00'), to: at('2026-12-19', '16:00') }];
  for (const hm of ['00:30', '10:00', '12:24', '15:59']) {
    const now = at('2026-12-10', hm);
    ws('8301', segs, now);
    const car = snap(unit, now);
    assert.equal(car.status, 'reserve', `${hm}: в портале бронь`);
    assert.equal(car.wsStatus, 'free', `${hm}: в Автопрокате ещё свободна`);
    assert.equal(car.needsCheck, false, `${hm}: проверка не нужна`);
    assert.equal(car.wsMismatch, false, `${hm}: и не «в Автопрокате другое»`);
  }
  const now = at('2026-12-10', '16:30');
  ws('8301', segs, now);
  const car = snap(unit, now);
  assert.equal(car.wsStatus, 'reserve');
  assert.equal(car.needsCheck, false, 'после 16:00 — бронь в обоих');
  assert.equal(car.freeFrom, iso(at('2026-12-20', '00:00')), 'машина занята по брони портала (день целиком)');
});

test('в Автопрокате сразу аренда с 16:00 — утром тоже не расхождение', () => {
  const unit = { id: 2, plate: '8302', model: 'Test', status: 'Free' };
  book(unit, '2026-12-10', '2026-12-12');
  const now = at('2026-12-10', '11:00');
  ws('8302', [{ kind: 'rent', from: at('2026-12-10', '16:00'), to: at('2026-12-12', '16:00') }], now);
  assert.equal(snap(unit, now).needsCheck, false);
});

test('последний день брони: в Автопрокате бронь кончилась в 16:00 — вечером не расхождение', () => {
  const unit = { id: 3, plate: '8303', model: 'Test', status: 'Free' };
  book(unit, '2026-12-10', '2026-12-19');
  const now = at('2026-12-19', '17:30');
  ws('8303', [{ kind: 'reserve', from: at('2026-12-10', '16:00'), to: at('2026-12-19', '16:00') }], now);
  const car = snap(unit, now);
  assert.equal(car.status, 'reserve');
  assert.equal(car.needsCheck, false);
  assert.equal(car.wsMismatch, false);
});

test('бронь в Автопрокате в другой день или её нет — расхождение остаётся', () => {
  const unit = { id: 4, plate: '8304', model: 'Test', status: 'Free' };
  book(unit, '2026-12-10', '2026-12-19');
  let now = at('2026-12-10', '12:00');
  ws('8304', [{ kind: 'reserve', from: at('2026-12-11', '16:00'), to: at('2026-12-19', '16:00') }], now);
  assert.equal(snap(unit, now).needsCheck, true, 'в Автопрокате бронь с завтра');
  ws('8304', [], now);
  assert.equal(snap(unit, now).needsCheck, true, 'в Автопрокате брони нет');
  now = at('2026-12-12', '12:00');
  ws('8304', [{ kind: 'reserve', from: at('2026-12-10', '16:00'), to: at('2026-12-12', '10:00') }], now);
  assert.equal(snap(unit, now).needsCheck, true, 'в Автопрокате бронь кончилась, а в портале она ещё на неделю');
});

test('3 рабочих часа — с начала расхождения: бронь по дням с 00:00 → ошибка в 13:00, а не в 10:00', () => {
  const unit = { id: 5, plate: '8305', model: 'Test', status: 'Free' };
  book(unit, '2026-12-10', '2026-12-19');
  let now = at('2026-12-10', '12:59');
  ws('8305', [], now);
  let car = snap(unit, now);
  assert.equal(car.needsCheck, true);
  assert.equal(car.checkSince, iso(at('2026-12-10', '00:00')), 'расхождение — с начала брони, а не с отчёта 9.12 17:52');
  assert.equal(checkWaiting(car, now), true, 'до 13:00 ждём Автопрокат');
  now = at('2026-12-10', '13:00');
  ws('8305', [], now);
  car = snap(unit, now);
  assert.equal(checkWaiting(car, now), false, 'с 13:00 — ошибка');
});

test('статус стал нынешним раньше отчёта — считаем от отчёта (как раньше)', () => {
  const unit = { id: 6, plate: '8306', model: 'Test', status: 'Free' };
  // Бронь внесли, когда она уже шла: расхождение — с момента отчёта
  addStatusEvent(unit, { kind: 'reserve', from: '2026-12-09', to: '2026-12-19' }, boss, at('2026-12-09', '17:52'));
  const now = at('2026-12-10', '12:00');
  ws('8306', [], now);
  const car = snap(unit, now);
  assert.equal(car.checkSince, iso(at('2026-12-09', '17:52')));
});

test('время выдачи брони по дням: час из Автопроката, без брони там — расчётный час (16:00)', () => {
  const unit = { id: 7, plate: '8307', model: 'Test', status: 'Free' };
  book(unit, '2026-12-10', '2026-12-19');
  let now = at('2026-12-10', '09:00');
  ws('8307', [{ kind: 'reserve', from: at('2026-12-10', '14:00'), to: at('2026-12-19', '14:00') }], now);
  assert.equal(snap(unit, now).pickupAt, iso(at('2026-12-10', '14:00')), 'час из Автопроката');
  ws('8307', [], now);
  assert.equal(snap(unit, now).pickupAt, iso(at('2026-12-10', '16:00')), 'расчётный час');
  now = at('2026-12-12', '09:00');
  ws('8307', [], now);
  assert.equal(snap(unit, now).pickupAt, iso(at('2026-12-10', '16:00')), 'бронь идёт третий день — выдача была 10.12 в 16:00');
  const free = { id: 8, plate: '8308', model: 'Test', status: 'Free' };
  ws('8308', [], now);
  assert.equal(snap(free, now).pickupAt, null, 'брони нет — нет и времени выдачи');
});
