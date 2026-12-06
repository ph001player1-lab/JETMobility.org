// Внутренние заявки: в архив / из архива и удалить — только владелец и админ
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const ir = await import('../src/internalRequests.js');

const owner = { email: 'owner@test', name: 'Owner', role: 'owner' };
const manager = { email: 'mgr@test', name: 'Mgr', role: 'manager' };

test('архив и удаление внутренней заявки', async () => {
  const row = await ir.createTask(manager, { title: 'Тестовая заявка', details: 'тест001' });
  // Менеджер видит свою заявку, но кнопок архива/удаления у него нет
  const mine = ir.tasksFor(manager).find((x) => x.id === row.id);
  assert.ok(mine && !mine.actions.archive && !mine.actions.remove);
  assert.throws(() => ir.archiveTask(manager, { id: row.id }), (err) => err.code === 'not_yours');
  assert.throws(() => ir.deleteTask(manager, { id: row.id }), (err) => err.code === 'not_yours');

  const v = ir.tasksFor(owner).find((x) => x.id === row.id);
  assert.ok(v.actions.archive && v.actions.remove && !v.actions.restore);

  ir.archiveTask(owner, { id: row.id, archived: true });
  // В архиве: в обычных списках (игра, помощник) нет, во вкладке «Заявки» — с пометкой
  assert.ok(!ir.tasksFor(owner).some((x) => x.id === row.id));
  assert.ok(!ir.tasksFor(manager).some((x) => x.id === row.id));
  const a = ir.tasksFor(owner, { archived: true }).find((x) => x.id === row.id);
  assert.ok(a.archived && a.actions.restore && !a.actions.archive && !a.actions.done && !a.actions.move);
  assert.ok(a.notes.some((n) => n.kind === 'archive'));

  ir.archiveTask(owner, { id: row.id, archived: false });
  assert.ok(ir.tasksFor(owner).some((x) => x.id === row.id && !x.archived));

  ir.deleteTask(owner, { id: row.id });
  assert.ok(!ir.tasksFor(owner, { archived: true }).some((x) => x.id === row.id));
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM internal_notes WHERE task_id = ?').get(row.id).n, 0);
  assert.throws(() => ir.deleteTask(owner, { id: row.id }), (err) => err.code === 'not_found');
});
