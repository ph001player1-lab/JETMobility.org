// 🔎 Аналитик ⑦: привязка по модели и датам, по имени и модели, пробный режим и «Применить», отмена и учёба,
// гипотеза «к какой заявке», порог, пустые поля карточек из договоров, «Чего не хватает», строки ⚠. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/documents.js');
const journal = await import('../src/journal/journal.js');
const links = await import('../src/requestLinks.js');
const an = await import('../src/analyst.js');
const { saveVehicle, getVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { dashboardTranslator } = await import('../src/dashboardTexts.js');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const admin = { email: 'admin@test.dev', name: 'Test Admin', role: 'admin' };
const HOUR = 3600e3;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();

function request(data, createdMs = now - 5 * HOUR) {
  const id = db.createRequest({ channel: 'whatsapp', vehicleType: 'bike', ...data }).id;
  run("UPDATE requests SET created_at = ?, status = 'taken', taken_by_id = 'portal:lena@test.dev', taken_by_name = 'Test Lena', taken_at = ? WHERE id = ?",
    iso(createdMs), iso(createdMs + 600e3), id);
  return id;
}
let n = 0;
const report = (text, ms = now - HOUR) => {
  const id = `T291_${++n}`;
  journal.storeMessage({ id, source: 'live', ts: iso(ms), author: '66800000019', authorName: 'Test Writer', text, mediaCount: 0 });
  return db.raw.prepare('SELECT id FROM wa_messages WHERE id = ?').get(id)?.id;
};
const RENT = (model, plate, from, to, contact) => `RENT\n\n${model} #${plate}\n\nDate: ${from}\nReturn: ${to}\nDay: 7\nContact: ${contact}`;
const linkOf = (id) => (links.linksByRequest().get(id) || [])[0] || null;
const reset = () => {
  for (const t of ['analyst_actions', 'analyst_hypotheses', 'analyst_rules']) run(`DELETE FROM ${t}`);
  run("UPDATE requests SET status = 'closed' WHERE status IN ('new', 'taken')");
};

test('модель и даты совпали с одной заявкой: в пробном режиме — план; «Применить» — привязка и пробный режим выключен', async () => {
  reset();
  assert.equal(an.isDry(), true, 'первый запуск — пробный');
  const id = request({ clientName: 'Test Anna', model: 'Honda ADV 350 (2024)', dateFrom: '2026-12-10', dateTo: '2026-12-17' });
  const msg = report(RENT('Honda ADV 350', '9711', '10.12.26', '17.12.26', 'Test Someone'));
  const out = await an.scanAnalyst(now);
  assert.equal(out.planned, 1);
  assert.equal(linkOf(id), null, 'в пробном режиме ничего не меняет');
  const plan = db.raw.prepare("SELECT * FROM analyst_actions WHERE state = 'planned'").all();
  assert.equal(plan.length, 1);
  assert.equal(plan[0].rule, 'link_model_dates');
  assert.equal(plan[0].confidence, 95);
  // Второй обход — тот же план, не дубль
  assert.equal((await an.scanAnalyst(now)).planned, 0);
  const res = await an.applyPlanned(admin);
  assert.deepEqual(res, { applied: 1, skipped: 0 });
  assert.equal(an.isDry(), false);
  const l = linkOf(id);
  assert.equal(l.ref, `group:${msg}`);
  assert.equal(l.how, 'analyst');
  const note = db.raw.prepare("SELECT * FROM request_notes WHERE request_id = ? AND kind = 'link'").get(id);
  assert.equal(note.by_name, '🔎 Аналитик');
});

test('«Отменить»: привязка снята, сам больше не привяжет, правило запомнило отмену', async () => {
  const a = db.raw.prepare("SELECT * FROM analyst_actions WHERE state = 'applied' ORDER BY id DESC").get();
  const d = JSON.parse(a.data);
  an.undoAction(a.id, admin);
  assert.equal(links.linkState(d.requestId, d.ref), 'no');
  assert.equal(db.raw.prepare('SELECT state, verdict FROM analyst_actions WHERE id = ?').get(a.id).state, 'undone');
  const r = an.ruleStats().find((x) => x.rule === 'link_model_dates');
  assert.equal(r.applied, 1);
  assert.equal(r.undone, 1);
  assert.equal((await an.scanAnalyst(now)).applied, 0, 'отменённое не повторяет');
  assert.throws(() => an.undoAction(a.id, admin), /not_applied/);
});

test('имя и модель (без телефона, другие даты) — привязывает сам (92); телефон противоречит — не трогает', async () => {
  reset();
  db.setSetting('analyst.dry', '0');
  const id = request({ clientName: 'Test Boris Ivanov', model: 'Yamaha NMAX', dateFrom: '2026-12-20', dateTo: '2026-12-25' });
  const other = request({ clientName: 'Test Pavel', clientPhone: '+66 81 333 0002', model: 'Yamaha NMAX' });
  report(RENT('Yamaha NMAX', '9712', '11.12.26', '14.12.26', 'Boris'));
  report(RENT('Yamaha NMAX', '9713', '11.12.26', '14.12.26', 'Test Pavel +66 81 333 0099'));
  const out = await an.scanAnalyst(now);
  assert.equal(out.applied, 1);
  assert.equal(linkOf(id).plate, '9712');
  assert.equal(linkOf(other), null);
  const a = db.raw.prepare("SELECT * FROM analyst_actions WHERE state = 'applied'").get();
  assert.equal(a.rule, 'link_name_plus');
  assert.equal(a.confidence, 92);
});

test('две заявки подходят к одной брони — гипотеза с вариантами; ответ «#N» привязывает', async () => {
  reset();
  const a = request({ clientName: 'Test Kira', model: 'Honda PCX', dateFrom: '2026-12-12', dateTo: '2026-12-15' });
  const b = request({ clientName: 'Test Lada', model: 'Honda PCX', dateFrom: '2026-12-12', dateTo: '2026-12-15' });
  const msg = report(RENT('Honda PCX', '9714', '12.12.26', '15.12.26', 'Test Nobody'));
  const out = await an.scanAnalyst(now);
  assert.equal(out.applied, 0);
  assert.equal(out.asked, 1);
  const h = db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE state = 'open'").get();
  assert.equal(h.kind, 'link');
  const data = JSON.parse(h.data);
  assert.deepEqual(data.requests.map((r) => r.id).sort(), [a, b].sort());
  // ⚠ у владельца и админа
  const tx = dashboardTranslator('ru');
  const lines = an.analystProblems(tx);
  assert.ok(lines.some((p) => p.code === 'analyst_hyp' && p.dept === 'it' && /к какой заявке/.test(p.title)));
  await assert.rejects(an.decideHypothesis(h.id, '999999', admin), /bad_answer/);
  await an.decideHypothesis(h.id, String(b), admin);
  assert.equal(linkOf(b).ref, `group:${msg}`);
  assert.equal(linkOf(a), null);
  assert.equal(db.raw.prepare('SELECT state FROM analyst_hypotheses WHERE id = ?').get(h.id).state, 'yes');
  await assert.rejects(an.decideHypothesis(h.id, String(a), admin), /already_decided/);
});

test('две заявки одного клиента: аренда — к той, что подходит по модели, а не к последней; «Объединить?» не спрашивает', async () => {
  reset();
  const who = { clientName: 'Test Egor', clientPhone: '+66 81 333 0055' };
  const first = request({ ...who, model: 'MG HS', vehicleType: 'car', dateFrom: '2026-12-12', dateTo: '2026-12-15' });
  const last = request({ ...who, model: 'Honda Forza 300', vehicleType: 'scooter', dateFrom: '2026-12-12', dateTo: '2026-12-15' });
  const msg = report(RENT('MG HS', '9718', '12.12.26', '15.12.26', '+66 81 333 0055'));
  await an.scanAnalyst(now);
  assert.equal(linkOf(first)?.ref, `group:${msg}`);
  assert.equal(linkOf(last), null);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM analyst_hypotheses WHERE kind = 'merge'").get().n, 0);
});

test('порог выше уверенности правила — не делает сам, а спрашивает', async () => {
  reset();
  db.setSetting('analyst.threshold', '96');
  const id = request({ clientName: 'Test Mira', model: 'Vespa Primavera', dateFrom: '2026-12-13', dateTo: '2026-12-16' });
  report(RENT('Vespa Primavera', '9715', '13.12.26', '16.12.26', 'Nobody Known'));
  const out = await an.scanAnalyst(now);
  assert.equal(out.applied, 0);
  assert.equal(out.asked, 1);
  const h = db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE state = 'open'").get();
  assert.equal(JSON.parse(h.data).best, id);
  await an.decideHypothesis(h.id, String(id), admin);
  assert.equal(an.ruleStats().find((x) => x.rule === 'link_model_dates').confirmed, 1, 'ответ совпал с догадкой — правило подтвердилось');
  db.setSetting('analyst.threshold', '90');
});

test('правило часто отменяют — уверенность падает на 15', () => {
  reset();
  for (let i = 0; i < 5; i++) run("INSERT INTO analyst_rules (rule, applied, undone) VALUES ('fill_color', 5, 2) ON CONFLICT(rule) DO NOTHING");
  assert.equal(an.confidenceOf('fill_color'), 93 - 15);
  assert.equal(an.confidenceOf('fill_vin'), 95);
});

test('пустые поля карточки: VIN и цвет из договора, пробег — наибольший; разные VIN — вопрос; «Чего не хватает»', async () => {
  reset();
  const v1 = saveVehicle({ plate: '9721', type: 'scooter', brand: 'Test', model: 'Bike A', clientModel: 'Test Bike A' }, 'admin@test');
  const v2 = saveVehicle({ plate: '9722', type: 'scooter', brand: 'Test', model: 'Bike B', clientModel: 'Test Bike B', vin: 'KEEPVIN123' }, 'admin@test');
  const v3 = saveVehicle({ plate: '9723', type: 'scooter', brand: 'Test', model: 'Bike C', clientModel: 'Test Bike C' }, 'admin@test');
  invalidateFleet();
  const doc = (data) => run(`INSERT INTO documents (kind, number, data, created_at, updated_at) VALUES ('contract', ?, ?, ?, ?)`,
    `T-${++n}`, JSON.stringify(data), iso(now), iso(now)).lastInsertRowid;
  doc({ vehicleId: v1.id, plate: '9721', vin: 'mlhabc 12345', color: 'Red', mileage: 1200 });
  const c2 = doc({ vehicleId: v1.id, plate: '9721', vin: 'MLHABC12345', mileage: 1500 });
  run(`INSERT INTO documents (kind, number, contract_id, data, created_at, updated_at) VALUES ('return', ?, ?, ?, ?, ?)`, `R-${n}`, c2, JSON.stringify({ mileage: 1900 }), iso(now), iso(now));
  doc({ vehicleId: v2.id, plate: '9722', vin: 'OTHERVIN999' });
  doc({ vehicleId: v3.id, plate: '9723', vin: 'VINONE11111' });
  doc({ vehicleId: v3.id, plate: '9723', vin: 'VINTWO22222' });
  const before = an.missingData();
  assert.ok(before.fields.find((f) => f.field === 'vin').cars.some((c) => c.plate === '9721'));
  const out = await an.scanAnalyst(now);
  assert.ok(out.applied >= 3);
  const a = getVehicle(v1.id);
  assert.equal(a.vin, 'MLHABC12345');
  assert.equal(a.color, 'Red');
  assert.equal(a.mileage, 1900);
  assert.equal(getVehicle(v2.id).vin, 'KEEPVIN123', 'то, что ввели люди, не трогает');
  assert.equal(getVehicle(v3.id).vin, '');
  const h = db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE kind = 'field' AND state = 'open'").get();
  assert.equal(JSON.parse(h.data).values.length, 2);
  await an.decideHypothesis(h.id, 'VINTWO22222', admin);
  assert.equal(getVehicle(v3.id).vin, 'VINTWO22222');
  // Отмена заполнения — поле снова пустое; если человек уже исправил — не трогает
  const fill = db.raw.prepare("SELECT * FROM analyst_actions WHERE rule = 'fill_color'").get();
  an.undoAction(fill.id, admin);
  assert.equal(getVehicle(v1.id).color, '');
  const after = an.missingData();
  assert.equal(after.fields.find((f) => f.field === 'vin').cars.some((c) => c.plate === '9721'), false);
});

test('перепроверка: машина проехала дальше — подтвердилось бы; пробег уменьшил человек — «не подтвердилось»', async () => {
  const fill = db.raw.prepare("SELECT * FROM analyst_actions WHERE rule = 'fill_mileage' AND state = 'applied'").get();
  const d = JSON.parse(fill.data);
  run('UPDATE fleet_vehicles SET mileage = ? WHERE id = ?', Number(d.value) - 200, d.vehicleId);
  const out = await an.recheckAnalyst(now);
  assert.ok(out.wrong >= 1);
  assert.equal(db.raw.prepare('SELECT verdict FROM analyst_actions WHERE id = ?').get(fill.id).verdict, 'wrong');
  assert.equal(an.ruleStats().find((x) => x.rule === 'fill_mileage').rejected, 1);
});

test('пробный план с ⚠ «Аналитик подготовил»; выключенный Аналитик ничего не делает', async () => {
  reset();
  db.setSetting('analyst.dry', '1');
  request({ clientName: 'Test Olga', model: 'Honda Scoopy', dateFrom: '2026-12-11', dateTo: '2026-12-13' });
  report(RENT('Honda Scoopy', '9716', '11.12.26', '13.12.26', 'Nobody Else'));
  await an.scanAnalyst(now);
  const tx = dashboardTranslator('ru');
  assert.ok(an.analystProblems(tx).some((p) => p.code === 'analyst_plan'));
  db.setSetting('ai.bot.analyst.on', 'off');
  assert.deepEqual(await an.scanAnalyst(now), { off: true });
  assert.deepEqual(an.analystProblems(tx), []);
  db.setSetting('ai.bot.analyst.on', 'on');
});

test('выход из пробного режима один раз: план применён, пробный выключен; включили снова сами — остаётся', async () => {
  reset();
  db.setSetting('analyst.dry', '1');
  db.setSetting('analyst.dry_exit', '');
  const id = request({ clientName: 'Test Vera', model: 'Honda PCX 160', dateFrom: '2026-12-11', dateTo: '2026-12-15' });
  report(RENT('Honda PCX 160', '9741', '11.12.26', '15.12.26', 'Test Other'));
  const planned = (await an.scanAnalyst(now)).planned;
  assert.ok(planned >= 1, 'в пробном режиме — только план');
  assert.equal(linkOf(id), null);
  const out = await an.leaveDryOnce();
  assert.equal(out.applied + out.skipped, planned);
  assert.equal(an.isDry(), false);
  assert.ok(linkOf(id), 'план применён');
  assert.ok(db.getSetting('analyst.dry_exit'));
  // Владелец включил пробный режим сам — второй раз не выключаем
  db.setSetting('analyst.dry', '1');
  assert.equal(await an.leaveDryOnce(), null);
  assert.equal(an.isDry(), true);
  db.setSetting('analyst.dry', '0');
});
