// 🔎 Аналитик: ошибка в месяце в датах отчёта группы (решение владельца 17.12). «To: 04.11» в замене от 29.11
// и продление «05.11–17.11» от 12.12: дни, сумма, продолжение прошлой аренды и Автопрокат сходятся с датами
// месяцем позже — исправляет запись сам (95%), «Отменить» возвращает; без Автопроката — вопрос (80%).
// Вопрос «вернули?» в группе — с откуда взят срок. Данные выдуманные
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const journal = await import('../src/journal/journal.js');
const an = await import('../src/analyst.js');
const dt = await import('../src/analystDateTypos.js');
const { overdueWhy } = await import('../src/analystQuestions.js');
const { recordOf } = await import('../src/analystObserver.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { statusHistories, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const admin = { email: 'admin372@test.dev', name: 'Test Admin', role: 'admin' };
const NOW = Date.parse('2026-12-17T05:00:00Z');
const row = (id) => db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(id);
const fresh = () => { invalidateStatuses(); invalidateFleet(); };
const reset = () => { for (const t of ['analyst_actions', 'analyst_hypotheses', 'analyst_questions']) run(`DELETE FROM ${t}`); };
db.setSetting('analyst.dry', '0');
const ws = (on) => _setWsSnapshot(on ? { updatedAt: '2026-12-17T05:00:00.000Z', windowFrom: '2026-11-01T00:00:00.000Z', windowTo: '2027-01-30T00:00:00.000Z',
  cars: [{ id: 'w9721', plate: '9721', model: 'Honda X-ADV', status: 'rent', segments: [{ kind: 'rent', from: '2026-11-28T05:00:00.000Z', to: '2026-12-17T09:00:00.000Z' }] }] } : null);

saveVehicle({ plate: '9720', type: 'scooter', brand: 'Kawasaki', model: 'Versys', clientModel: 'Kawasaki Versys' }, admin.email);
saveVehicle({ plate: '9721', type: 'scooter', brand: 'Honda', model: 'X-ADV', clientModel: 'Honda X-ADV' }, admin.email);

const SWAP = `Changed the bikes
From: Kawasaki Versys #9720
To: Honda Xadv750 #9721

From: 28.11.26
To: 04.11.26
7 days

1,350 thb per day
Rent: 9,450 thb

×××××-×××××-×××××

Kawasaki Versys #9720

From: 23.11.26
To: 28.11.26
5 days

1,180 thb per day
Extension: 5,900 thb`;
const EXT = `Extension
Honda Xadv750 #9721
From: 05.11.26
To: 17.11.26
13 days

1,000 thb per day
Extension: 13,000 thb`;
const store = (id, ts, text) => journal.storeMessage({ id, source: 'live', ts, author: '66800000072', authorName: 'Test Writer', text, mediaCount: 0 });
store('T372_SWAP', '2026-11-29T09:00:00.000Z', SWAP);
store('T372_EXT', '2026-12-12T09:00:00.000Z', EXT);

test('месяц позже: тот же день, 31-е без такого дня — нет, декабрь → январь', () => {
  assert.equal(dt.plusMonth('2026-11-04'), '2026-12-04');
  assert.equal(dt.plusMonth('2026-12-04'), '2027-01-04');
  assert.equal(dt.plusMonth('2026-01-31'), null);
});

test('признаки ошибки: «To» раньше «From»; продление кончилось задолго до отчёта; поздний отчёт о продолжении — не ошибка', () => {
  assert.deepEqual(dt.typoCandidate('changed', '2026-11-28', '2026-11-04', '2026-11-29'), { from: '2026-11-28', to: '2026-12-04', why: 'to_before_from' });
  assert.deepEqual(dt.typoCandidate('extension', '2026-11-05', '2026-11-17', '2026-12-12', '2026-12-04'),
    { from: '2026-12-05', to: '2026-12-17', why: 'ended_before_report' });
  assert.equal(dt.typoCandidate('extension', '2026-12-01', '2026-12-10', '2026-12-14', '2026-11-30'), null, 'поздний отчёт: продолжает прошлую аренду');
  assert.equal(dt.typoCandidate('issue', '2026-12-10', '2026-12-20', '2026-12-11'), null, 'обычные даты');
  assert.equal(dt.typoCandidate('issue', '2026-12-10', '2026-12-12', '2026-12-13'), null, 'отчёт на день позже — не ошибка');
  assert.equal(dt.typoCandidate('issue', '2026-12-11', '2026-12-14', '2026-12-17'), null, 'поздний отчёт о прошлой аренде — не ошибка');
});

test('без Автопроката: только вопрос (80%) с датами месяцем позже', () => {
  reset();
  ws(false);
  const out = [];
  const hyps = [];
  dt.dateTypoProposals(NOW, out, hyps);
  assert.equal(out.length, 0);
  const swap = hyps.find((h) => h.target === 'msg:T372_SWAP');
  const ext = hyps.find((h) => h.target === 'msg:T372_EXT');
  assert.equal(swap.confidence, 80);
  assert.deepEqual(swap.data.dateTypo.now, { from: '2026-11-28', to: '2026-12-04' });
  assert.deepEqual(swap.data.dateTypo.checks, { days: true, sum: true, cont: null, ws: null });
  assert.deepEqual(ext.data.dateTypo.now, { from: '2026-12-05', to: '2026-12-17' });
  assert.deepEqual(ext.data.dateTypo.checks, { days: true, sum: true, cont: true, ws: null }, 'продление — сразу после 04.12 (уже с исправлением)');
});

test('Автопрокат подтверждает — исправляет сам (95%): аренда до 17.12; «Отменить» возвращает запись', async () => {
  reset();
  ws(true);
  const out = [];
  const hyps = [];
  dt.dateTypoProposals(NOW, out, hyps);
  assert.equal(hyps.length, 0);
  assert.deepEqual(out.map((p) => p.confidence), [95, 95]);
  assert.equal(out[1].data.dateTypo.wsTo, '2026-12-17');

  await an.scanAnalyst(NOW);
  const acts = db.raw.prepare("SELECT * FROM analyst_actions WHERE rule = 'date_typo' AND state = 'applied' ORDER BY id").all();
  assert.equal(acts.length, 2, 'обе записи исправлены');
  assert.equal(recordOf(row('T372_SWAP')).dTo, '2026-12-04');
  assert.equal(recordOf(row('T372_EXT')).dFrom, '2026-12-05');
  assert.equal(recordOf(row('T372_EXT')).dTo, '2026-12-17');
  assert.equal(row('T372_EXT').edited_by, 'ai:analyst');
  fresh();
  assert.equal(statusHistories().get('9721').rent?.until, '2026-12-17', 'аренда в портале — до 17.12');
  const chk = db.raw.prepare("SELECT verdict FROM analyst_obs_checks WHERE message_id = 'T372_EXT'").get();
  assert.equal(chk?.verdict, 'ok', 'ошибка автора, не Наблюдателя');

  // Следующий обход ничего нового не предлагает
  const again = [];
  dt.dateTypoProposals(NOW, again, []);
  assert.equal(again.length, 0);

  // Группа узнаёт, откуда срок
  const why = overdueWhy({ plate: '9721' }, { cars: [{ plate: '9721', segments: [{ kind: 'rent', from: '2026-11-28T05:00:00.000Z', to: '2026-12-17T09:00:00.000Z' }] }] }, NOW);
  assert.equal(why, 'extension report of 12.12: 05.12–17.12; Avtoprokat: until 17.12 16:00');
  assert.equal(overdueWhy({ plate: '9721' }, null, NOW), 'extension report of 12.12: 05.12–17.12', 'без Автопроката — только отчёт');

  an.undoAction(acts[1].id, admin);
  assert.equal(recordOf(row('T372_EXT')).dTo, '2026-11-17', '«Отменить» вернул запись');
  assert.equal(row('T372_EXT').edited_by, null);
  ws(false);
});
