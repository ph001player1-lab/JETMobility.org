// Первые минуты после перезапуска сервера (заявка №139, 26.12): «+N» из группы и карточка новой заявки не теряются.
// Данные выдуманные.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
const WORK = '111@g.us';
const sent = [];
let up = false; // отвечает ли контейнер бота
let connected = true;
let asked = 0;
const stub = http.createServer((rq, rs) => {
  let raw = '';
  rq.on('data', (c) => { raw += c; });
  rq.on('end', () => {
    const reply = (code, data) => { rs.writeHead(code, { 'Content-Type': 'application/json' }); rs.end(JSON.stringify(data)); };
    if (rq.url === '/status') {
      asked += 1;
      if (!up) return rq.socket.destroy();
      return reply(200, { status: connected ? 'connected' : 'reconnecting', groupId: WORK, groupSubject: 'Test requests', me: { id: '66000000000' }, members: [] });
    }
    if (rq.url === '/send') {
      if (!connected) return reply(409, { error: 'not_connected' });
      sent.push(JSON.parse(raw));
      return reply(200, { id: `m${sent.length}` });
    }
    reply(200, { ok: true });
  });
});
await new Promise((ok) => stub.listen(0, '127.0.0.1', ok));
process.env.INTERNAL_SECRET = 'test';
process.env.WABOT_URL = `http://127.0.0.1:${stub.address().port}`;
after(() => stub.close());

const db = await import('../src/db.js');
const wabot = await import('../src/wabot.js');
const { publishRequest } = await import('../src/staff.js');
db.setSetting('wabot_settings', JSON.stringify({ mode: 'on' }));

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await pause(20); }
  return false;
}
async function fromBot(path, body) {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers: { 'content-type': 'application/json' } });
  let status = 0;
  const res = { headersSent: false, setHeader() {}, writeHead(c) { status = c; return res; }, end() {} };
  await wabot.handleWabotInternal(req, res, new URL(`http://x${path}`));
  return status;
}
const newRequest = () => db.createRequest({ channel: 'site', clientName: 'Test Ann', clientPhone: '+10000000001', model: 'Honda Click', comment: '' });
const plus = (id) => fromBot('/internal/wabot/message', { kind: 'group', id: `g${id}`, groupId: WORK, author: '66000000001', authorName: 'Test Nick', text: `+${id}` });

test('«+N» пришёл раньше первой отметки бота: ждём и берём заявку', async () => {
  const r = newRequest();
  db.setWaGroupMessage(r.id, WORK, 'card1');
  assert.equal(wabot.waGroupChosen(), false, 'группа после перезапуска неизвестна');
  wabot.startWabotLink({ everyMs: 30 });
  assert.equal(await plus(r.id), 200);
  await pause(80);
  assert.equal(db.getRequest(r.id).status, 'new', 'бот ещё не отметился');
  assert.ok(asked > 1, 'сервер сам спрашивает бота');
  up = true;
  assert.ok(await until(() => db.getRequest(r.id).status === 'taken'), 'заявка взята');
  assert.equal(db.getRequest(r.id).taken_by_name, 'Test Nick');
  assert.ok(await until(() => sent.some((x) => x.quoted?.id === `g${r.id}`)), 'в группе ответили, кто взял');
  assert.equal(JSON.parse(db.getSetting('wabot_group')).id, WORK, 'группу запомнили');
});

test('Бот не на связи: карточка заявки ждёт и уходит один раз, взятая и старая — нет', async () => {
  connected = false;
  await fromBot('/internal/wabot/status', { connected: false, status: 'reconnecting', groupId: WORK });
  const a = newRequest();
  const b = newRequest();
  const old = newRequest();
  for (const r of [a, b, old]) await publishRequest(r);
  assert.ok(db.getRequest(a.id).wa_post_error, 'видно, что не дошла');
  db.takeRequest(b.id, 'x', 'Test Nick');
  db.raw.prepare('UPDATE requests SET created_at = ? WHERE id = ?').run(new Date(Date.now() - 13 * 3600000).toISOString(), old.id);
  connected = true;
  sent.length = 0;
  for (let i = 0; i < 3; i += 1) await fromBot('/internal/wabot/status', { connected: true, status: 'connected', groupId: WORK });
  assert.ok(await until(() => db.getRequest(a.id).wa_group_message_id));
  await pause(100);
  assert.equal(sent.filter((x) => x.text.includes(`#${a.id}`)).length, 1, 'карточка одна');
  assert.equal(db.getRequest(a.id).wa_post_error, null);
  assert.equal(sent.length, 1, 'взятую и вчерашнюю не шлём');
});

test('Ошибка не из-за связи: карточку каждые 2 минуты не повторяем', async () => {
  const r = newRequest();
  db.setPostError(r.id, 'wa', 'no_recipient');
  sent.length = 0;
  assert.equal(await wabot.postWaitingCards(), 0);
  assert.equal(sent.length, 0);
});
