// «Финансы» → «Сверка аренд»: сколько аренды месяца должны были принести и сколько записано.
// Нет договора и денег — 🔴 с пометкой «договора нет» и суммой по тарифу; оплачено — 🟢; идёт — 🟠;
// «Бесплатно» от менеджера ждёт владельца или админа; деньги без машины привязываются к аренде;
// аренда только в Автопрокате — тоже строка. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const { addStatusEvent, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const recon = await import('../src/rentRecon.js');

const boss = { email: 'boss@test', name: 'Boss', role: 'admin' };
const manager = { email: 'man@test', name: 'Manager', role: 'manager' };
const finance = { email: 'fin@test', name: 'Finance', role: 'finance' };
const courier = { email: 'cour@test', name: 'Courier', role: 'courier' };
const at = (day, hm = '10:00') => Date.parse(`${day}T${hm}:00+07:00`);
const iso = (ms) => new Date(ms).toISOString();
const NOW = at('2026-12-10', '12:00');

db.setSetting('fx_rates', JSON.stringify({ fetchedAt: new Date().toISOString(), rates: { THB: 1, USD: 33, EUR: 36 } }));
// Прайс: один сезон на весь год, 1000 ฿ в сутки (дольше — дешевле)
const season = Number(db.raw.prepare(`INSERT INTO price_seasons (name, sort, verified, periods) VALUES ('Year', 0, 1, ?)`)
  .run(JSON.stringify([{ from: '01-01', to: '12-31' }])).lastInsertRowid);
for (const plate of ['8101', '8102', '8103', '8104', '8105', '8106']) {
  db.raw.prepare(`INSERT INTO price_rates (season_id, scope, key, model, tiers, deposit) VALUES (?, 'plate', ?, NULL, ?, 3000)`)
    .run(season, plate, JSON.stringify([1000, 900, 800, 700, 600]));
}
const car = (plate) => ({ ...saveVehicle({ plate, type: 'car', brand: 'Test', model: `Car ${plate}`, clientModel: `Test ${plate}` }, 'boss@test'), status: 'Free' });
// 8106 — только для Автопроката (аренды в портале нет)
const [a, b, c, d, e] = ['8101', '8102', '8103', '8104', '8105', '8106'].map(car);

/** Аренда в портале: выдача from, возврат back (null — идёт до until) */
function rent(v, from, until, back = null) {
  addStatusEvent(v, { kind: 'rent', to: until, clientName: 'Test Client' }, boss, from);
  if (back) addStatusEvent(v, { kind: 'free' }, boss, back);
  invalidateStatuses();
}
function move(atMs, kind, category, thb, plate = null) {
  return Number(db.raw.prepare(`INSERT INTO cash_moves (at, dir, kind, category, amount, currency, thb, method, plate, by_email, by_name)
    VALUES (?, 'in', ?, ?, ?, 'THB', ?, 'cash', ?, 'man@test', 'Manager')`).run(iso(atMs), kind, category, thb, thb, plate).lastInsertRowid);
}

rent(a, at('2026-11-03'), '2026-11-05', at('2026-11-05'));
rent(b, at('2026-11-10'), '2026-11-12', at('2026-11-12'));
move(at('2026-11-10', '10:05'), 'issue', 'rent', 3000, '8102');
move(at('2026-11-10', '10:06'), 'issue', 'deposit', 3000, '8102');
rent(c, at('2026-11-28'), '2026-12-15');
rent(d, at('2026-11-15'), '2026-11-16', at('2026-11-16'));
rent(e, at('2026-11-20'), '2026-11-21', at('2026-11-21'));
// Деньги без машины (госномера нет) — 2000 ฿ за аренду
const loose = move(at('2026-11-20', '11:00'), 'issue', 'rent', 2000);
// Автопрокат: f в аренде 05–07.11, в портале этой аренды нет
_setWsSnapshot({ updatedAt: iso(NOW), windowFrom: iso(at('2026-11-01')), windowTo: iso(NOW + 30 * 86400000),
  cars: [{ id: 'w8106', plate: '8106', model: 'Test', status: 'free', segments: [{ kind: 'rent', from: iso(at('2026-11-05')), to: iso(at('2026-11-07')) }] }] });

const rowOf = (data, plate) => data.rows.find((r) => r.plate === plate);
const get = async () => { recon.invalidateRentRecon(); return recon.rentRecon('2026-11', NOW); };

const mk = () => { const r = { status: 0, body: null, writeHead(s) { r.status = s; return r; }, setHeader() {}, end(x) { r.body = x ? JSON.parse(String(x)) : null; } }; return r; };
const req = (body) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { headers: { 'content-type': 'application/json' } });
async function call(route, staff, body) {
  const res = mk();
  try { await route(staff, req(body), res); } catch (err) { return { status: err.status, code: err.code || err.message }; }
  return res;
}

test('аренда без договора и денег закончилась: 🔴, сумма по тарифу, пометка «договора нет»', async () => {
  const r = rowOf(await get(), '8101');
  assert.ok(r, 'аренда есть в сверке');
  assert.equal(r.status, 'none');
  assert.equal(r.expected.src, 'tariff');
  assert.equal(r.expected.price, 'no_contract', 'видно, что договора нет');
  assert.equal(r.expected.thb, 2700, '3 дня по цене от 3 суток — 900 ฿ (с дня выдачи по день возврата, как в договоре)');
  assert.equal(r.received, 0);
});

