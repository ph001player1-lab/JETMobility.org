// Дополнения владельца по парку: техника на чужой стоянке – с напоминанием привезти, долгий ремонт – до даты
import test from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/moneyTwins.js');
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const { saveVehicle, listVehicles, setRepair } = await import('../src/fleetStore.js');
const { listParkings } = await import('../src/parkings.js');
const { stopSale, isStopped } = await import('../src/saleStop.js');
const { allowCb500f916, parkNotes916 } = await import('../src/oneOffFixes.js');

const now = Date.parse('2027-01-02T11:00:00Z');
const car = (plate, brand, model, type = 'motorcycle') => saveVehicle({ plate, brand, model, clientModel: `${brand} ${model}`, type }, 'admin@test');
const by = (plate) => listVehicles().find((v) => v.plate === plate);

test('стоянка с напоминанием, ремонт до конца месяца, второй запуск ничего не меняет', async () => {
  car('5403', 'Honda', 'CB500F'); car('5423', 'Deepal', 'S07', 'car'); car('6267', 'Cyclone', '400'); car('4165', 'Harley-Davidson', 'Sportster S 1250'); car('5185', 'Harley-Davidson', 'Sportster S 1250');
  for (const p of ['6267', '4165']) setRepair(by(p).id, 'in_repair', 'admin@test', '2026-12-31');
  stopSale({ model: 'Honda CB500F', until: '', why: 'тест' }, 'admin@test', now);
  await allowCb500f916(now);
  await parkNotes916(now);
  assert.equal(isStopped('Honda CB500F', '2027-01-05', '2027-01-06', now), false);
  const places = new Map(listParkings().map((p) => [p.id, p]));
  for (const p of ['5403', '5423']) assert.equal(places.get(by(p).parkingId)?.inUse, true, `#${p}: перед бронью портал напомнит привезти`);
  assert.equal(by('6267').repairUntil, '2027-01-31');
  assert.equal(by('4165').repairUntil, '2027-01-31');
  assert.equal(by('5185').repair, 'ok', 'уже из ремонта – в ремонт не возвращаем');
  const n = listParkings().length;
  db.setSetting('fix:park-notes-916', '');
  await parkNotes916(now);
  assert.equal(listParkings().length, n, 'второй стоянки с тем же именем нет');
});
