// 📅 Возврат раньше выдачи (решение владельца 26.12): «From 31.01, To 13.01, 14 days» — это и 31.01–13.02, и 31.12–13.01.
// Аналитик сначала смотрит заявку и переписку клиента: срок там есть — исправляет сам; нет — спрашивает автора и
// предлагает только возможные сроки. ИИ — подставной, данные выдуманные.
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
    const id = `rd${++wid}`;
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
const rd = await import('../src/reportDates.js');
const links = await import('../src/requestLinks.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { invalidateStatuses, statusHistories } = await import('../src/vehicleStatus.js');
const { shiftMonths } = await import('../src/util.js');

db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: '603@g.us' }));
db.setSetting('analyst.dry', '0');
db.setSetting('analyst.dry_exit', '1');

const MIN = 60e3;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const plus = (d, k) => new Date(Date.parse(`${d}T00:00:00Z`) + k * DAY).toISOString().slice(0, 10);
// 5-е число: месяц и до, и после — ещё впереди
let FROM = `${plus(iso(now).slice(0, 10), 40).slice(0, 7)}-05`;
if (Date.parse(FROM) < now + 34 * DAY) FROM = shiftMonths(FROM, 1);
const TO = plus(FROM, 13);
const EARLY = { from: shiftMonths(FROM, -1), to: shiftMonths(TO, -1) };
const dot = (d) => `${d.slice(8)}.${d.slice(5, 7)}.${d.slice(2, 4)}`;
const dm = (d) => `${d.slice(8)}.${d.slice(5, 7)}`;
const AUTHOR = '66800000603';
let n = 0;
const msg = (text, extra = {}) => {
  const id = `T603_${++n}`;
  journal.storeMessage({ id, source: 'live', ts: iso(now - 5 * MIN), author: AUTHOR, authorName: 'Test Writer', text, mediaCount: 0, ...extra });
  invalidateFleet(); invalidateStatuses();
  return id;
};
const row = (id) => db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(id);
const fields = (id) => JSON.parse(row(id).data).fields;
const hyps = (id) => db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE target = ? ORDER BY id").all(`msg:${id}`).map((h) => ({ ...h, data: JSON.parse(h.data) }));
const read = (id, over = {}) => ob.checkObserver({ now, propose: an.proposeNow, ids: [id],
  ask: async () => [{ id: 'M1', verdict: 'ok', kind: '', plate: '', plateFrom: '', plateTo: '', from: '', to: '', confidence: 96, why: 'test', ...over }] });
const reply = async (text, quotedId) => {
  journal.storeMessage({ id: `T603_a${++n}`, source: 'live', ts: iso(Date.now() + 1000), author: AUTHOR, authorName: 'Test Writer', text, mediaCount: 0, quotedId });
  await aq.scanQuestions(Date.now() + 2000);
};
const request = (phone, from, to, chat = null) => Number(db.raw.prepare(`INSERT INTO requests (created_at, channel, client_chat_id, client_name, client_phone, vehicle_type, model, date_from, date_to, status)
  VALUES (?, 'whatsapp', ?, 'Test Client', ?, 'car', 'MG ZS', ?, ?, 'new')`).run(iso(now - 2 * DAY), chat || `${phone.replace(/\D/g, '')}@c.us`, phone, from, to).lastInsertRowid);
const booking = (plate, phone, days = '14 days') => `Booking\nTest Car MG ZS #${plate}\n\nFrom: ${dot(FROM)}\nTo: ${dot(EARLY.to)}\n${days}\n\nRent: 13,600 thb\nContact: ${phone}`;

for (const plate of ['7441', '7442', '7443', '7444', '7445', '7446', '7447']) {
  saveVehicle({ plate, type: 'car', brand: 'MG', model: 'ZS', clientModel: 'MG ZS' }, 'admin@test');
}

