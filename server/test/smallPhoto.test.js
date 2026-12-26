// Маленькие копии фото группы: плитке — лёгкая картинка, по нажатию — само фото; не вышло — само фото, как раньше
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { tempDataDir } from './helpers.js';

const dir = tempDataDir();
const db = await import('../src/db.js');
const { getMedia } = await import('../src/journal/api.js');
const { applyMediaRetention, mediaDir } = await import('../src/journal/journal.js');
const { smallPhoto, smallPath } = await import('../src/smallPhoto.js');
const sharp = (await import('sharp')).default;

const noise = async (file, w, h) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await sharp({ create: { width: w, height: h, channels: 3, noise: { type: 'gaussian', mean: 120, sigma: 40 } } }).jpeg({ quality: 92 }).toFile(file);
  return file;
};
const OWNER = { staffId: 1, role: 'admin', email: 'a@test.dev' };
const ask = async (query) => {
  const chunks = [];
  const res = new Writable({ write(c, e, next) { chunks.push(c); next(); } });
  res.writeHead = (status, head) => { res.status = status; res.head = head; };
  const ended = new Promise((ok) => res.on('finish', ok));
  await getMedia(OWNER, { headers: {} }, res, new URL(`http://x/?${query}`));
  await ended;
  return { status: res.status, head: res.head, body: Buffer.concat(chunks) };
};
const add = (file, mime, at = new Date().toISOString()) => Number(db.raw.prepare('INSERT INTO wa_media (message_id, file, mime, bytes, created_at) VALUES (?, ?, ?, ?, ?)')
  .run('M1', file, mime, 1, at).lastInsertRowid);

test('Плитка получает маленькую копию, без s=1 — само фото', async () => {
  const full = await noise(path.join(mediaDir, '2026-12', 'a.jpg'), 1600, 1200);
  const id = add('2026-12/a.jpg', 'image/jpeg');
  const small = await ask(`id=${id}&s=1`);
  const big = await ask(`id=${id}`);
  assert.equal(small.status, 200);
  assert.equal(small.head['Content-Type'], 'image/jpeg');
  assert.equal(big.body.length, fs.statSync(full).size);
  assert.ok(small.body.length < big.body.length / 5, `${small.body.length} из ${big.body.length}`);
  const m = await sharp(small.body).metadata();
  assert.deepEqual([m.width, m.height], [480, 360]);
  assert.ok(fs.existsSync(smallPath(full)), 'второй раз не делаем — лежит рядом');
});

test('Два запроса сразу — одна копия; маленькое фото не увеличиваем; временных файлов не остаётся', async () => {
  const file = await noise(path.join(dir, 'two.jpg'), 300, 200);
  const [a, b] = await Promise.all([smallPhoto(file), smallPhoto(file)]);
  assert.equal(a, b);
  assert.equal((await sharp(fs.readFileSync(a)).metadata()).width, 300);
  assert.ok(!fs.readdirSync(dir).some((f) => f.endsWith('.tmp')));
});

test('Битый файл и видео — отдаём как есть', async () => {
  const bad = path.join(mediaDir, '2026-12', 'bad.jpg');
  fs.writeFileSync(bad, 'not a picture');
  const id = add('2026-12/bad.jpg', 'image/jpeg');
  assert.equal((await ask(`id=${id}&s=1`)).body.toString(), 'not a picture');
  assert.equal((await ask(`id=${id}&s=1`)).body.toString(), 'not a picture');
  assert.ok(!fs.existsSync(smallPath(bad)));
  fs.writeFileSync(path.join(mediaDir, '2026-12', 'v.mp4'), 'video');
  const video = add('2026-12/v.mp4', 'video/mp4');
  const r = await ask(`id=${video}&s=1`);
  assert.deepEqual([r.head['Content-Type'], r.body.toString()], ['video/mp4', 'video']);
});

test('Фото удаляется по сроку вместе с маленькой копией', async () => {
  const file = await noise(path.join(mediaDir, '2020-01', 'old.jpg'), 900, 600);
  const id = add('2020-01/old.jpg', 'image/jpeg', '2020-01-05T05:00:00.000Z');
  db.raw.prepare("UPDATE wa_media SET delete_after = '2021-01-05T05:00:00.000Z' WHERE id = ?").run(id);
  await smallPhoto(file);
  assert.ok(fs.existsSync(smallPath(file)));
  applyMediaRetention();
  assert.ok(!fs.existsSync(file) && !fs.existsSync(smallPath(file)));
});
