// Файл в новом окне: ссылка на 10 минут (на телефоне новое окно — браузер без входа в портал). Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const access = await import('../src/access.js');
const { staffRoute } = await import('../src/staffPortal.js');
const links = await import('../src/fileLinks.js');

const admin = { email: 'boss@test.dev', name: 'Test Boss', role: 'admin' };
const role = access.saveRole({ name: 'Test manager role', perms: { requests: 'edit' } }, admin.email);
const mk = (email, name) => access.saveStaff({ name, email, roleId: role.id }, admin.email, { isAdminEmail: () => false });
mk('one@test.dev', 'Test One');
mk('two@test.dev', 'Test Two');

/** Вход: сессия в базе и кука, как после письма со ссылкой */
function cookieFor(email) {
  const token = crypto.randomBytes(16).toString('hex');
  db.createStaffSession(crypto.createHash('sha256').update(token).digest('hex'), email, new Date(Date.now() + 86400000).toISOString());
  return `jr_staff=${token}`;
}
const fileOf = (email, text) => Number(db.raw.prepare('INSERT INTO assistant_files (msg_id, staff, name, mime, size, data, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
  .run(0, email, 'note.txt', 'text/plain', text.length, Buffer.from(text), new Date().toISOString()).lastInsertRowid);

function fakeRes() {
  const res = { status: 0, headers: {}, body: null };
  res.writeHead = (s, h) => { res.status = s; Object.assign(res.headers, h || {}); return res; };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.end = (b) => { res.body = b == null ? null : Buffer.from(b); };
  return res;
}
const post = (body, cookie) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', url: '/api/staff/file-link', headers: { 'content-type': 'application/json', cookie } });
const get = (url, cookie) => ({ method: 'GET', url, headers: cookie ? { cookie } : {} });

async function call(method, path, req) {
  const res = fakeRes();
  const url = new URL(req.url, 'http://localhost');
  try {
    await staffRoute(method, path)(req, res, url);
  } catch (err) {
    res.status = err.status || 500;
    res.body = Buffer.from(JSON.stringify({ error: err.code || err.message }));
  }
  return res;
}
const json = (res) => JSON.parse(String(res.body));

test('путь файла: только файлы из списка и только id / download', () => {
  assert.deepEqual(links.parseFilePath('/docs/pdf?id=5'), { path: '/docs/pdf', query: 'id=5' });
  assert.deepEqual(links.parseFilePath('/docs/pdf?id=5&download=1&x=evil'), { path: '/docs/pdf', query: 'id=5&download=1' });
  assert.equal(links.parseFilePath('/requests?id=1'), null, 'не файл — нельзя');
  assert.equal(links.parseFilePath('/docs/pdf'), null, 'без id — нельзя');
  assert.equal(links.parseFilePath('/../diag/portal?id=1'), null);
  assert.equal(links.makeFileLink('', '/docs/pdf?id=5'), null, 'без сотрудника — нельзя');
});

test('ссылка открывает файл без входа, от имени того, кто её взял; через 10 минут — нет', async () => {
  const id = fileOf('one@test.dev', 'hello');
  const one = cookieFor('one@test.dev');

  // Без ссылки и без входа — как было на телефоне
  const plain = await call('GET', '/api/staff/assistant/file', get(`/api/staff/assistant/file?id=${id}`));
  assert.equal(plain.status, 401);

  const made = await call('POST', '/api/staff/file-link', post({ path: `/assistant/file?id=${id}` }, one));
  assert.equal(made.status, 200);
  const { url } = json(made);
  assert.match(url, /^\/api\/staff\/file\?t=[\w-]{20,}$/);

  // Новое окно: куки нет, а файл открывается (и второй раз в течение 10 минут — телефон может скачать повторно)
  for (let i = 0; i < 2; i++) {
    const open = await call('GET', '/api/staff/file', get(url));
    assert.equal(open.status, 200);
    assert.equal(String(open.body), 'hello');
  }

  // Через 10 минут ссылка не действует
  const token = new URL(url, 'http://x').searchParams.get('t');
  assert.ok(links.fileLinkOf(token, Date.now() + links.LINK_TTL_MS - 1000));
  assert.equal(links.fileLinkOf(token, Date.now() + links.LINK_TTL_MS + 1000), null);
  const stale = await call('GET', '/api/staff/file', get(url));
  assert.equal(stale.status, 410);
  assert.match(String(stale.body), /Ссылка устарела/);

  // Выдуманная ссылка — та же страница
  const fake = await call('GET', '/api/staff/file', get('/api/staff/file?t=nope'));
  assert.equal(fake.status, 410);
});

test('права те же: чужой файл по ссылке не открыть; отозвали доступ — ссылка не работает', async () => {
  const id = fileOf('one@test.dev', 'secret');
  const two = cookieFor('two@test.dev');
  const made = await call('POST', '/api/staff/file-link', post({ path: `/assistant/file?id=${id}` }, two));
  const open = await call('GET', '/api/staff/file', get(json(made).url));
  assert.equal(open.status, 404, 'Test Two не видит вложение Test One');

  const own = fileOf('two@test.dev', 'mine');
  const mine = await call('POST', '/api/staff/file-link', post({ path: `/assistant/file?id=${own}` }, two));
  const row = access.allStaff().find((s) => s.email === 'two@test.dev');
  access.deleteStaff(row.id, admin.email);
  const after = await call('GET', '/api/staff/file', get(json(mine).url));
  assert.equal(after.status, 410, 'доступа больше нет — файл не отдаём');

  // Без входа ссылку не взять, не тот путь — 400
  const anon = await call('POST', '/api/staff/file-link', post({ path: `/assistant/file?id=${own}` }, ''));
  assert.equal(anon.status, 401);
  const bad = await call('POST', '/api/staff/file-link', post({ path: '/fleet?id=1' }, cookieFor('one@test.dev')));
  assert.equal(bad.status, 400);
});
