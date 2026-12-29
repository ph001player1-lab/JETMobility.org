/** Две машины с одинаковыми цифрами на номере: «1กย 7700» и «2กง 7700» (plateTwins.js). Номера и клиенты выдуманы. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'twins-'));
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { twinText, twinPick, twinDoubt, twinTail, plateParts } = await import('../src/plateTwins.js');
const J = await import('../src/journal/journal.js');
const { aiFix, numberInText } = await import('../src/analystObserver.js');
const { matchRead } = await import('../src/inventoryMatch.js');
const { vehicleByPhoto } = await import('../src/ai/proposal.js');
const { plateOf } = await import('../src/finDaily.js');

const REF = new Date('2026-12-29T05:00:00Z');
const roles = (text) => (J.parseReport(text, REF).plates || []).map((p) => `${p.plate}:${p.role}`);

saveVehicle({ plate: '7700', type: 'motorcycle', brand: 'DUCATI', model: 'MONSTER 937cc', clientModel: 'Ducati Monster 937' }, 'test');

test('пока такая машина одна, ничего не меняется', () => {
  assert.equal(twinText('Filano #7700'), 'Filano #7700');
  assert.equal(twinPick('7700', 'Filano'), null);
  assert.deepEqual(roles('Rented\nGrand Filano #7700\n\nFrom: 29.12.26\nTo: 31.12.26\nRent: 1,000 thb'), ['7700:main']);
});

test('вторую заводят с полным номером', () => {
  assert.throws(() => saveVehicle({ plate: '7700', type: 'scooter', brand: 'YAMAHA', model: 'GRAND FILANO' }, 'test'), (e) => e.code === 'plate_taken');
  saveVehicle({ plate: '2กง 7700', type: 'scooter', brand: 'YAMAHA', model: 'GRAND FILANO 2 Red', clientModel: 'Yamaha Grand Filano' }, 'test');
  assert.deepEqual(plateParts('2กง 7700'), { letters: '2กง', tail: '7700' });
  assert.equal(twinTail('27700'), '7700');
  assert.equal(twinTail('7700'), null);
});

test('модель рядом с номером решает — с опечатками, по-русски, без «#»', () => {
  for (const t of ['Grand Filano #7700', 'filanno #7700', 'Филано #7700', 'Yamaha Filano # 7700', 'Filano 7700 is ready', '#7700 Filano', 'Filano (7700)', '#2กง 7700', '2 กง-7700']) {
    assert.match(twinText(t), /27700/, t);
  }
  for (const t of ['Ducati Monster #7700', 'monstr #7700', 'Монстр #7700', '#1กย 7700', 'Fuel: 20% (Ducati #7700)']) assert.doesNotMatch(twinText(t), /27700/, t);
});

test('пробег, сумма, дата и телефон — не номер', () => {
  for (const t of ['Filano #7700\nMileage: 7700', 'Filano #7700\nRent: 7700 thb', 'Filano #7700\nContact: +66 80 000 7700', 'Filano #7700\nTotal: 7,700']) {
    assert.equal(twinText(t).split('\n')[1], t.split('\n')[1], t);
  }
});

test('отчёт встаёт к своей машине, текст остаётся как написал автор', () => {
  assert.deepEqual(roles('Rented\nGrand Filano #7700\n\nMileage: 5000\nFrom: 29.12.26\nTo: 31.12.26\nRent: 1,000 thb'), ['27700:main']);
  assert.deepEqual(roles('Rented\nDucati Monster #7700\n\nFrom: 29.12.26\nTo: 31.12.26\nRent: 9,000 thb'), ['7700:main']);
  assert.deepEqual(roles('changed the bikes\nFrom: Ducati Monster #7700\nTo: Grand Filano #7700\n\nFuel: 20% (Ducati #7700)'), ['7700:from', '27700:to']);
  const q = J.parseReport('Grand Filano #7700 is available for rent.', REF);
  assert.equal(q.plates[0].plate, '27700');
  assert.doesNotMatch(JSON.stringify(q.fields), /27700/);
});

test('ИИ назвал только цифры — машину всё равно ставит код', () => {
  const text = 'Rented\nGrand Filano #7700\n\nFrom: 29.12.26\nTo: 31.12.26';
  const rec = { kind: 'issue', main: ['27700'], from: null, to: null, dFrom: '2026-12-29', dTo: '2026-12-31' };
  assert.deepEqual(aiFix(rec, { kind: 'issue', plate: '7700', model: 'Grand Filano', from: '2026-12-29', to: '2026-12-31' }, text).diff, []);
  assert.ok(numberInText('27700', text));
  assert.ok(!numberInText('27700', 'Grand Filano #7710'));
});

test('модели нет — спрашиваем, ответ «Filano» ставит машину', () => {
  assert.equal(twinDoubt('Returned\n#7700').length, 2);
  assert.equal(twinDoubt('Returned\n#7700', 'Filano'), null);
  assert.equal(twinDoubt('Returned\nMonster #7700'), null);
  assert.equal(twinDoubt('Returned\nHonda PCX #7701'), null);
  assert.equal(twinPick('7700', '', 'Returned\n#7700\nit is filano'), '27700');
});

test('фото и инвентаризация: буквы таблички или модель', () => {
  const read = (x) => ({ legible: 'clear', number: '7700', ...x });
  const fleet = [{ vehicleId: 1, key: '7700', plate: '7700', model: 'Ducati Monster 937', type: 'motorcycle' }, { vehicleId: 2, key: '27700', plate: '2กง 7700', model: 'Yamaha Grand Filano', type: 'scooter' }];
  assert.equal(matchRead(read({ plate: '2กง 7700', model: '', kind: 'unknown' }), fleet).vehicle.vehicleId, 2);
  assert.equal(matchRead(read({ plate: '7700', model: 'Yamaha Grand Filano', kind: 'scooter' }), fleet).vehicle.vehicleId, 2);
  assert.equal(matchRead(read({ plate: '1กย 7700', model: 'Ducati Monster 937', kind: 'motorcycle' }), fleet).vehicle.vehicleId, 1);
  const unknown = matchRead(read({ plate: '7700', kind: 'unknown' }), fleet);
  assert.equal(unknown.status, 'unsure');
  assert.equal(unknown.candidates.length, 2);
  assert.equal(vehicleByPhoto({ plate: '2กง 7700', plateNumber: '7700', model: '' }).vehicle.plate, '2กง 7700');
  assert.equal(vehicleByPhoto({ plate: '7700', plateNumber: '7700', model: 'Ducati Monster' }).vehicle.plate, '7700');
  assert.equal(vehicleByPhoto({ plate: '7700', plateNumber: '7700', model: '' }).candidates.length, 2);
});

test('запись бухгалтера и карточка портала', () => {
  assert.equal(plateOf('Yamaha Grand Filano (2กง 7700)'), '27700');
  assert.equal(plateOf('Yamaha Filano #7700'), '27700');
  assert.equal(plateOf('Ducati Monster (7700)'), '7700');
  assert.equal(plateOf('MG3 (2474)'), '2474');
});

test('Аналитик: коротко спрашивает автора и ставит машину по ответу', async () => {
  const { plateProposals } = await import('../src/analystPlates.js');
  const add = (id, text, extra = {}) => {
    const p = J.parseReport(text, new Date());
    db.raw.prepare(`INSERT INTO wa_messages (id, source, ts, author, author_name, text, media_count, kind, status, data, parser) VALUES (?, 'live', ?, 'a', 'Test', ?, 0, ?, 'ok', ?, 3)`)
      .run(id, new Date().toISOString(), text, p.kind, JSON.stringify({ plates: p.plates, fields: { ...p.fields, aiRead: 1 }, ...extra }));
  };
  add('tw1', 'Rented\n#7700\n\nFrom: 29.12.26\nTo: 31.12.26\nRent: 1,000 thb');
  add('tw2', 'Rented\n#7700\n\nFrom: 29.12.26\nTo: 31.12.26\nRent: 1,000 thb', { analystAdd: 'Filano' });
  const out = [];
  const asked = [];
  await plateProposals(Date.now(), out, [], { ask: async (row, t) => asked.push([row.id, t]) });
  assert.deepEqual(asked.map((x) => x[0]), ['tw1']);
  assert.match(asked[0][1], /2 vehicles with the number 7700: .*Monster.* and .*Filano/);
  assert.deepEqual(out.map((p) => [p.data.messageId, p.data.fix.main[0], p.confidence >= 90]), [['tw2', '27700', true]]);
});
