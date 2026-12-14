// Сообщения клиента взятой заявки — ведущему лично, не группе; страховка «30 минут рабочего времени без ответа»
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();
// Telegram API — заглушка: запоминаем, кому и что бот написал
const sent = [];
const stub = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const data = body ? JSON.parse(body) : {};
    sent.push({ method: req.url.split('/').pop(), ...data });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, result: { message_id: sent.length } }));
  });
});
await new Promise((ok) => stub.listen(0, '127.0.0.1', ok));
process.env.TELEGRAM_BOT_TOKEN = 'test-token';
process.env.TELEGRAM_API_BASE = `http://127.0.0.1:${stub.address().port}`;
process.env.TELEGRAM_STAFF_CHAT_ID = '-1001';
after(() => stub.close());

// Как в портале: модули с взаимными ссылками грузим в том же порядке, что и сервер
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const lead = await import('../src/leadRoute.js');
const push = await import('../src/push.js');
const { logClientIn, logOut, holdChat, markNoReply } = await import('../src/botChats.js');
const { questionToOpen } = await import('../src/requestMerge.js');
const { publishRequest } = await import('../src/staff.js');
// Тексты для менеджеров здесь проверяем по-русски (по умолчанию — английский, см. requestsLang.test.js)
(await import('../src/groupTexts.js')).useRequestsLang(() => 'ru');

// Сотрудник с Telegram в «Доступах»
db.raw.prepare(`INSERT INTO access_staff (name, email, telegram_id, whatsapp, role_id, active, created_at, updated_at)
  VALUES ('Lena', 'lena@test', '777', NULL, 'manager', 1, '2026-01-01', '2026-01-01')`).run();
const lena = { email: 'lena@test', name: 'Lena', role: 'manager' };

// Рабочее время по Бангкоку (UTC+7): 10:00–19:00
const at = (day, hhmm) => Date.parse(`${day}T${hhmm}:00+07:00`);
const groupLines = () => sent.filter((m) => m.method === 'sendMessage' && String(m.chat_id) === '-1001').map((m) => m.text);
const dms = () => sent.filter((m) => m.method === 'sendMessage' && String(m.chat_id) === '777');

test('никто не ведёт — сообщение не «лично»: chatLead пустой, группа получает как раньше', () => {
  const key = 'wa:66811110001';
  logClientIn({ channel: 'whatsapp', key, address: '66811110001@s.whatsapp.net', name: 'Tom', phone: '+66811110001', text: 'hi' });
  db.createRequest({ channel: 'whatsapp', clientChatId: '66811110001@s.whatsapp.net', clientName: 'Tom', clientPhone: '+66811110001', vehicleType: 'motorcycle', model: 'Test Bike' });
  assert.equal(lead.chatLead(key), null);
  assert.equal(lead.clientWaits(key, { text: 'where is my bike?' }), false, 'заявку не взяли — в группу');
});

test('взятая заявка: ведущему лично в Telegram (с ссылкой на переписку), «спасибо» не шлём', async () => {
  const key = 'wa:66811110002';
  const addr = '66811110002@s.whatsapp.net';
  logClientIn({ channel: 'whatsapp', key, address: addr, name: 'Anna', phone: '+66811110002', text: 'first' });
  await lead.leadScan();   // курсор — на текущем сообщении
  const r = db.createRequest({ channel: 'whatsapp', clientChatId: addr, clientName: 'Anna', clientPhone: '+66811110002', vehicleType: 'motorcycle', model: 'Test Bike' });
  db.takeRequest(r.id, 'portal:lena@test', 'Lena');
  const l = lead.chatLead(key);
  assert.equal(l.email, 'lena@test');
  assert.equal(l.telegramId, '777');
  assert.equal(l.requestId, r.id);

  const before = dms().length;
  logClientIn({ channel: 'whatsapp', key, address: addr, name: 'Anna', text: 'Can I get it at 9?' });
  logClientIn({ channel: 'whatsapp', key, address: addr, name: 'Anna', text: '', media: 'photo' });
  logClientIn({ channel: 'whatsapp', key, address: addr, name: 'Anna', text: 'Спасибо' });
  await lead.leadScan();
  const mine = dms().slice(before);
  assert.equal(mine.length, 1, 'одно сообщение на клиента за обход');
  assert.match(mine[0].text, new RegExp(`#${r.id}`));
  assert.match(mine[0].text, /Can I get it at 9\?/);
  assert.match(mine[0].text, /📷/);
  assert.doesNotMatch(mine[0].text, /Спасибо/);
  assert.match(mine[0].text, /open=chat%3Awa%3A66811110002/);
});

