// Кого о чём спрашивать (решение владельца 02.01.2027): вопросы о клиентах ушли курьеру, потому что чат был открыт только с ним
import test from 'node:test';
import assert from 'node:assert/strict';
import { canAsk, canWrite, clientWork, notTheirs } from '../src/staffDuty.js';
import { tempDataDir } from './helpers.js';

tempDataDir();

test('курьеру — только поездки, механику — техника, менеджеру — всё', () => {
  for (const key of ['deliver', 'collect', 'cash', 'free_now']) assert.ok(canAsk('courier', key), key);
  for (const key of ['answer_client', 'said_when', 'who_booked', 'here', 'help', 'money', 'repair', 'tax_do', 'ready']) assert.equal(canAsk('courier', key), false, key);
  for (const key of ['ready', 'repair', 'topbox', 'tax_do', 'where']) assert.ok(canAsk('service', key), key);
  for (const key of ['answer_client', 'said_when', 'who_booked', 'here', 'money']) assert.equal(canAsk('service', key), false, key);
  for (const key of ['answer_client', 'said_when', 'repair', 'deliver']) assert.ok(canAsk('manager', key), key);
  // Эту технику вёз он сам — «вернули?» и «где стоит» спросить можно, «о чём договорились с клиентом» — всё равно менеджера
  assert.ok(canAsk('courier', 'returned', true));
  assert.equal(canAsk('courier', 'said_when', true), false);
  assert.equal(canWrite('courier'), false);
  assert.equal(canWrite('service'), true);
});

test('просьба поговорить с клиентом: русский, английский, тайский; вопрос о технике — не она', () => {
  for (const t of ['Свяжитесь с ним, пожалуйста, сегодня или завтра и спросите', 'Напишите, пожалуйста, клиенту', 'Договоритесь с клиентом о времени', 'Уточните у него даты', 'Предложите ей скидку',
    'Please contact the client today', 'Call him and ask', 'ติดต่อลูกค้าด้วยครับ']) assert.ok(clientWork(t), t);
  for (const t of ['Клиент спрашивает, можно ли поставить кофр?', 'Клиент ждёт ответа: какой год и пробег у мотоцикла?', 'Напишите мне, когда будет готово', 'Когда узнаете цену запчасти, напишите её сюда',
    'Ответьте мне «ок», если берёте.', 'Is the bike ready? Please send a photo']) assert.equal(clientWork(t), false, t);
  assert.equal(notTheirs('service', { text: 'Можно ли поставить кофр?' }), false);
  assert.equal(notTheirs('courier', { text: 'Можно ли поставить кофр?' }), true);
  assert.equal(notTheirs('manager', { text: 'Свяжитесь с ним, пожалуйста' }), false);
});

test('готовый вопрос узнаётся по своему тексту', async () => {
  const { forStaff, staffKey } = await import('../src/pultTexts.js');
  for (const k of ['ready', 'deliver', 'collect', 'who_booked', 'said_when', 'returned', 'issued', 'where', 'topbox', 'repair', 'tax_paid', 'here', 'answer_client', 'help', 'free_now', 'cash', 'money'])
    assert.equal(staffKey(forStaff(k, { car: 'Honda Click 160 7981', name: 'Anna Test', o: 1, at: ', 15:00' }, 'en', '2027-01-02').ru), k);
  assert.equal(staffKey('Свяжитесь с ним, пожалуйста'), '');
});
