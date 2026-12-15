// Заявки от сотрудников и агентов: узнаём по номеру из «Доступов», по рабочей группе и по отметке в заявке.
// Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/documents.js');
const access = await import('../src/access.js');
const { saveSource } = await import('../src/marketing.js');
const sender = await import('../src/staffSender.js');

const admin = { email: 'admin@test.dev', name: 'Test Admin' };
const opts = { isAdminEmail: () => false };
const courierRole = access.saveRole({ name: 'Test courier', perms: { calendar: 'view' } }, admin.email);
const agentRole = access.saveRole({ name: 'Test outside agent', perms: { agent_mode: 'on' } }, admin.email);
const src = saveSource({ name: 'Test Beach Desk', kind: 'agent', code: 'testbeach' });
access.saveStaff({ name: 'Test Rider', email: 'rider@test.dev', roleId: courierRole.id, whatsapp: '+66 81 000 9001', telegramId: '700001' }, admin.email, opts);
access.saveStaff({ name: 'Test Agent', email: 'agent@test.dev', roleId: agentRole.id, sourceId: src, whatsapp: '66810009002' }, admin.email, opts);
db.raw.prepare(`INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status)
  VALUES ('m1', 'group', '2026-12-01T03:00:00.000Z', '66810009003@s.whatsapp.net', 'Test Mechanic', 'done', 'other', 'done')`).run();
sender.resetSenderCache();

test('сотрудник из «Доступов» по WhatsApp и Telegram, с ролью в отметке', () => {
  const wa = sender.senderOf({ channel: 'whatsapp', phone: '0810009001' });
  assert.equal(wa.kind, 'staff');
  assert.equal(wa.how, 'access');
  assert.match(wa.note, /Test courier · Test Rider/);
  const tg = sender.senderOf({ channel: 'telegram', chatId: '700001' });
  assert.equal(tg.kind, 'staff');
});

test('агент с кабинетом — «агент», а не сотрудник', () => {
  const who = sender.senderOf({ channel: 'whatsapp', phone: '+66810009002' });
  assert.equal(who.kind, 'agent');
});

test('автор рабочей группы — сотрудник; незнакомый номер — клиент', () => {
  const g = sender.senderOf({ channel: 'whatsapp', phone: '66810009003' });
  assert.equal(g.kind, 'staff');
  assert.equal(g.how, 'group');
  assert.equal(sender.senderOf({ channel: 'whatsapp', phone: '66810009999' }), null);
  // По Telegram группа WhatsApp не считается
  assert.equal(sender.senderOf({ channel: 'telegram', chatId: '66810009003' }), null);
});

test('новая заявка сотрудника получает отметку перед публикацией', () => {
  const req = db.createRequest({ channel: 'whatsapp', clientPhone: '66810009001', clientName: 'Rider', kind: 'question', comment: 'Где ключи от 9565?' });
  const r = sender.withSender(db.getRequest(req.id));
  assert.equal(r.sender, 'staff');
  assert.equal(db.getRequest(req.id).sender, 'staff');
  assert.equal(sender.isStaffRequest(r), true);
});

test('кнопка «Это сотрудник» запоминает номер и отмечает открытые заявки; «Это клиент» снимает', () => {
  const a = db.createRequest({ channel: 'whatsapp', clientPhone: '66810004444', clientName: 'New Courier', kind: 'question', comment: 'hi' });
  const b = db.createRequest({ channel: 'whatsapp', clientPhone: '+66 81 000 4444', clientName: 'New Courier', kind: 'question', comment: 'again' });
  assert.equal(sender.senderOf({ channel: 'whatsapp', phone: '66810004444' }), null);
  const res = sender.setRequestSender(db.getRequest(a.id), 'staff', admin);
  assert.equal(res.updated, 2);
  assert.equal(db.getRequest(b.id).sender, 'staff');
  assert.equal(sender.senderOf({ channel: 'whatsapp', phone: '0810004444' }).how, 'manual');
  // Человек из «Доступов», отмеченный как клиент, — клиент
  const c = db.createRequest({ channel: 'whatsapp', clientPhone: '66810009001', clientName: 'Rider', kind: 'question', comment: 'rent for my friend' });
  sender.markRequestSender(c.id, { kind: 'staff', note: 'x' });
  sender.setRequestSender(db.getRequest(c.id), 'client', admin);
  assert.equal(db.getRequest(c.id).sender, null);
  assert.equal(sender.senderOf({ channel: 'whatsapp', phone: '66810009001' }), null);
  sender.setRequestSender(db.getRequest(c.id), 'staff', admin);
});

test('без номера и чата отметить нельзя', () => {
  const req = db.createRequest({ channel: 'site', clientName: 'Site Guest', kind: 'booking', comment: '' });
  assert.throws(() => sender.setRequestSender(db.getRequest(req.id), 'staff', admin), /no_contact/);
  assert.throws(() => sender.setRequestSender(db.getRequest(req.id), 'boss', admin), /bad_kind/);
});

