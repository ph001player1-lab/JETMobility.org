// Строка «🅿 Стоянка» в карточке техники: «Изменить» — у офиса или одно из мест «Внешних парковок».
// Убранное в архив или чужое место — нельзя; смена записывается в журнал «Парка». Данные выдуманные
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/db.js');
const { saveVehicle, getVehicle, setVehicleParking, fleetLog, FleetError } = await import('../src/fleetStore.js');
const { saveParking, archiveParking } = await import('../src/parkings.js');

const codeOf = (fn) => { try { fn(); return null; } catch (err) { assert.ok(err instanceof FleetError); return err.code; } };

test('стоянка: у офиса → место → у офиса, журнал, неверные места', () => {
  const v = saveVehicle({ plate: 'ТСТ 101', type: 'scooter', brand: 'Test', model: 'Bike 101' }, 'admin@test');
  const a = saveParking({ name: 'Место А', person: 'Знакомый', inUse: true, leadHours: 24 }, 'admin@test');
  const b = saveParking({ name: 'Место Б', inUse: false, leadHours: 12 }, 'admin@test');
  assert.equal(getVehicle(v.id).parkingId, null);

  assert.equal(setVehicleParking(v.id, a.id, 'admin@test'), true);
  assert.equal(getVehicle(v.id).parkingId, a.id);
  const log = fleetLog(5).find((r) => r.action === 'parking' && r.plate === 'ТСТ 101');
  assert.equal(log.details.parking, 'office → Место А');
  assert.equal(log.by, 'admin@test');

  // то же место ещё раз — без изменений и без записи в журнал
  const before = fleetLog(50).length;
  assert.equal(setVehicleParking(v.id, String(a.id), 'admin@test'), false);
  assert.equal(fleetLog(50).length, before);

  // убранное в архив место выбрать нельзя
  archiveParking(b.id, true, 'admin@test');
  assert.equal(codeOf(() => setVehicleParking(v.id, b.id, 'admin@test')), 'bad_parking');
  assert.equal(codeOf(() => setVehicleParking(v.id, 99999, 'admin@test')), 'bad_parking');
  assert.equal(getVehicle(v.id).parkingId, a.id);

  // нет такой техники
  assert.equal(codeOf(() => setVehicleParking(99999, null, 'admin@test')), 'not_found');

  // пусто / 0 / null — у офиса
  assert.equal(setVehicleParking(v.id, '', 'man@test'), true);
  assert.equal(getVehicle(v.id).parkingId, null);
  assert.equal(fleetLog(5).find((r) => r.action === 'parking').details.parking, 'Место А → office');

  // место с техникой убрать нельзя, без техники — можно
  setVehicleParking(v.id, a.id, 'admin@test');
  assert.throws(() => archiveParking(a.id, true, 'admin@test'), (err) => err.code === 'has_vehicles');
  setVehicleParking(v.id, 0, 'admin@test');
  archiveParking(a.id, true, 'admin@test');
});
