// Пачка сообщений клиента: бот ждёт, пока клиент допишет, и отвечает один раз
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const { collectBurst, flushBurst, burstsPending, holdBurst, freeBurst, absorbBurst, isThinking, _burstTiming } = await import('../src/burst.js');
const { isCommandText } = await import('../src/client.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('три сообщения подряд — один ответ на все, по порядку', async () => {
  _burstTiming(40, 500);
  const calls = [];
  const run = (parts, direct) => { calls.push({ parts, direct }); };
  collectBurst('wa:1', 'Oke', run);
  await sleep(10);
  collectBurst('wa:1', 'Now', run);
  await sleep(10);
  collectBurst('wa:1', '?', run);
  assert.equal(calls.length, 0);
  await sleep(80);
  assert.deepEqual(calls, [{ parts: ['Oke', 'Now', '?'], direct: false }]);
  assert.equal(burstsPending(), 0);
});

test('пишет без остановки — отвечаем не позже предела от первого сообщения', async () => {
  _burstTiming(40, 90);
  const calls = [];
  const run = (parts) => { calls.push(parts); };
  for (let i = 0; i < 6; i++) { collectBurst('wa:2', `m${i}`, run); await sleep(25); }
  await sleep(60);
  assert.ok(calls.length >= 2, `ответов: ${calls.length}`);
  assert.deepEqual(calls.flat(), ['m0', 'm1', 'm2', 'm3', 'm4', 'm5']);
});

test('кнопка или «старт» — сначала накопленное, сразу', async () => {
  _burstTiming(1000, 5000);
  const calls = [];
  collectBurst('tg:3', 'Click forza', (parts, direct) => { calls.push({ parts, direct }); return 'done'; });
  assert.equal(flushBurst('tg:3', true), 'done');
  assert.deepEqual(calls, [{ parts: ['Click forza'], direct: true }]);
  assert.equal(flushBurst('tg:3', true), null);
  assert.equal(burstsPending(), 0);
});

test('команды бот не копит', () => {
  for (const v of ['1', '8.', '2)', '2️⃣', '🔟', '0', 'start', 'Старт', '/start', 'назад', 'язык']) assert.equal(isCommandText(v), true, v);
  for (const v of ['Oke', 'Now', '?', 'Click forza', '15.12-20.12', '2 bikes please']) assert.equal(isCommandText(v), false, v);
});

test('пока ИИ думает, новое сообщение не становится вторым ответом: его забирают в тот же ход', async () => {
  _burstTiming(20, 60);
  const calls = [];
  const run = (parts) => { calls.push(parts); };
  holdBurst('tg:7');
  assert.equal(isThinking('tg:7'), true);
  collectBurst('tg:7', 'И ещё вопрос', run, 5);
  await sleep(50);
  assert.deepEqual(calls, [], 'таймер вышел, но ИИ ещё думает');
  assert.deepEqual(absorbBurst('tg:7'), { parts: ['И ещё вопрос'], ids: [5] });
  assert.equal(absorbBurst('tg:7'), null);
  freeBurst('tg:7');
  await sleep(20);
  assert.deepEqual(calls, []);
  assert.equal(isThinking('tg:7'), false);
});

test('ИИ закончил и не забрал — сообщение не теряется, отвечаем на него следующим ходом', async () => {
  _burstTiming(10, 30);
  const calls = [];
  holdBurst('tg:8');
  collectBurst('tg:8', 'Уже после ответа', (parts) => { calls.push(parts); });
  await sleep(40);
  freeBurst('tg:8');
  await sleep(10);
  assert.deepEqual(calls, [['Уже после ответа']]);
  assert.equal(burstsPending(), 0);
});
