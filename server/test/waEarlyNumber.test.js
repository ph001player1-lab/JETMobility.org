// Номер, присланный раньше списка, — не выбор из него (01.01.2027, авиационная система): «And the x max?», следом «2» — клиенту нужны
// две штуки, а бот через 4 секунды показал список и оформил второй вариант. Разговор целиком, с заглушками Claude и WhatsApp.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
const serve = async (reply) => {
  const server = http.createServer((req, res) => {
    const parts = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', async () => {
      const out = await reply(JSON.parse(Buffer.concat(parts).toString() || '{}'), req);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
};
const asked = [], sent = [];
process.env.ANTHROPIC_BASE_URL = await serve((body) => {
  asked.push(body.messages?.[0]?.content?.map((c) => c.text || '').join('\n') || '');
  return { id: 'msg_test', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 5 },
    content: [{ type: 'text', text: JSON.stringify({ language: 'en', intent: 'answer', reply: 'Two scooters, got it.', outro: '', vehicleType: '', dateFrom: '', dateTo: '', wishes: '', options: [], model: '', heard: '', heardText: '',
      handover: '', handoverTime: '', handoverClient: '', managerNote: '', handoffReason: '', unknownQuestion: '', suspicion: '' }) }] };
});
process.env.INTERNAL_SECRET = 'test';
process.env.WABOT_URL = await serve((body, req) => {
  if (req.url === '/status') return { status: 'connected', groupId: '111@g.us', groupSubject: 'Test requests', me: { id: '66000000000' }, members: [] };
  if (/^\/send/.test(req.url)) sent.push(body);
  return { ok: true, id: `m${sent.length}` };
});

await import('../src/staffPortal.js');
process.env.ANTHROPIC_API_KEY = 'key-test';
const db = await import('../src/db.js');
const { _burstTiming } = await import('../src/burst.js');
const { handleWabotInternal } = await import('../src/wabot.js');
const { wabotUi, menuWaits, pickChoice } = await import('../src/channels/wabot.js');
db.setSetting('wabot_settings', JSON.stringify({ mode: 'on' }));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, what) => { for (let i = 0; i < 400; i += 1) { if (fn()) return; await sleep(10); } throw new Error(`не дождались: ${what}`); };
let id = 0;
async function say(phone, text) {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ kind: 'client', id: `c${id += 1}`, jid: `${phone}@s.whatsapp.net`, phone, name: 'Test', text }))]), { method: 'POST', headers: { 'content-type': 'application/json' } });
  const res = { headersSent: false, setHeader() {}, writeHead() { return res; }, end() {} };
  await handleWabotInternal(req, res, new URL('http://x/internal/wabot/message'));
}

test('списка нет: «2» читается вместе с прошлым сообщением, одним ответом', async () => {
  _burstTiming(80, 400);
  const phone = '66800089401';
  db.setChatLanguage(`wa:${phone}`, 'en');
  await say(phone, 'And the x max?');
  await sleep(20);
  await say(phone, '2');
  await until(() => sent.length, 'ответ бота');
  await sleep(200);
  assert.equal(asked.length, 1, 'один ход ИИ на оба сообщения');
  assert.match(asked[0], /Client: And the x max\?\n.*Client: 2$/m);
});

test('номер раньше списка — не выбор, список остаётся; номер после списка — выбор', async () => {
  _burstTiming(5, 20);
  const phone = '66800089402', key = `wa:${phone}`;
  db.setChatLanguage(key, 'en');
  const ui = wabotUi(key, async () => {});
  ui.pickSet(['Honda ADV 350', 'Yamaha XMAX']);
  assert.equal(menuWaits(key), true);
  assert.equal(pickChoice(key, '2', Date.now() - 4000), null);
  assert.equal(menuWaits(key), true, 'список не сгорел');
  assert.deepEqual(pickChoice(key, '2', Date.now() + 1000), { action: 'pick', value: 'Yamaha XMAX' });
});
