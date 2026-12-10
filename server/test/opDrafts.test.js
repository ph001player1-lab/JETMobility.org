// «＋ Операция»: пустые черновики не копятся, незавершённые удаляются ночью в 3:00 (Бангкок) (данные выдуманные)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/documents.js');
const db = await import('../src/db.js');
const { draftHasContent, draftCutoff, draftExpiresAt, cleanupDrafts } = await import('../src/operations.js');

const bkk = (s) => Date.parse(`${s}+07:00`);
const row = (over = {}) => ({ photos: '[]', note: '', proposal: null, form: null, ...over });

test('пусто: выбран только вид операции; начато: техника, клиент, сумма, записка, фото', () => {
  assert.equal(draftHasContent(row()), false);
  assert.equal(draftHasContent(row({ form: JSON.stringify({ kind: 'booking' }) })), false);
  // Ручная форма без техники: служебные поля и пустые строки — не «начато»
  assert.equal(draftHasContent(row({ form: JSON.stringify({ kind: 'expense', at: '2026-12-10T10:00', fuel: '', equipment: [], expense: { amount: '', category: '' }, income: { vehicleId: null } }) })), false);
  assert.equal(draftHasContent(row({ form: JSON.stringify({ kind: 'booking', vehicleId: 5 }) })), true);
  assert.equal(draftHasContent(row({ form: JSON.stringify({ kind: 'booking', clientName: 'Test Client' }) })), true);
  assert.equal(draftHasContent(row({ form: JSON.stringify({ kind: 'expense', expense: { amount: '300' } }) })), true);
  assert.equal(draftHasContent(row({ note: 'бензин' })), true);
  assert.equal(draftHasContent(row({ photos: JSON.stringify([{ file: 'p.jpg' }]) })), true);
});

test('граница ночной уборки: после 3:00 — полночь сегодня, до 3:00 — полночь вчера (Бангкок)', () => {
  assert.equal(draftCutoff(bkk('2026-12-11T03:30:00')), new Date(bkk('2026-12-11T00:00:00')).toISOString());
  assert.equal(draftCutoff(bkk('2026-12-11T02:30:00')), new Date(bkk('2026-12-10T00:00:00')).toISOString());
  assert.equal(draftCutoff(bkk('2026-12-11T23:59:00')), new Date(bkk('2026-12-11T00:00:00')).toISOString());
});

test('удалится следующей ночью в 3:00', () => {
  assert.equal(draftExpiresAt(new Date(bkk('2026-12-10T23:00:00')).toISOString()), new Date(bkk('2026-12-11T03:00:00')).toISOString());
  assert.equal(draftExpiresAt(new Date(bkk('2026-12-10T09:00:00')).toISOString()), new Date(bkk('2026-12-11T03:00:00')).toISOString());
  // Тронули после полуночи — живёт до следующей ночи
  assert.equal(draftExpiresAt(new Date(bkk('2026-12-11T01:00:00')).toISOString()), new Date(bkk('2026-12-12T03:00:00')).toISOString());
});

test('уборка: вчерашний начатый и пустой старше часа — удалены; сегодняшний начатый и свежий пустой — остаются', () => {
  const add = (updated, form, note = null) => {
    const at = new Date(bkk(updated)).toISOString();
    return Number(db.raw.prepare('INSERT INTO op_drafts (staff_email, hint, note, form, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('test@example.test', 'expense', note, form ? JSON.stringify(form) : null, at, at).lastInsertRowid);
  };
  const oldFilled = add('2026-12-10T22:00:00', { kind: 'expense', vehicleId: 3 });
  const oldNote = add('2026-12-10T10:00:00', null, 'заправка');
  const emptyHour = add('2026-12-11T02:00:00', { kind: 'expense' });
  const emptyFresh = add('2026-12-11T03:20:00', { kind: 'expense' });
  const todayFilled = add('2026-12-11T01:00:00', { kind: 'expense', vehicleId: 4 });
  cleanupDrafts(bkk('2026-12-11T03:30:00'));
  const status = (id) => db.raw.prepare('SELECT status FROM op_drafts WHERE id = ?').get(id).status;
  assert.equal(status(oldFilled), 'cancelled');
  assert.equal(status(oldNote), 'cancelled');
  assert.equal(status(emptyHour), 'cancelled');
  assert.equal(status(emptyFresh), 'open');
  assert.equal(status(todayFilled), 'open');
});
