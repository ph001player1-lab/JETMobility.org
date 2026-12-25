// Инспектор ⑤: список механику в «🔧 Сервис» — сроки налога и страховки, пробег (ездила, а в карточке
// старый; странный пробег), повреждения при возврате (форма портала и заметки в отчётах группы — их
// читает ИИ). Пробег из отчётов группы пишет в карточку сам. Задач не ставит. ИИ в тестах подменяется.
// Все данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
process.env.ANTHROPIC_API_KEY = 'key-test';

const db = await import('../src/db.js');
const access = await import('../src/access.js');
const it = await import('../src/itSettings.js');
const { saveVehicle, setVehicleDocs, getVehicle, setServiceFields, updateVehicleStats } = await import('../src/fleetStore.js');
const ins = await import('../src/inspector.js');
const { maskNote } = await import('../src/ai/inspector.js');

const owner = { email: 'boss@test', name: 'Boss', role: 'owner' };
const mech = { email: 'mech@test', name: 'Mechanic', role: 'service' };
const manager = { email: 'man@test', name: 'Manager', role: 'manager' };
const DAY = 86400000;
const NOW = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const day = (offset) => new Date(NOW + 7 * 3600000 + offset * DAY).toISOString().slice(0, 10);
const run = (sql, ...a) => db.raw.prepare(sql).run(...a);

const scooter = saveVehicle({ plate: '4101', type: 'scooter', brand: 'Honda', model: 'Click', clientModel: 'Honda Click', mileage: 5000 }, owner.email);
const car = saveVehicle({ plate: '4202', type: 'car', brand: 'Toyota', model: 'Yaris', clientModel: 'Toyota Yaris', mileage: 20000 }, owner.email);
const bike = saveVehicle({ plate: '4303', type: 'motorcycle', brand: 'Yamaha', model: 'XMAX', clientModel: 'Yamaha XMAX' }, owner.email);
const idle = saveVehicle({ plate: '4404', type: 'scooter', brand: 'Honda', model: 'PCX', clientModel: 'Honda PCX', mileage: 900 }, owner.email);

/** Отчёт в рабочей группе (kind: issue / return / changed) с номером и, по желанию, пробегом */
function groupMsg(id, kind, daysAgo, plate, text, km = null) {
  const data = km ? JSON.stringify({ plates: [plate], fields: { mileage: [{ km, plate }] } }) : JSON.stringify({ plates: [plate] });
  run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data) VALUES (?, 'test', ?, 'x@c.us', 'Tester', ?, ?, 'parsed', ?)",
    id, iso(NOW - daysAgo * DAY), text, kind, data);
  run("INSERT INTO wa_message_plates (message_id, plate, role) VALUES (?, ?, 'main')", id, plate);
}

/** Выполненная операция портала */
function op(form, daysAgo, state = null) {
  const at = iso(NOW - daysAgo * DAY);
  return Number(run(`INSERT INTO op_drafts (staff_email, staff_name, form, status, done_at, state, created_at, updated_at)
    VALUES ('man@test', 'Manager', ?, 'done', ?, ?, ?, ?)`, JSON.stringify(form), at, state, at, at).lastInsertRowid);
}

const items = (kind) => ins.inspectorItems(NOW).items.filter((x) => x.kind === kind);
const resetMarks = () => run('DELETE FROM inspector_marks');

test('налог и страховка: истёк или истекает за 14 дней — в списке; дальше — нет', () => {
  setVehicleDocs(scooter.id, { taxUntil: day(-3), cascoUntil: day(40) }, owner.email);
  setVehicleDocs(car.id, { taxUntil: day(10) }, owner.email);
  setVehicleDocs(bike.id, { taxUntil: day(60) }, owner.email);
  const list = items('docs');
  assert.deepEqual(list.map((x) => `${x.vehicle.plate}:${x.doc}:${x.level}`), ['4101:tax:expired', '4202:tax:soon']);
  assert.equal(list[0].key, `docs:tax:${scooter.id}:${day(-3)}`);
  // Продлили — пункт ушёл сам (ключ с датой: новая дата — новый пункт, если снова подойдёт срок)
  setVehicleDocs(scooter.id, { taxUntil: day(365) }, owner.email);
  assert.deepEqual(items('docs').map((x) => x.vehicle.plate), ['4202']);
});

