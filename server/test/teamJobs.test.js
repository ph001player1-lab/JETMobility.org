// «📋 Должностная инструкция» ИИ-сотрудников: у ИИ-агента — своя инструкция (главный промпт в «Совете»),
// с историей версий и возвратом; у ИИ-бота — основа в программе + «Дополнения от админа», которые
// дописываются только к его собственным задачам; Консультант ① и скрипт-боты здесь не правятся.
// Доступ — только владельцу и админу. Заглушка Claude, данные выдуманные.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();

// Заглушка Claude: запоминает запросы, отвечает коротко
const requests = [];
const claudeServer = http.createServer((req, res) => {
  const parts = [];
  req.on('data', (c) => parts.push(c));
  req.on('end', () => {
    const body = JSON.parse(Buffer.concat(parts).toString() || '{}');
    requests.push(body);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id: `msg_${requests.length}`, type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', content: [{ type: 'text', text: 'Коротко: всё по плану.' }], usage: { input_tokens: 100, output_tokens: 10 } }));
  });
});
await new Promise((r) => claudeServer.listen(0, '127.0.0.1', r));
after(() => { claudeServer.closeAllConnections(); claudeServer.close(); });
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${claudeServer.address().port}`;
process.env.ANTHROPIC_API_KEY = 'test-key';

await import('../src/staffPortal.js');
const team = await import('../src/team.js');
const jobs = await import('../src/teamJobs.js');
const council = await import('../src/council.js');

const owner = { email: 'owner@test.dev', name: 'Владелец', role: 'owner' };
const admin = { email: 'boss@test.dev', name: 'Test Admin', role: 'admin' };
const manager = { email: 'anna@test.dev', name: 'Test Anna', role: 'manager' };

const post = (body) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers: { 'content-type': 'application/json' } });
async function call(route, staff, body, query = '') {
  let sent = null;
  const res = { writeHead() {}, setHeader() {}, end(b) { sent = JSON.parse(b); } };
  await route(staff, body ? post(body) : { method: 'GET' }, res, new URL(`http://x/api${query}`));
  return sent;
}
const systemText = (body) => (typeof body.system === 'string' ? body.system : JSON.stringify(body.system));

const LONG = 'Ты — тестовый Продажник. Следи за заявками и бронями, называй цифры и предлагай один шаг.';

test('ИИ-агент: исходная инструкция есть сразу, своя — с историей, возврат и «Вернуть исходную»', () => {
  const start = jobs.jobView('head_sales');
  assert.equal(start.kind, 'agent');
  assert.equal(start.custom, false);
  assert.equal(start.text, jobs.DEFAULT_AGENT.head_sales);
  assert.deepEqual(start.versions, []);
  assert.ok(jobs.DEFAULT_AGENT.head_sales.length > 200);
  // У всех шести агентов есть исходная инструкция
  for (const id of jobs.AGENT_IDS) assert.ok(jobs.agentInstruction(id).length > 200, id);

  // Слишком коротко / слишком длинно — не пишется
  assert.throws(() => jobs.saveJob('head_sales', 'Продавай.', owner), (e) => e.code === 'too_short');
  assert.throws(() => jobs.saveJob('head_sales', 'я'.repeat(jobs.MAX_AGENT + 1), owner), (e) => e.code === 'too_long');
  // Исходный текст без правок — новой версии нет
  assert.equal(jobs.saveJob('head_sales', jobs.DEFAULT_AGENT.head_sales, owner).versions.length, 0);

  const v1 = jobs.saveJob('head_sales', LONG, owner);
  assert.equal(v1.custom, true);
  assert.equal(v1.text, LONG);
  assert.equal(v1.versions.length, 1);
  assert.equal(v1.versions[0].by, 'Владелец');
  assert.equal(v1.versions[0].current, true);
  assert.equal(jobs.agentInstruction('head_sales'), LONG);
  // Тот же текст ещё раз — без новой версии
  assert.equal(jobs.saveJob('head_sales', `  ${LONG}\r\n`, admin).versions.length, 1);

  const v2 = jobs.saveJob('head_sales', `${LONG} Отвечай по-деловому.`, admin);
  assert.equal(v2.versions.length, 2);
  assert.equal(v2.versions[0].by, 'Test Admin');
  // Посмотреть прошлую и вернуть её — записывается новой версией
  const old = v2.versions[1];
  assert.equal(jobs.jobVersion('head_sales', old.id).text, LONG);
  const back = jobs.restoreJob('head_sales', old.id, owner);
  assert.equal(back.text, LONG);
  assert.equal(back.versions.length, 3);
  assert.throws(() => jobs.jobVersion('head_sales', 999999), (e) => e.status === 404);
  // Чужую версию по номеру не вернуть
  assert.throws(() => jobs.jobVersion('head_fin', old.id), (e) => e.status === 404);

  // Пустой текст — вернуть исходную; кнопки «вернуть» больше нет
  const reset = jobs.saveJob('head_sales', '', owner);
  assert.equal(reset.text, jobs.DEFAULT_AGENT.head_sales);
  assert.equal(reset.custom, false);
  assert.equal(reset.versions.length, 4);
});

