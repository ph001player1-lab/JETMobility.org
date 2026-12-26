// «🏦 Счета» (решение владельца 25.12): Алексей USDT, рубли, баты и счёт компании. Приход — сам из отчётов группы,
// расход — фразой или формой, раз в неделю — сверка в Telegram; получателя перевода спрашиваем у автора отчёта.
// Передача в кассу и обмен — не выручка и не расход. Данные выдуманные.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();
const sent = [];
let refuse = null;
const tg = http.createServer((req, res) => {
  const parts = [];
  req.on('data', (c) => parts.push(c));
  req.on('end', () => {
    const body = JSON.parse(Buffer.concat(parts).toString() || '{}');
    const bad = refuse && req.url.endsWith('/sendMessage');
    if (!bad) sent.push({ method: req.url.split('/').pop(), ...body });
    res.writeHead(bad ? 400 : 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(bad ? { ok: false, error_code: 400, description: refuse } : { ok: true, result: { message_id: 100 + sent.length } }));
  });
});
await new Promise((r) => tg.listen(0, '127.0.0.1', r));
after(() => tg.close());
process.env.TELEGRAM_BOT_TOKEN = '1:test';
process.env.TELEGRAM_API_BASE = `http://127.0.0.1:${tg.address().port}`;

const db = await import('../src/db.js');
const access = await import('../src/access.js');
// Первым — модуль верхнего уровня: у денег кольцо импортов
await import('../src/staffPortal.js');
const acc = await import('../src/accounts.js');
const ask = await import('../src/accountAsk.js');
const { readPhrase, readBalances } = await import('../src/accountPhrase.js');
const { setMark, transferKey } = await import('../src/accountMarks.js');
const { accountOf } = await import('../src/moneyWays.js');
const { computeBalance, cashFlow } = await import('../src/balance.js');
const { moneyByDay } = await import('../src/finance.js');
const { parseMessage, fixExtraZero } = await import('../src/journal/parse.js');
const { rent4198Zero581 } = await import('../src/oneOffFixes.js');

const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
const T = (day, hm = '10:00') => Date.parse(`${day}T${hm}:00+07:00`);
const RATES = { THB: 1, USD: 33, USDT: 33, EUR: 36, RUB: 0.4 };
db.setSetting('fx_rates', JSON.stringify({ fetchedAt: new Date().toISOString(), rates: RATES }));

const OWN = '66800000031';
const MAN = '66800000032';
const add = (name, roleId, whatsapp, telegramId = '') => access.saveStaff({ name, email: `${name.toLowerCase().replace(/\W+/g, '')}@test.dev`, roleId, active: true, whatsapp, telegramId }, 'admin@test', { isAdminEmail: () => false });
add('Alexey Test', 'owner', OWN, '700');
add('Mango Test', 'manager', MAN);
add('Pepper', 'finance', '66800000033');
const who = (name) => { const s = access.allStaff().find((x) => x.name === name); return { ...s, role: s.roleId }; };
const BOSS = who('Alexey Test');
const DESK = who('Pepper');

const NOW = T('2026-12-20', '18:00');
const day = (d, hm) => new Date(T(d, hm)).toISOString();
function report(id, text, d, hm = '10:00', author = MAN) {
  const x = parseMessage(text, new Date(T(d, hm)));
  run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data) VALUES (?, 'test', ?, ?, 'WA name', ?, ?, ?, ?)", id, day(d, hm), author, text, x.kind, x.status, JSON.stringify({ plates: x.plates, fields: x.fields }));
}
const rent = (plate, money, from = '18.12.26', to = '27.12.26') => `Rented\nTest Car #${plate}\n\nFrom: ${from}\nTo: ${to}\n10 days\n\n${money}\n\nContact\n+66 80 000 00 ${plate.slice(-2)}`;

report('r1', rent('8101', 'Rent: 40,000 rub\nTotal: 40,000 rub (transferred to @Alexey Russian bank)'), '2026-12-18');
report('r2', rent('8102', 'Rent: 12,000 thb\nReceived: 12,000 thb transferred to company account'), '2026-12-18', '11:00');
report('r3', rent('8103', 'Rent: 800 usdt\nReceived: 800 usdt transferred'), '2026-12-18', '12:00');
const state = (now = NOW) => new Map(acc.accountsState(now).map((a) => [a.key, a]));
const boss = (now = NOW) => acc.accountsView(BOSS, { from: '2026-12-01', to: '2026-12-31' }, now);

