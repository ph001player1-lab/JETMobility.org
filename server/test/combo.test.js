// Комбо-режим (решение владельца 22.12): нужная модель на свободные дни, на остальные — замена.
// Расчёт по готовым данным (planFrom): машины портала, заявки, каталог. Данные выдуманные
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const { planFrom, seatsOf, comboSwaps, comboPlates, COMBO_MAX_SWAPS } = await import('../src/combo.js');

const FROM = '2027-03-01';
const day = (n) => `2027-03-${String(n).padStart(2, '0')}`;
// Машина занята в дни с a по b включительно (время Пхукета)
const busy = (a, b) => ({ from: `${day(a)}T00:00:00+07:00`, to: `${day(b + 1)}T00:00:00+07:00` });

function grid(list, { prices = {} } = {}) {
  const units = list.map((v) => ({ plate: v.plate, model: v.model, type: v.type }));
  const carByPlate = new Map(list.map((v) => [v.plate.replace(/\D/g, ''), { plate: v.plate, segments: v.busy || [], ahead: [] }]));
  const catalog = new Map();
  for (const v of list) if (!catalog.has(v.model)) catalog.set(v.model, { type: v.type, pricePerDay: prices[v.model] || null, deposit: prices[`${v.model} deposit`] || null });
  return { units, carByPlate, pricing: null, catalog };
}

test('нужная модель свободна 7 из 10 дней — комбо: она, потом ближайшая замена по своей цене', () => {
  const g = grid([
    { plate: '7001', model: 'Honda ADV 350', type: 'scooter', busy: [busy(8, 12)] },
    { plate: '7002', model: 'Honda PCX 160', type: 'scooter' },
    { plate: '7003', model: 'Honda Click 160', type: 'scooter' },
    { plate: '7004', model: 'Ducati Monster', type: 'motorcycle' }
  ], { prices: { 'Honda ADV 350': 700, 'Honda PCX 160': 500, 'Honda Click 160': 300, 'Ducati Monster': 2500, 'Honda ADV 350 deposit': 3000, 'Ducati Monster deposit': 10000 } });
  const plan = planFrom(g, 'Honda ADV 350', FROM, day(10));
  assert.equal(plan.days, 10);
  assert.equal(plan.wantedDays, 7);
  assert.equal(plan.swaps, 1);
  assert.deepEqual(plan.segments.map((s) => [s.from, s.to, s.plate, s.wanted]), [[day(1), day(7), '7001', true], [day(8), day(10), '7002', false]]);
  // Цена каждой модели — своя, за свои дни
  assert.equal(plan.total, 7 * 700 + 3 * 500);
  assert.equal(plan.deposit, 3000);
  assert.deepEqual(comboSwaps(plan), [{ day: day(8), fromPlate: '7001', toPlate: '7002', fromModel: 'Honda ADV 350', toModel: 'Honda PCX 160' }]);
  assert.equal(comboPlates(JSON.stringify(plan)), '7001, 7002');
});

test('занята в середине — не больше одной замены: своя модель до занятых дней, дальше подмена до конца', () => {
  const g = grid([
    { plate: '7101', model: 'Honda ADV 350', type: 'scooter', busy: [busy(4, 6)] },
    { plate: '7102', model: 'Honda PCX 160', type: 'scooter' }
  ]);
  const plan = planFrom(g, 'Honda ADV 350', FROM, day(9));
  assert.equal(COMBO_MAX_SWAPS, 1, 'решение владельца 02.01.2027');
  assert.equal(plan.swaps, 1);
  assert.deepEqual(plan.segments.map((s) => [s.from, s.to, s.plate]), [[day(1), day(3), '7101'], [day(4), day(9), '7102']]);
  assert.equal(plan.wantedDays, 3);
  assert.equal(plan.total, null, 'нет цены — итог не обещаем');
  // Подмены на весь остаток нет, собрать можно только двумя заменами — комбо не предлагаем
  const two = grid([
    { plate: '7111', model: 'Honda ADV 350', type: 'scooter', busy: [busy(4, 6)] },
    { plate: '7112', model: 'Honda PCX 160', type: 'scooter', busy: [busy(1, 3), busy(7, 9)] }
  ]);
  assert.equal(planFrom(two, 'Honda ADV 350', FROM, day(9)), null);
});

test('две машины одной модели закрывают весь срок — замена на такую же', () => {
  const g = grid([
    { plate: '7201', model: 'Honda ADV 350', type: 'scooter', busy: [busy(6, 20)] },
    { plate: '7202', model: 'Honda ADV 350', type: 'scooter', busy: [busy(1, 5)] },
    { plate: '7203', model: 'Honda PCX 160', type: 'scooter' }
  ]);
  const plan = planFrom(g, 'Honda ADV 350', FROM, day(10));
  assert.equal(plan.sameModel, true);
  assert.equal(plan.wantedDays, 10);
  assert.deepEqual(plan.segments.map((s) => s.plate), ['7201', '7202']);
});

