// Сверка с бухгалтером: отметки «сверено» по дням и за месяц; что бухгалтер внесла в портал сама
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const { canCheck, setCheck, getCheck, checksBetween, checkedDaysOf } = await import('../src/finChecks.js');
const { staffOps } = await import('../src/opsRegistry.js');
const { todayIso } = await import('../src/dates.js');

const NOW = Date.parse('2026-12-07T10:00:00+07:00');
const owner = { email: 'boss@test', name: 'Boss', role: 'owner' };
const acc = { email: 'acc@test', name: 'Panidak', role: 'finance' };
const manager = { email: 'm@test', name: 'Nic', role: 'manager' };

test('отмечать «сверено» могут финансист, владелец и админ — не менеджер', () => {
  assert.equal(canCheck(acc), true);
  assert.equal(canCheck(owner), true);
  assert.equal(canCheck({ email: 'a@test', role: 'admin' }), true);
  assert.equal(canCheck(manager), false);
});

test('день: отметка с комментарием, кто и когда; снять; будущий день — нельзя', () => {
  const c = setCheck({ key: '2026-12-04', done: true, comment: '  CBR650R — уточнить\nсумму  ' }, acc, NOW);
  assert.equal(c.done, true);
  assert.equal(c.by, 'Panidak');
  assert.equal(c.comment, 'CBR650R — уточнить сумму');
  assert.equal(c.at, new Date(NOW).toISOString());

  setCheck({ key: '2026-12-03', done: false, comment: 'ждём отчёт' }, acc, NOW);
  const all = checksBetween('2026-12-01', '2026-12-07');
  assert.equal(all['2026-12-04'].done, true);
  assert.equal(all['2026-12-03'].done, false, 'только комментарий — не сверено');
  assert.equal(all['2026-12-03'].comment, 'ждём отчёт');
  assert.deepEqual(checkedDaysOf('2026-12'), ['2026-12-04']);

  setCheck({ key: '2026-12-03', done: false, comment: '' }, acc, NOW);
  assert.equal(getCheck('2026-12-03'), null, 'снято и без комментария — записи нет');

  assert.throws(() => setCheck({ key: '2026-12-08', done: true }, acc, NOW), { code: 'bad_key' });
  assert.throws(() => setCheck({ key: '2027-01', done: true }, acc, NOW), { code: 'bad_key' });
  assert.throws(() => setCheck({ key: 'bad', done: true }, acc, NOW), { code: 'bad_key' });
});

test('месяц: текущий сверен — настройка для «Игры»; прошлый — её не трогает', () => {
  const month = todayIso(NOW).slice(0, 7);
  setCheck({ key: '2026-11', done: true }, owner, NOW);
  assert.equal(getCheck('2026-11').done, true);
  assert.equal(db.getSetting('fin_audit_at'), null, 'ноябрь — «Игра» про декабрь не знает');

  setCheck({ key: month, done: true }, acc, NOW);
  assert.equal(db.getSetting('fin_audit_at'), new Date(NOW).toISOString());
  assert.equal(checksBetween('2026-12-04', '2026-12-04')[month].by, 'Panidak', 'отметка месяца — в ответе за дни этого месяца');

  setCheck({ key: month, done: false }, owner, NOW);
  assert.equal(db.getSetting('fin_audit_at'), '', 'сняли — «Игра» снова показывает ⚠');
});

test('что бухгалтер внесла сама: «＋ Операция» по дню записи, расход — по дате чека, отменённая — с пометкой', () => {
  const ins = db.raw.prepare(`INSERT INTO op_drafts (staff_email, staff_name, hint, form, status, done_at, state, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'done', ?, ?, ?, ?)`);
  const op = (email, kind, at, state = null) => Number(ins.run(email, email === acc.email ? 'Panidak' : 'Nic', kind, JSON.stringify({ kind }), at, state, at, at).lastInsertRowid);
  const exp = db.raw.prepare(`INSERT INTO expenses (date, amount, currency, thb, category, plate, by_email, by_name, created_at, op_id, method)
    VALUES (?, ?, 'THB', ?, ?, ?, ?, ?, ?, ?, 'cash')`);

  // 7 дек.: расход за 4 дек. (дата чека), возврат залога, дубль отменён; чек без операции; чужая операция
  const e1 = op(acc.email, 'expense', '2026-12-07T00:49:00Z');
  exp.run('2026-12-04', 600, 600, 'fuel', '4596', acc.email, 'Panidak', '2026-12-07T00:49:00Z', e1);
  op(acc.email, 'deposit_refund', '2026-12-07T00:58:00Z');
  op(acc.email, 'deposit_refund', '2026-12-07T00:37:00Z', 'cancelled');
  exp.run('2026-12-07', 129, 129, 'delivery', null, acc.email, 'Panidak', '2026-12-07T01:00:00Z', null);
  op(manager.email, 'income', '2026-12-07T02:00:00Z');

  const emails = new Set([acc.email]);
  const d4 = staffOps(emails, '2026-12-04', '2026-12-04', owner);
  assert.equal(d4.length, 1);
  assert.equal(d4[0].kind, 'expense');
  assert.equal(d4[0].moneyOut, 600);
  assert.equal(d4[0].expenseDay, '2026-12-04', 'внесён 7 дек., а считается 4 дек.');

  const d7 = staffOps(emails, '2026-12-07', '2026-12-07', owner);
  assert.deepEqual(d7.map((x) => [x.kind, x.state]), [['deposit_refund', 'cancelled'], ['deposit_refund', 'done'], ['receipt', 'done']]);
  assert.equal(d7[2].moneyOut, 129);
  assert.ok(d7.every((x) => x.by === 'Panidak'), 'только её записи');

  assert.equal(staffOps(new Set(), '2026-12-01', '2026-12-07', owner).length, 0);
});
