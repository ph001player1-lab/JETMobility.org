// Такая же свободна — бронь переезжает сама (решение владельца 01.01.2027: «Есть такая же свободная – бронь переносится
// сама, с отменой. Нет ответа час – кнопки вам»). Сами переносим только там, где ошибиться нельзя. Данные выдуманные.
import { test, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();
// Полдень в Бангкоке: рабочие минуты от времени прогона не зависят
mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-03-10T12:00:00+07:00') });
const skip = (ms = 20000) => mock.timers.setTime(Date.now() + ms);
const wa = [];
const server = http.createServer((req, res) => {
  const parts = [];
  req.on('data', (c) => parts.push(c));
  req.on('end', () => { if (req.url === '/send') wa.push(JSON.parse(Buffer.concat(parts).toString())); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, id: `OUT${wa.length}` })); });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
after(() => { server.closeAllConnections(); server.close(); });
process.env.INTERNAL_SECRET = 'test-secret';
process.env.WABOT_URL = `http://127.0.0.1:${server.address().port}`;

await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const an = await import('../src/analyst.js');
const alerts = await import('../src/apAlerts.js');
const facts = await import('../src/pultFacts.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet, getPortalSnapshot } = await import('../src/fleet.js');
const { addStatusEvent, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { resetProblemsCache } = await import('../src/dashboard.js');
const { askClash } = await import('../src/groupReader.js');
const { storeMessage } = await import('../src/journal/journal.js');
const { bangkokDay, addDaysIso } = await import('../src/util.js');

const GROUP = '120363000000000012@g.us';
db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: GROUP }));
db.setSetting('analyst.dry', '0');
const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const get = (sql, ...args) => db.raw.prepare(sql).get(...args);
const admin = { email: 'admin873@test.dev', name: 'Test Admin', role: 'admin' };
const DAY = 86400e3;
const iso = (ms) => new Date(ms).toISOString();
const dayIso = (n) => addDaysIso(bangkokDay(Date.now()), n);
const dmy = (d) => d.split('-').reverse().join('.').replace(/\.20(\d\d)$/, '.$1');
_setWsSnapshot({ updatedAt: iso(Date.now()), windowFrom: iso(Date.now() - 20 * DAY), windowTo: iso(Date.now() + 60 * DAY), cars: [] });

const fresh = () => { invalidateStatuses(); invalidateFleet(); resetProblemsCache(); };
const car = (plate, model, type = 'scooter') => { const v = saveVehicle({ plate, type, brand: 'Test', model, clientModel: `Test ${model}` }, admin.email); fresh(); return v; };
const snapOf = async (plate) => { fresh(); return (await getPortalSnapshot()).cars.find((c) => c.plate === plate); };
const book = async (plate) => (await snapOf(plate)).plan.filter((p) => p.kind === 'reserve').map((p) => p.from);
const person = (tail) => ({ clientName: `Client ${tail}`, clientPhone: `+66 80 003 ${tail}` });
const reserve = (v, from, to, tail, more = {}) => { addStatusEvent(v, { kind: 'reserve', from: dayIso(from), to: dayIso(to), ...person(tail), ...more }, admin, Date.now() - 5 * DAY); fresh(); };
let n = 0;
function report(plate, model, from, to, phone) {
  const id = `T873-${n += 1}`;
  storeMessage({ id, source: 'live', ts: iso(Date.now() - 5 * 60000), author: '66800000077', authorName: 'Staff One', mediaCount: 0,
    text: `Booking\nTest ${model} #${plate}\n\nFrom: ${dmy(dayIso(from))}\nTo: ${dmy(dayIso(to))}\n\nRent: 3,000 thb\nDeposit: 3,000 thb\n\nContact\n${phone}` });
  fresh();
  return id;
}
const asked = [];
const read = (id) => askClash(id, an.proposeNow, async (h) => { asked.push(h); return true; });
const moved = (plate) => get("SELECT * FROM analyst_actions WHERE state = 'applied' AND data LIKE ?", `%"plate":"${plate}"%`);
const openHyp = (plate) => get("SELECT * FROM analyst_hypotheses WHERE target = ? AND state = 'open'", `car:${plate}`);
const settle = async (ready) => { for (let i = 0; i < 100 && !ready(); i++) await new Promise((r) => setTimeout(r, 20)); };

