// Повтор отчёта в рабочей группе (решение владельца 13.12): тот же отчёт через секунды, отличается только
// упоминанием @ — не вторая аренда, а повтор; фото — к первому; исправление в повторе при тех же датах —
// в первый отчёт; другие даты — уже другой отчёт; удалили первый — считается повтор. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const journal = await import('../src/journal/journal.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { statusHistories, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { invalidateFleet } = await import('../src/fleet.js');

const boss = { email: 'boss@test.dev', name: 'Test Boss', role: 'admin' };
saveVehicle({ plate: '7721', type: 'scooter', brand: 'Honda', model: 'ADV 350', clientModel: 'Honda ADV 350' }, boss.email);
saveVehicle({ plate: '7722', type: 'scooter', brand: 'Honda', model: 'Click', clientModel: 'Honda Click' }, boss.email);
saveVehicle({ plate: '7723', type: 'car', brand: 'Toyota', model: 'Yaris', clientModel: 'Toyota Yaris' }, boss.email);

const RENT = (plate, { ret = '27.12.26', who = '@66800000001', price = '3,500' } = {}) =>
  `Rented\n\nHonda ADV 350 #${plate}\n\nDate: 20.12.26\nReturn: ${ret}\nDay: 7\nContact: Test Client +66 81 555 0101\nPrice: 500 * 7 = ${price} thb\nDeposit received: 300 usd (cash ${who})`;

let clock = Date.parse('2026-12-20T03:00:00.000Z');
const store = (id, text, { gap = 5000, author = '66800000009', source = 'live' } = {}) => {
  clock += gap;
  return journal.storeMessage({ id, source, ts: new Date(clock).toISOString(), author, authorName: 'Test Writer', text, mediaCount: 0 });
};
const rowOf = (id) => db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(id);
// Все аренды машины: закончившиеся (rents) и идущая (rent). Повтор раньше закрывал первую аренду и открывал вторую
const rentsOf = (plate) => {
  invalidateStatuses(); invalidateFleet();
  const h = statusHistories().get(plate);
  return [...(h?.rents || []), ...(h?.rent ? [h.rent] : [])];
};
// Фото без подписи — отдельное сообщение
const photo = (msgId) => {
  journal.storeMessage({ id: msgId, source: 'live', ts: new Date(clock + 1000).toISOString(), author: '66800000009', authorName: 'Test Writer', text: '', mediaCount: 1 });
  return journal.saveMedia(msgId, Buffer.from([0xff, 0xd8, 1]), 'image/jpeg');
};
const mediaOf = (id) => db.raw.prepare('SELECT report_id FROM wa_media WHERE id = ?').get(id)?.report_id;

test('отличается только @ — повтор: не учитывается, одна аренда, фото повтора — к первому', () => {
  store('R1', RENT('7721', { who: '@66800000001' }));
  const p = photo('R1P');
  const second = store('R2', RENT('7721', { who: '@123456789012345' }));
  assert.equal(second.repeatOf, 'R1');
  assert.equal(rowOf('R2').status, 'ignored');
  assert.equal(rowOf('R2').repeat_of, 'R1');
  assert.notEqual(rowOf('R1').status, 'ignored');
  assert.deepEqual(rentsOf('7721').map((r) => r.ref), ['R1'], 'одна аренда, не две');
  // Повтор — подпись под фото: его фото приходит следом за текстом и тоже идёт к первому отчёту
  const late = journal.saveMedia('R2', Buffer.from([0xff, 0xd8, 2]), 'image/jpeg');
  assert.equal(mediaOf(late), 'R1', 'фото к повтору — у первого отчёта');
  assert.ok(p);
  // В журнале у первого видно, что отправлен дважды
  const ev = journal.toEvent(rowOf('R1'), new Map(), true);
  assert.equal(ev.repeats?.length, 1);
});

