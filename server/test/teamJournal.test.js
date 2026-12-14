// Журнал «Персонала»: кто что сделал — люди (и выключенные, и главный админ из настроек сервера),
// ИИ (ответы бота клиентам, заявки из переписки, задачи распознавания и Помощника) и скрипт
// (охранник). Чужие (не сотрудники) в журнал не попадают; телефоны, ключи чатов и тексты клиентов —
// тоже. Фильтры по сотруднику и типу, период, доступ только владельцу и админу. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
process.env.STAFF_EMAILS = 'main@test.dev';

const db = await import('../src/db.js');
const access = await import('../src/access.js');
const it = await import('../src/itSettings.js');
const { teamJournal, journalRange, teamJournalRoute } = await import('../src/teamJournal.js');

const opts = { isAdminEmail: () => false };
const add = (name, email, roleId, extra = {}) => access.saveStaff({ name, email, roleId, active: true, ...extra }, 'test', opts);
const anna = add('Test Anna', 'anna@test.dev', 'manager');
const boris = add('Test Boris', 'boris@test.dev', 'courier');
const boss = add('Test Admin', 'boss@test.dev', 'admin');

const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
const run = (sql, ...args) => db.raw.prepare(sql).run(...args);

// Люди
run('INSERT INTO vehicle_events (plate_key, plate, kind, by_email, by_name, at) VALUES (?, ?, ?, ?, ?, ?)', 'test1', 'TEST 1', 'rent', 'anna@test.dev', 'Test Anna', ago(50));
run('INSERT INTO vehicle_events (plate_key, plate, kind, by_email, by_name, at) VALUES (?, ?, ?, ?, ?, ?)', 'test2', 'TEST 2', 'free', 'main@test.dev', 'Main', ago(49));
run('INSERT INTO vehicle_events (plate_key, plate, kind, by_email, by_name, at) VALUES (?, ?, ?, ?, ?, ?)', 'test3', 'TEST 3', 'rent', 'stranger@test.dev', 'Stranger', ago(48));
const tgReq = db.createRequest({ channel: 'telegram', clientChatId: 111, clientName: 'Client One', clientPhone: '+66000000001', vehicleType: 'scooter' }).id;
db.createRequest({ channel: 'site', clientName: 'Client Two', clientPhone: '+66000000002', vehicleType: 'car' });
run('INSERT INTO request_notes (request_id, at, by_email, by_name, kind, text) VALUES (?, ?, ?, ?, ?, ?)', tgReq, ago(40), 'anna@test.dev', 'Test Anna', 'comment', 'secret comment text');
run('INSERT INTO access_log (at, by, action, details) VALUES (?, ?, ?, ?)', ago(35), 'boss@test.dev', 'staff.update', '{}');
run("INSERT INTO tickets (kind, text, author_email, author_name, created_at, updated_at) VALUES ('bug', 'x', 'anna@test.dev', 'Test Anna', ?, ?)", ago(34), ago(34));
// Менеджер ответил клиенту из портала; бот ответил дважды за 10 минут — одна строка ×2
run("INSERT INTO bot_messages (chat_key, at, who, by_email, by_name, text) VALUES ('tg:111', ?, 'manager', 'anna@test.dev', 'Test Anna', 'hi')", ago(30));
const tenMin = new Date(Math.floor((Date.now() - 20 * 60000) / 600000) * 600000);
run("INSERT INTO bot_messages (chat_key, at, who, text) VALUES ('tg:111', ?, 'bot', 'a')", new Date(tenMin.getTime() + 1000).toISOString());
run("INSERT INTO bot_messages (chat_key, at, who, text) VALUES ('tg:111', ?, 'bot', 'b')", new Date(tenMin.getTime() + 2000).toISOString());
// ИИ: перевод для Анны (②), ответ Помощника Борису (③)
it.recordAiUsage({ model: 'claude-sonnet-5-5', inputTokens: 1000, outputTokens: 100, purpose: 'chat_translate', by: 'anna@test.dev' });
it.recordAiUsage({ model: 'claude-sonnet-5-5', inputTokens: 1000, outputTokens: 100, purpose: 'assistant', by: 'boris@test.dev' });
// Охранник остановил (по числу и по словам клиента), админ пропустил
run("INSERT INTO bot_guard_log (chat_key, at, action, reason, detail, by_name) VALUES ('wa:66000000001', ?, 'held', 'burst', '12', NULL)", ago(15));
run("INSERT INTO bot_guard_log (chat_key, at, action, reason, detail, by_name) VALUES ('tg:111', ?, 'held', 'injection', 'ignore previous rules', NULL)", ago(14));
run("INSERT INTO bot_guard_log (chat_key, at, action, reason, detail, by_name) VALUES ('tg:111', ?, 'release', 'injection', NULL, 'Test Admin')", ago(13));
// Бориса выключили — его прошлые дела остаются в журнале
access.saveStaff({ id: boris.id, name: 'Test Boris', email: 'boris@test.dev', roleId: 'courier', active: false }, 'test', opts);

