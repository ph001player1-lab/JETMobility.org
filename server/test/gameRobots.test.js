// Роботы в «Игре»: ИИ-боты и скрипт-боты видны всем сотрудникам, ИИ-агенты — только владельцу и
// админу; агентам и инвесторам роботов нет. Двигаются роботы только по фактам (ответы бота, задачи
// ИИ, пробег Инспектора, охранник, ответы в «Совете»); деньги (Счетовод) — только тем, кому видна
// касса, переписки (Консультант, Охранник) — тем, кому видны заявки. Карточка робота: что сделал
// сегодня, стоимость — только владельцу и админу. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();

const db = await import('../src/db.js');
const access = await import('../src/access.js');
const it = await import('../src/itSettings.js');
await import('../src/staffPortal.js');
const { robotsFor, gameRobotRoute } = await import('../src/gameRobots.js');
const { worldScope } = await import('../src/game.js');

const opts = { isAdminEmail: () => false };
const anna = access.saveStaff({ name: 'Test Anna', email: 'anna@test.dev', roleId: 'manager', active: true }, 'test', opts);
// «Сегодня» в карточке робота — по Пхукету: сразу после полуночи «3 минуты назад» не должно стать вчера
const today = Date.parse(`${new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10)}T00:00:00+07:00`);
const ago = (min) => new Date(Math.max(today, Date.now() - min * 60000)).toISOString();
const run = (sql, ...args) => db.raw.prepare(sql).run(...args);

run("INSERT INTO bot_messages (chat_key, at, who, text) VALUES ('wa:66000000001', ?, 'bot', 'hi')", ago(3));
it.recordAiUsage({ model: 'claude-sonnet-5-5', inputTokens: 1000, outputTokens: 100, purpose: 'chat_translate', by: 'anna@test.dev' });
it.recordAiUsage({ model: 'claude-sonnet-5-6', inputTokens: 500, outputTokens: 50, purpose: 'ledger', by: null });
run("INSERT INTO bot_guard_log (chat_key, at, action, reason, detail, by_name) VALUES ('tg:111', ?, 'held', 'burst', '12', NULL)", ago(2));
run("INSERT INTO fleet_log (at, \"by\", plate, action) VALUES (?, 'ai:inspector', 'TEST 5', 'mileage')", ago(4));
run("INSERT INTO council_messages (agent, staff, at, role, text, batch) VALUES ('head_sales', 'owner@test.dev', ?, 'assistant', 'secret answer', 'b1')", ago(1));

const owner = { email: 'owner@test.dev', name: 'Owner', role: 'owner' };
const manager = { email: 'anna@test.dev', name: 'Test Anna', role: 'manager', staffId: anna.id };
const since = Date.now() - 3600000;
const ids = (r) => r.list.map((x) => x.id);
const acts = (r, robot) => r.events.filter((e) => e.robot === robot).map((e) => e.act);

test('owner sees agents, bots and scripts with their facts', async () => {
  const r = await robotsFor(owner, worldScope(owner, 'owner'), since);
  for (const id of ['head_sales', 'client', 'docs', 'ledger', 'inspector', 'guard', 'observer']) assert.ok(ids(r).includes(id), id);
  assert.deepEqual(acts(r, 'client'), ['reply']);
  assert.deepEqual(acts(r, 'guard'), ['held']);
  assert.deepEqual(acts(r, 'inspector'), ['km']);
  assert.equal(r.events.find((e) => e.robot === 'inspector').plate, 'TEST 5');
  assert.deepEqual(acts(r, 'head_sales'), ['council']);
  assert.equal(r.events.find((e) => e.robot === 'head_sales').batch, 'b1');
  // Сканер перевёл для Анны: в Игре он поедет к её месту
  assert.equal(r.events.find((e) => e.robot === 'docs').forId, anna.id);
  // Текстов и ключей чатов нет
  assert.ok(!JSON.stringify(r).includes('secret answer'));
  assert.ok(!JSON.stringify(r).includes('66000000001'));
});