test('страховка: 30 минут рабочего времени без ответа — одна строка в группу; ночью время не идёт', async () => {
  const key = 'wa:66811110003';
  const addr = '66811110003@s.whatsapp.net';
  logClientIn({ channel: 'whatsapp', key, address: addr, name: 'Mark', phone: '+66811110003', text: 'hello' });
  const r = db.createRequest({ channel: 'whatsapp', clientChatId: addr, clientName: 'Mark', clientPhone: '+66811110003', vehicleType: 'car', model: 'Test Car' });
  await publishRequest(r);   // карточка заявки в группе — строка страховки уходит ответом на неё
  db.takeRequest(r.id, 'portal:lena@test', 'Lena');

  // Клиент написал в 18:50 — до 19:00 прошло 10 рабочих минут, ночь не считается
  const since = new Date(at('2026-12-10', '18:50')).toISOString();
  lead.markWaiting(key, r.id, since);
  assert.equal(lead.markWaiting(key, r.id, new Date(at('2026-12-10', '18:55')).toISOString()), undefined);
  assert.equal(db.raw.prepare('SELECT since FROM lead_waits WHERE chat_key = ?').get(key).since, since, 'уже ждёт — время не сдвигаем');

  const n0 = groupLines().length;
  await lead.leadScan(at('2026-12-11', '08:00'));
  assert.equal(groupLines().length, n0, 'ночь — рано');
  await lead.leadScan(at('2026-12-11', '10:15'));
  assert.equal(groupLines().length, n0, '25 рабочих минут — рано');
  await lead.leadScan(at('2026-12-11', '10:21'));
  const lines = groupLines().slice(n0).filter((l) => /ждёт ответа/.test(l));
  assert.equal(lines.length, 1);
  assert.match(lines[0], new RegExp(`Клиент #${r.id} Mark ждёт ответа 31 мин \\(ведёт Lena\\)`));
  const n1 = groupLines().length;
  await lead.leadScan(at('2026-12-11', '12:00'));
  assert.equal(groupLines().length, n1, 'повторно не пишем');

  // 🔔 ведущей: клиент ждёт её ответа
  assert.ok(lead.waitingFor('lena@test', at('2026-12-11', '12:00')).some((w) => w.chat_key === key));
  assert.ok(push.attentionFor(lena, at('2026-12-11', '12:00')).replies.some((x) => x.key === key));

  // Ответила в переписке — ожидание снято (время ответа — после сообщения клиента)
  logOut({ key, text: 'Yes, 9 is fine', who: 'manager', staff: lena });
  db.raw.prepare("UPDATE bot_messages SET at = ? WHERE chat_key = ? AND who = 'manager'").run(new Date(at('2026-12-11', '11:59')).toISOString(), key);
  await lead.leadScan(at('2026-12-11', '12:01'));
  assert.equal(db.raw.prepare('SELECT 1 FROM lead_waits WHERE chat_key = ?').get(key), undefined);
});

