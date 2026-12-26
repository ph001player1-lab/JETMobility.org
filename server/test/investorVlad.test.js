// Разовая правка: инвестор «Влад» и шесть машин, расчёт с 1 января 2027; второй запуск и чужие данные — ничего не меняют
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const { investors, allStaff } = await import('../src/access.js');
const { saveVehicle, listVehicles } = await import('../src/fleetStore.js');
const { investorVlad590 } = await import('../src/oneOffFixes.js');

const FLAG = 'fix:investor-vlad-590';
const CARS = [['6594', 'Haval', 'Jolion', 'car'], ['5129', 'Haval', 'Jolion', 'car'], ['3961', 'Haval', 'Jolion', 'car'], ['4039', 'Ford', 'Ranger', 'car'], ['7323', 'Honda', 'CR-V', 'car']];
const add = ([plate, brand, model, type]) => saveVehicle({ plate, type, brand, model, year: '2023' }, 'admin@test');
const mine = (id) => listVehicles().filter((v) => v.investorId === id).map((v) => v.plate).sort();

test('Нет одной из машин — ничего не заводим', async () => {
  CARS.forEach(add);
  await investorVlad590();
  assert.match(db.getSetting(FLAG), /^skipped/);
  assert.ok(!allStaff().some((s) => s.name === 'Влад'));
});

test('Все на месте: 65 %, с января 2027, без почты; повторный запуск ничего не добавляет', async () => {
  add(['3954', 'Honda', 'X-ADV 750', 'motorcycle']);
  add(['1000', 'Test', 'Other', 'car']);
  db.setSetting(FLAG, '');
  await investorVlad590();
  assert.match(db.getSetting(FLAG), /^done/);
  const v = investors().find((p) => p.name === 'Влад');
  assert.deepEqual([v.investorPercent, v.investorSince, v.investorNegative, v.roleId, v.email || null], [65, '2027-01', 'carry', 'investor', null]);
  assert.deepEqual(mine(v.id), ['3954', '3961', '4039', '5129', '6594', '7323']);
  await investorVlad590();
  db.setSetting(FLAG, '');
  await investorVlad590();
  assert.equal(allStaff().filter((s) => s.name === 'Влад').length, 1);
  assert.match(db.getSetting(FLAG), /^skipped/);
});
