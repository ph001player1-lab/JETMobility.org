// 🔁 Бронь с пересадками (решение владельца 25.12): «Jan 04 - 10: Xmax #… / Jan 10 - 24: ADV #… / Jan 24 - 04 Feb: Xmax #…» —
// каждая часть на своей машине, деньги один раз; часть без номера («Forza300») — вопрос с догадкой, «yes» её вписывает;
// на одно сообщение один вопрос, даже если отчёт поправили; «1 month: 12,500» — аренда; разовая правка #558.
// ИИ — подставной, клиенты, номера и суммы выдуманные.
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
    const id = `bs${++wid}`;
    if (rq.url === '/send') sent.push({ ...JSON.parse(raw || '{}'), id });
    rs.writeHead(200, { 'Content-Type': 'application/json' });
    rs.end(JSON.stringify({ id }));
  });
});
await new Promise((ok) => stub.listen(0, '127.0.0.1', ok));
process.env.INTERNAL_SECRET = 'test';
process.env.WABOT_URL = `http://127.0.0.1:${stub.address().port}`;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.ANTHROPIC_API_KEY_ANALYST;
after(() => stub.close());

const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const journal = await import('../src/journal/journal.js');
const { parseMessage, partsOf, fillParts, spansFor } = await import('../src/journal/parse.js');
const an = await import('../src/analyst.js');
const ob = await import('../src/analystObserver.js');
const aq = await import('../src/analystQuestions.js');
const gr = await import('../src/groupReader.js');
const { moneyOf, shareOf } = await import('../src/finance.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet, getPortalSnapshot } = await import('../src/fleet.js');
const { invalidateStatuses, statusHistories } = await import('../src/vehicleStatus.js');
const { invalidateDeals, dealsOfVehicle } = await import('../src/deals.js');
const { swapBookings558 } = await import('../src/oneOffFixes.js');

db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: '556@g.us', financeGroup: '557@g.us' }));
db.setSetting('analyst.dry', '0');
db.setSetting('analyst.dry_exit', '1');

const MIN = 60e3;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
const REF = new Date('2026-12-25T11:32:00Z');
// «Сейчас» — сегодня 12:00 по Бангкоку (рабочее время)
const NOW = Date.parse(`${new Date(Date.now() + 7 * HOUR).toISOString().slice(0, 10)}T12:00:00+07:00`);
const day = (k) => new Date(NOW + 7 * HOUR + k * DAY).toISOString().slice(0, 10);
const dot = (d) => `${d.slice(8)}.${d.slice(5, 7)}.${d.slice(2, 4)}`;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const word = (d) => `${MON[Number(d.slice(5, 7)) - 1]} ${d.slice(8)}`;
const AUTHOR = '66800000556';
let n = 0;
const fresh = () => { invalidateFleet(); invalidateStatuses(); invalidateDeals(); };
const msg = (text, ms = NOW - 5 * MIN, extra = {}) => {
  const id = extra.id || `T556_${++n}`;
  journal.storeMessage({ source: 'live', ts: iso(ms), author: AUTHOR, authorName: 'Test Writer', text, mediaCount: 0, ...extra, id });
  fresh();
  return id;
};
const row = (id) => db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(id);
const data = (id) => JSON.parse(row(id).data);
const cars = {};
for (const [plate, brand, model] of [['9801', 'Yamaha', 'Xmax 300'], ['9802', 'Honda', 'ADV 350'], ['9803', 'Yamaha', 'Xmax 300'], ['9804', 'Honda', 'Forza 300'], ['9805', 'Honda', 'CB150R'],
  ['4596', 'Yamaha', 'Xmax 300'], ['284', 'Honda', 'ADV 350'], ['278', 'Yamaha', 'Xmax 300'], ['7051', 'Honda', 'Forza 300'], ['3136', 'Honda', 'CB150R']]) {
  cars[plate] = saveVehicle({ plate, type: 'motorcycle', brand, model, clientModel: `${brand} ${model}` }, 'admin@test');
}
const trio = (a, b, d1, d2, d3, d4, contact = '+7 900 000-00-01') => `Booking
Xmax300 #${a}
Adv350  #${b}

${word(d1)} - ${word(d2)}: Yamaha Xmax300 #${a}
${word(d2)} - ${word(d3)}: Honda ADV350 #${b}
${word(d3)} - ${word(d4)}: Yamaha Xmax300 #${a}

Total rent: 17,000 thb
Deposit: 9,000 thb/ 300 usd
Box: 500 thb

Total: 17,500 thb + deposit

Booking received: 5,000 thb (cash at office)

Contact
${contact}`;
const REAL = `Booking
Xmax300 #9801
Adv350  #9802

Jan 04 - 10: Yamaha Xmax300 #9801
Jan 10 - 24: Honda ADV350 #9802
Jan 24 - 04 Feb: Yamaha Xmax300 #9801

Total rent: 17,000 thb
Booking received: 5,000 thb (cash at office, 19.12)

Contact
+7 900 000-00-01`;

