// 🔎 Аналитик читает фото рабочей группы: сортировка (дешёвая модель), чтение панели и техпаспорта,
// предложения в карточку (пустое — сам, расхождение — вопрос), отмена, отметка «📷 с фото», лимиты на день,
// старые фото за год, просьба «пришлите фото техпаспорта». ИИ подменён. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const journal = await import('../src/journal/journal.js');
const ph = await import('../src/analystPhotos.js');
const { saveVehicle, getVehicle, updateVehicleStats } = await import('../src/fleetStore.js');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
// Каждое фото — с меткой внутри: подменённый ИИ по ней узнаёт, какое это фото
const tagged = new Map();
const jpeg = (tag) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`TAG:${tag}:END`, 'latin1'), Buffer.from([0xff, 0xd9])]);
const idOf = (img) => tagged.get(/TAG:(.+?):END/.exec(Buffer.from(img.data, 'base64').toString('latin1'))?.[1]);

const car = (plate, extra = {}) => getVehicle(saveVehicle({ plate, type: 'scooter', brand: 'Test', model: `Photo ${plate}`, clientModel: `Test Photo ${plate}`, ...extra }, 'admin@test').id);

let n = 0;
/** Сообщение группы с госномером и фото; kinds — что «увидит» сортировка у каждого фото */
const report = (plate, text, ms, photos = 1) => {
  const id = `TPH_${++n}`;
  journal.storeMessage({ id, source: 'live', ts: iso(ms), author: '66800000051', authorName: 'Test Writer', text, mediaCount: photos });
  if (plate && !db.raw.prepare('SELECT 1 FROM wa_message_plates WHERE message_id = ?').get(id)) {
    run("INSERT INTO wa_message_plates (message_id, plate, role) VALUES (?, ?, 'main')", id, plate);
  }
  const media = [];
  for (let i = 0; i < photos; i += 1) {
    const mediaId = journal.saveMedia(id, jpeg(`${id}.${i}`), 'image/jpeg');
    tagged.set(`${id}.${i}`, mediaId);
    media.push(mediaId);
  }
  return { id, media };
};

// Подменённый ИИ: сортировка по таблице фото → вид, чтение по таблице фото → ответ
const kinds = new Map();
const reads = new Map();
const calls = { sheet: 0, sort: 0, read: 0 };
let sheetImgs = [];
const ai = {
  sheet: async (images) => { calls.sheet += 1; sheetImgs = images; return 'SHEET'; },
  sort: async (images, sheet) => {
    calls.sort += 1;
    // С листом номера с 1, без листа — с 0
    return images.map((img, i) => ({ n: sheet ? i + 1 : i, kind: kinds.get(idOf(img)) || 'other' }));
  },
  read: async (kind, img) => { calls.read += 1; return reads.get(idOf(img)) || null; }
};

test('разбор ответа ИИ: тайский год, VIN, пробег', () => {
  const b = ph.cleanRead('book', { isBook: true, plate: 'กข 7101', vin: 'mlhjf-1234 567', year: 2567, color: 'Black', brand: 'Honda', model: 'PCX', regDate: '2567-03-10', sure: 96 });
  assert.equal(b.year, 2024, 'тайский год − 543');
  assert.equal(b.vin, 'MLHJF1234567');
  assert.equal(b.regDate, '2024-03-10');
  assert.equal(ph.cleanRead('book', { isBook: true, vin: 'AB1', year: 1700, sure: 50 }).vin, '', 'слишком короткий VIN — пусто');
  assert.equal(ph.cleanRead('book', { isBook: true, year: 1700 }).year, 0, 'странный год — 0');
  const d = ph.cleanRead('dashboard', { isDashboard: true, km: 12345.6, unit: 'km', fuel: 'half', sure: 90 });
  assert.equal(d.km, 12346);
  assert.equal(d.fuel, 'half');
  assert.equal(ph.cleanRead('dashboard', { isDashboard: true, km: -5, unit: 'x', fuel: 'lots' }).km, 0);
});

