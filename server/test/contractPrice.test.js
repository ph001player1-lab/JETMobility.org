// Договор: «Полный прайс» или «Своя цена» за всё, доп. услуги (шлемы, доставка, забор, своё),
// залог в ฿ $ ₽ €, наличными или переводом, деньги при выдаче по статьям (данные выдуманные)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
// Порядок как при запуске сервера: documents.js и discounts.js ссылаются друг на друга
const docs = await import('../src/documents.js');
const { contractPrice, splitIssuePaid, extrasSum, extraLabel, extraCategory, saveDocument } = docs;
const db = await import('../src/db.js');
const dataOf = (id) => JSON.parse(db.raw.prepare('SELECT data FROM documents WHERE id = ?').get(id).data);
const { discountStats, discountSettings, activeDiscount } = await import('../src/discounts.js');
const { bookingReport, bookingExtras } = await import('../src/bookingExtras.js');
const { bookingMissing } = await import('../src/operations.js');

const manager = { id: 1, email: 'manager@test.local', name: 'Test Manager', role: 'manager' };
const owner = { id: 2, email: 'owner@test.local', name: 'Test Owner', role: 'owner' };
const renter = { name: 'Test Client', phone: '+10000000000' };
const contract = (data) => ({ kind: 'contract', lang: 'en', data: { model: 'Test Bike', plate: '0000', from: '2026-12-10T12:00', to: '2026-12-19T12:00', renter, ...data } });

test('полный прайс: аренда по прайсу + доп. услуги, скидки нет', () => {
  const p = contractPrice({ baseTotal: 13500, extras: [{ key: 'helmet800', thb: 800, qty: 1 }], priceMode: 'full', days: 10 });
  assert.deepEqual(p, { priceMode: 'full', customTotal: null, fullTotal: 14300, extrasTotal: 800, total: 13500, perDay: 1350, payTotal: 14300 });
});

test('своя цена за всё: скидка только с аренды, доп. услуги по своей цене', () => {
  const p = contractPrice({ baseTotal: 15000, extras: [{ key: 'helmet', thb: 500, qty: 1 }], priceMode: 'custom', customTotal: 13500, days: 10 });
  assert.equal(p.priceMode, 'custom');
  assert.equal(p.fullTotal, 15500);
  assert.equal(p.payTotal, 13500);
  assert.equal(p.total, 13000);
  assert.equal(p.perDay, 1300);
});

test('своя цена: равна полному — это полный прайс; выше полного и ниже доп. услуг — ошибка', () => {
  assert.equal(contractPrice({ baseTotal: 1000, extras: [], priceMode: 'custom', customTotal: 1000, days: 1 }).priceMode, 'full');
  assert.throws(() => contractPrice({ baseTotal: 1000, extras: [], priceMode: 'custom', customTotal: 1200, days: 1 }), { code: 'above_full_price' });
  assert.throws(() => contractPrice({ baseTotal: 1000, extras: [{ key: 'own', text: 'Top box', thb: 400, qty: 1 }], priceMode: 'custom', customTotal: 300, days: 1 }), { code: 'below_extras' });
  assert.throws(() => contractPrice({ baseTotal: null, extras: [], priceMode: 'custom', customTotal: 300, days: 1 }), { code: 'no_base_price' });
});

test('доп. услуги: шлемы × количество, доставка и забор — по одной, со временем', () => {
  const list = [{ key: 'helmet500', thb: 500, qty: 2 }, { key: 'delivery', thb: 800, qty: 1, time: '10:15' }, { key: 'pickup', thb: 0, qty: 1, time: '16:00' }];
  assert.equal(extrasSum(list), 1800);
  assert.equal(extraLabel(list[1], 'ru'), 'Доставка 10:15');
  assert.equal(extraLabel(list[2], 'en'), 'Vehicle pick-up 16:00');
  assert.equal(extraLabel({ key: 'own', text: 'Top box' }, 'en'), 'Top box');
  assert.equal(extraCategory('pickup'), 'delivery');
  assert.equal(extraCategory('helmet800'), 'extras');
});

