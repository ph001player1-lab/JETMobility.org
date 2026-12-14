// Daily Report бухгалтера: модель и итоги, разбор её листа Excel, раскладка Google-листа,
// отчёт в «Закрытие дня», текст итога дня для группы. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const fd = await import('../src/finDaily.js');
const { dayClose, closeDay, setMonthClose } = await import('../src/finClose.js');
const { reportOfDay, finMessages } = await import('../src/finbot.js');

const NOW = Date.parse('2026-12-07T10:00:00+07:00');
const acc = { email: 'acc@test', name: 'Accountant', role: 'finance' };
const owner = { email: 'boss@test', name: 'Boss', role: 'owner' };
const manager = { email: 'm@test', name: 'Manager', role: 'manager' };
db.setSetting('fx_rates', JSON.stringify({ fetchedAt: new Date().toISOString(), rates: { THB: 1, USD: 33, EUR: 36 } }));
const err = (code) => (e) => e.code === code;

const line = (text, amount = null, currency = 'THB', method = 'cash') => ({ text, amount, currency, method });
const REPORT = {
  vault: 10000,
  income: [
    { title: 'Scooter A (1111)', lines: [line('Rent', 3000), line('Deposit', 200, 'USD'), line('Delivery', 500)] },
    { title: 'Car B (2222)', lines: [line('Rent + delivery', 120, 'USDT', 'transfer'), line('(transferred)'), line('Booking received', 2000)] }
  ],
  returned: [{ title: 'Car C (3333)', lines: [line('Deposit', 5000)] }],
  expenses: [
    { title: 'Fuel', lines: [line('Scooter A (1111)', 300)] },
    { title: 'Workshop', lines: [line('Car B (2222)'), line('Brake pads', 700), line('Oil', 400)] }
  ],
  safe: { USD: 1200, EUR: 50 },
  account: 25000
};

test('итоги: в кассу — только наличные баты; валюта и переводы отдельно', () => {
  const rep = fd.cleanReport(REPORT);
  const t = fd.totalsOf(rep);
  assert.equal(t.income, 5500);
  assert.equal(t.incomeSum, 15500, 'Vault + Income');
  assert.equal(t.returned, 5000);
  assert.equal(t.expenses, 1400);
  assert.equal(t.total, 9100, 'Total = Vault + Income − Returned − Expenses');
  assert.deepEqual(t.other.income, { cash: { USD: 200 }, transfer: { USDT: 120 } });
  assert.throws(() => fd.cleanReport({ income: [{ title: 'x', lines: [{ text: 'a', amount: -5 }] }] }), err('bad_amount'));
  assert.equal(fd.cleanReport({ income: [{ title: '', lines: [{ text: '', amount: '' }] }] }).income.length, 0, 'пустые блоки и строки убираются');
});

test('статья строки и номер машины', () => {
  assert.equal(fd.itemOf('Deposit'), 'deposit');
  assert.equal(fd.itemOf('1st month'), 'rent');
  assert.equal(fd.itemOf('Cash from office'), 'handover');
  assert.equal(fd.itemOf('From 20-28/01', 'Booking Scooter (x3)'), 'booking', 'по заголовку блока');
  assert.equal(fd.itemOf('car seat'), 'child_seat');
  assert.equal(fd.itemOf('Received'), 'other');
  assert.equal(fd.plateOf('MG3 (2474)'), '2474');
  assert.equal(fd.plateOf('Booking X (x4)'), '');
});

