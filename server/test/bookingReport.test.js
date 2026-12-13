// Бронь из «＋ Операция»: что к ней ещё и отчёт в группу в формате компании (данные выдуманные)
import test from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

// База — во временной папке (на GitHub папки /data нет и создать её нельзя)
tempDataDir();
const { bookingExtras, bookingReport, bookingCalc, extrasDiff, cleanTime, isDelivery } = await import('../src/bookingExtras.js');
const { bookingMissing } = await import('../src/operations.js');

const base = { vehicle: 'Honda Rebel300', plate: '9999', from: '2026-12-12', to: '2026-12-20', clientName: 'Test Client', clientPhone: '+10000000000', manager: 'Test Manager' };

test('отчёт как в примере компании: сутки, аренда, залог в $, доставка, итого, как заплатит, шлем, контакт, менеджер', () => {
  const text = bookingReport({ ...base,
    form: { total: '6930', perDay: '770', deposit: '200', depositCur: 'USD', deliveryFee: '500', clientPay: 'cash', helmets: '1', deliveryAddress: 'Hotel Test, room 5', deliveryTime: '14:00' },
    prepaid: 0 });
  assert.equal(text, [
    'Booking & delivery\nHonda Rebel300 #9999',
    'From: 12.12.26\nTo: 20.12.26\n9 days',
    '770 thb per day\nRent: 6,930 thb\nDeposit: 200 usd\nDelivery: 500 thb\nHelmet: 1 (price not set)',
    'Total: 7,430 thb + 200 usd\n(customer will pay in cash)',
    'No booking payments received.\nTo collect on delivery: 7,430 thb + deposit 200 usd',
    'Address: Hotel Test, room 5\nDelivery time: 14:00',
    'Contact\n+10000000000\nTest Client',
    'Manager: Test Manager (portal)'
  ].join('\n\n'));
});

