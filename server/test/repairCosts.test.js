// Затраты на ремонт (решение владельца 22.12): расходы машины за дни ремонта и 3 дня после, «под вопросом» —
// расходы, у которых Аналитик ещё спрашивает машину; нет ни одного — один вопрос бухгалтеру по-тайски, «нет» —
// «без затрат». Ремонт кончился раньше расхода больше чем на сутки — вариант менее вероятный. Данные выдуманные
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();
const sent = [];
let wid = 0;
const stub = http.createServer((rq, rs) => {
  let raw = '';
  rq.on('data', (c) => { raw += c; });
  rq.on('end', () => {
    const id = `wc${++wid}`;
    if (rq.url === '/send' || rq.url === '/event') sent.push({ url: rq.url, ...JSON.parse(raw || '{}'), id });
    rs.writeHead(200, { 'Content-Type': 'application/json' });
    rs.end(JSON.stringify({ id, status: 'sent' }));
  });
});
await new Promise((ok) => stub.listen(0, '127.0.0.1', ok));
process.env.INTERNAL_SECRET = 'test';
process.env.WABOT_URL = `http://127.0.0.1:${stub.address().port}`;
after(() => stub.close());

const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const journal = await import('../src/journal/journal.js');
const access = await import('../src/access.js');
const an = await import('../src/analyst.js');
const aq = await import('../src/analystQuestions.js');
const { saveVehicle, setRepair } = await import('../src/fleetStore.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { invalidateStatuses } = await import('../src/vehicleStatus.js');
const deals = await import('../src/deals.js');
const { costDays, repairCostOf } = await import('../src/repairCosts.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { todayIso } = await import('../src/dates.js');

db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: '111@g.us', financeGroup: '222@g.us' }));
db.setSetting('analyst.dry', '0');
db.setSetting('accountant.ask', '1');   // прежний порядок; новый — ownerAsk.test.js
_setWsSnapshot(null);

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const NOON = Date.parse(`${todayIso()}T12:30:00+07:00`);
const iso = (ms) => new Date(ms).toISOString();
const dayIso = (offset) => todayIso(new Date(NOON + offset * DAY));
const admin = { email: 'admin467@test.dev', name: 'Test Admin', role: 'admin' };
access.saveStaff({ name: 'Test Accountant', email: 'fin467@test.dev', whatsapp: '66800000077', roleId: 'finance' }, admin.email, { isAdminEmail: () => false });
const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const get = (sql, ...args) => db.raw.prepare(sql).get(...args);
const fresh = () => { invalidateStatuses(); invalidateFleet(); deals.invalidateDeals(); };
const reset = () => { for (const t of ['analyst_actions', 'analyst_hypotheses', 'analyst_questions', 'expenses', 'service_jobs', 'fleet_vehicles', 'fleet_log']) run(`DELETE FROM ${t}`); };
const hyp = (where, ...args) => { const h = get(`SELECT * FROM analyst_hypotheses WHERE ${where}`, ...args); return h ? { ...h, data: JSON.parse(h.data) } : null; };

/** Ремонт с fromOff по toOff (дней от сегодня) */
const repaired = (plate, fromOff, toOff, model = 'Jolion') => {
  const v = saveVehicle({ plate, type: 'car', brand: 'Haval', model, clientModel: `Haval ${model}` }, admin.email);
  setRepair(v.id, 'in_repair', admin.email, dayIso(toOff ?? 5), iso(NOON + fromOff * DAY));
  if (toOff !== null) setRepair(v.id, 'ok', admin.email, null, iso(NOON + toOff * DAY));
  return v;
};
const expense = (off, thb, { v = null, category = 'repair', note = 'Car painting', createdOff = off } = {}) => Number(run(`INSERT INTO expenses
  (date, amount, currency, thb, category, plate, vehicle_id, method, vendor, note, by_email, by_name, created_at) VALUES (?, ?, 'THB', ?, ?, ?, ?, 'cash', 'Test Garage', ?, 'fin467@test.dev', 'Test Accountant', ?)`,
  dayIso(off), thb, thb, category, v?.plate || null, v?.id || null, note, iso(NOON + createdOff * DAY)).lastInsertRowid);
const cardOf = (v) => { fresh(); return deals.dealsOfVehicle(v.id, { money: true }).cards.find((c) => c.kind === 'service'); };
const costOf = async (v, c = cardOf(v)) => {
  let body = null;
  const res = { writeHead() {}, setHeader() {}, end(x) { body = JSON.parse(x); } };
  await deals.dealRoute({ ...admin, isAdmin: true, roleId: 'admin' }, { headers: {} }, res, new URL(`http://x/deal?id=${c.id}`));
  return { ...body.card.repairCost, money: body.card.money };
};
const scan = async () => { fresh(); await an.scanAnalyst(NOON); fresh(); };

