// Предоплата брони по правилам компании («📚 Правила» → «Деньги»): сезон, срок, ступени ①②③,
// уровень клиента, «ниже правил» — список владельцу и админу; раздел «Правила» и его журнал.
// Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const { applyChanges } = await import('../src/price.js');
const pp = await import('../src/prepay.js');
const { prepayPlan, prepayCheck, levelOf, rentalSeason, prepayRules, savePrepayRules, prepayText } = pp;
const reviews = await import('../src/prepayReviews.js');
const { bookingReport } = await import('../src/bookingExtras.js');
const { rulesLog } = await import('../src/rulesLog.js');
const kb = await import('../src/kb.js');
const { rulesRoute, rulesPrepayRoute, rulesBody } = await import('../src/companyRules.js');

const owner = { email: 'owner@test.local', name: 'Test Owner', role: 'owner' };
const manager = { email: 'manager@test.local', name: 'Test Manager', role: 'manager' };
const agent = { email: 'agent@test.local', name: 'Test Agent', role: 'agent' };
const investor = { email: 'investor@test.local', name: 'Test Investor', role: 'investor' };

// Сезоны «Прайса», как у компании: Пик (дек–фев), Высокий (мар–апр), Средний (ноя), Низкий (май–окт)
applyChanges({ seasons: [
  { name: 'Пик', sort: 0, periods: [{ from: '01.12', to: '28.02' }] },
  { name: 'Высокий', sort: 1, periods: [{ from: '01.03', to: '30.04' }] },
  { name: 'Средний', sort: 2, periods: [{ from: '01.11', to: '30.11' }] },
  { name: 'Низкий', sort: 3, periods: [{ from: '01.05', to: '31.10' }] }
] }, 'test');

const ids = () => Object.fromEntries(prepayRules().seasons.map((s) => [s.name, s.id]));

test('таблица по умолчанию — как утвердил владелец (низкий сезон — 7 дней)', () => {
  const rows = Object.fromEntries(prepayRules().seasons.map((s) => [s.name, s]));
  assert.equal(rows['Пик'].freeDays, 2);
  assert.deepEqual(rows['Пик'].steps, [{ kind: 'pct', value: 40 }, { kind: 'thb', value: 10000 }, { kind: 'none', value: 0 }]);
  assert.equal(rows['Высокий'].freeDays, 3);
  assert.equal(rows['Средний'].freeDays, 7);
  assert.deepEqual(rows['Средний'].steps, [{ kind: 'thb', value: 10000 }, { kind: 'none', value: 0 }]);
  assert.equal(rows['Низкий'].freeDays, 7);
  assert.deepEqual(rows['Низкий'].steps, [{ kind: 'thb', value: 10000 }, { kind: 'none', value: 0 }]);
});

test('сезон брони — где больше её дней; поровну — выше в «Прайсе»', () => {
  const rules = prepayRules();
  assert.equal(rentalSeason(rules, '2027-02-25', '2027-03-05').season.name, 'Высокий');
  assert.equal(rentalSeason(rules, '2027-02-27', '2027-03-02').season.name, 'Пик');
  assert.equal(rentalSeason(rules, '2026-12-28', '2027-01-03').season.name, 'Пик');
  assert.equal(rentalSeason(rules, '2027-01-10', '2027-01-19').days, 10);
});