test('лимиты на день: по умолчанию 300 / 40 / 200, своё значение сохраняется', () => {
  assert.deepEqual(ph.photoLimits(), { sort: 300, read: 40, back: 200 });
  ph.setPhotoLimits({ read: 25, sort: '', back: -3 });
  assert.deepEqual(ph.photoLimits(), { sort: 300, read: 25, back: 200 });
  ph.setPhotoLimits({ read: 40 });
});

test('проверка фото: сортирует, читает техпаспорт и панель; пустые поля — предложения, клиентские документы не читает', async () => {
  const v1 = car('7101');
  const v2 = car('7102', { vin: 'OLDVIN000111', year: '2020' });
  updateVehicleStats(v2.id, { mileage: 5000 }, 'admin@test');
  const r1 = report('7101', '#7101 returned, all good', now - 3600e3, 3);
  // Пробег 5000 вписали руками только что — фото должно быть новее правки, иначе ручная правка главнее
  const r2 = report('7102', '#7102 docs', now + 30000, 2);
  // r1: техпаспорт, панель, паспорт клиента; r2: техпаспорт (другой VIN), панель
  kinds.set(r1.media[0], 'book'); kinds.set(r1.media[1], 'dashboard'); kinds.set(r1.media[2], 'client_doc');
  kinds.set(r2.media[0], 'book'); kinds.set(r2.media[1], 'dashboard');
  reads.set(r1.media[0], { isBook: true, plate: '7101', vin: 'MLHJF1110001', year: 2023, color: 'White', brand: 'Honda', model: 'PCX', regDate: '2023-05-01', sure: 95 });
  reads.set(r1.media[1], { isDashboard: true, km: 8000, unit: 'km', fuel: 'full', sure: 94 });
  reads.set(r2.media[0], { isBook: true, plate: '7102', vin: 'NEWVIN999222', year: 2020, color: 'Red', brand: 'Yamaha', model: 'NMAX', regDate: '', sure: 92 });
  reads.set(r2.media[1], { isDashboard: true, km: 5300, unit: 'km', fuel: 'half', sure: 90 });
  const res = await ph.photoTick(now, { ai: ai, force: true });
  assert.equal(res.sorted, 5);
  assert.ok(calls.sheet >= 1, 'один лист на пачку');
  assert.equal(res.read, 4, 'панели и техпаспорта; паспорт клиента не читаем');
  const kindsSaved = db.raw.prepare('SELECT kind, COUNT(*) AS n FROM analyst_photo_reads GROUP BY kind').all();
  assert.deepEqual(Object.fromEntries(kindsSaved.map((r) => [r.kind, r.n])), { book: 2, dashboard: 2, client_doc: 1 });
  assert.equal(db.raw.prepare("SELECT read_at FROM analyst_photo_reads WHERE kind = 'client_doc'").get().read_at, null);

  const out = [];
  const hyps = [];
  ph.photoProposals(now, out, hyps);
  const of = (vid, field) => out.find((p) => p.data.vehicleId === vid && p.data.field === field);
  assert.equal(of(v1.id, 'vin').data.value, 'MLHJF1110001');
  assert.equal(of(v1.id, 'vin').confidence, ph.PHOTO_RULES.photo_vin, 'уверен — сам');
  assert.equal(of(v1.id, 'year').data.value, '2023');
  assert.equal(of(v1.id, 'color').data.value, 'White');
  assert.equal(of(v1.id, 'mileage').data.value, 8000, 'пусто в карточке — пишет пробег');
  assert.equal(of(v2.id, 'mileage').data.value, 5300, 'вперёд от 5000 — пишет');
  assert.equal(of(v2.id, 'vin'), undefined, 'VIN в карточке другой — не пишет сам');
  const fix = hyps.find((h) => h.data.vehicleId === v2.id && h.data.field === 'vin');
  assert.ok(fix, 'другой VIN — вопрос');
  assert.equal(fix.data.overwrite, true);
  assert.equal(fix.data.old, 'OLDVIN000111');
  assert.equal(hyps.some((h) => h.data.field === 'color'), false, 'цвет не спорим');

  // Сделать: VIN записан, отметка «📷 с фото»; отмена — поле снова пустое
  const p = of(v1.id, 'vin');
  assert.equal(ph.photoStillValid(p.data), true);
  assert.ok(ph.photoApply(p.data, 'ai:analyst'));
  assert.equal(getVehicle(v1.id).vin, 'MLHJF1110001');
  assert.equal(ph.photoStillValid(p.data), false, 'уже заполнено');
  const marks = ph.photoMarks(now + 120000);
  assert.ok(marks[v1.id]?.vin?.mediaId, 'отметка с фото');
  assert.ok(ph.photoUndo(p.data, 'admin@test'));
  assert.equal(getVehicle(v1.id).vin, '');

  // Пробег: записать и отменить
  const km = of(v2.id, 'mileage');
  assert.ok(ph.photoApply(km.data, 'ai:analyst'));
  assert.equal(getVehicle(v2.id).mileage, 5300);
  assert.equal(ph.photoMarks(now + 240000)[v2.id]?.mileage?.fuel, 'half');
  assert.ok(ph.photoUndo(km.data, 'admin@test'));
  assert.equal(getVehicle(v2.id).mileage, 5000);

  // Ответ на вопрос «какой VIN верный»: фото
  assert.ok(ph.photoDecide(fix, 'NEWVIN999222', { email: 'admin@test.dev', name: 'Test Admin' }));
  assert.equal(getVehicle(v2.id).vin, 'NEWVIN999222');
});

