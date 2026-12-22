// Заявки агентов и партнёров: метка «🤝 Агент» (просят бронь для своего клиента — как клиентская
// сделка, срочно) и «🏢 B2B» (предложение о сотрудничестве — колонка «🏢 B2B», вне клиентских цифр).
// Решение владельца 22.12. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const deals = await import('../src/requestDeals.js');
const sender = await import('../src/staffSender.js');
const h = await import('../src/botHandoff.js');
const { staffMessage } = await import('../src/client.js');
const { formatStaffRequest } = await import('../src/format.js');
const { funnelOf } = await import('../src/gameDesk.js');
const { markPartners434 } = await import('../src/oneOffFixes.js');
(await import('../src/groupTexts.js')).useRequestsLang(() => 'ru');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const admin = { email: 'admin434@test.dev', name: 'Test Admin', role: 'admin' };
const lena = { email: 'lena434@test.dev', name: 'Test Lena', role: 'manager' };
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const day = (n) => iso(now + n * 86400e3).slice(0, 10);

function request(extra = {}) {
  const id = db.createRequest({ channel: 'whatsapp', vehicleType: 'car', model: 'Test SUV', dateFrom: day(3), dateTo: day(10), clientName: 'Test Partner', ...extra }).id;
  run("UPDATE requests SET status = 'taken', taken_by_id = ?, taken_by_name = ?, taken_at = ? WHERE id = ?", `portal:${lena.email}`, lena.name, iso(now - 600e3), id);
  return id;
}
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
const setStage = (id, stage) => deals.requestStage(admin, jsonReq({ id, stage }), fakeRes());

test('бот: агент и B2B — сразу менеджеру, с меткой заявки', () => {
  assert.equal(h.handoffGate({ reason: 'agent', text: 'need Ford for my client 20–30 Dec' }), 'now');
  assert.equal(h.handoffGate({ reason: 'b2b', text: 'we have 37 villas, want to list your bikes' }), 'now');
  assert.equal(h.senderOfReason('agent'), 'agent');
  assert.equal(h.senderOfReason('b2b'), 'b2b');
  assert.equal(h.senderOfReason('bargain'), null);
  assert.ok(h.HANDOFF_REASONS.includes('agent') && h.HANDOFF_REASONS.includes('b2b'));
});

test('«🤝 Это агент» запоминает номер; бот передаёт его сообщения менеджеру без продаж', async () => {
  const id = request({ clientPhone: '66810043401', kind: 'question' });
  sender.setRequestSender(db.getRequest(id), 'agent', admin);
  assert.equal(db.getRequest(id).sender, 'agent');
  const who = sender.senderOf({ channel: 'whatsapp', phone: '0810043401' });
  assert.equal(who.kind, 'agent');
  assert.equal(who.how, 'manual');

  // Новое сообщение агента — в заявку «🤝 Агент», ответ «Спасибо, передали менеджеру»
  run("UPDATE requests SET status = 'done' WHERE id = ?", id);
  const out = [];
  const chat = { channel: 'telegram', key: 'tg:43402', id: 43402, name: 'Test Agent', ui: { send: async (t) => { out.push(t); } } };
  await staffMessage(chat, 'Need a Ford Everest for my client, 20.12–19.01, price?', { kind: 'agent', name: 'Test Agent', note: 'Test Agent' });
  const r = db.raw.prepare("SELECT * FROM requests WHERE client_chat_id = '43402' ORDER BY id DESC LIMIT 1").get();
  assert.equal(r.sender, 'agent');
  assert.match(r.comment, /Ford Everest/);
  assert.match(out.join('\n'), /передали менеджеру|passed it to a manager/i);

  // «🙋 Это клиент» снимает метку и номер
  sender.setRequestSender(db.getRequest(id), 'client', admin);
  assert.equal(sender.senderOf({ channel: 'whatsapp', phone: '66810043401' }), null);
});

test('агент — клиентская сделка: в воронке; карточка группы «🤝 Пишет агент»', async () => {
  const id = request({ clientPhone: '66810043403', sender: 'agent', senderNote: '🤖' });
  const d = await deal(id);
  assert.equal(d.stage, 'work');
  assert.equal(funnelOf([{ r: db.getRequest(id), deal: d }], now - 86400e3).counts.new, 1, 'агент — в воронке');
  assert.match(formatStaffRequest(db.getRequest(id)), /Пишет агент/);
});

