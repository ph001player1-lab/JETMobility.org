// 📖 Отчёты рабочей группы первым читает ИИ, сразу (решение владельца 24.12): видит машину, её брони и прошлые
// сообщения автора; здравый смысл проверяет код; сошлось — исправляет сам, сомнение — вопрос автору сразу, без очереди
// и перерыва; поправка «Correction …» правит прошлый отчёт. ИИ — подставной, данные выдуманные.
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
    const id = `gr${++wid}`;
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
const an = await import('../src/analyst.js');
const ob = await import('../src/analystObserver.js');
const aq = await import('../src/analystQuestions.js');
const gr = await import('../src/groupReader.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet, getPortalSnapshot } = await import('../src/fleet.js');
const { invalidateStatuses } = await import('../src/vehicleStatus.js');

db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: '487@g.us' }));
db.setSetting('analyst.dry', '0');
db.setSetting('analyst.dry_exit', '1');

const MIN = 60e3;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const day = (k) => new Date(now + 7 * HOUR + k * DAY).toISOString().slice(0, 10);
const dot = (d) => `${d.slice(8)}.${d.slice(5, 7)}.${d.slice(2, 4)}`;
const AUTHOR = '66800000487';
let n = 0;
const msg = (text, ms = now - 5 * MIN, extra = {}) => {
  const id = `T487_${++n}`;
  journal.storeMessage({ id, source: 'live', ts: iso(ms), author: AUTHOR, authorName: 'Test Writer', text, mediaCount: 0, ...extra });
  invalidateFleet(); invalidateStatuses();
  return id;
};
const row = (id) => db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(id);
const data = (id) => JSON.parse(row(id).data);
const check = (id) => db.raw.prepare('SELECT verdict FROM analyst_obs_checks WHERE message_id = ?').get(id)?.verdict;
const hyps = () => db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE kind = 'obs' ORDER BY id").all().map((h) => ({ ...h, data: JSON.parse(h.data) }));
const answer = (over) => ({ id: 'M1', verdict: 'ok', kind: '', plate: '', plateFrom: '', plateTo: '', from: '', to: '', confidence: 96, why: 'test', ...over });
const read = (id, over, at = now) => ob.checkObserver({ now: at, propose: an.proposeNow, ids: [id], ask: async () => [answer(over)] });

for (const [plate, model] of [['8701', 'ADV 350'], ['8702', 'ADV 350'], ['8703', 'Forza 300']]) {
  saveVehicle({ plate, type: 'scooter', brand: 'Honda', model, clientModel: `Honda ${model}` }, 'admin@test');
}

