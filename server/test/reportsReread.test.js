// Решение владельца 24.12 (#485–#488): разовые правки — даты отчётов по новому разбору, старые вопросы по записям сняты,
// ИИ прочитает отчёты ещё раз; бронь с чужими датами — снова по отчёту. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
await import('../src/analyst.js');
await import('../src/analystQuestions.js');
await import('../src/analystObserver.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet, getPortalSnapshot } = await import('../src/fleet.js');
const { invalidateStatuses } = await import('../src/vehicleStatus.js');
const { storeMessage, setRecord } = await import('../src/journal/journal.js');
const { rereadReports488, fixSwap486 } = await import('../src/oneOffFixes.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { bangkokDay } = await import('../src/util.js');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const get = (sql, ...args) => db.raw.prepare(sql).get(...args);
const DAY = 24 * 3600e3;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const dayIso = (n) => bangkokDay(now + n * DAY);
const dmy = (d) => `${d.slice(8)}.${d.slice(5, 7)}.${d.slice(2, 4)}`;
const rec = (id) => { const r = get('SELECT kind, status, data, edited_by FROM wa_messages WHERE id = ?', id); return { ...r, f: JSON.parse(r.data).fields }; };
const report = (id, ts, lines) => storeMessage({ id, source: 'live', ts: iso(ts), author: '66800009999', authorName: 'Tester', text: lines.join('\n'), mediaCount: 0 });
/** Как записал прежний разбор: другие поля при том же тексте */
const old = (id, change, editedBy = null) => {
  const r = get('SELECT kind, status, data FROM wa_messages WHERE id = ?', id);
  const data = JSON.parse(r.data);
  setRecord(id, { kind: change.kind || r.kind, status: r.status, data: { ...data, fields: { ...data.fields, ...change.fields } }, editedBy, editedAt: editedBy ? iso(now) : null });
};
const booking = (plate, from, to) => ['Booking', `Honda ADV 350 #${plate}`, `From: ${from}`, `To: ${to}`, 'Rent: 7,000 thb'];
for (const plate of ['8801', '8802', '8803', '8804']) saveVehicle({ plate, type: 'scooter', brand: 'Honda', model: 'ADV 350', clientModel: 'Honda ADV 350' }, 'a@test.dev');
invalidateStatuses(); invalidateFleet();

test('даты — по новому разбору; правки человека и чужие суммы не трогаем; старые вопросы сняты, отчёты — ИИ заново', async () => {
  const [a, b] = [dayIso(10), dayIso(14)];
  // «3.01.217» прежний разбор записал как год 217
  report('RR1', now - 2 * DAY, booking('8801', dmy(a), dmy(b)));
  old('RR1', { fields: { from: `217${a.slice(4)}` } });
  // Дополнял Аналитик: испорченная дата исправляется, остальное — как он записал
  report('RR2', now - 2 * DAY, booking('8802', dmy(a), dmy(b)));
  old('RR2', { fields: { from: `217${a.slice(4)}`, to: dayIso(20) } }, 'ai:analyst');
  // Исправил человек — не трогаем
  report('RR3', now - 2 * DAY, booking('8803', dmy(a), dmy(b)));
  old('RR3', { fields: { from: dayIso(11) } }, 'boss@test.dev');
  // Суммы раньше прочитали иначе — решает ИИ, код не меняет
  report('RR4', now - 2 * DAY, booking('8804', dmy(a), dmy(b)));
  old('RR4', { fields: { from: dayIso(12), money: [{ kind: 'rent', thb: 1 }] } });

  const hyp = (key, target) => Number(run(`INSERT INTO analyst_hypotheses (at, key, rule, kind, target, data, confidence, state)
    VALUES (?, ?, 'obs_fix', 'obs', ?, '{}', 70, 'open')`, iso(now), key, target).lastInsertRowid);
  const h1 = hyp('obs:RR1', 'msg:RR1');
  const h2 = hyp('obs:RR4', 'msg:RR4');
  const ask = db.raw.prepare("INSERT INTO analyst_questions (at, key, deal, msg_id, question, state) VALUES (?, ?, ?, ?, 'q', ?)");
  ask.run(iso(now), `hyp:${h1}:1`, `hyp:${h1}`, 'RR1', 'queued');
  ask.run(iso(now), `hyp:${h2}:1`, `hyp:${h2}`, 'RR4', 'asked');
  for (const [id, verdict] of [['RR1', 'asked'], ['RR3', 'ok'], ['RR4', 'asked']]) {
    run('INSERT OR REPLACE INTO analyst_obs_checks (message_id, at, ts, verdict) VALUES (?, ?, ?, ?)', id, iso(now), iso(now - 2 * DAY), verdict);
  }

  await rereadReports488(now);
  assert.equal(rec('RR1').f.from, a);
  assert.equal(rec('RR1').f.to, b);
  assert.equal(rec('RR1').edited_by, null);
  assert.deepEqual([rec('RR2').f.from, rec('RR2').f.to, rec('RR2').edited_by], [a, dayIso(20), 'ai:analyst']);
  assert.equal(rec('RR3').f.from, dayIso(11));
  assert.equal(rec('RR4').f.from, dayIso(12));
  // Вопрос, который ещё не ушёл, снят, а ключ свободен для нового; отправленный ждёт ответа
  assert.equal(get('SELECT state FROM analyst_hypotheses WHERE id = ?', h1).state, 'gone');
  assert.equal(get('SELECT id FROM analyst_hypotheses WHERE key = ?', 'obs:RR1'), undefined);
  assert.equal(get('SELECT state FROM analyst_questions WHERE deal = ?', `hyp:${h1}`).state, 'gone');
  assert.equal(get('SELECT state FROM analyst_hypotheses WHERE id = ?', h2).state, 'open');
  // Читать заново: RR1; RR3 исправил человек, по RR4 вопрос уже задан
  assert.deepEqual(db.raw.prepare('SELECT message_id FROM analyst_obs_checks ORDER BY 1').all().map((r) => r.message_id), ['RR3', 'RR4']);

  old('RR1', { fields: { from: dayIso(1) } });
  await rereadReports488(now);
  assert.equal(rec('RR1').f.from, dayIso(1), 'второй раз не выполняется');
});

test('бронь: даты, записанные по ошибке, убираются — снова из отчёта; чужие данные при несовпадении не трогаем', async () => {
  const data = { fix: { ref: 'group:RR9', from: '2026-12-21', to: '2027-01-15' }, actions: [{ id: 9901, key: 'nope' }], hyps: [[9902, 'nope']],
    question: { id: 9903, key: 'nope' }, budget: 20 };
  run("INSERT INTO status_fixes (ref, date_from, date_to, by_name, at) VALUES ('group:RR9', '2026-12-21', '2027-01-15', 'x', ?)", iso(now));
  run("INSERT INTO status_fixes (ref, date_from, date_to, by_name, at) VALUES ('group:RR8', '2026-12-21', '2027-01-15', 'x', ?)", iso(now));
  db.setSetting('ai.bot.analyst.budget_usd', '10');
  await fixSwap486(data);
  assert.equal(get("SELECT ref FROM status_fixes WHERE ref = 'group:RR9'"), undefined);
  assert.ok(get("SELECT ref FROM status_fixes WHERE ref = 'group:RR8'"));
  assert.equal(db.getSetting('ai.bot.analyst.budget_usd'), '20');
  assert.match(db.getSetting('fix:swap-5951-181'), /^done .*booking dates from the report, AI budget 10 → 20 \$/);
});

test('одну бронь Автопроката сравниваем с одной бронью портала — с той, где больше общих дней', async () => {
  const v = saveVehicle({ plate: '8811', type: 'scooter', brand: 'Honda', model: 'ADV 350', clientModel: 'Honda ADV 350' }, 'a@test.dev');
  const { addStatusEvent } = await import('../src/vehicleStatus.js');
  const admin = { email: 'a@test.dev', name: 'Admin', role: 'admin' };
  addStatusEvent(v, { kind: 'reserve', from: dayIso(5), to: dayIso(14), clientName: 'Client A', clientPhone: '+66 80 000 0101' }, admin, now - DAY);
  addStatusEvent(v, { kind: 'reserve', from: dayIso(14), to: dayIso(35), clientName: 'Client B', clientPhone: '+66 80 000 0202' }, admin, now - DAY);
  _setWsSnapshot({ updatedAt: iso(now), windowFrom: iso(now - 20 * DAY), windowTo: iso(now + 180 * DAY),
    cars: [{ plate: '8811', status: 'free', segments: [{ kind: 'reserve', from: `${dayIso(13)}T09:00:00.000Z`, to: `${dayIso(39)}T09:00:00.000Z` }] }] });
  invalidateStatuses(); invalidateFleet();
  const c = (await getPortalSnapshot()).cars.find((x) => x.plate === '8811');
  assert.deepEqual(c.bookingChecks.map((x) => x.portalFrom), [dayIso(14)]);
  assert.equal(c.wsOnly.length, 0);
});
