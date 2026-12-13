// «＋ Прошлая аренда» в карточке техники: аренда задним числом (была до портала, тест, для своих).
// Закрытая аренда на свои даты — в карточках и календаре техники, в «Аренд всего: N, из них бесплатных: M»
// и в сверке аренд; текущий статус техники не меняется. Даты — только прошлые, цена 0 — с причиной,
// на занятые арендой дни — нельзя. Данные выдуманные
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/db.js');
await import('../src/opsRegistry.js');
const { addStatusEvent, addPastRent, editEvent, recentEvents, statusHistories, invalidateStatuses, StatusError } = await import('../src/vehicleStatus.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { dealsOfVehicle, invalidateDeals } = await import('../src/deals.js');
const { pastRentRoute } = await import('../src/pastRent.js');
const recon = await import('../src/rentRecon.js');
const { bangkokDay } = await import('../src/util.js');

const admin = { email: 'admin@test', name: 'Admin', role: 'admin' };
const manager = { email: 'man@test', name: 'Manager', role: 'manager' };
const courier = { email: 'cour@test', name: 'Courier', role: 'courier' };
const DAY = 86400000;
const today = bangkokDay(Date.now());
const dayAt = (offset, hm = '12:00') => Date.parse(`${today}T${hm}:00+07:00`) + offset * DAY;
const dayIso = (offset) => bangkokDay(dayAt(offset));

const unit = (plate) => ({ ...saveVehicle({ plate, type: 'scooter', brand: 'Test', model: `Bike ${plate}`, clientModel: `Test ${plate}` }, 'admin@test'), status: 'Free' });
const fresh = (u) => { invalidateStatuses(); invalidateDeals(); invalidateFleet(); return dealsOfVehicle(u.id, { now: Date.now() }); };

const mk = () => { const r = { status: 0, body: null, writeHead(s) { r.status = s; return r; }, setHeader() {}, end(x) { r.body = x ? JSON.parse(String(x)) : null; } }; return r; };
const req = (body) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { headers: { 'content-type': 'application/json' } });
async function call(staff, body) {
  const res = mk();
  try { await pastRentRoute(staff, req(body), res); } catch (err) { return { status: err.status, code: err.code || err.message, detail: err.detail }; }
  return res;
}
const codeOf = (fn) => { try { fn(); return null; } catch (err) { assert.ok(err instanceof StatusError); return err.code; } };

test('проверки: даты в прошлом и по порядку, цена — целое число, бесплатно — с причиной', () => {
  const u = unit('7501');
  assert.equal(codeOf(() => addPastRent(u, { from: dayIso(-3), to: dayIso(1), price: 1000 }, admin)), 'past_future');
  assert.equal(codeOf(() => addPastRent(u, { from: dayIso(-3), to: dayIso(-5), price: 1000 }, admin)), 'date_order');
  assert.equal(codeOf(() => addPastRent(u, { from: dayIso(-3), price: 1000 }, admin)), 'date_required');
  assert.equal(codeOf(() => addPastRent(u, { from: dayIso(-5), to: dayIso(-3), price: '' }, admin)), 'price_required');
  assert.equal(codeOf(() => addPastRent(u, { from: dayIso(-5), to: dayIso(-3), price: '12.5' }, admin)), 'price_required');
  assert.equal(codeOf(() => addPastRent(u, { from: dayIso(-5), to: dayIso(-3), price: 0 }, admin)), 'reason_required');
  // Сегодня тоже можно (вернули сегодня)
  assert.ok(addPastRent(u, { from: dayIso(-2), to: dayIso(0), price: '1 500' }, admin).id);
});

