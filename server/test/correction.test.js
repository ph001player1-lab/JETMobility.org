// ✏️ «Correction / Honda CRV #7323» (решение владельца 27.12): ответ на альбом — это ответ на отчёт с его фото; номер в
// отчёте меняет код, ещё до ИИ, а уже верный — не трогает и ни о чём не спрашивает. Перед любым вопросом код ищет ответ
// сам, а вопрос с непонятным текстом людям не уходит. Три настоящих случая — test/fixtures/corrections.json, без личных данных.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();
const sent = [];
let wid = 0;
const stub = http.createServer((rq, rs) => {
  let raw = '';
  rq.on('data', (c) => { raw += c; });
  rq.on('end', () => {
    const id = `cor${++wid}`;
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
const { recordOf } = await import('../src/reportRecord.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { invalidateStatuses } = await import('../src/vehicleStatus.js');
const { quotedMessage } = await import('../src/quotedReport.js');
const { saysCorrection, platesIn, onlyPlate } = await import('../src/correctionText.js');
const { alreadyAnswered, unclearText } = await import('../src/askGuard.js');
const { collectErrors, lastErrors } = await import('../src/errorLog.js');
const { getPortalSnapshot } = await import('../src/fleet.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { bangkokDay } = await import('../src/util.js');

db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: '647@g.us' }));
db.setSetting('analyst.dry', '0');
db.setSetting('analyst.dry_exit', '1');

const MIN = 60e3;
const HOUR = 60 * MIN;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const AUTHOR = '66800000647';
const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const row = (id) => db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(id);
const main = (id) => recordOf(row(id)).main;
const verdict = (id) => db.raw.prepare('SELECT verdict FROM analyst_obs_checks WHERE message_id = ?').get(id)?.verdict;
const questions = () => db.raw.prepare('SELECT * FROM analyst_questions ORDER BY id').all();
const car = (plate, brand, model) => saveVehicle({ plate, type: 'scooter', brand, model, clientModel: `${brand} ${model}` }, 'admin@test.dev');
const fresh = () => { invalidateStatuses(); invalidateFleet(); };
let n = 0;
const msg = (text, ms, extra = {}) => {
  const id = extra.id || `T647_${++n}`;
  journal.storeMessage({ id, source: 'live', ts: iso(ms), author: AUTHOR, authorName: 'Test Writer', text, mediaCount: 0, ...extra });
  fresh();
  return id;
};
/** Отчёт с фото, как его присылает WhatsApp: пустая запись альбома и текст отдельно */
const withAlbum = (text, ms) => {
  const album = msg('', ms, { id: `T647_ALB${++n}` });
  return { album, id: msg(text, ms + 1000, { albumId: album, mediaCount: 18 }) };
};
// Код читает поправку до ИИ. ИИ здесь — ловушка: позвали — запомнили
let asked = [];
const read = (id, at = now) => ob.checkObserver({ now: at, propose: an.proposeNow, ids: [id], ask: async (rows) => { asked.push(...rows.map((r) => r.id)); return []; } });
const start = () => { asked = []; sent.length = 0; for (const t of ['analyst_actions', 'analyst_hypotheses', 'analyst_questions', 'wa_message_plates', 'wa_messages']) run(`DELETE FROM ${t}`); };

const CASES = JSON.parse(fs.readFileSync(new URL('./fixtures/corrections.json', import.meta.url), 'utf8'));
for (const c of CASES) {
  test(`настоящий случай ${c.ts.slice(0, 10)}: «${c.correction.replace(/\s+/g, ' ')}» ответом на альбом — номер исправлен, вопроса нет`, async () => {
    start();
    for (const [plate, brand, model] of c.fleet) car(plate, brand, model);
    const { album, id } = withAlbum(c.report, now - 2 * HOUR);
    assert.equal(quotedMessage(album).id, id, 'ответ на альбом — ответ на отчёт');
    assert.deepEqual(main(id), [c.was]);
    const fix = msg(c.correction, now - HOUR, { quotedId: album });
    await read(fix);
    assert.deepEqual(main(id), [c.right], 'номер в отчёте верный');
    assert.equal(row(id).edited_by, 'ai:analyst');
    assert.deepEqual(asked, [], 'ИИ не понадобился');
    assert.equal(sent.length, 0);
    assert.equal(questions().length, 0, 'людей ни о чём не спросили');
    assert.equal(verdict(fix), 'ok');
    // Номер уже верный (его исправил Аналитик) — поправка ничего не меняет и не спрашивает
    const again = msg(c.correction.replace('Correction', 'Corection'), now - 30 * MIN, { quotedId: album });
    await read(again);
    assert.deepEqual(main(id), [c.right]);
    assert.deepEqual(asked, []);
    assert.equal(questions().length, 0);
    assert.equal(verdict(again), 'ok');
  });
}

test('поправка с опечатками, по-русски и по-английски; прежний номер назван словами', () => {
  for (const t of ['Correction', 'Corection:', 'CORRECTIONS', 'correcton #7323', 'Sorry, typo', 'исправление', 'Исправлние', 'поправка по номеру', 'опечатка', 'не тот номер', 'not the right plate', 'แก้ไขทะเบียน']) {
    assert.equal(saysCorrection(t), 'sure', t);
  }
  assert.equal(saysCorrection('wrong plate'), 'maybe');
  assert.equal(saysCorrection('Correct, #5951 is back'), 'maybe');
  for (const t of ['Rented\nHonda ADV350 #5951', 'Connection lost', 'Collection at 10', 'Direction to office', 'Отправил клиенту', 'Booking\nCorrection of dates later', '']) assert.equal(saysCorrection(t), null, t);

  const known = (p) => ['7323', '350'].includes(p);
  for (const t of ['Correction: #7323 not #7232', 'correction #7232 → #7323', 'Исправление: не #7232, а #7323', 'correction, #7323 instead of #7232', 'поправка: вместо #7232 #7323', 'correct plate: was #7232 now #7323']) {
    const { said, was } = platesIn(t, known);
    assert.deepEqual(said.filter((p) => !was.has(p)), ['7323'], t);
    assert.deepEqual([...was], ['7232'], t);
  }
  assert.deepEqual(platesIn('Correction Honda CRV 7323, contact +66 80 000 7323', known).said, ['7323'], 'номер без «#» — если он есть в парке; телефон — не номер');
  assert.deepEqual(platesIn('Correction: rent 7323 thb', known).said, [], 'сумма — не номер');

  const isCar = (w) => ['honda', 'crv'].includes(w);
  assert.equal(onlyPlate('Correction\n\nHonda CRV #7323', ['7323'], isCar), true);
  assert.equal(onlyPlate('Correction Honda CRV #7323, till 16.01', ['7323'], isCar), false, 'дата — прочитает ИИ');
  assert.equal(onlyPlate('Correction #7323 deposit 5,000 thb', ['7323'], isCar), false, 'сумма — прочитает ИИ');
});

test('поправка без ответа на отчёт — к своему свежему отчёту с похожим номером; чужое и далёкое не трогает', async () => {
  start();
  const id = msg('Rented\nHonda CR-V #7232\n\nFrom: 27.12.26\nTo: 16.01.27\n21 days', now - 40 * MIN);
  const fix = msg('sorry, wrong plate #7323', now - 30 * MIN);
  await read(fix);
  assert.deepEqual(main(id), ['7323']);
  assert.deepEqual(asked, []);

  start();
  const other = msg('Rented\nYamaha Filano #1765\n\nFrom: 27.12.26\nTo: 16.01.27\n21 days', now - 40 * MIN);
  const far = msg('Correction #7323', now - 30 * MIN);
  await read(far);
  assert.deepEqual(main(other), ['1765'], 'другая модель и непохожий номер — не наш отчёт');
  assert.deepEqual(asked, [far], 'неясно, что исправляют, — читает ИИ');

  // «Неверный номер #1765» — ошибочный стоит в отчёте, а верного не назвали: молчать нельзя, читает ИИ
  asked = [];
  const bad = msg('неверный номер #1765', now - 20 * MIN, { quotedId: other });
  await read(bad);
  assert.deepEqual(main(other), ['1765']);
  assert.deepEqual(asked, [bad]);
});

test('«Correct, … is back» — подтверждение; отчёт, исправленный человеком, и номер не из парка — не меняем', async () => {
  start();
  const id = msg('Rented\nHonda ADV350 #5954\n\nFrom: 23.12.26\nTo: 06.01.27\n15 days', now - 50 * MIN);
  await read(msg('Correct, #5951 is back in the office', now - 45 * MIN, { quotedId: id }));
  assert.deepEqual(main(id), ['5954']);
  await read(msg('Correction\nHonda ADV350 #5999', now - 44 * MIN, { quotedId: id }));
  assert.deepEqual(main(id), ['5954'], 'номера 5999 в парке нет');
  run("UPDATE wa_messages SET edited_by = 'boss@test.dev' WHERE id = ?", id);
  await read(msg('Correction\nHonda ADV350 #5951', now - 43 * MIN, { quotedId: id }));
  assert.deepEqual(main(id), ['5954'], 'исправлял человек — его запись главная');
});

test('в поправке есть и другое («till 20.01») — номер меняет код, остальное читает ИИ', async () => {
  start();
  const id = msg('Rented\nHonda CR-V #7232\n\nFrom: 27.12.26\nTo: 16.01.27\n21 days', now - 50 * MIN);
  const fix = msg('Correction\nHonda CRV #7323\ntill 20.01.27', now - 40 * MIN, { quotedId: id });
  await read(fix);
  assert.deepEqual(main(id), ['7323']);
  assert.deepEqual(asked, [fix]);
});

test('ИИ видит отчёт, даже если ответили на альбом; старый вопрос о номере снимается молча', async () => {
  start();
  const { album, id } = withAlbum('Rented\nHonda CR-V #7232\n\nFrom: 27.12.26\nTo: 16.01.27\n21 days', now - 2 * HOUR);
  const note = msg('Fuel was 50% actually', now - HOUR, { quotedId: album });
  assert.equal(gr.previousOf(row(note)).some((x) => x.id === id), true);
  assert.match(gr.contextOf(row(note), { now }).join('\n'), /this message replies to it/);
  const fix = msg('Correction\n\nHonda CRV #7323', now - 50 * MIN, { quotedId: album });
  run("INSERT INTO analyst_questions (at, key, deal, msg_id, plate, fresh, question, state, asked_at, sent_id, data) VALUES (?, ?, ?, ?, NULL, 1, 'q', 'asked', ?, 'old1', ?)",
    iso(now), `msg:${fix}`, `msg:${fix}`, fix, iso(now), JSON.stringify({ kind: 'msg', question: 'What did you want to correct?' }));
  await read(fix);
  assert.equal(questions()[0].state, 'gone');
  assert.equal(sent.length, 0, 'людям ничего не пишем');
});

test('ответ уже есть — в сообщении, в отчёте или в портале: не спрашиваем; сомнение — спрашиваем', async () => {
  start();
  const { album, id } = withAlbum('Rented\nHonda CR-V #7323\n\nFrom: 27.12.26\nTo: 16.01.27\n21 days\n\nDeposit: 10,000 thb\n\nContact\n+66 80 000 0000', now - 2 * HOUR);
  const note = row(msg('Correction\nHonda CRV #7323', now - HOUR, { quotedId: album }));
  assert.equal(alreadyAnswered(note, 'What exactly needs to be corrected in this report?')?.where, 'report');
  assert.equal(alreadyAnswered(row(id), 'What is the plate number?')?.where, 'message');
  assert.equal(alreadyAnswered(row(id), 'What is the return date?')?.where, 'message');
  assert.equal(alreadyAnswered(row(id), 'Please add the contact and the deposit')?.where, 'message');
  assert.equal(alreadyAnswered(row(id), 'What is the mileage?'), null, 'пробега в отчёте нет');
  assert.equal(alreadyAnswered(row(id), 'Is the deposit 10,000 or 15,000 thb?'), null, 'сомнение — это вопрос по делу');
  assert.equal(await aq.askAboutMessage(row(id), 'What is the plate number?', now), false);
  assert.equal(questions().length, 0);
});

test('непонятный текст людям не уходит, виден в «Обучении»; слова на месте — вопрос возвращается', async () => {
  for (const t of ['1. rented\n2. r other from 08.09', '1. rented\n2. rented', '1. yes\n2.', 'Is it pickup_task?', 'until undefined', '[object Object]', '']) assert.ok(unclearText(t), t);
  for (const t of ['Is it until 06.01?\n1. rented from 08.09 until 06.01\n2. another date (please write it)', '@nick_name which plate?', 'See https://staff.example.com/a_b', 'Honda CR-V #7323: a new booking?\n1. yes\n2. no']) assert.equal(unclearText(t), null, t);

  start();
  run("INSERT INTO analyst_questions (at, key, deal, plate, fresh, question, state, data) VALUES (?, 'hyp:9:1', 'hyp:9', '7323', 0, 'q', 'gone', ?)",
    iso(now), JSON.stringify({ kind: 'hyp', hypId: 9, badText: 'код вместо слов: «r other»', badAt: iso(now) }));
  collectErrors();
  const e = lastErrors(30).find((x) => x.area === 'question');
  assert.equal(e?.now, 'код вместо слов: «r other»');
  assert.equal(e?.type, 'unclear');
});

test('аренда без даты возврата: вопрос по-человечески, дату из ответа («until 10.01») портал вносит сам', async () => {
  const DAY = 24 * HOUR;
  const day = (k) => bangkokDay(now + k * DAY);
  const dm = (k) => { const [, m, d] = day(k).split('-'); return `${d}.${m}`; };
  const once = async (plate, replies, mode = 'live') => {
    start();
    db.setSetting('analyst.q_last', '');
    car(plate, 'Honda', 'Click 160');
    _setWsSnapshot({ updatedAt: iso(now), windowFrom: iso(now - 20 * DAY), windowTo: iso(now + 180 * DAY),
      cars: [{ id: `c${plate}`, plate, model: 'Honda Click 160', status: 'rent', segments: [{ kind: 'rent', from: iso(now - 9 * DAY), to: `${day(5)}T09:00:00.000Z` }] }] });
    msg(`Rented\nHonda Click 160 #${plate}\nFrom: ${dm(-9)}`, now - 9 * DAY);
    await an.scanAnalyst(now);
    const h = db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE rule = 'rent_nodate'").get();
    assert.ok(h, 'догадка есть');
    if (mode === 'badText') {
      // Прежняя версия написала вариант кодом: вопрос не ушёл, а с новыми словами — снова в очереди
      run("DELETE FROM analyst_questions");
      run("INSERT INTO analyst_questions (at, key, deal, plate, fresh, question, state, data) VALUES (?, ?, ?, ?, 0, 'r other', 'gone', ?)", iso(now), `hyp:${h.id}:1`, `hyp:${h.id}`, plate,
        JSON.stringify({ kind: 'hyp', hypId: h.id, plate, badText: 'код вместо слов: «r other»', badAt: iso(now) }));
      await aq.refreshQueued(now);
      return { h, q: questions()[0] };
    }
    if (!questions().some((x) => x.sent_id)) await aq.askHypNow(h.id, now);
    const q = questions().find((x) => x.deal === `hyp:${h.id}`);
    assert.equal(q?.state, 'asked');
    for (const [i, text] of replies.entries()) {
      msg(text, now + (i + 1) * MIN, { quotedId: q.sent_id });
      await aq.scanQuestions(now + (i + 1) * MIN + 1000);
    }
    fresh();
    return { h, q: questions().find((x) => x.id === q.id), first: sent[0], car: (await getPortalSnapshot()).cars.find((c) => c.plate === plate) };
  };

  const a = await once('4651', [`until ${dm(14)}`]);
  assert.match(a.first.text, /2\. another date \(please write it\)/);
  assert.doesNotMatch(a.first.text, /r other|r_other/);
  assert.equal(a.car.until, day(14), 'дата из ответа — в портале');
  assert.equal(a.q.state, 'answered');
  // В рабочие часы следом может уйти следующий вопрос из очереди — смотрим все сообщения
  assert.ok(sent.some((x) => x.text.includes(`Done: rented until ${dm(14)}`)), 'сказали, что записано');

  const b = await once('4652', ['2', dm(20)]);
  assert.ok(sent.some((x) => /Until what date is it rented/.test(x.text)), '«2» без даты — попросили дату');
  assert.equal(b.car.until, day(20));

  const c = await once('4653', [`yes, till ${dm(5)}`]);
  assert.equal(c.car.until, day(5), 'та же дата, что в вопросе');
  const one = await once('4655', ['1']);
  assert.equal(one.car.until, day(5), '«1» — срок из вопроса');

  const d = await once('4654', [], 'badText');
  assert.equal(d.q.state, 'queued');
  assert.equal(unclearText(d.q.question), null);
  _setWsSnapshot(null);
});
