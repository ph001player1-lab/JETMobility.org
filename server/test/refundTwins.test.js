// Возврат залога, записанный дважды: отчётом группы и бухгалтером в портале. Считаем один раз, по записи
// бухгалтера: другой курс (200 $ = 6 600 и 6 700 ฿), отчёт на две машины, отчёт позже с датой возврата,
// пересадка (залог за первую машину), возврат, оформленный сотрудником в портале. «Это разные деньги» —
// снова два возврата. Разные суммы и далёкие дни не склеиваются. Данные выдуманные.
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
run("INSERT INTO access_staff (email, name, role_id, created_at, updated_at) VALUES ('acc@test', 'Test Accountant', 'finance', ?, ?)", at('2026-11-01'), at('2026-11-01'));

/** Отчёт группы: money — [[ключ, текст]] */
function report(id, kind, ts, plates, money, { from = null, text = '' } = {}) {
  const list = plates.map((p) => (typeof p === 'string' ? { plate: p, role: 'main' } : p));
  const data = { fields: { from, money: money.map(([key, t]) => ({ key, text: t, cash: /cash/i.test(t) })) }, plates: list };
  run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data) VALUES (?, 'test', ?, 'man@test', 'Test Manager', ?, ?, 'ok', ?)",
    id, ts, text || `${kind} ${id}\n${money.map((x) => x[1]).join('\n')}`, kind, JSON.stringify(data));
  for (const p of list) run('INSERT INTO wa_message_plates (message_id, plate, role) VALUES (?, ?, ?)', id, p.plate, p.role);
}
/** Возврат залога в портале (бухгалтер или сотрудник) */
const refund = (ts, plate, thb, { amount = thb, currency = 'THB', email = 'acc@test', name = 'Test Accountant' } = {}) =>
  Number(run(`INSERT INTO cash_moves (at, dir, kind, category, amount, currency, thb, method, plate, note, by_email, by_name)
    VALUES (?, 'out', 'deposit_refund', 'deposit', ?, ?, ?, 'cash', ?, NULL, ?, ?)`, ts, amount, currency, thb, plate, email, name).lastInsertRowid);
const pair = (id) => tw.twinMap().outByPortal.get(id)?.groupId || null;
const day = (d) => fin.moneyByDay({ from: d, to: d }, NOW)[0];

// 01: те же 200 $, курс у бухгалтера другой
report('r1', 'return', at('2026-12-01', '15:00'), ['7101'], [['received', 'Received: 500 thb in cash (pick up)'], ['returned', 'Returned: 200 usd in cash']]);
const p1 = refund(at('2026-12-01', '17:00'), '7101', 6700, { amount: 200, currency: 'USD' });
// 02: отчёт на две машины, у бухгалтера — четыре записи (по машине и валюте)
report('r2', 'return', at('2026-12-02', '12:00'), ['7102', '7103'], [['returned', 'Returned: 500 usd + 40 000 rub in cash']]);
const p2 = [['7102', 250, 'USD', 8350], ['7103', 250, 'USD', 8350], ['7102', 20000, 'RUB', 8010], ['7103', 20000, 'RUB', 8010]]
  .map(([plate, amount, currency, thb], i) => refund(at('2026-12-02', `14:0${i}`), plate, thb, { amount, currency }));
// 03: отчёт на две машины, бухгалтер записала только одну
report('r3', 'return', at('2026-12-03', '12:00'), ['7104', '7105'], [['returned', 'Returned: 500 euro in cash (×2 bikes)']]);
const p3 = refund(at('2026-12-03', '13:00'), '7104', 9100, { amount: 250, currency: 'EUR' });
// 04: вернули 4-го, отчёт прислали 6-го с датой возврата
report('r4', 'return', at('2026-12-06', '16:00'), ['7106'], [['returned', 'Returned: 15,000 thb in cash']], { from: '2026-12-04' });
const p4 = refund(at('2026-12-04', '16:00'), '7106', 15000);
// 07: клиент пересел с 7107 на 7108, бухгалтер записала возврат за первую
report('s5', 'changed', at('2026-12-05', '10:00'), [{ plate: '7107', role: 'from' }, { plate: '7108', role: 'to' }], [], { text: 'Changed the bikes' });
report('r5', 'return', at('2026-12-07', '12:00'), ['7108'], [['returned', 'Returned: 350 euro in cash']]);
const p5 = refund(at('2026-12-07', '13:00'), '7107', 12700, { amount: 350, currency: 'EUR' });
// 08: возврат оформил сотрудник в портале, бухгалтер записала те же деньги
const p6man = refund(at('2026-12-08', '17:00'), '7109', 9000, { email: 'nic@test', name: 'Test Nic' });
const p6 = refund(at('2026-12-08', '14:00'), '7109', 9000);
// 09: суммы разные (9 000 и 15 000) — это не один возврат; 10 → 13: далеко по дням
report('r7', 'return', at('2026-12-09', '12:00'), ['7110'], [['returned', 'Returned: 9,000 thb in cash']]);
const p7 = refund(at('2026-12-09', '13:00'), '7110', 15000);
report('r8', 'return', at('2026-12-10', '12:00'), ['7111'], [['returned', 'Returned: 5,000 thb in cash']]);
const p8 = refund(at('2026-12-13', '13:00'), '7111', 5000);
// 14: залог 10 000, вернули 7 000 — удержали 3 000; бухгалтер внесла возврат раньше отчёта
report('i9', 'issue', at('2026-12-11', '10:00'), ['7112'], [['rent', 'Rent: 2 000 THB'], ['deposit', 'Deposit: 10 000 THB'], ['received', 'Received: 12 000 THB cash']]);
report('r9', 'return', at('2026-12-14', '18:00'), ['7112'], [['deposit', 'Deposit: 10 000 THB'], ['returned', 'Returned: 7,000 thb in cash']]);
const p9 = refund(at('2026-12-14', '12:00'), '7112', 7000);

