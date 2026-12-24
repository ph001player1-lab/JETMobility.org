// Проверка после выкатки 24.12: срочный вопрос «куда переносим бронь» — первым; бронь без номера, которая уже есть
// в портале на другую модель, — не предупреждение; вопрос самого Аналитика — не отчёт. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
await import('../src/analyst.js');
const aq = await import('../src/analystQuestions.js');
const bk = await import('../src/analystBookings.js');
const { parseMessage } = await import('../src/journal/parse.js');
const { storeMessage } = await import('../src/journal/journal.js');
const { forgetBotQuestions489 } = await import('../src/oneOffFixes.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet, getPortalSnapshot } = await import('../src/fleet.js');
const { addStatusEvent, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { bangkokDay } = await import('../src/util.js');

const admin = { email: 'admin489@test.dev', name: 'Test Admin', role: 'admin' };
const DAY = 86400e3;
const now = Date.now();
const day = (n) => bangkokDay(now + n * DAY);
const dmy = (iso) => { const [y, m, d] = iso.split('-'); return `${d}.${m}.${y.slice(2)}`; };
const fresh = () => { invalidateStatuses(); invalidateFleet(); };
const car = (plate, model, type = 'scooter') => { const v = saveVehicle({ plate, type, brand: 'Test', model, clientModel: model }, admin.email); fresh(); return v; };
const say = (id, text, ago = 5) => storeMessage({ id, ts: new Date(now - ago * DAY).toISOString(), author: 'test@lid', authorName: 'Test Manager', text, source: 'live' });
const plateless = async () => { fresh(); return aq.platelessBookings(now, await getPortalSnapshot()).map((b) => b.id); };

test('две брони в одном отчёте без номеров: те же даты у другого клиента — не она, спрашиваем', async () => {
  const veloz = car('4801', 'Test Veloz', 'car');
  const staria = car('4802', 'Test Staria', 'car');
  const text = `Booking\n1. Test Veloz\n2. Test Staria\n\nTest Veloz\n\nFrom: ${dmy(day(3))}\nTo: ${dmy(day(11))}\n\nTest Staria\n\nFrom: ${dmy(day(12))}\nTo: ${dmy(day(20))}\n\nContact\n+66 80 000 4801`;
  say('T489-TWO', text);
  assert.deepEqual(await plateless(), ['T489-TWO'], 'пока брони нет — спрашиваем');
  const book = (v, from, to, phone) => addStatusEvent(v, { kind: 'reserve', from, to, clientName: 'Test Client', clientPhone: phone }, admin, now - DAY);
  book(staria, day(12), day(20), '+66 80 000 9999');
  book(veloz, day(3), day(11), '+66 80 000 9999');
  assert.deepEqual(await plateless(), ['T489-TWO'], 'другой клиент — всё ещё спрашиваем');
});

test('тот же клиент и те же даты на машине другой модели — бронь внесена; по @нику — тоже', async () => {
  const other = car('4803', 'Test Other', 'car');
  addStatusEvent(other, { kind: 'reserve', from: day(30), to: day(44), clientName: 'Test @test_nick', clientPhone: '+000000' }, admin, now - DAY);
  say('T489-NICK', `BOOKING\n\n🚘TEST CAR - TOP EQUIPMENT\n\nDate: ${dmy(day(30))}\nReturn: ${dmy(day(44))}\nDay: 14\n\nPrice: 27.720 thb\nNumber: @test_nick`);
  say('T489-NICK2', `BOOKING\n\n🚘TEST CAR - TOP EQUIPMENT\n\nDate: ${dmy(day(30))}\nReturn: ${dmy(day(44))}\nDay: 14\n\nPrice: 27.720 thb\nNumber: @someone_else`);
  const s = car('4804', 'Test Staria Two', 'car');
  addStatusEvent(s, { kind: 'reserve', from: day(12), to: day(20), clientName: 'Test', clientPhone: '+66 80 000 4801' }, admin, now - DAY);
  assert.deepEqual(await plateless(), ['T489-NICK2'], 'осталась только бронь другого клиента');
});

test('вопрос Аналитика в группе — не бронь машины «1234»; старые записи убираются разово', async () => {
  const ask = '🔎 Booking Test 27.01–10.02 has no plate number — which vehicle is it?\nReply with the plate (#1234).\n[portal #an254]';
  const p = parseMessage(ask, new Date(now));
  assert.equal(p.kind, 'note');
  assert.deepEqual(p.plates, []);
  assert.equal(parseMessage('Booking\nTest Bike #4801\n\n[portal #79 · JM-2026-0001 · Test]', new Date(now)).kind, 'booking', 'отчёт из портала — как раньше');
  say('T489-ASK', ask, 1);
  db.raw.prepare("UPDATE wa_messages SET kind = 'booking', data = ? WHERE id = 'T489-ASK'").run(JSON.stringify({ plates: [{ plate: '1234', role: 'main' }], fields: {} }));
  await forgetBotQuestions489();
  assert.equal(db.raw.prepare("SELECT kind FROM wa_messages WHERE id = 'T489-ASK'").get().kind, 'note');
});

test('куда переносим: другие модели — по одной машине, та же модель — все номера', async () => {
  const me = car('4810', 'Test Maxi');
  for (const p of ['4811', '4812', '4813']) car(p, 'Test Retro');
  car('4814', 'Test City');
  fresh();
  const d = { plate: me.plate, model: 'Test Maxi', a: { kind: 'rent', from: day(-1), to: day(10) }, b: { kind: 'reserve', from: day(6), to: day(9) } };
  const cars = (await getPortalSnapshot()).cars.filter((c) => /^481/.test(c.plate));
  assert.deepEqual(bk.aheadAlts(d, cars, null).alts.map((x) => x.model).sort(), ['Test City', 'Test Retro']);
  car('4815', 'Test Maxi');
  car('4816', 'Test Maxi');
  fresh();
  const all = (await getPortalSnapshot()).cars.filter((c) => /^481/.test(c.plate));
  assert.deepEqual(bk.aheadAlts(d, all, null).alts.map((x) => x.plate).slice(0, 2).sort(), ['4815', '4816']);
});

test('клиент приедет в ближайшие 7 дней, а машина занята, — такой вопрос первым в очереди', () => {
  const hyp = (key, data) => Number(db.raw.prepare(`INSERT INTO analyst_hypotheses (at, key, rule, kind, target, data, confidence, state)
    VALUES (?, ?, 'booking_ahead', 'status', 'car:4810', ?, 60, 'open')`).run(new Date(now).toISOString(), key, JSON.stringify(data)).lastInsertRowid);
  const over = (from) => ({ mode: 'book_overlap', type: 'rent', case: 'ahead', a: { kind: 'rent', from: day(-1), to: day(40) }, b: { kind: 'reserve', from, to: day(41) } });
  const u = (id) => aq._urgentHyp({ kind: 'hyp', hypId: id }, now);
  assert.equal(u(hyp('t489:a', over(day(6)))), day(6));
  assert.equal(u(hyp('t489:b', over(day(20)))), '', 'через 20 дней — в общей очереди');
  assert.equal(u(hyp('t489:c', { ...over(day(6)), mode: 'rent_nodate' })), '');
  assert.equal(aq._urgentHyp({ kind: 'overdue' }, now), '');
  const closed = hyp('t489:d', over(day(6)));
  db.raw.prepare("UPDATE analyst_hypotheses SET state = 'yes' WHERE id = ?").run(closed);
  assert.equal(u(closed), '', 'уже решённое — не срочно');
});

test('у каждой догадки Аналитика есть заголовок в «Обзоре» на трёх языках', async () => {
  const src = await import('node:fs').then((fs) => fs.readFileSync(new URL('../src/dashboardTexts.js', import.meta.url), 'utf8'));
  for (const kind of ['link', 'merge', 'status', 'field', 'pay', 'expense', 'money', 'twin', 'fleet', 'obs', 'act', 'cash']) {
    assert.equal(src.split(`'analystHyp.${kind}':`).length - 1, 3, `analystHyp.${kind}`);
  }
});
