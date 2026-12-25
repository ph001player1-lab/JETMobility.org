// Одни и те же деньги: бухгалтер вносит в портал аренду и залог по чекам, менеджер пишет в группу полный
// отчёт о выдаче. Правило склеивает (та же машина, тот же день, сумма = часть отчёта) — деньги считаются
// один раз, по отчёту группы. «Это разные деньги» отменяет склейку, «Одни и те же» — склеивает похожие суммы.
// Удержание при возврате: приход снимается, выручка остаётся (в отчёте о возврате выручки нет).
// Аренда до 3 % меньше отчёта — та же аренда (правило). Аналитик: 4 % — вопрос, залог с разницей 1 % — склейка сама. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const tw = await import('../src/moneyTwins.js');
const fin = await import('../src/finance.js');
const money = await import('../src/analystMoney.js');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const at = (day, hm = '10:00') => new Date(Date.parse(`${day}T${hm}:00+07:00`)).toISOString();
db.setSetting('fx_rates', JSON.stringify({ fetchedAt: new Date().toISOString(), rates: { THB: 1, USD: 33, EUR: 36 } }));

/** Отчёт группы: money — [[ключ, текст]], cash — пометка «cash» у строк прихода */
function report(id, kind, ts, plate, money, text = '') {
  const data = { fields: { money: money.map(([key, t]) => ({ key, text: t, cash: /cash/i.test(t) })) }, plates: [{ plate, model: 'Test Scooter' }] };
  run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data) VALUES (?, 'test', ?, 'man@test', 'Test Manager', ?, ?, 'parsed', ?)",
    id, ts, text || `${kind} ${plate} cash`, kind, JSON.stringify(data));
}
/** Запись бухгалтера в портале */
function move(ts, thb, plate, category, method = 'cash', { amount = thb, currency = 'THB' } = {}) {
  return Number(run(`INSERT INTO cash_moves (at, dir, kind, category, amount, currency, thb, method, plate, note, by_email, by_name)
    VALUES (?, 'in', 'income', ?, ?, ?, ?, ?, ?, NULL, 'acc@test', 'Test Accountant')`, ts, category, amount, currency, thb, method, plate).lastInsertRowid);
}
const glued = (id) => tw.twinMap().byPortal.get(id) || null;
const counted = (id) => tw.countedPortalRows().find((r) => r.id === `pm${id}`);

// Выдача 8301: аренда 13 000, залог 16 978, получено 29 978 наличными (отчёт вечером)
report('g1', 'issue', at('2026-12-11', '18:20'), '8301', [['rent', 'Rent: 13 000 THB'], ['deposit', 'Deposit: 16 978 THB'], ['received', 'Received: 29 978 THB cash']]);
// Бухгалтер днём: аренда и залог отдельными записями
const pRent = move(at('2026-12-11', '14:00'), 13000, '8301', 'rent');
const pDep = move(at('2026-12-11', '14:05'), 16978, '8301', 'deposit');
// Возврат 8302: удержание за бензин 500 наличными; бухгалтер внесла 500 «бензин»
report('g2', 'return', at('2026-12-12', '17:00'), '8302', [['return_deposit', 'Return deposit: 3 000 THB'], ['extra_received', 'Extra: 500 THB cash']]);
const pFuel = move(at('2026-12-12', '12:00'), 500, '8302', 'fuel');
// 8303: та же сумма — правило склеит, а человек скажет «разные деньги»
report('g3', 'issue', at('2026-12-12', '11:00'), '8303', [['rent', 'Rent: 5 000 THB'], ['received', 'Received: 5 000 THB cash']]);
const pApart = move(at('2026-12-12', '10:00'), 5000, '8303', 'rent');
// 8304: суммы отличаются на 4 % — правило не склеивает, Аналитик спрашивает
report('g4', 'issue', at('2026-12-13', '18:00'), '8304', [['rent', 'Rent: 10 000 THB'], ['received', 'Received: 10 000 THB transfer']], 'issue 8304 transfer');
const pNear = move(at('2026-12-13', '12:00'), 9600, '8304', 'rent', 'transfer');
// 8305: залог, разница 1 % — Аналитик склеит сам
report('g5', 'issue', at('2026-12-13', '19:00'), '8305', [['rent', 'Rent: 3 000 THB'], ['deposit', 'Deposit: 8 000 THB'], ['received', 'Received: 11 000 THB transfer']], 'issue 8305 transfer');
const pClose = move(at('2026-12-13', '15:00'), 7920, '8305', 'deposit', 'transfer');
// 8307: аренда у бухгалтера на 2 % меньше — та же аренда, вопроса нет
report('g7', 'issue', at('2026-12-13', '20:00'), '8307', [['rent', 'Rent: 10 000 THB'], ['received', 'Received: 10 000 THB cash']]);
const pTwo = move(at('2026-12-13', '15:00'), 9800, '8307', 'rent');
// 8306: запись бухгалтера через 3 дня — не склеиваем
report('g6', 'issue', at('2026-12-08', '18:00'), '8306', [['rent', 'Rent: 4 000 THB'], ['received', 'Received: 4 000 THB cash']]);
const pFar = move(at('2026-12-11', '10:00'), 4000, '8306', 'rent');

