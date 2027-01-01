// Решение владельца 24.12: 1) выдача закрывает бронь только того же клиента — чужая бронь остаётся вместе
// с предоплатой; 2) две брони поменялись машинами — Аналитик переносит старую туда, где она в Автопрокате.
// Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const an = await import('../src/analyst.js');
const { hypQuestionText } = await import('../src/analystQuestions.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet, getPortalSnapshot } = await import('../src/fleet.js');
const { addStatusEvent, invalidateStatuses, statusHistories, contactOf } = await import('../src/vehicleStatus.js');
const { storeMessage } = await import('../src/journal/journal.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { bangkokDay } = await import('../src/util.js');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const get = (sql, ...args) => db.raw.prepare(sql).get(...args);
const admin = { email: 'admin485@test.dev', name: 'Test Admin', role: 'admin' };
const DAY = 24 * 3600e3;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const dayIso = (offset) => bangkokDay(now + offset * DAY);
const dmy = (d) => `${d.slice(8)}.${d.slice(5, 7)}.${d.slice(2, 4)}`;
db.setSetting('analyst.dry', '0');

let ws = [];
const setWs = () => _setWsSnapshot({ updatedAt: iso(now), windowFrom: iso(now - 20 * DAY), windowTo: iso(now + 180 * DAY), cars: ws });
const wsCar = (plate, list) => ({ plate, status: 'free', segments: list.map(([a, b]) => ({ kind: 'reserve', from: `${dayIso(a)}T09:00:00.000Z`, to: `${dayIso(b)}T09:00:00.000Z` })) });
const fresh = () => { invalidateStatuses(); invalidateFleet(); };
const car = (plate, model = 'Twin 350') => {
  const v = saveVehicle({ plate, type: 'scooter', brand: 'Test', model, clientModel: `Test ${model}` }, admin.email);
  fresh();
  return v;
};
const snapOf = async (plate) => { fresh(); return (await getPortalSnapshot()).cars.find((c) => c.plate === plate); };
const X = { clientName: 'Client X', clientPhone: '+66 80 000 4401' };
const Y = { clientName: 'Client Y', clientPhone: '+66 80 000 4302' };
/** Перенос из Автопроката: операция без денег в портале и её бронь */
function imported(v, from, to, client, at) {
  const op = run(`INSERT INTO op_drafts (staff_email, status, form, history, created_at, updated_at, done_at) VALUES ('a@test.dev', 'done', ?, '[]', ?, ?, ?)`,
    JSON.stringify({ kind: 'booking', vehicleId: v.id, paid: '0', wsImport: { importId: 1, prepaid: 0 }, prepay: { imported: true, paid: 0 } }), iso(at), iso(at), iso(at)).lastInsertRowid;
  const e = addStatusEvent(v, { kind: 'reserve', from, to, ...client, opId: Number(op) }, admin, at);
  return { op: Number(op), event: e.id };
}
const report = (id, ts, lines) => storeMessage({ id, source: 'live', ts: iso(ts), author: '66800009999', authorName: 'Tester', text: lines.join('\n'), mediaCount: 0 });

test('байк выдали другому клиенту: чужая бронь на эти дни живёт, своя — выполнена; те же даты с другим номером — тот же заказ', () => {
  const v = car('8501');
  addStatusEvent(v, { kind: 'reserve', from: dayIso(-1), to: dayIso(12), ...Y }, admin, now - 20 * DAY);
  addStatusEvent(v, { kind: 'rent', to: dayIso(6), ...X }, admin, now - 2 * DAY);
  const h = () => { fresh(); return statusHistories(Date.now()).get('8501'); };
  assert.equal(h().bookings.length, 1, 'бронь клиента Y осталась');
  assert.equal(h().rent.bookings.length, 0);
  const w = car('8502');
  addStatusEvent(w, { kind: 'reserve', from: dayIso(-2), to: dayIso(6), ...Y }, admin, now - 20 * DAY);
  addStatusEvent(w, { kind: 'rent', to: dayIso(6), ...X }, admin, now - 2 * DAY);
  fresh();
  assert.equal(statusHistories(Date.now()).get('8502').bookings.length, 0, 'даты совпали — номер мужа или агента, бронь выполнена');
});

test('телефон с неразрывными дефисами и невидимыми знаками читается целиком', () => {
  assert.equal(contactOf('\u202a+7\u00a0900\u00a0000\u201100\u201105\u202c').phone, '+79000000005');
});

test('обмен машинами: новая бронь на 8512, старая в Автопрокате уже на 8511 — переносит сам, «Отменить» — как было', async () => {
  const a = car('8511');
  const b = car('8512');
  const old = now - 6 * DAY;
  // Клиент X был на 8511, клиент Y — на 8512
  const x = imported(a, dayIso(15), dayIso(36), X, old);
  const y = imported(b, dayIso(27), dayIso(35), Y, old);
  // Отчёт группы: клиент X теперь на 8512
  report('SWAP1', now - 3 * DAY, ['Booking', 'Test Twin 350 #8512', '', `From: ${dmy(dayIso(15))}`, `To: ${dmy(dayIso(36))}`, '22 days', '', 'Rent: 15,000 thb', '', 'Contact', '+66 80 000 4401']);
  ws = [wsCar('8511', [[27, 35]]), wsCar('8512', [[14, 40]])];
  setWs();
  fresh();
  await an.scanAnalyst();
  const act = get("SELECT * FROM analyst_actions WHERE rule = 'booking_swap'");
  assert.ok(act, 'сделал сам');
  assert.equal(act.state, 'applied');
  const plan = async (p) => (await snapOf(p)).plan.filter((i) => i.kind === 'reserve' && i.src !== 'ws').map((i) => `${i.from} ${i.client?.phone?.replace(/\D/g, '').slice(-4)}`);
  assert.deepEqual(await plan('8511'), [`${dayIso(27)} 4302`], 'клиент Y — на 8511');
  assert.deepEqual(await plan('8512'), [`${dayIso(15)} 4401`], 'клиент X — только на 8512');
  assert.equal(get('SELECT state FROM op_drafts WHERE id = ?', x.op).state, 'cancelled', 'старая операция X закрыта');
  assert.equal(JSON.parse(get('SELECT form FROM op_drafts WHERE id = ?', y.op).form).vehicleId, a.id, 'операция Y — на 8511');
  assert.equal(get("SELECT COUNT(*) AS n FROM analyst_hypotheses WHERE state = 'open' AND rule IN ('booking_overlap', 'booking_moved')").n, 0, 'лишних вопросов нет');

  const movedByRule = get("SELECT id FROM analyst_actions WHERE rule = 'booking_moved' AND state = 'applied'");
  await an.undoAction(act.id, admin);
  if (movedByRule) await an.undoAction(movedByRule.id, admin);
  assert.deepEqual((await plan('8511')), [`${dayIso(15)} 4401`]);
  assert.deepEqual((await plan('8512')), [`${dayIso(15)} 4401`, `${dayIso(27)} 4302`]);
  assert.equal(get('SELECT state FROM op_drafts WHERE id = ?', x.op).state, null);
  assert.equal(JSON.parse(get('SELECT form FROM op_drafts WHERE id = ?', y.op).form).vehicleId, b.id);
});

test('Автопрокат обмен не подтверждает — сам не переносит, остаётся вопрос', async () => {
  for (const t of ['analyst_actions', 'analyst_hypotheses', 'analyst_questions']) run(`DELETE FROM ${t}`);
  // Такая же 8521 занята: была бы свободна, бронь переехала бы на неё сама (#873, bookingMoved.test.js)
  addStatusEvent(car('8521', 'Solo 300'), { kind: 'rent', to: dayIso(60), clientName: 'Client Z', clientPhone: '+66 80 000 4403' }, admin, now - 2 * DAY);
  const b = car('8522', 'Solo 300');
  imported(b, dayIso(27), dayIso(35), { ...Y, clientPhone: '+66 80 000 4303' }, now - 6 * DAY);
  report('SWAP2', now - 3 * DAY, ['Booking', 'Test Solo 300 #8522', '', `From: ${dmy(dayIso(15))}`, `To: ${dmy(dayIso(36))}`, '22 days', '', 'Rent: 15,000 thb', '', 'Contact', '+66 80 000 4402']);
  ws = [wsCar('8522', [[14, 40]])];
  setWs();
  fresh();
  await an.scanAnalyst();
  assert.equal(get("SELECT COUNT(*) AS n FROM analyst_actions WHERE rule = 'booking_swap'").n, 0);
  const h = get("SELECT * FROM analyst_hypotheses WHERE target = 'car:8522' AND state = 'open'");
  // Телефоны разные — это точно два клиента: спрашиваем не «дубль?», а какой брони дать другую машину (решение 29.12)
  assert.equal(h?.rule, 'booking_clash', 'вопрос о двух бронях');
  assert.match(hypQuestionText({ ...h, data: JSON.parse(h.data) }), /Which booking gets another vehicle\?/);
});
