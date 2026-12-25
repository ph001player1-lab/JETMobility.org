// «Прочее» бухгалтера: свои деньги со счёта и продажа техники — не выручка, ни в портале, ни в её отчёте
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/documents.js');
const db = await import('../src/db.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { markSold, unmarkSold } = await import('../src/sold.js');
const { incomeNature, reportItem, salePlate } = await import('../src/incomeNature.js');
const { addCashMove } = await import('../src/cashMoves.js');
const { financeReport, moneyByDay, profitByDay } = await import('../src/finance.js');
const { accountantFigures } = await import('../src/finbot.js');
const { itemOf } = await import('../src/finDaily.js');
const { cashFlow } = await import('../src/balance.js');
const { vehiclePayments } = await import('../src/vehiclePay.js');

const STAFF = { email: 'fin@example.test', name: 'Fin' };
const NOW = Date.parse('2026-12-20T05:00:00.000Z');
const DAY = '2026-12-18';
const add = (m) => addCashMove({ dir: 'in', kind: 'income', category: 'other', currency: 'THB', method: 'cash', at: `${DAY}T05:00:00.000Z`, ...m }, STAFF).id;
const RATES = { THB: 1, USD: 33 };

const bike = saveVehicle({ plate: '7836', type: 'motorcycle', brand: 'Honda', model: 'CB 650 R' }, 'test');
saveVehicle({ plate: '5148', type: 'motorcycle', brand: 'Honda', model: 'ADV 160' }, 'test');

test('Пометка бухгалтера: свои деньги, продажа техники, обычные доп. услуги', () => {
  for (const s of ['Cash from Jet mobility accounting', 'From Jet mobility account', 'Money Exchange 29,967 THB', 'Exchange from Deposit 500 USD',
    'Со счёта компании', 'Внесли в кассу', 'เงินจากบัญชีบริษัท']) assert.equal(incomeNature(s)?.nature, 'own', s);
  assert.deepEqual(incomeNature('Sale CB650(7836) (2/3)'), { nature: 'sale', plate: '7836' });
  assert.deepEqual(incomeNature('Продажа мотоцикла'), { nature: 'sale', plate: null });
  assert.deepEqual(incomeNature('ขายรถ #7836'), { nature: 'sale', plate: '7836' });
  assert.equal(incomeNature('Sale', '7836').nature, 'sale');
  // Предоплата брони — не выручка, пока машину не выдали
  for (const s of ['Booking', 'จองรถ ADV (4 คัน)', 'Предоплата брони']) assert.equal(incomeNature(s)?.nature, 'booking', s);
  for (const s of ['', null, 'Unlimited mileage', 'Helmet', 'pickup=500/charge fuel 270', 'Sold helmet', 'Sale old tires 7836',
    'Sale discount 10% car', 'Cash from customer', 'โอนจากบัญชีลูกค้า', 'Exchange bike fee', 'Продление', 'Sale']) assert.equal(incomeNature(s), null, String(s));
  // С госномером это оплата клиента, а не свои деньги
  assert.equal(incomeNature('From Jet mobility account', '5148'), null);
});

test('Госномер проданной: модель «CB650» и «(2/3)» — не номер', () => {
  assert.equal(salePlate('Sale CB650(7836) (2/3)'), '7836');
  assert.equal(salePlate('Sale CB 650 5148'), '5148');
  assert.equal(salePlate('Sale CB650 (2/3)'), null);
});

test('Строка её отчёта: та же статья, что у портала', () => {
  assert.equal(reportItem({ item: 'other', text: 'Other · Other · From Jet mobility account' }), 'handover');
  assert.equal(reportItem({ item: 'other', text: 'Other · Other · Sale CB650(7836) (2/3)', plate: '7836' }), 'sale');
  assert.equal(reportItem({ item: 'other', text: 'Ford (5148) · Other · Unlimited mileage', plate: '5148' }), 'other');
  assert.equal(reportItem({ item: 'rent', text: 'Sale 7836' }), 'rent', 'другие статьи не трогаем');
  assert.equal(itemOf('Other · From Jet mobility account', 'Other'), 'handover');
  assert.equal(itemOf('Other · Sale CB650(7836) (2/3)', 'Other'), 'sale');
  assert.equal(itemOf('Other', 'Honda ADV 160 (5148)'), 'other');
  const f = accountantFigures({ income: [
    { item: 'rent', plate: '5148', text: 'Rent', amount: 1000, currency: 'THB' },
    { item: 'other', plate: '', text: 'From Jet mobility account', amount: 40000, currency: 'THB' },
    { item: 'other', plate: '7836', text: 'Sale CB650(7836) (2/3)', amount: 60000, currency: 'THB' }
  ] }, RATES);
  assert.equal(f.sum.revenue, 1000);
  assert.equal(f.sum.sold, 60000);
  assert.equal(f.sum.handover, 40000);
  assert.deepEqual([...f.plates.keys()], ['5148'], 'проданная — не машина дня');
});

test('«Финансы»: не выручка и не прибыль, но деньги пришли', async () => {
  add({ category: 'rent', amount: 1000, plate: '5148' });
  add({ amount: 300, note: 'Unlimited mileage' });
  add({ amount: 40000, note: 'From Jet mobility account' });
  add({ amount: 60000, note: 'Sale CB650(7836) (2/3)' });
  const r = await financeReport({ from: DAY, to: DAY }, NOW);
  assert.equal(r.summary.revenue, 1300);
  assert.equal(r.summary.extras, 300);
  assert.equal(r.summary.sold, 60000);
  assert.equal(r.summary.own, 40000);
  assert.equal(r.summary.moneyIn, 101300, 'в кассу пришло всё');
  assert.deepEqual(r.operations.filter((o) => o.nature).map((o) => [o.nature, o.salePlate, o.revenue]).sort(), [['own', null, 0], ['sale', '7836', 0]]);
  assert.equal(profitByDay({ from: DAY, to: DAY }, NOW)[0].profit, 1300);
  const d = moneyByDay({ from: DAY, to: DAY }, NOW)[0];
  assert.deepEqual([d.revenue, d.sold, d.own], [1300, 60000, 40000]);
});

test('Денежный поток: продажа — в «Технике», свои деньги ничего не меняют; цена из архива второй раз не идёт', () => {
  const flow = () => cashFlow('2026-12-01', '2026-12-20', NOW);
  assert.deepEqual([flow().work, flow().vehicles, flow().change], [1300, 60000, 61300]);
  markSold({ plate: '7836', date: '2026-12-17', price: 90000 }, 'test');
  assert.equal(flow().vehicles, 60000, 'внесённые деньги важнее цены в архиве');
  markSold({ plate: '5148', date: '2026-12-19', price: 50000 }, 'test');
  assert.equal(flow().vehicles, 110000, 'за эту ничего не внесли — берём цену');
  unmarkSold('5148', 'test');
});

test('Деньги за проданную машину — не оплата её аренды', () => {
  add({ amount: 30000, note: 'Sale (3/3)', plate: '7836', vehicleId: bike.id });
  assert.deepEqual(vehiclePayments({ id: bike.id, plate: '7836' }), []);
  assert.equal(moneyByDay({ from: DAY, to: DAY }, NOW)[0].sold, 90000);
  assert.ok(db.raw.prepare("SELECT 1 FROM cash_moves WHERE note = 'Sale (3/3)'").get(), 'запись бухгалтера не тронута');
});
