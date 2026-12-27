// Перезапуск сервера посреди разговора (решение владельца 26.12): сообщение, на которое не успели ответить, не теряется.
// Сервер запускаем отдельным процессом и останавливаем по-настоящему. Данные выдуманные.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { tempDataDir } from './helpers.js';

const dir = tempDataDir();
const WORK = '111@g.us';
const TOKEN = '1:test';
const toClient = []; // что ушло людям: { ch, to, text }
const stub = http.createServer((rq, rs) => {
  const parts = [];
  rq.on('data', (c) => parts.push(c));
  rq.on('end', () => {
    let body = {};
    try { body = JSON.parse(Buffer.concat(parts).toString() || '{}'); } catch { /* файл */ }
    const reply = (data) => { rs.writeHead(200, { 'Content-Type': 'application/json' }); rs.end(JSON.stringify(data)); };
    if (rq.url.startsWith('/bot')) {
      const method = rq.url.split('/').pop();
      if (method.startsWith('send') && Number(body.chat_id) > 0) toClient.push({ ch: 'tg', to: String(body.chat_id), text: body.text || '' });
      return reply({ ok: true, result: method === 'getMe' ? { username: 'test_bot' } : { message_id: toClient.length + 1 } });
    }
    if (rq.url === '/status') return reply({ status: 'connected', groupId: WORK, groupSubject: 'Test', me: { id: '66000000000' }, members: [] });
    if (rq.url.startsWith('/send')) toClient.push({ ch: 'wa', to: body.jid || body.to, text: body.text || body.caption || '' });
    return reply({ ok: true, id: `m${toClient.length}` });
  });
});
await new Promise((ok) => stub.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${stub.address().port}`;
const freePort = () => new Promise((ok) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });
const PORT = await freePort();
const INNER = await freePort();

let child = null;
let log = '';
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await pause(50); }
  return false;
}
async function start() {
  child = spawn(process.execPath, ['--no-warnings', fileURLToPath(new URL('../src/index.js', import.meta.url))], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, DATA_DIR: dir, UPLOADS_DIR: path.join(dir, 'uploads'), PORT: String(PORT), INTERNAL_PORT: String(INNER), INTERNAL_SECRET: 'test',
      WABOT_URL: base, OBSERVER_URL: 'http://127.0.0.1:9', TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_API_BASE: base }
  });
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  assert.ok(await until(() => fetch(`http://127.0.0.1:${PORT}/health`).then(() => true, () => false)), `сервер не запустился: ${log.slice(-600)}`);
}
async function stop(signal = 'SIGTERM') {
  const c = child;
  const gone = new Promise((ok) => c.once('exit', ok));
  c.kill(signal);
  await gone;
}
after(async () => { if (child?.exitCode === null && !child.signalCode) await stop('SIGKILL'); stub.close(); });

const inDb = (fn) => { const d = new DatabaseSync(path.join(dir, 'kokon.db')); try { d.exec('PRAGMA busy_timeout = 5000'); return fn(d); } finally { d.close(); } };
const left = () => inDb((d) => d.prepare('SELECT * FROM inbox').all());
const said = (key) => inDb((d) => d.prepare("SELECT text FROM bot_messages WHERE chat_key = ? AND who = 'client'").all(key)).map((x) => x.text);
const got = (to) => toClient.filter((x) => String(x.to).startsWith(String(to)));
let n = 100;
const waSay = (phone, text, more = {}) => fetch(`http://127.0.0.1:${INNER}/internal/wabot/message`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Internal-Secret': 'test' },
  body: JSON.stringify({ kind: 'client', id: `w${n += 1}`, jid: `${phone}@s.whatsapp.net`, phone, name: 'Test Ann', text, ...more }) });
const tgSend = (update) => fetch(`http://127.0.0.1:${PORT}/webhooks/telegram`, { method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': crypto.createHash('sha256').update(`webhook:${TOKEN}`).digest('hex').slice(0, 48) },
  body: JSON.stringify({ update_id: n += 1, ...update }) });
const tgSay = (id, text) => tgSend({ message: { message_id: n + 1, chat: { id, type: 'private' }, from: { id, first_name: 'Test Bob' }, text } });

