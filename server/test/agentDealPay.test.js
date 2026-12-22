// «💸 Выплатить» по сделке агента в «Маркетинге» (решение владельца 22.12): аванс по идущей аренде или выплата
// начисленной комиссии; откуда деньги — перевод / касса офиса / наличные владельца (касса не уменьшается) /
// из наличных агента; открытый запрос агента закрывается; удалить с расходом — только владелец и админ.
// И разовая правка: свободная выплата до начисления → аванс по аренде из средств владельца. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/documents.js');
const access = await import('../src/access.js');
const { saveSource } = await import('../src/marketing.js');
const payouts = await import('../src/agentPayouts.js');
const agentMod = await import('../src/agent.js');
const { addCashMove } = await import('../src/cashMoves.js');
const { portalExpensesBetween } = await import('../src/operations.js');
const { cashFlow } = await import('../src/balance.js');
const fixes = await import('../src/oneOffFixes.js');
const { can } = await import('../src/roles.js');

const admin = { email: 'boss@test.dev', name: 'Test Boss', role: 'admin' };
const finance = { email: 'fin@test.dev', name: 'Test Accountant', role: 'finance' };
const role = access.saveRole({ name: 'Test deal agent', perms: { agent_mode: 'on', op_booking: 'edit' } }, admin.email);
const sourceId = saveSource({ name: 'Test Lotus Desk', kind: 'agent', code: 'testlotus', costType: 'commission', costValue: 10 });
access.saveStaff({ name: 'Test Agent L', email: 'agent.l@test.dev', whatsapp: '66800000001', roleId: role.id, sourceId }, admin.email, { isAdminEmail: () => false });
access.saveStaff({ name: 'Test Accountant', email: 'fin@test.dev', roleId: 'finance' }, admin.email, { isAdminEmail: () => false });
const row = access.allStaff().find((s) => s.email === 'agent.l@test.dev');
const agent = { id: row.id, email: row.email, name: row.name, role: role.id, sourceId };
const nowIso = () => new Date().toISOString();
const today = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);

function booking(source, staffEmail, total, from, to, plate) {
  const form = { bookFrom: from, bookTo: to, total: String(total) };
  const opId = Number(db.raw.prepare("INSERT INTO op_drafts (staff_email, status, form, created_at, updated_at) VALUES (?, 'done', ?, ?, ?)")
    .run(staffEmail, JSON.stringify(form), nowIso(), nowIso()).lastInsertRowid);
  db.raw.prepare(`INSERT INTO agent_marks (ref, state, plates, model, date_from, date_to, source_id, created_at, updated_at)
    VALUES (?, 'set', ?, 'Test Car', ?, ?, ?, ?, ?)`).run(`op:${opId}`, plate, from, to, source, nowIso(), nowIso());
  return opId;
}
const view = () => payouts.agentMoneyView(admin, sourceId);
const expense = (id) => db.raw.prepare('SELECT * FROM expenses WHERE id = ?').get(id);
const payoutRow = (id) => db.raw.prepare('SELECT * FROM agent_payouts WHERE id = ?').get(id);
const post = (body) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers: { 'content-type': 'application/json' } });
const res = { writeHead() { return res; }, setHeader() {}, end() {} };

test('окно агента: плитки, идущая сделка с комиссией, телефон агента, права', async () => {
  booking(sourceId, agent.email, 13000, '2099-01-10', '2099-01-19', '7201');
  const v = await view();
  assert.equal(v.tiles.expected, 1300);
  assert.equal(v.deals.length, 1);
  assert.equal(v.deals[0].state, 'going');
  assert.equal(v.deals[0].due, 1300);
  assert.deepEqual(v.agents.map((a) => a.whatsapp), ['66800000001']);
  assert.equal(v.canPay, true);
  assert.equal(v.canDelete, true);
  const fin = await payouts.agentMoneyView(finance, sourceId);
  assert.equal(fin.canPay, true);
  assert.equal(fin.canDelete, false);
  assert.equal(v.tiles.expectedLeft, 1300);
  const sum = await payouts.agentMoneySummary([{ id: sourceId, kind: 'agent' }]);
  assert.equal(sum[sourceId].expected, 1300);
  assert.equal(sum[sourceId].expectedLeft, 1300);
  assert.equal(sum[sourceId].paid, 0);
  assert.deepEqual(sum[sourceId].plates, ['7201']);
});

