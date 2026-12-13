// Факты бота о парке: цена за сутки по сезонам, залог и перепробег (฿/км сверх лимита 100 км в сутки
// из «📚 Правил» → «Пробег»). Одна цена во всех сезонах — одним числом, разная — по сезонам. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { catalogFacts } = await import('../src/botAi.js');

const season = (name, sort, periods) => Number(db.raw.prepare('INSERT INTO price_seasons (name, sort, verified, periods) VALUES (?, ?, 1, ?)')
  .run(name, sort, JSON.stringify(periods)).lastInsertRowid);
const peak = season('Peak', 0, [{ from: '12-15', to: '01-15' }]);
const low = season('Low', 1, [{ from: '01-16', to: '12-14' }]);
const rate = (s, model, overKm) => db.raw.prepare(`INSERT INTO price_rates (season_id, scope, key, model, tiers, deposit, over_km)
  VALUES (?, 'model', ?, ?, ?, 6000, ?)`).run(s, model, model, JSON.stringify([900, 800, 700, 600, 500]), overKm);

saveVehicle({ plate: '9101', type: 'scooter', brand: 'Test', model: 'Scoot A', clientModel: 'Test Scoot A' }, 'boss@test');
saveVehicle({ plate: '9102', type: 'scooter', brand: 'Test', model: 'Scoot B', clientModel: 'Test Scoot B' }, 'boss@test');
rate(peak, 'Test Scoot A', 3); rate(low, 'Test Scoot A', 2);
rate(peak, 'Test Scoot B', 2); rate(low, 'Test Scoot B', 2);

test('перепробег в фактах бота: по сезонам, если цены разные, и одним числом, если одинаковые', async () => {
  const facts = await catalogFacts();
  assert.match(facts, /extra km — price per km above the mileage limit/);
  assert.match(facts, /- Test Scoot A \| scooter .*\| deposit 6000 THB \| extra km Peak 3, Low 2 THB\/km/);
  assert.match(facts, /- Test Scoot B \| scooter .*\| deposit 6000 THB \| extra km 2 THB\/km/);
});