test('manager: no agents, no money robot actions; outsiders see no robots', async () => {
  const r = await robotsFor(manager, worldScope(manager, 'manager'), since);
  assert.ok(!ids(r).some((id) => id.startsWith('head_')));
  assert.ok(ids(r).includes('ledger'));
  assert.deepEqual(acts(r, 'ledger'), []);
  assert.ok(!r.events.some((e) => e.robot.startsWith('head_')));
  assert.equal(await robotsFor({ email: 'a@test.dev', role: 'agent' }, worldScope({ email: 'a@test.dev' }, 'agent')), null);
});

test('owner «view as manager» sees what the manager sees (no agents)', async () => {
  const r = await robotsFor(owner, { ...worldScope(owner, 'manager', [], true), viewAs: true }, since);
  assert.ok(!ids(r).some((id) => id.startsWith('head_')));
});

test('AI money ($) in the panel: owner/admin only, not in «view as», scripts without money', async () => {
  it.saveAiBot('ledger', { budgetUsd: 1 });
  it.recordAiUsage({ model: 'claude-opus-5-5', inputTokens: 100000, outputTokens: 10000, purpose: 'ledger', by: null });
  const r = await robotsFor(owner, worldScope(owner, 'owner'), since);
  // Итог: весь расход на ИИ за месяц и общий лимит из «Настроек»
  assert.deepEqual(r.money, { monthUsd: it.aiMonth().usd, limitUsd: it.aiSettings().limitUsd });
  assert.ok(r.money.monthUsd > 0);
  const ledger = r.list.find((x) => x.id === 'ledger');
  assert.deepEqual(ledger.money, { limitUsd: 1, monthUsd: it.aiBotMonth('ledger').usd });
  assert.ok(ledger.money.monthUsd > 0);
  // Без своего лимита — 0 («общий» в таблице)
  assert.equal(r.list.find((x) => x.id === 'head_sales').money.limitUsd, it.aiBotSettings('head_sales').budgetUsd);
  assert.equal(r.list.find((x) => x.id === 'guard').money, null);
  assert.equal(r.list.find((x) => x.id === 'observer').money, null);
  // Расход сотрудников не больше общего итога
  const sum = r.list.reduce((s, x) => s + (x.money ? x.money.monthUsd : 0), 0);
  assert.ok(sum <= r.money.monthUsd + 0.01);
  const m = await robotsFor(manager, worldScope(manager, 'manager'), since);
  assert.equal(m.money, undefined);
  assert.ok(m.list.every((x) => x.money === undefined));
  const va = await robotsFor(owner, { ...worldScope(owner, 'owner', [], true), viewAs: true, full: true }, since);
  assert.equal(va.money, undefined);
  assert.ok(va.list.every((x) => x.money === undefined));
});

test('paused robot is shown dark, fired is not shown', async () => {
  it.saveAiBot('dispatcher', { on: false });
  let r = await robotsFor(owner, worldScope(owner, 'owner'), since);
  assert.equal(r.list.find((x) => x.id === 'dispatcher').status, 'paused');
  db.setSetting('team.fired.dispatcher', '1');
  r = await robotsFor(owner, worldScope(owner, 'owner'), since);
  assert.ok(!ids(r).includes('dispatcher'));
});

function call(staff, query) {
  return new Promise((resolve, reject) => {
    const res = { writeHead(code) { this.code = code; }, setHeader() {}, end(body) { resolve({ code: this.code, body: JSON.parse(body) }); } };
    gameRobotRoute(staff, {}, res, new URL(`http://x/api/staff/game/robot?${query}`)).catch(reject);
  });
}

test('robot card: today counts; cost only for owner/admin; agents closed to managers', async () => {
  const card = await call(owner, 'id=client');
  assert.equal(card.body.counts.reply, 1);
  assert.ok(card.body.cost);
  const m = await call(manager, 'id=client');
  assert.equal(m.body.cost, undefined);
  await assert.rejects(call(manager, 'id=head_sales'), (e) => e.status === 403);
  const ob = await call(manager, 'id=observer');
  assert.ok(['wait', 'off', 'ok', 'lost'].includes(ob.body.observer.link));
});
