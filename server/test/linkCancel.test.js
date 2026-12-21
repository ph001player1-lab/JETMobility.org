// Бронь, которую Аналитик привязал к заявке (отчёт группы или событие портала), отменили или удалили:
// заявка снова «В работе», ведущему вопрос «Бронь отменена. Заявка ещё нужна?» и push один раз;
// «Оставить» снимает вопрос. Вопрос клиента с меткой рекламы — обращение в «Маркетинге». Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const links = await import('../src/requestLinks.js');
const deals = await import('../src/requestDeals.js');
const { recordCancel } = await import('../src/bookingCancel.js');
const { addStatusDelete } = await import('../src/statusHidden.js');
const { leadRows } = await import('../src/marketing.js');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const admin = { email: 'admin@test.dev', name: 'Test Admin', role: 'admin' };
const lena = { email: 'lena@test.dev', name: 'Test Lena', role: 'manager' };
const HOUR = 3600e3;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const day = (n) => iso(now + n * 86400e3).slice(0, 10);

function request(extra = {}) {
  const id = db.createRequest({ channel: 'whatsapp', vehicleType: 'car', model: 'Test SUV', dateFrom: day(3), dateTo: day(10), clientName: 'Test Client', ...extra }).id;
  run("UPDATE requests SET created_at = ?, status = 'taken', taken_by_id = ?, taken_by_name = ?, taken_at = ? WHERE id = ?",
    iso(now - 5 * HOUR), `portal:${lena.email}`, lena.name, iso(now - 5 * HOUR + 600e3), id);
  return id;
}
const link = (id, ref, plate = '1839') => links.linkRequest(id, { ref, kind: 'booking', plate, model: 'Test SUV', from: day(3), to: day(10), name: 'Test Client' }, 'phone', admin);
async function deal(id) {
  const ctx = await deals.dealContext();
  return deals.dealOf(db.getRequest(id), ctx);
}
function fakeRes() {
  return { statusCode: 0, body: null, headers: {}, setHeader(k, v) { this.headers[k] = v; }, writeHead(s) { this.statusCode = s; return this; },
    end(b) { this.body = b ? JSON.parse(String(b)) : null; } };
}
const jsonReq = (obj) => {
  const buf = Buffer.from(JSON.stringify(obj));
  return { headers: { 'content-type': 'application/json', 'content-length': String(buf.length) }, async *[Symbol.asyncIterator]() { yield buf; },
    on(ev, fn) { if (ev === 'data') fn(buf); if (ev === 'end') fn(); return this; } };
};

test('бронь из отчёта группы отменили — «В работе» и вопрос ведущему, push один раз, «Оставить» снимает', async () => {
  const id = request();
  link(id, 'group:T411_A');
  assert.equal((await deal(id)).stage, 'booked');
  assert.ok(!deals.holdingRequests().some((r) => r.id === id), 'с бронью заявка машину второй раз не держит');

  recordCancel({ refKey: 'group:T411_A:1839', plateKey: '1839', plate: '1839', code: 'refused', comment: 'передумал' }, admin);
  const d = await deal(id);
  assert.equal(d.stage, 'work', 'отменённая бронь — больше не «Бронь»');
  assert.equal(d.linked, null);
  assert.deepEqual([d.cancelAsk?.ref, d.cancelAsk?.code, d.cancelAsk?.reason], ['group:T411_A', 'refused', 'передумал']);
  assert.equal(d.unlinked, false);
  const asks = deals.linkCancelAsks(Date.now());
  const mine = asks.find((x) => x.r.id === id);
  assert.equal(mine?.leader, lena.email, 'push — тому, кто ведёт');
  assert.ok(!deals.holdingRequests().some((r) => r.id === id), 'пока ведущий не ответил — машину не держит');

  const res = fakeRes();
  await deals.requestCancelKeep(lena, jsonReq({ id }), res);
  assert.equal(res.body?.ok, true);
  const kept = await deal(id);
  assert.equal(kept.cancelAsk, null, '«Оставить» — вопрос снят');
  assert.equal(kept.stage, 'work');
  assert.ok(deals.holdingRequests().some((r) => r.id === id), 'клиент ещё хочет — заявка снова держит машину');
  assert.ok(!deals.linkCancelAsks(Date.now()).some((x) => x.r.id === id));
});

test('отменили другую машину из того же отчёта — привязанная бронь остаётся', async () => {
  const id = request();
  link(id, 'group:T411_B', '1839');
  recordCancel({ refKey: 'group:T411_B:9999', plateKey: '9999', plate: '9999', code: 'gone' }, admin);
  const d = await deal(id);
  assert.equal(d.stage, 'booked');
  assert.equal(d.cancelAsk, null);
});

test('удалённая бронь и отменённая бронь портала — тоже вопрос', async () => {
  const del = request();
  link(del, 'group:T411_C', '7777');
  addStatusDelete({ kind: 'booking', no: 'Б-0001', plateKey: '7777', plate: '7777', reason: 'ошиблись машиной', refs: ['group:T411_C:7777'] }, admin);
  const a = await deal(del);
  assert.deepEqual([a.stage, a.cancelAsk?.code, a.cancelAsk?.reason], ['work', 'deleted', 'ошиблись машиной']);

  const portal = request();
  const ev = run("INSERT INTO vehicle_events (plate_key, plate, kind, date_from, date_to, at) VALUES ('6666', '6666', 'reserve', ?, ?, ?)", day(3), day(10), iso(now - 3 * HOUR)).lastInsertRowid;
  link(portal, `portal:${ev}`, '6666');
  assert.equal((await deal(portal)).stage, 'booked');
  run('UPDATE vehicle_events SET undone_at = ?, undone_by = ? WHERE id = ?', iso(now - HOUR), admin.email, ev);
  const b = await deal(portal);
  assert.deepEqual([b.stage, b.cancelAsk?.ref], ['work', `portal:${ev}`]);
});

test('давно отменённая бронь — без push (вопрос в карточке остаётся)', async () => {
  const id = request();
  link(id, 'group:T411_D', '4444');
  recordCancel({ refKey: 'group:T411_D:4444', plateKey: '4444', plate: '4444', code: 'ours' }, admin, now - 3 * 86400e3);
  run('UPDATE request_links SET at = ? WHERE request_id = ?', iso(now - 4 * 86400e3), id);
  assert.equal((await deal(id)).cancelAsk?.code, 'ours');
  assert.ok(!deals.linkCancelAsks(Date.now()).some((x) => x.r.id === id), 'старше двух суток — не шлём');
});

test('«Маркетинг»: вопрос с меткой рекламы — обращение, если у клиента нет заявки', () => {
  const rows = [
    { id: 1, kind: null, source_ref: 'fbads', client_chat_id: 'a' },
    { id: 2, kind: 'question', source_ref: 'fbads', client_chat_id: 'b' },
    { id: 3, kind: 'question', source_ref: 'fbads', client_chat_id: 'a' },
    { id: 4, kind: 'question', source_ref: null, client_chat_id: 'c' }
  ];
  assert.deepEqual(leadRows(rows).map((r) => r.id), [1, 2]);
});
