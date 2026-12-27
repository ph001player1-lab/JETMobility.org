// 📮 Очередь на диске у WhatsApp-бота и наблюдателя (решение владельца 27.12): пока сервер лежит, сообщения ждут
// и доходят после запуска — все, по порядку, по одному разу. Данные выдуманные.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createSpool, postTo } from '../../observer/src/spool.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kokon-spool-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await pause(10); }
  return false;
}
const fast = { pause: () => 10, parkMs: 60 };
const files = (dir) => fs.readdirSync(dir);

test('файл очереди одинаковый у бота и у наблюдателя', () => {
  const read = (who) => fs.readFileSync(new URL(`../../${who}/src/spool.js`, import.meta.url), 'utf8');
  assert.equal(read('observer'), read('wabot'));
});

test('сервер лежит: сообщения ждут на диске, переживают перезапуск и доходят по порядку', async () => {
  const dir = path.join(root, 'down');
  const got = [];
  let up = false;
  const send = async (pathname, body) => {
    if (!up) return { down: true, error: 'ECONNREFUSED' };
    got.push([pathname, Buffer.isBuffer(body) ? body.toString() : body.id]);
    return { ok: true, answer: {} };
  };
  const first = createSpool({ dir, send, ...fast });
  first.add('/message', { id: 'm1' });
  first.add('/media?id=m1', Buffer.from('фото один'), { type: 'application/octet-stream' });
  first.add('/message', { id: 'm2' });
  await pause(60);
  assert.equal(got.length, 0);
  assert.equal(files(dir).filter((f) => f.endsWith('.json')).length, 3, 'все три на диске');

  // Процесс перезапустили: новая очередь поднимается из той же папки (старая здесь просто копия, её глушим)
  const copy = path.join(root, 'down2');
  fs.cpSync(dir, copy, { recursive: true });
  const again = [];
  const second = createSpool({ dir: copy, ...fast, send: async (p, b) => { again.push([p, Buffer.isBuffer(b) ? b.toString() : b.id]); return { ok: true }; } });
  assert.equal(second.size(), 3);
  second.start();
  second.add('/message', { id: 'm3' });
  assert.ok(await until(() => second.size() === 0));
  assert.deepEqual(again, [['/message', 'm1'], ['/media?id=m1', 'фото один'], ['/message', 'm2'], ['/message', 'm3']]);
  assert.deepEqual(files(copy), [], 'принятое с диска убрано');

  up = true;
  assert.ok(await until(() => first.size() === 0), 'сервер поднялся — дошло само');
  assert.equal(got.length, 3);
});

test('одно сообщение сервер не принимает: остальные не ждут, его фото — вместе с ним', async () => {
  const dir = path.join(root, 'bad');
  const got = [];
  let fixed = false;
  const send = async (pathname, body) => {
    if (pathname === '/media?id=bad') return fixed ? (got.push('photo-bad'), { ok: true }) : { drop: true, missing: true, error: 'HTTP 404' };
    if (body.id === 'bad' && !fixed) return { error: 'HTTP 500' };
    if (body.id === 'wrong') return { drop: true, error: 'HTTP 400' };
    got.push(body.id);
    return { ok: true };
  };
  const s = createSpool({ dir, send, ...fast, pause: () => 1, parkMs: 200 });
  s.add('/message', { id: 'bad' });
  s.add('/media?id=bad', Buffer.from('x'));
  s.add('/message', { id: 'wrong' });
  s.add('/message', { id: 'good' });
  assert.ok(await until(() => got.includes('good')), 'хорошее дошло');
  assert.equal(s.size(), 2, 'плохое и его фото отложены, неверное выброшено');
  fixed = true;
  assert.ok(await until(() => s.size() === 0));
  assert.deepEqual(got, ['good', 'bad', 'photo-bad']);
});

test('очередь переполнена: фото не ждут, тексты ждут; слишком старое выбрасывается', async () => {
  const dir = path.join(root, 'full');
  const s = createSpool({ dir, send: async () => ({ down: true, error: 'x' }), ...fast, maxBytes: 10 });
  assert.equal(s.add('/media?id=1', Buffer.from('12345678')), true);
  assert.equal(s.add('/media?id=2', Buffer.from('12345678')), false);
  assert.equal(s.add('/message', { id: 'text' }), true);
  assert.equal(s.size(), 2);

  const old = path.join(root, 'old');
  const o = createSpool({ dir: old, send: async () => ({ down: true, error: 'x' }), ...fast, maxAgeMs: 50 });
  o.add('/message', { id: 'old' });
  assert.ok(await until(() => o.size() === 0));
  assert.deepEqual(files(old), []);
});

test('недописанный и битый файл запуску не мешают', () => {
  const dir = path.join(root, 'broken');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, '000000000007.json'), '{"pathname":');
  fs.writeFileSync(path.join(dir, '000000000008.tmp'), 'x');
  fs.writeFileSync(path.join(dir, '000000000009.bin'), 'x');
  const s = createSpool({ dir, send: async () => ({ ok: true }), ...fast });
  assert.equal(s.size(), 0);
  assert.deepEqual(files(dir), []);
});

test('ответы сервера: нет связи и чужой секрет — ждём; 4xx — не примет; 5xx и долгий ответ — ошибка сообщения', async () => {
  const stub = http.createServer((rq, rs) => {
    const code = Number(rq.url.slice(1));
    if (code === 1) return; // молчит
    rs.writeHead(code, { 'Content-Type': 'application/json' });
    rs.end('{"read":true}');
  });
  await new Promise((r) => stub.listen(0, '127.0.0.1', r));
  const post = postTo(`http://127.0.0.1:${stub.address().port}`, 's', 300);
  assert.deepEqual(await post('/200', {}, 'application/json'), { ok: true, answer: { read: true } });
  assert.equal((await post('/403', {}, 'application/json')).down, true);
  assert.equal((await post('/400', {}, 'application/json')).drop, true);
  assert.equal((await post('/404', {}, 'application/json')).missing, true);
  assert.deepEqual(await post('/500', {}, 'application/json'), { error: 'HTTP 500' });
  assert.deepEqual(await post('/429', {}, 'application/json'), { error: 'HTTP 429' });
  assert.deepEqual(await post('/1', {}, 'application/json'), { error: 'timeout' });
  stub.closeAllConnections();
  await new Promise((r) => stub.close(r));
  assert.equal((await post('/200', {}, 'application/json')).down, true);
});
