// «Клиент ждёт ответа»: прощание до следующего раза ответа не ждёт (правило); перед строкой в группу
// через 30 минут ИИ проверяет, нужен ли ответ. Все данные выдуманные.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();

// Telegram API — заглушка: что бот написал в группу
const sent = [];
const tg = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    sent.push({ method: req.url.split('/').pop(), ...(body ? JSON.parse(body) : {}) });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, result: { message_id: sent.length } }));
  });
});
await new Promise((ok) => tg.listen(0, '127.0.0.1', ok));
process.env.TELEGRAM_BOT_TOKEN = 'test-token';
process.env.TELEGRAM_API_BASE = `http://127.0.0.1:${tg.address().port}`;
process.env.TELEGRAM_STAFF_CHAT_ID = '-1001';

// Заглушка Claude: ответ «нужен ли ответ» задаём в тесте
const claudeCalls = [];
const NOT_NEEDED = { needs_reply: false, ru: 'Клиент поблагодарил и напишет, когда определится с датами', en: 'The client thanked us and will write once the dates are set', th: 'ลูกค้าขอบคุณและจะแจ้งเมื่อได้วันที่' };
let verdict = NOT_NEEDED;
const claude = http.createServer((req, res) => {
  const parts = [];
  req.on('data', (c) => parts.push(c));
  req.on('end', () => {
    const body = JSON.parse(Buffer.concat(parts).toString() || '{}');
    claudeCalls.push(body);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      id: 'msg_test', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify(verdict) }], usage: { input_tokens: 300, output_tokens: 30 }
    }));
  });
});
await new Promise((ok) => claude.listen(0, '127.0.0.1', ok));
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${claude.address().port}`;
process.env.ANTHROPIC_API_KEY = 'key-test';
delete process.env.ANTHROPIC_API_KEY_CLIENT_BOT;
after(() => { tg.close(); claude.closeAllConnections(); claude.close(); });

await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const lead = await import('../src/leadRoute.js');
const push = await import('../src/push.js');
const { logClientIn, logOut, chatByKey, chatView } = await import('../src/botChats.js');
const { publishRequest } = await import('../src/staff.js');
const { noReplyNeeded, isThanks } = await import('../src/thanksText.js');
// Тексты для менеджеров здесь проверяем по-русски (по умолчанию — английский, см. requestsLang.test.js)
(await import('../src/groupTexts.js')).useRequestsLang(() => 'ru');

db.raw.prepare(`INSERT INTO access_staff (name, email, telegram_id, whatsapp, role_id, active, created_at, updated_at)
  VALUES ('Lena', 'lena@test', NULL, NULL, 'manager', 1, '2026-01-01', '2026-01-01')`).run();
const lena = { email: 'lena@test', name: 'Lena', role: 'manager' };
const at = (day, hhmm) => Date.parse(`${day}T${hhmm}:00+07:00`);
const waitLines = () => sent.filter((m) => m.method === 'sendMessage' && String(m.chat_id) === '-1001' && /ждёт ответа/.test(m.text));

test('прощание до следующего раза — ответ не нужен; вопрос или просьба — нужен', () => {
  for (const s of ['Хорошо. Спасибо. Как точно определимся с датами вам напишу', 'Спасибо, подумаю и напишу', 'Ок, спасибо! Как определимся — сообщу',
    'ok thanks, will let you know', 'Thank you, I will think about it', 'Thanks! Have a nice day', 'Спасибо, до свидания', 'ขอบคุณครับ เดี๋ยวแจ้งอีกทีครับ',
    'Хорошо, напишу позже 👍', 'Спасибо']) {
    assert.equal(noReplyNeeded(s), true, s);
  }
  for (const s of ['Хорошо, забронируйте, потом напишу время', 'Ок, напишу когда буду готов. А сколько стоит доставка', 'Спасибо, а можно продлить на 2 дня?',
    'ok, can you send the contract, I will confirm later', 'Напишу завтра?', 'Добрый день. Подумаю и напишу', 'Я позже напишу адрес, пришлите фото машины',
    'Как определимся с датами', 'Where is the car', '']) {
    assert.equal(noReplyNeeded(s), false, s);
  }
  assert.equal(isThanks('Спасибо, подумаю и напишу'), false, '«спасибо» отдельно — как раньше');
});

test('сообщение-прощание не зажигает «Ждут ответа» и не запускает страховку', () => {
  const key = 'wa:66822220001';
  const addr = '66822220001@s.whatsapp.net';
  logClientIn({ channel: 'whatsapp', key, address: addr, name: 'Nina', phone: '+66822220001', text: 'Is the car free on 8 January?' });
  const r = db.createRequest({ channel: 'whatsapp', clientChatId: addr, clientName: 'Nina', clientPhone: '+66822220001', vehicleType: 'car', model: 'Test Car' });
  db.takeRequest(r.id, 'portal:lena@test', 'Lena');
  logOut({ key, text: 'Yes, it is free. You pay when you get the car.', who: 'manager', staff: lena });
  logClientIn({ channel: 'whatsapp', key, address: addr, name: 'Nina', text: 'Хорошо. Спасибо. Как точно определимся с датами вам напишу' });
  assert.equal(lead.clientWaits(key, { text: 'Хорошо. Спасибо. Как точно определимся с датами вам напишу' }, r.id), true, 'ведёт Lena');
  assert.equal(db.raw.prepare('SELECT 1 FROM lead_waits WHERE chat_key = ?').get(key), undefined, 'страховка не запущена');
  assert.ok(!push.attentionFor(lena).replies.some((x) => x.key === key), '🔔 не горит');
});

async function waitingClient(key, text) {
  const phone = key.slice(3);
  const addr = `${phone}@s.whatsapp.net`;
  logClientIn({ channel: 'whatsapp', key, address: addr, name: 'Oleg', phone: `+${phone}`, text: 'Do you have a scooter for tomorrow?' });
  const r = db.createRequest({ channel: 'whatsapp', clientChatId: addr, clientName: 'Oleg', clientPhone: `+${phone}`, vehicleType: 'scooter', model: 'Test Scooter' });
  await publishRequest(r);
  db.takeRequest(r.id, 'portal:lena@test', 'Lena');
  logOut({ key, text: 'Yes, call me +66 81 234 5678 or write here', who: 'manager', staff: lena });
  db.raw.prepare("UPDATE bot_messages SET at = ? WHERE chat_key = ? AND who = 'manager'").run(new Date(at('2026-12-11', '09:50')).toISOString(), key);
  logClientIn({ channel: 'whatsapp', key, address: addr, name: 'Oleg', text });
  db.raw.prepare("UPDATE bot_messages SET at = ? WHERE chat_key = ? AND who = 'client' AND text = ?").run(new Date(at('2026-12-11', '10:00')).toISOString(), key, text);
  db.raw.prepare('UPDATE bot_chats SET last_client_at = ?, last_at = ? WHERE chat_key = ?').run(new Date(at('2026-12-11', '10:00')).toISOString(), new Date(at('2026-12-11', '10:00')).toISOString(), key);
  lead.markWaiting(key, r.id, new Date(at('2026-12-11', '10:00')).toISOString());
  return r;
}

test('30 минут без ответа: ИИ говорит «ответ не нужен» — в группу не пишем, в переписке пометка с причиной', async () => {
  const key = 'wa:66822220002';
  const r = await waitingClient(key, 'Ok I see, maybe we will come later, it depends on the weather');
  verdict = NOT_NEEDED;
  const calls0 = claudeCalls.length;
  const n0 = waitLines().length;
  await lead.leadScan(at('2026-12-11', '10:31'));
  assert.equal(claudeCalls.length, calls0 + 1, 'ИИ спросили один раз');
  const call = claudeCalls.at(-1);
  assert.deepEqual([call.model, call.output_config.effort], ['claude-sonnet-5-6', 'low'], 'короткая проверка');
  const asked = JSON.stringify(call.messages);
  assert.match(asked, /depends on the weather/);
  assert.doesNotMatch(asked, /234 5678/, 'телефон в ИИ не уходит');
  assert.equal(waitLines().length, n0, 'в группу не пишем');
  assert.equal(db.raw.prepare('SELECT 1 FROM lead_waits WHERE chat_key = ?').get(key), undefined, 'ожидание снято');
  const view = chatView(chatByKey(key));
  assert.equal(view.noReply?.ai, true);
  assert.match(view.noReply.note.ru, /определится с датами/);
  assert.match(view.noReply.note.en, /dates are set/, 'причина и на английском (и тайском) — для портала на этих языках');
  assert.ok(!push.attentionFor(lena, at('2026-12-11', '10:32')).replies.some((x) => x.key === key), '🔔 погас');
  // Расход записан на ① Консультанта
  const usage = db.raw.prepare("SELECT purpose FROM ai_usage WHERE purpose = 'reply_check'").all();
  assert.ok(usage.length >= 1, 'расход ИИ записан');
  assert.ok(r.id);
});

test('ИИ говорит «ответ нужен» — строка в группу, как раньше', async () => {
  const key = 'wa:66822220003';
  const r = await waitingClient(key, 'Ok, and the helmet is included');
  verdict = { needs_reply: true, ru: 'Клиент спрашивает про шлем', en: 'The client asks about the helmet', th: 'ลูกค้าถามเรื่องหมวกกันน็อค' };
  const n0 = waitLines().length;
  await lead.leadScan(at('2026-12-11', '10:31'));
  const lines = waitLines().slice(n0);
  assert.equal(lines.length, 1);
  assert.match(lines[0].text, new RegExp(`Клиент #${r.id} Oleg ждёт ответа 31 мин`));
  assert.equal(chatView(chatByKey(key)).noReply, null);
});

