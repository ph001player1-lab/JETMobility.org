// Аналитик сам отменяет или переносит бронь по ответу сотрудника на вопрос «бронь — выдали?» (решение владельца 22.12):
// причина — по словам ответа, ответ в группе — без второго «Cancelled», предоплата — факт (без «вернули» остаётся компании),
// «↩ Отменить» в «Сделал сам» возвращает бронь, непонятный ответ — переспрашивает один раз. Данные выдуманные
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();
// Бот WhatsApp — заглушка: запоминаем, что ушло в группу
const sent = [];
let wid = 0;
const stub = http.createServer((rq, rs) => {
  let raw = '';
  rq.on('data', (c) => { raw += c; });
  rq.on('end', () => {
    const id = `wb${++wid}`;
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
const aq = await import('../src/analystQuestions.js');
const analyst = await import('../src/analyst.js');
const { cancelReasonOf } = await import('../src/analystBookingAnswer.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { addStatusEvent, invalidateStatuses, statusHistories, getEvent } = await import('../src/vehicleStatus.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { dealsOfVehicle, invalidateDeals } = await import('../src/deals.js');
const { addCashMove, movesOfEvent } = await import('../src/cashMoves.js');
const crm = await import('../src/crm.js');
const { todayIso } = await import('../src/dates.js');

db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: '111@g.us', financeGroup: '222@g.us' }));
db.setSetting('analyst.dry', '0');
const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const iso = (ms) => new Date(ms).toISOString();
const DAY = 86400e3;
const MIN = 60e3;
const NOON = Date.parse(`${todayIso()}T12:00:00+07:00`);
const day = (offset) => todayIso(new Date(NOON + offset * DAY));
const boss = { email: 'boss@test.dev', name: 'Test Owner', role: 'owner' };
const manager = { email: 'm@test.dev', name: 'Test Manager' };
let n = 0;

const isOpen = (state) => ['planned', 'waiting', 'missed'].includes(state);
const refresh = () => { invalidateStatuses(); invalidateDeals(); invalidateFleet(); };
const booking = (u) => { refresh(); return dealsOfVehicle(u.id, { now: Date.now() }).cards.find((c) => c.kind === 'booking'); };
const groupBooking = (plate, from, to, contact) => {
  const id = `T440g_${++n}`;
  run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data) VALUES (?, 'test', ?, 'x@c.us', 'Tester', 'Booking', 'booking', 'parsed', ?)",
    id, iso(NOON - 3 * DAY), JSON.stringify({ fields: { from, to, contact } }));
  run("INSERT INTO wa_message_plates (message_id, plate, role) VALUES (?, ?, 'main')", id, plate);
  return id;
};
/** Вопрос «выдали?» уже задан в группе (как его задаёт обход Аналитика) */
const asked = (u, from, to) => {
  const sentId = `T440q_${++n}`;
  const data = { kind: 'notissued', what: `Test #${u.plate}`, plate: u.plate, vehicleId: u.id, from, to };
  run(`INSERT INTO analyst_questions (at, key, deal, plate, fresh, question, state, asked_at, sent_id, data) VALUES (?, ?, ?, ?, 0, 'issued?', 'asked', ?, ?, ?)`,
    iso(NOON - DAY), `notissued:${u.plate}:${from}`, `car:${u.plate}`, u.plate, iso(NOON - 60 * MIN), sentId, JSON.stringify(data));
  return { id: db.raw.prepare('SELECT id FROM analyst_questions WHERE sent_id = ?').get(sentId).id, sentId };
};
const reply = (quotedId, text, ms) => journal.storeMessage({ id: `T440r_${++n}`, source: 'live', ts: iso(ms), author: '66800000044',
  authorName: 'Test Manager', text, mediaCount: 0, quotedId });
const question = (id) => db.raw.prepare('SELECT * FROM analyst_questions WHERE id = ?').get(id);
const actionOf = (qid) => db.raw.prepare("SELECT * FROM analyst_actions WHERE key = ?").get(`bookans:${qid}`);
const cancelled = () => sent.filter((s) => /Cancelled/.test(String(s.text || '')));

