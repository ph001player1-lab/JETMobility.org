import { execFileSync } from 'node:child_process';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { Readable } from 'node:stream';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jet-bots-test-'));
process.env.DATA_DIR = dir;
process.env.STAFF_EMAILS = 'admin@example.test';
process.env.ANTHROPIC_API_KEY = 'test-fixture';
const sent = [],
  replies = [];
const fixture = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const input = JSON.parse(body || '{}');
  res.setHeader('content-type', 'application/json');
  if (req.url === '/send' || req.url === '/123/messages') {
    sent.push(input);
    res.end(JSON.stringify({ id: 'test-msg', messages: [{ id: 'test-msg' }] }));
    return;
  }
  if (req.url.includes('sendMessage')) {
    sent.push(input);
    res.end(JSON.stringify({ ok: true, result: { message_id: 42 } }));
    return;
  }
  const result = replies.shift();
  if (!result) {
    res.writeHead(400);
    res.end('{}');
    return;
  }
  res.end(
    JSON.stringify({
      id: 'stub',
      type: 'message',
      role: 'assistant',
      model: input.model,
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify(result) }],
      usage: { input_tokens: 2, output_tokens: 3 },
    }),
  );
});
await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
const base = 'http://127.0.0.1:' + fixture.address().port;
process.env.INTERNAL_SECRET = 'local-only-test';
process.env.WABOT_URL = base;
process.env.KAPSO_API_BASE = base;
process.env.KAPSO_PHONE_NUMBER_ID = '123';
process.env.ANTHROPIC_BASE_URL = base;
process.env.TELEGRAM_API_BASE = base;
process.env.TELEGRAM_BOT_TOKEN = 'fixture';
const db = await import('../src/db.js');
const { botPortal } = await import('../src/bots/portal.js');
const { incoming } = await import('../src/bots/rental.js');
const { issues, recipients } = await import('../src/bots/monitor.js');
const { receiveReport, comparison } = await import('../src/bots/finance.js');
const { clientThread, thread, event, history, getThread, saveSettings } = await import(
  '../src/bots/store.js'
);
const user = { name: 'Антон', email: 'anton@example.test', role: 'manager' },
  owner = { name: 'Owner', email: 'owner@example.test', role: 'owner' },
  viewer = { name: 'Agent', role: 'agent', email: 'agent@example.test' };
