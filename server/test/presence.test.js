// Присутствие в портале и «живой» режим персонажа в игре: пульс, устройство, ожидание, «не на связи», текущее дело
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const { parsePulse, notePulse, presenceOf, _resetPresence } = await import('../src/presence.js');
const { liveMode } = await import('../src/game.js');

const MIN = 60000;
const now = Date.parse('2026-12-06T07:00:00Z'); // 14:00 на Пхукете
const iso = (ms) => new Date(ms).toISOString();

test('разбор заголовка: только знакомые поля, чужое — null', () => {
  assert.deepEqual(parsePulse('d=pc;v=1;i=5;t=fleet;o=issue:42'), { dev: 'pc', vis: true, idleSec: 5, tab: 'fleet', op: { kind: 'issue', vehicleId: 42 } });
  assert.deepEqual(parsePulse('d=phone;v=0;i=-3;t=<script>;o=booking:'), { dev: 'phone', vis: false, idleSec: 0, tab: null, op: { kind: 'booking', vehicleId: null } });
  assert.equal(parsePulse('d=tablet;v=1'), null);
  assert.equal(parsePulse(''), null);
  assert.equal(parsePulse(`d=pc;t=${'x'.repeat(300)}`), null);
  assert.equal(parsePulse('d=pc;i=abc').idleSec, 86400);
  assert.equal(parsePulse('d=pc;o=DROP TABLE:1').op, null);
});

test('присутствие: свежее касание выбирает устройство; старый пульс забывается', () => {
  _resetPresence();
  assert.equal(notePulse('', 'd=pc;v=1;i=0', now), false);
  assert.equal(notePulse('Anna@Test', 'd=pc;v=1;i=600', now), true);
  notePulse('anna@test', 'd=phone;v=1;i=10', now);
  const p = presenceOf('ANNA@test', now);
  assert.equal(p.dev, 'phone');
  assert.equal(p.inputAt, now - 10000);
  // первое касание дня — самое раннее из всех устройств
  assert.equal(p.firstInputAt, now - 600000);
  // касание не уходит назад, даже если телефон прислал «давно не трогали»
  notePulse('anna@test', 'd=phone;v=1;i=900', now + 1000);
  assert.equal(presenceOf('anna@test', now + 1000).inputAt, now - 10000);
  assert.equal(presenceOf('anna@test', now + 16 * MIN), null);
});

test('открытая операция: время открытия держится, пока та же операция', () => {
  _resetPresence();
  notePulse('bob@test', 'd=pc;v=1;i=1;o=issue:7', now);
  notePulse('bob@test', 'd=pc;v=1;i=1;o=issue:7', now + 30000);
  assert.equal(presenceOf('bob@test', now + 30000).opAt, now);
  notePulse('bob@test', 'd=pc;v=1;i=1;o=return:7', now + 60000);
  assert.equal(presenceOf('bob@test', now + 60000).opAt, now + 60000);
  notePulse('bob@test', 'd=pc;v=1;i=1', now + 90000);
  assert.equal(presenceOf('bob@test', now + 90000).opAt, null);
});

const shift = (over = {}) => ({ present: true, since: iso(now - 3 * 60 * MIN), onBreak: false, lastAction: iso(now - 5 * MIN), ...over });
const pulse = (over = {}) => ({ dev: 'pc', at: now - 10000, vis: true, inputAt: now - 20000, tab: 'fleet', op: null, opAt: null, ...over });

test('режим: за ПК / с телефона, пока трогают портал', () => {
  assert.equal(liveMode(shift(), pulse(), null, now).mode, 'pc');
  assert.equal(liveMode(shift(), pulse({ dev: 'phone' }), null, now).mode, 'phone');
  const r = liveMode(shift(), pulse(), null, now);
  assert.deepEqual(r.live, { dev: 'pc', active: true, idleSec: 20, tab: 'fleet', op: null });
  assert.equal(r.idleMin, 0);
});

test('режим: портал открыт, но давно не трогали — «на месте»; портала нет — «работает»', () => {
  assert.equal(liveMode(shift(), pulse({ inputAt: now - 5 * MIN }), null, now).mode, 'still');
  assert.equal(liveMode(shift(), pulse({ vis: false }), null, now).mode, 'work');
  assert.equal(liveMode(shift(), null, null, now).mode, 'work');
});

test('режим: 15 минут без действий — ждёт, 45 — вне зоны', () => {
  assert.equal(liveMode(shift({ lastAction: iso(now - 16 * MIN) }), null, null, now).mode, 'wait');
  assert.equal(liveMode(shift({ lastAction: iso(now - 50 * MIN) }), null, null, now).mode, 'away');
  // касание портала — тоже действие
  assert.equal(liveMode(shift({ lastAction: iso(now - 50 * MIN) }), pulse({ inputAt: now - 3 * MIN, vis: false }), null, now).mode, 'work');
  assert.equal(liveMode(shift({ lastAction: iso(now - 50 * MIN) }), null, null, now).idleMin, 50);
});

test('режим: перерыв и дом важнее; дело только у работающих', () => {
  const act = { id: 'vm1', kind: 'photo', plate: '7323', at: iso(now - MIN), fact: true };
  assert.equal(liveMode(shift({ onBreak: true }), pulse(), act, now).mode, 'break');
  assert.equal(liveMode(shift({ onBreak: true }), pulse(), act, now).act, null);
  assert.equal(liveMode(shift(), pulse(), act, now).act, act);
  assert.equal(liveMode(shift({ lastAction: iso(now - 50 * MIN) }), null, act, now).act, null);
  const home = liveMode({ present: false }, pulse(), act, now);
  assert.equal(home.mode, 'home');
  assert.equal(home.act, null);
});

