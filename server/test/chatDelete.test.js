// Удаление сообщения клиенту из портала: id в мессенджере сохраняется при отправке, удалить может
// автор (владелец и админ — любое сообщение менеджера) до 48 часов; в переписке остаётся «удалено»
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const c = await import('../src/botChats.js');

const anton = { email: 'anton@test', name: 'Антон' };
const key = 'wa:66811111111';
c.logClientIn({ channel: 'whatsapp', key, address: '66811111111@s.whatsapp.net', name: 'Kate', text: 'Hi' });

test('id сообщения в мессенджере и куда ушло — сохраняются', () => {
  const id = c.logOut({ address: '66811111111@s.whatsapp.net', channel: 'whatsapp', text: 'Цена 900', who: 'manager', staff: anton, extId: 'ABC123', extTo: '66811111111@s.whatsapp.net' });
  const m = c.messageForDelete(id);
  assert.equal(m.chat_key, key);
  assert.equal(m.ext_id, 'ABC123');
  assert.equal(m.ext_to, '66811111111@s.whatsapp.net');
  assert.equal(m.by_email, 'anton@test');
});

test('кто может удалить: автор, владелец/админ; не бот, не без id, не старше 48 часов', () => {
  const mine = c.logOut({ key, text: 'опечатка', who: 'manager', staff: anton, extId: 'M1', extTo: 'x@s.whatsapp.net' });
  const bot = c.logOut({ key, text: 'бот', who: 'bot', extId: 'B1' });
  const phone = c.logOut({ key, text: 'с телефона', who: 'manager', staff: { name: '📱 WhatsApp' } });
  const old = c.logOut({ key, text: 'давно', who: 'manager', staff: anton, extId: 'O1' });
  db.raw.prepare('UPDATE bot_messages SET at = ? WHERE id = ?').run(new Date(Date.now() - 49 * 3600000).toISOString(), old);

  const view = (viewer) => Object.fromEntries(c.messagesOf(key, 300, viewer).map((m) => [m.id, m.canDelete]));
  const asAnton = view({ email: 'anton@test', boss: false });
  assert.equal(asAnton[mine], true);
  assert.equal(asAnton[bot], false);
  assert.equal(asAnton[phone], false);
  assert.equal(asAnton[old], false);
  assert.equal(view({ email: 'other@test', boss: false })[mine], false);
  assert.equal(view({ email: 'boss@test', boss: true })[mine], true);
  // Без зрителя (ИИ, диагностика) — поля canDelete нет
  assert.ok(!('canDelete' in c.messagesOf(key)[0]));
});

test('удалённое остаётся в переписке: текст, кто и когда; второй раз не удаляется', () => {
  const id = c.logOut({ key, text: 'Неверная цена 500', who: 'manager', staff: anton, extId: 'D1' });
  assert.equal(c.markDeleted(id, anton), true);
  assert.equal(c.markDeleted(id, anton), false);
  const m = c.messagesOf(key, 300, { email: 'anton@test', boss: false }).find((x) => x.id === id);
  assert.equal(m.text, 'Неверная цена 500');
  assert.equal(m.deleted.by, 'Антон');
  assert.ok(m.deleted.at);
  assert.equal(m.canDelete, false);
});
