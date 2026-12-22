// Бронь «от агента»: агент по имени или номеру в отчёте группы, вопрос «какой агент?», отметка в карточке,
// снятие, ответ в группе, аренда по брони идёт заявке агента. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/documents.js');
const access = await import('../src/access.js');
const { saveSource } = await import('../src/marketing.js');
const journal = await import('../src/journal/journal.js');
const marks = await import('../src/agentMarks.js');
const crm = await import('../src/crm.js');
const { dashboardTranslator } = await import('../src/dashboardTexts.js');

const admin = { email: 'admin@test.dev', name: 'Test Admin', role: 'admin' };
const manager = { email: 'manager@test.dev', name: 'Test Manager', role: 'manager' };
const role = access.saveRole({ name: 'Test outside agent', perms: { agent_mode: 'on', op_booking: 'edit', calendar: 'view' } }, admin.email);
const srcA = saveSource({ name: 'Test Sea Desk', kind: 'agent', code: 'testsea' });
const srcB = saveSource({ name: 'Test Palm Desk', kind: 'agent', code: 'testpalm' });
const opts = { isAdminEmail: () => false };
access.saveStaff({ name: 'Мира Тестова', email: 'mira@test.dev', roleId: role.id, sourceId: srcA, whatsapp: '66810007001' }, admin.email, opts);
access.saveStaff({ name: 'Olga Sample', email: 'olga@test.dev', roleId: role.id, sourceId: srcB, whatsapp: '66810007002' }, admin.email, opts);
const agents = marks.agentsList();
const mira = agents.find((a) => a.email === 'mira@test.dev');
const olga = agents.find((a) => a.email === 'olga@test.dev');
const by = { email: manager.email, name: manager.name };

const BOOKING = (plate, tail, extra = '') => `BOOKING\n\nToyota Yaris #${plate}\n\nDate: 2.1.27\nReturn: 5.1.27\nDay: 3\nContact: +66 81 444 ${tail}${extra ? `\n${extra}` : ''}`;
let n = 0;
const store = (text, { ts = new Date().toISOString(), quotedId = null, author = '66800000009' } = {}) => {
  const id = `T265_${++n}`;
  journal.storeMessage({ id, source: 'live', ts, author, authorName: 'Test Writer', text, mediaCount: 0, quotedId });
  return id;
};

test('кто ставит и кто снимает: менеджер ставит, снимают владелец и админ; агент — никто', () => {
  assert.equal(marks.canSetAgent(manager), true);
  assert.equal(marks.canRemoveAgent(manager), false);
  assert.equal(marks.canRemoveAgent(admin), true);
  assert.equal(marks.canRemoveAgent({ email: 'owner@test.dev', role: 'owner' }), true);
  assert.equal(marks.canSetAgent({ email: 'mira@test.dev', role: role.id }), false);
  assert.equal(agents.length, 2);
});

test('агент в отчёте: имя латиницей и кириллицей, номер в «Contact», «Agent» без имени — вопрос', () => {
  assert.equal(marks.detectAgent(BOOKING('7700', '0000', 'Agent: Mira'), null, agents).agent.email, 'mira@test.dev');
  assert.equal(marks.detectAgent(BOOKING('7700', '0000', 'Агент Ольга'), null, agents).agent.email, 'olga@test.dev');
  assert.equal(marks.detectAgent(BOOKING('7700', '0000', 'Agent.'), null, agents).how, undefined);
  assert.deepEqual(marks.detectAgent('BOOKING\nAgent.', null, agents), { ask: true, hint: '' });
  assert.deepEqual(marks.detectAgent('BOOKING\nAgent: Peter', null, agents), { ask: true, hint: 'Peter' });
  // Слово подходит обоим агентам — не угадываем, спрашиваем
  assert.equal(marks.detectAgent('BOOKING\nAgent: Test', null, agents).ask, true);
  // Номер агента в «Contact» — его бронь даже без слова «агент»
  const byPhone = marks.detectAgent('BOOKING', '+66 81 000 7002', agents);
  assert.equal(byPhone.agent.email, 'olga@test.dev');
  assert.equal(byPhone.how, 'phone');
  assert.equal(marks.detectAgent('BOOKING\nContact: +66 81 444 1234', '+66 81 444 1234', agents), null);
  // «Agentur» — не слово «агент»
  assert.equal(marks.agentMention('Agentur Desk'), null);
});

test('отметка: заявка с меткой агента, взята им; смена агента и снятие отвязывают прежнюю заявку', () => {
  const info = { ref: 'group:X1', kind: 'booking', plates: ['7701'], model: 'Toyota Yaris', from: '2027-01-02', to: '2027-01-05', contact: '+66 81 444 5555' };
  const m1 = marks.setMark(info, mira, by, 'manual');
  assert.equal(m1.state, 'set');
  const r1 = db.getRequest(m1.request_id);
  assert.equal(r1.source_ref, 'testsea');
  assert.equal(r1.status, 'taken');
  assert.equal(r1.taken_by_id, 'portal:mira@test.dev');
  // Тот же агент второй раз — без новой заявки
  assert.equal(marks.setMark(info, mira, by, 'manual').request_id, m1.request_id);
  const m2 = marks.setMark(info, olga, { email: admin.email, name: admin.name }, 'manual');
  assert.equal(db.getRequest(m1.request_id).source_ref, null);
  assert.equal(db.getRequest(m2.request_id).source_ref, 'testpalm');
  const m3 = marks.clearMark(info.ref, { email: admin.email, name: admin.name });
  assert.equal(m3.state, 'none');
  assert.equal(db.getRequest(m2.request_id).source_ref, null);
  // Карточка: менеджер видит «Не от агента» и может поставить, снять — нет
  const card = marks.cardAgent([info.ref], manager);
  assert.equal(card.state, 'none');
  assert.equal(card.canSet, true);
  assert.equal(card.canRemove, false);
  assert.equal(card.agents.length, 2);
});