async function api(staff, route, b) {
  const req = Readable.from(b ? [Buffer.from(JSON.stringify(b))] : []);
  req.method = b ? 'POST' : 'GET';
  req.headers = { 'content-type': 'application/json' };
  let result;
  await botPortal(
    staff,
    req,
    {
      writeHead() {},
      end(s) {
        result = JSON.parse(s);
      },
    },
    new URL('/api/staff/bots/' + route, base),
  );
  return result;
}
after(async () => {
  await new Promise((resolve) => fixture.close(resolve));
  db.raw.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('takeover, signed reply, internal note, return and missed reminder', async () => {
  const r = db.createRequest({ channel: 'telegram', clientChatId: '42', clientName: 'Test' });
  const d = await api(user, 'thread?request=' + r.id);
  const act = (s, op, extra = {}) => api(s, 'act', { thread: d.thread.id, request: r.id, op, ...extra });
  await assert.rejects(api(viewer, 'thread?id=' + d.thread.id), { status: 403 });
  await act(user, 'take');
  await assert.rejects(act({ ...user, email: 'other@example.test' }, 'take'), { status: 409 });
  const chat = { id: '42', key: 'tg:42', channel: 'telegram', name: 'Test', ui: {} };
  await incoming(chat, 'When?', () => assert.fail('automatic reply after handoff'));
  await act(user, 'note', { text: 'Only for staff' });
  await act(user, 'send', { text: 'Можете приехать раньше.' });
  assert.equal(sent.at(-1).text, 'Антон, менеджер\nМожете приехать раньше.');
  assert.equal(getThread(d.thread.id).waiting_since, null);
  await act(user, 'schedule', { due: Date.now() + 3600000, text: 'Приезд', reminder: 'Ждём вас' });
  db.raw.prepare('UPDATE bot_actions SET due=0 WHERE thread=?').run(d.thread.id);
  assert.ok(issues().some((i) => i.title.includes('Приезд')));
  await act(user, 'return');
  assert.equal(
    db.raw.prepare('SELECT status FROM bot_actions WHERE thread=?').get(d.thread.id).status,
    'missed',
  );
  assert.equal(sent.length, 1);
});

test('client role proposes then creates one portal request after confirmation', async () => {
  saveSettings({ telegram: true }, owner.email);
  const outbound = [],
    chat = {
      name: 'Example',
      channel: 'telegram',
      key: 'tg:99',
      id: '99',
      ui: { esc: (s) => s, send: async (s) => outbound.push(s) },
    };
  const data = {
    kind: 'roadside',
    summary: 'Помощь, прокол колеса',
    type: '',
    from: '',
    to: '',
    phone: '12345678',
    model: '',
    language: 'ru',
  };
  replies.push(
    { ...data, intent: 'propose', reply: 'Отправить заявку?' },
    { ...data, intent: 'confirm', reply: '' },
  );
  await incoming(chat, 'Прокол колеса', () => assert.fail('unexpected legacy flow'));
  assert.equal(db.raw.prepare("SELECT count(*) n FROM requests WHERE client_chat_id='99'").get().n, 0);
  await incoming(chat, 'Да, отправьте', () => assert.fail('unexpected legacy flow'));
  const rows = db.raw.prepare("SELECT * FROM requests WHERE client_chat_id='99'").all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'roadside');
  assert.match(outbound.at(-1), /№/);
});

test('assistant ticket requires author confirmation and repeated confirmation returns same ticket', async () => {
  replies.push({ reply: 'Оформить ошибку?', kind: 'bug', draft: 'Кнопка не открывает форму.' });
  const answer = await api(user, 'helper', { text: 'Не открывается форма', tab: 'requests' });
  assert.equal(db.raw.prepare('SELECT count(*) n FROM tickets').get().n, 0);
  const body = { op: 'ticket', thread: answer.thread, event: answer.id, text: answer.draft };
  await assert.rejects(api(owner, 'act', body), { status: 403 });
  const created = await api(user, 'act', body);
  assert.deepEqual(await api(user, 'act', body), created);
  assert.equal(db.raw.prepare('SELECT tab FROM tickets WHERE id=?').get(created.ticket).tab, 'requests');
});

test('financial group isolated, edits retained, duplicates ignored, missing amounts stay unknown', () => {
  saveSettings({ financeGroup: 'finance@g.us' }, owner.email);
  const b = {
    group: 'finance@g.us',
    id: 'm1',
    op: 'add',
    text: 'Revenue 500',
    ts: '2026-01-01T12:30:00.000Z',
  };
  assert.throws(() => receiveReport({ ...b, group: 'work@g.us' }), { status: 409 });
  receiveReport(b);
  receiveReport(b);
  receiveReport({ ...b, op: 'edit', text: 'Revenue 501' });
  assert.equal(db.raw.prepare('SELECT count(*) n FROM bot_fin_sources').get().n, 2);
  assert.equal(db.raw.prepare('SELECT count(*) n FROM wa_messages').get().n, 0);
  const rows = comparison({ revenue: 501 }, { revenue: 500 }, 0);
  assert.equal(rows[0].difference, 1);
  assert.equal(rows.at(-1).difference, null);
});

test('ownership switch invalidates an in-flight AI turn', async () => {
  const t = clientThread({ channel: 'telegram', id: '100' }),
    who = {
      key: 'tg:100',
      channel: t.channel,
      id: t.address,
      ui: { esc: (s) => s, send: () => assert.fail('stale AI send') },
    };
  replies.push({
    intent: 'answer',
    reply: 'Hello',
    kind: 'question',
    type: '',
    from: '',
    to: '',
    model: '',
    phone: '',
    summary: '',
    language: 'en',
  });
  const turn = incoming(who, 'Hello', () => assert.fail('unexpected legacy response'));
  await api(user, 'act', { op: 'take', thread: t.id });
  await turn;
  assert.equal(history(t.id).filter((e) => e.author === 'ai' && e.status === 'sent').length, 0);
});

test('owner opt-out changes notifications without removing dashboard access', async () => {
  const staff = ['admin', 'owner', 'manager'].map((roleId) => ({ roleId, email: roleId + '@example.test' }));
  const issue = { late: true, owner: 'manager@example.test' };
  for (const inform of [true, false]) {
    const cfg = await api(owner, 'settings', { notifyOwner: inform });
    const targets = recipients(issue, cfg, staff);
    assert.equal(targets.has('owner@example.test'), inform);
    assert.ok(targets.has('admin@example.test') && targets.has('manager@example.test'));
    assert.equal((await api(owner, 'overview')).settings.notifyOwner, inform);
  }
  await assert.rejects(api(user, 'settings', { notifyOwner: true }), { status: 403 });
});

test('staff cannot read another employee conversation or the financial inbox', async () => {
  const t = thread('finance', 'observer', 'financial-day', 'Ledger');
  await assert.rejects(api(user, 'thread?id=' + t.id), { status: 403 });
  await assert.rejects(api(viewer, 'reconciliation'), { status: 403 });
  await assert.rejects(api(viewer, 'journal'), { status: 403 });
  const other = thread('staff', 'portal', 'another@example.test/session', 'Another');
  await assert.rejects(api(user, 'thread?id=' + other.id), { status: 403 });
});

test('accountant revision is processed independently and monthly totals use only the latest version', async () => {
  const { processNextReport, monthComparison } = await import('../src/bots/finance.js');
  const oldFetch = globalThis.fetch;
  globalThis.fetch = (url, ...args) =>
    String(url).startsWith('https://open.er-api.com')
      ? Promise.reject(new Error('offline test'))
      : oldFetch(url, ...args);
  try {
    for (const revenue of [500, 501]) {
      replies.push({
        report: true,
        day: '2026-01-01',
        uncertain: false,
        revenue,
        depositsTaken: null,
        depositsReturned: null,
        balance: null,
        profit: null,
      });
      await processNextReport();
    }
    assert.equal(db.raw.prepare("SELECT count(*) n FROM bot_fin_sources WHERE state='ready'").get().n, 2);
    const month = monthComparison('2026-01');
    assert.equal(month.days, 1);
    assert.equal(month.rows[0].reported, 501);
    assert.equal(month.rows.at(-1).reported, null);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('manager sends into the original chat on both WhatsApp transports', async () => {
  for (const id of ['66800123456', '66800123456@s.whatsapp.net']) {
    const t = clientThread({ channel: 'whatsapp', id, name: 'Test' });
    await api(user, 'act', { thread: t.id, op: 'take' });
    await api(user, 'act', { thread: t.id, op: 'send', text: 'До встречи!' });
    const delivery = sent.at(-1);
    assert.equal(delivery.to, id);
    assert.equal(
      typeof delivery.text === 'string' ? delivery.text : delivery.text.body,
      'Антон, менеджер\nДо встречи!',
    );
    assert.equal(history(t.id).at(-1).status, 'sent');
  }
});

test('short silent video is analyzed as frames and the original is linked to the confirmed ticket', async () => {
  const video = path.join(dir, 'clip.mp4');
  execFileSync('ffmpeg', [
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=blue:size=80x60:rate=5',
    '-t',
    '0.6',
    '-c:v',
    'mpeg4',
    video,
  ]);
  replies.push({ reply: 'Подготовил предложение', kind: 'idea', draft: 'Добавить кнопку в меню' });
  const result = await api(user, 'helper', {
    tab: 'fleet',
    text: 'Предложение',
    file: { mime: 'video/mp4', name: 'clip.mp4', data: fs.readFileSync(video).toString('base64') },
  });
  const ticket = await api(user, 'act', {
    op: 'ticket',
    thread: result.thread,
    event: result.id,
    text: result.draft,
  });
  assert.ok(db.raw.prepare('SELECT file FROM bot_ticket_files WHERE ticket=?').get(ticket.ticket));
});
