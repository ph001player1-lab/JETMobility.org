// «Booking cancelled» в рабочей группе (решение владельца 27.12): отмена никогда не становится бронью, портал сам
// находит бронь клиента и снимает её; опечатки, пробелы и пропущенные буквы не мешают; подходят несколько броней —
// один вопрос; сообщение удалили — бронь снова в силе; бронь без дат машину не занимает. Данные выдуманные
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();
const sent = [];
let wid = 0;
const stub = http.createServer((rq, rs) => {
  let raw = '';
  rq.on('data', (c) => { raw += c; });
  rq.on('end', () => {
    const id = `cb${++wid}`;
    if (rq.url === '/send' || rq.url === '/event') sent.push({ url: rq.url, ...JSON.parse(raw || '{}'), id });
    rs.writeHead(200, { 'Content-Type': 'application/json' });
    rs.end(JSON.stringify({ id, status: 'sent' }));
  });
});
await new Promise((ok) => stub.listen(0, '127.0.0.1', ok));
process.env.INTERNAL_SECRET = 'test';
process.env.WABOT_URL = `http://127.0.0.1:${stub.address().port}`;
after(() => stub.close());

const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const journal = await import('../src/journal/journal.js');
const { parsePlain } = await import('../src/journal/parse.js');
const { cancelIn } = await import('../src/journal/cancelText.js');
const aq = await import('../src/analystQuestions.js');
const analyst = await import('../src/analyst.js');
const cr = await import('../src/cancelReport.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { addStatusEvent, invalidateStatuses, statusHistories } = await import('../src/vehicleStatus.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { dealsOfVehicle, invalidateDeals } = await import('../src/deals.js');
const { todayIso } = await import('../src/dates.js');
const { newEvents } = await import('../src/newEvents.js');

db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: '111@g.us', financeGroup: '222@g.us' }));
db.setSetting('analyst.dry', '0');
const iso = (ms) => new Date(ms).toISOString();
const DAY = 86400e3;
const MIN = 60e3;
const NOON = Date.parse(`${todayIso()}T12:00:00+07:00`);
const day = (offset) => todayIso(new Date(NOON + offset * DAY));
const dm = (offset) => day(offset).split('-').reverse().join('.');
const boss = { email: 'boss@test.dev', name: 'Test Owner', role: 'owner' };
const manager = { email: 'm@test.dev', name: 'Test Manager' };
let n = 0;

const refresh = () => { invalidateStatuses(); invalidateDeals(); invalidateFleet(); };
const cards = (u) => { refresh(); return dealsOfVehicle(u.id, { now: NOON }).cards.filter((c) => c.kind === 'booking'); };
const isOpen = (c) => ['planned', 'waiting', 'missed'].includes(c?.state);
const car = (plate, brand, model) => saveVehicle({ plate, type: 'scooter', brand, model, status: 'Free' }, 'test');
const reserve = (u, from, to, name, phone, extra = {}) => addStatusEvent(u, { kind: 'reserve', from: day(from), to: day(to), clientName: name, clientPhone: phone, ...extra }, manager, NOON - 3 * DAY);
const say = (text, { quoted = null, at = NOON - 10 * MIN } = {}) => {
  const id = `T632_${++n}`;
  journal.storeMessage({ id, source: 'live', ts: iso(at), author: '66800000044', authorName: 'Test Manager', text, mediaCount: 0, quotedId: quoted });
  return id;
};
const row = (id) => db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(id);
const stateOf = (id) => db.raw.prepare('SELECT state FROM cancel_reports WHERE message_id = ?').get(id)?.state;
const actionsOf = (id) => db.raw.prepare("SELECT * FROM analyst_actions WHERE key LIKE ? ORDER BY id").all(`bookans:msg:${id}%`);
const questionOf = (id) => db.raw.prepare('SELECT * FROM analyst_questions WHERE msg_id = ? ORDER BY id DESC').get(id);
const pass = () => cr.scanCancels(NOON);

