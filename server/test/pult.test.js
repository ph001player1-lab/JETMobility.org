// 🧭 Диспетчерский пульт и тревоги (решение владельца 01.01.2027): кто свободен, что не так, что ушло в Telegram.
// Каждая тревога приходит один раз; ночью красное ждёт утра, кроме беды у клиента; одинаковое – одной строкой.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();
const sent = [];
const server = http.createServer((req, res) => {
  const parts = [];
  req.on('data', (c) => parts.push(c));
  req.on('end', () => {
    const body = JSON.parse(Buffer.concat(parts).toString() || '{}');
    if (req.url.endsWith('/sendMessage')) sent.push(body);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, result: { message_id: 500 + sent.length } }));
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
after(() => { server.closeAllConnections(); server.close(); });
process.env.TELEGRAM_BOT_TOKEN = '1:test';
process.env.TELEGRAM_API_BASE = `http://127.0.0.1:${server.address().port}`;

await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const access = await import('../src/access.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { logClientIn, logOut, chatByKey } = await import('../src/botChats.js');
const ap = await import('../src/autopilot.js');
const ev = await import('../src/apEvents.js');
const alerts = await import('../src/apAlerts.js');
const facts = await import('../src/pultFacts.js');
const pult = await import('../src/pult.js');

const BOSS = { email: 'owner@example.com', name: 'Owner Test', roleId: 'owner', perms: [] };
access.saveStaff({ name: 'Owner Test', email: BOSS.email, roleId: 'owner', telegramId: '700001', active: true }, 'test', { isAdminEmail: () => false });
const NOW = Date.parse('2027-03-10T07:00:00Z'); // 14:00 в Бангкоке
const NIGHT = Date.parse('2027-03-09T19:00:00Z'); // 02:00 того же дня
const NO_BOARD = { requests: [], pickups: [], returns: [], done: 0 };
const car = (id, plan = [], more = {}) => facts.vehicleRow({ vehicleId: id, plate: `10${id}`, model: more.model || 'Honda ADV 350', type: more.type || 'scooter', status: more.status || 'free', plan }, more.v || null, NOW);
const rent = (from, to, name) => ({ kind: 'rent', from, to, client: { name, phone: name === 'A' ? '+66 80 000 0001' : '+66 80 000 0002' }, src: 'portal', ref: 1 });
const book = (from, to, name) => ({ ...rent(from, to, name), kind: 'reserve', ref: 2 });

test('свободна или нет: день возврата можно выдать следующему, ремонт без срока держит машину', () => {
  const r = car(1, [rent('2027-03-08', '2027-03-12', 'A')], { status: 'rent' });
  assert.equal(facts.freeOn(r, 0, 1), false);
  assert.equal(facts.freeOn(r, 2, 5), true, 'возврат 12-го – с 12-го свободна');
  assert.equal(facts.freeOn(r, 1, 5), false);
  assert.equal(facts.freeOn(car(2, [], { status: 'service' }), 5, 6), false);
  assert.equal(r.group, 'rent');
});

test('два клиента на одну технику: разные люди – тревога и замена, тот же клиент – нет', async () => {
  const bad = car(1, [rent('2027-03-08', '2027-03-15', 'A'), book('2027-03-12', '2027-03-18', 'B')], { status: 'rent' });
  const same = car(2, [rent('2027-03-08', '2027-03-15', 'A'), book('2027-03-12', '2027-03-18', 'A')], { status: 'rent' });
  const spare = car(3);
  const list = await alerts.conditions(NOW, { rows: [bad, same, spare], board: NO_BOARD });
  const clash = list.filter((x) => x.kind === 'clash');
  assert.deepEqual(clash.map((x) => [x.plate, x.level]), [['101', 'red']]);
  assert.match(clash[0].text, /Honda ADV 350 103/, 'предлагает свободную той же модели');
});

test('не вернули вовремя: красное, только если технику ждёт следующий', async () => {
  const waits = car(1, [rent('2027-03-01', '2027-03-09', 'A'), book('2027-03-11', '2027-03-14', 'B')], { status: 'rent' });
  const alone = car(2, [rent('2027-03-01', '2027-03-09', 'A')], { status: 'rent' });
  const at = Date.parse('2027-03-09T09:00:00Z');
  const back = (plate) => ({ plate, model: 'Honda ADV 350', at, level: 2, link: {} });
  const list = (await alerts.conditions(NOW, { rows: [waits, alone], board: { ...NO_BOARD, returns: [back('101'), back('102')] } })).filter((x) => x.kind === 'late');
  assert.deepEqual(list.map((x) => [x.plate, x.level]), [['101', 'red'], ['102', 'yellow']]);
});

test('беда у клиента – словами на любом языке; вопрос про страховку – не беда', () => {
  for (const t of ['Я попал в аварию', 'мы попали в авaрию, что делать?', 'I had an accident', 'The scooter broke down, it does not start', 'Ававрия, помогите', 'We had an acident']) assert.equal(alerts.saysTrouble(t), true, t);
  for (const t of ['А если я попаду в аварию, что со страховкой?', 'Спасибо!', 'What happens if I have an accident?', 'Какая у вас insurance policy?', 'Свободна ли эта позиция?']) assert.equal(alerts.saysTrouble(t), false, t);
});

test('Telegram: модуль выключен – молчим; включён – красное один раз, ночью ждёт утра, решённое исчезает', async () => {
  saveVehicle({ plate: '2001', type: 'scooter', brand: 'Honda', model: 'ADV 350', clientModel: 'Honda ADV 350', taxUntil: '2027-01-01' }, BOSS.email);
  saveVehicle({ plate: '2002', type: 'scooter', brand: 'Honda', model: 'ADV 350', clientModel: 'Honda ADV 350', taxUntil: '2027-01-02' }, BOSS.email);
  await alerts.alertsTick(NOW);
  assert.equal(sent.length, 0);
  assert.ok(ev.liveEvents().some((e) => e.kind === 'tax' && e.plate === '2001'), 'на пульте видно и в ручном режиме');
  assert.equal(ap.setModule('alerts', true, BOSS).mode, 'auto');
  logClientIn({ channel: 'telegram', key: '900001', address: '900001', text: 'Мы попали в аварию на скутере', name: 'Test' });
  db.raw.prepare('UPDATE bot_messages SET at = ?').run(new Date(NIGHT - 60000).toISOString());
  await alerts.alertsTick(NIGHT);
  assert.equal(sent.length, 1, 'авария – сразу, даже ночью');
  assert.equal(String(sent[0].chat_id), '700001');
  assert.match(sent[0].text, /Авария или поломка/);
  await alerts.alertsTick(NIGHT + 60000);
  assert.equal(sent.length, 1, 'второй раз о том же не пишем');
  const e = ev.liveEvents().find((x) => x.kind === 'trouble');
  assert.ok(alerts.resolveEvent(e.id, BOSS));
  await alerts.alertsTick(NIGHT + 120000);
  assert.equal(sent.length, 1, 'решённое не возвращается');
  assert.equal(ev.liveEvents().some((x) => x.kind === 'trouble'), false);
});

test('экран: одинаковое – одной строкой, парк целиком, модули со своими кнопками', async () => {
  pult.dropPultCache();
  await alerts.alertsTick(NOW);
  const v = await pult.pultView(BOSS, NOW);
  assert.equal(v.fleet.length, 2);
  const tax = v.centre.find((g) => g.kind === 'tax');
  assert.equal(tax.title, 'Налог и ОСАГО истекли: 2');
  assert.equal(tax.items.length, 2);
  assert.equal(v.days.length, 14);
  assert.deepEqual(v.autopilot.modules.map((m) => m.key), ap.MODULES);
  assert.equal(v.autopilot.modules.find((m) => m.key === 'pay').mode, 'wait', 'реквизитов нет – ждёт');
  assert.equal(JSON.stringify(v).includes('telegramId'), false);
});

test('пульт – только владельцу и админу; первыми не пишем', async () => {
  const res = () => ({ writeHead() {}, setHeader() {}, end() {} });
  await assert.rejects(pult.pultRoute({ email: 'm@example.com', roleId: 'manager', perms: [] }, {}, res()), (e) => e.status === 403);
  logOut({ key: 'wa:66800000009', text: 'Здравствуйте', who: 'manager', staff: BOSS });
  const c = chatByKey('wa:66800000009');
  if (c) await assert.rejects(pult.botSays(c, 'Привет', { staff: BOSS }), (e) => e.status === 409 && e.code === 'not_written');
});
