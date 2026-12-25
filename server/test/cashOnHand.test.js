// Наличные «на руках»: деньги — на том, кто назван в отчёте, а не на авторе; бухгалтер внесла — у сотрудника
// их больше нет; планы («забрать»), переводы и повторы — не деньги. Вопрос «сдали?» — на следующий день после
// 16:00 с отметкой @, ответы словами и номерами, потом один вопрос бухгалтеру. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const access = await import('../src/access.js');
// Первым — модуль верхнего уровня: у денег кольцо импортов
await import('../src/staffPortal.js');
const hand = await import('../src/cashOnHand.js');
const ask = await import('../src/cashAsk.js');
const gf = await import('../src/groupFinance.js');

const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
const T = (day, hm = '10:00') => Date.parse(`${day}T${hm}:00+07:00`);
const at = (day, hm) => new Date(T(day, hm)).toISOString();
const RATES = { THB: 1, USD: 33, EUR: 36 };
db.setSetting('fx_rates', JSON.stringify({ fetchedAt: new Date().toISOString(), rates: RATES }));

const add = (name, roleId, whatsapp) => access.saveStaff({ name, email: `${name.toLowerCase().replace(/\W+/g, '')}@test.dev`, roleId, active: true, whatsapp }, 'admin@test', { isAdminEmail: () => false });
const MAN = '66800000021';
const COU = '66800000022';
const SEC = '66800000023';
add('Mango Test', 'manager', MAN);
add('Bamboo', 'courier', COU);
add('Sesame', 'manager', SEC);
add('Pepper', 'finance', '66800000024');
const DESK = 'pepper@test.dev';

/** Отчёт группы; money — [[ключ, текст]] */
function report(id, kind, ts, plate, money, { text = '', author = MAN, from = null } = {}) {
  const fields = { ...(from ? { from } : {}), money: money.map(([key, t]) => ({ key, text: t, cash: /cash/i.test(t) })) };
  const data = { fields, plates: plate ? [{ plate, model: 'Test Scooter' }] : [] };
  run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data) VALUES (?, 'test', ?, ?, 'WA name', ?, ?, 'parsed', ?)",
    id, ts, author, text || money.map((m) => m[1]).join('\n'), kind, JSON.stringify(data));
}
const move = (ts, thb, plate, category, { dir = 'in', by = DESK, method = 'cash', kind = 'income' } = {}) => Number(run(`INSERT INTO cash_moves (at, dir, kind, category, amount, currency, thb, method, plate, note, by_email, by_name)
  VALUES (?, ?, ?, ?, ?, 'THB', ?, ?, ?, NULL, ?, 'x')`, ts, dir, kind, category, thb, thb, method, plate, by).lastInsertRowid);
const now = () => { hand.invalidateCash(); return hand.cashOnHand(RATES); };
const left = (id) => now().items.find((x) => x.id === id) || null;

test('пока бухгалтер не ведёт отчёт в портале — считаем как раньше', () => {
  assert.equal(hand.cashSince(), null);
  assert.equal(hand.cashOnHand(RATES), null);
  assert.equal(gf.ledgerSnapshot().ready, false);
  run("INSERT INTO fin_daily (day, data, at, created_at) VALUES ('2026-12-08', '{}', ?, ?)", at('2026-12-08'), at('2026-12-08'));
  run("INSERT INTO fin_daily (day, data, at, created_at) VALUES ('2026-12-10', ?, ?, ?)", JSON.stringify({ auto: true }), at('2026-12-10'), at('2026-12-10'));
  assert.equal(hand.cashSince(), at('2026-12-10', '00:00'));
});

test('деньги — на том, кто назван в отчёте, а не на авторе; номер — в имя', () => {
  report('h1', 'issue', at('2026-12-11', '14:00'), '8401', [['rent', 'Rent: 6 000 THB'], ['deposit', 'Deposit: 3 000 THB'], ['received', `Received: 9 000 THB in cash by @${COU}`]]);
  const x = left('h1');
  assert.equal(x.name, 'Bamboo');
  assert.equal(x.left, 9000);
  assert.equal(x.dep, 3000);
  assert.equal(x.author, 'Mango Test');
  // Наружу — без телефонов
  assert.doesNotMatch(JSON.stringify(hand.itemView(x)), /66800000/);
});

test('кто принял, не указано: отчёт менеджера — «не указано», отчёт курьера — на нём', () => {
  report('h2', 'issue', at('2026-12-11', '15:00'), '8402', [['rent', 'Rent: 4 000 THB'], ['received', 'Received: 4 000 THB cash']]);
  report('h3', 'issue', at('2026-12-11', '16:00'), '8403', [['rent', 'Rent: 2 500 THB'], ['received', 'Received: 2 500 THB cash']], { author: COU });
  assert.equal(left('h2').name, hand.UNKNOWN_HOLDER);
  assert.equal(left('h3').name, 'Bamboo');
});