test('проверки: права, способ, сумма не больше остатка, наличных агента не хватает', async () => {
  const key = (await view()).deals[0].key;
  await assert.rejects(payouts.payByDeal(agent, { sourceId, key, how: 'transfer' }), { code: 'read_only' });
  await assert.rejects(payouts.payByDeal(finance, { sourceId, key, how: 'bitcoin' }), { code: 'bad_how' });
  await assert.rejects(payouts.payByDeal(finance, { sourceId, key, how: 'transfer', amount: 5000 }), { code: 'above_due' });
  await assert.rejects(payouts.payByDeal(finance, { sourceId, key: 'nope', how: 'transfer' }), { code: 'unknown_deal' });
  await assert.rejects(payouts.payByDeal(finance, { sourceId, key, how: 'cash', amount: 100 }), { code: 'not_enough_cash' });
});

test('наличные владельца: аванс по сделке, расход «из средств владельца», касса не уменьшается', async () => {
  const key = (await view()).deals[0].key;
  const v = await payouts.payByDeal(finance, { sourceId, key, how: 'owner', amount: 1000, note: 'test' });
  const deal = v.deals.find((d) => d.key === key);
  assert.equal(deal.state, 'advance');
  assert.equal(deal.paid, 1000);
  assert.equal(deal.due, 300);
  const p = v.payouts[0];
  assert.equal(p.how, 'owner');
  assert.equal(p.advance, true);
  assert.equal(p.withExpense, true);
  const pr = payoutRow(p.id);
  assert.equal(pr.advance_key, key);
  const e = expense(pr.expense_id);
  assert.equal(e.category, 'agents');
  assert.equal(e.method, 'cash');
  assert.equal(e.owner_money, 1);
  assert.equal(e.thb, 1000);
  // В «Финансах» помечено; в движении денег — владелец внёс столько же в тот же день (касса не меняется)
  const x = portalExpensesBetween(Date.now() - 2 * 86400000, Date.now() + 2 * 86400000).find((r) => r.category === 'agents' && r.thb === 1000);
  assert.equal(x.ownerMoney, true);
  assert.equal(cashFlow(today(), today()).owner, 1000);
  // В списке источников: выплачено 1000 (аванс), «ещё ожидается» — комиссия минус аванс, как плитка в окне
  const sum = await payouts.agentMoneySummary([{ id: sourceId, kind: 'agent' }]);
  assert.equal(sum[sourceId].expected, 1300);
  assert.equal(sum[sourceId].expectedLeft, 300);
  assert.equal(sum[sourceId].paid, 1000);
  assert.equal(sum[sourceId].advance, 1000);
  assert.equal(v.tiles.expectedLeft, 300);
});

test('открытый запрос агента закрывается выплатой по сделке', async () => {
  const r = await payouts.requestPayout(agent, {});
  assert.equal(r.amount, 300);
  const key = (await view()).deals[0].key;
  const v = await payouts.payByDeal(finance, { sourceId, key, how: 'transfer', method: 'card' });
  assert.equal(v.open, null);
  const req = db.raw.prepare('SELECT * FROM agent_payout_requests WHERE id = ?').get(r.id);
  assert.equal(req.state, 'done');
  assert.equal(req.done_how, 'deal');
  const pr = payoutRow(v.payouts[0].id);
  assert.equal(pr.request_id, r.id);
  assert.equal(pr.method, 'card');
  assert.equal(v.deals[0].due, 0);
});

test('из наличных агента: только если хватает, расход из его рук', async () => {
  booking(sourceId, agent.email, 8000, '2099-02-01', '2099-02-09', '7202');
  addCashMove({ dir: 'in', kind: 'rent', category: 'rent', amount: 1000, currency: 'THB', method: 'cash' }, agent);
  const deal = (await view()).deals.find((d) => d.plates.includes('7202'));
  const v = await payouts.payByDeal(finance, { sourceId, key: deal.key, how: 'cash' });
  assert.equal(v.cashThb, 200);
  const e = expense(payoutRow(v.payouts[0].id).expense_id);
  assert.equal(e.by_email, 'agent.l@test.dev');
  assert.equal(e.owner_money, 0);
});

