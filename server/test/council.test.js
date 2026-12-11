// «🏛 Совет ИИ-агентов»: шесть агентов (модели по умолчанию, роли-потолки), цифры и проблемы
// отделов за период, вопрос агенту (только «смотреть»-инструменты, цифры отдела — если раздел открыт
// его роли), «Спросить всех» (выключенный пропускается), задача от имени владельца или админа
// (без пометки ИИ; Механику — в «🔧 Сервис»), разговоры у каждого свои, доступ только владельцу
// и админу. Заглушка Claude, данные выдуманные.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();

const TODAY = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
// Заглушка Claude: «USE_TOOL» в вопросе — сначала просит цифры отдела, потом отвечает по ним
const requests = [];
const claudeServer = http.createServer((req, res) => {
  const parts = [];
  req.on('data', (c) => parts.push(c));
  req.on('end', () => {
    const body = JSON.parse(Buffer.concat(parts).toString() || '{}');
    requests.push(body);
    const last = body.messages[body.messages.length - 1];
    const text = typeof last.content === 'string' ? last.content : JSON.stringify(last.content);
    const tools = (body.tools || []).map((x) => x.name);
    let content;
    if (text.includes('tool_result')) content = [{ type: 'text', text: 'По цифрам отдела всё видно.' }];
    else if (text.includes('USE_TOOL') && tools.includes('department_numbers')) content = [{ type: 'tool_use', id: 'toolu_1', name: 'department_numbers', input: { period: '7d' } }];
    else if (text.includes('USE_YESTERDAY') && tools.includes('department_numbers')) content = [{ type: 'tool_use', id: 'toolu_3', name: 'department_numbers', input: { from: '2020-01-01', to: '2020-03-01' } }];
    else if (text.includes('USE_JOURNAL') && tools.includes('team_journal')) content = [{ type: 'tool_use', id: 'toolu_2', name: 'team_journal', input: { from: TODAY, to: TODAY } }];
    else content = [{ type: 'text', text: 'Главное: две заявки ждут.\n• Кому: Test Anna — перезвонить клиенту сегодня' }];
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id: `msg_${requests.length}`, type: 'message', role: 'assistant', model: body.model, stop_reason: content[0].type === 'tool_use' ? 'tool_use' : 'end_turn', content, usage: { input_tokens: 1000, output_tokens: 100 } }));
  });
});
await new Promise((r) => claudeServer.listen(0, '127.0.0.1', r));
after(() => { claudeServer.closeAllConnections(); claudeServer.close(); });
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${claudeServer.address().port}`;
process.env.ANTHROPIC_API_KEY = 'test-key';

await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const access = await import('../src/access.js');
const it = await import('../src/itSettings.js');
const team = await import('../src/team.js');
const council = await import('../src/council.js');
const { can } = await import('../src/roles.js');

const opts = { isAdminEmail: () => false };
access.saveStaff({ name: 'Test Anna', email: 'anna@test.dev', roleId: 'manager', active: true }, 'test', opts);
access.saveStaff({ name: 'Test Mech', email: 'mech@test.dev', roleId: 'service', active: true }, 'test', opts);
access.saveStaff({ name: 'Test Admin', email: 'boss@test.dev', roleId: 'admin', active: true }, 'test', opts);

const owner = { email: 'owner@test.dev', name: 'Владелец', role: 'owner' };
const admin = { email: 'boss@test.dev', name: 'Test Admin', role: 'admin' };
const manager = { email: 'anna@test.dev', name: 'Test Anna', role: 'manager' };

const post = (body) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers: { 'content-type': 'application/json' } });
// Вызвать маршрут и получить ответ JSON
async function call(route, staff, body, query = '') {
  let sent = null;
  const res = { writeHead() {}, setHeader() {}, end(b) { sent = JSON.parse(b); } };
  await route(staff, body ? post(body) : { method: 'GET' }, res, new URL(`http://x/api${query}`));
  return sent;
}
const userText = (body) => {
  const last = body.messages[body.messages.length - 1];
  return typeof last.content === 'string' ? last.content : JSON.stringify(last.content);
};

// Новая заявка, которую ещё никто не взял — у Продажника «ждут «Беру»»
db.createRequest({ channel: 'whatsapp', clientChatId: '66800000009@s.whatsapp.net', clientName: 'Test Client', clientPhone: '+66800000009', vehicleType: 'scooter', dateFrom: '2027-01-12', dateTo: '2027-01-19', kind: 'rental' });