test('сохранение договора: сервер сам считает аренду, к оплате и скидку; бесплатный забор остаётся строкой', () => {
  const id = saveDocument(contract({
    baseTotal: '15000', priceMode: 'custom', customTotal: '13500', discount: { reason: 'Торг' },
    extras: [{ key: 'helmet', thb: '500', qty: 1 }, { key: 'pickup', thb: '0', time: '16:00' }, { key: 'own', text: '', thb: '100' }],
    perDay: '1', total: '1', deposit: '500', depositCur: 'USD', depositMethod: 'cash', paid: '13500'
  }), manager);
  const d = dataOf(id);
  assert.equal(d.total, 13000);
  assert.equal(d.payTotal, 13500);
  assert.equal(d.fullTotal, 15500);
  assert.equal(d.perDay, 1300);
  assert.deepEqual(d.extras.map((x) => x.key), ['helmet', 'pickup']);
  assert.equal(d.extras[1].time, '16:00');
  assert.deepEqual([d.deposit, d.depositCur, d.depositMethod], [500, 'USD', 'cash']);
  assert.equal(d.discount.kind, 'price');
});

test('своя цена без причины — нельзя; «Другое» — только с комментарием', () => {
  assert.throws(() => saveDocument(contract({ baseTotal: '10000', priceMode: 'custom', customTotal: '9000', discount: { reason: '' } }), manager), { code: 'reason_required' });
  assert.throws(() => saveDocument(contract({ baseTotal: '10000', priceMode: 'custom', customTotal: '9000', discount: { reason: 'Другое', comment: '' } }), manager), { code: 'comment_required' });
});

test('залог переводом — только с «куда перевели»', () => {
  assert.throws(() => saveDocument(contract({ baseTotal: '10000', deposit: '3000', depositMethod: 'transfer', depositTo: '' }), manager), { code: 'deposit_to_required' });
  const id = saveDocument(contract({ baseTotal: '10000', deposit: '100', depositCur: 'EUR', depositMethod: 'transfer', depositTo: 'Company card' }), manager);
  const d = dataOf(id);
  assert.deepEqual([d.depositCur, d.depositMethod, d.depositTo], ['EUR', 'transfer', 'Company card']);
});

test('скидка ничего не держит: больше 30 % — сразу дана, но в «Вне прайса» у владельца и админа', () => {
  assert.equal(discountSettings().approvePct, 30);
  const ok = saveDocument(contract({ baseTotal: '10000', priceMode: 'custom', customTotal: '7000', discount: { reason: 'Торг' } }), manager);
  assert.equal(activeDiscount(ok).status, 'approved');
  assert.equal(activeDiscount(ok).percent, 30);
  assert.equal(activeDiscount(ok).review, null);
  const big = saveDocument(contract({ baseTotal: '10000', priceMode: 'custom', customTotal: '6000', discount: { reason: 'Друзья' } }), manager);
  assert.equal(activeDiscount(big).status, 'approved');
  assert.equal(activeDiscount(big).review, 'open');
  const byOwner = saveDocument(contract({ baseTotal: '10000', priceMode: 'custom', customTotal: '6000', discount: { reason: 'Торг' } }), owner);
  assert.equal(activeDiscount(byOwner).status, 'approved');
  assert.equal(activeDiscount(byOwner).review, null);
  const stats = discountStats(Date.now() - 3600000, Date.now() + 1000);
  assert.ok(stats.count >= 3);
  assert.equal(stats.pending, 0);
  assert.ok(stats.offPrice >= 1);
  assert.ok(stats.byReason.some((x) => x.name === 'Друзья'));
  assert.ok(stats.byManager.some((x) => x.name === 'Test Manager'));
});