test('«Ответ не нужен» снимает ожидание; разговор в портале держит другой — ведёт он', async () => {
  const key = 'wa:66811110004';
  const addr = '66811110004@s.whatsapp.net';
  logClientIn({ channel: 'whatsapp', key, address: addr, name: 'Olga', phone: '+66811110004', text: 'hi' });
  const r = db.createRequest({ channel: 'whatsapp', clientChatId: addr, clientName: 'Olga', clientPhone: '+66811110004', vehicleType: 'car', model: 'Test Car' });
  db.takeRequest(r.id, 'portal:lena@test', 'Lena');
  assert.equal(lead.clientWaits(key, { text: 'is it free tomorrow?' }), true);
  assert.ok(lead.waitingFor('lena@test').some((w) => w.chat_key === key));
  // Бот уже ответил клиенту («передал менеджеру») — «Ответ не нужен» в 🔔 всё равно снимает ожидание
  logOut({ key, text: 'Передал менеджеру ✅', who: 'bot' });
  assert.equal(markNoReply(key, lena), false);
  assert.equal(lead.dropWaiting(key), true);
  assert.ok(!lead.waitingFor('lena@test').some((w) => w.chat_key === key), '«Ответ не нужен»');
  // Клиент без бота написал и «Ответ не нужен» (no_reply_at) — тоже снято
  lead.clientWaits(key, { text: 'and a helmet?' });
  logClientIn({ channel: 'whatsapp', key, address: addr, name: 'Olga', text: 'and a helmet?' });
  assert.equal(markNoReply(key, lena), true);
  assert.ok(!lead.waitingFor('lena@test').some((w) => w.chat_key === key), 'no_reply_at');

  holdChat(key, { email: 'boss@test', name: 'Boss' });
  assert.equal(lead.chatLead(key).email, 'boss@test', 'держит разговор — ведёт он');
});

test('вопрос «позовите менеджера» по взятой заявке — в заявку и ведущему, не в группу', async () => {
  const addr = '66811110005@s.whatsapp.net';
  logClientIn({ channel: 'whatsapp', key: 'wa:66811110005', address: addr, name: 'Ivan', phone: '+66811110005', text: 'hi' });
  const r = db.createRequest({ channel: 'whatsapp', clientChatId: addr, clientName: 'Ivan', clientPhone: '+66811110005', vehicleType: 'car', model: 'Test Car' });
  db.takeRequest(r.id, 'portal:lena@test', 'Lena');
  const n0 = groupLines().length;
  const open = await questionToOpen({ channel: 'whatsapp', chatId: addr, phone: '+66811110005' }, 'wants to extend for 2 days');
  assert.equal(open?.id, r.id);
  assert.equal(groupLines().length, n0, 'группа молчит');
  assert.ok(db.raw.prepare('SELECT 1 FROM lead_waits WHERE chat_key = ?').get('wa:66811110005'), 'клиент ждёт ответа');
});

test('старая взятая заявка не ведёт диалог вечно: новая невзятая, «Отказ» или 30 дней — снова в группу', () => {
  const key = 'wa:66811110009';
  const addr = '66811110009@s.whatsapp.net';
  logClientIn({ channel: 'whatsapp', key, address: addr, name: 'Max', phone: '+66811110009', text: 'hi' });
  const old = db.createRequest({ channel: 'whatsapp', clientChatId: addr, clientName: 'Max', clientPhone: '+66811110009', vehicleType: 'motorcycle', model: 'Test Bike' });
  db.takeRequest(old.id, 'portal:lena@test', 'Lena');
  assert.equal(lead.chatLead(key)?.requestId, old.id, 'взятая — ведёт');
  // Взяли 40 дней назад, даты аренды прошли — уже не ведёт
  db.raw.prepare('UPDATE requests SET taken_at = ?, date_to = ? WHERE id = ?').run(new Date(Date.now() - 40 * 86400000).toISOString(), '2020-01-10', old.id);
  assert.equal(lead.chatLead(key), null, 'старая — в группу');
  // Аренда ещё идёт — ведёт, хоть и взята давно
  db.raw.prepare('UPDATE requests SET date_to = ? WHERE id = ?').run('2099-01-10', old.id);
  assert.equal(lead.chatLead(key)?.requestId, old.id);
  // «Отказ» — не ведёт
  db.raw.prepare("INSERT INTO request_stages (request_id, stage, stage_at) VALUES (?, 'lost', ?)").run(old.id, new Date().toISOString());
  assert.equal(lead.chatLead(key), null, 'отказ — в группу');
  db.raw.prepare('DELETE FROM request_stages WHERE request_id = ?').run(old.id);
  // Новая заявка клиента, которую ещё никто не взял — её сообщения видит группа
  db.createRequest({ channel: 'whatsapp', clientChatId: addr, clientName: 'Max', clientPhone: '+66811110009', vehicleType: 'car', model: 'Test Car' });
  assert.equal(lead.chatLead(key), null, 'новая невзятая — в группу');
});

