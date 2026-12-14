// Подбор по бюджету (калькулятор портала и сайт): все модели на даты — сумма по прайсу, в сутки, залог,
// сколько единиц свободно из скольких. Цена — самая дешёвая свободная единица; модель целиком занята —
// цена всё равно есть (для «Показать и занятые»). Без цены на даты модели нет. Данные выдуманные
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const { addStatusEvent, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { budgetModels, getFleet, invalidateFleet } = await import('../src/fleet.js');
const { bangkokDay } = await import('../src/util.js');

const boss = { email: 'boss@test', name: 'Boss', role: 'admin' };
const DAY = 86400000;
const dayIso = (offset) => bangkokDay(Date.now() + offset * DAY);

// Прайс: один сезон на весь год; ступени по длине аренды (1–2, 3–6, 7–13, 14–27, 28+ дней)
const season = Number(db.raw.prepare(`INSERT INTO price_seasons (name, sort, verified, periods) VALUES ('Year', 0, 1, ?)`)
  .run(JSON.stringify([{ from: '01-01', to: '12-31' }])).lastInsertRowid);
const rate = (plate, tiers, deposit) => db.raw.prepare(`INSERT INTO price_rates (season_id, scope, key, model, tiers, deposit) VALUES (?, 'plate', ?, NULL, ?, ?)`)
  .run(season, plate, JSON.stringify(tiers), deposit);
rate('8201', [400, 300, 250, 200, 150], 3000);
rate('8202', [420, 320, 260, 210, 160], 3000);
rate('8203', [700, 600, 500, 400, 300], 5000);
rate('8204', [1200, 1000, 900, 800, 700], 10000);
// 8205 — без цены: в подбор по бюджету не попадает

const unit = (plate, type, model) => ({ ...saveVehicle({ plate, type, brand: 'Test', model, clientModel: model }, 'boss@test'), status: 'Free' });
unit('8201', 'scooter', 'Test Scoot A');
const a2 = unit('8202', 'scooter', 'Test Scoot A');
const b = unit('8203', 'scooter', 'Test Scoot B');
unit('8204', 'car', 'Test Car C');
unit('8205', 'motorcycle', 'Test Moto D');

const from = dayIso(5);
const to = dayIso(8);
// 8202 и 8203 в аренде на эти даты
addStatusEvent(a2, { kind: 'rent', to: dayIso(10), clientName: 'Test Client' }, boss, Date.now() - 3600000);
addStatusEvent(b, { kind: 'rent', to: dayIso(12), clientName: 'Test Client' }, boss, Date.now() - 3600000);
invalidateStatuses();
invalidateFleet();
await getFleet();

test('все модели на даты: сумма, в сутки, залог, свободно из скольких; без цены — нет', async () => {
  const list = await budgetModels(from, to);
  const by = new Map(list.map((m) => [m.model, m]));
  assert.deepEqual([...by.keys()], ['Test Scoot A', 'Test Scoot B', 'Test Car C'], 'от дешёвых к дорогим');
  // 4 дня к оплате (с 5-го по 8-й день) — ступень «3–6 дней»
  const a = by.get('Test Scoot A');
  assert.equal(a.type, 'scooter');
  assert.equal(a.count, 2);
  assert.equal(a.free, 1);
  assert.equal(a.perDay, 300, 'цена свободной 8201, не занятой 8202');
  assert.equal(a.total, 1200);
  assert.equal(a.deposit, 3000);
  const sb = by.get('Test Scoot B');
  assert.equal(sb.free, 0, 'единственная единица в аренде');
  assert.equal(sb.total, 2400, 'занятая — цена всё равно есть');
  assert.equal(by.get('Test Car C').total, 4000);
  assert.equal(by.get('Test Car C').free, 1);
  assert.ok(!by.has('Test Moto D'), 'без цены на даты — не сравнить с бюджетом');
  assert.ok(list.every((m) => !('plate' in m) && !('plates' in m)), 'госномеров в ответе нет');
});

test('тип: только скутеры; после аренды — обе единицы свободны', async () => {
  const scooters = await budgetModels(from, to, { type: 'scooter' });
  assert.deepEqual(scooters.map((m) => m.model), ['Test Scoot A', 'Test Scoot B']);
  const later = await budgetModels(dayIso(20), dayIso(23));
  assert.equal(later.find((m) => m.model === 'Test Scoot A').free, 2);
  assert.equal(later.find((m) => m.model === 'Test Scoot B').free, 1);
});
