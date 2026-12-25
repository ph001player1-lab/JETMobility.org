// Отчёты в Telegram (маркетинг, продажи, сервис): период дня и недели, цифры из портала,
// версия для группы без сотрудников и разбора ИИ, сравнение недель, настройки, скрытие контактов.
// Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const rep = await import('../src/dailyReports.js');
const { maskContacts } = await import('../src/reportAi.js');
const { config } = await import('../src/config.js');

const HOUR = 3600000;
const DAY = 24 * HOUR;
// Среда, 19:30 по Бангкоку
const NOW = Date.parse('2026-12-09T19:30:00+07:00');
const at = (ms) => new Date(ms).toISOString();

const addRequest = (r) => Number(db.raw.prepare(`INSERT INTO requests (created_at, channel, client_chat_id, client_name, client_phone, status, taken_by_name, taken_at, kind, source_ref, heard_from)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(r.at, r.channel, r.chat || null, 'Клиент', r.phone || null, r.status || 'new', r.by || null, r.takenAt || null, r.kind || null, null, r.heard || null).lastInsertRowid);
const addChat = (key, channel, address, created) => db.raw.prepare(`INSERT INTO bot_chats (chat_key, channel, address, name, created_at, last_at) VALUES (?, ?, ?, '', ?, ?)`)
  .run(key, channel, address, created, created);
const addMsg = (key, who, text, ms) => db.raw.prepare('INSERT INTO bot_messages (chat_key, at, who, text) VALUES (?, ?, ?, ?)').run(key, at(ms), who, text);

// Переписка: два диалога за сутки (один дошёл до заявки), один — позавчера
addChat('tg:501', 'telegram', '501', at(NOW - 3 * HOUR));
addMsg('tg:501', 'client', 'Сколько стоит Honda Click на неделю?', NOW - 3 * HOUR);
addMsg('tg:501', 'bot', 'Honda Click — 1 400 ฿ за неделю.', NOW - 3 * HOUR + 60000);
addChat('wa:66800000001', 'whatsapp', '66800000001@s.whatsapp.net', at(NOW - 10 * DAY));
addMsg('wa:66800000001', 'client', 'Нужна машина с 12.12 по 20.12', NOW - 5 * HOUR);
addChat('tg:777', 'telegram', '777', at(NOW - 3 * DAY));
addMsg('tg:777', 'client', 'Старое сообщение', NOW - 2 * DAY);
// Не в счёт доли «диалог → заявка»: у одного заявка уже была, второй только нажал «Старт»
addChat('wa:66800000002', 'whatsapp', '66800000002@s.whatsapp.net', at(NOW - 9 * DAY));
addMsg('wa:66800000002', 'client', 'Уже не нужно, спасибо', NOW - 6 * HOUR);
addChat('tg:502', 'telegram', '502', at(NOW - 6 * HOUR));
addMsg('tg:502', 'client', '/start', NOW - 6 * HOUR);
addMsg('tg:502', 'client', '🔘 🇷🇺 Русский', NOW - 6 * HOUR + 1000);

// Заявки за сутки: две на аренду (одна взята), вопрос менеджеру; прошлая неделя — одна
const r1 = addRequest({ at: at(NOW - 4 * HOUR), channel: 'whatsapp', phone: '+66800000001', status: 'taken', by: 'Менеджер Один', takenAt: at(NOW - 4 * HOUR + 20 * 60000), heard: 'instagram: реклама' });
addRequest({ at: at(NOW - 2 * HOUR), channel: 'telegram', chat: '888' });
addRequest({ at: at(NOW - HOUR), channel: 'telegram', chat: '999', kind: 'question' });
addRequest({ at: at(Date.parse('2026-12-02T12:00:00+07:00')), channel: 'site' });
addRequest({ at: at(NOW - 25 * DAY), channel: 'whatsapp', phone: '+66800000002' });
// Отказ по заявке — «дорого»
db.raw.prepare("INSERT INTO request_stages (request_id, stage, stage_at, stage_by, lost_reason) VALUES (?, 'lost', ?, 'Менеджер Один', 'expensive')").run(r1, at(NOW - HOUR));

// «＋ Операция»: бронь на 12 000 ฿ с предоплатой 3 000 ฿ и возврат с удержанием за топливо
const addOp = (form, ms) => Number(db.raw.prepare(`INSERT INTO op_drafts (staff_email, staff_name, form, status, created_at, updated_at, done_at)
  VALUES ('man@test', 'Менеджер Один', ?, 'done', ?, ?, ?)`).run(JSON.stringify(form), at(ms), at(ms), at(ms)).lastInsertRowid);
const booking = addOp({ kind: 'booking', total: '12000', bookFrom: '2026-12-12', bookTo: '2026-12-20' }, NOW - 3 * HOUR);
addOp({ kind: 'return', deductions: [{ cat: 'fuel', thb: '400' }, { cat: 'wash', thb: '' }] }, NOW - 2 * HOUR);
const move = (dir, kind, category, thb, ms, opId = null) => db.raw.prepare(`INSERT INTO cash_moves (at, dir, kind, category, amount, currency, thb, op_id, by_email, by_name)
  VALUES (?, ?, ?, ?, ?, 'THB', ?, ?, 'man@test', 'Менеджер Один')`).run(at(ms), dir, kind, category, thb, thb, opId);
move('in', 'booking', 'rent', 3000, NOW - 3 * HOUR, booking);
move('in', 'income', 'delivery', 500, NOW - 2 * HOUR);
move('in', 'issue', 'deposit', 5000, NOW - 2 * HOUR);
move('out', 'deposit_refund', 'deposit', 4600, NOW - 2 * HOUR);
// Выдача по статусу «аренда» из «Парка»
db.raw.prepare("INSERT INTO vehicle_events (plate_key, plate, kind, date_from, date_to, by_name, at) VALUES ('1111', '1111', 'rent', '2026-12-09', '2026-12-16', 'Менеджер Один', ?)").run(at(NOW - HOUR));
// Задачи механику: новая сегодня и открытая уже 5 дней
const job = (stage, created, stageAt) => db.raw.prepare(`INSERT INTO service_jobs (kind, title, stage, stage_at, created_at, updated_at) VALUES ('task', 'Тест', ?, ?, ?, ?)`)
  .run(stage, at(stageAt), at(created), at(stageAt));
job('new', NOW - HOUR, NOW - HOUR);
job('work', NOW - 5 * DAY, NOW - 5 * DAY);
job('done', NOW - 2 * DAY, NOW - 2 * HOUR);

test('период: день — сутки (первый раз) или с прошлого отчёта; неделя — прошлая пн–вс', () => {
  const day = rep.reportWindow('day', NOW);
  assert.equal(day.from, NOW - DAY);
  assert.equal(day.siteFrom, '2026-12-09');
  db.setSetting('reports_daily_to', at(NOW - 23 * HOUR));
  assert.equal(rep.reportWindow('day', NOW).from, NOW - 23 * HOUR);
  // Слишком давно (сервер долго был выключен) — снова сутки
  db.setSetting('reports_daily_to', at(NOW - 3 * DAY));
  assert.equal(rep.reportWindow('day', NOW).from, NOW - DAY);
  db.setSetting('reports_daily_to', '');
  const week = rep.reportWindow('week', NOW);
  assert.equal(at(week.from), at(Date.parse('2026-11-30T00:00:00+07:00')));
  assert.equal(at(week.to), at(Date.parse('2026-12-07T00:00:00+07:00')));
  assert.equal(week.siteTo, '2026-12-06');
  assert.equal(week.prev.to, week.from);
});

test('цифры дня: заявки, взятые, отказы, брони, деньги, выдачи, возвраты, удержания, задачи', async () => {
  const win = rep.reportWindow('day', NOW);
  const data = await rep.collectReport(win, { ai: false });
  const m = data.marketing;
  assert.equal(m.dialogs, 4);
  assert.equal(m.freshClients, 2);
  assert.equal(m.leads, 2);
  assert.equal(m.questions, 1);
  assert.equal(m.withRequest, 1, 'диалог WhatsApp дошёл до заявки (по телефону)');
  assert.deepEqual([m.dialogsBase, m.dialogsHad, m.dialogsEmpty], [2, 1, 1], 'доля — без прежних заявок и пустых запусков');
  assert.deepEqual(m.sources.find(([k]) => k === 'instagram'), ['instagram', 1]);
  const s = data.sales;
  assert.equal(s.taken, 1);
  assert.equal(s.waitAvg, 20, 'взяли через 20 минут (рабочее время)');
  assert.equal(s.lost, 1);
  assert.deepEqual(s.lostBy, [['expensive', 1]]);
  assert.equal(s.bookings, 1);
  assert.equal(s.bookingSum, 12000);
  assert.equal(s.prepaid, 3000);
  assert.equal(s.moneyTotal, 3500, 'аренда и доставка; залог — отдельно');
  assert.equal(s.deposits, 5000);
  assert.equal(s.refunds, 4600);
  assert.equal(s.issues, 1);
  assert.equal(s.returns, 1);
  assert.deepEqual(s.managers.map(([name, x]) => [name, x.taken, x.booked, x.lost]), [['Менеджер Один', 1, 1, 1]]);
  const v = data.service;
  assert.equal(v.keptTotal, 400);
  assert.equal(v.jobsNew, 1);
  assert.equal(v.jobsDone, 1);
  assert.equal(v.jobsOpen, 2);
  assert.equal(v.jobsStale, 1);
});

test('тексты: лично — три сообщения с сотрудниками и разбором; в группу — без них', async () => {
  const win = rep.reportWindow('day', NOW);
  const data = await rep.collectReport(win, { ai: false });
  const { personal, group } = rep.reportTexts(win, data);
  assert.equal(personal.length, 3);
  assert.equal(group.length, 2);
  assert.match(personal[0], /Маркетинг/);
  assert.match(personal[1], /Брони: 1 на 12 000 ฿ \(предоплата 3 000 ฿\)/);
  assert.match(personal[1], /Менеджер Один: взял\(а\) заявок 1 · брони 1 · отказы 1/);
  assert.match(personal[1], /Разбор переписки выключен/);
  assert.match(personal[1], /дорого 1/);
  assert.match(personal[2], /Удержано при возвратах: 400 ฿/);
  // В группе — без денег, сотрудников и разбора
  assert.doesNotMatch(group[0], /Менеджер Один|Разбор переписки|฿/);
  assert.match(group[0], /Новых броней: 1/);
  assert.doesNotMatch(group[1], /฿/);
  assert.match(personal[1], /Пришло денег:<\/b> 3 500 ฿/);
  for (const text of [...personal, ...group]) assert.ok(text.length < 4096);
});

test('неделя: сравнение с неделей раньше', async () => {
  const win = rep.reportWindow('week', Date.parse('2026-12-14T10:30:00+07:00'));
  const data = await rep.collectReport(win, { ai: false });
  assert.equal(data.sales.leads, 2);
  assert.equal(data.prev.sales.leads, 1);
  const text = rep.formatSales(win, data, false);
  assert.match(text, /неделя 7 дек\.? — 13 декабря/);
  assert.match(text, /Новых заявок: 2 · вопросов менеджеру: 1 <i>▲ было 1<\/i>/);
});

test('разбор ИИ в тексте: итоги, причины, ошибки бота, совет; сбой — понятной строкой', () => {
  const lines = rep.formatAi({ total: 5, counts: { request: 1, left: 3, talking: 1, other: 0 }, reasons: [{ reason: 'дорого <на месяц>', count: 2 }], botIssues: ['не понял про залог'], advice: ['отвечать быстрее'] });
  const text = lines.join('\n');
  assert.match(text, /Разбор переписки<\/b> — 5: заявка 1 · ушли 3 · ещё общаемся 1/);
  assert.match(text, /дорого &lt;на месяц&gt; — 2/);
  assert.match(text, /Ошибки бота/);
  assert.match(text, /отвечать быстрее/);
  assert.match(rep.formatAi({ error: 'ai_no_key' }).join(''), /нет ключа ИИ/);
  assert.match(rep.formatAi({ total: 0 }).join(''), /Переписки для разбора нет/);
});

test('настройки: время, флажки, получатели — только владельцы и админы', () => {
  const add = (name, role, tg) => String(db.raw.prepare(`INSERT INTO access_staff (name, email, telegram_id, role_id, active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)`)
    .run(name, `${name.toLowerCase().replace(/\s+/g, '')}@test`, tg, role, at(NOW), at(NOW)).lastInsertRowid);
  const admin = add('Тест Админ', 'admin', '1001');
  const owner = add('Тест Владелец', 'owner', null);
  const manager = add('Тест Менеджер', 'manager', '1003');
  const s = rep.reportSettings();
  assert.equal(s.time, '19:30');
  assert.equal(s.weeklyTime, '10:30');
  assert.equal(s.ai, true);
  // По умолчанию — админы
  assert.deepEqual(rep.reportRecipients().map((c) => c.id), [admin]);
  assert.throws(() => rep.saveReportSettings({ time: '25:00' }), (e) => e.code === 'bad_time');
  const saved = rep.saveReportSettings({ time: '20:15', group: false, to: [admin, owner, manager] });
  assert.equal(saved.time, '20:15');
  assert.equal(saved.group, false);
  assert.deepEqual(saved.to, [admin, owner], 'менеджеру отчёт не шлём');
  assert.equal(rep.recipientByTelegram('1001')?.id, admin);
  assert.equal(rep.recipientByTelegram('1003'), null);
});

test('главный админ (из настроек сервера): в списке, Telegram — ссылкой из портала', () => {
  config.staff.extraEmails.push('main@test');
  try {
    const main = rep.candidates().find((c) => c.email === 'main@test');
    assert.equal(main?.id, 'main:main@test');
    assert.equal(main.role, 'admin');
    assert.equal(main.telegramId, '');
    // Ссылка из портала: t.me/<бот>?start=rep_<код> → /start rep_<код>
    db.setSetting('reports_links', JSON.stringify({ 'main@test': { token: 'tok123abc', until: Date.now() + 60000 } }));
    assert.equal(rep.linkReportTelegram('wrongtoken', 555), null, 'чужой код не подходит');
    assert.equal(rep.linkReportTelegram('tok123abc', 555)?.id, 'main:main@test');
    assert.equal(rep.linkReportTelegram('tok123abc', 556), null, 'код одноразовый');
    assert.equal(rep.recipientByTelegram('555')?.id, 'main:main@test');
    // Получатель по умолчанию — все админы, и главный тоже
    rep.saveReportSettings({ to: null });
    assert.ok(rep.reportRecipients().some((c) => c.id === 'main:main@test' && c.telegramId === '555'));
    // Устаревший код — не подходит
    db.setSetting('reports_links', JSON.stringify({ 'main@test': { token: 'oldtoken1', until: Date.now() - 1 } }));
    assert.equal(rep.linkReportTelegram('oldtoken1', 557), null);
  } finally {
    config.staff.extraEmails.pop();
    db.setSetting('reports_tg', '{}');
  }
});

test('расписание: в своё время один раз в день; выключено — ничего', async () => {
  rep.saveReportSettings({ on: false });
  assert.equal(await rep.reportsTick(Date.parse('2026-12-09T20:20:00+07:00')), null);
  rep.saveReportSettings({ on: true, time: '20:15' });
  // Раньше времени — нет
  assert.equal(await rep.reportsTick(Date.parse('2026-12-09T20:00:00+07:00')), null);
  db.setSetting('reports_daily_day', '2026-12-09');
  // Уже отправляли сегодня — нет
  assert.equal(await rep.reportsTick(Date.parse('2026-12-09T20:20:00+07:00')), null);
});

test('контакты скрыты: телефоны, почты, ники; даты и цены — нет', () => {
  assert.equal(maskContacts('мой номер +66 81 234 5678'), 'мой номер [phone]');
  assert.equal(maskContacts('звоните 0812345678 или 8 912 345-67-89'), 'звоните [phone] или [phone]');
  assert.equal(maskContacts('пишите a.b@mail.com или @some_nick'), 'пишите [email] или [nick]');
  assert.equal(maskContacts('с 12.12.2026 по 20.12.2026'), 'с 12.12.2026 по 20.12.2026');
  assert.equal(maskContacts('бюджет 15 000 - 20 000 бат'), 'бюджет 15 000 - 20 000 бат');
});
