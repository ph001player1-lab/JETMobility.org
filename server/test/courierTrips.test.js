// «Кто вёз»: строка «Courier: …» в отчёте группы и поле в портале дают поездку курьеру, даже если
// отчёт написал менеджер. Без курьера — поездка «без курьера» в итогах Диспетчера. Выдача по договору —
// поездка (копия в группе с меткой портала — нет); замена с op_id и черновик выдачи — не второй раз.
// Все данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();

const db = await import('../src/db.js');
const access = await import('../src/access.js');
const { parseMessage } = await import('../src/journal/parse.js');
const { courierPicks, courierLine, courierOf } = await import('../src/payees.js');
const lg = await import('../src/logistics.js');

const by = 'boss@test';
const noAdmin = { isAdminEmail: () => false };
access.saveStaff({ name: 'Test Kolya Ivanov', email: 'kolya@test.dev', roleId: 'courier', active: true, whatsapp: '66800000031' }, by, noAdmin);
access.saveStaff({ name: 'Test Petya', email: 'petya@test.dev', roleId: 'courier', active: true, whatsapp: '66800000032' }, by, noAdmin);
access.saveStaff({ name: 'Test Masha', email: 'masha@test.dev', roleId: 'manager', active: true, whatsapp: '66800000033' }, by, noAdmin);
const id = (email) => access.allStaff().find((s) => s.email === email).id;
const KOLYA = id('kolya@test.dev');
const PETYA = id('petya@test.dev');
const MASHA = '66800000033@c.us';

const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
const at = (day, hhmm) => new Date(`${day}T${hhmm}:00+07:00`).toISOString();
const D = '2026-12-07';
const NOW = Date.parse('2026-12-08T12:00:00+07:00');
let n = 0;
function msg(author, ts, kind, text, data = null) {
  const mid = `c${++n}`;
  run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, media_count, kind, status, data) VALUES (?, 'test', ?, ?, 'X', ?, 1, ?, 'parsed', ?)",
    mid, ts, author, text, kind, data ? JSON.stringify(data) : null);
  return mid;
}
const report = () => lg.logisticsReport({ from: D, to: D }, NOW);
const of = (r, name) => r.couriers.find((c) => c.name === name);

test('строка «Courier:» / «Кто вёз:» читается как курьер; «Delivery: 500 THB» — нет', () => {
  assert.equal(parseMessage('RENT #5001\nCourier: Test Petya\nDelivery: 500 THB').fields.courier, 'Test Petya');
  assert.equal(parseMessage('RENT #5001\nКто вёз: @Test Petya').fields.courier, 'Test Petya');
  assert.equal(parseMessage('RENT #5001\nDelivery: 500 THB').fields.courier, undefined);
  assert.equal(parseMessage('RENT #5001\nCourier: 500').fields.courier, undefined, 'число — не курьер');
  assert.equal(parseMessage('RENT #5001\nCourier: +66 80 000 0032').fields.courier, '+66 80 000 0032', 'номер WhatsApp — можно');
});

test('в портале: список курьеров для поля «Кто вёз» и строка для отчёта', () => {
  assert.deepEqual(courierPicks().map((c) => c.name).sort(), ['Test Kolya Ivanov', 'Test Petya']);
  assert.equal(courierLine(PETYA), 'Courier: Test Petya');
  assert.equal(courierLine(id('masha@test.dev')), '', 'менеджер — не курьер');
  assert.equal(courierLine(null), '');
  assert.equal(courierOf(999999), null);
});

test('отчёт менеджера с «Courier:» — поездка курьеру; без него — «без курьера»', async () => {
  msg(MASHA, at(D, '11:00'), 'issue', 'Issued #5101\nCourier: Test Petya', { fields: { courier: 'Test Petya' } });
  msg(MASHA, at(D, '12:00'), 'return', 'Accepted #5102\nCourier: Kolya', { fields: { courier: 'Kolya' } });       // одно имя — единственный Коля
  msg(MASHA, at(D, '13:00'), 'return', 'Accepted #5103');                                                         // кто вёз — неизвестно
  msg(MASHA, at(D, '14:00'), 'issue', 'Issued #5104\nCourier: Vasya', { fields: { courier: 'Vasya' } });        // нет такого курьера
  msg(MASHA, at(D, '15:00'), 'return', 'Accepted #5105 [portal #9]', { fields: { courier: 'Test Petya' } });    // копия портала
  const r = await report();
  const petya = of(r, 'Test Petya');
  assert.equal(petya.trips, 1);
  assert.equal(petya.dayList[0].trips[0].by, 'named', 'видно, что поездку отметил другой');
  assert.equal(petya.dayList[0].start, at(D, '11:00'), 'поездка — тоже рабочий день курьера');
  assert.equal(of(r, 'Test Kolya Ivanov').trips, 1);
  assert.equal(r.totals.unassigned, 2, '#5103 и #5104');
  assert.equal(r.totals.trips, 2);
});