test('пробег: ездила за 30 дней, а в карточке старый — в списке', () => {
  groupMsg('g-issue-1', 'issue', 5, '4101', 'Issued #4101 Mileage 5600', 5600);
  groupMsg('g-ret-2', 'return', 3, '4202', 'Accepted #4202 Mileage 19000', 19000);   // в группе меньше, чем в карточке — не отстала
  op({ kind: 'issue', vehicleId: bike.id }, 2);                                     // ездила по операции портала, пробега нет нигде
  groupMsg('g-old-4', 'issue', 45, '4404', 'Issued #4404 Mileage 1200', 1200);       // давно — не «ездила»
  const list = items('mileage');
  assert.deepEqual(list.map((x) => x.vehicle.plate), ['4101', '4303']);
  const sc = list.find((x) => x.vehicle.plate === '4101');
  assert.equal(sc.write, undefined, 'кнопки «Записать» больше нет — пишет сам');
  assert.equal(sc.card, 5000);
  assert.equal(sc.group.km, 5600);
  assert.equal(sc.key, `mileage:${scooter.id}:never`);
});

test('пробег из отчётов группы Инспектор пишет в карточку сам: наибольший и только вперёд', () => {
  groupMsg('g-ret-1b', 'return', 4, '4101', 'Accepted #4101 Mileage 5550', 5550);
  const done = ins.autoWriteMileage(NOW);
  assert.deepEqual(done.map((d) => [d.plate, d.km]), [['4101', 5600]]);
  assert.equal(getVehicle(scooter.id).mileage, 5600);
  // В истории карточки — Инспектор
  assert.equal(db.raw.prepare(`SELECT "by" AS who FROM fleet_log WHERE plate = '4101' ORDER BY id DESC LIMIT 1`).get().who, ins.INSPECTOR_BY);
  // В группе меньше, чем в карточке, — не трогает; второй раз — нечего писать
  assert.equal(getVehicle(car.id).mileage, 20000);
  assert.deepEqual(ins.autoWriteMileage(NOW), []);
  // Карточку обновили — пункт ушёл
  assert.deepEqual(items('mileage').map((x) => x.vehicle.plate), ['4303']);
  // Пробег, внесённый в сервисной книжке, — тоже обновление карточки
  setServiceFields(bike.id, { mileage: 3100 }, mech.email);
  assert.deepEqual(items('mileage'), []);
});

test('повреждения из формы возврата портала — без ИИ; отменённая операция — нет', () => {
  const opId = op({ kind: 'return', vehicleId: car.id, damages: [{ cat: 'body', text: 'Scratch on the rear bumper', thb: 500 }] }, 1);
  op({ kind: 'return', vehicleId: scooter.id, damages: [{ text: 'Broken mirror' }] }, 1, 'cancelled');
  op({ kind: 'return', vehicleId: idle.id, damages: [{ text: 'Old dent' }] }, 20);   // старше 14 дней
  const list = items('damage');
  assert.equal(list.length, 1);
  assert.equal(list[0].key, `damage:op:${opId}`);
  assert.deepEqual(list[0].texts, ['Scratch on the rear bumper']);
  assert.equal(list[0].by, 'Manager');
});

test('скрыть и «＋ Задача»: пункт больше не показывается; чужой ключ — ошибка', () => {
  const key = items('damage')[0].key;
  ins.markItem(key, 'task', mech, 77);
  assert.equal(items('damage').length, 0);
  assert.equal(db.raw.prepare('SELECT job_id FROM inspector_marks WHERE key = ?').get(key).job_id, 77);
  assert.throws(() => ins.markItem('fleet:1', 'hide', mech), (e) => e.status === 400);
  resetMarks();
  assert.equal(items('damage').length, 1);
});

test('заметки в отчётах о возврате: ИИ читает только похожие на повреждение и только один раз', async () => {
  groupMsg('w-note', 'return', 1, '4101', 'Accepted #4101\nMileage 5650\nNote! Left mirror in bad condition');
  groupMsg('w-plain', 'return', 1, '4303', 'Accepted #4303\nMileage 3150\nFuel full, helmets ok');
  groupMsg('w-dent', 'return', 2, '4404', 'Accepted #4404\nSmall dent on the front fender');
  groupMsg('w-portal', 'return', 1, '4202', 'Accepted #4202 Note! scratch [portal #12]');   // копия отчёта портала — у неё своя операция
  const seen = [];
  const ai = async ({ text, model }) => {
    seen.push({ text, model });
    if (/mirror/.test(text)) return { result: { damage: true, ru: 'Проверить левое зеркало', en: 'Check the left mirror', th: 'ตรวจกระจกซ้าย' }, model, usd: 0.001 };
    return { result: { damage: false, ru: '', en: '', th: '' }, model, usd: 0.001 };
  };
  const r = await ins.scanNotes(ai, NOW);
  assert.equal(r.read, 2);
  assert.equal(seen.length, 2);
  assert.ok(seen.every((x) => x.model === 'claude-sonnet-5-6'), 'по умолчанию Инспектор — Sonnet 5.6');
  assert.ok(!seen.some((x) => /Fuel full/.test(x.text)), 'без признаков повреждения ИИ не зовём');
  const status = (id) => db.raw.prepare('SELECT status FROM inspector_notes WHERE msg_id = ?').get(id)?.status;
  assert.equal(status('w-plain'), 'skip');
  assert.equal(status('w-portal'), undefined);
  const dmg = items('damage').filter((x) => x.src === 'wa');
  assert.deepEqual(dmg.map((x) => [x.vehicle.plate, x.ai.ru]), [['4101', 'Проверить левое зеркало']]);
  // Второй проход — ничего нового
  assert.equal((await ins.scanNotes(ai, NOW)).read, 0);
  assert.equal(seen.length, 2);
  const stats = ins.inspectorStats(iso(NOW - 7 * DAY));
  assert.equal(stats.read, 2);
  assert.equal(stats.damage, 1);
});

