// Техника вернулась в офис без отчёта в группе (02.01.2027): возврат и перенос пересадки на завтра, своё фото единицы на табло.
// Клиенты и номера телефонов выдуманы.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-02T11:40:00Z') });
await import('../src/moneyTwins.js');
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const { saveVehicle, listVehicles, setVehiclePhoto } = await import('../src/fleetStore.js');
const { statusHistories, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { storeMessage } = await import('../src/journal/journal.js');
const { _forget } = await import('../src/gameDesk.js');
const m = await import('../src/monitor.js');
const { inOffice919 } = await import('../src/oneOffFixes.js');

const now = Date.now();
const car = (plate, model, color = '') => saveVehicle({ plate, brand: 'Honda', model, clientModel: `Honda ${model}`, type: 'motorcycle', color }, 'admin@test');
const by = (plate) => listVehicles().find((v) => v.plate === plate);
const say = (id, at, text) => storeMessage({ id, source: 'wabot', ts: at, author: '66800000919@c.us', authorName: 'Nick', text });
const fresh = () => { invalidateFleet(); invalidateStatuses(); _forget(); };
const on = (list, plate) => list.find((c) => c.plate === plate);
const state = (plate) => { fresh(); return statusHistories(now).get(plate); };

car('3954', 'X-ADV 750', 'Black'); car('5145', 'CBR500R'); car('7051', 'Forza 300', 'Black'); car('7046', 'Forza 300');
say('O1', '2026-12-30T03:00:00Z', 'Rented\nHonda X-ADV750 #3954\n\nFrom: 30.12.26\nTo: 02.01.27\n4 days\n\nRent: 6,000 thb\nDeposit: 15,000 thb\n\nContact\n+66 80 000 0954');
say('O2', '2026-12-31T03:00:00Z', 'Booking\nHonda X-ADV750 #3954\n\nFrom: 03.01.27\nTo: 31.01.27\n29 days\n\nRent: 42,000 thb\n\nContact\n+66 80 000 0955');
say('O3', '2027-01-01T12:15:00Z', 'Rented\nHonda CBR500R #5145\n\nFrom: 30.12.26\nTo: 08.01.27\n10 days\n\nRent: 9,800 thb\nDeposit: 9,000 thb\n\nContact\n+66 80 000 0956\n\nNote!\nWe will change with Forza300 #7051 tomorrow.');

test('до правки: возврат X-ADV и выдача Forza висят на табло', async () => {
  fresh();
  const b = await m.boardNow(now);
  assert.ok(on(b.returns, '3954'));
  assert.ok(on(b.pickups, '7051'));
});

test('обе ушли с табло, брони целы, аренда CBR500R не тронута', async () => {
  const cbr = state('5145').rent.until;
  await inOffice919(now);
  assert.equal(state('3954').rent, null, 'байк в офисе – аренды нет');
  assert.ok(state('3954').bookings.some((x) => x.from === '2027-01-03' && x.to === '2027-01-31'), 'бронь следующего клиента на месте');
  const swap = state('7051').bookings.find((x) => x.to === '2027-01-08');
  assert.equal(swap?.from, '2027-01-03', 'сегодня не выдали – пересадка с завтрашнего дня');
  assert.equal(state('5145').rent.until, cbr, 'по CBR500R решает владелец');
  fresh();
  const b = await m.boardNow(now);
  assert.equal(on(b.returns, '3954'), undefined);
  assert.equal(on(b.pickups, '7051'), undefined);
});

test('второй запуск ничего не меняет', async () => {
  const n = db.raw.prepare('SELECT COUNT(*) AS n FROM vehicle_events').get().n;
  db.setSetting('fix:in-office-919', '');
  await inOffice919(now);
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM vehicle_events').get().n, n);
});

test('своё фото единицы важнее фото модели; чужой адрес и пропавший файл на табло не выходят', async () => {
  const photo = await m.photosNow();
  assert.equal(photo('Honda Forza 300', '7051'), '/img/units/honda-forza-300-7051.webp');
  assert.notEqual(photo('Honda Forza 300', '7046'), '/img/units/honda-forza-300-7051.webp', 'у другой Forza – фото модели');
  assert.equal(by('7051').color, 'Black, grey');
  assert.equal(by('7046').color, 'Yellow, grey');
  assert.equal(m.ownPhoto({ photo: 'https://example.com/a.jpg' }), '');
  assert.equal(m.ownPhoto({ photo: 'img/units/no-such-file.webp' }), '');
  assert.equal(m.ownPhoto({ photo: 'https://example.com/a.jpg, img/units/honda-forza-300-7051.webp' }), '/img/units/honda-forza-300-7051.webp');
  assert.equal(setVehiclePhoto(by('7046').id, '', 'admin@test'), false, 'пустое на пустое – не правка');
});