test('причина по словам ответа: пропал / отказался / мы отменили / не названа; «вернули предоплату» — возврат', () => {
  assert.equal(cancelReasonOf("cancelled, client didn't come").code, 'gone');
  assert.equal(cancelReasonOf('отменили, клиент не отвечает').code, 'gone');
  assert.equal(cancelReasonOf('Отказался, нашёл другую машину').code, 'refused');
  assert.equal(cancelReasonOf('мы отменили — машина сломалась').code, 'ours');
  const other = cancelReasonOf('Cancelled');
  assert.equal(other.code, 'other');
  assert.match(other.comment, /^причина не названа/);
  assert.equal(cancelReasonOf('').comment, 'причина не названа');
  assert.deepEqual(cancelReasonOf('cancelled').refund, { mode: 'kept' }, 'без слов «вернули» — предоплата остаётся компании');
  assert.deepEqual(cancelReasonOf('Отменили, предоплату вернули').refund, { mode: 'returned' });
  assert.deepEqual(cancelReasonOf('cancelled, refunded prepayment 1000 thb').refund, { mode: 'partial', amount: 1000 });
  assert.deepEqual(cancelReasonOf('cancelled, no prepayment').refund, { mode: 'kept' });
});

test('ответ в группе «cancelled, client didn\'t come»: бронь отменена «клиент пропал», второго «Cancelled» нет; «↩ Отменить» — бронь снова в силе', async () => {
  sent.length = 0;
  const u = saveVehicle({ plate: '7441', type: 'car', brand: 'Test', model: 'Car 7441', status: 'Free' }, 'test');
  groupBooking('7441', day(-1), day(5), 'Test Silent +66 81 000 7441');
  assert.ok(isOpen(booking(u).state), 'бронь открыта, не выдана');
  const qq = asked(u, day(-1), day(5));
  reply(qq.sentId, "cancelled, client didn't come", NOON - 30 * MIN);
  await aq.scanQuestions(NOON);

  const row = question(qq.id);
  assert.equal(row.state, 'answered');
  assert.equal(JSON.parse(row.data).result, 'done', 'сделал сам — строки в ⚠ нет');
  assert.equal(booking(u).state, 'cancelled', 'бронь в истории — «отменена»');
  assert.equal(statusHistories().get('7441').bookings.length, 0, 'машина свободна');
  const bc = db.raw.prepare("SELECT * FROM booking_cancels WHERE plate = '7441'").get();
  assert.equal(bc.reason, 'gone');
  assert.equal(bc.by_email, 'ai:analyst');
  assert.match(bc.by_name, /Аналитик по ответу Test Manager в группе/);
  assert.equal(cancelled().length, 0, 'в группе уже ответили — «Cancelled» не пишем');
  const client = crm.prepayOnlyView('+66810007441');
  assert.ok(client, 'клиенту — «⚠ Только по предоплате»');
  assert.ok(!aq.questionProblems({ t: (k) => k }).some((p) => p.code === 'analyst_followup'));

  // В «Сделал сам» — с «↩ Отменить»: бронь снова ждёт клиента, метка снята
  const a = actionOf(qq.id);
  assert.equal(a.kind, 'bookans');
  assert.equal(a.state, 'applied');
  assert.equal(JSON.parse(a.data).code, 'gone');
  await analyst.undoAction(a.id, boss);
  assert.ok(isOpen(booking(u).state), 'бронь вернулась');
  assert.equal(statusHistories().get('7441').bookings.length, 1);
  assert.equal(crm.prepayOnlyView('+66810007441'), null, 'метка этой отмены снята');
});

