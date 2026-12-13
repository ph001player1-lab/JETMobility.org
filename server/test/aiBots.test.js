// «🤖 ИИ-боты»: три бота (клиенты / распознавание / Помощник) — выключатель, бюджет, свой ключ;
// роль «🤖 ИИ-бот» в «Доступах»; брони клиента для бота — только его и без личных данных;
// распознавание договора работает по-прежнему (роль бота клиентов его не касается).
// Все данные выдуманные.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();

// Заглушка Claude: что пришло (ключ, задача) и готовый ответ договора
const claudeCalls = [];
const contractAnswer = {
  client: { name: 'IVAN TESTOV', passport: '751234567', nationality: 'RU', birthDate: '1990-01-02', passportValidTo: '2030-01-01',
    license: 'DL-0001', licenseCategories: 'A, B', licenseValidTo: '2031-05-06', phone: '+7 900 000 00 00', address: '' }
};
const claudeServer = http.createServer((req, res) => {
  const parts = [];
  req.on('data', (c) => parts.push(c));
  req.on('end', () => {
    const body = JSON.parse(Buffer.concat(parts).toString() || '{}');
    claudeCalls.push({ key: req.headers['x-api-key'] || String(req.headers.authorization || '').replace(/^Bearer /, ''), body });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      id: 'msg_test', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify(contractAnswer) }], usage: { input_tokens: 100, output_tokens: 50 }
    }));
  });
});
await new Promise((r) => claudeServer.listen(0, '127.0.0.1', r));
after(() => { claudeServer.closeAllConnections(); claudeServer.close(); });
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${claudeServer.address().port}`;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.ANTHROPIC_API_KEY_CLIENT_BOT;
delete process.env.ANTHROPIC_API_KEY_RECOGNITION;
delete process.env.ANTHROPIC_API_KEY_ASSISTANT;

// Порядок загрузки — как у сервера (index.js → staffPortal.js)
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const s = await import('../src/itSettings.js');
const access = await import('../src/access.js');
const data = await import('../src/aiClientData.js');
const { recognizeContractPhotos } = await import('../src/ai/recognize.js');
const { can, permissionsOf } = await import('../src/roles.js');

const admin = { email: 'admin@test', name: 'Админ', role: 'admin' };
const by = admin.email;
const resetBots = () => { for (const id of ['client', 'docs', 'assistant', 'ledger', 'inspector', 'dispatcher']) s.saveAiBot(id, { on: true, model: '', budgetUsd: 0 }); };

test('у каждой задачи ИИ — свой бот: клиенты, распознавание, Помощник, Счетовод', () => {
  assert.equal(s.aiBotOf('client_bot'), 'client');
  assert.equal(s.aiBotOf('assistant'), 'assistant');
  for (const p of ['contract_photos', 'operation', 'expense', 'chat_translate', 'daily_report']) assert.equal(s.aiBotOf(p), 'docs', p);
  // «Проверить ИИ» — служебная: ни на одного бота
  assert.equal(s.aiBotOf('ai_check'), null);
  // Деньги в рабочей группе, фото чеков и отчёт бухгалтера — у Счетовода ④
  for (const p of ['group_finance', 'finance_photo', 'finance_report']) assert.equal(s.aiBotOf(p), 'ledger', p);
  // Заметки о повреждениях при возврате — у Инспектора ⑤
  assert.equal(s.aiBotOf('inspector_note'), 'inspector');
  assert.equal(s.aiBotOf('dispatcher_note'), 'dispatcher');
  // Неизвестная задача — тоже к боту ②, чтобы любой запрос был под чьим-то выключателем и бюджетом
  assert.equal(s.aiBotOf('something_new'), 'docs');
});

test('ключ: свой у бота, иначе общий; без ключей — ai_no_key', () => {
  resetBots();
  assert.equal(s.aiAllowed('client_bot').code, 'ai_no_key');
  process.env.ANTHROPIC_API_KEY_ASSISTANT = 'key-assistant';
  assert.equal(s.aiAllowed('assistant').ok, true);
  assert.equal(s.aiAllowed('contract_photos').code, 'ai_no_key');
  assert.equal(s.aiBotKey('assistant'), 'key-assistant');
  process.env.ANTHROPIC_API_KEY = 'key-common';
  assert.equal(s.aiBotKey('docs'), 'key-common');
  assert.equal(s.aiBotKey('assistant'), 'key-assistant');
  assert.equal(s.aiBotSettings('assistant').ownKey, true);
  assert.equal(s.aiBotSettings('client').ownKey, false);
  delete process.env.ANTHROPIC_API_KEY_ASSISTANT;
});

test('выключатель и свой бюджет бота останавливают только этого бота', () => {
  resetBots();
  process.env.ANTHROPIC_API_KEY = 'key-common';
  s.saveAiBot('assistant', { on: false });
  assert.equal(s.aiAllowed('assistant').code, 'ai_bot_off');
  assert.equal(s.aiAllowed('client_bot').ok, true);
  assert.equal(s.aiAllowed('operation').ok, true);
  s.saveAiBot('assistant', { on: true });

  // Бюджет бота ② — $1; расход на договор по фото больше — ② стоит, ① и ③ работают
  s.saveAiBot('docs', { budgetUsd: 1 });
  s.recordAiUsage({ model: 'claude-opus-5-5', inputTokens: 1_000_000, purpose: 'contract_photos' });
  assert.equal(s.aiAllowed('expense').code, 'ai_bot_budget');
  assert.equal(s.aiAllowed('assistant').ok, true);
  assert.equal(s.aiAllowed('client_bot').ok, true);
  const docs = s.aiBotsView().find((b) => b.id === 'docs');
  assert.equal(docs.ready, false);
  assert.equal(docs.reason, 'ai_bot_budget');
  assert.ok(docs.month.byPurpose.some((x) => x.purpose === 'contract_photos'));
  // Без своего бюджета (0) — только общий лимит
  s.saveAiBot('docs', { budgetUsd: 0 });
  assert.equal(s.aiAllowed('expense').ok, true);
  // «Проверить ИИ»: расход в общем итоге, но не на Сканере ②
  const before = { all: s.aiMonth().usd, docs: s.aiBotMonth('docs').usd };
  s.recordAiUsage({ model: 'claude-opus-5-5', inputTokens: 100_000, purpose: 'ai_check' });
  assert.ok(s.aiMonth().usd > before.all);
  assert.equal(s.aiBotMonth('docs').usd, before.docs);
  assert.ok(!s.aiBotMonth('docs').byPurpose.some((x) => x.purpose === 'ai_check'));
});

test('настройки бота: проверка значений', () => {
  assert.throws(() => s.saveAiBot('nope', {}), { code: 'bad_bot' });
  assert.throws(() => s.saveAiBot('client', { model: 'gpt-x' }), { code: 'bad_model' });
  assert.throws(() => s.saveAiBot('client', { budgetUsd: -5 }), { code: 'bad_limit' });
  assert.throws(() => s.saveAiBot('assistant', { effort: 'max' }), { code: 'bad_effort' });
  assert.throws(() => s.saveAiBot('assistant', { steps: 7 }), { code: 'bad_steps' });
  const a = s.saveAiBot('assistant', { effort: 'high', steps: 25, model: 'claude-sonnet-5-5' });
  assert.equal(a.effort, 'high');
  assert.equal(a.steps, 25);
  assert.equal(s.aiBotModel('assistant'), 'claude-sonnet-5-5');
  // «Как общая» — модель из общего блока
  s.saveAiBot('assistant', { model: '' });
  assert.equal(s.aiBotModel('assistant'), s.aiSettings().model);
});

test('роль «🤖 ИИ-бот»: только «смотрит», не для людей, не удаляется', () => {
  const view = access.aiRoleView();
  assert.equal(view.id, 'ai_bot');
  assert.deepEqual(view.sections, ['calendar', 'fleet', 'price', 'requests']);
  for (const id of view.sections) assert.equal(view.perms[id], 'view');

  // «меняет» становится «смотрит», чужие разделы не попадают
  access.saveRole({ id: 'ai_bot', perms: { price: 'edit', fleet: 'none', finance: 'view', clients: 'edit' } }, by);
  assert.equal(access.aiRolePerms().price, 'view');
  assert.equal(access.aiCan('fleet'), false);
  assert.equal(access.aiCan('finance'), false);
  assert.equal(access.aiCan('clients'), false);
  assert.ok(access.aiPermissions().every((p) => p.endsWith('.view')));
  assert.ok(!access.aiPermissions().includes('fleet.view'));

  assert.throws(() => access.deleteRole('ai_bot', by), { code: 'role_fixed' });
  assert.equal(access.getRole('ai_bot'), null);
  assert.throws(() => access.saveStaff({ name: 'Тест', roleId: 'ai_bot' }, by, { isAdminEmail: () => false }), { code: 'unknown_role' });
  const overview = access.accessOverview([]);
  assert.ok(!overview.roles.some((r) => r.id === 'ai_bot'));
  assert.equal(overview.aiRole.id, 'ai_bot');

  access.saveRole({ id: 'ai_bot', perms: { fleet: 'view' } }, by);
  assert.equal(access.aiCan('fleet'), true);
});

test('брони клиента для бота: только его (чат, номер, ник), без личных данных', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const plus = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  // Его заявка из WhatsApp, его же заявка с сайта (тот же номер в другом виде), чужая с тем же именем,
  // чужая из Telegram и его заявка-вопрос (вопросы — не брони)
  const mine = db.createRequest({ channel: 'whatsapp', clientChatId: '66810000001@c.us', clientName: 'Test Client', clientPhone: '+66 81 000 0001',
    vehicleType: 'scooter', model: 'Honda PCX 160', dateFrom: plus(3), dateTo: plus(10), comment: 'Отель Тестовый, номер 101', handover: 'delivery' }).id;
  const mineSite = db.createRequest({ channel: 'site', clientName: 'T. Client', clientPhone: '081-000-0001', vehicleType: 'car', model: 'Toyota Yaris', dateFrom: plus(20), dateTo: plus(25) }).id;
  const otherSameName = db.createRequest({ channel: 'whatsapp', clientChatId: '66820000002@c.us', clientName: 'Test Client', clientPhone: '+66 82 000 0002',
    vehicleType: 'scooter', model: 'Yamaha NMAX', dateFrom: plus(1), dateTo: plus(4) }).id;
  const otherTg = db.createRequest({ channel: 'telegram', clientChatId: '700001', clientName: 'Someone', clientUsername: 'someone_else',
    vehicleType: 'motorcycle', dateFrom: today, dateTo: plus(2) }).id;
  db.createRequest({ channel: 'whatsapp', clientChatId: '66810000001@c.us', clientPhone: '+66 81 000 0001', kind: 'question' });

  const chat = { channel: 'whatsapp', id: '66810000001@c.us', phone: '+66810000001', username: null };
  const list = await data.clientBookings(chat);
  const numbers = list.map((b) => b.number).sort((a, b) => a - b);
  assert.deepEqual(numbers, [mine, mineSite].sort((a, b) => a - b));
  assert.ok(!numbers.includes(otherSameName));
  assert.ok(!numbers.includes(otherTg));
  // Только белый список полей — ни имени, ни телефона, ни комментария (отель)
  for (const b of list) assert.deepEqual(Object.keys(b).sort(), ['contract', 'from', 'handover', 'model', 'number', 'stage', 'to', 'type']);
  const block = data.bookingsBlock(list);
  assert.match(block, new RegExp(`request #${mine}`));
  assert.doesNotMatch(block, /Test Client|000 ?0001|0810000001|Отель|101|Yamaha/);

  // Telegram: по нику (без @ и без учёта регистра) — да; по имени — нет
  const tgMine = db.createRequest({ channel: 'site', clientName: 'Someone', clientUsername: '@My_Nick', vehicleType: 'scooter', dateFrom: plus(2), dateTo: plus(5) }).id;
  const tg = await data.clientBookings({ channel: 'telegram', id: '700777', phone: null, username: 'my_nick' });
  assert.deepEqual(tg.map((b) => b.number), [tgMine]);
  const stranger = await data.clientBookings({ channel: 'telegram', id: '700888', phone: null, username: null });
  assert.deepEqual(stranger, []);
  assert.match(data.bookingsBlock([]), /none found/);

  // «Заявки» закрыты роли — бот брони не смотрит, такие вопросы — менеджеру
  access.saveRole({ id: 'ai_bot', perms: { requests: 'none' } }, by);
  assert.equal(await data.clientBookings(chat), null);
  assert.match(data.bookingsBlock(null), /intent "manager"/);
  assert.equal(data.aiAccess().requests, false);
  access.saveRole({ id: 'ai_bot', perms: { requests: 'view' } }, by);
});

