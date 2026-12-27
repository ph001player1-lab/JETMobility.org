// 🔁 Пересадка (решение владельца 28.12): новая машина получает срок и клиента прежней аренды; «поменяем после сервиса» —
// первая машина в ремонте, пока клиента не вернут; вторая машина уже забронирована — сразу предупреждение и вопрос.
// Комбо — не пересадка: срок берётся из брони второй машины, а брони одного клиента на несколько машин сами не снимаются.
// Фразы — из настоящих отчётов группы (test/fixtures/swaps.json), клиенты и номера телефонов выдуманные.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();
const stub = http.createServer((rq, rs) => { rq.resume(); rq.on('end', () => { rs.writeHead(200, { 'Content-Type': 'application/json' }); rs.end('{"id":"sw"}'); }); });
await new Promise((ok) => stub.listen(0, '127.0.0.1', ok));
process.env.INTERNAL_SECRET = 'test';
process.env.WABOT_URL = `http://127.0.0.1:${stub.address().port}`;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.ANTHROPIC_API_KEY_ANALYST;
after(() => stub.close());

const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const an = await import('../src/analyst.js');
const journal = await import('../src/journal/journal.js');
const bk = await import('../src/analystBookings.js');
const { hypQuestionText, plateAnswer } = await import('../src/analystQuestions.js');
const { swapService } = await import('../src/journal/swapText.js');
const { serviceTermIn, serviceBySwap } = await import('../src/analystSwap.js');
const { addStatusEvent, invalidateStatuses, statusHistories } = await import('../src/vehicleStatus.js');
const { saveVehicle, getVehicle, setRepair } = await import('../src/fleetStore.js');
const { getPortalSnapshot, invalidateFleet } = await import('../src/fleet.js');
const { invalidateDeals } = await import('../src/deals.js');
const { collectProblems, resetProblemsCache } = await import('../src/dashboard.js');
const { swap3954To284On654 } = await import('../src/oneOffFixes.js');

db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: '651@g.us' }));
db.setSetting('analyst.dry', '0');
db.setSetting('analyst.dry_exit', '1');

const boss = { email: 'boss@test', name: 'Boss', role: 'admin' };
const HOUR = 3600e3;
const DAY = 24 * HOUR;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const day = (n) => iso(now + 7 * HOUR + n * DAY).slice(0, 10);
const dot = (n) => day(n).split('-').reverse().join('.').replace(/\.20(\d\d)$/, '.$1');
const RIDER = '+66 80 000 0001';
const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
const fresh = () => { invalidateStatuses(); invalidateFleet(); invalidateDeals(); resetProblemsCache(); };
const vehicle = (plate, name) => { const [brand, ...m] = name.split(' '); return saveVehicle({ plate, type: 'scooter', brand, model: m.join(' '), clientModel: name }, boss.email); };
let n = 0;
const msg = (text, ms) => {
  const id = `T651_${++n}`;
  journal.storeMessage({ id, source: 'live', ts: iso(ms), author: '66800000651', authorName: 'Test Writer', text, mediaCount: 0 });
  fresh();
  return id;
};
const rented = (car, from, to, ms, phone = RIDER) => msg(`Rented\nHonda ${car}\n\nFrom: ${dot(from)}\nTo: ${dot(to)}\n\nRent: 5,000 thb\n\nContact\n${phone}`, ms);
const swapped = (from, to, ms, note = '') => msg(`Changed the bikes\n\nFrom: Honda ${from}\nTo: Honda ${to}\n\nFuel: 100% (both)\n\nAll payments received.\n${note}`, ms);
const reserve = (v, from, to, phone, ms = now - 9 * DAY) => addStatusEvent(v, { kind: 'reserve', from: day(from), to: day(to), clientName: `Client ${phone.slice(-2)}`, clientPhone: phone }, boss, ms);
const car = async (plate) => { fresh(); return (await getPortalSnapshot()).cars.find((c) => c.plate === plate); };
const rentOf = async (plate) => (await car(plate)).plan.find((p) => p.kind === 'rent');
const scan = async () => { fresh(); await an.scanAnalyst(now); fresh(); };
const actions = (rule) => db.raw.prepare("SELECT * FROM analyst_actions WHERE rule = ? AND state = 'applied'").all(rule);
const start = () => { for (const t of ['analyst_actions', 'analyst_hypotheses', 'analyst_questions', 'wa_message_plates', 'wa_messages', 'vehicle_events', 'booking_cancels']) run(`DELETE FROM ${t}`); run("UPDATE fleet_vehicles SET repair = 'ok', repair_until = ''"); run('DELETE FROM fleet_log'); fresh(); };

