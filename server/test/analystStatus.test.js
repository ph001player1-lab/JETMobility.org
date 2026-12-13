// 🔎 Аналитик — вопросы о статусе словами (решение 13.12): «ремонт закончен» из рабочей группы, варианты статусов
// с источниками, ответ из окна портала (formDone), строки Аналитика под предупреждениями «Обзора». Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const journal = await import('../src/journal/journal.js');
const { serviceDoneOf } = await import('../src/journal/parse.js');
const an = await import('../src/analyst.js');
const st = await import('../src/analystStatus.js');
const { analystNotes } = await import('../src/analystOverview.js');
const { saveVehicle, getVehicle, setRepair } = await import('../src/fleetStore.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { invalidateStatuses } = await import('../src/vehicleStatus.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { bangkokDay } = await import('../src/util.js');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const admin = { email: 'admin313@test.dev', name: 'Test Admin', role: 'admin' };
const HOUR = 3600e3;
const DAY = 24 * HOUR;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const dayIso = (offset) => bangkokDay(now + offset * DAY);
db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: '111@g.us' }));
// Автопроката нет — сверка с ним не мешает
_setWsSnapshot(null);

let n = 0;
const report = (text, ms) => {
  const id = `T313_${++n}`;
  journal.storeMessage({ id, source: 'live', ts: iso(ms), author: '66800000031', authorName: 'Test Mechanic', text, mediaCount: 0 });
  return id;
};
const hyp = (data, { rule = 'needs_check', target = `car:${data.plate}`, conf = 70 } = {}) => Number(run(`INSERT INTO analyst_hypotheses
  (at, key, rule, kind, target, data, confidence, state) VALUES (?, ?, ?, 'status', ?, ?, ?, 'open')`,
iso(now), `t313:${++n}`, rule, target, JSON.stringify(data), conf).lastInsertRowid);
const reset = () => { for (const t of ['analyst_actions', 'analyst_hypotheses', 'analyst_questions']) run(`DELETE FROM ${t}`); };

test('«ремонт закончен / готова к аренде» — понимает; «ещё не», «будет», «нужен» — нет', () => {
  for (const s of ['Power unit repair completed, ready for rent.', 'Ready for rent #5961', 'Ремонт закончен, можно выдавать', 'Repair done']) {
    assert.equal(serviceDoneOf(s), true, s);
  }
  for (const s of ['Repair is not finished yet', 'Will be ready for rent tomorrow', 'Ремонт ещё не закончен', 'Need repair, brakes', 'Ready for rent after the oil change']) {
    assert.equal(serviceDoneOf(s), false, s);
  }
});

test('варианты статуса: ремонт и «готова» в группе — «свободна» (💬) и «в сервисе» (🟦); бронь только в Автопрокате — «бронь» и «брони нет»', () => {
  const car = { plate: '5961', portalStatus: 'service', repair: { from: iso(now - 2 * DAY), until: dayIso(2) } };
  const d = { mode: 'service_done', plate: '5961', portalStatus: 'service', msgAt: iso(now - HOUR), best: 'free' };
  const opts = st.statusOptions(d, car, now);
  assert.deepEqual(opts.map((o) => [o.key, o.srcs, o.act]), [['free', ['group'], 'end_service'], ['service', ['portal'], 'portal']]);
  assert.equal(opts[0].from, d.msgAt, '«свободна» — со времени сообщения группы');
  assert.equal(opts[1].to, dayIso(2), '«в сервисе» — до даты механика');
  assert.equal(st.bestKey(d, opts), 'free');
  const wb = { mode: 'ws_booking', plate: '5961', from: dayIso(5), to: dayIso(9), best: 'reserve' };
  assert.deepEqual(st.statusOptions(wb, car, now).map((o) => [o.key, o.act]), [['reserve', 'form'], ['none', 'no_booking']]);
  // Старый вопрос «верно: портал / Автопрокат» — к статусу словами
  const old = { plate: '5961', portalStatus: 'rent', wsStatus: 'free', best: 'portal' };
  const rent = { plate: '5961', portalStatus: 'rent', wsStatus: 'free', holder: { kind: 'rent', from: iso(now - DAY), to: dayIso(3) }, until: dayIso(3) };
  const o2 = st.statusOptions(old, rent, now);
  assert.deepEqual(o2.map((o) => [o.key, o.act]), [['free', 'ws'], ['rent', 'portal']]);
  assert.equal(st.bestKey(old, o2), 'rent');
  assert.equal(st.optionOf(old, o2, 'ws').key, 'free');
});