test('сервер перезапустили, пока бот ждал конца сообщения: после запуска он отвечает один раз', async () => {
  await start();
  inDb((d) => d.prepare("INSERT INTO settings (key, value) VALUES ('wabot_settings', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify({ mode: 'on' })));
  await stop();
  await start();
  assert.equal((await waSay('15550000001', 'Hello! I want to rent a Ford Ranger')).status, 200);
  assert.equal((await tgSay(777001, 'Hi, need a scooter')).status, 200);
  await pause(300);
  assert.equal(left().length, 2, 'оба сообщения записаны');
  assert.equal(got('15550000001').length + got(777001).length, 0, 'ответить не успели');
  await stop();
  assert.equal(left().length, 2, 'остановка их не стёрла');
  await start();
  assert.ok(await until(() => got('15550000001').length && got(777001).length && !left().length), log.slice(-900));
  await pause(5000);
  assert.equal(got('15550000001').length, 1, 'WhatsApp: один ответ');
  assert.equal(got(777001).length, 1, 'Telegram: один ответ');
  assert.deepEqual(said('wa:15550000001'), ['Hello! I want to rent a Ford Ranger'], 'в переписке сообщение одно');
  assert.deepEqual(said('tg:777001'), ['Hi, need a scooter']);
  assert.match(log, /Inbox after a restart: 2 handled again/);
});

test('сервер упал: менеджер уже ответил или прошло больше 3 часов — бот молчит, старое видят люди', async () => {
  await waSay('15550000002', 'Is MG3 free tomorrow?');
  await waSay('15550000003', 'Do you have a big car?');
  await pause(200);
  await stop('SIGKILL');
  assert.equal(left().length, 2);
  inDb((d) => {
    d.prepare("INSERT INTO bot_messages (chat_key, at, who, text) VALUES ('wa:15550000002', ?, 'manager', 'Yes, it is')").run(new Date().toISOString());
    d.prepare("UPDATE inbox SET at = ? WHERE chat_key = 'wa:15550000003'").run(new Date(Date.now() - 4 * 3600000).toISOString());
  });
  await start();
  const questions = () => inDb((d) => d.prepare("SELECT kind, comment FROM requests WHERE client_chat_id LIKE '15550000003%'").all());
  assert.ok(await until(() => !left().length && questions().length), log.slice(-900));
  await pause(5000);
  assert.equal(got('15550000002').length, 0, 'менеджер ответил сам');
  assert.equal(got('15550000003').length, 0, 'через 4 часа клиенту бот не пишет');
  assert.deepEqual(questions().map((r) => ({ ...r })), [{ kind: 'question', comment: 'Do you have a big car?' }], 'вопрос — менеджеру');
});

test('сообщение пролежало в очереди WhatsApp-бота, пока сервер не работал: свежему бот отвечает, старому — нет, вопрос менеджеру', async () => {
  const ago = (h) => new Date(Date.now() - h * 3600000).toISOString();
  const fresh = await (await waSay('15550000005', 'Is the Ranger free?', { ts: ago(1) })).json();
  assert.equal(fresh.read, true);
  const old = await (await waSay('15550000006', 'Can you deliver a car to the hotel?', { ts: ago(5), id: 'late1' })).json();
  assert.equal(old.read, false, 'непрочитанное остаётся непрочитанным на телефоне менеджера');
  await waSay('15550000006', 'Can you deliver a car to the hotel?', { ts: ago(5), id: 'late1' });
  assert.ok(await until(() => got('15550000005').length), log.slice(-600));
  await pause(500);
  assert.equal(got('15550000006').length, 0, 'через 5 часов бот молчит');
  assert.deepEqual(said('wa:15550000006'), ['Can you deliver a car to the hotel?'], 'в переписке одно');
  // Минута ожидания менеджера проходит (в тесте — через перезапуск)
  await stop();
  await start();
  const q = () => inDb((d) => d.prepare("SELECT kind, comment FROM requests WHERE client_chat_id LIKE '15550000006%'").all());
  assert.ok(await until(() => q().length), log.slice(-900));
  assert.deepEqual(q().map((r) => ({ ...r })), [{ kind: 'question', comment: 'Can you deliver a car to the hotel?' }]);
  await pause(3000);
  assert.equal(got('15550000006').length, 0);
});

test('сотрудник или агент пишет боту в Telegram: отвечаем и на первое, и на второе сообщение', async () => {
  inDb((d) => d.prepare("INSERT INTO staff_contacts (channel, key, kind, name, set_at) VALUES ('telegram', '777009', 'staff', 'Test Nick', ?)").run(new Date().toISOString()));
  await tgSay(777009, 'тест');
  assert.ok(await until(() => got(777009).length && !left().length), `ответ на «тест»: ${log.slice(-600)}`);
  const first = got(777009).length;
  await tgSay(777009, 'стоп тест');
  assert.ok(await until(() => got(777009).length > first && !left().length), 'и на следующее сообщение');
});
