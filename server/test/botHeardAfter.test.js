// «Как вы о нас узнали?» — последним вопросом, когда заявка уже ушла (решение владельца 18.12), и
// «аренда ещё актуальна?» после показа вариантов и в Telegram — только в чат клиента, который писал сам
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
// Telegram-заглушка: что ушло клиенту напоминанием
const tgSent = [];
const tgServer = http.createServer((req, res) => {
  const parts = [];
  req.on('data', (ch) => parts.push(ch));
  req.on('end', () => {
    const body = JSON.parse(Buffer.concat(parts).toString() || '{}');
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
const { handleClientText, handleClientChoice } = await import('../src/client.js');
const { heardKeyOfText, heardOptions, chatSourceKnown, rememberHeard } = await import('../src/marketing.js');
const { midBooking, remindersTick } = await import('../src/botReminders.js');
const chats = await import('../src/botChats.js');

/** Клиент в Telegram с ником (номер не спрашиваем) — всё, что ответил бот */
function fakeChat(id) {
  const out = [];
  const ui = {
    b: (s) => s, esc: (s) => s, restartHint: () => '',
    send: async (text) => { out.push({ text, options: [] }); },
    choices: async (text, options) => { out.push({ text, options: options.map((o) => o.id) }); },
    askContact: async (text) => { out.push({ text, contact: true }); },
    ack: async () => {}, closeChoices: async () => {}
  };
  return { chat: { channel: 'telegram', key: `tg:${id}`, id, name: 'Ann', username: `ann${id}`, ui }, out, last: () => out[out.length - 1] };
}

async function sendRequest(c) {
  db.setChatLanguage(c.chat.key, 'ru');
  await handleClientChoice(c.chat, 'type', 'scooter');
  await handleClientText(c.chat, '5.03 - 12.03');
  await handleClientText(c.chat, 'заберу в офисе около 11');
  assert.equal(db.getSession(c.chat.key).step, 'confirm', 'до заявки «откуда узнали» не спрашиваем');
  assert.ok(!c.out.some((x) => /узнали/.test(x.text)), 'посреди оформления вопроса нет');
  await handleClientChoice(c.chat, 'confirm', 'yes');
}

const requestOf = (chatId) => db.raw.prepare('SELECT * FROM requests WHERE client_chat_id = ? ORDER BY id DESC').get(String(chatId));

test('заявка ушла — последним вопросом «откуда узнали», без «Назад»', async () => {
  const c = fakeChat(7101);
  await sendRequest(c);
  assert.ok(requestOf(7101), 'заявка есть');
  const s = db.getSession(c.chat.key);
  assert.equal(s.step, 'heardAfter');
  assert.equal(s.afterRequest, requestOf(7101).id);
  assert.match(c.last().text, /последний вопрос: откуда вы о нас узнали/);
  assert.ok(c.last().options.includes('heard:friends'));
  assert.ok(!c.last().options.some((o) => o.startsWith('back:')), 'заявка ушла — назад некуда');
});

test('ответ кнопкой — в заявку, «Спасибо», больше не спрашиваем', async () => {
  const c = fakeChat(7102);
  await sendRequest(c);
  await handleClientChoice(c.chat, 'heard', 'friends');
  const r = requestOf(7102);
  assert.equal(r.heard_from, 'друзья, знакомые');
  assert.equal(db.getSession(c.chat.key), null, 'вопрос закрыт');
  assert.match(c.last().text, /Спасибо/);
  assert.ok(chatSourceKnown(c.chat.key));
  // Старая кнопка из того же меню — просто «Спасибо», нового разговора нет
  await handleClientChoice(c.chat, 'heard', 'repeat');
  assert.match(c.last().text, /Спасибо/);
  assert.equal(db.getSession(c.chat.key), null);
  assert.equal(requestOf(7102).heard_from, 'друзья, знакомые', 'ответ не перезаписан');
});

test('ответ словами — в заявку', async () => {
  const c = fakeChat(7103);
  await sendRequest(c);
  await handleClientText(c.chat, 'друзья посоветовали');
  assert.equal(requestOf(7103).heard_from, 'друзья, знакомые');
  assert.match(c.last().text, /Спасибо/);
  assert.equal(db.getSession(c.chat.key), null);
});

test('вместо ответа — вопрос: в заявку ничего, вопрос снят, сообщение разбираем как обычно', async () => {
  const c = fakeChat(7104);
  await sendRequest(c);
  await handleClientText(c.chat, 'когда ответит менеджер?');
  const r = requestOf(7104);
  assert.equal(r.heard_from, null);
  assert.equal(r.source_ref, null);
  assert.notEqual(db.getSession(c.chat.key)?.step, 'heardAfter');
  assert.ok(!/Спасибо! 🙏/.test(c.last().text));
});

test('«Другое» — просим словами, «Назад» возвращает к тому же вопросу, ответ — в заявку', async () => {
  const c = fakeChat(7105);
  await sendRequest(c);
  await handleClientChoice(c.chat, 'heard', 'other');
  assert.equal(db.getSession(c.chat.key).step, 'heard_other');
  await handleClientChoice(c.chat, 'back', '1');
  assert.equal(db.getSession(c.chat.key).step, 'heardAfter', 'назад — к вопросу после заявки, не в оформление');
  assert.match(c.last().text, /последний вопрос/);
  await handleClientChoice(c.chat, 'heard', 'other');
  await handleClientText(c.chat, 'увидел вывеску у дороги');
  assert.equal(requestOf(7105).heard_from, 'другое: увидел вывеску у дороги');
  assert.match(c.last().text, /Спасибо/);
});

test('источник уже известен (ответ раньше или ссылка) — после заявки не спрашиваем', async () => {
  const c = fakeChat(7106);
  rememberHeard(c.chat.key, { code: null, text: 'сайт' });
  await sendRequest(c);
  assert.ok(requestOf(7106));
  assert.ok(!c.out.some((x) => /узнали/.test(x.text)));
  assert.notEqual(db.getSession(c.chat.key)?.step, 'heardAfter');
});

test('ответ словами: ключ варианта по словам клиента', () => {
  assert.equal(heardKeyOfText('друзья посоветовали'), 'friends');
  assert.equal(heardKeyOfText('Google maps'), 'maps');
  assert.equal(heardKeyOfText('нашёл на сайте'), 'site');
  assert.equal(heardKeyOfText('в отеле дали визитку'), 'agent');
  assert.equal(heardKeyOfText('уже брал у вас раньше'), 'repeat');
  assert.equal(heardKeyOfText('a friend told me'), 'friends');
  // Соцсеть из списка источников — её вариант; нет в списке — «другое» (текст клиента сохранится)
  const social = (name) => heardOptions().find((o) => o.label === name)?.key || 'other';
  assert.equal(heardKeyOfText('из инстаграма'), social('Instagram'));
  assert.equal(heardKeyOfText('на ютубе'), social('YouTube'));
  // Не ответ — разбираем как обычное сообщение
  assert.equal(heardKeyOfText('когда привезут?'), null);
  assert.equal(heardKeyOfText('спасибо'), null);
  assert.equal(heardKeyOfText(''), null);
  assert.equal(heardKeyOfText('я '.repeat(50)), null);
});

test('напоминание: посреди оформления и после показа вариантов — да, без показа — нет', () => {
  assert.equal(midBooking(null), false);
  assert.equal(midBooking({ step: 'dates' }), true);
  assert.equal(midBooking({ step: 'confirm' }), true);
  assert.equal(midBooking({ step: 'ai' }), false, 'просто разговор');
  assert.equal(midBooking({ step: 'ai', lastShown: [3, 5] }), true, 'показали варианты с ценами');
  assert.equal(midBooking({ step: 'ai', vehicleType: 'car' }), true);
  assert.equal(midBooking({ step: 'heardAfter', afterRequest: 1 }), false, 'заявка уже ушла');
});

test('«Аренда ещё актуальна?» в Telegram: одно, только кто писал сам, не при открытой заявке', async () => {
  db.setSetting('bots.reminders', JSON.stringify({ nudge: true }));
  const now = Date.now();
  const old = new Date(now - 4 * 3600000).toISOString();
  const setTimes = db.raw.prepare('UPDATE bot_chats SET last_at = ?, last_client_at = ? WHERE chat_key = ?');
  const talk = (id, session) => {
    const key = `tg:${id}`;
    chats.logClientIn({ channel: 'telegram', key, address: String(id), name: 'Ann', text: 'сколько стоит скутер?' });
    chats.logOut({ key, text: 'Вот варианты: …', who: 'bot' });
    setTimes.run(old, old, key);
    db.saveSession(key, session);
  };
  talk(7201, { step: 'ai', lastShown: [1, 2] }); // показали варианты и пропал — напоминаем
  talk(7202, { step: 'ai' }); // просто разговор — нет
  talk(7203, { step: 'model', vehicleType: 'scooter' }); // посреди оформления, но заявка уже открыта — нет
  db.raw.prepare(`INSERT INTO requests (created_at, channel, client_chat_id, client_name, vehicle_type, status)
    VALUES (?, 'telegram', '7203', 'Ann', 'scooter', 'new')`).run(old);
  // Бот писал, а клиент — ни разу: нет
  chats.logOut({ address: '7204', channel: 'telegram', text: 'Привет', who: 'bot' });
  db.raw.prepare('UPDATE bot_chats SET last_at = ? WHERE chat_key = ?').run(old, 'tg:7204');
  db.saveSession('tg:7204', { step: 'dates' });

  tgSent.length = 0;
  const n = await remindersTick(now, { force: true });
  assert.equal(n, 1);
  const to = tgSent.filter((m) => m.method === 'sendMessage').map((m) => String(m.chat_id));
  assert.deepEqual(to, ['7201']);
  assert.equal(await remindersTick(now, { force: true }), 0, 'второй раз то же напоминание не уходит');
  const logged = db.raw.prepare("SELECT text FROM bot_messages WHERE chat_key = 'tg:7201' AND who = 'bot' ORDER BY id DESC").get();
  assert.equal(logged.text, tgSent.find((m) => m.method === 'sendMessage').text, 'напоминание — в журнале переписки');
  tgServer.close();
});
