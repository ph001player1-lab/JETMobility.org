// Счётчики станций схемы: вызовы, ошибки, время — в памяти и после записи в базу
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const m = await import('../src/metrics.js');
const { caddyMetric } = await import('../src/traffic.js');
const { aiMetricKey } = await import('../src/ai/claude.js');

const T = Date.parse('2026-12-06T10:30:00Z');
const MIN = 60000;

test('вызовы, ошибки и время за час / день / неделю', () => {
  m._resetLive();
  m.count('tg.in.client', { ms: 100, at: T - 5 * MIN });
  m.count('tg.in.client', { ms: 300, at: T - 4 * MIN });
  m.count('tg.in.client', { ok: false, ms: 200, error: new Error('Telegram sendMessage failed: bot123456:AAAbbb-ccc blocked'), at: T - 3 * MIN });
  // Два часа назад: в «за час» не входит, в «за день» — да
  m.count('tg.in.client', { ms: 50, at: T - 120 * MIN });
  // Неделю назад и ещё час — никуда
  m.count('tg.in.client', { at: T - 8 * 24 * 60 * MIN });

  const live = m.metricsSummary('hour', T).stations['tg.in.client'];
  assert.equal(live.calls, 3);
  assert.equal(live.errors, 1);
  assert.equal(live.avgMs, 200);
  assert.equal(live.maxMs, 300);
  // Ключ бота в тексте ошибки не сохраняется
  assert.ok(!live.lastError.message.includes('AAAbbb'));

  // После записи в базу — то же самое
  m.flush(T);
  const hour = m.metricsSummary('hour', T).stations['tg.in.client'];
  assert.deepEqual({ calls: hour.calls, errors: hour.errors, avgMs: hour.avgMs }, { calls: 3, errors: 1, avgMs: 200 });
  assert.equal(m.metricsSummary('day', T).stations['tg.in.client'].calls, 4);
  assert.equal(m.metricsSummary('week', T).stations['tg.in.client'].calls, 4);

  // Новые вызовы досчитываются к записанным
  m.count('tg.in.client', { ms: 400, at: T - MIN });
  assert.equal(m.metricsSummary('hour', T).stations['tg.in.client'].calls, 4);
  m.flush(T);
  assert.equal(m.metricsSummary('hour', T).stations['tg.in.client'].calls, 4);
});

test('timed: время и ошибка, исключение идёт дальше', async () => {
  m._resetLive();
  const ok = await m.timed('mail', async () => 'sent');
  assert.equal(ok, 'sent');
  await assert.rejects(m.timed('mail', async () => { const e = new Error('x'); e.code = 'ai_failed'; e.detail = 'overloaded, call +66 81 234 5678'; throw e; }));
  const s = m.metricsSummary('hour').stations.mail;
  assert.equal(s.calls, 2);
  assert.equal(s.errors, 1);
  assert.ok(s.lastError.message.startsWith('ai_failed: overloaded'));
  // Телефон из текста ошибки не сохраняется
  assert.ok(!/234/.test(s.lastError.message));
});

test('станции: Caddy по домену, ИИ по задаче, неверный ключ — мимо', () => {
  m._resetLive();
  const ts = (T - 2 * MIN) / 1000;
  caddyMetric({ ts, status: 200, duration: 0.012, request: { uri: '/webhooks/telegram' } }, 'bot.jetmobility.org');
  caddyMetric({ ts, status: 502, duration: 1.5, request: { uri: '/api/staff/fleet?x=1' } }, 'staff.jetmobility.org');
  caddyMetric({ ts, status: 200, duration: 0.004, request: { uri: '/' } }, 'jetmobility.org');
  const st = m.metricsSummary('hour', T).stations;
  assert.equal(st['caddy.bot'].calls, 1);
  assert.equal(st['caddy.bot'].avgMs, 12);
  assert.equal(st['caddy.staff'].errors, 1);
  assert.equal(st['caddy.staff'].lastError.message, 'HTTP 502 /api/staff/fleet');
  assert.equal(st['caddy.site'].calls, 1);

  assert.equal(aiMetricKey('client_bot'), 'ai.bot');
  assert.equal(aiMetricKey('finance_report'), 'ai.fin');
  assert.equal(aiMetricKey('group_finance'), 'ai.fin');
  assert.equal(aiMetricKey('translate'), 'ai.portal');
  assert.equal(aiMetricKey('chat_translate'), 'ai.tr');

  m.count('Bad Key!');
  m.count('');
  assert.ok(!Object.keys(m.metricsSummary('hour', T).stations).some((k) => !/^[a-z]/.test(k)));
});

