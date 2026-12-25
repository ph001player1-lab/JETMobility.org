// 🔎 Меньше вопросов в рабочей группе (решение владельца 25.12): дела старше двух недель не спрашиваем, по одной машине —
// один вопрос, техпаспорта — одним списком в неделю, «покажите эту бронь» — бот показывает отчёт. Данные выдуманные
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
    const id = `wb${++wid}`;
    if (rq.url === '/send') sent.push({ ...JSON.parse(raw || '{}'), id });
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
const { parseMessage } = await import('../src/journal/parse.js');
const an = await import('../src/analyst.js');
const aq = await import('../src/analystQuestions.js');
const quiet = await import('../src/analystQuiet.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateStatuses } = await import('../src/vehicleStatus.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { invalidateDeals } = await import('../src/deals.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { todayIso } = await import('../src/dates.js');

db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: '111@g.us', financeGroup: '222@g.us' }));
db.setSetting('analyst.dry', '0');
const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
const iso = (ms) => new Date(ms).toISOString();
const HOUR = 3600e3;
const DAY = 24 * HOUR;
const NOON = Date.parse(`${todayIso()}T12:00:00+07:00`);
const day = (offset) => todayIso(new Date(NOON + offset * DAY));
let n = 0;
_setWsSnapshot({ updatedAt: iso(NOON), windowFrom: iso(NOON - 20 * DAY), windowTo: iso(NOON + 60 * DAY), cars: [] });
const refresh = () => { invalidateStatuses(); invalidateDeals(); invalidateFleet(); };
const car = (plate, extra = {}) => { const v = saveVehicle({ plate, type: 'scooter', brand: 'Test', model: `Bike ${plate}`, clientModel: `Test Bike ${plate}`, vin: `VIN${plate}00000000`, year: '2024', ...extra }, 'test'); refresh(); return v; };
const book = (plate, from, to, atMs = NOON - 5 * DAY) => {
  const id = `T518_${++n}`;
  run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data) VALUES (?, 'live', ?, '66800000055@c.us', 'Test Author', ?, 'booking', 'ok', ?)",
    id, iso(atMs), `Booking #${plate}`, JSON.stringify({ plates: [{ plate, role: 'main' }], fields: { from, to, contact: `Test ${plate} +66 80 003 ${plate}` } }));
  run("INSERT INTO wa_message_plates (message_id, plate, role) VALUES (?, ?, 'main')", id, plate);
  refresh();
  return id;
};
const reply = (quotedId, text, ms) => journal.storeMessage({ id: `T518r_${++n}`, source: 'live', ts: iso(ms), author: '66800000044', authorName: 'Test Manager', text, mediaCount: 0, quotedId });
const rows = () => db.raw.prepare('SELECT * FROM analyst_questions ORDER BY id').all().map((r) => ({ ...r, d: JSON.parse(r.data) }));
const reset = () => { for (const t of ['analyst_actions', 'analyst_hypotheses', 'analyst_questions']) run(`DELETE FROM ${t}`); run("DELETE FROM settings WHERE key LIKE 'analyst%last%'"); sent.length = 0; };

test('дело старше двух недель — не спрашиваем; свежее, ремонт и деньги — спрашиваем', () => {
  const old = iso(NOON - 16 * DAY);
  const recent = iso(NOON - 3 * DAY);
  assert.equal(quiet.oldMatter({ kind: 'obs', data: { ts: old } }, NOON), true);
  assert.equal(quiet.oldMatter({ kind: 'obs', data: { ts: recent } }, NOON), false);
  assert.equal(quiet.oldMatter({ kind: 'act', data: { mode: 'service_book', ts: old } }, NOON), true);
  assert.equal(quiet.oldMatter({ kind: 'act', data: { mode: 'repair_until', ts: old } }, NOON), false);
  assert.equal(quiet.oldMatter({ kind: 'field', data: { photo: 'x', field: 'mileage', at: old } }, NOON), true);
  assert.equal(quiet.oldMatter({ kind: 'money', data: { ts: old } }, NOON), false, 'вопросы бухгалтеру не меняются');
  assert.equal(quiet.oldMatter({ kind: 'status', data: { ts: old } }, NOON), false);
});

