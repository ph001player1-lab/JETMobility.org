// Ошибки по отделам (решение владельца): продажи — брони, аренды, проверки статуса по аренде; сервис —
// налог, страховка, проверки со словом «сервис»; карточки парка — IT (админ). ⚠ в шапке — отделы сотрудника;
// push «⚠ Новые ошибки отдела» — сводкой, не чаще раза в час, только в рабочее время
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const { isServiceCheck, categoryOf, deptsOf, problemKey, overviewCounts } = await import('../src/dashboard.js');
const { tickProblemPush } = await import('../src/problemPush.js');

const at = (day, hm) => Date.parse(`${day}T${hm}:00+07:00`);

test('проверка статуса со словом «сервис» — механику, остальные и даты аренды — продажам', () => {
  assert.equal(isServiceCheck({ needsCheck: true, portalStatus: 'service', wsStatus: 'free' }), true);
  assert.equal(isServiceCheck({ needsCheck: true, portalStatus: null, wsStatus: 'service' }), true);
  assert.equal(isServiceCheck({ needsCheck: true, portalStatus: 'reserve', wsStatus: 'free' }), false);
  assert.equal(isServiceCheck({ needsCheck: true, portalStatus: 'service', wsStatus: 'rent', dateCheck: { kind: 'ws_longer' } }), false, 'даты аренды — продажи');
  assert.equal(isServiceCheck({ needsCheck: false, portalStatus: 'service', wsStatus: 'free' }), false);

  assert.equal(categoryOf({ group: 'reconcile', dept: 'service' }), 'service');
  assert.equal(categoryOf({ group: 'reconcile' }), 'sales', 'расхождения с Автопрокатом по аренде — продажи');
  assert.equal(categoryOf({ group: 'bookings' }), 'sales');
  assert.equal(categoryOf({ group: 'docs' }), 'service', 'налог и страховка — сервис');
  assert.equal(categoryOf({ group: 'service' }), 'service');
  assert.equal(categoryOf({ group: 'data' }), 'it', 'карточки парка — админ');
  assert.equal(categoryOf({ group: 'website' }), 'marketing');
  assert.equal(categoryOf({ group: 'system' }), 'it');
});

test('значок «Обзора»: ошибки и предупреждения из всего «Обзора», пусто — нули', () => {
  const p = (level, category) => ({ level, category, title: 't' });
  assert.deepEqual(overviewCounts([p('error', 'sales'), p('error', 'it'), p('warning', 'service'), p('warn', 'marketing')]), { errors: 2, warns: 2 });
  assert.deepEqual(overviewCounts([p('warning', 'sales')]), { errors: 0, warns: 1 }, 'ошибок нет — жёлтый значок с числом предупреждений');
  assert.deepEqual(overviewCounts([]), { errors: 0, warns: 0 }, 'нет ничего — значок гаснет');
  assert.deepEqual(overviewCounts(null), { errors: 0, warns: 0 });
});

test('отделы сотрудника: владелец и админ — все, менеджер — продажи, механик — сервис', () => {
  // Права — из готовых ролей в базе («Доступы»)
  assert.deepEqual(deptsOf({ role: 'admin' }), ['sales', 'service', 'marketing', 'it']);
  assert.deepEqual(deptsOf({ role: 'owner' }), ['sales', 'service', 'marketing', 'it']);
  assert.deepEqual(deptsOf({ role: 'manager' }), ['sales'], 'сайт менеджер правит, но маркетинг не его');
  assert.deepEqual(deptsOf({ role: 'service' }), ['service']);
  assert.deepEqual(deptsOf({ role: 'courier' }), []);
  assert.deepEqual(deptsOf(null), []);
});

test('push: первый раз молчит, новая ошибка — сводкой, не чаще раза в час, только в рабочее время', async () => {
  const err = (title, category, q) => ({ category, group: category === 'sales' ? 'bookings' : 'docs', level: 'error', title, detail: '', target: { tab: 'fleet', q } });
  let list = [err('Booking not issued: A · 1111', 'sales', '1111'), err('Tax expired: B · 2222', 'service', '2222'),
    { ...err('Tax soon: C · 3333', 'service', '3333'), level: 'warning' }];
  const staff = { 'm@test': { role: 'manager' }, 'mech@test': { role: 'service' }, 'boss@test': { role: 'admin' } };
  const out = [];
  const deps = {
    emails: () => Object.keys(staff),
    staffOf: async (email) => staff[email],
    problemsOf: async (lang) => list.map((p) => ({ ...p, title: lang === 'ru' ? `RU ${p.title}` : p.title })),
    send: async (email, make) => { out.push({ email, ru: make('ru'), en: make('en') }); return 1; }
  };
  // Первый обход — только запомнить то, что уже есть
  assert.deepEqual(await tickProblemPush({ ...deps, now: at('2026-12-10', '11:00') }), []);
  assert.equal(out.length, 0);

  // Новая ошибка продаж — менеджеру и админу, механику — нет
  list = [...list, err('Rent overdue: D · 4444', 'sales', '4444')];
  const sent = await tickProblemPush({ ...deps, now: at('2026-12-10', '11:05') });
  assert.deepEqual(sent.map((x) => x.email).sort(), ['boss@test', 'm@test']);
  const toManager = out.find((x) => x.email === 'm@test');
  assert.equal(toManager.en.title, '⚠ New errors in your department: 1');
  assert.match(toManager.ru.title, /Новые ошибки отдела: 1/);
  assert.equal(toManager.ru.body, 'RU Rent overdue: D · 4444', 'заголовок — на языке телефона');
  assert.equal(toManager.en.url, '/?open=alerts');

  // Ещё одна через 20 минут — ждём часа; о прежней второй раз не пишем
  out.length = 0;
  list = [...list, err('Booking not issued: E · 5555', 'sales', '5555')];
  assert.deepEqual(await tickProblemPush({ ...deps, now: at('2026-12-10', '11:25') }), []);
  const later = await tickProblemPush({ ...deps, now: at('2026-12-10', '12:06') });
  assert.deepEqual(later.map((x) => x.n), [1, 1], 'через час — только новая (5555)');
  assert.ok(out.every((x) => x.en.body === 'Booking not issued: E · 5555'));

  // Вечером (после 19:00) — молчим, утром — сводкой
  out.length = 0;
  list = [...list, err('Tax expired: F · 6666', 'service', '6666')];
  assert.deepEqual(await tickProblemPush({ ...deps, now: at('2026-12-10', '21:00') }), []);
  const morning = await tickProblemPush({ ...deps, now: at('2026-12-11', '10:01') });
  assert.deepEqual(morning.map((x) => x.email).sort(), ['boss@test', 'mech@test']);

  // Исправили и снова появилась — снова новая (через час после прошлой сводки)
  out.length = 0;
  list = list.filter((p) => p.target.q !== '4444');
  await tickProblemPush({ ...deps, now: at('2026-12-11', '10:30') });
  list = [...list, err('Rent overdue: D · 4444', 'sales', '4444')];
  const again = await tickProblemPush({ ...deps, now: at('2026-12-11', '12:30') });
  assert.ok(again.some((x) => x.email === 'm@test' && x.n === 1));

  // В настройке — не заголовки, а отпечатки
  assert.ok(!db.getSetting('push_problem_state').includes('Rent overdue'));
  assert.equal(problemKey({ group: 'bookings', target: { tab: 'fleet', q: '1' }, title: 'X' }), 'bookings||fleet|1|X');
});
