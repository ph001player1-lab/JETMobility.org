// Бронь, которую Аналитик привязал к заявке (отчёт группы или событие портала), отменили или удалили.
// Решение владельца 22.12: вопроса ведущему нет. Причина «клиент отказался / пропал» — заявка сама в «Отказ»,
// другая причина — заявка «В работе», дальше по правилу бота. Вопрос клиента с меткой рекламы — обращение в «Маркетинге».
// Данные выдуманные.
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

test('бронь из отчёта группы отменили «клиент отказался» — заявка сама в «Отказ», вопроса ведущему нет', async () => {
  const id = request();
  link(id, 'group:T411_A');
  assert.equal((await deal(id)).stage, 'booked');

  recordCancel({ refKey: 'group:T411_A:1839', plateKey: '1839', plate: '1839', code: 'refused', comment: 'передумал' }, admin);
  const d = await deal(id);
  assert.equal(d.linked, null);
  assert.deepEqual([d.linkGone?.ref, d.linkGone?.code, d.linkGone?.reason], ['group:T411_A', 'refused', 'передумал']);
  assert.ok(!('cancelAsk' in d), 'вопроса «Бронь отменена. Заявка ещё нужна?» больше нет');

  assert.ok(deals.settleCancelledLinks(Date.now()) >= 1);
  const lost = await deal(id);
  assert.equal(lost.stage, 'lost');
  assert.equal(db.raw.prepare('SELECT lost_reason FROM request_stages WHERE request_id = ?').get(id).lost_reason, 'changed_mind');
  const before = db.raw.prepare('SELECT stage_at FROM request_stages WHERE request_id = ?').get(id).stage_at;
  deals.settleCancelledLinks(Date.now());
  assert.equal(db.raw.prepare('SELECT stage_at FROM request_stages WHERE request_id = ?').get(id).stage_at, before, 'второй раз не трогаем');
});

test('«клиент пропал» — «Отказ» с причиной «не отвечает»', async () => {
  const id = request();
  link(id, 'group:T411_E', '5555');
  recordCancel({ refKey: 'group:T411_E:5555', plateKey: '5555', plate: '5555', code: 'gone' }, admin);
  deals.settleCancelledLinks(Date.now());
  assert.equal((await deal(id)).stage, 'lost');
  assert.equal(db.raw.prepare('SELECT lost_reason FROM request_stages WHERE request_id = ?').get(id).lost_reason, 'no_answer');
});

test('отменили другую машину из того же отчёта — привязанная бронь остаётся', async () => {
  const id = request();
  link(id, 'group:T411_B', '1839');
  recordCancel({ refKey: 'group:T411_B:9999', plateKey: '9999', plate: '9999', code: 'gone' }, admin);
  const d = await deal(id);
  assert.equal(d.stage, 'booked');
  assert.equal(d.linkGone, null);
});

test('удалённая бронь, отменённая бронь портала и «наша причина» — заявка «В работе», без отказа', async () => {
  const del = request();
  link(del, 'group:T411_C', '7777');
  addStatusDelete({ kind: 'booking', no: 'Б-0001', plateKey: '7777', plate: '7777', reason: 'ошиблись машиной', refs: ['group:T411_C:7777'] }, admin);
  const a = await deal(del);
  assert.deepEqual([a.stage, a.linkGone?.code, a.linkGone?.reason], ['work', 'deleted', 'ошиблись машиной']);

  const portal = request();
  const ev = run("INSERT INTO vehicle_events (plate_key, plate, kind, date_from, date_to, at) VALUES ('6666', '6666', 'reserve', ?, ?, ?)", day(3), day(10), iso(now - 3 * HOUR)).lastInsertRowid;
  link(portal, `portal:${ev}`, '6666');
  assert.equal((await deal(portal)).stage, 'booked');
  run('UPDATE vehicle_events SET undone_at = ?, undone_by = ? WHERE id = ?', iso(now - HOUR), admin.email, ev);
  const b = await deal(portal);
  assert.deepEqual([b.stage, b.linkGone?.ref], ['work', `portal:${ev}`]);

  const ours = request();
  link(ours, 'group:T411_D', '4444');
  recordCancel({ refKey: 'group:T411_D:4444', plateKey: '4444', plate: '4444', code: 'ours' }, admin);
  deals.settleCancelledLinks(Date.now());
  for (const id of [del, portal, ours]) assert.equal((await deal(id)).stage, 'work', `#${id}: не «Отказ» — дальше по правилу бота`);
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
