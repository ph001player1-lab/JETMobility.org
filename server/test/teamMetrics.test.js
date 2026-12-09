// Показатели «Персонала»: часы по отметкам смены × ставка, заявки (взял, брони, отказы, время до
// «Беру»), выдачи и возвраты (одна машина за день — один раз), задачи, ИИ для сотрудника; ИИ-сотрудники
// (сколько раз, стоимость, что сделали) и охранник. Только владельцу и админу. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
process.env.STAFF_EMAILS = 'main@test.dev';

const db = await import('../src/db.js');
const access = await import('../src/access.js');
const it = await import('../src/itSettings.js');
const { teamMetrics, teamMetricsRoute } = await import('../src/teamMetrics.js');

const opts = { isAdminEmail: () => false };
const add = (name, email, roleId, extra = {}) => access.saveStaff({ name, email, roleId, active: true, ...extra }, 'test', opts);
const anna = add('Test Anna', 'anna@test.dev', 'manager', { whatsapp: '66800000001', rate: 100 });
const boris = add('Test Boris', 'boris@test.dev', 'courier', { whatsapp: '66800000002' });
add('Test Admin', 'boss@test.dev', 'admin');

// Всё — вчера по Бангкоку, в рабочие часы: результат не зависит от времени запуска
const DAY = 86400000;
const yesterday = new Date(Date.now() + 7 * 3600000 - DAY).toISOString().slice(0, 10);
const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
const at = (hhmm) => new Date(Date.parse(`${yesterday}T${hhmm}:00+07:00`)).toISOString();
const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
let waId = 1;
const wa = (author, name, kind, ts, text = '') => run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status) VALUES (?, 'test', ?, ?, ?, ?, ?, 'parsed')",
  `t${waId++}`, ts, author, name, text, kind);

// Анна: смена 10:00–18:30 (8,5 ч × 100 ฿), взяла заявку через 20 минут, отказ, бронь, выдача
wa('66800000001', 'Anna WA', 'shift_start', at('10:00'));
wa('66800000001', 'Anna WA', 'shift_end', at('18:30'));
const r1 = db.createRequest({ channel: 'telegram', clientChatId: 111, clientName: 'Client One', clientPhone: '+66000000001', vehicleType: 'scooter' }).id;
run('UPDATE requests SET created_at = ?, taken_at = ?, taken_by_name = ? WHERE id = ?', at('11:00'), at('11:20'), 'Test Anna', r1);
const r2 = db.createRequest({ channel: 'site', clientName: 'Client Two', clientPhone: '+66000000002', vehicleType: 'car' }).id;
run("INSERT INTO request_stages (request_id, stage, stage_at, stage_by) VALUES (?, 'lost', ?, 'Test Anna')", r2, at('12:00'));
run(`INSERT INTO op_drafts (staff_email, staff_name, form, status, created_at, updated_at, done_at) VALUES ('anna@test.dev', 'Test Anna', ?, 'done', ?, ?, ?)`,
  JSON.stringify({ kind: 'booking', total: '5000' }), at('12:30'), at('12:30'), at('12:30'));
run('INSERT INTO vehicle_events (plate_key, plate, kind, by_email, by_name, at) VALUES (?, ?, ?, ?, ?, ?)', 'test1', 'TEST 1', 'rent', 'anna@test.dev', 'Test Anna', at('13:00'));
run("INSERT INTO bot_messages (chat_key, at, who, by_email, by_name, text) VALUES ('tg:111', ?, 'manager', 'anna@test.dev', 'Test Anna', 'hi')", at('11:21'));
// Борис: отметил только приход (часов нет), отчёт о возврате дважды по одной машине — один возврат
wa('66800000002', 'Boris WA', 'shift_start', at('09:00'));
const ret1 = `t${waId}`;
wa('66800000002', 'Boris WA', 'return', at('15:00'), 'return');
const ret2 = `t${waId}`;
wa('66800000002', 'Boris WA', 'return', at('15:10'), 'return again');
for (const id of [ret1, ret2]) run("INSERT INTO wa_message_plates (message_id, plate, role) VALUES (?, 'TEST 2', 'main')", id);
// Бот для клиентов ответил дважды; ИИ перевёл для Анны; Помощник ответил Борису
run("INSERT INTO bot_messages (chat_key, at, who, text) VALUES ('tg:111', ?, 'bot', 'a')", at('10:40'));
run("INSERT INTO bot_messages (chat_key, at, who, text) VALUES ('tg:111', ?, 'bot', 'b')", at('10:41'));
const usage = (purpose, by) => {
  it.recordAiUsage({ model: 'claude-sonnet-5-5', inputTokens: 100000, outputTokens: 1000, purpose, by });
  run('UPDATE ai_usage SET at = ? WHERE id = (SELECT MAX(id) FROM ai_usage)', at('14:00'));
};
usage('chat_translate', 'anna@test.dev');
usage('assistant', 'boris@test.dev');
usage('client_bot', null);
// Охранник остановил, админ пропустил
run("INSERT INTO bot_guard_log (chat_key, at, action, reason, detail, by_name) VALUES ('tg:111', ?, 'held', 'burst', '12', NULL)", at('16:00'));
run("INSERT INTO bot_guard_log (chat_key, at, action, reason, detail, by_name) VALUES ('tg:111', ?, 'release', 'burst', NULL, 'Test Admin')", at('16:05'));