test('ИИ видит, что разговор ушёл в WhatsApp — отметка 📱 от имени ведущего, в группу не пишем', async () => {
  const { directOf } = await import('../src/requestDirect.js');
  const key = 'wa:66822220005';
  const r = await waitingClient(key, 'Could you also write to my second number please');
  verdict = { needs_reply: true, moved: 'whatsapp', ru: 'Менеджер написал клиенту в WhatsApp', en: 'The manager wrote in WhatsApp', th: 'ผู้จัดการเขียนใน WhatsApp' };
  const n0 = waitLines().length;
  await lead.leadScan(at('2026-12-11', '10:31'));
  assert.equal(waitLines().length, n0, 'в группу не пишем');
  const d = directOf(r.id);
  assert.equal(d?.channel, 'whatsapp');
  assert.equal(d.byEmail, 'lena@test', 'отметка от имени ведущего — он её и снимет');
  const note = db.raw.prepare("SELECT * FROM request_notes WHERE request_id = ? AND kind = 'direct_ai'").get(r.id);
  assert.equal(note?.text, 'whatsapp', 'в истории заявки — «отметил ИИ»');
  const view = chatView(chatByKey(key));
  assert.equal(view.noReply?.ai, true);
  assert.match(view.noReply.note.ru, /WhatsApp/);
  assert.equal(db.raw.prepare('SELECT 1 FROM lead_waits WHERE chat_key = ?').get(key), undefined, 'ожидание снято');
  // Отметка уже стоит — в следующий раз ИИ не спрашиваем вовсе
  const calls0 = claudeCalls.length;
  lead.markWaiting(key, r.id, new Date(at('2026-12-11', '11:00')).toISOString());
  await lead.leadScan(at('2026-12-11', '11:40'));
  assert.equal(claudeCalls.length, calls0);
  assert.match(JSON.stringify(claudeCalls.at(-1).system || ''), /moved/, 'в подсказке ИИ есть правило про другой мессенджер');
});

test('ИИ недоступен (нет ключа) — строка в группу, как раньше', async () => {
  delete process.env.ANTHROPIC_API_KEY;
  const key = 'wa:66822220004';
  const r = await waitingClient(key, 'Ok, we decide tonight');
  const calls0 = claudeCalls.length;
  const n0 = waitLines().length;
  await lead.leadScan(at('2026-12-11', '10:31'));
  assert.equal(claudeCalls.length, calls0, 'без ключа в Claude не ходим');
  const lines = waitLines().slice(n0);
  assert.equal(lines.length, 1);
  assert.match(lines[0].text, new RegExp(`Клиент #${r.id} Oleg ждёт ответа`));
});
