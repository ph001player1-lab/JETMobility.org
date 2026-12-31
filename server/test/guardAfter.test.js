// 🛡 После остановки клиент без ответа не остаётся (решение владельца 31.12): остановка проверяется прямо перед
// отправкой, «Пропустить» — бот сам отвечает на пропущенное одним сообщением, решения нет 15 минут — вопрос у менеджера
// и на табло. Разговоры целиком: Telegram и WhatsApp, с заглушками Claude, Telegram и WhatsApp-бота. Данные выдуманы.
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
      let body = {};
      try { body = JSON.parse(Buffer.concat(parts).toString() || '{}'); } catch { /* фото — не JSON */ }
      const out = await reply(body, req);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
};

const asked = [];
let script = [];
const BLANK = { language: 'en', intent: 'answer', reply: '', outro: '', vehicleType: '', dateFrom: '', dateTo: '', wishes: '', options: [], model: '', heard: '', heardText: '',
  handover: '', handoverTime: '', handoverClient: '', managerNote: '', handoffReason: '', unknownQuestion: '', suspicion: '' };
process.env.ANTHROPIC_BASE_URL = await serve((body) => {
  asked.push(body.messages?.[0]?.content?.map((c) => c.text || '').join('\n') || '');
  return { id: 'msg_test', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn',
    content: [{ type: 'text', text: JSON.stringify({ ...BLANK, ...(script.shift() || { reply: 'The year is 2023, the deposit is 15,000 baht.' }) }) }], usage: { input_tokens: 10, output_tokens: 5 } };
});
const tgSent = [];
process.env.TELEGRAM_BOT_TOKEN = '1:test';
process.env.TELEGRAM_API_BASE = await serve((body, req) => {
  const method = req.url.split('/').pop();
  if (/^send/.test(method)) { tgSent.push({ method, ...body }); }
  if (method === 'getChat') return { ok: true, result: { id: Number(body.chat_id), first_name: 'Test', username: `nick_${body.chat_id}` } };
  return { ok: true, result: { message_id: 1000 + tgSent.length } };
});
const WORK = '111@g.us';
const waSent = [];
process.env.INTERNAL_SECRET = 'test';
process.env.WABOT_URL = await serve((body, req) => {
  if (req.url === '/status') return { status: 'connected', groupId: WORK, groupSubject: 'Test requests', me: { id: '66000000000' }, members: [] };
  if (/^\/send/.test(req.url)) waSent.push(body);
  return { ok: true, id: `m${waSent.length}` };
});

await import('../src/staffPortal.js');
process.env.ANTHROPIC_API_KEY = 'key-test';
const db = await import('../src/db.js');
const chats = await import('../src/botChats.js');
const guard = await import('../src/botGuard.js');
const { guardScan, ASK_AFTER_MS } = await import('../src/guardAfter.js');
const { botsGuardDecide } = await import('../src/botsPortal.js');
const { _burstTiming } = await import('../src/burst.js');
const { inChatOrder } = await import('../src/chatQueue.js');
const tg = await import('../src/channels/telegram.js');
const wabot = await import('../src/wabot.js');
const { clientsWaiting } = await import('../src/leadRoute.js');
const { boardNow } = await import('../src/monitor.js');
const { journalEvents } = await import('../src/teamJournal.js');
_burstTiming(5, 20);
guard._test.onAlert(() => {});
db.setSetting('wabot_settings', JSON.stringify({ mode: 'on' }));

const BOSS = { email: 'boss820@test.dev', name: 'Test Boss', role: 'admin' };
const MIN = 60000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, what) => { for (let i = 0; i < 300; i += 1) { const v = fn(); if (v) return v; await sleep(10); } throw new Error(`не дождались: ${what}`); };
const quiet = async () => { let n = -1; const all = () => tgSent.length + waSent.length + asked.length; for (let i = 0; i < 40 && n !== all(); i += 1) { n = all(); await sleep(40); } };

