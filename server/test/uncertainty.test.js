// 🎯 Неуверенность данных: сумма денег за открытыми вопросами Аналитика (каждые деньги — один раз),
// вопросы без денег — числом, история по дням, вид для бухгалтера и её право отвечать на денежные вопросы,
// строка в вечернем отчёте. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const unc = await import('../src/uncertainty.js');
const an = await import('../src/analyst.js');
const { formatFinance } = await import('../src/dailyReports.js');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
db.setSetting('fx_rates', JSON.stringify({ fetchedAt: new Date().toISOString(), rates: { THB: 1, USD: 33 } }));

const admin = { email: 'boss@test.dev', role: 'admin' };
const acc = { email: 'acc@test.dev', role: 'finance' };
const manager = { email: 'man@test.dev', role: 'manager' };

let seq = 0;
function hyp(kind, data, rule = kind) {
  seq += 1;
  return Number(run(`INSERT INTO analyst_hypotheses (at, key, rule, kind, target, data, confidence, state)
    VALUES (?, ?, ?, ?, NULL, ?, 60, 'open')`, new Date().toISOString(), `t:${seq}`, rule, kind, JSON.stringify(data)).lastInsertRowid);
}
const fakeRes = () => {
  const r = { status: 0, body: null };
  r.writeHead = (s) => { r.status = s; };
  r.end = (b) => { r.body = JSON.parse(b); };
  return r;
};

test('сумма вопроса: по каждому виду своя', () => {
  const m = (kind, data, op) => unc.moneyOfQuestion({ id: 1, kind, data }, { THB: 1, USD: 33 }, op);
  assert.deepEqual(m('pay', { pay: { key: 'm7', thb: 4500, day: '2026-12-10', who: 'Test' } }).keys, ['cm:7']);
  assert.equal(m('pay', { pay: { key: 'g9', thb: 4500 } }).keys[0], 'msg:9');
  assert.equal(m('expense', { expense: { id: 3, thb: 1200 } }).thb, 1200);
  // договор 13 000, группа 13 000, пришло 12 000 → разница 1 000
  assert.equal(m('money', { contract: 13000, group: 13000, received: 12000, acc: null, rental: { key: 'r1' } }).thb, 1000);
  assert.equal(m('money', { contract: 13000 }), null, 'одной цифре не с чем сравнить');
  assert.equal(m('cash', { amount: 100, currency: 'USD', messageId: 5 }).thb, 3300, 'по курсу дня');
  // одна запись 13 000 из отчёта 29 978 — лишней может быть только она
  assert.equal(m('twin', { portals: [{ id: 11, thb: 13000 }], partThb: 13000, group: { id: 21, total: 29978 } }).thb, 13000);
  const obs = m('obs', { messageId: 8, diff: ['deposit'], record: { deposit: { amount: 5000, currency: 'THB' } }, fix: { deposit: { amount: 6000, currency: 'THB' } } });
  assert.deepEqual([obs.thb, obs.reason], [1000, 'obs_amount']);
  const where = m('obs', { messageId: 9, diff: ['plate'], record: { rent: { amount: 7000, currency: 'THB' } }, fix: {} });
  assert.deepEqual([where.thb, where.reason], [7000, 'obs_where']);
  assert.equal(m('obs', { messageId: 10, diff: ['client'], record: {}, fix: {} }), null, 'без денег — числом');
  // бронь 10 дней за 10 000; в группе 8 дней → 2 дня × 1 000
  const days = m('status', { mode: 'booking_dates', opId: 4, portalFrom: '2026-12-10', portalTo: '2026-12-20', group: { from: '2026-12-10', to: '2026-12-18' } }, () => 10000);
  assert.deepEqual([days.thb, days.reason, days.vars.days], [2000, 'booking_days', 2]);
  assert.equal(m('status', { mode: 'booking_dates', opId: 4, portalFrom: '2026-12-10', portalTo: '2026-12-20', group: { from: '2026-12-10', to: '2026-12-18' } }, () => null), null, 'суммы брони нет — без денег');
  assert.equal(m('status', { mode: 'rent_end' }), null);
});

test('одни и те же деньги — один раз, по большему вопросу', () => {
  const items = [
    { thb: 13000, keys: ['cm:11', 'msg:21'] },
    { thb: 13000, keys: ['cm:11'] },
    { thb: 500, keys: ['msg:21'] },
    { thb: 900, keys: ['exp:3'] }
  ];
  const out = unc.dedupeMoney(items);
  assert.deepEqual(out.map((x) => x.thb), [13000, 900]);
});

