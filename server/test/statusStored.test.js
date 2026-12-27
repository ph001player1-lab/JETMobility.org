// «Верно: Автопрокат» записывается в самом портале (решение владельца 27.12): ремонт — в карточку, возврат — закрытая аренда.
// Автопроката не стало — статус остался. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const { addStatusEvent, addCheck, removeCheck, storeOldCheck, storeWsRepair, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { saveVehicle, getVehicle, setRepair } = await import('../src/fleetStore.js');
const { getPortalSnapshot, portalOnlySnapshot, invalidateFleet } = await import('../src/fleet.js');
const { wsStatusesToPortal643 } = await import('../src/oneOffFixes.js');

const boss = { email: 'boss@test', name: 'Boss', role: 'admin' };
const DAY = 86400000;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const day = (ms) => iso(ms + 7 * 3600000).slice(0, 10);
const vehicle = (plate) => saveVehicle({ plate, type: 'scooter', brand: 'Test', model: 'Scooter', clientModel: 'Test Scooter' }, boss.email);
const parts = new Map();
/** Снимок Автопроката: { номер: [статус, отрезки [вид, с, по] в днях] } */
function ws(cars) {
  for (const [plate, v] of Object.entries(cars)) parts.set(plate, v);
  _setWsSnapshot({ updatedAt: iso(now), windowFrom: iso(now - 20 * DAY), windowTo: iso(now + 30 * DAY), cars: [...parts].map(([plate, [status, segs = []]]) => ({
    id: `w${plate}`, plate, model: 'Test', status, segments: segs.map(([kind, a, b]) => ({ kind, from: iso(now + a * DAY), to: iso(now + b * DAY) })) })) });
  fresh();
}
function fresh() { invalidateStatuses(); invalidateFleet(); }
const car = async (v, only = false) => { fresh(); return (await (only ? portalOnlySnapshot() : getPortalSnapshot())).cars.find((c) => c.vehicleId === v.id); };
const lastCheckId = () => db.raw.prepare('SELECT MAX(id) id FROM vehicle_checks').get().id;
const log = (plate) => db.raw.prepare("SELECT at, by, details FROM fleet_log WHERE plate = ? AND details LIKE '%\"repair\"%' ORDER BY id").all(plate);

test('в Автопрокате ремонт: ответ ставит «в ремонте» в карточке со сроком; без Автопроката — то же', async () => {
  const v = vehicle('7601');
  ws({ 7601: ['service', [['service', -4, 3]]] });
  addCheck(await car(v), 'ws', boss);
  assert.deepEqual([getVehicle(v.id).repair, getVehicle(v.id).repairUntil], ['in_repair', day(now + 3 * DAY - 1)]);
  assert.equal(day(Date.parse(log('7601')[0].at)), day(now - 4 * DAY), 'ремонт начался тогда, когда в Автопрокате');
  let c = await car(v);
  assert.deepEqual([c.status, c.portalStatus, c.needsCheck, c.source.kind], ['service', 'service', false, 'check']);
  c = await car(v, true);
  assert.equal(c.status, 'service');
});

test('конца ремонта в Автопрокате не видно — «в ремонте» без даты; ремонт не раньше последнего события портала', async () => {
  const v = vehicle('7602');
  addStatusEvent(v, { kind: 'free' }, boss, now - 2 * DAY);
  ws({ 7602: ['service', [['service', -20, 30]]] });
  addCheck(await car(v), 'ws', boss);
  assert.deepEqual([getVehicle(v.id).repair, getVehicle(v.id).repairUntil], ['in_repair', '']);
  assert.ok(Date.parse(log('7602')[0].at) > now - 2 * DAY);
});

test('в карточке ремонт, а в Автопрокате свободна: ответ снимает ремонт', async () => {
  const v = vehicle('7603');
  setRepair(v.id, 'in_repair', boss.email, day(now + 5 * DAY), iso(now - 3 * DAY));
  ws({ 7603: ['free'] });
  addCheck(await car(v), 'ws', boss);
  assert.equal(getVehicle(v.id).repair, 'ok');
  assert.equal((await car(v, true)).status, 'free');
});