test('ошибка ИИ: «ждать» (лимит, нет ключа) — заметка ждёт; другая — 3 попытки, потом «не удалось»', async () => {
  groupMsg('w-crack', 'return', 1, '4202', 'Accepted #4202\nCrack on the windscreen');
  const wait = async () => { const e = new Error('limit'); e.code = 'ai_limit'; throw e; };
  assert.equal((await ins.scanNotes(wait, NOW)).read, 0);
  const row = () => db.raw.prepare('SELECT status, tries FROM inspector_notes WHERE msg_id = ?').get('w-crack');
  assert.deepEqual({ ...row() }, { status: 'queued', tries: 0 });
  const bad = async () => { throw new Error('bad json'); };
  for (let i = 0; i < 3; i += 1) await ins.scanNotes(bad, NOW);
  assert.deepEqual({ ...row() }, { status: 'failed', tries: 3 });
});

test('Инспектор выключен или задача снята в «Доступах» — списка и чтения нет', async () => {
  it.saveAiBot('inspector', { on: false });
  assert.equal(ins.inspectorOn(), false);
  groupMsg('g-off-km', 'return', 1, '4202', 'Accepted #4202 Mileage 20400', 20400);
  assert.deepEqual(ins.autoWriteMileage(NOW), [], 'выключен — пробег сам не пишет');
  groupMsg('w-off', 'return', 1, '4303', 'Accepted #4303\nBroken brake light');
  let called = 0;
  await ins.scanNotes(async () => { called += 1; return { result: { damage: false } }; }, NOW);
  assert.equal(called, 0);
  it.saveAiBot('inspector', { on: true });
  // Роль: снять «повреждения» — ИИ не читает, пунктов повреждений нет; остальные пункты остаются
  access.saveRole({ id: access.AI_INSPECTOR_ROLE, perms: { docs: 'on', mileage: 'on', damage: 'none' } }, owner.email);
  assert.equal(ins.inspectorTasks().damage, false);
  await ins.scanNotes(async () => { called += 1; return { result: { damage: false } }; }, NOW);
  assert.equal(called, 0);
  assert.equal(items('damage').length, 0);
  assert.ok(items('docs').length > 0);
  assert.equal(it.aiAllowed('inspector_note').code, 'ai_task_off');
  access.saveRole({ id: access.AI_INSPECTOR_ROLE, perms: { docs: 'on', mileage: 'on', damage: 'on' } }, owner.email);
  assert.equal(it.aiAllowed('inspector_note').ok, true);
});

test('ИИ не получает телефоны и ники', () => {
  const out = maskNote('Accepted #4101\nContact: +66 81 234 5678\nClient @some_nick says mirror is loose, call 0812345678');
  assert.ok(!/234 5678|0812345678|some_nick|Contact/.test(out), out);
  assert.match(out, /mirror is loose/);
});

