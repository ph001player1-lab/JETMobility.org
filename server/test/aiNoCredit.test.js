// На счёте Anthropic кончились деньги (решение владельца 27.12): запросы к ИИ ждут, сообщения о платежах не теряются,
// владельцу и админу — одно предупреждение
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';
import { tempDataDir } from './helpers.js';

tempDataDir();
process.env.ANTHROPIC_API_KEY = 'test-key';
delete process.env.TELEGRAM_BOT_TOKEN;
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const it = await import('../src/itSettings.js');
const { outOfCredit } = await import('../src/ai/claude.js');
const { AI_WAIT_CODES } = await import('../src/ai/codes.js');
const gf = await import('../src/groupFinance.js');

const apiError = (status, type, message, extra = {}) => Anthropic.APIError.generate(status, { type: 'error', error: { type, message, ...extra } }, message, new Headers());
const told = () => Number(db.getSetting('ai.no_credit.told.common') || 0);

test('отказ из-за денег узнаём в любом виде, другие ошибки — нет', () => {
  assert.ok(outOfCredit(apiError(402, 'billing_error', 'Payment required')));
  assert.ok(outOfCredit(apiError(400, 'invalid_request_error', 'Your credit balance is too low to access the Anthropic API.')));
  assert.ok(outOfCredit(apiError(400, 'invalid_request_error', 'You have reached your specified API usage limits.')));
  assert.ok(outOfCredit(apiError(429, 'rate_limit_error', 'Limit', { details: { error_code: 'enforced_spend_limit_reached' } })));
  assert.equal(outOfCredit(apiError(429, 'rate_limit_error', 'Too many requests, slow down')), false);
  assert.equal(outOfCredit(apiError(400, 'invalid_request_error', 'Could not process image')), false);
  assert.equal(outOfCredit(apiError(529, 'overloaded_error', 'Overloaded')), false);
  assert.equal(outOfCredit(new Error('credit balance is too low')), false, 'не ответ Claude');
});

test('после отказа ИИ не зовём 5 минут, потом пробуем снова; ответил — отметка снята', () => {
  assert.deepEqual(it.aiAllowed(), { ok: true });
  it.noteNoCredit(null, 'credit balance is too low');
  assert.equal(it.aiAllowed().code, 'ai_no_credit');
  assert.equal(it.aiAllowed('group_finance').code, 'ai_no_credit');
  assert.ok(it.noCreditSince());
  // Прошло больше пяти минут — один запрос проверяет, пополнили ли счёт
  it.noteNoCredit(null, '', Date.now() - it.NO_CREDIT_WAIT_MS - 1000);
  assert.equal(it.aiAllowed().ok, true);
  assert.ok(it.noCreditSince(), 'пока Claude не ответил, отметка остаётся');
  it.recordAiUsage({ purpose: 'group_finance', model: 'test', inputTokens: 1, outputTokens: 1, usd: 0.001 });
  assert.equal(it.noCreditSince(), null);
});

test('предупреждение — одно, а не на каждый отказ; не пополнили — ещё раз через сутки', () => {
  const start = Date.parse('2026-12-20T03:00:00Z');
  db.setSetting('ai.no_credit.told.common', '0');
  it.noteNoCredit(null, '', start);
  assert.equal(told(), start);
  it.noteNoCredit(null, '', start + 3600000);
  assert.equal(told(), start, 'через час — молчим');
  it.noteNoCredit(null, '', start + 25 * 3600000);
  assert.equal(told(), start + 25 * 3600000, 'через сутки — напоминаем');
});

test('сообщение о платеже ждёт в очереди и читается после пополнения', async () => {
  db.raw.prepare("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status) VALUES ('pay1', 'test', ?, '66800000011@c.us', 'Kostya', 'Received 5,000 thb cash', 'payment', 'parsed')")
    .run(new Date(Date.now() - 20 * 60000).toISOString());
  const row = () => db.raw.prepare("SELECT * FROM fin_ai WHERE message_id = 'pay1'").get();
  let calls = 0;
  const empty = async () => { calls++; throw Object.assign(new Error('no money'), { code: 'ai_no_credit' }); };
  for (let i = 0; i < 6; i++) await gf.scanGroupFinance({ one: empty, batch: empty });
  assert.equal(calls, 6);
  assert.equal(row().status, 'queued');
  assert.equal(row().attempts || 0, 0, 'попытки не тратятся');
  const batch = async ({ items }) => ({ model: 'test', usd: 0, result: { messages: items.map((x) => ({ n: x.n, relevant: true, summary: 'деньги', moves: [], balances: [], unsure: false, question: '' })) } });
  await gf.scanGroupFinance({ one: batch, batch });
  assert.equal(row().status, 'done');
  assert.ok(AI_WAIT_CODES.includes('ai_no_credit'));
});
