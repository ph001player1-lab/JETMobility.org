// 🔎 Аналитик, план шаг 1: налог и страховка (พ.ร.บ.) — продление по расходу, по сообщению группы с датой,
// «renewed» без даты — вопрос владельцу, напоминание — не продление, ответ на вопрос в группе, отмена,
// строка в «Обзоре». Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const journal = await import('../src/journal/journal.js');
const an = await import('../src/analyst.js');
const docs = await import('../src/analystDocs.js');
const { saveVehicle, getVehicle, setVehicleDocs } = await import('../src/fleetStore.js');
const { analystNotes } = await import('../src/analystOverview.js');
const { todayIso } = await import('../src/dates.js');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const admin = { email: 'admin@test.dev', name: 'Test Admin', role: 'admin' };
const now = Date.now();
const today = todayIso(new Date(now));
const year = Number(today.slice(0, 4));
const dmy = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
const iso = (ms) => new Date(ms).toISOString();

const car = (plate, taxUntil) => {
  const v = saveVehicle({ plate, type: 'scooter', brand: 'Test', model: `Doc ${plate}`, clientModel: `Test Doc ${plate}`, year: '2024' }, 'admin@test');
  setVehicleDocs(v.id, { taxUntil }, 'admin@test');
  return getVehicle(v.id);
};
let n = 0;
const msg = (text, ms = now - 3600e3) => {
  const id = `TDOC_${++n}`;
  journal.storeMessage({ id, source: 'live', ts: iso(ms), author: '66800000041', authorName: 'Test Writer', text, mediaCount: 0 });
  return id;
};
const expense = (date, category, thb, vehicleId, note = '') => Number(db.raw.prepare(`INSERT INTO expenses (date, amount, currency, thb, category, vehicle_id, method, note, by_email, by_name, created_at)
  VALUES (?, ?, 'THB', ?, ?, ?, 'cash', ?, 'acc@test.dev', 'Test Acc', ?)`).run(date, thb, thb, category, vehicleId, note, iso(now)).lastInsertRowid);

test('разбор: даты с годом (тайский год), госномера без сумм и дат, какой документ, новый срок по оплате', () => {
  assert.deepEqual(docs.datesIn('valid until 15/03/2570, paid 10.12.26'), ['2026-12-10', '2027-03-15']);
  assert.deepEqual(docs.datesIn('2027-01-05'), ['2027-01-05']);
  assert.deepEqual(docs.datesIn('31.02.2027 and 10.12'), [], 'нет такого дня; без года — не дата документа');
  assert.deepEqual(docs.platesIn('#9811 tax 645 ฿ on 10.12.2026, also 9812'), ['9811', '9812']);
  assert.equal(docs.docOfText('ประกันชั้น 1 renewed'), 'casco');
  assert.equal(docs.docOfText('พ.ร.บ. done'), 'tax');
  assert.equal(docs.docOfText('', 'insurance', 640), 'tax', 'พ.ร.บ. — сотни батов');
  assert.equal(docs.docOfText('', 'insurance', 18000), 'casco');
  assert.equal(docs.docOfText('', 'insurance', 3200), null, 'непонятно — спросит');
  assert.deepEqual(docs.renewedUntil('2026-12-20', '2026-12-05'), { value: '2027-12-20', late: false });
  assert.deepEqual(docs.renewedUntil('2026-10-01', '2026-12-05'), { value: '2027-12-05', late: true });
  assert.deepEqual(docs.renewedUntil('', '2026-12-05'), { value: '2027-12-05', late: true });
});

test('расход «Налог», новая дата в сообщении группы, «renewed» без даты, напоминание — не продление', async () => {
  const soon = docs.addDays(today, 10);
  const expired = docs.addDays(today, -20);
  const v1 = car('9801', soon);
  car('9802', expired);
  car('9803', expired);
  car('9804', soon);
  expense(docs.addDays(today, -5), 'tax', 645, v1.id, 'road tax');
  const newDate = `${year + 1}-03-15`;
  const m2 = msg(`#9802 tax & พ.ร.บ. renewed, valid until ${dmy(newDate)}`);
  msg('#9803 tax paid today');
  msg(`#9804 tax expires ${dmy(soon)}, please renew`);
  const out = [];
  const hyps = [];
  await docs.docProposals(now, out, hyps, { aiReads: 0 });
  const by = (plate) => out.find((p) => p.data.plate === plate);
  assert.equal(by('9801').rule, 'doc_expense');
  assert.equal(by('9801').data.value, `${Number(soon.slice(0, 4)) + 1}${soon.slice(4)}`, 'старый срок + 1 год');
  assert.equal(by('9801').data.old, soon);
  assert.equal(by('9802').rule, 'doc_text');
  assert.equal(by('9802').data.value, newDate);
  assert.equal(by('9802').data.from, `group:${m2}`);
  assert.equal(by('9803').rule, 'doc_guess', 'без даты — только вопросом');
  assert.equal(by('9804'), undefined, 'напоминание «истекает …» — не продление');
  assert.equal(hyps.length, 0);
});