test('шесть ИИ-агентов: модели по умолчанию (Opus — Продажник), глубина «обычно», роли-потолки', () => {
  assert.equal(it.aiBotModel('head_sales'), 'claude-opus-5-5');
  for (const d of ['mkt', 'fin', 'hr', 'svc', 'log']) assert.equal(it.aiBotModel(`head_${d}`), 'claude-sonnet-5-5', d);
  assert.equal(it.aiBotSettings('head_hr').depth, 'medium');
  // Роль агента — потолок: Казначей видит «Финансы», Маркетолог — нет (даже если спрашивает владелец)
  assert.equal(can({ ...owner, aiCeiling: 'head_fin' }, 'finance.view'), true);
  assert.equal(can({ ...owner, aiCeiling: 'head_mkt' }, 'finance.view'), false);
  assert.equal(can({ ...owner, aiCeiling: 'head_mkt' }, 'marketing.view'), true);
  // И ничего не меняет: «правит» в роли агента не бывает
  assert.equal(can({ ...owner, aiCeiling: 'head_svc' }, 'service.edit'), false);
  const roles = access.aiRolesView().filter((r) => r.agent);
  assert.deepEqual(roles.map((r) => r.agent), ['mkt', 'sales', 'fin', 'hr', 'svc', 'log']);
  access.saveRole({ id: 'ai_agent_fin', perms: { finance: 'edit' } }, 'test');
  assert.equal(access.aiRolesView().find((r) => r.id === 'ai_agent_fin').perms.finance, 'view');
});

test('Совет: шесть карточек с цифрами и проблемами за сегодня / 7 / 30 дней', async () => {
  for (const period of ['today', '7d', '30d']) {
    const view = await call(council.councilRoute, owner, null, `?period=${period}`);
    assert.equal(view.period, period);
    assert.deepEqual(view.agents.map((a) => a.dept), ['mkt', 'sales', 'fin', 'hr', 'svc', 'log']);
    for (const a of view.agents) {
      assert.equal(a.ok, true, `${period} ${a.dept}`);
      assert.ok(a.nums.length >= 5, a.dept);
      assert.equal(a.ready, true);
    }
  }
  const sales = (await call(council.councilRoute, owner, null, '?period=today')).agents.find((a) => a.dept === 'sales');
  assert.equal(sales.model, 'claude-opus-5-5');
  assert.equal(sales.nums.find((n) => n.k === 'leads').v, 1);
  assert.ok(sales.problems.some((p) => p.k === 'waiting' && p.tone === 'bad'));
  // Непонятный период — «сегодня»
  assert.equal((await call(council.councilRoute, owner, null, '?period=year')).period, 'today');
});

test('Диспетчер ⑥ приостановлен — у Логиста нет цифр по курьерам, только пометка', async () => {
  it.saveAiBot('dispatcher', { on: false });
  try {
    const log = (await call(council.councilRoute, owner, null, '?period=today')).agents.find((a) => a.dept === 'log');
    assert.equal(log.ok, true);
    assert.deepEqual(log.nums, []);
    assert.deepEqual(log.problems.map((p) => p.k), ['dispatcherOff']);
  } finally { it.saveAiBot('dispatcher', { on: true }); }
  const back = (await call(council.councilRoute, owner, null, '?period=today')).agents.find((a) => a.dept === 'log');
  assert.ok(back.nums.length >= 5);
});

test('вопрос агенту: только «смотреть»-инструменты, цифры отдела в запросе, расход — на агента', async () => {
  requests.length = 0;
  const r = await call(council.councilAskRoute, owner, { agent: 'sales', text: 'Что важного?', period: 'today' });
  assert.deepEqual(r.messages.map((m) => m.role), ['user', 'assistant']);
  assert.match(r.messages[1].text, /две заявки ждут/);
  assert.equal(r.targets.kind, 'internal');
  assert.equal(r.targets.people[0].name, 'Test Anna'); // менеджер — первым у Продажника
  const body = requests[0];
  assert.equal(body.model, 'claude-opus-5-5');
  assert.equal(body.output_config.effort, 'medium');
  const tools = body.tools.map((x) => x.name);
  assert.ok(tools.includes('department_numbers'));
  for (const action of ['propose_fleet_fix', 'comment_request', 'create_internal_request', 'create_ticket']) assert.ok(!tools.includes(action), action);
  assert.match(userText(body), /Your dashboard for this period/);
  assert.match(body.system[0].text, /Продажник/);
  assert.match(body.system[0].text, /Never suggest writing first to a client/);
  const usage = db.raw.prepare("SELECT purpose, by_email FROM ai_usage WHERE purpose = 'agent_sales'").all();
  assert.equal(usage.length, 1);
  assert.equal(usage[0].by_email, owner.email);
});

test('инструмент отдела: агент просит цифры за 7 дней и отвечает по ним', async () => {
  requests.length = 0;
  const r = await call(council.councilAskRoute, owner, { agent: 'fin', text: 'USE_TOOL сколько выручки?', period: 'today' });
  assert.equal(requests.length, 2);
  const result = JSON.stringify(requests[1].messages);
  assert.match(result, /tool_result/);
  assert.match(result, /\\"period\\":\\"7d\\"/);
  assert.match(r.messages[r.messages.length - 1].text, /По цифрам отдела/);
});

