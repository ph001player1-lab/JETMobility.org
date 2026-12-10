// Заявки механику («🔧 Сервис»): внешние (ТО, ремонт, подготовка к выдаче) ставит портал, внутренние —
// сотрудники; этапы, права (механик ведёт, менеджер смотрит и ставит), смена статуса техники, сервисная книжка.
// Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const { saveVehicle, getVehicle, setRepair, setServiceFields } = await import('../src/fleetStore.js');
const care = await import('../src/vehicleCare.js');
const sj = await import('../src/serviceJobs.js');

const owner = { email: 'boss@test', name: 'Boss', role: 'owner' };
const mech = { email: 'mech@test', name: 'Mechanic', role: 'service' };
const manager = { email: 'man@test', name: 'Manager', role: 'manager' };
const courier = { email: 'cour@test', name: 'Courier', role: 'courier' };
const err = (code) => (e) => e.code === code;
const NOW = Date.parse('2026-12-08T10:00:00+07:00');

const scooter = saveVehicle({ plate: '1111', type: 'scooter', brand: 'Honda', model: 'Click', clientModel: 'Honda Click' }, owner.email);
const car = saveVehicle({ plate: '2222', type: 'car', brand: 'Toyota', model: 'Yaris', clientModel: 'Toyota Yaris' }, owner.email);
const bike = saveVehicle({ plate: '3333', type: 'motorcycle', brand: 'Yamaha', model: 'XMAX', clientModel: 'Yamaha XMAX' }, owner.email);

// Статус техники меняет портал — в тесте только запоминаем и ставим «ремонт» в карточке
const applied = [];
sj.setStatusApplier(async (staff, body) => {
  applied.push(body);
  setRepair(body.vehicleId, body.kind === 'service' ? 'in_repair' : 'ok', staff.email);
});
const jobs = (staff = owner) => sj.jobsFor(staff, { now: NOW });
const byKind = (kind, vehicleId) => jobs().filter((j) => j.kind === kind && (!vehicleId || j.vehicleId === vehicleId));

test('права: механик ведёт, менеджер смотрит, курьер не видит', () => {
  assert.equal(sj.canLeadJobs(mech), true);
  assert.equal(sj.canSeeJobs(manager), true);
  assert.equal(sj.canLeadJobs(manager), false);
  assert.equal(sj.canSeeJobs(courier), false);
  assert.equal(sj.canLeadJobs(owner), true);
});

test('ТО: «скоро» — заявка; запись с маслом в книжке — заявка «готово»', () => {
  care.addServiceRecord(scooter.id, { day: '2026-12-01', km: 1000, works: ['oil'] }, mech, 'card', '2026-12-08');
  sj.syncJobs(null, NOW);
  assert.equal(byKind('maintenance', scooter.id).length, 0, 'до ТО далеко — заявки нет');
  setServiceFields(scooter.id, { mileage: 3850 }, mech.email);
  sj.syncJobs(null, NOW);
  let list = byKind('maintenance', scooter.id);
  assert.equal(list.length, 1);
  assert.equal(list[0].stage, 'new');
  assert.equal(list[0].info.level, 'soon');
  assert.equal(list[0].info.kmLeft, 150);
  sj.syncJobs(null, NOW);
  assert.equal(byKind('maintenance', scooter.id).length, 1, 'повторно не ставится');
  // Масло поменяли через «＋ Операция» — заявка закрывается сама
  care.addServiceRecord(scooter.id, { day: '2026-12-08', km: 3900, works: ['oil', 'oil_filter'] }, mech, 'op:1', '2026-12-08');
  sj.syncJobs(null, NOW + 60000);
  list = byKind('maintenance', scooter.id);
  assert.equal(list[0].stage, 'done');
  assert.ok(list[0].notes.some((n) => n.kind === 'auto_done' && n.text === 'book'));
});

