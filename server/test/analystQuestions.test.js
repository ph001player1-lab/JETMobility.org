// 🔎 Аналитик ⑦ — вопросы в рабочей группе: чего не хватает в отчёте, «Please add: …» ответом на отчёт,
// ответ дописывается в отчёт, до 4 уточнений и заявка админу, свежее — сразу, прошлые сделки — раз в 2 часа, пробный режим,
// старое дело (просрочка) — «returned» вносит возврат. Данные выдуманные.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();
// Бот WhatsApp — заглушка: запоминаем, что ушло в группу
const sent = [];
let wid = 0;   // номера сообщений бота — разные во всех тестах
const stub = http.createServer((rq, rs) => {
  let raw = '';
  rq.on('data', (c) => { raw += c; });
  rq.on('end', () => {
    const id = `w${++wid}`;
    if (rq.url === '/send') sent.push({ ...JSON.parse(raw || '{}'), id });
    rs.writeHead(200, { 'Content-Type': 'application/json' });
    rs.end(JSON.stringify({ id }));
  });
});
await new Promise((ok) => stub.listen(0, '127.0.0.1', ok));
process.env.INTERNAL_SECRET = 'test';
process.env.WABOT_URL = `http://127.0.0.1:${stub.address().port}`;
after(() => stub.close());

const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const journal = await import('../src/journal/journal.js');
const aq = await import('../src/analystQuestions.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { addStatusEvent, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { getPortalSnapshot, invalidateFleet } = await import('../src/fleet.js');
const { todayIso } = await import('../src/dates.js');
const { dashboardTranslator } = await import('../src/dashboardTexts.js');

db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: '111@g.us', financeGroup: '222@g.us' }));
const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const iso = (ms) => new Date(ms).toISOString();
const MIN = 60e3;
// «Сейчас» — сегодня 12:00 по Бангкоку (рабочее время)
const NOON = Date.parse(`${todayIso()}T12:00:00+07:00`);
let n = 0;
const report = (text, ms, author = '66800000031') => {
  const id = `T292_${++n}`;
  journal.storeMessage({ id, source: 'live', ts: iso(ms), author, authorName: 'Test Writer', text, mediaCount: 0 });
  return id;
};
const reply = (quotedId, text, ms) => {
  const id = `T292r_${++n}`;
  journal.storeMessage({ id, source: 'live', ts: iso(ms), author: '66800000031', authorName: 'Test Writer', text, mediaCount: 0, quotedId });
  return id;
};
const rows = () => db.raw.prepare('SELECT * FROM analyst_questions ORDER BY id').all();
const reset = () => {
  run('DELETE FROM analyst_questions');
  db.setSetting('analyst.q_last', '');
  db.setSetting('analyst.dry', '0');
  sent.length = 0;
};

test('чего не хватает: выдача без залога и телефона, «no deposit» — залог не спрашиваем', () => {
  const data = (fields, plate = '9701') => ({ plates: plate ? [{ plate, role: 'main', model: 'Test' }] : [], fields });
  assert.deepEqual(aq.missingOf('issue', data({ to: '2026-12-20', money: [{ key: 'rent', amounts: [] }] })), ['contact', 'deposit']);
  assert.deepEqual(aq.missingOf('issue', data({ to: '2026-12-20', contact: '+66 80 000 0000', money: [{ key: 'rent' }] }), 'RENT\nno deposit'), []);
  // Бронь — всегда на конкретную машину (решение владельца 22.12): без госномера — спросить, какая машина
  assert.deepEqual(aq.missingOf('booking', data({ from: '2026-12-20' }, null)), ['plate', 'dates', 'contact']);
  assert.deepEqual(aq.missingOf('booking', data({ from: '2026-12-20', to: '2026-12-24', contact: '+66 80 000 0000' })), []);
  assert.deepEqual(aq.missingOf('return', data({}, null)), ['plate']);
  assert.deepEqual(aq.missingOf('extension', data({ days: 3 })), []);
});

