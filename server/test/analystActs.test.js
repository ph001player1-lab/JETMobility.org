// 🔎 Аналитик проверяет ВСЕ сообщения рабочей группы за 60 дней (решение 13.12): переписку и ответы боту — без ИИ,
// суммы / пробег / топливо в записи, непонятые сообщения — в портал: ремонт до даты, сервисная книжка, поломка
// (задача менеджеру → заявка механику), доставка (задача курьеру), деньги — только вопрос с «Внести»; не хватает
// данных — вопрос автору. Шаг 3: дата ремонта из группы, вопросы «до какого числа?» / «готово?». Шаг 4: какой агент.
// Данные выдуманные, ИИ — подставной.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
await import('../src/documents.js');
const access = await import('../src/access.js');
const journal = await import('../src/journal/journal.js');
const an = await import('../src/analyst.js');
const ob = await import('../src/analystObserver.js');
const acts = await import('../src/analystActs.js');
const aq = await import('../src/analystQuestions.js');
const { saveVehicle, getVehicle } = await import('../src/fleetStore.js');
const { getPortalSnapshot, invalidateFleet } = await import('../src/fleet.js');
const { invalidateStatuses } = await import('../src/vehicleStatus.js');
const { todayIso } = await import('../src/dates.js');
const { saveSource } = await import('../src/marketing.js');

