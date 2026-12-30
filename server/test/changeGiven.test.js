// Сдача клиенту — не расход (решение владельца 30.12). Клиент дал 1 000 $, приход записан 973 $ — уже без сдачи, а 910 ฿
// сдачи записаны ещё и расходом: прибыль дня выходила меньше. Настоящий расход («Change tire», «Change in company») остаётся.
// Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const ch = await import('../src/changeGiven.js');
const fin = await import('../src/finance.js');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const at = (day, hm = '10:00') => new Date(Date.parse(`${day}T${hm}:00+07:00`)).toISOString();
db.setSetting('fx_rates', JSON.stringify({ fetchedAt: new Date().toISOString(), rates: { THB: 1, USD: 33, EUR: 36 } }));
const NOW = Date.parse('2026-12-14T12:00:00+07:00');

function report(id, kind, ts, plate, money) {
  const data = { fields: { money: money.map(([key, t]) => ({ key, text: t, cash: /cash/i.test(t) })) }, plates: [{ plate, model: 'Test Scooter' }] };
  run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data) VALUES (?, 'test', ?, 'man@test', 'Test Manager', ?, ?, 'parsed', ?)",
    id, ts, `${kind} ${plate} cash`, kind, JSON.stringify(data));
}
function income(ts, amount, currency, plate, note, category = 'rent') {
  const thb = currency === 'THB' ? amount : currency === 'USD' ? amount * 33 : amount * 36;
  return Number(run(`INSERT INTO cash_moves (at, dir, kind, category, amount, currency, thb, method, plate, note, by_email, by_name)
    VALUES (?, 'in', 'income', ?, ?, ?, ?, 'cash', ?, ?, 'acc@test', 'Test Accountant')`, ts, category, amount, currency, thb, plate, note).lastInsertRowid);
}
function expense(day, thb, plate, note, category = 'other') {
  return Number(run(`INSERT INTO expenses (created_at, date, category, amount, currency, thb, method, plate, note, by_email, by_name)
    VALUES (?, ?, ?, ?, 'THB', ?, 'cash', ?, ?, 'acc@test', 'Test Accountant')`, at(day), day, category, thb, thb, plate, note).lastInsertRowid);
}
const kind = (id) => ch.changeOfExpense(db.raw.prepare('SELECT * FROM expenses WHERE id = ?').get(id));
const day = (d) => fin.financeReport({ from: d, to: d }, NOW);

test('слово «сдача» узнаётся с опечатками, на трёх языках и с русскими буквами среди латинских', () => {
  for (const t of ['Change', 'сhange', 'chnage', 'chang', 'Change for client', 'Change to customer 910 THB', 'change from 1000 USD', 'сдача', 'сдачя клиенту', 'Сдача с 1000 долларов', 'вернули сдачу', 'เงินทอน', 'เงินทอนให้ลูกค้า']) {
    assert.equal(ch.saysChange(t), true, t);
  }
  assert.equal(ch.saysChange('Test Scooter 9 · change', 'Test Scooter 9'), true, 'марка и модель рядом — можно');
});

test('замена, обмен, зарядка и всё, где есть ещё дело, — не сдача', () => {
  for (const t of ['change tire', 'Change oil', 'Changein company For Nic', 'change in company', 'exchange', 'exchange money at the bank', 'charge', 'charged battery', 'changed the bike', 'chance', 'дача', 'задача', 'сдали машину', 'замена резины', 'เปลี่ยนยาง', '']) {
    assert.equal(ch.saysChange(t), false, t);
  }
});

// 8501: клиент дал 1 000 $, записано 973 $ (уже без сдачи), сдача 910 ฿ — отдельным расходом
income(at('2026-12-08'), 973, 'USD', '8501', 'Received 1000 USD change 910 THB');
const e1 = expense('2026-12-08', 910, '8501', 'сhange');
// 8502: приход записан целиком — 1 000 $, отчёта группы нет: сдача вычитается расходом, иначе прибыль выйдет больше
income(at('2026-12-09'), 1000, 'USD', '8502', 'Received 1000 USD');
const e2 = expense('2026-12-09', 910, '8502', 'change');
// 8503: клиент дал 400 €, а выручка — цена из отчёта о продлении: сдача на неё не влияет
report('c3', 'extension', at('2026-12-10', '15:00'), '8503', [['extension', 'Extension: 13 000 THB']]);
income(at('2026-12-10', '14:00'), 400, 'EUR', '8503', 'Received 400 EUR', 'extension');
const e3 = expense('2026-12-10', 1400, '8503', 'Change');
// Настоящие расходы рядом
const e4 = expense('2026-12-08', 1500, '8501', 'change tire');
const e5 = expense('2026-12-08', 910, '8501', 'change', 'repair');
const e6 = expense('2026-12-08', 910, null, 'Change in company for staff');

test('два признака: слово и приход, записанный без сдачи (или цена из отчёта)', () => {
  assert.equal(kind(e1), 'net');
  assert.equal(kind(e2), null, 'приход целиком — расход верный');
  assert.equal(kind(e3), 'price');
  assert.deepEqual([kind(e4), kind(e5), kind(e6)], [null, null, null]);
});

test('другая машина, другой день и другая сумма — расход остаётся', () => {
  assert.equal(kind(expense('2026-12-08', 910, '8509', 'change')), null);
  assert.equal(kind(expense('2026-12-11', 910, '8501', 'change')), null);
  assert.equal(kind(expense('2026-12-08', 5000, '8501', 'change')), null, 'с 1 000 $ при приходе 973 $ пять тысяч не сдать');
});

test('«Финансы»: сдача видна отдельной строкой, а прибыль дня её не вычитает', async () => {
  const r = await day('2026-12-08');
  const cat = (k) => [...r.expenses.categories, ...r.expenses.notOperating].find((c) => c.key === k);
  assert.equal(cat('change')?.sum, 910);
  assert.ok(r.expenses.notOperating.some((c) => c.key === 'change'));
  // шина 1 500, «ремонт · change» 910, «в компанию» 910, а с пятью тысячами и чужой машиной — из проверки выше
  assert.equal(r.expenses.total, 1500 + 910 + 910 + 910 + 5000);
  assert.equal((await day('2026-12-09')).expenses.total, 910);
});

test('строка расхода в отчёте бухгалтера: та же сдача', () => {
  assert.equal(ch.changeOfReport({ category: 'Other', plate: '8501', text: 'Test Scooter (8501) · сhange' }, '2026-12-08', 910), 'net');
  assert.equal(ch.changeOfReport({ category: 'Repair', plate: '8501', text: 'Test Scooter (8501) · change' }, '2026-12-08', 910), null);
  assert.equal(ch.changeOfReport({ category: 'Other', plate: '8501', text: 'Test Scooter (8501) · change tire' }, '2026-12-08', 910), null);
});
