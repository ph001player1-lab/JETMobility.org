// «🎯 Цели на месяц» ИИ-агентов: 1–5 показателей из списка отдела, план ставит владелец или админ,
// факт портал считает сам, прогноз к концу месяца и статус; только текущий и следующий месяц;
// подсказка — факт прошлого месяца; цели видны на плитке «Совета» и в вопросе агенту.
// Внештатные агенты — в отделе Маркетолога. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();

await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const access = await import('../src/access.js');
const team = await import('../src/team.js');
const goals = await import('../src/teamGoals.js');
const council = await import('../src/council.js');

const owner = { email: 'owner@test.dev', name: 'Владелец', role: 'owner' };
const manager = { email: 'anna@test.dev', name: 'Test Anna', role: 'manager' };

const post = (body) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers: { 'content-type': 'application/json' } });
async function call(route, staff, body, query = '') {
  let sent = null;
  const res = { writeHead() {}, setHeader() {}, end(b) { sent = JSON.parse(b); } };
  await route(staff, body ? post(body) : { method: 'GET' }, res, new URL(`http://x/api${query}`));
  return sent;
}

// 10 декабря 2026, полдень по Бангкоку
const DEC10 = Date.UTC(2026, 11, 10, 5);

test('границы месяца по Бангкоку: дней всего и прошло, прошлый / текущий / будущий', () => {
  assert.deepEqual(
    (({ days, elapsed, state, fromDay, toDay }) => ({ days, elapsed, state, fromDay, toDay }))(goals.monthWindow('2026-12', DEC10)),
    { days: 31, elapsed: 10, state: 'current', fromDay: '2026-12-01', toDay: '2026-12-10' });
  const nov = goals.monthWindow('2026-11', DEC10);
  assert.equal(nov.state, 'past');
  assert.equal(nov.elapsed, 30);
  assert.equal(nov.toDay, '2026-11-30');
  assert.equal(goals.monthWindow('2027-01', DEC10).state, 'future');
  assert.equal(goals.monthWindow('2027-02', DEC10).days, 28);
  // 1 декабря, 01:00 по Бангкоку — это ещё 30 ноября по UTC, но месяц уже декабрь
  const dec1 = Date.UTC(2026, 10, 30, 18);
  assert.equal(goals.monthOf(dec1), '2026-12');
  assert.equal(goals.monthWindow('2026-12', dec1).elapsed, 1);
  assert.equal(goals.shiftMonth('2026-12', 1), '2027-01');
  assert.equal(goals.shiftMonth('2027-01', -1), '2026-12');
});

test('прогноз и статус: «больше — лучше», «меньше — лучше», «сейчас», нет данных', () => {
  const win = goals.monthWindow('2026-12', DEC10);
  const up = { agg: 'sum', dir: 'up' };
  // 50 за 10 дней из 31 — к концу месяца ≈ 155: план 100 выполнится
  assert.deepEqual(goals.judge(up, 100, 50, win), { forecast: 155, status: 'ok', pct: 50 });
  assert.equal(goals.judge(up, 100, 28, win).status, 'risk'); // ≈ 86.8
  assert.equal(goals.judge(up, 100, 20, win).status, 'bad'); // ≈ 62
  // «Меньше — лучше»: переработки 5 ч за 10 дней — к концу ≈ 15.5 при норме 10
  assert.equal(goals.judge({ agg: 'sum', dir: 'down' }, 10, 5, win).status, 'bad');
  assert.equal(goals.judge({ agg: 'sum', dir: 'down' }, 10, 3.5, win).status, 'risk');
  assert.equal(goals.judge({ agg: 'sum', dir: 'down' }, 0, 0, win).status, 'ok');
  // Доля и «сейчас» не растягиваются на месяц
  assert.equal(goals.judge({ agg: 'rate', dir: 'up' }, 30, 25, win).forecast, 25);
  assert.equal(goals.judge({ agg: 'now', dir: 'down' }, 0, 2, win).status, 'bad');
  // Прошлый месяц — итог как есть
  assert.equal(goals.judge(up, 100, 90, goals.monthWindow('2026-11', DEC10)).forecast, 90);
  assert.deepEqual(goals.judge(up, 100, null, win), { forecast: null, status: 'none', pct: null });
});

