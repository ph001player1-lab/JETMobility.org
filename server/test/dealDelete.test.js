// Удалить статус (аренда, бронь, ремонт) — только админ, с причиной.
// Карточка пропадает из «Брони · аренды · сервис», событие портала отменено, отчёт группы по этой технике
// больше не считается, ремонт снимается в карточке техники. Деньги и документы не трогаем.
// Плюс: открытый ремонт с датой «до» в ленте карточки техники идёт до этой даты, а не до «сейчас».
// Данные выдуманные
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const { addStatusEvent, getEvent, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { saveVehicle, getVehicle, setRepair } = await import('../src/fleetStore.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { dealsOfVehicle, dealById, invalidateDeals } = await import('../src/deals.js');
const { deleteDeal, dealDeleteRoute } = await import('../src/dealDelete.js');
const { bangkokDay } = await import('../src/util.js');

const admin = { email: 'admin@test', name: 'Admin', role: 'admin' };
const owner = { email: 'owner@test', name: 'Owner', role: 'owner' };
const DAY = 86400000;
const today = bangkokDay(Date.now());
const dayAt = (offset, hm = '12:00') => Date.parse(`${today}T${hm}:00+07:00`) + offset * DAY;
const dayIso = (offset) => bangkokDay(dayAt(offset));
const run = (sql, ...args) => db.raw.prepare(sql).run(...args);

const unit = (plate) => ({ ...saveVehicle({ plate, type: 'scooter', brand: 'Test', model: `Bike ${plate}`, clientModel: `Test ${plate}` }, 'admin@test'), status: 'Free' });
const cards = (u) => { invalidateStatuses(); invalidateDeals(); invalidateFleet(); return dealsOfVehicle(u.id, { now: Date.now() }); };
const cardOf = (u, kind) => cards(u).cards.find((c) => c.kind === kind);

test('ремонт до даты: в ленте карточки — до конца дня «до», не до «сейчас»', () => {
  const u = unit('7401');
  addStatusEvent(u, { kind: 'service', to: dayIso(5) }, admin, dayAt(-1));
  setRepair(u.id, 'in_repair', admin.email, dayIso(5));
  const c = cardOf(u, 'service');
  assert.ok(c, 'карточка ремонта есть');
  assert.equal(c.until, dayIso(5));
  assert.equal(c.span.to, new Date(Date.parse(`${dayIso(6)}T00:00:00+07:00`)).toISOString(), 'лента до конца дня «до»');
});

test('аренда по ошибке поверх ремонта: админ удаляет — аренды нет, ремонт остаётся, запись в «Удалённые»', async () => {
  const u = unit('7402');
  addStatusEvent(u, { kind: 'service', to: dayIso(4) }, admin, dayAt(-1));
  setRepair(u.id, 'in_repair', admin.email, dayIso(4));
  const ev = addStatusEvent(u, { kind: 'rent', to: dayIso(5) }, admin, dayAt(0, '09:00'));
  const rent = cardOf(u, 'rent');
  assert.ok(rent, 'аренда по ошибке видна');
  const r = await deleteDeal(rent.id, 'не та кнопка', admin);
  assert.match(r.no, /^А-\d{4}$/);
  assert.equal(r.wa, 'off', 'рабочая группа в тесте не настроена');
  assert.ok(getEvent(ev.id).undone_at, 'событие портала отменено');
  const after = cards(u);
  assert.equal(after.cards.filter((c) => c.kind === 'rent').length, 0, 'аренды больше нет');
  assert.ok(after.cards.some((c) => c.kind === 'service' && c.state === 'active'), 'ремонт остался');
  assert.equal(getVehicle(u.id).repair, 'in_repair');
  assert.equal(after.deleted.length, 1);
  assert.equal(after.deleted[0].reason, 'не та кнопка');
  assert.equal(after.deleted[0].kind, 'rent');
  assert.equal(after.deleted[0].by, 'Admin');
  const log = db.raw.prepare("SELECT details FROM fleet_log WHERE action = 'status_delete' AND plate = ?").get('7402');
  assert.ok(log, 'запись в журнале «Парка» (видна в «Персонал» → «Журнал»)');
});

test('бронь из отчёта группы: удалили — отчёт по этой технике больше не считается', async () => {
  const u = unit('7403');
  const id = 'test-booking-7403';
  const data = JSON.stringify({ fields: { from: dayIso(3), to: dayIso(6), contact: 'Test Client' } });
  run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data) VALUES (?, 'test', ?, 'x@c.us', 'Tester', 'Booking', 'booking', 'parsed', ?)",
    id, new Date(dayAt(-1)).toISOString(), data);
  run("INSERT INTO wa_message_plates (message_id, plate, role) VALUES (?, '7403', 'main')", id);
  const b = cardOf(u, 'booking');
  assert.ok(b, 'бронь из группы видна');
  await deleteDeal(b.id, 'бронь на другую машину', admin);
  assert.equal(cards(u).cards.filter((c) => c.kind === 'booking').length, 0, 'брони больше нет');
  assert.ok(db.raw.prepare('SELECT id FROM wa_messages WHERE id = ?').get(id), 'само сообщение группы не удалено');
});

