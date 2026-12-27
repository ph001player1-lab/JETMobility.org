// 🔎 Аналитик ⑦, шаг 2 — деньги: деньги без машины → аренда (имя клиента, отчёт бухгалтера, только модель —
// вопрос), расход без машины → машина (госномер в тексте, бухгалтер, ремонт в тот день — вопрос), после аренды —
// договор/группа/портал/бухгалтер не сходятся → вопрос, ответ → что внести бухгалтеру (без заявок); перепроверка: оплачено и без
// этих денег — отвязал и спросил снова; у бухгалтера расход другой машины — перенёс. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const { addStatusEvent, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet } = await import('../src/fleet.js');
const recon = await import('../src/rentRecon.js');
const an = await import('../src/analyst.js');
const money = await import('../src/analystMoney.js');
const needs = await import('../src/moneyNeeds.js');
const { evidenceOf } = await import('../src/analystEvidence.js');
const { dashboardTranslator } = await import('../src/dashboardTexts.js');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const admin = { email: 'admin@test.dev', name: 'Test Admin', role: 'admin' };
const at = (day, hm = '10:00') => Date.parse(`${day}T${hm}:00+07:00`);
const iso = (ms) => new Date(ms).toISOString();
const NOW = at('2026-12-10', '12:00');

db.setSetting('fx_rates', JSON.stringify({ fetchedAt: new Date().toISOString(), rates: { THB: 1, USD: 33, EUR: 36 } }));
db.setSetting('analyst.dry', '0');
// Только задача «деньги» — остальное Аналитика в этих тестах не трогает
run('UPDATE access_roles SET perms = ? WHERE id = ?', JSON.stringify({ links: 'none', status: 'none', fields: 'none', questions: 'none', money: 'on' }), 'ai_analyst');

const season = Number(db.raw.prepare(`INSERT INTO price_seasons (name, sort, verified, periods) VALUES ('Year', 0, 1, ?)`)
  .run(JSON.stringify([{ from: '01-01', to: '12-31' }])).lastInsertRowid);
const MODELS = { 8201: ['Honda', 'Zoomer'], 8202: ['Yamaha', 'Fino'], 8203: ['Vespa', 'Primavera'], 8204: ['Honda', 'Click'], 8205: ['Honda', 'Scoopy'], 8206: ['Yamaha', 'Grand Filano'] };
const cars = {};
for (const [plate, [brand, model]] of Object.entries(MODELS)) {
  run(`INSERT INTO price_rates (season_id, scope, key, model, tiers, deposit) VALUES (?, 'plate', ?, NULL, ?, 3000)`, season, plate, JSON.stringify([1000, 900, 800, 700, 600]));
  cars[plate] = { ...saveVehicle({ plate, type: 'scooter', brand, model, clientModel: `${brand} ${model}` }, 'boss@test'), status: 'Free' };
}
invalidateFleet();

function rent(plate, from, until, back, client) {
  addStatusEvent(cars[plate], { kind: 'rent', to: until, clientName: client }, admin, from);
  if (back) addStatusEvent(cars[plate], { kind: 'free' }, admin, back);
  invalidateStatuses();
}
function move(atMs, thb, { plate = null, note = null, category = 'rent' } = {}) {
  return Number(db.raw.prepare(`INSERT INTO cash_moves (at, dir, kind, category, amount, currency, thb, method, plate, note, by_email, by_name)
    VALUES (?, 'in', 'issue', ?, ?, 'THB', ?, 'cash', ?, ?, 'man@test', 'Test Manager')`).run(iso(atMs), category, thb, thb, plate, note).lastInsertRowid);
}
function expense(date, thb, category, note, vendor = null) {
  return Number(db.raw.prepare(`INSERT INTO expenses (date, amount, currency, thb, category, method, vendor, note, by_email, by_name, created_at)
    VALUES (?, ?, 'THB', ?, ?, 'cash', ?, ?, 'man@test', 'Test Manager', ?)`).run(date, thb, thb, category, vendor, note, iso(at(date))).lastInsertRowid);
}
let rep = 0;
function accountant(day, { income = [], expenses = [] }) {
  run(`INSERT INTO fin_reports (message_id, source, ts, kind, status, day, data) VALUES (?, 'live', ?, 'text', 'parsed', ?, ?)`,
    `acc${++rep}`, iso(at(day, '21:00')), day, JSON.stringify({ income, expenses, returned: [] }));
}
const payLink = (moveId) => db.raw.prepare('SELECT * FROM rent_pay_links WHERE pay_key = ?').get(`m${moveId}`) || null;
const hypOf = (key) => db.raw.prepare('SELECT * FROM analyst_hypotheses WHERE key = ?').get(key) || null;
const actOf = (key) => db.raw.prepare('SELECT * FROM analyst_actions WHERE key = ?').get(key) || null;
const exp = (id) => db.raw.prepare('SELECT * FROM expenses WHERE id = ?').get(id);
const scan = async () => { recon.invalidateRentRecon(); return an.scanAnalyst(NOW); };

