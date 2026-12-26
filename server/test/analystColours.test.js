// 🎨 Цвет машины с фото: читает один раз, только у машин без цвета; уверен — предложение в карточку с отменой;
// отчёт о двух машинах не берёт; не увидел — ждёт новых фото. ИИ подменён. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const journal = await import('../src/journal/journal.js');
await import('../src/opsRegistry.js');
const col = await import('../src/analystColours.js');
const ph = await import('../src/analystPhotos.js');
const { saveVehicle, getVehicle } = await import('../src/fleetStore.js');

const DAY = 86400e3;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
const car = (plate, model, color = '') => getVehicle(saveVehicle({ plate, type: 'scooter', brand: 'Honda', model, clientModel: `Honda ${model}`, color }, 'admin@test').id);
const jpeg = (tag) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(tag, 'latin1'), Buffer.from([0xff, 0xd9])]);
let n = 0;
const photo = (plates, ms, count = 1) => {
  const id = `TCOL_${++n}`;
  journal.storeMessage({ id, source: 'live', ts: iso(ms), author: '66800000052', authorName: 'Test Writer', text: `photos ${n}`, mediaCount: count });
  for (const p of plates) run("INSERT OR IGNORE INTO wa_message_plates (message_id, plate, role) VALUES (?, ?, 'main')", id, p);
  for (let i = 0; i < count; i += 1) {
    const m = journal.saveMedia(id, jpeg(`${id}.${i}`), 'image/jpeg');
    run("INSERT INTO analyst_photo_reads (media_id, message_id, ts, kind, sorted_at, backfill) VALUES (?, ?, ?, 'vehicle', ?, 0)", m, id, iso(ms), iso(ms));
  }
  return id;
};
const asked = [];
const answers = new Map();
const ai = { sheet: async () => 'SHEET', colour: async (v, images) => { asked.push([v.plate, images.length]); return answers.get(v.plate) || { seen: false, colour: 'unknown', sure: 0 }; } };

const grey = car('8301', 'ADV 350');
const black = car('8302', 'ADV 350', 'Black');
const pair = car('8303', 'Filano');
const dark = car('8304', 'Filano');
photo(['8301'], now - 5 * DAY, 4);
photo(['8301'], now - 2 * DAY, 4);
photo(['8302'], now - 2 * DAY);
photo(['8303', '8304'], now - 2 * DAY, 2);
photo(['8304'], now - DAY);
answers.set('8301', { seen: true, colour: 'grey', sure: 96 });
answers.set('8304', { seen: true, colour: 'blue', sure: 60 });

test('читает только машины без цвета, до шести фото из разных отчётов; отчёт о двух машинах не берёт', async () => {
  assert.deepEqual(col.colourQueue(now).map((x) => x.v.plate).sort(), ['8301', '8304']);
  assert.equal(await col.readColours(now, { ai }), 2);
  assert.deepEqual(asked.sort(), [['8301', 6], ['8304', 1]]);
  assert.equal(await col.readColours(now, { ai }), 0, 'второй раз не смотрит');
  assert.equal(getVehicle(pair.id).color || '', '');
  assert.equal(getVehicle(black.id).color, 'Black');
});

test('уверен — цвет в карточку, не уверен — ничего; «Отменить» возвращает пусто и больше не предлагает', async () => {
  const out = [];
  ph.photoProposals(now, out, []);
  assert.deepEqual(out.map((p) => [p.data.plate, p.data.value]), [['8301', 'Grey']]);
  assert.equal(ph.photoApply(out[0].data), true);
  assert.equal(getVehicle(grey.id).color, 'Grey');
  assert.equal(ph.photoStillValid(out[0].data), false, 'цвет уже есть');
  const again = [];
  ph.photoProposals(now, again, []);
  assert.equal(again.length, 0);
  assert.equal(ph.photoUndo(out[0].data, 'admin@test'), true);
  assert.equal(getVehicle(grey.id).color || '', '');
  assert.equal(col.colourQueue(now + 30 * DAY).some((x) => x.v.id === grey.id), false, 'уже прочитано — ИИ второй раз не спрашиваем');
});

test('не увидел или не уверен — ещё раз, только когда появятся новые фото', async () => {
  assert.equal(col.colourQueue(now + 10 * DAY).length, 0, 'новых фото нет');
  photo(['8304'], now + 9 * DAY);
  answers.set('8304', { seen: true, colour: 'blue', sure: 93 });
  assert.deepEqual(col.colourQueue(now + 10 * DAY).map((x) => x.v.id), [dark.id]);
  await col.readColours(now + 10 * DAY, { ai });
  const out = [];
  ph.photoProposals(now + 10 * DAY, out, []);
  assert.ok(out.some((p) => p.data.vehicleId === dark.id && p.data.value === 'Blue'));
});