test('деньги в кассе по этой машине за аренду — 🟢; залог не считается оплатой', async () => {
  const r = rowOf(await get(), '8102');
  assert.equal(r.received, 3000, 'залог 3000 не прибавился');
  assert.equal(r.status, 'paid');
});

test('аренда идёт, денег пока нет — 🟠 «оплатят при возврате», не 🔴', async () => {
  const r = rowOf(await get(), '8103');
  assert.equal(r.open, true);
  assert.equal(r.status, 'part');
});

test('аренда только в Автопрокате — строка с тарифом, без денег 🔴', async () => {
  const r = rowOf(await get(), '8106');
  assert.ok(r?.wsOnly, 'аренда из Автопроката');
  assert.equal(r.key, 'ws:8106:2026-11-05');
  assert.equal(r.status, 'none');
  assert.equal(r.expected.src, 'tariff');
});

test('итоги месяца считают аренды и недостачу', async () => {
  const data = await get();
  assert.equal(data.totals.rentals, 6);
  assert.ok(data.totals.none >= 3);
  assert.ok(data.totals.missing >= 3000);
  assert.equal(data.totals.loose, 1, 'одни деньги без машины');
});

test('«Бесплатно» от менеджера ждёт подтверждения; подтвердил админ — ⚪', async () => {
  const key = rowOf(await get(), '8104').key;
  assert.equal((await call(recon.rentFreeRoute, courier, { key, reason: 'friend' })).status, 403, 'курьер не ставит');
  assert.equal((await call(recon.rentFreeRoute, manager, { key, reason: 'other' })).code, 'need_comment', '«другое» — с комментарием');
  assert.equal((await call(recon.rentFreeRoute, manager, { key, reason: 'friend', comment: 'test' })).status, 200);
  let r = rowOf(await get(), '8104');
  assert.equal(r.free.approved, false);
  assert.equal(r.status, 'none', 'до подтверждения статус прежний');
  assert.equal((await get()).totals.pending, 1);
  assert.equal((await call(recon.rentFreeApproveRoute, manager, { key })).status, 403, 'менеджер не подтверждает');
  assert.equal((await call(recon.rentFreeApproveRoute, boss, { key })).status, 200);
  r = rowOf(await get(), '8104');
  assert.equal(r.status, 'free');
  assert.equal((await call(recon.rentFreeRoute, manager, { key, reason: 'partner' })).code, 'already_free', 'подтверждённое менеджер не меняет');
  assert.equal(recon.freeRights(manager, r.free).canRemove, false, 'подтверждённое снимает только владелец или админ');
  assert.equal(recon.freeRights(boss, r.free).canRemove, true);
});

test('свою неподтверждённую отметку автор снимает сам; чужую — нет', async () => {
  const key = rowOf(await get(), '8101').key;
  assert.equal((await call(recon.rentFreeRoute, finance, { key, reason: 'test_drive' })).status, 200);
  assert.equal((await call(recon.rentFreeRemoveRoute, manager, { key })).status, 403);
  assert.equal((await call(recon.rentFreeRemoveRoute, finance, { key })).status, 200);
  assert.equal(rowOf(await get(), '8101').free, null);
});

test('админ ставит «Бесплатно» сразу, без подтверждения', async () => {
  const key = rowOf(await get(), '8106').key;
  const res = await call(recon.rentFreeRoute, boss, { key, reason: 'own' });
  assert.equal(res.body.approved, true);
  assert.equal(rowOf(await get(), '8106').status, 'free');
});

test('деньги без машины привязали к аренде — она 🟢; отвязали — снова без денег', async () => {
  const key = rowOf(await get(), '8105').key;
  assert.equal(rowOf(await get(), '8105').status, 'none');
  assert.equal((await call(recon.rentLinkRoute, manager, { payKey: `m${loose}`, rentalKey: key })).status, 403, 'привязывает тот, кто видит «Финансы»');
  assert.equal((await call(recon.rentLinkRoute, finance, { payKey: `m${loose}`, rentalKey: key })).status, 200);
  let data = await get();
  assert.equal(rowOf(data, '8105').received, 2000);
  assert.equal(rowOf(data, '8105').status, 'paid');
  assert.equal(data.loose[0].linkedTo, key);
  assert.equal(data.totals.loose, 0);
  assert.equal((await call(recon.rentLinkRoute, finance, { payKey: `m${loose}`, rentalKey: '' })).status, 200);
  data = await get();
  assert.equal(rowOf(data, '8105').received, 0);
  assert.equal(data.totals.loose, 1);
});

test('сверка открыта только тем, кто видит «Финансы»', async () => {
  const url = new URL('http://x/api/staff/finance/rent-recon?month=2026-11');
  const res = mk();
  await assert.rejects(recon.rentReconRoute(manager, req({}), res, url), (err) => err.status === 403);
  const ok = mk();
  await recon.rentReconRoute(finance, req({}), ok, url);
  assert.equal(ok.status, 200);
  assert.ok(ok.body.rows.every((r) => 'canFree' in r && 'canApprove' in r));
  assert.equal(ok.body.boss, false);
});

test('сверка аренды в карточке: пометка «договора нет» и права', async () => {
  const id = rowOf(await get(), '8105').id;
  const r = await recon.rentReconOfDeal(id, NOW);
  assert.equal(r.expected.price, 'no_contract');
  assert.equal(r.expected.thb, 2000);
});
