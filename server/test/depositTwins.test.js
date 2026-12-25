// Взятый залог, который бухгалтер записала частями: отчёт группы о выдаче двух машин — один, а у неё запись
// на каждую машину и валюту. Считаем один раз, по отчёту группы. Не склеиваются: далёкий день, чужая машина,
// лишняя запись сверх залога, другая сумма при одной машине. «Это разные деньги» действует. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/access.js');
const tw = await import('../src/moneyTwins.js');
const fin = await import('../src/finance.js');
const close = await import('../src/finClose.js');
const pay = await import('../src/vehiclePay.js');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const at = (day, hm = '10:00') => new Date(Date.parse(`${day}T${hm}:00+07:00`)).toISOString();
const NOW = Date.parse('2026-12-20T12:00:00+07:00');
db.setSetting('fx_rates', JSON.stringify({ fetchedAt: new Date().toISOString(), rates: { THB: 1, USD: 33, EUR: 36, RUB: 0.4 } }));

/** Отчёт о выдаче: money — [[ключ, текст]] */
function issue(id, ts, plates, money) {
  const list = plates.map((plate) => ({ plate, role: 'main' }));
  const data = { fields: { money: money.map(([key, text]) => ({ key, text, cash: /cash/i.test(text) })) }, plates: list };
  run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data) VALUES (?, 'test', ?, 'man@test', 'Test Manager', ?, 'issue', 'ok', ?)",
    id, ts, `Rented ${id}\n${money.map((x) => x[1]).join('\n')}`, JSON.stringify(data));
  for (const p of list) run('INSERT INTO wa_message_plates (message_id, plate, role) VALUES (?, ?, ?)', id, p.plate, p.role);
}
/** Приход, который внесла бухгалтер */
const income = (ts, plate, amount, currency = 'THB', thb = amount, category = 'deposit') =>
  Number(run(`INSERT INTO cash_moves (at, dir, kind, category, amount, currency, thb, method, plate, note, by_email, by_name)
    VALUES (?, 'in', 'income', ?, ?, ?, ?, 'cash', ?, NULL, 'acc@test', 'Test Accountant')`, ts, category, amount, currency, thb, plate).lastInsertRowid);
const pair = (id) => tw.twinMap().byPortal.get(id)?.groupId || null;
const day = (d) => fin.moneyByDay({ from: d, to: d }, NOW)[0];

// 01: две машины, две валюты; бухгалтер записала меньше долларов, чем в отчёте (200 + 200 вместо 500), курс другой
issue('i1', at('2026-12-01', '18:00'), ['7201', '7202'], [['rent', 'Rent: 6,500 thb (*2 bikes)'], ['deposit', 'Deposit: 500 usd + 40,000 rub'], ['received', 'Received: 6,500 thb + 500 usd + 40,000 rub (all in cash)']]);
const p1 = [['7201', 200, 'USD', 6700], ['7201', 20000, 'RUB', 8100], ['7202', 200, 'USD', 6700], ['7202', 20000, 'RUB', 8100]]
  .map(([plate, amount, cur, thb], i) => income(at('2026-12-01', `14:0${i}`), plate, amount, cur, thb));
const r1 = ['7201', '7202'].map((plate, i) => income(at('2026-12-01', `14:1${i}`), plate, 3250, 'THB', 3250, 'rent'));
// Аренду, разделённую на две машины, склеивает Аналитик (nearTwins → twin_sum)
for (const id of r1) tw.linkTwin(id, 'i1', 'rent', 'analyst', 'Аналитик');
// 03: две машины, залог в батах поровну; третья запись — сверх залога
issue('i2', at('2026-12-03', '12:00'), ['7203', '7204'], [['rent', 'Rent: 4,000 thb'], ['deposit', 'Deposit: 20,000 thb'], ['received', 'Received: 24,000 thb in cash']]);
const p2 = [income(at('2026-12-03', '13:00'), '7203', 10000), income(at('2026-12-03', '13:01'), '7204', 10000)];
const extra = income(at('2026-12-03', '13:02'), '7204', 10000);
// 05: одна машина, залог в двух валютах — по записи на каждую
issue('i3', at('2026-12-05', '12:00'), ['7205'], [['rent', 'Rent: 3,000 thb'], ['deposit', 'Deposit: 300 usd + 5,000 thb'], ['received', 'Received: 8,000 thb + 300 usd in cash']]);
const p3 = [income(at('2026-12-05', '13:00'), '7205', 300, 'USD', 10100), income(at('2026-12-05', '13:01'), '7205', 5000)];
// 07: одна машина, у бухгалтера другая сумма — не склеиваем; и залог другой машины
issue('i4', at('2026-12-07', '12:00'), ['7206'], [['rent', 'Rent: 3,000 thb'], ['deposit', 'Deposit: 10,000 thb'], ['received', 'Received: 13,000 thb in cash']]);
const p4 = income(at('2026-12-07', '13:00'), '7206', 4000);
const other = income(at('2026-12-03', '13:05'), '7207', 10000);
// 09 → 12: две машины, но записано через три дня
issue('i5', at('2026-12-09', '12:00'), ['7208', '7209'], [['rent', 'Rent: 4,000 thb'], ['deposit', 'Deposit: 20,000 thb'], ['received', 'Received: 24,000 thb in cash']]);
const late = income(at('2026-12-12', '13:00'), '7208', 10000);

test('залог двух машин в двух валютах: четыре записи бухгалтера — один залог, по отчёту группы', () => {
  for (const id of [...p1, ...r1]) assert.equal(pair(id), 'i1');
  const d = day('2026-12-01');
  assert.equal(d.depositsIn, 500 * 33 + 40000 * 0.4);
  assert.equal(d.revenue, 6500);
});

test('залог в батах на две машины: две записи подтверждают, третья — лишняя — остаётся отдельно', () => {
  assert.deepEqual([...p2, extra].map(pair).filter(Boolean), ['i2', 'i2']);
  assert.equal(day('2026-12-03').depositsIn, 20000 + 10000 + 10000); // отчёт + лишняя запись + другая машина (7207)
  assert.equal(pair(other), null);
});

test('одна машина, залог в двух валютах — две записи одного отчёта', () => {
  for (const id of p3) assert.equal(pair(id), 'i3');
  assert.equal(day('2026-12-05').depositsIn, 300 * 33 + 5000);
});

test('другая сумма при одной машине и запись через три дня не склеиваются', () => {
  assert.equal(pair(p4), null);
  assert.equal(pair(late), null);
  assert.equal(day('2026-12-07').depositsIn, 14000);
});

test('«Закрытие дня»: залог двух машин — у каждой свой, сумма одна', () => {
  const dep = close.dayClose('2026-12-01', { email: 'o@test', roleId: 'owner' }, NOW).deposits;
  assert.equal(dep.taken, 32500);
  assert.equal(dep.src.g.in, 32500);
});

test('деньги машины: запись бухгалтера — отметкой, в сумме — доля отчёта', () => {
  const items = pay.vehiclePayments({ id: -1, plate: '7201' });
  const counted = items.filter((x) => !x.twin?.counted);
  assert.deepEqual(counted.map((x) => x.src), ['group']);
  assert.equal(counted[0].thb, 32500 / 2 + 3250);
});

test('«Это разные деньги» снова считает запись отдельно, «Отменить» возвращает', () => {
  tw.splitTwin(p1[0], 'i1', 'Test Owner');
  assert.equal(pair(p1[0]), null);
  assert.equal(day('2026-12-01').depositsIn, 32500 + 6700);
  tw.clearTwin(p1[0], 'i1', true);
  assert.equal(pair(p1[0]), 'i1');
});