test('разбор: три части — каждая на своей машине, конец «04 Feb» — следующий год, аренда — «Total rent»', () => {
  const p = parseMessage(REAL, REF);
  assert.equal(p.kind, 'booking');
  assert.deepEqual(partsOf({ plates: p.plates, fields: p.fields }).map((x) => [x.plate, x.from, x.to]), [
    ['9801', '2027-01-04', '2027-01-10'], ['9802', '2027-01-10', '2027-01-24'], ['9801', '2027-01-24', '2027-02-04']]);
  assert.deepEqual(spansFor(p.fields, '9801'), [{ from: '2027-01-04', to: '2027-01-10' }, { from: '2027-01-24', to: '2027-02-04' }]);
  assert.equal(p.fields.money.find((m) => m.key === 'rent').amounts[0].amount, 17000);
  assert.deepEqual(p.plates.filter((x) => x.role === 'main').map((x) => x.plate), ['9801', '9802']);
});

test('обычные отчёты не меняются: заметка о будущей пересадке и одна машина — без частей', () => {
  const talk = parseMessage(`Booking
Honda CB150R #9805
From: 04.01.27
To: 08.01.27
Customer will change from 04.01 to 06.01 to the ADV #9802
Rent: 9,860 thb`, REF);
  assert.equal(partsOf({ plates: talk.plates, fields: talk.fields }), null);
  assert.equal(talk.fields.to, '2027-01-08');
});

test('«1 month: 12,500» и «Total … (received)»: аренда, а не «прочее»; тариф по кускам — как был', () => {
  const p = parseMessage(`Rented
Honda CB150R #9805
From: 12.12.26
To: 11.01.27
1 month: 12,500 thb
Deposit: 6,000 thb
Delivery: 500 thb
Total: 19,000 thb (Received in cash)`, REF);
  assert.equal(p.fields.money.find((m) => m.key === 'rent').amounts[0].amount, 12500);
  assert.ok(!p.fields.money.some((m) => m.key === 'other'));
  const m = moneyOf({ kind: 'issue', text: '', data: JSON.stringify({ plates: p.plates, fields: p.fields }) }, {});
  assert.equal(m.revenue, 13000, 'аренда 12 500 и доставка 500');
  assert.equal(m.moneyIn, 19000);
});

test('статусы и карточка: дни каждой машины свои, бронь одна, деньги — один раз', async () => {
  const id = msg(trio('9801', '9802', day(10), day(16), day(30), day(41)));
  const snap = await getPortalSnapshot();
  const plan = (plate) => snap.cars.find((c) => c.plate === plate).plan.map((x) => [x.kind, x.from, x.to]);
  assert.deepEqual(plan('9801'), [['reserve', day(10), day(16)], ['reserve', day(30), day(41)]]);
  assert.deepEqual(plan('9802'), [['reserve', day(16), day(30)]]);
  for (const plate of ['9801', '9802']) assert.ok(!(snap.cars.find((c) => c.plate === plate).problems || []).some((x) => x.code === 'overlap'), 'сама с собой бронь не пересекается');
  const cards = dealsOfVehicle(cars['9801'].id, { money: true, now: NOW }).cards.filter((c) => c.kind === 'booking');
  assert.equal(cards.length, 1, 'одна бронь — одна карточка');
  assert.deepEqual(cards[0].vehicles.map((v) => v.plate), ['9801', '9802', '9801']);
  assert.equal(dealsOfVehicle(cars['9802'].id, { now: NOW }).cards.filter((c) => c.kind === 'booking').length, 1);

  const m = moneyOf(row(id), {});
  const a = shareOf(m, '9801');
  const b = shareOf(m, '9802');
  assert.equal(Math.round(a.moneyIn + b.moneyIn), Math.round(m.moneyIn), 'предоплата не удвоилась');
  assert.equal(Math.round(m.moneyIn), 5000);
});