test('обход: уверенное — внёс сам с «Отменить», догадка — вопрос; ответ «Да» вносит срок; «Обзор» видит оба', async () => {
  db.setSetting('analyst.dry', '0');
  await an.scanAnalyst(now);
  const v1 = getVehicle(db.raw.prepare("SELECT id FROM fleet_vehicles WHERE plate = '9801'").get().id);
  const v2 = getVehicle(db.raw.prepare("SELECT id FROM fleet_vehicles WHERE plate = '9802'").get().id);
  const v3 = getVehicle(db.raw.prepare("SELECT id FROM fleet_vehicles WHERE plate = '9803'").get().id);
  const soon = docs.addDays(today, 10);
  assert.equal(v1.taxUntil, `${Number(soon.slice(0, 4)) + 1}${soon.slice(4)}`, 'по расходу — старый срок + 1 год');
  assert.equal(v2.taxUntil, `${year + 1}-03-15`);
  const hyp = db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE state = 'open' AND rule = 'doc_guess'").get();
  assert.ok(hyp, 'догадка — вопрос владельцу и админу');
  const hd = JSON.parse(hyp.data);
  assert.equal(hd.vehicleId, v3.id);
  assert.equal(hd.old, v3.taxUntil);

  // «Обзор»: под предупреждением о налоге 9803 — «ждёт вашего ответа», под 9802 — «исправил сам»
  const notes = analystNotes([
    { type: 'tax', group: 'docs', target: { tab: 'fleet', q: '9803' } },
    { type: 'tax', group: 'docs', target: { tab: 'fleet', q: '9802' } }
  ], 'ru', now);
  assert.equal(notes[0].an.state, 'waiting');
  assert.equal(notes[1].an.state, 'fixed');
  assert.match(notes[1].an.text, /налог до = 15\.03\./);

  // «Отменить» — вернулся старый срок
  const act = db.raw.prepare("SELECT * FROM analyst_actions WHERE rule = 'doc_text' AND state = 'applied'").get();
  const old = JSON.parse(act.data).old;
  an.undoAction(act.id, admin);
  assert.equal(getVehicle(v2.id).taxUntil, old);

  // «Да» по догадке — срок записан
  await an.decideHypothesis(hyp.id, hd.best, admin);
  assert.equal(getVehicle(v3.id).taxUntil, hd.best);
});

test('вопрос в рабочей группе: кого спросить, ответ датой / «not yet» / «done» / непонятный', async () => {
  const expired = docs.addDays(today, -3);
  const v5 = car('9805', expired);
  const list = docs.docAskList(today);
  assert.ok(list.some((x) => x.plate === '9805' && x.days === -3));
  assert.ok(!list.some((x) => x.plate === '9801'), 'продлено — не спрашивает');
  const row = { id: 77 };
  const d = { kind: 'tax', vehicleId: v5.id, plate: '9805', until: expired };
  const at = iso(now);
  const newDate = docs.addDays(expired, 365);
  const r1 = await docs.docAnswer(row, d, [{ id: 'a1', ts: at, text: `renewed, until ${dmy(newDate)}`, media_count: 0 }], now);
  assert.equal(r1.result, 'date');
  assert.equal(r1.proposal.rule, 'doc_answer');
  assert.equal(r1.proposal.data.value, newDate);
  assert.equal((await docs.docAnswer(row, d, [{ id: 'a2', ts: at, text: 'not yet', media_count: 0 }], now)).result, 'not_yet');
  const r3 = await docs.docAnswer(row, d, [{ id: 'a3', ts: at, text: 'done', media_count: 0 }], now);
  assert.equal(r3.result, 'ask_owner');
  assert.equal(r3.proposal.rule, 'doc_guess');
  assert.equal((await docs.docAnswer(row, d, [{ id: 'a4', ts: at, text: 'hmm?', media_count: 0 }], now)).state, 'unclear');
  // Ответ датой — Аналитик вносит сам (95 % ≥ порога) с «Отменить»
  assert.equal(await an.proposeNow(r1.proposal), 'applied');
  assert.equal(getVehicle(v5.id).taxUntil, newDate);
  assert.equal(docs.docAskOpen(d), false, 'срок поменялся — вопрос больше не нужен');
  run('DELETE FROM analyst_hypotheses');
});

