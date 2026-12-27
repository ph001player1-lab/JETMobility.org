// Честная сверка денег закончившейся аренды (решение владельца 24.12): деньги соседнего клиента не берём, до первого
// отчёта бухгалтера не сверяем, рубли и валюта — допуск на курс, залог в одной строке с арендой не разбираем,
// две аренды одного клиента одной суммой — вместе; один раз спросили — второй раз не спрашиваем. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/opsRegistry.js');
const { moneyCheckOf, askedBefore, fits } = await import('../src/moneyCheck.js');

const FIRST = '2026-12-01';
/** Отчёты бухгалтера: { день: [[номер, сумма, текст, { prepaid, foreign }]] }; дни без строк — отчёт есть, машины нет */
function book(days) {
  const acc = new Map();
  for (let d = 1; d <= 28; d++) acc.set(`2026-12-${String(d).padStart(2, '0')}`, { plates: new Map() });
  for (const [day, list] of Object.entries(days)) {
    const plates = acc.get(day).plates;
    for (const [plate, thb, text = 'Rent', x = {}] of list) {
      if (!plates.has(plate)) plates.set(plate, { plate, sums: [] });
      plates.get(plate).sums.push({ thb, text, ...x });
    }
  }
  return acc;
}
let n = 0;
const rental = (plate, fromDay, toDay, received, x = {}) => ({ key: `k${++n}`, plate, fromDay, toDay, received, charged: received, client: `Client ${n}`,
  expected: { src: 'group', thb: received }, payDays: [fromDay], ...x });
const check = (r, acc, rows = [r]) => moneyCheckOf(r, acc, { rows, first: FIRST });

test('сходится — вопроса нет; не сходится — цифры и строки бухгалтера', () => {
  const r = rental('9001', '2026-12-05', '2026-12-08', 5000);
  assert.equal(check(r, book({ '2026-12-05': [['9001', 5000]] })), null);
  const m = check(r, book({ '2026-12-05': [['9001', 3000]] }));
  assert.deepEqual(m.diffs, ['acc_portal']);
  assert.equal(m.acc, 3000);
  assert.deepEqual(m.accDays, [{ day: '2026-12-05', thb: 3000 }]);
});

test('деньги соседнего клиента той же машины не берём: день стыка и предоплата следующей брони', () => {
  const a = rental('9002', '2026-12-05', '2026-12-08', 5000);
  const b = rental('9002', '2026-12-08', '2026-12-12', 7000);
  const acc = book({ '2026-12-05': [['9002', 5000]], '2026-12-07': [['9002', 2000, 'Booking', { prepaid: true }]], '2026-12-08': [['9002', 7000]] });
  assert.equal(check(a, acc, [a, b]), null);
  assert.equal(check(b, acc, [a, b]), null);
});

test('аренда началась раньше первого отчёта бухгалтера — сверять не с чем', () => {
  const r = rental('9003', '2026-11-20', '2026-12-06', 9000);
  assert.equal(check(r, book({ '2026-12-06': [['9003', 500, 'Pickup']] })), null);
});

test('курс: рубли — до 15 %, доллары — до 3 %, баты — 1 %', () => {
  const r = rental('9004', '2026-12-05', '2026-12-08', 10000);
  assert.equal(check(r, book({ '2026-12-05': [['9004', 11200, 'Rent 28,000 Rub', { foreign: true }]] })), null);
  assert.equal(check(r, book({ '2026-12-05': [['9004', 10250, 'Rent 310 usdt', { foreign: true }]] })), null);
  assert.ok(check(r, book({ '2026-12-05': [['9004', 11200, 'Rent']] })), 'в батах 1 200 ฿ разницы — вопрос');
  assert.ok(fits(5000, 5090) && !fits(5000, 5200));
});

test('залог и аренда одной строкой — не разделить, не спрашиваем; строка-итог — не ещё одна оплата', () => {
  const r = rental('9005', '2026-12-05', '2026-12-08', 6500);
  assert.equal(check(r, book({ '2026-12-05': [['9005', 15500, 'Rent 6,500 + Deposit 9,000']] })), null);
  assert.equal(check(r, book({ '2026-12-05': [['9005', 6000, 'Rent'], ['9005', 500, 'Delivery'], ['9005', 6500, 'Transferred']] })), null);
});

test('клиент заплатил сразу за две свои аренды — сверяем вместе; чужая аренда — нет', () => {
  const a = rental('9006', '2026-12-05', '2026-12-08', 4000, { client: 'Same Client' });
  const b = rental('9006', '2026-12-11', '2026-12-14', 4400, { client: 'Same Client' });
  const acc = book({ '2026-12-05': [['9006', 8400, 'Rent x2']] });
  assert.equal(check(a, acc, [a, b]), null);
  assert.ok(check(a, acc, [a, { ...b, client: 'Another Client' }]));
});

test('договор, который портал сделал по отчёту группы, с этим отчётом не сверяем', () => {
  const r = rental('9007', '2026-12-05', '2026-12-08', 5000, { charged: 5500, expected: { src: 'contract', thb: 5000 }, contract: { fromGroup: true } });
  const acc = book({ '2026-12-05': [['9007', 5000]] });
  assert.equal(check(r, acc), null);
  assert.deepEqual(check({ ...r, contract: {} }, acc).diffs, ['contract_group']);
});

test('один раз спросили — больше не спрашиваем: курс сдвинул цифры, портал дошёл до верной суммы, ждём внесения', () => {
  const m = { contract: null, group: 5000, received: 3000, acc: 5000 };
  const q = (state, data, answer = null) => [{ key: 'old', state, answer, data: { ...m, ...data } }];
  assert.deepEqual(askedBefore(q('open', { acc: 5040 }), m), { live: 'old' });
  assert.equal(askedBefore(q('yes', {}, 'acc'), m), 'done');
  assert.equal(askedBefore(q('gone', {}), m), null, 'снятый сам вопрос не считается ответом');
  assert.equal(askedBefore(q('yes', { right: { src: 'acc', thb: 5000 } }, 'acc'), { ...m, received: 5000, acc: 4000 }), 'done');
  assert.equal(askedBefore(q('yes', { right: { src: 'acc', thb: 9000 }, need: { thb: 6000 } }, 'acc'), { ...m, received: 4000 }), 'done');
  assert.equal(askedBefore(q('yes', { right: { src: 'acc', thb: 9000 } }, 'acc'), { ...m, received: 20000, acc: 12000 }), null, 'цифры другие — спросить');
  // Портал после выкатки пересчитал доставку, бухгалтер ничего не меняла: второй раз её не спрашиваем; ушёл дальше от верной суммы — спросим
  const said = [{ key: 'old', state: 'yes', answer: 'contract', data: { contract: 14000, group: 10000, received: 15800, acc: 11000, right: { src: 'contract', thb: 14000 } } }];
  assert.equal(askedBefore(said, { contract: 14000, group: 15000, received: 15400, acc: 11010 }), 'done');
  assert.equal(askedBefore(said, { contract: 14000, group: 15000, received: 19000, acc: 11010 }), null);
});
