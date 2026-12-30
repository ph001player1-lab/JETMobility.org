// Роль «Гость» (решение владельца 23.12): человек со стороны, только посмотреть. Запрет — на сервере:
// гостю открыты Игра, Парк, Календарь и цены, любой другой запрос портала (и новый) — 403. В ответах нет
// клиентов, денег, ремонтов и имён сотрудников. Права роли не меняются, гость — не сотрудник. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
const { staffRoute, developerGet } = await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const access = await import('../src/access.js');
const roles = await import('../src/roles.js');
const { findStaff, staffPhones } = await import('../src/staffUsers.js');
const { saveVehicle, setRepair } = await import('../src/fleetStore.js');
const { addStatusEvent } = await import('../src/vehicleStatus.js');
const price = await import('../src/price.js');
const fleet = await import('../src/fleet.js');
const presence = await import('../src/presence.js');
const { gameRole, homeRoleOf } = await import('../src/game.js');
const { deskRoleOf } = await import('../src/gameDesk.js');
const guest = await import('../src/guestView.js');
const push = await import('../src/push.js');

const BOSS = { email: 'boss480@test.dev', name: 'Test Boss', role: 'admin' };
const opts = { isAdminEmail: () => false };
const DAY = 86400000;
const day = (n) => new Date(Date.now() + 7 * 3600000 + n * DAY).toISOString().slice(0, 10);
const SECRETS = ['Test Renter', 'Test Booker', '810004801', '810004802', 'Test Manager', 'Test Boss', 'Secret note', 'Test Guest'];

access.saveStaff({ name: 'Test Boss', email: BOSS.email, roleId: 'admin' }, 'test', opts);
access.saveStaff({ name: 'Test Manager', email: 'manager480@test.dev', roleId: 'manager', whatsapp: '+66 81 000 4803' }, 'test', opts);
const guestRow = access.saveStaff({ name: 'Test Guest', email: 'guest480@test.dev', roleId: 'guest', whatsapp: '+66 81 000 4804', telegramId: '480480' }, 'test', opts);

const add = (plate, model, extra = {}) => saveVehicle({ plate, type: 'scooter', brand: 'Test', model, clientModel: `Test ${model}`, year: 2024, vin: `VIN${plate}SECRET`, notes: 'Secret note', ...extra }, BOSS.email);
const rented = add('4801', 'Rent 160');
const booked = add('4802', 'Book 160');
const broken = add('4803', 'Fix 160');
add('4804', 'Free 160');
price.applyChanges({ seasons: [{ name: 'Весь год', color: '#2e86c1', periods: [{ from: '01.01', to: '31.12' }] }] }, BOSS);
const [season] = price.listSeasons();
price.applyChanges({ rates: ['Rent 160', 'Book 160', 'Fix 160', 'Free 160'].map((m) => ({
  seasonId: season.id, scope: 'model', key: `Test ${m}`, model: `Test ${m}`, tiers: [600, 550, 500, 450, 400], deposit: 3000, overKm: 5
})) }, BOSS);
addStatusEvent(rented, { kind: 'rent', to: day(3), clientName: 'Test Renter', clientPhone: '+66 81 000 4801', note: 'Secret note' }, BOSS);
// За арендой сразу бронь другого клиента: гость видит одну занятость до конца брони
addStatusEvent(rented, { kind: 'reserve', from: day(4), to: day(8), clientName: 'Test Booker', clientPhone: '+66 81 000 4802' }, BOSS);
addStatusEvent(booked, { kind: 'reserve', from: day(5), to: day(7), clientName: 'Test Booker', clientPhone: '+66 81 000 4802' }, BOSS);
setRepair(broken.id, 'in_repair', BOSS.email, day(6));
fleet.invalidateFleet();

function cookieFor(email) {
  const token = crypto.randomBytes(16).toString('hex');
  db.createStaffSession(crypto.createHash('sha256').update(token).digest('hex'), email, new Date(Date.now() + DAY).toISOString());
  return `jr_staff=${token}`;
}
const guestCookie = cookieFor('guest480@test.dev');
const managerCookie = cookieFor('manager480@test.dev');