test('комбо не нужно или невозможно: свободна весь срок, меньше трети, меньше 3 дней, нет подмены', () => {
  const free = grid([{ plate: '7301', model: 'Honda ADV 350', type: 'scooter' }, { plate: '7302', model: 'Honda PCX 160', type: 'scooter' }]);
  assert.equal(planFrom(free, 'Honda ADV 350', FROM, day(10)), null);
  const third = grid([{ plate: '7311', model: 'Honda ADV 350', type: 'scooter', busy: [busy(4, 12)] }, { plate: '7312', model: 'Honda PCX 160', type: 'scooter' }]);
  assert.equal(planFrom(third, 'Honda ADV 350', FROM, day(12)), null, '3 из 12 дней — меньше трети');
  assert.ok(planFrom(third, 'Honda ADV 350', FROM, day(9)), '3 из 9 — ровно треть');
  const short = grid([{ plate: '7321', model: 'Honda ADV 350', type: 'scooter', busy: [busy(2, 2)] }, { plate: '7322', model: 'Honda PCX 160', type: 'scooter' }]);
  assert.equal(planFrom(short, 'Honda ADV 350', FROM, day(2)), null, '2 дня — комбо только от 3');
  const none = grid([{ plate: '7331', model: 'Honda ADV 350', type: 'scooter', busy: [busy(8, 10)] }, { plate: '7332', model: 'Honda PCX 160', type: 'scooter', busy: [busy(1, 10)] }]);
  assert.equal(planFrom(none, 'Honda ADV 350', FROM, day(10)), null);
});

test('машины — по числу мест: 7-местную меняем только на 7-местную и больше', () => {
  assert.equal(seatsOf('Toyota Fortuner'), 7);
  assert.equal(seatsOf('Honda City'), 5);
  assert.equal(seatsOf('Hyundai Staria'), 11);
  const g = grid([
    { plate: '7401', model: 'Toyota Fortuner', type: 'car', busy: [busy(5, 9)] },
    { plate: '7402', model: 'Honda City', type: 'car' },
    { plate: '7403', model: 'Mitsubishi Xpander', type: 'car' }
  ]);
  const plan = planFrom(g, 'Toyota Fortuner', FROM, day(8));
  assert.equal(plan.segments[1].plate, '7403');
  const only5 = grid([{ plate: '7411', model: 'Toyota Fortuner', type: 'car', busy: [busy(5, 9)] }, { plate: '7412', model: 'Honda City', type: 'car' }]);
  assert.equal(planFrom(only5, 'Toyota Fortuner', FROM, day(8)), null);
  // 5-местную можно заменить и на 7-местную, класс ниже тоже можно
  const fives = grid([{ plate: '7421', model: 'Honda City', type: 'car', busy: [busy(5, 9)] }, { plate: '7422', model: 'Toyota Fortuner', type: 'car' }]);
  assert.equal(planFrom(fives, 'Honda City', FROM, day(8)).segments[1].plate, '7422');
});

test('машины: из подходящих по местам сначала самая дешёвая; при равной цене — то же число мест', () => {
  const sevens = grid([
    { plate: '7431', model: 'Toyota Veloz', type: 'car', busy: [busy(1, 8)] },
    { plate: '7432', model: 'Ford Everest Titanium', type: 'car' },
    { plate: '7433', model: 'Mitsubishi Xpander', type: 'car' },
    { plate: '7434', model: 'Honda City', type: 'car' }
  ], { prices: { 'Toyota Veloz': 2280, 'Ford Everest Titanium': 2500, 'Mitsubishi Xpander': 1500, 'Honda City': 900 } });
  const plan = planFrom(sevens, 'Toyota Veloz', FROM, day(13));
  assert.equal(plan.segments[0].plate, '7433', 'Xpander дешевле Everest (хотя Everest ближе по цене); 5-местная City не подходит');
  assert.equal(plan.total, 8 * 1500 + 5 * 2280);
  const fives = grid([
    { plate: '7441', model: 'Honda City', type: 'car', busy: [busy(5, 9)] },
    { plate: '7442', model: 'Toyota Fortuner', type: 'car' },
    { plate: '7443', model: 'Toyota Yaris', type: 'car' },
    { plate: '7444', model: 'Mazda 2', type: 'car' }
  ], { prices: { 'Honda City': 1200, 'Toyota Fortuner': 900, 'Toyota Yaris': 900, 'Mazda 2': 1000 } });
  assert.equal(planFrom(fives, 'Honda City', FROM, day(8)).segments[1].plate, '7443', 'цена равна — 5-местная раньше 7-местной');
});

test('байки: сначала того же типа и ближе по цене, нет таких — хоть скутер вместо Харлея', () => {
  const g = grid([
    { plate: '7501', model: 'Harley-Davidson Sportster S', type: 'motorcycle', busy: [busy(6, 9)] },
    { plate: '7502', model: 'Honda Click 160', type: 'scooter' },
    { plate: '7503', model: 'Triumph Bonneville', type: 'motorcycle' },
    { plate: '7504', model: 'Honda CB500', type: 'motorcycle' }
  ], { prices: { 'Harley-Davidson Sportster S': 3500, 'Honda Click 160': 300, 'Triumph Bonneville': 3000, 'Honda CB500': 1500 } });
  assert.equal(planFrom(g, 'Harley', FROM, day(9)).segments[1].plate, '7503', 'имя неточное — находим модель; замена — мотоцикл с ближайшей ценой');
  const onlyScooter = grid([
    { plate: '7511', model: 'Harley-Davidson Sportster S', type: 'motorcycle', busy: [busy(6, 9)] },
    { plate: '7512', model: 'Honda Click 160', type: 'scooter' }
  ]);
  assert.equal(planFrom(onlyScooter, 'Harley-Davidson Sportster S', FROM, day(9)).segments[1].model, 'Honda Click 160');
});

test('занятая бронью подмена не годится — берём другую (заявки машину не держат, только брони)', () => {
  const g = grid([
    { plate: '7601', model: 'Honda ADV 350', type: 'scooter', busy: [busy(7, 9)] },
    { plate: '7602', model: 'Honda PCX 160', type: 'scooter', busy: [busy(8, 8)] },
    { plate: '7603', model: 'Yamaha NMAX', type: 'scooter' }
  ]);
  assert.equal(planFrom(g, 'Honda ADV 350', FROM, day(9)).segments[1].plate, '7603');
});
