// «🏭 Завод» (решение владельца 25.12): весь бизнес одной схемой. Своих цифр у экрана нет — проверяем, что суммы
// сходятся с «Финансами», группы заявок дают общее число, узкое место находится по ориентирам, а видят только владелец
// и админ. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
// Первым — модуль верхнего уровня: у денег кольцо импортов
await import('../src/staffPortal.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { profitByDay } = await import('../src/finance.js');
const { before, requestsOf, shopsOf, blocksOf, bottleneck, factoryReport, factoryRoute, resetFactory, SHOPS } = await import('../src/factory.js');
const { dealContext } = await import('../src/requestDeals.js');

const T = (day, hm = '10:00') => Date.parse(`${day}T${hm}:00+07:00`);
const NOW = T('2026-12-20', '18:00');
const at = (day, hm) => new Date(T(day, hm)).toISOString();
const sum = (list, f) => list.reduce((s, x) => s + f(x), 0);
const run = (sql, ...a) => db.raw.prepare(sql).run(...a);

saveVehicle({ plate: '9701', type: 'scooter', brand: 'Test', model: 'Glide 160', year: '2023' }, 'admin@test');
saveVehicle({ plate: '9702', type: 'motorcycle', brand: 'Test', model: 'Ride 650', year: '2023' }, 'admin@test');
saveVehicle({ plate: '9703', type: 'car', brand: 'Test', model: 'Cross', year: '2021' }, 'admin@test');

const request = (day, r = {}) => Number(run(`INSERT INTO requests (created_at, channel, client_name, client_phone, vehicle_type, model, status, taken_at, archived_at, sender)
  VALUES (?, ?, 'Клиент', ?, 'scooter', ?, ?, ?, ?, ?)`, at(day), r.channel || 'whatsapp', r.phone || null, r.model || 'Glide 160 (белый)', r.taken ? 'taken' : 'new', r.taken || null, r.archived || null, r.sender || null).lastInsertRowid);
const lost = (id, reason, note = null) => run("INSERT INTO request_stages (request_id, stage, stage_at, stage_by, lost_reason, lost_note) VALUES (?, 'lost', ?, 'Менеджер', ?, ?)", id, at('2026-12-15'), reason, note);
const fresh = request('2026-12-10');
request('2026-12-11', { channel: 'telegram', taken: at('2026-12-11', '10:30') });
lost(request('2026-12-12', { taken: at('2026-12-12', '10:10') }), 'expensive');
lost(request('2026-12-13'), 'other', 'Даты прошли, клиент не ответил');
request('2026-12-13', { archived: at('2026-12-14'), sender: 'agent' });
request('2026-12-14', { channel: 'test' });
request('2026-11-30');

run("INSERT INTO bot_chats (chat_key, channel, address, name, created_at, last_at) VALUES ('tg:501', 'telegram', '501', '', ?, ?)", at('2026-12-10'), at('2026-12-10'));
run("INSERT INTO bot_messages (chat_key, at, who, text) VALUES ('tg:501', ?, 'client', 'Сколько стоит?')", at('2026-12-10'));

const move = (dir, kind, category, thb, day) => run(`INSERT INTO cash_moves (at, dir, kind, category, amount, currency, thb, by_email, by_name)
  VALUES (?, ?, ?, ?, ?, 'THB', ?, 'man@test', 'Менеджер')`, at(day), dir, kind, category, thb, thb);
const spend = (category, thb, day) => run(`INSERT INTO expenses (date, amount, currency, thb, category, method, by_email, by_name, created_at)
  VALUES (?, ?, 'THB', ?, ?, 'cash', 'man@test', 'Менеджер', ?)`, day, thb, thb, category, at(day));
move('in', 'income', 'rent', 20000, '2026-12-05');
move('in', 'income', 'delivery', 500, '2026-12-06');
spend('repair', 3000, '2026-12-07');
spend('fuel', 700, '2026-12-08');
spend('other', 250, '2026-12-08');
move('in', 'issue', 'deposit', 5000, '2026-12-05');

test('прошлый период: те же числа месяца раньше, целый месяц — целиком, иначе — столько же дней до', () => {
  assert.deepEqual(before({ fromDay: '2026-12-01', toDay: '2026-12-20', month: '2026-12' }), { fromDay: '2026-11-01', toDay: '2026-11-20', month: null });
  assert.deepEqual(before({ fromDay: '2026-11-01', toDay: '2026-11-30', month: '2026-11' }), { fromDay: '2026-10-01', toDay: '2026-10-31', month: '2026-10' });
  assert.deepEqual(before({ fromDay: '2027-01-01', toDay: '2027-01-05', month: '2027-01' }), { fromDay: '2026-12-01', toDay: '2026-12-05', month: null });
  assert.deepEqual(before({ fromDay: '2026-03-01', toDay: '2026-03-30', month: '2026-03' }), { fromDay: '2026-02-01', toDay: '2026-02-28', month: null });
  assert.deepEqual(before({ fromDay: '2026-12-14', toDay: '2026-12-20', month: null }), { fromDay: '2026-12-07', toDay: '2026-12-13', month: null });
});

test('заявки: каждая попадает ровно в одну группу, причины отказов дают число отказов', async () => {
  const rows = db.raw.prepare("SELECT * FROM requests WHERE channel != 'test' AND created_at >= ? ORDER BY id").all(at('2026-12-01', '00:00'));
  const r = requestsOf(rows, await dealContext());
  assert.equal(r.total, 5);
  assert.equal(r.work + r.booked + r.rent + r.done + r.lost, r.total);
  assert.equal(r.lost, 3);
  assert.deepEqual(r.reasons, { expensive: 1, dates: 1, archive: 1 });
  assert.equal(sum(Object.values(r.lostIds), (x) => x.length), r.lost);
  assert.equal(sum(Object.values(r.byChannel), (x) => x.total), r.total);
  assert.equal(r.byChannel.agent.total, 1, 'заявка агента — отдельным каналом');
  assert.equal(r.open.length, 2);
  assert.equal(r.open.find((x) => x.id === fresh).model, 'Glide 160', 'скобки в названии модели не показываем');
  assert.equal(r.waitAvg, 20, 'среднее: 30 и 10 минут');
});

test('цеха расходов: каждая статья в одном цехе, сумма — расходы и доля инвесторов, выплата инвестору не дважды', () => {
  const keys = Object.values(SHOPS).flat();
  assert.equal(new Set(keys).size, keys.length);
  const list = shopsOf([{ key: 'repair', sum: 3000, count: 2 }, { key: 'owners', sum: 9000, count: 3 }, { key: 'new_category', sum: 100, count: 1 }], { expenses: 5100, investors: 4000, payouts: 7000 });
  const of = (k) => list.find((s) => s.key === k);
  assert.equal(sum(list, (s) => s.thb), 9100);
  assert.equal(of('service').thb, 3000);
  assert.deepEqual(of('partners').items, [{ key: 'investors', thb: 4000, count: null }, { key: 'owners', thb: 2000, count: 3 }]);
  assert.equal(of('other').thb, 100, 'новая статья — в «Прочее», а не теряется');
  for (const s of list) assert.equal(sum(s.items, (x) => x.thb), s.thb, s.key);
});

test('лампы: ошибка — красная, вопрос — жёлтая, чисто — зелёная; почта и сервер на схему не попадают', () => {
  const b = blocksOf({
    problems: [{ group: 'bookings', level: 'error', plate: '9701' }, { group: 'website', level: 'warning' }, { group: 'system', code: 'mail', level: 'error' }, { group: 'data', level: 'error', quiet: true }],
    inventory: { open: 2, at: at('2026-12-19') }, unc: { thb: 500, items: [{}, {}], noSum: { byKind: { link: 3 } } }, oddities: [{ type: 'rent_overlap' }],
    jobs: [{ created_at: at('2026-11-20') }, { created_at: at('2026-12-19') }], money: { shops: [] }, now: NOW
  });
  assert.deepEqual([b.bookings.lamp, b.gates.lamp, b.fleet.lamp, b.money.lamp, b.requests.lamp, b.service.lamp, b.dialogs.lamp, b.staff.lamp], ['err', 'warn', 'err', 'warn', 'warn', 'warn', 'ok', 'ok']);
  assert.equal(b.fleet.errors, 2, 'две машины не на месте по инвентаризации');
  assert.equal(b.service.warns, 1, 'только задача старше 14 дней');
  assert.equal(sum(Object.values(b), (x) => x.list.length), 2);
});

test('узкое место: дальше всех от ориентира; мало данных — не выдумываем', () => {
  const types = (free = 5) => [{ type: 'scooter', total: 20, free, service: 0 }];
  const base = { gates: { total: 1000, late: false }, dialogs: { total: 130, base: 100, withRequest: 40, late: false }, requests: { reached: 30, lost: 20 }, fleet: { total: 20, service: 0, types: types() } };
  assert.equal(bottleneck(base).neck, null, 'все шаги не хуже ориентира');
  const low = bottleneck({ ...base, requests: { reached: 10, lost: 30 } }).neck;
  assert.deepEqual([low.key, low.value, low.settled], ['requests', 0.25, 40]);
  assert.equal(bottleneck({ ...base, fleet: { total: 20, service: 0, types: types(0) } }).neck.type, 'scooter', 'сдавать нечего — узкое место парк');
  assert.equal(bottleneck({ ...base, fleet: { total: 20, service: 6, types: types() } }).neck.key, 'service');
  const few = bottleneck({ ...base, dialogs: { total: 3, base: 3, withRequest: 0, late: true }, requests: { reached: 0, lost: 2 } });
  assert.equal(few.neck, null);
  assert.equal(few.few, true);
});

test('отчёт за месяц: выручка, расходы и остаток — как в «Финансах», залог не выручка', async () => {
  resetFactory();
  const d = await factoryReport('month', 'ru', NOW);
  const days = profitByDay({ from: '2026-12-01', to: '2026-12-20' }, NOW);
  assert.deepEqual([d.range.fromDay, d.range.toDay], ['2026-12-01', '2026-12-20']);
  assert.equal(d.money.revenue, Math.round(sum(days, (x) => x.revenue)));
  assert.equal(d.money.revenue, 20500);
  assert.equal(d.money.expenses, 3950);
  assert.equal(d.money.revenue - d.money.expenses - d.money.investors, d.money.profit);
  assert.equal(sum(d.money.shops, (s) => s.thb), d.money.expenses + d.money.investors);
  assert.equal(sum(d.money.byType, (x) => x.thb) + d.money.rest, d.money.revenue);
  assert.equal(d.requests.total, 5);
  assert.equal(d.dialogs.total, 1);
  assert.equal(d.dialogs.withRequest + d.dialogs.without, d.dialogs.base);
  assert.equal(d.dialogs.base + d.dialogs.had + d.dialogs.empty, d.dialogs.total);
  for (const t of d.fleet.types) assert.equal(t.free + t.rent + t.reserve + t.service, t.total);
  assert.equal(d.rents.viaRequest + d.rents.direct, d.rents.started);
  assert.equal(await factoryReport('month', 'ru', NOW + 1000), d, 'минуту — из памяти');
});

test('видят только владелец и админ', async () => {
  const res = () => ({ code: 0, writeHead(c) { this.code = c; return this; }, setHeader() {}, end(b) { this.body = b; } });
  const url = new URL('http://x/api/staff/factory?period=month');
  for (const role of ['manager', 'finance', 'mechanic', 'courier', 'agent', 'investor', 'guest']) {
    await assert.rejects(async () => factoryRoute({ role, email: `${role}@test` }, {}, res(), url), (e) => e.status === 403, role);
  }
  for (const role of ['owner', 'admin']) {
    const r = res();
    await factoryRoute({ role, email: `${role}@test` }, {}, r, url);
    assert.equal(r.code, 200, role);
  }
});