const call = async (fn, body, path = '/', method = 'POST') => {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method, headers: { 'content-type': 'application/json' } });
  let out = '';
  const res = { headersSent: false, setHeader() {}, writeHead() { return res; }, end(x) { out = String(x || ''); } };
  await fn(req, res, new URL(`http://x${path}`));
  return out ? JSON.parse(out) : null;
};
const decide = (key, action = 'release') => call((req, res) => botsGuardDecide(BOSS, req, res), { key, action });

let n = 82000;
let msg = 1;
/** Клиент в одном из двух каналов: say — написал; got — что ему ушло от бота */
function client(channel) {
  const id = String(n += 1);
  if (channel === 'telegram') {
    const key = `tg:${id}`;
    db.setChatLanguage(key, 'en');
    return {
      id, key, channel,
      say: async (text) => { await inChatOrder(key, () => tg.handleTelegramPrivateMessage({ message_id: msg += 1, chat: { id: Number(id), type: 'private' }, from: { id: Number(id), first_name: 'Test' }, date: Math.floor(Date.now() / 1000), text })); },
      got: () => tgSent.filter((m) => String(m.chat_id) === id).map((m) => m.text || m.caption || '')
    };
  }
  const phone = `668000${id}`;
  const key = `wa:${phone}`;
  db.setChatLanguage(key, 'en');
  const jid = `${phone}@s.whatsapp.net`;
  return {
    id, key, channel,
    say: async (text) => { await call(wabot.handleWabotInternal, { kind: 'client', id: `c${msg += 1}`, jid, phone, name: 'Test', text }, '/internal/wabot/message'); },
    got: () => waSent.filter((m) => m.to === jid || m.jid === jid).map((m) => m.text || m.caption || '')
  };
}
const requestsAll = () => db.raw.prepare('SELECT * FROM requests ORDER BY id').all();
const lastRequest = () => requestsAll().at(-1);
const notesOf = (id) => db.raw.prepare('SELECT text FROM request_notes WHERE request_id = ? ORDER BY id').all(id).map((r) => r.text);
const stop = (c, reason = 'hour', detail = '21') => guard.trip(c.key, { reason, detail }, { text: 'x' });
/** Остановленный клиент с двумя вопросами без ответа */
async function heldClient(channel, reason) {
  const c = client(channel);
  chats.logClientIn({ channel: c.channel, key: c.key, address: c.channel === 'telegram' ? c.id : `${c.key.slice(3)}@s.whatsapp.net`, name: 'Test', phone: c.channel === 'telegram' ? null : `+${c.key.slice(3)}`, text: 'What year is it?' });
  await stop(c, reason);
  await c.say('And how much is the deposit?');
  await quiet();
  return c;
}

