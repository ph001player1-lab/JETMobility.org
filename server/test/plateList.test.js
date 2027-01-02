// Список номеров в отчёте читается целиком (решение владельца 02.01): «#1124 + #284 #7032 + 7376» — четыре байка.
// Раньше номер без решётки пропадал: технику отдали, а портал не узнал. Табло берёт карточку живой брони. Данные выдуманные
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const { parsePlain, platesListed } = await import('../src/journal/parse.js');
const journal = await import('../src/journal/journal.js');
const { moneyOf, shareOf, moneyPlates } = await import('../src/finance.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { addStatusEvent, invalidateStatuses, statusHistories } = await import('../src/vehicleStatus.js');
const { dealAt, invalidateDeals, dealsOfVehicle } = await import('../src/deals.js');
const { cancelBooking } = await import('../src/bookingCancel.js');
const { todayIso } = await import('../src/dates.js');
const { aiFix, recordOf } = await import('../src/analystObserver.js');

const REF = new Date('2026-12-30T05:00:00Z');
const HEAD = 'Booking & delivery\nHonda ADV350 (*4 bikes)\n#7124 + #7284 #7032 + 7376\n\nFrom: 30.12.26\nTo: 09.01.27\n11 days\n\nRent: 24,000 thb\nDeposit: 800 CHF\n\nContact\n+66 80 000 0001';
const plates = (t) => parsePlain(t, REF).plates.filter((p) => p.role === 'main').map((p) => p.plate);

test('все номера списка — техника отчёта: «+», пробел, запятая, «and», без решётки', () => {
  const all = ['7124', '7284', '7032', '7376'];
  for (const line of ['#7124 + #7284 #7032 + 7376', '7124 + 7284 + 7032 + 7376', '#7124, #7284, 7032 and 7376', '#7124/#7284/#7032/#7376']) {
    assert.deepEqual(plates(HEAD.replace('#7124 + #7284 #7032 + 7376', line)).sort(), [...all].sort(), line);
  }
  assert.deepEqual(plates('Rented\nH.D Sportster1250 #7546 + #7187\n\nFrom: 30.12.26\nTo: 09.01.27\nRent: 10,780 thb'), ['7546', '7187']);
});

test('не список: замена, сумма, дата, год, предложение', () => {
  for (const line of ['Haval Jolion #7329 → Haval Jolion #7129', 'Honda CBR500R #7145 (changed from Rebel300 #7407)', 'ADV350 #7124 2024', 'ADV350 #7124 12,500 thb', 'we will change #7124 + #7284', '30.12 #7124']) {
    assert.ok(platesListed(line).length < 2, line);
  }
  assert.deepEqual(plates('Rented\nHonda ADV350 #7124\nFrom: 30.12.26\nTo: 09.01.27\nRent: 12,500 thb'), ['7124']);
});

test('деньги списка делятся поровну, сумма не растёт', () => {
  journal.storeMessage({ id: 'PL1', source: 'live', ts: REF.toISOString(), author: '66800000044', authorName: 'Test Manager', text: HEAD.replace('Booking & delivery', 'Rented'), mediaCount: 0 });
  const m = moneyOf(db.raw.prepare("SELECT * FROM wa_messages WHERE id = 'PL1'").get());
  assert.equal(moneyPlates(m).length, 4);
  assert.equal(Math.round(m.rent), 24000);
  assert.equal(Math.round(shareOf(m, '7376').rent), 6000);
});

test('ИИ назвал один номер — список из отчёта остаётся', () => {
  const p = parsePlain(HEAD, REF);
  const rec = recordOf({ kind: p.kind, status: p.status, data: JSON.stringify({ plates: p.plates, fields: p.fields }) });
  const { fix, diff } = aiFix(rec, { kind: 'booking', plate: '9999' }, HEAD);
  assert.equal(fix.main.length, 4);
  assert.ok(!diff.includes('plate'));
});

test('табло: отменённая и живая бронь на одни дни — карточка живой', async () => {
  const day = (n) => todayIso(new Date(Date.now() + n * 86400e3));
  const boss = { email: 'boss@test.dev', name: 'Test Owner', role: 'owner' };
  const u = saveVehicle({ plate: '7765', type: 'scooter', brand: 'Test', model: 'Filano', status: 'Free' }, 'test');
  const dot = (n) => day(n).split('-').reverse().join('.');
  journal.storeMessage({ id: 'PL2', source: 'live', ts: new Date(Date.now() - 86400e3).toISOString(), author: '66800000044', authorName: 'Test Manager', mediaCount: 0,
    text: `Booking\nYamaha Filano #7765\nFrom: ${dot(1)}\nTo: ${dot(5)}\n\nContact: +66 80 000 7765` });
  invalidateStatuses(); invalidateDeals();
  const old = dealsOfVehicle(u.id).cards.find((c) => c.kind === 'booking');
  await cancelBooking(old.id, 'refused', 'test', boss, Date.now(), { quiet: true });
  addStatusEvent(u, { kind: 'reserve', from: day(1), to: day(6), clientName: 'Test Second', clientPhone: '+66 80 000 7766' }, boss);
  invalidateStatuses(); invalidateDeals();
  assert.equal(statusHistories().get('7765').bookings.length, 1);
  const at = new Date(Date.parse(`${day(1)}T10:00:00+07:00`)).toISOString();
  const hit = dealAt(u.id, 'reserve', at);
  assert.notEqual(hit?.id, old.id);
  assert.ok(hit);
});