const admin = { email: 'admin329@test.dev', name: 'Test Admin', role: 'admin' };
const opts = { isAdminEmail: () => false };
access.saveStaff({ name: 'Test Manager', email: 'manager329@test.dev', roleId: 'manager', active: true }, admin.email, opts);
access.saveStaff({ name: 'Test Courier', email: 'courier329@test.dev', roleId: 'courier', active: true }, admin.email, opts);
access.saveStaff({ name: 'Test Boss', email: 'boss329@test.dev', roleId: 'admin', active: true }, admin.email, opts);

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const now = Date.now();
const today = todayIso(new Date(now));
const plusDays = (n) => new Date(Date.parse(`${today}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const iso = (ms) => new Date(ms).toISOString();
let n = 0;
const msg = (text, ms = now - 2 * HOUR, quotedId = null) => {
  const id = `T329_${++n}`;
  journal.storeMessage({ id, source: 'live', ts: iso(ms), author: '66800000329', authorName: 'Test Writer', text, mediaCount: 0, quotedId });
  return id;
};
const check = (id) => db.raw.prepare('SELECT * FROM analyst_obs_checks WHERE message_id = ?').get(id);
const vehicle = (plate, model, extra = {}) => saveVehicle({ plate, type: 'scooter', brand: 'Test', model, clientModel: `Test ${model}`, ...extra }, 'admin@test');
const fresh = () => { invalidateFleet(); invalidateStatuses(); };

db.setSetting('analyst.dry', '0');
db.setSetting('analyst.dry_exit', iso(now));

test('суммы и пробег: число ИИ должно быть в тексте; верное число Наблюдателя не трогаем', () => {
  assert.equal(ob.numberInText(61000, 'next service at 61 000 km'), true);
  assert.equal(ob.numberInText(5000, 'Deposit: 5,000 THB'), true);
  assert.equal(ob.numberInText(500, 'Deposit: 5000 THB'), false);
  const rec = { kind: 'issue', status: 'ok', main: ['1234'], from: null, to: null, model: null, dFrom: null, dTo: null,
    deposit: { amount: 3000, currency: 'THB' }, rent: null, delivery: null, km: null, fuel: null };
  const text = 'Rented #1234 Deposit 5 000 THB Rent 9000 Mileage 12345 km Fuel 80%';
  const r = ob.aiFix(rec, { kind: 'issue', plate: '1234', deposit: '5000', depositCur: 'THB', rent: '9000', km: '12345', fuel: '80' }, text);
  assert.deepEqual(r.diff.sort(), ['deposit', 'fuel', 'km', 'rent']);
  assert.equal(r.fix.deposit.amount, 5000);
  // Записанное Наблюдателем число есть в тексте — оставляем
  assert.deepEqual(ob.aiFix({ ...rec, deposit: { amount: 5000, currency: 'THB' } }, { kind: 'issue', deposit: '3000' }, 'Deposit 5000, extra 3000').diff, []);
  // Выдуманную сумму (её нет в тексте) не берём
  assert.deepEqual(ob.aiFix(rec, { kind: 'issue', rent: '7777' }, text).diff, []);
});

test('переписка и ответы боту — проверены без ИИ; сообщения портала не трогает', async () => {
  const chat = msg('ok thanks bro');
  const bot = msg('🔎 Please add: rent amount\n[portal #an1]');
  const answer = msg('Rent 9000', now - HOUR, bot);
  const seen = [];
  const out = await ob.checkObserver({ now, propose: an.proposeNow, ask: async (rows) => { seen.push(...rows.map((r) => r.id)); return []; } });
  assert.equal(check(chat).verdict, 'chat');
  assert.equal(check(answer).verdict, 'answer');
  assert.equal(check(bot), undefined, 'сообщение портала не проверяется');
  assert.ok(!seen.includes(chat) && !seen.includes(answer));
  assert.ok(out.chat >= 1 && out.answer >= 1);
});

// Подставной ИИ для непонятых сообщений: по тексту — действие
const none = { verdict: 'ok', kind: 'note', plate: '', plateFrom: '', plateTo: '', from: '', to: '', deposit: '', depositCur: '', rent: '', delivery: '',
  km: '', fuel: '', action: 'none', until: '', nextKm: '', works: [], amount: '', currency: '', dir: '', category: '', question: '', confidence: 95, why: 'тест' };
const asked = [];
let ai = {};
const fakeAi = async (rows) => rows.map((r, i) => ({ ...none, id: `M${i + 1}`, kind: r.kind, ...(ai[r.id] || {}) }));
const askAuthor = async (row, question) => { asked.push({ id: row.id, question }); return true; };

test('непонятые сообщения: ремонт до даты, сервисная книжка, поломка, доставка, деньги, вопрос автору', async () => {
  const v1 = vehicle('5501', 'Click 160');
  const v2 = vehicle('5502', 'PCX 160');
  vehicle('5503', 'ADV 350');
  const until = plusDays(5);
  const m1 = msg('#5501 отдали в ремонт, готово через 4-5 дней');
  const m2 = msg('#5502 поменяли масло и фильтр, следующее ТО на 61 000 км');
  const m3 = msg('#5503 у клиента не работает мотоцикл, звонил');
  const m4 = msg(`отвезти #5503 клиенту ${until.slice(8, 10)}.${until.slice(5, 7)}, получить 500 доставка`);
  const m5 = msg('заплатили за бензин 650 бат наличными');
  const m6 = msg('Rented Scoopy, from tomorrow, deposit 3000');
  ai = {
    [m1]: { action: 'repair_until', plate: '5501', until, why: 'В ремонте, готово через 4–5 дней' },
    [m2]: { action: 'service', plate: '5502', works: ['oil', 'oil_filter'], nextKm: '61000' },
    [m3]: { action: 'breakdown', plate: '5503', question: 'engine does not start' },
    [m4]: { action: 'delivery', plate: '5503', from: until, amount: '500', currency: 'THB' },
    [m5]: { action: 'money', amount: '650', currency: 'THB', dir: 'out', category: 'fuel' },
    [m6]: { verdict: 'unclear', action: 'ask', question: 'Which plate is the Scoopy?' }
  };
  const out = await ob.checkObserver({ now, propose: an.proposeNow, ask: fakeAi, askAuthor });

  // Ремонт до даты: техника в ремонте, «до» — из сообщения, в журнале действие с «Отменить»
  assert.equal(getVehicle(v1.id).repair, 'in_repair');
  assert.equal(getVehicle(v1.id).repairUntil, until);
  assert.equal(check(m1).verdict, 'parsed');
  // Сервисная книжка: запись с источником «group:…»
  const book = db.raw.prepare('SELECT * FROM vehicle_service WHERE source = ?').get(`group:${m2}`);
  assert.ok(book, 'запись в сервисной книжке');
  assert.equal(book.vehicle_id, v2.id);
  assert.match(book.note, /61,000 km/);
  // Поломка: задача менеджеру (не механику)
  const a3 = db.raw.prepare("SELECT * FROM analyst_actions WHERE key = ?").get(`act:breakdown:${m3}`);
  const d3 = JSON.parse(a3.data);
  const task = db.raw.prepare('SELECT * FROM internal_requests WHERE id = ?').get(d3.taskId);
  assert.equal(task.assignee_email, 'manager329@test.dev');
  assert.match(task.title, /поломка у клиента/);
  // Доставка: задача курьеру с днём
  const d4 = JSON.parse(db.raw.prepare('SELECT data FROM analyst_actions WHERE key = ?').get(`act:delivery:${m4}`).data);
  const t4 = db.raw.prepare('SELECT * FROM internal_requests WHERE id = ?').get(d4.taskId);
  assert.equal(t4.assignee_email, 'courier329@test.dev');
  assert.equal(t4.due, until);
  // Деньги: сам не вносит — вопрос в «Ждут вас»
  const h5 = db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE kind = 'cash'").get();
  assert.ok(h5, 'вопрос «Внести?»');
  assert.equal(JSON.parse(h5.data).amount, 650);
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM expenses').get().n, 0, 'в «Финансы» сам не внёс');
  // Не хватает данных — вопрос автору
  assert.deepEqual(asked.map((x) => x.id), [m6]);
  assert.equal(check(m6).verdict, 'author');
  assert.ok(out.parsed >= 4);

  // Точность: всё это Наблюдатель не понял, а это работа
  const acc = ob.observerAccuracy(iso(now - DAY), iso(now));
  assert.ok(acc.missed >= 5);
  assert.ok(acc.parsed >= 4);
});

