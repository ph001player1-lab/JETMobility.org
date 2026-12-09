// Ответил клиенту в «Переписке» портала — значит взял: новая заявка, которую никто не взял,
// становится его (как «Беру»), запись в заявке; клиенту второе «Вашей заявкой занимается…» не пишем
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
// Telegram-заглушка: что ушло клиенту; fail — отправка не прошла
const tgSent = [];
let fail = false;
const tgServer = http.createServer((req, res) => {
  const parts = [];
  req.on('data', (ch) => parts.push(ch));
  req.on('end', () => {
    const body = JSON.parse(Buffer.concat(parts).toString() || '{}');
    if (fail) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, description: 'Bad Request: chat not found' }));
    }
    tgSent.push({ method: req.url.split('/').pop(), ...body });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, result: { message_id: tgSent.length } }));
  });
});
await new Promise((r) => tgServer.listen(0, '127.0.0.1', r));
process.env.TELEGRAM_BOT_TOKEN = '1:test';
process.env.TELEGRAM_API_BASE = `http://127.0.0.1:${tgServer.address().port}`;

await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const c = await import('../src/botChats.js');
const { botsChatSend } = await import('../src/botsPortal.js');
const w = await import('../src/requestWork.js');

const at = new Date().toISOString();
const addStaff = db.raw.prepare(`INSERT INTO access_staff (name, email, telegram_id, whatsapp, role_id, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)`);
addStaff.run('Анна', 'anna@test', null, null, 'manager', at, at);
addStaff.run('Борис', 'boris@test', null, null, 'manager', at, at);
addStaff.run('Николай', 'nic@test', null, null, 'admin', at, at);
addStaff.run('Mech', 'mech@test', null, null, 'service', at, at);
const anna = { email: 'anna@test', name: 'Анна', role: 'manager' };
const boris = { email: 'boris@test', name: 'Борис', role: 'manager' };
const nic = { email: 'nic@test', name: 'Николай', role: 'admin' };

let n = 7000;
/** Клиент написал боту в Telegram и оставил заявку */
function client(name = 'Kate') {
  const chat = String(++n);
  c.logClientIn({ channel: 'telegram', key: `tg:${chat}`, address: chat, name, text: 'Hi' });
  const r = db.createRequest({ channel: 'telegram', clientChatId: chat, clientName: name, model: 'Honda Click 160', dateFrom: '2026-12-20', dateTo: '2026-12-27', lang: 'en' });
  return { chat, key: `tg:${chat}`, r };
}
/** POST /api/staff/bots/chat/send как из портала */
async function send(staff, body) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  req.headers = { 'content-type': 'application/json' };
  let status = 0;
  let out = '';
  const res = { writeHead: (s) => { status = s; }, end: (b) => { out = b; } };
  try {
    await botsChatSend(staff, req, res);
  } catch (err) {
    return { status: err.status, code: err.code };
  }
  return { status, ...JSON.parse(out) };
}
const notes = (rid) => db.raw.prepare('SELECT kind, by_name FROM request_notes WHERE request_id = ? ORDER BY id').all(rid).map((x) => ({ ...x }));
const toClient = (chat) => tgSent.filter((x) => String(x.chat_id) === chat).map((x) => x.text);

test('ответил из заявки — новая заявка его: «В работе», запись в заявке, клиенту одно сообщение', async () => {
  const { chat, r } = client();
  const out = await send(anna, { request: r.id, text: 'Hello! Bike is free.' });
  assert.equal(out.status, 200);
  assert.equal(out.took, r.id);
  assert.equal(out.lead.id, r.id);
  assert.equal(out.lead.mine, true);
  const now = db.getRequest(r.id);
  assert.equal(now.status, 'taken');
  assert.equal(now.taken_by_id, 'portal:anna@test');
  assert.equal(now.taken_by_name, 'Анна');
  assert.deepEqual(notes(r.id), [{ kind: 'take_chat', by_name: 'Анна' }]);
  const sent = toClient(chat);
  assert.equal(sent.length, 1, 'только ответ менеджера, без «Вашей заявкой занимается…»');
  assert.match(sent[0], /Bike is free/);
  assert.ok(w.isLeader(now, anna));
});

test('ответил из «Ботов» (по ключу чата) — берёт последнюю новую заявку клиента', async () => {
  const { key, r } = client();
  const out = await send(anna, { key, text: 'Hi there' });
  assert.equal(out.took, r.id);
  assert.equal(db.getRequest(r.id).taken_by_name, 'Анна');
});

test('админ ответил — заявка тоже его', async () => {
  const { r } = client();
  const out = await send(nic, { request: r.id, text: 'Hello' });
  assert.equal(out.took, r.id);
  assert.equal(db.getRequest(r.id).taken_by_id, 'portal:nic@test');
});

test('заявку уже взял другой — остаётся у него, записи нет', async () => {
  const { r } = client();
  await w.takeFromPortal(r.id, boris);
  const before = notes(r.id).length;
  const out = await send(anna, { request: r.id, text: 'Подскажу по цене' });
  assert.equal(out.status, 200);
  assert.equal(out.took, null);
  assert.equal(db.getRequest(r.id).taken_by_name, 'Борис');
  assert.equal(notes(r.id).length, before);
});

test('отправка не прошла — заявка остаётся новой', async () => {
  const { r } = client();
  fail = true;
  const out = await send(anna, { request: r.id, text: 'Hello' });
  fail = false;
  assert.equal(out.status, 502);
  assert.equal(out.code, 'send_failed');
  assert.equal(db.getRequest(r.id).status, 'new');
  assert.equal(notes(r.id).length, 0);
});

test('заявка в архиве — не берём', async () => {
  const a = client();
  assert.equal(db.getRequest(a.r.id).status, 'new');
  db.raw.prepare('UPDATE requests SET archived_at = ? WHERE id = ?').run(new Date().toISOString(), a.r.id);
  const out = await send(anna, { key: a.key, text: 'Hello' });
  assert.equal(out.took, null);
  assert.equal(db.getRequest(a.r.id).status, 'new');
  assert.equal(await w.takeByReply(a.r.id, anna), null);
});

test.after(() => tgServer.close());