test('диалог сотрудника с ботом не попадает в «Диалоги»', () => {
  assert.equal(sender.isStaffDialog({ chat_key: 'wa:66810009003', channel: 'whatsapp' }), true);
  assert.equal(sender.isStaffDialog({ chat_key: 'wa:66810007777', channel: 'whatsapp' }), false);
});

test('«тест»: слова команды и только цифра', () => {
  for (const w of ['тест', 'Тест!', 'test', '/test', 'тест бота', 'Test bot']) assert.equal(sender.isTestStart(w), true, w);
  for (const w of ['тестовый', 'test drive', 'стоп тест']) assert.equal(sender.isTestStart(w), false, w);
  for (const w of ['стоп тест', 'Stop test', 'тест стоп']) assert.equal(sender.isTestStop(w), true, w);
  for (const w of ['2', '2.', ' 3) ', '1️⃣', '🔟']) assert.equal(sender.isBareNumber(w), true, w);
  for (const w of ['22 января', '2 шлема', 'где ключи']) assert.equal(sender.isBareNumber(w), false, w);
});

test('«тест»: 2 часа, заявки с отметкой «🧪 Тест», старые заявки сотрудника не подхватываются', async () => {
  const who = { channel: 'whatsapp', phone: '+66810009001', chatId: '66810009001@s.whatsapp.net' };
  // Старый вопрос сотрудника до теста
  const old = db.createRequest({ channel: 'whatsapp', clientPhone: '+66810009001', clientChatId: who.chatId, clientName: 'Rider', kind: 'question', comment: '2' });
  sender.markRequestSender(old.id, { kind: 'staff', note: 'Test courier · Test Rider' });
  db.raw.prepare("UPDATE requests SET created_at = ? WHERE id = ?").run(new Date(Date.now() - 3600 * 1000).toISOString(), old.id);
  assert.equal(sender.clientTestOf(who), null);
  const t = sender.startClientTest(who);
  assert.ok(Date.parse(t.until) - Date.now() > 1.9 * 3600 * 1000);
  assert.ok(sender.clientTestOf({ channel: 'whatsapp', phone: '0810009001' }), 'тот же номер в другой записи');
  // Заявка в тесте — с отметкой «🧪 Тест»
  const req = db.createRequest({ channel: 'whatsapp', clientPhone: '+66810009001', clientChatId: who.chatId, clientName: 'Rider', kind: 'booking', model: 'Honda ADV 350', dateFrom: '2027-01-08', dateTo: '2027-01-29', vehicleType: 'bike' });
  const r = sender.withSender(db.getRequest(req.id));
  assert.equal(r.sender, 'staff');
  // Номер отмечен кнопкой «Это сотрудник» выше — имя из заявки
  assert.match(r.sender_note, /^🧪 Тест · Rider$/);
  assert.equal(sender.isTestRequest(r), true);
  assert.equal(sender.isStaffRequest(r), true);
  assert.equal(sender.isTestRequest(db.getRequest(old.id)), false);
  // В тесте — только заявки теста; вне теста — без тестовых
  const test = sender.clientTestOf(who);
  assert.equal(sender.sameMode(db.getRequest(old.id), test), false);
  assert.equal(sender.sameMode(r, test), true);
  assert.equal(sender.sameMode(r, null), false);
  assert.equal(sender.sameMode(db.getRequest(old.id), null), true);
  const since = new Date(Date.now() - 86400000).toISOString();
  assert.equal(db.openRequestForClient(who.chatId, '+66810009001', since, { skipTest: true }).id, old.id);
  assert.equal(db.openRequestForClient(who.chatId, '+66810009001', since).id, req.id);
  // Повторный «тест» продлевает, но начало теста то же
  assert.equal(sender.startClientTest(who).since, t.since);
  assert.equal(sender.stopClientTest(who), true);
  assert.equal(sender.clientTestOf(who), null);
  assert.equal(sender.stopClientTest(who), false);
  // После теста новая заявка — обычная отметка сотрудника
  const after = db.createRequest({ channel: 'whatsapp', clientPhone: '+66810009001', clientChatId: who.chatId, clientName: 'Rider', kind: 'question', comment: 'где ключи' });
  assert.equal(sender.withSender(db.getRequest(after.id)).sender_note, 'Rider');
});

test('«тест» в Telegram — по чату', () => {
  const who = { channel: 'telegram', chatId: 700001 };
  sender.startClientTest(who);
  assert.ok(sender.clientTestOf({ channel: 'telegram', chatId: '700001' }));
  const req = db.createRequest({ channel: 'telegram', clientChatId: '700001', clientName: 'Rider', kind: 'question', comment: 'need a bike' });
  assert.equal(sender.isTestRequest(sender.withSender(db.getRequest(req.id))), true);
  sender.stopClientTest(who);
});
