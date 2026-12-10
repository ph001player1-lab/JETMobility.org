// Карточка аренды и дата возврата в Автопрокате (WS). В WS продлили, в портал продление не внесли:
// ещё не проверили — в карточке не «Срок аренды прошёл», а «внесите продление»; «Верно: Автопрокат» —
// срок карточки до даты из WS, строка «продлён (проверено)»; «Верно: портал» — просрочка остаётся.
// Данные выдуманные; даты — от текущего дня (карточки и статус считаются «сейчас»)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/db.js');
await import('../src/opsRegistry.js');
const { addStatusEvent, addCheck, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { getFleet, portalSnapshotNow, invalidateFleet } = await import('../src/fleet.js');
const { dealsOfVehicle, invalidateDeals } = await import('../src/deals.js');
const { bangkokDay } = await import('../src/util.js');

const boss = { email: 'boss@test', name: 'Boss', role: 'admin' };
const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString();
const today = bangkokDay(Date.now());
const dayAt = (offset, hm) => Date.parse(`${today}T${hm}:00+07:00`) + offset * DAY;
const dayIso = (offset) => bangkokDay(dayAt(offset, '12:00'));

const plates = ['7301', '7302', '7303'];
const units = plates.map((plate) => ({ ...saveVehicle({ plate, type: 'car', brand: 'Test', model: `Car ${plate}`, clientModel: `Test ${plate}` }, 'boss@test'), status: 'Free' }));
// Аренда в портале: выдали 3 дня назад, до вчера. В Автопрокате — до завтра 16:00
for (const u of units) addStatusEvent(u, { kind: 'rent', to: dayIso(-1), clientName: 'Test Client' }, boss, dayAt(-3, '16:00'));
const now = Date.now();
_setWsSnapshot({ updatedAt: iso(now), windowFrom: iso(now - 20 * DAY), windowTo: iso(now + 30 * DAY),
  cars: plates.map((plate) => ({ id: `w${plate}`, plate, model: 'Test', status: 'rent', segments: [{ kind: 'rent', from: iso(dayAt(-3, '16:00')), to: iso(dayAt(1, '16:00')) }] })) });
invalidateFleet();
await getFleet();

const fresh = () => { invalidateStatuses(); invalidateDeals(); };
const carOf = (plate) => { fresh(); return portalSnapshotNow().cars.find((c) => c.plate === plate); };
const rentCard = (u) => { fresh(); return dealsOfVehicle(u.id, { now: Date.now() }).cards.find((c) => c.kind === 'rent'); };

test('в Автопрокате продлили, ещё не проверили: не просрочка, «внесите продление»', () => {
  const car = carOf('7301');
  assert.equal(car.dateCheck?.kind, 'ws_longer');
  assert.equal(car.dateCheck.wsEnd, iso(dayAt(1, '16:00')), 'конец аренды в WS — в данных проверки');
  const c = rentCard(units[0]);
  assert.equal(c.overdueDays, 0, 'не «Срок аренды прошёл»');
  assert.equal(c.state, 'active');
  assert.equal(c.until, dayIso(-1), 'срок в портале — пока не проверили, как был');
  assert.ok(!c.problems.some((p) => p.code === 'overdue'));
  const p = c.problems.find((x) => x.code === 'ws_extended');
  assert.equal(p?.level, 'warn');
  assert.equal(p.checked, false);
  assert.equal(p.until, dayIso(1));
  assert.deepEqual(c.wsExtended, { until: dayIso(1), portalUntil: dayIso(-1), checked: false });
});

test('«Верно: Автопрокат» — срок карточки до даты из WS, строка «продлён (проверено)»', () => {
  addCheck(carOf('7302'), 'ws', boss);
  const c = rentCard(units[1]);
  assert.equal(c.overdueDays, 0);
  assert.equal(c.state, 'active');
  assert.equal(c.until, dayIso(1));
  assert.equal(c.planEnd, iso(dayAt(1, '16:00')));
  const p = c.problems.find((x) => x.code === 'ws_extended');
  assert.equal(p?.level, 'info', 'не ошибка — в «ошибок: N» не считается');
  assert.equal(p.checked, true);
  assert.equal(p.portalUntil, dayIso(-1));
  assert.ok(Date.parse(c.span.to) >= dayAt(2, '00:00'), 'в ленте аренда — до дня из WS');
});

test('«Верно: портал» — просрочка остаётся, строки про Автопрокат нет', () => {
  addCheck(carOf('7303'), 'portal', boss);
  const c = rentCard(units[2]);
  assert.ok(c.overdueDays >= 1);
  assert.equal(c.state, 'overdue');
  assert.ok(c.problems.some((p) => p.code === 'overdue'));
  assert.ok(!c.problems.some((p) => p.code === 'ws_extended'));
  assert.equal(c.wsExtended, null);
});
