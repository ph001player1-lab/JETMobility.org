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
