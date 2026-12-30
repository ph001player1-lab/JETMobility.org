// Одна оплата, а в отчёте переставлены две цифры: 973 $ у бухгалтера и 937 $ у менеджера (решение владельца 30.12).
// Залог сошёлся — Аналитик склеивает сам; залога нет — спрашивает, сравнивая аренду с арендой в той валюте, в которой
// платили. Ответ суммами («rent 973 USD and deposit 500 USD») — тоже ответ. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const tw = await import('../src/moneyTwins.js');
const money = await import('../src/analystMoney.js');
const ask = await import('../src/analystAsk.js');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const at = (day, hm = '10:00') => new Date(Date.parse(`${day}T${hm}:00+07:00`)).toISOString();
db.setSetting('fx_rates', JSON.stringify({ fetchedAt: new Date().toISOString(), rates: { THB: 1, USD: 34, EUR: 36 } }));

function report(id, ts, plate, usd, deposit, kind = 'issue') {
  const lines = [`Rent: ${usd * 34} thb/ ${usd} usd`, ...(deposit ? [`Deposit: ${deposit} usd`] : []), `Total: ${usd + deposit} usd (received in cash)`];
  const keys = ['rent', ...(deposit ? ['deposit'] : []), 'received'];
  const data = { fields: { money: lines.map((text, i) => ({ key: keys[i], text, cash: /cash/.test(text) })) }, plates: [{ plate, model: 'Test Scooter' }] };
  run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data) VALUES (?, 'test', ?, 'man@test', 'Test Manager', ?, ?, 'parsed', ?)",
    id, ts, `Rented\nTest Scooter #${plate}\n\n${lines.join('\n')}`, kind, JSON.stringify(data));
}
const move = (ts, usd, plate, category) => Number(run(`INSERT INTO cash_moves (at, dir, kind, category, amount, currency, thb, method, plate, note, by_email, by_name)
    VALUES (?, 'in', 'income', ?, ?, 'USD', ?, 'cash', ?, NULL, 'acc@test', 'Test Accountant')`, ts, category, usd, usd * 34, plate).lastInsertRowid);
const near = () => tw.nearTwins(Date.parse('2026-12-01T00:00:00+07:00'));
const of = (id) => near().find((c) => c.group.id === id);

// 8601: аренда 973 ↔ 937, залог 500 = 500
report('s1', at('2026-12-11', '18:00'), '8601', 937, 500);
const r1 = move(at('2026-12-10', '18:30'), 973, '8601', 'rent');
const d1 = move(at('2026-12-10', '18:31'), 500, '8601', 'deposit');
// 8602: те же цифры, но залога нет — доказательства нет
report('s2', at('2026-12-11', '19:00'), '8602', 937, 0);
move(at('2026-12-11', '12:00'), 973, '8602', 'rent');
// 8603: залог сошёлся, но сумма другая, а не переставленная
report('s3', at('2026-12-11', '20:00'), '8603', 930, 500);
move(at('2026-12-11', '12:00'), 973, '8603', 'rent');
move(at('2026-12-11', '12:01'), 500, '8603', 'deposit');

test('переставлены две цифры — и только они', () => {
  for (const [a, b] of [[973, 937], [937, 973], [1450, 1540], [12300, 13200]]) assert.equal(tw.swappedDigits(a, b), true, `${a} ${b}`);
  for (const [a, b] of [[973, 973], [973, 930], [973, 397], [973, 9730], [100, 1000]]) assert.equal(tw.swappedDigits(a, b), false, `${a} ${b}`);
});

test('залог сошёлся — Аналитик склеивает сам, без вопроса; отменить можно', async () => {
  const c = of('s1');
  assert.deepEqual([c.rule, c.part, c.portals[0].id], ['twin_typo', 'rent', `pm${r1}`]);
  assert.ok(c.conf >= 90 && c.why.includes('swap'));
  const props = [];
  await money.moneyProposals(Date.parse('2026-12-12T12:00:00+07:00'), props, [], { openKeys: [], gone: () => {} });
  const p = props.find((x) => x.kind === 'twin' && x.data.group.id === 's1' && x.rule === 'twin_typo');
  assert.ok(p, 'делает сам, а не спрашивает');
  await money.moneyApply(p, { name: 'Аналитик' });
  const linked = (id) => tw.twinMap().byPortal.get(id)?.groupId;
  assert.equal(linked(r1), 's1');
  assert.equal(tw.countedPortalRows().find((r) => r.id === `pm${r1}`).m.revenue, 0, 'аренда посчитана один раз');
  assert.equal(money.moneyUndo('twin', p.data), true);
  assert.equal(linked(r1), undefined);
  assert.ok(d1);
});