test('cleanError убирает почту, телефоны и ключи', () => {
  const s = m.cleanError('Resend failed for owner@example.com: key sk-ant-abcdefghijk, phone +66 81 999 0000');
  assert.ok(!s.includes('owner@example.com'));
  assert.ok(!s.includes('abcdefghijk'));
  assert.ok(!s.includes('999'));
});

/* ---- Время ответа и самые долгие запросы (решение владельца 26.12) */

const http = await import('node:http');
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
/** Настоящий сервер на один запрос: что увидел watchRequest */
async function watched(handler, { body = null, slowBody = 0 } = {}) {
  let seen;
  const finished = new Promise((ok) => { seen = ok; });
  const server = http.createServer((req, res) => m.watchRequest(req, res, () => handler(req, res), seen));
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  await new Promise((ok, fail) => {
    const req = http.request({ port: server.address().port, host: '127.0.0.1', method: body ? 'POST' : 'GET', headers: { Connection: 'close' } }, (res) => { res.resume(); res.on('end', ok); });
    req.on('error', fail);
    if (body) req.write(body);
    setTimeout(() => req.end(), slowBody);
  });
  server.close();
  return finished;
}

test('Время ответа — только работа сервера: долгая отдача, долгая отправка фото и ожидание ИИ не входят', async () => {
  const work = await watched(async (req, res) => { await wait(60); res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }); res.end('{}'); });
  assert.ok(work.ms >= 50 && work.ms < 1000, String(work.ms));
  assert.deepEqual([work.file, work.status], [false, 200]);
  // Ответ начали сразу, а отдавали долго (медленный интернет сотрудника)
  const sending = await watched(async (req, res) => { res.writeHead(200, { 'Content-Type': 'image/jpeg' }); res.write('x'); await wait(250); res.end('y'); });
  assert.ok(sending.ms < 200, String(sending.ms));
  assert.equal(sending.file, true);
  // Сотрудник долго отправлял фото
  const upload = await watched(async (req, res) => { for await (const c of req) void c; res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); }, { body: 'photo', slowBody: 250 });
  assert.ok(upload.ms < 200, String(upload.ms));
  // Ждали ИИ
  const ai = await watched(async (req, res) => { await m.timed('ai.portal', () => wait(250)); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); });
  assert.ok(ai.ms < 200 && ai.wait >= 200, JSON.stringify(ai));
  // Обычное ожидание (Автопрокат, база) — время портала
  const ws = await watched(async (req, res) => { await m.timed('ws', () => wait(80)); res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('ok'); });
  assert.ok(ws.ms >= 70 && ws.wait === 0 && ws.file === false, JSON.stringify(ws));
});

test('Самые долгие запросы: быстрые не пишем, адрес без параметров и длинных номеров, 7 дней в списке, 14 — в базе', () => {
  m._resetLive();
  m.noteSlow('GET', '/api/staff/game/state', 400, 0, T);
  m.noteSlow('GET', '/api/staff/game/state', 3000, 0, T - 5 * MIN);
  m.noteSlow('GET', '/api/staff/game/state', 1000, 500, T);
  m.noteSlow('POST', '/api/staff/crm/66812345678', 1500, 0, T);
  m.noteSlow('GET', '/api/staff/old', 9000, 0, T - 8 * 86400000);
  m.noteSlow('GET', '/api/staff/older', 9000, 0, T - 20 * 86400000);
  let list = m.slowRequests(T);
  assert.deepEqual(list.map((x) => [x.path, x.n, x.avgMs, x.maxMs, x.waitMs]), [['GET /game/state', 2, 2000, 3000, 250], ['POST /crm/…', 1, 1500, 1500, 0]]);
  assert.equal(list[0].maxAt, new Date(T - 5 * MIN).toISOString());
  // Записано в базу — новые досчитываются
  m.noteSlow('GET', '/api/staff/game/state', 5000, 0, T + MIN);
  list = m.slowRequests(T + MIN);
  assert.deepEqual([list[0].n, list[0].avgMs, list[0].maxMs, list[0].maxAt], [3, 3000, 5000, new Date(T + MIN).toISOString()]);
});