test('прошлая аренда — закрытая карточка с ценой; статус техники не меняется', () => {
  const u = unit('7502');
  const before = statusHistories(Date.now()).get('7502');
  const e = addPastRent(u, { from: dayIso(-20), to: dayIso(-15), price: 4000, clientName: 'Test Renter', note: 'было до портала' }, admin);
  const data = fresh(u);
  const rents = data.cards.filter((c) => c.kind === 'rent');
  assert.equal(rents.length, 1);
  const c = rents[0];
  assert.equal(c.state, 'closed');
  assert.equal(c.past.price, 4000);
  assert.equal(c.past.note, 'было до портала');
  assert.equal(c.client.name, 'Test Renter');
  assert.equal(c.until, dayIso(-15));
  assert.equal(c.free, false);
  assert.deepEqual(data.stats, { rents: 1, free: 0 });
  // Текущий статус: ни открытой аренды, ни «последнего события»; в последних событиях техники — нет
  const h = statusHistories(Date.now()).get('7502');
  assert.equal(h.rent, null);
  assert.equal(h.last, before?.last ?? null);
  assert.equal(recentEvents('7502').length, 0);
  // Правка дат: только в прошлом
  assert.equal(codeOf(() => editEvent(e.id, { to: dayIso(2) })), 'past_future');
  assert.equal(editEvent(e.id, { to: dayIso(-14) }).date_to, dayIso(-14));
});

test('бесплатная прошлая аренда: 🎁 в карточке, «из них бесплатных», в сверке — ⚪ «бесплатно»', async () => {
  const u = unit('7503');
  addPastRent(u, { from: dayIso(-9), to: dayIso(-7), price: 0, reason: 'Тест для сотрудника' }, admin);
  addPastRent(u, { from: dayIso(-5), to: dayIso(-4), price: 1200 }, admin);
  const data = fresh(u);
  assert.deepEqual(data.stats, { rents: 2, free: 1 });
  const free = data.cards.find((c) => c.kind === 'rent' && c.free);
  assert.equal(free.past.reason, 'Тест для сотрудника');
  recon.invalidateRentRecon();
  const month = (offset) => dayIso(offset).slice(0, 7);
  const rows = [];
  for (const m of new Set([month(-9), month(-4)])) rows.push(...(await recon.rentRecon(m)).rows.filter((r) => r.plate === '7503'));
  const rFree = rows.find((r) => r.fromDay === dayIso(-9));
  const rPaid = rows.find((r) => r.fromDay === dayIso(-5));
  assert.equal(rFree.expected.src, 'past_free');
  assert.equal(rFree.status, 'free');
  assert.equal(rPaid.expected.src, 'past');
  assert.equal(rPaid.expected.thb, 1200);
});

test('маршрут: менеджер вносит, курьер — нет; на дни другой аренды — нельзя', async () => {
  const u = unit('7504');
  // Аренда в портале: выдали 10 дней назад, вернули 6 дней назад
  addStatusEvent(u, { kind: 'rent', to: dayIso(-6), clientName: 'Test Client' }, admin, dayAt(-10));
  addStatusEvent(u, { kind: 'free' }, admin, dayAt(-6));
  fresh(u);
  assert.equal((await call(courier, { vehicleId: u.id, from: dayIso(-30), to: dayIso(-28), price: 900 })).status, 403);
  const clash = await call(manager, { vehicleId: u.id, from: dayIso(-8), to: dayIso(-7), price: 900 });
  assert.equal(clash.status, 409);
  assert.equal(clash.code, 'past_overlap');
  assert.match(clash.detail, /^А-\d{4} · /);
  const bad = await call(manager, { vehicleId: u.id, from: dayIso(-30), to: dayIso(-28), price: 0 });
  assert.equal(bad.status, 400);
  assert.equal(bad.code, 'reason_required');
  const ok = await call(manager, { vehicleId: u.id, from: dayIso(-30), to: dayIso(-28), price: 900, clientName: 'Test Friend' });
  assert.equal(ok.status, 200);
  const data = fresh(u);
  assert.equal(data.stats.rents, 2);
  const past = data.cards.find((c) => c.past);
  assert.equal(past.past.by, 'Manager');
  // Соседние дни (вернули — и в тот же день выдали другую) — не пересечение
  const next = await call(manager, { vehicleId: u.id, from: dayIso(-28), to: dayIso(-27), price: 500 });
  assert.equal(next.status, 200);
  assert.equal((await call(manager, { vehicleId: 999999, from: dayIso(-40), to: dayIso(-39), price: 500 })).status, 404);
});