test('пик, новый клиент: короткая — без предоплаты; дольше — ①40 %, ② 10 000 ฿ только если меньше ①', () => {
  assert.equal(prepayPlan({ from: '2027-01-10', to: '2027-01-11', total: 6000 }).why, 'short');
  // 30 000 ฿: ① 12 000, ② 10 000, ③ без предоплаты
  const big = prepayPlan({ from: '2027-01-10', to: '2027-01-19', total: 30000 });
  assert.equal(big.required, true);
  assert.equal(big.season.name, 'Пик');
  assert.deepEqual(big.steps.map((s) => s.amount), [12000, 10000, 0]);
  assert.equal(big.standard, 12000);
  assert.equal(big.floor, 10000);
  // 20 000 ฿: 40 % = 8 000 — 10 000 ฿ уже не уступка, её нет
  const mid = prepayPlan({ from: '2027-01-10', to: '2027-01-19', total: 20000 });
  assert.deepEqual(mid.steps.map((s) => s.amount), [8000, 0]);
  assert.equal(mid.floor, 8000);
  // Процент без суммы — сумма ступени неизвестна
  assert.equal(prepayPlan({ from: '2027-01-10', to: '2027-01-19' }).steps[0].amount, null);
});

test('низкий сезон: до 7 дней — без предоплаты; дольше — 10 000 ฿ (не больше суммы аренды)', () => {
  assert.equal(prepayPlan({ from: '2027-06-01', to: '2027-06-07', total: 7000 }).why, 'short');
  const p = prepayPlan({ from: '2027-06-01', to: '2027-06-10', total: 25000 });
  assert.equal(p.required, true);
  assert.equal(p.standard, 10000);
  assert.equal(prepayPlan({ from: '2027-06-01', to: '2027-06-10', total: 8000 }).standard, 8000);
});

test('уровень клиента: Свой — без, Постоянный — со ②, Проблемный — только ①', () => {
  assert.equal(levelOf(null), 'new');
  assert.equal(levelOf({ tags: [], regular: true }), 'regular');
  assert.equal(levelOf({ tags: ['vip'] }), 'regular');
  assert.equal(levelOf({ tags: ['own', 'problem'] }), 'own');
  assert.equal(levelOf({ tags: ['blacklist'], regular: true }), 'problem');
  const at = { from: '2027-01-10', to: '2027-01-19', total: 30000 };
  assert.equal(prepayPlan({ ...at, level: 'own' }).why, 'own');
  const reg = prepayPlan({ ...at, level: 'regular' });
  assert.equal(reg.standard, 10000);
  assert.equal(reg.start, 1);
  // Постоянному в низкий сезон ② — «без предоплаты»
  assert.equal(prepayPlan({ from: '2027-06-01', to: '2027-06-10', total: 25000, level: 'regular' }).why, 'level');
  const bad = prepayPlan({ ...at, level: 'problem' });
  assert.equal(bad.locked, true);
  assert.equal(prepayCheck(bad, 11000).under, true);
});

test('проверка: меньше стандарта — причина; ниже последней ступени или 0 — «ниже правил»', () => {
  const plan = prepayPlan({ from: '2027-01-10', to: '2027-01-19', total: 30000 });
  assert.deepEqual(prepayCheck(plan, 12000), { below: false, under: false, reasonNeeded: false });
  assert.deepEqual(prepayCheck(plan, 10000), { below: true, under: false, reasonNeeded: true });
  assert.deepEqual(prepayCheck(plan, 5000), { below: true, under: true, reasonNeeded: true });
  assert.equal(prepayCheck(plan, 0).under, true);
  // Короткая аренда — ничего не нужно
  assert.equal(prepayCheck(prepayPlan({ from: '2027-01-10', to: '2027-01-11', total: 6000 }), 0).reasonNeeded, false);
});

