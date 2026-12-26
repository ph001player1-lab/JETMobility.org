// Одна аренда — одна выручка: предоплата брони, доплата при выдаче и полная цена в отчёте группы — одни и те же деньги.
// Сверка с бухгалтером — наличные с наличными: переводы Алексею и на счёт компании, оплаченное при брони и долг клиента
// показаны отдельно. Отчёты — настоящего вида, данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/access.js');
const { parseMessage } = await import('../src/journal/parse.js');
const tw = await import('../src/moneyTwins.js');
const fin = await import('../src/finance.js');
const { reconcile, moneyJournal, accountantFigures } = await import('../src/finbot.js');
const { transferLines } = await import('../src/moneyWays.js');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const at = (day, hm = '10:00') => new Date(Date.parse(`${day}T${hm}:00+07:00`)).toISOString();
const NOW = Date.parse('2026-12-28T12:00:00+07:00');
const RATES = { THB: 1, USD: 33, USDT: 33, EUR: 36, RUB: 0.4 };
db.setSetting('fx_rates', JSON.stringify({ fetchedAt: new Date().toISOString(), rates: RATES }));
{
  const cols = db.raw.prepare('PRAGMA table_info(access_staff)').all().map((c) => c.name);
  const row = { name: 'Test Accountant', email: 'acc@test', role_id: 'finance', created_at: at('2026-11-01'), updated_at: at('2026-11-01') };
  const keys = Object.keys(row).filter((k) => cols.includes(k));
  run(`INSERT INTO access_staff (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, ...keys.map((k) => row[k]));
}

/** Отчёт группы: настоящий текст через обычный разбор */
function say(id, ts, text) {
  const p = parseMessage(text, new Date(ts));
  run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data) VALUES (?, 'test', ?, '66800000001', 'Test Manager', ?, ?, 'parsed', ?)",
    id, ts, text, p.kind, JSON.stringify({ fields: p.fields, plates: p.plates }));
  for (const x of p.plates) run('INSERT INTO wa_message_plates (message_id, plate, role) VALUES (?, ?, ?)', id, x.plate, x.role);
  return p.kind;
}
const lines = new Map(); // день → строки отчёта бухгалтера
/** Запись бухгалтера: деньги портала и строка её отчёта за день */
function desk(day, plate, amount, category, { currency = 'THB', note = null, method = 'cash', hm = '12:00' } = {}) {
  const id = Number(run(`INSERT INTO cash_moves (at, dir, kind, category, amount, currency, thb, method, plate, note, by_email, by_name)
    VALUES (?, 'in', 'income', ?, ?, ?, ?, ?, ?, ?, 'acc@test', 'Test Accountant')`, at(day, hm), category, amount, currency, Math.round(amount * RATES[currency]), method, plate, note).lastInsertRowid);
  const item = category === 'other' && /booking/i.test(note || '') ? 'booking' : category;
  (lines.get(day) || lines.set(day, []).get(day)).push({ item, plate: plate || '', vehicle: 'Test', amount, currency, method, inCashColumn: method === 'cash' && currency === 'THB', text: note || category });
  return id;
}
const report = (day) => run(`INSERT INTO fin_reports (message_id, source, ts, author_name, text, kind, status, day, data, parsed_at, by) VALUES (?, 'portal', ?, 'Test Accountant', '', 'daily', 'parsed', ?, ?, ?, 'acc@test')`,
  `daily:${day}`, at(day, '19:00'), day, JSON.stringify({ date: day, vault: 0, income: lines.get(day) || [], returned: [], expenses: [], totals: {} }), at(day, '19:00'));
const day = (d) => fin.moneyByDay({ from: d, to: d }, NOW)[0] || { revenue: 0, prepaid: 0, prepaidUsed: 0, depositsIn: 0 };
const figures = (d) => { const x = day(d); return [x.revenue, x.prepaid, x.prepaidUsed, x.depositsIn].map(Math.round); };

// 01–02: бронь переводом на счёт компании, выдача: доплата и залог в долларах наличными
say('b1', at('2026-12-01'), 'Booking\nToyota Test #7401\n\nFrom: 02.12.26\nTo: 11.12.26\n10 days\n\nRent: 20,000 thb\nDeposit: 15,000 thb/ 500 usd\nDelivery: 800 thb\n\nBooking received: 10,000 thb (transferred to company account)\n\nLeft amount: 10,800 thb + deposit\n\nContact\n+66 80 000 7401');
say('i1', at('2026-12-02'), 'Rented\nToyota Test #7401\n\nFrom: 02.12.26\nTo: 11.12.26\n10 days\n\nRent: 20,000 thb\nDeposit: 15,000 thb/ 500 usd\nDelivery: 800 thb\n\nBooking received: 10,000 thb (transferred to company account)\n\nLeft amount: 10,800 thb + deposit\n\nReceived: 10,800 thb + 500 usd (all in cash by @Nick)\n\nContact\n+66 80 000 7401');
desk('2026-12-02', '7401', 10000, 'rent');
desk('2026-12-02', '7401', 800, 'delivery');
desk('2026-12-02', '7401', 500, 'deposit', { currency: 'USD' });
report('2026-12-02');
// 04: всё переводом Алексею в USDT; бухгалтер не видит
say('i2', at('2026-12-04'), 'Rented\nFord Test #7402\n\nFrom: 04.12.26\nTo: 20.12.26\n17 days\n\nRent: 33,000 thb\nDeposit: 300 usdt\n\nReceived: 1,300 usdt (transferred to @Alexey wallet)\nRent: 1,000 usdt\nDeposit: 300 usdt\n\nContact\n+66 80 000 7402');
desk('2026-12-04', '7403', 1500, 'rent');
say('p3', at('2026-12-04', '15:00'), 'Payment received\nHonda Test #7403\n\nReceived: 1,500 thb (in cash by @Nick)');
report('2026-12-04');
// 06: отчёт о выдаче от 06.12 прислали 09.12, бухгалтер внесла деньги в день выдачи
desk('2026-12-06', '7404', 6000, 'rent');
report('2026-12-06');
say('i4', at('2026-12-09'), 'Rented\nHonda Test #7404\n\nFrom: 06.12.26\nTo: 16.12.26\n10 days\n\nRent: 6,000 thb\n\nReceived: 6,000 thb (in cash by @Nick)\n\nContact\n+66 80 000 7404');
report('2026-12-09');
// 11: клиент должен остаток, залог не взяли
say('i5', at('2026-12-11'), 'Rented\nHaval Test #7405\n\nFrom: 11.12.26\nTo: 21.12.26\n10 days\n\nRent: 12,000 thb\nDeposit: 10,000 thb\n\nReceived: 4,000 thb (in cash by @Nick)\n\nLeft amount:\n\nRent: 8,000 thb\nDeposit: 10,000 thb\n\nContact\n+66 80 000 7405');
desk('2026-12-11', '7405', 4000, 'rent');
report('2026-12-11');
// 13: предоплата у бухгалтера «Booking»
say('b6', at('2026-12-13'), 'Booking\nHonda Test #7406\n\nFrom: 20.12.26\nTo: 25.12.26\n5 days\n\nRent: 9,000 thb\n\nBooking received: 3,000 thb (in cash by @Nick)\n\nLeft amount: 6,000 thb\n\nContact\n+66 80 000 7406');
desk('2026-12-13', '7406', 3000, 'other', { note: 'Booking' });
report('2026-12-13');
// 15: настоящая ошибка: наличные 7 000 в группе есть, а в кассу их не внесли
say('i7', at('2026-12-15'), 'Rented\nHonda Test #7407\n\nFrom: 15.12.26\nTo: 22.12.26\n7 days\n\nRent: 7,000 thb\n\nReceived: 7,000 thb (in cash by @Nick)\n\nContact\n+66 80 000 7407');
report('2026-12-15');

// 18: выдача и замена на другой байк с повтором той же оплаты
say('i8', at('2026-12-18'), 'Rented\nHonda Test #7408\n\nFrom: 18.12.26\nTo: 28.12.26\n10 days\n\nRent: 8,000 thb\nDeposit: 5,000 thb\n\nReceived: 13,000 thb (in cash by @Nick)\n\nContact\n+66 80 000 7408');
desk('2026-12-18', '7408', 8000, 'rent');
desk('2026-12-18', '7408', 5000, 'deposit');
say('c8', at('2026-12-19'), 'Changed the bike\nFrom: Honda Test #7408\nTo: Honda Test #7409\n\nFrom: 18.12.26\nTo: 28.12.26\n10 days\n\nRent: 8,000 thb\nDeposit: 5,000 thb\n\nReceived: 13,000 thb (in cash by @Nick)\n\nContact\n+66 80 000 7408');
// 20: у залога бухгалтер не указала машину, такая сумма в этот день одна
say('i10', at('2026-12-20'), 'Rented\nHonda Test #7410\n\nFrom: 20.12.26\nTo: 27.12.26\n7 days\n\nRent: 4,300 thb\nDeposit: 6,500 thb\n\nReceived: 10,800 thb (in cash by @Nick)\n\nContact\n+66 80 000 7410');
desk('2026-12-20', '7410', 4300, 'rent');
desk('2026-12-20', null, 6500, 'deposit');
// 22–23: продлили, заплатили на следующий день
say('e11', at('2026-12-22'), 'Extended\nHonda Test #7411\n\nFrom: 22.12.26\nTo: 27.12.26\n5 days\n\nExtension: 2,600 thb\n\nContact\n+66 80 000 7411');
desk('2026-12-24', '7411', 2600, 'rent');

const between = (from, to) => fin.moneyByDay({ from, to }, NOW).reduce((s, x) => [s[0] + Math.round(x.revenue), s[1] + Math.round(x.depositsIn)], [0, 0]);

test('замена с повтором той же оплаты: аренда и залог — один раз', () => {
  assert.deepEqual(between('2026-12-18', '2026-12-19'), [8000, 5000]);
});

test('залог без номера машины: точная сумма того же дня — это залог той же выдачи', () => {
  assert.deepEqual(between('2026-12-20', '2026-12-20'), [4300, 6500]);
});

test('продление оплатили позже: выручка — один раз', () => {
  assert.deepEqual(between('2026-12-22', '2026-12-25'), [2600, 0]);
});

test('бронь и выдача: выручка — один раз, в день выдачи; предоплата — деньги дня брони', () => {
  assert.deepEqual(figures('2026-12-01'), [0, 10000, 0, 0]);
  assert.deepEqual(figures('2026-12-02'), [20800, 0, 10000, 15000]);
});

test('отчёт о выдаче прислали позже: деньги бухгалтера и отчёт — одна аренда', () => {
  assert.equal(Math.round(day('2026-12-06').revenue) + Math.round(day('2026-12-09').revenue), 6000);
});

test('финансовый отчёт за месяц: выручка, предоплаты и что из них вошло в аренду', async () => {
  const r = await fin.financeReport({ from: '2026-12-01', to: '2026-12-16' }, NOW);
  assert.equal(Math.round(r.summary.revenue), 20800 + 33000 + 1500 + 6000 + 12000 + 7000);
  assert.equal(Math.round(r.summary.prepaid), 13000);
  assert.equal(Math.round(r.summary.prepaidUsed), 10000);
});

const recon = new Map(reconcile({ from: '2026-12-01', to: '2026-12-16' }, NOW).days.map((d) => [d.day, d]));
const total = (d, key) => { const t = recon.get(d).totals.find((x) => x.key === key); return [t.accountant, t.portal, t.ok]; };

test('сверка дня выдачи: доплата с доплатой, залог 500 $ с залогом 500 $, предоплата — «раньше, при брони»', () => {
  assert.deepEqual(total('2026-12-02', 'revenue'), [10800, 10800, true]);
  assert.deepEqual(total('2026-12-02', 'depositsIn'), [16500, 16500, true]);
  const { ways, status } = recon.get('2026-12-02');
  assert.equal(status, 'ok');
  assert.deepEqual(ways.early.map((x) => [x.plates[0], x.thb]), [['7401', 10000]]);
  assert.equal(ways.transfer.length, 0, 'предоплату переводом посчитал день брони');
});

test('перевод Алексею в USDT — не расхождение, а отдельная строка с суммой, машиной и счётом', () => {
  assert.deepEqual(total('2026-12-04', 'revenue'), [1500, 1500, true]);
  assert.deepEqual(total('2026-12-04', 'depositsIn'), [0, 0, true]);
  const [w] = recon.get('2026-12-04').ways.transfer;
  assert.deepEqual([w.account, w.currency, w.plates[0], w.amount, w.thb], ['alexey', 'USDT', '7402', 1300, 42900]);
  assert.equal(recon.get('2026-12-04').vehicles.some((v) => v.plate === '7402'), false);
});

test('поздний отчёт группы: наличные — на день записи бухгалтера, в день отчёта разницы нет', () => {
  assert.deepEqual(total('2026-12-06', 'revenue'), [6000, 6000, true]);
  assert.deepEqual(total('2026-12-09', 'revenue'), [0, 0, true]);
});

test('долг клиента и ещё не взятый залог — отдельно', () => {
  assert.deepEqual(total('2026-12-11', 'revenue'), [4000, 4000, true]);
  assert.deepEqual(total('2026-12-11', 'depositsIn'), [0, 0, true]);
  assert.equal(recon.get('2026-12-11').ways.debt.reduce((s, x) => s + x.thb, 0), 18000);
});

test('«Booking» бухгалтера сверяется с предоплатой, а не с выручкой', () => {
  assert.deepEqual(total('2026-12-13', 'prepaid'), [3000, 3000, true]);
  assert.deepEqual(total('2026-12-13', 'revenue'), [0, 0, true]);
});

test('настоящая ошибка видна: разница остаётся разницей', () => {
  assert.deepEqual(total('2026-12-15', 'revenue'), [0, 7000, false]);
  assert.equal(recon.get('2026-12-15').vehicles.find((v) => v.plate === '7407').status, 'not_in_report');
});

test('журнал дня: перевод — «не через кассу», поздний отчёт — в строке своей машины', () => {
  const j = moneyJournal('2026-12-04', NOW);
  assert.equal(j.feed.find((x) => x.id === 'i2').status, 'off_cash');
  assert.deepEqual(j.feed.find((x) => x.id === 'i2').ways, { transfer: 42900 });
  assert.deepEqual(j.rows.find((r) => r.type === 'off').group.map((x) => x.id), ['i2']);
  assert.equal(j.counts.diff, 0);
  const late = moneyJournal('2026-12-06', NOW).rows.find((r) => r.type === 'vehicle' && r.plates.includes('7404'));
  assert.deepEqual([late.status, late.group.map((x) => x.id), late.acc.length], ['ok', ['i4'], 1]);
  const next = moneyJournal('2026-12-09', NOW);
  assert.deepEqual(next.rows.filter((r) => ['off', 'other'].includes(r.type)).map((r) => [r.type, r.status, r.group.map((x) => [x.id, x.cashDay])]), [['other', 'other_day', [['i4', '2026-12-06']]]]);
  assert.equal(moneyJournal('2026-12-02', NOW).counts.diff, 0);
});

test('«Это разные деньги» отменяет склейку доплаты', () => {
  const t = [...tw.twinMap().byPortal.values()].find((x) => x.plate === '7404');
  assert.equal(t.groupId, 'i4');
  tw.splitTwin(t.portalId, 'i4', 'Test Owner');
  assert.equal(Math.round(day('2026-12-06').revenue), 6000);
  assert.equal(Math.round(day('2026-12-09').revenue), 6000);
  tw.clearTwin(t.portalId, 'i4', true);
});

test('строки перевода: счёт и валюта из текста; наличные, обещания и «no booking» — не перевод', () => {
  const of = (s) => transferLines(s, RATES, []).map((x) => [x.account, x.currency, x.amount]);
  assert.deepEqual(of('Extension: 19,950 thb (transferred to Jet Mobility company account)'), [['company', 'THB', 19950]]);
  assert.deepEqual(of('Received (получено): 5.000 ₽ (@Alexey Rus Card)'), [['alexey', 'RUB', 5000]]);
  assert.deepEqual(of('Received: 27.100 thb (@Boss, Alexey Thai Card)'), [['alexey', 'THB', 27100]]);
  assert.deepEqual(of('Booking received: 13,750 rub transferred (5,000 thb)'), [['alexey', 'RUB', 13750]], 'рубли переводом — всегда Алексею');
  assert.deepEqual(of('Booking received: 5,000 thb transferred'), [['unknown', 'THB', 5000]]);
  for (const s of ['Received: 30,000 rub + 300 usd (all in cash by @Nick)', 'Total: 606 usdt (to receive)', 'Left amount: 9,970 thb + deposit', 'Total: 722 usdt (customer will transfer usdt)',
    'No booking payments received.', 'Rent: 20,000 thb', 'Deposit: 300 usdt']) assert.deepEqual(of(s), [], s);
});

test('отчёт бухгалтера: перевод и старые суммы вне колонки кассы — не наличные; остаток рядом с полной ценой не двоится', () => {
  const f = accountantFigures({ income: [
    { item: 'rent', plate: '7401', amount: 5000, currency: 'THB', method: 'transfer', inCashColumn: false },
    { item: 'rent', plate: '7402', amount: 30000, currency: 'THB', method: 'unknown', inCashColumn: false },
    { item: 'balance', plate: '7402', amount: 20000, currency: 'THB', method: 'cash', inCashColumn: true, text: 'Left amount' },
    { item: 'balance', plate: '7403', amount: 430, currency: 'THB', method: 'cash', inCashColumn: true, text: 'Left amount' },
    { item: 'balance', plate: '', amount: 3000, currency: 'THB', method: 'cash', inCashColumn: true, text: 'Left amount Deposit' },
    { item: 'deposit', plate: '7403', amount: 200, currency: 'USD', method: 'cash', inCashColumn: false }
  ] }, RATES);
  assert.deepEqual([f.sum.revenue, f.sum.depositsIn, f.sum.transfers], [430, 9600, 35000]);
});
