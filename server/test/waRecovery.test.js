// WhatsApp-бот не входит (14.12.2026): откат на рабочую версию, вход без сохранённого адреса сервера,
// причина в портале, «Привязать номер заново» (владелец и админ), очередь отчётов портала в группы.
// Данные выдуманные.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { tempDataDir } from './helpers.js';

tempDataDir();
// Бот WhatsApp — заглушка: mode 'down' — не на связи, 'bad' — плохой запрос, 'ok' — отправил
const calls = [];
let mode = 'ok';
const stub = http.createServer((rq, rs) => {
  let raw = '';
  rq.on('data', (c) => { raw += c; });
  rq.on('end', () => {
    const body = JSON.parse(raw || '{}');
    calls.push({ path: rq.url, ...body });
    const reply = (code, data) => { rs.writeHead(code, { 'Content-Type': 'application/json' }); rs.end(JSON.stringify(data)); };
    if (mode === 'down' && rq.url === '/send') return reply(409, { error: 'not_connected' });
    if (mode === 'bad' && rq.url === '/send') return reply(400, { error: 'no_recipient' });
    if (rq.url === '/relink') return reply(200, { ok: true });
    reply(200, { id: `m${calls.length}` });
  });
});
await new Promise((ok) => stub.listen(0, '127.0.0.1', ok));
process.env.INTERNAL_SECRET = 'test';
process.env.WABOT_URL = `http://127.0.0.1:${stub.address().port}`;
after(() => stub.close());

const db = await import('../src/db.js');
const wabot = await import('../src/wabot.js');
const outbox = await import('../src/waOutbox.js');
const rc = await import('../../wabot/src/reconnect.js');
const WORK = '111@g.us';
db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: WORK }));
const fresh = (m) => { calls.length = 0; mode = m; db.setSetting('wabot_outbox', '[]'); };

const admin = { email: 'boss@test.dev', name: 'Test Boss', role: 'admin' };
const manager = { email: 'manager@test.dev', name: 'Test Manager', role: 'manager' };
function fakeRes() {
  const res = { status: 0, body: null };
  res.writeHead = (s) => { res.status = s; return res; };
  res.setHeader = () => {};
  res.end = (b) => { res.body = b ? JSON.parse(String(b)) : null; };
  return res;
}

test('reconnect.js: у бота и Наблюдателя одна и та же копия', () => {
  const read = (p) => fs.readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
  assert.equal(read('../../observer/src/reconnect.js'), read('../../wabot/src/reconnect.js'));
});

test('версия: новая, пока не 3 неудачи подряд; потом рабочая; совпадают или рабочей нет — новая', () => {
  const latest = [2, 3000, 200];
  const good = [2, 3000, 100];
  assert.deepEqual(rc.pickVersion({ latest, good, fails: 0 }), { version: latest, fallback: false });
  assert.deepEqual(rc.pickVersion({ latest, good, fails: 2 }), { version: latest, fallback: false });
  assert.deepEqual(rc.pickVersion({ latest, good, fails: 3 }), { version: good, fallback: true });
  assert.deepEqual(rc.pickVersion({ latest, good, fails: 9 }), { version: good, fallback: true });
  assert.deepEqual(rc.pickVersion({ latest, good: [2, 3000, 200], fails: 9 }), { version: latest, fallback: false });
  assert.deepEqual(rc.pickVersion({ latest, good: null, fails: 9 }), { version: latest, fallback: false });
  // Новую не узнали — рабочая; нет обеих — версия библиотеки (null)
  assert.deepEqual(rc.pickVersion({ latest: null, good, fails: 0 }), { version: good, fallback: false });
  assert.deepEqual(rc.pickVersion({ latest: null, good: null, fails: 5 }), { version: null, fallback: false });
  assert.deepEqual(rc.pickVersion({ latest, good: ['x'], fails: 5 }), { version: latest, fallback: false });
});

test('другой сервер: после 6 неудач подряд, один раз за обрыв; рабочая версия из файла', () => {
  assert.equal(rc.shouldResetRoute({ fails: 5, resetDone: false }), false);
  assert.equal(rc.shouldResetRoute({ fails: 6, resetDone: false }), true);
  assert.equal(rc.shouldResetRoute({ fails: 12, resetDone: true }), false);
  assert.deepEqual(rc.parseGoodVersion('{"version":[2,3000,5]}'), [2, 3000, 5]);
  assert.equal(rc.parseGoodVersion('{"version":null}'), null);
  assert.equal(rc.parseGoodVersion('not json'), null);
  assert.equal(rc.versionText([2, 3000, 5]), '2.3000.5');
});

