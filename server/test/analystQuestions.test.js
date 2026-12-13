// 🔎 Аналитик ⑦ — вопросы в рабочей группе: чего не хватает в отчёте, «Please add: …» ответом на отчёт,
// ответ дописывается в отчёт, до 4 уточнений и заявка админу, перерыв 1 час между сделками, пробный режим,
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
  assert.deepEqual(aq.missingOf('booking', data({ from: '2026-12-20' }, null)), ['dates', 'contact']);
  assert.deepEqual(aq.missingOf('return', data({}, null)), ['plate']);
  assert.deepEqual(aq.missingOf('extension', data({ days: 3 })), []);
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
      assert.match(sent[i].text, /Sorry, I didn't get it/);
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

test('два отчёта сразу: второй вопрос — через час; пробный режим — только очередь', async () => {
  reset();
  report('RENT\n\nYamaha NMAX #9703\n\nDate: 13.12.26\nReturn: 16.12.26\nRent: 3000 THB\nDeposit: 3000 THB', NOON - 1 * MIN);
  report('RENT\n\nYamaha NMAX #9704\n\nDate: 13.12.26\nReturn: 16.12.26\nRent: 3000 THB\nDeposit: 3000 THB', NOON - 1 * MIN);
  await aq.scanQuestions(NOON);
  assert.equal(sent.length, 1);
  await aq.scanQuestions(NOON + 5 * MIN);
  assert.equal(sent.length, 1, 'перерыв 1 час между разными сделками');
  await aq.scanQuestions(NOON + 40 * MIN);
  assert.equal(sent.length, 1, 'через 40 минут — ещё рано');
  await aq.scanQuestions(NOON + 61 * MIN);
  assert.equal(sent.length, 2);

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

test('после 19:00 не спрашивает; отчёт старше 2 часов — не спрашивает', async () => {
  reset();
  const evening = Date.parse(`${todayIso()}T20:00:00+07:00`);
  report('RENT\n\nYamaha NMAX #9706\n\nDate: 13.12.26\nReturn: 16.12.26\nRent: 3000 THB\nDeposit: 3000 THB', evening - MIN);
  await aq.scanQuestions(evening);
  assert.equal(sent.length, 0);
  await aq.scanQuestions(evening + 40 * MIN);
  assert.equal(rows()[0].state, 'queued', 'через 40 минут отчёт ещё свежий');
  await aq.scanQuestions(evening + 125 * MIN);
  assert.equal(rows()[0].state, 'gone', 'утром про старый отчёт не спросит');
});

test('просрочка: «Returned?» → «returned» вносит возврат от имени Аналитика; непонятный ответ — строка в ⚠', async () => {
  reset();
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

test('«Выдана?» — не в день выдачи: только с 12:00 следующего дня', async () => {
  reset();
  db.setSetting('analyst.dry', '1');
  const by = { email: 'm@test.dev', name: 'Test Manager' };
  const today = todayIso();
  const yesterday = todayIso(new Date(NOON - 86400e3));
  const tomorrow = todayIso(new Date(NOON + 86400e3));
  const a = saveVehicle({ plate: '9708', model: 'Test Scooter', type: 'scooter', status: 'Free' }, 'test');
  const b = saveVehicle({ plate: '9709', model: 'Test Scooter', type: 'scooter', status: 'Free' }, 'test');
  addStatusEvent(a, { kind: 'reserve', from: today, to: tomorrow }, by, NOON - 3 * 86400e3);
  addStatusEvent(b, { kind: 'reserve', from: yesterday, to: tomorrow }, by, NOON - 3 * 86400e3);
  invalidateStatuses();
  invalidateFleet();
  const keys = () => rows().map((r) => r.key);
  // Бронь со вчера: до 12:00 — нет, после — в очереди; бронь с сегодня — не спрашиваем и вечером
  await aq.scanQuestions(Date.parse(`${today}T11:00:00+07:00`));
  assert.ok(!keys().some((k) => k.startsWith('notissued:')), 'до 12:00 следующего дня — нет');
  await aq.scanQuestions(Date.parse(`${today}T12:30:00+07:00`));
  assert.ok(keys().some((k) => k.startsWith('notissued:9709')), 'с 12:00 следующего дня — спрашиваем');
  await aq.scanQuestions(Date.parse(`${today}T18:30:00+07:00`));
  assert.ok(!keys().some((k) => k.startsWith('notissued:9708')), 'бронь с сегодня — не спрашиваем сегодня');
  assert.equal(aq.nextDayNoon('2026-12-12'), Date.parse('2026-12-13T12:00:00+07:00'));
  db.setSetting('analyst.dry', '0');
});
