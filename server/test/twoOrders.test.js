// Две машины в одном отчёте группы, вторая — под чертой (#478):
//   1) та же аренда с пересадкой: оплата одна, делится по дням; вторая машина до пересадки — бронь, а не аренда;
//   2) второй заказ на потом («Booking … not received yet») — в выручку и полученное не идёт.
// Данные выдуманные
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/db.js');
await import('../src/opsRegistry.js');
const journal = await import('../src/journal/journal.js');
const { parseMessage, datesFor } = await import('../src/journal/parse.js');
const { moneyOf, shareOf, moneyPlates } = await import('../src/finance.js');
const { statusHistories, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { dealsOfVehicle, dealById, invalidateDeals, rentFacts } = await import('../src/deals.js');
const { saveVehicle, listVehicles } = await import('../src/fleetStore.js');

const RATES = { USD: 34, EUR: 37, THB: 1 };
const SWAP = (head, total) => `${head}
Ford EcoSport #9811

From: 26.11.26
To: 01.12.26
6 days

---------

MG3 #9812

From: 02.12.26
To: 11.12.26
10 days

650 thb per day
Rent: 10,400 thb
Deposit: 6,000 thb/ 200 usd
Delivery: 500 thb

${total}

Contact
+66 80 000 0002`;
const ISSUE = SWAP('Rented', 'Total: 10,900 thb + 200 usd (Received in cash by @Tester)\n\nAll payments received for 2 cars.');
const BOOKED = SWAP('Booking & delivery', 'Total: 10,900 thb + deposit (to collect)\n\nNo booking payments received.');
const NEXT = `Rented
Honda Rebel500 #9813

From: 26.11.26
To: 15.12 26
20 days

450 thb per day
Rent: 9,000 thb
Deposit: 6,000 thb/ 200 usd
Delivery: 500 thb

Booking received: 2,000 thb

Left amount: 7,500 thb + 200 usd (received in cash by @Tester)

×××××-××××-×××××-××××
Booking
R.E Meteor350 #9814

From: 15.12.26
To: 14.01.27
1 month

Rent: 12,000 thb (not received yet)

Contact
+66 80 000 0003`;
const at = (iso) => new Date(iso);
const row = (text, ts, kind) => { const p = parseMessage(text, at(ts)); return { kind: kind || p.kind, ts, text, data: JSON.stringify({ plates: p.plates, fields: p.fields }) }; };

test('разбор: под «-----» вторая машина — свой блок, а не заметка', () => {
  const p = parseMessage(ISSUE, at('2026-11-26T10:58:00Z'));
  assert.deepEqual(p.plates.map((x) => [x.plate, x.role]), [['9811', 'main'], ['9812', 'later']]);
  assert.equal(p.fields.to, '2026-12-01');
  assert.equal(p.fields.blocks.length, 1);
  assert.equal(p.fields.blocks[0].same, true, 'та же аренда: дни подряд, оплата одна');
  assert.deepEqual(datesFor(p.fields, '9812'), { from: '2026-12-02', to: '2026-12-11', days: 10, perDay: { amount: 650, currency: 'THB' } });
  assert.ok(!(p.fields.notes || []).some((n) => /10,400/.test(n)), 'оплаты больше не в заметках');
  assert.equal(p.fields.contact, '+66 80 000 0002');
  const b = parseMessage(BOOKED, at('2026-11-26T04:32:00Z'));
  assert.deepEqual(b.plates.map((x) => x.role), ['main', 'main'], 'в брони забронированы обе');
  assert.equal(b.fields.bookingPaid, false);
});

test('разбор: черта без второй машины и «Note!» — по-прежнему заметка', () => {
  const p = parseMessage('Rented\nHonda ADV 350 #9815\nFrom: 01.12.26\nTo: 10.12.26\nRent: 5,000 thb\n-----\nRent: 9,000 thb for next month\ncall him', at('2026-12-01T09:00:00Z'));
  assert.equal(p.fields.money.length, 1);
  assert.equal(p.fields.notes.length, 2);
  const n = parseMessage('Rented\nHonda ADV 350 #9815\nFrom: 01.12.26\nTo: 10.12.26\nRent: 5,000 thb\nNote!\nHonda PCX #9816\nFrom: 11.12.26\nTo: 12.12.26', at('2026-12-01T09:00:00Z'));
  assert.deepEqual(n.plates.map((x) => x.plate), ['9815']);
  assert.equal(n.fields.blocks, undefined);
});

test('деньги: аренда с пересадкой — по дням, доставка первой машине, залог последней', () => {
  const m = moneyOf(row(ISSUE, '2026-11-26T10:58:00Z'), RATES);
  assert.equal(m.rent, 10400);
  assert.equal(m.extras, 500);
  assert.equal(m.deposit, 6000);
  assert.equal(m.moneyIn, 10900 + 200 * 34);
  assert.equal(m.debt, 0);
  assert.deepEqual(m.plates.map((p) => p.plate), ['9811'], 'выдана одна машина');
  assert.deepEqual(moneyPlates(m), ['9811', '9812']);
  assert.equal(shareOf(m, '9811').revenue, 3900 + 500);
  assert.equal(shareOf(m, '9812').revenue, 6500);
  assert.equal(shareOf(m, '9811').deposit + shareOf(m, '9812').deposit, 6000);
  assert.equal(Math.round(shareOf(m, '9811').moneyIn + shareOf(m, '9812').moneyIn), m.moneyIn);
});

test('деньги: второй заказ на потом и не оплачен — ни выручки, ни долга', () => {
  const m = moneyOf(row(NEXT, '2026-11-26T11:01:00Z'), RATES);
  assert.equal(m.rent, 9000);
  assert.equal(m.revenue, 9500);
  assert.equal(m.prepaid, 2000);
  assert.equal(shareOf(m, '9813').revenue, 9500);
  assert.equal(shareOf(m, '9814').revenue, 0);
  // Уже оплачен целиком, а выдадут потом — предоплата за неё, выручкой станет в день выдачи (решение 27.12)
  const paid = moneyOf(row(NEXT.replace('(not received yet)', '\nReceived: 12,000 thb'), '2026-11-26T11:01:00Z'), RATES);
  assert.equal(paid.revenue, 9500);
  assert.equal(paid.ahead, 12000);
  assert.deepEqual(paid.next.map((x) => x.plate), ['9814']);
  // Две брони одним отчётом: предоплаты складываются
  const two = moneyOf(row('Booking\nFrom: 03.01.27\nTo: 31.01.27\n1. Honda Xadv750 #9813\nRent: 42,500 thb\nBooking received: 10,000 thb in cash\n××××-××××-××××\nYamaha Tracer900 #9814\nRent: 44,500 thb\nBooking received: 10,000 thb in cash\nContact\n+66 80 000 0004', '2026-12-08T10:58:00Z'), RATES);
  assert.equal(two.prepaid, 20000);
  assert.equal(two.bookingTotal, 87000);
});

test('карточки: одна бронь и одна аренда на две машины, деньги — по частям, без второй аренды', () => {
  const ids = {};
  for (const [plate, brand, model] of [['9811', 'Ford', 'EcoSport'], ['9812', 'MG', 'MG3'], ['9813', 'Honda', 'Rebel500'], ['9814', 'Royal Enfield', 'Meteor350']]) {
    ids[plate] = saveVehicle({ plate, brand, model, type: ['9811', '9812'].includes(plate) ? 'car' : 'scooter' }, 't@t.t').id;
  }
  const say = (id, ts, text) => journal.storeMessage({ id, source: 'live', ts, author: '66800000031', authorName: 'Tester', text, mediaCount: 0 });
  say('TO_B', '2026-11-26T04:32:00.000Z', BOOKED);
  say('TO_I', '2026-11-26T10:58:00.000Z', ISSUE);
  say('TO_N', '2026-11-26T11:01:00.000Z', NEXT);
  say('TO_C', '2026-12-02T05:30:00.000Z', 'Changed the bikes\nFrom: Ford EcoSport #9811\nTo: MG3 #9812\n\nFrom: 02.12.26\nTo: 11.12.26\n\nAll payments already received.\n\nContact\n+66 80 000 0002');
  say('TO_R', '2026-12-11T11:15:00.000Z', 'Accepted\nMG3 #9812\n\nReturned: 200 usd in cash\n\nContact\n+66 80 000 0002');
  const now = Date.parse('2026-12-12T05:00:00Z');
  invalidateStatuses(); invalidateDeals();
  assert.equal(statusHistories(now).get('9814')?.rents.length || 0, 0, 'будущая машина не в аренде');
  const a = dealsOfVehicle(ids['9811'], { money: true, now }).cards;
  const b = dealsOfVehicle(ids['9812'], { money: true, now }).cards;
  const rentA = a.filter((c) => c.kind === 'rent');
  const rentB = b.filter((c) => c.kind === 'rent');
  assert.equal(rentA.length, 1);
  assert.equal(rentB.length, 1);
  assert.equal(rentA[0].id, rentB[0].id, 'аренда одна, с пересадкой');
  assert.equal(rentA[0].money.in, 4400);
  assert.equal(rentB[0].money.in, 6500 + 200 * Math.round((rentB[0].money.in - 6500) / 200), 'остальное — залог 200 $');
  const bookA = a.filter((c) => c.kind === 'booking');
  const bookB = b.filter((c) => c.kind === 'booking');
  assert.equal(bookA.length, 1);
  assert.equal(bookB.length, 1);
  assert.equal(bookA[0].id, bookB[0].id, 'бронь одна');
  assert.deepEqual([bookA[0].from, bookA[0].to, bookB[0].from, bookB[0].to], ['2026-11-26', '2026-12-01', '2026-12-02', '2026-12-11']);
  const card = dealById(bookA[0].id, now);
  assert.deepEqual([card.from, card.to, card.state], ['2026-11-26', '2026-12-11', 'issued']);
  assert.equal(rentA[0].bookings.length, 1);
  const facts = rentFacts(dealById(rentA[0].id, now), now);
  assert.equal(facts.items.filter((x) => x.rentPaid).reduce((s, x) => s + x.rentPaid, 0), 10900);
  // Бронь на потом — своя карточка, ещё не выдана
  const next = dealsOfVehicle(ids['9814'], { money: true, now }).cards;
  assert.deepEqual(next.map((c) => [c.kind, c.state, c.from]), [['booking', 'planned', '2026-12-15']]);
});

test('пока не пересел: бронь ждёт вторую машину, отменить можно только её', async () => {
  const { cancelBooking } = await import('../src/bookingCancel.js');
  const ids = {};
  for (const [plate, brand, model] of [['9821', 'Ford', 'EcoSport'], ['9822', 'MG', 'MG3']]) ids[plate] = saveVehicle({ plate, brand, model, type: 'car' }, 't@t.t').id;
  const re = (t) => t.replaceAll('9811', '9821').replaceAll('9812', '9822').replaceAll('0002', '0005');
  journal.storeMessage({ id: 'TW_B', source: 'live', ts: '2026-11-26T04:32:00.000Z', author: 'x', authorName: 'T', text: re(BOOKED), mediaCount: 0 });
  journal.storeMessage({ id: 'TW_I', source: 'live', ts: '2026-11-26T10:58:00.000Z', author: 'x', authorName: 'T', text: re(ISSUE), mediaCount: 0 });
  const now = Date.parse('2026-11-29T05:00:00Z');
  invalidateStatuses(); invalidateDeals();
  const book = dealsOfVehicle(ids['9822'], { now }).cards.find((c) => c.kind === 'booking');
  assert.equal(book.state, 'planned');
  assert.deepEqual(dealsOfVehicle(ids['9822'], { now }).cards.map((c) => c.kind), ['booking'], 'вторая машина не в аренде');
  await cancelBooking(book.id, 'refused', 'передумал', { email: 't@t.t', name: 'T' }, now, { quiet: true });
  invalidateStatuses(); invalidateDeals();
  assert.equal(statusHistories(now).get('9822').bookings.length, 0, 'вторая машина свободна');
  assert.ok(statusHistories(now).get('9821').rent, 'первая — в аренде, как была');
});

test('три машины на один и тот же день, первой нет в парке: брони не ссылаются друг на друга по кругу', () => {
  for (const plate of ['8892', '8893']) saveVehicle({ plate, type: 'scooter', brand: 'Honda', model: 'PCX', clientModel: 'Honda PCX 160' }, 'test@test.dev');
  const card = (model, plate) => `${model}\n#${plate}\n\nFrom: 20.12.2026\nTo: 20.12.2026`;
  const text = `Booking & delivery\n${card('Honda PCX', '8891')}\n\n-------------\n\n${card('Honda PCX', '8892')}\n\n-------------\n\n${card('Honda PCX', '8893')}\n\nRent: 1,500 thb\nTotal: 1,500 thb\n\nNo booking payments received.\n\nContact: Tester\n+66 80 000 0088`;
  const p = parseMessage(text, at('2026-12-10T05:00:00Z'));
  assert.deepEqual(p.fields.blocks.map((b) => [b.plate, Boolean(b.same)]), [['8892', true], ['8893', true]]);
  journal.storeMessage({ id: 'TW_LOOP', source: 'live', ts: '2026-12-10T05:00:00.000Z', author: 'x', authorName: 'T', text, mediaCount: 0 });
  invalidateStatuses(); invalidateDeals();
  const v = listVehicles().find((x) => String(x.plate) === '8892');
  assert.equal(dealsOfVehicle(v.id).cards.filter((c) => c.kind === 'booking').length, 1);
});