test('итог: сумма, причины, без суммы, история и движение', async () => {
  run('DELETE FROM analyst_hypotheses');
  hyp('pay', { pay: { key: 'm11', thb: 13000, day: '2026-12-11' } });
  hyp('twin', { portals: [{ id: 11, thb: 13000 }], partThb: 13000, group: { id: 21, total: 29978 } });
  hyp('expense', { expense: { id: 3, thb: 900, category: 'fuel' }, plate: '8301' });
  hyp('status', { mode: 'rent_end', plate: '8302' });
  hyp('link', { request: 5 });
  const now = Date.parse('2026-12-14T12:00:00+07:00');
  // вчерашняя строка истории — видно движение
  run(`INSERT INTO data_uncertainty (day, at, thb, not_found, questions, no_sum, errors, warnings, missing, cars_missing, parts)
    VALUES ('2026-12-13', ?, 20000, 0, 6, 2, 0, 0, 0, 0, '[]')`, new Date(now - 86400000).toISOString());
  unc.invalidateUncertainty();
  const u = await unc.uncertainty(now);
  assert.equal(u.thb, 13900, '13 000 один раз + 900');
  assert.equal(u.questions, 5);
  assert.equal(u.noSum.n, 2);
  assert.deepEqual(u.noSum.byKind, { status: 1, link: 1 });
  assert.deepEqual(u.parts.map((p) => p.reason).sort(), ['expense', 'pay']);
  assert.equal(u.trend.yesterday.thb, 20000);
  assert.equal(u.day, '2026-12-14');
  const row = db.raw.prepare("SELECT * FROM data_uncertainty WHERE day = '2026-12-14'").get();
  assert.equal(row.thb, 13900, 'цифра дня запомнена');
  assert.equal(u.notFound.days, 60);
  assert.ok(u.goal && Number.isInteger(u.goal.errors));
  const s = await unc.uncertaintyShort(now);
  assert.equal(s.thb, 13900);
  assert.equal(s.noSum, 2);
});

test('бухгалтер видит денежную часть, менеджер — нет', async () => {
  const u = await unc.uncertainty(Date.parse('2026-12-14T12:00:00+07:00'));
  const mine = unc.uncertaintyFor(acc, u);
  assert.equal(mine.full, false);
  assert.equal(mine.goal, undefined, 'без ⚠ и полей карточек');
  assert.equal(mine.noSum.n, 0);
  assert.equal(mine.thb, u.thb);
  assert.equal(unc.uncertaintyFor(admin, u).full, true);
  assert.equal(unc.seesUncertainty(manager), false);
  await assert.rejects(unc.uncertaintyRoute(manager, {}, fakeRes()), (e) => e.status === 403);
  const res = fakeRes();
  await unc.uncertaintyRoute(acc, {}, res);
  assert.equal(res.status, 200);
  assert.equal(res.body.full, false);
});

test('бухгалтер отвечает только на денежные вопросы Аналитика', async () => {
  const pay = db.raw.prepare("SELECT id FROM analyst_hypotheses WHERE kind = 'pay'").get().id;
  const status = db.raw.prepare("SELECT id FROM analyst_hypotheses WHERE kind = 'status'").get().id;
  assert.doesNotThrow(() => an.guardHyp(acc, pay));
  assert.throws(() => an.guardHyp(acc, status), (e) => e.status === 403);
  assert.throws(() => an.guardHyp(manager, pay), (e) => e.status === 403);
  assert.doesNotThrow(() => an.guardHyp(admin, status));
  const res = fakeRes();
  await an.analystRoute(acc, {}, res);
  assert.equal(res.body.limited, true);
  assert.ok(res.body.hypotheses.length >= 2);
  assert.ok(res.body.hypotheses.every((h) => ['pay', 'expense', 'money', 'twin', 'cash'].includes(h.kind)), 'только деньги');
  assert.deepEqual(res.body.plan, []);
});

test('вечерний отчёт: строка неуверенности, по понедельникам — с начала месяца', () => {
  const base = { day: '2026-12-14', usd: 33, free: 330000, equity: 990000, money: 400000, recv: 0, old: 0, liab: 0, vehicles: 0, loansDue: 0,
    today: { change: 0, work: 0 }, month: { change: 0 }, before: { change: 0 }, beforeFrom: '2026-11-01', beforeTo: '2026-11-14',
    week: { change: 0, work: 0 }, weekPrev: { change: 0 } };
  const uncertainty = { thb: 13900, questions: 5, notFound: 4000, notFoundN: 1, errors: 1, warnings: 3, missing: 7,
    trend: { yesterday: { day: '2026-12-13', thb: 20000 }, weekAgo: { day: '2026-12-07', thb: 15000 }, monthStart: { day: '2026-12-01', thb: 30000 } } };
  const day = formatFinance({ kind: 'day' }, { ...base, uncertainty });
  assert.match(day, /🎯/);
  assert.match(day, /13 900/);
  assert.match(day, /−6 100 ฿/, 'за день меньше на 6 100');
  assert.doesNotMatch(day, /−16 100/, 'с начала месяца — только в понедельник');
  const week = formatFinance({ kind: 'week' }, { ...base, uncertainty });
  assert.match(week, /−1 100 ฿/, 'за неделю');
  assert.match(week, /−16 100 ฿/, 'с 1-го числа');
  assert.doesNotMatch(formatFinance({ kind: 'day' }, base), /🎯/, 'нет данных — нет строки');
});
