// Фото отчёта в группу WhatsApp: два и больше — альбомом (плиткой); альбом не начался — по одному;
// фото альбома не ушло — ещё раз отдельно. Подпись-метка в группе бухгалтера — у каждого фото.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();
// Бот WhatsApp — заглушка: запоминаем запросы; mode — как ведёт себя бот
const calls = [];
let mode = 'ok';
const stub = http.createServer((rq, rs) => {
  let raw = '';
  rq.on('data', (c) => { raw += c; });
  rq.on('end', () => {
    const body = JSON.parse(raw || '{}');
    calls.push({ path: rq.url, ...body, data: undefined });
    const reply = (code, data) => { rs.writeHead(code, { 'Content-Type': 'application/json' }); rs.end(JSON.stringify(data)); };
    if (rq.url === '/send-album') {
      if (mode === 'old') return reply(404, { error: 'not_found' });
      return reply(200, { album: { id: 'ALB1' } });
    }
    if (rq.url === '/send-image' && mode === 'album-photo-fails' && body.album) return reply(500, { error: 'send_failed' });
    reply(200, { id: `m${calls.length}` });
  });
});
await new Promise((ok) => stub.listen(0, '127.0.0.1', ok));
process.env.INTERNAL_SECRET = 'test';
process.env.WABOT_URL = `http://127.0.0.1:${stub.address().port}`;
after(() => stub.close());

const db = await import('../src/db.js');
await import('../src/documents.js');
const wabot = await import('../src/wabot.js');
const WORK = '111@g.us';
const MONEY = '222@g.us';
db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: WORK, financeGroup: MONEY }));

const jpeg = (n) => Buffer.from([0xff, 0xd8, n]);
// Фото уходят следом за отчётом, без ожидания — ждём, пока дойдёт нужное число запросов
async function settle(count) {
  for (let i = 0; i < 100 && calls.length < count; i++) await new Promise((ok) => setTimeout(ok, 20));
  await new Promise((ok) => setTimeout(ok, 50));
}
const fresh = (m) => { calls.length = 0; mode = m; };

test('several photos go to the work group as one album after the report', async () => {
  fresh('ok');
  const r = await wabot.postFleetEvent('RETURN\n#1234 Test Car', [jpeg(1), jpeg(2), jpeg(3)]);
  assert.equal(r.status, 'sent');
  await settle(5);
  assert.deepEqual(calls.map((c) => c.path), ['/send', '/send-album', '/send-image', '/send-image', '/send-image']);
  assert.equal(calls[1].count, 3);
  assert.ok(calls.slice(2).every((c) => c.album?.id === 'ALB1' && c.to === WORK && !c.caption), 'every photo points to the album, no caption');
});

test('one photo — no album', async () => {
  fresh('ok');
  await wabot.postFleetEvent('ISSUE\n#1234 Test Car', [jpeg(1)]);
  await settle(2);
  assert.deepEqual(calls.map((c) => c.path), ['/send', '/send-image']);
  assert.equal(calls[1].album, undefined);
});

test('old bot without albums — photos one by one, as before', async () => {
  fresh('old');
  await wabot.postFleetEvent('RETURN\n#1234 Test Car', [jpeg(1), jpeg(2)]);
  await settle(4);
  assert.deepEqual(calls.map((c) => c.path), ['/send', '/send-album', '/send-image', '/send-image']);
  assert.ok(calls.slice(2).every((c) => c.album === undefined));
});

test('album photo not sent — the same photo goes again on its own', async () => {
  fresh('album-photo-fails');
  await wabot.postFleetEvent('RETURN\n#1234 Test Car', [jpeg(1), jpeg(2)]);
  await settle(6);
  const images = calls.filter((c) => c.path === '/send-image');
  assert.equal(images.length, 4);
  assert.deepEqual(images.map((c) => Boolean(c.album)), [true, false, true, false]);
});

test('finance group: album, the portal mark stays on every photo', async () => {
  fresh('ok');
  await wabot.postMoneyEvent('Expense: 500 THB fuel\n[portal expense #7 · Test]', [jpeg(1), jpeg(2)]);
  await settle(4);
  const images = calls.filter((c) => c.path === '/send-image');
  assert.equal(images.length, 2);
  assert.ok(images.every((c) => c.to === MONEY && c.album?.id === 'ALB1' && c.caption === '[portal expense #7 · Test]'));
});