// Аренды (все — 4 декабря и раньше; сегодня 10.12)
rent('8201', at('2026-12-01'), '2026-12-04', at('2026-12-04'), 'Test Ivanova Maria');
rent('8202', at('2026-12-02'), '2026-12-05', at('2026-12-05'), 'Test Petrov');
rent('8205', at('2026-12-03'), '2026-12-06', at('2026-12-06'), 'Test Smith');
move(at('2026-12-03', '10:05'), 3000, { plate: '8205' });
accountant('2026-12-03', { income: [{ item: 'rent', amount: 5000, currency: 'THB', plate: '8205', vehicle: 'Scoopy', text: 'Scoopy 8205 rent 5000' }] });

// Деньги без машины
const byName = move(at('2026-12-02', '15:00'), 1234, { note: 'оплата аренды Ivanova Maria' });
const byAcc = move(at('2026-12-04', '17:00'), 1500, { note: 'cash' });
accountant('2026-12-04', { income: [{ item: 'rent', amount: 1500, currency: 'THB', plate: '8201', vehicle: 'Zoomer', text: 'Zoomer 8201 доплата 1500' }] });
const byModel = move(at('2026-12-03', '12:00'), 1111, { note: 'fino' });

// Расходы без машины
const expPlate = expense('2026-12-05', 300, 'fuel', 'бензин 8203', 'PTT');
const expAcc = expense('2026-12-06', 800, 'repair', 'oil');
accountant('2026-12-06', { expenses: [{ category: 'repair', vehicle: 'Click', plate: '8204', text: 'oil change', amount: 800, currency: 'THB' }] });
const expJob = expense('2026-12-08', 500, 'repair', 'запчасти');
run(`INSERT INTO service_jobs (vehicle_id, plate, kind, title, stage, stage_at, created_at, created_by_email, created_by_name, updated_at)
  VALUES (?, '8202', 'repair', 'Test repair', 'work', ?, ?, 'mech@test', 'Test Mechanic', ?)`, cars['8202'].id, iso(at('2026-12-07')), iso(at('2026-12-07')), iso(at('2026-12-07')));
const expOffice = expense('2026-12-08', 8203, 'office', 'бумага 8203');

test('первый обход: деньги с именем клиента и деньги, подтверждённые бухгалтером, отнесены к аренде сами', async () => {
  const out = await scan();
  assert.ok(out.applied >= 2, `сделано ${out.applied}`);
  const r1 = db.raw.prepare('SELECT * FROM rent_pay_links').all();
  assert.equal(payLink(byName)?.by_name, an.BY.name);
  const a1 = actOf(`pay:m${byName}`);
  assert.equal(a1.rule, 'pay_name');
  assert.equal(JSON.parse(a1.data).rental.plate, '8201');
  const a2 = actOf(`pay:m${byAcc}`);
  assert.equal(a2.rule, 'pay_acc');
  assert.equal(a2.confidence, 96);
  assert.ok(payLink(byAcc)?.rental_key, `${r1.length} привязок`);
});

test('деньги только с моделью в тексте — вопрос с вариантами и процентами; ответ владельца — привязка', async () => {
  const h = hypOf(`pay:m${byModel}`);
  assert.ok(h, 'вопрос есть');
  assert.equal(h.kind, 'pay');
  const d = JSON.parse(h.data);
  assert.equal(d.rentals[0].plate, '8202');
  assert.ok(d.rentals[0].why.includes('model'));
  assert.equal(d.rentals.reduce((s, r) => s + r.pct, 0) + d.nonePct, 100, 'проценты в сумме 100');
  assert.equal(payLink(byModel), null, 'сам не привязал');
  await an.decideHypothesis(h.id, d.rentals[0].key, admin);
  assert.equal(payLink(byModel).rental_key, d.rentals[0].key);
  assert.equal(payLink(byModel).by_name, admin.name);
  assert.equal(hypOf(`pay:m${byModel}`).state, 'yes');
});

