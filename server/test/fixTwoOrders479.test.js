// Разовая правка #479: четыре отчёта с двумя машинами под чертой, опечатка в дате замены, отмена брони 3652,
// вопросы бухгалтеру. Номера сообщений и машин — настоящие, клиенты и суммы выдуманные
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const journal = await import('../src/journal/journal.js');
const { fixTwoOrders479 } = await import('../src/oneOffFixes.js');
const { statusHistories, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { dealsOfVehicle, invalidateDeals } = await import('../src/deals.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { moneyOf, currentRates } = await import('../src/finance.js');

const NOW = Date.now();
const id = {};
for (const [plate, brand, model, type] of [['3114', 'Ford', 'EcoSport', 'car'], ['2474', 'MG', 'MG3', 'car'], ['5813', 'Honda', 'Rebel500', 'scooter'], ['3652', 'Royal Enfield', 'Meteor350', 'scooter']]) {
  id[plate] = saveVehicle({ plate, brand, model, type }, 't@t.t').id;
}
const swap = (head, total) => `${head}\nFord EcoSport #3114\n\nFrom: 26.11.26\nTo: 01.12.26\n6 days\n\n---------\n\nMG3 #2474\n\nFrom: 02.12.26\nTo: 11.12.26\n10 days\n\nRent: 1,600 thb\nDeposit: 6,000 thb/ 200 usd\nDelivery: 100 thb\n\n${total}\n\nContact\n+66 80 000 0011`;
const next = (head, paid) => `${head}\nHonda Rebel500 #5813\n\nFrom: 26.11.26\nTo: 15.12 26\n20 days\n\nRent: 900 thb\nDelivery: 100 thb\n\n×××××-××××-×××××-××××\nBooking\nR.E Meteor350 #3652\n\nFrom: 15.12.26\nTo: 14.01.27\n1 month\n\nRent: 1,200 thb${paid}\n\nContact\n+66 80 000 0012`;
const MSG = {
  AC0EBC254EEE489F1D11B601DDC195BC: ['2026-11-26T04:32:18.000Z', swap('Booking & delivery', 'Total: 1,700 thb + deposit (to collect)')],
  AC7AF0AEAB36E6097193386A28CE952F: ['2026-11-26T10:58:29.000Z', swap('Rented', 'Total: 1,700 thb + 200 usd (Received in cash by @Tester)')],
  AC6D101B098C34FE11FC5B5B07A0DCBE: ['2026-11-25T10:10:02.000Z', next('Booking & delivery', '')],
  AC23B0FEA3A6A389B036350E5DEC8055: ['2026-11-26T11:01:53.000Z', next('Rented', ' (not received yet)')],
  AC492A50054D2A1310662A853E6A5E6F: ['2026-12-02T05:30:00.000Z', 'Changed the bikes\nFrom: Ford EcoSport #3114\nTo: MG3 #2474\n\nFrom: 02.11.26\nTo: 11.12.26\n\nContact\n+66 80 000 0011'],
  AC4D4000C352E24D9097F4CD816B2B51: ['2026-12-11T11:15:06.000Z', 'Accepted\nMG3 #2474\n\nReturned: 200 usd in cash\n\nContact\n+66 80 000 0011'],
  AC64B3C97D060E2AF5EF7DBF585A03E1: ['2026-12-15T07:53:46.000Z', 'Accepted\nHonda Rebel500 #5813\n\nCustomer cancelled the booking for R.E Meteor350\n\nContact\n+66 80 000 0012']
};
for (const [key, [ts, text]] of Object.entries(MSG)) journal.storeMessage({ id: key, source: 'live', ts, author: '66800000031', authorName: 'Tester', text, mediaCount: 0 });

/** Как на рабочем сервере до обновления: вторая машина под «-----» не прочитана, у 3652 выдача и чужая сумма */
function asBefore() {
  for (const key of ['AC0EBC254EEE489F1D11B601DDC195BC', 'AC7AF0AEAB36E6097193386A28CE952F']) {
    const r = db.raw.prepare('SELECT kind, status, data FROM wa_messages WHERE id = ?').get(key);
    const d = JSON.parse(r.data);
    delete d.fields.blocks; delete d.fields.money;
    journal.setRecord(key, { ...r, data: { ...d, plates: d.plates.filter((p) => p.plate === '3114'), fields: { ...d.fields, mileage: [{ km: 777, plate: '3114' }], notes: ['MG3 #2474', 'Rent: 1,600 thb'] } } });
  }
  for (const key of ['AC6D101B098C34FE11FC5B5B07A0DCBE', 'AC23B0FEA3A6A389B036350E5DEC8055']) {
    const r = db.raw.prepare('SELECT kind, status, data FROM wa_messages WHERE id = ?').get(key);
    const d = JSON.parse(r.data);
    d.fields.money = d.fields.money.map(({ plate, ...m }) => m);
    journal.setRecord(key, { ...r, data: { ...d, plates: d.plates.map((p) => ({ ...p, role: 'main' })) } });
  }
  invalidateStatuses(); invalidateDeals();
}
const money = (key) => moneyOf(db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(key), currentRates().rates);
const cards = (plate) => dealsOfVehicle(id[plate], { money: true, now: NOW }).cards;

test('до правки — как на рабочем сервере', () => {
  asBefore();
  assert.equal(money('AC7AF0AEAB36E6097193386A28CE952F').revenue, 0);
  assert.equal(money('AC23B0FEA3A6A389B036350E5DEC8055').rent, 1200, 'чужая сумма вместо 900');
  assert.equal(cards('3652').filter((c) => c.kind === 'rent').length, 1, 'ошибочная аренда 3652');
});

test('правка: деньги, даты, бронь 3652, вопрос бухгалтеру; второй запуск — ничего', async () => {
  const rent = cards('2474').find((c) => c.kind === 'rent');
  const wrong = cards('3652').find((c) => c.kind === 'rent');
  const hyp = db.raw.prepare("INSERT INTO analyst_hypotheses (at, key, rule, kind, target, confidence) VALUES ('2026-12-20', ?, 'money_check', 'money', ?, 60)");
  const ask = db.raw.prepare("INSERT INTO analyst_questions (at, key, deal, question, state, data) VALUES ('2026-12-22', ?, ?, '?', ?, '{}')");
  const hyps = [rent.id, wrong.id, 999999].map((x) => Number(hyp.run(`money:d${x}:1`, `rent:d${x}`).lastInsertRowid));
  hyps.forEach((h) => ask.run(`q${h}`, `hyp:${h}`, 'queued'));
  await fixTwoOrders479();

  const issue = money('AC7AF0AEAB36E6097193386A28CE952F');
  assert.equal(issue.revenue, 1700);
  assert.equal(issue.deposit, 6000);
  assert.equal(money('AC23B0FEA3A6A389B036350E5DEC8055').revenue, 1000);
  assert.equal(journal.getMessage?.('AC492A50054D2A1310662A853E6A5E6F')?.fields?.from
    ?? JSON.parse(db.raw.prepare('SELECT data FROM wa_messages WHERE id = ?').get('AC492A50054D2A1310662A853E6A5E6F').data).fields.from, '2026-12-02');
  const kept = JSON.parse(db.raw.prepare('SELECT data FROM wa_messages WHERE id = ?').get('AC7AF0AEAB36E6097193386A28CE952F').data).fields;
  assert.equal(kept.mileage[0].km, 777, 'дописанное раньше остаётся');
  assert.ok(!kept.notes);

  const after = cards('2474').filter((c) => c.kind === 'rent');
  assert.equal(after.length, 1);
  assert.equal(after[0].id, rent.id, 'та же карточка аренды');
  assert.deepEqual(cards('2474').filter((c) => c.kind === 'booking').map((c) => [c.from, c.to, c.state]), [['2026-12-02', '2026-12-11', 'issued']]);
  assert.equal(cards('3652').filter((c) => c.kind === 'rent').length, 0);
  assert.deepEqual(cards('3652').map((c) => [c.kind, c.state]), [['booking', 'cancelled']]);
  assert.equal(statusHistories(NOW).get('3652').bookings.filter((b) => !b.cancelled).length, 0, '3652 свободна');

  const st = (t, f, v) => db.raw.prepare(`SELECT state FROM ${t} WHERE ${f} = ?`).get(v).state;
  assert.deepEqual(hyps.map((h) => st('analyst_hypotheses', 'id', h)), ['gone', 'gone', 'open']);
  assert.deepEqual(hyps.map((h) => st('analyst_questions', 'deal', `hyp:${h}`)), ['gone', 'gone', 'queued']);
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM cash_moves').get().n, 0, 'касса не менялась');

  const flag = db.getSetting('fix:two-orders-479');
  assert.match(flag, /^done /);
  await fixTwoOrders479();
  assert.equal(db.getSetting('fix:two-orders-479'), flag);
});