test('ответ в портале «✖ Отменили» по брони портала: «Cancelled» в группу, предоплата остаётся компании; «вернули» — возврат в «Финансах»', async () => {
  sent.length = 0;
  const u = saveVehicle({ plate: '7442', type: 'car', brand: 'Test', model: 'Car 7442', status: 'Free' }, 'test');
  const ev = addStatusEvent(u, { kind: 'reserve', from: day(-1), to: day(3), clientName: 'Test Kept', clientPhone: '+66 81 000 7442' }, manager, NOON - 3 * DAY);
  addCashMove({ dir: 'in', kind: 'booking', category: 'rent', amount: 2000, currency: 'THB', method: 'cash', vehicleId: u.id, party: 'Test Kept', note: 'предоплата', eventId: ev.id }, manager);
  const qq = asked(u, day(-1), day(3));
  const res = await aq.answerInPortal(qq.id, { action: 'cancelled', text: 'передумал' }, boss, NOON);
  assert.equal(res.state, 'answered');
  assert.equal(res.result, 'done');
  assert.ok(getEvent(ev.id).undone_at, 'бронь портала отменена');
  const live = movesOfEvent(ev.id).filter((m) => !m.deleted_at);
  assert.equal(live.length, 1, 'предоплата осталась — факт');
  assert.equal(live[0].dir, 'in');
  assert.equal(cancelled().length, 1, 'ответили в портале — группа узнаёт «Cancelled»');
  assert.match(cancelled()[0].text, /Client refused/);
  assert.equal(db.raw.prepare("SELECT reason FROM booking_cancels WHERE ref_key = ?").get(`portal:${ev.id}`).reason, 'refused');

  // Вторая бронь: «вернули предоплату» — запись возврата; «↩ Отменить» — бронь и деньги как были
  const u2 = saveVehicle({ plate: '7443', type: 'car', brand: 'Test', model: 'Car 7443', status: 'Free' }, 'test');
  const ev2 = addStatusEvent(u2, { kind: 'reserve', from: day(-1), to: day(3), clientName: 'Test Back', clientPhone: '+66 81 000 7443' }, manager, NOON - 3 * DAY);
  addCashMove({ dir: 'in', kind: 'booking', category: 'rent', amount: 1500, currency: 'THB', method: 'cash', vehicleId: u2.id, party: 'Test Back', note: 'предоплата', eventId: ev2.id }, manager);
  const q2 = asked(u2, day(-1), day(3));
  await aq.answerInPortal(q2.id, { action: 'cancelled', text: 'мы отменили, предоплату вернули' }, boss, NOON);
  const out = movesOfEvent(ev2.id).filter((m) => !m.deleted_at && m.dir === 'out');
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'booking_refund');
  assert.equal(out[0].amount, 1500);
  await analyst.undoAction(actionOf(q2.id).id, boss);
  assert.equal(getEvent(ev2.id).undone_at, null, 'бронь снова в силе');
  assert.equal(movesOfEvent(ev2.id).filter((m) => !m.deleted_at && m.dir === 'out').length, 0, 'возврат снят');
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM booking_cancels WHERE ref_key = ?").get(`portal:${ev2.id}`).n, 0);
});

test('«new date»: бронь переносится с той же длиной, если машина свободна; занята — строка в ⚠, как раньше', async () => {
  sent.length = 0;
  const u = saveVehicle({ plate: '7444', type: 'car', brand: 'Test', model: 'Car 7444', status: 'Free' }, 'test');
  const ev = addStatusEvent(u, { kind: 'reserve', from: day(-1), to: day(2), clientName: 'Test Move', clientPhone: '+66 81 000 7444' }, manager, NOON - 3 * DAY);
  const qq = asked(u, day(-1), day(2));
  const res = await aq.answerInPortal(qq.id, { action: 'new_date', date: day(10) }, boss, NOON);
  assert.equal(res.result, 'done');
  const e = getEvent(ev.id);
  assert.equal(e.date_from, day(10));
  assert.equal(e.date_to, day(13), 'срок тот же — 3 дня');
  await analyst.undoAction(actionOf(qq.id).id, boss);
  assert.equal(getEvent(ev.id).date_from, day(-1), '«↩ Отменить» — прежние даты');

  // Новые даты заняты другой бронью — сам не переносит
  const u2 = saveVehicle({ plate: '7445', type: 'car', brand: 'Test', model: 'Car 7445', status: 'Free' }, 'test');
  addStatusEvent(u2, { kind: 'reserve', from: day(-1), to: day(1), clientName: 'Test A', clientPhone: '+66 81 000 7445' }, manager, NOON - 3 * DAY);
  addStatusEvent(u2, { kind: 'reserve', from: day(8), to: day(12), clientName: 'Test B', clientPhone: '+66 81 000 7446' }, manager, NOON - 3 * DAY);
  const q2 = asked(u2, day(-1), day(1));
  const r2 = await aq.answerInPortal(q2.id, { action: 'new_date', date: day(9) }, boss, NOON);
  assert.equal(r2.result, 'followup');
  assert.equal(actionOf(q2.id), undefined);
});

