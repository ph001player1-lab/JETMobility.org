// Курс дня оплаты (решение владельца 01.01.2027): платёж в валюте считаем по курсу того дня, когда его заплатили.
// Случай: аренда частью в долларах — сумма прошлых дней менялась каждый день вместе с курсом, и сверка с инвестором
// не закрылась из-за 13 ฿. Номера и клиенты выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/access.js');
const { parseMessage } = await import('../src/journal/parse.js');
const fx = await import('../src/fxDays.js');
await import('../src/moneyTwins.js');
const fin = await import('../src/finance.js');
const fc = await import('../src/finClose.js');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const at = (day, hm = '12:00') => new Date(Date.parse(`${day}T${hm}:00+07:00`)).toISOString();
const NOW = Date.parse('2026-12-28T12:00:00+07:00');
/** Курс, который портал знает сейчас */
const live = (usd) => db.setSetting('fx_rates', JSON.stringify({ fetchedAt: new Date().toISOString(), rates: { THB: 1, USD: usd, EUR: 36, RUB: 0.4 } }));
live(40);
fx.saveFxDay('2026-12-01', { THB: 1, USD: 30, EUR: 35 });
fx.saveFxDay('2026-12-10', { THB: 1, USD: 31, EUR: 35 });

function say(id, ts, text) {
  const p = parseMessage(text, new Date(ts));
  run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data) VALUES (?, 'test', ?, '66800000001', 'Test Manager', ?, ?, 'parsed', ?)",
    id, ts, text, p.kind, JSON.stringify({ fields: p.fields, plates: p.plates }));
  for (const x of p.plates) run('INSERT INTO wa_message_plates (message_id, plate, role) VALUES (?, ?, ?)', id, x.plate, x.role);
  return p.kind;
}
const day = async (d) => (await fin.financeReport({ from: d, to: d }, NOW)).summary;

test('курс дня записан один раз; нет за день — берём последний перед ним, но не старше десяти дней', () => {
  assert.equal(fx.saveFxDay('2026-12-01', { USD: 99 }), false, 'второй раз не меняем');
  assert.equal(fx.fxDay('2026-12-01').USD, 30);
  assert.equal(fx.fxDay(at('2026-12-04', '01:00')).USD, 30);
  assert.equal(fx.fxDay('2026-12-25'), null, 'старше десяти дней не берём');
  assert.equal(fx.fxDay('2026-11-30'), null);
  assert.equal(fx.fxDay(undefined), null);
  const now = fin.currentRates().rates;
  assert.deepEqual([fx.ratesOn('2026-12-10', now).USD, fx.ratesOn('2026-12-25', now).USD], [31, 40]);
  assert.equal(fx.ratesOn('2026-12-10', { THB: 1, USD: 33 }).USD, 33, 'курс, который назвали сами, не трогаем');
});

test('аренда в долларах — по курсу дня отчёта, и назавтра сумма та же', async () => {
  assert.equal(say('a1', at('2026-12-01'), 'Rented\nToyota Test #7801\n\nFrom: 01.12.26\nTo: 11.12.26\n10 days\n\nRent: 500 usd\n\nReceived: 500 usd (in cash by @Nick)\n\nContact\n+66 80 000 7801'), 'issue');
  const was = await day('2026-12-01');
  assert.deepEqual([was.revenue, was.moneyIn], [15000, 15000]);
  live(36);
  const now = await day('2026-12-01');
  assert.deepEqual([now.revenue, now.moneyIn], [15000, 15000], 'курс сменился — прошлое стоит на месте');
});

test('предоплата в долларах названа в брони и ещё раз при выдаче: разница курса — не доплата', async () => {
  say('b1', at('2026-12-02'), 'Booking\nHonda Test #7802\n\nFrom: 10.12.26\nTo: 20.12.26\n10 days\n\nRent: 1,000 usd\n\nBooking received: 1,000 usd (in cash by @Nick)\n\nContact\n+66 80 000 7802');
  say('b2', at('2026-12-10'), 'Rented\nHonda Test #7802\n\nFrom: 10.12.26\nTo: 20.12.26\n10 days\n\nRent: 1,000 usd\n\nReceived: 1,000 usd (in cash by @Nick)\n\nContact\n+66 80 000 7802');
  const b = await day('2026-12-02');
  assert.deepEqual([b.prepaid, b.moneyIn], [30000, 30000]);
  const i = await day('2026-12-10');
  assert.deepEqual([i.revenue, i.moneyIn], [31000, 0], 'те же деньги второй раз не пришли');
  const r = await fin.financeReport({ from: '2026-12-01', to: '2026-12-20' }, NOW);
  assert.equal(r.debts.list.length, 0);
});

test('залог 500 $ взяли и 500 $ вернули: «удержано» из-за курса не появляется; удержали 100 $ — видно', async () => {
  say('c1', at('2026-12-03'), 'Rented\nHaval Test #7803\n\nFrom: 03.12.26\nTo: 10.12.26\n7 days\n\nRent: 7,000 thb\nDeposit: 500 usd\n\nReceived: 7,000 thb + 500 usd (in cash by @Nick)\n\nContact\n+66 80 000 7803');
  say('c2', at('2026-12-01', '15:00'), 'Rented\nHaval Test #7804\n\nFrom: 01.12.26\nTo: 10.12.26\n9 days\n\nRent: 9,000 thb\nDeposit: 500 usd\n\nReceived: 9,000 thb + 500 usd (in cash by @Nick)\n\nContact\n+66 80 000 7804');
  fx.saveFxDay('2026-12-11', { THB: 1, USD: 29, EUR: 35 });
  assert.equal(say('c3', at('2026-12-11'), 'Accepted\nHaval Test #7803\n\nDeposit: 500 usd\nReturned: 500 usd in cash'), 'return');
  say('c4', at('2026-12-11', '15:00'), 'Accepted\nHaval Test #7804\n\nDeposit: 500 usd\nReturned: 400 usd in cash');
  const r = await fin.financeReport({ from: '2026-12-01', to: '2026-12-20' }, NOW);
  assert.deepEqual([r.deposits.withheldCount, r.deposits.withheld], [1, 2900], '100 $ по курсу дня возврата');
  assert.equal(fc.depositsHeldOn('2026-12-05').list.find((x) => x.plate === '7803').thb, 18000, 'залог, который лежит у нас, — по сегодняшнему курсу');
});

test('прошлые курсы из файла: каждый день, правдоподобные, записываются один раз', () => {
  const n = fx.seedFxDays();
  assert.ok(n > 140, `записано ${n}`);
  assert.equal(fx.seedFxDays(), 0);
  assert.equal(fx.fxDay('2026-12-01').USD, 30, 'что портал записал сам, файл не меняет');
  for (const d of ['2026-08-01', '2026-10-15', '2026-12-31']) {
    const r = fx.fxDay(d);
    assert.ok(r.USD > 30 && r.USD < 37 && r.EUR > r.USD && r.RUB > 0.3 && r.RUB < 0.6 && r.USDT === r.USD, d);
  }
});