test('распознавание договора: ФИО, паспорт и права приходят как есть, даже если роль бота клиентов закрыта', async () => {
  resetBots();
  process.env.ANTHROPIC_API_KEY = 'key-common';
  process.env.ANTHROPIC_API_KEY_RECOGNITION = 'key-docs';
  access.saveRole({ id: 'ai_bot', perms: { calendar: 'none', fleet: 'none', price: 'none', requests: 'none' } }, by);
  claudeCalls.length = 0;
  const out = await recognizeContractPhotos([{ data: Buffer.from('fake-photo').toString('base64'), type: 'image/jpeg' }], admin, '2026-12-09', 'ru');
  assert.equal(out.result.client.name, 'IVAN TESTOV');
  assert.equal(out.result.client.passport, '751234567');
  assert.equal(out.result.client.license, 'DL-0001');
  assert.equal(out.result.client.licenseValidTo, '2031-05-06');
  // Запрос ушёл со своим ключом бота ② и с фото
  assert.equal(claudeCalls.length, 1);
  assert.equal(claudeCalls[0].key, 'key-docs');
  assert.ok(JSON.stringify(claudeCalls[0].body.messages).includes('"type":"image"'));
  // Расход — в бот ②
  assert.ok(s.aiBotMonth('docs').byPurpose.some((x) => x.purpose === 'contract_photos'));

  // Бот ② выключен — распознавание не идёт и Claude не зовём
  s.saveAiBot('docs', { on: false });
  await assert.rejects(() => recognizeContractPhotos([{ data: 'eA==', type: 'image/jpeg' }], admin, '2026-12-09', 'ru'), { code: 'ai_bot_off' });
  assert.equal(claudeCalls.length, 1);
  s.saveAiBot('docs', { on: true });
  delete process.env.ANTHROPIC_API_KEY_RECOGNITION;
  access.saveRole({ id: 'ai_bot', perms: { calendar: 'view', fleet: 'view', price: 'view', requests: 'view' } }, by);
});

