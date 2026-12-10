// Показатели «Персонала»: по умолчанию — дни (любое дело за день) × ставка за день, загрузка по
// активности (портал, действия, рабочие группы); по выбору — часы по отметкам смены × ставка в час.
// Заявки (взял, брони, отказы, время до «Беру»), выдачи и возвраты (одна машина за день — один раз),
// задачи, ИИ для сотрудника; ИИ-сотрудники (сколько раз, стоимость, что сделали) и охранник.
// Только владельцу и админу. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
process.env.STAFF_EMAILS = 'main@test.dev';

const db = await import('../src/db.js');
const access = await import('../src/access.js');
const it = await import('../src/itSettings.js');
const { teamMetrics, teamMetricsRoute, teamMetricsUnitRoute, metricsUnit } = await import('../src/teamMetrics.js');
const { markActive, markPulse, _resetActivity } = await import('../src/staffActivity.js');

const opts = { isAdminEmail: () => false };
const add = (name, email, roleId, extra = {}) => access.saveStaff({ name, email, roleId, active: true, ...extra }, 'test', opts);
const anna = add('Test Anna', 'anna@test.dev', 'manager', { whatsapp: '66800000001', rate: 100, dayRate: 1000 });
const boris = add('Test Boris', 'boris@test.dev', 'courier', { whatsapp: '66800000002' });
// Вера только работала в портале; Глеб только прислал фото в рабочую группу
const vera = add('Test Vera', 'vera@test.dev', 'manager', { dayRate: 800 });
const gleb = add('Test Gleb', 'gleb@test.dev', 'courier', { whatsapp: '66800000003', dayRate: 700 });
// Нина работала вечером и после полуночи — это один рабочий день
const nina = add('Test Nina', 'nina@test.dev', 'manager', { dayRate: 900 });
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

// Вера: касания портала в 10:05 и 10:10 (один отрезок), 10:20, 11:00 — три отрезка по 15 минут = 0,75 ч
const ms = (hhmm) => Date.parse(at(hhmm));
_resetActivity();
markActive('Vera@Test.dev', ms('10:05'));
markActive('vera@test.dev', ms('10:10'));
markActive('vera@test.dev', ms('10:20'));
markPulse('vera@test.dev', 60, ms('11:01'));
markPulse('vera@test.dev', 3600, ms('13:00')); // давно не касалась экрана — не считается
// Главный админ из настроек сервера тоже работал в портале
markActive('main@test.dev', ms('12:00'));
// Нина: вчера в 22:00, сегодня в 01:00 (до 5 утра — ещё вчерашний день) и вчера в 02:00 (раньше периода нельзя)
markActive('nina@test.dev', ms('22:00'));
markActive('nina@test.dev', ms('22:00') + 3 * 3600000);
markActive('nina@test.dev', ms('02:00'));
// Глеб: одно фото в рабочей группе — день засчитан
wa('66800000003', 'Gleb WA', 'photo', at('14:40'));

const period = { from: yesterday, to: today };
const person = (r, s) => r.people.find((p) => p.actor === `p:${s.id}`);

test('по умолчанию — дни: любое дело за день, стоимость = дни × ставка за день', async () => {
  assert.equal(metricsUnit(), 'days');
  const r = await teamMetrics(period);
  assert.equal(r.unit, 'days');
  const a = person(r, anna);
  assert.equal(a.days, 1);
  assert.equal(a.dayRate, 1000);
  assert.equal(a.pay, 1000);
  const v = person(r, vera);
  assert.deepEqual([v.days, v.actions, v.activeHours, v.loadHours, v.loadPct, v.pay], [1, 0, 0.8, 0.8, 8, 800]);
  const g = person(r, gleb);
  assert.deepEqual([g.days, g.activeHours, g.pay], [1, 0.3, 700]);
  const nn = person(r, nina);
  assert.deepEqual([nn.days, nn.activeHours, nn.pay], [1, 0.8, 900], 'работа после полуночи — тот же рабочий день');
  const b = person(r, boris);
  assert.equal(b.days, 1);
  assert.equal(b.pay, null, 'ставки за день нет — стоимости нет');
  assert.ok(r.people.find((p) => p.actor === 'p:main0')?.days === 1, 'главный админ из настроек сервера');
  assert.equal(r.totals.pay, 3400);
  assert.equal(r.totals.workDays, 7, 'Анна, Борис, Вера, Глеб, Нина, главный админ и админ (пропустил остановку охранника)');
  assert.ok(a.activeHours > 0 && a.loadPct > 0, 'действия и сообщения в группе — загрузка');
});

