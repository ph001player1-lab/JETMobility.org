// Цены: разбор прайса, ступени по длине аренды, сезоны (в том числе через Новый год), итог за даты
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePrice, parseDayMonth, plateFromName, hasTypo, tierIndex, buildPricing, seasonFor, quotePlate, quoteDetail } from '../src/pricing.js';

test('parsePrice: пробелы, запятые, знак бата', () => {
  assert.equal(parsePrice('1 200'), 1200);
  assert.equal(parsePrice('1200,00'), 1200);
  assert.equal(parsePrice('฿1,200'), 1200);
  assert.equal(parsePrice('1.200,50'), 1201);
  assert.equal(parsePrice(''), null);
  assert.equal(parsePrice('0'), null);
  assert.equal(parsePrice('abc'), null);
});

test('parseDayMonth: дд.мм, дд.мм.гггг, ISO', () => {
  assert.equal(parseDayMonth('20.12'), '12-20');
  assert.equal(parseDayMonth('5.1.2026'), '01-05');
  assert.equal(parseDayMonth('2026-12-20'), '12-20');
  assert.equal(parseDayMonth('потом'), null);
});

test('plateFromName: госномер из последних скобок', () => {
  assert.equal(plateFromName('HONDA ADV 350 cc (1124)'), '1124');
  assert.equal(plateFromName('Honda Click'), null);
});

test('tierIndex: ступени 1–2 / 3–6 / 7–13 / 14–27 / 28+', () => {
  assert.deepEqual([1, 2, 3, 6, 7, 13, 14, 27, 28, 90].map(tierIndex), [0, 0, 1, 1, 2, 2, 3, 3, 4, 4]);
});

test('hasTypo: цена за день растёт с длиной аренды или падает больше чем втрое', () => {
  assert.equal(hasTypo([300, 280, 250, 220, 200]), false);
  assert.equal(hasTypo([300, 320, 250, 220, 200]), true);
  assert.equal(hasTypo([300, 80, 70, 60, 50]), true);
  assert.equal(hasTypo([300, null, 250, null, 200]), false);
});

// Низкий сезон весь год, кроме высокого 20.12–20.01 (через Новый год)
const pricing = buildPricing([
  { 'Сезон': 'Низкий', 'Лист с ценами': 'Прайс Низкий', 'С (дд.мм)': '21.01', 'По (дд.мм)': '19.12', 'Цены проверены': 'Да' },
  { 'Сезон': 'Высокий', 'Лист с ценами': 'Прайс Высокий', 'С (дд.мм)': '20.12', 'По (дд.мм)': '20.01', 'Цены проверены': 'да' },
  { 'Сезон': 'Без листа', 'Лист с ценами': '', 'С (дд.мм)': '01.01', 'По (дд.мм)': '02.01' }
], new Map([
  ['Прайс Низкий', [
    ['1', 'Honda Click (1124)', '300', '280', '250', '220', '200', '3000', '5'],
    ['2', 'Yamaha NMAX (2233)', '400', '450', '350', '300', '250', '4000', '5']
  ]],
  ['Прайс Высокий', [
    ['1', 'Honda Click (1124)', '400', '380', '350', '320', '300', '3000', '5']
  ]]
]));

test('buildPricing: строки без листа пропускаются, опечатка в ценах помечается', () => {
  assert.equal(pricing.seasons.length, 2);
  assert.equal(pricing.prices.get('Прайс Низкий').get('2233').suspicious, true);
  assert.equal(pricing.prices.get('Прайс Низкий').get('1124').deposit, 3000);
});

test('seasonFor: сезон через Новый год', () => {
  assert.equal(seasonFor(pricing, '2026-12-25').name, 'Высокий');
  assert.equal(seasonFor(pricing, '2027-01-10').name, 'Высокий');
  assert.equal(seasonFor(pricing, '2027-01-21').name, 'Низкий');
  assert.equal(seasonFor(pricing, '2026-12-19').name, 'Низкий');
});

test('quotePlate: один день, ступень по длине, залог', () => {
  assert.deepEqual(quotePlate(pricing, '1124', '2026-06-10', '2026-06-10'), { perDay: 300, total: 300, deposit: 3000 });
  assert.deepEqual(quotePlate(pricing, '1124', '2026-06-10', '2026-06-12'), { perDay: 280, total: 840, deposit: 3000 });
  assert.equal(quotePlate(pricing, '1124', '2026-06-01', '2026-06-28').total, 28 * 200);
});

test('quotePlate: аренда на стыке сезонов — каждый день по своему сезону, ступень по всей длине', () => {
  // 18 и 19 декабря — низкий (280), 20–22 — высокий (380); 5 дней — ступень 3–6
  assert.deepEqual(quotePlate(pricing, '1124', '2026-12-18', '2026-12-22'), { perDay: 340, total: 1700, deposit: 3000 });
});

test('quoteDetail: разбивка по сезонам для калькулятора', () => {
  const q = quoteDetail(pricing, '1124', '2026-12-18', '2026-12-22');
  assert.equal(q.days, 5);
  assert.equal(q.tier, 1);
  assert.equal(q.total, 1700);
  assert.equal(q.deposit, 3000);
  assert.deepEqual(q.parts.map((p) => [p.season, p.from, p.to, p.days, p.price, p.sum]), [
    ['Низкий', '2026-12-18', '2026-12-19', 2, 280, 560],
    ['Высокий', '2026-12-20', '2026-12-22', 3, 380, 1140]
  ]);
  assert.equal(quoteDetail(pricing, '2233', '2026-06-10', '2026-06-12'), null);
});

test('quotePlate: нет точной цены — null (клиенту «от», сумму назовёт менеджер)', () => {
  assert.equal(quotePlate(pricing, '2233', '2026-06-10', '2026-06-12'), null, 'опечатка в строке');
  assert.equal(quotePlate(pricing, '9999', '2026-06-10', '2026-06-12'), null, 'нет такой техники');
  assert.equal(quotePlate(pricing, '1124', '2026-06-12', '2026-06-10'), null, 'даты наоборот');
  const unverified = buildPricing([{ 'Сезон': 'Низкий', 'Лист с ценами': 'Прайс Низкий', 'С (дд.мм)': '01.01', 'По (дд.мм)': '31.12', 'Цены проверены': '' }],
    new Map([['Прайс Низкий', [['1', 'Honda Click (1124)', '300', '280', '250', '220', '200', '3000', '5']]]]));
  assert.equal(quotePlate(unverified, '1124', '2026-06-10', '2026-06-12'), null, 'сезон не проверен');
});
