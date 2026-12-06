// Нумерованные миграции схемы: номер в PRAGMA user_version, старая база дописывается, сбой — откат
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { tempDataDir } from './helpers.js';

const dir = tempDataDir();
const db = await import('../src/db.js');
const { migrate, MIGRATIONS } = await import('../src/migrations.js');

const version = (base) => base.prepare('PRAGMA user_version').get().user_version;
const columns = (base, table) => base.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
const quiet = (fn) => {
  const log = console.log;
  console.log = () => {};
  try { return fn(); } finally { console.log = log; }
};

test('новая база: все миграции применены, повторный запуск ничего не меняет', () => {
  assert.equal(version(db.raw), MIGRATIONS.length);
  const tables = db.raw.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type = 'table'").get().n;
  migrate(db.raw);
  assert.equal(version(db.raw), MIGRATIONS.length);
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type = 'table'").get().n, tables);
  assert.ok(columns(db.raw, 'requests').includes('kind'));
});

test('старая база без номера: недостающие таблицы и колонки дописаны, данные на месте', () => {
  const file = path.join(dir, 'old.db');
  const old = new DatabaseSync(file);
  old.exec(`
    CREATE TABLE requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL, channel TEXT NOT NULL,
      client_name TEXT, status TEXT NOT NULL DEFAULT 'new', declined_by TEXT NOT NULL DEFAULT ''
    );
    INSERT INTO requests (created_at, channel, client_name) VALUES ('2025-01-01T00:00:00Z', 'telegram', 'Анна');
  `);
  quiet(() => migrate(old));
  assert.equal(version(old), MIGRATIONS.length);
  assert.ok(['model', 'lang', 'source_ref', 'kind', 'archived_at'].every((c) => columns(old, 'requests').includes(c)));
  assert.ok(columns(old, 'access_staff').includes('game'));
  assert.deepEqual(old.prepare('SELECT client_name, status, kind FROM requests').all().map((r) => ({ ...r })), [{ client_name: 'Анна', status: 'new', kind: null }]);
  old.close();
  fs.rmSync(file);
});

test('миграция со сбоем откатывается целиком, номер не растёт', () => {
  const base = new DatabaseSync(':memory:');
  const list = [
    { version: 1, name: 'первая', up: (d) => d.exec('CREATE TABLE a (x TEXT)') },
    { version: 2, name: 'со сбоем', up: (d) => { d.exec('CREATE TABLE b (y TEXT)'); d.exec('INSERT INTO nowhere VALUES (1)'); } }
  ];
  assert.throws(() => quiet(() => migrate(base, list)), /миграция 2 .*не применилась/);
  assert.equal(version(base), 1);
  const names = base.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
  assert.deepEqual(names, ['a']);
  // Исправили — следующий запуск применяет только вторую
  list[1].up = (d) => d.exec('CREATE TABLE b (y TEXT)');
  quiet(() => migrate(base, list));
  assert.equal(version(base), 2);
});

test('номера миграций идут подряд с 1', () => {
  assert.throws(() => migrate(new DatabaseSync(':memory:'), [{ version: 2, name: 'x', up: () => {} }]), /№1 записана с номером 2/);
});