test('пробег в тексте отчёта и на фото расходится больше чем на 100 км — вопрос; не больше — молчит', async () => {
  const v = car('7103');
  updateVehicleStats(v.id, { mileage: 1000 }, 'admin@test');
  const a = report('7103', '#7103 return km 2000', now - 1800e3, 1);
  run("UPDATE wa_messages SET data = ? WHERE id = ?", JSON.stringify({ fields: { mileage: [{ plate: '7103', km: 2000 }] } }), a.id);
  kinds.set(a.media[0], 'dashboard');
  reads.set(a.media[0], { isDashboard: true, km: 2600, unit: 'km', fuel: 'quarter', sure: 93 });
  await ph.checkPhotos(now, { ai });
  const out = [];
  const hyps = [];
  ph.photoProposals(now, out, hyps);
  const h = hyps.find((x) => x.data.vehicleId === v.id && x.data.field === 'mileage');
  assert.ok(h, 'расхождение 600 км — вопрос');
  assert.equal(h.data.textKm, 2000);
  assert.deepEqual(h.data.values.map((x) => x.value), ['2000', '2600']);
  assert.equal(out.some((p) => p.data.vehicleId === v.id && p.data.field === 'mileage'), false);
});

test('техпаспорт с госномером другой машины — вопрос «чей»; ответ привязывает фото', async () => {
  const va = car('7104');
  const vb = car('7105');
  const r = report('7104', '#7104 photos', now - 1200e3, 1);
  kinds.set(r.media[0], 'book');
  reads.set(r.media[0], { isBook: true, plate: '7105', vin: 'CHASSIS55501', year: 2022, color: '', brand: '', model: '', regDate: '', sure: 97 });
  await ph.checkPhotos(now, { ai });
  const out = [];
  const hyps = [];
  ph.photoProposals(now, out, hyps);
  const w = hyps.find((h) => h.data.mode === 'which' && h.data.photo.mediaId === r.media[0]);
  assert.ok(w, 'вопрос «чей техпаспорт»');
  assert.equal(w.data.best, String(vb.id));
  assert.equal(out.some((p) => p.data.vehicleId === va.id && p.data.field === 'vin'), false, 'сам не пишет');
  assert.ok(ph.photoDecide(w, String(vb.id), { email: 'admin@test.dev', name: 'Test Admin' }));
  assert.equal(ph.photoStillValid(w.data), false, 'вопрос закрыт');
  const out2 = [];
  ph.photoProposals(now, out2, []);
  const p = out2.find((x) => x.data.vehicleId === vb.id && x.data.field === 'vin');
  assert.equal(p.data.value, 'CHASSIS55501');
  assert.equal(p.confidence, ph.PHOTO_RULES.photo_vin, 'машину подтвердил человек — полная уверенность');
});

