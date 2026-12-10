// Чья заявка: ник Telegram можно сменить, и его займёт другой человек — заявку с чатом Telegram
// узнаём только по этому чату (или по телефону), иначе бот рассказал бы новому владельцу ника чужую бронь
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/staffPortal.js');
const { requestOfChat } = await import('../src/aiClientData.js');

test('ник: заявка из своего чата Telegram — только по чату; заявка без чата (сайт) — по нику', () => {
  const tg = { channel: 'telegram', client_chat_id: '555', client_phone: null, client_username: 'kate_t' };
  assert.equal(requestOfChat(tg, { channel: 'telegram', id: 555, username: 'kate_t' }), true);
  assert.equal(requestOfChat(tg, { channel: 'telegram', id: 777, username: 'kate_t' }), false, 'другой чат с тем же ником');
  const site = { channel: 'site', client_chat_id: null, client_phone: null, client_username: '@Kate_T' };
  assert.equal(requestOfChat(site, { channel: 'telegram', id: 777, username: 'kate_t' }), true);
  // Телефон совпал — та же заявка в любом канале
  const wa = { channel: 'whatsapp', client_chat_id: 'x@s.whatsapp.net', client_phone: '+66 81 234 5678', client_username: null };
  assert.equal(requestOfChat(wa, { channel: 'telegram', id: 1, phone: '0812345678' }), true);
});