test('расход с госномером в тексте и расход, который бухгалтер записал на машину, — отнесены к машине', async () => {
  assert.equal(exp(expPlate).plate, '8203');
  assert.equal(actOf(`exp:${expPlate}`).rule, 'exp_text');
  assert.equal(exp(expAcc).plate, '8204');
  assert.equal(Number(exp(expAcc).vehicle_id), cars['8204'].id);
  assert.equal(actOf(`exp:${expAcc}`).rule, 'exp_acc');
  assert.equal(exp(expOffice).plate, null, 'офисный расход не трогает, хоть в тексте и число');
});

test('ремонт в тот день — вопрос «к какой машине»; «Общий расход» — машина не ставится', async () => {
  const h = hypOf(`exp:${expJob}`);
  assert.ok(h, 'вопрос есть');
  const d = JSON.parse(h.data);
  assert.equal(d.cars[0].plate, '8202');
  assert.ok(d.cars[0].why.includes('service'));
  await an.decideHypothesis(h.id, 'none', admin);
  assert.equal(exp(expJob).plate, null);
  assert.equal(hypOf(`exp:${expJob}`).state, 'no');
  await scan();
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM analyst_hypotheses WHERE key = ? AND state = 'open'").get(`exp:${expJob}`).n, 0, 'не спрашивает снова');
});

