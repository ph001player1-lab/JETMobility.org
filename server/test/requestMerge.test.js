// Один клиент — одна открытая заявка: вопрос → бронь, замена брони, вопрос в открытую заявку, «Объединить»
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
// Порядок загрузки — как у сервера (index.js → staffPortal.js): у модулей есть взаимные импорты
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const m = await import('../src/requestMerge.js');

const notes = (id) => db.raw.prepare('SELECT kind, text FROM request_notes WHERE request_id = ? ORDER BY id').all(id);
const booking = (model, from, to) => ({ channel: 'telegram', clientChatId: 555, clientName: 'Kate', vehicleType: 'car', model, dateFrom: from, dateTo: to, lang: 'ru' });
const who = { channel: 'telegram', chatId: 555, phone: null, username: 'kate_t' };

test('тот же клиент: чат, телефон (последние 9 цифр) или ник', () => {
  const r = { channel: 'telegram', client_chat_id: '555', client_phone: '+66 81 234 5678', client_username: 'Kate_T' };
  assert.ok(m.sameClient(r, { channel: 'telegram', chatId: 555 }));
  assert.ok(!m.sameClient(r, { channel: 'whatsapp', chatId: 555 }));
  assert.ok(m.sameClient(r, { channel: 'whatsapp', chatId: 'x', phone: '0812345678' }));
  assert.ok(m.sameClient(r, { channel: 'site', username: '@kate_t' }));
  assert.ok(!m.sameClient(r, { channel: 'site', username: 'other' }));
  // Другой чат Telegram с тем же ником (ник сменили, его занял другой человек) — не тот же клиент
  assert.ok(!m.sameClient(r, { channel: 'telegram', chatId: 777, username: 'kate_t' }));
});

test('вопрос → бронь в той же заявке; та же бронь — без изменений; другая — замена с «было → стало»', async () => {
  const q = db.createRequest({ channel: 'telegram', clientChatId: 555, clientName: 'Kate', kind: 'question', comment: 'Подача к пирсу?' });
  const a = await m.placeBooking(who, booking('Ford EcoSport', '2027-01-23', '2027-02-06'));
  assert.equal(a.how, 'upgraded');
  assert.equal(a.request.id, q.id);
  assert.equal(a.request.kind, null);
  assert.equal(a.request.model, 'Ford EcoSport');

  const same = await m.placeBooking(who, booking('Ford EcoSport', '2027-01-23', '2027-02-06'));
  assert.equal(same.how, 'same');
  assert.equal(same.request.id, q.id);

  const b = await m.placeBooking(who, booking('MG ZS', '2027-01-23', '2027-02-06'), { mode: 'replace' });
  assert.equal(b.how, 'replaced');
  assert.equal(b.request.id, q.id);
  assert.equal(db.getRequest(q.id).model, 'MG ZS');
  assert.match(notes(q.id).at(-1).text, /Ford EcoSport.*→.*MG ZS/);

  // «Ещё одна машина» — вторая заявка со ссылкой на первую
  const c = await m.placeBooking(who, booking('Honda ADV 350', '2027-01-24', '2027-01-30'), { mode: 'another' });
  assert.equal(c.how, 'another');
  assert.notEqual(c.request.id, q.id);
  assert.match(c.request.comment, new RegExp(`#${q.id}`));

  // Вопрос менеджеру при открытой заявке — комментарием в неё, новой заявки нет
  const before = db.raw.prepare('SELECT COUNT(*) n FROM requests').get().n;
  const open = await m.questionToOpen(who, 'Можно детское кресло?');
  assert.ok(open);
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM requests').get().n, before);
  assert.match(notes(open.id).at(-1).text, /детское кресло/);
});

test('«Объединить»: дубль в архив «объединена в #N», его вопрос и комментарии — в главную', async () => {
  const main = db.createRequest(booking('Ford EcoSport', '2027-03-01', '2027-03-05'));
  const dup = db.createRequest({ channel: 'telegram', clientChatId: 555, clientName: 'Kate', kind: 'question', comment: 'Подача к пирсу Донсак?' });
  db.raw.prepare('INSERT INTO request_notes (request_id, at, by_email, by_name, kind, text) VALUES (?, ?, ?, ?, ?, ?)').run(dup.id, new Date().toISOString(), null, 'Nic', 'comment', 'Позвонить утром');
  const cands = await m.mergeCandidates(main.id);
  assert.ok(cands.some((x) => x.id === dup.id));

  await m.mergeRequests(main.id, dup.id, { email: 'a@test', name: 'Admin' });
  const d = db.getRequest(dup.id);
  assert.equal(d.merged_into, main.id);
  assert.ok(d.archived_at);
  const r = db.getRequest(main.id);
  assert.match(r.comment, /Донсак/);
  assert.equal(r.model, 'Ford EcoSport');
  const list = notes(main.id).map((n) => n.text).join('\n');
  assert.match(list, /Позвонить утром/);
  assert.match(list, new RegExp(`#${dup.id}`));

  await assert.rejects(m.mergeRequests(main.id, dup.id, { name: 'Admin' }), (err) => err.code === 'already_merged');
  await assert.rejects(m.mergeRequests(main.id, main.id, { name: 'Admin' }), (err) => err.code === 'same');
  await assert.rejects(m.mergeRequests(main.id, 99999, { name: 'Admin' }), (err) => err.code === 'not_found');
  // Объединённая заявка больше не «открытая» и не кандидат
  assert.ok(!(await m.mergeCandidates(main.id)).some((x) => x.id === dup.id));
});