test('сохранённый отчёт — отчёт бухгалтера дня: главнее фото, «Закрытие дня» берёт его', () => {
  db.raw.prepare(`INSERT INTO fin_reports (message_id, source, ts, author_name, kind, status, day, data) VALUES ('ph1', 'wa', ?, 'Acc', 'image', 'parsed', '2026-12-05', ?)`)
    .run('2026-12-05T13:00:00.000Z', JSON.stringify({ income: [{ plate: '9', item: 'rent', amount: 1, currency: 'THB' }], totals: { closingThb: 1 } }));
  assert.throws(() => fd.saveDaily({ day: '2026-12-05', report: REPORT }, manager, NOW), err('check_not_allowed'));
  assert.throws(() => fd.saveDaily({ day: '2026-12-09', report: REPORT }, acc, NOW), err('bad_day'));
  const v = fd.saveDaily({ day: '2026-12-05', report: REPORT }, acc, NOW);
  assert.equal(v.saved, true);
  assert.equal(v.totals.total, 9100);
  const r = reportOfDay('2026-12-05');
  assert.equal(r.data.source, 'daily');
  assert.equal(r.data.totals.closingThb, 9100);
  assert.equal(r.data.vault, 10000);
  const inc = r.data.income;
  assert.deepEqual(inc.map((x) => [x.item, x.plate, x.amount, x.currency, x.inCashColumn]), [
    ['rent', '1111', 3000, 'THB', true], ['deposit', '1111', 200, 'USD', false], ['delivery', '1111', 500, 'THB', true],
    ['rent', '2222', 120, 'USDT', false], ['booking', '2222', 2000, 'THB', true]
  ]);
  assert.deepEqual(r.data.expenses.map((x) => [x.category, x.plate, x.text, x.amount]), [
    ['Fuel', '1111', 'Scooter A (1111)', 300], ['Workshop', '2222', 'Brake pads', 700], ['Workshop', '2222', 'Oil', 400]
  ], 'машина строкой без суммы — машина следующих расходов');
  assert.deepEqual(r.data.foreignCash, [{ amount: 1200, currency: 'USD' }, { amount: 50, currency: 'EUR' }]);
  assert.ok(!finMessages().some((m) => m.source === 'portal'), 'в журнал бота отчёт портала не попадает');

  const d = dayClose('2026-12-05', acc, NOW);
  assert.equal(d.report.cash.THB, 9100, 'касса из Daily Report');
  assert.equal(d.report.cash.USD, 1200);
  assert.equal(d.income.r, 3000 + 500 + 120 * 33 + 2000, 'приход: всё, кроме залога; USDT — по курсу доллара');

  // Следующий день: Vault = вчерашний Total, сейф и счёт — как вчера; Vault не равен — видно в prev
  const next = fd.dailyView('2026-12-06', acc, NOW);
  assert.equal(next.saved, false);
  assert.equal(next.report.vault, 9100);
  assert.deepEqual(next.report.safe, { USD: 1200, EUR: 50 });
  assert.equal(next.report.account, 25000);
  assert.deepEqual(next.prev, { day: '2026-12-05', total: 9100 });
  assert.ok(next.vehicles !== undefined && next.titles.includes('Fuel'));
});

test('месяц закрыт — отчёт не сохраняется', () => {
  db.raw.prepare("INSERT INTO fin_close (key, data, by_email, by_name, at) VALUES ('2026-11', '{}', 'boss@test', 'Boss', ?)").run(new Date().toISOString());
  assert.throws(() => fd.saveDaily({ day: '2026-11-20', report: REPORT }, owner, NOW), err('month_closed'));
  db.raw.prepare("DELETE FROM fin_close WHERE key = '2026-11'").run();
  assert.equal(typeof setMonthClose, 'function');
});

// Лист как в её файле: строка i — строка i+1 в Excel; пустые строки разделяют блоки
const SHEET = [
  ['Daily Report', 'Vault'],
  [46357, 20000, 'THB'],
  ['Income', null, null, 'Returned', null, null, 'Expenses'],
  ['Scooter A (1111)', null, null, 'Car C(3333)', null, null, 'Fuel'],
  ['Rent', 4000, 'THB', 'Deposit  300 USD', null, null, 'Scooter A (1111)', 200, 'THB'],
  ['Deposit            200 USD', null, null, null, null, null, 'Car B (2222)', 500, 'THB'],
  ['Rent+Delivery+box=181 usdt'],
  ['(transferred)', null, null, null, null, null, 'Workshop'],
  [null, null, null, null, null, null, 'Car B (2222)'],
  ['Car B (2222)', null, null, null, null, null, 'Clear code', 600, 'THB'],
  ['Rent 12,740  Rub'],
  ['Transferred 12,740 Rub', null, null, null, null, null, 'Car C(3333)'],
  ['Total 9,000 THB', null, null, null, null, null, 'Battery', 900, 'THB'],
  ['Received', 9000, 'THB'],
  [],
  ['Booking Scooter (x3)', null, null, null, null, null, 'Salary'],
  ['From 20-28/01/2027', 5000, 'THB', null, null, null, 'Staff 1 10,000-2000', 8000, 'THB'],
  [null, null, null, null, null, null, '(Advance)'],
  [],
  ['   200 USD', '=SUM', 'THB', '300 USD', 0, 'THB', null, 10200, 'THB'],
  [null, null, null, null, null, null, 'Total', 27800, 'THB'],
  [null, null, null, null, null, null, ' Jet Mobility Account.', 40000, 'THB'],
  [null, null, null, null, null, null, null, 450, 'EUR'],
  [null, null, null, null, null, null, null, 3000, 'USD']
];

