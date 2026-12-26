// «Заменена»: бухгалтер внёс сумму заново, а старую строку убрал из Daily Report — старая запись не считается
// (правило replaced), остаётся в журнале «Финансов» и возвращается кнопкой «Отменить». Залог в долларах сверяется
// в долларах; залог, который по брони ещё только должны получить, ни с чем не сравнивается. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const tw = await import('../src/moneyTwins.js');
const fin = await import('../src/finance.js');
const rep = await import('../src/moneyReplaced.js');
const analyst = await import('../src/analyst.js');
const { moneyProposals } = await import('../src/analystMoney.js');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const get = (sql, ...args) => db.raw.prepare(sql).get(...args);
const at = (day, hm = '10:00') => new Date(Date.parse(`${day}T${hm}:00+07:00`)).toISOString();
db.setSetting('fx_rates', JSON.stringify({ fetchedAt: new Date().toISOString(), rates: { THB: 1, USD: 34, EUR: 36 } }));
db.setSetting('analyst.dry', '0');
run("INSERT INTO access_staff (name, email, role_id, created_at, updated_at) VALUES ('Test Accountant', 'acc@test', 'finance', ?, ?)", at('2026-12-01'), at('2026-12-01'));

function move(ts, thb, plate, category, { by = 'acc@test', amount = thb, currency = 'THB', opId = null } = {}) {
  return Number(run(`INSERT INTO cash_moves (at, dir, kind, category, amount, currency, thb, method, plate, by_email, by_name, op_id)
    VALUES (?, 'in', 'income', ?, ?, ?, ?, 'cash', ?, ?, 'Test Accountant', ?)`, ts, category, amount, currency, thb, plate, by, opId).lastInsertRowid);
}
function report(id, kind, ts, plate, money, text) {
  const data = { fields: { money: money.map(([key, t]) => ({ key, text: t, cash: /cash/i.test(t) })) }, plates: [{ plate, model: 'Test Scooter' }] };
  run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data) VALUES (?, 'test', ?, 'man@test', 'Test Manager', ?, ?, 'parsed', ?)",
    id, ts, text || `${kind} ${plate} cash`, kind, JSON.stringify(data));
}
/** Daily Report дня: refs — строки, skip — что бухгалтер убрал, hand — вписанное руками */
function daily(day, refs, skip, hand = []) {
  const lines = [...refs.map((r) => ({ text: 'x', amount: 1, currency: 'THB', method: 'cash', ref: r })), ...hand.map((n) => ({ text: 'by hand', amount: n, currency: 'THB', method: 'cash' }))];
  run('INSERT INTO fin_daily (day, data, at, created_at) VALUES (?, ?, ?, ?)', day, JSON.stringify({ income: [{ title: 't', lines }], returned: [], expenses: [], skip }), at(day, '20:00'), at(day, '20:00'));
}

const D = '2026-12-15';
// 8401: утром залог 10 460 и доставка 900, после отчёта — 10 860 и 500; старые строки убраны из отчёта
const op = Number(run("INSERT INTO op_drafts (staff_email, status, form, created_at, updated_at) VALUES ('acc@test', 'done', '{}', ?, ?)", at(D, '12:00'), at(D, '12:00')).lastInsertRowid);
const oldDep = move(at(D, '12:00'), 10460, '8401', 'deposit', { opId: op });
const oldDel = move(at(D, '12:01'), 900, '8401', 'delivery');
const newDep = move(at(D, '17:00'), 10860, '8401', 'deposit');
const newDel = move(at(D, '17:01'), 500, '8401', 'delivery');
// 8402: строку убрал, но новой записи нет; 8403: ту же сумму вписал руками; 8404: внёс другой человек; 8405: в отчёте обе
const alone = move(at(D, '12:10'), 700, '8402', 'delivery');
const typed = move(at(D, '12:11'), 650, '8403', 'delivery');
const typedNext = move(at(D, '17:11'), 800, '8403', 'delivery');
const alien = move(at(D, '12:12'), 640, '8404', 'delivery', { by: 'man@test' });
const alienNext = move(at(D, '17:12'), 810, '8404', 'delivery');
const both = move(at(D, '12:13'), 630, '8405', 'delivery');
const bothNext = move(at(D, '17:13'), 820, '8405', 'delivery');
// 8406: другая статья — не замена; новая внесена раньше старой — тоже
const rent = move(at(D, '12:14'), 5000, '8406', 'rent');
const box = move(at(D, '17:14'), 500, '8406', 'extras');
daily(D, [newDep, newDel, typedNext, alienNext, both, bothNext, box].map((n) => `m${n}`), [oldDep, oldDel, alone, typed, alien, rent].map((n) => `m${n}`), [650]);

test('заменены только записи, которые бухгалтер внёс заново и убрал из отчёта', () => {
  assert.deepEqual(rep.findReplaced('2026-12-01', '2026-12-31').map((d) => [d.ref, d.next.ref, d.thb, d.next.thb]),
    [[`m${oldDep}`, `m${newDep}`, 10460, 10860], [`m${oldDel}`, `m${newDel}`, 900, 500]]);
});

test('закрытый месяц не трогаем', () => {
  run("INSERT INTO fin_close (key, data, at) VALUES ('2026-12', '{}', ?)", at(D));
  assert.equal(rep.findReplaced('2026-12-01', '2026-12-31').length, 0);
  run("DELETE FROM fin_close WHERE key = '2026-12'");
});

