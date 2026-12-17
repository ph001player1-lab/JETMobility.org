// Отчёт группы, где несколько машин и у каждой свои даты («Changed the bikes»: блок новой машины и блок старой
// через «××××»): у каждой машины свои «From / To / дни / цена». Статус новой машины считается по её блоку,
// а не по датам старой. Разовое перечитывание таких отчётов за 60 дней. Данные выдуманные
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const journal = await import('../src/journal/journal.js');
const { parseMessage, datesFor } = await import('../src/journal/parse.js');
const { statusHistories, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { rereadMultiBlockReports } = await import('../src/oneOffFixes.js');

const T = (amount) => ({ amount, currency: 'THB' });
const SWAP = `Changed the bikes
From: Kawasaki Versys #9701
To: Honda Xadv750 #9702

From: 28.11.26
To: 04.12.26
7 days

1,350 thb per day
Rent: 9,450 thb

×××××-×××××-×××××

Kawasaki Versys #9701

From: 23.11.26
To: 28.11.26
5 days

1,180 thb per day
Extension: 5,900 thb

Contact
+66 80 000 0001`;

test('разбор: даты первого блока — общие, у второй машины — свои', () => {
  const p = parseMessage(SWAP, new Date('2026-11-29T09:00:00Z'));
  assert.equal(p.fields.from, '2026-11-28');
  assert.equal(p.fields.to, '2026-12-04');
  assert.equal(p.fields.days, 7);
  assert.deepEqual(p.fields.perDay, T(1350));
  assert.deepEqual(p.fields.blocks, [{ plate: '9701', from: '2026-11-23', to: '2026-11-28', days: 5, perDay: T(1180) }]);
  assert.deepEqual(datesFor(p.fields, '9702'), { from: '2026-11-28', to: '2026-12-04', days: 7, perDay: T(1350) });
  assert.deepEqual(datesFor(p.fields, '9701'), { from: '2026-11-23', to: '2026-11-28', days: 5, perDay: T(1180) });
  assert.deepEqual(datesFor(p.fields, null), { from: '2026-11-28', to: '2026-12-04', days: 7, perDay: T(1350) });
});

test('обычный отчёт с одной машиной — без блоков', () => {
  const p = parseMessage(`Rent
Honda ADV 350 #9703
From: 01.12.26
To: 10.12.26
9 days
800 thb per day`, new Date('2026-12-01T09:00:00Z'));
  assert.equal(p.fields.to, '2026-12-10');
  assert.equal(p.fields.blocks, undefined);
  assert.deepEqual(datesFor(p.fields, '9703'), { from: '2026-12-01', to: '2026-12-10', days: 9, perDay: T(800) });
});

test('статус: новая машина в аренде по своему блоку, а не по датам старой', () => {
  journal.storeMessage({ id: 'T371_1', source: 'live', ts: '2026-11-29T09:00:00.000Z', author: '66800000031', authorName: 'Test Writer', text: SWAP, mediaCount: 0 });
  invalidateStatuses();
  const h = statusHistories().get('9702');
  assert.ok(h?.rent, 'новая машина в аренде');
  assert.equal(h.rent.until, '2026-12-04', 'до конца своего блока (раньше бралось 28.11 от старой машины)');
  assert.equal(statusHistories().get('9701')?.rent || null, null, 'старая машина вернулась');
});

test('разовое перечитывание за 60 дней: только отчёты с блоками, второй запуск — ничего', () => {
  // Старое прочтение: даты второго блока затёрли первый
  const stale = { plates: [{ plate: '9704', role: 'from' }, { plate: '9705', role: 'to' }], fields: { from: '2026-11-23', to: '2026-11-28' } };
  const text = SWAP.replaceAll('9701', '9704').replaceAll('9702', '9705');
  db.raw.prepare("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data, parser) VALUES (?, 'live', ?, 'x', 'Tester', ?, 'swap', 'parsed', ?, 3)")
    .run('T371_OLD', '2026-11-30T09:00:00.000Z', text, JSON.stringify(stale));
  db.raw.prepare("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data, parser) VALUES (?, 'live', ?, 'x', 'Tester', ?, 'rent', 'parsed', ?, 3)")
    .run('T371_ONE', '2026-11-30T10:00:00.000Z', 'Rent\nHonda ADV 350 #9706\nFrom: 01.12.26\nTo: 10.12.26', JSON.stringify({ plates: [{ plate: '9706', role: 'main' }], fields: { note: 'не трогать' } }));
  // Правка Аналитика — не перечитываем
  db.raw.prepare("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data, parser, edited_by) VALUES (?, 'live', ?, 'x', 'Tester', ?, 'swap', 'parsed', ?, 3, 'analyst')")
    .run('T371_EDIT', '2026-11-30T11:00:00.000Z', text, JSON.stringify(stale));

  rereadMultiBlockReports(Date.parse('2026-12-17T05:00:00Z'));
  const data = (id) => JSON.parse(db.raw.prepare('SELECT data FROM wa_messages WHERE id = ?').get(id).data);
  assert.equal(data('T371_OLD').fields.to, '2026-12-04', 'перечитан: даты новой машины');
  assert.equal(data('T371_OLD').fields.blocks[0].plate, '9704');
  assert.equal(data('T371_ONE').fields.note, 'не трогать', 'отчёт без блоков не трогаем');
  assert.equal(data('T371_EDIT').fields.to, '2026-11-28', 'правку Аналитика не трогаем');
  assert.match(db.getSetting('oneoff_reread_blocks_60d'), /^done .*: [1-9]/);

  db.raw.prepare("UPDATE wa_messages SET data = ? WHERE id = 'T371_OLD'").run(JSON.stringify(stale));
  rereadMultiBlockReports(Date.parse('2026-12-17T05:00:00Z'));
  assert.equal(data('T371_OLD').fields.to, '2026-11-28', 'второй запуск ничего не делает');
});