test('по часам смены: часы × ставка в час, заявки, время до «Беру», выдачи и возвраты', async () => {
  db.setSetting('team.metrics.unit', 'hours');
  const r = await teamMetrics(period);
  db.setSetting('team.metrics.unit', 'days');
  assert.equal(r.unit, 'hours');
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
  assert.equal(person(r, vera).pay, null, 'без смены и ставки в час — стоимости нет');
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
  for (const bad of ['tg:111', '+66000000001', '66800000001', 'Client One', 'Anna WA', 'vera@test.dev', 'main@test.dev']) assert.ok(!text.includes(bad), bad);
});

test('показатели видят только владелец и админ', async () => {
  const url = new URL(`http://x/api/staff/team/metrics?from=${yesterday}&to=${today}`);
  await assert.rejects(() => teamMetricsRoute({ email: 'anna@test.dev', role: 'manager' }, {}, {}, url), (e) => e.status === 403);
  let sent = '';
  await teamMetricsRoute({ email: 'owner@test.dev', role: 'owner' }, {}, { writeHead() {}, setHeader() {}, end(b) { sent = String(b); } }, url);
  assert.ok(JSON.parse(sent).people.length >= 2);
});

test('учёт меняют только владелец и админ; неверное значение — ошибка', async () => {
  const req = (body) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { headers: { 'content-type': 'application/json' } });
  let sent = '';
  const res = { writeHead() {}, setHeader() {}, end(b) { sent = String(b); } };
  await assert.rejects(() => teamMetricsUnitRoute({ email: 'anna@test.dev', role: 'manager' }, req({ unit: 'hours' }), res), (e) => e.status === 403);
  await assert.rejects(() => teamMetricsUnitRoute({ email: 'owner@test.dev', role: 'owner' }, req({ unit: 'weeks' }), res), (e) => e.status === 400);
  await teamMetricsUnitRoute({ email: 'owner@test.dev', role: 'owner' }, req({ unit: 'hours' }), res);
  assert.equal(JSON.parse(sent).unit, 'hours');
  assert.equal(metricsUnit(), 'hours');
  await teamMetricsUnitRoute({ email: 'owner@test.dev', role: 'owner' }, req({ unit: 'days' }), res);
  assert.equal(metricsUnit(), 'days');
});

test('ставка за день сохраняется в «Доступах»', () => {
  const s = access.allStaff().find((x) => x.id === vera.id);
  assert.equal(s.dayRate, 800);
  access.saveStaff({ ...s, dayRate: '' }, 'test', opts);
  assert.equal(access.allStaff().find((x) => x.id === vera.id).dayRate, 0);
  access.saveStaff({ ...s, dayRate: 800 }, 'test', opts);
});

test('бронь, выданная по договору («issued»), остаётся бронью сотрудника; отменённая — нет', async () => {
  const bk = (state) => run(`INSERT INTO op_drafts (staff_email, staff_name, form, status, created_at, updated_at, done_at, state) VALUES ('vera@test.dev', 'Test Vera', ?, 'done', ?, ?, ?, ?)`,
    JSON.stringify({ kind: 'booking', total: '3000' }), at('15:30'), at('15:30'), at('15:30'), state);
  bk('issued');
  bk('cancelled');
  const v = person(await teamMetrics(period), vera);
  assert.deepEqual([v.booked, v.ops], [1, 1]);
});