test('ремонт: «Нужен ремонт» → заявка; принял → в работу (в ремонте) → готово (свободна + книжка)', async () => {
  setRepair(car.id, 'needs_repair', manager.email);
  sj.syncJobs(null, NOW);
  const [job] = byKind('repair', car.id);
  assert.ok(job);
  assert.equal(job.stage, 'new');
  assert.equal(job.priority, 'high');
  await assert.rejects(sj.stageJob(manager, { id: job.id, stage: 'accepted' }, NOW), err('not_allowed'));
  let r = await sj.stageJob(mech, { id: job.id, stage: 'accepted' }, NOW);
  assert.equal(r.row.assignee_email, mech.email, 'принял — заявка его');
  // В ремонт без даты «до» — нельзя
  await assert.rejects(() => sj.stageJob(mech, { id: job.id, stage: 'work', repair: true }, NOW), { code: 'repair_until_required' });
  r = await sj.stageJob(mech, { id: job.id, stage: 'work', repair: true, repairUntil: '2026-12-12' }, NOW);
  assert.equal(r.row.repair_set, 1);
  assert.deepEqual(applied.at(-1), { vehicleId: car.id, kind: 'service', note: `S-${job.id}`, to: '2026-12-12' });
  assert.equal(getVehicle(car.id).repair, 'in_repair');
  sj.syncJobs(null, NOW);
  assert.equal(byKind('repair', car.id).length, 1, 'в ремонте с открытой заявкой — второй не ставим');
  r = await sj.stageJob(mech, { id: job.id, stage: 'parts', note: 'ждём колодки' }, NOW);
  assert.equal(r.row.stage, 'parts');
  await assert.rejects(sj.stageJob(mech, { id: job.id, stage: 'done', free: true, record: { km: 'много', works: ['brakes'] } }, NOW), err('bad_km'));
  assert.equal(sj.jobsFor(mech, { now: NOW }).find((j) => j.id === job.id).stage, 'parts', 'ошибка ввода — этап прежний');
  r = await sj.stageJob(mech, { id: job.id, stage: 'done', free: true, record: { km: '12,500', works: ['brakes'], other: 'колодки' } }, NOW);
  assert.equal(r.row.stage, 'done');
  assert.equal(r.record.km, 12500);
  assert.deepEqual(r.record.works, ['brakes']);
  assert.equal(applied.at(-1).kind, 'free');
  assert.equal(getVehicle(car.id).repair, 'ok');
  assert.ok(care.serviceBook(car.id).records.some((x) => x.source === `job:${job.id}`));
});

test('«в ремонте» без заявки — заявка сразу «в работе»; ремонт сняли в «Парке» — «готово»', () => {
  setRepair(bike.id, 'in_repair', owner.email);
  sj.syncJobs(null, NOW);
  const [job] = byKind('repair', bike.id);
  assert.equal(job.stage, 'work');
  setRepair(bike.id, 'ok', owner.email);
  sj.syncJobs(null, NOW);
  const after = byKind('repair', bike.id)[0];
  assert.equal(after.stage, 'done');
  assert.ok(after.notes.some((n) => n.kind === 'auto_done' && n.text === 'park'));
});

test('внутренняя заявка: менеджер ставит, видит; механик ведёт; менеджер отменяет свою', async () => {
  await assert.rejects(sj.createJob(courier, { title: 'Помыть' }, NOW), err('no_section_access'));
  await assert.rejects(sj.createJob(manager, { title: 'ok' }, NOW), err('title_required'));
  const row = await sj.createJob(manager, { title: 'Проверить свет', vehicleId: bike.id, due: '2026-12-09', priority: 'urgent' }, NOW);
  const view = sj.jobsFor(manager, { now: NOW }).find((j) => j.id === row.id);
  assert.equal(view.kind, 'task');
  assert.equal(view.plate, '3333');
  assert.equal(view.actions.cancel, true);
  assert.equal(view.actions.accept, false);
  assert.equal(view.actions.edit, true);
  const mv = sj.jobsFor(mech, { now: NOW }).find((j) => j.id === row.id);
  assert.equal(mv.actions.accept, true);
  await sj.commentJob(mech, { id: row.id, text: 'Посмотрю после обеда' }, NOW);
  const edited = sj.editJob(manager, { id: row.id, title: 'Проверить свет и поворотники', vehicleId: bike.id, due: '2026-12-09' }, NOW);
  assert.equal(edited.title, 'Проверить свет и поворотники');
  assert.throws(() => sj.editJob(mech, { id: row.id, title: 'Чужая заявка' }, NOW), err('read_only'));
  const r = await sj.stageJob(manager, { id: row.id, stage: 'lost', note: 'уже сделали' }, NOW);
  assert.equal(r.row.stage, 'lost');
  const notes = sj.jobsFor(owner, { now: NOW }).find((j) => j.id === row.id).notes.map((n) => n.kind);
  assert.deepEqual(notes, ['create', 'comment', 'edit', 'stage_lost']);
});

