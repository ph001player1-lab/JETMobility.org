// Карточка наблюдателя: после обновления сервера группы не пропадают (последний отчёт хранится
// в базе), «прочитано сегодня» и «последнее сообщение» считаются по сообщениям в базе, а пока
// первый отчёт не пришёл — честное «ждём связи», не «группа не выбрана». Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();

const db = await import('../src/db.js');
// Через «Персонал», как в портале (прямой импорт ловит круговую зависимость модулей)
await import('../src/team.js');
const { observerStatus } = await import('../src/journal/observer.js');

// Не раньше полуночи по Пхукету: сразу после полуночи «5 минут назад» — это уже вчера
const midnight = () => Date.parse(`${new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10)}T00:00:00+07:00`);
const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
const todayAgo = (min) => new Date(Math.max(Date.now() - min * 60000, Math.min(Date.now(), midnight() + (10 - min) * 1000))).toISOString();
const addMsg = (id, ts, source = 'live') => db.raw.prepare("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status) VALUES (?, ?, ?, 'x@c.us', 'Tester', 'тест', 'note', 'parsed')").run(id, source, ts);

test('first start, no report yet: «wait», not «no group»', () => {
  const o = observerStatus();
  assert.equal(o.link, 'wait');
  assert.equal(o.connected, false);
  assert.equal(o.groupSubject, null);
});

test('today and last message come from stored group messages', () => {
  addMsg('m1', todayAgo(5));
  addMsg('m2', todayAgo(2));
  addMsg('old', '2020-01-01T00:00:00.000Z');
  addMsg('imp', todayAgo(1), 'import');
  const o = observerStatus();
  assert.equal(o.today.received >= 2, true);
  assert.equal(o.today.received <= 3, true); // m1/m2 (+ «old» не сегодня, «imp» — выгрузка, не считается)
  assert.equal(o.lastMessageAt, db.raw.prepare("SELECT ts FROM wa_messages WHERE id = 'm2'").get().ts);
});

test('after a restart the last report is restored: groups shown, link ok while fresh', async () => {
  db.setSetting('observer_last', JSON.stringify({ connected: true, status: 'connected', groupId: 'g1@g.us', groupSubject: 'Work group', financeGroupId: 'f1@g.us', financeGroupSubject: 'Money group', lastSeenAt: ago(1) }));
  const fresh = await import('../src/journal/observer.js?restart=1');
  const o = fresh.observerStatus();
  assert.equal(o.groupSubject, 'Work group');
  assert.equal(o.financeGroupSubject, 'Money group');
  assert.equal(o.connected, true);
  assert.equal(o.link, 'ok');
  assert.deepEqual(fresh.observerGroup(), { id: 'g1@g.us', subject: 'Work group' });
});

test('restored report older than 6 minutes: still «wait» right after the update, then «lost»', async () => {
  db.setSetting('observer_last', JSON.stringify({ connected: true, status: 'connected', groupId: 'g1@g.us', groupSubject: 'Work group', lastSeenAt: ago(30) }));
  const fresh = await import('../src/journal/observer.js?restart=2');
  assert.equal(fresh.observerStatus().link, 'wait');
  assert.equal(fresh.observerStatus().groupSubject, 'Work group');
  assert.equal(fresh.observerStatus(Date.now() + 7 * 60000).link, 'lost');
});
