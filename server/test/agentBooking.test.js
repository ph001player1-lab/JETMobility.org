// Бронь агентом вне офиса (шаг 1): четыре права аренды, режим агента, свои клиенты,
// заявка с меткой агента, скидка до порога агента, календарь без клиентов. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/documents.js');
const access = await import('../src/access.js');
const { isExternal, can } = await import('../src/roles.js');
const { mayKind } = await import('../src/opPerms.js');
const { saveSource } = await import('../src/marketing.js');
const { ownClientTails, agentBookingRequest } = await import('../src/agent.js');
const discounts = await import('../src/discounts.js');
const { freeOnDates } = await import('../src/vehicleStatus.js');
const { bookingReport } = await import('../src/bookingExtras.js');
const { anonymize } = await import('../src/staffPortal.js');

const agent = { email: 'agent@test.dev', name: 'Test Agent', role: 'agent' };
const manager = { email: 'manager@test.dev', name: 'Test Manager', role: 'manager' };

test('права аренды — четыре: у менеджера все, у агента только бронь; режим агента — только у агента', () => {
  for (const k of ['booking', 'return', 'extend', 'swap']) assert.equal(mayKind(manager, k), true, k);
  assert.equal(mayKind(agent, 'booking'), true);
  for (const k of ['issue', 'return', 'extend', 'swap']) assert.equal(mayKind(agent, k), false, k);
  assert.equal(isExternal(agent), true);
  assert.equal(isExternal(manager), false);
  assert.equal(can(agent, 'calendar.view'), true);
  assert.equal(can(agent, 'fleet.view'), false);
  // Старого общего права больше нет ни в одной роли
  for (const id of ['owner', 'manager', 'agent', 'service', 'finance']) assert.equal(access.getRole(id)?.perms?.op_rent, undefined, id);
  assert.equal(access.getRole('agent').perms.agent_mode, 'on');
});

test('календарь агенту: без клиентов, телефонов и заметок на любой глубине', () => {
  const car = { vehicleId: 1, plate: '1234', status: 'reserve', renter: { name: 'Test Client', phone: '+66 81 000 0000' },
    segments: [{ kind: 'reserve', from: 'a', to: 'b', client: 'Test Client', opId: 3 }], holder: { kind: 'reserve', note: 'n', by: 'x' } };
  const out = anonymize(car);
  assert.equal(out.renter, undefined);
  assert.equal(out.segments[0].client, undefined);
  assert.equal(out.segments[0].opId, 3);
  assert.equal(out.holder.note, undefined);
  assert.equal(out.holder.by, undefined);
  assert.equal(out.plate, '1234');
});

test('свободна на даты: дни правимой брони не мешают, чужая бронь мешает', () => {
  const day = (d) => `${d}T00:00:00.000+07:00`;
  const car = { needsRepair: false, segments: [{ kind: 'reserve', from: day('2027-01-10'), to: day('2027-01-13'), opId: 7 }] };
  assert.equal(freeOnDates(car, '2027-01-11', '2027-01-12'), false);
  assert.equal(freeOnDates(car, '2027-01-11', '2027-01-12', 7), true);
  assert.equal(freeOnDates(car, '2027-01-11', '2027-01-12', 8), false);
  assert.equal(freeOnDates(car, '2027-01-14', '2027-01-15'), true);
});

test('отчёт в группу: «Agent:» вместо «Manager:»', () => {
  const b = { vehicle: 'Honda Click 160', plate: '5555', from: '2027-01-10', to: '2027-01-12', form: { total: '1500', deposit: '3000', clientPay: 'cash', handover: 'pickup' },
    prepaid: 0, clientName: 'Test Client', clientPhone: '+66 81 111 2222', manager: 'Test Agent' };
  assert.match(bookingReport({ ...b, agent: true }), /Agent: Test Agent \(portal\)/);
  assert.match(bookingReport(b), /Manager: Test Agent \(portal\)/);
});