test('новая бронь легла на чужую, такая же свободна – переехала сама: группа и пульт знают, «Отменить» возвращает', async () => {
  const v = car('7771', 'Twin A');
  car('7772', 'Twin A');
  reserve(v, 4, 12, '3201');
  await read(report('7771', 'Twin A', 2, 7, '+66 80 003 0201'));
  assert.deepEqual(asked, [], 'никого не спрашиваем');
  assert.deepEqual(await book('7771'), [dayIso(4)], 'прежняя бронь на месте');
  assert.deepEqual(await book('7772'), [dayIso(2)], 'новая – на такой же');
  const a = moved('7771');
  assert.ok(a, 'в «Сделал сам»');
  const e = get("SELECT title, text FROM ap_events WHERE kind = 'moved' ORDER BY id DESC");
  assert.match(e.title, /Бронь перенесена сама: Test Twin A 7771 → 7772/);
  // Второй раз то же самое не переносит
  assert.equal(await read('T873-1'), false);
  assert.deepEqual(await book('7772'), [dayIso(2)]);
  an.undoAction(a.id, admin);
  assert.deepEqual((await book('7771')).sort(), [dayIso(2), dayIso(4)]);
  assert.deepEqual(await book('7772'), []);
  assert.match(get("SELECT title FROM ap_events WHERE kind = 'moved' ORDER BY id DESC").title, /Перенос брони отменён/);
  // Отменил человек – обход не переносит снова
  await an.scanAnalyst(Date.now() + 60000);
  assert.deepEqual(await book('7772'), [], 'отменённое не повторяем');
});

test('новой брони такой же нет, а прежней есть – переезжает прежняя', async () => {
  const v = car('7773', 'Twin B');
  const w = car('7774', 'Twin B');
  reserve(v, 4, 7, '3202');
  reserve(w, 1, 2, '3203');
  await read(report('7773', 'Twin B', 2, 5, '+66 80 003 0202'));
  assert.deepEqual(await book('7773'), [dayIso(2)]);
  assert.deepEqual((await book('7774')).sort(), [dayIso(1), dayIso(4)]);
});

test('где ошибиться можно – спрашиваем: другая модель, выдача сегодня, мощный мотоцикл, бронь-комбо', async () => {
  const ask = async (plate, model, type, from, more) => {
    asked.length = 0;
    const v = car(plate, model, type);
    reserve(v, Math.max(from, 1), 12, `33${plate.slice(-2)}`, more);
    await read(report(plate, model, from, 7, `+66 80 003 04${plate.slice(-2)}`));
    return { asked: asked.length, moved: Boolean(moved(plate)) };
  };
  car('7782', 'Other C');
  assert.deepEqual(await ask('7781', 'Alone C', 'scooter', 2), { asked: 1, moved: false }, 'такой же нет');
  car('7784', 'Power 900', 'motorcycle');
  assert.deepEqual(await ask('7783', 'Power 900', 'motorcycle', 2), { asked: 1, moved: false }, 'мощный мотоцикл – решает владелец');
  // Выдача сегодня: эту технику уже готовят; прежняя бронь – часть комбо, по одной её не переносят
  car('7786', 'Twin D');
  assert.deepEqual(await ask('7785', 'Twin D', 'scooter', 0, { note: '🔀 часть комбо' }), { asked: 1, moved: false });
});

