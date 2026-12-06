// Разовое исправление: вопросы #48, #49 присоединяются к заявке #50 того же клиента, клиенту — ничего
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
// Порядок загрузки — как у сервера (index.js → staffPortal.js): у модулей есть взаимные импорты
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const { _oneOffFixes } = await import('../src/oneOffFixes.js');

const CHAT = 990008904;
const notes = (id) => db.raw.prepare('SELECT kind, text FROM request_notes WHERE request_id = ? ORDER BY id').all(id);

test('#48, #49 (вопросы) → в #50; «откуда узнали» с пожеланием клиента — в историю', async () => {
  for (let i = 1; i <= 47; i++) db.createRequest({ channel: 'whatsapp', clientChatId: `x${i}`, clientName: 'X', vehicleType: 'scooter', dateFrom: '2026-12-10', dateTo: '2026-12-12' });
  const q48 = db.createRequest({ channel: 'telegram', kind: 'question', clientChatId: CHAT, clientName: 'P', comment: 'Мотоцикл ~500 cc, доставка на пляж Сурин?' });
  const q49 = db.createRequest({ channel: 'telegram', kind: 'question', clientChatId: CHAT, clientName: 'P', comment: 'Стоимость и условия доставки на Сурин' });
  const r50 = db.createRequest({ channel: 'telegram', clientChatId: CHAT, clientName: 'P', vehicleType: 'motorcycle', model: 'Honda CBR500R',
    dateFrom: '2026-12-07', dateTo: '2026-12-08', estimateThb: 2760, heardFrom: 'другое: Покажите какие еще есть варианты, не сильно мощных мотоциклов ≈ 500сс' });
  assert.deepEqual([q48.id, q49.id, r50.id], [48, 49, 50]);

  for (const fix of _oneOffFixes) await fix();

  for (const id of [48, 49]) {
    const d = db.getRequest(id);
    assert.equal(d.merged_into, 50);
    assert.ok(d.archived_at);
  }
  const main = db.getRequest(50);
  assert.equal(main.model, 'Honda CBR500R');
  assert.equal(main.heard_from, null);
  assert.match(main.comment, /#48: .*Сурин/);
  assert.match(main.comment, /#49: .*Сурин/);
  const list = notes(50).map((n) => n.text).join('\n');
  assert.match(list, /Покажите какие еще есть варианты/);
  assert.match(list, /#48/);
  assert.match(list, /#49/);
  assert.match(db.getSetting('fix:req48-50-merge'), /^done/);
  assert.match(db.getSetting('fix:req47-mgzs'), /^skipped/);

  // Второй раз не выполняется
  const before = notes(50).length;
  for (const fix of _oneOffFixes) await fix();
  assert.equal(notes(50).length, before);
});