test('«Обзор»: счётчики Аналитика; окно «Почему так» — действие и вопрос группы, на который ответили', async () => {
  const before = an.analystCounts(now);
  const v6 = car('9806', docs.addDays(today, -2));
  const qid = Number(run(`INSERT INTO analyst_questions (at, key, plate, question, state, asked_at, answer, answered_at, data)
    VALUES (?, 'test:9806', '9806', ?, 'answered', ?, 'renewed', ?, '{"tries":1}')`,
  iso(now - 7200e3), 'Tax 9806 renewed?\n[portal #A1]', iso(now - 7200e3), iso(now - 3600e3)).lastInsertRowid);
  const newDate = docs.addDays(today, 360);
  const prop = { key: 'test:doc:9806', rule: 'doc_answer', kind: 'field', target: `veh:${v6.id}`, confidence: 95,
    data: { kind: 'tax', vehicleId: v6.id, plate: '9806', field: 'taxUntil', old: v6.taxUntil, value: newDate, from: `answer:${qid}`, note: 'renewed' } };
  assert.equal(await an.proposeNow(prop), 'applied');
  assert.equal(an.analystCounts(now).fixed24h, before.fixed24h + 1);
  const id = db.raw.prepare("SELECT id FROM analyst_actions WHERE key = 'test:doc:9806'").get().id;

  const call = async (who, qs) => {
    const res = { status: 0, body: null, writeHead(s) { this.status = s; }, end(b) { this.body = JSON.parse(b); } };
    await an.analystActionRoute(who, {}, res, new URL(`http://x/api/staff/analyst/action?${qs}`));
    return res;
  };
  const res = await call(admin, `id=${id}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.action.id, id);
  assert.equal(res.body.action.state, 'applied');
  assert.equal(res.body.question.id, qid);
  assert.equal(res.body.question.text, 'Tax 9806 renewed?', 'без служебной метки портала');
  assert.equal(res.body.question.answer, 'renewed');
  await assert.rejects(call(admin, 'id=999999'), (e) => e.status === 404);
  await assert.rejects(call({ email: 'm@test.dev', name: 'Test M', role: 'manager' }, `id=${id}`), (e) => e.status === 403);
  // Ответ на вопрос группы из портала — тоже только владелец и админ
  await assert.rejects(an.analystQuestionRoute({ email: 'm@test.dev', name: 'Test M', role: 'manager' }, {}, {}), (e) => e.status === 403);
});

test('«Обзор»: строка о налоге — что проверил, место в очереди и когда спросит; спросил — когда (решение 17.12)', () => {
  const ddmm = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
  const soon = docs.addDays(today, 20);
  const late = docs.addDays(today, -3);
  car('9808', soon);
  car('9807', late);
  const line = (plate, until) => analystNotes([{ type: 'tax', group: 'docs', target: { tab: 'fleet', q: plate }, plate, until }], 'ru', now)[0].an;
  const a = line('9808', soon);
  assert.equal(a.state, 'thinks');
  assert.match(a.text, new RegExp(`проверил расходы «Налог» и «Страховка» и сообщения групп с ${ddmm(docs.addDays(soon, -90))} — продления не нашёл`));
  assert.match(a.text, new RegExp(`если не найдёт — спросит в рабочей группе ${ddmm(docs.addDays(soon, -7))}`), 'до срока больше 7 дней — спросит за неделю');
  const b = line('9807', late);
  assert.match(b.text, /спросит в рабочей группе (сегодня|\d\d\.\d\d) \(очередь: \d+-я из \d+\)/, 'срок прошёл — место в очереди');
  // Спросил — когда, и что проверил
  run(`INSERT INTO analyst_questions (at, key, plate, question, state, asked_at, data) VALUES (?, ?, '9807', 'Tax 9807?', 'asked', ?, '{"kind":"tax"}')`,
    iso(now - 600e3), `tax:9807:${late}`, iso(now - 600e3));
  const c = line('9807', late);
  assert.equal(c.state, 'asked');
  assert.match(c.text, /продления не нашёл · 💬 спросил в рабочей группе .* — ждёт ответа/);
  run("DELETE FROM analyst_questions WHERE plate = '9807'");
});