test('таблицу меняют с проверкой; изменение — в журнал «Правил», текст для бота — новый', () => {
  const id = ids();
  assert.throws(() => savePrepayRules(owner, { seasons: { [id['Пик']]: { freeDays: 3, steps: [{ kind: 'pct', value: 140 }] } } }), { code: 'bad_percent' });
  assert.throws(() => savePrepayRules(owner, { seasons: { [id['Пик']]: { freeDays: -1, steps: [] } } }), { code: 'bad_days' });
  savePrepayRules(owner, { seasons: { [id['Пик']]: { freeDays: 3, steps: [{ kind: 'pct', value: 30 }, { kind: 'none' }, { kind: 'thb', value: 5000 }] } } });
  const peak = prepayRules().seasons.find((s) => s.name === 'Пик');
  assert.equal(peak.freeDays, 3);
  // После «без предоплаты» ступеней нет
  assert.deepEqual(peak.steps, [{ kind: 'pct', value: 30 }, { kind: 'none', value: 0 }]);
  const last = rulesLog()[0];
  assert.equal(last.section, 'money');
  assert.equal(last.title, 'Предоплата брони');
  assert.match(last.what, /Пик: до 3 дн\./);
  assert.match(prepayText(), /Пик \(01\.12–28\.02\): аренда до 3 дн\. — без предоплаты; дольше — 30%/);
  // Вернуть как было
  savePrepayRules(owner, { seasons: { [id['Пик']]: { freeDays: 2, steps: [{ kind: 'pct', value: 40 }, { kind: 'thb', value: 10000 }, { kind: 'none' }] } } });
});

test('«ниже правил»: менеджер — в список, агент — ждёт решения; Ок и «Взять предоплату» — владелец или админ', async () => {
  db.raw.prepare(`INSERT INTO access_staff (name, email, telegram_id, whatsapp, role_id, active, created_at, updated_at) VALUES (?, ?, '', '', ?, 1, ?, ?)`)
    .run(manager.name, manager.email, 'manager', new Date().toISOString(), new Date().toISOString());
  const input = { opId: 501, plate: '0001', model: 'Test Bike', client: 'Test Client', from: '2027-01-10', to: '2027-01-19', total: 30000,
    season: 'Пик', level: 'new', standard: 12000, floor: 10000, paid: 0, reason: 'Торг', comment: null };
  const r1 = reviews.recordPrepayReview(input, manager);
  assert.equal(r1.state, 'open');
  const r2 = reviews.recordPrepayReview({ ...input, opId: 502 }, agent);
  assert.equal(r2.state, 'ask');
  const rows = reviews.prepayProblems('ru');
  assert.deepEqual(rows.map((r) => r.code).sort(), ['prepay_ask', 'prepay_low']);
  assert.ok(rows.every((r) => r.category === 'sales' && r.target.tab === 'finance'));
  assert.match(rows.find((r) => r.code === 'prepay_low').detail, /по правилам 12[\s ]000 ฿, взяли 0 ฿/);

  await assert.rejects(reviews.reviewPrepay(r1.id, 'ok', manager), { code: 'owner_or_admin_only' });
  const ok = await reviews.reviewPrepay(r1.id, 'ok', owner);
  assert.equal(ok.state, 'ok');
  assert.equal(ok.reviewBy, 'Test Owner');
  await assert.rejects(reviews.reviewPrepay(r1.id, 'ok', owner), { code: 'already_reviewed' });

  await assert.rejects(reviews.reviewPrepay(r2.id, 'take', owner, { thb: '' }), { code: 'bad_amount' });
  const take = await reviews.reviewPrepay(r2.id, 'take', owner, { thb: '10 000', note: 'call the client' });
  assert.equal(take.takeThb, 10000);
  const task = db.raw.prepare('SELECT * FROM internal_requests WHERE id = ?').get(take.takeTask);
  assert.match(task.title, /Взять предоплату 10[\s ]000 ฿ — бронь #502/);
  assert.equal(reviews.prepayReviewList().length, 0);
  assert.equal(reviews.prepayReviewsBetween('2000-01-01', '2100-01-01').length, 2);
});

test('отменили бронь — запись «ниже правил» снимается', () => {
  const r = reviews.recordPrepayReview({ opId: 503, standard: 12000, floor: 10000, paid: 0 }, manager);
  assert.equal(reviews.prepayReviewList().some((x) => x.id === r.id), true);
  reviews.dropPrepayReview(503);
  assert.equal(reviews.prepayReviewList().some((x) => x.id === r.id), false);
  assert.equal(reviews.prepayReviewOf(503).state, 'dropped');
  assert.equal(reviews.prepayReviewsBetween('2000-01-01', '2100-01-01').some((x) => x.opId === 503), false);
});

test('отчёт брони в группу: предоплата не возвращается; меньше правил — с причиной', () => {
  const base = { vehicle: 'Test Bike', plate: '0001', from: '2027-01-10', to: '2027-01-19', clientName: 'Test Client', clientPhone: '+10000000000', manager: 'Test Manager' };
  const paid = bookingReport({ ...base, form: { total: '30000', deposit: '0', clientPay: 'cash' }, prepaid: 10000, prepaidMethod: 'cash',
    prepay: { required: true, standard: 12000, paid: 10000, below: true, reason: 'haggle' } });
  assert.match(paid, /Booking payment received: 10,000 thb \(cash\)\. Non-refundable\./);
  assert.match(paid, /By the rules: 12,000 thb — less because: negotiated/);
  const none = bookingReport({ ...base, form: { total: '30000', deposit: '0', clientPay: 'cash' }, prepaid: 0,
    prepay: { required: true, standard: 12000, paid: 0, below: true, reason: 'regular' } });
  assert.match(none, /No booking payment — regular customer\.\nBy the rules: 12,000 thb/);
});

test('«Правила»: читают все, кроме инвестора; меняют владелец и админ', async () => {
  const res = () => { const r = { status: 0, body: null }; r.writeHead = (s) => { r.status = s; return r; }; r.setHeader = () => {}; r.end = (b) => { r.body = b ? JSON.parse(String(b)) : null; }; return r; };
  const post = (body) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers: { 'content-type': 'application/json' } });
  const a = res();
  await rulesRoute(agent, {}, a);
  assert.equal(a.status, 200);
  assert.equal(a.body.canEdit, false);
  assert.ok(a.body.prepay.seasons.length === 4);
  await assert.rejects(rulesRoute(investor, {}, res()), { status: 403 });
  await assert.rejects(rulesPrepayRoute(manager, post({ seasons: {} }), res()), { status: 403 });
  const o = res();
  await rulesPrepayRoute(owner, post({ seasons: {} }), o);
  assert.equal(o.status, 200);
  assert.equal(o.body.canEdit, true);
  assert.equal(rulesBody(owner).items.some((x) => x.key === 'prepay_terms'), true);
});