test('бухгалтер внесла — у сотрудника этих денег нет; часть — остаётся остаток; прошлый день — как было', () => {
  move(at('2026-12-12', '11:00'), 6000, '8401', 'rent');
  assert.equal(left('h1').left, 3000);
  move(at('2026-12-12', '11:05'), 3000, '8401', 'deposit');
  assert.equal(left('h1'), null);
  // На конец 11 декабря деньги ещё были у курьера
  hand.invalidateCash();
  const was = hand.cashOnHand(RATES, T('2026-12-12', '00:00')).items.find((x) => x.id === 'h1');
  assert.deepEqual([was.left, was.dep], [9000, 3000]);
});

test('задание «забрать», перевод, «не учитывать» и повтор отчёта — не наличные', () => {
  report('h4', 'pickup_task', at('2026-12-12', '09:00'), '8404', [['to_receive', 'To receive: 7 000 THB cash']]);
  report('h5', 'issue', at('2026-12-12', '10:00'), '8405', [['rent', 'Rent: 7 000 THB'], ['received', 'Received: 7 000 THB transfer']]);
  report('h6', 'booking', at('2026-12-12', '10:30'), '8406', [['booking_received', 'Booking received: 3 000 THB']]);
  for (const id of ['h4', 'h5', 'h6']) assert.equal(left(id), null, id);
  assert.equal(hand.cashBook(RATES, hand.cashSince()).skipped.get('h4'), 'plan');
});

test('приняли в офисе или бухгалтер сама — «в офисе», а не на сотруднике; деньги у владельца не считаем', () => {
  report('h7', 'issue', at('2026-12-12', '12:00'), '8407', [['rent', 'Rent: 5 500 THB'], ['received', 'Received: 5 500 THB cash in office']]);
  assert.equal(left('h7').name, hand.OFFICE_HOLDER);
  assert.equal(hand.itemView(left('h7')).type, 'office');
});

test('касса: офис — отчёт бухгалтера, у сотрудников — только несданное', () => {
  const s = gf.ledgerSnapshot();
  assert.equal(s.ready, true);
  const n = now();
  assert.equal(s.staff.reduce((x, p) => x + p.thb, 0), n.total);
  assert.equal(s.totals.op + s.totals.dep, s.op + s.dep + n.total);
  // До первого отчёта в портале у сотрудников ничего не числим
  assert.ok(!gf.ledgerAt(at('2026-12-10', '00:00'))?.total);
});

test('разбор ответа: номера, «all», имя, @, «ещё у меня», «не получал»', () => {
  const staff = access.activeStaff();
  const d = { name: 'Bamboo', unknown: false, items: [{ n: 1 }, { n: 2 }] };
  const read = (t, dd = d, author = 'Bamboo') => Object.fromEntries(ask.readAnswer(t, dd, author, staff));
  assert.deepEqual(read('1 given, 2 still with me'), { 1: { a: 'given' }, 2: { a: 'with_me' } });
  assert.deepEqual(read('1 and 2 given'), { 1: { a: 'given' }, 2: { a: 'given' } });
  assert.deepEqual(read('all given'), { 1: { a: 'given' }, 2: { a: 'given' } });
  assert.deepEqual(read('1. I have already given it to Pepper'), { 1: { a: 'given' } });
  assert.deepEqual(read('not given yet'), { 1: { a: 'with_me' }, 2: { a: 'with_me' } });
  assert.deepEqual(read('no, will give tomorrow'), { 1: { a: 'with_me' }, 2: { a: 'with_me' } });
  assert.deepEqual(read('2 not received'), { 2: { a: 'not_received' } });
  assert.deepEqual(read('1 Mango Test has it'), { 1: { holder: 'Mango Test' } });
  assert.deepEqual(read(`2 @${SEC}`), { 2: { holder: 'Sesame' } });
  assert.deepEqual(read('сдал всё'), { 1: { a: 'given' }, 2: { a: 'given' } });
  assert.deepEqual(read('1 не сдал, 2 отдал бухгалтеру'), { 1: { a: 'with_me' }, 2: { a: 'given' } });
  assert.deepEqual(read('which car?'), {});
  // «Кто взял?»
  const who = { name: 'Mango Test', unknown: true, items: [{ n: 1 }] };
  assert.deepEqual(read('me', who, 'Mango Test'), { 1: { holder: 'Mango Test', a: 'with_me' } });
  assert.deepEqual(read('Bamboo', who, 'Mango Test'), { 1: { holder: 'Bamboo' } });
  assert.deepEqual(read('given to the accountant', who, 'Mango Test'), { 1: { a: 'given' } });
  assert.deepEqual(read('ok', who, 'Mango Test'), {});
  // Бухгалтер
  const acc = (t) => Object.fromEntries(ask.readAcc(t, d));
  assert.deepEqual(acc('1 ยังไม่ได้รับ 2 ได้รับแล้ว'), { 1: 'no', 2: 'yes' });
  assert.deepEqual(acc('ได้รับแล้วค่ะ'), { 1: 'yes', 2: 'yes' });
});