async function call(method, path, { cookie = guestCookie, body = {}, pulse = '' } = {}) {
  const url = new URL(path, 'http://localhost');
  const res = { status: 0, body: null };
  res.writeHead = (s) => { res.status = s; return res; };
  res.setHeader = () => {};
  res.end = (b) => { res.body = b == null ? null : String(b); };
  const headers = { cookie, 'content-type': 'application/json', ...(pulse ? { 'x-staff-pulse': pulse } : {}) };
  const req = Object.assign(method === 'GET' ? {} : Readable.from([Buffer.from(JSON.stringify(body))]), { method, url: path, headers, socket: { remoteAddress: '203.0.113.48' } });
  try {
    await staffRoute(method, url.pathname)(req, res, url);
  } catch (err) {
    res.status = err.status || 500;
    res.body = JSON.stringify({ error: err.code || err.message });
  }
  return { status: res.status, text: String(res.body), json: () => JSON.parse(res.body) };
}

// Все маршруты портала — из самого списка ROUTES: новый раздел попадёт в проверку сам
const source = fs.readFileSync(new URL('../src/staffPortal.js', import.meta.url), 'utf8');
const ROUTES = [...source.matchAll(/^\s+'([A-Z]+) (\/api\/staff\/[^']+)':/gm)].map((m) => [m[1], m[2]]);
const NO_SIGN_IN = ['POST /api/staff/login', 'POST /api/staff/verify', 'POST /api/staff/login-trouble', 'POST /api/staff/logout', 'GET /api/staff/file'];

test('гость × все маршруты портала: открыто только из списка, остальное — 403', async () => {
  assert.ok(ROUTES.length > 200, `маршрутов найдено ${ROUTES.length}`);
  const open = [];
  for (const [method, path] of ROUTES) {
    if (NO_SIGN_IN.includes(`${method} ${path}`)) continue;
    const r = await call(method, path);
    if (r.status === 403) { assert.match(r.text, /no_section_access/, path); continue; }
    open.push(`${method} ${path}`);
  }
  assert.deepEqual(open.sort(), [...guest.GUEST_ROUTES].sort());
  assert.deepEqual(open.filter((r) => !r.startsWith('GET ')), ['POST /api/staff/pulse'], 'менять гость не может ничего');
});

test('список открытого — только существующие маршруты', () => {
  for (const r of guest.GUEST_ROUTES) assert.ok(ROUTES.some(([m, p]) => `${m} ${p}` === r), r);
});

test('Парк: модель, номер, год, занята и до какого числа — без клиентов, ремонтов и проблем', async () => {
  const r = await call('GET', '/api/staff/fleet');
  assert.equal(r.status, 200);
  const d = r.json();
  const car = (plate) => d.cars.find((c) => c.plate === plate);
  assert.equal(d.cars.length, 4);
  assert.deepEqual([car('4801').status, car('4801').until], ['busy', day(8)], 'аренда и бронь следом — одна занятость');
  assert.equal(car('4801').segments.length, 1, 'по полосе не видно, что клиентов двое');
  assert.deepEqual([car('4803').status, car('4803').until], ['busy', day(6)], 'ремонт — просто «занята»');
  assert.deepEqual([car('4802').status, car('4802').until], ['free', null]);
  assert.deepEqual(car('4802').segments.map((s) => s.kind), ['busy']);
  assert.deepEqual([car('4804').status, car('4804').year, car('4804').segments], ['free', '2024', []]);
  assert.deepEqual(Object.keys(car('4801')).sort(), ['id', 'model', 'photo', 'plate', 'segments', 'status', 'type', 'until', 'year']);
  assert.deepEqual(Object.keys(d).sort(), ['cars', 'enabled', 'error', 'guest', 'prices', 'source', 'tariffs', 'updatedAt', 'windowFrom', 'windowTo']);
  assert.equal(d.tariffs[car('4804').id].tiers[0], 600, 'цена на сегодня — как на сайте');
  for (const s of [...SECRETS, 'VIN', 'service', 'reserve', 'rent"']) assert.ok(!r.text.includes(s), s);
});

test('Календарь на свои даты: прошлого нет, только «занята»', async () => {
  const r = await call('GET', `/api/staff/fleet/calendar?from=${day(-30)}&to=${day(20)}`);
  assert.equal(r.status, 200);
  const start = Date.parse(`${day(0)}T00:00:00+07:00`);
  const all = r.json().cars.flatMap((c) => c.segments);
  assert.ok(all.length >= 3);
  for (const s of all) { assert.deepEqual(Object.keys(s).sort(), ['from', 'kind', 'to']); assert.equal(s.kind, 'busy'); assert.ok(Date.parse(s.from) >= start); }
  for (const s of SECRETS) assert.ok(!r.text.includes(s), s);
});