test('аренда продлилась на чужую бронь – бронь переезжает на такую же при обходе', async () => {
  const v = car('7791', 'Twin E');
  car('7792', 'Twin E');
  reserve(v, 5, 9, '3205');
  addStatusEvent(v, { kind: 'rent', to: dayIso(6), ...person('3206') }, admin, Date.now() - DAY);
  fresh();
  await an.scanAnalyst(Date.now() + 60000);
  assert.deepEqual(await book('7792'), [dayIso(5)]);
  assert.deepEqual(await book('7791'), []);
});

test('клиента пересадили сюда: своя машина ждёт его – спрашиваем; её уже отдали другому – бронь переезжает сама', async () => {
  for (const [own, here, spare, taken, tail] of [['7801', '7802', '7803', false, '3211'], ['7804', '7805', '7806', true, '3213']]) {
    const model = `Twin S${own}`;
    const first = car(own, model), v = car(here, model);
    car(spare, model);
    addStatusEvent(first, { kind: 'rent', to: dayIso(6), ...person(tail) }, admin, Date.now() - 3 * DAY);
    storeMessage({ id: `SW${own}`, source: 'live', ts: iso(Date.now() - 2 * DAY), author: '66800000077', authorName: 'Staff One', mediaCount: 0,
      text: `Changed the bikes\n\nFrom: Test ${model} #${own}\nTo: Test ${model} #${here}\n\nFuel: 100% (both)\n\nAll payments received.` });
    if (taken) addStatusEvent(first, { kind: 'rent', to: dayIso(8), ...person('3219') }, admin, Date.now() - DAY);
    reserve(v, 5, 9, `${tail}9`.slice(-4));
    await an.scanAnalyst(Date.now() + 60000);
    assert.deepEqual(await book(spare), taken ? [dayIso(5)] : [], own);
    if (!taken) assert.equal(JSON.parse(openHyp(here).data).best, 'back');
  }
});

test('в группе час не ответили – на пульте красное, даже если до выдачи неделя', async () => {
  const v = car('7795', 'Alone F');
  reserve(v, 9, 14, '3207');
  asked.length = 0;
  await read(report('7795', 'Alone F', 7, 11, '+66 80 003 0207'));
  const h = openHyp('7795');
  assert.equal(h.rule, 'booking_clash');
  const level = async () => { fresh(); return (await alerts.conditions(Date.now(), { rows: await facts.fleetRows(Date.now()), board: { requests: [], pickups: [], returns: [], done: 0 } })).find((c) => c.kind === 'clash' && c.plate === '7795'); };
  assert.equal((await level()).level, 'yellow', 'ещё не спросили');
  run(`INSERT INTO analyst_questions (at, key, deal, plate, fresh, question, state, asked_at, data) VALUES (?, 'x873', ?, '7795', 1, 'Which booking gets another vehicle?', 'asked', ?, '{}')`, iso(Date.now()), `hyp:${h.id}`, iso(Date.now()));
  skip(30 * 60000);
  assert.equal((await level()).level, 'yellow', 'полчаса – ещё ждём');
  skip(31 * 60000);
  const c = await level();
  assert.equal(c.level, 'red');
  assert.match(c.text, /за час никто не ответил/);
  run("UPDATE analyst_questions SET answered_at = ? WHERE key = 'x873'", iso(Date.now()));
  skip();
  assert.equal((await level()).level, 'yellow', 'ответили – решает Аналитик');
});

test('сообщение в группу: что на что, дни, клиент – как у людей', async () => {
  const list = () => wa.map((m) => m.text).filter((t) => /^Booking changed/.test(t || ''));
  await settle(() => list().length >= 5);
  const texts = list();
  assert.equal(texts.length, 5, 'четыре переноса и одна отмена');
  assert.ok(texts.some((t) => /Test Twin A #7771 → Test Twin A #7772/.test(t) && /same model, free for the whole booking/.test(t)), JSON.stringify(wa.slice(0, 2)));
  assert.ok(texts.some((t) => /#7772 → Test Twin A #7771/.test(t) && /back on its first vehicle/.test(t)));
});