test('подготовка к выдаче: выключена — нет; включена — бронь на завтра; бронь убрали — отменена', () => {
  const tomorrow = Date.parse('2026-12-09T00:00:00+07:00');
  const cars = [{ plate: '2222', segments: [{ kind: 'reserve', from: tomorrow, to: tomorrow + 3 * 86400000 }] }];
  sj.syncJobs(cars, NOW);
  assert.equal(byKind('prep').length, 0);
  assert.throws(() => sj.setPrepSettings({ on: true, types: [] }), err('no_types'));
  assert.throws(() => sj.setPrepSettings({ on: true, days: 9 }), err('bad_days'));
  sj.setPrepSettings({ on: true, days: 1, types: ['car'], text: 'Помыть и заправить' });
  sj.syncJobs([{ plate: '1111', segments: cars[0].segments }], NOW);
  assert.equal(byKind('prep').length, 0, 'скутеры не выбраны');
  sj.syncJobs(cars, NOW);
  const [job] = byKind('prep', car.id);
  assert.equal(job.due, '2026-12-09');
  assert.equal(job.info.text, 'Помыть и заправить');
  // Снимок парка не загрузился — ничего не закрываем
  sj.syncJobs(null, NOW);
  assert.equal(byKind('prep', car.id)[0].stage, 'new');
  sj.syncJobs([{ plate: '2222', segments: [] }], NOW);
  const gone = byKind('prep', car.id)[0];
  assert.equal(gone.stage, 'lost');
  assert.ok(gone.notes.some((n) => n.text === 'booking_gone'));
  sj.setPrepSettings({ on: false });
});

test('мини-CRM игры: заявки с этапами, мои, просрочка', async () => {
  const row = await sj.createJob(owner, { title: 'Заменить зеркало', vehicleId: scooter.id, due: '2026-12-07', assigneeEmail: 'nobody@test' }, NOW).catch((e) => e);
  assert.equal(row.code, 'bad_assignee');
  const job = await sj.createJob(owner, { title: 'Заменить зеркало', vehicleId: scooter.id, due: '2026-12-07' }, NOW);
  await sj.stageJob(mech, { id: job.id, stage: 'accepted' }, NOW);
  const crm = sj.jobsCrm(mech, { now: NOW });
  const item = crm.items.find((x) => x.id === job.id);
  assert.equal(item.stage, 'accepted');
  assert.equal(item.mine, true);
  assert.equal(item.overdue, true);
  assert.equal(item.plate, '1111');
  assert.equal(crm.lead, true);
  assert.equal(sj.jobsCrm(owner, { viewAs: true, now: NOW }).items.find((x) => x.id === job.id).mine, false);
  assert.ok(sj.newJobsCount() >= 0);
  db.raw.prepare('SELECT 1').get();
});

