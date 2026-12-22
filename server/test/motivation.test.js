// «💰 Мотивация»: ставки за заявку в нерабочее время, продажу (заявка → выдача), выдачу без заявки,
// оформление выдачи / возврата (в нерабочее время — ×1.5), сделка агента без премии за продажу,
// недельные условия (ошибка продаж сжигает неделю, «не взяли» и «не ответили» — штраф), схема:
// черновик, утверждение с даты, доступ только владельцу и админу. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/documents.js');
const access = await import('../src/access.js');
const journal = await import('../src/journal/journal.js');
const mot = await import('../src/motivation.js');

const opts = { isAdminEmail: () => false };
const add = (name, email, roleId, whatsapp) => access.saveStaff({ name, email, roleId, active: true, whatsapp, dayRate: 500 }, 'test', opts);
const alpha = add('Test Alpha', 'alpha@test.dev', 'manager', '66810001001');
const beta = add('Test Beta', 'beta@test.dev', 'manager', '66810001002');
add('Test Boss', 'boss@test.dev', 'admin', '66810001009');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const bkk = (day, hm) => new Date(Date.parse(`${day}T${hm}:00+07:00`)).toISOString();
let n = 0;
const say = (author, authorName, text, ts) => {
  const id = `MOT_${++n}`;
  journal.storeMessage({ id, source: 'live', ts, author, authorName, text, mediaCount: 0 });
  return id;
};
const ALPHA = ['66810001001', 'Test Alpha'];
const BETA = ['66810001002', 'Test Beta'];
const BOT = ['66800000000', 'Portal Bot'];
const rentText = (plate, from, to, days, contact, price, extra = '') =>
  `RENT\n\nHonda Click #${plate}\n\nDate: ${from}\nReturn: ${to}\nDay: ${days}\nContact: ${contact}\nPrice: ${price}${extra ? `\n${extra}` : ''}`;
const request = (data, created, taken, by) => {
  const r = db.createRequest({ vehicleType: 'scooter', ...data });
  run('UPDATE requests SET created_at = ? WHERE id = ?', created, r.id);
  if (taken) run("UPDATE requests SET status = 'taken', taken_by_id = ?, taken_by_name = ?, taken_at = ? WHERE id = ?", `portal:${by.email}`, by.name, taken, r.id);
  return r.id;
};

// Заявка 1: пришла в 21:00, Ник взял в 21:10 (нерабочее окно) → выдача 3.01 Джеком: 3 000 ฿ + доставка 500 ฿
const r1 = request({ channel: 'telegram', clientChatId: 5551, clientName: 'Client One', clientPhone: '+66 81 444 7001' },
  bkk('2027-01-02', '21:00'), bkk('2027-01-02', '21:10'), { email: 'alpha@test.dev', name: 'Test Alpha' });
say(...BETA, rentText('7701', '3.1.27', '6.1.27', 3, '+66 81 444 7001', '1.000 * 3 = 3.000 thb', 'Delivery: 500 thb'), bkk('2027-01-03', '11:00'));
// Клиент заявки 1 ждал ответа 90 рабочих минут (13:00 → 14:30)
run("INSERT INTO bot_chats (chat_key, channel, address, name, created_at, last_at) VALUES ('tg:5551', 'telegram', '5551', 'Client One', ?, ?)", bkk('2027-01-02', '21:00'), bkk('2027-01-03', '14:30'));
run("INSERT INTO bot_messages (chat_key, at, who, text) VALUES ('tg:5551', ?, 'client', 'Сколько стоит доставка в отель?')", bkk('2027-01-03', '13:00'));
run("INSERT INTO bot_messages (chat_key, at, who, by_email, by_name, text) VALUES ('tg:5551', ?, 'manager', 'alpha@test.dev', 'Test Alpha', '500')", bkk('2027-01-03', '14:30'));
run("INSERT INTO bot_messages (chat_key, at, who, text) VALUES ('tg:5551', ?, 'client', 'Спасибо!')", bkk('2027-01-03', '15:00'));
// Возврат из портала (метка портала с именем Ника)
say(...BOT, 'Accepted\n\nHonda Click #7701\n\nDate: 6.1.27\n\n[portal #12 · A-0001 · Test Alpha]', bkk('2027-01-06', '12:00'));

// Заявка 2: пришла в 11:00, Джек взял в 12:00 — 60 рабочих минут без «Беру»
request({ channel: 'whatsapp', clientName: 'Client Two', clientPhone: '+66 81 444 7002' }, bkk('2027-01-04', '11:00'), bkk('2027-01-04', '12:00'), { email: 'beta@test.dev', name: 'Test Beta' });
say(...ALPHA, 'Morning', bkk('2027-01-04', '10:05'));
say(...BETA, 'Morning', bkk('2027-01-04', '10:06'));

