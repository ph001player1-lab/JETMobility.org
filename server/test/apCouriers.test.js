// 🛵 Модуль «Курьеры» (решение владельца 01.01.2027): задания «забрать», «поменять», «отвезти» раздаёт бот — лично, в группу
// одна строка; первый «ок» едет; молчат — запасной; перенесли или отменили — курьер знает. Данные выдуманные.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-03-10T11:00:00+07:00') });
const MIN = 60000;
const go = (min) => mock.timers.setTime(Date.now() + min * MIN);
const atTime = (iso) => mock.timers.setTime(Date.parse(iso));
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const access = await import('../src/access.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateStatuses, addStatusEvent } = await import('../src/vehicleStatus.js');
const fleet = await import('../src/fleet.js');
const { storeMessage } = await import('../src/journal/journal.js');
const { fleetNow, forgetFleetNow } = await import('../src/gameDesk.js');
const { couriersNow, setTaskOff } = await import('../src/pultFacts.js');
const { setModule } = await import('../src/autopilot.js');
const { setLink, actions } = await import('../src/apRegistry.js');
const staff = await import('../src/apStaff.js');
const tasks = await import('../src/apTasks.js');
const c = await import('../src/apCouriers.js');
const runs = await import('../src/courierRuns.js');
const plans = await import('../src/returnPlan.js');
const ev = await import('../src/apEvents.js');
const { workLine } = await import('../src/waLine.js');
const { logClientIn } = await import('../src/botChats.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { bangkokDay, addDaysIso } = await import('../src/util.js');

const BOSS = { id: 1, email: 'owner@example.com', name: 'Owner Test', role: 'owner', roleId: 'owner', perms: [] };
const add = (name, roleId, whatsapp) => access.saveStaff({ name, email: `${name.toLowerCase().replace(/\W+/g, '')}@example.com`, roleId, whatsapp, active: true }, 'test', { isAdminEmail: () => false });
const ONE = '66800000061', TWO = '66800000062', JACK = '66800000005', BOSS_WA = '66800000003';
add('Owner Test', 'owner', '66800000001');
add('Jay Manager', 'manager', BOSS_WA);
add('Rider One', 'courier', ONE);
add('Rider Two', 'courier', TWO);
add('Jack Test', 'manager', JACK);
_setWsSnapshot({ updatedAt: new Date().toISOString(), windowFrom: '2027-02-01T00:00:00Z', windowTo: '2027-06-01T00:00:00Z', cars: [] });

const GROUP = '120363000000000009@g.us';
setLink(() => ({ connected: true, group: GROUP, me: '66800000099' }));
workLine.connected = () => true;
let sent = [];
let out = 0;
staff.setStaffSend(async (to, text, quote, opts) => { const id = `OUT${out += 1}`; sent.push({ to, text, id, opts }); return id; });
const files = [];
c.setCourierFiles(async (to, list, caption) => { files.push({ to, name: list[0].name, caption }); }, async () => Buffer.from('%PDF-test'));
// Первый — с рабочего телефона, второй писал на номер компании, запасной — с рабочего
const wrote = (phone, text = 'ok boss') => db.raw.prepare('INSERT INTO wp_messages (id, chat, at, who, text) VALUES (?, ?, ?, ?, ?)').run(`W${Math.random()}`, `wa:work:${phone}`, new Date(Date.now() - 50 * 3600000).toISOString(), 'them', text);
wrote(ONE); wrote(JACK);
logClientIn({ channel: 'whatsapp', key: `wa:${TWO}`, address: `${TWO}@s.whatsapp.net`, phone: TWO, text: 'hello', name: 'Rider Two' });

const day = (o) => addDaysIso(bangkokDay(Date.now()), o);
const dot = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(2, 4)}`;
const unit = (plate, model = 'Scoot') => saveVehicle({ plate, type: 'scooter', brand: 'Test', model: `${model} ${plate}`, clientModel: `Test ${model} ${plate}` }, BOSS.email);
let n = 0;
const fresh = () => { invalidateStatuses(); fleet.invalidateFleet(); forgetFleetNow(); };
const write = (text, { who = 'Jay Manager', author = BOSS_WA, quoted = null } = {}) => {
  const id = `CR${n += 1}`;
  storeMessage({ id, source: 'live', ts: new Date().toISOString(), author, authorName: who, text, mediaCount: 0, quotedId: quoted });
  fresh();
  return id;
};
const booking = (plate, from, lines) => write(`Booking & delivery\nTest Scoot ${plate} #${plate}\n\nFrom: ${dot(day(from))}\nTo: ${dot(day(from + 4))}\n\nRent: 3,000 thb\nDeposit: 2,000 thb\nDelivery: 500 thb\nTotal: 5,500 thb\n${lines}\n\nContact\n+66 80 001 ${plate}`);
const pickup = (plate, lines) => write(`To pick up\nTest Scoot ${plate} #${plate}\n\nTo return: 2,000 thb\n\n${lines}\n\nContact\n+66 80 001 ${plate}`);
const tick = async () => { fresh(); return c.couriersTick(Date.now()); };
const view = async () => { fresh(); return couriersNow(await fleetNow(), Date.now()); };
const taskOf = async (plate) => (await view()).tasks.find((t) => t.plate === plate);
const runOf = (plate) => db.raw.prepare('SELECT * FROM courier_runs WHERE job LIKE ? ORDER BY id DESC LIMIT 1').get(`%:${plate}:%`);
const say = (phone, text, more = {}) => tasks.heardStaff({ phone, chatKey: phone === TWO ? `wa:${phone}` : `wa:work:${phone}`, channel: phone === TWO ? 'bot' : 'work', text, id: `IN${Math.random()}`, at: new Date().toISOString(), ...more });
const got = (phone) => sent.filter((m) => m.to.replace('work/', '').startsWith(phone));
const inGroup = () => sent.filter((m) => m.to === GROUP);
// Дело закончено: чтобы следующий тест начинался с чистого листа
const over = async (plate) => { const t = await taskOf(plate); if (t) setTaskOff(t.id, true, BOSS); db.raw.prepare("UPDATE courier_runs SET state = 'done' WHERE state IN ('asked', 'taken')").run(); db.raw.prepare("UPDATE ap_tasks SET state = 'done' WHERE state = 'wait'").run(); sent = []; };

test('модуль выключен — бот курьерам не пишет', async () => {
  unit('7901');
  booking('7901', 0, 'Time: now\nLocation: Test Hotel');
  assert.equal(await tick(), 0);
  assert.equal(sent.length, 0);
});

test('доставка «сейчас»: каждому лично на его языке, в группу — одна строка; второй раз не пишем', async () => {
  setModule('couriers', true, BOSS);
  assert.equal(await tick(), 1);
  assert.equal(got(ONE).length, 1, JSON.stringify(sent));
  assert.equal(got(TWO).length, 1);
  const t = got(ONE)[0].text;
  for (const re of [/To deliver|ไปส่งรถ/, /#7901/, /3,000 thb/, /5,500 thb/, /500 thb/, /Test Hotel/, /80 001 7901/, /ok/]) assert.match(t, re);
  assert.doesNotMatch(t, /undefined|null|NaN/);
  assert.equal(inGroup().length, 1);
  assert.match(inGroup()[0].text, /7901.*now.*Rider One, Rider Two/);
  assert.equal(inGroup()[0].text.split('\n').length, 2, 'две короткие строки: английская и тайская');
  go(1);
  assert.equal(await tick(), 0);
  assert.equal(sent.length, 3, 'повтора нет');
});

test('первый «ок» — едет; второму одной строкой, что дело взяли; на пульте имя', async () => {
  sent = [];
  assert.equal(say(TWO, 'ok'), true);
  await tick();
  assert.equal(runOf('7901').state, 'taken');
  assert.equal(runOf('7901').taken_by, 'Rider Two');
  assert.equal(got(ONE).length, 1);
  assert.match(got(ONE)[0].text, /Rider Two/);
  assert.equal(got(TWO).length, 0);
  const t = await taskOf('7901');
  assert.deepEqual([t.who, t.nobody, t.run.state], [['Rider Two'], false, 'taken']);
  go(40);
  await tasks.tasksTick(Date.now());
  assert.equal(got(JACK).length, 0, 'дело взято — запасного не беспокоим');
});

test('перенесли: исправленная версия тому, кто едет, и только когда правка постояла минуту', async () => {
  await over('7901');
  unit('7902');
  pickup('7902', `Time: 4:30pm\nLocation: Test Villa`);
  await tick();
  say(ONE, 'ok');
  await tick();
  sent = [];
  // Тот же человек поправил задание новым сообщением
  pickup('7902', `Time: 6pm\nLocation: Another Villa`);
  await tick();
  assert.equal(sent.length, 0, 'ждём минуту');
  go(1.2);
  await tick();
  assert.equal(got(ONE).length, 1, JSON.stringify(sent));
  assert.match(got(ONE)[0].text, /Changed|เปลี่ยน/);
  assert.match(got(ONE)[0].text, /Another Villa/);
  assert.equal(got(TWO).length + inGroup().length, 0);
});

test('отменили: «ехать не нужно» — только тому, кто едет, и не раньше чем через 10 минут', async () => {
  sent = [];
  for (const t of (await view()).tasks.filter((x) => x.plate === '7902')) setTaskOff(t.id, true, BOSS);
  await tick();
  go(5);
  await tick();
  assert.equal(sent.length, 0);
  go(6);
  await tick();
  assert.equal(got(ONE).length, 1);
  assert.match(got(ONE)[0].text, /Cancelled|ยกเลิก/);
  assert.match(got(ONE)[0].text, /7902/);
  assert.equal(sent.length, 1);
  assert.equal(runOf('7902').state, 'cancelled');
});

test('молчат 30 минут — запасной, один раз; он взял — дело его', async () => {
  await over('7902');
  unit('7903');
  pickup('7903', 'Time: 5pm\nLocation: Test Villa');
  await tick();
  assert.equal(got(ONE).length + got(TWO).length, 2);
  go(31);
  await tasks.tasksTick(Date.now());
  assert.equal(got(JACK).length, 1, JSON.stringify(sent.map((m) => [m.to, m.text.slice(0, 40)])));
  assert.match(got(JACK)[0].text, /Rider One, Rider Two/);
  assert.match(got(JACK)[0].text, /7903/);
  go(2);
  await tasks.tasksTick(Date.now());
  assert.equal(got(JACK).length, 1);
  say(JACK, 'ok');
  sent = [];
  await tick();
  assert.equal(runOf('7903').taken_by, 'Jack Test');
  assert.equal(got(ONE).length, 1);
  assert.equal(got(TWO).length, 1);
  assert.equal(got(JACK).length, 0);
});

test('оба отказались — сразу запасной; и он не может — красное на пульте', async () => {
  await over('7903');
  unit('7904');
  pickup('7904', 'Time: 7pm\nLocation: Test Villa');
  await tick();
  say(ONE, 'no, busy');
  say(TWO, 'cannot');
  sent = [];
  await tick();
  assert.equal(got(JACK).length, 1, JSON.stringify(sent));
  say(JACK, 'no');
  await tick();
  const red = ev.eventByKey(`nocrew:${runOf('7904').id}`);
  assert.equal(red?.level, 'red');
  assert.match(red.title, /7904/);
  const before = sent.length;
  go(1);
  await tick();
  assert.equal(sent.length, before, 'по кругу не спрашиваем');
});

test('ответ не «ок» и не «нет»: решает человек одной кнопкой', async () => {
  await over('7904');
  unit('7905');
  pickup('7905', 'Time: 8pm\nLocation: Test Villa');
  await tick();
  say(ONE, 'what is the room number?');
  await tick();
  const run = runOf('7905');
  assert.equal(run.state, 'asked');
  const row = tasks.batchOf(`c${run.id}`).find((x) => x.name === 'Rider One');
  const e = ev.eventByKey(`word:${run.id}:${row.id}`);
  assert.equal(e.level, 'yellow');
  assert.match(await actions.get('couriertook')({ event: ev.eventById(e.id), value: '1' }), /Rider One/);
  assert.equal(runOf('7905').taken_by, 'Rider One');
});

test('«on my way», фото и лайк — тоже «беру»; фото идёт дальше, в отчёт', async () => {
  await over('7905');
  for (const [plate, answer] of [['7906', () => say(ONE, 'on my way')], ['7907', () => assert.equal(say(ONE, '', { media: 'photo' }), false, 'фото читает и модуль отчётов')],
    ['7908', () => assert.equal(tasks.heardReaction({ id: inGroup().at(-1).id, emoji: '👍', author: TWO, name: 'Rider Two' }), true)]]) {
    unit(plate);
    pickup(plate, 'Time: 8pm\nLocation: Test Villa');
    await tick();
    answer();
    await tick();
    assert.equal(runOf(plate).state, 'taken', plate);
    assert.equal(runOf(plate).taken_by, plate === '7908' ? 'Rider Two' : 'Rider One', plate);
    await over(plate);
  }
});

test('взял и передумал: спрашиваем следующего', async () => {
  go(20);
  unit('7909');
  pickup('7909', 'Time: 8pm\nLocation: Test Villa');
  await tick();
  say(ONE, 'ok');
  await tick();
  say(ONE, 'sorry, cannot');
  sent = [];
  await tick();
  assert.equal(runOf('7909').state, 'asked');
  assert.equal(got(JACK).length, 1, JSON.stringify(sent));
});

test('несколько дел и одно «ок»: взял все, подтверждение одной строкой; «no 7922» возвращает только его', async () => {
  await over('7909');
  go(20);
  for (const p of ['7921', '7922', '7923']) { unit(p); pickup(p, 'Time: 8pm\nLocation: Test Villa'); }
  assert.equal(await tick(), 3);
  assert.equal(say(ONE, '', { media: 'photo' }), false, 'фото без слов: про какое дело, не гадаем');
  assert.equal(runOf('7921').state, 'asked');
  sent = [];
  say(ONE, 'Ok');
  await tick();
  for (const p of ['7921', '7922', '7923']) assert.equal(runOf(p).taken_by, 'Rider One', p);
  assert.equal(got(ONE).length, 1, JSON.stringify(got(ONE)));
  for (const p of ['7921', '7922', '7923']) assert.match(got(ONE)[0].text, new RegExp(p));
  say(ONE, 'no 7922');
  await tick();
  assert.deepEqual(['7921', '7922', '7923'].map((p) => runOf(p).state), ['taken', 'asked', 'taken']);
  for (const p of ['7921', '7922', '7923']) await over(p);
  // «ok 7925» — только это дело
  go(20);
  for (const p of ['7924', '7925']) { unit(p); pickup(p, 'Time: 9pm\nLocation: Test Villa'); }
  await tick();
  say(ONE, 'ok 7925');
  await tick();
  assert.deepEqual(['7924', '7925'].map((p) => runOf(p).state), ['asked', 'taken']);
  await over('7924'); await over('7925');
});

test('человек написал сам: с «@» ждём полчаса, «ок» в группе и личное сообщение с рабочего телефона — не повторяем', async () => {
  await over('7909');
  unit('7910'); unit('7911');
  const id = pickup('7910', `Time: 8pm\nLocation: Test Villa\n@${ONE}`);
  await tick();
  assert.equal(sent.length, 0, 'ждём');
  write('ok', { who: 'Rider One', author: ONE, quoted: id });
  go(35);
  await tick();
  assert.equal(sent.length, 0, 'уже ответил в группе');
  pickup('7911', 'Time: 9pm\nLocation: Test Villa');
  db.raw.prepare("INSERT INTO wp_messages (id, chat, at, who, text) VALUES ('WX', ?, ?, 'we', 'To pick up Test Scoot #7911')").run(`wa:work:${ONE}`, new Date().toISOString());
  await tick();
  assert.equal(sent.length, 0);
  assert.equal(runOf('7911').state, 'hand');
  // Отмеченному и без ответа — напоминаем лично, ему одному
  unit('7912');
  pickup('7912', `Time: 9pm\nLocation: Test Villa\n@${TWO}`);
  await tick();
  go(31);
  await tick();
  assert.equal(got(TWO).length, 1);
  assert.equal(got(ONE).length, 0);
});

test('никто не ответил и запасной молчит — одно красное на дело; поручили с пульта — бот не повторяет', async () => {
  for (const p of ['7910', '7911', '7912']) await over(p);
  atTime('2027-03-11T12:00:00+07:00');
  unit('7931');
  pickup('7931', 'Time: 8pm\nLocation: Test Villa');
  await tick();
  for (let i = 0; i < 6; i += 1) { go(10); await tasks.tasksTick(Date.now()); await tick(); }
  const reds = ev.liveEvents().filter((e) => e.plate === '7931' && e.level === 'red');
  assert.deepEqual(reds.map((e) => e.kind), ['nocrew'], JSON.stringify(reds.map((e) => e.title)));
  assert.match(reds[0].text, /Test Villa/);
  await over('7931');
  const v = unit('7932');
  await tasks.send({ card: `v:${v.id}`, kind: 'task', to: { type: 'person', key: tasks.roster().find((p) => p.name === 'Rider One').key }, channel: 'work', text: 'Please pick up #7932 from the client today', ru: 'Заберите 7932', vehicleId: v.id, plate: '7932' }, BOSS, Date.now());
  sent = [];
  pickup('7932', 'Time: 8pm\nLocation: Test Villa');
  await tick();
  assert.equal(sent.length, 0);
  assert.equal(runOf('7932').state, 'hand');
  await over('7932');
});

test('завтрашние — накануне с 17:00; ночью не пишем; возврат, который забираем сами, — задание с деньгами', async () => {
  await over('7912');
  atTime('2027-03-12T14:00:00+07:00');
  unit('7913');
  const v = unit('7914');
  booking('7913', 1, 'Time: 11am\nLocation: Test Villa');
  addStatusEvent(v, { kind: 'rent', from: day(-3), to: day(1), clientName: 'Client Test', clientPhone: '+66 80 001 7914' }, BOSS, Date.now());
  plans.savePlan({ plate: '7914', day: day(1), state: 'pickup', time: '12:30', place: 'Blue Hotel, room 5', fee: 500 });
  await tick();
  assert.equal(sent.length, 0, 'ещё рано');
  atTime('2027-03-12T17:05:00+07:00');
  assert.equal(await tick(), 2);
  const back = got(ONE).find((m) => m.text.includes('7914'));
  assert.ok(back, JSON.stringify(sent.map((m) => m.text)));
  assert.match(back.text, /To pick up|ไปรับรถคืน/);
  assert.match(back.text, /500 thb/);
  assert.match(back.text, /Blue Hotel, room 5/);
  assert.match(back.text, /12:30 \(13\.03\)/);
  await over('7913'); await over('7914');
  atTime('2027-03-12T23:30:00+07:00');
  unit('7915');
  booking('7915', 0, 'Time: now\nLocation: Test Villa');
  await tick();
  assert.equal(sent.length, 0, 'ночь');
});

test('договор PDF — тому, кто везёт, один раз, когда готов', async () => {
  atTime('2027-03-14T11:00:00+07:00');
  await over('7915');
  unit('7916');
  booking('7916', 0, 'Time: 3pm\nLocation: Test Villa');
  await tick();
  say(ONE, 'ok');
  await tick();
  assert.equal(files.length, 0, 'договора ещё нет');
  const docs = await import('../src/documents.js');
  const data = { renter: { name: 'Client Test', phone: '+66800017916' }, plate: '7916', model: 'Test Scoot 7916', from: `${day(0)}T15:00`, to: `${day(4)}T16:00`, total: 3000 };
  docs.saveBotContract({ lang: 'en', data, prepaid: 0 }, { email: 'bot', name: 'Bot' });
  assert.ok(docs.contractToIssue('7916', day(0)), 'договор готов');
  await tick(); await tick();
  assert.equal(files.length, 1);
  assert.match(files[0].to, new RegExp(ONE));
  assert.match(files[0].caption, /7916/);
});

test('тексты задания: три языка, деньги переведены, пустое место не молчит', () => {
  const t = { id: 'x', task: 'change', plate: '1111', model: 'Test A', plateTo: '2222', modelTo: 'Test B', time: '', money: ['To receive: 500 thb'], helmets: 2, location: '', contact: '', notes: [] };
  for (const lang of ['en', 'th', 'ru', 'xx']) assert.doesNotMatch(runs.jobText(t, '2027-03-10', lang), /undefined|null/);
  assert.match(runs.jobText(t, '2027-03-10', 'th'), /รับเงิน: 500 thb/);
  assert.match(runs.jobText(t, '2027-03-10', 'en'), /From: Test A #1111\nTo: Test B #2222/);
  assert.match(runs.jobText(t, '2027-03-10', 'en'), /Location: not known yet/);
  // Дата из самого задания, переход через год и «4.30pm» — не дата
  const d = (time, ts) => runs.jobDay({ id: 'G1', time, ts }, Date.parse('2026-12-30T12:00:00+07:00'));
  assert.equal(d('4:30pm (02.01)', '2026-12-30T05:00:00Z'), '2027-01-02');
  assert.equal(d('4.30pm (31.12)', '2026-12-30T05:00:00Z'), '2026-12-31');
  assert.match(runs.jobText({ ...t, time: '4:30pm (02.01)' }, '2027-01-02', 'en'), /Time: 4:30pm \(02\.01\)\n/, 'дата один раз');
  assert.equal(d('4.30pm', '2026-12-30T05:00:00Z'), '2026-12-30');
  assert.equal(d('10:00 31.12', '2026-12-30T05:00:00Z'), '2026-12-31');
});