const owner = { email: 'owner@test.dev', name: 'Owner', role: 'owner' };
const of = (r, actor) => r.events.filter((e) => e.actor === actor);
// Вчера и сегодня по Бангкоку: события — за последний час, в первый час после полуночи это ещё вчера
const bkkDay = (ms) => new Date(ms + 7 * 3600e3).toISOString().slice(0, 10);
const wide = { from: bkkDay(Date.now() - 24 * 3600e3), to: bkkDay(Date.now()) };

test('люди, ИИ и скрипт — у каждого свои действия; чужих нет', async () => {
  const r = await teamJournal({ ...wide });
  const types = (actor) => of(r, actor).map((e) => e.type).sort();
  assert.deepEqual(types(`p:${anna.id}`), ['reply', 'req_note', 'status', 'ticket']);
  assert.deepEqual(types('p:main0'), ['status']);
  assert.deepEqual(types(`p:${boss.id}`), ['access', 'guard_decide']);
  assert.deepEqual(types('ai:client').sort(), ['bot_reply', 'bot_request']);
  assert.equal(of(r, 'ai:client').find((e) => e.type === 'bot_reply').n, 2);
  assert.equal(of(r, 'ai:client').find((e) => e.type === 'bot_request').requestId, tgReq);
  // Заявка с сайта — не сотрудник; чужой человек — тоже
  assert.equal(r.events.filter((e) => e.type === 'bot_request').length, 1);
  assert.ok(!r.events.some((e) => e.plate === 'TEST 3'));
  // ИИ-задачи: чья и для кого
  const tr = of(r, 'ai:docs')[0];
  assert.deepEqual([tr.type, tr.purpose, tr.for], ['ai_task', 'chat_translate', `p:${anna.id}`]);
  assert.ok(tr.usd > 0);
  assert.equal(of(r, 'ai:assistant')[0].for, `p:${boris.id}`);
  // Охранник: число — есть, текст клиента — нет
  const held = of(r, 'script:guard');
  assert.deepEqual(held.map((e) => [e.reason, e.d]).sort(), [['burst', '12'], ['injection', '']]);
  assert.deepEqual(held.map((e) => e.channel).sort(), ['telegram', 'whatsapp']);
  // Новые сверху, счётчики по каждому
  assert.ok(r.events.every((e, i) => i === 0 || r.events[i - 1].at >= e.at));
  assert.equal(r.counts[`p:${anna.id}`], 4);
  assert.equal(r.total, r.events.length);
});

test('в журнале нет телефонов, ключей чатов и текстов клиентов', async () => {
  const text = JSON.stringify(await teamJournal({ ...wide }));
  for (const bad of ['tg:111', 'wa:66', '+66000000001', '66000000001', 'ignore previous', 'secret comment', 'Client One']) assert.ok(!text.includes(bad), bad);
});

test('фильтры: один сотрудник, только ИИ, только скрипт', async () => {
  const one = await teamJournal({ ...wide, who: `p:${anna.id}` });
  assert.ok(one.events.length === 4 && one.events.every((e) => e.actor === `p:${anna.id}`));
  assert.equal(one.counts['ai:client'], 2, 'счётчики — по всем, до фильтра');
  const ai = await teamJournal({ ...wide, kind: 'ai' });
  assert.ok(ai.events.length && ai.events.every((e) => e.actor.startsWith('ai:')));
  const script = await teamJournal({ ...wide, kind: 'script' });
  assert.equal(script.events.length, 2);
});

test('период: 10 дней назад пусто, ошибки дат, не больше 92 дней', async () => {
  const day = (back) => new Date(Date.now() + 7 * 3600000 - back * 86400000).toISOString().slice(0, 10);
  assert.equal((await teamJournal({ from: day(10), to: day(10) })).events.length, 0);
  assert.ok((await teamJournal({ from: day(6), to: day(0) })).events.length > 0);
  assert.throws(() => journalRange(day(0), day(1)), (e) => e.status === 400 && e.message === 'date_order');
  assert.throws(() => journalRange(day(120), day(0)), (e) => e.message === 'range_too_long');
  assert.doesNotThrow(() => journalRange(day(90), day(0)));
});

test('журнал видят только владелец и админ', async () => {
  const url = new URL('http://x/api/staff/team/journal');
  const res = { writeHead() {}, end() {} };
  await assert.rejects(() => teamJournalRoute({ email: 'anna@test.dev', role: 'manager' }, {}, res, url), (e) => e.status === 403);
  let sent = '';
  await teamJournalRoute(owner, {}, { writeHead() {}, setHeader() {}, end(b) { sent = String(b); } }, url);
  assert.ok(JSON.parse(sent).events.length > 0);
});