// Заявка агента: продажи нет, но оформление выдачи — тому, кто выдал (Ник)
request({ channel: 'agent', sender: 'agent', clientName: 'Client Four', clientPhone: '+66 81 444 7004' }, bkk('2027-01-05', '10:00'), bkk('2027-01-05', '10:01'), { email: 'alpha@test.dev', name: 'Test Alpha' });
say(...ALPHA, rentText('7704', '6.1.27', '9.1.27', 3, '+66 81 444 7004', '1.000 * 3 = 3.000 thb'), bkk('2027-01-06', '11:00'));

// Без заявки: клиент пришёл сам, Джек выдал в 20:00 (нерабочее время)
say(...BETA, rentText('7705', '6.1.27', '8.1.27', 2, '+66 81 444 7005', '1.000 * 2 = 2.000 thb'), bkk('2027-01-06', '20:00'));

// Ошибка продаж на Джеке 5–7.01, не исправлена за сутки — его неделя с 04.01 сгорает
run(`INSERT INTO motivation_errors (key, code, level, title, plate, first_at, last_at, open, people) VALUES ('k1', 'booking_not_issued', 'error', 'Бронь не выдана', '7799', ?, ?, 0, ?)`,
  bkk('2027-01-05', '10:00'), bkk('2027-01-07', '10:00'), JSON.stringify([String(beta.id)]));

const NOW = Date.parse(bkk('2027-01-08', '12:00'));
const calc = () => mot.motivationCalc({ from: '2026-12-28', to: '2027-01-08', scheme: mot.DEFAULT_SCHEME }, NOW);
const person = (r, s) => r.people.find((p) => p.id === s.id);
const sum = (p, type) => p.items.filter((it) => it.type === type).reduce((s, it) => s + it.amount, 0);

test('ставки: нерабочее окно, продажа ведущему, допы, оформление тому, кто оформил; агент — без продажи', async () => {
  const r = await calc();
  const N = person(r, alpha), J = person(r, beta);
  assert.ok(N && J, 'оба менеджера в расчёте');
  assert.ok(!r.people.some((p) => p.name === 'Test Boss'), 'админ не участвует');
  assert.equal(sum(N, 'offHours'), 150);
  const sale = N.items.find((it) => it.type === 'sale');
  assert.equal(sale?.req, r1);
  assert.equal(sale.amount, 90, '3 % от 3 000');
  assert.equal(sum(N, 'extras'), 25, '5 % от доставки 500');
  assert.equal(N.items.filter((it) => it.type === 'sale').length, 1, 'за сделку агента продажи нет');
  assert.equal(sum(N, 'issue'), 100, 'выдачу по заявке агента оформил Ник');
  assert.equal(sum(N, 'return'), 100, 'возврат из портала — по метке портала');
  assert.equal(sum(J, 'issue'), 100 + 150, 'выдача в 20:00 — ×1.5');
  assert.equal(sum(J, 'walkIn'), 30, '1.5 % от 2 000');
});

test('выручка − расходы = прибыль, как в «Финансах»; доли премий от выручки и от прибыли', async () => {
  const r = await calc();
  assert.equal(r.profit, r.revenue - r.expenses);
  assert.equal(r.totals.pctOfRevenue, r.revenue ? Math.round((r.totals.bonus / r.revenue) * 1000) / 10 : null);
  assert.equal(r.totals.pctOfProfit, r.profit > 0 ? Math.round((r.totals.bonus / r.profit) * 1000) / 10 : null);
});

test('недели: ошибка продаж сжигает неделю участника, «не взяли» и «не ответили» — штраф', async () => {
  const r = await calc();
  const N = person(r, alpha), J = person(r, beta);
  const nWeek = N.weeks.find((w) => w.week === '2026-12-28');
  assert.equal(nWeek.unanswered, 1, 'клиент ждал 90 минут');
  assert.equal(nWeek.gross, 150 + 90 + 25);
  assert.equal(nWeek.penalty, 100);
  const nWeek2 = N.weeks.find((w) => w.week === '2027-01-04');
  assert.equal(nWeek2.untaken, 1, 'заявка 2 ждала час — на всех, кто был в этот день');
  assert.equal(nWeek2.penalty, 50);
  const jWeek = J.weeks.find((w) => w.week === '2027-01-04');
  assert.equal(jWeek.errors.length, 1);
  assert.equal(jWeek.burned, jWeek.gross, 'вся премия недели сгорела');
  assert.equal(jWeek.bonus, 0);
  assert.ok(J.items.filter((it) => it.week === '2027-01-04').every((it) => it.burned));
  assert.equal(J.bonus, 100, 'осталась только неделя с 28.12');
  assert.equal(N.bonus, 150 + 90 + 25 - 100 + (200 - 50));
});