test('дни затрат: ремонт и 3 дня после, не дальше следующего ремонта; идёт — по сегодня', () => {
  const at = (d, h = 12) => Date.parse(`2026-12-${d}T${h}:00:00+07:00`);
  assert.deepEqual(costDays(at('01'), at('09')), { from: '2026-12-01', to: '2026-12-12' });
  assert.deepEqual(costDays(at('01'), at('09'), at('11')), { from: '2026-12-01', to: '2026-12-10' });
  assert.deepEqual(costDays(at('01'), at('09'), at('09', 18)), { from: '2026-12-01', to: '2026-12-09' }, 'день окончания — всегда этот ремонт');
  assert.deepEqual(costDays(at('01'), null, null, at('05')), { from: '2026-12-01', to: '2026-12-05' });
  assert.deepEqual(costDays(at('09', 18), at('15'), null, at('20'), at('09')), { from: '2026-12-10', to: '2026-12-18' }, 'начался в день конца прошлого — этот день у прошлого');
});

test('карточка ремонта: расходы машины по дню расхода + «Expense» группы без повтора; без машины — «под вопросом»', async () => {
  reset();
  const v = repaired('4681', -12, -6);
  const other = repaired('4682', -12, -8);
  expense(-6, 6800, { v, createdOff: -1 });                    // внесли поздно, а расход — день ремонта
  expense(-3, 700, { v, note: 'Bolts' });                      // третий день после — ещё этот ремонт
  expense(-2, 900, { v, note: 'Later work' });                 // четвёртый — уже нет
  expense(-7, 400, { v, category: 'fuel', note: 'Fuel' });     // не ремонт
  journal.storeMessage({ id: 'T467_1', source: 'live', ts: iso(NOON - 6 * DAY), author: '66800000031', authorName: 'Test Writer', text: 'Expense: 6800 thb repair, car painting #4681', mediaCount: 0 });
  journal.storeMessage({ id: 'T467_2', source: 'live', ts: iso(NOON - 9 * DAY), author: '66800000031', authorName: 'Test Writer', text: 'Expense: 1200 thb repair, brake pads #4681', mediaCount: 0 });
  const loose = expense(-5, 13890, { note: 'Spare parts' });
  run(`INSERT INTO analyst_hypotheses (at, key, rule, kind, target, data, confidence, state) VALUES (?, ?, 'exp_service', 'expense', ?, ?, 75, 'open')`,
    iso(NOON), `exp:${loose}`, `exp:${loose}`, JSON.stringify({ expense: { id: loose, date: dayIso(-5), thb: 13890, category: 'repair' }, cars: [{ vehicleId: v.id, plate: v.plate }, { vehicleId: other.id, plate: other.plate }] }));
  const c = await costOf(v);
  assert.equal(c.thb, 6800 + 700 + 1200, 'повтор из группы не задвоился, топливо и позднее не вошли');
  assert.deepEqual(c.items.map((x) => x.src), ['group', 'portal', 'portal']);
  assert.equal(c.doubtThb, 13890);
  assert.equal(c.none, false);
  assert.ok(c.money.items.some((x) => x.thb === -6800), 'поздно внесённый расход — в деньгах карточки ремонта');
});

test('расход без машины: ремонт кончился больше чем на сутки раньше — менее вероятный вариант, больше 3 дней — не вариант', async () => {
  reset();
  const job = (v, doneOff) => run(`INSERT INTO service_jobs (kind, vehicle_id, plate, title, stage, stage_at, priority, created_at, updated_at)
    VALUES ('repair', ?, ?, 'Repair', 'done', ?, 'normal', ?, ?)`, v.id, v.plate, iso(NOON + doneOff * DAY), iso(NOON - 14 * DAY), iso(NOON + doneOff * DAY));
  const near1 = repaired('4683', -14, -5, 'H6'); job(near1, -5);
  const far = repaired('4684', -14, -7, 'Dargo'); job(far, -5);         // заявку закрыли позже, а ремонт кончился раньше
  const gone = repaired('4685', -14, -9, 'Poer'); job(gone, -9);
  const id = expense(-5, 13890, { note: 'Spare parts' });
  await scan();
  const h = hyp('key = ?', `exp:${id}`) || { data: JSON.parse(get('SELECT data FROM analyst_actions WHERE key = ?', `exp:${id}`).data) };
  const cars = h.data.cars || h.data.variants;
  assert.deepEqual(cars.map((c) => c.plate), ['4683', '4684'], '4685 закончила ремонт 4 дня назад');
  assert.ok(cars[0].conf > cars[1].conf);
  assert.equal(cars[1].conf, 70);
});

