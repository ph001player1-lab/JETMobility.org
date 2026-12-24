// Разовая правка #483: три старых отчёта с двумя заказами. Номера сообщений и машин — настоящие, клиенты и суммы выдуманные
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const journal = await import('../src/journal/journal.js');
const { fixOldTwoOrders483 } = await import('../src/oneOffFixes.js');
const { invalidateStatuses } = await import('../src/vehicleStatus.js');
const { dealsOfVehicle, invalidateDeals } = await import('../src/deals.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { moneyOf, currentRates } = await import('../src/finance.js');

const id = {};
for (const [plate, brand, model] of [['7086', 'Ducati', 'Monster'], ['6907', 'Kawasaki', 'Vulcan'], ['5813', 'Honda', 'Rebel500'], ['9370', 'Kawasaki', 'Versys'], ['3954', 'Honda', 'X-ADV'], ['5611', 'Yamaha', 'Tracer']]) {
  id[plate] = saveVehicle({ plate, brand, model, type: 'motorcycle' }, 't@t.t').id;
}
const AUG = 'x:dde255a6eb2b7cba80fc704f';
const NOV = 'ACFDAA593E7260C557EA4CF0CC021B38';
const DEC = 'AC460D8F277B852D2C34108BC51312F2';
const MSG = {
  other: ['2026-08-31T04:06:50.000Z', 'Rented\nHonda Rebel500 #5813\n\nFrom: 31.08.26\nTo: 01.09.26\n1 day\n\nRent: 300 THB\n\nContact\n+66 80 000 0021'],
  [AUG]: ['2026-08-31T15:24:00.000Z', 'RENT\n\nDucati Monster #7086\n\nDate: 31.08.26\nReturn: 3.09.26\nDay: 4\n\nPrice: 200 * 4 = 800 thb\nDelivery: 100 thb\n\nNumber: +66 80 000 0022\nReceived: 900 thb\n________\n\n+RENT\n\nVulcan 650 #6907\nand change\nRebel 500 #5813\n\nDate: 31.08.26\nReturn: 3.09.26\nDay: 4\n\nPrice: 100 * 4 = 400 thb\nDelivery: 100 thb\n\nReceived: 500 thb (cash in office @~Tester)\n______\nAll: 1.400 thb'],
  back: ['2026-09-01T05:52:04.000Z', 'Accepted\nVulcan 650 #6907\n\nand change\nRebel 500 #5813\n\nDate: 1.09.26\nReturn: 3.09.26\nNumber: +66 80 000 0022'],
  [NOV]: ['2026-11-29T09:36:42.000Z', 'Changed the bikes\nFrom: Kawasaki Versys #9370\nTo: Honda Xadv750 #3954\n\nFrom: 28.11.26\nTo: 04.12.26\n7 days\n\nRent: 700 thb\n\nReceived: 700 thb (in cash by @Tester)\n\n×××××-×××××-×××××\n\nKawasaki Versys #9370\n\nFrom: 23.11.26\nTo: 28.11.26\n5 days\n\nExtension: 600 thb\n\nReceived: 500 thb (in cash by @Tester)\n\nLeft amount: 100 thb\n\nContact\n+66 80 000 0023'],
  [DEC]: ['2026-12-08T10:58:12.000Z', 'Booking\nFrom: 03.01.27\nTo: 31.01.27\n29 days\n\n1. Honda Xadv750 #3954\nRent: 4,200 thb\n\nBooking received: 1,000 thb in cash\n\nLeft amount: 3,200 thb + deposit\n\n××××-××××-××××-××××-××××\n\nYamaha Tracer900 #5611\nRent: 4,400 thb\n\nBooking received: 1,000 thb in cash\n\nLeft amount: 3,400 thb + deposit\n\n×××-×××-×××-×××-×××\n\nContact\n+66 80 000 0024']
};
for (const [key, [ts, text]] of Object.entries(MSG)) journal.storeMessage({ id: key, source: 'live', ts, author: '66800000031', authorName: 'Tester', text, mediaCount: 0 });
const rowOf = (key) => db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(key);
const money = (key) => moneyOf(rowOf(key), currentRates().rates);
const cards = (plate) => { invalidateStatuses(); invalidateDeals(); return dealsOfVehicle(id[plate], { money: true, now: Date.parse('2026-12-24T05:00:00Z') }).cards; };

/** Как на рабочем сервере: у строк денег нет своей машины, у 31.08 второй заказ целиком в заметках */
function asBefore() {
  for (const key of [AUG, NOV, DEC]) {
    const r = rowOf(key);
    const d = JSON.parse(r.data);
    const first = key === AUG ? d.fields.money.filter((m) => !m.plate) : d.fields.money;
    d.fields.money = first.map(({ plate, ...m }) => m);
    if (key === AUG) { delete d.fields.blocks; d.plates = d.plates.filter((p) => p.plate === '7086'); d.fields.notes = ['+RENT', 'Vulcan 650 #6907']; }
    journal.setRecord(key, { ...r, data: d });
  }
}

test('до правки — деньги второго заказа не видны', () => {
  asBefore();
  assert.equal(money(AUG).revenue, 900);
  assert.equal(money(NOV).moneyIn, 700);
  assert.deepEqual([money(DEC).prepaid, money(DEC).bookingTotal], [1000, 4400]);
});

test('правка: деньги обоих заказов, аренда 5813 у другого клиента не тронута; второй запуск — ничего', async () => {
  const before = cards('5813').map((c) => [c.id, c.kind, c.state, c.start, c.end, c.client?.phone]);
  const books = ['3954', '5611'].map((p) => cards(p).filter((c) => c.kind === 'booking').map((c) => [c.id, c.from, c.to, c.state]));
  await fixOldTwoOrders483();

  assert.equal(money(AUG).revenue, 1400);
  assert.deepEqual(money(AUG).shares.map((x) => [x.plate, x.revenue]), [['7086', 900], ['6907', 500]]);
  assert.deepEqual(cards('5813').map((c) => [c.id, c.kind, c.state, c.start, c.end, c.client?.phone]), before, '5813 — как была');
  assert.deepEqual(cards('6907').map((c) => [c.kind, c.state, c.start.slice(0, 10), c.end.slice(0, 10)]), [['rent', 'closed', '2026-08-31', '2026-09-01']]);

  assert.deepEqual([money(NOV).revenue, money(NOV).moneyIn, money(NOV).debt], [1300, 1200, 100]);
  assert.deepEqual(money(NOV).shares.map((x) => [x.plate, x.revenue]), [['3954', 700], ['9370', 600]]);

  assert.deepEqual([money(DEC).prepaid, money(DEC).bookingTotal, money(DEC).debt], [2000, 8600, 6600]);
  assert.deepEqual(['3954', '5611'].map((p) => cards(p).filter((c) => c.kind === 'booking').map((c) => [c.id, c.from, c.to, c.state])), books, 'брони те же');

  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM cash_moves').get().n, 0, 'касса не менялась');
  const flag = db.getSetting('fix:old-two-orders-483');
  assert.match(flag, /^done .*re-read.*re-read.*re-read/);
  await fixOldTwoOrders483();
  assert.equal(db.getSetting('fix:old-two-orders-483'), flag);
});

test('исправленное человеком не трогаем', async () => {
  db.setSetting('fix:old-two-orders-483', '');
  asBefore();
  const r = rowOf(DEC);
  journal.setRecord(DEC, { ...r, data: JSON.parse(r.data), editedBy: 'Tester', editedAt: '2026-12-20T00:00:00Z' });
  await fixOldTwoOrders483();
  assert.equal(money(DEC).prepaid, 1000);
  assert.match(db.getSetting('fix:old-two-orders-483'), /AC460D8F left/);
});
