// 🔁 Сменить госномер (plateAlias.js): история машины переходит на новый номер, старый номер из отчётов
// группы, Автопроката и договоров ведёт к той же машине; обычной правкой номер не меняется. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const journal = await import('../src/journal/journal.js');
const { saveVehicle, getVehicle, FleetError } = await import('../src/fleetStore.js');
const { addStatusEvent } = await import('../src/vehicleStatus.js');
const pa = await import('../src/plateAlias.js');
const { _setWsSnapshot, getWsSnapshotRaw } = await import('../src/ws/sync.js');

const admin = { email: 'admin@test.dev', name: 'Test Admin', role: 'admin' };
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
let n = 0;
const report = (text, ms = now - 3600e3) => {
  const id = `T353_${++n}`;
  journal.storeMessage({ id, source: 'live', ts: iso(ms), author: '66800000019', authorName: 'Test Writer', text, mediaCount: 0 });
  return id;
};
const platesOf = (id) => db.raw.prepare('SELECT plate FROM wa_message_plates WHERE message_id = ?').all(id).map((r) => r.plate);
const dataPlates = (id) => JSON.parse(db.raw.prepare('SELECT data FROM wa_messages WHERE id = ?').get(id).data).plates;

const car = saveVehicle({ plate: '5101', type: 'car', brand: 'Test', model: 'Atto', clientModel: 'Test Atto' }, admin.email);
const other = saveVehicle({ plate: '5202', type: 'car', brand: 'Test', model: 'Zed', clientModel: 'Test Zed' }, admin.email);

test('смена номера: отчёты, статусы, карточки аренд и вопросы переходят на новый номер, номер карточки остаётся', () => {
  const rent = report('RENT\n\nTest Atto #5101\n\nDate: 01.12\nReturn: 09.12\nContact: Test Client');
  const ev = addStatusEvent({ plate: '5101' }, { kind: 'reserve', from: '2099-01-10', to: '2099-01-12' }, admin, now);
  db.raw.prepare("INSERT INTO deal_cards (origin, plate_key, kind, num, created_at) VALUES (?, '5101', 'rent', 901, ?)").run(`rent:group:${rent}:5101`, iso(now));
  db.raw.prepare("INSERT INTO analyst_questions (at, key, plate, question, data) VALUES (?, 'overdue:5101:x', '5101', 'Test?', '{}')").run(iso(now));

  const out = pa.changePlate(car.id, '9101', admin.email);
  assert.equal(out.oldPlate, '5101');
  assert.equal(out.newPlate, '9101');
  assert.equal(getVehicle(car.id).plate, '9101');
  assert.deepEqual(getVehicle(car.id).oldPlates, ['5101']);
  assert.deepEqual(platesOf(rent), ['9101']);
  assert.equal(dataPlates(rent)[0].plate, '9101');
  assert.equal(dataPlates(rent)[0].was, '5101');
  assert.equal(db.raw.prepare('SELECT plate_key FROM vehicle_events WHERE id = ?').get(ev.id).plate_key, '9101');
  const card = db.raw.prepare('SELECT * FROM deal_cards WHERE num = 901').get();
  assert.equal(card.origin, `rent:group:${rent}:9101`);
  assert.equal(card.plate_key, '9101');
  assert.equal(db.raw.prepare("SELECT plate FROM analyst_questions WHERE key = 'overdue:5101:x'").get().plate, '9101');
  assert.ok(db.raw.prepare("SELECT 1 FROM fleet_log WHERE action = 'plate' AND plate = '9101'").get(), 'запись в журнале парка');
});

test('отчёт группы со старым номером после смены — к машине с новым номером', () => {
  const id = report('EXTENSION\n\nTest Atto #5101\n\nFrom: 10.12\nTo: 15.12');
  assert.deepEqual(platesOf(id), ['9101']);
  assert.equal(pa.canonKey('5101'), '9101');
  assert.equal(pa.canonKey('ขพ 5101'), '9101');
  assert.equal(pa.canonPlate('5101'), '9101');
  assert.equal(pa.canonKey('5202'), '5202', 'чужие номера не трогает');
});

test('Автопрокат со старым номером — снимок уже с новым, как в Автопрокате — wsPlate', () => {
  _setWsSnapshot({ updatedAt: iso(now), cars: [{ id: 1, plate: '5101', wsModel: 'Atto', segments: [] }, { id: 2, plate: '5202', wsModel: 'Zed', segments: [] }] });
  const snap = getWsSnapshotRaw();
  assert.equal(snap.cars[0].plate, '9101');
  assert.equal(snap.cars[0].wsPlate, '5101');
  assert.equal(snap.cars[1].plate, '5202');
  _setWsSnapshot(null);
});

test('обычной правкой номер не меняется; старый номер не отдать другой машине; занятые номера — отказ', () => {
  assert.throws(() => saveVehicle({ id: car.id, plate: '7777', type: 'car', brand: 'Test', model: 'Atto', clientModel: 'Test Atto' }, admin.email),
    (err) => err instanceof FleetError && err.code === 'plate_change');
  // Тот же номер другими буквами — обычная правка
  assert.equal(saveVehicle({ id: car.id, plate: 'ขพ 9101', type: 'car', brand: 'Test', model: 'Atto', clientModel: 'Test Atto' }, admin.email).plate, 'ขพ 9101');
  assert.throws(() => saveVehicle({ plate: '5101', type: 'car', brand: 'Test', model: 'New', clientModel: 'Test New' }, admin.email),
    (err) => err.code === 'plate_was_other');
  assert.throws(() => pa.changePlate(car.id, '5202', admin.email), (err) => err.code === 'plate_taken');
  assert.throws(() => pa.changePlate(car.id, '9101', admin.email), (err) => err.code === 'same_plate');
  assert.throws(() => pa.changePlate(other.id, '5101', admin.email), (err) => err.code === 'plate_was_other');
});

test('цепочка смен и возврат прежнего номера', () => {
  pa.changePlate(car.id, '9302', admin.email);
  assert.equal(pa.canonKey('5101'), '9302', 'самый старый номер ведёт к нынешнему');
  assert.equal(pa.canonKey('9101'), '9302');
  assert.deepEqual(getVehicle(car.id).oldPlates.sort(), ['5101', 'ขพ 9101'].sort());
  pa.changePlate(car.id, '5101', admin.email);
  assert.equal(pa.canonKey('5101'), '5101', 'вернули прежний номер — он снова настоящий');
  assert.equal(pa.canonKey('9302'), '5101');
  assert.equal(pa.aliasOf('5101'), null);
});