test('залог в батах входит в итого; предоплата — и сколько взять (с залогом)', () => {
  const text = bookingReport({ ...base, form: { total: '5000', deposit: '3000', depositCur: 'THB', clientPay: 'usdt' }, prepaid: 1000, prepaidMethod: 'transfer' });
  assert.match(text, /^Booking\nHonda Rebel300 #9999/);
  assert.match(text, /Total: 8,000 thb\n\(customer will pay in USDT\)/);
  assert.match(text, /Booking payment received: 1,000 thb \(transfer\)\.\nTo collect: 7,000 thb \(incl\. deposit 3,000\)/);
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
  const ok = { total: '5000', deposit: '0', clientPay: 'cash', handover: 'pickup', paid: '0' };
  assert.equal(bookingMissing(ok), null);
  // Предоплата: сумма или «0 — оплатит при получении»; пусто — нельзя
  assert.equal(bookingMissing({ ...ok, paid: '' }), 'booking_prepaid_choose');
  assert.equal(bookingMissing({ ...ok, paid: '3000' }), null);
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

test('шлемы: цена за шлем на всю аренду (500 / 800 / своя) или «Бесплатно» с причиной', () => {
  const ok = { total: '5000', deposit: '0', clientPay: 'cash', handover: 'pickup', paid: '0', helmets: '2' };
  assert.equal(bookingMissing(ok), 'booking_helmet_price_required');
  assert.equal(bookingMissing({ ...ok, helmetMode: '500' }), null);
  assert.equal(bookingMissing({ ...ok, helmetMode: 'own' }), 'booking_helmet_price_required');
  assert.equal(bookingMissing({ ...ok, helmetMode: 'own', helmetPrice: '650' }), null);
  assert.equal(bookingMissing({ ...ok, helmetMode: 'free' }), 'booking_helmet_free_reason');
  assert.equal(bookingMissing({ ...ok, helmetMode: 'free', helmetFreeReason: 'other' }), 'booking_helmet_free_note');
  assert.equal(bookingMissing({ ...ok, helmetMode: 'free', helmetFreeReason: 'regular' }), null);
  assert.equal(bookingMissing({ ...ok, helmets: '0' }), null, 'без шлемов — цена не нужна');
  assert.deepEqual(bookingExtras({ helmets: '2', helmetMode: '800' }), { helmets: 2, helmetFee: 800 });
  assert.deepEqual(bookingExtras({ helmets: '1', helmetMode: 'free', helmetFreeReason: 'long' }), { helmets: 1, helmetFree: 'long' });
  const text = bookingReport({ ...base, form: { total: '5000', handover: 'pickup', helmets: '2', helmetMode: 'own', helmetPrice: '650' }, prepaid: 0 });
  assert.match(text, /Helmets: 2 × 650 = 1,300 thb/);
  assert.match(text, /Total: 6,300 thb/);
  const free = bookingReport({ ...base, form: { total: '5000', handover: 'pickup', helmets: '1', helmetMode: 'free', helmetFreeReason: 'regular' }, prepaid: 0 });
  assert.match(free, /Helmet: 1 — free \(regular customer\)/);
  assert.match(free, /Total: 5,000 thb/);
});

test('расчёт брони: аренда по сезонам как в калькуляторе, допы, «0 — оплатит при получении», сколько взять', () => {
  const quote = { days: 29, tier: 4, total: 17879, parts: [
    { season: 'Средний', seasonId: 1, from: '2026-12-13', to: '2026-12-19', days: 7, price: 417, sum: 2919 },
    { season: 'Пик', seasonId: 2, from: '2026-12-20', to: '2027-01-10', days: 22, price: 680, sum: 14960 }] };
  const form = { total: '17879', deposit: '6000', depositCur: 'THB', handover: 'delivery', deliveryFee: '500', deliveryAddress: 'Test Villa', deliveryTime: '11:00',
    returnPickup: 'yes', returnFee: '500', returnTime: '11:00', helmets: '2', helmetMode: '500', clientPay: 'cash', paid: '0', prepayReason: 'onsite' };
  const c = bookingCalc({ form, from: '2026-12-13', to: '2027-01-10', quote, prepaid: 0 });
  assert.equal(c.days, 29);
  assert.equal(c.tierLabel, '28+');
  assert.equal(c.list, 17879);
  assert.equal(c.discount, 0);
  assert.deepEqual(c.extras.map((e) => [e.key, e.thb]), [['delivery', 500], ['pickup', 500], ['helmets', 1000]]);
  assert.equal(c.total, 19879);
  assert.equal(c.onsite, true);
  assert.equal(c.collect, 25879);
  assert.equal(c.collectDeposit, 6000);
  const text = bookingReport({ ...base, plate: '181', from: '2026-12-13', to: '2027-01-10', form, prepaid: 0, calc: c, prepay: { reason: 'onsite', below: true } });
  assert.match(text, /Rent 29 days: 7×417 \(Mid\) \+ 22×680 \(Peak\) = 17,879 thb/);
  assert.match(text, /No booking payment — customer pays on delivery\.\nTo collect on delivery: 25,879 thb \(incl\. deposit 6,000\)/);
  assert.doesNotMatch(text, /Left to pay/);
  // Цена ниже прайса — видно, какую сумму договорились
  const cheaper = bookingCalc({ form: { ...form, total: '16000' }, from: '2026-12-13', to: '2027-01-10', quote, prepaid: 3000, prepaidMethod: 'cash' });
  assert.equal(cheaper.discount, 1879);
  assert.equal(cheaper.collect, 16000 + 2000 + 6000 - 3000);
  assert.match(bookingReport({ ...base, form: { ...form, total: '16000' }, prepaid: 3000, prepaidMethod: 'cash', calc: cheaper }), /= 17,879 thb\nAgreed rent: 16,000 thb/);
  // Залог в долларах — отдельно от батов
  const usd = bookingCalc({ form: { ...form, deposit: '200', depositCur: 'USD' }, from: '2026-12-13', to: '2027-01-10', quote, prepaid: 0 });
  assert.equal(usd.collect, 19879);
  assert.deepEqual(usd.collectForeign, { amount: 200, cur: 'USD' });
});

test('helmets from a booking become a contract extra row', async () => {
  const { helmetExtra, bookingExtras: bx } = await import('../src/bookingExtras.js');
  assert.deepEqual(helmetExtra(bx({ helmets: '2', helmetMode: '500' })), { key: 'helmet500', thb: 500, qty: 2 });
  assert.deepEqual(helmetExtra(bx({ helmets: '1', helmetMode: '800' })), { key: 'helmet800', thb: 800, qty: 1 });
  assert.deepEqual(helmetExtra(bx({ helmets: '1', helmetMode: 'own', helmetPrice: '650' })), { key: 'helmet', thb: 650, qty: 1 });
  assert.deepEqual(helmetExtra(bx({ helmets: '2', helmetMode: 'free', helmetFreeReason: 'regular' })), { key: 'helmet', thb: 0, qty: 2 });
  assert.equal(helmetExtra(bx({ helmets: '1' })), null);
  assert.equal(helmetExtra(bx({ helmets: '0', helmetMode: '500' })), null);
});