test('возможные сроки: 31.01–13.01 на 14 дней — это 31.01–13.02 и 31.12–13.01; прошедшие и не сходящиеся с днями — нет', () => {
  assert.deepEqual(rd.possibleSpans('booking', '2027-01-31', '2027-01-13', '2026-12-26', 14),
    [{ from: '2027-01-31', to: '2027-02-13', why: 'to' }, { from: '2026-12-31', to: '2027-01-13', why: 'from' }]);
  assert.deepEqual(rd.possibleSpans('booking', '2027-01-31', '2027-01-13', '2027-01-05', 14).map((x) => x.why), ['to'], '31.12 уже прошло');
  assert.deepEqual(rd.possibleSpans('booking', '2027-01-20', '2027-01-10', '2027-01-01', 10), [{ from: '2027-01-10', to: '2027-01-20', why: 'swap' }], 'даты поменяли местами');
  assert.deepEqual(rd.possibleSpans('booking', '2027-01-10', '2027-01-20', '2027-01-01', 10), [], 'даты в порядке');
  assert.deepEqual(rd.possibleSpans('issue', '2026-12-30', '2026-12-09', '2026-11-30', 9), [{ from: '2026-11-30', to: '2026-12-09', why: 'from' }], 'выдали в день отчёта');
  assert.equal(shiftMonths('2027-01-31', 1), null);
});

test('дата в переписке: цифрами, по-русски, по-английски, «с 10 по 13 февраля»', () => {
  for (const s of ['прилетаем 31.01', '31 января', 'Jan 31', '31st of Jan'.replace(' of', ''), 'с 31 января']) assert.ok(rd.dateSaid('2027-01-31', s), s);
  for (const s of ['с 10 по 13 февраля', '10–13.02', '13 февраля']) assert.ok(rd.dateSaid('2027-02-13', s), s);
  assert.ok(rd.dateSaid('2027-02-10', 'с 10 по 13 февраля'));
  assert.ok(!rd.dateSaid('2027-01-13', '13 февраля'));
  assert.ok(rd.hasDate('31.01 - 13.02') && rd.hasDate('till Feb 3') && !rd.hasDate('option 2'));
});

test('срок есть в заявке клиента — исправляет сам, сразу; в связи с заявкой даты те же; «Отменить» возвращает', async () => {
  sent.length = 0;
  const r = request('+66 80 000 7441', FROM, TO);
  const id = msg(booking('7441', '+66 80 000 7441'));
  db.setSetting('request_links_since', iso(now - 3 * DAY));
  await links.scanRequestLinks(now);
  await read(id, { verdict: 'fix', kind: 'booking', plate: '7441', from: EARLY.from, to: EARLY.to });
  assert.equal(fields(id).from, FROM, 'догадке ИИ не верим');
  assert.equal(fields(id).to, TO);
  assert.equal(sent.length, 0, 'не спрашивает');
  const act = db.raw.prepare("SELECT * FROM analyst_actions WHERE target = ? AND state = 'applied'").get(`msg:${id}`);
  const dt = JSON.parse(act.data).dateTypo;
  assert.equal(act.rule, 'date_typo');
  assert.equal(dt.proof.src, 'request');
  assert.equal(dt.proof.requestId, r);
  assert.equal(db.raw.prepare('SELECT date_to FROM request_links WHERE ref = ?').get(`group:${id}`)?.date_to, TO);
  await an.undoAction(act.id, { email: 'admin@test', name: 'Admin', role: 'admin' });
  assert.equal(fields(id).to, EARLY.to);
  await an.scanAnalyst(now);
  assert.equal(fields(id).to, EARLY.to, 'отменили — второй раз сам не правит');
});

test('в заявке дат нет, но они названы в переписке — тоже сам', async () => {
  sent.length = 0;
  request('+66 80 000 7442', null, null, '66800007442@c.us');
  db.raw.prepare("INSERT INTO bot_chats (chat_key, channel, address, name, phone, created_at, last_at) VALUES ('wa:66800007442@c.us', 'whatsapp', '66800007442@c.us', 'Test', '66800007442', ?, ?)").run(iso(now - DAY), iso(now - DAY));
  db.raw.prepare("INSERT INTO bot_messages (chat_key, at, who, text) VALUES ('wa:66800007442@c.us', ?, 'client', ?)").run(iso(now - DAY), `Hi! I need a car ${dm(EARLY.from)} - ${dm(EARLY.to)}`);
  const id = msg(booking('7442', '+66 80 000 7442'));
  await read(id);
  assert.equal(fields(id).from, EARLY.from);
  assert.equal(fields(id).to, EARLY.to);
  assert.equal(sent.length, 0);
});