test('деньги при выдаче: аренда (минус предоплата), доп. услуги по статьям, залог в батах, лишнее — к аренде', () => {
  const c = { total: 13000, prepaid: 3000, paid: 12300, deposit: 1000, depositCur: 'THB',
    extras: [{ key: 'helmet', thb: 500, qty: 1 }, { key: 'delivery', thb: 800, qty: 1, time: '10:00' }] };
  const s = splitIssuePaid(c);
  assert.equal(s.rent, 10000);
  assert.deepEqual(s.extras.map((x) => [x.category, x.amount]), [['extras', 500], ['delivery', 800]]);
  assert.equal(s.deposit, 1000);
  const more = splitIssuePaid({ ...c, paid: 13300 });
  assert.equal(more.rent, 11000);
  // Залог в долларах сюда не входит — он отдельно, в своей валюте
  const usd = splitIssuePaid({ ...c, depositCur: 'USD', paid: 11300 });
  assert.equal(usd.deposit, 0);
  assert.equal(usd.rent, 10000);
});

test('бронь: забор техники отдельной строкой — в отчёте, в итого и обязательные поля', () => {
  const text = bookingReport({ vehicle: 'Test Bike', plate: '0000', from: '2026-12-12', to: '2026-12-20', clientName: 'Test Client', clientPhone: '+10000000000', manager: 'Test Manager',
    form: { total: '8000', deposit: '100', depositCur: 'EUR', handover: 'delivery', deliveryFee: '500', deliveryTime: '14:00', deliveryAddress: 'Hotel Test', returnPickup: 'yes', returnFee: '900', returnTime: '19:00' }, prepaid: 0 });
  assert.match(text, /Deposit: 100 eur\nDelivery: 500 thb\nPick-up at return: 900 thb/);
  assert.match(text, /Total: 9,400 thb \+ 100 eur/);
  assert.match(text, /We pick up the vehicle: 20\.12\.26 19:00/);
  assert.equal(bookingExtras({ returnPickup: '', returnFee: '900' }), null);
  const base = { total: '8000', deposit: '0', clientPay: 'cash', handover: 'pickup', paid: '0' };
  assert.equal(bookingMissing({ ...base, returnPickup: 'yes', returnTime: '19:00' }), 'booking_return_fee_required');
  assert.equal(bookingMissing({ ...base, returnPickup: 'yes', returnFee: '0' }), 'booking_return_time_required');
  assert.equal(bookingMissing({ ...base, returnPickup: 'yes', returnFee: '0', returnTime: '19:00' }), null);
});

test('бронь по прошлому прайсу: цена брони — «Полный прайс» без скидки, строка «прайс до изменения» сохраняется', () => {
  const pf = { src: 'booking', vehicleId: 5, days: 28, base: 38920, at: '2026-12-16T08:00:00.000Z', now: 44520 };
  const id = saveDocument(contract({ baseTotal: '38920', priceMode: 'full', priceFrom: pf }), manager);
  const d = dataOf(id);
  assert.equal(d.priceMode, 'full');
  assert.equal(d.total, 38920);
  assert.equal(d.discount, null);
  assert.deepEqual(d.priceFrom, { src: 'booking', vehicleId: 5, days: 28, base: 38920, at: '2026-12-16', now: 44520 });
  // Аренду поменяли вручную — строки нет; мусор в ней договор не ломает
  assert.equal(dataOf(saveDocument(contract({ baseTotal: '40000', priceFrom: pf }), manager)).priceFrom, null);
  const junk = saveDocument(contract({ baseTotal: '38920', priceFrom: { ...pf, vehicleId: 'x', days: -1, now: 'abc' } }), manager);
  assert.deepEqual(dataOf(junk).priceFrom, { src: 'booking', vehicleId: null, days: null, base: 38920, at: '2026-12-16', now: null });
  assert.equal(dataOf(saveDocument(contract({ baseTotal: '38920', priceFrom: { ...pf, src: 'other' } }), manager)).priceFrom, null);
});