test('ремонт по ошибке: удалили — «в ремонте» снят, карточки ремонта нет совсем (не «готово»)', async () => {
  const u = unit('7404');
  // Как в «Сменить статус»: событие «Сервис» (без заметки) и «в ремонте» в карточке техники — в одну минуту
  const ev = addStatusEvent(u, { kind: 'service', to: dayIso(3) }, admin, Date.now() - 1000);
  setRepair(u.id, 'in_repair', admin.email, dayIso(3));
  const s = cardOf(u, 'service');
  assert.equal(s?.state, 'active');
  await deleteDeal(s.id, 'ремонта не было', admin);
  assert.equal(getVehicle(u.id).repair, 'ok', 'в карточке техники ремонт снят');
  assert.ok(getEvent(ev.id).undone_at, 'статус «Сервис» из портала отменён — техника «Свободна»');
  assert.equal(cards(u).cards.filter((c) => c.kind === 'service').length, 0, 'ни открытого, ни закрытого ремонта');
});

test('без причины не удаляется; не админ — нельзя (даже владелец); карточки нет — 404', async () => {
  const u = unit('7405');
  addStatusEvent(u, { kind: 'rent', to: dayIso(2) }, admin, dayAt(0, '09:00'));
  const rent = cardOf(u, 'rent');
  await assert.rejects(deleteDeal(rent.id, '  ', admin), (e) => e.status === 400 && e.code === 'reason_required');
  await assert.rejects(dealDeleteRoute(owner, null, null), (e) => e.status === 403 && e.code === 'admin_only');
  await assert.rejects(dealDeleteRoute({ ...admin, aiCeiling: true }, null, null), (e) => e.status === 403);
  await assert.rejects(deleteDeal(999999, 'нет такой', admin), (e) => e.status === 404);
  assert.ok(dealById(rent.id), 'аренда на месте');
});

test('админ видит кнопку «Удалить» в карточке, владелец — нет', async () => {
  const { dealRoute } = await import('../src/deals.js');
  const u = unit('7406');
  addStatusEvent(u, { kind: 'rent', to: dayIso(2) }, admin, dayAt(0, '09:00'));
  const rent = cardOf(u, 'rent');
  const call = async (staff) => {
    let out = null;
    const res = { writeHead() {}, setHeader() {}, end(body) { out = JSON.parse(body); } };
    await dealRoute(staff, { method: 'GET', headers: {} }, res, new URL(`http://x/api/staff/deal?id=${rent.id}`));
    return out;
  };
  assert.deepEqual((await call(admin)).card.del, { block: null });
  assert.equal((await call(owner)).card.del, undefined);
});

test('бронь из «＋ Операция» не удаляется здесь (её отменяют в «Операциях»), отменённая — тоже', async () => {
  const { deleteBlock } = await import('../src/deals.js');
  assert.equal(deleteBlock({ kind: 'booking', state: 'planned', parts: [{ opId: 12 }] }), 'op_booking');
  assert.equal(deleteBlock({ kind: 'booking', state: 'cancelled', parts: [{}] }), 'already_cancelled');
  assert.equal(deleteBlock({ kind: 'booking', state: 'planned', parts: [{}] }), null);
  assert.equal(deleteBlock({ kind: 'rent', state: 'active', parts: [{ opId: 3 }] }), null);
});