test('её лист Excel → отчёт: блоки, валюта в тексте, переводы, сейф и счёт', () => {
  SHEET[19][1] = 38000;
  const got = fd.parseSheet(SHEET);
  assert.equal(got.day, '2026-12-01');
  assert.equal(got.total, 27800);
  const rep = got.report;
  assert.equal(rep.vault, 20000);
  assert.deepEqual(rep.income.map((g) => g.title), ['Scooter A (1111)', 'Car B (2222)', 'Booking Scooter (x3)']);
  assert.deepEqual(rep.income[0].lines, [
    line('Rent', 4000), line('Deposit', 200, 'USD'), line('Rent+Delivery+box', 181, 'USDT', 'transfer'), line('(transferred)')
  ]);
  assert.deepEqual(rep.income[1].lines, [line('Rent', 12740, 'RUB', 'transfer'), line('Transferred 12,740 Rub'), line('Total 9,000 THB'), line('Received', 9000)],
    '«Transferred …» — пояснение, строки выше — переводом; «Total … THB» без суммы в колонке — пояснение');
  assert.deepEqual(rep.returned, [{ title: 'Car C(3333)', lines: [line('Deposit', 300, 'USD')] }]);
  assert.deepEqual(rep.expenses.map((g) => [g.title, g.lines.length]), [['Fuel', 2], ['Workshop', 4], ['Salary', 2]],
    'машина без суммы — строка статьи, не новый блок');
  assert.deepEqual(rep.safe, { EUR: 450, USD: 3000 });
  assert.equal(rep.account, 40000);
  const t = fd.totalsOf(rep);
  assert.equal(t.total, 20000 + 4000 + 9000 + 5000 - 0 - (200 + 500 + 600 + 900 + 8000));
  assert.equal(fd.parseSheet([['Car list'], ['x']]), null, 'не отчёт — пропускаем');
});

test('Google-лист: раскладка A–I, формулы сумм и Total, сейф и счёт', () => {
  const rows = fd.sheetLayout('2026-12-05', fd.cleanReport(REPORT));
  const at = (ref) => {
    const c = ref.charCodeAt(0) - 65;
    return rows[Number(ref.slice(1)) - 1]?.[c] || null;
  };
  assert.deepEqual(at('A1'), { v: 'Daily Report' });
  // Дата — числом (не формулой DATE с запятыми: в русской локали таблицы это #ERROR!)
  assert.deepEqual(at('A2'), { n: 46361, date: true });
  assert.equal(fd.sheetSerial('2025-01-01'), 45658);
  assert.deepEqual(at('B2'), { n: 10000 });
  assert.equal(at('A3').y, true);
  assert.equal(at('G3').v, 'Expenses');
  assert.equal(at('A4').v, 'Scooter A (1111)');
  assert.deepEqual([at('A5').v, at('B5').n, at('C5').v], ['Rent', 3000, 'THB']);
  assert.equal(at('A6').v, 'Deposit  200 USD', 'валюта — текстом, не в колонке THB');
  assert.equal(at('B6'), null);
  assert.equal(at('G4').b, true, 'статьи расходов — жирным');
  // Блоки: Income 4..7, пусто, 9..12 → строка сумм после пустой строки
  const s = rows.findIndex((r) => r[7]?.f?.startsWith('=SUM')) + 1;
  assert.equal(at(`B${s}`).f, `=SUM(B2:B${s - 1})`);
  assert.equal(at(`E${s}`).f, `=SUM(E4:E${s - 1})`);
  assert.equal(at(`A${s}`).v, '200 USD');
  assert.deepEqual(at(`G${s + 1}`), { v: 'Total', b: true });
  assert.equal(at(`H${s + 1}`).f, `=B${s}-(E${s}+H${s})`);
  assert.deepEqual([at(`G${s + 2}`).v, at(`H${s + 2}`).n], ['Jet Mobility Account', 25000]);
  assert.deepEqual([at(`H${s + 3}`).n, at(`I${s + 3}`).v, at(`H${s + 4}`).n, at(`I${s + 4}`).v], [1200, 'USD', 50, 'EUR']);
  assert.ok(rows.every((r) => r.length === 9));
});

