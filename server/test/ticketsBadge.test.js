// «Ошибки и предложения»: красное число — всё, что ещё не закрыто. Предложение от 8 декабря стояло «В работе», счётчик
// считал только новые, и владелец его три недели не видел (31.12). Данные выдуманные
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const { ticketsBadge, listTickets } = await import('../src/tickets.js');
const { closeIdea799 } = await import('../src/oneOffFixes.js');

const OWNER = { email: 'boss@test.dev', role: 'admin', perms: { 'tickets.view': true, 'tickets.edit': true } };
const NICK = { email: 'nick@test.dev', role: 'manager', perms: { 'tickets.view': true } };
const call = (fn, staff) => {
  let out = '';
  fn(staff, {}, { writeHead() { return this; }, setHeader() {}, end(x) { out = String(x || ''); } });
  return JSON.parse(out);
};
const add = (id, status, text, tab = 'calendar') => db.raw.prepare(`INSERT INTO tickets (id, kind, text, author_email, author_name, tab, status, created_at, updated_at)
  VALUES (?, 'idea', ?, 'nick@test.dev', 'Test Nick', ?, ?, '2026-12-08T10:00:00.000Z', '2026-12-08T10:00:00.000Z')`).run(id, text, tab, status);

add(1, 'done', 'Первое');
add(2, 'rejected', 'Второе');
add(3, 'work', 'the horizontal slider should remain still, it disappears after scrolling');
add(4, 'new', 'Новое');

test('число — новые и «В работе»; закрытые не считаются', () => {
  assert.deepEqual(call(ticketsBadge, OWNER), { count: 2, handler: true });
  assert.equal(call(listTickets, OWNER).badge, 2);
  assert.equal(call(ticketsBadge, NICK).count, 0, 'автору — только ответы ему');
});

test('предложение о полосе календаря закрывается само, один раз, автор видит ответ', () => {
  assert.equal(closeIdea799(), true);
  assert.equal(call(ticketsBadge, OWNER).count, 1);
  const t3 = call(listTickets, NICK).tickets.find((x) => x.id === 3);
  assert.equal(t3.status, 'done');
  assert.equal(t3.unseen, true);
  assert.match(t3.history.at(-1).note, /slider now stays at the bottom/);
  assert.equal(call(ticketsBadge, NICK).count, 1);
  db.raw.prepare("UPDATE tickets SET status = 'work' WHERE id = 3").run();
  assert.equal(closeIdea799(), false, 'открыли снова — сервер не трогает');
});

test('портал считает так же и рисует число красным во всех меню', () => {
  const web = new URL('../../web/staff/', import.meta.url);
  const read = (f) => readFileSync(new URL(f, web), 'utf8');
  assert.match(read('tickets.js'), /ctx\.onBadge\(st\.data\.tickets\.filter\(\(x\) => matches\(x, 'open'\)\)\.length, true\)/);
  assert.match(read('staff.js'), /tab\.id === 'tickets' \? ticketsCount\(\) : ''/);
  assert.match(read('staff.css'), /\.tabs \.count \{[^}]*background: var\(--rent\)/);
  assert.doesNotMatch(read('staff.css'), /\.count--tickets \{/);
});
