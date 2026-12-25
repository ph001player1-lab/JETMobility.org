// Решение владельца 25.12: все ИИ-сотрудники на Sonnet 5.6; сложное думает на Extra, обычное — на Medium.
// Запрос к Claude: модель, глубина, место под ответ, память инструкции и её цена, ответ не по схеме —
// ещё один раз, долгий поиск — прежние части ответа не теряются. Заглушка Claude, данные выдуманные
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();

const requests = [];
let answers = [];
const server = http.createServer((req, res) => {
  const parts = [];
  req.on('data', (c) => parts.push(c));
  req.on('end', () => {
    const body = JSON.parse(Buffer.concat(parts).toString() || '{}');
    requests.push(body);
    const a = answers.shift() || {};
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id: `msg_${requests.length}`, type: 'message', role: 'assistant', model: body.model, stop_reason: a.stop || 'end_turn',
      content: a.content || [{ type: 'text', text: '{"ok":true}' }], usage: a.usage || { input_tokens: 1000, output_tokens: 100 } }));
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
after(() => { server.closeAllConnections(); server.close(); });
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}`;
process.env.ANTHROPIC_API_KEY = 'test-key';

await import('../src/staffPortal.js');
const it = await import('../src/itSettings.js');
const { askStructured } = await import('../src/ai/claude.js');

const SCHEMA = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false };
const ask = (over) => askStructured({ system: 'Test', content: [{ type: 'text', text: 'Hi' }], schema: SCHEMA, ...over });
const text = (t) => ({ type: 'text', text: t });

test('модель и глубина: рассуждения — Extra (места больше), обычные задачи — Medium, подсобные — Haiku со своей глубиной', async () => {
  assert.equal(it.aiSettings().model, 'claude-sonnet-5-6');
  requests.length = 0;
  await ask({ purpose: 'analyst_reason', bot: 'analyst', effort: 'xhigh' });
  await ask({ purpose: 'analyst_answer', bot: 'analyst', effort: 'medium' });
  await ask({ purpose: 'client_bot', effort: 'low' });
  await ask({ purpose: 'analyst_photo_sort', bot: 'analyst', model: it.HAIKU, effort: 'low' });
  assert.deepEqual(requests.map((r) => [r.model, r.output_config.effort, r.max_tokens]), [
    ['claude-sonnet-5-6', 'xhigh', 64000], ['claude-sonnet-5-6', 'medium', 16000], ['claude-sonnet-5-6', 'medium', 16000], ['claude-haiku-5-5', 'low', 16000]]);
  // Запасная модель — у Sonnet, у Haiku её нет
  assert.deepEqual(requests.map((r) => r.fallbacks || null), ['default', 'default', 'default', null]);
  // Глубина бота из «Персонала» перевешивает задуманную, но не у подсобной задачи на другой модели
  it.saveAiBot('analyst', { depth: 'high' });
  requests.length = 0;
  await ask({ purpose: 'analyst_answer', bot: 'analyst', effort: 'medium' });
  await ask({ purpose: 'analyst_photo_sort', bot: 'analyst', model: it.HAIKU, effort: 'low' });
  assert.deepEqual(requests.map((r) => r.output_config.effort), ['high', 'low']);
  it.saveAiBot('analyst', { depth: '' });
});

test('ответ не по схеме — выбрасываем и спрашиваем ещё один раз; второй раз тоже — ошибка', async () => {
  requests.length = 0;
  answers = [{ stop: 'schema_enforcement_failed', content: [text('{"ok":')] }, {}];
  const r = await ask({ purpose: 'expense' });
  assert.deepEqual(r.result, { ok: true });
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].messages, requests[0].messages, 'негодный ответ обратно не отправляем');
  assert.equal(r.usd, (2000 * 2 + 200 * 10) / 1e6, 'оба запроса — в расходе');
  answers = [{ stop: 'schema_enforcement_failed' }, { stop: 'schema_enforcement_failed' }];
  await assert.rejects(ask({ purpose: 'expense' }), { code: 'ai_failed' });
  assert.equal(requests.length, 4);
});

test('ответ — из последнего текстового блока: в прежнем бывает недописанный', async () => {
  answers = [{ content: [text('{"ok":fal'), text('{"ok":true}')] }];
  assert.deepEqual((await ask({ purpose: 'expense' })).result, { ok: true });
});

test('долгий поиск: прежние части ответа остаются в запросе без изменений', async () => {
  requests.length = 0;
  const part = (n) => [text(`часть ${n}`)];
  answers = [{ stop: 'pause_turn', content: part(1) }, { stop: 'pause_turn', content: part(2) }, { content: [text('Вот: {"ok"'), text(':true}')] }];
  const r = await ask({ purpose: 'vehicle_value', bot: 'ledger', webSearch: { maxUses: 2 } });
  assert.deepEqual(r.result, { ok: true });
  assert.deepEqual(requests[2].messages.map((m) => m.role), ['user', 'assistant', 'assistant']);
  assert.deepEqual(requests[2].messages.slice(1).map((m) => m.content[0].text), ['часть 1', 'часть 2']);
});

test('цена памяти инструкции: на 5 минут ×1,25, на час ×2, чтение ×0,05 (Haiku ×0,1)', () => {
  const u = { input_tokens: 100, cache_creation_input_tokens: 3000, cache_creation: { ephemeral_5m_input_tokens: 1000, ephemeral_1h_input_tokens: 2000 }, cache_read_input_tokens: 10000 };
  assert.equal(it.inputTokensOf(u, 'claude-sonnet-5-6'), 100 + 1250 + 4000 + 500);
  assert.equal(it.inputTokensOf(u, it.HAIKU), 100 + 1250 + 4000 + 1000);
  assert.equal(it.inputTokensOf({ input_tokens: 5, cache_creation_input_tokens: 100 }, 'claude-sonnet-5-6'), 130);
  assert.equal(it.inputTokensOf(null, 'claude-sonnet-5-6'), 0);
});