test('подсказка для ИИ: машина, её брони, клиент — последние 4 цифры, похожий номер, прошлое сообщение', async () => {
  msg(`Booking Honda ADV 350 #8701\nFrom: ${dot(day(5))}\nTo: ${dot(day(12))}\nContact: +7 900 000-11-22 Test Client`, now - 60 * MIN);
  const id = msg(`Rented Honda ADV 350 #8711\nFrom: ${dot(day(0))}\nTo: ${dot(day(3))}\nContact: +7 900 000-33-44`);
  await getPortalSnapshot();
  const ctx = gr.contextOf(row(id)).join('\n');
  assert.match(ctx, /#8711: no such vehicle in the fleet; similar plates: #8701/);
  assert.match(ctx, /P1 \(earlier message of the author/);
  assert.match(ctx, /\[phone …1122\]/);
  assert.ok(!/900 000/.test(ctx), 'телефон целиком ИИ не показываем');
  const own = gr.contextOf(row(msg('Extend rent #8701 till tomorrow'))).join('\n');
  assert.match(own, new RegExp(`#8701 Honda ADV 350: booking ${day(5)}…${day(12)} client …1122`));
});

test('здравый смысл: дата есть в тексте, дни и сумма сходятся, номер из парка, прошедшие даты — нет', () => {
  assert.ok(gr.dateInText('2027-01-03', 'From 3.01.217'));
  assert.ok(gr.dateInText('2027-01-03', '3 Jan'));
  assert.ok(!gr.dateInText('2027-01-03', 'From 13.01'));
  const r = row(msg(`Rented\nHonda ADV 350 #8702\nFrom: ${dot(day(0))}\nTo: ${dot(day(9))}`));
  const rec = ob.recordOf(r);
  assert.deepEqual(gr.senseOf(r, { ...rec, dTo: day(9) }, ['dTo']), []);
  assert.deepEqual(gr.senseOf(r, { ...rec, dTo: day(15) }, ['dTo']), ['date']);
  assert.ok(gr.senseOf(r, { ...rec, dFrom: day(9), dTo: day(0) }, ['dFrom', 'dTo']).includes('order'));
  assert.deepEqual(gr.senseOf(r, { ...rec, main: ['9999'] }, ['plate']), ['plate']);
  assert.deepEqual(gr.senseOf(r, { ...rec, main: ['8703'] }, ['plate']).sort(), ['client', 'plate'], 'другая модель, номера нет в тексте');
});

test('всё сошлось и ИИ уверен — исправляет сам', async () => {
  const id = msg(`Rented Honda ADV 350 #8702\nFrom: ${dot(day(0))}\nTo: ${dot(day(4))}\nNo sorry, return date is ${dot(day(6))}`);
  await read(id, { verdict: 'fix', kind: 'issue', plate: '8702', from: day(0), to: day(6) });
  assert.equal(data(id).fields.to, day(6));
  assert.equal(row(id).edited_by, 'ai:analyst');
  assert.equal(check(id), 'fixed');
});

test('сомнение — вопрос автору сразу, ответом на его отчёт, без перерыва для других вопросов; «1» — внёс', async () => {
  sent.length = 0;
  const id = msg(`Booking Honda Forza 300 #8703\nFrom: ${dot(day(20))}\nContact: +7 900 000-55-66`);
  // Даты возврата в отчёте нет: ИИ уверен, но взять её неоткуда
  await read(id, { verdict: 'fix', kind: 'booking', plate: '8703', from: day(20), to: day(28) });
  assert.equal(data(id).fields.to ?? null, null, 'сам не поправил');
  assert.equal(sent.length, 1, 'вопрос ушёл сразу');
  assert.equal(sent[0].quoted?.id, id);
  assert.match(sent[0].text, /Honda Forza 300 #8703: I can't clearly see the return date in this report\. Is it /);
  assert.match(sent[0].text, new RegExp(`1\\W+yes, .*${dot(day(28)).replace(/\./g, '\\.')}`));
  assert.doesNotMatch(sent[0].text, /not given|\?–|–\?/);
  assert.equal(db.getSetting('analyst.q_last') || '', '', 'перерыв 2 часа не начинается');
  assert.ok(!an.analystCounts().waiting, 'владельцу в «Ждут вас» не идёт');
  const q = db.raw.prepare("SELECT * FROM analyst_questions WHERE deal LIKE 'hyp:%' ORDER BY id DESC").get();
  assert.equal(q.state, 'asked');
  journal.storeMessage({ id: 'T487_a1', source: 'live', ts: iso(Date.now() + 1000), author: AUTHOR, authorName: 'Test Writer', text: '1', mediaCount: 0, quotedId: sent[0].id });
  await aq.scanQuestions(Date.now() + 2000);
  assert.equal(data(id).fields.to, day(28), 'ответ «1» — как прочитал ИИ');
});

test('ответ своими словами — дописан в отчёт, прежний вопрос закрыт, отчёт читается заново', async () => {
  sent.length = 0;
  const id = msg(`Booking Honda Forza 300 #8703\nFrom: ${dot(day(40))}\nContact: +7 900 000-77-88`);
  await read(id, { verdict: 'fix', kind: 'booking', plate: '8703', from: day(40), to: day(48) });
  assert.equal(sent.length, 1);
  let reread = null;
  gr.setReader(an.proposeNow, async (rows) => { reread = rows; return [answer({ verdict: 'fix', kind: 'booking', plate: '8703', from: day(40), to: day(50) })]; });
  journal.storeMessage({ id: 'T487_a2', source: 'live', ts: iso(Date.now() + 1000), author: AUTHOR, authorName: 'Test Writer', text: `till ${dot(day(50))} please`, mediaCount: 0, quotedId: sent[0].id });
  await aq.scanQuestions(Date.now() + 2000);
  const h = hyps().filter((x) => x.data.messageId === id);
  assert.equal(h[0].state, 'gone');
  assert.match(data(id).analystAdd, /till/);
  for (let i = 0; i < 40 && !reread; i += 1) await new Promise((ok) => { setTimeout(ok, 100); });
  assert.equal(reread?.[0]?.id, id, 'ИИ читает отчёт снова, вместе с ответом');
  await new Promise((ok) => { setTimeout(ok, 200); });
  assert.equal(data(id).fields.to, day(50), 'дата из ответа — внесена');
  gr.setReader(null);
});

test('отчёт верен сам по себе, а ИИ назвал дату, которой в нём нет, — не меняем и не спрашиваем', async () => {
  sent.length = 0;
  const id = msg(`Booking Honda Forza 300 #8703\nFrom: ${dot(day(80))}\nTo: ${dot(day(85))}\nContact: +7 900 000-10-20`);
  await read(id, { verdict: 'fix', kind: 'booking', plate: '8703', from: day(80), to: day(88) });
  assert.equal(data(id).fields.to, day(85));
  assert.equal(sent.length, 0);
  assert.equal(check(id), 'ok');
});

test('«Correction …» правит прошлый отчёт автора, а сама не становится второй бронью', async () => {
  const first = msg(`Booking Honda ADV 350 #8701\nFrom: ${dot(day(60))}\nTo: ${dot(day(70))}\nContact: +7 900 000-99-00`, now - 4 * MIN);
  const fix = msg('Correction\nBooking Honda ADV 350 #8702', now - 3 * MIN);
  const prev = gr.previousOf(row(fix));
  assert.equal(prev[0].id, first, 'P1 — последний отчёт автора');
  await read(fix, { verdict: 'fix', kind: 'booking', plate: '8702', from: day(60), to: day(70), corrects: 'P1' });
  assert.deepEqual(data(first).plates.filter((p) => p.role === 'main').map((p) => p.plate), ['8702']);
  assert.equal(data(first).fields.to, day(70));
  assert.equal(row(fix).kind, 'note', 'сама поправка — заметка');
  assert.equal(check(fix), 'fixed');
});

test('отчёт сам себе противоречит («10 days», а даты на 22) — спросить автора', async () => {
  sent.length = 0;
  const id = msg(`Extension\nHonda ADV 350 #8702\nFrom: ${dot(day(1))}\nTo: ${dot(day(22))}\n10 days`);
  const d = gr.selfDoubt(row(id), ob.recordOf(row(id)));
  assert.equal(d?.dTo, day(10));
  await read(id, { kind: 'extension', plate: '8702', from: day(1), to: day(22) });
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /number of days does not match/);
});

test('старое сообщение: даты правит сам, машину и деньги — только с ответом', async () => {
  const id = msg(`Rented Honda ADV 350 #8701\nFrom: ${dot(day(-9))}\nTo: ${dot(day(3))}\nsorry ${dot(day(5))}`, now - 9 * DAY);
  await read(id, { verdict: 'fix', kind: 'issue', plate: '8701', from: day(-9), to: day(5) });
  assert.equal(data(id).fields.to, day(5));
  const other = msg(`Rented Honda ADV 350 #8701 8702\nFrom: ${dot(day(-8))}\nTo: ${dot(day(4))}`, now - 8 * DAY);
  sent.length = 0;
  await read(other, { verdict: 'fix', kind: 'issue', plate: '8702', from: day(-8), to: day(4) });
  assert.equal(row(other).edited_by, null);
  assert.equal(sent.length, 0, 'старый вопрос — в общей очереди, не сразу');
});

test('ИИ промолчал про сообщение дважды — «не понял», а не вопрос каждые 5 минут', async () => {
  const id = msg('Honda ADV 350 #8701 blue 77 something');
  const silent = () => ob.checkObserver({ now, propose: an.proposeNow, ids: [id], ask: async () => [] });
  await silent();
  assert.equal(check(id), undefined);
  await silent();
  assert.equal(check(id), 'unclear');
});