const period = { from: yesterday, to: today };
const person = (r, s) => r.people.find((p) => p.actor === `p:${s.id}`);

test('люди: часы × ставка, заявки, время до «Беру», выдачи и возвраты', async () => {
  const r = await teamMetrics(period);
  const a = person(r, anna);
  assert.equal(a.hours, 8.5);
  assert.equal(a.rate, 100);
  assert.equal(a.pay, 850);
  assert.equal(a.days, 1);
  assert.deepEqual([a.taken, a.booked, a.lost, a.issues, a.replies], [1, 1, 1, 1, 1]);
  assert.equal(a.waitAvg, 20);
  assert.equal(a.aiRuns, 1);
  assert.ok(a.aiUsd > 0);
  const b = person(r, boris);
  assert.equal(b.hours, 0, 'без отметки «ушёл» часов нет');
  assert.equal(b.pay, null);
  assert.equal(b.returns, 1, 'одна машина за день — один возврат');
  assert.equal(r.totals.pay, 850);
  assert.equal(r.totals.waitAvg, 20);
});

test('ИИ и охранник: сколько раз, стоимость, что сделали', async () => {
  const r = await teamMetrics(period);
  const ai = Object.fromEntries(r.ai.map((x) => [x.actor, x]));
  assert.deepEqual([ai['ai:client'].runs, ai['ai:client'].chats, ai['ai:client'].replies, ai['ai:client'].requests], [1, 1, 2, 1]);
  assert.deepEqual([ai['ai:docs'].runs, ai['ai:docs'].people, ai['ai:docs'].top[0].purpose], [1, 1, 'chat_translate']);
  assert.deepEqual([ai['ai:assistant'].runs, ai['ai:assistant'].people], [1, 1]);
  assert.ok(r.totals.aiUsd > 0 && r.totals.aiThb > 0);
  assert.deepEqual(r.script[0], { actor: 'script:guard', holds: 1, releases: 1, blocks: 0 });
});

test('другой период — пусто; в ответе нет телефонов и имён клиентов', async () => {
  const day = (back) => new Date(Date.now() + 7 * 3600000 - back * DAY).toISOString().slice(0, 10);
  const empty = await teamMetrics({ from: day(10), to: day(9) });
  assert.equal(empty.people.length, 0);
  assert.equal(empty.totals.aiRuns, 0);
  const text = JSON.stringify(await teamMetrics(period));
  for (const bad of ['tg:111', '+66000000001', '66800000001', 'Client One', 'Anna WA']) assert.ok(!text.includes(bad), bad);
});

test('показатели видят только владелец и админ', async () => {
  const url = new URL(`http://x/api/staff/team/metrics?from=${yesterday}&to=${today}`);
  await assert.rejects(() => teamMetricsRoute({ email: 'anna@test.dev', role: 'manager' }, {}, {}, url), (e) => e.status === 403);
  let sent = '';
  await teamMetricsRoute({ email: 'owner@test.dev', role: 'owner' }, {}, { writeHead() {}, setHeader() {}, end(b) { sent = String(b); } }, url);
  assert.ok(JSON.parse(sent).people.length >= 2);
});
