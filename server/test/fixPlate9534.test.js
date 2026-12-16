// Разовое исправление BYD Atto 9534 → 9321 (oneOffFixes.js, решение владельца 16.12): номер меняется, продление
// с новым номером встаёт в аренду, аренда закрывается 15.12 16:00, 6 фото осмотра — в архив машины, фото выдачи —
// в очередь чтения Аналитика; возврат залога 16.12 остаётся в карточке аренды. Данные выдуманные
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const journal = await import('../src/journal/journal.js');
const { saveVehicle, getVehicle } = await import('../src/fleetStore.js');
const { statusHistories, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { addCashMove } = await import('../src/cashMoves.js');
const { dealsOfVehicle, invalidateDeals } = await import('../src/deals.js');
const { fixPlate9534 } = await import('../src/oneOffFixes.js');

const ISSUE = 'AC6064AE5D6903ADDED39B7E48EAFB52';
const admin = { email: 'acc@test.dev', name: 'Test Accountant', role: 'admin' };

test('9534 → 9321: номер, продление, возврат 15.12 16:00, фото осмотра, фото выдачи в очередь, залог в карточке', async () => {
  const v = saveVehicle({ plate: '9534', type: 'car', brand: 'BYD', model: 'Atto', clientModel: 'BYD Atto' }, admin.email);
  db.raw.prepare('UPDATE fleet_vehicles SET id = 99 WHERE id = ?').run(v.id);
  journal.storeMessage({ id: ISSUE, source: 'live', ts: '2026-12-07T08:27:44.000Z', author: '66800000031', authorName: 'Test Manager',
    text: 'Rented\nBYD Atto #9534\n\nDate: 07.12.26\nReturn: 09.12.26\nContact: Test Client', mediaCount: 2 });
  const ext = 'T357_EXT';
  journal.storeMessage({ id: ext, source: 'live', ts: '2026-12-12T05:19:10.000Z', author: '66800000031', authorName: 'Test Manager',
    text: 'Extension of the rental\nBYD Atto I #9321\n\nFrom: 10.12.26\nTo: 15.12.26\n6 days\n\n750 thb per day\nExtension: 4,500 thb', mediaCount: 0 });
  // Фото выдачи: одно рассортировано в проходе по старым (панель, не прочитана), одно ещё не смотрели
  const media = db.raw.prepare("INSERT INTO wa_media (message_id, file, mime, created_at) VALUES (?, ?, 'image/jpeg', ?)");
  const m1 = Number(media.run(ISSUE, 'nofile-1.jpg', '2026-12-07T08:27:44.000Z').lastInsertRowid);
  const m2 = Number(media.run(ISSUE, 'nofile-2.jpg', '2026-12-07T08:27:44.000Z').lastInsertRowid);
  db.raw.prepare("INSERT INTO analyst_photo_reads (media_id, message_id, ts, kind, sorted_at, backfill) VALUES (?, ?, ?, 'dashboard', ?, 1)")
    .run(m1, ISSUE, '2026-12-07T08:27:44.000Z', '2026-12-14T04:00:00.000Z');
  // Бухгалтер 16.12: возврат залога
  addCashMove({ dir: 'out', kind: 'deposit_refund', category: 'deposit', amount: 4000, currency: 'THB', method: 'cash', vehicleId: 99, at: '2026-12-16T05:31:53.108Z' }, admin);
  invalidateStatuses();
  assert.ok(statusHistories().get('9534')?.rent, 'до исправления аренда открыта');

  await fixPlate9534();

  const car = getVehicle(99);
  assert.equal(car.plate, '9321');
  assert.deepEqual(car.oldPlates, ['9534']);
  const h = statusHistories().get('9321');
  assert.equal(h.rent, null, 'аренда закрыта');
  const free = db.raw.prepare("SELECT * FROM vehicle_events WHERE plate_key = '9321' AND kind = 'free'").get();
  assert.equal(free.at, new Date(Date.parse('2026-12-15T16:00:00+07:00')).toISOString());
  assert.match(free.note, /отчёта о возврате не было/);
  // Фото осмотра — 6 штук, 16.12, подпись
  const photos = db.raw.prepare('SELECT * FROM vehicle_media WHERE vehicle_id = 99 ORDER BY id').all();
  assert.equal(photos.length, 6);
  assert.ok(photos.every((p) => p.caption === 'осмотр после возврата' && p.kind === 'return' && p.at === '2026-12-16T05:59:00.000Z' && p.plate === '9321'));
  // Фото выдачи: панель — в очередь чтения, второе отсортировано как новое
  const reads = new Map(db.raw.prepare('SELECT * FROM analyst_photo_reads').all().map((r) => [r.media_id, r]));
  assert.equal(reads.get(m1).backfill, 0);
  assert.equal(reads.get(m2).backfill, 0);
  // Карточка аренды: закрыта 15.12, продление и возврат залога 16.12 — в ней
  invalidateDeals();
  const rent = dealsOfVehicle(99, { money: true }).cards.find((c) => c.kind === 'rent');
  assert.ok(rent, 'карточка аренды');
  assert.equal(rent.end, new Date(Date.parse('2026-12-15T16:00:00+07:00')).toISOString());
  assert.equal(rent.money.out, 4000, 'возврат залога 16.12 в карточке аренды');
  assert.match(db.getSetting('fix:plate-9534-9321'), /^done .*plate.*return.*photos 6/);

  // Второй раз — ничего (флаг); и без флага фото не задваиваются
  db.setSetting('fix:plate-9534-9321', '');
  await fixPlate9534();
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM vehicle_media WHERE vehicle_id = 99').get().n, 6);
});

test('другая машина под id 99 — исправление пропускается', async () => {
  db.setSetting('fix:plate-9534-9321', '');
  db.raw.prepare("UPDATE fleet_vehicles SET model = 'Zed', client_model = 'Test Zed' WHERE id = 99").run();
  await fixPlate9534();
  assert.match(db.getSetting('fix:plate-9534-9321'), /^skipped/);
});