test('режим «без премии»: случаев больше допустимого — неделя 0; спасибо клиента — не ожидание', async () => {
  const s = mot.normalizeScheme({ ...mot.DEFAULT_SCHEME, rules: { ...mot.DEFAULT_SCHEME.rules, unanswered: { on: true, minutes: 30, mode: 'gate', amount: 0, allow: 0 } } });
  const r = await mot.motivationCalc({ from: '2026-12-28', to: '2027-01-08', scheme: s }, NOW);
  const w = person(r, alpha).weeks.find((x) => x.week === '2026-12-28');
  assert.equal(w.unanswered, 1);
  assert.equal(w.bonus, 0);
});

test('схема: неверные значения → по умолчанию; черновик и утверждение с даты; до даты — «сколько бы»', async () => {
  const s = mot.normalizeScheme({ rates: { sale: { on: true, mode: 'pct', value: 500 }, issue: { mode: 'x', value: 'abc' } }, offHoursWindows: [{ from: '25:00', to: '10:00' }] });
  assert.equal(s.rates.sale.value, 100);
  assert.deepEqual(s.rates.issue, { on: true, mode: 'fixed', value: 100 });
  assert.deepEqual(s.offHoursWindows, []);
  const by = { email: 'boss@test.dev', name: 'Test Boss' };
  mot.saveDraft({ ...mot.DEFAULT_SCHEME, rates: { ...mot.DEFAULT_SCHEME.rates, sale: { on: true, mode: 'fixed', value: 200 } } }, by);
  assert.equal(mot.draftScheme().scheme.rates.sale.value, 200);
  assert.throws(() => mot.approveScheme(null, '2020-01-01', by, NOW), /date_too_old/);
  const a = mot.approveScheme(null, '2027-01-04', by, NOW);
  assert.equal(a.since, '2027-01-04');
  assert.equal(a.scheme.rates.sale.value, 200);
  assert.ok(mot.draftScheme().fresh, 'после утверждения черновик — копия утверждённой');
  const r = await mot.motivationCalc({ from: '2026-12-28', to: '2027-01-08', scheme: a.scheme, since: a.since }, NOW);
  const N = person(r, alpha);
  assert.ok(N.items.filter((it) => it.day < '2027-01-04').every((it) => it.before));
  assert.equal(N.wouldBe, 150 + 200 + 25);
});

test('сезонный множитель по названию сезона', () => {
  assert.equal(mot.defaultSeasonMult('Пик'), 0.8);
  assert.equal(mot.defaultSeasonMult('Низкий сезон'), 1.5);
  assert.equal(mot.defaultSeasonMult('Что-то'), 1);
  assert.equal(mot.weekOf('2027-01-03'), '2026-12-28');
  assert.equal(mot.weekOf('2027-01-04'), '2027-01-04');
});

test('участники сделки по машине: авторы отчётов до прошлого возврата', async () => {
  const { journalIndex } = await import('../src/teamJournal.js');
  const idx = await journalIndex();
  const ids = await mot.dealPeople('7701', idx, [], NOW);
  assert.deepEqual(ids.sort(), [String(alpha.id), String(beta.id)].sort());
});

test('доступ: менеджеру — нет', async () => {
  const url = new URL('http://x/api/staff/team/motivation?from=2027-01-01&to=2027-01-07');
  await assert.rejects(() => mot.motivationRoute({ email: 'alpha@test.dev', role: 'manager' }, {}, {}, url), /forbidden/);
});

test('снимок ошибок продаж: ушедшая из «Обзора» ошибка закрывается, запуск не падает', async () => {
  run(`INSERT INTO motivation_errors (key, code, level, title, first_at, last_at, open, people) VALUES ('gone|x', 'ws_rent_only', 'error', 'Старая', ?, ?, 1, '[]')`,
    bkk('2027-01-07', '10:00'), bkk('2027-01-07', '10:00'));
  const out = await mot.snapshotSalesErrors(NOW);
  assert.equal(typeof out.open, 'number');
  assert.equal(db.raw.prepare("SELECT open FROM motivation_errors WHERE key = 'gone|x'").get().open, 0);
});
