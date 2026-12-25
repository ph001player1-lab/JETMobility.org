// 🔎 Аналитик, шаг 2: даты будущих броней — портал, Автопрокат и рабочая группа; брони, которые пересекаются
// с арендой или другой бронью. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const journal = await import('../src/journal/journal.js');
const an = await import('../src/analyst.js');
const bk = await import('../src/analystBookings.js');
const { analystNotes } = await import('../src/analystOverview.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet, getPortalSnapshot } = await import('../src/fleet.js');
const { addStatusEvent, getEvent, invalidateStatuses, portalSnapshot } = await import('../src/vehicleStatus.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { collectProblems, resetProblemsCache } = await import('../src/dashboard.js');
const { bangkokDay } = await import('../src/util.js');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const admin = { email: 'admin324@test.dev', name: 'Test Admin', role: 'admin' };
const HOUR = 3600e3;
const DAY = 24 * HOUR;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const dayIso = (offset) => bangkokDay(now + offset * DAY);
const dm = (d) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
const at = (day, hm = '14:00') => Date.parse(`${day}T${hm}:00+07:00`);
db.setSetting('analyst.dry', '0');

/** Автопрокат: брони на дни (по 14:00), окно — 30 дней вперёд */
function ws(cars) {
  _setWsSnapshot({ updatedAt: iso(now), windowFrom: iso(now - 20 * DAY), windowTo: iso(now + 30 * DAY),
    cars: cars.map((c) => ({ id: `w${c.plate}`, plate: c.plate, model: 'Test', status: 'free',
      segments: c.book.map(([a, b]) => ({ kind: 'reserve', from: iso(at(a)), to: iso(at(b)) })) })) });
  fresh();
}
const fresh = () => { invalidateStatuses(); invalidateFleet(); resetProblemsCache(); };
let n = 0;
const say = (text, ms) => {
  const id = `T324_${++n}`;
  journal.storeMessage({ id, source: 'live', ts: iso(ms), author: '66800000324', authorName: 'Test Manager', text, mediaCount: 0 });
  return id;
};
const car = (plate) => {
  const v = saveVehicle({ plate, type: 'scooter', brand: 'Test', model: `Bike ${plate}`, clientModel: `Test Bike ${plate}` }, admin.email);
  fresh();
  return v;
};
const snapOf = async (plate) => { fresh(); return (await getPortalSnapshot()).cars.find((c) => c.plate === plate); };
const reset = () => { for (const t of ['analyst_actions', 'analyst_hypotheses', 'analyst_questions']) run(`DELETE FROM ${t}`); };

test('даты в тексте сообщения: «21.12 – 26.12», через год, с годом; без дат — нет', () => {
  assert.deepEqual(bk.rangeIn('Changed the dates #7376 21.12 – 26.12', '2026-12-10T05:00:00Z'), { from: '2026-12-21', to: '2026-12-26' });
  assert.deepEqual(bk.rangeIn('new dates 28.12-03.01', '2026-12-10T05:00:00Z'), { from: '2026-12-28', to: '2027-01-03' }, 'декабрь → январь');
  assert.deepEqual(bk.rangeIn('from 05.01 to 09.01', '2026-12-20T05:00:00Z'), { from: '2027-01-05', to: '2027-01-09' }, 'январь в декабрьском сообщении');
  assert.deepEqual(bk.rangeIn('15/02/2027 до 20/02/2027', '2026-12-20T05:00:00Z'), { from: '2027-02-15', to: '2027-02-20' });
  assert.equal(bk.rangeIn('Changed the time to 15:00', '2026-12-20T05:00:00Z'), null);
});

test('в группе новые даты (как в Автопрокате), сообщение новее брони портала — переносит бронь сам; «Отменить» — как было', async () => {
  reset();
  const v = car('7301');
  const ev = addStatusEvent(v, { kind: 'reserve', from: dayIso(10), to: dayIso(15) }, admin, now - 4 * DAY);
  ws([{ plate: '7301', book: [[dayIso(11), dayIso(16)]] }]);
  let c = await snapOf('7301');
  assert.equal(c.bookingChecks.length, 1, 'даты разные');
  say(`Changed the dates\n#7301 Test Bike\n${dm(dayIso(11))} – ${dm(dayIso(16))}`, now - 3 * DAY);
  fresh();
  // В «Обзоре» — «Даты брони разные», Аналитик сверит с группой
  let probs = await collectProblems(now, 'ru');
  assert.ok(probs.some((p) => p.code === 'booking_dates' && p.plate === '7301'));
  await an.scanAnalyst(now);
  const a = db.raw.prepare("SELECT * FROM analyst_actions WHERE rule = 'booking_group_ws'").get();
  assert.ok(a, 'действие Аналитика есть');
  assert.equal(a.state, 'applied');
  const e = getEvent(ev.id);
  assert.deepEqual([e.date_from, e.date_to], [dayIso(11), dayIso(16)], 'бронь портала — на даты группы и Автопроката');
  c = await snapOf('7301');
  assert.equal(c.bookingChecks.length, 0, 'расхождения больше нет');
  probs = await collectProblems(now, 'ru');
  assert.ok(!probs.some((p) => p.code === 'booking_dates' && p.plate === '7301'));
  const d = JSON.parse(a.data);
  assert.deepEqual(d.moved, { from: dayIso(11), to: dayIso(16) });
  // Под предупреждением — «исправил сам»
  const [p] = analystNotes([{ code: 'booking_dates', title: 'Booking dates differ', plate: '7301', target: { tab: 'fleet', q: '7301' } }], 'ru', now);
  assert.equal(p.an.state, 'fixed');
  assert.match(p.an.text, /перенесена/);
  an.undoAction(a.id, admin);
  const back = getEvent(ev.id);
  assert.deepEqual([back.date_from, back.date_to], [dayIso(10), dayIso(15)], 'отменил — даты как были');
  fresh();
  await an.scanAnalyst(now);
  assert.equal(getEvent(ev.id).date_from, dayIso(10), 'отменённое снова не делает');
});

test('в группе даты как в портале, Автопрокат с тех пор не меняли — «Верно: портал» сам; «Отменить» снимает отметку', async () => {
  reset();
  const v = car('7302');
  addStatusEvent(v, { kind: 'reserve', from: dayIso(8), to: dayIso(12) }, admin, now - 4 * DAY);
  ws([{ plate: '7302', book: [[dayIso(9), dayIso(12)]] }]);
  say(`Changed the dates\n#7302 Test Bike\n${dm(dayIso(8))} – ${dm(dayIso(12))}`, now - 3 * DAY);
  fresh();
  await an.scanAnalyst(now);
  const a = db.raw.prepare("SELECT * FROM analyst_actions WHERE rule = 'booking_group_portal'").get();
  assert.ok(a);
  assert.equal(a.state, 'applied');
  let c = await snapOf('7302');
  assert.ok(c.bookingChecks[0].checked, '«Верно: портал»');
  an.undoAction(a.id, admin);
  c = await snapOf('7302');
  assert.equal(c.bookingChecks[0].checked, null, 'отметка снята');
});

test('брони только касаются (день сдачи — день выдачи) — спрашивает, вариант «Две брони» — окно брони', async () => {
  reset();
  const v = car('7303');
  addStatusEvent(v, { kind: 'reserve', from: dayIso(5), to: dayIso(9) }, admin, now - 4 * DAY);
  ws([{ plate: '7303', book: [[dayIso(9), dayIso(14)]] }]);
  await an.scanAnalyst(now);
  const h = db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE target = 'car:7303' AND rule = 'booking_dates'").get();
  assert.ok(h, 'вопрос есть');
  const d = JSON.parse(h.data);
  assert.equal(d.best, 'two');
  assert.equal(d.touch, true);
  const opts = bk.bookingOptions(d);
  assert.deepEqual(opts.map((o) => [o.key, o.act]), [['portal', 'book_portal'], ['ws', 'book_move'], ['two', 'form'], ['none', 'book_cancel']]);
  await assert.rejects(an.decideHypothesis(h.id, 'two', admin), (e) => e.status === 409 && e.message === 'use_form');
  assert.equal(await an.decideHypothesis(h.id, 'two', admin, '', { formDone: true }), true);
});

test('Автопрокат: бронь, совпавшая с одной бронью портала, с другой бронью портала не сравнивается', async () => {
  const v = car('7304');
  addStatusEvent(v, { kind: 'reserve', from: dayIso(5), to: dayIso(9) }, admin, now - 4 * DAY);
  addStatusEvent(v, { kind: 'reserve', from: dayIso(9), to: dayIso(14) }, admin, now - 4 * DAY);
  ws([{ plate: '7304', book: [[dayIso(9), dayIso(14)]] }]);
  const c = await snapOf('7304');
  assert.equal(c.bookingChecks.length, 0, 'первая бронь (5–9) — не «даты разные»: Автопрокат 9–14 — это вторая бронь');
});

test('бронь внутри аренды (внесли до выдачи): вопрос «выполнена / другой клиент»; «выполнена» — бронь уходит в аренду', async () => {
  reset();
  ws([]);
  const v = car('7305');
  addStatusEvent(v, { kind: 'reserve', from: dayIso(4), to: dayIso(9) }, admin, now - 5 * DAY);
  addStatusEvent(v, { kind: 'rent', to: dayIso(20) }, admin, now - 4 * DAY);
  let c = await snapOf('7305');
  assert.equal(c.conflicts.length, 1);
  const probs = await collectProblems(now, 'ru');
  const pr = probs.find((p) => p.code === 'booking_overlap' && p.plate === '7305');
  assert.ok(pr, 'в «Обзоре» — «Брони пересекаются»');
  assert.match(pr.detail, /аренда/);
  await an.scanAnalyst(now);
  const h = db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE target = 'car:7305' AND rule = 'booking_overlap'").get();
  assert.ok(h);
  const d = JSON.parse(h.data);
  assert.equal(d.type, 'rent');
  assert.equal(d.best, 'done');
  assert.deepEqual(bk.bookingOptions(d).map((o) => o.key), ['done', 'other']);
  await an.decideHypothesis(h.id, 'done', admin);
  c = await snapOf('7305');
  assert.equal(c.conflicts.length, 0, 'пересечения нет');
  assert.ok(!c.plan.some((p) => p.kind === 'reserve'), 'бронь выполнена — её нет в плане');
});

test('две брони на одни дни: «вторая верна» — первая дубль и пропадает; «разные клиенты» — ничего не меняет', async () => {
  reset();
  ws([]);
  const v = car('7306');
  addStatusEvent(v, { kind: 'reserve', from: dayIso(6), to: dayIso(10) }, admin, now - 5 * DAY);
  addStatusEvent(v, { kind: 'reserve', from: dayIso(7), to: dayIso(10) }, admin, now - 4 * DAY);
  await an.scanAnalyst(now);
  const h = db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE target = 'car:7306' AND rule = 'booking_overlap'").get();
  assert.ok(h);
  const d = JSON.parse(h.data);
  assert.equal(d.type, 'book');
  assert.equal(d.best, 'keepB', 'новая бронь — скорее исправление');
  await an.decideHypothesis(h.id, 'keepB', admin);
  const c = await snapOf('7306');
  assert.deepEqual(c.plan.filter((p) => p.kind === 'reserve').map((p) => [p.from, p.to]), [[dayIso(7), dayIso(10)]]);
  assert.equal(c.conflicts.length, 0);

  reset();
  const w = car('7307');
  addStatusEvent(w, { kind: 'reserve', from: dayIso(6), to: dayIso(10) }, admin, now - 5 * DAY);
  addStatusEvent(w, { kind: 'reserve', from: dayIso(8), to: dayIso(12) }, admin, now - 4 * DAY);
  await an.scanAnalyst(now);
  const h2 = db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE target = 'car:7307' AND rule = 'booking_overlap'").get();
  await an.decideHypothesis(h2.id, 'other', admin);
  assert.equal(db.raw.prepare('SELECT state FROM analyst_hypotheses WHERE id = ?').get(h2.id).state, 'no');
  assert.equal((await snapOf('7307')).conflicts.length, 1, 'пересечение остаётся — менеджеру переставить бронь');
  fresh();
  await an.scanAnalyst(now);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM analyst_hypotheses WHERE target = 'car:7307' AND rule = 'booking_overlap' AND state = 'open'").get().n, 0, 'второй раз не спрашивает');
});

test('одна бронь двумя записями: те же даты и тот же ник — объединяет сам, деньги и отчёт на месте; «Отменить» — снова две', async () => {
  reset();
  assert.equal(bk.nickOf({ name: 'Test Client @test_nick1' }), 'test_nick1');
  assert.equal(bk.nickOf({ name: '@Test_Nick1' }), 'test_nick1');
  assert.equal(bk.nickOf({ name: 'client test@mail.dev' }), '', 'почта — не ник');
  assert.equal(bk.sameClientOf({ name: 'Test Client @test_nick1', phone: '+000000' }, { name: '@test_nick1' }), true);
  assert.equal(bk.sameClientOf({ name: 'A @test_nick1', phone: '+66800000001' }, { name: '@test_nick1', phone: '+66800000002' }), false, 'телефоны разные — разные');
  const v = car('7341');
  const id = say(`BOOKING\n\nTest Bike #7341\n\nDate: ${dm(dayIso(20))}\nReturn: ${dm(dayIso(25))}\n\nPrice: 5.000 thb\nReceived: 1.000 thb\nNumber: @test_nick1`, now - 3 * DAY);
  const ev = addStatusEvent(v, { kind: 'reserve', from: dayIso(20), to: dayIso(25), clientName: 'Test Client @test_nick1', clientPhone: '+000000' }, admin, now - 2 * DAY);
  // Другой клиент на те же дни у второй машины — вопрос, как раньше
  const w = car('7342');
  say(`BOOKING\n\nTest Bike #7342\n\nDate: ${dm(dayIso(20))}\nReturn: ${dm(dayIso(25))}\n\nNumber: @test_nick2`, now - 3 * DAY);
  addStatusEvent(w, { kind: 'reserve', from: dayIso(20), to: dayIso(25), clientName: 'Other @test_nick3', clientPhone: '+000000' }, admin, now - 2 * DAY);
  ws([]);
  assert.equal((await snapOf('7341')).conflicts.length, 1);
  await an.scanAnalyst(now);
  const acts = db.raw.prepare("SELECT * FROM analyst_actions WHERE rule = 'booking_twin'").all();
  assert.equal(acts.length, 1);
  assert.equal(JSON.parse(acts[0].data).nick, 'test_nick1');
  let c = await snapOf('7341');
  assert.equal(c.conflicts.length, 0);
  const plan = c.plan.filter((p) => p.kind === 'reserve');
  assert.equal(plan.length, 1);
  assert.deepEqual([plan[0].src, plan[0].ref, plan[0].dups[0].src, String(plan[0].dups[0].ref)], ['group', id, 'portal', String(ev.id)], 'обе записи в одной брони');
  assert.match(plan[0].client.name, /Test Client/, 'имя полнее — из второй записи');
  assert.equal((await snapOf('7342')).conflicts.length, 1, 'другой ник — не трогает');
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM analyst_hypotheses WHERE rule = 'booking_overlap' AND state = 'open' AND target = 'car:7342'").get().n, 1);
  await an.undoAction(acts[0].id, admin);
  c = await snapOf('7341');
  assert.equal(c.conflicts.length, 1);
  await an.scanAnalyst(now + HOUR);
  assert.equal((await snapOf('7341')).conflicts.length, 1, 'после «Отменить» сам снова не объединяет');
});

test('вопрос в группу — по-английски, без клиентов: даты портала, Автопроката и группы', async () => {
  const { hypQuestionText } = await import('../src/analystQuestions.js');
  const q = hypQuestionText({ kind: 'status', data: { mode: 'booking_dates', plate: '7301', model: 'Bike', portalFrom: '2026-12-10', portalTo: '2026-12-15', wsFrom: '2026-12-11', wsTo: null } });
  // Только даты и «отменили?»: сотрудник знает факт, а не какая система права
  assert.match(q, /which booking dates are right — 10\.12–15\.12 or 11\.12–…\? Or was the booking cancelled\?/);
  assert.doesNotMatch(q, /portal|Avtoprokat/i);
  assert.match(hypQuestionText({ kind: 'status', data: { mode: 'book_overlap', type: 'rent', plate: '7305', a: { from: '2026-12-01', to: '2026-12-20' }, b: { from: '2026-12-05', to: '2026-12-09' } } }),
    /booking 05\.12–09\.12 overlaps the current rental 01\.12–20\.12/);
});

test('пересечение по снимку без Автопроката: пары «аренда ↔ бронь» и «бронь ↔ бронь», ремонт — отдельно', () => {
  ws([]);
  const unit = { id: 99001, plate: '7399', model: 'Test', status: 'In Repair', repairUntil: dayIso(30) };
  addStatusEvent(unit, { kind: 'reserve', from: dayIso(20), to: dayIso(25) }, admin, now - 3 * DAY);
  invalidateStatuses();
  const c = portalSnapshot([unit], now).cars[0];
  assert.equal(c.conflicts.length, 1, 'ремонт пересекается с бронью');
  assert.equal(bk.overlapPairs(c).length, 0, 'это не вопрос о броне — «ремонт пересекается»');
});

test('«Брони нет — клиент отменил»: бронь портала снимается, Автопрокат не сверяется; «Отменить» — как было', async () => {
  reset();
  const v = car('7311');
  const e = addStatusEvent(v, { kind: 'reserve', from: dayIso(6), to: dayIso(9) }, admin, now - 4 * DAY);
  ws([{ plate: '7311', book: [[dayIso(7), dayIso(10)]] }]);
  await an.scanAnalyst(now);
  const h = db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE target = 'car:7311' AND rule = 'booking_dates'").get();
  assert.ok(h, 'вопрос есть');
  const opt = bk.bookingOptions(JSON.parse(h.data)).find((o) => o.key === 'none');
  assert.equal(opt.status, 'b_none');
  assert.equal(opt.act, 'book_cancel', 'бронь без операции — снимается сразу');
  assert.equal(await an.decideHypothesis(h.id, 'none', admin), true);
  assert.ok(getEvent(e.id).undone_at, 'бронь портала снята');
  let c = await snapOf('7311');
  assert.ok(!(c.plan || []).some((p) => p.kind === 'reserve'), 'в плане брони нет');
  assert.ok(!(c.bookingChecks || []).some((x) => !x.checked), 'даты больше не сверяются');
  assert.ok(!(c.wsOnly || []).length, 'бронь Автопроката не просится в портал');
  // «Отменить» (то, что сделано, лежит в ответе) — бронь и сверка с Автопрокатом как были
  const applied = JSON.parse(db.raw.prepare('SELECT data FROM analyst_hypotheses WHERE id = ?').get(h.id).data).applied;
  assert.ok(applied.cancelled.length && applied.wsSig, 'что сделано — записано');
  bk.undoBooking(applied, admin);
  assert.equal(getEvent(e.id).undone_at, null, '«Отменить» вернул бронь');
  c = await snapOf('7311');
  assert.ok((c.plan || []).some((p) => p.kind === 'reserve'), 'бронь снова в плане');
});

test('«Брони нет» у брони из «＋ Операция» — только через отмену в «Операциях» (окно), сам ничего не снимает', () => {
  const opts = bk.bookingOptions({ mode: 'booking_dates', portalFrom: '2026-12-10', portalTo: '2026-12-12', wsFrom: '2026-12-11', wsTo: '2026-12-13', opId: 77 });
  const o = opts.find((x) => x.key === 'none');
  assert.deepEqual([o.act, o.op], ['form', 77]);
});
