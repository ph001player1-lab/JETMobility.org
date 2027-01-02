// Перестановка броней (решение владельца 02.01.2027): брони по кругу A → B → C → A по одной не перенести — каждая следующая машина
// ещё занята. Или переносятся все, или не меняется ничего. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/staffPortal.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { addStatusEvent, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { getPortalSnapshot, portalSnapshotNow, invalidateFleet } = await import('../src/fleet.js');
const { rearrangeBookings } = await import('../src/analystBookings.js');
const { bangkokDay } = await import('../src/util.js');

const BOSS = { id: 1, email: 'owner@example.com', name: 'Owner Test', roleId: 'owner', perms: [] };
const day = (n) => bangkokDay(Date.now() + n * 86400000);
const unit = (plate) => saveVehicle({ plate, type: 'scooter', brand: 'Honda', model: 'ADV 350', clientModel: 'Honda ADV 350' }, BOSS.email);
const book = (v, from, to, n) => addStatusEvent(v, { kind: 'reserve', from: day(from), to: day(to), clientName: `Client ${n}`, clientPhone: `6680000006${n}` }, BOSS);
const fresh = async () => { invalidateStatuses(); invalidateFleet(); await getPortalSnapshot(); };
const plan = (plate) => portalSnapshotNow().cars.find((c) => c.plate === plate).plan.filter((p) => p.kind === 'reserve').map((p) => [p.from, p.to, String(p.client?.phone).slice(-1)]);

const [a, b, c] = ['6101', '6102', '6103'].map(unit);
book(a, 5, 20, 1); book(b, 5, 15, 2); book(c, 6, 18, 3);
const ring = [{ plate: '6101', from: day(5), phone: '+66 80 000 0061', to: '6102' }, { plate: '6102', from: day(5), phone: '66800000062', to: '6103' }, { plate: '6103', from: day(6), phone: '66800000063', to: '6101' }];

test('одна бронь не на месте или новая машина занята — не меняется ни одна', async () => {
  await fresh();
  const before = ['6101', '6102', '6103'].map(plan);
  assert.throws(() => rearrangeBookings([ring[0], ring[1], { ...ring[2], from: day(7) }], BOSS), (e) => e.status === 409 && e.message === 'gone' && e.plate === '6103');
  assert.throws(() => rearrangeBookings([ring[0]], BOSS), (e) => e.message === 'busy' && e.plate === '6102', 'на второй машине своя бронь, а её в списке нет');
  await fresh();
  assert.deepEqual(['6101', '6102', '6103'].map(plan), before);
});

test('по кругу: все три брони переехали с теми же днями и клиентами', async () => {
  const done = rearrangeBookings(ring, BOSS);
  assert.deepEqual(done.map((x) => [x.plate, x.to]), [['6101', '6102'], ['6102', '6103'], ['6103', '6101']]);
  await fresh();
  assert.deepEqual(plan('6102'), [[day(5), day(20), '1']]);
  assert.deepEqual(plan('6103'), [[day(5), day(15), '2']]);
  assert.deepEqual(plan('6101'), [[day(6), day(18), '3']]);
});
