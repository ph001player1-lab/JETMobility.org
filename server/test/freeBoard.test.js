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
const { addStatusEvent, invalidateStatuses, freeOnDates } = await import('../src/vehicleStatus.js');
const { saveVehicle, setRepair } = await import('../src/fleetStore.js');
const { findAvailableModels, busyModels, getFleet, invalidateFleet, comboGrid } = await import('../src/fleet.js');
const { comboPlan } = await import('../src/combo.js');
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
const hasUnits = (text) => /"(plate|id)":/.test(text);
const addDay = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const of = (r, model) => r.json.models.find((x) => x.model === model);

test('агент: список как на сайте, без номеров и клиентов, со своей ссылкой и бронью', async () => {
  const r = await free('agent', `cab=1&${dates}`);
  assert.equal(r.status, 200);
  assert.equal(r.json.days, 4);
  const a = of(r, 'Test Scoot A');
  assert.deepEqual([a.type, a.free, a.count, a.total, a.perDay, a.deposit], ['scooter', 2, 3, 1200, 300, 3000], 'цена самой дешёвой свободной, не занятой 6703');
  assert.equal(a.vehicleId, a2.id, 'бронь — на ту машину, чья цена показана');
  assert.ok(!hasUnits(r.text) && !/670[1-7]/.test(r.text), 'госномеров нет');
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
  assert.deepEqual(a.units.map((u) => [u.plate, u.id, u.free]), [['6702', a2.id, true], ['6701', a1.id, true], ['6703', a3.id, false]]);
  assert.equal(a.vehicleId, a2.id);
  assert.deepEqual(of(r, 'Test Car E').units, [{ free: true, spans: [], id: hidden.id, plate: '6707' }]);
  assert.deepEqual(of(r, 'Test Scoot B').units.map((u) => [u.plate, u.free]), [['6704', false]]);
  assert.equal(r.json.link, null);
});

test('финансист видит номера, но не бронирует; без «Прайса» и «Парка» — 403', async () => {
  const r = await free('finance', dates);
  assert.equal(r.status, 200);
  assert.equal(of(r, 'Test Scoot A').units.filter((u) => u.free && u.plate).length, 2);
  assert.ok(!r.text.includes('vehicleId'));
  const role = access.saveRole({ name: 'Test Empty', perms: { requests: 'view' } }, 'test');
  access.saveStaff({ name: 'Test Empty', email: 'empty767@test.dev', roleId: role.id ?? role }, 'test', opts);
  assert.equal((await free('empty', dates)).status, 403);
});