test('в повторе исправили сумму при тех же датах — первый отчёт получает исправленный текст', () => {
  store('S1', RENT('7722', { price: '3,500' }).replace('ADV 350', 'Click'));
  store('S2', RENT('7722', { price: '3,600' }).replace('ADV 350', 'Click'));
  assert.equal(rowOf('S2').repeat_of, 'S1');
  assert.match(rowOf('S1').text, /3,600/);
  assert.deepEqual(rentsOf('7722').map((r) => r.ref), ['S1']);
});

test('другие даты — не повтор; другой автор — не повтор; позже 10 минут — не повтор', () => {
  store('D1', RENT('7723').replace('Honda ADV 350', 'Toyota Yaris'));
  store('D2', RENT('7723', { ret: '29.12.26' }).replace('Honda ADV 350', 'Toyota Yaris'));
  assert.equal(rowOf('D2').repeat_of, null);
  store('D3', RENT('7723', { ret: '29.12.26' }).replace('Honda ADV 350', 'Toyota Yaris'), { author: '66800000008' });
  assert.equal(rowOf('D3').repeat_of, null);
  store('D4', RENT('7723', { ret: '29.12.26' }).replace('Honda ADV 350', 'Toyota Yaris'), { gap: 11 * 60000 });
  assert.equal(rowOf('D4').repeat_of, null);
});

test('удалили первый отчёт — считается повтор, фото переходят к нему', () => {
  clock += 3600000;
  store('V1', RENT('7721', { ret: '30.12.26' }));
  const p = photo('V1P');
  store('V2', RENT('7721', { ret: '30.12.26', who: '@99' }));
  assert.equal(rowOf('V2').repeat_of, 'V1');
  journal.revokeMessage('V1');
  assert.equal(rowOf('V1').status, 'ignored');
  assert.equal(rowOf('V2').repeat_of, null);
  assert.notEqual(rowOf('V2').status, 'ignored');
  assert.equal(mediaOf(p), 'V2');
});

test('переразбор старых сообщений не возвращает повтор в учёт', () => {
  db.raw.prepare("UPDATE wa_messages SET parser = 0 WHERE id IN ('R2', 'S2')").run();
  journal.reparseStale();
  assert.equal(rowOf('R2').status, 'ignored');
  assert.equal(rowOf('S2').status, 'ignored');
});

test('разовая склейка старых пар: повтор, пришедший до правила, склеивается; второй запуск ничего не меняет', () => {
  clock += 3600000;
  store('O1', RENT('7722', { ret: '31.12.26' }).replace('ADV 350', 'Click'));
  store('O2', RENT('7722', { ret: '31.12.26', who: '@77' }).replace('ADV 350', 'Click'));
  // Как было до правила: оба учитываются
  db.raw.prepare("UPDATE wa_messages SET repeat_of = NULL, status = 'ok' WHERE id = 'O2'").run();
  const glued = journal.glueOldRepeats('2026-12-01T00:00:00.000Z');
  assert.deepEqual(glued.map((g) => [g.repeat, g.of]), [['O2', 'O1']]);
  assert.equal(rowOf('O2').status, 'ignored');
  assert.deepEqual(journal.glueOldRepeats('2026-12-01T00:00:00.000Z'), []);
});

test('наблюдатель прислал фото повторно — одно фото; другое фото того же размера — отдельно', () => {
  journal.storeMessage({ id: 'MEDIA-TWICE', source: 'live', ts: new Date(clock).toISOString(), author: '66800000009', authorName: 'Test Writer', text: '', mediaCount: 1 });
  const one = Buffer.from([0xff, 0xd8, 7, 1]);
  const id = journal.saveMedia('MEDIA-TWICE', one, 'image/jpeg');
  assert.equal(journal.saveMedia('MEDIA-TWICE', Buffer.from(one), 'image/jpeg'), id);
  assert.notEqual(journal.saveMedia('MEDIA-TWICE', Buffer.from([0xff, 0xd8, 7, 2]), 'image/jpeg'), id);
});
