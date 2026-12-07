// Вход «не держится»: код принят, а браузер не сохранил cookie — портал сообщает, админ видит в «Доступах»
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();
const lt = await import('../src/loginTrouble.js');

const SAMSUNG = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36';

async function post(body) {
  const server = http.createServer((req, res) => lt.loginTroubleRoute(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const r = await fetch(`http://127.0.0.1:${server.address().port}/`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': SAMSUNG }, body: JSON.stringify(body) });
  const data = await r.json();
  server.close();
  return data;
}

test('отметку принимаем только сразу после входа по коду с этой почтой и только один раз', async () => {
  assert.deepEqual(await post({ email: 'ann@jet.test' }), { ok: false }, 'без входа по коду — не принимаем');
  lt.noteLogin('Ann@Jet.test');
  assert.deepEqual(await post({ email: 'ann@jet.test' }), { ok: true });
  assert.deepEqual(await post({ email: 'ann@jet.test' }), { ok: false }, 'второй раз на тот же вход — нет');
  const x = lt.loginTroubles().get('ann@jet.test');
  assert.equal(x.browser, 'Samsung Internet · Android');
  assert.ok(Date.parse(x.at) > Date.now() - 60000);
});

test('вход потом сработал — отметка снимается; вход по коду давнее 10 минут — не принимаем', () => {
  lt.clearTrouble('ANN@jet.test');
  assert.equal(lt.loginTroubles().get('ann@jet.test'), undefined);
  lt.noteLogin('old@jet.test', Date.now() - 11 * 60000);
  return post({ email: 'old@jet.test' }).then((r) => assert.deepEqual(r, { ok: false }, 'вход был больше 10 минут назад'));
});