test('старая догадка по отчёту закрывается сама, в группу не уходит', async () => {
  reset();
  car('8201');
  const id = book('8201', day(-30), day(-25), NOON - 30 * DAY);
  run("INSERT INTO analyst_hypotheses (at, key, rule, kind, target, data, confidence, state) VALUES (?, 'obs:t1', 'observer_fix', 'obs', ?, ?, 70, 'open')",
    iso(NOON), `msg:${id}`, JSON.stringify({ messageId: id, ts: iso(NOON - 30 * DAY), plate: '8201' }));
  await an.scanAnalyst(NOON + 60e3);
  assert.notEqual(db.raw.prepare("SELECT state FROM analyst_hypotheses WHERE key = 'obs:t1'").get().state, 'open');
});

test('«Can you show me that booking?» — просьба показать; ответы и вопросы о клиенте — нет', () => {
  for (const s of ['Can you show me the booking 19.12-01.01?', 'which booking?', 'pls send me that report', 'покажи эту бронь, пожалуйста']) assert.equal(quiet.wantsToSee(s), true, s);
  for (const s of ['1', 'issued', 'cancelled', 'the client did not come', 'yes, booking is correct', 'new date 28.12']) assert.equal(quiet.wantsToSee(s), false, s);
});

test('попросили показать бронь — бот цитирует отчёт с автором и датой, вопрос ждёт ответа', async () => {
  reset();
  car('8211');
  const rep = book('8211', day(-2), day(6));
  await aq.scanQuestions(NOON + 60e3);
  const q1 = rows().find((r) => r.plate === '8211');
  assert.equal(q1.state, 'asked');
  sent.length = 0;
  reply(q1.sent_id, 'Can you show me that booking?', NOON + 5 * 60e3);
  await aq.scanQuestions(NOON + 6 * 60e3);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /📄 Here it is, quoted above: booking #8211/);
  assert.match(sent[0].text, /Test Author/);
  assert.equal(sent[0].quoted?.id || sent[0].quotedId || sent[0].quote?.id, rep, 'цитата — сам отчёт');
  const q2 = rows().find((r) => r.plate === '8211');
  assert.equal(q2.state, 'asked', 'вопрос не «непонятный ответ»');
  // Ответ на показанный отчёт — ответ на вопрос
  reply(sent[0].id, 'cancelled', NOON + 9 * 60e3);
  await aq.scanQuestions(NOON + 10 * 60e3);
  assert.equal(rows().find((r) => r.plate === '8211').state, 'answered');
});

test('по одной машине — один вопрос: о второй броне спросит, когда ответят на первую, и не в тот же день', async () => {
  reset();
  car('8221');
  book('8221', day(-3), day(6));
  book('8221', day(-2), day(9));
  await aq.scanQuestions(NOON + 60e3);
  const mine = () => rows().filter((r) => r.plate === '8221').map((r) => r.state).sort();
  assert.deepEqual(mine(), ['asked', 'queued']);
  await aq.scanQuestions(NOON + 3 * HOUR);
  assert.deepEqual(mine(), ['asked', 'queued'], 'на первый ещё не ответили');
  reply(rows().find((r) => r.plate === '8221' && r.state === 'asked').sent_id, 'cancelled', NOON + 3.1 * HOUR);
  await aq.scanQuestions(NOON + 3.2 * HOUR);
  assert.deepEqual(mine(), ['answered', 'queued'], 'сегодня по этой машине уже спрашивали');
  await aq.scanQuestions(NOON + DAY + 60e3);
  assert.deepEqual(mine(), ['answered', 'asked']);
});

test('техпаспорта в группе: один список в неделю, «8231 no book» — эту машину больше не просим', async () => {
  reset();
  // Другие вопросы не мешают: в группу — одно сообщение в 2 часа
  run('DELETE FROM wa_message_plates'); run('DELETE FROM wa_messages');
  const v = car('8231', { vin: '', year: '' });
  const books = () => sent.filter((s) => /Registration books/.test(s.text));
  await aq.scanQuestions(NOON + 60e3);
  assert.equal(books().length, 1);
  assert.match(books()[0].text, /• .*8231/);
  const week = quiet.weekOf(NOON);
  await aq.scanQuestions(NOON + 5 * HOUR);
  assert.equal(books().length, 1, 'напоминаний и вопросов по машинам нет');
  reply(rows().find((r) => r.key === `regbooks:${week}`).sent_id, '8231 no book', NOON + 5.1 * HOUR);
  await aq.scanQuestions(NOON + 5.2 * HOUR);
  const row = rows().find((r) => r.key === `regbooks:${week}`);
  assert.deepEqual(row.d.none, [v.id]);
  assert.equal(row.state, 'answered');
  sent.length = 0;
  await aq.scanQuestions(NOON + 8 * DAY);
  assert.equal(books().length, 0, 'через неделю просить больше некого');
});