test('страховка: менеджер ответил, клиент сразу написал снова — ожидание начинается заново, а не теряется', () => {
  const key = 'wa:66811110010';
  const addr = '66811110010@s.whatsapp.net';
  logClientIn({ channel: 'whatsapp', key, address: addr, name: 'Ivy', phone: '+66811110010', text: 'hi' });
  const r = db.createRequest({ channel: 'whatsapp', clientChatId: addr, clientName: 'Ivy', clientPhone: '+66811110010', vehicleType: 'motorcycle', model: 'Test Bike' });
  db.takeRequest(r.id, 'portal:lena@test', 'Lena');
  const t0 = new Date(Date.now() - 60000).toISOString();
  lead.markWaiting(key, r.id, t0);
  // Ещё ждёт — второе сообщение время не сдвигает
  lead.markWaiting(key, r.id, new Date(Date.now() - 30000).toISOString());
  const wait = () => db.raw.prepare('SELECT since FROM lead_waits WHERE chat_key = ?').get(key)?.since;
  assert.equal(wait(), t0);
  // Менеджер ответил, клиент тут же написал снова — новое ожидание с нового сообщения
  logOut({ key, text: 'Yes, 9 am', who: 'manager', staff: lena });
  const t2 = new Date(Date.now() + 1000).toISOString();
  lead.markWaiting(key, r.id, t2);
  assert.equal(wait(), t2);
});

test('новая невзятая заявка: вопрос клиента — в заявку, не в группу; через 30 рабочих минут — одна строка, ночью — нет', async () => {
  const key = 'wa:66811110020';
  const addr = '66811110020@s.whatsapp.net';
  logClientIn({ channel: 'whatsapp', key, address: addr, name: 'Nina', phone: '+66811110020', text: 'hi' });
  const r = db.createRequest({ channel: 'whatsapp', clientChatId: addr, clientName: 'Nina', clientPhone: '+66811110020', vehicleType: 'motorcycle', model: 'Test ADV' });
  // Заявка пришла в 18:50 (вечер), первое сообщение — до неё
  db.raw.prepare('UPDATE requests SET created_at = ? WHERE id = ?').run(new Date(at('2026-12-12', '18:50')).toISOString(), r.id);
  db.raw.prepare('UPDATE bot_messages SET at = ? WHERE chat_key = ?').run(new Date(at('2026-12-12', '18:45')).toISOString(), key);
  await publishRequest(db.getRequest(r.id));
  await lead.leadScan(at('2026-12-12', '18:55'));   // первый обход — запоминает, не пишет
  assert.equal(lead.untakenNew(db.getRequest(r.id)), true);

  const n0 = groupLines().length;
  const open = await questionToOpen({ channel: 'whatsapp', chatId: addr, phone: '+66811110020' }, 'is a helmet included?');
  assert.equal(open?.id, r.id);
  assert.equal(groupLines().length, n0, 'вопрос по новой заявке — группа молчит');
  assert.ok(db.raw.prepare("SELECT 1 FROM request_notes WHERE request_id = ? AND kind = 'bot'").get(r.id), 'вопрос — в заметках заявки');
  logClientIn({ channel: 'whatsapp', key, address: addr, name: 'Nina', text: 'is a helmet included?' });
  logClientIn({ channel: 'whatsapp', key, address: addr, name: 'Nina', text: 'hello?' });

  await lead.leadScan(at('2026-12-13', '08:00'));
  assert.equal(groupLines().length, n0, 'ночь: 10 рабочих минут — рано');
  await lead.leadScan(at('2026-12-13', '10:15'));
  assert.equal(groupLines().length, n0, '25 рабочих минут — рано');
  await lead.leadScan(at('2026-12-13', '10:21'));
  const mine = groupLines().slice(n0).filter((l) => l.includes(`#${r.id}`));
  assert.equal(mine.length, 1);
  assert.match(mine[0], new RegExp(`Заявку #${r.id} Nina ещё никто не взял \\(31 мин\\)`));
  assert.match(mine[0], /Клиент дописал сообщений: 2/);
  await lead.leadScan(at('2026-12-13', '12:00'));
  assert.equal(groupLines().filter((l) => l.includes(`Заявку #${r.id}`)).length, 1, 'повторно не пишем');
});
