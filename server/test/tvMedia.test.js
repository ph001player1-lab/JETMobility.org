// Видео и музыка на телевизоре в офисе (решение владельца 31.12): скачать один раз, потока нет никогда,
// в сутки с сервера уходит не больше потолка — сколько бы экранов ни открыли страницу.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { tempDataDir } from './helpers.js';

const dir = path.join(tempDataDir(), 'tv-media');
fs.mkdirSync(dir, { recursive: true });
process.env.TV_MEDIA_DIR = dir;
const db = await import('../src/db.js');
const { publicRoute } = await import('../src/publicApi.js');
const { DAY_BYTES, leftToday, tvList } = await import('../src/tvMedia.js');
const tv = await import('../../tv/make.js');
const media = JSON.parse(fs.readFileSync(new URL('../../tv/media.json', import.meta.url), 'utf8'));

const VIDEO = 'video-0a1b2c3d.mp4';
const MUSIC = 'music-house-0a1b2c3d.mp3';
const PHOTO = 'photo-0a1b2c3d-01.jpg';
const SIZE = 3e6;
const list = (more = {}) => fs.writeFileSync(path.join(dir, 'list.json'), JSON.stringify({
  v: '0a1b2c3d', done: true, video: { file: VIDEO, size: SIZE, sec: 292 }, photos: [PHOTO, '../kokon.db'],
  music: [{ key: 'house', file: MUSIC, size: 500, sec: 60, tracks: [{ at: 0, title: 'Song' }] }, { key: 'rock', file: 'music-rock-0a1b2c3d.mp3', size: 9, sec: 1, tracks: [] }], ...more
}));

let server;
let base;
before(async () => {
  fs.writeFileSync(path.join(dir, VIDEO), Buffer.alloc(SIZE, 7));
  fs.writeFileSync(path.join(dir, MUSIC), Buffer.alloc(500, 1));
  fs.writeFileSync(path.join(dir, PHOTO), Buffer.alloc(200, 2));
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'нельзя');
  list();
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try { await publicRoute('GET', url.pathname)(req, res, url); } catch (err) { if (!res.headersSent) { res.writeHead(err.status || 500); res.end(err.code || err.message); } }
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.closeAllConnections(); server.close(); });
beforeEach(() => db.setSetting('tv.sent', ''));

let ip = 0;
const get = (url, headers = {}) => fetch(base + url, { headers: { 'x-forwarded-for': `10.0.0.${ip += 1}`, ...headers } });
const file = (name, headers) => get(`/api/public/tv/file?f=${encodeURIComponent(name)}`, headers);

test('список: только готовые файлы с нашими именами', async () => {
  const r = await (await get('/api/public/tv')).json();
  assert.equal(r.done, true);
  assert.equal(r.video.url, `/api/public/tv/file?f=${VIDEO}`);
  assert.deepEqual(r.music.map((m) => m.key), ['house'], 'файла второй музыки ещё нет');
  assert.deepEqual(r.photos, [`/api/public/tv/file?f=${PHOTO}`]);
  assert.match(r.credit, /Kevin MacLeod.*CC BY 4\.0/, 'автора просит указывать лицензия');
  // Сервис ещё собирает или выключен — телевизор показывает обычное табло
  fs.renameSync(path.join(dir, 'list.json'), path.join(dir, 'x.json'));
  assert.equal(tvList(), null);
  assert.deepEqual((await (await get('/api/public/tv')).json()).photos, []);
  fs.renameSync(path.join(dir, 'x.json'), path.join(dir, 'list.json'));
});

test('файл отдаётся целиком и хранится у телевизора; кусками — нет, чужое имя — нет', async () => {
  const r = await file(VIDEO, { range: 'bytes=0-99' });
  assert.equal(r.status, 200, 'на просьбу «кусок» — весь файл: потока нет');
  assert.equal((await r.arrayBuffer()).byteLength, SIZE);
  assert.equal(r.headers.get('content-type'), 'video/mp4');
  assert.match(r.headers.get('cache-control'), /immutable/);
  assert.equal(leftToday(), DAY_BYTES - SIZE);
  for (const name of ['secret.txt', '../kokon.db', 'list.json', 'music-rock-0a1b2c3d.mp3', '', `${VIDEO}/../secret.txt`]) assert.equal((await file(name)).status, 404, name);
});

test('дневной потолок: ролик и музыка ждут завтра, фото остаются', async () => {
  const day = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  db.setSetting('tv.sent', JSON.stringify({ day, bytes: DAY_BYTES - 5e7 - SIZE + 1 }));
  const r = await file(VIDEO);
  assert.equal(r.status, 429);
  assert.equal(r.headers.get('retry-after'), '3600');
  assert.equal((await file(PHOTO)).status, 200, 'на фото запас отдельный');
  db.setSetting('tv.sent', JSON.stringify({ day, bytes: DAY_BYTES }));
  assert.equal((await file(PHOTO)).status, 429, 'всего — не больше потолка');
  db.setSetting('tv.sent', JSON.stringify({ day: '2020-01-01', bytes: DAY_BYTES }));
  const next = await file(MUSIC);
  assert.equal(next.status, 200, 'новый день — считаем заново');
  await next.arrayBuffer();
});

