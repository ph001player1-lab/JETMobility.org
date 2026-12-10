// «🏛 Совет ИИ-агентов»: агент видит только то, что открыто его роли (потолок), и платим за каждый шаг ИИ
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';
tempDataDir();
const requests = [];
let failSecond = false;
const claudeServer = http.createServer((req, res) => {
  const parts = [];
  req.on('data', (c) => parts.push(c));
  req.on('end', () => {
    const body = JSON.parse(Buffer.concat(parts).toString() || '{}');
    requests.push(body);
    const last = body.messages[body.messages.length - 1];
    const text = typeof last.content === 'string' ? last.content : JSON.stringify(last.content);
    const tools = (body.tools || []).map((x) => x.name);
    if (text.includes('tool_result') && failSecond) { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'boom' } })); return; }
    let content;
    if (text.includes('tool_result')) content = [{ type: 'text', text: 'ok' }];
    else if (text.includes('USE_TOOL') && tools.includes('department_numbers')) content = [{ type: 'tool_use', id: 'toolu_1', name: 'department_numbers', input: { period: '7d' } }];
    else content = [{ type: 'text', text: 'ok' }];
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id: `msg_${requests.length}`, type: 'message', role: 'assistant', model: body.model, stop_reason: content[0].type === 'tool_use' ? 'tool_use' : 'end_turn', content, usage: { input_tokens: 100000, output_tokens: 10000 } }));
  });
});
await new Promise((r) => claudeServer.listen(0, '127.0.0.1', r));
after(() => { claudeServer.closeAllConnections(); claudeServer.close(); });
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${claudeServer.address().port}`;
process.env.ANTHROPIC_API_KEY = 'test-key';
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const council = await import('../src/council.js');
const access = await import('../src/access.js');
const owner = { email: 'owner@test.dev', name: 'Owner', role: 'owner' };
const post = (body) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers: { 'content-type': 'application/json' } });
async function call(route, staff, body, query = '') {
  let sent = null;
  const res = { writeHead() {}, setHeader() {}, end(b) { sent = JSON.parse(b); } };
  await route(staff, body ? post(body) : { method: 'GET' }, res, new URL(`http://x/api${query}`));
  return sent;
}
const at = new Date(Date.now() - 3600000).toISOString();
db.raw.prepare("INSERT INTO cash_moves (at, dir, kind, category, amount, currency, thb) VALUES (?, 'in', 'income', 'rent', 12345, 'THB', 12345)").run(at);
db.raw.prepare("INSERT INTO cash_moves (at, dir, kind, category, amount, currency, thb) VALUES (?, 'in', 'income', 'deposit', 7777, 'THB', 7777)").run(at);

test('агент без «Финансов» не получает денег в своих данных; без «Диалогов» — разбора диалогов', async () => {
  assert.equal(access.aiRolePerms('ai_agent_sales').finance, 'none');
  requests.length = 0;
  await call(council.councilAskRoute, owner, { agent: 'sales', text: 'USE_TOOL money?', period: 'today' });
  const result = JSON.stringify(requests.map((r) => r.messages));
  assert.ok(requests.length >= 2, 'инструмент вызван');
  assert.ok(!result.includes('12345') && !result.includes('7777'), 'суммы из кассы не попали к ИИ');
  assert.ok(!result.includes('moneyIn'));
});

test('ошибка на втором шаге: расход первого шага всё равно в лимите бота', async () => {
  failSecond = true;
  const usage = () => db.raw.prepare("SELECT COUNT(*) n FROM ai_usage WHERE purpose = 'agent_fin'").get().n;
  const before = usage();
  requests.length = 0;
  await call(council.councilAskRoute, owner, { agent: 'fin', text: 'USE_TOOL x', period: 'today' }).catch(() => null);
  failSecond = false;
  assert.equal(usage(), before + 1);
});
