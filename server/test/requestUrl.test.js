// Разбор адреса и cookie запроса
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const { requestUrl, parseCookies } = await import('../src/http.js');

test('обычный адрес разбирается, неправильный — null, без исключения', () => {
  const url = requestUrl({ url: '/api/models?type=car&q=%D0%B0' });
  assert.equal(url.pathname, '/api/models');
  assert.equal(url.searchParams.get('type'), 'car');
  assert.equal(requestUrl({ url: { toString() { throw new TypeError('не разобрать'); } } }), null);
});

test('cookie с битой кодировкой не мешает остальным', () => {
  const cookies = parseCookies({ headers: { cookie: 'a=%E0%A4%A; jm_staff=ok%20ok; =x' } });
  assert.equal(cookies.a, '%E0%A4%A');
  assert.equal(cookies.jm_staff, 'ok ok');
});
