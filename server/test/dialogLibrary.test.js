/**
 * Библиотека диалогов клиентского бота (test/fixtures/dialogs.json, решение владельца 30.12): случаи из настоящих
 * разговоров декабря, без личных данных. Красный тест — правка вернула старую ошибку, такая версия не выкатится.
 * Новый случай: что было (what), правило (rule, см. solve в dialogLibrary.js), вход и верный ответ (want).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/staffPortal.js');
const lib = await import('../src/dialogLibrary.js');
const stumbles = await import('../src/botStumbles.js');
const cases = JSON.parse(fs.readFileSync(new URL('./fixtures/dialogs.json', import.meta.url), 'utf8'));

for (const c of cases) test(`диалоги: ${c.what}`, () => assert.deepEqual(lib.solve(c), c.want));

test('в библиотеке нет телефонов, ников, ссылок и почты: репозиторий публичный', () => {
  const all = JSON.stringify(cases);
  assert.deepEqual((all.match(/\+?\d[\d\s()-]{8,}\d/g) || []).filter((m) => m.replace(/\D/g, '').length >= 9), []);
  assert.deepEqual(all.match(/https?:\/\/|@\w/g), null);
});

test('ошибки по неделям: доля, что видит код, вызовы менеджера; две недели лучше цели — можно начинать', () => {
  const NOW = Date.parse('2027-01-20T08:00:00Z');   // среда, неделя с 18.01
  const put = db.raw.prepare('INSERT INTO dialog_verdicts (chat_key, outcome, cause, reason, bot_error, upto, at, source) VALUES (?, ?, NULL, NULL, ?, ?, ?, ?)');
  const week = (iso, n, wrong) => { for (let i = 0; i < n; i += 1) put.run(`tg:${iso}${i}`, i % 2 ? 'left' : 'request', i < wrong ? 'бот повторил вопрос' : null, `${iso}T0${i % 9}:00:00.000Z`, `${iso}T12:00:00.000Z`, 'evening'); };
  week('2027-01-05', 20, 5);
  week('2027-01-13', 20, 1);
  week('2027-01-19', 4, 2);
  put.run('tg:staff', 'other', 'не клиент', '2027-01-13T05:00:00.000Z', '2027-01-13T12:00:00.000Z', 'evening');
  const chats = db.raw.prepare("INSERT INTO bot_chats (chat_key, channel, address, name, created_at, last_at) VALUES (?, 'telegram', '1', 'Test', ?, ?)");
  const msg = db.raw.prepare('INSERT INTO bot_messages (chat_key, at, who, text) VALUES (?, ?, ?, ?)');
  chats.run('tg:783', '2027-01-13T03:00:00.000Z', '2027-01-13T03:00:00.000Z');
  db.setChatLanguage('tg:783', 'ru');
  msg.run('tg:783', '2027-01-13T03:00:00.000Z', 'client', 'Шлемы есть?');
  msg.run('tg:783', '2027-01-13T03:00:20.000Z', 'bot', 'Да, шлемы есть, они бесплатные, выдадим вместе со скутером.');
  msg.run('tg:783', '2027-01-13T03:01:00.000Z', 'bot', 'Да, шлемы есть, они бесплатные, выдадим вместе со скутером!');
  stumbles.noteStumble('tg:783', 'repeat', '', Date.parse('2027-01-13T03:01:00Z'));
  stumbles.noteCalled('tg:783', null, Date.parse('2027-01-13T03:02:00Z'));
  let r = lib.dialogErrors(NOW);
  assert.deepEqual(r.weeks.map((w) => [w.week, w.dialogs, w.wrong, w.per100]), [['2027-01-18', 4, 2, null], ['2027-01-11', 20, 1, 5], ['2027-01-04', 20, 5, 25]]);
  assert.deepEqual(r.weeks[1].faults, { repeat: 1, hello: 0, language: 0 });
  assert.equal(r.weeks[1].called, 1);
  assert.deepEqual([r.good, r.ready], [1, false], 'неделя 04.01 хуже цели');
  assert.equal(r.last.length, 8);
  db.raw.prepare("UPDATE dialog_verdicts SET bot_error = NULL WHERE upto LIKE '2027-01-05%'").run();
  r = lib.dialogErrors(NOW);
  assert.deepEqual([r.good, r.ready], [2, true]);
});
