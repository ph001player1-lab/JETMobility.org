// Разовое исправление Ford 4039 (oneOffFixes.js, решение владельца 16.12): бронь Б-0111 из отчёта группы отменяется
// с причиной «Клиент пропал» (у клиента — метка «⚠ Только по предоплате»), на машину ставится «🛒 Заказ запчастей»
// с 3 фото владельца; машина остаётся свободной. Второй запуск ничего не делает. Данные выдуманные
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const { saveVehicle, getVehicle } = await import('../src/fleetStore.js');
const { statusHistories, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { dealByNo, invalidateDeals } = await import('../src/deals.js');
const crm = await import('../src/crm.js');
const { fixBooking4039Parts } = await import('../src/oneOffFixes.js');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);

test('Б-0111: «Клиент пропал», машина свободна; заказ решёток с 3 фото; второй запуск — ничего', async () => {
  const v = saveVehicle({ plate: '4039', type: 'car', brand: 'Ford', model: 'Ranger', clientModel: 'Ford Ranger' }, 'admin@test');
  const data = JSON.stringify({ fields: { from: '2026-12-14', to: '2027-03-05', contact: 'Test Silent +66 81 000 4039' } });
  run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data) VALUES (?, 'test', ?, 'x@c.us', 'Tester', 'Booking', 'booking', 'parsed', ?)",
    'T362_BOOKING', '2026-12-10T05:00:00.000Z', data);
  run("INSERT INTO wa_message_plates (message_id, plate, role) VALUES (?, ?, 'main')", 'T362_BOOKING', '4039');
  invalidateStatuses();
  invalidateDeals();
  assert.ok(dealByNo('Б-0001'), 'бронь видна');
  run("UPDATE deal_cards SET num = 111 WHERE kind = 'booking'");
  invalidateDeals();
  assert.equal(statusHistories().get('4039').bookings.length, 1, 'до исправления машина занята бронью');

  await fixBooking4039Parts();

  invalidateStatuses();
  invalidateDeals();
  assert.equal(dealByNo('Б-0111').state, 'cancelled', 'бронь отменена, в истории осталась');
  assert.equal(statusHistories().get('4039').bookings.length, 0, 'машину больше не занимает');
  const cancel = db.raw.prepare('SELECT * FROM booking_cancels').get();
  assert.equal(cancel.reason, 'gone');
  assert.equal(cancel.by_name, 'Бот (исправление)');
  assert.ok(crm.tagsOf(cancel.crm_id).includes('prepay_only'), 'клиенту — «Только по предоплате»');

  const jobs = db.raw.prepare("SELECT * FROM service_jobs WHERE kind = 'parts'").all();
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].vehicle_id, v.id);
  assert.equal(jobs[0].stage, 'new', '«Нужно заказать»');
  assert.equal(jobs[0].title, 'Решётка бокового воздуховода переднего крыла ×2');
  assert.match(jobs[0].details, /уточните количество/);
  const photos = db.raw.prepare('SELECT * FROM vehicle_media WHERE ref = ?').all(`parts:${jobs[0].id}`);
  assert.equal(photos.length, 3, '3 фото владельца — в заказе и в архиве машины');
  assert.equal(JSON.parse(jobs[0].info).photos, 3);
  assert.equal(getVehicle(v.id).repair, 'ok', 'статус машины не меняем — её можно сдавать');

  // Второй запуск: отметка стоит — ни второй отмены, ни второго заказа
  await fixBooking4039Parts();
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM booking_cancels').get().n, 1);
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM service_jobs WHERE kind = 'parts'").get().n, 1);
  assert.match(db.getSetting('fix:4039-gone-parts'), /^done .*booking cancelled.*parts order S-\d+/);
});

test('другая бронь под номером Б-0111 — не трогаем; заказ на 4039 уже открыт — второй не ставим', async () => {
  run('DELETE FROM settings WHERE key = ?', 'fix:4039-gone-parts');
  await fixBooking4039Parts();
  assert.match(db.getSetting('fix:4039-gone-parts'), /booking already cancelled, parts order already open/);
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM service_jobs WHERE kind = 'parts'").get().n, 1);
});
