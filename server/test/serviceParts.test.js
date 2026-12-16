// 🛒 Заказ запчастей («🔧 Сервис»): машина ездит дальше, этапы заказа, права, фото в архив машины,
// запись в сервисную книжку при установке, «Парк» видит открытые заказы, опоздавшая деталь — предупреждение.
// Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const { saveVehicle, setRepair } = await import('../src/fleetStore.js');
const sj = await import('../src/serviceJobs.js');

const owner = { email: 'boss@test', name: 'Boss', role: 'owner' };
const mech = { email: 'mech@test', name: 'Mechanic', role: 'service' };
const manager = { email: 'man@test', name: 'Manager', role: 'manager' };
const manager2 = { email: 'man2@test', name: 'Manager 2', role: 'manager' };
const courier = { email: 'cour@test', name: 'Courier', role: 'courier' };
const NOW = Date.parse('2026-12-17T10:00:00+07:00');
const err = (code) => (e) => e.code === code;

const truck = saveVehicle({ plate: '9001', type: 'car', brand: 'Ford', model: 'Ranger', clientModel: 'Ford Ranger' }, owner.email);
const other = saveVehicle({ plate: '9002', type: 'scooter', brand: 'Honda', model: 'Click', clientModel: 'Honda Click' }, owner.email);

// Статус техники не трогаем: если заказ попробует его поменять — тест увидит
const applied = [];
sj.setStatusApplier(async (staff, body) => { applied.push(body); });

// Маленький «JPEG»: архиву нужны первые байты FF D8 и размер больше 1000
const jpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(1200, 7)]).toString('base64');
const mediaRows = (ref) => db.raw.prepare('SELECT * FROM vehicle_media WHERE ref = ?').all(ref);
const view = (row, staff = owner) => sj.jobView(row, staff, { now: NOW });

test('новый заказ: детали, цена, фото в архив машины; статус машины не меняется', async () => {
  const { row, warn } = await sj.createParts(manager, {
    vehicleId: truck.id, items: [{ name: 'Накладка крыла', qty: 2 }, { name: ' ', qty: 1 }], shop: 'Магазин у рынка', price: '1 200',
    expected: '2026-12-20', details: 'Левая и правая', photos: [`data:image/jpeg;base64,${jpeg()}`, jpeg()]
  }, NOW);
  assert.equal(warn, null);
  assert.equal(row.kind, 'parts');
  assert.equal(row.stage, 'new');
  assert.equal(row.title, 'Накладка крыла ×2');
  const v = view(row);
  assert.deepEqual(v.info.items, [{ name: 'Накладка крыла', qty: 2 }]);
  assert.equal(v.info.price, 1200);
  assert.equal(v.info.photos, 2);
  assert.equal(v.auto, false);
  assert.equal(mediaRows(`parts:${row.id}`).length, 2);
  assert.equal(applied.length, 0, 'статус машины не трогали');
});

test('ошибки ввода: без деталей, без машины, плохая цена', async () => {
  await assert.rejects(sj.createParts(manager, { vehicleId: truck.id, items: [] }, NOW), err('items_required'));
  await assert.rejects(sj.createParts(manager, { vehicleId: 'nope', items: [{ name: 'Фара' }] }, NOW), err('bad_vehicle'));
  await assert.rejects(sj.createParts(manager, { vehicleId: truck.id, items: [{ name: 'Фара' }], price: '-5' }, NOW), err('bad_price'));
  await assert.rejects(sj.createParts(courier, { vehicleId: truck.id, items: [{ name: 'Фара' }] }, NOW), err('no_section_access'));
});