test('нигде нет — вопрос автору сразу, только возможные сроки; «2» — второй срок', async () => {
  sent.length = 0;
  const id = msg(booking('7443', '+66 80 000 7443'));
  await read(id);
  assert.equal(fields(id).to, EARLY.to, 'сам не угадывает');
  assert.equal(sent.length, 1);
  const text = sent[0].text;
  assert.match(text, /can't be before the start\. Which dates are right\?/);
  assert.ok(text.includes(`1. ${dm(FROM)}–${dm(TO)}`), text);
  assert.ok(text.includes(`2. ${dm(EARLY.from)}–${dm(EARLY.to)}`), text);
  assert.match(text, /3\. other dates/);
  assert.doesNotMatch(text, /as written/);
  const h = hyps(id)[0];
  assert.equal(h.data.best, null, 'какой срок верный, портал не знает');
  await assert.rejects(an.decideHypothesis(h.id, 'keep', { email: 'admin@test', name: 'Admin', role: 'admin' }), (e) => e.code === 'bad_answer');
  await reply('2', sent[0].id);
  assert.equal(fields(id).from, EARLY.from);
  assert.equal(fields(id).to, EARLY.to);
  assert.equal(hyps(id)[0].state, 'yes');
});

test('ответ самими датами — тот же срок; «другие даты» — просит написать, потом читает отчёт заново', async () => {
  sent.length = 0;
  const a = msg(booking('7444', '+66 80 000 7444'));
  await read(a);
  await reply(`Ahh yes. ${dm(FROM)}. - ${dm(TO)}.`, sent[0].id);
  assert.equal(fields(a).to, TO);
  sent.length = 0;
  const b = msg(booking('7445', '+66 80 000 7445'));
  await read(b);
  const q = sent[0].id;
  await reply('3', q);
  assert.match(sent.at(-1).text, /What are the right dates\?/);
  const want = { from: plus(FROM, 2), to: plus(FROM, 9) };
  let reread = false;
  gr.setReader(an.proposeNow, async () => { reread = true; return [{ id: 'M1', verdict: 'fix', kind: 'booking', plate: '7445', plateFrom: '', plateTo: '', from: want.from, to: want.to, confidence: 96, why: 'answer' }]; });
  await reply(`${dm(want.from)} - ${dm(want.to)}`, q);
  for (let i = 0; i < 40 && !reread; i += 1) await new Promise((ok) => { setTimeout(ok, 100); });
  await new Promise((ok) => { setTimeout(ok, 200); });
  gr.setReader(null);
  assert.equal(fields(b).from, want.from, 'даты из ответа автора');
  assert.equal(fields(b).to, want.to);
});

test('пока не выяснили, бронь держит машину до ближайшего возможного возврата, а не один день', () => {
  msg(booking('7446', '+66 80 000 7446'));
  const b = statusHistories().get('7446')?.bookings.find((x) => x.from === FROM);
  assert.equal(b?.to, TO);
});

test('заявка привязана к отозванному отчёту — связь убирается, у повтора переходит на сам отчёт', async () => {
  const r = request('+66 80 000 7447', FROM, TO);
  const id = msg(booking('7447', '+66 80 000 7447'));
  await links.scanRequestLinks(now);
  assert.equal(links.linkState(r, `group:${id}`), 'linked');
  db.raw.prepare("UPDATE wa_messages SET status = 'ignored' WHERE id = ?").run(id);
  await links.scanRequestLinks(now);
  assert.equal(links.linkState(r, `group:${id}`), null);
  db.raw.prepare("UPDATE wa_messages SET status = 'ok' WHERE id = ?").run(id);
  await links.scanRequestLinks(now);
  assert.equal(links.linkState(r, `group:${id}`), 'linked', 'вернули отчёт — привязал снова');
});