test('бронь «X2 …»: нужны два госномера, одного мало', () => {
  const data = (plates, model) => ({ plates: plates.map((plate) => ({ plate, role: 'main', model: 'Test' })), fields: { from: '2026-12-20', to: '2026-12-24', contact: '+66 80 000 0000', model } });
  assert.equal(aq.qtyOf({ model: 'X2 Honda ADV350' }), 2);
  assert.equal(aq.qtyOf({ model: '2x Honda ADV350' }), 2);
  assert.equal(aq.qtyOf({ model: 'Honda ADV350' }), 1);
  assert.deepEqual(aq.missingOf('booking', data(['9701'], 'X2 Honda ADV350')), ['plate']);
  assert.deepEqual(aq.missingOf('booking', data(['9701', '9702'], 'X2 Honda ADV350')), []);
});

test('модель из отчёта без госномера → машины парка: цвет первым, только марка — если модель одна', async () => {
  const { unitsLike } = await import('../src/fleet.js');
  const units = [
    { plate: '9701', model: 'Honda ADV 350', wsName: 'HONDA ADV 350 White' },
    { plate: '9702', model: 'Honda ADV 350', wsName: 'HONDA ADV 350 Black' },
    { plate: '9703', model: 'Honda X-ADV 750', wsName: 'HONDA X-ADV' },
    { plate: '9704', model: 'Haval Jolion', wsName: 'HAVAL JOLION' },
    { plate: '9705', model: 'Harley-Davidson Sportster', wsName: 'HD' },
    { plate: '9706', model: 'Honda PCX 160', wsName: 'PCX' }
  ];
  const plates = (text) => unitsLike(text, units).map((u) => u.plate);
  assert.deepEqual(plates('Honda ADV350 (black)'), ['9702', '9701']);
  assert.deepEqual(plates('X2 Honda ADV350'), ['9701', '9702']);
  assert.deepEqual(plates('XADV 750'), ['9703']);
  assert.deepEqual(plates('Haval Jolion Ultra'), ['9704']);
  assert.deepEqual(plates('Harley'), ['9705']);
  assert.deepEqual(plates('Honda'), []); // у марки несколько моделей — не угадываем
  assert.deepEqual(plates('Yamaha Nmax 155'), []);
});

test('ответ своими словами: правила понимают «returned», «extended to», «issued», «cancelled», «yes» / «no»', () => {
  const at = Date.parse('2026-12-13T12:00:00+07:00');
  assert.deepEqual(aq.ruleAnswer('overdue', 'returned this morning', at), { action: 'returned', date: null });
  assert.deepEqual(aq.ruleAnswer('overdue', 'extended to 20.12', at), { action: 'extended', date: '2026-12-20' });
  assert.deepEqual(aq.ruleAnswer('overdue', 'extended to 05.01', at), { action: 'extended', date: '2027-01-05' }, 'январь — следующий год');
  assert.equal(aq.ruleAnswer('overdue', 'I will check', at), null);
  assert.deepEqual(aq.ruleAnswer('notissued', 'issued at 5pm', at), { action: 'issued', date: null });
  assert.deepEqual(aq.ruleAnswer('notissued', 'client cancelled', at), { action: 'cancelled', date: null });
  assert.deepEqual(aq.ruleAnswer('notissued', 'new date 18.12', at), { action: 'new_date', date: '2026-12-18' });
  assert.deepEqual(aq.ruleAnswer('wsext', 'Yes', at), { action: 'yes', date: null });
  assert.deepEqual(aq.ruleAnswer('wsext', 'no, not extended', at), { action: 'no', date: null });
});

