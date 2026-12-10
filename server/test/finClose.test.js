// «Закрытие дня» бухгалтера: три источника, выбор бухгалтера, проверка кассы, залоги, ⚠ после закрытия, месяц
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const { dayClose, closeDay, setMonthClose, monthClose, closesBetween, getClose, addDays } = await import('../src/finClose.js');

const NOW = Date.parse('2026-12-07T10:00:00+07:00');
const owner = { email: 'boss@test', name: 'Boss', role: 'owner' };
const acc = { email: 'acc@test', name: 'Panidak', role: 'finance' };
const manager = { email: 'm@test', name: 'Nic', role: 'manager' };

db.setSetting('fx_rates', JSON.stringify({ fetchedAt: new Date().toISOString(), rates: { THB: 1, USD: 33, EUR: 36 } }));

let reportN = 0;
function report(day, data) {
  db.raw.prepare(`INSERT INTO fin_reports (message_id, source, ts, author_name, kind, status, day, data)
    VALUES (?, 'wa', ?, 'Accountant', 'photo', 'parsed', ?, ?)`).run(`r${++reportN}`, `${day}T12:00:00.000Z`, day, JSON.stringify(data));
}
function move(at, dir, kind, category, thb, method, plate) {
  db.raw.prepare(`INSERT INTO cash_moves (at, dir, kind, category, amount, currency, thb, method, plate, by_email, by_name)
    VALUES (?, ?, ?, ?, ?, 'THB', ?, ?, ?, 'm@test', 'Nic')`).run(new Date(Date.parse(at)).toISOString(), dir, kind, category, thb, thb, method, plate);
}
function expense(date, thb, category, method = 'cash') {
  db.raw.prepare(`INSERT INTO expenses (date, amount, currency, thb, category, method, by_email, by_name, created_at)
    VALUES (?, ?, 'THB', ?, ?, ?, 'm@test', 'Nic', ?)`).run(date, thb, thb, category, method, new Date().toISOString());
}
const err = (code) => (e) => e.code === code;

test('день без прошлого закрытого: касса по валютам и переводам, проверки ещё нет', () => {
  report('2026-12-04', { income: [{ plate: '7777', item: 'rent', amount: 10000, currency: 'THB' }], returned: [], expenses: [],
    totals: { closingThb: 100000 }, foreignCash: [{ amount: 1000, currency: 'USD' }] });
  const d = dayClose('2026-12-04', acc, NOW);
  assert.equal(d.income.r, 10000);
  assert.equal(d.report.cash.THB, 100000);
  assert.equal(d.report.cash.USD, 1000);
  assert.deepEqual(d.cashKeys, ['THB', 'USD', 'EUR']);
  assert.equal(d.transfers.p, null, 'переводов ещё нет — бухгалтер вписывает остаток сама');
  assert.equal(d.prev, null);

  assert.throws(() => closeDay({ day: '2026-12-04', picks: { income: 'r', expense: 'r' } }, manager, NOW), err('check_not_allowed'));
  assert.throws(() => closeDay({ day: '2026-12-08', picks: {} }, acc, NOW), err('bad_key'), 'будущий день — нельзя');
  assert.throws(() => closeDay({ day: '2026-12-04', picks: { income: 'g', expense: 'r', cash: { THB: 'r', USD: 'r', EUR: 'm' }, transfers: 'p' }, values: { cash: { EUR: 0 } } }, acc, NOW),
    err('no_source'), 'у переводов портала нет цифры');

  // «Своя сумма» без числа — ошибка, а не 0
  assert.throws(() => closeDay({ day: '2026-12-04', picks: { income: 'r', expense: 'r', cash: { THB: 'r', USD: 'r', EUR: 'm' }, transfers: 'm' }, values: { cash: { EUR: 0 }, transfers: '' } }, acc, NOW),
    err('bad_value'), 'пустая своя сумма не закрывает день нулём');
  const c = closeDay({ day: '2026-12-04', picks: { income: 'r', expense: 'r', cash: { THB: 'r', USD: 'r', EUR: 'm' }, transfers: 'm' }, values: { cash: { EUR: 0 }, transfers: 50000 } }, acc, NOW);
  assert.equal(c.record.by, 'Panidak');
  assert.deepEqual(c.record.values.cash, { THB: 100000, USD: 1000, EUR: 0 });
  assert.equal(c.record.totals.cash, 100000 + 33000 + 50000, 'доллары по курсу дня, плюс переводы');
  assert.equal(c.record.totals.expected, null);
  assert.equal(c.record.rates.USD, 33, 'курс сохранён');
});