test('колонка «🏢 B2B»: метка ставится сама, заявка вне клиентских цифр, «Это клиент» возвращает', async () => {
  const id = request({ clientPhone: '66810043404', dateFrom: day(-3), dateTo: day(2) });
  assert.ok((await deal(id)).staleAsk, 'клиентская заявка: «Дата выдачи прошла, брони нет»');
  await setStage(id, 'b2b');
  const r = db.getRequest(id);
  assert.equal(r.sender, 'b2b');
  const d = await deal(id);
  assert.equal(d.stage, 'b2b');
  assert.equal(d.staleAsk, null, 'B2B — без вопроса про дату выдачи');
  assert.equal(d.silent, null);
  assert.equal(funnelOf([{ r, deal: d }], now - 86400e3).counts.new, 0, 'B2B не в воронке');
  assert.ok(!deals.holdingRequests().some((x) => x.id === id), 'B2B не держит машину');
  const sql = "SELECT COUNT(*) n FROM requests WHERE id = ? AND (sender IS NULL OR sender NOT IN ('staff', 'b2b'))";
  assert.equal(db.raw.prepare(sql).get(id).n, 0, 'B2B не в клиентских выборках');
  const acts = deals.dealActions(r, d, admin);
  assert.equal(acts.resolve, true, '«Завершена» без причины отказа');
  assert.equal(acts.book, false, 'у B2B нет «Забронировать»');
  assert.equal(acts.issue, false, 'у B2B нет «Выдать»');
  assert.equal(acts.sender, true);
  assert.match(formatStaffRequest(r), /B2B/);

  // «🙋 Это клиент»: метка снята, этап снова по данным
  sender.setRequestSender(db.getRequest(id), 'client', admin);
  run("UPDATE request_stages SET stage = NULL WHERE request_id = ? AND stage = 'b2b'", id);
  assert.equal(db.getRequest(id).sender, null);
  assert.equal((await deal(id)).stage, 'work');
});

test('B2B без номера (сайт) — метка только этой заявке; «Это клиент» снимает её без номера', () => {
  const id = db.createRequest({ channel: 'site', clientName: 'Test Villa', kind: 'question', comment: 'partnership' }).id;
  sender.setRequestSender(db.getRequest(id), 'b2b', admin);
  assert.equal(db.getRequest(id).sender, 'b2b');
  sender.setRequestSender(db.getRequest(id), 'client', admin);
  assert.equal(db.getRequest(id).sender, null);
  assert.throws(() => sender.setRequestSender(db.getRequest(id), 'agent', admin), /no_contact/, 'агента без номера не запомнить');
});

test('разовая правка: #109 — агент, #126 — B2B в колонке; повторно не трогает', async () => {
  // Номера 109 и 126 — как в рабочей базе: создаём заявки до этих номеров
  while ((db.raw.prepare('SELECT MAX(id) AS n FROM requests').get().n || 0) < 126) db.createRequest({ channel: 'telegram', clientName: 'Filler', kind: 'question' });
  run("UPDATE requests SET channel = 'whatsapp', client_phone = '66810043409', sender = NULL, comment = ? WHERE id = 109",
    '💸 Bargain: Agent wants Ford Everest Titanium for 60,000 THB monthly rate');
  run("UPDATE requests SET channel = 'whatsapp', client_phone = '66810043426', sender = NULL, status = 'taken', comment = ? WHERE id = 126",
    'B2B partnership proposal from a villa company');
  markPartners434();
  assert.equal(db.getRequest(109).sender, 'agent');
  assert.equal(sender.senderOf({ channel: 'whatsapp', phone: '66810043409' })?.kind, 'agent', 'номер агента запомнен');
  assert.equal(db.getRequest(126).sender, 'b2b');
  assert.equal((await deal(126)).stage, 'b2b');
  assert.equal(sender.senderOf({ channel: 'whatsapp', phone: '66810043426' }), null, 'номер B2B не запоминаем');
  assert.match(db.getSetting('fix:partners-434'), /#109 agent, #126 b2b/);
  run('UPDATE requests SET sender = NULL WHERE id = 109');
  markPartners434();
  assert.equal(db.getRequest(109).sender, null, 'второй раз не запускается');
});