test('без залога и с другой суммой — сам не склеивает', () => {
  assert.notEqual(of('s2')?.rule, 'twin_typo');
  assert.notEqual(of('s3')?.rule, 'twin_typo');
});

/** Догадка, как её хранит Аналитик */
const hyp = { kind: 'twin', rule: 'twin_close', data: {
  portals: [{ id: 1, day: '2026-12-28', thb: 33085, what: 'rent', cur: { currency: 'USD', amount: 973 } }],
  group: { id: 'x', day: '2026-12-29', kind: 'issue', author: 'Test Manager', plate: '8601', model: 'Test Scooter', total: 49244, revenue: 32110, deposit: 17025, text: 'Rented\nTest Scooter #8601\n\nFrom: 28.12.26\nTo: 27.01.27\n\nRent: 32,110 thb/ 937 usd\nDeposit: 500 usd\n\nTotal: 1,437 usd (received in cash)' },
  part: 'rent', partThb: 32110, partCur: { currency: 'USD', amount: 937 }, diff: 975, why: ['close'] } };
const opts = [{ key: 'same' }, { key: 'apart' }];

test('вопрос бухгалтеру: аренда с арендой, в той валюте, в которой платили', () => {
  const t = ask.accQuestionThai(hyp);
  assert.match(t, /973 USD/);
  assert.match(t, /937 USD/);
  assert.match(t, /Test Scooter #8601/);
  assert.equal((t.match(/ค่าเช่า/g) || []).length, 2, 'аренда названа с обеих сторон');
  assert.doesNotMatch(t, /49,?244|33,?085|undefined|null|NaN/);
});

test('вопрос о залоге сравнивает залог с залогом, в батах', () => {
  const t = ask.accQuestionThai({ ...hyp, data: { ...hyp.data, part: 'deposit', partThb: 8000, partCur: null, portals: [{ id: 1, day: '2026-12-29', thb: 7900, what: 'deposit' }] } });
  assert.match(t, /7,900/);
  assert.match(t, /8,000/);
  assert.equal((t.match(/เงินมัดจำ/g) || []).length, 2);
});

test('ответ своими словами с верными суммами — ответ «одна оплата»', () => {
  for (const t of ["I don't understand about this. I received from rent 973 USD and Deposit 500 USD. How I can choose?", 'rent 973 usd + deposit 500 usd', '973 USD', 'получила 973 доллара аренда и 500 залог', 'ค่าเช่า 973 USD มัดจำ 500 USD', '33,085 baht']) {
    assert.deepEqual([ask.ruleAnswer(hyp, opts, t)?.key, ask.ruleAnswer(hyp, opts, t)?.how], ['same', 'sums'], t);
  }
});

test('«две оплаты», чужая сумма и «не 937» правилом не решаются', () => {
  for (const t of ['two payments, 973 USD and 937 USD', 'another 973 USD', 'anoter payment 973 USD', 'No, 973 USD', 'I received 700 USD', 'I got 1,473 USD total', '937 USD', '973 USD and 200 USD', 'не знаю, 973 USD', 'это другие деньги, 973 USD']) {
    assert.notEqual(ask.ruleAnswer(hyp, opts, t)?.key, 'same', t);
  }
  assert.equal(ask.ruleAnswer(hyp, opts, '1')?.key, 'same');
  assert.equal(ask.ruleAnswer(hyp, opts, '2')?.key, 'apart');
});

test('«какая сумма верна?»: сумма вместо номера; «2,049 THB» — не вариант 2', () => {
  const h = { kind: 'money', data: { rental: { plate: '8601' }, contract: 44760, group: 42049, received: 2049 } };
  const list = [{ key: 'contract' }, { key: 'group' }, { key: 'portal' }];
  assert.equal(ask.ruleAnswer(h, list, '44760')?.key, 'contract');
  assert.equal(ask.ruleAnswer(h, list, 'It is 42,049 baht')?.key, 'group');
  assert.equal(ask.ruleAnswer(h, list, '2,049 THB')?.key, 'portal');
  assert.equal(ask.ruleAnswer(h, list, '2')?.key, 'group');
  assert.equal(ask.ruleAnswer(h, list, '999 baht'), null);
});
