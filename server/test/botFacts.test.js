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

test('год, пробег и цвет бот знает из карточек и отвечает сам; о годе менеджера не спрашивает', async () => {
  const { setModelYear, listVehicles, updateVehicleStats, setVehicleField } = await import('../src/fleetStore.js');
  const { answeredHere } = await import('../src/botAi.js');
  const { getFleet, invalidateFleet } = await import('../src/fleet.js');
  saveVehicle({ plate: '9103', type: 'scooter', brand: 'Test', model: 'Scoot A', clientModel: 'Test Scoot A' }, 'boss@test');
  const id = (p) => listVehicles().find((v) => v.plate === p).id;
  invalidateFleet(); await getFleet();
  assert.match(await catalogFacts(), /- Test Scoot A \| scooter \| 2 pcs/, 'ничего не известно — ничего и не говорим');
  setModelYear(id('9101'), 2022, 'test'); setModelYear(id('9103'), 2023, 'test');
  updateVehicleStats(id('9101'), { mileage: 24310 }, 'test'); updateVehicleStats(id('9103'), { mileage: 57100 }, 'test');
  setVehicleField(id('9101'), 'color', 'Красный', 'test');
  const line = (await catalogFacts()).split('\n').find((l) => l.startsWith('- Test Scoot A'));
  assert.match(line, /\| year 2022–2023 \(model year; a unit may be a year newer or older\) \| mileage about 24–57,000 km \| colour red \(known for 1 of 2 units\)/);

  assert.equal(answeredHere('What year of manufacture is the Honda Forza 300?', 'It is about 2018 model year.'), true);
  assert.equal(answeredHere('Какого года Toyota Veloz?', 'Примерно 2023 года.'), true);
  assert.equal(answeredHere('What year is the Honda CR-V?', 'I will check with a manager.'), false, 'года в ответе нет — спросим менеджера');
  assert.equal(answeredHere('Tracer 9 GT: year, are boxes included?', 'About 2020.'), false, 'спросили не только о годе');
  assert.equal(answeredHere('Are there special terms for renting a car for a year or longer?', 'In 2027 yes'), false);
  assert.equal(answeredHere('', '2023'), false);
});

test('неверный модельный год заменяется, год из документа и чужая правка — нет', async () => {
  const { setModelYear, setVehicleField, listVehicles } = await import('../src/fleetStore.js');
  saveVehicle({ plate: '9104', type: 'car', brand: 'Test', model: 'Car', clientModel: 'Test Car' }, 'boss@test');
  const v = () => listVehicles().find((x) => x.plate === '9104');
  setVehicleField(v().id, 'year', '2016', 'test');
  setModelYear(v().id, 2018, 'test');
  assert.equal(String(v().year), '2016', 'заполненное поле без причины не трогаем');
  setModelYear(v().id, 2018, 'test', { instead: '2015' });
  assert.equal(String(v().year), '2016', 'в карточке уже другой год');
  setModelYear(v().id, 2018, 'test', { instead: '2016' });
  assert.equal(String(v().year), '2018');
});