test('бот не на связи: отчёт ждёт в очереди (с числом фото), плохой запрос — просто не ушёл', async () => {
  fresh('down');
  const r = await wabot.postFleetEvent('Rented\n#1234 Test Car\n[portal 1 · Test Boss]', [Buffer.from([0xff, 0xd8, 1]), Buffer.from([0xff, 0xd8, 2])]);
  assert.equal(r.status, 'queued');
  assert.equal(outbox.outboxSize(), 1);
  const [item] = JSON.parse(db.getSetting('wabot_outbox'));
  assert.equal(item.group, WORK);
  assert.equal(item.photos, 2);
  // Фото без отчёта не отправляли
  assert.deepEqual(calls.map((c) => c.path), ['/send']);

  fresh('bad');
  const bad = await wabot.postFleetEvent('Rented\n#1234 Test Car');
  assert.equal(bad.status, 'failed');
  assert.equal(outbox.outboxSize(), 0);
});

test('бот снова на связи: отчёты уходят по одному, последней строкой — «с опозданием» и время события', async () => {
  fresh('ok');
  const at = Date.parse('2026-12-14T04:45:00Z'); // 11:45 по Пхукету
  outbox.enqueueReport(WORK, 'Rented\n#1234 Test Car\n[portal 1 · Test Boss]', 2, at);
  outbox.enqueueReport(WORK, 'Accepted\n#5678 Test Bike\n[portal 2 · Test Boss]', 0, at + 60000);
  const sent = [];
  const gaps = [];
  const r = await outbox.drainOutbox({ send: async (to, text) => { sent.push({ to, text }); }, now: () => at + 3600000, sleep: async (ms) => { gaps.push(ms); } });
  assert.deepEqual(r, { sent: 2, dropped: 0 });
  assert.deepEqual(gaps, [10000]);
  assert.equal(sent[0].to, WORK);
  const lines = sent[0].text.split('\n');
  // Отчёт как был (метка портала на месте — Наблюдатель и финансовый бот его узнают), в конце — фото и опоздание
  assert.equal(lines[0], 'Rented');
  assert.ok(lines.includes('[portal 1 · Test Boss]'));
  assert.match(lines.at(-2), /^📷 2 photos — in the portal$/);
  assert.match(lines.at(-1), /^⏱ Sent late: the WhatsApp bot was offline · event at 11:45 14\.12$/);
  assert.match(sent[1].text, /event at 11:46 14\.12$/);
  assert.equal(outbox.outboxSize(), 0);
});

test('старше 12 часов — не отправляем; не ушло — останавливаемся, остальное ждёт', async () => {
  fresh('ok');
  const now = Date.parse('2026-12-14T12:00:00Z');
  outbox.enqueueReport(WORK, 'Old report', 0, now - 13 * 3600000);
  outbox.enqueueReport(WORK, 'Report A', 0, now - 3600000);
  outbox.enqueueReport(WORK, 'Report B', 0, now - 1800000);
  let n = 0;
  const r = await outbox.drainOutbox({
    send: async () => { n++; if (n === 2) throw Object.assign(new Error('not connected'), { code: 'not_connected' }); },
    now: () => now, sleep: async () => {}
  });
  assert.deepEqual(r, { sent: 1, dropped: 1 });
  const left = JSON.parse(db.getSetting('wabot_outbox'));
  assert.deepEqual(left.map((x) => x.text), ['Report B']);
});

test('отчёт, пришедший во время отправки очереди, не теряется', async () => {
  fresh('ok');
  const now = Date.now();
  outbox.enqueueReport(WORK, 'Report A', 0, now);
  const sent = [];
  await outbox.drainOutbox({
    send: async (to, text) => {
      sent.push(text.split('\n')[0]);
      if (sent.length === 1) outbox.enqueueReport(WORK, 'Report B', 0, now + 1000);
    },
    now: () => now + 2000, sleep: async () => {}
  });
  assert.deepEqual(sent, ['Report A', 'Report B']);
  assert.equal(outbox.outboxSize(), 0);
});

test('причина для портала: с какого времени, код и текст WhatsApp, попытки, версия', () => {
  const d = wabot.downOf({ error: 'Connection Failure', lastCode: 500, attempts: 7, version: '2.3000.200', goodVersion: '2.3000.100', fallback: true, routeReset: true }, '2026-12-14T04:19:00Z');
  assert.deepEqual(d, { since: '2026-12-14T04:19:00Z', error: 'Connection Failure', code: 500, attempts: 7, version: '2.3000.200', goodVersion: '2.3000.100', fallback: true, routeReset: true });
  assert.deepEqual(wabot.downOf({ attempts: -3 }, ''), { since: null, error: null, code: null, attempts: 0, version: null, goodVersion: null, fallback: false, routeReset: false });
});

test('«Привязать номер заново»: только владелец и админ; стирает «последний раз на связи»', async () => {
  fresh('ok');
  await assert.rejects(wabot.wabotPortalRelink(manager, {}, fakeRes()), { code: 'owner_or_admin_only' });
  assert.equal(calls.length, 0);
  db.setSetting('wabot_last_ok', '2026-12-14T04:19:00Z');
  const res = fakeRes();
  await wabot.wabotPortalRelink(admin, {}, res);
  assert.equal(res.status, 200);
  assert.deepEqual(calls.map((c) => c.path), ['/relink']);
  assert.equal(db.getSetting('wabot_last_ok'), '');
});
