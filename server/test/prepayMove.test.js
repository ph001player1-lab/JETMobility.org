// Клиента перенесли на другую машину (решение 22.12, случай 3961 → 1891): менеджер прислал новый отчёт о брони
// с той же предоплатой. Деньги — один раз, в батах из самого отчёта; бронь по первому отчёту Аналитик снимает сам
// («перенесена на #…»). Два отчёта подряд с той же оплатой — может, две машины: деньги оба раза, Аналитик спрашивает.
// Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const journal = await import('../src/journal/journal.js');
const fin = await import('../src/finance.js');
const an = await import('../src/analyst.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet, getPortalSnapshot } = await import('../src/fleet.js');
const { invalidateStatuses, addStatusEvent } = await import('../src/vehicleStatus.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { resetProblemsCache } = await import('../src/dashboard.js');
const { bangkokDay } = await import('../src/util.js');

const admin = { email: 'admin463@test.dev', name: 'Test Admin', role: 'admin' };
const HOUR = 3600e3;
const DAY = 24 * HOUR;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const dayIso = (offset) => bangkokDay(now + offset * DAY);
const dmy = (d) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(2, 4)}`;
const RATES = { THB: 1, RUB: 0.4127, USD: 32.5, EUR: 36 };
db.setSetting('analyst.dry', '0');
_setWsSnapshot({ updatedAt: iso(now), windowFrom: iso(now - 20 * DAY), windowTo: iso(now + 40 * DAY), cars: [] });

const fresh = () => { invalidateStatuses(); invalidateFleet(); resetProblemsCache(); fin.resetPrepayRepeats(); };
const car = (plate) => {
  saveVehicle({ plate, type: 'car', brand: 'Test', model: `Car ${plate}`, clientModel: `Test Car ${plate}` }, admin.email);
  fresh();
};
let n = 0;
const say = (text, ms) => {
  const id = `T463_${++n}`;
  journal.storeMessage({ id, source: 'live', ts: iso(ms), author: '66800000463', authorName: 'Test Manager', text, mediaCount: 0 });
  return id;
};
const rowOf = (id) => db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(id);
const snapOf = async (plate) => { fresh(); return (await getPortalSnapshot()).cars.find((c) => c.plate === plate); };

/** Отчёт о брони как у менеджеров: аренда и доставка в батах и рублях, итог — только в рублях */
const report = (plate, phone, from, to) => `Booking & delivery
Test Car #${plate}

From: ${dmy(from)}
To: ${dmy(to)}
28 days

Rent: 38,920 thb/ 107,420 rub
Delivery: 500 thb/ 1,380 rub
Deposit: 15,000 thb/ 500 usd/ 400 euro

Total: 108,800 rub (transferred to the office)

Left amount: deposit (500 usd/ 400 euro)

Contact
${phone}`;

test('итог только в рублях, а в строках есть баты: доход — баты из отчёта (39 420), а не рубли по курсу', () => {
  const id = say(report('7461', '+7 900 000-46-01', dayIso(40), dayIso(60)), now - 30 * DAY);
  const m = fin.moneyOf(rowOf(id), RATES);
  assert.equal(m.moneyIn, 39420);
  // Опечатка в валюте строки («107,420 run» — как в отчёте 3961): баты строк близки к итогу по курсу — тоже баты
  const typo = say(report('7461', '+7 900 000-46-03', dayIso(40), dayIso(60)).replace('107,420 rub', '107,420 run').replace(/Deposit:[^\n]*\n/, ''), now - 30 * DAY);
  assert.equal(fin.moneyOf(rowOf(typo), RATES).moneyIn, 39420);
  // Оплатили часть (80 000 ₽ из 108 800): сумма × курс самого отчёта, а не баты всей брони
  const part = say(report('7461', '+7 900 000-46-04', dayIso(40), dayIso(60)).replace('108,800 rub', '80,000 rub'), now - 30 * DAY);
  assert.equal(fin.moneyOf(rowOf(part), RATES).moneyIn, Math.round(80000 * 39420 / 108800));
  // Итог не сходится со строками — по курсу отчёта (5 000 ฿ за 13 800 ₽)
  const id2 = say('Booking & delivery\nTest Car #7461\nFrom: 01.03.27\nTo: 05.03.27\nRent: 5,000 thb/ 13,800 rub\nTotal: 20,000 rub (transferred)\nContact\n+7 900 000-46-02', now - 30 * DAY);
  assert.equal(fin.moneyOf(rowOf(id2), RATES).moneyIn, Math.round(20000 * 5000 / 13800));
  // Курс отчёта дальше 30% от курса дня (опечатка в строке) — не верим, по курсу дня, как раньше
  const odd = say('Booking & delivery\nTest Car #7461\nFrom: 01.03.27\nTo: 05.03.27\nRent: 50,000 thb/ 13,800 rub\nTotal: 20,000 rub (transferred)\nContact\n+7 900 000-46-05', now - 30 * DAY);
  assert.equal(fin.moneyOf(rowOf(odd), RATES).moneyIn, Math.round(20000 * RATES.RUB));
});

test('клиента перенесли: новый отчёт через дни с той же оплатой на другой машине — деньги один раз, бронь на первой машине снята', async () => {
  car('7462');
  car('7463');
  const from = dayIso(3);
  const to = dayIso(30);
  const first = say(report('7462', '+7 900 000-46-11', from, to), now - 5 * DAY);
  const second = say(report('7463', '+7 900 000-46-11', from, to), now - 2 * HOUR);
  fresh();
  assert.equal(fin.prepayRepeatOf(second), first);
  assert.equal(fin.prepayRepeatOf(first), null);
  assert.equal(fin.moneyOf(rowOf(first), RATES).moneyIn, 39420, 'первый отчёт — в доходе');
  const m2 = fin.moneyOf(rowOf(second), RATES);
  assert.equal(m2.moneyIn, 0, 'повтор — не второй раз');
  assert.equal(m2.prepaid, 0);
  assert.equal(m2.prepayRepeatOf, first);

  assert.ok((await snapOf('7462')).plan.some((p) => p.kind === 'reserve' && p.src === 'group'), 'бронь на первой машине есть');
  await an.scanAnalyst(now);
  const a = db.raw.prepare("SELECT * FROM analyst_actions WHERE target = 'car:7462' AND rule = 'booking_moved'").get();
  assert.ok(a, 'Аналитик снял бронь сам');
  assert.equal(a.state, 'applied');
  const cancel = db.raw.prepare("SELECT comment FROM booking_cancels WHERE plate_key = '7462'").get();
  assert.match(cancel.comment, /перенесена на #7463/);
  assert.ok(!(await snapOf('7462')).plan.some((p) => p.kind === 'reserve' && p.src === 'group'), 'бронь снята');
  assert.ok((await snapOf('7463')).plan.some((p) => p.kind === 'reserve' && p.src === 'group'), 'новая бронь в силе');
  // Второй проход ничего не повторяет
  await an.scanAnalyst(now);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM analyst_actions WHERE target = 'car:7462' AND rule = 'booking_moved'").get().n, 1);
  // Владелец отменил снятие брони — значит, не перенос: бронь вернулась, предоплата второго отчёта снова в доходе
  an.undoAction(a.id, admin);
  fresh();
  assert.ok((await snapOf('7462')).plan.some((p) => p.kind === 'reserve' && p.src === 'group'), 'бронь вернулась');
  assert.equal(fin.prepayRepeatOf(second), null);
  assert.equal(fin.moneyOf(rowOf(second), RATES).moneyIn, 39420);
});

test('два отчёта подряд с той же оплатой — может, две машины: деньги оба раза, Аналитик спрашивает, а не снимает', async () => {
  car('7464');
  car('7465');
  const from = dayIso(5);
  const to = dayIso(20);
  const first = say(report('7464', '+7 900 000-46-21', from, to), now - 3 * HOUR);
  const second = say(report('7465', '+7 900 000-46-21', from, to), now - 3 * HOUR + 10 * 60e3);
  fresh();
  assert.equal(fin.prepayRepeatOf(second), null, 'не повтор, пока не ясно');
  assert.equal(fin.moneyOf(rowOf(second), RATES).moneyIn, 39420);
  await an.scanAnalyst(now);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM analyst_actions WHERE target = 'car:7464' AND rule = 'booking_moved'").get().n, 0);
  const h = db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE target = 'car:7464' AND rule = 'booking_moved'").get();
  assert.ok(h, 'вопрос «перенесли или две машины?»');
  const d = JSON.parse(h.data);
  assert.equal(d.case, 'moved');
  assert.equal(d.why, 'repeat');
  // Ответ «перенесли» снимает бронь — тогда и деньги второго отчёта уходят как повтор
  await an.decideHypothesis(h.id, 'moved', admin, '');
  fresh();
  assert.ok(db.raw.prepare("SELECT 1 FROM booking_cancels WHERE plate_key = '7464'").get());
  assert.equal(fin.prepayRepeatOf(second), first);
  assert.equal(fin.moneyOf(rowOf(second), RATES).moneyIn, 0);
});

test('первую бронь отменили не переносом (клиент отказался) — вторая бронь своя, её деньги остаются', async () => {
  car('7471');
  car('7472');
  const from = dayIso(5);
  const to = dayIso(20);
  const first = say(report('7471', '+7 900 000-46-61', from, to), now - 3 * HOUR);
  const second = say(report('7472', '+7 900 000-46-61', from, to), now - 3 * HOUR + 10 * 60e3);
  db.raw.prepare(`INSERT INTO booking_cancels (ref_key, plate_key, reason, comment, by_email, by_name, at)
    VALUES (?, '7471', 'client', 'Клиент отказался от первой машины', ?, ?, ?)`).run(`group:${first}:7471`, admin.email, admin.name, iso(now));
  fresh();
  assert.equal(fin.prepayRepeatOf(second), null);
  assert.equal(fin.moneyOf(rowOf(second), RATES).moneyIn, 39420);
});

test('бронь из «＋ Операция» склеилась повтором под отчёт группы — Аналитик сам не снимает, спрашивает', async () => {
  car('7473');
  car('7474');
  const from = dayIso(4);
  const to = dayIso(25);
  const first = say(report('7473', '+7 900 000-46-71', from, to), now - 5 * DAY);
  // Та же бронь, внесённая в портале через «＋ Операция» (договор с суммой) — склеится с отчётом как повтор
  addStatusEvent({ plate: '7473' }, { kind: 'reserve', from, to, clientName: 'Test Client', clientPhone: '+7 900 000-46-71', opId: 999001 }, admin, now - 4 * DAY);
  const second = say(report('7474', '+7 900 000-46-71', from, to), now - 2 * HOUR);
  fresh();
  assert.equal(fin.prepayRepeatOf(second), first);
  const booking = (await snapOf('7473')).plan.find((p) => p.kind === 'reserve' && p.src === 'group');
  assert.ok(booking?.dups?.some((x) => x.opId), 'бронь портала — повтор отчёта, с номером операции');
  await an.scanAnalyst(now);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM analyst_actions WHERE target = 'car:7473' AND rule = 'booking_moved'").get().n, 0, 'сам не снимает');
  assert.ok(db.raw.prepare("SELECT 1 FROM analyst_hypotheses WHERE target = 'car:7473' AND rule = 'booking_moved'").get(), 'спрашивает');
});

test('брони подряд (сроки не пересекаются) с той же предоплатой — две брони, деньги оба раза', () => {
  say(report('7466', '+7 900 000-46-41', dayIso(30), dayIso(43)), now - 12 * DAY);
  const b = say(report('7467', '+7 900 000-46-41', dayIso(44), dayIso(57)), now - 2 * DAY);
  fresh();
  assert.equal(fin.prepayRepeatOf(b), null);
  assert.equal(fin.moneyOf(rowOf(b), RATES).moneyIn, 39420);
  // А перенос второй брони на третью машину — повтор второй, не первой
  const c = say(report('7468', '+7 900 000-46-41', dayIso(44), dayIso(57)), now - 1 * DAY);
  fresh();
  assert.equal(fin.prepayRepeatOf(c), b);
});

test('повтор через дни, но с другой даты начала — Аналитик спрашивает, а не снимает сам', async () => {
  car('7469');
  car('7470');
  const first = say(report('7469', '+7 900 000-46-51', dayIso(6), dayIso(20)), now - 4 * DAY);
  const second = say(report('7470', '+7 900 000-46-51', dayIso(9), dayIso(20)), now - 1 * DAY);
  fresh();
  assert.equal(fin.prepayRepeatOf(second), first, 'сроки пересекаются — та же предоплата, в доход один раз');
  await an.scanAnalyst(now);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM analyst_actions WHERE target = 'car:7469' AND rule = 'booking_moved'").get().n, 0);
  const h = db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE target = 'car:7469' AND rule = 'booking_moved'").get();
  assert.ok(h, 'вопрос в группу');
  // Ответ «клиенту нужны обе машины» — две брони: вторая предоплата снова в доходе, бронь на 7469 остаётся
  await an.decideHypothesis(h.id, 'two', admin, '');
  fresh();
  assert.equal(fin.prepayRepeatOf(second), null);
  assert.equal(fin.moneyOf(rowOf(second), RATES).moneyIn, 39420);
  assert.ok(!db.raw.prepare("SELECT 1 FROM booking_cancels WHERE plate_key = '7469'").get());
});

test('другой клиент или другая сумма — не повтор', () => {
  const a = say(report('7462', '+7 900 000-46-31', dayIso(50), dayIso(55)), now - 6 * DAY);
  const b = say(report('7463', '+7 900 000-46-32', dayIso(50), dayIso(55)), now - 1 * DAY);
  fresh();
  assert.equal(fin.prepayRepeatOf(b), null, 'другой телефон');
  const c = say(report('7463', '+7 900 000-46-31', dayIso(50), dayIso(55)).replace('108,800 rub', '90,000 rub'), now - 1 * DAY);
  fresh();
  assert.equal(fin.prepayRepeatOf(c), null, 'другая сумма');
  assert.equal(fin.prepayRepeatOf(a), null, 'первый отчёт — никогда не повтор');
});