test('номер агента в «Contact» — заявка без его номера (клиент неизвестен)', () => {
  const m = marks.setMark({ ref: 'group:X2', kind: 'booking', plates: ['7702'], model: 'Honda Click', from: '2027-01-03', to: '2027-01-04', contact: '+66 81 000 7001' }, mira, by, 'phone');
  assert.equal(db.getRequest(m.request_id).client_phone, null);
});

test('бронь агента из портала — отметка сразу, с готовой заявкой', () => {
  const row = access.allStaff().find((s) => s.email === 'mira@test.dev');
  const m = marks.markOwnBooking({ opId: 901, plate: '7703', model: 'Honda ADV', from: '2027-01-06', to: '2027-01-08', requestId: 77, made: true },
    { staffId: row.id, email: 'mira@test.dev', name: 'Мира Тестова' });
  assert.equal(m.ref, 'op:901');
  assert.equal(m.how, 'portal');
  assert.equal(m.request_id, 77);
  assert.equal(marks.cardAgent(['op:901', 'portal:5'], manager).name, 'Мира Тестова');
  // Не агент — без отметки
  assert.equal(marks.markOwnBooking({ opId: 902 }, { staffId: 99999, email: 'x@test.dev' }), null);
});

test('обход отчётов: имя — отметка, «Agent.» — вопрос в «Обзоре», ответ в группе — решение, отчёты портала — мимо', async () => {
  const named = store(BOOKING('7711', '1111', 'Agent: Olga'));
  const asked = store(BOOKING('7712', '2222', 'Agent.'));
  const plain = store(BOOKING('7713', '3333'));
  const portal = store(`${BOOKING('7714', '4444', 'Agent: Olga (portal)')}\n[portal #12]`);
  await marks.scanAgentReports();
  const nm = marks.markOf([`group:${named}`]);
  assert.equal(nm.state, 'set');
  assert.equal(nm.how, 'name');
  assert.equal(nm.agent_email, 'olga@test.dev');
  assert.equal(marks.markOf([`group:${plain}`]), null);
  assert.equal(marks.markOf([`group:${portal}`]), null);
  const ask = marks.markOf([`group:${asked}`]);
  assert.equal(ask.state, 'ask');
  const probs = marks.agentAskProblems(dashboardTranslator('ru'));
  assert.equal(probs.length, 1);
  assert.equal(probs[0].dept, 'sales');
  assert.equal(probs[0].level, 'warning');
  assert.match(probs[0].title, /Какой агент\? .*7712/);
  assert.equal(probs[0].target.q, '7712');
  // Второй обход вопрос не повторяет
  await marks.scanAgentReports();
  assert.equal(marks.agentAskProblems(dashboardTranslator('en')).length, 1);
  // Бот спросил в группе (в тесте — вручную), сотрудник ответил именем агента
  db.raw.prepare('UPDATE agent_marks SET ask_wa_id = ?, asked_at = ? WHERE id = ?').run('BOTQ1', new Date(Date.now() - 60000).toISOString(), ask.id);
  store('Мира', { quotedId: 'BOTQ1' });
  await marks.scanAgentReports();
  const done = marks.markOf([`group:${asked}`]);
  assert.equal(done.state, 'set');
  assert.equal(done.how, 'group');
  assert.equal(done.agent_email, 'mira@test.dev');
  assert.equal(marks.agentAskProblems(dashboardTranslator('ru')).length, 0);
  // «no agent» в ответ — вопрос закрыт без агента
  const asked2 = store(BOOKING('7715', '5555', 'Agent'));
  await marks.scanAgentReports();
  const ask2 = marks.markOf([`group:${asked2}`]);
  assert.equal(ask2.state, 'ask');
  db.raw.prepare('UPDATE agent_marks SET ask_wa_id = ?, asked_at = ? WHERE id = ?').run('BOTQ2', new Date(Date.now() - 60000).toISOString(), ask2.id);
  store('no agent, walk-in', { quotedId: 'BOTQ2' });
  await marks.scanAgentReports();
  assert.equal(marks.markOf([`group:${asked2}`]).state, 'none');
});

// Чужой номер в аренде агенту не засчитывается (решение 22.12) — см. agentMarkClient.test.js
test('аренда по брони агента идёт его заявке (тот же клиент)', async () => {
  const bookingId = store(BOOKING('7720', '6000'), { ts: '2026-12-20T05:00:00.000Z' });
  const info = marks.infoOfReport(db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(bookingId));
  const m = marks.setMark(info, mira, by, 'manual');
  store('RENT\n\nToyota Yaris #7720\n\nDate: 2.1.27\nReturn: 5.1.27\nDay: 3\nContact: +66 81 444 6000\nPrice: 1.000 * 3 = 3.000 thb', { ts: '2027-01-02T05:00:00.000Z' });
  const out = await crm.requestRentals(Date.parse('2027-01-06T05:00:00.000Z'));
  const entry = out.get(m.request_id);
  assert.ok(entry, 'заявка агента в списке');
  assert.equal(entry.booked, true);
  assert.deepEqual(entry.rentals.map((r) => r.key), ['7720|2027-01-02']);
  // Ни у какой другой заявки этой аренды нет
  for (const [id, e] of out) if (id !== m.request_id) assert.ok(!e.rentals.some((r) => r.key === '7720|2027-01-02'), `заявка #${id}`);
});
