// Запрет владельца (CLAUDE.md): с номера компании в WhatsApp не пишем первыми — только в переписку,
// где клиент сам писал. Портал: чат без сообщений клиента нельзя писать, документ туда не уходит.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/staffPortal.js');
const c = await import('../src/botChats.js');

test('клиент писал сам — можно; чат только с нашими сообщениями — нельзя', () => {
  c.logClientIn({ channel: 'whatsapp', key: 'wa:66811110001', address: '66811110001@s.whatsapp.net', name: 'Kate', text: 'Hi' });
  // Портал когда-то отправил сам — чат есть, но клиент не писал
  c.logOut({ address: '66811110002@s.whatsapp.net', channel: 'whatsapp', text: 'Подтверждение брони', who: 'manager', staff: { email: 'm@test', name: 'М' } });
  assert.equal(c.clientWrote(c.chatByKey('wa:66811110001')), true);
  const silent = c.chatByKey('wa:66811110002');
  assert.ok(silent, 'чат создан исходящим сообщением');
  assert.equal(c.clientWrote(silent), false);
  assert.equal(c.clientWrote(null), false);
  // Telegram: бот пишет только тем, кто сам нажал «Start»
  assert.equal(c.clientWrote({ channel: 'telegram', last_client_at: null }), true);
});

test('документ: чат клиента по телефону — и по местному номеру 0XX…', () => {
  assert.equal(c.writtenWaChat('+66 81 111 0001')?.chat_key, 'wa:66811110001');
  assert.equal(c.writtenWaChat('081-111-0001')?.chat_key, 'wa:66811110001');
  assert.equal(c.writtenWaChat('66811110002'), null, 'клиент не писал — нельзя');
  assert.equal(c.writtenWaChat('66811119999'), null, 'чата нет — нельзя');
  assert.equal(c.writtenWaChat(''), null);
});