test('техпаспорта: неделя, список до 15 машин, кого ещё не просили — первыми, «1234 no book»', () => {
  reset();
  assert.equal(quiet.weekOf(Date.parse('2026-12-25T06:00:00Z')), '2026-W52');
  assert.equal(quiet.weekOf(Date.parse('2026-12-27T18:00:00Z')), '2026-W53', 'понедельник по Бангкоку');
  assert.equal(quiet.weekOf(Date.parse('2027-01-04T01:00:00Z')), '2027-W01');
  const all = Array.from({ length: 20 }, (_, i) => ({ vehicleId: 9000 + i, plate: `${3000 + i}`, what: `Test #${3000 + i}`, missing: ['vin'] }));
  run("INSERT INTO analyst_questions (at, key, deal, fresh, question, state, asked_at, data) VALUES (?, 'regbooks:2026-W01', 'regbooks', 0, 'q', 'expired', ?, ?)",
    iso(NOON - 7 * DAY), iso(NOON - 7 * DAY), JSON.stringify({ kind: 'regbooks', items: all.slice(0, 5), none: [9002] }));
  const list = quiet.booksList(all, NOON);
  assert.equal(list.items.length, 15);
  assert.equal(list.total, 20);
  assert.ok(!list.items.some((x) => x.vehicleId < 9005), 'кого уже просили — в конец');
  assert.deepEqual([...quiet.bookLists(NOON).none], [9002]);
  assert.match(quiet.booksText({ ...list }), /15 of 20 for this week/);
  assert.deepEqual(quiet.booksNamed('3006 no book, 3010 too', all).map((x) => x.plate), ['3006', '3010']);
});

test('одинаковый вопрос по двум отчётам одной машины — один', () => {
  const a = { plate: '5611', body: 'same?', opts: [{ label: 'yes' }, { label: 'no' }] };
  assert.equal(quiet.sameQuestion(a, { ...a, plate: '#5611' }), true);
  assert.equal(quiet.sameQuestion(a, { ...a, body: 'other?' }), false);
  assert.equal(quiet.sameQuestion(a, { ...a, opts: [{ label: 'yes' }] }), false);
  assert.equal(quiet.sameQuestion({ ...a, plate: null }, { ...a, plate: null }), false);
});

const plates = (text) => parseMessage(text, new Date('2026-12-19T05:00:00Z')).plates.map((p) => p.plate);
test('разбор отчёта: номер в записке курьеру — не машина брони', () => {
  const noted = parseMessage('Booking\nTest Forza 300 (black)\n\nFrom: 19.12\nTo: 01.01\nContact: +66 80 003 1000\n\n@66800000099 please deliver it and then you can pick up the Hypermotard #1788', new Date('2026-12-19T05:00:00Z'));
  assert.equal(noted.kind, 'booking');
  assert.deepEqual(noted.plates, []);
  assert.ok(noted.fields.notes.some((x) => /1788/.test(x)), 'записка не потеряна');
  assert.deepEqual(plates('Booking\nHonda PCX 160 #4596\nFrom: 19.12\nTo: 01.01\nCustomer has transferred the deposit from Honda ADV 350 #9321'), ['4596']);
  assert.deepEqual(plates('Booking\nHonda ADV350\nFrom: 19.12\nTo: 01.01\nCustomer wants the ADV350 #284'), ['284'], 'та самая модель — это машина брони');
  assert.deepEqual(plates('Rented\nHonda PCX 160 #4596\nHonda ADV 350 #9321\nFrom: 19.12\nTo: 01.01'), ['4596', '9321'], 'две машины в отчёте — обе');
});
