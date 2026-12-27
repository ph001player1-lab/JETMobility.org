// Долг клиента считается по каждой аренде (решение владельца 27.12): чужая оплата его не закрывает,
// частичная — уменьшает, а остаток, внесённый позже в портале, — закрывает. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const { findDebts } = await import('../src/debts.js');

const NOW = Date.parse('2026-12-27T05:00:00Z');
const A = '+66 80 000 0001';
const B = '+7 900 000-00-02';
let n = 0;
const rep = (day, kind, m, contact = null, extra = {}) => ({
  row: { id: `r${++n}`, ts: `${day}T05:00:00.000Z`, at: Date.parse(`${day}T05:00:00Z`), kind, text: '', data: JSON.stringify({ fields: contact ? { contact } : {} }), ...extra },
  m: { debt: 0, moneyIn: 0, revenue: 0, deposit: 0, from: null, to: null, ...m, plates: (m.plates || ['8801']).map((plate) => ({ plate })) }
});
const rent = (over = {}) => rep('2026-12-01', 'issue', { debt: 7000, moneyIn: 2000, revenue: 9000, from: '2026-12-01', to: '2026-12-10', ...over }, A);
const portal = (day, sum, plate = '8801') => rep(day, 'payment', { moneyIn: sum, plates: [plate] }, null, { portal: true });
const debts = (...rows) => findDebts(rows, NOW, () => 'Test').map((d) => [d.plates[0], d.amount]);

test('деньги следующего клиента чужой долг не закрывают', () => {
  assert.deepEqual(debts(rent(), rep('2026-12-12', 'issue', { moneyIn: 9000, revenue: 9000, from: '2026-12-12', to: '2026-12-20' }, B)), [['8801', 7000]]);
});

test('остаток заплачен во время аренды или при возврате — долга нет, даже с телефоном второго водителя', () => {
  assert.deepEqual(debts(rent(), rep('2026-12-05', 'payment', { moneyIn: 7000 }, A)), []);
  assert.deepEqual(debts(rent(), rep('2026-12-10', 'return', { moneyIn: 7000 }, B)), []);
  assert.deepEqual(debts(rent(), portal('2026-12-06', 7000)), []);
});

test('заплатил часть — в списке остаток', () => {
  assert.deepEqual(debts(rent(), rep('2026-12-05', 'payment', { moneyIn: 3000 }, A)), [['8801', 4000]]);
});

test('машина уже у другого: ровно сумма долга через портал закрывает старый долг, другая сумма — нет', () => {
  const next = () => rep('2026-12-12', 'issue', { moneyIn: 9000, revenue: 9000, from: '2026-12-12', to: '2026-12-20' }, B);
  assert.deepEqual(debts(rent(), next(), portal('2026-12-20', 7000)), []);
  assert.deepEqual(debts(rent(), next(), portal('2026-12-20', 1500)), [['8801', 7000]]);
});

test('пересел на другую машину — долг едет с клиентом', () => {
  const swap = rep('2026-12-04', 'changed', { plates: ['8802'], fromPlates: ['8801'] }, A);
  assert.deepEqual(debts(rent(), swap, rep('2026-12-08', 'payment', { moneyIn: 7000, plates: ['8802'] }, A)), []);
});

test('аренда кончилась, залог не взяли — залог уже не долг', () => {
  assert.deepEqual(debts(rent({ debt: 5000, moneyIn: 9000, deposit: 5000, revenue: 0 }), rep('2026-12-10', 'return', {}, A)), []);
});

test('мелочь до 100 бат и долги старше трёх месяцев не показываем', () => {
  assert.deepEqual(debts(rent({ debt: 80 })), []);
  assert.deepEqual(debts(rep('2026-09-01', 'issue', { debt: 7000, to: '2026-09-10' }, A)), []);
});