test('старые фото за год: не больше лимита в день, читаются только техпаспорта; потом — просьба прислать техпаспорт', async () => {
  ph.setPhotoLimits({ back: 2 });
  const old = car('7106');
  const r = report('7106', '#7106 old', now - 40 * 86400e3, 3);
  kinds.set(r.media[0], 'book'); kinds.set(r.media[1], 'dashboard'); kinds.set(r.media[2], 'vehicle');
  reads.set(r.media[0], { isBook: true, plate: '7106', vin: 'OLDBOOK00001', year: 2019, color: '', brand: '', model: '', regDate: '', sure: 91 });
  const before = ph.backfillState(now);
  assert.equal(before.left, 3);
  // Дневной лимит делится на оставшиеся проверки дня: четыре проверки — не больше 2 за день
  let back = 0;
  for (let i = 0; i < 4; i += 1) back += (await ph.checkPhotos(now, { ai })).back;
  assert.equal(back, 2, 'не больше лимита на день');
  assert.equal(ph.backfillState(now).finished, false);
  assert.deepEqual(ph.regbookAskList(now), [], 'пока старые фото не просмотрены — не просим');
  // Следующий день
  const tomorrow = now + 86400e3;
  for (let i = 0; i < 4; i += 1) await ph.checkPhotos(tomorrow, { ai });
  assert.equal(ph.backfillState(tomorrow).finished, true);
  const dash = db.raw.prepare('SELECT read_at FROM analyst_photo_reads WHERE media_id = ?').get(r.media[1]);
  assert.equal(dash.read_at, null, 'старую панель не читаем');
  const book = db.raw.prepare('SELECT read_at FROM analyst_photo_reads WHERE media_id = ?').get(r.media[0]);
  assert.ok(book.read_at, 'старый техпаспорт прочитан');
  // Просьба: у кого нет VIN или года и техпаспорта на фото нет
  const ask = ph.regbookAskList(tomorrow);
  const plates = ask.map((x) => x.plate);
  assert.equal(plates.includes('7106'), false, 'техпаспорт есть на фото');
  assert.ok(plates.includes('7103'), 'нет VIN и техпаспорта — просим');
  assert.deepEqual(ask.find((x) => x.plate === '7103').missing.sort(), ['vin', 'year']);
  assert.equal(old.vin, '');
  ph.setPhotoLimits({ back: 200 });
});

test('ответ на просьбу: фото техпаспорта читается сразу и привязывается к машине', async () => {
  const v = car('7107');
  const r = report('', 'here', now - 600e3, 1);
  reads.set(r.media[0], { isBook: true, plate: '', vin: 'REPLYVIN0007', year: 2021, color: 'Blue', brand: '', model: '', regDate: '', sure: 90 });
  const got = await ph.readReplyBooks(r.id, v.id, { ai });
  assert.equal(got.length, 1);
  assert.equal(db.raw.prepare('SELECT vehicle_id FROM analyst_photo_reads WHERE media_id = ?').get(r.media[0]).vehicle_id, v.id);
  const out = [];
  ph.photoProposals(now, out, []);
  const p = out.find((x) => x.data.vehicleId === v.id && x.data.field === 'vin');
  assert.equal(p.data.value, 'REPLYVIN0007');
  assert.equal(p.confidence, ph.PHOTO_RULES.photo_vin);
});

test('часы проверки: 11, 14, 17, 20 по Бангкоку, один раз на час', () => {
  const at = (h) => Date.parse(`2026-12-14T${String(h).padStart(2, '0')}:10:00+07:00`);
  db.setSetting('analyst.photo_slot', '');
  assert.equal(ph.photoSlot(at(9)), null, 'до 11 — нет');
  assert.equal(ph.photoSlot(at(11)), '2026-12-14T11');
  db.setSetting('analyst.photo_slot', '2026-12-14T11');
  assert.equal(ph.photoSlot(at(12)), null, 'в 11 уже было');
  assert.equal(ph.photoSlot(at(15)), '2026-12-14T14');
});