/** Обход с подменённой отправкой: что ушло и куда */
let sentN = 0;
async function pass(when, { free = true, work = true } = {}) {
  const out = [];
  const side = (group) => ({ work, free, post: async (text, quoted, tag) => { const id = `out${++sentN}`; out.push({ group, id, text, quoted: quoted?.id || null, tag: tag?.id || null }); return id; } });
  hand.invalidateCash();
  await ask.followCash({ work: side('work'), fin: side('fin'), accTag: () => ({ id: '66800000024', at: '66800000024' }) }, when);
  return out;
}
const reply = (quoted, text, ts, author) => run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, quoted_id) VALUES (?, 'test', ?, ?, 'WA', ?, 'note', 'parsed', ?)", `rep${++sentN}`, ts, author, text, quoted);

test('вопрос — на следующий день после 16:00, с @, одно сообщение на человека; внесла — вопрос закрыт', async () => {
  run("UPDATE wa_messages SET status = 'ignored'");
  report('q1', 'issue', at('2026-12-15', '14:00'), '8411', [['rent', 'Rent: 6 000 THB'], ['received', `Received: 6 000 THB in cash by @${COU}`]]);
  report('q2', 'issue', at('2026-12-15', '15:00'), '8412', [['rent', 'Rent: 3 300 THB'], ['received', `Received: 3 300 THB in cash by @${COU}`]]);
  report('q3', 'issue', at('2026-12-15', '15:30'), '8413', [['rent', 'Rent: 700 THB'], ['received', `Received: 700 THB in cash by @${COU}`]]);
  // Бухгалтер ещё не работала с кассой — не спрашиваем
  assert.deepEqual(await pass(T('2026-12-16', '16:30')), []);
  move(at('2026-12-16', '12:00'), 900, '8499', 'fuel');
  assert.deepEqual(await pass(T('2026-12-16', '15:00')), []);
  assert.deepEqual(await pass(T('2026-12-16', '16:30'), { free: false }), []);
  assert.deepEqual(await pass(T('2026-12-16', '20:30'), { work: false }), []);
  const [m, ...rest] = await pass(T('2026-12-16', '16:30'));
  assert.equal(rest.length, 0);
  assert.equal(m.group, 'work');
  assert.equal(m.tag, COU);
  assert.match(m.text, /1\. Test Scooter #8411, rent · 15\.12 — 6,000 THB\n2\. Test Scooter #8412/);
  // Мелочь — только в списке
  assert.doesNotMatch(m.text, /8413/);
  assert.match(m.text, /\[portal #cash\d+\]/);
  assert.equal(left('q1').said.askedAt, at('2026-12-16', '16:30'));
  assert.equal(left('q3').left, 700);
  // Второй раз сразу не спрашиваем
  assert.deepEqual(await pass(T('2026-12-16', '18:40')), []);
  // Бухгалтер внесла первую сумму, про вторую ответили «сдал»
  move(at('2026-12-16', '18:45'), 6000, '8411', 'rent');
  reply(m.id, '2 given', at('2026-12-16', '18:50'), COU);
  assert.deepEqual(await pass(T('2026-12-16', '18:55')), []);
  assert.equal(left('q1'), null);
  assert.equal(left('q2').said.state, 'given');
  assert.equal(left('q2').left, 3300, 'слово «сдал» долг не закрывает');
});

test('сказал «сдал», а записи нет — вопрос бухгалтеру; не получала — ещё один вопрос сотруднику', async () => {
  const [m] = await pass(T('2026-12-17', '12:00'));
  assert.equal(m.group, 'fin');
  assert.match(m.text, /8412.*3,300 THB · Bamboo/);
  const said = [];
  assert.equal(await ask.cashFinReply(m.id, 'ยังไม่ได้รับค่ะ', async (t) => said.push(t), T('2026-12-17', '12:30')), true);
  assert.equal(said.length, 1);
  assert.equal(await ask.cashFinReply('чужое', 'ได้รับแล้ว', async () => {}), false);
  assert.equal(left('q2').said.acc, 'no');
  const [again] = await pass(T('2026-12-17', '14:30'));
  assert.equal(again.group, 'work');
  assert.match(again.text, /the accountant has not received it/);
  // Повторный вопрос напоминаем один раз
  const [ping] = await pass(T('2026-12-18', '12:10'));
  assert.equal(ping.quoted, again.id);
  assert.match(ping.text, /Reminder 1\/1/);
  assert.deepEqual(await pass(T('2026-12-19', '12:10')), []);
  assert.deepEqual(await pass(T('2026-12-20', '12:10')), []);
});

test('кто принял, не указано — спрашиваем автора; назвали другого — деньги и вопрос переходят к нему', async () => {
  report('q4', 'issue', at('2026-12-20', '14:00'), '8414', [['rent', 'Rent: 4 400 THB'], ['received', 'Received: 4 400 THB cash']]);
  move(at('2026-12-21', '12:00'), 900, '8499', 'fuel');
  const [m] = await pass(T('2026-12-21', '16:30'));
  assert.equal(m.tag, MAN);
  assert.match(m.text, /does not say who took it/);
  reply(m.id, 'hmm', at('2026-12-21', '16:40'), MAN);
  const [hint] = await pass(T('2026-12-21', '16:45'), { free: false });
  assert.match(hint.text, /didn't get it/);
  reply(hint.id, `@${SEC}`, at('2026-12-21', '16:50'), MAN);
  const [next] = await pass(T('2026-12-21', '18:50'));
  assert.equal(left('q4').name, 'Sesame');
  assert.equal(next.tag, SEC);
  assert.match(next.text, /Cash you took/);
  // «Ещё у меня» — снова через два дня после ответа, не раньше
  reply(next.id, 'still with me', at('2026-12-21', '18:55'), SEC);
  assert.deepEqual(await pass(T('2026-12-22', '12:30')), []);
  assert.equal(left('q4').said.state, 'with_me');
  const [later] = await pass(T('2026-12-23', '12:30'));
  assert.equal(later.tag, SEC);
  assert.deepEqual(await pass(T('2026-12-23', '14:40')), []);
});

test('деньги старше двух недель не спрашиваем', () => {
  hand.invalidateCash();
  assert.deepEqual(ask.newAsks(T('2027-01-20', '16:30'), RATES), []);
});

test('ответ бухгалтера, пришедший во время отправки напоминания, не теряется', async () => {
  run("UPDATE wa_messages SET status = 'ignored'");
  report('r1', 'issue', at('2026-12-24', '14:00'), '8421', [['rent', 'Rent: 5 200 THB'], ['received', 'Received: 5 200 THB cash in office']]);
  move(at('2026-12-25', '12:00'), 900, '8499', 'fuel');
  const [m] = await pass(T('2026-12-25', '16:30'));
  assert.equal(m.group, 'fin');
  assert.match(m.text, /8421.*รับที่ออฟฟิศ/);
  hand.invalidateCash();
  const fin = { work: true, free: true, post: async () => { await ask.cashFinReply(m.id, 'ยังไม่ได้รับ', async () => {}, T('2026-12-26', '12:30')); return 'ping1'; } };
  assert.deepEqual(await ask.followCash({ work: null, fin }, T('2026-12-26', '12:30')), { work: 0, fin: 1 });
  assert.equal(left('r1').said.acc, 'no');
});

test('список на экране: люди по сумме, машина, день, ответ; имена — без разметки', () => {
  const window = {};
  vm.runInNewContext(fs.readFileSync(new URL('../../web/staff/cashhand.js', import.meta.url), 'utf8'), { window });
  const opts = { esc: (x) => String(x).replace(/</g, '&lt;'), tr: (x, p = {}) => x.replace(/\{(\w+)\}/g, (_, k) => p[k]), money: (n) => `${n} ฿`, since: '2026-12-09' };
  const item = (o) => ({ id: 'x', day: '2026-12-20', name: 'Bamboo', thb: 3000, left: 3000, cur: [], plate: '8401', model: 'Test', kind: 'issue', type: 'staff', said: null, ...o });
  const text = window.CashHand.render([
    item({ left: 1000, said: { state: 'given', acc: 'no' } }), item({ said: { state: 'with_me' } }), item({ name: '<b>Mango', left: 9000, thb: 9000, said: { askedAt: 'x' } })
  ], opts).replace(/\s+/g, ' ');
  assert.ok(text.indexOf('&lt;b>Mango') < text.indexOf('Bamboo'));
  assert.match(text, /4000 ฿.*выдача 20\.12 · из 3000 ฿.*бухгалтер их не получала.*1000 ฿.*ответ: деньги ещё у себя/);
  assert.match(text, /спросили в группе, ответа нет/);
  assert.match(text, /Считаем с 09\.12\./);
  assert.match(window.CashHand.render([], opts), /Все наличные сданы/);
});
