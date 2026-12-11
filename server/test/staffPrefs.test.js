// Вид портала: у новых сотрудников помощник — кнопкой ✨, у тех, кто уже был в портале, остаётся
// строка ввода. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const access = await import('../src/access.js');
const admin = { email: 'admin@test.dev' };
const opts = { isAdminEmail: () => false };

// Уже работают до обновления: один есть в «Доступах», другой только входил в портал
access.saveStaff({ name: 'Old Worker', email: 'old@test.dev', roleId: 'manager' }, admin.email, opts);
db.raw.prepare('INSERT INTO staff_sessions (token_hash, email, created_at, expires_at) VALUES (?, ?, ?, ?)')
  .run('test-token', 'visitor@test.dev', '2026-12-01T00:00:00Z', '2026-12-08T00:00:00Z');

const prefs = await import('../src/staffPrefs.js');

test('current staff keep the input bar, new staff get the ✨ button', () => {
  assert.equal(prefs.prefsOf('old@test.dev').assistant, 'bar');
  assert.equal(prefs.prefsOf('visitor@test.dev').assistant, 'bar');
  access.saveStaff({ name: 'New Worker', email: 'new@test.dev', roleId: 'manager' }, admin.email, opts);
  assert.equal(prefs.prefsOf('new@test.dev').assistant, 'button');
  assert.equal(prefs.prefsOf('nobody@test.dev').assistant, 'button');
  assert.equal(db.getSetting('prefs_assistant_new_button'), '1');
});