for (const channel of ['telegram', 'whatsapp']) {
  test(`${channel}: «Пропустить» — бот одним ответом отвечает на всё, что клиент написал, пока он молчал`, async () => {
    asked.length = 0;
    script = [];
    const c = await heldClient(channel);
    assert.deepEqual(c.got(), [], 'остановлен — молчит');
    assert.equal(asked.length, 0, 'и ИИ не спрашивает');
    const r = await decide(c.key);
    assert.equal(r.after, 'bot');
    await waitFor(() => c.got().length, 'ответ после «Пропустить»');
    await quiet();
    assert.equal(c.got().length, 1, JSON.stringify(c.got()));
    assert.match(c.got()[0], /2023/);
    assert.ok(asked.some((x) => x.includes('What year is it?') && x.includes('And how much is the deposit?')), 'ИИ видит оба вопроса');
    // Второй раз нажали — второго ответа нет
    assert.equal((await decide(c.key)).after, 'none');
    await quiet();
    assert.equal(c.got().length, 1);
  });

  test(`${channel}: решения нет 15 минут — вопрос у менеджера один раз, на табло и в журнале; клиенту ни слова`, async () => {
    const c = await heldClient(channel);
    const before = requestsAll().length;
    assert.equal(await guardScan(Date.now() + ASK_AFTER_MS - MIN), 0, 'ещё ждём владельца');
    assert.equal(await guardScan(Date.now() + ASK_AFTER_MS + MIN), 1);
    const r = lastRequest();
    assert.equal(requestsAll().length, before + 1);
    assert.equal(r.kind, 'question');
    assert.match(r.comment, /What year is it\?/);
    assert.match(r.comment, /how much is the deposit/);
    if (channel === 'telegram') assert.equal(r.client_username, `nick_${c.id}`, 'менеджер видит ник');
    assert.equal(guard.guardState(c.key).state, 'held', 'бот молчит, пока владелец не решит');
    assert.ok(chats.messagesOf(c.key).some((m) => m.who === 'system' && m.text.includes(`№${r.id}`)), 'в переписке видно, куда ушёл вопрос');
    const card = (await boardNow(Date.now() + ASK_AFTER_MS + 2 * MIN)).requests.find((x) => x.code === `R-${r.id}`);
    assert.ok(card, 'карточка на табло');
    const journal = await journalEvents(Date.now() - MIN, Date.now() + 60 * MIN);
    assert.ok(journal.some((e) => e.type === 'guard_asked' && e.requestId === r.id));
    assert.equal(journal.some((e) => e.type === 'guard_decide' && e.action === 'asked'), false, 'это не решение человека');
    // Второй раз тем же вопросом не беспокоим
    assert.equal(await guardScan(Date.now() + 40 * MIN), 0);
    // Клиент пишет дальше — новый вопрос комментарием в ту же заявку
    await sleep(5);
    db.raw.prepare("UPDATE bot_guard_log SET at = ? WHERE chat_key = ? AND action = 'asked'").run(new Date().toISOString(), c.key);
    await sleep(5);
    await c.say('Is anybody here?');
    assert.equal(await guardScan(Date.now() + ASK_AFTER_MS + MIN), 1);
    assert.equal(requestsAll().length, before + 1, 'новой карточки нет');
    assert.ok(notesOf(r.id).some((t) => /Is anybody here\?/.test(t)), JSON.stringify(notesOf(r.id)));
    assert.deepEqual(c.got(), []);
  });
}

test('взлом и робота менеджеру не передаём: ждём решения владельца', async () => {
  for (const reason of ['injection', 'fishing', 'secrets', 'code', 'ai_injection', 'ai_data_fishing', 'ai_bot_like']) {
    const c = await heldClient('telegram', reason);
    assert.equal(await guardScan(Date.now() + 60 * MIN), 0, reason);
    guard.decide(c.key, 'day', BOSS);
  }
});

test('менеджер ответил сам, клиент сказал «спасибо» или разговор ведёт человек — ни вопроса, ни ответа бота', async () => {
  const c = await heldClient('telegram');
  await sleep(5);
  chats.logOut({ key: c.key, text: 'It is 2023, the deposit is 15,000.', who: 'manager', staff: { email: 'm@test', name: 'M' } });
  await sleep(5);
  await c.say('Thank yu');
  assert.equal(await guardScan(Date.now() + 60 * MIN), 0);
  assert.equal((await decide(c.key)).after, 'none');
  await quiet();
  assert.deepEqual(c.got(), []);
});

test('заявку ведёт менеджер — вопрос лично ему, новой карточки в группе нет', async () => {
  const c = client('telegram');
  await sleep(1);
  chats.logClientIn({ channel: 'telegram', key: c.key, address: c.id, name: 'Test', text: 'I want a bike' });
  const r = db.createRequest({ channel: 'telegram', clientChatId: c.id, clientName: 'Test', model: 'Honda Click', comment: '' });
  db.takeRequest(r.id, 'portal:lead820@test.dev', 'Test Lead');
  await stop(c);
  await sleep(5);
  chats.logClientIn({ channel: 'telegram', key: c.key, address: c.id, name: 'Test', text: 'When will you bring it?' });
  const before = requestsAll().length;
  const { chatLead } = await import('../src/leadRoute.js');
  assert.ok(chatLead(c.key), 'ведущий найден');
  assert.equal(await guardScan(Date.now() + ASK_AFTER_MS + MIN), 1);
  assert.equal(requestsAll().length, before);
  assert.ok(clientsWaiting().some((w) => w.chat_key === c.key), 'ждёт ответа ведущего');
  // Владелец нажал «Пропустить» позже: вопрос уже у ведущего, бот не вмешивается
  assert.equal((await decide(c.key)).after, 'manager');
  await quiet();
  assert.deepEqual(c.got(), []);
});