test('аренда без возврата, а машина свободна: закрыта в портале и без Автопроката не вернётся', async () => {
  const v = vehicle('7604');
  addStatusEvent(v, { kind: 'rent', to: day(now - 5 * DAY) }, boss, now - 15 * DAY);
  ws({ 7604: ['free'] });
  addCheck(await car(v), 'ws', boss);
  assert.equal((await car(v)).status, 'free');
  assert.equal((await car(v, true)).status, 'free');
});

test('«Отменить» возвращает и то, что ответ записал: ремонт и аренду', async () => {
  const v = vehicle('7605');
  addStatusEvent(v, { kind: 'rent', to: day(now - 1 * DAY) }, boss, now - 15 * DAY);
  ws({ 7605: ['service', [['service', -1, 4]]] });
  addCheck(await car(v), 'ws', boss);
  assert.deepEqual([(await car(v, true)).status, getVehicle(v.id).repair], ['service', 'in_repair']);
  removeCheck(lastCheckId(), boss);
  assert.equal(getVehicle(v.id).repair, 'ok');
  assert.equal((await car(v, true)).status, 'rent');
  // Ремонт с тех пор закончили — отмена его не воскрешает
  const w = vehicle('7606');
  ws({ 7606: ['service', [['service', -1, 4]]] });
  addCheck(await car(w), 'ws', boss);
  setRepair(w.id, 'ok', boss.email);
  removeCheck(lastCheckId(), boss);
  assert.equal(getVehicle(w.id).repair, 'ok');
});

/** Ответ, каким его записывала прежняя версия: только ссылка на Автопрокат */
const oldAnswer = (c, at) => db.raw.prepare(`INSERT INTO vehicle_checks (plate_key, status, choice, portal_sig, ws_sig, note, by_email, by_name, at)
  VALUES (?, ?, 'ws', ?, ?, NULL, 'mgr@test', 'Mgr', ?)`).run(c.plate, c.wsStatus, c.portalSig, c.wsSig, iso(at));

test('разовый перенос прежних ответов: статус в портале, автор ответа прежний, повтор ничего не меняет', async () => {
  const [a, b, x] = ['7607', '7608', '4165'].map(vehicle);
  addStatusEvent(b, { kind: 'rent', to: day(now - 12 * DAY) }, boss, now - 25 * DAY);
  ws({ 7607: ['service', [['service', -6, 2]]], 7608: ['free', [['rent', -18, -9]]], 4165: ['service', [['service', -3, 6]]] });
  oldAnswer(await car(a), now - 5 * DAY);
  oldAnswer(await car(b), now - 11 * DAY);
  assert.deepEqual([(await car(a)).status, (await car(b)).status, (await car(x)).status], ['service', 'free', 'service']);
  assert.deepEqual([(await car(a, true)).status, (await car(x, true)).status], ['free', 'free'], 'до правки статус держался на Автопрокате');
  const count = () => ['vehicle_checks', 'vehicle_events', 'fleet_log', 'wa_messages', 'analyst_questions'].map((t) => db.raw.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n);
  const checks = count()[0];
  await wsStatusesToPortal643();
  assert.deepEqual([(await car(a, true)).status, (await car(b, true)).status, (await car(x, true)).status], ['service', 'free', 'service']);
  assert.deepEqual([(await car(a)).status, (await car(b)).status, (await car(x)).status], ['service', 'free', 'service']);
  assert.equal(count()[0], checks, 'новых ответов от имени людей нет');
  assert.equal((await car(a)).source.by, 'Mgr');
  // Аренду закрыл не день ответа, а её настоящий конец в Автопрокате: после ответа её продлили
  const closed = db.raw.prepare("SELECT at FROM vehicle_events WHERE plate_key = '7608' AND kind = 'free'").get();
  assert.equal(closed.at, iso(now - 9 * DAY));
  const after = count();
  db.setSetting('fix:ws-statuses-643', '');
  await wsStatusesToPortal643();
  assert.deepEqual(count(), after);
  assert.equal(storeOldCheck(await car(a), boss), null);
  assert.equal(storeWsRepair(await car(x), boss), false);
});

test('Автопроката нет совсем — разовый перенос ждёт и отметку «сделано» не ставит', async () => {
  db.setSetting('fix:ws-statuses-643', '');
  _setWsSnapshot(null);
  await wsStatusesToPortal643(1);
  assert.equal(db.getSetting('fix:ws-statuses-643') || '', '');
});
