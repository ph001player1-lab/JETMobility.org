// Бронь из «＋ Операция»: что к ней ещё и отчёт в группу в формате компании (данные выдуманные)
import test from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

// База — во временной папке (на GitHub папки /data нет и создать её нельзя)
tempDataDir();
const { bookingExtras, bookingReport, extrasDiff, cleanTime, isDelivery } = await import('../src/bookingExtras.js');
const { bookingMissing } = await import('../src/operations.js');

const base = { vehicle: 'Honda Rebel300', plate: '9999', from: '2026-12-12', to: '2026-12-20', clientName: 'Test Client', clientPhone: '+10000000000', manager: 'Test Manager' };

test('отчёт как в примере компании: сутки, аренда, залог в $, доставка, итого, как заплатит, шлем, контакт, менеджер', () => {
  const text = bookingReport({ ...base,
    form: { total: '6930', perDay: '770', deposit: '200', depositCur: 'USD', deliveryFee: '500', clientPay: 'cash', helmets: '1', deliveryAddress: 'Hotel Test, room 5', deliveryTime: '14:00' },
    prepaid: 0 });
  assert.equal(text, [
    'Booking & delivery\nHonda Rebel300 #9999',
    'From: 12.12.26\nTo: 20.12.26\n9 days',
    '770 thb per day\nRent: 6,930 thb\nDeposit: 200 usd\nDelivery: 500 thb',
    'Total: 7,430 thb + 200 usd\n(customer will pay in cash)',
    'No booking payments received.',
    'Helmet: 1.\nAddress: Hotel Test, room 5\nDelivery time: 14:00',
    'Contact\n+10000000000\nTest Client',
    'Manager: Test Manager (portal)'
  ].join('\n\n'));
});

test('залог в батах входит в итого; предоплата — и сколько осталось', () => {
  const text = bookingReport({ ...base, form: { total: '5000', deposit: '3000', depositCur: 'THB', clientPay: 'usdt' }, prepaid: 1000, prepaidMethod: 'transfer' });
  assert.match(text, /^Booking\nHonda Rebel300 #9999/);
  assert.match(text, /Total: 8,000 thb\n\(customer will pay in USDT\)/);
  assert.match(text, /Booking payment received: 1,000 thb \(transfer\)\.\nLeft to pay: 7,000 thb/);
  assert.doesNotMatch(text, /usd/);
});

test('без цены и без допов — только даты, «нет оплат», контакт и менеджер', () => {
  const text = bookingReport({ ...base, from: '2026-12-12', to: '2026-12-12', form: {}, prepaid: 0, manager: '' });
  assert.equal(text, 'Booking\nHonda Rebel300 #9999\n\nFrom: 12.12.26\nTo: 12.12.26\n1 day\n\nNo booking payments received.\n\nContact\n+10000000000\nTest Client\n\nManager: — (portal)');
});

test('bookingExtras: чистит, ограничивает и не пишет пустое', () => {
  assert.equal(bookingExtras({}), null);
  assert.equal(bookingExtras({ helmets: '0', childSeat: '', deliveryAddress: '  ' }), null);
  const x = bookingExtras({ perDay: '770 ฿', deposit: '200', helmets: '9', childSeat: '1', clientPay: 'bitcoin', deliveryTime: '9.5', deliveryAddress: 'a\nb' });
  assert.deepEqual(x, { perDay: 770, deposit: 200, depositCur: 'THB', helmets: 4, childSeat: 1, address: 'a b', time: '09:05' });
});

test('cleanTime: разные записи времени', () => {
  assert.equal(cleanTime('14:00'), '14:00');
  assert.equal(cleanTime('9 30'), '09:30');
  assert.equal(cleanTime('14'), '14:00');
  assert.equal(cleanTime('25:00'), '');
  assert.equal(cleanTime('завтра'), '');
});

test('extrasDiff: что поменялось в правке брони', () => {
  const was = bookingExtras({ deposit: '200', depositCur: 'USD', helmets: '1' });
  const now = bookingExtras({ deposit: '200', depositCur: 'USD', helmets: '2', deliveryFee: '500', clientPay: 'cash' });
  assert.deepEqual(extrasDiff(was, now), ['доставка 0 → 500 ฿', 'клиент платит: cash', 'шлемы 1 → 2']);
  assert.deepEqual(extrasDiff(was, was), []);
});

test('доставка выбрана — «Booking & delivery»; заберёт в офисе — просто «Booking», без адреса и цены доставки', () => {
  const dlv = bookingReport({ ...base, form: { total: '5000', handover: 'delivery', deliveryFee: '0', deliveryAddress: 'Test Villa', deliveryTime: '10:30' }, prepaid: 0 });
  assert.match(dlv, /^Booking & delivery\n/);
  assert.match(dlv, /Address: Test Villa\nDelivery time: 10:30/);
  const office = bookingReport({ ...base, form: { total: '5000', handover: 'pickup', deliveryFee: '500', deliveryAddress: 'Test Villa', deliveryTime: '16:00' }, prepaid: 0 });
  assert.match(office, /^Booking\nHonda Rebel300 #9999/);
  assert.doesNotMatch(office, /Delivery|Address/);
  assert.match(office, /Pickup at the office: 16:00/);
  assert.match(office, /Total: 5,000 thb/);
  // Старые брони без выбора: доставка — если есть адрес или цена доставки
  assert.equal(isDelivery(bookingExtras({ deliveryAddress: 'Test Villa' })), true);
  assert.equal(isDelivery(bookingExtras({ deliveryTime: '12:00' })), false);
  assert.equal(isDelivery(bookingExtras({ handover: 'pickup', deliveryFee: '500' })), false);
});

test('обязательное в новой брони: сумма, залог (0 можно), как заплатит, как получит; доставка — цена, время, адрес', () => {
  const ok = { total: '5000', deposit: '0', clientPay: 'cash', handover: 'pickup' };
  assert.equal(bookingMissing(ok), null);
  assert.equal(bookingMissing({ ...ok, total: '' }), 'booking_total_required');
  assert.equal(bookingMissing({ ...ok, total: '0' }), null, '0 — бесплатно для партнёра или друга');
  assert.equal(bookingMissing({ ...ok, deposit: '' }), 'booking_deposit_required');
  assert.equal(bookingMissing({ ...ok, clientPay: '' }), 'booking_pay_required');
  assert.equal(bookingMissing({ ...ok, handover: '' }), 'booking_handover_required');
  const dlv = { ...ok, handover: 'delivery', deliveryFee: '500', deliveryTime: '14:00', deliveryAddress: 'Test Villa' };
  assert.equal(bookingMissing(dlv), null);
  assert.equal(bookingMissing({ ...dlv, deliveryFee: '' }), 'booking_fee_required');
  assert.equal(bookingMissing({ ...dlv, deliveryTime: '' }), 'booking_time_required');
  assert.equal(bookingMissing({ ...dlv, deliveryAddress: ' ' }), 'booking_address_required');
});

test('extrasDiff: смена «доставка → в офисе»', () => {
  assert.deepEqual(extrasDiff(bookingExtras({ handover: 'delivery', deliveryAddress: 'A' }), bookingExtras({ handover: 'pickup' })), ['получение: доставка → в офисе', 'адрес доставки']);
});
