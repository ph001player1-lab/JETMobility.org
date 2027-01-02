// Короткий ответ под карточкой и комбо (авиационная система, 02.01.2027): «1✅», «1🔀», «Confirm» — это ответ.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
await import('../src/staffPortal.js');
const { numberOf, agreesTo } = await import('../src/answerWords.js');
const wa = await import('../src/channels/wabot.js');
const { promisesCard, isCommandText } = await import('../src/client.js');

test('номер: цифра со значком, знаком, словом согласия; два скутера, время и даты — не номер', () => {
  for (const [v, n] of [['1', 1], ['1️⃣', 1], ['2.', 2], ['3)', 3], ['🔟', 10], ['1✅', 1], ['1 ✅', 1], ['1️⃣ ✅', 1], ['1🔀', 1], ['✅1', 1], ['1 yes', 1], ['1, yes please', 1], ['1 да', 1], ['1 спасибо, да', 1],
    ['вариант 2', 2], ['Option 1', 1], ['№1', 1], ['0', 0], ['1👍🏻', 1], ['1 comfirm', 1]]) assert.equal(numberOf(v), n, v);
  for (const v of ['', 'да', '1 scooter', '2 bikes please', '1 или 2', '1?', '10:30', '15.12', '15.12-20.12', '1-3', '1 day', '2 helmets', '1❌', '100', '+66 80 000 0001', '1 yes but tomorrow']) assert.equal(numberOf(v), null, v);
  assert.equal(isCommandText('1✅'), true);
  assert.equal(isCommandText('2 bikes please'), false);
});

test('согласие: RU / EN / TH / ZH, опечатки, просьба реквизитов; условие, вопрос и отказ — нет', () => {
  for (const v of ['да', 'Да!', 'всё верно', 'подтверждаю', 'потверждаю', 'Подверждаю, спасибо', 'согласна', 'беру', 'ok', 'Oke', 'Yes', 'yes, send it', 'Confirm', 'confrim', 'Confirmed thank you', 'CONFIRM ✅', '👍', '✅', 'ตกลง', 'ยืนยันค่ะ'.replace('ค่ะ', ' ค่ะ'), '好的',
    'Yes please send me asap', 'send me the QR code please', 'Can you send QR code?', 'I want to pay now', 'Пришлите реквизиты', 'готов оплатить']) assert.equal(agreesTo(v), true, v);
  for (const v of ['', 'нет', 'не согласен', 'no', 'Thank you', 'спасибо', 'hello', 'ok?', 'Can you confirm?', 'yes but tomorrow', 'да, но на день позже', 'yes at 2pm', 'верните', 'верну', 'I agree with you not', '❌', 'yes 5 days', 'can I pay cash?', 'ok what about insurance',
    'Хочу другую модель', 'оплачу наличными при встрече', 'а как оплатить?'.replace('а как', 'как')]) assert.equal(agreesTo(v), false, v);
});

test('выбор из списка WhatsApp: «1✅», «1 Yes, send», «Yes, send»; номер до показа списка — не выбор', () => {
  const options = [{ id: 'confirm:yes', title: '✅ Yes, send' }, { id: 'confirm:edit', title: '✏️ Change' }, { id: 'confirm:manager', title: '🙋 Talk to a manager' }];
  const show = (key) => wa.offerChoices(key, 'en', 'Is everything correct?', options);
  for (const [v, id] of [['1✅', 'yes'], ['1 ✅ Yes, send', 'yes'], ['Yes, send', 'yes'], ['2 Change', 'edit'], ['3🙋', 'manager'], ['1️⃣', 'yes']]) { show('wa:66800000001'); assert.equal(wa.pickChoice('wa:66800000001', v)?.value, id, v); }
  for (const v of ['2 bikes', '1 day later', '5']) { show('wa:66800000001'); assert.equal(wa.pickChoice('wa:66800000001', v), null, v); }
  show('wa:66800000001');
  assert.equal(wa.pickChoice('wa:66800000001', '1✅', new Date(Date.now() - 60000).toISOString()), null, 'написал раньше, чем увидел список');
});

test('бот пообещал карточку ниже — карточка должна прийти', () => {
  for (const v of ['Please check and confirm the request below.', 'Please check the request card below with delivery at 14:00 and confirm it there', 'Just confirm the request card once', 'Проверьте, пожалуйста, заявку ниже', 'Ниже карточка заявки']) assert.equal(promisesCard(v), true, v);
  for (const v of ['We do not accept cards', 'The price is below 500 THB', 'Карты не принимаем', 'Залог ниже не бывает', '']) assert.equal(promisesCard(v), false, v);
});
