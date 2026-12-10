// Исправления по проверке системы: личные деньги владельца в отчёте бухгалтера, оплата без способа,
// возврат предоплаты переводом, залог, удержанный целиком, доход задним числом. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const { staffOps } = await import('../src/opsRegistry.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { dayClose, closeDay } = await import('../src/finClose.js');

const NOW = Date.parse('2026-12-09T20:00:00+07:00');
const acc = { email: 'acc@test', name: 'Accountant', role: 'finance' };
db.setSetting('fx_rates', JSON.stringify({ fetchedAt: new Date().toISOString(), rates: { THB: 1, USD: 33, EUR: 36 } }));
const car = saveVehicle({ plate: '9999', type: 'car', brand: 'Test', model: 'Car', clientModel: 'Test Car' }, 'boss@test');

let reportN = 0;
function report(day, data) {
  db.raw.prepare(`INSERT INTO fin_reports (message_id, source, ts, author_name, kind, status, day, data)
    VALUES (?, 'wa', ?, 'Accountant', 'photo', 'parsed', ?, ?)`).run(`r${++reportN}`, `${day}T12:00:00.000Z`, day, JSON.stringify(data));
}
function move(at, dir, kind, category, thb, method, plate, opId = null) {
  return Number(db.raw.prepare(`INSERT INTO cash_moves (at, dir, kind, category, amount, currency, thb, method, plate, by_email, by_name, op_id)
    VALUES (?, ?, ?, ?, ?, 'THB', ?, ?, ?, 'acc@test', 'Accountant', ?)`).run(new Date(Date.parse(at)).toISOString(), dir, kind, category, thb, thb, method, plate, opId).lastInsertRowid);
}
function op(at, form) {
  return Number(db.raw.prepare(`INSERT INTO op_drafts (staff_email, staff_name, form, status, created_at, updated_at, done_at) VALUES ('acc@test', 'Accountant', ?, 'done', ?, ?, ?)`)
    .run(JSON.stringify(form), at, at, at).lastInsertRowid);
}
const iso = (s) => new Date(Date.parse(s)).toISOString();
const own = { income: 'm', expense: 'm', cash: { THB: 'm', USD: 'm', EUR: 'm' }, transfers: 'm' };

test('личные деньги владельца в отчёте бухгалтера — не расход, а «отдали владельцу» (один раз)', () => {
  report('2026-12-02', { income: [], returned: [], expenses: [{ category: 'Owner personal', amount: 5000, currency: 'THB' }, { category: 'Fuel', amount: 300, currency: 'THB' }],
    totals: { closingThb: 10000 } });
  const d = dayClose('2026-12-02', acc, NOW);
  assert.equal(d.expense.r, 300, 'личное — не расход компании');
  assert.equal(d.owner.out, 5000, 'личное — в «отдали владельцу»');
});

test('оплата без способа — наличные: не попадает в переводы', () => {
  closeDay({ day: '2026-12-03', picks: own, values: { income: 0, expense: 0, cash: { THB: 10000, USD: 0, EUR: 0 }, transfers: 50000 } }, acc, NOW);
  move('2026-12-04T11:00:00+07:00', 'in', 'extension', 'rent', 1500, null, '9999');
  const d = dayClose('2026-12-04', acc, NOW);
  assert.equal(d.transfers.p, 50000, 'без способа — не перевод');
});

test('возврат предоплаты брони переводом уменьшает остаток на счёте', () => {
  closeDay({ day: '2026-12-04', picks: own, values: { income: 1500, expense: 0, cash: { THB: 11500, USD: 0, EUR: 0 }, transfers: 50000 } }, acc, NOW);
  move('2026-12-05T11:00:00+07:00', 'out', 'booking_refund', 'rent', 2000, 'transfer', '9999');
  const d = dayClose('2026-12-05', acc, NOW);
  assert.equal(d.transfers.p, 48000);
});

test('залог, удержанный целиком при возврате: в удержанное, «в кассе» больше нет', () => {
  move('2026-12-06T10:00:00+07:00', 'in', 'issue', 'deposit', 3000, 'cash', '9999');
  assert.equal(dayClose('2026-12-06', acc, NOW).deposits.held, 3000);
  op(iso('2026-12-07T15:00:00+07:00'), { kind: 'return', vehicleId: car.id, refundAmount: '' });
  const d = dayClose('2026-12-07', acc, NOW);
  assert.equal(d.deposits.withheld, 3000);
  assert.equal(d.deposits.held, 0);
});

test('залог с частичным возвратом операцией — удержанное один раз', () => {
  move('2026-12-07T18:00:00+07:00', 'in', 'issue', 'deposit', 4000, 'cash', '9999');
  const id = op(iso('2026-12-08T15:00:00+07:00'), { kind: 'return', vehicleId: car.id, refundAmount: '3000' });
  move('2026-12-08T14:59:00+07:00', 'out', 'deposit_refund', 'deposit', 3000, 'cash', '9999', id);
  const d = dayClose('2026-12-08', acc, NOW);
  assert.equal(d.deposits.withheld, 1000);
  assert.equal(d.deposits.held, 0);
});

test('доход, внесённый задним числом, у бухгалтера — в день денег', () => {
  const id = op(iso('2026-12-09T10:00:00+07:00'), { kind: 'income', income: { amount: '1500', method: 'cash', date: '2026-12-07' } });
  move('2026-12-07T12:00:00+07:00', 'in', 'income', 'rent', 1500, 'cash', null, id);
  const emails = new Set(['acc@test']);
  assert.ok(staffOps(emails, '2026-12-07', '2026-12-07', acc).some((x) => x.id === `op${id}`), 'в день денег');
  assert.ok(!staffOps(emails, '2026-12-09', '2026-12-09', acc).some((x) => x.id === `op${id}`), 'не в день записи');
});