test('итог дня в группу: с Daily Report — весь отчёт, без него — цифры закрытия', () => {
  const view = { record: { values: { income: 5000, expense: 1000, cash: { THB: 9100, USD: 1200 }, transfers: 25000 }, totals: { diff: 0 }, deposits: { taken: 0, returned: 0 }, comment: '' } };
  const text = fd.dayClosedText('2026-12-05', view, acc, false);
  assert.match(text, /^✅ Day closed · 05\.12\.2026\nVault: 10,000 THB/);
  assert.match(text, /INCOME\nScooter A \(1111\)\n• Rent 3,000 THB\n• Deposit 200 USD/);
  assert.match(text, /• Rent \+ delivery 120 USDT \(transfer\)\n {3}\(transferred\)/);
  assert.match(text, /Total: 9,100 THB\nSafe: 1,200 USD · 50 EUR\nJet account: 25,000 THB\nCheck: ✓\n\[portal #day-2026-12-05 · Accountant\]$/);
  // Внизу «Vault» и «Income» — двумя строками, без «Vault + Income»
  assert.match(text, /\n\nVault: 10,000 THB\nIncome: [\d,]+ THB\nReturned: /);
  assert.doesNotMatch(text, /Vault \+ Income/);
  const plain = fd.dayClosedText('2026-12-03', { record: { ...view.record, totals: { diff: -350 }, comment: 'short 350' } }, acc, true);
  assert.match(plain, /^✏️ Day corrected · 03\.12\.2026\nIncome: 5,000 THB\nExpenses: 1,000 THB\nCash: 9,100 THB · 1,200 USD\nJet account: 25,000 THB\nCheck: −350 THB\nComment: short 350\n/);
});

test('закрыть день: сообщение берёт принятое закрытие', () => {
  const c = closeDay({ day: '2026-12-05', picks: { income: 'r', expense: 'r', cash: { THB: 'r', USD: 'r', EUR: 'r' }, transfers: 'm' }, values: { transfers: 25000 } }, acc, NOW);
  const text = fd.dayClosedText('2026-12-05', c, acc, false);
  assert.match(text, /Check: — \(no previous closed day\)/);
  assert.match(text, /Total: 9,100 THB/);
});

test('«Отправить в WhatsApp»: текст с тем, кто отправил; права; без группы — off', async () => {
  const rec = fd.getDaily('2026-12-05');
  const text = fd.dailyText(rec, acc);
  assert.match(text, /^📒 Daily Report · 05\.12\.2026\nFrom: Accountant \(portal\)\n\nVault: 10,000 THB/);
  assert.match(text, /Total: 9,100 THB/);
  assert.match(text, /\[portal #daily-2026-12-05 · Accountant\]$/);
  await assert.rejects(fd.sendDaily({ day: '2026-12-05' }, manager), err('check_not_allowed'));
  await assert.rejects(fd.sendDaily({ day: '2026-11-01' }, acc), err('not_saved'));
  const off = await fd.sendDaily({ day: '2026-12-05' }, acc, NOW);
  assert.equal(off.status, 'off');
  assert.equal(off.view.wa, null, 'не ушло — не отмечаем');
  db.setSetting('wabot_settings', JSON.stringify({ financeGroup: 'fin@g.us' }));
  const failed = await fd.sendDaily({ day: '2026-12-05' }, acc, NOW);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.view.wa, null);
  db.setSetting('wabot_settings', '{}');
});