test('ремонт закончен в группе: снимает ремонт сам со времени сообщения; «Отменить» — ремонт с прежним «до»', async () => {
  reset();
  db.setSetting('analyst.dry', '0');
  const v = saveVehicle({ plate: '5961', type: 'scooter', brand: 'Test', model: 'Bike 5961', clientModel: 'Test Bike 5961' }, admin.email);
  setRepair(v.id, 'in_repair', admin.email, dayIso(2), iso(now - 2 * DAY));
  invalidateStatuses();
  invalidateFleet();
  const msgAt = now - 3 * HOUR;
  report('#5961 Power unit repair completed, ready for rent.', msgAt);
  await an.scanAnalyst(now);
  const a = db.raw.prepare("SELECT * FROM analyst_actions WHERE rule = 'group_service_done'").get();
  assert.ok(a, 'действие Аналитика есть');
  assert.equal(a.state, 'applied');
  assert.equal(a.confidence, 95);
  assert.equal(getVehicle(v.id).repair, 'ok', 'ремонт снят');
  assert.equal(JSON.parse(a.data).freeAt, iso(msgAt), 'свободна — со времени сообщения');
  // Под предупреждением «Обзора» — «исправил сам», с номером действия для «Отменить»
  const [p] = analystNotes([{ code: 'repair_late', title: 'Repair overdue', plate: '5961', target: { tab: 'fleet', q: '5961' } }], 'ru', now);
  assert.equal(p.an.state, 'fixed');
  assert.equal(p.an.action, a.id);
  assert.match(p.an.text, /исправил сам/);
  an.undoAction(a.id, admin);
  const back = getVehicle(v.id);
  assert.equal(back.repair, 'in_repair');
  assert.equal(back.repairUntil, dayIso(2), 'прежнее «до»');
  // Отменённое снова не делает
  invalidateStatuses();
  invalidateFleet();
  await an.scanAnalyst(now);
  assert.equal(getVehicle(v.id).repair, 'in_repair');
});

test('ответ из окна портала (formDone): записан без изменения портала; без окна — «use_form»', async () => {
  reset();
  const id = hyp({ mode: 'ws_booking', plate: '5962', model: 'Test Bike', from: dayIso(5), to: dayIso(9), sig: 'sig5962', best: 'reserve' }, { rule: 'ws_only_booking' });
  await assert.rejects(an.decideHypothesis(id, 'reserve', admin), (err) => err.code === 'use_form' || err.message === 'use_form' || err.status === 409);
  assert.equal(await an.decideHypothesis(id, 'reserve', admin, '', { formDone: true }), true);
  const row = db.raw.prepare('SELECT state, answer, data FROM analyst_hypotheses WHERE id = ?').get(id);
  assert.equal(row.state, 'yes');
  assert.equal(row.answer, 'reserve');
  assert.equal(JSON.parse(row.data).applied.form, true);
});

test('строка Аналитика под предупреждением: ждёт ответа, спросил в группе, план, подсказка; заявка — по номеру', () => {
  reset();
  const p = (extra) => ({ title: 'Warning', level: 'warning', ...extra });
  const h = hyp({ plate: '5963', model: 'Test Car', portalStatus: 'rent', wsStatus: 'free', best: 'ws' }, { conf: 70 });
  run(`INSERT INTO analyst_questions (at, key, plate, question, state, asked_at) VALUES (?, 't313:q', '5964', 'Was it returned?', 'asked', ?)`, iso(now), iso(now - HOUR));
  run(`INSERT INTO analyst_actions (at, key, rule, kind, target, data, confidence, state) VALUES (?, 't313:a', 'link_model_dates', 'link', 'req:77', ?, 95, 'planned')`,
    iso(now), JSON.stringify({ requestId: 77, ref: 'group:x', c: { plate: '5965', model: 'Test Scooter' } }));
  const out = analystNotes([
    p({ code: 'needs_check', plate: '5963' }),
    p({ code: 'rent_overdue', target: { tab: 'fleet', q: '5964' } }),
    p({ code: 'req_unlinked', req: 77 }),
    p({ code: 'needs_check', plate: '5966' }),
    p({ type: 'tax', plate: '5967' }),
    p({ code: 'something_new' }),
    p({ code: 'analyst_hyp', hyp: h })
  ], 'en', now);
  assert.deepEqual(out.map((x) => x.an.state), ['waiting', 'asked', 'planned', 'thinks', 'thinks', 'needs', 'waiting']);
  assert.equal(out[0].an.hyp, h);
  assert.match(out[0].an.text, /waits for your answer: Test Car #5963: free/);
  assert.match(out[1].an.text, /asked in the work group/);
  assert.match(out[2].an.text, /trial mode/);
  assert.match(out[4].an.text, /^⏳/, 'налог: Аналитик сам ищет продление');
  assert.equal(out[6].an.hyp, h, 'вопрос самого Аналитика — свой');
  // Список «Обзора» не меняется: строка — у копии
  const src = [p({ code: 'needs_check', plate: '5963' })];
  analystNotes(src, 'en', now);
  assert.equal(src[0].an, undefined);
});
