// Запрос выплаты комиссии агентом (решения владельца 13.12): «Ожидается» (аванс) и «Начислено», задача
// финансисту, «Перевёл» / «Выдал из кассы» / «Зачёл из наличных» / «После окончания аренды», долг, расход «Комиссия агентам».
// Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/documents.js');
const access = await import('../src/access.js');
const { saveSource, sourceById } = await import('../src/marketing.js');
const money = await import('../src/agentMoney.js');
const payouts = await import('../src/agentPayouts.js');
const agentMod = await import('../src/agent.js');
const { addCashMove } = await import('../src/cashMoves.js');

const admin = { email: 'boss@test.dev', name: 'Test Boss', role: 'admin' };
const role = access.saveRole({ name: 'Test payout agent', perms: { agent_mode: 'on', op_booking: 'edit' } }, admin.email);
const sourceId = saveSource({ name: 'Test Palm Desk', kind: 'agent', code: 'testpalm', costType: 'commission', costValue: 10 });
access.saveStaff({ name: 'Test Agent P', email: 'agent.p@test.dev', roleId: role.id, sourceId }, admin.email, { isAdminEmail: () => false });
access.saveStaff({ name: 'Test Accountant', email: 'fin@test.dev', roleId: 'finance' }, admin.email, { isAdminEmail: () => false });
const row = access.allStaff().find((s) => s.email === 'agent.p@test.dev');
const agent = { id: row.id, email: row.email, name: row.name, role: role.id, sourceId };
const finance = { email: 'fin@test.dev', name: 'Test Accountant', role: 'finance' };
const now = () => new Date().toISOString();

/** Бронь агента из портала: черновик операции (сделан) + метка «от агента» */
function booking(total, from, to, plate) {
  const form = { bookFrom: from, bookTo: to, total: String(total) };
  const opId = Number(db.raw.prepare("INSERT INTO op_drafts (staff_email, status, form, created_at, updated_at) VALUES (?, 'done', ?, ?, ?)")
    .run(agent.email, JSON.stringify(form), now(), now()).lastInsertRowid);
  db.raw.prepare(`INSERT INTO agent_marks (ref, state, plates, model, date_from, date_to, source_id, created_at, updated_at)
    VALUES (?, 'set', ?, 'Test Scooter', ?, ?, ?, ?, ?)`).run(`op:${opId}`, plate, from, to, sourceId, now(), now());
  return opId;
}
const picture = () => {
  const s = sourceById(sourceId);
  const expected = money.expectedOf(s, new Map());
  money.settleAdvances(s, expected);
  return money.payoutPicture(s, expected, true);
};
const tasks = () => db.raw.prepare('SELECT * FROM internal_requests ORDER BY id').all();

test('ожидается: брони агента, что не закончились; прошедшие и отменённые — нет', () => {
  booking(13000, '2099-01-10', '2099-01-19', '7101');
  booking(5000, '2000-01-01', '2000-01-05', '7102');
  const pic = picture();
  assert.equal(pic.items.length, 1);
  assert.equal(pic.items[0].commission, 1300);
  assert.equal(pic.expected, 1300);
  assert.equal(pic.accruedDue, 0);
  assert.equal(pic.available, 1300);
});

test('разбивка: сначала начисленное, потом авансы по ближайшему окончанию; долг вычитается', () => {
  const pic = {
    accruedDue: 500, debt: 0,
    items: [{ key: 'a', to: '2099-01-05', available: 300 }, { key: 'b', to: '2099-02-01', available: 1000 }]
  };
  assert.deepEqual(money.allocate(pic, 700).map((l) => [l.kind, l.key || null, l.amount]), [['accrued', null, 500], ['advance', 'a', 200]]);
  assert.equal(money.allocate(pic, 2000), null);
  const withDebt = { accruedDue: 0, debt: 400, items: pic.items };
  // Хочет 600: авансом выдаём 1 000, из них 400 — в счёт долга
  assert.deepEqual(money.allocate(withDebt, 600).map((l) => [l.kind, l.amount]), [['debt', -400], ['advance', 300], ['advance', 700]]);
});

