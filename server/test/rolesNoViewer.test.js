// Роль «Просмотр» убрана (решение владельца): её нет в готовых ролях; сотрудник без роли — без прав;
// при загрузке списка «Просмотр» — неизвестная роль; новая роль — без прав, кроме своих тикетов.
// Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/db.js');
const access = await import('../src/access.js');
const { permissionsOf, roleOf } = await import('../src/roles.js');

const opts = { isAdminEmail: () => false };

test('готовые роли: «Просмотр» нет', () => {
  assert.ok(!access.getRole('viewer'));
  assert.ok(access.getRole('manager'));
});

test('сотрудник без роли (или с удалённой) — прав нет', () => {
  assert.equal(roleOf({ email: 'x@test', role: 'viewer' }), access.DEFAULT_ROLE);
  assert.deepEqual(permissionsOf({ email: 'x@test', role: 'viewer' }), []);
  assert.deepEqual(permissionsOf({ email: 'x@test', role: '' }), []);
});

test('сохранить сотрудника без роли нельзя', () => {
  assert.throws(() => access.saveStaff({ name: 'Test Nobody', email: 'nobody@test.dev', roleId: '', active: true }, 'test', opts), (e) => e.code === 'unknown_role');
  assert.throws(() => access.saveStaff({ name: 'Test Nobody', email: 'nobody@test.dev', roleId: 'viewer', active: true }, 'test', opts), (e) => e.code === 'unknown_role');
});

test('загрузка списка: «Просмотр» — неизвестная роль, «Менеджер» — добавлен', () => {
  const r = access.importStaffList('Test One; Просмотр; one@test.dev\nTest Two; Менеджер; two@test.dev', 'test', opts);
  assert.equal(r.added, 1);
  assert.deepEqual(r.errors.map((e) => [e.line, e.error]), [[1, 'unknown_role']]);
});