test('деньги: «Внести» — только через окно «＋ Операция»; такая сумма уже в «Финансах» — не спрашивает', async () => {
  const h = db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE kind = 'cash'").get();
  await assert.rejects(() => an.decideHypothesis(h.id, 'yes', admin), /use_form/);
  await an.decideHypothesis(h.id, 'yes', admin, '', { formDone: true });
  assert.equal(db.raw.prepare('SELECT state FROM analyst_hypotheses WHERE id = ?').get(h.id).state, 'yes');

  db.raw.prepare(`INSERT INTO expenses (date, amount, currency, thb, category, by_email, created_at) VALUES (?, 420, 'THB', 420, 'wash', ?, ?)`)
    .run(today, admin.email, iso(now));
  const m = msg('помыли машину 420');
  ai = { [m]: { action: 'money', amount: '420', currency: 'THB', dir: 'out', category: 'wash' } };
  await ob.checkObserver({ now, propose: an.proposeNow, ask: fakeAi, askAuthor });
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM analyst_hypotheses WHERE key = ?').get(`cash:${m}`).n, 0, 'уже в «Финансах»');
  assert.equal(check(m).verdict, 'parsed');
});

test('поломка: менеджер закрыл задачу — заявка механику в «Сервис», один раз', async () => {
  const a = db.raw.prepare("SELECT * FROM analyst_actions WHERE key LIKE 'act:breakdown:%'").get();
  const d = JSON.parse(a.data);
  assert.equal(await an.breakdownTick(), 0, 'пока менеджер не решил — механику рано');
  db.raw.prepare("UPDATE internal_requests SET stage = 'done' WHERE id = ?").run(d.taskId);
  assert.equal(await an.breakdownTick(), 1);
  const job = db.raw.prepare("SELECT * FROM service_jobs WHERE auto_key = ?").get(`breakdown:${d.messageId}`);
  assert.ok(job, 'заявка механику');
  assert.match(job.title, /поломка у клиента/);
  assert.equal(await an.breakdownTick(), 0, 'второй раз не ставит');
});

