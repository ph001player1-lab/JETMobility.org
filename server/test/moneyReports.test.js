// Деньги из отчётов группы (решение владельца 24.12): «Left amount … (received …)» — оплата, а не долг; строки без
// двоеточия; «Rent + deliver + box» уже с доставкой и боксом. И разовый архив денежных заявок. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const { parseMessage } = await import('../src/journal/parse.js');
const { moneyOf } = await import('../src/finance.js');
const { archiveMoneyRequests484 } = await import('../src/oneOffFixes.js');

const RATES = { THB: 1, USD: 33, USDT: 33, EUR: 36 };
const TS = '2026-12-12T05:00:00.000Z';
function money(lines) {
  const text = ['Rented', 'Test Scooter #8801', 'From: 12.12.26', 'To: 18.12.26', '7 days', ...lines].join('\n');
  const p = parseMessage(text, new Date(TS));
  return moneyOf({ id: 'm1', ts: TS, at: Date.parse(TS), kind: p.kind, status: 'parsed', text, data: JSON.stringify({ fields: p.fields, plates: p.plates }) }, RATES);
}

test('остаток получен в своей строке — это приход, долга нет', () => {
  const m = money(['Rent: 9,000 thb', 'Delivery: 500 thb', 'Booking received: 2,000 thb', 'Left amount: 7,500 thb (received in cash by @66800000001)']);
  assert.equal(m.debt, 0);
  assert.equal(m.leftPaid, 7500);
  assert.equal(m.moneyIn, 9500);
  assert.equal(m.revenue, 9500);
});

test('остаток ещё не получен — по-прежнему долг', () => {
  for (const note of ['to be received at delivery', 'will be paid tomorrow', 'not received yet', 'to collect']) {
    const m = money(['Rent: 9,000 thb', 'Received: 2,000 thb cash', `Left amount: 7,000 thb (${note})`]);
    assert.equal(m.debt, 7000, note);
    assert.equal(m.moneyIn, 2000, note);
  }
});

test('тот же остаток ещё раз строкой «Received» — не два прихода', () => {
  const m = money(['Rent: 9,000 thb', 'Left amount: 7,000 thb (paid)', 'Received: 7,000 thb cash']);
  assert.equal(m.moneyIn, 7000);
  assert.equal(m.debt, 0);
});

test('строка без двоеточия «Received 9,000 thb (cash)» — приход', () => {
  assert.equal(money(['Rent: 9,000 thb', 'Received 9,000 thb (cash)']).moneyIn, 9000);
});

test('«Rent + delivery» — остаток меньше цены аренды: доставка в аренду не входит, она в выручке (решение 27.12)', () => {
  // Выдача 02.12: аренда 14 170 ฿, доставка 800 ฿, предоплата была, остаток — «Rent + delivery: 304 usd»
  const m = money(['1,090 thb per day', 'Rent: 14,170 thb', 'Deposit: 15,000 thb/ 500 usd', 'Delivery: 800 thb', 'Booking received: 13,750 rub transferred (5,000 thb)',
    'Left amount: 9,970 thb + deposit', 'Received: 804 usd (in cash by @66800000001)', 'Rent + delivery: 304 usd', 'Deposit: 500 usd']);
  assert.equal(m.revenue, 14970);
  // Без отдельной цены аренды «Rent + delivery» — это и есть аренда с доставкой: второй раз доставку не прибавляем
  assert.equal(money(['Delivery: 500 thb', 'Rent + delivery: 6,450 thb', 'Received: 6,450 thb cash']).revenue, 6450);
  // Сумма с доставкой больше аренды — доставка уже внутри
  assert.equal(money(['Rent: 5,950 thb', 'Delivery: 500 thb', 'Rent + delivery: 6,450 thb', 'Received: 6,450 thb cash']).revenue, 6450);
});

test('«Rent + deliver + box» — доставка и бокс уже внутри, второй раз не прибавляются', () => {
  const m = money(['Rent: 5,000 thb', 'Delivery: 500 thb', 'Box: 300 thb', 'Rent + delivery + box: 5,800 thb', 'Received: 5,800 thb cash']);
  assert.equal(m.revenue, 5800);
  assert.equal(money(['Rent: 5,000 thb', 'Delivery: 500 thb', 'Received: 5,500 thb cash']).revenue, 5500);
});

test('обещанные деньги брони — не приход: «will pay in cash», «to collect», «No booking payments received»', () => {
  const book = (lines) => {
    const text = ['Booking & delivery', 'Test Scooter #8801', 'From: 15.12.26', 'To: 18.12.26', '4 days', 'Rent: 9,000 thb', ...lines].join('\n');
    const p = parseMessage(text, new Date(TS));
    assert.equal(p.kind, 'booking', text);
    return moneyOf({ id: 'b1', ts: TS, at: Date.parse(TS), kind: p.kind, status: 'parsed', text, data: JSON.stringify({ fields: p.fields, plates: p.plates }) }, RATES);
  };
  for (const lines of [['Total: 9,500 thb + 200 usd (customer will pay in cash)'], ['Total: 9,500 thb (to collect, client will pay in cash)'],
    ['Total: 300 usdt (will transfer when we deliver the car)'], ['Total: 9,500 thb (by transfer) + 200 usd (in cash)', 'No booking payments received.'],
    ['Total: 9,500 thb in cash', '(customer will pay at delivery)']]) {
    const m = book(lines);
    assert.equal(m.moneyIn, 0, lines[0]);
    assert.equal(m.cashIn, 0, lines[0]);
  }
  // Уже пришли — приход, как раньше
  assert.equal(book(['Total: 9,500 thb (already received)', 'No need to collect any payments from the customer.']).moneyIn, 9500);
  assert.equal(book(['Total: 9,500 thb (transferred to Test bank)', 'All payments received, no need to collect cash from customer']).moneyIn, 9500);
  // Предоплата пришла, остальное обещано — только предоплата
  assert.equal(book(['Total: 9,500 thb (customer will pay in cash)', 'Booking received: 1,000 thb in cash', 'Left amount: 8,500 thb (to collect)']).moneyIn, 1000);
});

test('разово: денежные заявки — в архив, выплаты агентам и другие заявки не тронуты; второй раз не выполняется', async () => {
  const add = (title, stage = 'new') => Number(db.raw.prepare(`INSERT INTO internal_requests (created_at, created_by_email, title, stage, updated_at)
    VALUES (?, 'boss@test', ?, ?, ?)`).run(TS, title, stage, TS).lastInsertRowid);
  const a = add('💰 Деньги по аренде Test Scooter #8801 01.12–05.12: верно — отчёт бухгалтера');
  const done = add('💰 Деньги по аренде Test Car #8802 01.12–05.12: верно — портал', 'done');
  const pay = add('💸 Выплата агенту Test Agent');
  const row = (id) => db.raw.prepare('SELECT * FROM internal_requests WHERE id = ?').get(id);
  await archiveMoneyRequests484();
  assert.ok(row(a).archived_at);
  assert.equal(row(done).archived_at, null, 'сделанная остаётся как была');
  assert.equal(row(pay).archived_at, null);
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM internal_notes WHERE task_id = ? AND kind = 'archive'").get(a).n, 1);
  const late = add('💰 Деньги по аренде Test Scooter #8803 06.12–07.12: верно — группа');
  await archiveMoneyRequests484();
  assert.equal(row(late).archived_at, null);
});
