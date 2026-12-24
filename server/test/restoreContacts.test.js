// Разово (#475): контакт клиента из-под «Note!» — в старые отчёты; деньги, даты и отметки агентов не меняются
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const { restoreContacts475 } = await import('../src/oneOffFixes.js');
const { prepayRepeatPairs, resetPrepayRepeats } = await import('../src/finance.js');

const access = await import('../src/access.js');
const { saveSource } = await import('../src/marketing.js');
const role = access.saveRole({ name: 'Test agent', perms: { agent_mode: 'on' } }, 'admin@test.dev');
access.saveStaff({ name: 'Test Agent', email: 'agent@test.dev', roleId: role.id, sourceId: saveSource({ name: 'Test Desk', kind: 'agent', code: 'testdesk' }), whatsapp: '66810007001' },
  'admin@test.dev', { isAdminEmail: () => false });

const add = (id, ts, kind, text, data, extra = {}) => db.raw.prepare(`INSERT INTO wa_messages (id, source, ts, author, kind, text, status, data, edited_by, repeat_of)
  VALUES (?, 'live', ?, '66800000001', ?, ?, 'ok', ?, ?, ?)`).run(id, ts, kind, text, JSON.stringify(data), extra.edited || null, extra.repeat || null);
const get = (id) => db.raw.prepare('SELECT data, edited_by FROM wa_messages WHERE id = ?').get(id);
const data = (id) => JSON.parse(get(id).data);
const plate = (p, model) => [{ plate: p, model, role: 'main' }];

test('контакт вписан, остальное как было; человек, агент и вторая предоплата — не тронуты', async () => {
  const money = [{ key: 'rent', text: 'Rent: 24,000 thb' }];
  const NOTE = (n, phone, more = '') => `Booking\nHonda Rebel500 #${n}\nFrom: 23.12.26\nTo: 22.01.27\nRent: 24,000 thb${more}\n\nNote!\nCustomer will pick up tomorrow\n\nContact\n${phone}`;
  const base = { from: '2026-12-23', to: '2027-01-22', money, notes: ['Customer will pick up tomorrow', 'Contact', '+7 900 000-00-05'] };
  add('r1', '2026-12-22T05:00:00Z', 'booking', NOTE('9705', '+7 900 000-00-05'), { plates: plate('9705', 'Honda Rebel 500'), fields: base }, { edited: 'ai:analyst' });
  add('r2', '2026-12-22T06:00:00Z', 'booking', NOTE('9706', '+7 900 000-00-06'), { plates: plate('9706', 'Honda Rebel 500'), fields: { ...base, notes: [] } }, { edited: 'admin@example.test' });
  // Номер агента в «Contact» — от него пошла бы комиссия
  add('a1', '2026-12-22T07:00:00Z', 'booking', NOTE('9707', '+66 81 000 7001'), { plates: plate('9707', 'Honda Rebel 500'), fields: { ...base, notes: [] } });
  // Бронь повторили на другой машине с той же предоплатой: с телефоном вторая предоплата ушла бы из дохода
  const paid = '\nBooking received: 10,000 thb';
  const pm = [{ key: 'booking_received', text: 'Booking received: 10,000 thb' }];
  add('m1', '2026-11-07T05:00:00Z', 'booking', NOTE('9801', '+7 900 000-00-08', paid), { plates: plate('9801', 'Haval'), fields: { from: '2026-12-23', to: '2027-01-22', money: pm } });
  add('m2', '2026-11-17T05:00:00Z', 'booking', `Booking\nHaval #9802\nFrom: 23.12.26\nTo: 22.01.27${paid}\nContact\n+7 900 000-00-08`,
    { plates: plate('9802', 'Haval'), fields: { from: '2026-12-23', to: '2027-01-22', money: pm, contact: '+7 900 000-00-08' } });
  // Вопросы Аналитика: о контакте r1 (ждёт ответа) и о 9706 (там контакта в записи всё ещё нет)
  const ask = (key, msg, state, d) => db.raw.prepare(`INSERT INTO analyst_questions (at, key, msg_id, fresh, question, state, data) VALUES ('2026-12-23T05:00:00Z', ?, ?, 1, 'q', ?, ?)`)
    .run(key, msg, state, JSON.stringify(d));
  ask('fresh:r1', 'r1', 'expired', { missing: ['contact'], noAnswer: true });
  ask('fresh:r2', 'r2', 'asked', { missing: ['contact'] });

  resetPrepayRepeats();
  assert.equal(prepayRepeatPairs().length, 0);
  await restoreContacts475();

  const r1 = data('r1');
  assert.equal(r1.fields.contact, '+7 900 000-00-05');
  assert.deepEqual(r1.fields.money, money);
  assert.equal(r1.fields.from, '2026-12-23');
  assert.deepEqual(r1.plates, plate('9705', 'Honda Rebel 500'));
  assert.ok(!r1.fields.notes.some((n) => n.includes('900')), 'телефона в заметках больше нет');
  assert.ok(r1.fields.notes.includes('Customer will pick up tomorrow'));
  assert.equal(get('r1').edited_by, 'ai:analyst');
  assert.equal(data('r2').fields.contact, undefined, 'исправленное человеком не трогаем');
  assert.equal(data('a1').fields.contact, undefined, 'номер агента не вписываем');
  assert.equal(data('m1').fields.contact, undefined, 'деньги изменились бы — оставлено как было');
  resetPrepayRepeats();
  assert.equal(prepayRepeatPairs().length, 0);
  const st = (key) => db.raw.prepare('SELECT state FROM analyst_questions WHERE key = ?').get(key).state;
  assert.equal(st('fresh:r1'), 'gone');
  assert.equal(st('fresh:r2'), 'asked');
  const flag = db.getSetting('fix:contacts-475');
  assert.match(flag, /1 contacts restored; left because of money: 1 \(m1\); agent phones left: 1/);
  await restoreContacts475();
  assert.equal(db.getSetting('fix:contacts-475'), flag, 'второй раз не выполняется');
});
