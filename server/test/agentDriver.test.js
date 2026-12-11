// Агент вне офиса, шаг 2: свои договоры и аренды, агент-водитель в «Кто вёз», наличные на руках
// (по умолчанию оставляет себе комиссию, остальное — в офис). Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const docs = await import('../src/documents.js');
const access = await import('../src/access.js');
const { saveSource } = await import('../src/marketing.js');
const agentMod = await import('../src/agent.js');
const { addCashMove } = await import('../src/cashMoves.js');
const { addStatusEvent } = await import('../src/vehicleStatus.js');
const { courierPicks } = await import('../src/payees.js');

const admin = { email: 'boss@test.dev', name: 'Test Boss', role: 'admin' };
const manager = { email: 'manager@test.dev', name: 'Test Manager', role: 'manager' };

// Роль агента-водителя: режим агента + бронь, выдача, возврат и договоры
const role = access.saveRole({
  name: 'Test driver agent',
  perms: { agent_mode: 'on', op_booking: 'edit', op_issue: 'edit', op_return: 'edit', op_extend: 'edit', docs: 'edit', calendar: 'view' }
}, admin.email);
const sourceId = saveSource({ name: 'Test Beach Desk', kind: 'agent', code: 'testbeach' });
const sourceB = saveSource({ name: 'Test Hill Desk', kind: 'agent', code: 'testhill' });
const mk = (email, name, src) => access.saveStaff({ name, email, roleId: role.id, sourceId: src }, admin.email, { isAdminEmail: () => false });
mk('agent.a@test.dev', 'Test Agent A', sourceId);
mk('agent.b@test.dev', 'Test Agent B', sourceB);
const rowA = access.allStaff().find((s) => s.email === 'agent.a@test.dev');
const rowB = access.allStaff().find((s) => s.email === 'agent.b@test.dev');
const agentA = { id: rowA.id, email: rowA.email, name: rowA.name, role: role.id, sourceId };
const agentB = { id: rowB.id, email: rowB.email, name: rowB.name, role: role.id, sourceId: sourceB };

const post = (body) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers: { 'content-type': 'application/json' } });
function fakeRes() {
  const res = { status: 0, body: null };
  res.writeHead = (s) => { res.status = s; return res; };
  res.setHeader = () => {};
  res.end = (b) => { res.body = b ? JSON.parse(String(b)) : null; };
  return res;
}
const contract = (data) => ({ kind: 'contract', lang: 'en', data: { model: 'Test Bike', plate: '0000', from: '2027-01-10T12:00', to: '2027-01-19T12:00', perDay: '500', total: '4500', deposit: '0', ...data } });

test('свои договоры: агент видит созданные им и договоры своих клиентов, чужие — нет', () => {
  const own = docs.saveDocument(contract({ renter: { name: 'Test Client One', phone: '+66 81 000 1111' } }), agentA);
  const other = docs.saveDocument(contract({ renter: { name: 'Test Client Two', phone: '+66 81 000 2222' } }), manager);
  const row = (id) => db.raw.prepare('SELECT * FROM documents WHERE id = ?').get(id);
  assert.equal(docs.isOwnDoc(agentA, row(own)), true);
  assert.equal(docs.isOwnDoc(agentB, row(own)), false);
  assert.equal(docs.isOwnDoc(agentA, row(other)), false);
  // Менеджер в офисе видит всё
  assert.equal(docs.isOwnDoc(manager, row(other)), true);
  // Чужой договор агент не правит
  assert.throws(() => docs.saveDocument({ ...contract({ renter: { name: 'X', phone: '+66 81 000 2222' } }), id: other }, agentA), { code: 'not_own' });
});

test('свои аренды: только выданные по своим договорам; после возврата — уже нет', () => {
  const id = docs.saveDocument(contract({ plate: '7001', renter: { name: 'Test Client Three', phone: '+66 81 000 3333' } }), agentA);
  db.raw.prepare("UPDATE documents SET data = json_set(data, '$.vehicleId', 501) WHERE id = ?").run(id);
  const ev = addStatusEvent({ plate: '7001' }, { kind: 'rent', to: '2099-01-19' }, agentA);
  db.raw.prepare('UPDATE documents SET event_id = ? WHERE id = ?').run(ev.id, id);
  assert.equal(docs.ownRentals(agentA).get(501), id);
  assert.equal(docs.ownRentals(agentB).has(501), false);
  // Акт возврата закрывает аренду
  const at = new Date().toISOString();
  db.raw.prepare("INSERT INTO documents (kind, number, contract_id, lang, data, created_by, created_at, updated_at) VALUES ('return', 'T/R', ?, 'en', '{}', ?, ?, ?)")
    .run(id, agentA.email, at, at);
  assert.equal(docs.ownRentals(agentA).has(501), false);
});

test('«Кто вёз»: агент с правом выдачи или возврата — в списке водителей', () => {
  const names = courierPicks().map((c) => c.name);
  assert.ok(names.includes('Test Agent A'));
  assert.ok(names.includes('Test Agent B'));
});