test('агент в «Прайсе» — тоже без номеров; просмотр кабинета админом: ссылка агента, без брони', async () => {
  const own = await free('agent', dates);
  assert.ok(!hasUnits(own.text) && own.json.link);
  const view = await free('boss', `cab=1&source=${src}&${dates}`);
  assert.equal(view.status, 200);
  assert.equal(view.json.link, own.json.link);
  assert.ok(!hasUnits(view.text) && !view.text.includes('vehicleId'));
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

test('календарь: неделя до и после, не раньше сегодня; занятые дни — по тому же правилу, что «свободна»', async () => {
  const r = await free('manager', dates);
  assert.deepEqual(r.json.window, { from: day(0), to: day(15) }, 'до выдачи 5 дней — календарь с сегодняшнего');
  assert.deepEqual((await free('manager', `from=${day(20)}&to=${day(23)}`)).json.window, { from: day(13), to: day(30) });
  const { carByPlate } = await comboGrid(from, to, { staff: true });
  const cars = new Map([...carByPlate.values()].map((c) => [c.plate, c]));
  let checked = 0;
  for (const m1 of r.json.models) {
    for (const u of m1.units) {
      const busy = new Set(u.spans.flatMap(([, a, z]) => Array.from({ length: z - a + 1 }, (_, i) => a + i)));
      for (let i = 0; i <= 15; i += 1) {
        assert.equal(freeOnDates(cars.get(u.plate), day(i), day(i)), !busy.has(i), `${u.plate}, день ${i}`);
        checked += 1;
      }
      assert.equal(u.free, ![5, 6, 7, 8].some((i) => busy.has(i)), u.plate);
    }
  }
  assert.equal(checked, 7 * 16);
  // Сотрудник видит, чем занята: аренда до 6-го дня, ремонт до 12-го
  assert.deepEqual(of(r, 'Test Scoot B').units[0].spans.map(([k, a]) => [k, a]), [['rent', 0]]);
  assert.deepEqual(of(r, 'Test Car C').units[0].spans.map(([k, a]) => [k, a]), [['service', 0]]);
});

test('агент и гость видят в календаре только «занята», соседние аренды — одним отрезком', async () => {
  const r = await free('agent', `cab=1&${dates}`);
  const kinds = new Set(r.json.models.flatMap((x) => x.units.flatMap((u) => u.spans.map(([k]) => k))));
  assert.deepEqual([...kinds], ['busy']);
  assert.ok(!/"(rent|reserve|service)"/.test(r.text));
  assert.equal(of(r, 'Test Scoot A').units.length, 3, 'сколько машин у модели — видно, какие именно — нет');
});

test('занятая модель: ближайшие даты того же срока и комбо — как на сайте', async () => {
  const r = await free('manager', dates);
  const busy = of(r, 'Test Scoot B');
  assert.equal(busy.near.shift, Math.round((Date.parse(busy.near.from) - Date.parse(from)) / DAY));
  assert.equal(addDay(busy.near.from, 3), busy.near.to, 'срок тот же');
  const moved = await free('manager', `from=${busy.near.from}&to=${busy.near.to}`);
  assert.equal(of(moved, 'Test Scoot B').free, 1, 'нажали на эти даты — модель свободна');
  assert.equal(of(await free('manager', `from=${addDay(busy.near.from, -1)}&to=${addDay(busy.near.to, -1)}`), 'Test Scoot B').free, 0, 'днём раньше — ещё занята');
  assert.equal(of(r, 'Test Scoot A').near, undefined, 'у свободной искать нечего');
  assert.equal(of(r, 'Test Car C').near, null, 'ремонт дольше, чем на неделю вперёд, — ближайших дат нет');

  const site = await comboPlan('Test Scoot B', from, to, { vehicleType: 'scooter', staff: true });
  assert.ok(site, 'на эти даты комбо есть');
  assert.deepEqual([busy.combo.total, busy.combo.deposit, busy.combo.wantedDays], [site.total, site.deposit, site.wantedDays]);
  assert.deepEqual(busy.combo.segments.map((x) => [x.from, x.to, x.plate]), site.segments.map((x) => [x.from, x.to, x.plate]));
  assert.ok(busy.combo.segments.every((x) => Number.isInteger(x.vehicleId)), 'у кого есть бронь — комбо бронируется сразу');
  // Агент: то же комбо, без номеров; без права брони — без машин
  const agent = of(await free('agent', `cab=1&${dates}`), 'Test Scoot B').combo;
  assert.equal(agent.total, site.total);
  assert.ok(agent.segments.every((x) => !('plate' in x) && Number.isInteger(x.vehicleId)));
  for (const [who, q] of [['finance', dates], ['boss', `cab=1&source=${src}&${dates}`]]) {
    assert.ok(of(await free(who, q), 'Test Scoot B').combo.segments.every((x) => !('vehicleId' in x)), who);
  }
  // Комбо — от трёх дней
  assert.equal(of(await free('manager', `from=${from}&to=${day(6)}`), 'Test Scoot B').combo, null);
});

test('даты в двух сезонах: каждый день по своей цене, отрезки — как в калькуляторе сайта', async () => {
  const { quoteDetail } = await import('../src/pricing.js');
  const edge = day(22);
  const md = (iso) => iso.slice(5);
  // Один сезон кончается на 21-й день, с 22-го — другой, дешевле
  db.raw.prepare('UPDATE price_seasons SET periods = ? WHERE id = ?').run(JSON.stringify([{ from: md(addDay(edge, 200)), to: md(addDay(edge, -1)) }]), season);
  const low = Number(db.raw.prepare(`INSERT INTO price_seasons (name, color, sort, verified, periods) VALUES ('Quiet', '#123456', 1, 1, ?)`)
    .run(JSON.stringify([{ from: md(edge), to: md(addDay(edge, 199)) }])).lastInsertRowid);
  db.raw.prepare(`INSERT INTO price_rates (season_id, scope, key, model, tiers, deposit) VALUES (?, 'plate', '6702', NULL, ?, 1000)`).run(low, JSON.stringify([300, 200, 150, 120, 100]));
  db.raw.prepare(`INSERT INTO price_rates (season_id, scope, key, model, tiers, deposit) VALUES (?, 'plate', '6704', NULL, ?, 1000)`).run(low, JSON.stringify([600, 500, 400, 300, 200]));
  invalidateFleet();
  await getFleet();
  const [a, b2] = [day(20), day(25)];
  const r = await free('manager', `from=${a}&to=${b2}`);
  assert.deepEqual(r.json.seasons.map((x) => [x.name, x.from, x.to]), [['Year', a, day(21)], ['Quiet', edge, b2]]);
  assert.equal(r.json.seasons[1].color, '#123456');
  const x = of(r, 'Test Scoot A');
  assert.deepEqual(x.parts.map((p) => [p.season, p.from, p.to, p.days, p.price, p.sum]), [['Year', a, day(21), 2, 300, 600], ['Quiet', edge, b2, 4, 200, 800]]);
  assert.deepEqual([x.total, x.deposit], [1400, 3000], 'сумма — по дням, залог — по дню выдачи');
  const { pricing } = await getFleet();
  assert.deepEqual(x.parts.map((p) => p.sum), quoteDetail(pricing, '6702', a, b2).parts.map((p) => p.sum));
  assert.ok(!/seasonId/.test(r.text));
  // Агент — то же самое; даты внутри одного сезона — без отрезков
  assert.deepEqual(of(await free('agent', `cab=1&from=${a}&to=${b2}`), 'Test Scoot A').parts, x.parts);
  const one = await free('manager', `from=${day(8)}&to=${day(12)}`);
  assert.equal(one.json.seasons.length, 1);
  assert.equal(of(one, 'Test Scoot A').parts, null);
});
