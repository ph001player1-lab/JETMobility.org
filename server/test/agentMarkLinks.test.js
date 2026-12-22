// Отметка агента связывает свою заявку с этой бронью или арендой (решение владельца 22.12, пункт А),
// разово — старые отметки (пункт Б). Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/documents.js');
const access = await import('../src/access.js');
const { saveSource } = await import('../src/marketing.js');
const marks = await import('../src/agentMarks.js');
const links = await import('../src/requestLinks.js');
const { dealContext, dealOf } = await import('../src/requestDeals.js');
const { linkAgentMarks437 } = await import('../src/oneOffFixes.js');

const admin = { email: 'admin@test.dev', name: 'Test Admin', role: 'admin' };
const by = { email: 'manager@test.dev', name: 'Test Manager' };
const role = access.saveRole({ name: 'Test outside agent', perms: { agent_mode: 'on', op_booking: 'edit' } }, admin.email);
const src = saveSource({ name: 'Test Reef Desk', kind: 'agent', code: 'testreef' });
access.saveStaff({ name: 'Reef Agent', email: 'reef@test.dev', roleId: role.id, sourceId: src, whatsapp: '66810009001' }, admin.email, { isAdminEmail: () => false });
const agent = marks.agentsList().find((a) => a.email === 'reef@test.dev');

const linksOf = (id) => links.linksByRequest().get(id) || [];
const deal = async (id) => dealOf(db.getRequest(id), await dealContext());

test('отметка на аренде — заявка сразу привязана к ней: этап по аренде, вопроса «брони нет» нет', async () => {
  const info = { ref: 'group:L1', kind: 'issue', plates: ['8101'], model: 'Harley Test', from: '2026-11-01', to: '2026-11-03', contact: '+66 81 555 0101', clientName: 'Test Client' };
  const m = marks.setMark(info, agent, by, 'manual');
  const l = linksOf(m.request_id);
  assert.equal(l.length, 1);
  assert.equal(l[0].ref, 'group:L1');
  assert.equal(l[0].kind, 'rent');
  assert.equal(l[0].how, 'agent');
  assert.equal(l[0].plate, '8101');
  const d = await deal(m.request_id);
  // Аренды нет в снимке парка (как у №121: уже вернули) — «Завершена»; идёт — «Аренда»; но не «В работе»
  assert.ok(['rent', 'done'].includes(d.stage), d.stage);
  assert.equal(d.linked?.ref, 'group:L1');
  assert.ok(!('staleAsk' in d), 'вопроса «брони нет» больше нет');
  // Второй раз — без второй ссылки
  marks.setMark(info, agent, by, 'manual');
  assert.equal(linksOf(m.request_id).length, 1);
});

test('бронь уже привязана к другой заявке или ссылку сняли руками — отметка не трогает', () => {
  const other = db.createRequest({ channel: 'whatsapp', clientName: 'Other', clientPhone: '+66 81 555 0199', vehicleType: 'bike', model: 'Honda Test', dateFrom: '2027-02-01', dateTo: '2027-02-03' });
  links.linkRequest(other.id, { ref: 'group:L2', kind: 'booking', plate: '8102', model: 'Honda Test', from: '2027-02-01', to: '2027-02-03' }, 'manual', by);
  const m = marks.setMark({ ref: 'group:L2', kind: 'booking', plates: ['8102'], model: 'Honda Test', from: '2027-02-01', to: '2027-02-03', contact: '+66 81 555 0102' }, agent, by, 'manual');
  assert.notEqual(m.request_id, other.id);
  assert.equal(linksOf(m.request_id).length, 0);
  assert.equal(linksOf(other.id).length, 1);
  // Сняли руками («нет») — снова не привязывает
  const m3 = marks.setMark({ ref: 'portal:77', kind: 'booking', plates: ['8103'], model: 'Honda Test', from: '2027-03-01', to: '2027-03-02', contact: '+66 81 555 0103' }, agent, by, 'manual');
  links.unlinkRequest(m3.request_id, 'portal:77', by);
  assert.equal(links.linkState(m3.request_id, 'portal:77'), 'no');
  assert.equal(marks.linkMarkRequest({ ...m3, state: 'set' }, by), false);
  // Бронь агента из портала (op:) — заявка и так по форме брони, ссылки не нужно
  assert.equal(marks.linkMarkRequest({ ref: 'op:5', state: 'set', request_id: m3.request_id, kind: 'booking' }, by), false);
});

test('разово: старые отметки без ссылки — привязать (через объединение), второй раз ничего', () => {
  const r = db.createRequest({ channel: 'agent', clientName: 'Old Client', clientPhone: '+66 81 555 0104', vehicleType: 'bike', model: 'Old Bike', dateFrom: '2026-10-01', dateTo: '2026-10-04' });
  const main = db.createRequest({ channel: 'agent', clientName: 'Old Client', clientPhone: '+66 81 555 0104', vehicleType: 'bike', model: 'Old Bike', dateFrom: '2026-10-01', dateTo: '2026-10-04' });
  db.raw.prepare('UPDATE requests SET merged_into = ? WHERE id = ?').run(main.id, r.id);
  const now = new Date().toISOString();
  db.raw.prepare(`INSERT INTO agent_marks (ref, kind, state, plates, model, date_from, date_to, client_name, agent_email, agent_name, request_id, how, created_at, updated_at)
    VALUES ('group:OLD1', 'issue', 'set', '8104', 'Old Bike', '2026-10-01', '2026-10-04', 'Old Client', 'reef@test.dev', 'Reef Agent', ?, 'manual', ?, ?)`).run(r.id, now, now);
  return linkAgentMarks437().then(() => {
    const l = linksOf(main.id);
    assert.equal(l.length, 1);
    assert.equal(l[0].ref, 'group:OLD1');
    assert.equal(l[0].kind, 'rent');
    assert.equal(linksOf(r.id).length, 0);
    assert.match(db.getSetting('fix:agent-mark-links-437'), /^done .*#\d+ ← group:OLD1/);
    db.raw.prepare("DELETE FROM request_links WHERE ref = 'group:OLD1'").run();
    return linkAgentMarks437();
  }).then(() => assert.equal(linksOf(main.id).length, 0));
});