test('роль ② «📄 ИИ: распознавание»: закрытая задача не идёт, остальные — да', () => {
  resetBots();
  process.env.ANTHROPIC_API_KEY = 'key-common';
  const view = access.aiRoleView('ai_docs');
  assert.deepEqual(view.sections, ['contracts', 'ops', 'vehicles', 'translate', 'dialogs']);
  assert.ok(view.sections.every((id) => view.perms[id] === 'on'));
  access.saveRole({ id: 'ai_docs', perms: { contracts: 'none', ops: 'edit' } }, by);
  assert.equal(access.aiRolePerms('ai_docs').contracts, 'none');
  assert.equal(access.aiRolePerms('ai_docs').ops, 'on');
  // Задачи Счетовода роль ② не закрывает
  assert.equal(s.aiAllowed('group_finance').ok, true);
  assert.equal(s.aiAllowed('contract_photos').code, 'ai_task_off');
  assert.equal(s.aiAllowed('op_client').code, 'ai_task_off');
  assert.equal(s.aiAllowed('expense').ok, true);
  // «Проверить ИИ» и бот целиком — не задача: работают
  assert.equal(s.aiAllowed('ai_check').ok, true);
  assert.equal(s.aiAllowed('docs').ok, true);
  assert.throws(() => access.deleteRole('ai_docs', by), { code: 'role_fixed' });
  assert.throws(() => access.saveStaff({ name: 'Тест', roleId: 'ai_docs' }, by, { isAdminEmail: () => false }), { code: 'unknown_role' });
  access.saveRole({ id: 'ai_docs', perms: { contracts: 'on' } }, by);
  assert.equal(s.aiAllowed('contract_photos').ok, true);
});

