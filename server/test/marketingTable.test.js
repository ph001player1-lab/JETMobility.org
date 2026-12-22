// Кабинет агента: номер аренды и кто отметил её за агентом, окно заявки (телефон целиком — только своим
// клиентам). «Маркетинг»: периоды (прошлый месяц, любой месяц, свои даты), диалоги по ссылкам, окно
// источника со ссылками на карточки сделок. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
process.env.STAFF_EMAILS = 'main-admin@test.dev';
const db = await import('../src/db.js');
await import('../src/documents.js');
await import('../src/opsRegistry.js');
const access = await import('../src/access.js');
const m = await import('../src/marketing.js');
const marks = await import('../src/agentMarks.js');
const { agentCabinetData, markByOf, requestOriginOf } = await import('../src/agent.js');
const { markDealAgent, cardFor, invalidateDeals } = await import('../src/deals.js');
const { addPastRent, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { bangkokDay } = await import('../src/util.js');

const DAY = 86400000;
const admin = { email: 'admin@test.dev', name: 'Test Admin', role: 'admin' };
const role = access.saveRole({ name: 'Test outside agent', perms: { agent_mode: 'on', calendar: 'view' } }, admin.email);
const src = m.saveSource({ name: 'Test Coral Desk', kind: 'agent', code: 'testcoral', costType: 'commission', costValue: 10 });
access.saveStaff({ name: 'Test Coral', email: 'coral@test.dev', roleId: role.id, sourceId: src }, admin.email, { isAdminEmail: () => false });
const agent = marks.agentsList().find((a) => a.email === 'coral@test.dev');
const agentStaff = { email: 'coral@test.dev', role: 'agent', sourceId: src };

test('кто отметил аренду за агентом: сам, по отчёту, владелец или админ, сотрудник', () => {
  const own = new Set(['coral@test.dev']);
  assert.equal(markByOf({ how: 'portal', set_by_email: null }, own), 'self');
  assert.equal(markByOf({ how: 'manual', set_by_email: 'coral@test.dev' }, own), 'self');
  assert.equal(markByOf({ how: 'name' }, own), 'report');
  assert.equal(markByOf({ how: 'analyst' }, own), 'report');
  // Разовая правка без почты — решение владельца
  assert.equal(markByOf({ how: 'manual', set_by_email: null }, own), 'owner');
  assert.equal(markByOf({ how: 'manual', set_by_email: 'nobody@test.dev' }, own), 'staff');
  // Главный админ из настроек сервера (его нет в «Доступах») — «владелец или админ»
  assert.equal(markByOf({ how: 'manual', set_by_email: 'main-admin@test.dev' }, own), 'owner');
  // Заявка, которую завела отметка, — «кто отметил»; иначе своя (кабинет) или по ссылке
  assert.equal(requestOriginOf({ channel: 'agent' }, null, own), 'self');
  assert.equal(requestOriginOf({ channel: 'whatsapp' }, null, own), 'link');
  assert.equal(requestOriginOf({ channel: 'agent' }, { request_made: 1, how: 'manual', set_by_email: null }, own), 'owner');
});

test('кабинет: заявка по ссылке — телефон целиком; заявка от отметки — последние 4 цифры, имя видно', async () => {
  db.createRequest({ channel: 'whatsapp', clientName: 'Test Link Client', clientPhone: '+66 81 000 1111', model: 'Test Scooter', sourceRef: 'testcoral' });
  const card = {
    id: 9101, kind: 'rent', num: 98, from: '2027-01-04', until: '2027-01-06', end: '2027-01-07T08:00:00.000Z',
    client: { phone: '+66 81 000 2222', name: 'Test Marked Client' },
    parts: [{ src: 'group', ref: 'T414_A', start: Date.parse('2027-01-04T11:00:00.000Z'), v: { plate: '7414', clientModel: 'Test Cruiser' } }]
  };
  const mark = markDealAgent(card, agent, { email: null, name: 'Test Fix' });
  const data = await agentCabinetData(agentStaff, new URL('http://x/'));
  const link = data.requests.find((r) => r.clientName === 'Test Link Client');
  assert.equal(link.origin, 'link');
  assert.equal(link.phone, '+66 81 000 1111');
  assert.equal(link.mark, null);
  const marked = data.requests.find((r) => r.id === mark.request_id);
  assert.ok(marked, JSON.stringify(data.requests));
  assert.equal(marked.origin, 'owner');
  assert.equal(marked.clientName, 'Test Marked Client');
  assert.equal(marked.phone, null, 'чужой клиент — без полного номера');
  assert.equal(marked.phoneTail, '2222');
  assert.equal(marked.mark.by, 'owner');
});

test('период: прошлый месяц, любой месяц, свои даты; непонятное — текущий месяц', () => {
  const now = Date.parse('2026-12-21T10:00:00+07:00');
  const prev = m.rangeOf('prev', now);
  assert.deepEqual([prev.key, prev.fromDay, prev.toDay, prev.days, prev.month], ['prev', '2026-11-01', '2026-11-30', 30, '2026-11']);
  assert.equal(prev.to, Date.parse('2026-12-01T00:00:00+07:00') - 1);
  const oct = m.rangeOf('m:2026-10', now);
  assert.deepEqual([oct.fromDay, oct.toDay, oct.days, oct.month], ['2026-10-01', '2026-10-31', 31, '2026-10']);
  // Январь — переход через год
  assert.equal(m.rangeOf('prev', Date.parse('2027-01-05T10:00:00+07:00')).fromDay, '2026-12-01');
  // Этот месяц через m: — как «Месяц»; будущий — тоже текущий
  assert.equal(m.rangeOf('m:2026-12', now).key, 'month');
  assert.equal(m.rangeOf('m:2027-03', now).key, 'month');
  // Свои даты: перепутаны местами — меняем, после сегодня — до сегодня, больше года — год
  const r = m.rangeOf('r:2026-12-10:2026-12-01', now);
  assert.deepEqual([r.key, r.fromDay, r.toDay, r.days, r.month], ['r:2026-12-01:2026-12-10', '2026-12-01', '2026-12-10', 10, null]);
  assert.equal(r.to, Date.parse('2026-12-11T00:00:00+07:00') - 1);
  const future = m.rangeOf('r:2026-12-15:2027-02-01', now);
  assert.equal(future.toDay, '2026-12-21');
  assert.equal(future.to, now);
  const long = m.rangeOf('r:2024-01-01:2026-12-01', now);
  assert.equal(long.fromDay, '2025-12-01');
  // Ровно календарный месяц своими датами — месяц (ручные цифры входят)
  assert.equal(m.rangeOf('r:2026-11-01:2026-11-30', now).month, '2026-11');
  assert.equal(m.rangeOf('r:2026-02-30:2026-03-01', now).key, 'month', 'несуществующая дата');
  assert.equal(m.rangeOf('bogus', now).key, 'month');
});

test('диалоги по ссылке источника считаются за период; окно источника — его заявки', async () => {
  m.rememberChatRef('wa:10000000414', 'Hello [ref:testcoral]');
  const report = await m.marketingReport('month');
  const row = report.sources.find((s) => s.id === src);
  assert.equal(row.metrics.dialogs, 1);
  assert.ok(report.counters.dialogs, 'день, с которого считаем диалоги');
  assert.equal(report.period, 'month');
  // Прошлый месяц: диалога ещё не было
  const prev = await m.marketingReport('prev');
  assert.equal(prev.period, 'prev');
  assert.equal(prev.sources.find((s) => s.id === src).metrics.dialogs, 0);

  const win = await m.marketingSource(src, 'month');
  assert.equal(win.source.id, src);
  assert.equal(win.dialogs, 1);
  assert.ok(win.rows.some((r) => r.client === 'Test Link Client'));
  assert.ok(win.rows.every((r) => Array.isArray(r.bookings) && Array.isArray(r.rentals)));
  assert.equal(win.total.leads, win.rows.length);
  await assert.rejects(() => m.marketingSource(999999, 'month'), /not_found/);
});

test('карточка сделки по машине и дню: аренда находится, другой день или другая машина — нет', () => {
  const today = bangkokDay(Date.now());
  const dayIso = (offset) => bangkokDay(Date.parse(`${today}T12:00:00+07:00`) + offset * DAY);
  const u = { ...saveVehicle({ plate: '7415', type: 'scooter', brand: 'Test', model: 'Bike 7415', clientModel: 'Test 7415' }, admin.email), status: 'Free' };
  addPastRent(u, { from: dayIso(-20), to: dayIso(-15), price: 3000, clientName: 'Test Renter' }, admin);
  invalidateStatuses(); invalidateDeals(); invalidateFleet();
  const c = cardFor('rent', ['7415'], dayIso(-20));
  assert.equal(c?.kind, 'rent');
  assert.ok(c.num > 0);
  assert.equal(cardFor('rent', ['7415'], dayIso(-25)), null);
  assert.equal(cardFor('rent', ['9999'], dayIso(-20)), null);
  assert.equal(cardFor('booking', ['7415'], dayIso(-20)), null);
  assert.equal(cardFor('rent', [], dayIso(-20)), null);
  assert.equal(cardFor('rent', ['7415'], 'bad'), null);
  // Дата в договоре раньше дня выдачи: карточку находит второй день из списка
  assert.equal(cardFor('rent', ['7415'], [dayIso(-25), dayIso(-20)])?.id, c.id);
  assert.equal(cardFor('rent', ['7415'], [null, 'bad']), null);
});

test('заявки без ответа: «ждут» и «потеряли» (ушла в архив) раздельно, номера — для «Заданий»', async () => {
  const s2 = m.saveSource({ name: 'Test Lost Desk', kind: 'site', code: 'testlost' });
  const waiting = db.createRequest({ channel: 'whatsapp', clientName: 'Test Waiting Client', model: 'Test Waiter', sourceRef: 'testlost', dateFrom: '2027-02-01', dateTo: '2027-02-05' });
  const lost = db.createRequest({ channel: 'whatsapp', clientName: 'Test Lost Client', model: 'Test Loser', sourceRef: 'testlost' });
  db.raw.prepare('UPDATE requests SET archived_at = ? WHERE id = ?').run(new Date().toISOString(), lost.id);

  assert.equal(m.answerState({ status: 'taken', archived_at: null }), 'answered');
  assert.equal(m.answerState({ status: 'taken', archived_at: '2026-12-01' }), 'answered');
  assert.equal(m.answerState({ status: 'new', archived_at: null }), 'waiting');
  assert.equal(m.answerState({ status: 'new', archived_at: '2026-12-01' }), 'lost');

  const report = await m.marketingReport('month');
  const row = report.sources.find((s) => s.id === s2);
  assert.equal(row.metrics.leads, 2);
  assert.equal(row.metrics.answered, 0);
  assert.equal(row.metrics.waiting, 1);
  assert.equal(row.metrics.lost, 1);
  assert.ok(report.queue.waiting.some((x) => x.id === waiting.id && x.sourceId === s2));
  assert.ok(report.queue.lost.some((x) => x.id === lost.id && x.sourceId === s2));
  assert.ok(!report.queue.waiting.some((x) => x.id === lost.id), 'ушедшая в архив не «ждёт»');
  assert.ok(report.totals.waiting >= 1 && report.totals.lost >= 1);

  const d = await m.marketingDetails('answered', 'month');
  const w = d.rows.find((r) => r.id === waiting.id);
  const l = d.rows.find((r) => r.id === lost.id);
  assert.equal(w.state, 'waiting');
  assert.equal(w.from, '2027-02-01');
  assert.equal(w.to, '2027-02-05');
  assert.equal(l.state, 'lost');
  assert.match(l.status, /архив/);

  const win = await m.marketingSource(s2, 'month');
  assert.equal(win.total.waiting, 1);
  assert.equal(win.total.lost, 1);
  assert.equal(win.rows.find((r) => r.id === lost.id).state, 'lost');
});