test('запись целей: только свой отдел, 1–5, без повторов, план — число, только этот и следующий месяц', () => {
  const bad = (agent, month, list) => assert.throws(() => goals.saveGoals(agent, month, list, owner, DEC10), (e) => e.status === 400);
  const code = (agent, month, list) => { try { goals.saveGoals(agent, month, list, owner, DEC10); return 'ok'; } catch (e) { return e.code; } };
  assert.equal(code('head_mkt', '2026-11', [{ metric: 'visitors', plan: 100 }]), 'bad_month');
  assert.equal(code('head_mkt', '2027-02', [{ metric: 'visitors', plan: 100 }]), 'bad_month');
  assert.equal(code('head_mkt', 'декабрь', [{ metric: 'visitors', plan: 100 }]), 'bad_month');
  assert.equal(code('client', '2026-12', []), 'unknown_agent');
  assert.equal(code('head_mkt', '2026-12', Array.from({ length: 6 }, () => ({ metric: 'visitors', plan: 1 }))), 'too_many_goals');
  assert.equal(code('head_mkt', '2026-12', [{ metric: 'bookings', plan: 10 }]), 'bad_metric');
  assert.equal(code('head_mkt', '2026-12', [{ metric: 'visitors', plan: 1 }, { metric: 'visitors', plan: 2 }]), 'duplicate_metric');
  for (const plan of ['', -1, 'много', null]) assert.equal(code('head_mkt', '2026-12', [{ metric: 'visitors', plan }]), 'bad_plan', String(plan));
  assert.equal(code('head_mkt', '2026-12', [{ metric: 'conv', plan: 150 }]), 'bad_plan');
  bad('head_mkt', '2026-12', [{ metric: 'nope', plan: 1 }]);

  // «12,5» и «150 000» — понимаются
  const rows = goals.saveGoals('head_mkt', '2026-12', [{ metric: 'conv', plan: '12,5' }, { metric: 'visitors', plan: '150 000' }], owner, DEC10);
  assert.deepEqual(rows, [{ metric: 'conv', plan: 12.5 }, { metric: 'visitors', plan: 150000 }]);
  assert.deepEqual(goals.goalsOf('head_mkt', '2026-12').map((g) => [g.metric, g.plan, g.by]), [['conv', 12.5, 'Владелец'], ['visitors', 150000, 'Владелец']]);
  // Следующий месяц — можно; сохранение заменяет список целиком; пустой — убрать цели
  goals.saveGoals('head_mkt', '2027-01', [{ metric: 'dialogs', plan: 40 }], owner, DEC10);
  goals.saveGoals('head_mkt', '2026-12', [{ metric: 'leads', plan: 20 }], owner, DEC10);
  assert.deepEqual(goals.goalsOf('head_mkt', '2026-12').map((g) => g.metric), ['leads']);
  goals.saveGoals('head_mkt', '2026-12', [], owner, DEC10);
  assert.deepEqual(goals.goalsOf('head_mkt', '2026-12'), []);
  assert.equal(goals.goalsOf('head_mkt', '2027-01').length, 1);
});

test('карточка агента: показатели отдела с фактом прошлого месяца, цели прошлого месяца — скопировать', async () => {
  const NOV10 = Date.UTC(2026, 10, 10, 5);
  goals.saveGoals('head_svc', '2026-11', [{ metric: 'jobsDone', plan: 12 }, { metric: 'careDueNow', plan: 0 }], owner, NOV10);
  const v = await goals.goalsView('head_svc', '', DEC10);
  assert.equal(v.month, '2026-12');
  assert.deepEqual(v.months, ['2026-11', '2026-12', '2027-01']);
  assert.equal(v.editable, true);
  assert.deepEqual(v.catalog.map((c) => c.id), goals.DEPT_METRICS.svc);
  // «Сейчас»-показатели подсказки за прошлый месяц не имеют
  assert.equal(v.catalog.find((c) => c.id === 'careDueNow').last, null);
  assert.equal(typeof v.catalog.find((c) => c.id === 'jobsDone').last, 'number');
  assert.deepEqual(v.prevGoals, [{ metric: 'jobsDone', plan: 12 }, { metric: 'careDueNow', plan: 0 }]);
  // Прошлый месяц — только посмотреть
  const past = await goals.goalsView('head_svc', '2026-11', DEC10);
  assert.equal(past.editable, false);
  assert.equal(past.state, 'past');
  assert.equal(past.goals.length, 2);
  await assert.rejects(goals.goalsView('docs', '', DEC10), (e) => e.code === 'unknown_agent');
});

