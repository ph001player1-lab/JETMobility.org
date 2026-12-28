/**
 * Четыре правила чтения отчётов (решение владельца 28.12): срок днями без даты возврата, «Chenge» между двумя машинами,
 * «Pick up at 11:00» без «To», «заплатил из своих денег». Все — с опечатками, по-русски и по-английски, и рядом —
 * похожие фразы, которые трогать нельзя. Настоящие отчёты — test/fixtures/reports-rules.json. Имена и номера выдуманные.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kokon-rules-'));
const { parsePlain, kindOf } = await import('../src/journal/parse.js');
const { termOf, endBy, swapLine, timeOf, pickHead } = await import('../src/journal/term.js');

const ref = new Date('2026-12-25T05:00:00Z');
const read = (text) => parsePlain(text, ref);
const booking = (dates) => read(`BOOKING\n\nKawasaki Vulcan #6907\n\n${dates}\nPrice: 3.560 thb\nDeposit: 15.000 thb\nNumber: +66 80 000 0001`).fields;

test('срок днями: дату возврата считает код', () => {
  assert.equal(booking('Date: 25.12.26\nDay: 2').to, '2026-12-27', '«Day: 2» — двое суток');
  assert.equal(booking('Date: 25.12.26\nDays: 7').to, '2027-01-01');
  assert.equal(booking('From: 25.12.26\n7 days').to, '2026-12-31', '«7 days» — вместе с первым днём');
  assert.equal(booking('From: 25.12.26\n1 month').to, '2027-01-24');
  assert.equal(booking('Date: 25.12.26\nDay: 1 month').to, '2027-01-25');
  assert.equal(booking('Date: 25.12.26\nDay: 1 month').days, undefined, 'месяц — это не «1 день»');
  assert.equal(booking('Date: 25.12.26\nDay: 1.5 mounth ( 45 days)').to, '2027-02-08');
  assert.equal(booking('Date: 25.12.26\nReturn: 28.12.26\nDay: 2').to, '2026-12-28', 'дата в отчёте главнее числа дней');
  assert.equal(booking('Date: 25.12.26').to, undefined, 'срока нет — не выдумываем');
  assert.equal(booking('Date: 25.12.26\nReturn: 45.12.26\nDay: 2').to, undefined, 'дату написали, но она не читается — спросит Аналитик');
});

test('срок: слова и опечатки', () => {
  assert.deepEqual(termOf('1 month + 7 days'), { months: 1, days: 7 });
  assert.deepEqual(termOf('1.5 months'), { months: 1, days: 15 });
  assert.deepEqual(termOf('month', { bare: true }), { months: 1, days: null });
  assert.deepEqual(termOf('14 дней'), { days: 14, months: null });
  assert.deepEqual(termOf('2 месяца'), { months: 2, days: null });
  assert.deepEqual(termOf('11', { bare: true }), { days: 11, months: null });
  assert.equal(termOf('11'), null);
  assert.equal(endBy('2026-12-31', { months: 2 }, true), '2027-02-28', '31 декабря + 2 месяца');
  assert.equal(endBy(null, { days: 3 }, true), null);
});

test('две даты в одной строке', () => {
  for (const line of ['From: 21.12.26 To: 03.01.27', 'From: 21.12.26, to: 03.01.27', 'Date: 21.12.26 - 3.01.27, at: 16:00', 'Date: 21.12.26 at 16:00 - 3.01.27', 'From 21.12.26 to 03.01.27']) {
    const f = booking(line);
    assert.deepEqual([f.from, f.to], ['2026-12-21', '2027-01-03'], line);
  }
  // Время — не второй день срока
  for (const line of ['Date: 26.12.26 , at 14:00-16:00', 'Date: 26.12.26 (at 11:00 - 12:00)', 'Date: 26.12 - 10:00']) {
    const f = booking(line);
    assert.deepEqual([f.from, f.to], ['2026-12-26', undefined], line);
  }
});

const swapped = (word, head = 'RENT') => read(`${head}\n\nADV 350 #6391\nDate: 26.12.26 - 2.01.27, at: 16:00\n\n${word}\n\nADV 350 #7376\nDate: 2.01.27- 6.01.27\n\nDate: 26.12.26 , at 16:00\nReturn: 6.01.26\nDay: 11\n\nPrice: 11 * 980 = 10.780 thb\nDeposit: 9.000 thb\nNumber: +66 80 000 0001`);
test('«Chenge» между машинами: у каждой свои дни, деньги одни на всю аренду', () => {
  for (const word of ['Chenge', 'Change', 'chang:', 'Then change to', 'Swap', 'Замена', 'Поменяем', '🔄 Chaneg']) {
    const p = swapped(word);
    assert.deepEqual([p.fields.from, p.fields.to], ['2026-12-26', '2027-01-02'], word);
    assert.deepEqual(p.fields.blocks, [{ plate: '7376', from: '2027-01-02', to: '2027-01-06', same: true }], word);
    assert.deepEqual(p.plates.map((x) => [x.plate, x.role]), [['6391', 'main'], ['7376', 'later']], word);
    assert.ok(p.fields.money.every((m) => !m.plate), 'сумма — за всю аренду');
  }
  assert.equal(swapped('Chenge', 'BOOKING').plates[1].role, 'main', 'в брони обе машины забронированы');
});

test('слово «Change» узнаём, похожие строки — нет', () => {
  for (const s of ['Orange', '@~Chane', 'Charge', 'Child seat: 500 thb', 'Chevrolet Cruze', 'Change oil 500 thb', 'Client will change his mind', '']) assert.equal(swapLine(s), false, s);
});

const pick = (first, more = '') => `${first}\n🏍️Vulcan #6907\n${more}Delivery: 500 thb\nNumber: +66 80 000 0001`;
test('«Pick up» без «To» — задание забрать машину', () => {
  for (const first of ['Pick up at 11:00', 'Pick up:', 'pick up', 'pick up, at 3 m.p', 'Pickup today at 5pm', 'Pik up', 'Pick-up tomorrow', '🏍 Pick up 14:30', 'pcik up', 'Pick up now!']) assert.equal(kindOf(pick(first)), 'pickup_task', first);
  assert.equal(kindOf('Pick up at 11:00\nYou can come earlier.\n\nHonda Forza\nDelivery: 500 thb'), 'pickup_task', 'номера нет, но машина названа');
  assert.equal(read(pick('Pick up at 11:00')).fields.time, '11:00');
  assert.equal(read(pick('Pick up at 11:00', 'Time: 12:30\n')).fields.time, '12:30', 'строка «Time» точнее');
  assert.equal(timeOf(pickHead('pick up, at 3 m.p')), '3 pm');
  assert.equal(read(pick('Pick up:')).fields.time, undefined);
});

test('«Pick up» — сумма, фраза или просто переписка: не задание', () => {
  for (const s of [pick('Pick up: 500 thb'), pick('Pick up already paid'), pick('Pick up fee 500'), 'Pick up at 11:00', 'Pick up at 11:00\nok\nthanks', 'Pick up at 11:00\nYou can pick up #6907 later\nok', pick('Picture'), pick('Pick a bike'), pick('Pack up')]) {
    assert.notEqual(kindOf(s), 'pickup_task', s.slice(0, 40));
  }
});

test('под «Pick up» уже топливо, пробег и «Returned» — это возврат', () => {
  const p = read(pick('Pick up', 'Fuel 95%\nMileage 15822 km\nReturned: 30,000 thb in cash\n'));
  assert.equal(p.kind, 'return');
  assert.equal(p.fields.mileage[0].km, 15822, 'двоеточие забыли — пробег всё равно прочитан');
  assert.equal(kindOf(pick('Pick up', 'Fuel: 95%\nMileage: 15822\nTo return: 30,000 thb\n')), 'pickup_task', 'залог только вернём');
});

test('«заплатил из своих денег» — расход, который подтвердит бухгалтер', () => {
  const own = (s) => read(s).fields.ownMoney;
  const yes = [
    ["-2856\nI paid the agent's commission out of my own funds.", 2856, 'agents'],
    ['Paid for petrol 300 thb from my own mony', 300, 'fuel'],
    ['I bought oil for #6907, 1,250 baht, out of pocket', 1250, 'repair'],
    ['Paid taxi 450 thb with my personal card', 450, 'delivery'],
    ['Заплатил за мойку 200 ฿ из своих', 200, 'wash'],
    ['Оплотил комиссию агента 2 856 бат, из своих денег', 2856, 'agents'],
    ['Купила масло за свой счёт\n1500 thb', 1500, 'repair']
  ];
  for (const [text, amount, about] of yes) {
    const o = own(text);
    assert.ok(o, text);
    assert.deepEqual([o.amount, o.currency, o.about], [amount, 'THB', about], text);
  }
  for (const text of ['The client paid 3000 thb with his own money', 'Can you pay 500 thb from your own money?', 'I will pay 500 thb from my own money', 'Client transferred 5000 thb to my own account',
    'I did not pay 500 thb from my own money', 'Клиент заплатил 3000 thb из своих', 'Перевёл 5000 thb на свою карту', 'Нужно заплатить 500 thb из своих', 'I paid 500 thb and 700 thb from my own money',
    'Paid 500 thb', 'My own bike 500 thb', 'I paid from my own funds']) assert.equal(own(text), undefined, text);
});

test('вопрос бухгалтеру по-тайски: сумма, статья словами и кто заплатил из своих', async () => {
  await import('../src/db.js');
  const { accQuestionThai } = await import('../src/analystAsk.js');
  const h = { kind: 'cash', data: { amount: 2856, currency: 'THB', dir: 'out', category: 'agents', day: '2026-12-21', own: true, author: 'Test Writer' } };
  const text = accQuestionThai(h);
  assert.match(text, /2,856 THB \(ค่าคอมมิชชันตัวแทน\), พนักงาน Test Writer จ่ายด้วยเงินส่วนตัว/);
  assert.doesNotMatch(accQuestionThai({ kind: 'cash', data: { ...h.data, own: false } }), /เงินส่วนตัว/);
});