test('деньги выдачи: залог — у машины, на которой закончат; «Total: N days» — весь срок, не дни первой машины', () => {
  const p = parseMessage(REAL.replace('Booking\n', 'Rented\n').replace('Booking received: 5,000 thb (cash at office, 19.12)', 'Total: 31 days\nDeposit: 9,000 thb\nTotal: 26,000 thb (received in cash)'), REF);
  const m = moneyOf({ kind: 'issue', text: '', data: JSON.stringify({ plates: p.plates, fields: p.fields }) }, {});
  assert.equal(shareOf(m, '9801').deposit, 9000);
  assert.equal(shareOf(m, '9802').deposit, 0);
  const sum = shareOf(m, '9801').rent + shareOf(m, '9802').rent;
  assert.equal(Math.round(sum), 17000);
  assert.ok(shareOf(m, '9802').rent > 6000 && shareOf(m, '9802').rent < 9000, 'около половины срока');
});

const forza = (kind, contact) => `${kind}
Xmax300 #9803

From: ${dot(day(0))}
To: ${dot(day(10))}

Forza300
From: ${dot(day(11))}
To: ${dot(day(15))}

750 thb per day
Rent: 12,000 thb
Deposit: 9,000 thb

Contact
${contact}`;

test('номер части без госномера берём из ответа: «#…» и список «1. … 2. …»', () => {
  for (const [say, want] of [['#9804', '9804'], ['1. XMAX300 #9803\n2. FORZA300 #9804', '9804'], ['ok thanks', null]]) {
    const p = parseMessage(forza('Booking', '+7 900 000-00-02'), new Date(NOW));
    assert.equal(fillParts('booking', p.fields, p.plates, say, new Date(NOW)), Boolean(want));
    assert.equal(p.fields.blocks[0].plate ?? null, want);
  }
});

