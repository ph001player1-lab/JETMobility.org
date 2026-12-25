// Вкладка «💬 Диалоги»: шаги воронки, вердикты ИИ (свежий не затирается старым), период, статус
// диалога, причины ухода, контакты только с «Клиентами», доступ только владельцу и админу,
// «Разобрать сейчас» с ИИ (заглушка Claude). Данные выдуманные.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();

// Заглушка Claude: разбор — по номерам диалогов из текста запроса
let calls = 0;
let lastPrompt = '';
const claudeServer = http.createServer((req, res) => {
  const parts = [];
  req.on('data', (c) => parts.push(c));
  req.on('end', () => {
    const body = JSON.parse(Buffer.concat(parts).toString() || '{}');
    calls++;
    lastPrompt = JSON.stringify(body.messages || []);
    const n = (lastPrompt.match(/### Dialog \d+/g) || []).length;
    const dialogs = Array.from({ length: n }, (_, i) => ({
      n: i + 1, outcome: 'left', cause: i === 0 ? 'price' : 'no_vehicle', reason: i === 0 ? 'дорого' : 'нет модели',
      botError: i === 0 ? 'не ответил про залог' : ''
    }));
    const result = { dialogs, reasons: [{ reason: 'дорого', count: 1 }], botIssues: [], advice: [] };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id: 'msg_test', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(result) }], usage: { input_tokens: 1000, output_tokens: 200 } }));
  });
});
await new Promise((r) => claudeServer.listen(0, '127.0.0.1', r));
after(() => { claudeServer.closeAllConnections(); claudeServer.close(); });
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${claudeServer.address().port}`;
process.env.ANTHROPIC_API_KEY = 'test-key';

await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const dlg = await import('../src/dialogs.js');
const { logClientIn, logOut } = await import('../src/botChats.js');
const { bangkokDay } = await import('../src/util.js');

const owner = { email: 'owner@test', name: 'Владелец', role: 'owner' };
const admin = { email: 'admin@test', name: 'Админ', role: 'admin' };
const manager = { email: 'manager@test', name: 'Менеджер', role: 'manager' };

const HOUR = 3600000;
// «Сейчас» для вкладки — через 3 часа после переписки: такие диалоги уже не «ещё общаемся»
const later = () => Date.now() + 3 * HOUR;

function chat(key, name, lines) {
  for (const [who, text] of lines) {
    if (who === 'client') logClientIn({ channel: 'whatsapp', key, address: `${key.slice(3)}@s.whatsapp.net`, name, text });
    else logOut({ key, text, who: 'bot' });
  }
}

// Три клиента: дошёл до заявки, ушёл на вариантах, спам
chat('wa:66800000001', 'Test Buyer', [['client', 'Нужен скутер на неделю'], ['bot', 'Какие даты?'], ['client', '12–19 января']]);
chat('wa:66800000002', 'Test Leaver', [['client', 'Сколько стоит PCX на месяц?'], ['bot', 'Вот варианты…'], ['client', 'Дорого, подумаю']]);
chat('wa:66800000003', 'Test Spam', [['client', 'Купите рекламу']]);
dlg.markStage('wa:66800000001', 'dates');
dlg.markStage('wa:66800000001', 'options');
dlg.markStage('wa:66800000002', 'dates');
dlg.markStage('wa:66800000002', 'options');
dlg.markStage('wa:66800000002', 'options'); // повтор — без дубля
dlg.markStage('wa:66800000002', 'nonsense'); // неизвестный шаг — пропускаем
db.createRequest({ channel: 'whatsapp', clientChatId: '66800000001@s.whatsapp.net', clientName: 'Test Buyer', clientPhone: '+66800000001', vehicleType: 'scooter', dateFrom: '2027-01-12', dateTo: '2027-01-19', kind: 'rental' });

const row = (view, key) => view.rows.find((r) => r.key === key);

test('шаги воронки: один раз на день, неизвестные пропускаются', () => {
  const rows = db.raw.prepare("SELECT stage FROM bot_funnel WHERE chat_key = 'wa:66800000002' ORDER BY stage").all();
  assert.deepEqual(rows.map((r) => r.stage), ['dates', 'options']);
});

test('период: сегодня, 7 и 30 дней, свои даты, не больше 92 дней, ошибка дат', () => {
  const now = Date.parse('2026-12-09T05:00:00Z'); // 12:00 по Пхукету
  assert.deepEqual([dlg.periodOf({}, now).fromDay, dlg.periodOf({}, now).toDay], ['2026-12-09', '2026-12-09']);
  assert.equal(dlg.periodOf({ period: '7d' }, now).fromDay, '2026-12-03');
  assert.equal(dlg.periodOf({ period: '30d' }, now).fromDay, '2026-11-10');
  const custom = dlg.periodOf({ period: 'custom', from: '2026-11-01', to: '2026-11-30' }, now);
  assert.deepEqual([custom.fromDay, custom.toDay], ['2026-11-01', '2026-11-30']);
  assert.equal(custom.to - custom.from, 30 * 86400000);
  assert.equal(dlg.periodOf({ period: 'custom', from: '2025-01-01', to: '2026-11-30' }, now).fromDay, '2026-08-31'); // 92 дня включительно
  assert.throws(() => dlg.periodOf({ period: 'custom', from: '2026-12-05', to: '2026-12-01' }, now), /bad_period/);
  assert.throws(() => dlg.periodOf({ period: 'custom', from: 'вчера', to: '2026-12-01' }, now), /bad_period/);
  // «Сегодня» заканчивается «сейчас», а не в полночь
  assert.equal(dlg.periodOf({}, now).to, now);
});

test('без разбора: свежий диалог — «ещё общаемся», старый — «без заявки»; заявка — по переписке', () => {
  const fresh = dlg.dialogsView({ period: '7d' }, { clients: true });
  assert.equal(row(fresh, 'wa:66800000002').status, 'talking');
  const view = dlg.dialogsView({ period: '7d' }, { clients: true }, later());
  assert.equal(row(view, 'wa:66800000001').status, 'request');
  assert.equal(row(view, 'wa:66800000001').stage, 4);
  assert.equal(row(view, 'wa:66800000001').requests.length, 1);
  assert.equal(row(view, 'wa:66800000002').status, 'left');
  assert.equal(row(view, 'wa:66800000002').stage, 2);
  assert.equal(row(view, 'wa:66800000003').stage, 0);
  // Воронка накопительная: начали 3, даты 2, варианты 2, модель 1 (заявка), заявка 1
  assert.deepEqual(view.funnel, [3, 2, 2, 1, 1]);
  assert.equal(view.unanalyzed, 2);
  assert.equal(view.causes.length, 0);
});

test('вердикты: причины ухода, «не клиент» не в воронке, старый разбор не затирает свежий', () => {
  const last = (key) => db.raw.prepare('SELECT MAX(at) at FROM bot_messages WHERE chat_key = ?').get(key).at;
  const saved = dlg.saveVerdicts([
    { key: 'wa:66800000002', upto: last('wa:66800000002'), outcome: 'left', cause: 'price', reason: 'дорого', botError: 'не предложил дешевле' },
    { key: 'wa:66800000003', upto: last('wa:66800000003'), outcome: 'other', cause: '', reason: 'спам', botError: '' },
    { key: 'wa:66800000009', upto: last('wa:66800000003'), outcome: 'nonsense' }, // неизвестный итог — пропуск
    { outcome: 'left', upto: 'x' } // без ключа — пропуск
  ], 'evening');
  assert.equal(saved, 2);
  // Более старый разбор (upto раньше) не перезаписывает
  dlg.saveVerdicts([{ key: 'wa:66800000002', upto: '2000-01-01T00:00:00.000Z', outcome: 'talking', reason: 'старое' }], 'evening');
  const view = dlg.dialogsView({ period: '7d' }, { clients: true }, later());
  const leaver = row(view, 'wa:66800000002');
  assert.equal(leaver.verdict.reason, 'дорого');
  assert.equal(leaver.verdict.stale, false);
  assert.equal(row(view, 'wa:66800000003').status, 'other');
  assert.deepEqual(view.funnel, [2, 2, 2, 1, 1]);
  assert.deepEqual(view.causes, [{ cause: 'price', n: 1 }]);
  assert.equal(view.botErrors, 1);
  assert.equal(view.unanalyzed, 0);
  assert.deepEqual(view.counts, { left: 1, request: 1, talking: 0, skip: 0, other: 1, guard: 0, site: 0 });
});

test('клиент написал после разбора — вердикт устарел, диалог снова ждёт разбора', () => {
  chat('wa:66800000002', 'Test Leaver', [['client', 'А на две недели сколько?']]);
  const view = dlg.dialogsView({ period: '7d' }, { clients: true }, later());
  const leaver = row(view, 'wa:66800000002');
  assert.equal(leaver.verdict.stale, true);
  assert.equal(leaver.status, 'left');
  assert.equal(view.unanalyzed, 1);
  assert.deepEqual(view.causes, []); // устаревшая причина не считается
});

test('контакты: имена и телефоны — только с «Клиентами», иначе скрыты и в переписке', () => {
  chat('wa:66800000004', 'Test Contact', [['client', 'Мой номер +66 81 234 5678, пишите']]);
  const open = dlg.dialogsView({ period: '7d' }, { clients: true }, later());
  assert.equal(row(open, 'wa:66800000004').name, 'Test Contact');
  assert.equal(row(open, 'wa:66800000004').phone, '+66800000004');
  // С «Перепиской» (но без «Клиентов») ключ чата нужен, чтобы её открыть — он остаётся
  assert.ok(row(dlg.dialogsView({ period: '7d' }, { clients: false, keys: true }, later()), 'wa:66800000004'));
  // Без «Клиентов» и «Переписок» — ни имени, ни телефона, ни номера внутри ключа
  const hidden = dlg.dialogsView({ period: '7d' }, { clients: false }, later());
  assert.equal(hidden.rows.some((d) => d.key.includes('800000004')), false);
  const masked = hidden.rows.find((d) => /^id:\d+$/.test(d.key) && dlg.dialogChat(d.key, { clients: false })?.messages.some((m) => /пишите/.test(m.text)));
  assert.ok(masked);
  assert.equal(masked.name, '');
  assert.equal(masked.phone, '');
  assert.equal(hidden.contacts, false);
  const one = dlg.dialogChat(masked.key, { clients: false });
  assert.equal(one.key, masked.key);
  const text = one.messages.map((m) => m.text).join(' ');
  assert.doesNotMatch(text, /234 5678/);
  assert.match(dlg.dialogChat('wa:66800000004', { clients: true }).messages[0].text, /234 5678/);
  assert.equal(dlg.dialogChat('wa:nope', { clients: true }), null);
});

test('доступ: владелец и админ видят вкладку, менеджер — нет', async () => {
  const { can } = await import('../src/roles.js');
  assert.equal(can(owner, 'dialogs.view'), true);
  assert.equal(can(admin, 'dialogs.view'), true);
  assert.equal(can(manager, 'dialogs.view'), false);
  const res = { writeHead() {}, end() {}, setHeader() {} };
  await assert.rejects(dlg.dialogsRoute(manager, { url: '/api/staff/dialogs' }, res), (e) => e.status === 403);
  await assert.rejects(dlg.dialogChatRoute(manager, { url: '/api/staff/dialogs/chat?key=wa:66800000002' }, res), (e) => e.status === 403);
  await assert.rejects(dlg.dialogsRoute(admin, { url: '/api/staff/dialogs?period=custom&from=2026-12-05&to=2026-12-01' }, res), (e) => e.status === 400);
});

test('«Разобрать сейчас»: ИИ разбирает только диалоги без заявки и без свежего разбора', async () => {
  chat('wa:66800000005', 'Test New', [['client', 'Есть машина на завтра?'], ['bot', 'Какой тип?']]);
  const before = calls;
  const out = await dlg.analyzeNow({ period: '7d' }, admin, later());
  assert.equal(calls, before + 1);
  // Устаревший ушедший, клиент с номером и новый; с заявкой и свежий «не клиент» — нет
  assert.equal(out.analyzed, 3);
  assert.equal(out.left, 0);
  assert.ok(out.usd > 0);
  assert.doesNotMatch(lastPrompt, /Купите рекламу/);
  assert.doesNotMatch(lastPrompt, /234 5678/); // контакты ИИ не уходят
  const view = dlg.dialogsView({ period: '7d' }, { clients: true }, later());
  assert.equal(view.unanalyzed, 0);
  const sources = view.rows.filter((r) => r.verdict?.source === 'manual').length;
  assert.equal(sources, 3);
  assert.ok(view.causes.some((c) => c.cause === 'price'));
  assert.ok(view.causes.some((c) => c.cause === 'no_vehicle'));
  // Повторно — разбирать нечего, ИИ не зовём
  const again = await dlg.analyzeNow({ period: '7d' }, admin, later());
  assert.deepEqual(again, { analyzed: 0, left: 0, usd: 0 });
  assert.equal(calls, before + 1);
});

test('день шага — по Пхукету', () => {
  const at = Date.parse('2026-12-09T18:30:00Z'); // 01:30 10 декабря по Пхукету
  dlg.markStage('wa:66800000006', 'model', at);
  const r = db.raw.prepare("SELECT day FROM bot_funnel WHERE chat_key = 'wa:66800000006'").get();
  assert.equal(r.day, bangkokDay(at));
  assert.equal(r.day, '2026-12-10');
});

test('не в счёт: заявка уже была (даже если ИИ написал «заявка») и пустой запуск — не «без заявки» и не в воронке', () => {
  const before = dlg.dialogsView({ period: '7d' }, { clients: true }, later());
  chat('wa:66800000021', 'Test Old', [['bot', 'Аренда ещё актуальна?'], ['client', 'Уже не нужно']]);
  const id = db.createRequest({ channel: 'whatsapp', clientChatId: '66800000021@s.whatsapp.net', clientName: 'Test Old', clientPhone: '+66800000021', vehicleType: 'scooter', kind: 'rental' })?.id
    || db.raw.prepare('SELECT MAX(id) id FROM requests').get().id;
  db.raw.prepare('UPDATE requests SET created_at = ? WHERE id = ?').run(new Date(Date.now() - 20 * 86400000).toISOString(), id);
  chat('wa:66800000022', 'Test Start', [['client', '/start'], ['client', '🔘 🇷🇺 Русский']]);
  const upto = db.raw.prepare("SELECT MAX(at) at FROM bot_messages WHERE chat_key = 'wa:66800000021'").get().at;
  dlg.saveVerdicts([{ key: 'wa:66800000021', upto, outcome: 'request', reason: 'заявка уже есть' }], 'evening');
  const view = dlg.dialogsView({ period: '7d' }, { clients: true }, later());
  assert.deepEqual([row(view, 'wa:66800000021').status, row(view, 'wa:66800000021').skip], ['skip', { kind: 'had', ids: [id] }]);
  assert.deepEqual([row(view, 'wa:66800000022').status, row(view, 'wa:66800000022').skip.kind], ['skip', 'empty']);
  assert.deepEqual(view.funnel, before.funnel);
  assert.equal(view.counts.left, before.counts.left);
  assert.equal(view.counts.skip, before.counts.skip + 2);
});