test('Цены: таблица по сезонам, калькулятор и «Что свободно на даты» (без номеров и брони); полный прайс закрыт', async () => {
  const p = (await call('GET', '/api/staff/guest/prices')).json();
  assert.ok(p.prices.models.some((m) => m.model === 'Test Free 160' && m.rates[season.id].tiers[0] === 600));
  const quote = (await call('GET', `/api/staff/price/quote?model=${encodeURIComponent('Test Free 160')}&from=${day(10)}&days=2`)).json();
  assert.equal(quote.quote.total, 1650, '3 суток по 550');
  const free = await call('GET', `/api/staff/free?from=${day(10)}&to=${day(12)}`);
  assert.equal(free.status, 200);
  assert.equal(free.json().link, null);
  assert.ok(free.json().models.some((m) => m.model === 'Test Free 160' && m.total === 1650));
  assert.ok(free.json().models.every((m) => !('vehicleId' in m)), 'гость не бронирует');
  assert.ok(free.json().models.every((m) => m.units.every((u) => !('plate' in u) && !('id' in u) && u.spans.every(([k]) => k === 'busy'))), 'в календаре гостя — только «занята», без номеров');
  assert.equal((await call('GET', '/api/staff/price')).status, 403);
});

test('Игра: техника и должности — без имён, денег, заявок и ленты; у рабочего места только загрузка парка', async () => {
  const r = await call('GET', '/api/staff/game/state');
  assert.equal(r.status, 200);
  const w = r.json();
  assert.deepEqual(w.scope, { full: false, cash: false, requests: false, outsider: true, guest: true, me: null });
  assert.equal(w.cars.length, 4);
  assert.deepEqual([...new Set(w.cars.map((c) => c.status))].sort(), ['free', 'rent'], 'ремонт и бронь — просто «занята»');
  assert.ok(w.cars.every((c) => c.client === null && c.until === null && c.parking === null && c.plan === null && !c.needsRepair && !c.overdue));
  assert.deepEqual([w.requests, w.events, w.robots, w.finance.hidden, w.finance.cashToday, w.site.online], [[], [], null, true, 0, 0]);
  for (const s of w.staff) assert.deepEqual([s.wallet, s.lastAction, s.since, s.live, s.act], [null, null, null, null, null]);
  for (const s of SECRETS) assert.ok(!r.text.includes(s), s);
  // «Смотреть как владелец» гостю не помогает
  const asOwner = await call('GET', '/api/staff/game/state?as=owner');
  assert.equal(asOwner.json().scope.full, false);
  const desk = (await call('GET', '/api/staff/game/desk?as=owner&lang=ru')).json();
  assert.deepEqual([desk.role, desk.boss, desk.money, desk.inbox, desk.panel], ['guest', false, [], [], { kind: 'guest', total: 4, free: 2 }]);
});

test('фигурка сотрудника у гостя — должность, даже если роль названа именем', () => {
  const w = guest.guestWorld({ cars: [], staff: [{ id: 5, name: 'Test Manager', role: 'manager', roleName: 'Роль Test Manager', present: true, since: 'x', wallet: 900, live: { tab: 'finance' }, act: { plate: '4801' }, mode: 'pc', idleMin: 3 }] });
  assert.equal(w.staff[0].name, 'Менеджер');
  assert.ok(!JSON.stringify(w).includes('Test Manager') && !JSON.stringify(w).includes('4801') && !JSON.stringify(w).includes('900'));
});

test('права роли заперты: в «Доступах» не поменять и не удалить; что лежит в базе — не важно', () => {
  assert.throws(() => access.saveRole({ id: 'guest', name: 'Гость', perms: { finance: 'view', fleet: 'edit' } }, BOSS.email), (e) => e.code === 'role_fixed');
  assert.throws(() => access.deleteRole('guest', BOSS.email), (e) => e.code === 'role_fixed');
  db.raw.prepare("UPDATE access_roles SET perms = ? WHERE id = 'guest'").run(JSON.stringify({ finance: 'view', fleet: 'edit', requests: 'edit' }));
  const g = { email: 'guest480@test.dev', role: 'guest' };
  assert.deepEqual(roles.permissionsOf(g).sort(), ['calendar.view', 'fleet.view', 'price.view']);
  assert.equal(access.getRole('guest').fixed, true);
  // Загрузка списком: «Гость» — известная роль
  assert.deepEqual(access.importStaffList('Test Second; Гость; second480@test.dev', 'test', opts).errors, []);
});