test('запрос выплаты: задача финансисту, второй запрос — нельзя, сумма не больше доступной', async () => {
  await assert.rejects(payouts.requestPayout(agent, { amount: 5000 }), { code: 'above_available' });
  const r = await payouts.requestPayout(agent, { payoutTo: 'Test Bank 123' });
  assert.equal(r.amount, 1300);
  assert.equal(r.advance, 1300);
  assert.equal(r.accrued, 0);
  assert.equal(sourceById(sourceId).payoutTo, 'Test Bank 123');
  const t = tasks().at(-1);
  assert.equal(t.assignee_email, 'fin@test.dev');
  assert.match(t.title, /1,300 ฿/);
  assert.match(t.details, /Test Bank 123/);
  await assert.rejects(payouts.requestPayout(agent, {}), { code: 'payout_open' });
  // В кабинете: можно запросить 0 — запрос уже открыт
  assert.equal(picture().available, 0);
  // Владельцу и админу — строка ⚠ (уведомление)
  const p = payouts.payoutProblems('ru');
  assert.equal(p.length, 1);
  assert.match(p[0].title, /Test Agent P/);
});

test('«После окончания аренды»: только для аванса; в день окончания — снова задача финансисту', async () => {
  const open = payouts.payoutRequestsList().open[0];
  assert.equal(open.canLater, true);
  await assert.rejects(payouts.closePayout(agent, { id: open.id, how: 'later' }), { code: 'read_only' });
  const r = await payouts.closePayout(finance, { id: open.id, how: 'later' });
  assert.equal(r.state, 'wait');
  assert.equal(r.waitUntil, '2099-01-19');
  assert.equal(await payouts.reopenDuePayouts('2099-01-18'), 0);
  const before = tasks().length;
  assert.equal(await payouts.reopenDuePayouts('2099-01-19'), 1);
  assert.equal(tasks().length, before + 1);
  assert.equal(payouts.payoutRequestsList().open[0].state, 'open');
});

test('«Перевёл»: аванс в кабинете, расход «Комиссия агентам», задача закрыта', async () => {
  const open = payouts.payoutRequestsList().open[0];
  await assert.rejects(payouts.closePayout(finance, { id: open.id, how: 'transfer', amount: 9999 }), { code: 'above_request' });
  const r = await payouts.closePayout(finance, { id: open.id, how: 'transfer', method: 'transfer' });
  assert.equal(r.state, 'done');
  const rows = db.raw.prepare('SELECT * FROM agent_payouts WHERE request_id = ?').all(open.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].advance, 1);
  assert.equal(rows[0].amount, 1300);
  const exp = db.raw.prepare("SELECT * FROM expenses WHERE category = 'agents'").all();
  assert.equal(exp.length, 1);
  assert.equal(exp[0].thb, 1300);
  assert.equal(exp[0].method, 'transfer');
  assert.equal(tasks().filter((t) => t.title.includes('Test Agent P')).every((t) => t.stage === 'done'), true);
  // Аванс выплачен — больше по этой брони просить нечего
  const pic = picture();
  assert.equal(pic.items[0].advancePaid, 1300);
  assert.equal(pic.available, 0);
});

test('бронь отменили — аванс становится долгом; долг уходит из сданных наличных', () => {
  const opId = Number(db.raw.prepare("SELECT ref FROM agent_marks WHERE plates = '7101'").get().ref.slice(3));
  db.raw.prepare("UPDATE op_drafts SET state = 'cancelled' WHERE id = ?").run(opId);
  const pic = picture();
  assert.equal(pic.items.length, 0);
  assert.equal(pic.debt, 1300);
  const cash = agentMod.agentCash(row);
  assert.equal(cash.debt, 1300);
  assert.equal(cash.commissionDue, 0);
});

