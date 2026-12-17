// Бот и «под запросом» (решение владельца 17.12): чужая заявка держит машину — бот не говорит ни «свободна»,
// ни «занята»: в списке на даты и в календаре модели она «под запросом до …». Заявка, у которой дата
// выдачи прошла больше суток назад, а брони, договора и выдачи нет, машину уже не держит. Данные выдуманные
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const fleet = await import('../src/fleet.js');
const { todayIso } = await import('../src/dates.js');

const admin = { email: 'admin382@test.dev', name: 'Test Admin', role: 'admin' };
const DAY = 86400000;
const shift = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const today = todayIso();
const FROM = shift(today, 10);
const TO = shift(today, 14);
const MODEL = 'Test Hold 150';
saveVehicle({ plate: '6601', type: 'scooter', brand: 'Test', model: 'Hold 150', clientModel: MODEL }, admin.email);
const ask = (extra = {}) => db.createRequest({ channel: 'whatsapp', clientName: 'Other Client', vehicleType: 'scooter', model: MODEL, dateFrom: FROM, dateTo: TO, ...extra });
const fresh = () => { fleet.invalidateFleet(); fleet.resetHolds(); };

test('чужая заявка: в свободных модели нет, с withHeld — «под запросом до …»', async () => {
  fresh();
  const before = await fleet.findAvailableModels('scooter', FROM, TO);
  assert.ok(before.some((m) => m.model === MODEL), 'без заявок модель свободна');
  const r = ask();
  fresh();
  const free = await fleet.findAvailableModels('scooter', FROM, TO);
  assert.ok(!free.some((m) => m.model === MODEL), 'единственную единицу держит заявка — в свободных её нет');
  const all = await fleet.findAvailableModels('scooter', FROM, TO, { withHeld: true });
  const x = all.find((m) => m.model === MODEL);
  assert.ok(x?.heldOnly, 'бот видит её как «под запросом»');
  assert.deepEqual([x.units, x.held, x.heldUntil], [0, 1, TO]);
  // Своя заявка клиента машину от него не прячет
  const own = await fleet.findAvailableModels('scooter', FROM, TO, { except: (q) => q.id === r.id });
  assert.ok(own.some((m) => m.model === MODEL && m.units === 1));
  db.raw.prepare("INSERT INTO request_stages (request_id, stage, stage_at, stage_by, lost_reason) VALUES (?, 'lost', ?, 'Test', 'no_show')").run(r.id, new Date().toISOString());
});

test('календарь модели: дни под чужой заявкой — отдельно от свободных', async () => {
  const r = ask();
  fresh();
  const cal = await fleet.modelFreeRanges(MODEL, today, 30);
  assert.deepEqual(cal.held, [{ from: FROM, to: TO }], 'дни заявки — «под запросом»');
  assert.ok(cal.ranges.some((x) => x.to === shift(FROM, -1)), 'до заявки свободна');
  assert.ok(cal.ranges.some((x) => x.from === shift(TO, 1)), 'после заявки свободна');
  assert.ok(!cal.ranges.some((x) => x.from <= FROM && x.to >= FROM), 'дни заявки не в свободных');
  const own = await fleet.modelFreeRanges(MODEL, today, 30, { except: (q) => q.id === r.id });
  assert.deepEqual(own.held, [], 'своя заявка — всё свободно');
  db.raw.prepare("INSERT INTO request_stages (request_id, stage, stage_at, stage_by, lost_reason) VALUES (?, 'lost', ?, 'Test', 'no_show')").run(r.id, new Date().toISOString());
});

test('дата выдачи прошла больше суток назад, брони нет — заявка машину не держит; вчерашняя ещё держит', async () => {
  const old = ask({ dateFrom: shift(today, -3), dateTo: shift(today, 12) });
  fresh();
  let all = await fleet.findAvailableModels('scooter', FROM, TO, { withHeld: true });
  assert.ok(all.some((m) => m.model === MODEL && m.units === 1 && !m.heldOnly), 'клиент не пришёл — машина свободна');
  const yesterday = ask({ dateFrom: shift(today, -1), dateTo: shift(today, 12) });
  fresh();
  all = await fleet.findAvailableModels('scooter', FROM, TO, { withHeld: true });
  assert.ok(all.find((m) => m.model === MODEL)?.heldOnly, 'сутки запаса — ещё держит');
  assert.ok(old.id && yesterday.id);
});