test('«Отменить»: ремонт возвращается как был, задача курьеру отменена', async () => {
  const a1 = db.raw.prepare("SELECT * FROM analyst_actions WHERE key LIKE 'act:repair_until:%'").get();
  const d1 = JSON.parse(a1.data);
  await an.undoAction(a1.id, admin);
  assert.equal(getVehicle(d1.vehicleId).repair, 'ok');
  const a4 = db.raw.prepare("SELECT * FROM analyst_actions WHERE key LIKE 'act:delivery:%'").get();
  await an.undoAction(a4.id, admin);
  const d4 = JSON.parse(a4.data);
  assert.equal(db.raw.prepare('SELECT stage FROM internal_requests WHERE id = ?').get(d4.taskId).stage, 'lost');
});

test('старое сообщение (больше 2 дней): исправление записи — только вопрос; поломку уже не создаёт', async () => {
  vehicle('5504', 'Fino');
  const old = msg('Rented Fino #5504\nFrom: 01.11\nTo: 05.11', now - 20 * DAY);
  const oldBreak = msg('#5504 у клиента сломался', now - 19 * DAY);
  ai = {
    [old]: { verdict: 'fix', kind: 'issue', plate: '5504', from: '', to: '', confidence: 97, why: 'тест' },
    [oldBreak]: { action: 'breakdown', plate: '5504' }
  };
  // Подставим отличие: ИИ «видит» другую дату возврата
  ai[old].to = `${new Date(now).getUTCFullYear()}-11-06`;
  await ob.checkObserver({ now, propose: an.proposeNow, ask: fakeAi, askAuthor });
  assert.ok(db.raw.prepare('SELECT id FROM analyst_hypotheses WHERE key = ?').get(`obs:${old}`), 'старое — вопрос владельцу');
  assert.equal(db.raw.prepare('SELECT edited_by FROM wa_messages WHERE id = ?').get(old).edited_by, null, 'сам не правит');
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM analyst_actions WHERE key = ?').get(`act:breakdown:${oldBreak}`).n, 0);
});

test('шаг 3: ремонт без даты — дата из сообщения группы; иначе вопрос «до какого числа?»; «готово» снимает ремонт', async () => {
  assert.equal(await acts.repairUntilIn('Honda in garage, ready in 3 days', iso(now)), plusDays(3));
  assert.equal(await acts.repairUntilIn('отдали в ремонт, готово через 4–5 дней', iso(now)), plusDays(5));
  assert.equal(await acts.repairUntilIn('просто текст', iso(now)), null);

  const v = vehicle('5600', 'Lead 125');
  // В ремонте без даты (старые записи, Автопрокат): в портале «до» теперь обязательно
  db.raw.prepare("UPDATE fleet_vehicles SET repair = 'in_repair', repair_until = NULL WHERE id = ?").run(v.id);
  msg('#5600 in garage, ready in 3 days', now - HOUR);
  // «через 3 дня» — от дня сообщения (за час до «сейчас» после полуночи по Бангкоку это вчера)
  const until3 = new Date(Date.parse(`${todayIso(new Date(now - HOUR))}T00:00:00Z`) + 3 * DAY).toISOString().slice(0, 10);
  fresh();
  const snap = await getPortalSnapshot();
  const car = snap.cars.find((c) => c.plate === '5600');
  assert.ok(car.repair?.noDate, 'в ремонте без даты');
  const props = [];
  const hyps = [];
  await acts.repairProposals(snap, now, props, hyps);
  const p = props.find((x) => x.data.plate === '5600');
  assert.equal(p.rule, 'repair_group_date');
  assert.equal(p.data.until, until3);
  assert.equal(await an.proposeNow(p), 'applied');
  assert.equal(getVehicle(v.id).repairUntil, until3);

  // Ответы на вопросы о ремонте: дата — «до», «ready» — закончен, «not ready yet» — непонятно
  assert.deepEqual(aq.ruleAnswer('repair_late', 'ready', now), { action: 'done', date: null });
  assert.equal(aq.ruleAnswer('repair_date', `until ${plusDays(4).slice(8, 10)}.${plusDays(4).slice(5, 7)}`, now).action, 'until');
  assert.equal(aq.ruleAnswer('repair_late', 'not ready yet', now), null);
});