test('аренда и залог бухгалтера склеиваются с отчётом о выдаче — приход и выручка не двоятся', () => {
  assert.equal(glued(pRent)?.groupId, 'g1');
  assert.equal(glued(pRent)?.part, 'rent');
  assert.equal(glued(pDep)?.part, 'deposit');
  for (const id of [pRent, pDep]) {
    const r = counted(id);
    assert.equal(r.m.moneyIn, 0, 'приход считается по отчёту группы');
    assert.equal(r.m.revenue, 0);
    assert.equal(r.m.deposit, 0);
    assert.equal(r.twin.groupId, 'g1');
  }
});

test('удержание при возврате: приход снят, выручка осталась (в отчёте о возврате её нет)', () => {
  const t = glued(pFuel);
  assert.equal(t?.groupId, 'g2');
  const r = counted(pFuel);
  assert.equal(r.m.moneyIn, 0);
  assert.equal(r.m.revenue, 500);
});

test('запись через 3 дня после отчёта — не склеивается', () => {
  assert.equal(glued(pFar), null);
  assert.equal(counted(pFar).m.moneyIn, 4000);
});

test('«Это разные деньги» — пара больше не склеивается и не показывается как повтор; «отменить» — снова склеена', async () => {
  assert.equal(glued(pApart)?.groupId, 'g3');
  tw.splitTwin(pApart, 'g3', 'Test Owner');
  assert.equal(glued(pApart), null);
  assert.equal(counted(pApart).m.moneyIn, 5000);
  const rep = await fin.financeReport({ from: '2026-12-08', to: '2026-12-14' }, Date.parse('2026-12-14T12:00:00+07:00'));
  assert.ok(!rep.duplicates.some((d) => d.groupId === 'g3'));
  assert.equal(tw.clearTwin(pApart, 'g3', true), true);
  assert.equal(glued(pApart)?.groupId, 'g3');
});

test('«Финансы»: склеенное в отдельном списке, у отчёта «подтверждено», приход посчитан один раз', async () => {
  const rep = await fin.financeReport({ from: '2026-12-11', to: '2026-12-11' }, Date.parse('2026-12-14T12:00:00+07:00'));
  // 29 978 по отчёту 8301 один раз (без него было бы 59 956) + 4 000 несклеенной записи 8306 того же дня
  assert.equal(rep.summary.moneyIn, 33978);
  assert.equal(rep.summary.revenue, 17000);
  assert.equal(rep.duplicates.length, 0);
  const ids = rep.glued.map((g) => g.portalId).sort();
  assert.deepEqual(ids, [pRent, pDep].sort());
  const op = rep.operations.find((o) => o.id === 'g1');
  assert.equal(op.confirmed.reduce((s, c) => s + c.thb, 0), 29978);
  assert.ok(op.confirmed.every((c) => c.by === 'Test Accountant'));
  const portalOp = rep.operations.find((o) => o.id === `pm${pRent}`);
  assert.equal(portalOp.twin.thb, 13000);
});

test('аренда на 2 % меньше отчёта — та же аренда, без вопроса', () => {
  assert.equal(glued(pTwo)?.groupId, 'g7');
  assert.equal(counted(pTwo).m.revenue, 0);
});