test('отмену узнаём с ошибками, пробелами и без букв — по-русски и по-английски; условия и отрицания — не отмена', () => {
  for (const t of ['Booking cancelled', 'Booking canceled', 'booking  cancelled .', 'Boking canceled', 'Bookng canceled', 'Book ing cancelled', 'bookingcancelled', 'Booking canc elled',
    'Booking cancled', 'Booking canceld', 'Booking canseled', 'Booking kanceled', 'BOOKING CANCELLED!!!', '❌ Booking cancelled', 'Cancelled booking', 'Cancel booking', 'Reservation cancelled',
    'The client canceled the booking.', 'Customer cancelled the booking', 'Client canceled booking', 'Бронь отменена', 'Бронь отменили', 'Отмена брони', 'отмена броны', 'Отминена бронь',
    'Клиент отменил бронь', 'клиент отменил  брон', 'бронь отмененна', 'Note! Customer cancelled the booking for R.E Meteor350']) {
    assert.ok(cancelIn(t), `отмена: «${t}»`);
  }
  for (const t of ['If customer cancel the booking, no refund', 'если клиент отменит бронь, предоплату не вернём', 'Booking not cancelled', 'бронь не отменена', 'Free cancellation of booking',
    'When customer cancel the booking we keep the money', 'Was the booking cancelled?', 'Booking', 'New booking', 'Delivery cancelled', 'отметь бронь', 'Booking confirmed']) {
    assert.ok(!cancelIn(t)?.sure, `не отмена: «${t}»`);
  }
});

test('вид отчёта — «отмена», а не бронь', () => {
  const p = parsePlain(`Booking cancelled\n\nHonda Forza 350 #7601\n\nCustomer decided to go to other islands.\nWe didnt refund the booking payment.\nContact\n+66 80 000 7601`, new Date(NOON));
  assert.equal(p.kind, 'cancel');
  assert.equal(p.fields.cancel.sure, true);
  assert.equal(p.plates.find((x) => x.role === 'main')?.plate, '7601');
});

test('«Booking cancelled» с номером и телефоном: снята бронь клиента, новой нет, вопросов нет; причина и предоплата — из сообщения', async () => {
  const u = car('7601', 'Honda', 'Forza 350');
  reserve(u, 2, 9, 'Test Island', '+66 80 000 7601');
  const id = say('Boking canceled\n\nHonda Forza 350 #7601\n\nCustomer decided to go to other islands.\nWe didnt refund the booking payment (20,000 rub).\nContact\n+66 80 000 7601');
  await pass();
  const list = cards(u);
  assert.equal(list.length, 1, 'второй брони не появилось');
  assert.equal(list[0].state, 'cancelled');
  assert.equal(statusHistories().get('7601')?.bookings.length ?? 0, 0, 'машина свободна');
  const [a] = actionsOf(id);
  const d = JSON.parse(a.data);
  assert.equal(d.code, 'refused');
  assert.equal(d.refund, 'kept', '«didnt refund» — предоплата остаётся');
  assert.equal(d.where, 'message');
  assert.equal(questionOf(id), undefined, 'ничего не спрашиваем');
  assert.equal(sent.length, 0, 'в группу не пишем');
  await pass();
  assert.equal(actionsOf(id).length, 1, 'второй проход ничего не делает');
  await analyst.undoAction(a.id, boss);
  assert.ok(isOpen(cards(u)[0]), '«↩ Отменить» — бронь снова в силе');
  await pass();
  assert.ok(isOpen(cards(u)[0]), 'после «↩ Отменить» сам не снимает снова');
});

test('ответ на отчёт о брони: «The client cancelled the booking.»', async () => {
  const u = car('7602', 'Yamaha', 'Xmax 300');
  const b = say(`Booking\n\nYamaha Xmax 300 #7602\nFrom: ${dm(3)}\nTo: ${dm(8)}\nRent: 4000 thb\nContact\n+66 80 000 7602`, { at: NOON - 60 * MIN });
  assert.equal(row(b).kind, 'booking');
  assert.ok(isOpen(cards(u)[0]));
  const id = say('The client cancelled the booking.', { quoted: b });
  await pass();
  assert.equal(stateOf(id), 'done');
  assert.equal(cards(u)[0].state, 'cancelled');
});

