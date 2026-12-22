// Бот и модель, о которой спросил клиент (#105, 18.12): нужную модель ищем среди всех свободных, а не только
// среди 9 самых дешёвых. Раньше дорогая свободная машина выходила «занятой». Имя неточное («EV Big» вместо
// «Test EV Big») — находим модель парка; модели нет в парке — «занята» не пишем; все единицы держат чужие
// заявки — «под запросом», а не «занята». Данные выдуманные
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
// Порядок загрузки — как у сервера (index.js → staffPortal.js): у модулей есть взаимные импорты
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const { handleClientText, handleClientChoice } = await import('../src/client.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const price = await import('../src/price.js');
const fleet = await import('../src/fleet.js');
const { todayIso } = await import('../src/dates.js');

const BY = { email: 'admin409@test.dev', name: 'Test Admin' };
const DAY = 86400000;
const shift = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const FROM = shift(todayIso(), 20);
const TO = shift(FROM, 2);
const dm = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
const BIG = 'Test EV Big';

// 11 дешёвых моделей и одна дорогая: в первые 9 по цене она не попадает
const CHEAP = 'ABCDEFGHIJK'.split('').map((x, i) => ({ model: `Test Car ${x}`, plate: `${7100 + i}`, day: 800 + i * 100 }));
CHEAP.forEach((c) => saveVehicle({ plate: c.plate, type: 'car', brand: 'Test', model: c.model, clientModel: c.model }, BY.email));
saveVehicle({ plate: '7190', type: 'car', brand: 'Test', model: 'EV Big', clientModel: BIG }, BY.email);
price.applyChanges({ seasons: [{ name: 'Весь год', color: '#2e86c1', periods: [{ from: '01.01', to: '31.12' }] }] }, BY);
const [season] = price.listSeasons();
price.applyChanges({ rates: [...CHEAP, { model: BIG, day: 4800 }].map((c) => ({
  seasonId: season.id, scope: 'model', key: c.model, model: c.model, tiers: [c.day, c.day, c.day, c.day, c.day], deposit: 5000, overKm: 5
})) }, BY);
const fresh = () => { fleet.invalidateFleet(); };

/** Клиент в Telegram с записью всего, что ответил бот */
function fakeChat(id) {
  const out = [];
  const ui = {
    b: (s) => s, esc: (s) => s, restartHint: () => '',
    send: async (text) => { out.push({ text, options: [] }); },
    choices: async (text, options) => { out.push({ text, options: options.map((o) => o.id) }); },
    ack: async () => {}, closeChoices: async () => {}
  };
  return { chat: { channel: 'telegram', key: `tg:${id}`, id, name: 'Ann', ui }, out };
}

/** Сообщение с сайта про модель → тип → даты: что бот показал */
async function askFromSite(id) {
  const c = fakeChat(id);
  db.setChatLanguage(c.chat.key, 'ru');
  await handleClientText(c.chat, `Здравствуйте! Интересует ${BIG}`);
  await handleClientChoice(c.chat, 'type', 'car');
  await handleClientText(c.chat, `${dm(FROM)} - ${dm(TO)}`);
  const all = c.out.map((x) => x.text).join('\n---\n');
  return { c, all, options: db.getSession(c.chat.key).options || [] };
}

test('дорогая свободная модель вне первых 9 по цене — «свободна» и первой в списке, а не «занята»', async () => {
  fresh();
  const free = await fleet.findAvailableModels('car', FROM, TO);
  assert.equal(free.length, 12);
  assert.ok(free.findIndex((o) => o.model === BIG) >= 9, 'по цене она последняя — в первые 9 не попадает');

  const { all, options } = await askFromSite(4091);
  assert.match(all, /⭐ Test EV Big — ваш выбор с сайта — свободна на эти даты!/);
  assert.doesNotMatch(all, /занята/);
  assert.equal(options[0].model, BIG, 'нужная модель — первой');
  assert.ok(options[0].total > 0, 'с ценой');
  assert.ok(options.length <= 9);
});

test('неточное имя модели находит модель парка; модели нет в парке — не «занята»', async () => {
  fresh();
  const near = await fleet.wantedModelOffer('EV Big', FROM, TO, 'car');
  assert.equal(near.name, BIG);
  assert.equal(near.unknown, false);
  assert.equal(near.fully, true);

  const none = await fleet.wantedModelOffer('Toyota Fortuner', FROM, TO, 'car');
  assert.equal(none.unknown, true);
  assert.equal(none.fully, false);
});

test('чужая заявка на единственную единицу её не держит — модель свободна (держит только бронь)', async () => {
  const other = db.createRequest({ channel: 'whatsapp', clientName: 'Other Client', vehicleType: 'car', model: BIG, dateFrom: FROM, dateTo: TO });
  fresh();
  const offer = await fleet.wantedModelOffer(BIG, FROM, TO, 'car');
  assert.equal(offer.fully, true);
  assert.ok(!('held' in offer));

  const { all, options } = await askFromSite(4092);
  assert.doesNotMatch(all, /под запросом/);
  assert.doesNotMatch(all, /занята/);
  assert.ok(options.some((o) => o.model === BIG));
  db.raw.prepare("INSERT INTO request_stages (request_id, stage, stage_at, stage_by, lost_reason) VALUES (?, 'lost', ?, 'Test', 'no_show')").run(other.id, new Date().toISOString());
});
