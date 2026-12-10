// Карточка брони («Брони · аренды · сервис») и даты брони в Автопрокате (WS): в WS другие дни — строка
// «Даты брони разные» и данные для кнопок; «Верно: портал» — серая строка «проверено»; ремонт с датой «до»
// на дни брони — ошибка в карточке брони. Данные выдуманные; даты — от текущего дня
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/db.js');
await import('../src/opsRegistry.js');
const { addStatusEvent, addBookingCheck, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { saveVehicle, setRepair } = await import('../src/fleetStore.js');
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

const make = (plate) => ({ ...saveVehicle({ plate, type: 'car', brand: 'Test', model: `Car ${plate}`, clientModel: `Test ${plate}` }, 'boss@test'), status: 'Free' });
const a = make('7401');
const b = make('7402');
// Бронь в портале: через 8–12 дней; в Автопрокате у 7401 — через 10–16 дней (дни другие)
addStatusEvent(a, { kind: 'reserve', from: dayIso(8), to: dayIso(12), clientName: 'Test Client' }, boss, Date.now() - 3600000);
// 7402: в ремонте до через 5 дней, бронь через 3–7 дней — пересекаются
addStatusEvent(b, { kind: 'reserve', from: dayIso(3), to: dayIso(7), clientName: 'Test Client' }, boss, Date.now() - 3600000);
setRepair(b.id, 'in_repair', 'boss@test', dayIso(5));
const now = Date.now();
_setWsSnapshot({ updatedAt: iso(now), windowFrom: iso(now - 20 * DAY), windowTo: iso(now + 30 * DAY),
  cars: [{ id: 'w7401', plate: '7401', model: 'Test', status: 'free', segments: [{ kind: 'reserve', from: iso(dayAt(10, '16:00')), to: iso(dayAt(16, '16:00')) }] }] });
invalidateFleet();
await getFleet();

const fresh = () => { invalidateStatuses(); invalidateDeals(); invalidateFleet(); };
const carOf = (plate) => { fresh(); return portalSnapshotNow().cars.find((c) => c.plate === plate); };
const bookingCard = (u) => { fresh(); return dealsOfVehicle(u.id, { now: Date.now() }).cards.find((c) => c.kind === 'booking'); };

test('в Автопрокате другие дни брони — в карточке брони «Даты брони разные» и подпись для «Верно: портал»', async () => {
  await getFleet();
  const car = carOf('7401');
  assert.equal(car.bookingChecks.length, 1);
  const c = bookingCard(a);
  const p = c.problems.find((x) => x.code === 'ws_dates');
  assert.equal(p?.level, 'warn');
  assert.equal(p.from, dayIso(8));
  assert.equal(p.wsFrom, dayIso(10));
  assert.equal(p.wsTo, dayIso(16));
  assert.equal(c.wsDates.sig, car.bookingChecks[0].sig);
  assert.equal(c.wsDates.checked, null);
});

test('«Верно: портал» — строка «проверено», не ошибка', async () => {
  await getFleet();
  addBookingCheck(carOf('7401'), carOf('7401').bookingChecks[0].sig, boss);
  await getFleet();
  const c = bookingCard(a);
  const p = c.problems.find((x) => x.code === 'ws_dates');
  assert.equal(p.level, 'info');
  assert.equal(p.checked.by, 'Boss');
});

test('ремонт до даты на дни брони — ошибка в карточке брони', async () => {
  await getFleet();
  const car = carOf('7402');
  assert.equal(car.repair?.until, dayIso(5));
  const c = bookingCard(b);
  const p = c.problems.find((x) => x.code === 'repair_overlap');
  assert.equal(p?.level, 'bad');
  assert.equal(p.until, dayIso(5));
});