test('аренда закончилась, у бухгалтера 5000, в портале 3000 — вопрос; ответ — заявки нет, известно, что внести', async () => {
  const row = db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE kind = 'money' AND state = 'open'").all()
    .find((h) => JSON.parse(h.data).rental.plate === '8205');
  assert.ok(row, 'вопрос есть');
  const d = JSON.parse(row.data);
  assert.equal(d.acc, 5000);
  assert.equal(d.received, 3000);
  assert.ok(d.diffs.includes('acc_portal'));
  const count = (table) => db.raw.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n;
  const before = count('cash_moves');
  await an.decideHypothesis(row.id, 'acc', admin);
  const after = () => { const h = db.raw.prepare('SELECT * FROM analyst_hypotheses WHERE id = ?').get(row.id); return { ...h, data: JSON.parse(h.data) }; };
  assert.equal(after().state, 'yes');
  assert.equal(count('internal_requests'), 0, 'заявок по деньгам больше нет (решение 24.12)');
  assert.equal(count('cash_moves'), before, 'деньги не тронуты');
  assert.deepEqual(after().data.right, { src: 'acc', thb: 5000 });
  assert.equal(after().data.need.thb, 2000, 'не хватает 2 000 ฿');
  assert.equal(after().data.need.total, 5000);

  // Просьба внести — в финансовую группу, один раз; второй раз о той же аренде не спрашивает
  const sent = [];
  const io = { work: true, free: true, post: async (text, quoted, tagged) => { sent.push({ text, quoted, tagged }); return `n${sent.length}`; } };
  assert.equal(await needs.followNeeds({ ...io, work: false }, NOW), 0, 'не в рабочее время — молчит');
  assert.equal(await needs.followNeeds(io, NOW), 1);
  assert.match(sent[0].text, /Scoopy #8205/);
  assert.match(sent[0].text, /2,000 ฿/);
  assert.equal(sent[0].tagged, true, 'с отметкой бухгалтера');
  assert.equal(await needs.followNeeds(io, NOW + 3600e3), 0, 'в тот же день не напоминает');
  await scan();
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM analyst_hypotheses WHERE kind = 'money' AND target = ? AND state = 'open'").get(row.target).n, 0, 'второй раз не спрашивает');
  // Такой же вопрос уже встал в очередь прежней версией (цифры чуть другие) — ответ есть, лишний вопрос снимается сам
  run('UPDATE analyst_hypotheses SET key = ? WHERE id = ?', `${row.key}:before`, row.id);
  run("INSERT INTO analyst_hypotheses (at, key, rule, kind, target, data, confidence, state) SELECT at, ?, rule, kind, target, data, confidence, 'open' FROM analyst_hypotheses WHERE id = ?", row.key, row.id);
  await scan();
  assert.equal(db.raw.prepare('SELECT state FROM analyst_hypotheses WHERE key = ?').get(row.key).state, 'gone');
  // На следующий день после 12:00 — напоминание ответом на просьбу
  assert.equal(await needs.followNeeds(io, NOW + 86400e3), 1);
  assert.match(sent[1].text, /1\/3/);
  assert.equal(sent[1].quoted, 'n1');
  // Внесла — сегодняшним днём, а не днём аренды: Аналитик сам относит деньги к ней, «✅», дело закрыто
  run('UPDATE analyst_hypotheses SET decided_at = ? WHERE id = ?', iso(NOW), row.id);
  const late = move(at('2026-12-10', '13:00'), 2000, { plate: '8205', note: 'balance' });
  recon.invalidateRentRecon();
  await needs.followNeeds(io, NOW + 86400e3 + 600e3);
  assert.match(sent[2].text, /✅/);
  assert.ok(after().data.need.doneAt, 'закрыто');
  assert.equal(payLink(late)?.rental_key, d.rental.key);
  recon.invalidateRentRecon();
  assert.equal((await recon.rentRecon('2026-12', NOW)).rows.find((r) => r.plate === '8205').received, 5000, 'посчитаны один раз');
  assert.equal(await needs.followNeeds(io, NOW + 5 * 86400e3), 0);
  assert.equal(sent.length, 3);
});

test('просьба внести: «не нужно» — больше не напоминает; молчит 3 напоминания — тоже больше не пишет', async () => {
  const save = (key, extra = {}) => Number(run(`INSERT INTO analyst_hypotheses (at, key, rule, kind, target, data, confidence, state, answer, decided_at)
    VALUES (?, ?, 'money_diff', 'money', ?, ?, 80, 'yes', 'acc', ?)`, iso(NOW), key, key, JSON.stringify({ rental: rentalOf, slack: 0, need: { thb: 700, total: 90000, got: 5000, day: '2026-12-03', ...extra } }), iso(NOW)).lastInsertRowid);
  const src = db.raw.prepare("SELECT data FROM analyst_hypotheses WHERE kind = 'money' AND state = 'yes'").all().map((h) => JSON.parse(h.data)).find((d) => d.rental.plate === '8205');
  const rentalOf = src.rental;
  const need = (id) => JSON.parse(db.raw.prepare('SELECT data FROM analyst_hypotheses WHERE id = ?').get(id).data).need;
  const out = [];
  const io = { work: true, free: true, post: async (text) => { out.push(text); return `k${out.length}`; } };
  const a = save('need:a', { sentAt: iso(NOW), sentId: 'askA', ids: ['askA'] });
  assert.equal(await needs.needReply('unknown', 'ok', io.post, NOW), false, 'ответ на чужое сообщение — не его');
  assert.equal(await needs.needReply('askA', 'พรุ่งนี้ค่ะ', io.post, NOW), true);
  assert.equal(need(a).stopAt, undefined, '«завтра» — ждём дальше');
  assert.equal(await needs.needReply('askA', 'ไม่ต้องค่ะ', io.post, NOW), true);
  assert.equal(need(a).stop, 'reply');
  const b = save('need:b', { sentAt: iso(NOW), sentId: 'askB', ids: ['askB'] });
  out.length = 0;
  for (let i = 1; i <= 6; i++) await needs.followNeeds(io, NOW + i * 86400e3);
  assert.equal(out.length, 3, 'ровно 3 напоминания');
  assert.equal(need(b).stop, 'no_entry');
});

test('расхождение исчезло (финансист внёс деньги) — открытый вопрос убирается сам', async () => {
  rent('8206', at('2026-12-04'), '2026-12-06', at('2026-12-06'), 'Test Brown');
  move(at('2026-12-04', '10:05'), 1000, { plate: '8206' });
  accountant('2026-12-05', { income: [{ item: 'rent', amount: 2800, currency: 'THB', plate: '8206', vehicle: 'Filano', text: 'Filano 8206 2800' }] });
  await scan();
  const open = () => db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE kind = 'money' AND state = 'open'").all()
    .filter((h) => JSON.parse(h.data).rental.plate === '8206');
  assert.equal(open().length, 1);
  move(at('2026-12-05', '18:00'), 1800, { plate: '8206' });
  await scan();
  assert.equal(open().length, 0);
});

test('«Отменить» привязку денег — деньги снова без аренды, правило учится', async () => {
  const a = actOf(`pay:m${byName}`);
  an.undoAction(a.id, admin);
  assert.equal(payLink(byName), null);
  assert.equal(actOf(`pay:m${byName}`).state, 'undone');
  const r = db.raw.prepare("SELECT * FROM analyst_rules WHERE rule = 'pay_name'").get();
  assert.equal(r.undone, 1);
  await scan();
  assert.equal(payLink(byName), null, 'сам не повторяет');
});

test('перепроверка: у бухгалтера этот расход у другой машины — Аналитик сам переносит и пишет в журнал', async () => {
  const e = expense('2026-12-09', 450, 'wash', 'мойка 8201');
  await scan();
  assert.equal(exp(e).plate, '8201');
  accountant('2026-12-09', { expenses: [{ category: 'wash', vehicle: 'Fino', plate: '8202', text: 'wash', amount: 450, currency: 'THB' }] });
  await an.recheckAnalyst(NOW);
  assert.equal(exp(e).plate, '8202', 'перенесён');
  const old = actOf(`exp:${e}`);
  assert.equal(old.state, 'undone');
  assert.equal(JSON.parse(old.data).selfUndo, 'acc_other');
  assert.equal(old.undone_by, an.BY.name);
  const flip = actOf(`exp:${e}:flip`);
  assert.equal(flip.state, 'applied');
  assert.equal(JSON.parse(flip.data).from.plate, '8201');
});

test('перепроверка: аренда оплачена и без этих денег — Аналитик отвязывает и спрашивает снова', async () => {
  // 8202: без этих денег (1111) записано 3200 — вся аренда; ответ владельца не трогаем, свою привязку — да
  const m = move(at('2026-12-05', '18:00'), 777, { note: 'Petrov scoopy' });
  await scan();
  const a = actOf(`pay:m${m}`);
  assert.ok(a && a.state === 'applied', 'привязал по имени');
  const row = (await recon.rentRecon('2026-12', NOW)).rows.find((r) => r.plate === '8202');
  move(at('2026-12-05', '18:05'), row.expected.thb, { plate: '8202' });
  recon.invalidateRentRecon();
  await an.recheckAnalyst(NOW);
  assert.equal(payLink(m), null, 'отвязал');
  assert.equal(actOf(`pay:m${m}`).state, 'undone');
  assert.equal(JSON.parse(actOf(`pay:m${m}`).data).selfUndo, 'paid_without');
  const again = hypOf(`pay:m${m}:again`);
  assert.ok(again, 'спросил снова');
  const d = JSON.parse(again.data);
  assert.equal(d.rentals[0].plate, '8205', 'другой вариант — аренда, где модель в тексте');
  assert.equal(d.after.rental.plate, '8202');
});

test('строки ⚠ и «Что известно»: вопрос о деньгах в ⚠, строки бухгалтера в основании', async () => {
  move(at('2026-12-04', '13:00'), 640, { note: 'zoomer' });
  await scan();
  const tx = dashboardTranslator('ru');
  const list = an.analystProblems(tx).filter((p) => p.code === 'analyst_hyp');
  assert.ok(list.some((p) => p.title.startsWith('Аналитик спрашивает:')));
  const ev = await evidenceOf({ plate: '8201', acc: { from: '2026-12-03', to: '2026-12-05', kind: 'income' } }, admin, NOW);
  const day = ev.acc.days.find((x) => x.day === '2026-12-04');
  assert.ok(day.lines.some((l) => l.mine && /1500/.test(l.text)));
  const evx = await evidenceOf({ acc: { from: '2026-12-05', to: '2026-12-07', kind: 'expense' } }, admin, NOW);
  assert.ok(evx.acc.days.some((x) => x.lines.some((l) => l.thb === 800)));
});

test('задача «деньги» выключена в «Доступах» — денег Аналитик не трогает', async () => {
  run('UPDATE access_roles SET perms = ? WHERE id = ?', JSON.stringify({ links: 'none', status: 'none', fields: 'none', questions: 'none', money: 'none' }), 'ai_analyst');
  const e = expense('2026-12-09', 260, 'fuel', 'бензин 8205');
  await scan();
  assert.equal(exp(e).plate, null);
  run('UPDATE access_roles SET perms = ? WHERE id = ?', JSON.stringify({ links: 'none', status: 'none', fields: 'none', questions: 'none', money: 'on' }), 'ai_analyst');
});

test('помощники: один госномер и имя в тексте', () => {
  assert.equal(money.samePlate('1ขก 8201', '8201'), true);
  assert.equal(money.samePlate('8201', '820'), false);
  assert.equal(money.nameHit('Test Ivanova Maria', 'оплата Ivanova'), true);
  assert.equal(money.nameHit('Ann Lee', 'lee'), false, 'одно короткое слово — мало');
});