test('заявка к брони агента: новая с его меткой и взята им; второй раз — та же', () => {
  const id = saveSource({ name: 'Test Hotel Desk', kind: 'agent', code: 'testdesk' });
  const staff = { ...agent, sourceId: id };
  const made = agentBookingRequest(staff, { clientName: 'Test Client', clientPhone: '+66 81 222 3333', from: '2027-02-01', to: '2027-02-03', vehicleType: 'bike', model: 'Honda Click 160' });
  assert.equal(made.made, true);
  const rid = made.id;
  const r = db.getRequest(rid);
  assert.equal(r.source_ref, 'testdesk');
  assert.equal(r.status, 'taken');
  assert.equal(r.taken_by_id, 'portal:agent@test.dev');
  assert.deepEqual(agentBookingRequest(staff, { clientName: 'Test Client', clientPhone: '081 222 3333' }), { id: rid, made: false });
  // Свои клиенты: по номеру из его заявки
  assert.ok(ownClientTails(staff).has('812223333'));
  // Агент без источника — без заявки
  assert.equal(agentBookingRequest(agent, { clientName: 'X', clientPhone: '+66 81 999 9999' }), null);
});

test('скидка брони агента: до 10% — дана, больше — ждёт одобрения; у менеджера порог 30%', () => {
  const small = discounts.recordBookingDiscount({ opId: 101, plate: '5555', model: 'Honda Click 160', client: 'Test Client', base: 1000, final: 920, reason: 'Торг' }, agent);
  assert.equal(small.status, 'approved');
  assert.equal(small.opId, 101);
  assert.equal(small.docId, null);
  assert.equal(small.number, 'Бронь #101');
  const big = discounts.recordBookingDiscount({ opId: 102, base: 1000, final: 850, reason: 'Друзья' }, agent);
  assert.equal(big.status, 'pending');
  const mgr = discounts.recordBookingDiscount({ opId: 103, base: 1000, final: 850, reason: 'Друзья' }, manager);
  assert.equal(mgr.status, 'approved');
  // Цена не ниже прайса — скидки нет
  assert.equal(discounts.recordBookingDiscount({ opId: 104, base: 1000, final: 1000, reason: 'Торг' }, agent), null);
  assert.throws(() => discounts.recordBookingDiscount({ opId: 105, base: 1000, final: 900, reason: '' }, agent), (e) => e.code === 'reason_required');
  // Скидки брони не путаются с договорами
  assert.equal(discounts.activeDiscount(0), null);
  assert.equal(discounts.discountSettings().agentPct, 10);
  // Бронь отменили — её скидка больше не ждёт решения и не считается
  const pending = () => db.raw.prepare("SELECT COUNT(*) AS n FROM discounts WHERE doc_id = -102 AND active = 1").get().n;
  assert.equal(pending(), 1);
  discounts.dropBookingDiscount(102);
  assert.equal(pending(), 0);
});

test('отклонили скидку брони — в брони цена по прайсу', async () => {
  const at = new Date().toISOString();
  const opId = Number(db.raw.prepare(`INSERT INTO op_drafts (staff_email, staff_name, status, photos, form, created_at, updated_at)
    VALUES (?, ?, 'done', '[]', ?, ?, ?)`).run(agent.email, agent.name, JSON.stringify({ kind: 'booking', total: '800' }), at, at).lastInsertRowid);
  await import('../src/operations.js');
  const d = discounts.recordBookingDiscount({ opId, base: 1000, final: 800, reason: 'Друзья' }, agent);
  assert.equal(d.status, 'pending');
  await discounts.decideDiscount(d.id, false, 'Test Owner', 'portal');
  const form = JSON.parse(db.raw.prepare('SELECT form FROM op_drafts WHERE id = ?').get(opId).form);
  assert.equal(form.total, '1000');
  assert.equal(form.discountRejected, true);
});
