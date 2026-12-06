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