test('статус «Сервис» в «Парке» (в т.ч. из WS) — заявка «В ремонте», одна на заход в ремонт', async () => {
  const moto = saveVehicle({ plate: '4444', type: 'motorcycle', brand: 'Honda', model: 'CB500', clientModel: 'Honda CB500' }, owner.email);
  const van = saveVehicle({ plate: '5555', type: 'car', brand: 'Kia', model: 'Carnival', clientModel: 'Kia Carnival' }, owner.email);
  const snap = (motoStatus, vanStatus = 'free') => [
    { plate: '4444', status: motoStatus, source: { kind: 'ws' }, segments: [] },
    { plate: '5555', status: vanStatus, source: { kind: 'portal' }, segments: [] }
  ];
  sj.syncJobs(snap('free'), NOW);
  assert.equal(byKind('repair', moto.id).length, 0, 'свободна — заявки нет');
  sj.syncJobs(snap('service'), NOW);
  let list = byKind('repair', moto.id);
  assert.equal(list.length, 1);
  assert.equal(list[0].stage, 'work');
  assert.equal(list[0].info.state, 'in_repair');
  assert.equal(list[0].info.src, 'ws');
  sj.syncJobs(snap('service'), NOW + 60000);
  assert.equal(byKind('repair', moto.id).length, 1, 'повторно не ставится');
  // Механик закрыл, техника ещё в ремонте — новая заявка не появляется
  await sj.stageJob(mech, { id: list[0].id, stage: 'done', free: false }, NOW + 120000);
  sj.syncJobs(snap('service'), NOW + 180000);
  list = byKind('repair', moto.id);
  assert.equal(list.length, 1);
  assert.equal(list[0].stage, 'done');
  // Снимок парка не загрузился — заход в ремонт не забываем
  sj.syncJobs(null, NOW + 240000);
  sj.syncJobs(snap('service'), NOW + 300000);
  assert.equal(byKind('repair', moto.id).length, 1);
  // Вышла из ремонта и снова заехала — новая заявка; вышла — заявка «готово» сама
  sj.syncJobs(snap('free'), NOW + 360000);
  sj.syncJobs(snap('service'), NOW + 420000);
  list = byKind('repair', moto.id).filter((j) => j.stage !== 'done');
  assert.equal(list.length, 1);
  sj.syncJobs(null, NOW + 480000);
  assert.equal(byKind('repair', moto.id).filter((j) => j.stage !== 'done').length, 1, 'без снимка не закрываем');
  sj.syncJobs(snap('free'), NOW + 540000);
  const closed = byKind('repair', moto.id).find((j) => j.id === list[0].id);
  assert.equal(closed.stage, 'done');
  assert.ok(closed.notes.some((n) => n.kind === 'auto_done' && n.text === 'park'));
  // По технике уже есть открытая заявка — вторую не ставим
  const task = await sj.createJob(owner, { title: 'Проверить тормоза', vehicleId: van.id }, NOW);
  sj.syncJobs(snap('free', 'service'), NOW + 600000);
  assert.equal(byKind('repair', van.id).length, 0);
  assert.equal(byKind('repair', van.id).length + byKind('task', van.id).length, 1);
  await sj.stageJob(owner, { id: task.id, stage: 'lost' }, NOW + 610000);
  sj.syncJobs(snap('free', 'service'), NOW + 660000);
  const [vanJob] = byKind('repair', van.id);
  assert.equal(vanJob.info.src, 'park');
});

test('отмена заявки: технику, которую уже выдали, «свободной» не делаем; в ремонте — освобождаем', async () => {
  const { addStatusEvent } = await import('../src/vehicleStatus.js');
  const { invalidateFleet } = await import('../src/fleet.js');
  const van2 = saveVehicle({ plate: '7771', type: 'car', brand: 'Toyota', model: 'Hiace', clientModel: 'Toyota Hiace' }, owner.email);
  const van3 = saveVehicle({ plate: '7772', type: 'car', brand: 'Toyota', model: 'Vios', clientModel: 'Toyota Vios' }, owner.email);
  // Статус ставим как портал: событием, чтобы снимок парка видел «ремонт» / «аренду»
  sj.setStatusApplier(async (staff, body) => {
    applied.push(body);
    setRepair(body.vehicleId, body.kind === 'service' ? 'in_repair' : 'ok', staff.email, body.to);
    addStatusEvent(getVehicle(body.vehicleId), { kind: body.kind, to: body.to, note: body.note }, staff);
    invalidateFleet();
  });
  const day = (n) => new Date(Date.now() + 7 * 3600000 + n * 86400000).toISOString().slice(0, 10);
  // 1) В ремонт по заявке, потом менеджер выдал клиенту, механик отменил заявку — аренда остаётся
  const a = await sj.createJob(owner, { title: 'Стук в подвеске', vehicleId: van2.id });
  await sj.stageJob(mech, { id: a.id, stage: 'accepted' });
  await sj.stageJob(mech, { id: a.id, stage: 'work', repair: true, repairUntil: day(5) });
  addStatusEvent(getVehicle(van2.id), { kind: 'rent', to: day(3) }, manager);
  invalidateFleet();
  const before = applied.length;
  await sj.stageJob(mech, { id: a.id, stage: 'lost', note: 'клиент уже уехал' });
  assert.equal(applied.slice(before).filter((x) => x.kind === 'free').length, 0, 'аренду отменой заявки не закрываем');
  // 2) В ремонте и отменили — освобождаем, как раньше
  const b = await sj.createJob(owner, { title: 'Замена масла', vehicleId: van3.id });
  await sj.stageJob(mech, { id: b.id, stage: 'accepted' });
  await sj.stageJob(mech, { id: b.id, stage: 'work', repair: true, repairUntil: day(5) });
  const mid = applied.length;
  await sj.stageJob(mech, { id: b.id, stage: 'lost' });
  assert.deepEqual(applied.slice(mid).map((x) => x.kind), ['free'], 'из ремонта — свободна');
  sj.setStatusApplier(async (staff, body) => {
    applied.push(body);
    setRepair(body.vehicleId, body.kind === 'service' ? 'in_repair' : 'ok', staff.email);
  });
});