test('Аналитик не считает старую запись сам; «Отменить» возвращает, и второй раз он её не трогает', async () => {
  const sum = async () => { const r = await fin.financeReport({ from: D, to: D }, Date.parse(at('2026-12-16'))); return { in: r.summary.moneyIn, list: r.replaced.map((x) => x.ref) }; };
  const before = await sum();
  await analyst.scanAnalyst(Date.parse(at('2026-12-16')));
  const after = await sum();
  assert.equal(before.in - after.in, 10460 + 900);
  assert.deepEqual(after.list, [`m${oldDep}`, `m${oldDel}`]);
  assert.match(get('SELECT deleted_reason AS r FROM cash_moves WHERE id = ?', oldDep).r, /^заменена: бухгалтер внёс заново 10\s860 ฿$/);
  assert.equal(get('SELECT state FROM op_drafts WHERE id = ?', op).state, 'cancelled');
  assert.equal(get('SELECT deleted_at AS d FROM cash_moves WHERE id = ?', newDep).d, null);

  await analyst.undoAction(rep.replacedAction(`m${oldDep}`), { email: 'own@test', name: 'Owner' });
  assert.equal(get('SELECT state FROM op_drafts WHERE id = ?', op).state, null);
  await analyst.scanAnalyst(Date.parse(at('2026-12-16', '11:00')));
  const back = await sum();
  assert.equal(back.in - after.in, 10460);
  assert.deepEqual(back.list, [`m${oldDel}`]);
  assert.equal(rep.replacedAction(`m${oldDep}`), null);
});

test('залог на выбор: сверяем в той валюте, в которой взяли', async () => {
  const E = '2026-12-17';
  const line = (id, plate, dep, usd, hm, rent) => {
    report(id, 'issue', at(E, hm), plate, [['rent', `Rent: ${rent} thb`], ['deposit', dep], ['received', `Received: ${rent} thb cash + 300 $`]], `Rented ${plate}\nRent: ${rent} thb\n${dep}\nReceived: ${rent} thb cash + 300 $`);
    return move(at(E, '18:30'), usd * 34, plate, 'deposit', { amount: usd, currency: 'USD' });
  };
  const brackets = line('c1', '8411', 'Deposit: 9.000 thb (300$)', 300, '11:00', '10,000');
  const slash = line('c2', '8412', 'Deposit: 9,000 thb / 300 usd', 300, '14:00', '8,400');
  const other = line('c3', '8413', 'Deposit: 9.000 thb (300$)', 250, '16:00', '7,300');
  const t = (id) => tw.twinMap().byPortal.get(id);
  assert.deepEqual([t(brackets)?.groupId, t(brackets)?.part], ['c1', 'deposit']);
  assert.deepEqual([t(slash)?.groupId, t(slash)?.part], ['c2', 'deposit']);
  assert.notEqual(t(other)?.part, 'deposit', '250 $ в отчёте не названы');
});

test('залог, который по брони ещё только должны получить, с полученными деньгами не сравниваем', async () => {
  const F = '2026-12-18';
  report('b1', 'booking', at(F, '11:00'), '8421', [['rent', 'Rent: 12 000 THB'], ['deposit', 'Deposit: 10 000 THB'], ['booking_received', 'Booking received: 3 000 THB cash']]);
  const dep = move(at(F, '12:00'), 10200, '8421', 'deposit');
  // Здесь залог за бронь уже получен — это те же деньги
  report('b2', 'booking', at(F, '11:00'), '8422', [['rent', 'Rent: 12 000 THB'], ['deposit_received', 'Deposit received: 10 000 THB cash']]);
  const got = move(at(F, '12:00'), 10000, '8422', 'deposit');
  assert.equal(tw.twinMap().byPortal.get(dep), undefined);
  assert.equal(tw.twinMap().byPortal.get(got)?.groupId, 'b2');
  const hyps = [];
  await moneyProposals(Date.parse(at('2026-12-19')), [], hyps, {});
  assert.equal(hyps.filter((h) => h.kind === 'twin' && String(h.key).includes(`:${dep}:`)).length, 0);
});

test('дубль расхода под другой статьёй не считаем один раз по решению владельца; «Отменить» возвращает', async () => {
  const F = '2026-12-19';
  const spend = (thb, category, hm, plate = '8407') => Number(run(`INSERT INTO expenses (date, amount, currency, thb, category, plate, method, by_email, by_name, created_at)
    VALUES (?, ?, 'THB', ?, ?, ?, 'cash', 'acc@test', 'Test Accountant', ?)`, F, thb, thb, category, plate, at(F, hm)).lastInsertRowid);
  const keep = spend(179, 'delivery', '12:41');
  const dup = spend(179, 'other', '12:52');
  const other = spend(180, 'other', '12:55');
  const total = async () => (await fin.financeReport({ from: F, to: F }, Date.parse(at('2026-12-20')))).expenses.total;
  const before = await total();
  assert.equal(analyst.dropDupExpense(`x${other}`, `x${keep}`), false, 'другая сумма — не дубль');
  assert.equal(analyst.dropDupExpense(`x${dup}`, `x${keep}`), true);
  assert.equal(before - await total(), 179);
  const row = (await fin.financeReport({ from: F, to: F }, Date.parse(at('2026-12-20')))).replaced.find((x) => x.ref === `x${dup}`);
  assert.equal(row.dup, true);
  assert.equal(row.next.what, 'delivery');
  assert.match(get('SELECT deleted_reason r FROM expenses WHERE id = ?', dup).r, /^дубль/);
  await analyst.undoAction(rep.replacedAction(`x${dup}`), { email: 'boss@test', name: 'Boss' });
  assert.equal(await total(), before);
  assert.equal(analyst.dropDupExpense(`x${dup}`, `x${keep}`), false, 'отменённое человеком не повторяем');
});