test('факт считает портал: новая заявка — в цели «Заявки» Продажника; цели — на плитке «Совета»', async () => {
  db.createRequest({ channel: 'whatsapp', clientChatId: '66800000077@s.whatsapp.net', clientName: 'Test Client', clientPhone: '+66800000077', vehicleType: 'scooter', dateFrom: '2027-03-01', dateTo: '2027-03-05', kind: 'rental' });
  // «Сейчас» — после заявки: факт текущего месяца считается по этот момент
  const now = Date.now() + 1000;
  const month = goals.monthOf(now);
  goals._resetGoalsCache();
  goals.saveGoals('head_sales', month, [{ metric: 'leads', plan: 1 }, { metric: 'waitAvg', plan: 15 }], owner, now);
  const g = await goals.goalsFor('head_sales', month, now);
  const leads = g.goals.find((x) => x.metric === 'leads');
  assert.equal(leads.fact, 1);
  assert.equal(leads.status, 'ok');
  assert.equal(leads.unit, 'n');
  assert.equal(g.goals.find((x) => x.metric === 'waitAvg').dir, 'down');

  const text = goals.goalsText(g);
  assert.match(text, new RegExp(`Goals for ${month}`));
  assert.match(text, /leads \(n, more is better, month total\): plan 1, fact 1/);
  assert.equal(goals.goalsText({ goals: [] }), '');

  const view = await call(council.councilRoute, owner, null, '?period=today');
  const sales = view.agents.find((a) => a.dept === 'sales');
  assert.equal(sales.goals.month, month);
  assert.equal(sales.goals.goals.length, 2);
  assert.equal(view.agents.find((a) => a.dept === 'log').goals.goals.length, 0);
});

test('маршруты целей: только владелец и админ; ошибки — понятным кодом', async () => {
  const month = goals.monthOf();
  await assert.rejects(call(team.teamGoalsRoute, manager, null, '?id=head_fin'), (e) => e.status === 403);
  await assert.rejects(call(team.teamGoalsSaveRoute, manager, { id: 'head_fin', month, goals: [] }), (e) => e.status === 403);
  await assert.rejects(call(team.teamGoalsRoute, owner, null, '?id=guard'), (e) => e.code === 'unknown_staff');
  await assert.rejects(call(team.teamGoalsSaveRoute, owner, { id: 'head_fin', month, goals: [{ metric: 'visitors', plan: 5 }] }), (e) => e.code === 'bad_metric');
  const saved = await call(team.teamGoalsSaveRoute, owner, { id: 'head_fin', month, goals: [{ metric: 'profit', plan: '50000' }] });
  assert.equal(saved.id, 'head_fin');
  assert.equal(saved.goals[0].metric, 'profit');
  assert.equal(saved.goals[0].plan, 50000);
  assert.equal(saved.goals[0].unit, 'thb');
  const got = await call(team.teamGoalsRoute, owner, null, `?id=head_fin&month=${month}`);
  assert.deepEqual(got.goals.map((x) => x.metric), ['profit']);
});

test('внештатные агенты — в отделе Маркетолога (отдельным списком), инвесторы — вне штата', () => {
  const opts = { isAdminEmail: () => false };
  access.saveStaff({ name: 'Test Agent', email: 'agent@test.dev', roleId: 'agent', active: true }, 'test', opts);
  access.saveStaff({ name: 'Test Investor', email: 'inv@test.dev', roleId: 'investor', active: true }, 'test', opts);
  const people = team.teamView(owner).people;
  const ag = people.find((p) => p.name === 'Test Agent');
  assert.equal(ag.dept, 'mkt');
  assert.equal(ag.outside, true);
  const inv = people.find((p) => p.name === 'Test Investor');
  assert.equal(inv.dept, 'outside');
  assert.equal(inv.outside, true);
  // Скрипт-боты — среди сотрудников
  assert.deepEqual(team.teamView(owner).ai.filter((x) => x.kind === 'script').map((x) => x.id), ['guard', 'observer']);
});
