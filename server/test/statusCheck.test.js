// Проверка статуса: расхождение портала и WS ждёт WS 3 рабочих часа (10:00–19:00),
// выбирать «что верно» и править даты и клиента сделки могут владелец, админ и менеджеры
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const { checkWaiting } = await import('../src/dashboard.js');
const { canFixDeals } = await import('../src/roles.js');

const at = (day, hm) => Date.parse(`${day}T${hm}:00+07:00`);
const car = (since) => ({ needsCheck: true, checkSince: new Date(since).toISOString() });

test('днём: ждём WS 3 рабочих часа, потом — ошибка', () => {
  const c = car(at('2026-12-07', '11:00'));
  assert.equal(checkWaiting(c, at('2026-12-07', '13:59')), true);
  assert.equal(checkWaiting(c, at('2026-12-07', '14:00')), false);
});

test('вечером и ночью часы не идут: отчёт в 18:00 → ошибка только в 12:00 на следующий день', () => {
  const c = car(at('2026-12-07', '18:00'));
  assert.equal(checkWaiting(c, at('2026-12-07', '23:00')), true);
  assert.equal(checkWaiting(c, at('2026-12-08', '11:59')), true);
  assert.equal(checkWaiting(c, at('2026-12-08', '12:00')), false);
});

test('нет расхождения или неизвестно, с какого времени — не ждём', () => {
  assert.equal(checkWaiting({ needsCheck: false, checkSince: new Date().toISOString() }), false);
  assert.equal(checkWaiting({ needsCheck: true, checkSince: null }), false);
});

test('выбирать и править сделку: админ, владелец, менеджер — да; «Просмотр» — нет', () => {
  assert.equal(canFixDeals({ email: 'a@test', role: 'admin' }), true);
  assert.equal(canFixDeals({ email: 'o@test', role: 'owner' }), true);
  assert.equal(canFixDeals({ email: 'm@test', role: 'manager' }), true);
  assert.equal(canFixDeals({ email: 'v@test', role: 'viewer' }), false);
});

test('аренда только в WS: «нужна проверка», расхождение считается с момента, когда WS изменился', async () => {
  const { _setWsSnapshot } = await import('../src/ws/sync.js');
  const { recordWsSnapshot } = await import('../src/journal/wsHistory.js');
  const { portalSnapshot } = await import('../src/vehicleStatus.js');
  const now = Date.now();
  const ws = { updatedAt: new Date(now).toISOString(), cars: [{ id: 'w1', plate: '6109', model: 'Honda Click', status: 'rent',
    segments: [{ kind: 'rent', from: new Date(now - 86400000).toISOString(), to: new Date(now + 2 * 86400000).toISOString() }] }] };
  const changedAt = now - 2 * 3600000;
  recordWsSnapshot(ws, changedAt);
  _setWsSnapshot(ws);
  const car = portalSnapshot([{ id: 9, plate: '6109', model: 'Honda Click', status: 'Free' }], now).cars[0];
  _setWsSnapshot(null);
  assert.equal(car.needsCheck, true);
  assert.equal(car.source.kind, 'ws');
  assert.equal(car.wsStatus, 'rent');
  assert.equal(Date.parse(car.checkSince), changedAt);
  assert.ok(car.plan.some((p) => p.src === 'ws' && p.kind === 'rent'), 'в плане — аренда из WS (её можно внести в портал)');
});
