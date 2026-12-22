// Просмотр разработчика (/diag/portal): все разделы на чтение, «как сотрудник», запись в базу пропускается,
// копия базы без ключей, в ответе скрыты только ключи. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { tempDataDir } from './helpers.js';

const dir = tempDataDir();
const db = await import('../src/db.js');
const access = await import('../src/access.js');
const { developerGet, DEV_DENY } = await import('../src/staffPortal.js');
const { runReadOnly, readOnlyNow, isWriteSql } = await import('../src/readOnlyView.js');
const { hideKeys } = await import('../src/diag.js');

const admin = { email: 'boss@test.dev', name: 'Test Boss', role: 'admin' };
const role = access.saveRole({ name: 'Test manager role', perms: { requests: 'edit' } }, admin.email);
access.saveStaff({ name: 'Test Manager', email: 'manager@test.dev', roleId: role.id }, admin.email, { isAdminEmail: () => false });

test('запрет записи: SQL на запись узнаётся, SELECT / PRAGMA / VACUUM INTO — нет', () => {
  for (const sql of ['INSERT INTO t VALUES (1)', ' update t set x = 1', 'DELETE FROM t', 'REPLACE INTO t VALUES (1)', 'CREATE TABLE x (a)', 'BEGIN']) assert.ok(isWriteSql(sql), sql);
  for (const sql of ['SELECT 1', 'PRAGMA journal_mode = WAL', "VACUUM INTO '/tmp/x.db'", '']) assert.ok(!isWriteSql(sql), sql);
});

test('во время просмотра база не меняется, после — пишет как обычно (и таймеры из просмотра тоже)', async () => {
  db.setSetting('dev_probe', 'before');
  let timerWrite = null;
  await runReadOnly(async () => {
    assert.ok(readOnlyNow());
    db.setSetting('dev_probe', 'inside');
    db.raw.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('dev_probe_new', 'x');
    db.raw.exec("DELETE FROM settings WHERE key = 'dev_probe'");
    timerWrite = new Promise((resolve) => setTimeout(() => { db.setSetting('dev_timer', 'ok'); resolve(); }, 20));
    assert.equal(db.getSetting('dev_probe'), 'before', 'чтение работает');
  });
  assert.ok(!readOnlyNow());
  assert.equal(db.getSetting('dev_probe'), 'before');
  assert.equal(db.getSetting('dev_probe_new') ?? null, null);
  await timerWrite;
  assert.equal(db.getSetting('dev_timer'), 'ok', 'фоновая работа после запроса пишет');
  db.setSetting('dev_probe', 'after');
  assert.equal(db.getSetting('dev_probe'), 'after');
});

test('открыто всё, что портал отдаёт на чтение: прежде закрытый раздел, нет такого — 404', async () => {
  assert.deepEqual(DEV_DENY, []);
  const free = await developerGet('/op/free', [['type', 'scooter'], ['from', '2026-12-27'], ['to', '2027-01-08']]);
  assert.notEqual(free.status, 404, JSON.stringify(free.json));
  const prefs = await developerGet('/prefs/staff', []);
  assert.equal(prefs.status, 200, JSON.stringify(prefs.json));
  const none = await developerGet('/no/such/section', []);
  assert.equal(none.status, 404);
  assert.equal(none.json.error, 'not_found');
});

test('«как сотрудник»: его имя и его права; без as — разработчик; неизвестный — 404', async () => {
  const dev = await developerGet('/me', []);
  assert.equal(dev.status, 200);
  assert.equal(dev.json.user.email, 'developer@diag');
  const asManager = await developerGet('/me', [], { as: 'manager@test.dev' });
  assert.equal(asManager.status, 200);
  assert.equal(asManager.json.user.email, 'manager@test.dev');
  const byName = await developerGet('/me', [], { as: 'test manager' });
  assert.equal(byName.json.user.email, 'manager@test.dev', 'по имени тоже находит');
  const denied = await developerGet('/backup', [], { as: 'manager@test.dev' });
  assert.equal(denied.status, 403, 'у менеджера нет копий базы — и у просмотра «как он» нет');
  const unknown = await developerGet('/me', [], { as: 'nobody@test.dev' });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.json.error, 'staff_not_found');
});

test('копия базы разработчику: файл целиком, без единого ключа, в журнал копий не пишется', async () => {
  db.setSetting('auth_secret', 'secret-of-sign-in');
  db.setSetting('push_vapid', JSON.stringify({ publicKey: 'pub', privateKey: 'priv' }));
  db.setSetting('dev_marker', 'kept');
  const logBefore = db.raw.prepare('SELECT COUNT(*) AS n FROM db_backups').get().n;
  const out = await developerGet('/backup/download', []);
  assert.equal(out.status, 200);
  assert.match(out.type, /gzip/);
  assert.match(String(out.disposition), /kokon-db-/);
  const file = path.join(dir, 'dev-copy.db');
  fs.writeFileSync(file, zlib.gunzipSync(out.buffer));
  const copy = new DatabaseSync(file);
  const keys = copy.prepare('SELECT key FROM settings').all().map((r) => r.key);
  copy.close();
  assert.ok(keys.includes('dev_marker'), 'данные на месте');
  assert.ok(!keys.includes('auth_secret'));
  assert.ok(!keys.includes('push_vapid'));
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM db_backups').get().n, logBefore, 'просмотр ничего не записал');
  assert.ok(db.getSetting('push_vapid'), 'в самой базе ключ остался');
});

test('в ответе скрыты только ключи: имена и телефоны клиентов видны', () => {
  const out = hideKeys({
    client: { name: 'Ivan Testov', phone: '+66 81 000 1111' },
    ai: { apiKey: 'sk-ant-api03-abcdefghijklmnop', ownKey: true, tokens: 1200 },
    note: 'key sk-ant-api03-zzzzzzzzzzzzzzzz in text', password: 'p4ss', botToken: '123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
  });
  assert.equal(out.client.name, 'Ivan Testov');
  assert.equal(out.client.phone, '+66 81 000 1111');
  assert.equal(out.ai.apiKey, '•••');
  assert.equal(out.ai.ownKey, true);
  assert.equal(out.ai.tokens, 1200);
  assert.equal(out.note, 'key ••• in text');
  assert.equal(out.password, '•••');
  assert.equal(out.botToken, '•••');
});