const FX = JSON.parse(fs.readFileSync(new URL('./fixtures/swaps.json', import.meta.url), 'utf8'));
const report = (x) => `Changed the bikes\n\nFrom: ${x.fromName || 'Honda'} #${x.from}\nTo: ${x.toName || 'Honda'} #${x.to}\n\nLocation; thalang\nFuel: 100% (both)\n\n${x.say}`;

test('настоящие отчёты: первая машина ушла в сервис — да; просто пересадка, деньги, другая машина — нет', () => {
  for (const x of FX.service) {
    const r = swapService(report(x), { from: x.from, plates: [x.from, x.to], names: { from: x.fromName, to: [x.toName] } });
    assert.ok(r, x.say);
    assert.equal(r.back, Boolean(x.back), x.say);
  }
  for (const say of FX.typos) assert.ok(swapService(report({ from: '3954', to: '284', say }), { from: '3954', plates: ['3954', '284'], names: { from: 'Honda X-ADV 750', to: ['Honda ADV 350'] } }), say);
  for (const x of FX.other) assert.equal(swapService(report(x), { from: x.from, plates: [x.from, x.to] }), null, x.say);
});

test('срок сервиса из самой фразы', () => {
  const ts = '2026-12-24T10:42:00Z';
  assert.equal(serviceTermIn('We will change back tomorrow after service', ts), '2026-12-25');
  assert.equal(serviceTermIn('поменяем завтра после ремонта', ts), '2026-12-25');
  assert.equal(serviceTermIn('service will be done in 3 days', ts), '2026-12-27');
  assert.equal(serviceTermIn('ремонт закончат через 2-3 дня', ts), '2026-12-27');
  assert.equal(serviceTermIn('in service until 29.12.26', ts), '2026-12-29');
  assert.equal(serviceTermIn('We will change the bikes after service for xadv750 is done.', ts), null);
});

vehicle('3954', 'Honda X-ADV 750');
const adv = vehicle('284', 'Honda ADV 350');
vehicle('8811', 'Honda PCX 160');
const click = vehicle('8812', 'Honda Click 160');
const more = ['8813', '8814', '8815'].map((p) => vehicle(p, 'Honda ADV 350'));

const case3954 = () => {
  start();
  rented('Xadv750 #3954', -3, 6, now - 3 * DAY);
  reserve(adv, 3, 13, '+66 80 000 0002');
  return swapped('Xadv750 #3954', 'ADV350 #284', now - 2 * DAY, 'We will change the bikes after service for xadv750 is done.');
};