test('часть без номера: вопрос с догадкой, «Yes» вписывает машину; в выдаче того же клиента второй раз не спрашиваем', async () => {
  sent.length = 0;
  const id = msg(forza('Booking', '+7 900 000-00-02'));
  await aq.scanQuestions(NOW);
  const q = sent.filter((x) => x.quoted?.id === id);
  assert.equal(q.length, 1);
  assert.match(q[0].text, /Forza300 for \d\d\.\d\d–\d\d\.\d\d: is it #(9804|7051)\?|which|plate/i);
  msg('#9804', NOW + MIN, { quotedId: q[0].id });
  await aq.scanQuestions(NOW + 2 * MIN);
  assert.deepEqual(partsOf(data(id)).map((x) => x.plate), ['9803', '9804']);
  // Выдача тем же текстом: номер уже знаем
  sent.length = 0;
  const issue = msg(forza('Rented', '+7 900 000-00-02'), NOW + 20 * MIN);
  await aq.scanQuestions(NOW + 21 * MIN);
  assert.equal(sent.filter((x) => x.quoted?.id === issue).length, 0, 'второй раз не спросил');
  assert.deepEqual(partsOf(data(issue)).map((x) => x.plate), ['9803', '9804']);
  fresh();
  assert.ok(!(statusHistories().get('9804')?.rent), 'пересядет позже — сейчас Forza не в аренде');
});

const answer = (over) => ({ id: 'M1', verdict: 'fix', kind: 'booking', plate: '', plateFrom: '', plateTo: '', from: '', to: '', parts: [], confidence: 60, why: 'test', ...over });
const read = (id, over) => ob.checkObserver({ now: Date.now(), propose: an.proposeNow, ids: [id], ask: async () => [answer(over)] });
const open = (id) => db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE kind = 'obs' AND target = ? AND state = 'open'").all(`msg:${id}`);

test('части от ИИ: только если номера и даты есть в тексте, дни подряд и машины меняются', () => {
  const text = 'Xmax #9801 04.01.27-10.01.27, ADV #9802 10.01.27-24.01.27';
  const a = { plate: '9801', model: 'Xmax', from: '2027-01-04', to: '2027-01-10' };
  const b = { plate: '9802', model: 'ADV', from: '2027-01-10', to: '2027-01-24' };
  assert.equal(ob.partsFromAi([a, b], text).length, 2);
  assert.equal(ob.partsFromAi([a], text), null, 'одна часть — не пересадка');
  assert.equal(ob.partsFromAi([a, { ...b, plate: '9899' }], text), null, 'номера нет в тексте');
  assert.equal(ob.partsFromAi([a, { ...b, to: '2027-01-29' }], text), null, 'даты нет в тексте');
  assert.equal(ob.partsFromAi([a, { ...b, plate: '9801' }], text), null, 'та же машина подряд');
});

test('одно сообщение — один вопрос: то же сомнение не повторяется, другое заменяет прежнее, нет сомнений — снят', async () => {
  const at = Date.now() - 5 * MIN;
  const id = msg(`Booking Honda ADV 350 #9802\nFrom: ${dot(day(60))}\nContact: +7 900 000-00-03`, at);
  const doubt = { plate: '9802', from: day(60), to: day(68) };
  await read(id, doubt);
  const first = open(id);
  assert.equal(first.length, 1);
  // Автор поправил отчёт — ИИ читает снова и сомневается в том же
  journal.editMessage(id, `Booking Honda ADV 350 #9802\nFrom: ${dot(day(60))}\nContact: +7 900 000-00-03\nNote: helmet`);
  db.raw.prepare('DELETE FROM analyst_obs_checks WHERE message_id = ?').run(id);
  await read(id, doubt);
  assert.deepEqual(open(id).map((h) => h.id), first.map((h) => h.id), 'вопрос прежний');
  // Другое сомнение — прежний вопрос снят
  db.raw.prepare('DELETE FROM analyst_obs_checks WHERE message_id = ?').run(id);
  await read(id, { ...doubt, to: day(70) });
  assert.equal(open(id).length, 1);
  assert.notEqual(open(id)[0].id, first[0].id);
  // Сомнений больше нет
  db.raw.prepare('DELETE FROM analyst_obs_checks WHERE message_id = ?').run(id);
  await read(id, { verdict: 'ok', plate: '9802', from: day(60) });
  assert.equal(open(id).length, 0);
});

test('пока ждём ответа о записи — о том, чего не хватает, отдельно не спрашиваем', async () => {
  const id = msg(`Booking Honda ADV 350 #9802\nFrom: ${dot(day(80))}\nContact: +7 900 000-00-04`, Date.now() - 5 * MIN);
  await read(id, { plate: '9802', from: day(80), to: day(88) });
  assert.equal(open(id).length, 1);
  sent.length = 0;
  await aq.scanQuestions(Date.now());
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM analyst_questions WHERE key = ?').get(`fresh:${id}`).n, 0);
});

test('вопрос о записи с пересадкой — словами: машины и даты по порядку', () => {
  const p = parseMessage(REAL, REF);
  const rec = ob.recordOf({ kind: 'booking', status: 'ok', text: REAL, data: JSON.stringify({ plates: p.plates, fields: p.fields }) });
  const { parts, ...one } = rec;
  assert.equal(parts.length, 3);
  const words = gr.obsOptions({ record: { ...one, dTo: one.dFrom }, fix: rec, diff: ['parts'] }).map((o) => o.label).join('\n');
  assert.match(words, /#9801.*#9802.*#9801/s);
});

test('разовая правка #558: бронь тремя частями, вопросы сняты, про Forza — спросить; чужое и правленое человеком не трогает', async () => {
  const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
  const TRIO = 'AC61A7968C3002356B1D604CE6A82E68';
  const FORZA = 'AC8638887ADA42DDDEEBEBAB4AB0D3B4';
  const RENT = 'ACDA4566EEE8B534B343B78FED46F654';
  const old = Date.parse('2026-12-25T05:00:00Z');
  msg(trio('4596', '284', '2027-01-04', '2027-01-10', '2027-01-24', '2027-02-04', '+7 900 000-00-05'), old, { id: TRIO });
  msg(`Booking & delivery
Xmax300 #278

From: 25.12.26
To: 04.01.27

Forza300
From: 05.01.27
To: 09.01.27

Rent: 12,000 thb

Contact
+7 900 000-00-06`, old, { id: FORZA });
  msg(`Rented
Honda CB150R #3136
From: 12.12.26
To: 11.01.27
1 month: 12,500 thb
Total: 12,500 thb (received in cash)`, old, { id: RENT });
  // Как было до выкатки: бронь прочитана на один день, части потеряны
  const was = data(TRIO);
  run('UPDATE wa_messages SET data = ? WHERE id = ?', JSON.stringify({ ...was, fields: { ...was.fields, from: '2026-12-25', to: '2026-12-25', blocks: undefined } }), TRIO);
  run("INSERT INTO analyst_questions (at, key, deal, msg_id, fresh, question, state, data) VALUES (?, ?, ?, ?, 1, 'x', 'asked', '{}')", iso(old), `fresh:${TRIO}`, `group:${TRIO}`, TRIO);
  await swapBookings558();
  assert.deepEqual(partsOf(data(TRIO)).map((x) => [x.plate, x.from, x.to]), [
    ['4596', '2027-01-04', '2027-01-10'], ['284', '2027-01-10', '2027-01-24'], ['4596', '2027-01-24', '2027-02-04']]);
  assert.equal(db.raw.prepare('SELECT state FROM analyst_questions WHERE key = ?').get(`fresh:${TRIO}`).state, 'gone');
  assert.equal(row(TRIO).edited_by, null, 'перечитали сами — это не правка человека');
  const q = db.raw.prepare('SELECT * FROM analyst_questions WHERE key = ?').get(`fresh:${FORZA}`);
  assert.equal(q.state, 'queued');
  assert.equal(JSON.parse(q.data).guess, '7051');
  assert.match(db.getSetting('fix:swap-bookings-558'), /4596 → 284 → 4596, 3136, 278/);

  // Ночью ждёт, утром спрашивает; «Yes» — Forza 7051 встаёт на свои дни
  const T = Date.parse('2026-12-26T10:00:00+07:00');
  sent.length = 0;
  await aq.scanQuestions(Date.parse('2026-12-26T00:30:00+07:00'));
  assert.equal(sent.filter((x) => x.quoted?.id === FORZA).length, 0);
  await aq.scanQuestions(T);
  const asked = sent.filter((x) => x.quoted?.id === FORZA);
  assert.equal(asked.length, 1);
  assert.match(asked[0].text, /Forza300 for 05\.01–09\.01: is it #7051\?/);
  msg('Yes', T + MIN, { quotedId: asked[0].id });
  await aq.scanQuestions(T + 2 * MIN);
  assert.deepEqual(partsOf(data(FORZA)).map((x) => [x.plate, x.from, x.to]), [['278', '2026-12-25', '2027-01-04'], ['7051', '2027-01-05', '2027-01-09']]);

  // Второй запуск ничего не делает; отчёт, исправленный человеком, не перечитываем
  run('UPDATE wa_messages SET data = ?, edited_by = ? WHERE id = ?', JSON.stringify({ ...was, fields: { ...was.fields, blocks: undefined } }), 'admin@test', TRIO);
  await swapBookings558();
  db.setSetting('fix:swap-bookings-558', '');
  await swapBookings558();
  assert.equal(partsOf(data(TRIO)), null);
});