test('место занимаем сразу на весь файл, неотданное возвращаем', async () => {
  const day = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  db.setSetting('tv.sent', JSON.stringify({ day, bytes: DAY_BYTES - 5e7 - SIZE * 2 }));
  const all = await Promise.all([1, 2, 3, 4].map(() => file(VIDEO)));
  assert.deepEqual(all.map((r) => r.status).sort(), [200, 200, 429, 429], 'четверо сразу потолок не пробьют');
  await Promise.all(all.map((r) => r.arrayBuffer()));
  // Телевизор выключили посреди загрузки
  db.setSetting('tv.sent', '');
  await new Promise((ok) => {
    const q = http.get(`${base}/api/public/tv/file?f=${VIDEO}`, { headers: { 'x-forwarded-for': '10.0.1.1' } }, (r) => { r.once('data', () => { q.destroy(); }); r.on('error', () => {}); });
    q.on('error', () => {});
    q.on('close', ok);
  });
  for (let i = 0; i < 50 && leftToday() <= DAY_BYTES - SIZE; i += 1) await new Promise((ok) => { setTimeout(ok, 20); });
  assert.ok(leftToday() > DAY_BYTES - SIZE, 'неотданное вернулось');
});

test('страница: старый язык, потока нет, автор песни подписан, меню ничего не меняет в портале', () => {
  const src = fs.readFileSync(new URL('../../web/site/tvplay.js', import.meta.url), 'utf8');
  const js = src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '').replace(/\/\^https[^,]*,/, '');
  assert.doesNotMatch(js.replace(/'(?:[^'\\\n]|\\.)*'/g, "''"), /=>|`|\b(?:const|let|class|async|await)\b|\?\.|\?\?|\bfetch\(|\.\.\./, 'только ES5: браузеры телевизоров старые');
  assert.match(js, /createObjectURL/, 'играем из памяти');
  assert.doesNotMatch(js, /\.src = (?:list|item|s)\.\w*\.?url/, 'адрес сервера ролику и музыке не даём — это был бы поток');
  assert.doesNotMatch(js, /\bx\.open\('(?!GET')/, 'только читаем');
  assert.match(js, /list\.credit/);
});

/* ------------------------------------------------------------ Сборка: tv/make.js и tv/media.json */

test('список роликов и песен: адреса, суммы, длина и размер, которые обещаны', () => {
  const all = [...media.video, ...media.music.flatMap((m) => m.tracks || [])];
  for (const x of all) {
    assert.match(x.sha256, /^[0-9a-f]{64}$/, x.title);
    assert.match(x.url, /^https:\/\/(?:assets\.mixkit\.co\/videos\/|incompetech\.com\/)/, x.title);
    assert.ok(x.title, x.url);
  }
  assert.equal(new Set(all.map((x) => x.sha256)).size, all.length, 'повторов нет');
  assert.match(media.about, /Mixkit.*License.*Kevin MacLeod.*CC BY 4\.0/);
  const sec = tv.loopSeconds(media.video);
  assert.ok(sec > 270 && sec < 310, `ролик минут на пять: ${sec}`);
  // 2 Мбит/с — потолок сборки: ролик не больше 80 МБ
  assert.ok(sec * 2e6 / 8 < 8e7);
  assert.deepEqual(media.music.map((m) => m.key), ['house', 'lounge', 'rock', 'hiphop', 'sea']);
  for (const c of media.video) assert.ok(c.sec * (c.slow || 1) > 3, c.title);
});

test('сборка: новая версия — только когда поменялся список; песни подписаны по времени', () => {
  assert.equal(tv.versionOf(media), tv.versionOf(structuredClone(media)));
  assert.notEqual(tv.versionOf(media), tv.versionOf({ ...media, video: media.video.slice(1) }));
  assert.match(tv.versionOf(media), /^[0-9a-f]{8}$/);
  assert.deepEqual(tv.timeline([{ title: 'А', sec: 100.4 }, { title: 'Б', sec: 60 }]), [{ at: 0, title: 'А' }, { at: 100, title: 'Б' }]);
  const args = tv.pieceArgs({ sec: 5, slow: 2, from: 3, cut: 0.3 }, { sec: 9 }, ['a.mp4', 'b.mp4'], 'out.mp4').join(' ');
  assert.match(args, /-ss 3 -t 5 -i a\.mp4/);
  assert.match(args, /-an /, 'ролик без звука: музыка отдельно');
  assert.match(args, /yuv420p/, 'другой формат кадра телевизоры не играют');
  assert.match(args, /-maxrate 2000k/);
});

test('сборка: чужой файл вместо нашего не берём, готовое второй раз не собираем', async () => {
  const work = fs.mkdtempSync(path.join(dir, 'make-'));
  const item = { title: 'Песня', url: 'https://incompetech.com/music/a.mp3', sha256: crypto.createHash('sha256').update('наш файл').digest('hex') };
  const answers = ['не то', 'опять не то'];
  assert.equal(await tv.download(item, work, { tries: 2, pause: 1, fetcher: async () => new Response(answers.shift()) }), null);
  assert.ok(!fs.readdirSync(work).some((f) => f.endsWith('.mp3')), 'подменённый файл в сборку не попал');
  // Сеть моргнула — берём со второго раза; уже скачанное второй раз не качаем
  const parts = [new Response('', { status: 503 }), new Response('наш файл')];
  const got = await tv.download(item, work, { tries: 3, pause: 1, fetcher: async () => parts.shift() });
  assert.equal(fs.readFileSync(got, 'utf8'), 'наш файл');
  assert.equal(await tv.download(item, work, { fetcher: () => assert.fail('уже есть') }), got);
  fs.rmSync(got);
  const small = { video: [], music: [] };
  fs.writeFileSync(path.join(work, 'list.json'), JSON.stringify({ v: tv.versionOf(small), done: true, video: null, photos: [], music: [] }));
  assert.equal(await tv.make(small, work), true);
  assert.equal(fs.existsSync(path.join(work, 'work')), false, 'даже не начинали');
});