test('случай 3954 → 284: срок и клиент прежней аренды; первая машина в сервисе; предупреждение и вопрос с «вернётся на #3954»', async () => {
  case3954();
  let r = await rentOf('284');
  assert.deepEqual([r.to, r.swapFrom, String(r.client?.phone).replace(/\D/g, '')], [day(6), '3954', '66800000001'], 'срок — как у прежней аренды');
  const pr = (await collectProblems(now, 'ru')).find((p) => p.code === 'booking_overlap' && p.plate === '284');
  assert.match(pr.title, /После пересадки машина нужна другому клиенту/);
  assert.match(pr.detail, /верните его на #3954/);

  await scan();
  assert.equal(actions('swap_service').length, 1);
  assert.deepEqual([getVehicle((await car('3954')).vehicleId).repair, (await car('3954')).status], ['in_repair', 'service'], 'не «свободна»');
  assert.equal((await car('3954')).repairUntil ?? getVehicle((await car('3954')).vehicleId).repairUntil, day(6), 'срок примерный — конец аренды клиента');
  assert.equal(actions('booking_moved').length, 0);
  assert.ok((await car('284')).plan.some((p) => p.kind === 'reserve'), 'чужая бронь на месте');
  assert.equal(serviceBySwap(await car('3954')), true, 'сервис назвали в группе — «в ремонте или в аренде?» не спрашиваем (решение 27.12)');
  assert.equal(serviceBySwap(await car('284')), false);

  const h = db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE target = 'car:284' AND state = 'open'").get();
  const d = JSON.parse(h.data);
  assert.deepEqual([d.case, d.best, bk.bookingOptions(d)[0].key], ['ahead', 'back', 'back']);
  assert.match(hypQuestionText({ kind: 'status', data: d }), /moved here from #3954 .* go back to #3954 before/);
  assert.equal((await plateAnswer({ ...h, data: d }, '#3954')).key, 'back', 'назвали прежнюю машину — клиент вернётся на неё, бронь не переносим');
  assert.equal(await an.decideHypothesis(h.id, 'back', boss), true);
  assert.ok((await car('284')).plan.some((p) => p.kind === 'reserve'));

  // Второй проход ничего не добавляет; «Отменить» возвращает «свободна» и правило само не повторяется
  await scan();
  assert.equal(actions('swap_service').length, 1);
  await an.undoAction(actions('swap_service')[0].id, boss);
  await scan();
  assert.equal((await car('3954')).status, 'free');

  // Клиента вернули на 3954: срок тот же, ремонт закончен
  case3954();
  await scan();
  assert.equal((await car('3954')).status, 'service');
  swapped('ADV350 #284', 'Xadv750 #3954', now - HOUR, 'Service is done');
  await scan();
  r = await rentOf('3954');
  assert.deepEqual([r.to, r.swapFrom], [day(6), '284']);
  assert.equal(getVehicle((await car('3954')).vehicleId).repair, 'ok', 'клиент снова на ней');
  assert.equal((await car('3954')).status, 'rent');
  assert.equal((await car('284')).status, 'free');
});

test('после пересадки машину уже починили, выдали или отметил человек — правило молчит', async () => {
  case3954();
  msg('Honda Xadv750 #3954\nService done, ready for rent', now - DAY);
  await scan();
  assert.equal(actions('swap_service').length, 0);
  assert.notEqual((await car('3954')).status, 'service');

  case3954();
  addStatusEvent(getVehicle((await car('3954')).vehicleId), { kind: 'free' }, boss, now - DAY);
  await scan();
  assert.equal(actions('swap_service').length, 0);
});

test('срок сервиса — не позже дня перед бронью первой машины', async () => {
  case3954();
  reserve(getVehicle((await car('3954')).vehicleId), 4, 20, '+66 80 000 0009');
  await scan();
  assert.equal(getVehicle((await car('3954')).vehicleId).repairUntil, day(3));
});

test('комбо — не пересадка: срок из брони второй машины, первая свободна, предупреждений нет', async () => {
  start();
  rented('PCX #8811', -5, 0, now - 5 * DAY);
  reserve(click, 0, 7, RIDER, now - 6 * DAY);
  swapped('PCX #8811', 'Click #8812', now - 2 * HOUR);
  const r = await rentOf('8812');
  assert.equal(r.to, day(7), 'до конца своей части комбо, а не прежней аренды');
  assert.equal((await car('8812')).conflicts.length, 0);
  await scan();
  assert.equal(actions('swap_service').length, 0);
  assert.equal((await car('8811')).status, 'free');
  assert.ok(!(await collectProblems(now, 'ru')).some((p) => p.code === 'booking_overlap'));
});

test('клиент забронировал несколько машин сразу (компания или комбо) — его бронь не «переехала» и сама не снимается', async () => {
  for (const [title, plates, dates] of [['четыре машины', more, [3, 13]], ['две машины', more.slice(0, 1), [3, 13]], ['комбо', more.slice(0, 1), [14, 20]]]) {
    case3954();
    run('DELETE FROM vehicle_events');
    reserve(adv, 3, 13, '+66 80 000 0002');
    plates.forEach((v, i) => reserve(v, dates[0], dates[1], '+66 80 000 0002', now - 9 * DAY + (i + 1) * 60e3));
    await scan();
    assert.equal(actions('booking_moved').length, 0, title);
    assert.ok((await car('284')).plan.some((p) => p.kind === 'reserve'), title);
  }
  // Вторую бронь внесли позже, другой нет — это перенос, как раньше
  case3954();
  reserve(more[0], 3, 13, '+66 80 000 0002', now - 2 * DAY);
  await scan();
  assert.equal(actions('booking_moved').length, 1);
});

test('сроки прежних аренд разные или прошли — срок не выдумываем; срок в самом отчёте важнее', () => {
  start();
  rented('PCX #8811', -9, -4, now - 9 * DAY);
  swapped('PCX #8811', 'Click #8812', now - 2 * DAY);
  assert.equal(statusHistories().get('8812').rent.until || null, null, 'прежний срок уже прошёл');
  start();
  rented('PCX #8811', -3, 5, now - 3 * DAY);
  msg(`Changed the bikes\n\nFrom: Honda PCX #8811\nTo: Honda Click #8812\n\nFrom: ${dot(-1)}\nTo: ${dot(9)}`, now - DAY);
  fresh();
  assert.equal(statusHistories().get('8812').rent.until, day(9));
});

test('разовая правка: 3954 в сервисе, вопрос «свободна или в аренде?» снят молча, второй запуск ничего не меняет', async () => {
  case3954();
  const h = Number(run(`INSERT INTO analyst_hypotheses (at, key, rule, kind, target, data, confidence) VALUES (?, 'status:3954:x', 'group_over_ws', 'status', 'car:3954', '{"plate":"3954"}', 60)`, iso(now)).lastInsertRowid);
  await swap3954To284On654();
  fresh();
  assert.equal((await car('3954')).status, 'service');
  assert.equal(db.raw.prepare('SELECT state FROM analyst_hypotheses WHERE id = ?').get(h).state, 'gone');
  setRepair((await car('3954')).vehicleId, 'ok', boss.email);
  await swap3954To284On654();
  assert.equal(getVehicle((await car('3954')).vehicleId).repair, 'ok');
});
