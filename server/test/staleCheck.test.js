// «Верно: портал» не подменяет статус, если в портале теперь другое: аренду закрыли задним числом
// (раньше брони, поставленной до проверки) — подпись портала та же, а статус уже «бронь». Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/db.js');
const { addStatusEvent, addCheck, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { getPortalSnapshot, invalidateFleet } = await import('../src/fleet.js');

const boss = { email: 'boss@test', name: 'Boss', role: 'admin' };
const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString();
const dayIso = (n) => new Date(Date.now() + n * DAY + 7 * 3600000).toISOString().slice(0, 10);
async function car(v) {
  invalidateStatuses();
  invalidateFleet();
  return (await getPortalSnapshot()).cars.find((c) => c.vehicleId === v.id);
}

test('старая проверка «Верно: портал» (аренда) не держит статус после возврата задним числом', async () => {
  const now = Date.now();
  _setWsSnapshot({ updatedAt: iso(now), windowFrom: iso(now - 20 * DAY), windowTo: iso(now + 30 * DAY),
    cars: [{ id: 'w7731', plate: '7731', model: 'Test', status: 'free', segments: [] }] });
  const v = saveVehicle({ plate: '7731', type: 'scooter', brand: 'Test', model: 'Scooter' }, 'boss@test');
  addStatusEvent(v, { kind: 'rent', to: dayIso(-1) }, boss, now - 10 * DAY);
  addStatusEvent(v, { kind: 'reserve', from: dayIso(0), to: dayIso(1) }, boss, now - 2 * 3600e3);
  const before = await car(v);
  assert.equal(before.portalStatus, 'rent', 'старая аренда ещё открыта');
  addCheck(before, 'portal', boss);
  assert.equal((await car(v)).status, 'rent');
  // Возврат внесли позже, но временем раньше брони (как разовое исправление)
  addStatusEvent(v, { kind: 'free', note: 'Return (fix)' }, boss, now - 3 * 3600e3);
  const after = await car(v);
  assert.equal(after.portalStatus, 'reserve');
  assert.equal(after.status, 'reserve', 'проверка с другим статусом больше не подменяет портал');
  assert.notEqual(after.source.kind, 'check');
});

test('проверка «Верно: портал» с тем же статусом — в силе', async () => {
  const now = Date.now();
  _setWsSnapshot({ updatedAt: iso(now), windowFrom: iso(now - 20 * DAY), windowTo: iso(now + 30 * DAY),
    cars: [{ id: 'w7732', plate: '7732', model: 'Test', status: 'rent', segments: [{ kind: 'rent', from: iso(now - 2 * DAY), to: iso(now + 3 * DAY) }] }] });
  const v = saveVehicle({ plate: '7732', type: 'scooter', brand: 'Test', model: 'Scooter' }, 'boss@test');
  const c = await car(v);
  assert.equal(c.portalStatus, 'free');
  addCheck(c, 'portal', boss);
  const after = await car(v);
  assert.equal(after.status, 'free');
  assert.equal(after.source.kind, 'check');
  assert.equal(after.needsCheck, false);
});