test('гость — не сотрудник: нет в списках, в игре, по номеру; вход открыт', async () => {
  assert.ok(!access.activeStaff().some((s) => s.roleId === 'guest'));
  assert.ok(!access.allStaff().some((s) => s.roleId === 'guest'));
  assert.ok(!(await staffPhones()).has('66810004804'));
  assert.deepEqual([gameRole('guest'), homeRoleOf({ email: 'g@test', role: 'guest' }), deskRoleOf({ email: 'g@test', role: 'guest' })], [null, null, 'guest']);
  const me = (await call('GET', '/api/staff/me')).json().user;
  assert.deepEqual([me.guest, me.role, me.home, me.investor, me.sourceId, me.canEdit], [true, 'guest', null, false, null, false]);
  // Касания портала гостем нигде не считаются
  await call('POST', '/api/staff/pulse', { pulse: 'd=pc;v=1;i=0;t=fleet' });
  assert.equal(presence.presenceOf('guest480@test.dev'), null);
  await call('POST', '/api/staff/pulse', { cookie: managerCookie, pulse: 'd=pc;v=1;i=0;t=fleet' });
  assert.ok(presence.presenceOf('manager480@test.dev'), 'у сотрудника — как было');
});

test('агент или инвестор стал гостем: кабинеты и сообщения закрыты', async () => {
  access.saveStaff({ id: guestRow.id, name: 'Test Guest', email: 'guest480@test.dev', roleId: 'guest', whatsapp: '66810004804', telegramId: '480480', sourceId: 7, investorPercent: '20' }, 'test', opts);
  const s = await findStaff('guest480@test.dev');
  assert.deepEqual([s.sourceId, s.investorPercent, s.telegramId], [null, null, null]);
  assert.ok(!access.agentsOfSource(7).length);
  for (const path of ['/api/staff/agent/cabinet', '/api/staff/investor/cabinet']) if (staffRoute('GET', path)) assert.equal((await call('GET', path)).status, 403, path);
  db.raw.prepare('INSERT INTO push_subs (endpoint, p256dh, auth, email, lang, created_at) VALUES (?, ?, ?, ?, ?, ?)').run('https://push.test/480', 'x', 'y', 'guest480@test.dev', 'ru', new Date().toISOString());
  assert.equal(await push.pushToStaff('guest480@test.dev', () => ({ title: 'x' })), 0);
});

test('разработчик «как гость» видит то же, что гость', async () => {
  assert.equal((await developerGet('/finance', new URLSearchParams(), { as: 'guest480@test.dev' })).status, 403);
  const seen = await developerGet('/fleet', new URLSearchParams(), { as: 'Test Guest' });
  assert.equal(seen.status, 200);
  assert.equal(seen.json.guest, true);
});

test('занятость: слитые отрезки, срок неизвестен у просрочки и у открытого конца', () => {
  const now = Date.parse('2026-12-24T12:00:00+07:00');
  const at = (d, h = '00') => new Date(Date.parse(`2026-12-${d}T${h}:00:00+07:00`)).toISOString();
  const r = guest.busyRanges([{ from: at('20'), to: at('26', '10') }, { from: at('26', '14'), to: at('28') }, { from: at('30'), to: at('31') }], now);
  assert.equal(r.length, 2);
  assert.equal(new Date(r[0].from).toISOString(), at('24'), 'прошлое не показываем');
  const car = (extra) => guest.guestCar({ id: 1, plate: '1', model: 'M', status: 'rent', segments: [{ from: at('20'), to: at('28') }], ...extra }, { now, windowTo: at('31') });
  assert.equal(car({}).until, '2026-12-27');
  assert.equal(car({ overdue: true }).until, null);
  assert.equal(car({ segments: [{ from: at('20'), to: at('31') }] }).until, null, 'конец дальше календаря — «занята» без даты');
  // Утром вернули, вечером новая бронь: сейчас свободна — в один отрезок не сливаем
  assert.equal(guest.busyRanges([{ from: at('20'), to: at('24', '10') }, { from: at('24', '18'), to: at('28') }], now).length, 2);
});