test('фраза: в кассу, на компанию, себе, обмен — и непонятное не записывается', () => {
  const plates = new Set(['5813']);
  const p = (s) => { const r = readPhrase(s, { plates }); return r && (r.hint ? r.hint : [r.type, r.account, r.amount, r.toAccount || null, r.toAmount || null, r.plate || null]); };
  assert.deepEqual(p('передал в кассу 20 000 бат'), ['to_cash', 'alexey_thb', 20000, null, null, null]);
  assert.deepEqual(p('потратил на компанию 3 000 бат запчасти #5813'), ['expense', 'alexey_thb', 3000, null, null, '5813']);
  assert.deepEqual(p('взял себе 200 usdt'), ['personal', 'alexey_usdt', 200, null, null, null]);
  assert.deepEqual(p('обменял 500 usdt на 16 900 бат'), ['exchange', 'alexey_usdt', 500, 'alexey_thb', 16900, null]);
  // Примеры из английского и тайского экрана
  assert.deepEqual(p('gave 20,000 baht to the cash desk'), ['to_cash', 'alexey_thb', 20000, null, null, null]);
  assert.deepEqual(p('spent 3,000 baht parts #5813'), ['expense', 'alexey_thb', 3000, null, null, '5813']);
  assert.deepEqual(p('took 200 usdt for myself'), ['personal', 'alexey_usdt', 200, null, null, null]);
  assert.deepEqual(p('exchanged 500 usdt to 16,900 baht'), ['exchange', 'alexey_usdt', 500, 'alexey_thb', 16900, null]);
  assert.equal(p('передал в кассу'), 'no_sum');
  assert.equal(p('обменял 500 usdt'), 'no_second');
  for (const s of ['привет', 'есть свободный Форд на 20 декабря?', 'клиент хочет скутер за 8 000 бат']) assert.equal(p(s), null, s);
});

test('остатки словами: по названиям и четырьмя числами', () => {
  assert.deepEqual([...readBalances('USDT 1200, рубли 35 000, баты 80 000, компания 56 000')], [['alexey_usdt', 1200], ['alexey_rub', 35000], ['alexey_thb', 80000], ['company', 56000]]);
  assert.equal(readBalances('спасибо').size, 0);
});

test('приход — сам из отчёта: рубли Алексею, баты на счёт компании, без получателя — отдельно', () => {
  const v = boss();
  assert.deepEqual(v.income.map((r) => [r.plates[0], r.account, r.amount, r.cur]).sort(), [['8101', 'alexey_rub', 40000, 'RUB'], ['8102', 'company', 12000, 'THB']]);
  assert.deepEqual(v.unknown.map((r) => [r.plates[0], r.amount, r.cur]), [['8103', 800, 'USDT']]);
  const rub = v.accounts.find((a) => a.key === 'alexey_rub');
  assert.equal(rub.in.amount, 40000);
  // Остаток не вносили — не выдумываем
  assert.equal(rub.balance, null);
});

test('начальный остаток на дату: дальше считаем движения', () => {
  acc.addChecks(new Map([['alexey_usdt', 1000], ['alexey_rub', 5000], ['alexey_thb', 30000], ['company', 50000]]), BOSS, { day: '2026-12-17', now: NOW });
  const s = state();
  assert.deepEqual(['alexey_usdt', 'alexey_rub', 'alexey_thb', 'company'].map((k) => s.get(k).amount), [1000, 45000, 30000, 62000]);
});

test('передал в кассу, обменял, взял себе, потратил — остатки меняются, выручка и прибыль от передачи и обмена нет', async () => {
  const sum = () => moneyByDay({ from: '2026-12-01', to: '2026-12-31' }, NOW).reduce((x, d) => ({ r: x.r + d.revenue, e: x.e + d.expenses }), { r: 0, e: 0 });
  const was = sum();
  const m = (x) => acc.addAccountMove(x, BOSS, { now: NOW - 60000 });
  await m({ type: 'to_cash', account: 'alexey_thb', amount: 20000 });
  const ex = await m({ type: 'exchange', account: 'alexey_usdt', amount: 500, toAccount: 'alexey_thb', toAmount: 16900 });
  await m({ type: 'personal', account: 'alexey_usdt', amount: 100 });
  assert.deepEqual(sum(), was);
  const e = await m({ type: 'expense', account: 'alexey_rub', amount: 2500, category: 'office', note: 'краска' });
  assert.equal(sum().e, was.e + 1000);
  const s = state();
  assert.deepEqual(['alexey_usdt', 'alexey_rub', 'alexey_thb'].map((k) => s.get(k).amount), [400, 42500, 26900]);
  // Обмен на экране — одна строка; отмена возвращает остатки
  const v = boss();
  assert.equal(v.moves.filter((x) => x.id === ex.id).length, 1);
  acc.undoAccount(ex.id, BOSS);
  acc.undoAccount(e.id, BOSS);
  assert.deepEqual(['alexey_usdt', 'alexey_rub', 'alexey_thb'].map((k) => state().get(k).amount), [900, 45000, 10000]);
  assert.deepEqual(sum(), was);
  assert.throws(() => acc.undoAccount(ex.id, BOSS), /not_found/);
});