test('раздел отдела закрыт роли агента — цифр отдела нет ни в запросе, ни в инструментах', async () => {
  access.saveRole({ id: 'ai_agent_mkt', perms: { marketing: 'none' } }, 'test');
  requests.length = 0;
  await call(council.councilAskRoute, owner, { agent: 'mkt', text: 'Откуда клиенты?', period: '7d' });
  assert.ok(!requests[0].tools.map((x) => x.name).includes('department_numbers'));
  assert.match(userText(requests[0]), /closed for your role/);
  access.saveRole({ id: 'ai_agent_mkt', perms: { marketing: 'view' } }, 'test');
});

test('выключенный агент не отвечает; «Спросить всех» — остальные отвечают коротко', async () => {
  team.setTeamStatus({ kind: 'ai', id: 'head_log', status: 'paused' }, owner);
  await assert.rejects(call(council.councilAskRoute, owner, { agent: 'log', text: 'Как курьеры?' }), (e) => e.status === 503 && e.message === 'ai_bot_off');
  requests.length = 0;
  const r = await call(council.councilAskAllRoute, admin, { text: 'Что сейчас главное?', period: '7d' });
  assert.equal(r.answers.length, 6);
  assert.equal(r.answers.find((a) => a.agent === 'log').error, 'ai_bot_off');
  assert.equal(r.answers.filter((a) => a.reply).length, 5);
  assert.equal(requests.length, 5);
  for (const body of requests) assert.equal(body.output_config.effort, 'low');
  assert.match(requests[0].system[0].text, /all six agents at once/);
  // Ответ сохранён в разговоре с агентом — с пометкой «вопрос всем»
  const chat = await call(council.councilChatRoute, admin, null, '?agent=hr');
  assert.equal(chat.messages[1].batch, r.batch);
  team.setTeamStatus({ kind: 'ai', id: 'head_log', status: 'active' }, owner);
});

test('разговоры у каждого свои; «Начать заново» скрывает прошлые', async () => {
  const mine = await call(council.councilChatRoute, owner, null, '?agent=sales');
  assert.equal(mine.messages.length, 2);
  const his = await call(council.councilChatRoute, admin, null, '?agent=sales');
  assert.deepEqual(his.messages.map((m) => m.batch), [his.messages[0].batch, his.messages[0].batch]); // только «вопрос всем»
  await call(council.councilClearRoute, owner, { agent: 'sales' });
  assert.equal((await call(council.councilChatRoute, owner, null, '?agent=sales')).messages.length, 0);
});

test('задача из ответа — от имени владельца или админа, без пометки ИИ; Механику — в «Сервис»', async () => {
  const r = await call(council.councilTaskRoute, admin, { dept: 'sales', title: 'Перезвонить клиенту', details: 'Главное: две заявки ждут.', assigneeEmail: 'anna@test.dev', priority: 'high' });
  assert.equal(r.kind, 'internal');
  assert.equal(r.number, `В-${r.id}`);
  const row = db.raw.prepare('SELECT * FROM internal_requests WHERE id = ?').get(r.id);
  assert.equal(row.created_by_email, admin.email);
  assert.equal(row.created_by_name, 'Test Admin');
  assert.equal(row.assignee_email, 'anna@test.dev');
  assert.equal(row.priority, 'high');
  const s = await call(council.councilTaskRoute, owner, { dept: 'svc', title: 'Проверить тормоза', assigneeEmail: 'mech@test.dev' });
  assert.equal(s.kind, 'service');
  assert.equal(s.number, `S-${s.id}`);
  const job = db.raw.prepare('SELECT * FROM service_jobs WHERE id = ?').get(s.id);
  assert.equal(job.created_by_email, owner.email);
  assert.equal(job.assignee_email, 'mech@test.dev');
  // Кому — только из списка; без заголовка — нельзя
  await assert.rejects(call(council.councilTaskRoute, owner, { dept: 'svc', title: 'Проверить', assigneeEmail: 'anna@test.dev' }), (e) => e.message === 'bad_assignee');
  await assert.rejects(call(council.councilTaskRoute, owner, { dept: 'fin', title: 'x' }), (e) => e.message === 'title_required');
  await assert.rejects(call(council.councilTaskRoute, owner, { dept: 'boss', title: 'Сделать' }), (e) => e.message === 'unknown_agent');
});