test('свежий отчёт без даты возврата и телефона: вопрос ответом на отчёт, ответ дописан в отчёт', async () => {
  reset();
  const id = report('RENT\n\nHonda ADV 350 #9702\n\nDate: 13.12.26\nRent: 9000 THB\nDeposit: 5000 THB', NOON - 5 * MIN);
  await aq.scanQuestions(NOON);
  assert.equal(sent.length, 1, 'один вопрос');
  assert.equal(sent[0].to, '111@g.us');
  assert.match(sent[0].text, /Please add to this report: return date \(To: DD\.MM\), client phone or nick/);
  assert.match(sent[0].text, /\[portal #an\d+\]$/);
  assert.equal(sent[0].quoted.id, id, 'ответом на отчёт');
  assert.equal(rows()[0].state, 'asked');
  // Ответ своими словами (ответом на вопрос бота)
  reply(sent[0].id, 'To: 20.12.26\nContact: +66 80 000 0002', NOON + 3 * MIN);
  await aq.scanQuestions(NOON + 4 * MIN);
  const row = rows()[0];
  assert.equal(row.state, 'answered');
  const msg = db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(id);
  const data = JSON.parse(msg.data);
  assert.equal(data.fields.to, '2026-12-20');
  assert.equal(data.fields.contact, '+66 80 000 0002');
  assert.match(msg.text, /^RENT/, 'текст отчёта не меняется');
  assert.equal(msg.edited_by, 'ai:analyst');
  assert.equal(sent.length, 1, 'больше не спрашивает');
  // Правка отчёта в WhatsApp — дописанное Аналитиком остаётся
  assert.equal(journal.editMessage(id, 'RENT\n\nHonda ADV 350 #9702\n\nDate: 13.12.26\nRent: 9500 THB\nDeposit: 5000 THB'), true);
  const after2 = JSON.parse(db.raw.prepare('SELECT data FROM wa_messages WHERE id = ?').get(id).data);
  assert.equal(after2.fields.to, '2026-12-20');
  assert.equal(after2.fields.money.find((m) => m.key === 'rent').amounts[0].amount, 9500);
});

test('#191: телефон под «Note!» — не спрашивает; ответ номером засчитан, «уже есть» — перечитывает отчёт', async () => {
  reset();
  const NOTE = 'Booking\nHonda Rebel500 #9705\n\nFrom: 23.12.26\nTo: 22.01.27\n1 month\n\nRent: 24,000 thb\nDeposit: 200 usd\n\nNote!\nCustomer will come pick up the bike today or tomorrow.';
  const fieldsOf = (id) => JSON.parse(db.raw.prepare('SELECT data FROM wa_messages WHERE id = ?').get(id).data).fields;
  // Контакт под заметкой — это контакт, вопроса нет
  const a = report(`${NOTE}\n\nContact\n+7 900 000-00-05`, NOON - 5 * MIN);
  assert.equal(fieldsOf(a).contact, '+7 900 000-00-05');
  assert.deepEqual(fieldsOf(a).notes, ['Customer will come pick up the bike today or tomorrow.']);
  await aq.scanQuestions(NOON);
  assert.equal(sent.length, 0, 'телефон в отчёте есть — не спрашивает');
  // Отчёт кончается заметкой, контакта нет — ответ одним номером засчитан
  const b = report(NOTE.replace('9705', '9706'), NOON - 4 * MIN);
  await aq.scanQuestions(NOON + 1 * MIN);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /client phone or nick/);
  reply(sent[0].id, 'its 8 900 000 00 06', NOON + 2 * MIN);
  await aq.scanQuestions(NOON + 3 * MIN);
  assert.equal(fieldsOf(b).contact, '8 900 000 00 06');
  assert.equal(rows().at(-1).state, 'answered');
  assert.equal(sent.length, 1, 'больше не спрашивает');
  // «Уже есть»: телефон в отчёте записан непривычно — бот находит его сам
  const c = report(`${NOTE.replace('9705', '9707')}\nclient number 8 900 000 00 07 (Ivan)`, NOON - 3 * MIN);
  await aq.scanQuestions(NOON + 4 * MIN);
  assert.equal(sent.length, 2);
  reply(sent[1].id, 'Client contact number is already attached', NOON + 5 * MIN);
  await aq.scanQuestions(NOON + 6 * MIN);
  assert.equal(fieldsOf(c).contact, '8 900 000 00 07');
  assert.equal(sent.length, 2);
  // «Уже есть», а телефона нет — говорит, что перечитал и не нашёл, а не «не понял»
  const d = report(NOTE.replace('9705', '9708'), NOON - 2 * MIN);
  await aq.scanQuestions(NOON + 7 * MIN);
  reply(sent[2].id, 'already in the report', NOON + 8 * MIN);
  await aq.scanQuestions(NOON + 9 * MIN);
  assert.match(sent[3].text, /read the report again but can't find it[\s\S]*Contact: \+66/);
  // Отчёт дополнили сами (исправили в группе) — вопрос закрыт, напоминаний нет
  journal.editMessage(d, `${NOTE.replace('9705', '9708')}\nContact: @test_nick`);
  await aq.scanQuestions(NOON + 10 * MIN);
  assert.equal(rows().at(-1).state, 'gone');
  assert.equal(sent.length, 4);
});

test('контакт в ответе: телефон и ник в любом виде; суммы и отметки сотрудников — не контакт', async () => {
  const { contactIn } = await import('../src/journal/parse.js');
  const yes = { '+7 900 000-00-05': '+7 900 000-00-05', 'it is +66 (80) 000 0002, Ivan': '+66 (80) 000 0002', '89000000005': '89000000005', '080-000-0002': '080-000-0002',
    '@test_nick': '@test_nick', 'tg: @test_nick': '@test_nick', 'https://t.me/test_nick': '@test_nick', 'Client telegram @test_nick (telegram)': '@test_nick' };
  for (const [text, want] of Object.entries(yes)) assert.equal(contactIn(text), want, text);
  for (const text of ['5000 3000 1000', 'Rent 24,000 thb', '@66800000031 pls check', '@Alex please send it', 'From 20.12.26 to 25.12.26', 'ok will do', '#9705', '']) assert.equal(contactIn(text), null, text);
});

test('4 непонятных ответа — заявка админу со всей перепиской; следующее уточнение — сразу, без перерыва', async () => {
  reset();
  const access = await import('../src/access.js');
  access.saveStaff({ name: 'Test Boss', email: 'boss292@test.dev', roleId: 'admin', active: true }, 'test', { isAdminEmail: () => false });
  const id = report('Booking\n\nToyota C-HR\n\nDate: 15.12.26\nReturn: 18.12.26', NOON - 2 * MIN);
  await aq.scanQuestions(NOON);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /client phone or nick/);
  for (let i = 1; i <= 4; i += 1) {
    reply(sent[i - 1].id, 'ok will do', NOON + i * MIN);
    await aq.scanQuestions(NOON + i * MIN + 30e3);
    if (i < 4) {
      assert.equal(sent.length, i + 1, `уточнение ${i + 1} — сразу`);
      // Фразы разные: просто «не понял», потом с примером, потом — «передам админу»
      assert.match(sent[i].text, [/Sorry, I didn't get it/, /still can't read it[\s\S]*Contact: \+66/, /pass it to the admin/][i - 1]);
      assert.deepEqual(sent[i].quoted, { id: sent[i - 1].id, fromMe: true, text: '' }, 'ответом на свой прошлый вопрос');
    }
  }
  assert.equal(sent.length, 4, 'не больше 4 вопросов');
  const row = rows()[0];
  assert.equal(row.state, 'escalated');
  const task = db.raw.prepare('SELECT * FROM internal_requests ORDER BY id DESC LIMIT 1').get();
  assert.match(task.title, /Не смог уточнить отчёт группы/);
  assert.match(task.details, /телефон или ник клиента/);
  assert.match(task.details, /Вопрос 4/);
  assert.equal(task.created_by_email, 'ai:analyst');
  assert.ok(db.raw.prepare('SELECT id FROM wa_messages WHERE id = ?').get(id));
});

test('два свежих отчёта сразу: оба уточняет сразу, без перерыва; пробный режим — только очередь', async () => {
  reset();
  const a = report('RENT\n\nYamaha NMAX #9703\n\nDate: 13.12.26\nReturn: 16.12.26\nRent: 3000 THB\nDeposit: 3000 THB', NOON - 1 * MIN);
  const b = report('RENT\n\nYamaha NMAX #9704\n\nDate: 13.12.26\nReturn: 16.12.26\nRent: 3000 THB\nDeposit: 3000 THB', NOON - 1 * MIN);
  await aq.scanQuestions(NOON);
  const on = (id) => sent.filter((x) => x.quoted?.id === id).length;
  assert.equal(on(a) + on(b), 2, 'свежие отчёты — оба сразу');
  assert.equal(db.getSetting('analyst.q_last') || '', '', 'уточнение свежего отчёта не начинает перерыв для старых дел');

  reset();
  db.setSetting('analyst.dry', '1');
  report('RENT\n\nYamaha NMAX #9705\n\nDate: 13.12.26\nReturn: 16.12.26\nRent: 3000 THB\nDeposit: 3000 THB', NOON - 1 * MIN);
  await aq.scanQuestions(NOON);
  assert.equal(sent.length, 0, 'пробный режим — в группу не пишет');
  assert.equal(rows()[0].state, 'queued');
  const view = aq.questionsView().questions;
  assert.equal(view.on, true);
  assert.equal(view.list[0].state, 'queued');
  assert.doesNotMatch(view.list[0].text, /\[portal/);
});

test('после 19:00 свежий отчёт уточняет сразу; отчёт старше 2 часов — не спрашивает', async () => {
  reset();
  const evening = Date.parse(`${todayIso()}T20:00:00+07:00`);
  const fresh = report('RENT\n\nYamaha NMAX #9706\n\nDate: 13.12.26\nReturn: 16.12.26\nRent: 3000 THB\nDeposit: 3000 THB', evening - MIN);
  const old = report('RENT\n\nYamaha NMAX #9708\n\nDate: 13.12.26\nReturn: 16.12.26\nRent: 3000 THB\nDeposit: 3000 THB', evening - 125 * MIN);
  await aq.scanQuestions(evening);
  assert.equal(sent.filter((x) => x.quoted?.id === fresh).length, 1, 'сотрудник только что написал — уточнить сразу, и вечером тоже');
  assert.equal(sent.filter((x) => x.quoted?.id === old).length, 0, 'отчёту больше 2 часов — уже не спрашивает');
  assert.ok(sent.every((x) => x.quoted?.id === fresh), 'после 19:00 о прошлых сделках не спрашивает');
});

test('просрочка: «Returned?» → «returned» вносит возврат от имени Аналитика; непонятный ответ — строка в ⚠', async () => {
  reset();
  // Бронь 9707 из отчёта прошлого теста: иначе раньше спросит «выдана?» (один вопрос на машину)
  run('DELETE FROM wa_message_plates'); run('DELETE FROM wa_messages');
  const unit = saveVehicle({ plate: '9707', model: 'Test Scooter', type: 'scooter', status: 'Free' }, 'test');
  const yesterday = todayIso(new Date(Date.now() - 86400e3));
  addStatusEvent(unit, { kind: 'rent', to: yesterday }, { email: 'm@test.dev', name: 'Test Manager' }, Date.now() - 3 * 86400e3);
  invalidateStatuses();
  invalidateFleet();
  const car = (await getPortalSnapshot()).cars.find((c) => c.plate === '9707');
  assert.equal(car.overdue, true);
  // 15:00 — свежих отчётов прошлых тестов уже нет (старше 2 часов)
  const T = NOON + 3 * 3600e3;
  await aq.scanQuestions(T);
  const q1 = sent.find((s) => /9707/.test(s.text));
  assert.ok(q1, 'вопрос про просрочку');
  assert.match(q1.text, /rent ended .*Returned\?/s);
  reply(q1.id, 'returned', T + 2 * MIN);
  await aq.scanQuestions(T + 3 * MIN);
  const row = rows().find((r) => r.plate === '9707');
  assert.equal(row.state, 'answered');
  invalidateStatuses();
  invalidateFleet();
  const ev = db.raw.prepare("SELECT * FROM vehicle_events WHERE plate = '9707' ORDER BY id DESC LIMIT 1").get();
  assert.equal(ev.kind, 'free');
  assert.equal(ev.by_email, 'ai:analyst');
  assert.equal((await getPortalSnapshot()).cars.find((c) => c.plate === '9707').overdue, false);

  // Непонятный ответ на другое дело — ⚠ «Аналитик не понял ответ»
  run("UPDATE analyst_questions SET state = 'unclear', answer = 'maybe tomorrow' WHERE id = ?", row.id);
  const tx = dashboardTranslator('ru');
  const p = aq.questionProblems(tx).find((x) => x.code === 'analyst_unclear');
  assert.ok(p);
  assert.equal(p.dept, 'sales');
  assert.match(p.detail, /maybe tomorrow/);
});

test('«Выдана?» — один вопрос на второй день в 12:00 (решение 25.12)', async () => {
  reset();
  db.setSetting('analyst.dry', '1');
  const by = { email: 'm@test.dev', name: 'Test Manager' };
  const today = todayIso();
  const yesterday = todayIso(new Date(NOON - 86400e3));
  const before = todayIso(new Date(NOON - 2 * 86400e3));
  const tomorrow = todayIso(new Date(NOON + 86400e3));
  const a = saveVehicle({ plate: '9708', model: 'Test Scooter', type: 'scooter', status: 'Free' }, 'test');
  const b = saveVehicle({ plate: '9709', model: 'Test Scooter', type: 'scooter', status: 'Free' }, 'test');
  addStatusEvent(a, { kind: 'reserve', from: yesterday, to: tomorrow }, by, NOON - 4 * 86400e3);
  addStatusEvent(b, { kind: 'reserve', from: before, to: tomorrow }, by, NOON - 4 * 86400e3);
  invalidateStatuses();
  invalidateFleet();
  const keys = () => rows().map((r) => r.key);
  // Бронь с позавчера: до 12:00 — нет, после — в очереди; бронь со вчера — не спрашиваем и вечером
  await aq.scanQuestions(Date.parse(`${today}T11:00:00+07:00`));
  assert.ok(!keys().some((k) => k.startsWith('notissued:')), 'до 12:00 второго дня — нет');
  await aq.scanQuestions(Date.parse(`${today}T12:30:00+07:00`));
  assert.ok(keys().some((k) => k.startsWith('notissued:9709')), 'с 12:00 второго дня — спрашиваем');
  await aq.scanQuestions(Date.parse(`${today}T18:30:00+07:00`));
  assert.ok(!keys().some((k) => k.startsWith('notissued:9708')), 'бронь со вчера — сегодня не спрашиваем');
  assert.equal(aq.nextDayNoon('2026-12-12'), Date.parse('2026-12-13T12:00:00+07:00'));
  db.setSetting('analyst.dry', '0');
});

test('ответ из портала: дописать отчёт, «Вернули», налог датой, «Больше не спрашивать»; ответ — от имени отвечающего', async () => {
  reset();
  const boss = { email: 'boss@test.dev', name: 'Test Owner', role: 'owner' };
  const { getVehicle } = await import('../src/fleetStore.js');
  // 1. Свежий отчёт без даты возврата и контакта: сначала только дата — вопрос остаётся, затем контакт — закрыт
  const id = report('RENT\n\nHonda ADV 350 #9711\n\nDate: 13.12.26\nRent: 9000 THB\nDeposit: 5000 THB', NOON - 5 * MIN);
  await aq.scanQuestions(NOON);
  const qf = rows().find((r) => r.msg_id === id);
  assert.equal(qf.state, 'asked');
  const part = await aq.answerInPortal(qf.id, { action: 'text', text: 'To: 20.12.26' }, boss, NOON + MIN);
  assert.deepEqual(part.missing, ['contact'], 'не хватает только контакта');
  assert.equal(rows().find((r) => r.id === qf.id).state, 'asked');
  const full = await aq.answerInPortal(qf.id, { action: 'text', text: 'Contact: +66 80 000 0004' }, boss, NOON + 2 * MIN);
  assert.equal(full.state, 'answered');
  const msg = JSON.parse(db.raw.prepare('SELECT data FROM wa_messages WHERE id = ?').get(id).data);
  assert.equal(msg.fields.to, '2026-12-20');
  assert.equal(msg.fields.contact, '+66 80 000 0004');
  const view = aq.questionsView().questions.list.find((x) => x.id === qf.id);
  assert.equal(view.kind, 'fresh');
  assert.equal(view.answers.length, 2);
  assert.equal(view.answers[1].portal, true);
  assert.equal(view.answers[1].by, 'Test Owner');
  assert.match(view.report.text, /^RENT/);
  await assert.rejects(aq.answerInPortal(qf.id, { action: 'text', text: 'x' }, boss), (e) => e.status === 409 && e.message === 'not_open');

  // 2. Просрочка: «Вернули» из портала — статус «свободна» от имени отвечающего, не Аналитика
  const unit = saveVehicle({ plate: '9712', model: 'Test Scooter', type: 'scooter', status: 'Free' }, 'test');
  addStatusEvent(unit, { kind: 'rent', to: todayIso(new Date(Date.now() - 86400e3)) }, { email: 'm@test.dev', name: 'Test Manager' }, Date.now() - 3 * 86400e3);
  invalidateStatuses();
  invalidateFleet();
  await aq.scanQuestions(NOON + 3 * 3600e3);
  const qo = rows().find((r) => r.plate === '9712');
  assert.ok(qo, 'вопрос о просрочке');
  await assert.rejects(aq.answerInPortal(qo.id, { action: 'extended' }, boss), (e) => e.status === 400 && e.message === 'date_required');
  await assert.rejects(aq.answerInPortal(qo.id, { action: 'yes' }, boss), (e) => e.status === 400 && e.message === 'bad_action');
  const ret = await aq.answerInPortal(qo.id, { action: 'returned' }, boss);
  assert.equal(ret.state, 'answered');
  const ev = db.raw.prepare("SELECT * FROM vehicle_events WHERE plate = '9712' ORDER BY id DESC LIMIT 1").get();
  assert.equal(ev.kind, 'free');
  assert.equal(ev.by_email, 'boss@test.dev');
  assert.match(ev.note, /answer in the portal/);

  // 3. Налог: новый срок из портала — в карточку машины
  const car = saveVehicle({ plate: '9713', model: 'Test Car', type: 'car', status: 'Free' }, 'test');
  run(`INSERT INTO analyst_questions (at, key, deal, msg_id, plate, fresh, question, state, data) VALUES (?, 'tax:9713:t', 'car:9713', NULL, '9713', 0, 'tax?', 'asked', ?)`,
    iso(NOON), JSON.stringify({ kind: 'tax', what: 'Test Car #9713', plate: '9713', vehicleId: car.id, until: '2026-12-20', days: 7 }));
  const qt = rows().find((r) => r.key === 'tax:9713:t');
  await assert.rejects(aq.answerInPortal(qt.id, { action: 'date', date: '20.12.2027' }, boss), (e) => e.message === 'date_required');
  assert.equal((await aq.answerInPortal(qt.id, { action: 'date', date: '2027-12-20' }, boss)).state, 'answered');
  assert.equal(getVehicle(car.id).taxUntil, '2027-12-20');

  // 4. «Больше не спрашивать» — вопрос снят, в списке его нет
  run(`INSERT INTO analyst_questions (at, key, deal, msg_id, plate, fresh, question, state, data) VALUES (?, 'wsext:9713:x', 'car:9713', NULL, '9713', 0, 'ws?', 'queued', ?)`,
    iso(NOON), JSON.stringify({ kind: 'wsext', what: 'Test Car #9713', plate: '9713', wsUntil: '2026-12-25', portalUntil: '2026-12-22' }));
  const qw = rows().find((r) => r.key === 'wsext:9713:x');
  assert.equal(aq.questionsView().questions.list.find((x) => x.id === qw.id).actions.join(','), 'yes,no');
  assert.equal((await aq.answerInPortal(qw.id, { action: 'drop' }, boss)).state, 'gone');
  assert.ok(!aq.questionsView().questions.list.some((x) => x.id === qw.id));
  await assert.rejects(aq.answerInPortal(99999, { action: 'drop' }, boss), (e) => e.status === 404);
});

test('просьба «пришлите фото техпаспорта»: «no book» в группе и «Техпаспорта нет» в портале — больше не спрашивать', async () => {
  reset();
  const car = saveVehicle({ plate: '9714', model: 'Test Bike', type: 'scooter', status: 'Free' }, 'test');
  const boss = { email: 'boss@test.dev', name: 'Test Boss', role: 'owner' };
  run(`INSERT INTO analyst_questions (at, key, deal, msg_id, plate, fresh, question, state, data) VALUES (?, 'regbook:9714:t', 'car:9714', NULL, '9714', 0, 'book?', 'asked', ?)`,
    iso(NOON), JSON.stringify({ kind: 'regbook', what: 'Test Bike #9714', plate: '9714', vehicleId: car.id, missing: ['vin', 'year'] }));
  const qr = rows().find((r) => r.key === 'regbook:9714:t');
  const view = aq.questionsView().questions.list.find((x) => x.id === qr.id);
  assert.equal(view.kind, 'regbook');
  assert.deepEqual(view.missing, ['vin', 'year']);
  assert.equal(view.actions.join(','), 'none');
  const res = await aq.answerInPortal(qr.id, { action: 'none' }, boss);
  assert.equal(res.state, 'answered');
  assert.equal(JSON.parse(rows().find((r) => r.id === qr.id).data).result, 'none');
});
