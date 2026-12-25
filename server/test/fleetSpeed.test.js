/**
 * Скорость «Парка» (25.12): пока данные не менялись, тяжёлые расчёты делаются один раз на весь список, а не на каждую машину.
 * Проверяем число пересчётов, а не секунды: секунды зависят от компьютера.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kokon-speed-'));
process.env.STAFF_EMAILS = 'boss541@test.dev';
const db = await import('../src/db.js');
await import('../src/opsRegistry.js').catch(() => null);
const crm = await import('../src/crm.js');
const wm = await import('../src/wsMissing.js');
const vs = await import('../src/vehicleStatus.js');
const sold = await import('../src/sold.js');
const { invalidateAliases } = await import('../src/plateAlias.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { getWsSnapshot, getWsSnapshotRaw, _setWsSnapshot } = await import('../src/ws/sync.js');

const iso = (ms) => new Date(ms).toISOString();
const DAY = 86400000;
const NOW = Date.now();
const snap = () => ({ updatedAt: iso(NOW), windowFrom: iso(NOW - 20 * DAY), windowTo: iso(NOW + 180 * DAY), cars: [
  { id: 'w1', plate: '5411', model: 'Test A', status: 'free', segments: [] },
  { id: 'w2', plate: '5412', model: 'Test B', status: 'free', segments: [] },
  { id: 'w3', plate: '5413', model: 'Test C', status: 'free', segments: [] }
] });
for (const plate of ['5411', '5412', '5413']) saveVehicle({ plate, type: 'car', brand: 'Test', model: plate, clientModel: `Test ${plate}`, vin: `VIN${plate}0000000`, year: '2024' }, 'test');

test('снимок Автопроката: проданная машина или сменённый номер — всё равно один и тот же объект, пока ничего не поменяли', () => {
  _setWsSnapshot(snap());
  assert.equal(getWsSnapshot(), getWsSnapshot());
  sold.markSold({ plate: '5412', reason: 'sold' }, 'test');
  const a = getWsSnapshot();
  assert.deepEqual(a.cars.map((c) => c.plate), ['5411', '5413']);
  assert.equal(getWsSnapshot(), a, 'повторный вызов — тот же объект');
  assert.equal(getWsSnapshotRaw(), a);
  db.raw.prepare('INSERT INTO plate_aliases (old_key, new_key, old_plate, new_plate, vehicle_id, at) VALUES (?, ?, ?, ?, ?, ?)').run('5413', '5419', '5413', '5419', 3, iso(NOW));
  invalidateAliases();
  const b = getWsSnapshot();
  assert.notEqual(b, a, 'номер сменили — снимок новый');
  assert.deepEqual(b.cars.map((c) => c.plate), ['5411', '5419']);
  assert.equal(getWsSnapshot(), b);
  sold.unmarkSold('5412', 'test');
  assert.equal(getWsSnapshot().cars.length, 3, 'вернули в парк — машина снова в снимке');
  _setWsSnapshot(snap());
  assert.notEqual(getWsSnapshot(), b, 'новая загрузка — новый снимок');
  assert.equal(getWsSnapshot(), getWsSnapshot());
});

test('законченные аренды Автопроката: список один на все машины; после нового события — заново', () => {
  sold.markSold({ plate: '5412', reason: 'sold' }, 'test');
  const a = wm.endedWsRents();
  for (let i = 0; i < 20; i += 1) assert.equal(wm.endedWsRents(), a);
  vs.invalidateStatuses();   // отчёт группы, выдача, возврат
  assert.notEqual(wm.endedWsRents(), a);
});

test('база клиентов: «Парк» спрашивает всех сразу — сборка одна; правка клиента — собирается заново', async () => {
  const n0 = crm._indexBuilds();
  const later = NOW + 10 * 60000;   // прежний кэш уже старый
  await Promise.all(Array.from({ length: 40 }, () => crm.clientByContact('+66 80 000 05 41', later)));
  assert.equal(crm._indexBuilds() - n0, 1, 'сорок вопросов — одна сборка');
  await crm.clientByContact('+66 80 000 05 41', later);
  assert.equal(crm._indexBuilds() - n0, 1, 'и дальше — из кэша');
  // Клиента завели, пока идёт сборка: её итог в кэш не ложится, следующий вопрос соберёт базу заново и увидит его
  const t2 = later + 10 * 60000;
  const early = crm.clientByContact('+66 80 000 05 41', t2);
  crm.saveClient({ name: 'Speed Test', phones: '+66 80 000 05 41' }, 'test');
  await early;
  const found = await crm.clientByContact('+66 80 000 05 41', t2);
  assert.equal(found?.name, 'Speed Test');
});
