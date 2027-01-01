// «Ждут ответа»: «спасибо», «ок» и 👍 не зажигают значок; «Ответ не нужен»; дубль операции
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const { isThanks } = await import('../src/thanksText.js');
const push = await import('../src/push.js');
const { logClientIn, logOut, markNoReply } = await import('../src/botChats.js');
const { opFingerprint } = await import('../src/operations.js');

test('«спасибо», «ок», 👍 — ответа не ждут; вопрос — ждут', () => {
  for (const s of ['Спасибо', 'спасибо!', 'ок, спасибо', 'Ok', 'okay thanks', 'Thank you so much', '👍', '👍🏻', '🙏❤️', 'ขอบคุณครับ', 'Спасибооо', 'thx 👍']) {
    assert.equal(isThanks(s), true, s);
  }
  for (const s of ['', '?', '...', 'да', 'yes', '😡', 'ok, can I extend?', 'спасибо, а можно продлить на 2 дня?', 'Where is the car?']) {
    assert.equal(isThanks(s), false, s);
  }
});

test('«Ждут ответа»: благодарность не считается, «Ответ не нужен» снимает до нового сообщения', () => {
  const nic = { email: 'm@test', name: 'Nic', role: 'manager' };
  const key = 'wa:66500';
  const client = (text) => logClientIn({ channel: 'whatsapp', key, address: '66500@s.whatsapp.net', name: 'Pavel', text });
  const waiting = () => push.attentionFor(nic).replies.map((r) => r.key);

  client('Hi, is the car ready?');
  logOut({ key, text: 'Yes, come at 10', who: 'manager', staff: nic });
  assert.deepEqual(waiting(), [], 'ответили — никто не ждёт');

  client('Спасибо');
  assert.deepEqual(waiting(), [], '«Спасибо» — значок не горит');
  client('👍');
  assert.deepEqual(waiting(), [], 'и 👍 тоже');

  client('And can I take a helmet?');
  assert.deepEqual(waiting(), [key], 'вопрос — ждёт ответа');

  assert.equal(markNoReply(key, nic), true);
  assert.deepEqual(waiting(), [], '«Ответ не нужен» — убрали');

  client('One more question');
  assert.deepEqual(waiting(), [key], 'новое сообщение — снова ждёт');
});

test('дубль операции: та же сумма и техника — одинаковые; другая сумма, сотрудник — разные', () => {
  const exp = (x) => ({ kind: 'expense', vehicleId: 'v1', expense: { category: 'fuel', amount: 500, currency: 'THB', ...x } });
  assert.equal(opFingerprint('expense', exp()), opFingerprint('expense', exp({ amount: '500' })));
  assert.notEqual(opFingerprint('expense', exp()), opFingerprint('expense', exp({ amount: 600 })));
  // Зарплата и переработка — по сотруднику, а не по технике
  const pay = (staffId, vehicleId = null) => ({ kind: 'expense', vehicleId, expense: { category: 'overtime', amount: 1000, staffId } });
  assert.equal(opFingerprint('expense', pay(3)), opFingerprint('expense', pay(3, 'v9')));
  assert.notEqual(opFingerprint('expense', pay(3)), opFingerprint('expense', pay(4)));
  // Возврат залога: та же техника и сумма — дубль (как op59/op68)
  const refund = { kind: 'deposit_refund', vehicleId: 'v2', refundAmount: 30000 };
  assert.equal(opFingerprint('deposit_refund', refund), opFingerprint('deposit_refund', { ...refund }));
  // Без суммы деньги не сравниваем
  assert.equal(opFingerprint('income', { kind: 'income', vehicleId: 'v2', income: {} }), null);
});

test('обращение рядом с «спасибо» не делает его вопросом, одно обращение — зовут нас', async () => {
  const { isThanks, noReplyNeeded, quietTalk, agrees } = await import('../src/thanksText.js');
  for (const s of ['Ok sir', 'Thank you, sir!', 'ok bro 👍', 'Спасибо, друг', 'хорошо, Ник', 'ขอบคุณครับพี่', 'Thanks boss']) assert.ok(isThanks(s), s);
  for (const s of ['Sir', 'Бро', 'Nick?', 'Ok sir, what time?', 'Спасибо, а шлем есть?', 'ok 2 helmets']) assert.ok(!isThanks(s), s);
  assert.ok(noReplyNeeded('Ok sir\nThank you'), 'каждая строка — благодарность');
  assert.ok(!noReplyNeeded('Ok sir\nWhere is the office?'));
  assert.ok(quietTalk(['Ok sir', 'Thank you']));
  assert.ok(!quietTalk(['Ok sir', 'And tomorrow?']));
  for (const s of ['yes', 'Ok', 'Да, давайте', 'โอเคครับ']) assert.ok(agrees([s]), s);
  assert.ok(!agrees(['no thanks']) && !agrees(['нет']));
});

test('посреди разговора бот не здоровается и не представляется, где бы это ни стояло', async () => {
  const { withoutGreeting } = await import('../src/botOutgoing.js');
  assert.equal(withoutGreeting("You're very welcome, sir! I'm JET Mobility's virtual manager. The XMAX is free from 5 January."), "You're very welcome, sir! The XMAX is free from 5 January.");
  assert.equal(withoutGreeting('Здравствуйте! Я виртуальный менеджер JET Mobility. Скутер свободен.'), 'Скутер свободен.');
  assert.equal(withoutGreeting('Hello, Anna! The bike is ready.'), 'The bike is ready.');
  for (const s of ['Our office JET Mobility is in Chalong.', 'The scooter is free. This is a good choice.']) assert.equal(withoutGreeting(s), s);
});