test('этапы: Заказано → Пришло → Установлено, запись в книжке, фото установки', async () => {
  const { row } = await sj.createParts(manager, { vehicleId: other.id, items: [{ name: 'Зеркало' }] }, NOW);
  // Чужой менеджер двигать не может, механик и автор — могут
  assert.equal(view(row, manager2).actions.parts, false);
  assert.equal(view(row, manager).actions.parts, true);
  assert.equal(view(row, mech).actions.parts, true);
  assert.equal(view(row, manager).actions.accept, false, '«Беру» у заказа нет');

  let r = await sj.stageJob(manager, { id: row.id, stage: 'parts', shop: 'https://shop.example/mirror', price: 450, expected: '2026-12-19' }, NOW);
  assert.equal(r.row.stage, 'parts');
  assert.equal(r.row.due, '2026-12-19');
  let v = view(r.row);
  assert.equal(v.info.orderedBy, 'Manager');
  assert.equal(v.info.price, 450);

  r = await sj.stageJob(mech, { id: row.id, stage: 'work' }, NOW + 3600000);
  assert.equal(r.row.stage, 'work');
  assert.equal(r.row.due, null);
  assert.equal(view(r.row).info.arrivedBy, 'Mechanic');

  // «Установлено» — только механик, владелец, админ
  assert.equal(view(r.row, manager).actions.done, false);
  await assert.rejects(sj.stageJob(manager, { id: row.id, stage: 'done' }, NOW), err('not_allowed'));
  r = await sj.stageJob(mech, { id: row.id, stage: 'done', km: 12345, photos: [jpeg()], note: 'поставил' }, NOW + 7200000);
  assert.equal(r.row.stage, 'done');
  assert.ok(r.record, 'запись в сервисной книжке');
  const rec = db.raw.prepare('SELECT * FROM vehicle_service WHERE id = ?').get(r.record.id);
  assert.equal(rec.vehicle_id, other.id);
  assert.match(rec.other, /🛒 Зеркало/);
  assert.equal(rec.km, 12345);
  v = view(r.row);
  assert.equal(v.info.installedBy, 'Mechanic');
  assert.equal(v.info.photos, 1);
  assert.equal(mediaRows(`parts:${row.id}`).length, 1);
});

test('«Парк» видит открытые заказы; опоздавшая деталь — в списке опозданий', async () => {
  const { row } = await sj.createParts(mech, { vehicleId: truck.id, items: [{ name: 'Фара' }], ordered: true, expected: '2026-12-15' }, NOW);
  assert.equal(row.stage, 'parts', '«Уже заказали» — сразу этап «Заказано»');
  const map = sj.openPartsByVehicle();
  const list = map.get(truck.id) || [];
  assert.ok(list.some((o) => o.id === row.id && o.stage === 'parts' && o.expected === '2026-12-15'));
  assert.ok(!map.has(other.id), 'установленный заказ в «Парке» не виден');
  const late = sj.lateParts('2026-12-17');
  assert.ok(late.some((x) => x.id === row.id && x.plate === '9001'));
  assert.ok(!sj.lateParts('2026-12-14').some((x) => x.id === row.id), 'до даты — не опоздание');
});

test('правка заказа: детали и цена меняются, ещё фото добавляется', async () => {
  const { row } = await sj.createParts(manager, { vehicleId: truck.id, items: [{ name: 'Брызговик' }], photos: [jpeg()] }, NOW);
  await assert.rejects(Promise.resolve().then(() => sj.editParts(manager2, { id: row.id, items: [{ name: 'X1' }] }, NOW)), err('read_only'));
  const r = sj.editParts(manager, { id: row.id, items: [{ name: 'Брызговик задний', qty: 2 }], price: 300, photos: [jpeg()] }, NOW);
  assert.equal(r.row.title, 'Брызговик задний ×2');
  const v = view(r.row);
  assert.equal(v.info.price, 300);
  assert.equal(v.info.photos, 2);
});

test('заказ запчастей не мешает заявке на ремонт той же машины', async () => {
  const { row } = await sj.createParts(manager, { vehicleId: truck.id, items: [{ name: 'Ручка двери' }] }, NOW);
  // «Нужен ремонт» в карточке — портал ставит заявку на ремонт, хотя у машины открыт заказ запчастей
  setRepair(truck.id, 'needs_repair', manager.email);
  await sj.syncJobs(null, NOW);
  const repairs = sj.jobsFor(owner, { now: NOW }).filter((j) => j.kind === 'repair' && j.vehicleId === truck.id && j.stage === 'new');
  assert.equal(repairs.length, 1);
  assert.notEqual(repairs[0].id, row.id);
  // Отмена заказа: автор может, статус машины не трогаем
  const r = await sj.stageJob(manager, { id: row.id, stage: 'lost', note: 'не нужно' }, NOW);
  assert.equal(r.row.stage, 'lost');
  assert.equal(applied.length, 0);
});