test('затрат нет через 3 дня — один вопрос бухгалтеру по-тайски с @; «ไม่มี» — «без затрат», второй раз не спрашивает', async () => {
  reset();
  const v = repaired('4686', -12, -5);
  repaired('4687', -9, -2);      // 3 дня ещё не прошли
  repaired('4688', -40, -30);    // давно
  await scan();
  const asks = db.raw.prepare("SELECT data FROM analyst_hypotheses WHERE rule = 'repair_cost' AND state = 'open'").all().map((r) => JSON.parse(r.data).plate);
  assert.ok(asks.includes('4686'));
  assert.ok(!asks.includes('4687') && !asks.includes('4688'));
  assert.ok(asks.length <= 3, 'не больше трёх сразу');
  run("DELETE FROM analyst_hypotheses WHERE rule != 'repair_cost' OR target != ?", `repair:${cardOf(v).id}`);
  assert.equal((await costOf(v)).none, false);
  sent.length = 0;
  db.setSetting('analyst.q_last_fin', '');
  await aq.scanQuestions(NOON);
  const h = hyp("rule = 'repair_cost'");
  const row = get('SELECT * FROM analyst_questions WHERE deal = ?', `hyp:${h.id}`);
  assert.equal(row.state, 'asked');
  const msg = sent.find((s) => Object.values(s).includes('222@g.us') && /4686/.test(String(s.text)));
  assert.ok(msg, 'в финансовую группу');
  assert.match(msg.text, /@66800000077/);
  assert.match(msg.text, /ไม่พบค่าใช้จ่ายในการซ่อม/);
  assert.match(msg.text, /2.*ไม่มีค่าใช้จ่าย/);
  assert.equal(await aq.financeReply({ id: 'T467_ans', ts: iso(NOON + 60e3), author: '66800000077', authorName: 'Test Accountant', text: '2', quotedId: row.sent_id }, NOON + 60e3), true);
  assert.equal(hyp('id = ?', h.id).state, 'no');
  assert.equal((await costOf(v)).none, true);
  await scan();
  assert.equal(get("SELECT COUNT(*) n FROM analyst_hypotheses WHERE key = ?", `repaircost:${cardOf(v).id}`).n, 1);
});

test('«были» — только через окно портала; расход внесли — вопрос уходит сам', async () => {
  reset();
  const v = repaired('4689', -10, -5);
  await scan();
  const h = hyp('rule = ? AND target = ?', 'repair_cost', `repair:${cardOf(v).id}`);
  assert.ok(h);
  await assert.rejects(an.decideHypothesis(h.id, 'yes', admin), (e) => e.code === 'use_form', 'сам расход не создаёт');
  expense(-5, 2500, { v });
  await scan();
  assert.equal(hyp('id = ?', h.id).state, 'gone');
  assert.equal((await costOf(v)).thb, 2500);
  assert.equal(repairCostOf(v, { start: null }), null);
});

test('один расход — один раз: два одинаковых «Expense» — два расхода; под вопросом то же, что в группе, — не показываем; общий день двух ремонтов', async () => {
  reset();
  const say = (id, off, text) => journal.storeMessage({ id, source: 'live', ts: iso(NOON + off * DAY), author: '66800000031', authorName: 'Test Writer', text, mediaCount: 0 });
  const v = repaired('4690', -6, -2);
  say('T467_3', -5, 'Expense: 500 thb oil filter repair #4690');
  say('T467_4', -4, 'Expense: 500 thb brake pads repair #4690');
  assert.equal((await costOf(v)).thb, 1000);
  expense(-5, 500, { v, note: 'oil filter' });
  assert.equal((await costOf(v)).thb, 1000, 'внесли один из двух — второй остался');
  // Расход без машины и «Expense» с её номером — тот же платёж
  const w = repaired('4691', -6, -2, 'H6');
  say('T467_5', -4, 'Expense: 5000 thb car painting repair #4691');
  const loose = expense(-4, 5000);
  run(`INSERT INTO analyst_hypotheses (at, key, rule, kind, target, data, confidence, state) VALUES (?, ?, 'exp_service', 'expense', ?, ?, 75, 'open')`,
    iso(NOON), `exp:${loose}`, `exp:${loose}`, JSON.stringify({ expense: { id: loose, date: dayIso(-4), thb: 5000, category: 'repair' }, cars: [{ vehicleId: w.id, plate: w.plate }] }));
  const c = await costOf(w);
  assert.equal(c.thb, 5000);
  assert.equal(c.doubtThb, 0);
  // Второй ремонт начался в день конца первого: расход этого дня — у первого
  const x = repaired('4692', -9, -5, 'Dargo');
  setRepair(x.id, 'in_repair', admin.email, dayIso(3), iso(NOON - 5 * DAY + 5 * 3600e3));
  expense(-5, 3000, { v: x });
  fresh();
  const cards = deals.dealsOfVehicle(x.id, { money: true }).cards.filter((k) => k.kind === 'service');
  assert.equal(cards.length, 2);
  const sums = [];
  for (const k of cards) { const r = await costOf(x, k); sums.push([r.thb, r.money.expenses]); }
  assert.deepEqual(sums.sort((p, q) => p[0] - q[0]), [[0, 0], [3000, 3000]], 'в затратах и в деньгах — только у первого');
});
