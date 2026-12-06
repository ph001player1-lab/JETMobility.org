// Расчётный час: конец аренды по плану (последний день в 16:00 или время из договора), «просрочено» через 30 минут,
// статус «свободна» — только по факту возврата
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const { addStatusEvent, portalSnapshot, freeOnDates } = await import('../src/vehicleStatus.js');
const { rentEndMs, setCheckoutTime, checkoutTime, contractReturn } = await import('../src/rentRules.js');
const db = await import('../src/db.js');

const staff = { email: 'boss@test', name: 'Boss' };
const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
const at = (hm, day = today) => Date.parse(`${day}T${hm}:00+07:00`);
const tomorrow = new Date(at('12:00') + 86400000 + 7 * 3600000).toISOString().slice(0, 10);
const units = () => [{ id: 7, plate: '7323', model: 'Ford Ranger', status: 'Free' }];
const car = (now) => portalSnapshot(units(), now).cars[0];

test('расчётный час: по умолчанию 16:00, меняется, неверное — ошибка', () => {
  assert.equal(checkoutTime(), '16:00');
  assert.equal(setCheckoutTime('7:30'), '07:30');
  assert.equal(checkoutTime(), '07:30');
  assert.throws(() => setCheckoutTime('25:00'), /bad_time/);
  assert.throws(() => setCheckoutTime(''), /bad_time/);
  setCheckoutTime('16:00');
  assert.equal(rentEndMs(today), at('16:00'));
  assert.equal(rentEndMs('не дата'), null);
});

test('время из договора (с продлением) — если в договоре тот же день', () => {
  const ins = db.raw.prepare("INSERT INTO documents (kind, number, contract_id, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)");
  const now = new Date().toISOString();
  const id = Number(ins.run('contract', 'C-1', null, JSON.stringify({ to: `${today}T11:00` }), now, now).lastInsertRowid);
  assert.equal(contractReturn(id), `${today}T11:00`);
  assert.equal(rentEndMs(today, id), at('11:00'));
  // продлили до завтра 11:00 — сегодня в договоре уже не конец: сегодня — расчётный час, завтра — 11:00
  ins.run('addendum', 'C-1/1', id, JSON.stringify({ extension: { newReturn: `${tomorrow}T11:00` } }), now, now);
  assert.equal(rentEndMs(today, id), at('16:00'));
  assert.equal(rentEndMs(tomorrow, id), at('11:00', tomorrow));
});

test('аренда до сегодня: до 16:00 — план, после — занята по факту, «просрочено» через 30 минут, свободна — по возврату', () => {
  addStatusEvent({ id: 7, plate: '7323' }, { kind: 'rent', to: today, clientName: 'Rico' }, staff, at('09:00'));
  let c = car(at('15:00'));
  assert.equal(c.status, 'rent');
  assert.equal(c.returnAt, new Date(at('16:00')).toISOString());
  assert.equal(c.overdue, false);
  assert.equal(c.segments.find((s) => s.kind === 'rent').to, new Date(at('16:00')).toISOString(), 'возврат по плану — сегодня в 16:00, а не завтра в 00:00');
  assert.equal(c.freeFrom, new Date(at('16:00')).toISOString());
  // день возврата для новой брони занят
  assert.equal(freeOnDates(c, today, today), false);
  assert.equal(freeOnDates(c, tomorrow, tomorrow), true);

  c = car(at('16:10'));
  assert.equal(c.status, 'rent', 'срок прошёл, возврата нет — занята');
  assert.equal(c.overdue, false, '30 минут запаса');
  assert.ok(c.segments.some((s) => s.late), 'после срока — отрезок «после срока»');
  assert.equal(c.segments.filter((s) => s.kind === 'rent' && !s.late)[0].to, new Date(at('16:00')).toISOString());

  c = car(at('16:31'));
  assert.equal(c.overdue, true);
  assert.equal(c.status, 'rent');
  assert.equal(freeOnDates(c, tomorrow, tomorrow), false, 'не вернули — завтра тоже занята');

  // Факт: возврат — свободна
  addStatusEvent({ id: 7, plate: '7323' }, { kind: 'free' }, staff, at('16:40'));
  c = car(at('16:41'));
  assert.equal(c.status, 'free');
  assert.equal(c.overdue, false);
});
