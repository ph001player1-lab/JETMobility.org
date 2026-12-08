// Кому выплатить зарплату/переработку в «＋ Операция»: у кого в «Доступах» вместо имени номер,
// показываем имя из рабочей группы WhatsApp (бухгалтер не узнаёт людей по телефонам). Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/db.js');
const { saveStaff } = await import('../src/access.js');
const { storeMessage } = await import('../src/journal/journal.js');
const { payees, payeeOf } = await import('../src/payees.js');

const by = 'boss@test';
const opts = { isAdminEmail: () => false };

test('payees: phone-only names use the WhatsApp group name; sorted; payeeOf matches', () => {
  saveStaff({ name: '+66 81 000 1111', whatsapp: '66810001111', roleId: 'manager', active: true }, by, opts);
  saveStaff({ name: 'Anna', roleId: 'manager', active: true }, by, opts);
  saveStaff({ name: '+66 81 000 2222', roleId: 'manager', active: true }, by, opts);
  saveStaff({ name: 'Gone', roleId: 'manager', active: false }, by, opts);
  storeMessage({ id: 'm1', source: 'live', ts: '2026-12-07T03:00:00Z', author: '66810001111', authorName: 'Zaw Min', text: 'ok' });
  storeMessage({ id: 'm2', source: 'live', ts: '2026-12-07T03:05:00Z', author: '66810002222', authorName: 'Bee', text: 'hi' });
  const list = payees();
  assert.deepEqual(list.map((p) => p.name), ['Anna', 'Bee', 'Zaw Min']);
  const zaw = list.find((p) => p.name === 'Zaw Min');
  assert.equal(payeeOf(zaw.id).name, 'Zaw Min');
  assert.equal(payeeOf(999), null);
});