test('ИИ-бот: дополнения от админа — только к его собственным задачам; основа не меняется', () => {
  assert.equal(jobs.jobView('ledger').kind, 'bot');
  assert.equal(jobs.jobView('ledger').text, '');
  assert.equal(jobs.withAdditions('SYS', 'ledger', 'group_finance'), 'SYS');

  const v = jobs.saveJob('ledger', 'Слово «депозит» в группе — это залог.', owner);
  assert.equal(v.custom, true);
  assert.equal(v.max, jobs.MAX_BOT);
  assert.equal(jobs.botAdditions('ledger'), 'Слово «депозит» в группе — это залог.');

  // Свои задачи Счетовода — с дополнениями (строка и массив блоков)
  const s = jobs.withAdditions('SYS', 'ledger', 'group_finance');
  assert.match(s, /^SYS\n\nAdditions from the company admin/);
  assert.match(s, /депозит/);
  const arr = jobs.withAdditions([{ type: 'text', text: 'A' }], 'ledger', 'finance_photo');
  assert.equal(arr.length, 2);
  assert.match(arr[1].text, /депозит/);
  // Чужие задачи — без них (документы читает Сканер, не Счетовод)
  assert.equal(jobs.withAdditions('SYS', 'ledger', 'contract_photos'), 'SYS');
  assert.equal(jobs.withAdditions('SYS', 'docs', 'contract_photos'), 'SYS');
  assert.equal(jobs.withAdditions('SYS', 'nobody', 'group_finance'), 'SYS');

  assert.throws(() => jobs.saveJob('ledger', 'я'.repeat(jobs.MAX_BOT + 1), owner), (e) => e.code === 'too_long');
  // Очистить дополнения — пустая версия, к промпту больше ничего не дописывается
  const cleared = jobs.saveJob('ledger', '   ', owner);
  assert.equal(cleared.text, '');
  assert.equal(cleared.custom, false);
  assert.equal(cleared.versions.length, 2);
  assert.equal(jobs.withAdditions('SYS', 'ledger', 'group_finance'), 'SYS');
});

test('Консультант ①: здесь — только «Когда ответ не нужен» (проверка перед напоминанием); скрипт-боты не правятся', () => {
  assert.deepEqual(jobs.jobView('client'), { kind: 'client', text: '', custom: false, max: jobs.MAX_BOT, versions: [], proposal: null });
  const saved = jobs.saveJob('client', '«Спасибо, до завтра» — ответ не нужен.', owner);
  assert.equal(saved.kind, 'client');
  assert.equal(saved.versions.length, 1);
  // Дополнения идут только в проверку «нужен ли ответ», не в разговор с клиентом
  assert.match(jobs.withAdditions('SYS', 'client', 'reply_check'), /до завтра/);
  assert.equal(jobs.withAdditions('SYS', 'client', 'client_chat'), 'SYS');
  jobs.saveJob('client', '', owner);
  assert.equal(jobs.jobView('guard'), null);
  assert.equal(jobs.jobView('anna@test.dev'), null);
});

test('маршруты: только владелец и админ; инструкция агента — в его промпте «Совета»', async () => {
  await assert.rejects(call(team.teamJobRoute, manager, null, '?id=head_fin'), (e) => e.status === 403);
  await assert.rejects(call(team.teamJobSaveRoute, manager, { id: 'head_fin', text: LONG }), (e) => e.status === 403);
  // Скрипт-бот и человек — не ИИ
  await assert.rejects(call(team.teamJobRoute, owner, null, '?id=guard'), (e) => e.code === 'unknown_staff');

  const got = await call(team.teamJobRoute, admin, null, '?id=head_fin');
  assert.equal(got.job.kind, 'agent');
  const custom = 'Ты — Казначей ТЕСТ-777: смотри только деньги, кассу и сверку с бухгалтером, коротко.';
  const saved = await call(team.teamJobSaveRoute, admin, { id: 'head_fin', text: custom });
  assert.equal(saved.job.text, custom);
  const restored = await call(team.teamJobSaveRoute, owner, { id: 'head_fin', restore: saved.job.versions[0].id });
  assert.equal(restored.job.versions.length, 1, 'тот же текст — без новой версии');
  const ver = await call(team.teamJobVersionRoute, owner, null, `?id=head_fin&v=${saved.job.versions[0].id}`);
  assert.equal(ver.text, custom);

  // Вопрос Казначею: в системном промпте — его инструкция и неизменные правила поверх
  requests.length = 0;
  await call(council.councilAskRoute, owner, { agent: 'fin', text: 'Что важного?', period: 'today' });
  const sys = systemText(requests[0]);
  assert.match(sys, /<job_description>[\s\S]*ТЕСТ-777[\s\S]*<\/job_description>/);
  assert.match(sys, /always win over the job description/);
  // Цели не заданы — агент знает и это
  assert.match(JSON.stringify(requests[0].messages), /No goals are set for this month yet/);
});
