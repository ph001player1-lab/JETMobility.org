// 📱 Статусы техники по перепискам рабочего телефона (владелец 02.01.2027, #915): возврат, выдача и возврат, новый срок,
// перенос брони на другую технику, бронь-двойник, ремонт, «не продаём». Каждый шаг — только если в портале всё ещё по-старому.
// Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { tempDataDir } from './helpers.js';

const dir = tempDataDir();
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const push = await import('../src/push.js');
const { saveVehicle, listVehicles } = await import('../src/fleetStore.js');
const { statusHistories, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { bookingCards } = await import('../src/deals.js');
const { isPaused } = await import('../src/saleStop.js');
const journal = await import('../src/journal/journal.js');
const { statusesByPhone915 } = await import('../src/oneOffFixes.js');

const NOW = Date.now(), HOUR = 3600000;
const day = (n) => new Date(NOW + 7 * HOUR + n * 24 * HOUR).toISOString().slice(0, 10);
const dmy = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(2, 4)}`;
const at = (h) => new Date(NOW - h * HOUR).toISOString();
const seal = (text) => {
  const pub = Buffer.from(push.vapidKeys().pub, 'base64url');
  const e = crypto.createECDH('prime256v1');
  e.generateKeys();
  const eph = e.getPublicKey();
  const key = Buffer.from(crypto.hkdfSync('sha256', e.computeSecret(pub), Buffer.concat([eph, pub]), 'kokon one-off sealed', 32));
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(text), c.final()]);
  return Buffer.concat([eph, iv, c.getAuthTag(), ct]).toString('base64url');
};
let n = 0;
const report = (head, model, plate, from, to, contact, hoursAgo) => journal.storeMessage({ id: `SP${n += 1}`, source: 'live', ts: at(hoursAgo), author: '66800000009', authorName: 'Test Writer',
  mediaCount: 0, text: `${head}\n${model} #${plate}\n\nFrom: ${dmy(day(from))}\nTo: ${dmy(day(to))}\nRent: 2,000 thb\n\nContact\n${contact}` });
const car = (plate, model = 'ADV 350') => saveVehicle({ plate, type: 'scooter', brand: 'Honda', model, clientModel: `Honda ${model}` }, 'boss915@example.com');
const st = (plate) => statusHistories(NOW).get(plate);

test('статусы правятся по словам с рабочего телефона; чужую аренду и уже исправленное не трогаем; повтор ничего не меняет', async () => {
  for (const p of ['7951', '7952', '7953', '7954', '7955', '7956', '7957', '7958']) car(p);
  car('7959', 'Test 500');
  report('Rented', 'Honda ADV 350', '7951', -6, -1, '+66 80 000 0951', 150); // вернули, в группе отчёта нет
  report('Rented', 'Honda ADV 350', '7952', -6, 3, '+66 80 000 0952', 150); // у другого клиента
  report('Booking', 'Honda ADV 350', '7953', -1, 4, '@testnick', 60); // выдали и вернули, в портале бронь
  report('Rented', 'Honda ADV 350', '7954', -6, -1, '+66 80 000 0954', 150); // ездит дальше
  report('Booking', 'Honda ADV 350', '7955', 3, 20, '+66 80 000 0955', 60); // начнёт позже, до этого — 7956
  report('Booking', 'Honda ADV 350', '7957', -1, 20, '@othernick', 60); // вместо неё ездит на 7958
  report('Rented', 'Honda ADV 350', '7958', -1, 20, '@othernick', 20);
  const v = listVehicles().find((x) => x.plate === '7959');
  (await import('../src/fleetStore.js')).setRepair(v.id, 'in_repair', 'test', day(-1));
  invalidateStatuses();
  assert.ok(st('7951').rent && st('7954').rent && st('7957').bookings.length, 'в портале всё по-старому');

  const file = path.join(dir, 'phone915.txt');
  const back = { at: at(3), note: 'вернули, рабочий телефон' };
  fs.writeFileSync(file, seal(JSON.stringify({
    returned: [{ plate: '7951', phone: '+66800000951', ...back }, { plate: '7952', phone: '+66800000999', ...back }],
    trips: [{ plate: '7953', nick: '@TestNick', name: '@TestNick', from: at(20), to: day(4), at: at(2), note: 'выдали и вернули' }],
    until: [{ plate: '7954', phone: '+66800000954', to: day(2) }, { plate: '7952', phone: '+66800000952', to: day(1) }],
    moved: [{ plate: '7955', was: day(3), from: day(8), phone: '+66800000955', name: 'Test Client', meanwhile: { plate: '7956', from: day(3), to: day(8) }, note: 'пока в ремонте' }],
    replaced: [{ plate: '7957', from: day(-1), nick: '@othernick', now: '7958', note: 'ездит на другой' }],
    repair: [{ plate: '7959', until: day(4) }, { plate: '7951', until: day(4) }],
    pause: [{ model: 'Honda Test 500', why: 'даты возврата нет' }]
  })));
  await statusesByPhone915(file, NOW);
  assert.match(db.getSetting('fix:statuses-by-phone-915'), /^done/);
  assert.doesNotMatch(db.getSetting('fix:statuses-by-phone-915'), /failed/);
  assert.equal(st('7951').rent, null, 'возврат отмечен');
  assert.equal(st('7952').rent.until, day(3), 'аренда другого клиента и более поздний срок остались');
  assert.equal(st('7953').rent, null);
  assert.equal(st('7953').bookings.length, 0, 'бронь выполнена, машина свободна');
  assert.equal(st('7954').rent.until, day(2));
  assert.equal(st('7955').bookings[0].from, day(8));
  assert.equal(st('7955').bookings[0].to, day(20), 'конец брони прежний');
  assert.deepEqual([st('7956').bookings[0].from, st('7956').bookings[0].to], [day(3), day(8)], 'замена держится за клиентом');
  assert.equal(st('7957').bookings.length, 0, 'бронь-двойник закрыта');
  assert.ok(st('7958').rent, 'аренда на другой технике на месте');
  assert.ok(!bookingCards(NOW).some((x) => ['planned', 'waiting', 'missed'].includes(x.state) && x.parts.at(-1).v.plate === '7957'));
  assert.equal(listVehicles().find((x) => x.plate === '7959').repairUntil, day(4));
  assert.equal(listVehicles().find((x) => x.plate === '7951').repair, 'ok', 'не в ремонте — в ремонт не ставим');
  assert.ok(isPaused('Honda Test 500', NOW));

  const events = () => db.raw.prepare('SELECT COUNT(*) AS n FROM vehicle_events').get().n;
  const was = events();
  await statusesByPhone915(file, NOW);
  assert.equal(events(), was);
});

test('файл другого сервера не открывается: ничего не меняем и не падаем', async () => {
  db.setSetting('fix:statuses-by-phone-915', '');
  await statusesByPhone915(undefined, NOW);
  assert.ok(!db.getSetting('fix:statuses-by-phone-915'));
});