test('роль ③ «🧑‍💼 ИИ: Помощник» — потолок: меньшее из неё и роли того, кто спрашивает', () => {
  const owner = { email: 'owner@test', role: 'owner' };
  const viaAssistant = { ...owner, aiCeiling: 'assistant' };
  // По умолчанию потолка нет — как у сотрудника
  assert.deepEqual(permissionsOf(viaAssistant), permissionsOf(owner));
  access.saveRole({ id: 'ai_assistant', perms: { finance: 'none', fleet: 'view', clients: 'none' } }, by);
  assert.equal(can(owner, 'finance.view'), true);
  assert.equal(can(viaAssistant, 'finance.view'), false);
  assert.equal(can(viaAssistant, 'fleet.view'), true);
  assert.equal(can(viaAssistant, 'fleet.edit'), false);
  assert.equal(can(owner, 'fleet.edit'), true);
  // Контакты клиентов закрыты — и производное «личное в журнале» тоже
  assert.equal(can(owner, 'journal.private'), true);
  assert.equal(can(viaAssistant, 'journal.private'), false);
  // Потолок не добавляет прав: у менеджера «Финансов» нет и через Помощника не будет
  access.saveRole({ id: 'ai_assistant', perms: { finance: 'view' } }, by);
  assert.equal(can({ email: 'm@test', role: 'manager', aiCeiling: 'assistant' }, 'finance.view'), false);
  // Админ через Помощника тоже упирается в потолок
  access.saveRole({ id: 'ai_assistant', perms: { finance: 'none' } }, by);
  assert.equal(can({ email: 'a@test', role: 'admin', aiCeiling: 'assistant' }, 'finance.view'), false);
  assert.equal(can({ email: 'a@test', role: 'admin' }, 'finance.view'), true);
  const overview = access.accessOverview([]);
  assert.deepEqual(overview.aiRoles.map((r) => r.id), ['ai_bot', 'ai_docs', 'ai_assistant', 'ai_ledger', 'ai_inspector', 'ai_dispatcher', 'ai_analyst',
    'ai_agent_mkt', 'ai_agent_sales', 'ai_agent_fin', 'ai_agent_hr', 'ai_agent_svc', 'ai_agent_log']);
  assert.ok(!overview.roles.some((r) => r.id.startsWith('ai_')));
  // вернуть без потолка
  access.saveRole({ id: 'ai_assistant', perms: { finance: 'view', fleet: 'edit', clients: 'view' } }, by);
  assert.deepEqual(permissionsOf(viaAssistant), permissionsOf(owner));
});