test('сервер: пульс и фото техники → режим «за ПК» и дело «фото» у сотрудника', async () => {
  _resetPresence();
  const { saveStaff } = await import('../src/access.js');
  const db = await import('../src/db.js');
  const { staffNow } = await import('../src/game.js');
  saveStaff({ name: 'Нок', email: 'nok@kokon.test', roleId: 'manager' }, 'test', { isAdminEmail: () => false });
  const t = Date.now();
  // день на Пхукете, 14:00 — рабочее время (пульс считается действием)
  const at = Date.parse(`${new Date(t + 7 * 3600000).toISOString().slice(0, 10)}T14:00:00+07:00`);
  notePulse('nok@kokon.test', 'd=pc;v=1;i=3;t=fleet;o=issue:9', at - 10000);
  db.raw.prepare("INSERT INTO vehicle_media (vehicle_id, plate, at, kind, file, by_name) VALUES (9, '7323', ?, 'other', 'x.jpg', 'Нок')").run(iso(at - MIN));
  const s = (await staffNow(at)).find((x) => x.name === 'Нок');
  assert.equal(s.present, true);
  assert.equal(s.mode, 'pc');
  assert.deepEqual(s.live, { dev: 'pc', active: true, idleSec: 13, tab: 'fleet', op: { kind: 'issue', vehicleId: 9 } });
  // факт (фото в архиве) важнее намерения (открыта выдача)
  assert.equal(s.act.kind, 'photo');
  assert.equal(s.act.plate, '7323');
  assert.equal(s.act.fact, true);
  // через 50 минут без касаний и действий — «вне зоны», дела нет
  const later = (await staffNow(at + 50 * MIN)).find((x) => x.name === 'Нок');
  assert.equal(later.mode, 'away');
  assert.equal(later.act, null);
});

test('сеть офиса: адрес → сеть (IPv4 целиком, IPv6 — первые 4 группы)', async () => {
  const { netKey } = await import('../src/officeNet.js');
  assert.equal(netKey('203.0.113.7'), '203.0.113.7');
  assert.equal(netKey('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(netKey('2001:DB8:0a:1::5'), '2001:db8:a:1::/64');
  assert.equal(netKey('2001:db8:a:1:aaaa:bbbb:cccc:dddd'), '2001:db8:a:1::/64');
  assert.equal(netKey('fe80::1'), 'fe80:0:0:0::/64');
  assert.equal(netKey('999.1.1.1'), null);
  assert.equal(netKey('unknown'), null);
  assert.equal(netKey(''), null);
});

test('приход и уход по факту: днём 2 часа без действий, после 19:00 — 30 минут; вне офиса — не в офисе', async () => {
  _resetPresence();
  const { saveStaff } = await import('../src/access.js');
  const db = await import('../src/db.js');
  const { staffNow } = await import('../src/game.js');
  const { isWorkTime, _resetOfficeNets } = await import('../src/officeNet.js');
  _resetOfficeNets();
  const day = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  const at = (hm) => Date.parse(`${day}T${hm}:00+07:00`);
  const who = async (name, t) => (await staffNow(t)).find((x) => x.name === name);
  const touch = (email, t, office = null) => notePulse(email, 'd=pc;v=1;i=0', t, { office, workTime: isWorkTime });
  for (const [name, email] of [['Пим', 'pim@kokon.test'], ['Джо', 'jo@kokon.test'], ['Мэй', 'may@kokon.test'], ['Тан', 'tan@kokon.test']]) {
    saveStaff({ name, email, roleId: 'manager' }, 'test', { isAdminEmail: () => false });
  }

  // Днём: работал в портале в 12:00 и закрыл — на месте до 14:00, потом ушёл (время ухода — последнее действие)
  touch('pim@kokon.test', at('12:00'));
  assert.equal((await who('Пим', at('13:59'))).present, true);
  const gone = await who('Пим', at('14:01'));
  assert.equal(gone.present, false);
  assert.equal(gone.left, new Date(at('12:00')).toISOString());

  // Вечер: последнее действие в 18:50 — на месте до 19:30, не «все домой в 19:00»
  touch('jo@kokon.test', at('18:50'));
  assert.equal((await who('Джо', at('19:20'))).present, true);
  assert.equal((await who('Джо', at('19:31'))).present, false);
  // работает в портале в 20:00 (сеть офиса не задана) — на месте ещё 30 минут
  touch('jo@kokon.test', at('20:00'));
  assert.equal((await who('Джо', at('20:10'))).present, true);
  assert.equal((await who('Джо', at('20:31'))).present, false);

  // Сеть офиса задана: вечером из другой сети — «вне офиса», из сети офиса — на месте
  db.setSetting('office_nets', JSON.stringify([{ net: '203.0.113.7', by: 'test', at: new Date().toISOString() }]));
  touch('may@kokon.test', at('20:00'), false);
  const out = await who('Мэй', at('20:05'));
  assert.equal(out.present, false);
  assert.equal(out.remote, true);
  touch('tan@kokon.test', at('19:50'), true);
  touch('tan@kokon.test', at('20:00'), false);   // телефон на мобильном интернете, но ПК в офисе трогал 10 минут назад
  const tan = await who('Тан', at('20:05'));
  assert.equal(tan.present, true);
  assert.equal(tan.remote, false);
  // Днём сеть не важна (новый день: касания не уходят назад во времени)
  _resetPresence();
  touch('may@kokon.test', at('11:00'), false);
  assert.equal((await who('Мэй', at('11:05'))).present, true);
  _resetOfficeNets();
});