test('начисленная комиссия: свободная выплата раньше закрывает часть; «Выплатить» — остаток', async () => {
  const key = `${sourceId}|test-rent-1`;
  db.raw.prepare(`INSERT INTO agent_commissions (key, source_id, request_id, model, plates, date_from, date_to, sum, percent, amount, accrued_at)
    VALUES (?, ?, 0, 'Test Car', '7203', '2000-01-01', '2000-01-10', 5000, 10, 500, ?)`).run(key, sourceId, nowIso());
  db.raw.prepare(`INSERT INTO agent_payouts (source_id, amount, paid_on, method, note, by_email, by_name, created_at, advance)
    VALUES (?, 200, '2000-01-12', 'transfer', 'test', ?, 'Test Boss', ?, 0)`).run(sourceId, admin.email, nowIso());
  let deal = (await view()).deals.find((d) => d.key === key);
  assert.equal(deal.kind, 'accrued');
  assert.equal(deal.state, 'part');
  assert.equal(deal.due, 300);
  const v = await payouts.payByDeal(finance, { sourceId, key, how: 'till' });
  deal = v.deals.find((d) => d.key === key);
  assert.equal(deal.state, 'paid');
  const pr = payoutRow(v.payouts[0].id);
  assert.equal(pr.advance, 0);
  assert.equal(pr.method, 'cash');
  assert.equal(expense(pr.expense_id).by_email, 'fin@test.dev');
});

test('удалить выплату с расходом — только владелец и админ; расход удаляется вместе с ней', async () => {
  const v = await view();
  const p = v.payouts.find((x) => x.withExpense);
  const expId = payoutRow(p.id).expense_id;
  const mkRole = access.saveRole({ name: 'Test marketer', perms: { marketing: 'edit' } }, admin.email);
  const editor = { email: 'mk@test.dev', name: 'Test Marketer', role: mkRole.id };
  assert.equal(can(editor, 'marketing.edit'), true);
  await assert.rejects(agentMod.agentPayoutDelete(editor, post({ id: p.id }), res), { status: 403, message: 'owner_or_admin_only' });
  await agentMod.agentPayoutDelete(admin, post({ id: p.id }), res);
  assert.equal(payoutRow(p.id), undefined);
  assert.ok(expense(expId).deleted_at);
});

test('разовая правка: свободная выплата до начисления → аванс по аренде из средств владельца', async () => {
  const s2 = saveSource({ name: 'Test Orchid Desk', kind: 'agent', code: 'testorchid', costType: 'commission', costValue: 10 });
  access.saveStaff({ name: 'Test Agent O', email: 'agent.o@test.dev', roleId: role.id, sourceId: s2 }, admin.email, { isAdminEmail: () => false });
  booking(s2, 'agent.o@test.dev', 28560, '2099-03-01', '2099-03-17', '7301');
  const pid = Number(db.raw.prepare(`INSERT INTO agent_payouts (source_id, amount, paid_on, method, note, by_email, by_name, created_at, advance)
    VALUES (?, 2856, ?, 'transfer', 'test', ?, 'Test Boss', ?, 0)`).run(s2, today(), admin.email, nowIso()).lastInsertRowid);
  const before = await payouts.agentMoneyView(admin, s2);
  assert.equal(before.tiles.debt, 2856);
  const fix = { sourceId: s2, amount: 2856, plate: '7301', from: '2099-03-01', paidOn: today() };
  await fixes.fixAgentAdvance5257(fix);
  assert.match(db.getSetting('fix:agent17-advance-5257'), /^done/);
  const p = payoutRow(pid);
  assert.equal(p.advance, 1);
  assert.ok(p.advance_key);
  assert.equal(expense(p.expense_id).owner_money, 1);
  const after = await payouts.agentMoneyView(admin, s2);
  assert.equal(after.tiles.debt, 0);
  assert.equal(after.deals[0].state, 'advance');
  assert.equal(after.deals[0].due, 0);
  // Второй запуск ничего не делает
  await fixes.fixAgentAdvance5257(fix);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM expenses WHERE category = 'agents' AND owner_money = 1").get().n, 2);
});

test('разовая правка: данные не те — пропуск без изменений', async () => {
  db.setSetting('fix:agent17-advance-5257', '');
  const n = db.raw.prepare('SELECT COUNT(*) AS n FROM expenses').get().n;
  await fixes.fixAgentAdvance5257({ sourceId, amount: 9999, plate: '7201', from: '2099-01-10', paidOn: today() });
  assert.match(db.getSetting('fix:agent17-advance-5257'), /^skipped/);
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM expenses').get().n, n);
});
