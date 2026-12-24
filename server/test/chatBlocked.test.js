// Клиент заблокировал бота в Telegram (решение владельца 24.12): бот больше не пытается ему писать, пока клиент
// не вернётся; сотрудник видит отметку, а при ручной отправке — понятную причину. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
const tgSent = [];
let refuse = null;
const tgServer = http.createServer((req, res) => {
  const parts = [];
  req.on('data', (ch) => parts.push(ch));
  req.on('end', () => {
    tgSent.push({ method: req.url.split('/').pop(), ...JSON.parse(Buffer.concat(parts).toString() || '{}') });
    res.writeHead(refuse ? refuse.error_code : 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(refuse ? { ok: false, ...refuse } : { ok: true, result: { message_id: tgSent.length } }));
  });
});
await new Promise((r) => tgServer.listen(0, '127.0.0.1', r));
process.env.TELEGRAM_BOT_TOKEN = '1:test';
process.env.TELEGRAM_API_BASE = `http://127.0.0.1:${tgServer.address().port}`;

await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const chats = await import('../src/botChats.js');
const fu = await import('../src/requestFollowup.js');
const snatched = await import('../src/requestSnatched.js');
const { sendMessage } = await import('../src/telegram/api.js');
const { handleUpdate } = await import('../src/telegram/handler.js');
const { bangkokDay } = await import('../src/util.js');

const HOUR = 3600e3;
const iso = (ms) => new Date(ms).toISOString();
const noon = Date.parse(`${bangkokDay(Date.now())}T14:00:00+07:00`);
const day = (n) => bangkokDay(noon + n * 24 * HOUR);
const FORBIDDEN = { error_code: 403, description: 'Forbidden: bot was blocked by the user' };
const blockedAt = (id) => chats.chatByKey(`tg:${id}`).blocked_at;
const quiet = (id) => db.raw.prepare('UPDATE bot_chats SET last_at = ?, last_client_at = ? WHERE chat_key = ?').run(iso(noon - 25 * HOUR), iso(noon - 25 * HOUR), `tg:${id}`);

function quietRequest(id) {
  chats.logClientIn({ channel: 'telegram', key: `tg:${id}`, address: String(id), name: 'Test Ann', text: 'хочу MG3' });
  quiet(id);
  const r = db.createRequest({ channel: 'telegram', clientChatId: id, clientName: 'Test Ann', vehicleType: 'car', model: 'MG3 (2023)', dateFrom: day(3), dateTo: day(30), lang: 'ru' });
  db.raw.prepare('UPDATE requests SET created_at = ? WHERE id = ?').run(iso(noon - 25 * HOUR), r.id);
  return db.getRequest(r.id);
}
const member = (id, from, to) => handleUpdate({ my_chat_member: { chat: { id, type: 'private' }, from: { id }, old_chat_member: { status: from }, new_chat_member: { status: to } } });

test('отказ «заблокировал бота» — одна попытка, дальше бот не пишет; клиент вернулся — снова можно', async () => {
  const r = quietRequest(9501);
  assert.equal(snatched.botWillOffer(r), true);
  refuse = FORBIDDEN;
  assert.equal((await fu.followupTick(noon, { force: true })).asked, 0);
  assert.equal(tgSent.length, 1);
  assert.ok(blockedAt(9501), 'отметка в переписке');
  assert.equal(chats.chatView(chats.chatByKey('tg:9501')).quiet.why, 'blocked', 'сотрудник её видит');
  for (let i = 1; i <= 3; i += 1) await fu.followupTick(noon + i * 600000, { force: true });
  assert.equal(tgSent.length, 1, 'повторных попыток нет');
  assert.equal(snatched.botWillOffer(r), false);
  assert.equal(db.getRequest(r.id).archived_at, null, 'заявку сами не закрываем');

  refuse = null;
  chats.logClientIn({ channel: 'telegram', key: 'tg:9501', address: '9501', name: 'Test Ann', text: 'я тут' });
  assert.equal(blockedAt(9501), null, 'написал сам — отметка снята');
  quiet(9501);
  assert.equal((await fu.followupTick(noon, { force: true })).asked, 1);
});

test('событие Telegram: заблокировал — отметка сразу, без попытки; включил бота — снята', async () => {
  quietRequest(9502);
  tgSent.length = 0;
  await member(9502, 'member', 'kicked');
  assert.ok(blockedAt(9502));
  await fu.followupTick(noon, { force: true });
  assert.ok(!tgSent.some((m) => String(m.chat_id) === '9502'), 'ни одной попытки');
  await member(9502, 'kicked', 'member');
  assert.equal(blockedAt(9502), null);
});

test('другие отказы Telegram отметку не ставят; сообщение дошло — отметка снимается', async () => {
  chats.logClientIn({ channel: 'telegram', key: 'tg:9503', address: '9503', name: 'Test', text: 'hi' });
  for (const no of [{ error_code: 400, description: 'Bad Request: chat not found' }, { error_code: 401, description: 'Unauthorized' }]) {
    refuse = no;
    await assert.rejects(sendMessage(9503, 'x'), (err) => err.blocked === false);
    assert.equal(blockedAt(9503), null, no.description);
  }
  refuse = FORBIDDEN;
  await assert.rejects(sendMessage(9503, 'x'), (err) => err.blocked === true);
  assert.ok(blockedAt(9503));
  refuse = null;
  await sendMessage(9503, 'x');
  assert.equal(blockedAt(9503), null);
  tgServer.close();
  tgServer.closeAllConnections?.();
});