test('«Пропустить» через четыре часа — бот поздно не отвечает, вопрос уходит людям', async () => {
  const c = await heldClient('telegram');
  const old = (sql, ...a) => db.raw.prepare(sql).run(new Date(Date.now() - 4 * 60 * MIN).toISOString(), ...a);
  old('UPDATE bot_messages SET at = ? WHERE chat_key = ?', c.key);
  old('UPDATE bot_guard SET at = ? WHERE chat_key = ?', c.key);
  const before = requestsAll().length;
  assert.equal((await decide(c.key)).after, 'manager');
  await quiet();
  assert.deepEqual(c.got(), []);
  assert.equal(requestsAll().length, before + 1);
  assert.match(lastRequest().comment, /how much is the deposit/);
});

test('охранник остановил бота, когда ответ уже готов, — клиенту ничего не уходит', async () => {
  // Прежний код проверял остановку только сразу после ответа ИИ (31.12 бот ответил через 2,5 секунды после остановки).
  // Здесь она приходит позже: когда бот уже записал ход разговора и сейчас отправит ответ
  for (const channel of ['telegram', 'whatsapp']) {
    const c = client(channel);
    db.raw.exec(`CREATE TEMP TRIGGER stop_${channel} AFTER INSERT ON sessions WHEN NEW.chat_id = '${c.key}' BEGIN
      INSERT OR IGNORE INTO bot_guard (chat_key, state, reason, detail, sample, at) VALUES ('${c.key}', 'held', 'hour', '21', '', '2026-12-31T08:52:15.447Z'); END`);
    script = [{ reply: 'It is a 2023 model.' }];
    asked.length = 0;
    await c.say('What year is it?');
    await waitFor(() => asked.length, 'ИИ спросили');
    await quiet();
    assert.equal(guard.guardState(c.key)?.state, 'held', `${channel}: остановка пришла по дороге`);
    assert.deepEqual(c.got(), [], channel);
  }
});

test('длинное сообщение: бот читает его целиком и не останавливается', async () => {
  for (const channel of ['telegram', 'whatsapp']) {
    const c = client(channel);
    script = [];
    asked.length = 0;
    const text = `Hello! ${'I have a few questions about the motorcycle before I decide. '.repeat(60)}And the last one: is there a limit of kilometres?`;
    assert.ok(text.length > 3500 && text.length < 6000);
    await c.say(text);
    await waitFor(() => c.got().length, 'ответ');
    assert.equal(guard.guardState(c.key), null, 'не остановлен');
    assert.ok(asked.some((x) => x.includes('is there a limit of kilometres?')), `${channel}: ИИ видит конец сообщения`);
    assert.ok(db.raw.prepare("SELECT text FROM bot_messages WHERE chat_key = ? AND who = 'client'").get(c.key).text.endsWith('kilometres?'), 'и в переписке оно целиком');
  }
});

test('таблицы инвесторов обновляются сразу после разовых правок, а не по запасному таймеру', async (t) => {
  const { _oneOffFixes, startOneOffFixes } = await import('../src/oneOffFixes.js');
  const list = _oneOffFixes.splice(0);
  const order = [];
  _oneOffFixes.push(async () => { await Promise.resolve(); order.push('правка'); }, async () => { throw new Error('test'); });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    startOneOffFixes(() => order.push('таблицы'));
    assert.deepEqual(order, []);
    t.mock.timers.tick(90 * 1000);
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
    assert.deepEqual(order, ['правка', 'таблицы'], 'после всех правок, даже если одна не прошла');
  } finally {
    t.mock.timers.reset();
    _oneOffFixes.splice(0, _oneOffFixes.length, ...list);
  }
});