test('ремонт в карточке: механик закрыл, а технику оставил «в ремонте» — новой заявки нет, пока ремонт не кончится', async () => {
  const quad = saveVehicle({ plate: '6666', type: 'scooter', brand: 'Yamaha', model: 'NMAX', clientModel: 'Yamaha NMAX' }, owner.email);
  const open = () => byKind('repair', quad.id).filter((j) => j.stage !== 'done' && j.stage !== 'lost');
  setRepair(quad.id, 'in_repair', owner.email);
  sj.syncJobs(null, NOW);
  const [first] = open();
  assert.ok(first);
  // «Готово» без галочки «Техника свободна»: техника в ремонте, заявки по кругу не появляются
  await sj.stageJob(mech, { id: first.id, stage: 'done', free: false }, NOW + 1000);
  assert.equal(getVehicle(quad.id).repair, 'in_repair');
  for (let i = 1; i <= 3; i++) sj.syncJobs(null, NOW + i * 600000);
  assert.equal(open().length, 0);
  assert.equal(byKind('repair', quad.id).length, 1);
  // Со снимком «Парка» («в ремонте») — тоже нет
  sj.syncJobs([{ plate: '6666', status: 'service', source: { kind: 'portal' }, segments: [] }], NOW + 2400000);
  assert.equal(byKind('repair', quad.id).length, 1);
  // Ремонт кончился (исправна и свободна), потом снова в ремонт — новая заявка
  setRepair(quad.id, 'ok', owner.email);
  sj.syncJobs([{ plate: '6666', status: 'free', source: { kind: 'portal' }, segments: [] }], NOW + 3000000);
  setRepair(quad.id, 'in_repair', owner.email);
  sj.syncJobs(null, NOW + 3600000);
  assert.equal(open().length, 1, 'новый ремонт — новая заявка');
  // «Отмена» без галочки — то же правило
  await sj.stageJob(mech, { id: open()[0].id, stage: 'lost', free: false }, NOW + 3601000);
  sj.syncJobs(null, NOW + 4200000);
  assert.equal(open().length, 0);
  // «Готово» с галочкой — техника свободна, запрета нет
  setRepair(quad.id, 'ok', owner.email);
  sj.syncJobs(null, NOW + 4800000);
  setRepair(quad.id, 'in_repair', owner.email);
  sj.syncJobs(null, NOW + 5400000);
  const [again] = open();
  assert.ok(again);
  await sj.stageJob(mech, { id: again.id, stage: 'done', free: true }, NOW + 5401000);
  assert.equal(getVehicle(quad.id).repair, 'ok');
  setRepair(quad.id, 'in_repair', owner.email);
  sj.syncJobs(null, NOW + 6000000);
  assert.equal(open().length, 1);
});