test('наличные агента: принял − выдал − расходы − сдал; комиссию оставляет себе, остальное — в офис', async () => {
  // Начислено 1 500 ฿ комиссии
  db.raw.prepare(`INSERT INTO agent_commissions (key, source_id, request_id, model, plates, date_from, date_to, sum, percent, amount, accrued_at)
    VALUES ('t1', ?, 1, 'Test Bike', '0000', '2027-01-01', '2027-01-05', 15000, 10, 1500, ?)`).run(sourceId, new Date().toISOString());
  addCashMove({ dir: 'in', kind: 'rent', category: 'rent', amount: 5000, currency: 'THB', method: 'cash' }, agentA);
  addCashMove({ dir: 'in', kind: 'deposit', category: 'deposit', amount: 100, currency: 'USD', method: 'cash' }, agentA);
  addCashMove({ dir: 'in', kind: 'rent', category: 'rent', amount: 3000, currency: 'THB', method: 'transfer' }, agentA);
  addCashMove({ dir: 'out', kind: 'deposit_refund', category: 'deposit', amount: 1000, currency: 'THB', method: 'cash' }, agentA);
  let c = agentMod.agentCash(rowA);
  assert.deepEqual(c.onHand, { THB: 4000, USD: 100 });
  assert.equal(c.commissionDue, 1500);
  assert.equal(c.keep, 1500);
  assert.deepEqual(c.toOffice, { THB: 2500, USD: 100 });

  // Агент сам принимать деньги не может
  await assert.rejects(agentMod.agentCashHandover(agentA, post({ staffId: rowA.id, amount: 2500 }), fakeRes()), { code: 'read_only' });
  // Оставить больше комиссии нельзя
  await assert.rejects(agentMod.agentCashHandover(admin, post({ staffId: rowA.id, amount: 1000, kept: 2000 }), fakeRes()), { code: 'kept_above_commission' });
  // Сотрудник офиса — не агент вне офиса
  await assert.rejects(agentMod.agentCashHandover(admin, post({ staffId: 99999, amount: 10 }), fakeRes()), { code: 'unknown_agent' });

  // Сдал 2 500 ฿ и оставил себе 1 500 ฿ — это выплата комиссии
  const res = fakeRes();
  await agentMod.agentCashHandover(admin, post({ staffId: rowA.id, amount: '2,500', currency: 'THB', kept: 1500, note: 'test' }), res);
  assert.equal(res.status, 200);
  c = agentMod.agentCash(rowA);
  assert.deepEqual(c.onHand, { USD: 100 });
  assert.equal(c.commissionDue, 0);
  const payout = db.raw.prepare('SELECT * FROM agent_payouts WHERE source_id = ?').get(sourceId);
  assert.equal(payout.amount, 1500);
  assert.equal(payout.method, 'kept_cash');
  assert.equal(c.handovers[0].kept, 1500);

  // Удалили выплату в кабинете — эти деньги снова на руках, комиссия снова к получению
  await agentMod.agentPayoutDelete(admin, post({ id: payout.id }), fakeRes());
  c = agentMod.agentCash(rowA);
  assert.deepEqual(c.onHand, { THB: 1500, USD: 100 });
  assert.equal(c.commissionDue, 1500);
  assert.equal(c.handovers[0].kept, 0);

  // Сдача долларов: «оставил себе» для валюты не баты не пишется
  const r2 = fakeRes();
  await agentMod.agentCashHandover(admin, post({ staffId: rowA.id, amount: 100, currency: 'USD', kept: 500 }), r2);
  c = agentMod.agentCash(rowA);
  assert.deepEqual(c.onHand, { THB: 1500 });
  assert.equal(c.commissionDue, 1500);

  // Удаление сдачи с комиссией удаляет и выплату
  await agentMod.agentCashHandover(admin, post({ staffId: rowA.id, amount: 0, kept: 1500 }), fakeRes());
  assert.equal(agentMod.agentCash(rowA).commissionDue, 0);
  const last = agentMod.agentCash(rowA).handovers[0];
  await agentMod.agentCashDelete(admin, post({ id: last.id }), fakeRes());
  c = agentMod.agentCash(rowA);
  assert.equal(c.commissionDue, 1500);
  assert.deepEqual(c.onHand, { THB: 1500 });
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM agent_payouts WHERE source_id = ? AND method = 'kept_cash'").get(sourceId).n, 0);

  // «Финансы»: агенты с деньгами на руках
  assert.ok(agentMod.agentsCash().some((a) => a.staffId === rowA.id));
  assert.equal(agentMod.agentsCash().some((a) => a.staffId === rowB.id), false);
});

test('принимают деньги от агента: «Финансы» или «Маркетинг» с правом менять, или админ', () => {
  assert.equal(agentMod.canAcceptAgentCash(admin), true);
  assert.equal(agentMod.canAcceptAgentCash(agentA), false);
  assert.equal(agentMod.canAcceptAgentCash({ email: 'f@test.dev', role: 'finance' }), access.getRole('finance').perms.finance === 'edit');
});
