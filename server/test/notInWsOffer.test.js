// Карточка, которой нет в Автопрокате, клиентам не предлагается (решение 22.12, случай 7920):
// бот и сайт её не считают свободной, менеджеры (staff) видят как раньше. Отметка Аналитика
// «ждём Автопрокат», выключенная сверка или пустой снимок Автопроката снимают правило. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const { invalidateStatuses } = await import('../src/vehicleStatus.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { findAvailableModels, budgetModels, comboGrid, dateBoard, wantedModelOffer, getFleet, invalidateFleet, clientHiddenPlates } = await import('../src/fleet.js');
const { _setWsSnapshot, WS_COMPARE_KEY } = await import('../src/ws/sync.js');
const { bangkokDay } = await import('../src/util.js');

const DAY = 86400000;
const dayIso = (offset) => bangkokDay(Date.now() + offset * DAY);
const season = Number(db.raw.prepare(`INSERT INTO price_seasons (name, sort, verified, periods) VALUES ('Year', 0, 1, ?)`)
  .run(JSON.stringify([{ from: '01-01', to: '12-31' }])).lastInsertRowid);
const rate = (plate) => db.raw.prepare(`INSERT INTO price_rates (season_id, scope, key, model, tiers, deposit) VALUES (?, 'plate', ?, NULL, ?, 3000)`)
  .run(season, plate, JSON.stringify([500, 400, 300, 250, 200]));

const unit = (plate, model) => { saveVehicle({ plate, type: 'scooter', brand: 'Test', model, clientModel: model }, 'boss@test'); rate(plate); };
unit('8301', 'Test Glide X');   // есть в Автопрокате
unit('8302', 'Test Glide X');   // нет в Автопрокате
unit('8303', 'Test Glide Y');   // нет в Автопрокате, единственная
unit('8304', 'Test Glide Z');
unit('8305', 'Test Glide Z');
unit('8306', 'Test Glide Z');
const wsCar = (id, plate) => ({ id, plate, wsModel: 'Test', model: '', type: null, status: 'free', freeFrom: null, freeWeek: true, deposit: null, tariffs: [], segments: [] });
const fullWs = { updatedAt: new Date().toISOString(), cars: [wsCar(1, '8301'), wsCar(2, '8304'), wsCar(3, '8305'), wsCar(4, '8306')] };
_setWsSnapshot(fullWs);
invalidateStatuses();
invalidateFleet();
await getFleet();

const from = dayIso(5);
const to = dayIso(8);
const freeOf = (list, model) => list.find((m) => m.model === model)?.freePlates || [];

test('бот и сайт: карточек «нет в Автопрокате» среди свободных нет, менеджер видит все', async () => {
  assert.deepEqual([...await clientHiddenPlates()].sort(), ['8302', '8303']);
  const clients = await findAvailableModels('scooter', from, to);
  assert.deepEqual(freeOf(clients, 'Test Glide X'), ['8301']);
  assert.equal(clients.some((m) => m.model === 'Test Glide Y'), false);
  const staff = await findAvailableModels('scooter', from, to, { staff: true });
  assert.deepEqual(freeOf(staff, 'Test Glide X').sort(), ['8301', '8302']);
  assert.deepEqual(freeOf(staff, 'Test Glide Y'), ['8303']);
  // Подбор по бюджету: на сайте модели нет; «Что свободно на даты» у сотрудника — есть
  assert.equal((await budgetModels(from, to)).some((m) => m.model === 'Test Glide Y'), false);
  assert.equal(dateBoard(await comboGrid(from, to, { staff: true }), from, to).find((m) => m.model === 'Test Glide Y')?.units.length, 1);
  // Выбранная клиентом модель: единственная единица скрыта — свободной не называем
  const w = await wantedModelOffer('Test Glide Y', from, to, 'scooter');
  assert.ok(!w?.fully);
});

test('отметка «ждём Автопрокат» (машина подтверждена) — снова предлагается', async () => {
  db.setSetting('analyst.fleet_marks', JSON.stringify({ 'p:8303': { kind: 'keep' } }));
  const clients = await findAvailableModels('scooter', from, to);
  assert.deepEqual(freeOf(clients, 'Test Glide Y'), ['8303']);
  db.setSetting('analyst.fleet_marks', '{}');
});

test('«наша, но где она — неизвестно»: прячем до первого отчёта группы о ней', async () => {
  db.setSetting('analyst.fleet_marks', JSON.stringify({ 'p:8303': { kind: 'keep', rented: true, at: '2026-12-20T00:00:00.000Z' } }));
  assert.ok((await clientHiddenPlates()).has('8303'));
  const add = (id, ts, status) => {
    db.raw.prepare("INSERT INTO wa_messages (id, source, ts, author, text, kind, status) VALUES (?, 'live', ?, 'a', 'Returned', 'return', ?)").run(id, ts, status);
    db.raw.prepare("INSERT INTO wa_message_plates (message_id, plate, role) VALUES (?, '8303', 'main')").run(id);
  };
  add('old', '2026-12-10T05:00:00.000Z', 'ok');
  add('void', '2026-12-21T05:00:00.000Z', 'ignored');
  assert.ok((await clientHiddenPlates()).has('8303'), 'старый и отменённый отчёты не в счёт');
  add('new', '2026-12-22T05:00:00.000Z', 'ok');
  assert.equal((await clientHiddenPlates()).has('8303'), false);
  db.setSetting('analyst.fleet_marks', '{}');
});

test('сверка выключена или снимка нет — правило не действует', async () => {
  db.setSetting(WS_COMPARE_KEY, 'off');
  assert.equal((await clientHiddenPlates()).size, 0);
  db.setSetting(WS_COMPARE_KEY, 'on');
  _setWsSnapshot({ updatedAt: new Date().toISOString(), cars: [] });
  assert.equal((await clientHiddenPlates()).size, 0);
  // Снимок явно неполный (нет большей части парка) — не прячем
  _setWsSnapshot({ updatedAt: new Date().toISOString(), cars: [wsCar(1, '8301')] });
  assert.equal((await clientHiddenPlates()).size, 0);
  _setWsSnapshot(fullWs);
  assert.equal((await clientHiddenPlates()).size, 2);
});
