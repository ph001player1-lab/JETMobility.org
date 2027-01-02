// «Какого года машина?» — спрашиваем только модель, о которой спросил клиент, и пишем год в карточку сами
import test from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const { saveVehicle, listVehicles } = await import('../src/fleetStore.js');
const { yearDemand, yearAskItem, yearText, readYears, yearAnswer, yearLeft } = await import('../src/yearAsk.js');

const now = Date.parse('2026-12-30T05:00:00Z');
const car = (plate, brand, model, year) => saveVehicle({ plate, brand, model, clientModel: `${brand} ${model}`, type: 'scooter', year }, 'admin@test');
const ask = (chat, question, at = '2026-12-29T05:00:00Z') => db.raw.prepare('INSERT INTO bot_unknown (chat_key, question, lang, at) VALUES (?, ?, ?, ?)').run(chat, question, 'en', at);

test('спрашиваем модель, которой интересовались клиенты; остальные ждут', () => {
  car('7046', 'Honda', 'Forza 300'); car('7051', 'Honda', 'Forza 300'); car('5611', 'Yamaha', 'Tracer 9 GT'); car('4596', 'Yamaha', 'XMAX', '2022'); car('9564', 'Lambretta', 'V200');
  ask('wa:1', 'What year of manufacture is the Honda Forza 300?');
  ask('wa:1', 'What is the year of manufacture of the Honda Forza 300?');
  ask('tg:2', 'What year of manufacture are the scooters (Honda ADV 350, Forza 300)?');
  ask('wa:3', 'Tracer 9 GT: year, are boxes included, is a helmet included?');
  ask('wa:4', 'What year is the Yamaha XMAX?');
  ask('wa:5', 'Are there special terms or rates for renting a Lambretta V200 for a year or longer?');
  ask('wa:6', 'What year is the Lambretta V200?', '2026-08-01T05:00:00Z');
  const demand = yearDemand(now);
  assert.equal(demand.get('Honda Forza 300'), 2);
  assert.equal(demand.get('Yamaha Tracer 9 GT'), 1);
  assert.equal(demand.has('Lambretta V200'), false, 'аренда «на год» и старый вопрос — не спрос на год выпуска');
  const item = yearAskItem(now);
  assert.equal(item.model, 'Honda Forza 300');
  assert.deepEqual(item.items.map((x) => x.plate).sort(), ['7046', '7051']);
  assert.match(yearText(item), /Honda Forza 300/);
  assert.match(yearText(item), /#7046, #7051/);
  assert.doesNotMatch(yearText(item), /wa:|tg:/);
});

test('ответы: год на всех, каждой своё, год перед номером, тайский год, опечатки и «не знаю»', () => {
  const items = [{ vehicleId: 1, plate: '7046' }, { vehicleId: 2, plate: '7051' }];
  const years = (t, list = items) => Object.fromEntries(readYears(t, list, now).years);
  assert.deepEqual(years('both 2022'), { 1: 2022, 2: 2022 });
  assert.deepEqual(years('7046 2022, 7051 - 2023'), { 1: 2022, 2: 2023 });
  assert.deepEqual(years('#7046: 2022\n#7051: 2023 sir'), { 1: 2022, 2: 2023 });
  assert.deepEqual(years('2022 for 7046 and 2023 for 7051'), { 1: 2022, 2: 2023 });
  assert.deepEqual(years('7046 and 7051 are 2021'), { 1: 2021, 2: 2021 });
  assert.deepEqual(years('7051 is 2020'), { 2: 2020 });
  assert.deepEqual(years('ปี 2565'), { 1: 2022, 2: 2022 });
  assert.deepEqual(years('registered 15.03.2022'), { 1: 2022, 2: 2022 });
  assert.deepEqual(years('2022 or 2023'), {}, 'два года — не ответ');
  assert.deepEqual(years('1889'), {});
  assert.deepEqual(years('2023 2021', [{ vehicleId: 5, plate: '2023' }]), { 5: 2021 }, 'номер похож на год');
  for (const t of ["don't know", 'dont know sir', 'not sure', 'не знаю', 'ไม่ทราบ']) assert.equal(readYears(t, items, now).none, true, t);
  assert.equal(readYears('I will check tomorrow', items, now).none, false);
});

test('год пишется в карточку сам; у машины с годом не трогаем; непонятный ответ никого не держит', async () => {
  const { proposeNow } = await import('../src/analyst.js');
  db.setSetting('analyst.dry', '0');
  const item = yearAskItem(now);
  const d = { kind: 'year', ...item };
  const res = yearAnswer({ id: 7 }, d, [{ text: '7046 2022', ts: '2026-12-30T05:10:00Z' }], now);
  assert.equal(res.result, 'year');
  assert.equal(res.proposals.length, 1);
  assert.equal(res.proposals[0].data.value, '2022');
  assert.equal(await proposeNow(res.proposals[0]), 'applied');
  assert.equal(listVehicles().find((v) => v.plate === '7046').year, '2022');
  assert.equal(yearLeft(d), true);
  assert.equal(yearAnswer({ id: 7 }, d, [{ text: '7046 2019', ts: '2026-12-30T05:12:00Z' }], now).proposals.length, 0, 'год уже есть');
  assert.equal(yearAnswer({ id: 7 }, d, [{ text: 'ok sir', ts: '2026-12-30T05:12:00Z' }], now).result, 'unclear');
});

test('о той же машине две недели не спрашиваем, после «не знаю» — полгода', () => {
  const item = yearAskItem(now);
  assert.deepEqual(item.items.map((x) => x.plate), ['7051']);
  const put = (key, result, at) => db.raw.prepare("INSERT INTO analyst_questions (at, key, deal, plate, fresh, question, state, data, asked_at) VALUES (?, ?, 'year', NULL, 0, 'q', 'answered', ?, ?)")
    .run(at, key, JSON.stringify({ kind: 'year', ...item, result }), at);
  put('year:2026-12-20', 'unclear', '2026-12-20T05:00:00Z');
  assert.equal(yearAskItem(now).model, 'Yamaha Tracer 9 GT');
  assert.equal(yearAskItem(now + 10 * 86400000).model, 'Honda Forza 300');
  put('year:2026-12-29', 'none', '2026-12-29T05:00:00Z');
  assert.equal(yearAskItem(now + 20 * 86400000).model, 'Yamaha Tracer 9 GT');
});

test('модельный год: спрашивать не о чем, год из книжки пишется поверх, правка человека – уже не модельный', async () => {
  const { setModelYear, isModelYear, fillVehicleField, setVehicleField, getVehicle } = await import('../src/fleetStore.js');
  car('8801', 'Haval', 'Jolion');
  const id = listVehicles().find((v) => v.plate === '8801').id;
  const v = () => getVehicle(id);
  assert.equal(setModelYear(id, 'около 2022', 'admin@test'), false, 'не год');
  assert.equal(setModelYear(id, 2022, 'admin@test'), true);
  assert.equal(isModelYear(v()), true);
  assert.equal(setModelYear(id, 2023, 'admin@test'), true, 'модельный год можно уточнить');
  assert.equal(fillVehicleField(id, 'year', '2021', 'ai:analyst'), true, 'книжка точнее');
  assert.equal(v().year, '2021');
  assert.equal(isModelYear(v()), false);
  assert.equal(fillVehicleField(id, 'year', '2020', 'ai:analyst'), false, 'год из документа не трогаем');
  setVehicleField(id, 'year', null, 'admin@test');
  setModelYear(id, 2022, 'admin@test');
  setVehicleField(id, 'year', '2024', 'admin@test');
  assert.equal(isModelYear(v()), false);
  assert.equal(setModelYear(id, 2022, 'admin@test'), false, 'год, который внёс человек, не трогаем');
});
