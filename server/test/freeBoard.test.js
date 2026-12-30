// «🔎 Что свободно на даты» (решение владельца 30.12): тот же список, что подбор на сайте, — в «Кабинете»
// агента и в «Прайсе». Агент не видит госномеров и получает свою ссылку; сотрудник видит номера свободных
// машин; «Забронировать» — только тем, кому можно; просмотр кабинета админом — без брони. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
const { staffRoute } = await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const access = await import('../src/access.js');
const m = await import('../src/marketing.js');
const { addStatusEvent, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { saveVehicle, setRepair } = await import('../src/fleetStore.js');
const { findAvailableModels, busyModels, getFleet, invalidateFleet } = await import('../src/fleet.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { bangkokDay } = await import('../src/util.js');

const BOSS = { email: 'boss767@test.dev', name: 'Test Boss', role: 'admin' };
const opts = { isAdminEmail: () => false };
const DAY = 86400000;
const day = (n) => bangkokDay(Date.now() + n * DAY);

const src = m.saveSource({ name: 'Test Desk', kind: 'agent', code: 'testdesk767', costType: 'commission', costValue: 10 });
access.saveStaff({ name: 'Test Boss', email: BOSS.email, roleId: 'admin' }, 'test', opts);
access.saveStaff({ name: 'Test Manager', email: 'manager767@test.dev', roleId: 'manager' }, 'test', opts);
access.saveStaff({ name: 'Test Finance', email: 'finance767@test.dev', roleId: 'finance' }, 'test', opts);
access.saveStaff({ name: 'Test Courier', email: 'courier767@test.dev', roleId: 'courier' }, 'test', opts);
access.saveStaff({ name: 'Test Agent', email: 'agent767@test.dev', roleId: 'agent', sourceId: src }, 'test', opts);

const season = Number(db.raw.prepare(`INSERT INTO price_seasons (name, sort, verified, periods) VALUES ('Year', 0, 1, ?)`)
  .run(JSON.stringify([{ from: '01-01', to: '12-31' }])).lastInsertRowid);
const rate = (plate, tiers, deposit) => db.raw.prepare(`INSERT INTO price_rates (season_id, scope, key, model, tiers, deposit) VALUES (?, 'plate', ?, NULL, ?, ?)`)
  .run(season, plate, JSON.stringify(tiers), deposit);
const add = (plate, type, model) => saveVehicle({ plate, type, brand: 'Test', model, clientModel: `Test ${model}` }, BOSS.email);
rate('6701', [420, 320, 260, 210, 160], 3000);
rate('6702', [400, 300, 250, 200, 150], 3000);
rate('6703', [400, 280, 250, 200, 150], 3000);
rate('6704', [700, 600, 500, 400, 300], 5000);
rate('6705', [1200, 1000, 900, 800, 700], 10000);
const a1 = add('6701', 'scooter', 'Scoot A');
const a2 = add('6702', 'scooter', 'Scoot A');
const a3 = add('6703', 'scooter', 'Scoot A');
const b = add('6704', 'scooter', 'Scoot B');
const car = add('6705', 'car', 'Car C');
add('6706', 'motorcycle', 'Moto D');
const hidden = add('6707', 'car', 'Car E');
rate('6707', [1500, 1400, 1300, 1200, 1100], 10000);

// a3 дешевле всех, но в аренде; B занята внутри срока и освобождается до его конца; Car C — в ремонте
addStatusEvent(a3, { kind: 'rent', to: day(20), clientName: 'Test Secret Client', clientPhone: '+66 80 000 0001' }, BOSS, Date.now() - 3600000);
addStatusEvent(b, { kind: 'rent', to: day(6), clientName: 'Test Secret Client', clientPhone: '+66 80 000 0001' }, BOSS, Date.now() - 3600000);
setRepair(car.id, 'in_repair', BOSS.email, day(12));
// 6707 нет в Автопрокате: клиентам и агентам не предлагаем, сотрудники видят
const wsCar = (id, plate) => ({ id, plate, wsModel: 'Test', model: '', type: null, status: 'free', freeFrom: null, freeWeek: true, deposit: null, tariffs: [], segments: [] });
_setWsSnapshot({ updatedAt: new Date().toISOString(), cars: ['6701', '6702', '6703', '6704', '6705', '6706'].map((p, i) => wsCar(i + 1, p)) });
invalidateStatuses();
invalidateFleet();
await getFleet();

const cookies = new Map();
function cookieFor(name) {
  if (!cookies.has(name)) {
    const token = crypto.randomBytes(16).toString('hex');
    db.createStaffSession(crypto.createHash('sha256').update(token).digest('hex'), `${name}767@test.dev`, new Date(Date.now() + DAY).toISOString());
    cookies.set(name, `jr_staff=${token}`);
  }
  return cookies.get(name);
}
async function free(who, query) {
  const url = new URL(`/api/staff/free?${query}`, 'http://localhost');
  const res = { status: 0, body: null };
  res.writeHead = (s) => { res.status = s; return res; };
  res.setHeader = () => {};
  res.end = (x) => { res.body = x == null ? null : String(x); };
  try {
    await staffRoute('GET', url.pathname)({ method: 'GET', url: url.pathname, headers: { cookie: cookieFor(who) }, socket: { remoteAddress: '203.0.113.67' } }, res, url);
  } catch (err) {
    res.status = err.status || 500;
    res.body = JSON.stringify({ error: err.code || err.message });
  }
  return { status: res.status, text: String(res.body), json: JSON.parse(res.body) };
}
const from = day(5);
const to = day(8);
const dates = `from=${from}&to=${to}`;
const of = (r, model) => r.json.models.find((x) => x.model === model);

test('агент: список как на сайте, без номеров и клиентов, со своей ссылкой и бронью', async () => {
  const r = await free('agent', `cab=1&${dates}`);
  assert.equal(r.status, 200);
  assert.equal(r.json.days, 4);
  const a = of(r, 'Test Scoot A');
  assert.deepEqual([a.type, a.free, a.count, a.total, a.perDay, a.deposit], ['scooter', 2, 3, 1200, 300, 3000], 'цена самой дешёвой свободной, не занятой 6703');
  assert.equal(a.vehicleId, a2.id, 'бронь — на ту машину, чья цена показана');
  assert.ok(!r.text.includes('plates') && !/670[1-7]/.test(r.text), 'госномеров нет');
  assert.ok(!r.text.includes('Secret'), 'чужих клиентов нет');
  assert.equal(r.json.link, m.sourceLinks(m.sourceById(src)).site);
  assert.ok(r.json.link);
  assert.equal(of(r, 'Test Car E'), undefined, 'нет в Автопрокате — агенту не предлагаем, как и на сайте');
  // Модель без цены — видна, «цена по запросу»
  assert.deepEqual([of(r, 'Test Moto D').free, of(r, 'Test Moto D').total], [1, null]);

  // Свободные и занятые — ровно как на сайте, по каждому виду
  for (const type of ['car', 'scooter', 'motorcycle']) {
    const site = await findAvailableModels(type, from, to);
    const mine = r.json.models.filter((x) => x.type === type && x.free);
    assert.deepEqual(mine.map((x) => [x.model, x.free, x.total]).sort(), site.map((x) => [x.model, x.freePlates.length, x.price?.total || null]).sort(), type);
    const busy = await busyModels(type, from, to, new Set(site.map((x) => x.model)));
    assert.deepEqual(r.json.models.filter((x) => x.type === type && !x.free).map((x) => [x.model, x.freeFrom]).sort(), busy.map((x) => [x.model, x.freeFrom]).sort(), type);
  }
});

test('занятые: с какого дня освободится и цена', async () => {
  const r = await free('agent', `cab=1&${dates}`);
  const busy = of(r, 'Test Scoot B');
  assert.deepEqual([busy.free, busy.total, busy.vehicleId], [0, 2400, undefined]);
  assert.ok(busy.freeFrom > from && busy.freeFrom <= to, busy.freeFrom);
  assert.ok(of(r, 'Test Car C').freeFrom > to, 'ремонт дольше срока — свободна после него');
});

test('сотрудник в «Прайсе»: номера свободных машин, дешёвая первой, и карточки без Автопроката', async () => {
  const r = await free('manager', dates);
  const a = of(r, 'Test Scoot A');
  assert.deepEqual(a.plates, [{ id: a2.id, plate: '6702' }, { id: a1.id, plate: '6701' }]);
  assert.equal(a.vehicleId, a2.id);
  assert.deepEqual(of(r, 'Test Car E').plates, [{ id: hidden.id, plate: '6707' }]);
  assert.deepEqual(of(r, 'Test Scoot B').plates, []);
  assert.equal(r.json.link, null);
});

test('финансист видит номера, но не бронирует; без «Прайса» и «Парка» — 403', async () => {
  const r = await free('finance', dates);
  assert.equal(r.status, 200);
  assert.ok(of(r, 'Test Scoot A').plates.length === 2);
  assert.ok(!r.text.includes('vehicleId'));
  const role = access.saveRole({ name: 'Test Empty', perms: { requests: 'view' } }, 'test');
  access.saveStaff({ name: 'Test Empty', email: 'empty767@test.dev', roleId: role.id ?? role }, 'test', opts);
  assert.equal((await free('empty', dates)).status, 403);
});

test('агент в «Прайсе» — тоже без номеров; просмотр кабинета админом: ссылка агента, без брони', async () => {
  const own = await free('agent', dates);
  assert.ok(!own.text.includes('plates') && own.json.link);
  const view = await free('boss', `cab=1&source=${src}&${dates}`);
  assert.equal(view.status, 200);
  assert.equal(view.json.link, own.json.link);
  assert.ok(!view.text.includes('plates') && !view.text.includes('vehicleId'));
  // Чужой источник агент подставить не может: просмотр — только с правом «Маркетинг» или «Доступы»
  const other = m.saveSource({ name: 'Test Other Desk', kind: 'agent', code: 'otherdesk767' });
  assert.equal((await free('agent', `cab=1&source=${other}&${dates}`)).json.link, own.json.link);
  assert.equal((await free('manager', `cab=1&${dates}`)).status, 403, 'кабинета нет');
});

test('даты: возврат позже выдачи, не в прошлом, не дольше года', async () => {
  for (const [q, code] of [[`from=${to}&to=${from}`, 'bad_dates'], [`from=${from}&to=${from}`, 'bad_dates'], ['from=2026-02-31&to=2026-03-05', 'bad_dates'], ['', 'bad_dates'],
    [`from=${day(-2)}&to=${day(2)}`, 'date_past'], [`from=${from}&to=${day(500)}`, 'too_long']]) {
    const r = await free('manager', q);
    assert.deepEqual([r.status, r.json.error], [400, code], q);
  }
});
