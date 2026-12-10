// Telegram: сбой сети при подключении — повтор (1 с, 3 с); другие ошибки — без повтора.
// Отчёт: кому не дошёл из-за сбоя — повтор с первого не дошедшего сообщения. Данные выдуманные.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
process.env.TELEGRAM_BOT_TOKEN = '123:test';
process.env.TELEGRAM_API_BASE = 'http://telegram.invalid';

await import('../src/db.js');
await import('../src/opsRegistry.js');
const api = await import('../src/telegram/api.js');
const rep = await import('../src/dailyReports.js');
api.NET_RETRY_MS.splice(0, 2, 1, 1);

const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; });

const netErr = (code) => Object.assign(new TypeError('fetch failed'), { cause: { code } });
const connectErr = () => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('agg'), { errors: [{ code: 'ETIMEDOUT' }] }) });
const ok = (result = { message_id: 1 }) => new Response(JSON.stringify({ ok: true, result }), { status: 200 });

/** Подменить fetch: по очереди — ошибка (бросить) или ответ; записывает, что ушло */
function script(steps) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null });
    const step = steps.shift();
    if (step instanceof Error) throw step;
    return step || ok();
  };
  return calls;
}

test('сбой подключения дважды — третья попытка доходит', async () => {
  const calls = script([connectErr(), netErr('ECONNRESET'), ok({ message_id: 7 })]);
  const res = await api.sendMessage(111, 'hi');
  assert.equal(res.message_id, 7);
  assert.equal(calls.length, 3);
});

test('сбой подключения три раза — ошибка после трёх попыток', async () => {
  const calls = script([netErr('ETIMEDOUT'), netErr('ETIMEDOUT'), netErr('ETIMEDOUT'), ok()]);
  await assert.rejects(api.sendMessage(111, 'hi'), /fetch failed/);
  assert.equal(calls.length, 3);
});

test('другие ошибки (таймаут ответа, ответ Telegram) — без повтора', async () => {
  let calls = script([Object.assign(new Error('timeout'), { name: 'TimeoutError' }), ok()]);
  await assert.rejects(api.sendMessage(111, 'hi'), /timeout/);
  assert.equal(calls.length, 1);
  calls = script([new Response(JSON.stringify({ ok: false, description: 'Bad Request: chat not found' }), { status: 400 })]);
  await assert.rejects(api.sendMessage(111, 'hi'), /chat not found/);
  assert.equal(calls.length, 1);
  assert.equal(api.isNetError(new TypeError('fetch failed')), false, 'без причины — не сеть');
});

test('отчёт: повтор с первого не дошедшего сообщения, дошёл — в «доставлено»', async () => {
  const calls = script([ok(), ok()]);
  const status = { delivered: ['A'], failed: [{ name: 'B', why: 'send_failed' }, { name: 'C', why: 'no_start' }] };
  await rep.resend([{ name: 'B', telegramId: 222, skip: 1 }], ['one', 'two', 'three'], status, false);
  assert.deepEqual(calls.map((c) => c.body.text), ['two', 'three']);
  assert.deepEqual(status.delivered, ['A', 'B']);
  assert.deepEqual(status.failed, [{ name: 'C', why: 'no_start' }]);
  assert.equal(rep.REPORT_RETRY_MS, 5 * 60000);
});