test('неверное не записывается: чужая машина, тот же счёт, пустая сумма, зарплата без сотрудника', async () => {
  const bad = (x, code) => assert.rejects(acc.addAccountMove(x, BOSS, { now: NOW }), (err) => err.code === code || err.message === code);
  await bad({ type: 'expense', account: 'alexey_thb', amount: 100, plate: '9999' }, 'unknown_plate');
  await bad({ type: 'exchange', account: 'alexey_thb', amount: 100, toAccount: 'alexey_thb' }, 'bad_to_account');
  await bad({ type: 'to_cash', account: 'alexey_thb', amount: 'много' }, 'bad_amount');
  await bad({ type: 'expense', account: 'alexey_thb', amount: 100, category: 'salary' }, 'bad_category');
  await bad({ type: 'to_cash', account: 'чужой', amount: 100 }, 'bad_account');
});

test('баланс компании: счета входят в деньги, «взял себе» — владельцу, не в расход', async () => {
  const b = await computeBalance('2026-12-20', NOW);
  const s = state();
  assert.equal(b.money.account, Math.round(s.get('company').amount));
  assert.equal(b.money.alexey, Math.round(900 * 33 + 45000 * 0.4 + 10000));
  assert.ok(b.money.alexeyReady);
  const f = cashFlow('2026-12-20', '2026-12-20', NOW);
  assert.equal(f.owner, -3300);
  assert.equal(f.expenses, 0);
});

test('доступ: владелец — всё, бухгалтер — только приходы, без остатков и движений', () => {
  const v = acc.accountsView(DESK, { from: '2026-12-01', to: '2026-12-31' }, NOW);
  assert.equal(v.boss, false);
  assert.equal(v.income.length, 2);
  assert.ok(!('moves' in v) && !('ask' in v));
  assert.ok(v.accounts.every((a) => !('balance' in a) && !('check' in a)));
  assert.doesNotMatch(JSON.stringify(v), /краска|personal/);
});

/* ------------------------------------------------ «Кому перевели?» в группе */

const posts = [];
const work = { work: true, free: true, post: async (text, quoted, tag) => { posts.push({ text, quoted, tag }); return `Q${posts.length}`; } };
const reply = (id, text, quoted, d, hm, author = MAN) => run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data, quoted_id) VALUES (?, 'test', ?, ?, 'WA name', ?, 'note', 'ok', '{}', ?)", id, day(d, hm), author, text, quoted);