test('Аналитик: залог с разницей 1 % — склеивает сам, аренда с 4 % — спрашивает; «Одни и те же» склеивает пару с разницей', async () => {
  const near = tw.nearTwins(Date.parse('2026-12-01T00:00:00+07:00'));
  const a = near.find((c) => c.group.id === 'g4');
  const b = near.find((c) => c.group.id === 'g5');
  assert.equal(a.rule, 'twin_close');
  assert.equal(a.conf, 85);
  assert.equal(b.rule, 'twin_near');
  assert.equal(b.conf, 92);
  assert.equal(a.diff, -400);
  // Аналитик: ≥ 90 % — предложение склеить самому, меньше — вопрос
  const props = [];
  const hyps = [];
  await money.moneyProposals(Date.parse('2026-12-14T12:00:00+07:00'), props, hyps, { openKeys: [], gone: () => {} });
  const hypOf = (x) => x.hyp || x;
  assert.ok(props.some((p) => p.kind === 'twin' && p.data.group.id === 'g5' && p.confidence === 92));
  assert.ok(hyps.map(hypOf).some((h) => h.kind === 'twin' && h.data.group.id === 'g4' && h.confidence === 80));
  assert.ok(!props.concat(hyps.map(hypOf)).some((p) => p.kind === 'twin' && p.data.group.id === 'g1'));
  // Решение Аналитика: склеил сам — посчитано один раз; «отменить» — снова два раза
  const p5 = props.find((p) => p.kind === 'twin' && p.data.group.id === 'g5');
  assert.equal(money.moneyStillValid(p5), true);
  await money.moneyApply(p5, { name: 'Аналитик' });
  assert.equal(glued(pClose)?.src, 'analyst');
  assert.equal(money.moneyStillValid(p5), false);
  assert.equal(money.moneyUndo('twin', p5.data), true);
  assert.equal(glued(pClose), null);
  // «Одни и те же» человеком — для пары с разницей 4 %
  tw.linkTwin(pNear, 'g4', 'rent', 'human', 'Test Owner');
  const t = glued(pNear);
  assert.equal(t?.groupId, 'g4');
  assert.equal(t.src, 'human');
  assert.equal(counted(pNear).m.moneyIn, 0);
  // Склеенная пара в вопросы Аналитика больше не попадает
  assert.ok(!tw.nearTwins(Date.parse('2026-12-01T00:00:00+07:00')).some((c) => c.group.id === 'g4'));
});

test('те же деньги, а курс разный: склеенная запись вычитается целиком — ни выручка, ни приход не двоятся', async () => {
  // Отчёт: аренда + доставка 200 $ (6 600 ฿) и залог 200 $; бухгалтер внесла по своему курсу — 6 060 + 490 и залог 6 550 ฿
  report('c1', 'issue', at('2026-12-14', '14:00'), '8307', [['rent_delivery', 'Rent + delivery: 200 usd'], ['deposit', 'Deposit: 200 usd'],
    ['received', 'Received: 400 usd cash']]);
  const r = move(at('2026-12-14', '12:00'), 6060, '8307', 'rent');
  const d = move(at('2026-12-14', '12:01'), 490, '8307', 'delivery');
  const dep = move(at('2026-12-14', '12:02'), 6550, '8307', 'deposit', 'cash', { amount: 200, currency: 'USD' });
  const props = [];
  await money.moneyProposals(Date.parse('2026-12-15T12:00:00+07:00'), props, [], { openKeys: [], gone: () => {} });
  for (const p of props.filter((x) => x.kind === 'twin' && x.data.group.id === 'c1')) await money.moneyApply(p, { name: 'Аналитик' });
  for (const id of [r, d, dep]) {
    assert.equal(glued(id)?.groupId, 'c1', `запись ${id} склеена`);
    assert.equal(counted(id).m.moneyIn, 0, 'приход — по отчёту');
    assert.equal(counted(id).m.revenue, 0, 'выручка — по отчёту');
    assert.equal(counted(id).m.deposit, 0, 'залог — по отчёту');
  }
});

test('одна сумма на две машины отчёта: две записи бухгалтера, по одной на машину, — та же оплата', () => {
  const data = { fields: { money: [['rent', 'Rent: 6 500 THB'], ['received', 'Received: 6 500 THB transfer']].map(([key, text]) => ({ key, text, cash: false })) },
    plates: [{ plate: '8308', model: 'Test Bike' }, { plate: '8309', model: 'Test Bike' }] };
  run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data) VALUES ('c2', 'test', ?, 'man@test', 'Test Manager', 'issue 8308 8309 transfer', 'issue', 'parsed', ?)",
    at('2026-12-14', '18:00'), JSON.stringify(data));
  const a = move(at('2026-12-14', '15:00'), 3250, '8308', 'rent', 'transfer');
  const b = move(at('2026-12-14', '15:01'), 3250, '8309', 'rent', 'transfer');
  const pair = tw.nearTwins(Date.parse('2026-12-01T00:00:00+07:00')).find((c) => c.group.id === 'c2');
  assert.equal(pair?.rule, 'twin_sum');
  assert.deepEqual(pair.portals.map((x) => x.id).sort(), [`pm${a}`, `pm${b}`].sort());
  assert.ok(pair.conf >= 90, 'Аналитик склеит сам');
});