test('три источника, залоги, переводы, деньги владельца и проверка кассы', () => {
  report('2026-12-05', {
    income: [{ plate: '1234', item: 'rent', amount: 20000, currency: 'THB' }, { plate: '1234', item: 'deposit', amount: 5000, currency: 'THB' }],
    returned: [{ plate: '5555', item: 'deposit', amount: 3000, currency: 'THB' }],
    expenses: [{ category: 'Fuel', amount: 1500, currency: 'THB' }],
    totals: { closingThb: 120000 }, foreignCash: [{ amount: 1000, currency: 'USD' }]
  });
  move('2026-12-05T10:00:00+07:00', 'in', 'issue', 'rent', 8000, 'transfer', '1234');
  move('2026-12-05T10:05:00+07:00', 'in', 'issue', 'deposit', 5000, 'cash', '1234');
  expense('2026-12-05', 1500, 'fuel');
  expense('2026-12-05', 2000, 'personal');

  const d = dayClose('2026-12-05', acc, NOW);
  assert.deepEqual([d.income.r, d.income.g, d.income.p], [20000, 0, 8000]);
  assert.deepEqual([d.expense.r, d.expense.g, d.expense.p], [1500, 0, 1500], 'личные — не расход');
  assert.equal(d.deposits.taken, 5000, 'один залог в отчёте и в портале — один');
  assert.equal(d.deposits.returned, 3000);
  assert.equal(d.deposits.held, 5000);
  assert.equal(d.deposits.heldCars, 1);
  assert.equal(d.transfers.p, 50000 + 8000, 'вчера + перевод за день');
  assert.equal(d.owner.out, 2000);
  assert.equal(d.prev.total, 183000);

  const picks = { income: 'r', expense: 'r', cash: { THB: 'm', USD: 'r', EUR: 'm' }, transfers: 'p' };
  // Должно быть: 183 000 + 20 000 − 1 500 + 5 000 − 3 000 − 2 000 = 201 500 → наличных ฿ 201 500 − 33 000 − 58 000
  assert.throws(() => closeDay({ day: '2026-12-05', picks, values: { cash: { THB: 120000, EUR: 0 } } }, acc, NOW), err('comment_needed'), 'не сходится — нужен комментарий');
  const c = closeDay({ day: '2026-12-05', picks, values: { cash: { THB: 110500, EUR: 0 } } }, acc, NOW);
  const t = c.record.totals;
  assert.equal(t.cash, 201500);
  assert.equal(t.expected, 201500);
  assert.equal(t.diff, 0);
  assert.equal(t.profit, 18500);
  assert.equal(t.operational, 201500 - 5000);
  assert.deepEqual(c.changed, []);
});

test('исправить закрытый день — только с комментарием; историю видят владелец и админ', () => {
  const picks = { income: 'p', expense: 'r', cash: { THB: 'm', USD: 'r', EUR: 'm' }, transfers: 'p' };
  assert.throws(() => closeDay({ day: '2026-12-05', picks, values: { cash: { THB: 98500, EUR: 0 } } }, acc, NOW), err('edit_comment_needed'));
  const c = closeDay({ day: '2026-12-05', picks, values: { cash: { THB: 98500, EUR: 0 } }, comment: 'аренду 1234 перевели, в отчёте нет' }, acc, NOW);
  assert.equal(c.record.values.income, 8000);
  assert.equal(c.record.edits, 1);
  assert.equal(c.history.length, 0, 'бухгалтеру история не видна');
  const o = dayClose('2026-12-05', owner, NOW);
  assert.deepEqual(o.history.map((h) => h.action), ['edit', 'close']);
  assert.equal(o.history[0].before.values.income, 20000);
  assert.equal(o.history[0].after.values.income, 8000);
  assert.equal(o.history[0].comment, 'аренду 1234 перевели, в отчёте нет');
});

test('запись задним числом: «⚠ изменился после закрытия»', () => {
  assert.equal(closesBetween('2026-12-01', '2026-12-07', NOW).days['2026-12-05'].state, 'closed');
  expense('2026-12-05', 700, 'delivery');
  const d = dayClose('2026-12-05', acc, NOW);
  assert.deepEqual(d.changed, [{ key: 'expense', src: 'p', was: 1500, now: 2200 }]);
  assert.equal(closesBetween('2026-12-01', '2026-12-07', NOW).days['2026-12-05'].state, 'changed');
});

test('удержали из залога — в прибыль дня возврата; залога в кассе больше нет', () => {
  move('2026-12-06T15:00:00+07:00', 'out', 'deposit_refund', 'deposit', 4000, 'cash', '1234');
  const d = dayClose('2026-12-06', acc, NOW);
  assert.equal(d.deposits.withheld, 1000);
  assert.equal(d.deposits.held, 0);
  assert.equal(d.deposits.returned, 4000);
});

test('месяц: закрыть, когда закрыты все дни и нет ⚠; открыть — владелец с комментарием', () => {
  assert.throws(() => setMonthClose({ month: '2026-12', close: true }, acc, NOW), err('month_not_over'));
  assert.throws(() => setMonthClose({ month: '2026-11', close: true }, acc, NOW), err('days_open'));
  const own = { income: 'm', expense: 'm', cash: { THB: 'm', USD: 'm', EUR: 'm' }, transfers: 'm' };
  for (let d = '2026-11-01'; d <= '2026-11-30'; d = addDays(d, 1)) {
    closeDay({ day: d, picks: own, values: { income: 1000, expense: 200, cash: { THB: 800 * Number(d.slice(8)), USD: 0, EUR: 0 }, transfers: 0 } }, acc, NOW);
  }
  const st = monthClose('2026-11', NOW);
  assert.equal(st.closedDays, 30);
  assert.equal(st.totals.income, 30000);
  assert.equal(st.totals.profit, 24000);
  assert.equal(st.totals.diff, 0, 'каждый день: вчера + 1 000 − 200');
  assert.equal(st.cashEnd.total, 24000);

  assert.throws(() => setMonthClose({ month: '2026-11', close: true }, manager, NOW), err('check_not_allowed'));
  const m = setMonthClose({ month: '2026-11', close: true }, acc, NOW);
  assert.equal(m.record.by, 'Panidak');
  assert.throws(() => closeDay({ day: '2026-11-10', picks: own, values: { income: 1, expense: 0, cash: { THB: 1, USD: 0, EUR: 0 }, transfers: 0 }, comment: 'x' }, acc, NOW), err('month_closed'));
  assert.throws(() => setMonthClose({ month: '2026-11', close: false, comment: 'ошибка' }, acc, NOW), err('owner_only'));
  assert.throws(() => setMonthClose({ month: '2026-11', close: false }, owner, NOW), err('edit_comment_needed'));
  setMonthClose({ month: '2026-11', close: false, comment: 'нашли расход за 10-е' }, owner, NOW);
  assert.equal(getClose('2026-11'), null);
});
