// Вкладка «🪪 Персонал»: все сотрудники (люди, ИИ-агенты, ИИ-боты, скрипт-боты), статусы действуют по-настоящему
// (человек не входит в портал, бот и охранник выключаются), себе и последнему админу статус
// не сменить, модели ИИ по умолчанию (Opus — только Продажник, Haiku — Инспектор и Диспетчер),
// глубина ботов ① и ② и ИИ-агентов, доступ только владельцу и админу. Данные выдуманные.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();

// Заглушка Claude: запоминает, с какой глубиной (effort) пришёл запрос
const efforts = [];
const claudeServer = http.createServer((req, res) => {
  const parts = [];
  req.on('data', (c) => parts.push(c));
  req.on('end', () => {
    const body = JSON.parse(Buffer.concat(parts).toString() || '{}');
    efforts.push(body.output_config?.effort);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id: 'msg_test', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', content: [{ type: 'text', text: '{"ok":true}' }], usage: { input_tokens: 10, output_tokens: 5 } }));
  });
});
await new Promise((r) => claudeServer.listen(0, '127.0.0.1', r));
after(() => { claudeServer.closeAllConnections(); claudeServer.close(); });
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${claudeServer.address().port}`;
process.env.ANTHROPIC_API_KEY = 'test-key';

const db = await import('../src/db.js');
const access = await import('../src/access.js');
const team = await import('../src/team.js');
const it = await import('../src/itSettings.js');
const guard = await import('../src/botGuard.js');
const { askStructured } = await import('../src/ai/claude.js');

const opts = { isAdminEmail: () => false };
const add = (name, email, roleId) => access.saveStaff({ name, email, roleId, active: true }, 'test', opts);
const anna = add('Test Anna', 'anna@test.dev', 'manager');
const boris = add('Test Boris', 'boris@test.dev', 'courier');
const adminRow = add('Test Admin', 'boss@test.dev', 'admin');
add('Test Agent', 'agent@test.dev', 'agent');

const owner = { email: 'owner@test.dev', name: 'Владелец', role: 'owner' };
const admin = { email: 'boss@test.dev', name: 'Test Admin', role: 'admin' };
const manager = { email: 'anna@test.dev', name: 'Test Anna', role: 'manager' };

const person = (view, id) => view.people.find((p) => p.id === id);
const ai = (view, id) => view.ai.find((x) => x.id === id);

test('боты ①–③ по умолчанию на Sonnet 5.6; миграция 28 выбранную модель не трогает', () => {
  for (const id of ['client', 'docs', 'assistant']) assert.equal(it.aiBotModel(id), 'claude-sonnet-5-6');
  // Повторный прогон миграции не меняет модель, которую выбрал админ
  it.saveAiBot('client', { model: 'claude-opus-5-5' });
  db.raw.exec("INSERT INTO settings (key, value) VALUES ('bots.client.model', 'claude-sonnet-5-5') ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE settings.value = ''");
  assert.equal(it.aiBotModel('client'), 'claude-opus-5-5');
  it.saveAiBot('client', { model: 'claude-sonnet-5-6' });
});

test('список: люди по отделам, ИИ и скрипт, модели по умолчанию', () => {
  const view = team.teamView(owner);
  assert.equal(person(view, anna.id).dept, 'sales');
  assert.equal(person(view, boris.id).dept, 'log');
  assert.equal(person(view, adminRow.id).dept, 'top');
  // Внештатные агенты — у Маркетолога (отдельным списком «внештатные»)
  assert.equal(view.people.find((p) => p.name === 'Test Agent').dept, 'mkt');
  assert.equal(view.people.find((p) => p.name === 'Test Agent').outside, true);
  assert.equal(person(view, anna.id).outside, false);
  assert.equal(person(view, anna.id).status, 'active');
  assert.deepEqual(view.depts.map((d) => d.id), ['mkt', 'sales', 'fin', 'hr', 'svc', 'log']);
  // Решение владельца 25.12: все на Sonnet 5.6; Extra — у агентов, у Аналитика — в рассуждениях («как задумано»), остальные — Medium
  for (const x of view.ai.filter((a) => a.kind === 'ai')) {
    assert.equal(x.model, 'claude-sonnet-5-6', x.id);
    assert.equal(x.defaultModel, 'claude-sonnet-5-6', x.id);
    assert.equal(x.depth, x.tier === 'head' ? 'xhigh' : x.id === 'analyst' ? '' : 'medium', x.id);
  }
  // Все работают: шесть ИИ-агентов, ИИ-боты ①–⑥, скрипт-боты (охранник и наблюдатель) — вакансий нет
  assert.deepEqual(view.ai.filter((x) => x.status === 'vacant').map((x) => x.id), []);
  assert.equal(view.ai.filter((x) => x.tier === 'head' && x.built && x.status === 'active').length, 6);
  assert.equal(ai(view, 'ledger').built, true);
  assert.equal(ai(view, 'inspector').built, true);
  assert.equal(ai(view, 'dispatcher').built, true);
  assert.deepEqual({ ...view.rules }, { dayFrom: '10:00', dayTo: '19:00', overtimeHours: 9, dayHours: 9 });
  assert.equal(ai(view, 'guard').kind, 'script');
  assert.equal(ai(view, 'guard').model, undefined);
  assert.equal(ai(view, 'head_mkt').status, 'active');
  assert.equal(ai(view, 'head_mkt').keyName, 'ANTHROPIC_API_KEY_AGENT_MKT');
  assert.deepEqual(ai(view, 'head_mkt').depths, ['low', 'medium', 'high', 'xhigh'], 'ИИ-агентам — до «Очень глубоко (Extra)», без Max');
  assert.ok(!ai(view, 'client').depths.includes('xhigh'), 'ИИ-ботам Extra не нужен');
  assert.equal(ai(view, 'head_mkt').depth, 'xhigh');
  // Наблюдатель — скрипт в отделе Кадровика (решение 13.12: его записи проверяет Аналитик), всегда работает;
  // у ботов — их роль и имя своего ключа
  assert.equal(ai(view, 'observer').kind, 'script');
  assert.equal(ai(view, 'observer').dept, 'hr');
  assert.equal(ai(view, 'observer').locked, true);
  assert.equal(ai(view, 'observer').status, 'active');
  assert.equal(ai(view, 'client').role.id, 'ai_bot');
  assert.equal(ai(view, 'ledger').keyName, 'ANTHROPIC_API_KEY_LEDGER');
  assert.equal(ai(view, 'assistant').steps, 8);
});

test('наблюдателя выключить нельзя; Наставнику — шаги только из списка', () => {
  assert.throws(() => team.setTeamStatus({ kind: 'script', id: 'observer', status: 'paused' }, owner), (e) => e.status === 409 && e.message === 'locked');
  assert.equal(ai(team.teamView(owner), 'observer').status, 'active');
  assert.throws(() => team.saveTeamAi({ id: 'assistant', steps: 7 }), (e) => e.message === 'bad_steps');
  team.saveTeamAi({ id: 'assistant', steps: 15 });
  assert.equal(ai(team.teamView(owner), 'assistant').steps, 15);
  team.saveTeamAi({ id: 'assistant', steps: 8 });
});

test('человек: приостановлен и уволен — сразу не входит в портал; «Работает» — снова входит', () => {
  const r = team.setTeamStatus({ kind: 'person', id: anna.id, status: 'paused' }, owner);
  assert.equal(r.workStatus, 'paused');
  assert.equal(access.staffByEmail('anna@test.dev'), null);
  team.setTeamStatus({ kind: 'person', id: anna.id, status: 'fired' }, owner);
  assert.equal(person(team.teamView(owner), anna.id).status, 'fired');
  assert.equal(access.staffByEmail('anna@test.dev'), null);
  team.setTeamStatus({ kind: 'person', id: anna.id, status: 'active' }, owner);
  assert.equal(access.staffByEmail('anna@test.dev').name, 'Test Anna');
  // Запись в журнале «Доступов»
  const log = db.raw.prepare("SELECT details FROM access_log WHERE action = 'staff.status' ORDER BY id").all().map((r) => JSON.parse(r.details).status);
  assert.deepEqual(log, ['active → paused', 'paused → fired', 'fired → active']);
});

test('выключили в «Доступах» — «Приостановлен»; включили там же — пометка «уволен» снимается', () => {
  access.saveStaff({ id: boris.id, name: 'Test Boris', email: 'boris@test.dev', roleId: 'courier', active: false }, 'test', opts);
  assert.equal(person(team.teamView(owner), boris.id).status, 'paused');
  team.setTeamStatus({ kind: 'person', id: boris.id, status: 'fired' }, owner);
  access.saveStaff({ id: boris.id, name: 'Test Boris', email: 'boris@test.dev', roleId: 'courier', active: true }, 'test', opts);
  assert.equal(person(team.teamView(owner), boris.id).status, 'active');
  assert.equal(db.raw.prepare('SELECT work_status FROM access_staff WHERE id = ?').get(boris.id).work_status, null);
});

test('себе статус не меняют; последнего админа не выключить; главного админа — тоже', () => {
  assert.throws(() => team.setTeamStatus({ kind: 'person', id: adminRow.id, status: 'paused' }, admin), (e) => e.status === 400 && e.message === 'self_status');
  assert.throws(() => team.setTeamStatus({ kind: 'person', id: adminRow.id, status: 'fired' }, owner), (e) => e.status === 403 && e.message === 'admin_above');
  assert.throws(() => team.setTeamStatus({ kind: 'person', id: 'main0', status: 'paused' }, owner), (e) => e.message === 'main_admin');
  assert.throws(() => team.setTeamStatus({ kind: 'person', id: anna.id, status: 'sleeping' }, owner), (e) => e.message === 'bad_status');
  assert.ok(person(team.teamView(admin), adminRow.id).me);
});

test('админ над владельцем: владелец не меняет статус админа, админ — меняет', () => {
  const second = add('Test Admin Two', 'boss2@test.dev', 'admin');
  assert.equal(person(team.teamView(owner), second.id).adminLock, true);
  assert.equal(person(team.teamView(admin), second.id).adminLock, false);
  for (const status of ['paused', 'fired']) {
    assert.throws(() => team.setTeamStatus({ kind: 'person', id: second.id, status }, owner), (e) => e.status === 403 && e.message === 'admin_above');
  }
  team.setTeamStatus({ kind: 'person', id: second.id, status: 'paused' }, admin);
  assert.equal(person(team.teamView(admin), second.id).status, 'paused');
  // Вернуть приостановленного админа владелец тоже не может
  assert.throws(() => team.setTeamStatus({ kind: 'person', id: second.id, status: 'active' }, owner), (e) => e.message === 'admin_above');
  team.setTeamStatus({ kind: 'person', id: second.id, status: 'active' }, admin);
  // Остальных владелец по-прежнему может
  team.setTeamStatus({ kind: 'person', id: boris.id, status: 'paused' }, owner);
  team.setTeamStatus({ kind: 'person', id: boris.id, status: 'active' }, owner);
});

test('бот: приостановлен — выключатель «Настроек» выключен, ИИ не зовётся; уволен — пометка; «Работает» — снова', () => {
  team.setTeamStatus({ kind: 'ai', id: 'docs', status: 'paused' }, owner);
  assert.equal(it.aiBotSettings('docs').on, false);
  assert.equal(it.aiAllowed('contract_photos').code, 'ai_bot_off');
  team.setTeamStatus({ kind: 'ai', id: 'docs', status: 'fired' }, owner);
  assert.equal(ai(team.teamView(owner), 'docs').status, 'fired');
  // Включили снова в «Настройках» — работает, хоть и был уволен
  it.saveAiBot('docs', { on: true });
  assert.equal(ai(team.teamView(owner), 'docs').status, 'active');
  team.setTeamStatus({ kind: 'ai', id: 'docs', status: 'paused' }, owner);
  assert.equal(ai(team.teamView(owner), 'docs').status, 'paused');
  team.setTeamStatus({ kind: 'ai', id: 'docs', status: 'active' }, owner);
  assert.equal(it.aiBotSettings('docs').on, true);
  assert.equal(ai(team.teamView(owner), 'docs').status, 'active');
  assert.equal(it.aiAllowed('contract_photos').ok, true);
  // ИИ-агент: статус — его выключатель (в «Совете» не отвечает)
  team.setTeamStatus({ kind: 'ai', id: 'head_sales', status: 'paused' }, owner);
  assert.equal(it.aiBotSettings('head_sales').on, false);
  assert.equal(it.aiAllowed('head_sales').code, 'ai_bot_off');
  team.setTeamStatus({ kind: 'ai', id: 'head_sales', status: 'active' }, owner);
  assert.equal(it.aiAllowed('head_sales').ok, true);
  assert.throws(() => team.setTeamStatus({ kind: 'script', id: 'client', status: 'paused' }, owner), (e) => e.message === 'unknown_staff');
});

test('охранник (скрипт): статус — его выключатель', () => {
  team.setTeamStatus({ kind: 'script', id: 'guard', status: 'paused' }, owner);
  assert.equal(guard.guardSettings().on, false);
  assert.equal(ai(team.teamView(owner), 'guard').status, 'paused');
  team.setTeamStatus({ kind: 'script', id: 'guard', status: 'active' }, owner);
  assert.equal(guard.guardSettings().on, true);
});

test('модель, глубина и лимит: бот — в его настройки, вакансия — заранее', () => {
  team.saveTeamAi({ id: 'client', model: 'claude-opus-5-5', depth: 'medium', budgetUsd: '12,5' });
  const s = it.aiBotSettings('client');
  assert.deepEqual([s.model, s.depth, s.budgetUsd], ['claude-opus-5-5', 'medium', 12.5]);
  // Помощник ③: глубина — его прежняя «Как глубоко думать»
  team.saveTeamAi({ id: 'assistant', depth: 'high' });
  assert.equal(it.aiBotSettings('assistant').effort, 'high');
  assert.throws(() => team.saveTeamAi({ id: 'assistant', depth: '' }), (e) => e.message === 'bad_depth');
  // ИИ-агент: в настройки его бота (Совет берёт модель и глубину оттуда)
  team.saveTeamAi({ id: 'head_fin', model: 'claude-opus-5-5', depth: 'high', budgetUsd: 30 });
  const v = ai(team.teamView(owner), 'head_fin');
  assert.deepEqual([v.model, v.depth, v.budgetUsd, v.status], ['claude-opus-5-5', 'high', 30, 'active']);
  assert.equal(it.aiBotModel('head_fin'), 'claude-opus-5-5');
  assert.throws(() => team.saveTeamAi({ id: 'head_fin', depth: '' }), (e) => e.message === 'bad_depth');
  team.saveTeamAi({ id: 'head_fin', depth: 'xhigh' });
  assert.equal(it.aiBotSettings('head_fin').depth, 'xhigh', 'агенту можно Extra');
  assert.throws(() => team.saveTeamAi({ id: 'head_fin', depth: 'max' }), (e) => e.message === 'bad_depth', 'Max — нет');
  assert.throws(() => team.saveTeamAi({ id: 'client', depth: 'xhigh' }), (e) => e.message === 'bad_depth', 'боту Extra — нет');
  assert.throws(() => it.saveAiBot('client', { depth: 'xhigh' }), { code: 'bad_effort' });
  team.saveTeamAi({ id: 'head_fin', model: 'claude-sonnet-5-6', depth: 'medium', budgetUsd: 0 });
  assert.throws(() => team.saveTeamAi({ id: 'client', model: 'claude-haiku-5-5' }), (e) => e.message === 'bad_model', 'Haiku больше не выбрать');
  assert.throws(() => team.saveTeamAi({ id: 'client', model: 'gpt-4' }), (e) => e.message === 'bad_model');
  assert.throws(() => team.saveTeamAi({ id: 'client', budgetUsd: -1 }), (e) => e.message === 'bad_limit');
  assert.throws(() => team.saveTeamAi({ id: 'guard', model: 'claude-sonnet-5-6' }), (e) => e.message === 'unknown_staff');
});

test('расход ИИ: за сегодня и за месяц по каждому боту', () => {
  it.recordAiUsage({ model: 'claude-sonnet-5-5', inputTokens: 1e6, outputTokens: 0, purpose: 'client_bot' });
  it.recordAiUsage({ model: 'claude-sonnet-5-6', inputTokens: 1e5, outputTokens: 0, purpose: 'contract_photos' });
  const view = team.teamView(owner);
  assert.equal(ai(view, 'client').today.usd, 2);
  assert.equal(ai(view, 'client').month.usd, 2);
  assert.equal(ai(view, 'client').today.requests, 1);
  assert.equal(ai(view, 'docs').month.usd, 0.2);
  assert.equal(ai(view, 'assistant').month.usd, 0);
});

test('глубина бота ① доходит до запроса к Claude (поверх «как задумано»)', async () => {
  const ask = () => askStructured({ system: 'x', content: [{ type: 'text', text: 'x' }], schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false }, purpose: 'client_bot', effort: 'low' });
  efforts.length = 0;
  it.saveAiBot('client', { depth: 'high' });
  await ask();
  it.saveAiBot('client', { depth: '' });
  await ask();
  assert.deepEqual(efforts, ['high', 'low']);
  assert.throws(() => it.saveAiBot('client', { depth: 'max' }), { code: 'bad_effort' });
});

test('карточка Консультанта: «ИИ ведёт разговор» не выключает бота', async () => {
  const { botsSettings } = await import('../src/botsPortal.js');
  const { botAiSettings, saveBotAiSettings } = await import('../src/botAi.js');
  saveBotAiSettings({ on: true, lead: false });
  const post = (body) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers: { 'content-type': 'application/json' } });
  await botsSettings(owner, post({ ai: { lead: true } }), { writeHead() {}, setHeader() {}, end() {} });
  assert.equal(botAiSettings().on, true);
  assert.equal(botAiSettings().lead, true);
  await botsSettings(owner, post({ ai: { lead: false } }), { writeHead() {}, setHeader() {}, end() {} });
  assert.equal(botAiSettings().on, true);
  assert.equal(botAiSettings().lead, false);
});

test('доступ: только владелец и админ', async () => {
  const res = { writeHead() {}, end() {}, setHeader() {} };
  await assert.rejects(team.teamRoute(manager, { url: '/api/staff/team' }, res), (e) => e.status === 403);
  let sent = null;
  await team.teamRoute(owner, { url: '/api/staff/team' }, { writeHead() {}, setHeader() {}, end(body) { sent = JSON.parse(body); } });
  assert.ok(sent.people.length >= 4);
  assert.equal(sent.ai.length, 15);
});
