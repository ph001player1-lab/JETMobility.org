// Агент на карточке аренды (кнопка «🤝 Агент» и разовая правка аренды № 198): отметка на ссылке карточки,
// заявка с меткой источника агента; разовая правка не трогает данные, если карточка или агент не те.
// Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/documents.js');
const access = await import('../src/access.js');
const { saveSource } = await import('../src/marketing.js');
const marks = await import('../src/agentMarks.js');
const { markDealAgent } = await import('../src/deals.js');
const { markRent198Agent, agentCommission10 } = await import('../src/oneOffFixes.js');
const { sourceById } = await import('../src/marketing.js');

const admin = { email: 'admin@test.dev', name: 'Test Admin', role: 'admin' };
const role = access.saveRole({ name: 'Test outside agent', perms: { agent_mode: 'on', calendar: 'view' } }, admin.email);
const src = saveSource({ name: 'Test Reef Desk', kind: 'agent', code: 'testreef' });
access.saveStaff({ name: 'Test Reef', email: 'reef@test.dev', roleId: role.id, sourceId: src }, admin.email, { isAdminEmail: () => false });
const agent = marks.agentsList().find((a) => a.email === 'reef@test.dev');

test('агент на карточке аренды: отметка «выдача» на ссылке отчёта, заявка с меткой агента, даты аренды', () => {
  const card = {
    id: 9001, kind: 'rent', num: 77, from: '2027-01-04', until: '2027-01-06', end: '2027-01-07T08:00:00.000Z',
    client: { phone: '+66 81 000 0077', name: 'Test Rider' },
    parts: [{ src: 'group', ref: 'T198_A', start: Date.parse('2027-01-04T11:00:00.000Z'), v: { plate: '7777', clientModel: 'Test Cruiser 1250' } }]
  };
  const m = markDealAgent(card, agent, { email: null, name: 'Test Fix' });
  assert.equal(m.state, 'set');
  assert.equal(m.ref, 'group:T198_A');
  assert.equal(m.kind, 'issue');
  assert.equal(m.plates, '7777');
  assert.equal(m.date_from, '2027-01-04');
  assert.equal(m.date_to, '2027-01-06');
  assert.equal(db.getRequest(m.request_id).source_ref, 'testreef');
  // Второй раз — та же отметка и та же заявка
  assert.equal(markDealAgent(card, agent, { email: null, name: 'Test Fix' }).request_id, m.request_id);
  assert.throws(() => markDealAgent({ ...card, parts: [{ v: { plate: '7777' } }] }, agent, { name: 'Test Fix' }), /no_ref/);
});

test('разовая правка № 198: карточки нет — ничего не ставит, второй раз не запускается', async () => {
  const before = db.raw.prepare("SELECT COUNT(*) AS n FROM agent_marks WHERE state = 'set'").get().n;
  await markRent198Agent();
  assert.ok(db.getSetting('fix:rent198-agent'));
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM agent_marks WHERE state = 'set'").get().n, before);
  await markRent198Agent();
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM agent_marks WHERE state = 'set'").get().n, before);
});

test('комиссия 10 % агенту: только источнику-агенту без комиссии, один раз', () => {
  const other = saveSource({ name: 'Test Lagoon Desk', kind: 'agent', code: 'testlagoon', costType: 'commission', costValue: 15 });
  assert.equal(sourceById(src).costType, 'none');
  agentCommission10(src);
  assert.deepEqual([sourceById(src).costType, Number(sourceById(src).costValue)], ['commission', 10]);
  assert.equal(sourceById(src).code, 'testreef', 'код источника не меняется');
  // Флаг стоит — второй раз ничего не делает, даже для другого источника
  agentCommission10(other);
  assert.equal(Number(sourceById(other).costValue), 15);
});