test('сообщение об отмене удалили — бронь снова в силе', async () => {
  const u = car('7603', 'Honda', 'PCX 160');
  reserve(u, 1, 4, 'Test Back', '+66 80 000 7603');
  const id = say('Бронь отменена\n#7603');
  await pass();
  assert.equal(cards(u)[0].state, 'cancelled');
  journal.revokeMessage(id);
  await pass();
  assert.ok(isOpen(cards(u)[0]), 'вернулась сама');
});

test('у клиента две брони: один короткий вопрос со списком, по ответу снята названная', async () => {
  const a = car('7604', 'Honda', 'ADV 350');
  const b = car('7605', 'Honda', 'Click 160');
  reserve(a, 2, 5, 'Test Two', '+66 80 000 7604');
  reserve(b, 10, 15, 'Test Two', '+66 80 000 7604');
  const id = say('Booking cancelled\nContact\n+66 80 000 7604');
  await pass();
  assert.equal(stateOf(id), 'ask');
  assert.ok(isOpen(cards(a)[0]) && isOpen(cards(b)[0]), 'пока не ответили — ничего не снято');
  const qq = questionOf(id);
  assert.match(qq.question, /Which booking is cancelled\?\n1\. #760\d .*\n2\. #760\d .*\nReply with the number/);
  assert.doesNotMatch(qq.question, /\+66 80|0007604/, 'телефон целиком не пишем');
  await aq.scanQuestions(NOON);
  const at = questionOf(id);
  assert.equal(at.state, 'asked');
  const second = /\n2\. #(\d+)/.exec(at.question)[1];
  say('2', { quoted: at.sent_id, at: NOON + MIN });
  await aq.scanQuestions(NOON + 2 * MIN);
  assert.equal(questionOf(id).state, 'answered');
  const [gone, left] = second === '7605' ? [b, a] : [a, b];
  assert.equal(cards(gone)[0].state, 'cancelled');
  assert.ok(isOpen(cards(left)[0]));
});

test('«нужно отменить» — ещё не отмена: переспрашиваем; «not cancelled» — бронь остаётся', async () => {
  const u = car('7606', 'Honda', 'NMAX 155');
  reserve(u, 2, 6, 'Test Maybe', '+66 80 000 7606');
  const id = say('we need to cancel this booking\n#7606');
  await pass();
  const qq = questionOf(id);
  assert.match(qq.question, /Is this booking cancelled\?/);
  await aq.scanQuestions(NOON);
  say('no, not cancelled', { quoted: questionOf(id).sent_id, at: NOON + MIN });
  await aq.scanQuestions(NOON + 2 * MIN);
  assert.equal(questionOf(id).state, 'answered');
  assert.ok(isOpen(cards(u)[0]));
});

test('примечание в отчёте о возврате: снята другая бронь этого клиента, возврат остаётся возвратом', async () => {
  const back = car('7607', 'Honda', 'Click 125');
  const next = car('7608', 'Royal Enfield', 'Meteor 350');
  reserve(next, 1, 7, 'Test Wife', '+66 80 000 7607');
  const id = say('Accepted\n\nHonda Click 125 #7607\n\nMileage: 12000\nNote! Customer cancelled the booking for R.E Meteor350 as his wife got a bike.\nContact\n+66 80 000 7607');
  assert.equal(row(id).kind, 'return');
  await pass();
  assert.equal(stateOf(id), 'done');
  assert.equal(cards(next)[0].state, 'cancelled');
  assert.equal(cards(back).length, 0);
});

test('бронь уже отменили в портале — молчим; брони нет совсем — спрашиваем номер или телефон', async () => {
  const u = car('7609', 'Honda', 'Rebel 500');
  const id0 = say('Booking cancelled\nHonda Rebel 500 #7609\nContact\n+66 80 000 7699');
  await pass();
  assert.match(questionOf(id0).question, /Which booking is cancelled\?\nPlease send the plate number or the client's phone\./);
  reserve(u, 3, 6, 'Test Done', '+66 80 000 7609');
  const first = say('Booking cancelled\n#7609', { at: NOON - 9 * MIN });
  await pass();
  assert.equal(stateOf(first), 'done');
  const second = say('Client canceled booking\nHonda Rebel 500 #7609', { at: NOON - 8 * MIN });
  await pass();
  assert.equal(stateOf(second), 'already');
  assert.equal(questionOf(second), undefined);
});

test('бронь без номера машины: отмена убирает и её', async () => {
  const b = say(`Booking\n\nHonda Forza 300\nFrom: ${dm(4)}\nTo: ${dm(9)}\nContact\n+66 80 000 7610`, { at: NOON - 50 * MIN });
  const id = say('Booking cancelled\nContact\n+66 80 000 7610');
  await pass();
  assert.equal(stateOf(id), 'done');
  assert.equal(row(b).status, 'ignored');
  await analyst.undoAction(actionsOf(id)[0].id, boss);
  assert.notEqual(row(b).status, 'ignored', '«↩ Отменить» возвращает отчёт');
});

test('бронь без дат: машину не занимает и не «ждёт выдачи», бот спросит только даты; выдали клиенту — выполнена', () => {
  const u = car('7611', 'Honda', 'Lead 125');
  const b = say('Booking\n\nHonda Lead 125 #7611\nContact\n+66 80 000 7611');
  const [c] = cards(u);
  assert.equal(c.noDates, true);
  assert.equal(c.state, 'planned');
  assert.equal(statusHistories().get('7611').bookings.length, 0, 'машина свободна');
  assert.ok(!c.problems.some((p) => ['overlap', 'not_issued', 'missed'].includes(p.code)));
  assert.deepEqual(aq.missingOf('booking', JSON.parse(row(b).data), row(b).text), ['dates']);
  say(`Rented\n\nHonda Lead 125 #7611\nReturn: ${dm(5)}\nRent: 2000 thb\nDeposit: 3000 thb\nContact\n+66 80 000 7611`, { at: NOON - 5 * MIN });
  assert.equal(cards(u)[0].state, 'issued');
});

test('на просьбу дописать даты ответили «Booking cancelled»: вопрос закрыт, брони нет', async () => {
  const u = car('7612', 'Honda', 'Wave 125');
  const b = say('Booking\n\nHonda Wave 125 #7612\nContact\n+66 80 000 7612', { at: NOON - 30 * MIN });
  await aq.scanQuestions(NOON);
  const qq = questionOf(b);
  assert.equal(qq.state, 'asked');
  say('Booking cancelled', { quoted: qq.sent_id, at: NOON + MIN });
  await aq.scanQuestions(NOON + 2 * MIN);
  assert.equal(questionOf(b).state, 'answered');
  assert.equal(cards(u)[0].state, 'cancelled');
});

test('ответ на вопрос «какая бронь?» — чистый разбор', () => {
  const o = [{ ref: 'a', plates: ['7604'], phones: [] }, { ref: 'b', plates: ['7605'], phones: [] }];
  assert.deepEqual(cr.readCancelAnswer(o, '1'), { pick: ['a'] });
  assert.deepEqual(cr.readCancelAnswer(o, '1 and 2'), { pick: ['a', 'b'] });
  assert.deepEqual(cr.readCancelAnswer(o, 'both'), { pick: ['a', 'b'] });
  assert.deepEqual(cr.readCancelAnswer(o, '#7605'), { pick: ['b'] });
  assert.deepEqual(cr.readCancelAnswer(o, 'none'), { no: true });
  assert.deepEqual(cr.readCancelAnswer(o, 'hmm'), {});
  assert.deepEqual(cr.readCancelAnswer([o[0]], 'yes'), { pick: ['a'] });
  assert.deepEqual(cr.readCancelAnswer([o[0]], 'Да, отменили'), { pick: ['a'] });
  assert.deepEqual(cr.readCancelAnswer([o[0]], 'no'), { no: true });
});

test('«Система этого ещё не умеет»: другое событие — не бронь, вопрос словами, случай в «Обучении»', async () => {
  const { checkObserver } = await import('../src/analystObserver.js');
  const { obsQuestion, obsOptions } = await import('../src/groupReader.js');
  const id = say(`Booking helmet left\nHonda Lead 125 #7611\nFrom: ${dm(6)}\nTo: ${dm(7)}\nContact\n+66 80 000 7613`);
  let got = null;
  const item = { id: 'M1', verdict: 'fix', kind: 'other', event: 'client left the helmet at the hotel', plate: '7611', action: 'none', confidence: 70, why: 'Это не бронь' };
  await checkObserver({ now: NOON, ids: [id], ask: async () => [item], propose: async (p) => { got = p; return 'asked'; }, askNow: async () => {} });
  assert.deepEqual(got.data.diff, ['kind']);
  assert.equal(got.data.fix.kind, 'note');
  assert.match(obsQuestion(got.data), /#7611: what happened here\?$/);
  assert.deepEqual(obsOptions(got.data).map((x) => x.label), ['client left the helmet at the hotel', 'a new booking']);
  assert.equal(newEvents().find((e) => e.messageId === id)?.event, 'client left the helmet at the hotel');
});

test('разовая правка 9546: лишняя бронь убрана, настоящая снята, все вопросы закрыты молча; предоплата из кассы Автопроката не спрашивается', async () => {
  const { cancelBooking9546On636 } = await import('../src/oneOffFixes.js');
  const { prepaidInCashbook } = await import('../src/wsImport.js');
  const before = sent.length;
  const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
  const ID = 'AC6D7095B595317D51013EC94715188D';
  const u = car('9546', 'Harley-Davidson', 'Sportster 1250');
  reserve(u, 1, 9, 'Test Island', '+66 80 000 9546');
  journal.storeMessage({ id: ID, source: 'live', ts: iso(NOON - 5 * MIN), author: '66800000044', authorName: 'Test Manager', mediaCount: 0,
    text: 'Booking cancelled\n\nH.D Sportster1250 #9546\n\nCustomer decided to go to other islands.\nWe didnt refund the booking payment (20,000 rub).\nContact\n+66 80 000 9546' });
  // Так отчёт записали до правила: вторая бронь на сегодня
  run("UPDATE wa_messages SET kind = 'booking', data = json_remove(data, '$.fields.cancel') WHERE id = ?", ID);
  assert.equal(cards(u).length, 2, 'как было: две брони');
  run(`INSERT INTO fin_cashbook (ts, client, purpose, account, vehicle, plate, income, expense) VALUES (?, 'x', 'Предоплата за заявку/бронь', 'Test RUB', 'HD', '9546', 7400, 0)`, iso(NOON - 40 * DAY));
  const hyp = (key, data) => Number(run("INSERT INTO analyst_hypotheses (at, key, rule, kind, target, data, confidence, state) VALUES (?, ?, 'x', 'x', 'x', ?, 80, 'open')", iso(NOON), key, JSON.stringify(data)).lastInsertRowid);
  const paid = hyp('wsprepay:3', { plate: '9546', amount: 7400 });
  const other = hyp('wsprepay:4', { plate: '7601', amount: 5000 });
  const obs = hyp(`obs:${ID}`, { messageId: ID });
  const ask = (key, deal) => run("INSERT INTO analyst_questions (at, key, deal, plate, fresh, question, state, data) VALUES (?, ?, ?, '9546', 0, '?', 'asked', '{}')", iso(NOON), key, deal);
  ask(`hyp:${obs}:1`, `hyp:${obs}`);
  ask(`hyp:${paid}:1`, `hyp:${paid}`);
  ask(`hyp:${other}:1`, `hyp:${other}`);
  ask('notissued:9546:2026-12-22', 'car:9546');

  await cancelBooking9546On636(NOON);
  const list = cards(u);
  assert.deepEqual(list.map((c) => c.state), ['cancelled'], 'одна бронь — и та снята');
  assert.equal(row(ID).kind, 'cancel');
  const state = (key) => db.raw.prepare('SELECT state FROM analyst_questions WHERE key = ?').get(key).state;
  assert.deepEqual([`hyp:${obs}:1`, `hyp:${paid}:1`, 'notissued:9546:2026-12-22'].map(state), ['gone', 'gone', 'gone']);
  assert.equal(state(`hyp:${other}:1`), 'asked', 'предоплаты, которой в кассе нет, вопрос не касается');
  assert.equal(sent.length, before, 'в группу ничего не ушло');
  await pass();
  assert.equal(actionsOf(ID).length, 1);
  assert.ok(prepaidInCashbook({ plate: '9546', amount: 7400 }));
  assert.equal(prepaidInCashbook({ plate: '9546', amount: 7500 }), null);
  assert.equal(prepaidInCashbook({ plate: '7601', amount: 7400 }), null);
});

// Решение владельца 02.01: «Return predeposit: 5.000 ₽» ответом на бронь — это отмена (бронь 6391 осталась висеть)
test('«Return predeposit» ответом на бронь: бронь снята, предоплату вернули; с опечатками, по-русски и по-тайски', async () => {
  for (const [i, text] of ['Return predeposit: 5.000 ₽', 'Retrun predeposite 5000 rub', 'Вернули предаплату 5 000 ₽', 'คืนเงินจอง 2000'].entries()) {
    const plate = `769${i}`;
    const u = car(plate, 'Honda', `ADV 69${i}`);
    const rep = say(`Booking\nHonda ADV 69${i} #${plate}\nFrom: ${dm(2)}\nTo: ${dm(6)}\nPrepayment: 5000 rub\n\nContact: +66 80 000 769${i}`, { at: NOON - 60 * MIN });
    assert.ok(isOpen(cards(u)[0]), text);
    const id = say(text, { quoted: rep });
    await pass();
    assert.equal(cards(u)[0].state, 'cancelled', text);
    assert.equal(JSON.parse(actionsOf(id)[0].data).refund, 'returned', text);
    assert.equal(questionOf(id), undefined, 'ничего не спрашиваем');
  }
});

test('возврат залога, «не вернули», слова без ответа на бронь и выданная техника — бронь не трогаем', async () => {
  const u = car('7697', 'Honda', 'ADV 697');
  const rep = say(`Booking\nHonda ADV 697 #7697\nFrom: ${dm(2)}\nTo: ${dm(6)}\n\nContact: +66 80 000 7697`, { at: NOON - 60 * MIN });
  for (const text of ['Return deposit: 5000', "We didn't return predeposit", 'Should we return predeposit?', 'If he cancels, return predeposit']) say(text, { quoted: rep });
  say('Return predeposit: 5000');
  await pass();
  assert.ok(isOpen(cards(u)[0]));
  // Ответили на отчёт о брони, которую уже выдали
  car('7698', 'Honda', 'ADV 698');
  const was = say(`Booking\nHonda ADV 698 #7698\nFrom: ${dm(-1)}\nTo: ${dm(6)}\n\nContact: +66 80 000 7698`, { at: NOON - 2 * DAY });
  say(`Rented\nHonda ADV 698 #7698\nFrom: ${dm(-1)}\nTo: ${dm(6)}\nRent: 5000\n\nContact: +66 80 000 7698`, { at: NOON - DAY });
  const id = say('Return predeposit: 5000', { quoted: was });
  await pass();
  refresh();
  assert.ok(statusHistories().get('7698').rent, 'аренда идёт');
  assert.equal(questionOf(id), undefined);
});