test('договор: выдача с «Кто вёз» — поездка курьеру с фото; замена с операцией — не второй раз', async () => {
  const doc = run("INSERT INTO documents (kind, number, data, created_at, updated_at) VALUES ('contract', 'A-9001', ?, ?, ?)", JSON.stringify({ courierId: KOLYA }), at(D, '16:00'), at(D, '16:00')).lastInsertRowid;
  run("INSERT INTO documents (kind, number, contract_id, data, created_at, updated_at) VALUES ('photos', 'P-1', ?, ?, ?, ?)", doc, JSON.stringify({ photos: ['a.jpg', 'b.jpg'] }), at(D, '16:01'), at(D, '16:01'));
  run("INSERT INTO vehicle_events (plate_key, plate, kind, by_email, by_name, at, doc_id) VALUES ('5201', '5201', 'rent', 'masha@test.dev', 'Test Masha', ?, ?)", at(D, '16:05'), doc);
  // Замена по операции тоже ставит «аренду» с договором — но у неё есть op_id: её считает операция
  run("INSERT INTO vehicle_events (plate_key, plate, kind, by_email, by_name, at, doc_id, op_id) VALUES ('5202', '5202', 'rent', 'masha@test.dev', 'Test Masha', ?, ?, 77)", at(D, '17:00'), doc);
  // Отменённая выдача — не поездка
  run("INSERT INTO vehicle_events (plate_key, plate, kind, by_email, by_name, at, doc_id, undone_at) VALUES ('5203', '5203', 'rent', 'masha@test.dev', 'Test Masha', ?, ?, ?)", at(D, '17:30'), doc, at(D, '17:40'));
  // Договор без курьера, выдавал менеджер — «без курьера»
  const doc2 = run("INSERT INTO documents (kind, number, data, created_at, updated_at) VALUES ('contract', 'A-9002', '{}', ?, ?)", at(D, '18:00'), at(D, '18:00')).lastInsertRowid;
  run("INSERT INTO vehicle_events (plate_key, plate, kind, by_email, by_name, at, doc_id) VALUES ('5204', '5204', 'rent', 'masha@test.dev', 'Test Masha', ?, ?)", at(D, '18:05'), doc2);
  // Черновик выдачи в портале — договор уже дал поездку
  run(`INSERT INTO op_drafts (staff_email, staff_name, form, status, done_at, created_at, updated_at) VALUES ('kolya@test.dev', 'Test Kolya Ivanov', ?, 'done', ?, ?, ?)`,
    JSON.stringify({ kind: 'issue', courierId: KOLYA }), at(D, '16:04'), at(D, '16:04'), at(D, '16:04'));
  const r = await report();
  const kolya = of(r, 'Test Kolya Ivanov');
  const docTrips = kolya.dayList[0].trips.filter((t) => t.src === 'doc');
  assert.deepEqual(docTrips.map((t) => [t.kind, t.plate, t.photos, t.by]), [['issue', '5201', 2, 'named']]);
  assert.equal(kolya.trips, 2, 'из группы (#5102) и по договору');
  assert.equal(r.totals.unassigned, 3, 'ещё договор A-9002 без курьера');
});

test('возврат в портале с полем «Кто вёз» — поездка курьеру, а не тому, кто оформлял', async () => {
  run(`INSERT INTO op_drafts (staff_email, staff_name, form, status, done_at, created_at, updated_at) VALUES ('masha@test.dev', 'Test Masha', ?, 'done', ?, ?, ?)`,
    JSON.stringify({ kind: 'return', courierId: PETYA }), at(D, '19:30'), at(D, '19:30'), at(D, '19:30'));
  const r = await report();
  const petya = of(r, 'Test Petya');
  const op = petya.dayList[0].trips.find((t) => t.src === 'op');
  assert.equal(op.kind, 'return');
  assert.equal(op.by, 'named');
  assert.equal(op.off, true, 'после 19:00 — вне рабочего времени');
});
