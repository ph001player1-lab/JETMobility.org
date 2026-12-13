// 🔎 Аналитик: «Что известно» у вопроса — портал и Автопрокат рядом, календарь машины (две строки,
// листается), сообщения группы по машине с 📌 на том, на которое опирается портал, документы.
// Данные выдуманные; даты — от текущего дня
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
await import('../src/documents.js');
const journal = await import('../src/journal/journal.js');
const { invalidateStatuses } = await import('../src/vehicleStatus.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { getFleet, invalidateFleet } = await import('../src/fleet.js');
const { evidenceOf, SPAN_DAYS } = await import('../src/analystEvidence.js');
const { bangkokDay } = await import('../src/util.js');

const boss = { email: 'boss@test', name: 'Boss', role: 'admin' };
const manager = { email: 'lena@test', name: 'Lena', role: 'manager' };
const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString();
const now = Date.now();
const today = bangkokDay(now);
const dayAt = (offset, hm) => Date.parse(`${today}T${hm}:00+07:00`) + offset * DAY;
const dmy = (offset) => { const d = bangkokDay(dayAt(offset, '12:00')); return `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(2, 4)}`; };

saveVehicle({ plate: '7531', type: 'scooter', brand: 'Test', model: 'Bike E', clientModel: 'Test Bike E' }, 'boss@test');
// Выдача в группе 3 дня назад, на 7 дней; потом ещё одно сообщение о машине
journal.storeMessage({ id: 'T300_1', source: 'live', ts: iso(dayAt(-3, '11:00')), author: '66800000031', authorName: 'Test Writer',
  text: `RENT\n\nTest Bike E #7531\n\nDate: ${dmy(-3)}\nReturn: ${dmy(4)}\nDay: 7\nContact: Test Client`, mediaCount: 0 });
journal.storeMessage({ id: 'T300_2', source: 'live', ts: iso(dayAt(-1, '15:00')), author: '66800000032', authorName: 'Test Helper',
  text: 'Test Bike E #7531 washed and fuelled', mediaCount: 0 });
// В Автопрокате аренда закончилась вчера, сегодня свободна
_setWsSnapshot({ updatedAt: iso(now), windowFrom: iso(now - 20 * DAY), windowTo: iso(now + 30 * DAY),
  cars: [{ id: 'w7531', plate: '7531', model: 'Test', status: 'free',
    segments: [{ kind: 'rent', from: iso(dayAt(-3, '11:00')), to: iso(dayAt(-1, '16:00')) }] }] });
db.raw.prepare("INSERT INTO ws_car_state (car_id, plate, signature, status, updated_at) VALUES ('w7531', '7531', 'x', 'free', ?)").run(iso(dayAt(-1, '18:00')));
invalidateStatuses();
invalidateFleet();
await getFleet();

test('портал и Автопрокат рядом: статус, даты, откуда в портале, когда меняли в Автопрокате', async () => {
  const x = await evidenceOf({ plate: '7531' }, boss, now);
  assert.equal(x.plate, '7531');
  assert.equal(x.portal.status, 'rent');
  assert.equal(x.portal.from, bangkokDay(dayAt(-3, '12:00')));
  assert.equal(x.portal.source.kind, 'group');
  assert.equal(x.portal.source.by, 'Test Writer');
  assert.equal(x.ws.status, 'free');
  assert.equal(x.ws.changedAt, iso(dayAt(-1, '18:00')));
});

test('календарь: 4 недели, строки «Портал» и «Автопрокат»; листается от любого дня', async () => {
  const x = await evidenceOf({ plate: '7531' }, boss, now);
  assert.equal(x.cal.days, 2 * SPAN_DAYS);
  assert.equal(x.cal.today, today);
  assert.equal(x.cal.from, bangkokDay(now - SPAN_DAYS * DAY));
  const rent = x.cal.portal.find((s) => s.kind === 'rent');
  assert.ok(rent, 'аренда портала в календаре');
  assert.equal(rent.from, bangkokDay(dayAt(-3, '12:00')));
  assert.equal(x.cal.ws.length, 1);
  assert.equal(x.cal.ws[0].kind, 'rent');
  assert.equal(x.cal.ws[0].to, bangkokDay(dayAt(-1, '12:00')), 'последний день аренды в Автопрокате — вчера');
  // Пролистали на месяц вперёд — этих аренд там нет
  const later = await evidenceOf({ plate: '7531', from: bangkokDay(now + 30 * DAY) }, boss, now);
  assert.equal(later.cal.from, bangkokDay(now + 30 * DAY));
  assert.equal(later.cal.portal.length, 0);
});

test('сообщения группы по машине: новые сверху, 📌 — то, на которое опирается портал', async () => {
  const x = await evidenceOf({ plate: '7531' }, boss, now);
  assert.deepEqual(x.messages.map((m) => m.id), ['T300_2', 'T300_1']);
  assert.equal(x.messages.find((m) => m.id === 'T300_1').pinned, true);
  assert.equal(x.messages.find((m) => m.id === 'T300_2').pinned, false);
  assert.match(x.messages[1].text, /Return:/);
  assert.equal(x.messages[1].author, 'Test Writer');
});

test('только сообщение (без машины) и документы; сверка с Автопрокатом выключена — так и пишем', async () => {
  const x = await evidenceOf({ msg: 'T300_2' }, boss, now);
  assert.equal(x.portal, null);
  assert.equal(x.messages.length, 1);
  assert.equal(x.messages[0].pinned, true);
  const docId = Number(db.raw.prepare(`INSERT INTO documents (kind, number, data, created_at, updated_at) VALUES ('contract', 'T-300', '{}', ?, ?)`).run(iso(now), iso(now)).lastInsertRowid);
  const d = await evidenceOf({ docs: [docId, 999999] }, boss, now);
  assert.deepEqual(d.docs.map((v) => v.number), ['T-300']);
  db.setSetting('ws.compare', 'off');
  try {
    invalidateStatuses();
    const off = await evidenceOf({ plate: '7531' }, boss, now);
    assert.equal(off.ws.off, true);
    assert.equal(off.cal.ws, null);
  } finally {
    db.setSetting('ws.compare', 'on');
    invalidateStatuses();
  }
});

test('маршрут — только владелец и админ', async () => {
  const { analystEvidenceRoute } = await import('../src/analystEvidence.js');
  const url = new URL('http://x/api/staff/analyst/evidence?plate=7531');
  await assert.rejects(analystEvidenceRoute(manager, {}, {}, url), (e) => e.status === 403);
});
