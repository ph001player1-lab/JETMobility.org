// Годы всей технике (решение владельца 02.01.2027): правка ставит модельный год, где его нет, и заменяет только два заведомо
// неверных; год, который внёс человек или прочитали из книжки, не трогает; второй раз ничего не делает.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/staffPortal.js');
const { saveVehicle, setVehicleField, listVehicles } = await import('../src/fleetStore.js');
const { modelYears921 } = await import('../src/oneOffFixes.js');

const car = (plate, type = 'car') => saveVehicle({ plate, type, brand: 'Test', model: `M ${plate} ${type}`, clientModel: `Test ${plate} ${type}` }, 'boss@test');
const yearOf = (plate, type = 'car') => String(listVehicles().find((v) => v.plate === plate && v.type === type)?.year || '');

test('пустые годы заполнены, неверные заменены, чужие не тронуты', async () => {
  const mg = car('2474'), ranger = car('6109'), everest = car('1839'), veloz = car('276');
  car('5891'); car('1455', 'motorcycle'); car('2กง 1455', 'scooter'); car('8888');
  setVehicleField(mg.id, 'year', '2016', 'import');
  setVehicleField(ranger.id, 'year', '2024', 'owner');
  setVehicleField(everest.id, 'year', '2025', 'owner');
  await modelYears921();
  assert.equal(yearOf('2474'), '2018');
  assert.equal(yearOf('6109'), '2024', 'в карточке уже не тот неверный год — не трогаем');
  assert.equal(yearOf('1839'), '2025');
  assert.equal(yearOf('276'), '2023');
  assert.equal(yearOf('5891'), '2008');
  assert.equal(yearOf('1455', 'motorcycle'), '2022', 'номер 1455 у двух единиц: мотоцикл');
  assert.equal(yearOf('2กง 1455', 'scooter'), '2024', 'и скутер — у каждого свой год');
  assert.equal(yearOf('8888'), '');
  assert.match(db.getSetting('fix:model-years-921'), /without a year: 8888/);

  setVehicleField(veloz.id, 'year', '2021', 'owner');
  await modelYears921();
  assert.equal(yearOf('276'), '2021', 'второй раз правка не запускается');
});
