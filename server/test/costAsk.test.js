// «За какую технику этот расход?» — вопрос бухгалтеру (решение владельца 29.12): по-тайски, в финансовую группу, с @, первым
// и без перерыва, но только в рабочее время. Ответ — номером, номером машины или словами; расход не меняется. Данные выдуманные.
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
    const id = `ca${++wid}`;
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
const aq = await import('../src/analystQuestions.js');
const access = await import('../src/access.js');
const { queueCostAsk, readCostAnswer, taxPart } = await import('../src/costAsk.js');
const { todayIso } = await import('../src/dates.js');

db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: '111@g.us', financeGroup: '222@g.us' }));
db.setSetting('analyst.dry', '0');
db.setSetting('accountant.ask', '1');   // прежний порядок; новый — ownerAsk.test.js
access.saveStaff({ name: 'Test Accountant', email: 'fin731@test.dev', whatsapp: '66800000077', roleId: 'finance' }, 'admin@test.dev', { isAdminEmail: () => false });
const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
run("INSERT INTO fleet_vehicles (type, brand, model, plate, created_at, updated_at) VALUES ('scooter', 'Test', 'Scoot', '1กก 8811', '2026-01-01', '2026-01-01')");

const MIN = 60e3;
const at = (time) => Date.parse(`${todayIso()}T${time}:00+07:00`);
const iso = (ms) => new Date(ms).toISOString();
/** Расход, как его вносят «＋ Операцией»: пояснение осталось в черновике операции */
const expense = (thb, note, { own = null, plate = null } = {}) => {
  const op = Number(run("INSERT INTO op_drafts (staff_email, note, status, created_at, updated_at) VALUES ('fin731@test.dev', ?, 'done', ?, ?)", note, iso(at('09:00')), iso(at('09:00'))).lastInsertRowid);
  return Number(run("INSERT INTO expenses (date, amount, currency, thb, category, plate, method, note, by_name, created_at, op_id) VALUES (?, ?, 'THB', ?, 'personal', ?, 'cash', ?, 'Test Accountant', ?, ?)",
    todayIso(), thb, thb, plate, own, iso(at('09:00')), op).lastInsertRowid);
};
/** Что ушло бухгалтеру (в рабочую группу Аналитик пишет о своём) */
const fin = () => sent.filter((m) => m.to === '222@g.us');
const row = (id) => db.raw.prepare('SELECT * FROM analyst_questions WHERE key = ?').get(`cost:${id}`);
let n = 0;
const answer = (text, to, ms) => aq.financeReply({ id: `R731_${++n}`, ts: iso(ms), author: '66800000077', authorName: 'Test Accountant', text, quotedId: to }, ms);

test('налог и страховка в тексте расхода: опечатки, русский, тайский', () => {
  for (const [text, want] of [
    ['cash=5000+tax+compulsory insurance=640+taxi=300', 640], ['Tax & insurence: 640', 640], ['tax 1,240 thb', 1240], ['налог и страховка 640', 640], ['ภาษี+พ.ร.บ. 640', 640],
    ['taxi=300', null], ['cash 5000', null], ['', null]
  ]) assert.equal(taxPart(text), want, text);
});

test('вопрос уходит первым и без перерыва, но только в рабочее время; ответ номером машины — запомнили, расход не изменился', async () => {
  const id = expense(5943, 'cash=5000+tax+compulsory insurance=640+taxi=300');
  assert.equal(queueCostAsk(id), true);
  assert.equal(queueCostAsk(id), false, 'второй раз не ставим');
  await aq.scanQuestions(at('08:30'));
  assert.equal(fin().length, 0, 'до начала рабочего дня не пишем');
  // Другой вопрос бухгалтеру ушёл 10 минут назад — этот всё равно сразу
  db.setSetting('analyst.q_last_fin', iso(at('12:00') - 10 * MIN));
  await aq.scanQuestions(at('12:00'));
  assert.equal(fin().length, 1);
  const m = fin()[0];
  assert.deepEqual(m.mentions, ['66800000077']);
  assert.match(m.text, /^@66800000077 🧾 ภาษีและ พ\.ร\.บ\. 640 บาท เป็นของรถคันไหนคะ\?\nอยู่ในค่าใช้จ่ายส่วนตัว 5,943 บาท/);
  assert.match(m.text, /\n1\. รถของบริษัท[^\n]*\n2\. รถส่วนตัว[^\n]*\n3\. ไม่ทราบ\n/);
  assert.equal(db.getSetting('analyst.q_last_fin'), iso(at('12:00')), 'следующий вопрос — через обычный перерыв');

  await answer('1', m.id, at('12:05'));
  assert.equal(row(id).state, 'asked');
  assert.match(fin().at(-1).text, /ทะเบียนอะไรคะ/, 'номер не назвали — спросить один раз');
  await answer('8811 ค่ะ', fin().at(-1).id, at('12:08'));
  assert.equal(row(id).state, 'answered');
  assert.match(fin().at(-1).text, /ขอบคุณค่ะ บันทึกคำตอบแล้ว: .*8811/);
  const x = aq.questionsView().questions.list.find((r) => r.cost?.id === id);
  assert.deepEqual([x.cost.answer, x.cost.part, x.cost.thb, x.cost.cars.length], ['company', 640, 5943, 1]);
  const e = db.raw.prepare('SELECT thb, category, plate, vehicle_id FROM expenses WHERE id = ?').get(id);
  assert.deepEqual({ ...e }, { thb: 5943, category: 'personal', plate: null, vehicle_id: null });
});

test('машину внесли в расход раньше — не спрашиваем; налога в тексте нет или машина известна — в очередь не встаёт', async () => {
  const id = expense(900, 'tax 700');
  assert.equal(queueCostAsk(id), true);
  run("UPDATE expenses SET plate = '1กก 8811' WHERE id = ?", id);
  sent.length = 0;
  await aq.scanQuestions(at('15:00'));
  assert.equal(row(id).state, 'gone');
  assert.equal(fin().length, 0);
  assert.equal(queueCostAsk(expense(900, 'cash for Test')), false);
  assert.equal(queueCostAsk(expense(900, 'tax 700', { plate: '8811' })), false);
  assert.equal(queueCostAsk(expense(500, 'tax 700')), false, 'часть больше всего расхода — это не она');
  assert.equal(queueCostAsk(999999), false);
});

test('ответы: номер варианта, номер машины, слова; суммы вопроса — не номер машины', () => {
  const d = { part: 640, thb: 5943 };
  const read = (t) => { const r = readCostAnswer(t, d); return [r.key, r.cars.map((v) => v.plate.replace(/\D+/g, '').slice(-4)).join(), r.plate]; };
  assert.deepEqual(read('1'), ['company', '', null]);
  assert.deepEqual(read('2 ค่ะ'), ['private', '', null]);
  assert.deepEqual(read('3'), ['unknown', '', null]);
  assert.deepEqual(read('ไม่ทราบค่ะ'), ['unknown', '', null]);
  assert.deepEqual(read('รถส่วนตัวค่ะ'), ['private', '', null]);
  assert.deepEqual(read('his motorbike'), ['private', '', null]);
  assert.equal(readCostAnswer('18811', d).cars.length, 1, 'номер вместе с первой цифрой');
  assert.deepEqual(read('1. 7777'), ['company', '', '7777'], 'такого номера в парке нет');
  assert.deepEqual(read('640 บาท'), [null, '', null]);
  assert.deepEqual(read('เดี๋ยวเช็คให้'), [null, '', null]);
});
