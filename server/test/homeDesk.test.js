// «🏠 Мой день» (менеджер, механик) и «🏠 Мой маршрут» (курьер) — свой рабочий экран в портале: то же,
// что место роли в Игре. У владельца и админа — «Обзор», у финансиста и маркетолога — свои вкладки,
// у агента и инвестора — кабинет: им своего экрана нет. Курьер по умолчанию сам выдаёт, принимает
// возврат и берёт деньги. Смен и перерыва на экране нет. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();

const access = await import('../src/access.js');
await import('../src/staffPortal.js');
const { homeRoleOf } = await import('../src/game.js');
const { homeDesk } = await import('../src/gameDesk.js');
const { can } = await import('../src/roles.js');

const res = () => {
  const r = { status: 0, body: null, writeHead(s) { r.status = s; return r; }, setHeader() {}, end(b) { r.body = b ? JSON.parse(String(b)) : null; } };
  return r;
};
const url = (q = '') => new URL(`http://x/api/staff/home?lang=ru${q}`);
const who = (role, extra = {}) => ({ email: `${role}@test.dev`, name: `Test ${role}`, role, ...extra });

test('свой экран — только менеджеру, механику и курьеру', () => {
  assert.equal(homeRoleOf(who('manager')), 'manager');
  assert.equal(homeRoleOf(who('service')), 'service');
  assert.equal(homeRoleOf(who('courier')), 'delivery');
  for (const role of ['owner', 'admin', 'finance', 'agent', 'investor', 'none', 'ai_bot']) assert.equal(homeRoleOf(who(role)), null, role);
  assert.equal(homeRoleOf(who('manager', { sourceId: 7 })), null, 'менеджер-агент — у него кабинет');
  assert.equal(homeRoleOf(who('manager', { investorPercent: 10 })), null, 'инвестор — у него кабинет');
  assert.equal(homeRoleOf(null), null);
});

test('курьер по умолчанию выдаёт, принимает возврат, берёт деньги и оформляет договор', () => {
  const courier = who('courier');
  for (const perm of ['op_issue.edit', 'op_return.edit', 'op_money.edit', 'docs.edit']) assert.ok(can(courier, perm), perm);
  assert.ok(!can(who('service'), 'op_issue.edit'), 'механику выдача не добавилась');
  assert.ok(access.getRole('courier'));
});

test('GET /home: менеджер, механик, курьер — свой экран; финансисту — нет; руководство смотрит как роль', async () => {
  let r = res();
  await homeDesk(who('manager'), {}, r, url());
  assert.equal(r.status, 200);
  assert.equal(r.body.role, 'manager');
  assert.equal(r.body.panel.kind, 'manager');
  assert.ok(Array.isArray(r.body.inbox) && Array.isArray(r.body.gauges));
  assert.ok(r.body.panel.crm && Array.isArray(r.body.panel.today));
  assert.equal(JSON.stringify(r.body).includes('shift'), false, 'смен на экране нет');
  assert.equal(JSON.stringify(r.body).includes('break'), false, 'перерыва на экране нет');

  await homeDesk(who('service'), {}, r = res(), url());
  assert.equal(r.body.panel.kind, 'service');
  assert.ok(r.body.panel.jobs && Array.isArray(r.body.panel.maintenance));

  await homeDesk(who('courier'), {}, r = res(), url());
  assert.equal(r.body.role, 'delivery');
  assert.ok(Array.isArray(r.body.panel.route) && Array.isArray(r.body.panel.tomorrow));

  await assert.rejects(homeDesk(who('finance'), {}, res(), url()), /no_home/);
  await assert.rejects(homeDesk(who('manager', { sourceId: 3 }), {}, res(), url()), /no_home/);

  // Владелец смотрит экран курьера — без своих денег
  await homeDesk(who('owner'), {}, r = res(), url('&as=delivery'));
  assert.equal(r.body.role, 'delivery');
  assert.equal(r.body.viewAs, true);
  assert.deepEqual(r.body.money, []);
  await assert.rejects(homeDesk(who('owner'), {}, res(), url()), /no_home/);
});

test('менеджер не может посмотреть чужой экран через as=', async () => {
  const r = res();
  await homeDesk(who('manager'), {}, r, url('&as=delivery'));
  assert.equal(r.body.role, 'manager');
  assert.equal(r.body.viewAs, false);
});