test('шаг 4: «Agent» без имени — заявка агента с той же моделью и датой — отмечает сам', async () => {
  const role = access.saveRole({ name: 'Test outside agent 329', perms: { agent_mode: 'on', op_booking: 'edit' } }, admin.email);
  const src = saveSource({ name: 'Test Reef Desk', kind: 'agent', code: 'testreef' });
  access.saveStaff({ name: 'Reef Agent', email: 'reef329@test.dev', roleId: role.id, sourceId: src, whatsapp: '66810009001' }, admin.email, opts);
  const from = plusDays(10);
  db.createRequest({ channel: 'site', clientName: 'Test Client', model: 'Toyota Yaris', dateFrom: from, dateTo: plusDays(13), sourceRef: 'testreef', kind: 'booking' });
  db.raw.prepare(`INSERT INTO agent_marks (ref, kind, state, plates, model, date_from, date_to, contact, report_at, hint, created_at, updated_at)
    VALUES ('group:A329', 'booking', 'ask', '7701', 'Toyota Yaris', ?, ?, '+66 80 000 0002', ?, '', ?, ?)`).run(from, plusDays(13), iso(now), iso(now), iso(now));
  const props = [];
  const hyps = [];
  await acts.agentProposals(now, props, hyps);
  const p = props.find((x) => x.key === 'act:agent:group:A329');
  assert.ok(p, 'один уверенный агент — сам');
  assert.equal(p.data.agentName, 'Reef Agent');
  assert.equal(await an.proposeNow(p), 'applied');
  assert.equal(db.raw.prepare("SELECT state FROM agent_marks WHERE ref = 'group:A329'").get().state, 'set');
});

test('вывод Аналитика по действию и деньгам: варианты ответа и факты из сообщения', async () => {
  const rs = await import('../src/analystReason.js');
  const cash = { id: 1, kind: 'cash', rule: 'cash_msg', confidence: 80,
    data: { messageId: 'T329_x', ts: iso(now), author: 'Test Courier', text: 'paid fuel 300 for #4321', plate: '4321', amount: 300, currency: 'THB', dir: 'out', category: 'fuel', day: today, aiWhy: 'fuel paid', aiConf: 85 } };
  assert.deepEqual(rs.optionsOf(cash).map((o) => o.key), ['yes', 'no']);
  const p = rs.paramsOf('cash', cash.data);
  assert.equal(p.msg, 'T329_x');
  assert.equal(p.acc.kind, 'expense');
  const facts = await rs.factsOf(cash);
  assert.ok(facts.some((f) => f.k === 'act'), 'как ИИ понял сообщение — факт');
  assert.equal(rs.ruleReason(cash, facts, rs.optionsOf(cash)).pick, 'yes');

  const agent = { id: 2, kind: 'act', rule: 'agent_detect', confidence: 70,
    data: { mode: 'agent', ref: 'group:T329_y', plate: '4321', from: today, to: plusDays(3), best: 'a1',
      agents: [{ id: 'a1', name: 'Agent One', reasons: ['name'] }, { id: 'a2', name: 'Agent Two', reasons: [] }] } };
  assert.deepEqual(rs.optionsOf(agent).map((o) => o.key), ['a1', 'a2', 'none']);
  assert.equal(rs.paramsOf('act', agent.data).msg, 'T329_y');
  const af = await rs.factsOf(agent);
  assert.equal(af.filter((f) => f.k === 'agent').length, 1, 'совпадение только у первого агента');

  const over = { id: 3, kind: 'act', rule: 'repair_overlap', confidence: 60,
    data: { mode: 'repair_overlap', plate: '4321', until: plusDays(5), what: 'booking', from: plusDays(2), to: plusDays(6), shortUntil: plusDays(1),
      variants: [{ plate: '5555', model: 'Honda Click', same: true }], best: 'move:5555' } };
  assert.deepEqual(rs.optionsOf(over).map((o) => o.key), ['move:5555', 'shorten', 'self']);
});
