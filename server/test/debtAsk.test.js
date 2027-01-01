// «Клиент заплатил?» — вопрос бухгалтеру о старом долге (решение владельца 27.12): по-тайски, в финансовую группу, с @;
// ответ виден у долга, сам долг не меняется; долг закрыли — не спрашиваем. Данные выдуманные.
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
    const id = `da${++wid}`;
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
const aq = await import('../src/analystQuestions.js');
const access = await import('../src/access.js');
const { queueDebtAsk, debtOf, readDebtAnswer } = await import('../src/debtAsk.js');
const { debtAnswers } = await import('../src/debts.js');
const { todayIso } = await import('../src/dates.js');

db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: '111@g.us', financeGroup: '222@g.us' }));
db.setSetting('analyst.dry', '0');
db.setSetting('accountant.ask', '1');   // прежний порядок; новый — ownerAsk.test.js
access.saveStaff({ name: 'Test Accountant', email: 'fin625@test.dev', whatsapp: '66800000077', roleId: 'finance' }, 'admin@test.dev', { isAdminEmail: () => false });

const DAY = 86400e3;
const MIN = 60e3;
const NOON = Date.parse(`${todayIso()}T12:00:00+07:00`);
const iso = (ms) => new Date(ms).toISOString();
const dm = (ms) => `${iso(ms).slice(8, 10)}.${iso(ms).slice(5, 7)}.${iso(ms).slice(2, 4)}`;
const report = (id, plate, left) => journal.storeMessage({ id, source: 'live', ts: iso(NOON - 40 * DAY), author: '66800000031', authorName: 'Test Writer', mediaCount: 0,
  text: `Payment\nTest Jolion #${plate}\nFrom: ${dm(NOON - 60 * DAY)}\nTo: ${dm(NOON - 20 * DAY)}\nRent: 1,445 usdt\nReceived: 500 usdt\nLeft amount: ${left}\nContact: +66 80 000 0001` });
const row = (id) => db.raw.prepare('SELECT * FROM analyst_questions WHERE key = ?').get(`debt:${id}`);
let n = 0;
const answer = (text, to, ms) => aq.financeReply({ id: `R625_${++n}`, ts: iso(ms), author: '66800000077', authorName: 'Test Accountant', text, quotedId: to }, ms);

test('вопрос уходит в финансовую группу по-тайски, без телефона клиента; «заплатил» — уточнить когда, долг не меняется', async () => {
  report('D625_1', '8801', '945 usdt');
  assert.equal(queueDebtAsk('D625_1', NOON), true);
  assert.equal(queueDebtAsk('D625_1', NOON), false, 'второй раз не ставим');
  assert.equal(debtAnswers().get('D625_1').state, 'queued');
  await aq.scanQuestions(NOON);
  const m = sent.find((x) => x.text.includes('#8801'));
  assert.equal(m.to, '222@g.us');
  assert.deepEqual(m.mentions, ['66800000077']);
  assert.match(m.text, /^@66800000077 💰 .*\n🚗 .*#8801 · เช่า /);
  assert.match(m.text, /ค้างจ่าย 945 USDT \(≈ [\d,]+ บาท\)/);
  assert.match(m.text, /1\. จ่ายแล้ว[^\n]*\n2\. ยังไม่จ่าย\n3\. ไม่ทราบ/);
  assert.doesNotMatch(m.text, /80 ?000 ?0001/);

  const before = debtOf('D625_1', NOON).amount;
  await answer('1', m.id, NOON + 5 * MIN);
  assert.equal(row('D625_1').state, 'asked');
  assert.match(sent.at(-1).text, /จ่ายวันไหน/);
  await answer('5/11 32,000 บาท USDT', sent.at(-1).id, NOON + 9 * MIN);
  assert.equal(row('D625_1').state, 'answered');
  const a = debtAnswers().get('D625_1');
  assert.deepEqual([a.answer, a.by, a.text], ['paid', 'Test Accountant', '5/11 32,000 บาท USDT']);
  assert.equal(debtOf('D625_1', NOON).amount, before, 'долг закрывает только запись об оплате');
});

test('долг закрыли до отправки — не спрашиваем; долга нет — в очередь не встаёт', async () => {
  report('D625_2', '8802', '700 usdt');
  assert.equal(queueDebtAsk('D625_2', NOON), true);
  db.raw.prepare("UPDATE wa_messages SET status = 'ignored' WHERE id = 'D625_2'").run();
  db.setSetting('analyst.q_last_fin', '');
  sent.length = 0;
  await aq.scanQuestions(NOON + 30 * MIN);
  assert.equal(row('D625_2').state, 'gone');
  assert.equal(sent.some((x) => x.text.includes('#8802')), false);
  assert.equal(queueDebtAsk('D625_нет', NOON), false);
});

test('ответы: номером и словами; «ยังไม่ทราบ» — не знает; дата и сумма — не номер', () => {
  const cases = { 1: 'paid', '2 ค่ะ': 'unpaid', '3.': 'unknown', '1. 05.11 32000': 'paid', จ่ายแล้วค่ะ: 'paid', ยังไม่จ่าย: 'unpaid', 'ยังไม่ได้รับค่ะ': 'unpaid', ยังไม่ทราบ: 'unknown',
    'not paid yet': 'unpaid', 'paid 5 Nov': 'paid', '3 พ.ย. โอนแล้ว 32,000': 'paid', '1 000': null, '10 000': null, 'เดี๋ยวเช็คให้': null };
  for (const [text, want] of Object.entries(cases)) assert.equal(readDebtAnswer(text), want, text);
});