test('странный пробег: большой рост из группы сам не пишется — «Записать всё равно»; меньше карточки — предупреждение', () => {
  resetMarks();
  const v5 = saveVehicle({ plate: '4505', type: 'scooter', brand: 'Honda', model: 'Scoopy', clientModel: 'Honda Scoopy', mileage: 8000 }, owner.email);
  groupMsg('k-jump', 'issue', 2, '4505', 'Issued #4505 Mileage 80000', 80000);   // лишняя цифра
  groupMsg('k-ok', 'return', 1, '4505', 'Accepted #4505 Mileage 8200', 8200);
  const done = ins.autoWriteMileage(NOW);
  assert.ok(done.some((d) => d.plate === '4505' && d.km === 8200), 'записал наибольший нестранный');
  const warn = () => items('kmwarn');
  const jump = warn().find((x) => x.vehicle.plate === '4505');
  assert.deepEqual([jump.type, jump.src, jump.km, jump.card, jump.write], ['jump', 'wa', 80000, 8000, 80000]);
  // В отчёте группы меньше, чем в карточке
  const down = warn().find((x) => x.vehicle.plate === '4202' && x.src === 'wa' && x.km === 19000);
  assert.deepEqual([down.type, down.card], ['down', 20000]);
  // Операция с пробегом меньше карточки — предупреждение, в карточку не пишется
  const opId = op({ kind: 'return', vehicleId: car.id, mileage: 18000 }, 1);
  const opDown = warn().find((x) => x.key === `km:op:${opId}:${car.id}`);
  assert.deepEqual([opDown.type, opDown.km, opDown.by], ['down', 18000, 'Manager']);
  // «Записать всё равно»: менеджеру нельзя; механику — только число из списка
  assert.throws(() => ins.writeMileage(manager, [{ vehicleId: v5.id, km: 80000 }]), (e) => e.status === 403);
  assert.deepEqual(ins.writeMileage(mech, [{ vehicleId: v5.id, km: 99999 }]), []);
  assert.deepEqual(ins.writeMileage(mech, [{ vehicleId: v5.id, km: 80000 }]).map((d) => d.km), [80000]);
  assert.equal(getVehicle(v5.id).mileage, 80000);
  assert.equal(warn().filter((x) => x.vehicle.plate === '4505').length, 0, 'записали сами — больше не предупреждает');
});

test('пробег: сотрудник исправил карточку вниз после отчёта — Инспектор не перезаписывает', () => {
  const v6 = saveVehicle({ plate: '4606', type: 'scooter', brand: 'Honda', model: 'Lead', clientModel: 'Honda Lead', mileage: 7000 }, owner.email);
  groupMsg('k-typo', 'return', 2, '4606', 'Accepted #4606 Mileage 7900', 7900);
  assert.ok(ins.autoWriteMileage(NOW).some((d) => d.plate === '4606' && d.km === 7900));
  // В отчёте опечатка — исправили вниз в карточке «Парка»
  saveVehicle({ id: v6.id, plate: '4606', type: 'scooter', brand: 'Honda', model: 'Lead', clientModel: 'Honda Lead', mileage: 7090 }, owner.email);
  assert.deepEqual(ins.autoWriteMileage(NOW).filter((d) => d.plate === '4606'), []);
  assert.equal(getVehicle(v6.id).mileage, 7090);
  // Новый отчёт после правки — снова пишется
  groupMsg('k-next', 'issue', -0.01, '4606', 'Issued #4606 Mileage 7150', 7150);
  assert.ok(ins.autoWriteMileage(NOW + 0.02 * DAY).some((d) => d.plate === '4606' && d.km === 7150));
});

test('странный пробег: сотрудник внёс слишком большой рост — предупреждение; исправили в «Парке» — ушло', () => {
  assert.ok(kmJumpOk(), 'правило роста');
  updateVehicleStats(idle.id, { mileage: 19500 }, manager.email);
  const w = items('kmwarn').find((x) => x.vehicle.plate === '4404');
  assert.deepEqual([w.type, w.src, w.card, w.km], ['jump', 'log', 900, 19500]);
  saveVehicle({ id: idle.id, plate: '4404', type: 'scooter', brand: 'Honda', model: 'PCX', clientModel: 'Honda PCX', mileage: 1950 }, owner.email);
  assert.equal(items('kmwarn').filter((x) => x.vehicle.plate === '4404').length, 0);
});

/** Правило роста: км в день по типу × дни; без истории — в 3+ раза и больше 10 000 км */
function kmJumpOk() {
  const at = (d) => iso(NOW - d * DAY);
  assert.equal(ins.kmJump('scooter', { km: 1000, at: at(2) }, 1500, at(0)), null);          // 500 за 2 дня — норма
  assert.deepEqual(ins.kmJump('scooter', { km: 1000, at: at(2) }, 1700, at(0)), { days: 2 }); // 700 за 2 дня — много
  assert.equal(ins.kmJump('car', { km: 1000, at: at(2) }, 2500, at(0)), null);
  assert.equal(ins.kmJump('scooter', { km: 1000, at: null }, 9000, at(0)), null);
  assert.deepEqual(ins.kmJump('scooter', { km: 5000, at: null }, 50000, at(0)), { days: null });
  assert.equal(ins.kmJump('scooter', { km: null, at: null }, 50000, at(0)), null);
  return true;
}