test('без получателя: один вопрос автору, ответ ставит перевод на счёт', async () => {
  assert.equal(await ask.followAccounts(work, NOW), 1);
  assert.match(posts[0].text, /8103/);
  assert.match(posts[0].text, /800 USDT/);
  assert.match(posts[0].text, /\[portal #acc\d+\]$/);
  assert.equal(await ask.followAccounts(work, NOW + 60000), 0, 'второй раз не спрашиваем');
  reply('a1', 'Alexey', 'Q1', '2026-12-20', '18:10');
  await ask.followAccounts(work, T('2026-12-20', '18:15'));
  assert.equal(boss().unknown.length, 0);
  assert.equal(state().get('alexey_usdt').amount, 1700);
});

test('ответ не понят — одна подсказка; нет ответа — одно напоминание; назвали сотрудника — на счета не ставим', async () => {
  report('r4', rent('8104', 'Rent: 9,000 thb\nReceived: 9,000 thb transferred'), '2026-12-20', '19:00');
  const at = (d, hm) => ask.followAccounts(work, T(d, hm));
  posts.length = 0;
  await at('2026-12-21', '10:00');
  assert.match(posts[0].text, /8104/);
  reply('a2', 'ok', 'Q1', '2026-12-21', '10:05');
  await at('2026-12-21', '10:10');
  assert.match(posts.at(-1).text, /didn't get it/);
  await at('2026-12-22', '12:05');
  assert.match(posts.at(-1).text, /Reminder/);
  const n = posts.length;
  await at('2026-12-23', '12:05');
  assert.equal(posts.length, n);
  reply('a3', 'Mango', 'Q1', '2026-12-23', '12:10');
  await at('2026-12-23', '12:15');
  const v = boss(T('2026-12-23', '13:00'));
  assert.deepEqual(v.other.map((r) => [r.plates[0], r.who]), [['8104', 'Mango Test']]);
});

test('номера в ответе — каждому переводу свой счёт; три одинаковых ответа — дальше ставим сами', () => {
  const d = { items: [{ n: 1, cur: 'USDT' }, { n: 2, cur: 'THB' }] };
  assert.deepEqual([...ask.readAccountAnswer('1 Alexey, 2 company account', d, 'Mango Test')], [[1, { account: 'alexey' }], [2, { account: 'company' }]]);
  assert.equal(ask.readAccountAnswer('hmm', d, 'Mango Test').size, 0);
  for (const i of [1, 2]) setMark(`prev${i}`, 'alexey_usdt', { currency: 'USDT', by: 'Mango Test', how: 'group' });
  report('r5', rent('8105', 'Rent: 300 usdt\nReceived: 300 usdt transferred'), '2026-12-23', '09:00');
  const r = boss(T('2026-12-23', '13:00')).income.find((x) => x.plates[0] === '8105');
  assert.deepEqual([r.account, r.auto], ['alexey_usdt', true]);
  assert.equal(typeof transferKey, 'function');
});

test('рубли переводом — сразу на «Алексей рубли», без вопроса; заданный раньше вопрос закрывается молча', async () => {
  report('r6', rent('8106', 'Rent: 12,000 rub\nReceived: 12,000 rub transferred'), '2026-12-23', '09:30');
  const now = T('2026-12-23', '13:00');
  const r = boss(now).income.find((x) => x.plates[0] === '8106');
  assert.deepEqual([r.account, r.amount], ['alexey_rub', 12000]);
  run("INSERT INTO account_asks (at, state, data) VALUES (?, 'asked', ?)", day('2026-12-23', '10:00'), JSON.stringify({
    items: [{ key: r.id, n: 1, cur: 'RUB', amount: 12000, day: '2026-12-23', what: '#8106, rent', sum: '12,000 RUB' }], sentAt: day('2026-12-23', '10:00'), sentIds: ['QR'] }));
  posts.length = 0;
  await ask.followAccounts(work, now);
  assert.equal(posts.length, 0, 'в группу ничего не пишем');
  assert.equal(db.raw.prepare('SELECT state FROM account_asks ORDER BY id DESC LIMIT 1').get().state, 'answered');
  // Названы компания или другой человек — так и пишем
  const people = [{ name: 'Mango Test', phone: '+66810000002', roleId: 'manager' }];
  assert.equal(accountOf('Received: 5,000 rub to company account', 'RUB', people).account, 'company');
  assert.deepEqual(accountOf('Received: 5,000 rub transferred to @66810000002', 'RUB', people), { account: 'other', currency: 'RUB', who: 'Mango Test' });
  assert.equal(accountOf('Received: 5,000 thb transferred', 'THB', people).account, 'unknown');
});

/* ------------------------------------------------ Telegram: вопрос раз в неделю, фразы, отмена */

const msg = (text, from = '700', extra = {}) => ({ chat: { id: Number(from) }, from: { id: Number(from) }, text, ...extra });

test('понедельник, 11:00 — вопрос владельцу один раз; ответ — остатки и разница', async () => {
  sent.length = 0;
  assert.equal(await acc.accountsTick(T('2026-12-28', '10:30')), null, 'рано');
  await acc.accountsTick(T('2026-12-28', '11:05'));
  assert.deepEqual(sent.map((m) => [m.method, String(m.chat_id)]), [['sendMessage', '700']]);
  await acc.accountsTick(T('2026-12-28', '11:10'));
  assert.equal(sent.length, 1);
  const now = T('2026-12-28', '12:00');
  const calc = state(now).get('alexey_thb').amount;
  assert.equal(await acc.accountsTelegram(msg(`USDT 900, рубли 80 000, баты ${calc - 700}, компания 62 000`), now), true);
  assert.match(sent.at(-1).text, /разница −700/);
  assert.equal(state(now + 1000).get('alexey_thb').amount, calc - 700);
  assert.ok(boss(now).ask.answeredAt);
});

test('фраза в Telegram: владельцу — запись с кнопкой «Отменить», клиенту — обычный бот', async () => {
  const now = T('2026-12-28', '13:00');
  const was = state(now).get('alexey_thb').amount;
  assert.equal(await acc.accountsTelegram(msg('передал в кассу 5 000 бат'), now), true);
  const m = sent.at(-1);
  assert.match(m.text, /в кассу 5 000 ฿/);
  assert.equal(state(now + 1000).get('alexey_thb').amount, was - 5000);
  const data = m.reply_markup.inline_keyboard[0][0].callback_data;
  assert.match(data, /^acc:m\d+$/);
  await acc.accountsCallback({ id: '1', from: { id: 700 }, message: { chat: { id: 700 }, message_id: 1, text: m.text } }, data.slice(4));
  assert.equal(state(now + 1000).get('alexey_thb').amount, was);
  // Чужой человек и обычные слова — не наше
  assert.equal(await acc.accountsTelegram(msg('передал в кассу 5 000 бат', '701'), now), false);
  assert.equal(await acc.accountsTelegram(msg('есть скутер на 2 дня?'), now), false);
  assert.equal(await acc.accountsTelegram(msg('/start'), now), false);
});

test('Telegram не доставил вопрос — причина видна в портале', async () => {
  refuse = 'Bad Request: chat not found';
  const r = await acc.askBalances(T('2026-12-29', '12:00'));
  refuse = null;
  assert.deepEqual([r.sent, r.error], [0, 'chat_closed']);
  assert.equal(boss(T('2026-12-29', '13:00')).ask.error, 'chat_closed');
});

/* ------------------------------------------------ «14,3000» */

test('лишний ноль в аренде исправляем, только если сходится цена в сутки × дни', () => {
  const rentOf = (text) => parseMessage(text, new Date(T('2026-11-19'))).fields.money.find((m) => m.key === 'rent').amounts[0].amount;
  const body = (line, perDay = '1,430 thb per day') => `Rented\nTest Car #8198\n\nFrom: 19.11.26\nTo: 28.11.26\n10 days\n\n${perDay}\n${line}`;
  assert.equal(rentOf(body('Rent: 14,3000 thb (39,040 rub)')), 14300);
  // Не сходится — оставляем как написано
  assert.equal(rentOf(body('Rent: 14,3000 thb', '9,000 thb per day')), 143000);
  assert.equal(rentOf(body('Rent: 143,000 thb', '14,300 thb per day')), 143000);
  assert.equal(rentOf(body('Rent: 14,300 thb')), 14300);
  // Пробег «1,9991» и прочее не трогаем
  assert.equal(fixExtraZero({ perDay: { amount: 100, currency: 'THB' }, days: 10, money: [{ key: 'deposit', text: 'Deposit: 1,0000 thb', amounts: [{ amount: 10000, currency: 'THB' }] }] }), false);
});

test('разовое исправление: 143 000 → 14 300, остальное в отчёте на месте, второй раз — ничего', async () => {
  const text = 'Rented\nTest Car #8198\n\nFrom: 19.11.26\nTo: 28.11.26\n10 days\n\n1,430 thb per day\nRent: 14,3000 thb (39,040 rub)\nDeposit: 40,000 rub';
  const data = { plates: [{ plate: '8198', model: 'Test Car', role: 'main' }], fields: { from: '2026-11-19', to: '2026-11-28', days: 10, perDay: { amount: 1430, currency: 'THB' }, money: [
    { key: 'rent', label: 'rent', amounts: [{ amount: 143000, currency: 'THB' }, { amount: 39040, currency: 'RUB' }], text: 'Rent: 14,3000 thb (39,040 rub)' },
    { key: 'deposit', label: 'deposit', amounts: [{ amount: 40000, currency: 'RUB' }], text: 'Deposit: 40,000 rub' }] } };
  run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data) VALUES ('x:667593b8540486adf44dba59', 'test', ?, ?, 'WA', ?, 'issue', 'ok', ?)", day('2026-11-19'), MAN, text, JSON.stringify(data));
  const nov = () => moneyByDay({ from: '2026-11-01', to: '2026-11-30' }, NOW).reduce((s, d) => s + d.revenue, 0);
  assert.equal(nov(), 143000);
  await rent4198Zero581();
  assert.equal(nov(), 14300);
  const got = JSON.parse(db.raw.prepare("SELECT data FROM wa_messages WHERE id = 'x:667593b8540486adf44dba59'").get().data);
  assert.equal(got.fields.money[0].typed, 'Rent: 14,3000 thb (39,040 rub)');
  assert.deepEqual(got.fields.money[1], data.fields.money[1]);
});
