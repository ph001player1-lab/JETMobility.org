// Баланс и денежный поток: кредиты (остаток уменьшают платежи «🏦 Кредит»), рыночная оценка техники,
// итоги баланса и короткий текст для Telegram (4-е сообщение в 19:30)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/documents.js');
const db = await import('../src/db.js');
const { parseLoanLine, saveLoans, loanDetails, loans, moneyByDay } = await import('../src/finance.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const vv = await import('../src/vehicleValues.js');
const { jsonPart } = await import('../src/ai/claude.js');
const { formatFinance } = await import('../src/dailyReports.js');
const { computeBalance, cashFlow, samePeriodBefore, balanceShort } = await import('../src/balance.js');

const at = (iso) => Date.parse(iso);
const NOW = at('2026-11-20T05:00:00.000Z'); // 20.11, 12:00 по Пхукету

const note = (id, ts, text) => db.raw.prepare(
  "INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status) VALUES (?, 'test', ?, 'Anna', 'Anna', ?, 'note', 'new')"
).run(id, ts, text);

test('parseLoanLine: госномер — платёж — остаток, числа с пробелами и без остатка', () => {
  assert.deepEqual(parseLoanLine('5257 — 12 000 — 350 000'), { plate: '5257', monthly: 12000, remaining: 350000 });
  assert.deepEqual(parseLoanLine('5257 12 000'), { plate: '5257', monthly: 12000, remaining: null });
  assert.deepEqual(parseLoanLine('#6109; 9500; 120000 THB'), { plate: '6109', monthly: 9500, remaining: 120000 });
  assert.deepEqual(parseLoanLine('7323 — 0 — 80000'), { plate: '7323', monthly: 0, remaining: 80000 });
  assert.equal(parseLoanLine('5257'), null);
  assert.equal(parseLoanLine('привет'), null);
  assert.equal(parseLoanLine('5257 — 0 — 0'), null);
});

test('Кредиты: остаток на день ввода, платёж «🏦 Кредит» из группы его уменьшает', () => {
  saveLoans('5257 — 12 000 — 300 000\n6109 — 9 500', 'test', at('2026-11-05T05:00:00.000Z'));
  assert.deepEqual(loans(), { 5257: 12000, 6109: 9500 });
  note('l1', '2026-11-10T05:00:00.000Z', 'Expense: 12000 THB loan 5257');

  const nov30 = Object.fromEntries(loanDetails('2026-11-30', NOW).map((x) => [x.plate, x]));
  assert.equal(nov30['5257'].remaining, 288000, 'платёж после дня ввода уменьшил остаток');
  assert.equal(nov30['5257'].paidMonth, 12000);
  assert.equal(nov30['6109'].remaining, null, 'остаток не вводили');
  const nov8 = Object.fromEntries(loanDetails('2026-11-08', NOW).map((x) => [x.plate, x]));
  assert.equal(nov8['5257'].remaining, 300000, 'до платежа — введённый остаток');
  assert.equal(nov8['5257'].paidMonth, 0);

  // Кредит — не операционный расход: в денежном потоке отдельной строкой
  const day = moneyByDay({ from: '2026-11-10', to: '2026-11-10' }, NOW)[0];
  assert.equal(day.loan, 12000);
  const flow = cashFlow('2026-11-10', '2026-11-10', NOW);
  assert.equal(flow.loans, -12000);
  assert.equal(flow.work, 0, 'кредит не уменьшает «от работы»');
  assert.equal(flow.change, -12000);

  // Сохранили ту же строку ещё раз (остаток из формы уже посчитан) — день ввода не сдвигается
  saveLoans('5257 — 12 000 — 288 000\n6109 — 9 500', 'test', NOW);
  const again = loanDetails('2026-11-30', NOW).find((x) => x.plate === '5257');
  assert.equal(again.remaining, 288000);
  assert.equal(again.setAt, '2026-11-05');
});

test('jsonPart: JSON из текста ответа с поиском', () => {
  assert.equal(jsonPart('Found these:\n{"listings":[{"a":1}],"note":""}\nDone'), '{"listings":[{"a":1}],"note":""}');
  assert.equal(jsonPart('нет json'), 'нет json');
});

test('cleanEstimate: медиана в батах, мусорные цены и ссылки отброшены, мало объявлений — приблизительно', () => {
  const r = vv.cleanEstimate({ listings: [
    { price_thb: 80000, url: 'https://example.test/1' },
    { price_thb: 90000, url: 'https://example.test/2' },
    { price_thb: 1000, url: 'https://example.test/cheap' },
    { price_thb: 85000, url: 'javascript:alert(1)' }
  ] }, 2023);
  assert.equal(r.thb, 85000);
  assert.equal(r.n, 2);
  assert.equal(r.approx, true);
  const ok = vv.cleanEstimate({ listings: [70000, 75000, 81000].map((p, i) => ({ price_thb: p, url: `https://example.test/${i}` })) }, 2022);
  assert.deepEqual([ok.thb, ok.n, ok.approx], [75000, 3, false]);
  assert.equal(vv.cleanEstimate({ listings: [] }, 2022).thb, null);
});

test('Рыночная оценка: одна модель + год — один запрос, своя оценка важнее, ошибка ключа строку не пишет', async () => {
  saveVehicle({ plate: '9801', type: 'scooter', brand: 'Test', model: 'Glide 160', year: '2023' }, 'admin@test');
  saveVehicle({ plate: '9802', type: 'scooter', brand: 'Test', model: 'Glide 160', year: '2023' }, 'admin@test');
  saveVehicle({ plate: '9803', type: 'car', brand: 'Test', model: 'Cross', year: '2021' }, 'admin@test');
  assert.equal(vv.needEstimate(NOW).length, 2, 'две пары «модель + год»');

  // Ключ не работает — останавливаемся, строк нет, статус с ошибкой
  const bad = await vv.estimateNow(NOW, { ai: { estimate: async () => { throw Object.assign(new Error('no key'), { code: 'ai_no_key' }); } } });
  assert.equal(bad.done, 0);
  assert.equal(bad.error.code, 'ai_no_key');
  assert.equal(vv.needEstimate(NOW).length, 2);
  assert.equal(vv.valuesStatus().error.code, 'ai_no_key');

  const asked = [];
  const ai = { estimate: async (m) => {
    asked.push(`${m.model} ${m.year}`);
    const base = m.model.includes('Cross') ? 600000 : 85000;
    return { usd: 0.04, listings: [0, 1, 2, 3].map((i) => ({ price_thb: base + i * 1000, url: `https://example.test/${m.year}/${i}` })) };
  } };
  const res = await vv.estimateNow(NOW, { ai });
  assert.equal(res.done, 2);
  assert.deepEqual(asked.sort(), ['Test Cross 2021', 'Test Glide 160 2023']);
  assert.equal(vv.needEstimate(NOW).length, 0, 'в этом месяце больше не спрашиваем');
  // Раз в полгода (решение владельца 25.12): ноябрьская оценка свежая до апреля, в мае — заново
  const at = (month) => Date.parse(`${month}-10T05:00:00Z`);
  assert.equal(vv.needEstimate(at('2026-12')).length, 0, 'через месяц не оцениваем');
  assert.equal(vv.needEstimate(at('2027-04')).length, 0);
  assert.equal(vv.needEstimate(at('2027-05')).length, 2, 'через полгода — снова весь парк');
  assert.equal(vv.valuesSummary(at('2027-01')).month, '2026-11', 'в карточке — последняя оценка');

  let fv = vv.fleetValue(NOW);
  assert.equal(fv.count, 3);
  assert.equal(fv.total, 86500 * 2 + 601500);
  const one = fv.list.find((x) => x.plate === '9801');
  assert.equal(one.src, 'market');
  assert.equal(one.n, 4);
  assert.equal(one.links.length, 4);

  vv.setOwnValue({ plate: '9803', thb: '550 000', note: 'после ДТП' }, { name: 'Owner' }, NOW);
  fv = vv.fleetValue(NOW);
  const own = fv.list.find((x) => x.plate === '9803');
  assert.deepEqual([own.src, own.thb, own.note], ['own', 550000, 'после ДТП']);
  assert.equal(fv.total, 86500 * 2 + 550000);
  vv.setOwnValue({ plate: '9803', thb: 0 }, { name: 'Owner' }, NOW);
  assert.equal(vv.fleetValue(NOW).list.find((x) => x.plate === '9803').src, 'market', '0 — снова рыночная');
  assert.throws(() => vv.setOwnValue({ plate: '', thb: 1 }, null, NOW), /bad_plate/);

  // Месяц до первой оценки: берём самую раннюю из следующих, с пометкой «приблизительно»
  const past = vv.fleetValue(NOW, '2025-01');
  const nowFv = vv.fleetValue(NOW);
  assert.deepEqual([past.total, past.count, past.later, past.missing], [86500 * 2 + 601500, 3, 3, 0]);
  assert.equal(past.approx, 3);
  assert.equal(past.estimated, nowFv.estimated);
  assert.deepEqual([nowFv.later, nowFv.list.some((x) => x.later)], [0, false], 'в текущем месяце — без пометки');

  const sum = vv.valuesSummary(NOW);
  assert.deepEqual([sum.models, sum.ok, sum.left], [2, 2, 0]);
  assert.equal(sum.usd, 0.08);
});

test('Баланс: техника и кредиты в капитале, свободные деньги без них', async () => {
  const b = await computeBalance('2026-11-20', NOW, { current: true });
  assert.equal(b.vehicles.total, 86500 * 2 + 601500);
  assert.equal(b.liab.loans, 288000);
  assert.equal(b.liab.loansDue, 9500, '5257 за ноябрь уже заплачен, 6109 — нет');
  assert.equal(b.free, b.money.total - b.liab.deposits - b.liab.prepaid - b.liab.agents - b.liab.investors);
  assert.equal(b.equity, b.money.total + (b.recv.total - b.recv.old) + b.vehicles.total - b.liab.total);
  assert.equal(b.equity, b.money.total + b.recv.total - b.recv.old + 774500 - b.liab.deposits - b.liab.prepaid - b.liab.agents - b.liab.investors - 288000);
});

test('samePeriodBefore: тот же отрезок прошлого месяца, не дальше его конца', () => {
  assert.deepEqual(samePeriodBefore('2026-12-01', '2026-12-14'), { from: '2026-11-01', to: '2026-11-14' });
  assert.deepEqual(samePeriodBefore('2026-03-01', '2026-03-31'), { from: '2026-02-01', to: '2026-02-28' });
});

test('Telegram: итоги баланса коротко, неделя по понедельникам', async () => {
  const f = await balanceShort(NOW, { week: { from: '2026-11-10', to: '2026-11-16' } });
  assert.equal(f.week.loans, -12000);
  assert.equal(f.loansDue, 9500);
  const sample = { day: '2026-11-20', usd: 33, free: 330000, equity: 990000, money: 400000, recv: 66000, old: 3300, liab: 70000, vehicles: 594000, loansDue: 9500,
    today: { change: 15000, work: 12000 }, month: { change: -4000 }, before: { change: 7000 }, beforeFrom: '2026-10-01', beforeTo: '2026-10-20',
    week: { change: 21000, work: 18000 }, weekPrev: { change: -3000 } };
  const day = formatFinance({ kind: 'day' }, sample);
  assert.match(day, /10 000 \$/, 'свободные деньги в долларах');
  assert.match(day, /330 000/, 'и в батах');
  assert.match(day, /30 000 \$/, 'капитал');
  assert.match(day, /\+15 000 ฿/, 'поток сегодня');
  assert.match(day, /9 500/, 'кредиты к оплате');
  assert.doesNotMatch(day, /21 000/, 'неделя — только в понедельник');
  const week = formatFinance({ kind: 'week' }, sample);
  assert.match(week, /\+21 000 ฿/);
  assert.match(week, /−3 000 ฿/);
  assert.equal(formatFinance({ kind: 'day' }, null), '');
});