test('сдача наличных: сначала в счёт долга; на руках остаётся то, что сверх', async () => {
  addCashMove({ dir: 'in', kind: 'rent', category: 'rent', amount: 2000, currency: 'THB', method: 'cash' }, agent);
  let cash = agentMod.agentCash(row);
  assert.equal(cash.onHand.THB, 2000);
  // Вернуть в офис: 2 000 наличными + 1 300 долга
  assert.equal(cash.toOffice.THB, 3300);
  const { Readable } = await import('node:stream');
  const post = (body) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers: { 'content-type': 'application/json' } });
  const res = { writeHead() { return res; }, setHeader() {}, end() {} };
  await agentMod.agentCashHandover(admin, post({ staffId: row.id, amount: 2000, currency: 'THB' }), res);
  cash = agentMod.agentCash(row);
  assert.equal(cash.debt, 0);
  // 1 300 закрыли долг, из наличных сданы 700 — на руках 1 300
  assert.equal(cash.onHand.THB, 1300);
  assert.equal(cash.handovers[0].debt, 1300);
});

test('«Зачёл из наличных»: только если батов на руках хватает; расход — из рук агента', async () => {
  booking(20000, '2099-03-01', '2099-03-11', '7103');
  const r = await payouts.requestPayout(agent, { amount: 1500 });
  await assert.rejects(payouts.closePayout(finance, { id: r.id, how: 'cash' }), { code: 'not_enough_cash' });
  const ok = await payouts.closePayout(finance, { id: r.id, how: 'cash', amount: 1000 });
  assert.equal(ok.doneAmount, 1000);
  const cash = agentMod.agentCash(row);
  assert.equal(cash.onHand.THB, 300);
  const exp = db.raw.prepare("SELECT * FROM expenses WHERE category = 'agents' ORDER BY id DESC").get();
  assert.equal(exp.by_email, 'agent.p@test.dev');
  assert.equal(exp.method, 'cash');
});

test('«Выдал наличными из кассы»: расход — наличными того, кто выдал; наличные агента не трогаем', async () => {
  booking(30000, '2099-04-01', '2099-04-11', '7104');
  const before = agentMod.agentCash(row).onHand.THB;
  const r = await payouts.requestPayout(agent, { amount: 500 });
  const ok = await payouts.closePayout(finance, { id: r.id, how: 'till', photo: 'не картинка' });
  assert.equal(ok.doneHow, 'till');
  assert.equal(ok.doneMethod, 'cash');
  const exp = db.raw.prepare("SELECT * FROM expenses WHERE category = 'agents' ORDER BY id DESC").get();
  assert.equal(exp.by_email, 'fin@test.dev');
  assert.equal(exp.method, 'cash');
  assert.equal(exp.thb, 500);
  assert.equal(agentMod.agentCash(row).onHand.THB, before);
  const paid = db.raw.prepare('SELECT * FROM agent_payouts WHERE request_id = ?').all(r.id);
  assert.equal(paid[0].method, 'cash');
  // Старый вид формы: «Перевёл» со способом «наличные» — тоже из кассы
  const r2 = await payouts.requestPayout(agent, { amount: 200 });
  const ok2 = await payouts.closePayout(finance, { id: r2.id, how: 'transfer', method: 'cash' });
  assert.equal(ok2.doneHow, 'till');
  assert.equal(tasks().filter((t) => t.title.includes('Test Agent P')).every((t) => t.stage === 'done'), true);
});

test('агент отменяет свой открытый запрос; чужой — нельзя', async () => {
  const r = await payouts.requestPayout(agent, {});
  await assert.rejects(payouts.cancelPayout({ email: 'x@test.dev', sourceId: 99999 }, r.id), { code: 'not_found' });
  const c = await payouts.cancelPayout(agent, r.id);
  assert.equal(c.state, 'cancelled');
  assert.equal(payouts.payoutRequestsList().open.length, 0);
});