test('те же доллары по разному курсу — один возврат, сумма бухгалтера', () => {
  assert.equal(pair(p1), 'r1');
  assert.equal(day('2026-12-01').depositsOut, 6700);
});

test('отчёт на две машины и четыре записи бухгалтера — один возврат', () => {
  for (const id of p2) assert.equal(pair(id), 'r2');
  assert.equal(day('2026-12-02').depositsOut, 32720);
});

test('бухгалтер записала одну машину из двух — вторая считается по отчёту', () => {
  assert.equal(pair(p3), 'r3');
  assert.equal(day('2026-12-03').depositsOut, 9100 + 9000);
  assert.deepEqual(tw.refundParts({ id: 'r3' }, { moneyOut: 18000, plates: [{ plate: '7104' }, { plate: '7105' }] }).map((x) => [x.own, x.thb, Boolean(x.twin)]),
    [['7104', 9000, true], ['7105', 9000, false]]);
});

test('отчёт прислали через два дня с датой возврата — тот же возврат, в день бухгалтера', () => {
  assert.equal(pair(p4), 'r4');
  assert.equal(day('2026-12-04').depositsOut, 15000);
  assert.equal(day('2026-12-06').depositsOut, 0);
});

test('залог записан за машину до пересадки — тот же возврат', () => {
  assert.equal(pair(p5), 'r5');
  assert.equal(day('2026-12-07').depositsOut, 12700);
});

test('возврат в портале от сотрудника и запись бухгалтера — один раз', () => {
  assert.equal(pair(p6), `pm${p6man}`);
  assert.equal(pair(p6man), null);
  assert.equal(day('2026-12-08').depositsOut, 9000);
});

test('разные суммы и далёкие дни не склеиваются', () => {
  assert.equal(pair(p7), null);
  assert.equal(day('2026-12-09').depositsOut, 24000);
  assert.equal(pair(p8), null);
});

test('«Финансы»: возврат и удержание один раз, отчёт группы — подтверждение, приход отчёта на месте', async () => {
  const rep = await fin.financeReport({ from: '2026-12-01', to: '2026-12-01' }, NOW);
  assert.equal(rep.summary.moneyOut, 6700);
  assert.equal(rep.summary.moneyIn, 500);
  const group = rep.operations.find((o) => o.id === 'r1');
  assert.equal(group.moneyOut, 0);
  assert.equal(group.twin.part, 'returned');
  const mine = rep.operations.find((o) => o.id === `pm${p1}`);
  assert.equal(mine.moneyOut, 6700);
  assert.equal(mine.confirmed[0].by, 'Test Manager');
  assert.deepEqual(rep.glued.map((g) => [g.portalId, g.groupId, g.part]), [[p1, 'r1', 'returned']]);
  const w = await fin.financeReport({ from: '2026-12-11', to: '2026-12-14' }, NOW);
  assert.equal(pair(p9), 'r9');
  assert.equal(w.deposits.withheld, 3000);
  assert.equal(w.deposits.withheldCount, 1);
});

test('«Закрытие дня»: отчёт на две машины и отчёт другим днём не удваивают возврат, удержание — один раз', () => {
  const view = (d) => close.dayClose(d, { email: 'o@test', roleId: 'owner' }, NOW).deposits;
  assert.equal(view('2026-12-02').returned, 32720); // по машинам: 16 360 + 16 360
  assert.equal(view('2026-12-04').returned, 15000);
  assert.equal(view('2026-12-06').returned, 0);
  assert.equal(view('2026-12-08').returned, 9000);
  assert.equal(view('2026-12-14').withheld, 3000);
});

test('деньги машины: отчёт с отметкой, в суммы идёт запись бухгалтера; у каждой машины свой залог', () => {
  const out = (plate) => pay.vehiclePayments({ id: 0, plate }).filter((x) => !x.twin?.counted && x.thb < 0).reduce((s, x) => s + x.thb, 0);
  assert.equal(out('7101'), -6700);
  assert.equal(out('7102'), -16360);
  assert.equal(out('7105'), -9000);
  assert.equal(out('7108'), 0);
  const mark = pay.vehiclePayments({ id: 0, plate: '7108' }).find((x) => x.twin);
  assert.equal(mark.twin.part, 'returned');
});

test('«Это разные деньги» — снова два возврата, «отменить» — опять один', () => {
  tw.splitTwin(p1, 'r1', 'Test Owner');
  assert.equal(pair(p1), null);
  assert.equal(day('2026-12-01').depositsOut, 13300);
  tw.clearTwin(p1, 'r1', true);
  assert.equal(day('2026-12-01').depositsOut, 6700);
  tw.splitTwin(p6, `pm${p6man}`, 'Test Owner');
  assert.equal(day('2026-12-08').depositsOut, 18000);
});
