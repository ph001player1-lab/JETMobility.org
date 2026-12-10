// Аренды Автопроката за год (раз в сутки) для «Сверки аренд»: куски по 3 месяца склеиваются,
// машина без ответа оставляет прежние записи, старые месяцы видят аренды «только в Автопрокате»,
// аренда через начало свежего снимка — одна строка. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const hist = await import('../src/ws/rentHistory.js');
const recon = await import('../src/rentRecon.js');

const DAY = 86400000;
const at = (day, hm = '10:00') => Date.parse(`${day}T${hm}:00+07:00`);
const iso = (ms) => new Date(ms).toISOString();
const NOW = at('2026-12-10', '03:00');
db.setSetting('fx_rates', JSON.stringify({ fetchedAt: new Date().toISOString(), rates: { THB: 1, USD: 33, EUR: 36 } }));
saveVehicle({ plate: '8201', type: 'car', brand: 'Test', model: 'A', clientModel: 'Test A' }, 'boss@test');
saveVehicle({ plate: '8202', type: 'car', brand: 'Test', model: 'B', clientModel: 'Test B' }, 'boss@test');

// Автопрокат: 8201 — аренда в мае через границу запросов и аренда, идущая через начало снимка; 8202 — не отвечает
const RENTS = { c1: [[at('2026-05-01'), at('2026-05-20')], [at('2026-11-15'), at('2026-11-25')]] };
let calls = 0;
const api = { getCars: async () => [{ car_id: 'c1', number: '8201' }, { car_id: 'c2', number: '8202' }] };
const segmentsOf = async (carId, from, to) => {
  calls += 1;
  if (carId === 'c2') throw new Error('timeout');
  return (RENTS[carId] || []).filter(([a, b]) => a < to && b > from).map(([a, b]) => ({ kind: 'rent', from: Math.max(a, from), to: Math.min(b, to) }));
};

test('куски по 3 месяца склеиваются в одну аренду', () => {
  const m = hist.mergeSegments([{ from: 10, to: 20 }, { from: 20, to: 30 }, { from: 100000, to: 200000 }]);
  assert.deepEqual(m, [{ from: 10, to: 30 }, { from: 100000, to: 200000 }]);
});

test('загрузка за год: запросы кусками, аренды в базе, машина без ответа не стирает прежнее', async () => {
  db.raw.prepare("INSERT INTO ws_rent_history (car_id, plate_key, plate, seg_from, seg_to) VALUES ('c2', '8202', '8202', ?, ?)").run(iso(at('2026-03-01')), iso(at('2026-03-05')));
  const state = await hist.refreshWsRentHistory({ now: NOW, api, segmentsOf });
  assert.equal(state.cars, 2);
  assert.equal(state.failed, 1);
  assert.equal(calls, 5, '8201 — 4 куска за 365 дней; 8202 — после первой ошибки дальше не спрашиваем');
  const all = hist.historyRentsBetween(NOW - 366 * DAY, NOW);
  const c1 = all.filter((r) => r.plateKey === '8201');
  assert.equal(c1.length, 2, 'майская аренда — одна, хоть и пересекла границу запросов');
  assert.equal(c1[0].from, at('2026-05-01'));
  assert.equal(c1[0].to, at('2026-05-20'));
  assert.ok(all.some((r) => r.plateKey === '8202'), 'старая запись 8202 осталась');
  assert.equal(hist.rentHistoryState().at, iso(NOW));
});

test('сверка за май видит аренду «только в Автопрокате» из истории', async () => {
  _setWsSnapshot(null);
  recon.invalidateRentRecon();
  const data = await recon.rentRecon('2026-05', NOW);
  const r = data.rows.find((x) => x.plate === '8201');
  assert.ok(r?.wsOnly);
  assert.equal(r.key, 'ws:8201:2026-05-01');
  assert.equal(r.toDay, '2026-05-20');
  assert.equal(data.wsHistory.at, iso(NOW));
});

test('аренда через начало свежего снимка — одна: начало из истории, конец из снимка', () => {
  const winFrom = at('2026-11-20');
  const snap = { windowFrom: iso(winFrom), cars: [{ plate: '8201', segments: [{ kind: 'rent', from: iso(winFrom), to: iso(at('2026-11-27')) }] }] };
  const list = recon.wsRentsBetween(at('2026-11-01'), at('2026-12-01'), snap, [
    { plate: '8201', plateKey: '8201', from: at('2026-11-15'), to: at('2026-11-25') },
    { plate: '8201', plateKey: '8201', from: at('2026-11-21'), to: at('2026-11-22') }
  ]);
  assert.equal(list.length, 1, 'история внутри снимка не дублирует');
  assert.equal(list[0].from, at('2026-11-15'));
  assert.equal(list[0].to, at('2026-11-27'), 'продлили в Автопрокате — конец из снимка');
});