test('период: «вчера», любой день и диапазон до 31 дня; будущее и длиннее — ошибка', () => {
  const now = Date.parse('2026-12-11T12:00:00+07:00');
  const y = council.windowOf('yesterday', now);
  assert.deepEqual([y.period, y.fromDay, y.toDay], ['yesterday', '2026-12-10', '2026-12-10']);
  assert.equal(y.to - y.from, 24 * 3600e3);
  const one = council.windowOf('today', now, { from: '2026-12-03' });
  assert.deepEqual([one.fromDay, one.toDay], ['2026-12-03', '2026-12-03']);
  const r = council.windowOf('today', now, { from: '2026-11-15', to: '2026-12-10' });
  assert.deepEqual([r.fromDay, r.toDay], ['2026-11-15', '2026-12-10']);
  assert.throws(() => council.windowOf('today', now, { from: '2026-10-01', to: '2026-12-10' }), { code: 'bad_period' });
  assert.throws(() => council.windowOf('today', now, { from: '2026-12-12' }), { code: 'bad_period' });
  assert.ok(council.PERIODS.includes('yesterday'));
});

test('агент видит свою команду: боты, их работа и люди отдела — без телефонов и почты', async () => {
  const { teamBrief } = await import('../src/teamBrief.js');
  const brief = await teamBrief('sales', council.windowOf('7d'));
  const names = brief.team.map((b) => b.name);
  assert.ok(names.some((x) => /Консультант|Consultant/.test(x)), 'Консультант ① — подчинённый Продажника');
  assert.ok(names.some((x) => /Охранник|Guard/.test(x)), 'и Охранник');
  for (const b of brief.team) assert.ok(b.how && b.status, b.name);
  assert.ok(brief.people.some((p) => p.name === 'Test Anna'));
  const all = JSON.stringify(brief);
  assert.ok(!/@test\.dev|66800000009|\+66/.test(all), 'ни почты, ни телефонов');
  // У Логиста — Диспетчер, у Кадровика — Сканер и Наставник
  const log = await teamBrief('log', council.windowOf('7d'));
  assert.ok(log.team.some((b) => /Диспетчер|Dispatcher/.test(b.name)));
  const hr = await teamBrief('hr', council.windowOf('7d'));
  assert.equal(hr.team.length >= 2, true);
});

test('вопрос агенту: в запросе — его команда и журнал подчинённых; глубина Extra', async () => {
  requests.length = 0;
  team.saveTeamAi({ id: 'head_sales', depth: 'xhigh' });
  await call(council.councilAskRoute, owner, { agent: 'sales', text: 'Как работает Консультант?', period: 'today' });
  const body = requests[0];
  assert.match(userText(body), /Your team for this period/);
  assert.ok(body.tools.map((x) => x.name).includes('team_journal'));
  assert.equal(body.output_config.effort, 'xhigh');
  assert.equal(body.max_tokens, 64000);
  assert.match(body.system[0].text, /team_journal/);
  team.saveTeamAi({ id: 'head_sales', depth: 'medium' });
  // «Спросить всех» — всегда коротко, даже если агенту стоит Extra
  requests.length = 0;
  team.saveTeamAi({ id: 'head_sales', depth: 'xhigh' });
  await call(council.councilAskAllRoute, owner, { text: 'Коротко: что важного?', period: 'today' });
  const sales = requests.find((b) => /Продажник/.test(b.system[0].text));
  assert.ok(sales.max_tokens <= 4000);
  team.saveTeamAi({ id: 'head_sales', depth: 'medium' });
});

test('журнал подчинённых: агент просит действия за день; плохой период — ошибка, а не падение', async () => {
  requests.length = 0;
  const r = await call(council.councilAskRoute, owner, { agent: 'sales', text: 'USE_JOURNAL что делал Консультант?', period: 'today' });
  assert.equal(requests.length, 2);
  const result = JSON.stringify(requests[1].messages);
  assert.match(result, /tool_result/);
  assert.match(result, /\\"total\\":/);
  assert.match(r.messages[r.messages.length - 1].text, /По цифрам отдела/);
  requests.length = 0;
  await call(council.councilAskRoute, owner, { agent: 'sales', text: 'USE_YESTERDAY цифры за весну', period: 'today' });
  assert.match(JSON.stringify(requests[1].messages), /bad_period/);
});

test('доступ: только владелец и админ; пустой вопрос — ошибка', async () => {
  for (const route of [council.councilRoute, council.councilChatRoute]) {
    await assert.rejects(call(route, manager, null, '?agent=sales'), (e) => e.status === 403);
  }
  await assert.rejects(call(council.councilAskRoute, manager, { agent: 'sales', text: 'Привет' }), (e) => e.status === 403);
  await assert.rejects(call(council.councilTaskRoute, manager, { dept: 'sales', title: 'Задача' }), (e) => e.status === 403);
  await assert.rejects(call(council.councilAskRoute, owner, { agent: 'sales', text: '   ' }), (e) => e.message === 'empty');
  await assert.rejects(call(council.councilAskRoute, owner, { agent: 'ceo', text: 'Привет' }), (e) => e.message === 'unknown_agent');
});