test('непонятный ответ: бронь не трогает, переспрашивает один раз; второй непонятный — строка в ⚠', async () => {
  sent.length = 0;
  const u = saveVehicle({ plate: '7447', type: 'car', brand: 'Test', model: 'Car 7447', status: 'Free' }, 'test');
  groupBooking('7447', day(-1), day(4), 'Test Unclear +66 81 000 7447');
  const qq = asked(u, day(-1), day(4));
  reply(qq.sentId, 'hmm, let me check', NOON - 30 * MIN);
  await aq.scanQuestions(NOON);
  assert.equal(question(qq.id).state, 'asked', 'переспросил');
  const again = sent.find((s) => /Sorry, I didn't get it/.test(String(s.text || '')) && /7447/.test(s.text));
  assert.ok(again, 'переспрос ответом на свой вопрос');
  assert.ok(isOpen(booking(u).state), 'бронь не тронута');
  reply(again.id, 'not sure', NOON + 5 * MIN);
  await aq.scanQuestions(NOON + 10 * MIN);
  assert.equal(question(qq.id).state, 'unclear');
  assert.equal(sent.filter((s) => /Sorry, I didn't get it/.test(String(s.text || '')) && /7447/.test(s.text)).length, 1, 'только один раз');
});

test('разово (#440): старый ответ «отменили», оставшийся строкой ⚠, — бронь отменяется сейчас; закрытую не трогает', async () => {
  sent.length = 0;
  const u = saveVehicle({ plate: '7448', type: 'car', brand: 'Test', model: 'Car 7448', status: 'Free' }, 'test');
  const ev = addStatusEvent(u, { kind: 'reserve', from: day(-2), to: day(4), clientName: 'Test Old', clientPhone: '+66 81 000 7448' }, manager, NOON - 4 * DAY);
  const qq = asked(u, day(-2), day(4));
  // Так ответ хранился раньше: «Записал, отмените в карточке» — строка в ⚠
  const d = { ...JSON.parse(question(qq.id).data), action: 'cancelled', date: null, result: 'followup', portalBy: 'Test Owner',
    answers: [{ at: iso(NOON - DAY), by: 'Test Owner', text: 'cancelled', portal: true }] };
  run("UPDATE analyst_questions SET state = 'answered', answer = 'cancelled — Test Owner, портал', answered_at = ?, data = ? WHERE id = ?", iso(NOON - DAY), JSON.stringify(d), qq.id);
  const followup7448 = () => aq.questionProblems({ t: (k) => k }).some((p) => p.code === 'analyst_followup' && p.target.q === '7448');
  assert.ok(followup7448());
  const out = await aq.reapplyBookingAnswers(Date.now());
  assert.ok(out.includes('#7448 cancelled → done'), out.join('; '));
  assert.ok(out.includes('#7445 new_date → followup'), 'занятые даты прошлого теста — по-прежнему людям');
  assert.ok(getEvent(ev.id).undone_at, 'бронь отменена');
  assert.equal(JSON.parse(question(qq.id).data).result, 'done');
  assert.ok(!followup7448(), 'строка в ⚠ ушла');
  assert.equal(db.raw.prepare('SELECT reason FROM booking_cancels WHERE ref_key = ?').get(`portal:${ev.id}`).reason, 'other');
  // Повторно — эту бронь уже не трогает
  assert.ok(!(await aq.reapplyBookingAnswers(Date.now())).some((x) => x.startsWith('#7448')));
});
