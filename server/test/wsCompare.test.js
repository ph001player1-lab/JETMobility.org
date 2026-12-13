// «🔄 Ждём Автопрокат»: портал проверен, Автопрокат ещё не исправили — строка «тихая» (не в ⚠, не в счётчике
// «Обзора», не в Игре). Галочка «Не сверять с Автопрокатом»: статусы и календарь только из портала, проверок нет,
// связь с Автопрокатом — не ошибка; сняли — всё вернулось. Данные выдуманные
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/db.js');
await import('../src/opsRegistry.js');
const { addStatusEvent, addCheck, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { _setWsSnapshot, wsCompareOn, getWsSnapshot, getWsSnapshotRaw } = await import('../src/ws/sync.js');
const { collectProblems, overviewCounts } = await import('../src/dashboard.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { getPortalSnapshot, invalidateFleet, wsOnlyPlan } = await import('../src/fleet.js');
const { wsSettingsRoute } = await import('../src/wsSettings.js');

const boss = { email: 'boss@test', name: 'Test Boss', role: 'admin' };
const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString();
const day = (ms) => new Date(ms + 7 * 3600e3).toISOString().slice(0, 10);
const now = Date.now();

const v = saveVehicle({ plate: '9801', type: 'scooter', brand: 'Test', model: 'Bike', clientModel: 'Test Bike' }, 'boss@test');
saveVehicle({ plate: '9802', type: 'scooter', brand: 'Test', model: 'Bike Two', clientModel: 'Test Bike Two' }, 'boss@test');
invalidateFleet();
// Портал: аренда до завтра; Автопрокат: та же аренда до послезавтра + бронь 9802, которой нет в портале
addStatusEvent({ id: v.id, plate: v.plate, model: 'Test Bike', status: 'Free' }, { kind: 'rent', to: day(now + DAY) }, boss, now - 2 * DAY);
_setWsSnapshot({
  updatedAt: iso(now), windowFrom: iso(now - 20 * DAY), windowTo: iso(now + 30 * DAY),
  cars: [
    { id: 'w1', plate: '9801', model: 'Test Bike', status: 'rent', segments: [{ kind: 'rent', from: iso(now - 2 * DAY), to: iso(now + 2 * DAY) }] },
    { id: 'w2', plate: '9802', model: 'Test Bike Two', status: 'free', segments: [{ kind: 'reserve', from: iso(now + 5 * DAY), to: iso(now + 8 * DAY) }] }
  ]
});
const fresh = async () => { invalidateStatuses(); invalidateFleet(); return getPortalSnapshot(); };
const car = (snap, plate) => snap.cars.find((c) => c.plate === plate);
const fakeRes = () => { const r = { status: 0, body: null, writeHead(s) { this.status = s; }, setHeader() {}, end(b) { this.body = JSON.parse(b); } }; return r; };
const jsonReq = (method, body) => { const r = Readable.from([Buffer.from(JSON.stringify(body || {}))]); r.method = method; r.headers = { 'content-type': 'application/json' }; return r; };

test('портал проверен, Автопрокат отстаёт — строка «🔄 ждём Автопрокат», тихая: не в счётчике', async () => {
  const snap = await fresh();
  const c = car(snap, '9801');
  assert.equal(c.needsCheck, true, 'сначала — проверка');
  addCheck(c, 'portal', boss);
  const after = car(await fresh(), '9801');
  assert.equal(after.needsCheck, false);
  assert.equal(after.wsMismatch, true);
  const problems = await collectProblems(now, 'ru');
  const wait = problems.filter((p) => p.code === 'ws_wait');
  assert.equal(wait.length, 1);
  assert.equal(wait[0].quiet, true);
  assert.equal(wait[0].category, 'sales');
  assert.match(wait[0].title, /9801.*ждём Автопрокат/);
  assert.match(wait[0].detail, /Портал \(проверено\)/);
  const counted = overviewCounts(problems);
  assert.deepEqual(counted, overviewCounts(problems.filter((p) => !p.quiet)), 'тихие строки не считаются');
});

test('бронь только в Автопрокате — видна в плане машины и в счётчике «Есть только в Автопрокате»', async () => {
  const c2 = car(await fresh(), '9802');
  assert.ok((c2.plan || []).some((p) => p.src === 'ws' && p.kind === 'reserve'));
  const only = await wsOnlyPlan(getWsSnapshotRaw());
  assert.ok(only.some((x) => x.plate === '9802' && x.kind === 'reserve'));
});

test('«Не сверять с Автопрокатом»: только владелец и админ; сверки, блок ожидания и ошибки связи пропадают; сняли — вернулось', async () => {
  const manager = { email: 'm@test', name: 'Test Manager', role: 'manager' };
  await assert.rejects(wsSettingsRoute(manager, jsonReq('GET'), fakeRes()), /owner_or_admin/);
  const res = fakeRes();
  await wsSettingsRoute(boss, jsonReq('POST', { compare: false }), res);
  assert.equal(res.status, 200);
  assert.equal(res.body.compare, false);
  assert.equal(res.body.changedBy, 'Test Boss');
  assert.equal(res.body.onlyWs.n >= 1, true, 'счётчик считается и при выключенной сверке');
  assert.equal(wsCompareOn(), false);
  assert.equal(getWsSnapshot(), null);
  assert.ok(getWsSnapshotRaw(), 'данные Автопроката не удалены');

  const snap = await fresh();
  const c2 = car(snap, '9802');
  assert.ok(!(c2.plan || []).some((p) => p.src === 'ws'), 'брони только из Автопроката не показываем');
  assert.ok(!c2.segments.some((s) => s.ws), 'в календаре нет отрезков Автопроката');
  const problems = await collectProblems(now, 'ru');
  assert.equal(problems.filter((p) => ['ws_wait', 'needs_check', 'booking_dates', 'ws_extended'].includes(p.code)).length, 0);
  assert.ok(!problems.some((p) => /^ws(Off|NoData|Stale|LastFailed)$/.test(p.code || '')), 'связь с Автопрокатом — не ошибка');

  const back = fakeRes();
  await wsSettingsRoute(boss, jsonReq('POST', { compare: true }), back);
  assert.equal(back.body.compare, true);
  await fresh();
  assert.equal((await collectProblems(now, 'ru')).filter((p) => p.code === 'ws_wait').length, 1, 'сняли галочку — всё вернулось');
  await assert.rejects(wsSettingsRoute(boss, jsonReq('POST', { compare: 'off' }), fakeRes()), /bad_compare/);
});
