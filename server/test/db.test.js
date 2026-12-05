// Отметки обработанных событий (повторы вебхуков): старше 3 суток удаляются, свежие остаются
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');

test('markEventProcessed: повтор отсеивается, старые отметки чистятся точно по 3 суткам', () => {
  assert.equal(db.markEventProcessed('evt:1'), true);
  assert.equal(db.markEventProcessed('evt:1'), false);

  const iso = (hoursAgo) => new Date(Date.now() - hoursAgo * 3600000).toISOString();
  const add = db.raw.prepare('INSERT INTO processed_events (key, processed_at) VALUES (?, ?)');
  add.run('old:4d', iso(96));
  add.run('old:3d1h', iso(73));
  add.run('fresh:2d23h', iso(71));
  add.run('fresh:1h', iso(1));

  // Очистка запускается в 1 % вызовов — здесь заставляем её сработать
  const random = Math.random;
  Math.random = () => 0;
  try {
    db.markEventProcessed('evt:2');
  } finally {
    Math.random = random;
  }
  const keys = db.raw.prepare('SELECT key FROM processed_events ORDER BY key').all().map((r) => r.key);
  assert.deepEqual(keys, ['evt:1', 'evt:2', 'fresh:1h', 'fresh:2d23h']);
});
