// Налог/ОСАГО, КАСКО и сервисная книжка техники: состояния, загрузка дат из Excel, напоминания
// в группу, записи ТО и «следующее ТО». Данные выдуманные (госномера, модели, владельцы).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const { saveVehicle, getVehicle } = await import('../src/fleetStore.js');
const care = await import('../src/vehicleCare.js');

const owner = { email: 'boss@test', name: 'Boss', role: 'owner' };
const mech = { email: 'mech@test', name: 'Mechanic', role: 'service' };
const err = (code) => (e) => e.code === code;

const scooter = saveVehicle({ plate: 'กข 1111 Phuket', type: 'scooter', brand: 'Honda', model: 'Click', clientModel: 'Honda Click' }, owner.email);
const car = saveVehicle({ plate: '2222', type: 'car', brand: 'Toyota', model: 'Yaris', clientModel: 'Toyota Yaris', taxUntil: '2027-01-20' }, owner.email);
const bike = saveVehicle({ plate: '3333', type: 'motorcycle', brand: 'Yamaha', model: 'XMAX', clientModel: 'Yamaha XMAX', taxUntil: '2026-12-01', mileage: 5000 }, owner.email);

/* --------------------------------------------------------------- Excel */

/** Простейший .xlsx (zip без сжатия): строки → лист с текстом и числами */
function xlsxOf(rows) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const col = (i) => String.fromCharCode(65 + i);
  const sheet = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => {
    if (v === null || v === undefined) return '';
    const ref = `${col(ci)}${ri + 1}`;
    return typeof v === 'number' ? `<c r="${ref}"><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`;
  }).join('')}</row>`).join('')}</sheetData></worksheet>`;
  const files = {
    'xl/workbook.xml': '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Fleet" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Target="worksheets/sheet1.xml" Id="rId1" Type="worksheet"/></Relationships>',
    'xl/worksheets/sheet1.xml': sheet
  };
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, 'utf8');
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = zlib.crc32 ? zlib.crc32(data) : 0;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nameBuf.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nameBuf.length, 28); ch.writeUInt32LE(offset, 42);
    locals.push(lh, nameBuf, data);
    central.push(ch, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${Buffer.concat([...locals, cd, end]).toString('base64')}`;
}

const FILE_ROWS = [
  ['Учёт ОСАГО — автопарк'],
  [],
  ['№', 'Название', 'Гос. номер', 'Собственник', 'ОСАГО до', 'КАСКО до'],
  [1, 'Honda Click', 'กข 1111', 'Invented Owner A', '17.08.2027', null],
  [2, 'Toyota Yaris', '2222', 'Invented Owner B', '20.01.2027', '05.03.2027'],
  [3, 'Yamaha XMAX', '3333', 'Invented Owner C', null, null],
  [4, 'Ford Ranger', '9999', 'Invented Owner D', '01.02.2027', null]
];

test('даты из ячеек: дд.мм.гггг, число Excel, ISO; мусор — null', () => {
  assert.equal(care.cellDate('17.08.2027'), '2027-08-17');
  assert.equal(care.cellDate('1/2/2027'), '2027-02-01');
  assert.equal(care.cellDate(46000), '2025-12-09');
  assert.equal(care.cellDate('2027-03-05T00:00:00'), '2027-03-05');
  assert.equal(care.cellDate('31.02.2027'), null);
  assert.equal(care.cellDate('soon'), null);
  assert.equal(care.cellDate(null), null);
});

test('лист: заголовок не в первой строке, колонки находятся по названию', () => {
  const rows = care.parseDocsSheet(FILE_ROWS);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows[0], { row: 4, name: 'Honda Click', plate: 'กข 1111', tax: '2027-08-17', casco: null, taxRaw: '17.08.2027', cascoRaw: '' });
  assert.equal(rows[1].casco, '2027-03-05');
  assert.equal(care.parseDocsSheet([['A', 'B'], [1, 2]]), null);
});

test('загрузка из Excel: сначала показ, запись по кнопке; пустая дата не стирает; чужих имён в ответе нет', () => {
  const file = xlsxOf(FILE_ROWS);
  const preview = care.importDocs({ file }, owner);
  const by = Object.fromEntries(preview.rows.map((r) => [r.plate, r]));
  assert.equal(by['กข 1111'].status, 'update');
  assert.deepEqual(by['กข 1111'].changes.tax, [null, '2027-08-17']);
  assert.equal(by['2222'].status, 'update');
  assert.deepEqual(Object.keys(by['2222'].changes), ['casco']);
  assert.equal(by['3333'].status, 'no_date');
  assert.equal(by['9999'].status, 'not_found');
  assert.deepEqual(preview.counts, { update: 2, same: 0, not_found: 1, no_plate: 0, no_date: 1 });
  assert.equal(preview.applied, false);
  assert.equal(getVehicle(scooter.id).taxUntil, '');
  assert.ok(!JSON.stringify(preview).includes('Invented Owner'));

  const done = care.importDocs({ file, apply: true }, owner);
  assert.equal(done.written, 2);
  assert.equal(getVehicle(scooter.id).taxUntil, '2027-08-17');
  assert.equal(getVehicle(car.id).cascoUntil, '2027-03-05');
  // Пустая дата в файле — дата в портале на месте
  assert.equal(getVehicle(bike.id).taxUntil, '2026-12-01');
  // Повтор — всё уже так же
  assert.equal(care.importDocs({ file }, owner).counts.same, 2);
  assert.throws(() => care.importDocs({ file: 'data:text/plain;base64,aGVsbG8=' }, owner), err('bad_file'));
  assert.throws(() => care.importDocs({ file: xlsxOf([['x', 'y'], ['1', '2']]) }, owner), err('no_columns'));
});

test('срок налога: истёк / меньше 30 дней / в порядке; «Продлено» ставит новую дату', () => {
  const today = '2026-12-08';
  assert.deepEqual(care.docState('2026-12-01', today), { until: '2026-12-01', days: -7, level: 'expired' });
  assert.equal(care.docState('2027-01-07', today).level, 'soon');
  assert.equal(care.docState('2027-01-08', today).level, 'ok');
  assert.equal(care.docState('', today), null);
  const v = care.renewDoc({ vehicleId: bike.id, doc: 'tax', until: '2027-12-01' }, owner);
  assert.equal(v.taxUntil, '2027-12-01');
  care.renewDoc({ vehicleId: bike.id, doc: 'tax', until: '2026-12-01' }, owner);
  assert.throws(() => care.renewDoc({ vehicleId: bike.id, doc: 'oil', until: '' }, owner), err('bad_doc'));
  assert.throws(() => care.renewDoc({ vehicleId: bike.id, doc: 'tax', until: '01.12.2027' }, owner), err('bad_date'));
});

test('напоминания: за 30 и 7 дней, в день окончания и раз в неделю; продлили — заново', () => {
  const v = { id: 7, plate: '7777', clientModel: 'Test Scooter', taxUntil: '2027-01-01' };
  const sent = new Set();
  const due = (today) => care.dueTaxReminders([v], today, (k) => sent.has(k));
  assert.equal(due('2026-11-30').length, 0);
  assert.equal(due('2026-12-02')[0].key, 'tax:7:2027-01-01:30');
  sent.add('tax:7:2027-01-01:30');
  assert.equal(due('2026-12-10').length, 0);
  assert.equal(due('2026-12-27')[0].key, 'tax:7:2027-01-01:7');
  sent.add('tax:7:2027-01-01:7');
  assert.equal(due('2027-01-01')[0].key, 'tax:7:2027-01-01:x0');
  sent.add('tax:7:2027-01-01:x0');
  assert.equal(due('2027-01-05').length, 0);
  assert.equal(due('2027-01-08')[0].key, 'tax:7:2027-01-01:x1');
  // Продлили — новая дата, этапы заново
  assert.equal(care.dueTaxReminders([{ ...v, taxUntil: '2028-01-01' }], '2027-12-05', (k) => sent.has(k))[0].key, 'tax:7:2028-01-01:30');

  const text = care.taxReminderText([
    { vehicle: v, until: '2026-12-01', days: -7 },
    { vehicle: { ...v, plate: '8888' }, until: '2026-12-08', days: 0 },
    { vehicle: { ...v, plate: '9999' }, until: '2026-12-15', days: 7 }
  ], '2026-12-08');
  assert.match(text, /Expired 01\.12\.2026 \(7 days ago\): Test Scooter #7777/);
  assert.match(text, /Expires today 08\.12\.2026: Test Scooter #8888/);
  assert.match(text, /in 7 days/);
  assert.match(text, /\[portal #tax-2026-12-08\]$/);
});

test('отправка: ночью и без рабочей группы — ничего; не ушло — не помечаем', async () => {
  const noon = Date.parse('2026-12-08T12:00:00+07:00');
  assert.equal((await care.sendTaxReminders(Date.parse('2026-12-08T21:00:00+07:00'))).status, 'night');
  assert.equal((await care.sendTaxReminders(noon)).status, 'off');
  db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: 'g1@g.us' }));
  const r = await care.sendTaxReminders(noon);
  assert.equal(r.status, 'failed');
  // Не ушло — в следующий раз попробуем снова
  assert.ok(care.dueTaxReminders([getVehicle(bike.id)], '2026-12-08').length > 0);
  db.setSetting('wabot_settings', '{}');
});

test('интервалы ТО: по умолчанию, сохранение, проверка', () => {
  assert.deepEqual(care.careIntervals().scooter, { km: 3000, months: 3 });
  const set = care.setCareIntervals({ scooter: { km: '2,500', months: 2 }, motorcycle: { km: 6000, months: 6 }, car: { km: 10000, months: 6 } });
  assert.deepEqual(set.scooter, { km: 2500, months: 2 });
  assert.throws(() => care.setCareIntervals({ scooter: { km: 50, months: 2 }, motorcycle: { km: 6000, months: 6 }, car: { km: 10000, months: 6 } }), err('bad_interval'));
  care.setCareIntervals(care.DEFAULT_INTERVALS);
  assert.equal(care.addMonths('2027-01-31', 1), '2027-02-28');
  assert.equal(care.addMonths('2026-12-08', 3), '2027-03-08');
});

test('сервисная книжка: масло сдвигает следующее ТО; без масла — только пробег', () => {
  const today = '2026-12-08';
  const r1 = care.addServiceRecord(scooter.id, { day: '2026-09-01', km: 7000, note: 'first' }, mech, 'card', today);
  assert.deepEqual(r1.works, ['oil', 'oil_filter']);
  let v = getVehicle(scooter.id);
  assert.equal(v.serviceDate, '2026-09-01');
  assert.equal(v.nextServiceKm, 10000);
  assert.equal(v.nextServiceDate, '2026-12-01');
  assert.equal(v.mileage, 7000);
  assert.equal(care.serviceState(v, today).level, 'due');

  care.addServiceRecord(scooter.id, { day: '2026-12-08', km: 9200, works: ['brakes'] }, mech, 'card', today);
  v = getVehicle(scooter.id);
  assert.equal(v.mileage, 9200);
  assert.equal(v.nextServiceKm, 10000);

  const r3 = care.addServiceRecord(scooter.id, { day: '2026-12-08', km: 9300, works: { oil: true, oil_filter: true, air_filter: true } }, mech, 'card', today);
  v = getVehicle(scooter.id);
  assert.deepEqual(r3.works, ['oil', 'oil_filter', 'air_filter']);
  assert.equal(v.nextServiceKm, 12300);
  assert.equal(v.nextServiceDate, '2027-03-08');
  assert.equal(care.serviceState(v, today).level, 'ok');
  // Старая запись с маслом задним числом «следующее ТО» не трогает
  care.addServiceRecord(scooter.id, { day: '2026-10-01', km: 8000, works: ['oil'] }, mech, 'card', today);
  assert.equal(getVehicle(scooter.id).nextServiceKm, 12300);

  const book = care.serviceBook(scooter.id, today);
  assert.equal(book.records.length, 4);
  assert.equal(book.records[0].day, '2026-12-08');
  assert.deepEqual(book.interval, { km: 3000, months: 3 });

  assert.throws(() => care.addServiceRecord(scooter.id, { day: '2026-12-09' }, mech, 'card', today), err('future_day'));
  assert.throws(() => care.addServiceRecord(scooter.id, { km: 'abc' }, mech, 'card', today), err('bad_km'));
  assert.throws(() => care.addServiceRecord(scooter.id, { works: [] }, mech, 'card', today), err('empty'));
  assert.throws(() => care.addServiceRecord(999, {}, mech, 'card', today), err('not_found'));

  // Ошибочную последнюю запись с маслом убрали — следующее ТО по предыдущей
  assert.throws(() => care.deleteServiceRecord(r3.id, { email: 'other@test' }, false), err('not_allowed'));
  care.deleteServiceRecord(r3.id, mech, false);
  v = getVehicle(scooter.id);
  assert.equal(v.serviceDate, '2026-10-01');
  assert.equal(v.nextServiceKm, 11000);
  assert.equal(care.serviceBook(scooter.id, today).records.length, 3);
});

test('следующее ТО: «скоро» по пробегу (10% интервала, не меньше 300 км) и по дате (14 дней)', () => {
  const iv = care.DEFAULT_INTERVALS;
  const base = { type: 'car', nextServiceKm: 20000, nextServiceDate: '2027-06-01' };
  assert.equal(care.serviceState({ ...base, mileage: 18999 }, '2026-12-08', iv).level, 'ok');
  assert.equal(care.serviceState({ ...base, mileage: 19000 }, '2026-12-08', iv).level, 'soon');
  assert.equal(care.serviceState({ ...base, mileage: 20000 }, '2026-12-08', iv).level, 'due');
  assert.equal(care.serviceState({ ...base, mileage: 1000 }, '2027-05-20', iv).level, 'soon');
  assert.equal(care.serviceState({ type: 'car', mileage: 1000 }, '2026-12-08', iv).level, 'unknown');
  assert.equal(care.serviceState({ type: 'scooter', nextServiceKm: 3000, mileage: 2701 }, '2026-12-08', iv).level, 'soon');
});

test('операция не завершилась — её записи ТО убираются', () => {
  const today = '2026-12-08';
  const before = getVehicle(car.id).nextServiceKm;
  care.addServiceRecord(car.id, { day: today, km: 15000 }, mech, 'op:42', today);
  assert.equal(getVehicle(car.id).nextServiceKm, 25000);
  assert.equal(care.dropServiceOfOp(42, owner), 1);
  assert.equal(care.serviceBook(car.id, today).records.length, 0);
  assert.equal(before, null);
});

test('для «Обзора»: налог истёк или скоро — по сроку', () => {
  const list = care.taxAlerts('2026-12-08');
  assert.deepEqual(list.map((a) => [a.vehicle.plate, a.level]), [['3333', 'expired']]);
  const soon = care.taxAlerts('2026-12-25');
  assert.deepEqual(soon.map((a) => [a.vehicle.plate, a.level]), [['3333', 'expired'], ['2222', 'soon']]);
});