test('пункт «Предоплата брони» — системный: не удаляется, есть для бота, сайта и перевод', () => {
  const item = kb.kbByKey('prepay_terms');
  assert.ok(item);
  assert.equal(item.section, 'money');
  assert.throws(() => kb.kbDelete(item.id, owner), { code: 'kb_system' });
  assert.match(kb.kbKeyText('prepay_terms', 'en').body, /non-refundable/);
});

test('«Выше / ниже» — только среди пунктов своего раздела', async () => {
  await kb.kbSave(owner, { title: 'Test rent A', body: 'a', section: 'rent', forClient: true });
  const m = await kb.kbSave(owner, { title: 'Test money M', body: 'm', section: 'money', forClient: true });
  const b = await kb.kbSave(owner, { title: 'Test rent B', body: 'b', section: 'rent', forClient: true });
  const idOf = (x) => x.id ?? x.item?.id;
  const order = () => kb.kbList().map((x) => x.title).filter((t) => /^Test (rent|money)/.test(t));
  assert.deepEqual(order(), ['Test rent A', 'Test money M', 'Test rent B']);
  kb.kbMove(idOf(b), -1);
  // B встал над A, «Деньги» между ними не мешают
  assert.deepEqual(order(), ['Test rent B', 'Test money M', 'Test rent A']);
  kb.kbMove(idOf(m), 1);
  assert.deepEqual(order(), ['Test rent B', 'Test money M', 'Test rent A']);
});
