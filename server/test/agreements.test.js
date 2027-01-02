// 🤝 Договорились о времени — значит, это задание (решение владельца 02.01.2027, девятая защита). Клиенту предложили поменять мотоцикл
// «завтра в 11», он ответил «ok 11 am tomorrow I'll wait», а ИИ-диспетчер дважды закрыл разговор: «ответ не нужен». Данные выдуманные.
import { test, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();
// Середина рабочего дня: ночью диспетчер молчит, а тест должен проходить в любое время суток
const T0 = Date.parse('2027-03-10T18:30:00+07:00');
mock.timers.enable({ apis: ['Date'], now: T0 });
const MIN = 60000, DAY = 86400000;
const skip = (min) => mock.timers.setTime(Date.now() + min * MIN);

const serve = async (reply) => {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(reply(JSON.parse(raw || '{}'), req.url.split('/').pop()))); });
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
};
const tg = [], edits = [];
process.env.TELEGRAM_BOT_TOKEN = '1:test';
process.env.TELEGRAM_API_BASE = await serve((body, method) => {
  if (method === 'sendMessage') tg.push({ ...body, chat: String(body.chat_id), message_id: 100 + tg.length + 1 });
  if (method === 'editMessageText') edits.push({ ...body, chat: String(body.chat_id) });
  return { ok: true, result: { message_id: 100 + tg.length } };
});
process.env.INTERNAL_SECRET = 'test';
const phone = [];
process.env.WORKPHONE_URL = await serve((body, method) => { if (method === 'send') phone.push(body); return { id: 'W1', ok: true }; });
delete process.env.ANTHROPIC_API_KEY;

await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const access = await import('../src/access.js');
const { saveVehicle, getVehicle } = await import('../src/fleetStore.js');
const { addStatusEvent, getEvent } = await import('../src/vehicleStatus.js');
const { getFleet } = await import('../src/fleet.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { logClientIn, logOut, messagesOf } = await import('../src/botChats.js');
const { setLink, desk: link } = await import('../src/apRegistry.js');
const { bangkokDay } = await import('../src/util.js');
const ap = await import('../src/autopilot.js');
const tasks = await import('../src/apTasks.js');
const staffSay = await import('../src/apStaff.js');
const pult = await import('../src/pult.js');
const acts = await import('../src/pultActs.js');
const ev = await import('../src/apEvents.js');
const alerts = await import('../src/apAlerts.js');
const pickup = await import('../src/apPickup.js');
const ai = await import('../src/deskAi.js');
const desk = await import('../src/desk.js');
const dtg = await import('../src/deskTg.js');
const { handleUpdate } = await import('../src/telegram/handler.js');

const BOSS = { id: 1, email: 'owner@example.com', name: 'Owner Test', role: 'admin', roleId: 'owner', perms: [] };
const add = (name, roleId, whatsapp, more = {}) => access.saveStaff({ name, email: `${name.toLowerCase().replace(/\W+/g, '')}@example.com`, roleId, whatsapp, active: true, ...more }, 'test', { isAdminEmail: () => false });
const owner = add('Owner Test', 'owner', '66800000001', { telegramId: '700001' });
add('Test Mechanic', 'service', '66800000003');
ap.setRecipients([String(owner.id)], BOSS);

const sent = [], group = [], replays = [], asked = [];
setLink(() => ({ connected: true, group: '120363000000000009@g.us', me: '66800000099' }));
tasks.setClientSend(async (c, text, staff) => { sent.push({ to: c.address, text }); logOut({ key: c.chat, text, who: 'manager', staff, extId: `OUT${sent.length}` }); return `OUT${sent.length}`; });
staffSay.setStaffSend(async (to, text) => { sent.push({ to, text, staff: true }); return `OUT${sent.length}`; });
acts.setGroupPost(async (text) => { group.push(text); return { status: 'sent' }; });
pickup.setReplay(async (c, text) => { replays.push({ key: c.chat_key, text }); return true; });
let brain = () => ({});
const say = (result) => { brain = typeof result === 'function' ? result : () => result; };
ai.setDeskAi(async (req) => {
  asked.push(req);
  const text = req.content[0].text;
  const r = brain(text, req);
  db.raw.prepare("INSERT INTO ai_usage (at, model, usd, purpose) VALUES (?, 'test', ?, ?)").run(new Date().toISOString(), r.usd ?? 0.01, req.purpose);
  return { result: { decision: '', because: '', text: '', source: 'portal', from: '', to: '', minutes: 0, sure: 90, ...r }, usd: r.usd ?? 0.01 };
});
/** id варианта из того, что увидел ИИ */
const pick = (text, re) => (text.split('OPTIONS:')[1].match(/^\S+(?= — )/gm) || []).find((id) => re.test(id)) || 'нет такого';

const today = bangkokDay(Date.now());
const day = (o) => bangkokDay(Date.parse(`${today}T12:00:00+07:00`) + o * DAY);
const unit = (plate, model, type = 'scooter', brand = 'Honda') => saveVehicle({ plate, type, brand, model, clientModel: `${brand} ${model}`, taxUntil: '2028-12-01', cascoUntil: '2028-12-01' }, BOSS.email);
const book = (v, from, to, name, tel) => addStatusEvent(v, { kind: 'reserve', from: day(from), to: day(to), clientName: name, clientPhone: tel }, BOSS);
_setWsSnapshot({ updatedAt: new Date().toISOString(), windowFrom: new Date(Date.now() - 20 * DAY).toISOString(), windowTo: new Date(Date.now() + 60 * DAY).toISOString(), cars: [] });
const wrote = (tel, text, name) => logClientIn({ channel: 'whatsapp', key: `wa:${tel}`, address: `${tel}@s.whatsapp.net`, phone: tel, text, name });
const fresh = async () => { await acts.freshen(); await getFleet(); pult.dropPultCache(); };
const tick = async () => { await fresh(); return desk.deskTick(Date.now()); };
const event = (e) => ev.openEvent({ module: 'alerts', kind: 'promise', level: 'red', text: '', ...e });
const plain = (m) => String(m?.text || '').replace(/<[^>]+>/g, '').replace(/[\u00a0\u202f]/g, ' ');
const keys = (m) => (m.reply_markup?.inline_keyboard || []).flat().filter((b) => b.callback_data);
const press = (b, from = 700001, chat = from) => handleUpdate({ update_id: 1, callback_query: { id: 'cb', from: { id: from }, message: { chat: { id: chat, type: chat < 0 ? 'supergroup' : 'private' }, message_id: 1, text: 'x' }, data: b.callback_data } });
const answer = (text, to, from = 700001, chat = from) => handleUpdate({ update_id: 2, message: { message_id: 999, chat: { id: chat, type: chat < 0 ? 'supergroup' : 'private', title: 'Диспетчер' }, from: { id: from, first_name: 'Owner' }, text, reply_to_message: to ? { message_id: to } : undefined } });
const rows = () => db.raw.prepare('SELECT * FROM disp_cases ORDER BY id').all();
const last = () => rows().at(-1);
const reset = () => {
  for (const e of ev.liveEvents()) ev.closeEvent(e.id, { by: 'test' });
  db.raw.exec('DELETE FROM disp_cases; DELETE FROM disp_trust; DELETE FROM ai_usage; DELETE FROM ap_tasks');
  db.setSetting('dispatcher:review', new Date(Date.now()).toISOString());
  desk._quiet.clear(); tg.length = 0; edits.length = 0; sent.length = 0; group.length = 0; replays.length = 0; asked.length = 0; phone.length = 0;
  desk.setGroup(null); desk.setAway([]);
  desk.setDesk(true, BOSS, Date.now());
  say({});
};


const ag = await import('../src/agreements.js');
const at = (min) => new Date(T0 - min * MIN).toISOString();
const talk = (...list) => list.map(([who, text], i) => ({ at: at((list.length - i) * 2), who, text, media: null }));
const TODAY = '2027-03-10', NEXT = '2027-03-11';
const put = db.raw.prepare('INSERT INTO wp_messages (id, chat, at, who, text) VALUES (?, ?, ?, ?, ?)');
/** Аренда оформлена до разговора: запись после него значила бы, что технику уже выдали */
const before = () => db.raw.prepare('UPDATE vehicle_events SET at = ? WHERE at > ?').run(new Date(T0 - 3 * DAY).toISOString(), new Date(T0 - 3 * DAY).toISOString());
let n = 0;
const line = (tel, who, text, min) => put.run(`M${n += 1}`, `wa:work:${tel}`, at(min), who, text);

test('чтение: время, согласие и дело находит код, с опечатками, по-русски и по-английски', () => {
  const swap = ag.agreedIn(talk(['we', 'We can change the bikes tonight or tomorrow morning sir.'], ['them', 'Ok, tomorrow morning what time?'], ['we', 'Can we change tomorrow morning 11am ? So you dont have to pay extra.'],
    ['we', 'Delivery/ pick up fee (each way)\n11am-6pm: 500 THB\nOvertime: 900 THB'], ['them', 'Ok 11 am tomorrow I’ll wait'], ['them', 'Thanks'], ['we', 'Ok sir. Can you pls send me your location?']));
  assert.deepEqual([swap.act, swap.day, swap.time, swap.self, swap.more], ['swap', NEXT, '11:00', false, false]);
  const cases = [
    [[['we', 'Поменяем завтро в 11?'], ['them', 'хорошо, жду']], ['swap', NEXT, '11:00']],
    [[['them', 'Можете забрать мотоцикл завтра в 16:30?'], ['we', 'Да, договорились']], ['collect', NEXT, '16:30']],
    [[['them', 'Can you deliver the scooter tommorow at 3?'], ['we', 'Yes sir']], ['deliver', NEXT, '15:00']],
    [[['we', 'We can pick up the bike 12.03 at 5:30'], ['them', '👍']], ['collect', '2027-03-12', '17:30']],
    [[['we', 'Driver can deliver the bike around 8pm'], ['them', 'ok']], ['deliver', TODAY, '20:00']],
    [[['we', 'We can pick up tomorrow at 10am'], ['them', 'No, 2pm better'], ['we', 'Ok sir']], ['collect', NEXT, '14:00']]
  ];
  for (const [list, want] of cases) { const d = ag.agreedIn(talk(...list)); assert.deepEqual(d && [d.act, d.day, d.time], want, list[0][1]); }
});

test('не договорённость: клиент приедет сам, о другом клиенте, прайс, отказ, отмена, ответа нет, дата вместо времени', () => {
  for (const list of [
    [['them', 'I will come to your office tomorrow at 11 to change the bike'], ['we', 'Ok sir']],
    [['them', 'Приеду к вам в офис завтра в 11, поменяем?'], ['we', 'Да']],
    [['we', 'Customer will return the bike 4pm sir, then we can change'], ['them', 'Ok']],
    [['we', 'Delivery / pick up 11am-6pm: 500 THB'], ['them', 'Ok']],
    [['we', 'Can we change the bike tomorrow at 11am?'], ['them', 'No, sorry, can’t tomorrow']],
    [['we', 'Can we change the bike tomorrow at 11am?'], ['them', 'Ok'], ['them', 'Sorry, please cancel, no need to change']],
    [['we', 'Can we change the bike tomorrow at 11am?']],
    [['we', 'The rack will arrive around 05.04, we can come to change it'], ['them', 'Ok, boss']],
    [['we', 'Your rental ends tomorrow at 11am'], ['them', 'Ok']]
  ]) assert.equal(ag.agreedIn(talk(...list)), null, list.at(-1)[1]);
});

test('замена назначена, а ехать некому: красная строка в центре пульта, закрыть нельзя, курьера предлагаем владельцу', async () => {
  reset();
  const bike = unit('5401', 'CBR500R', 'motorcycle');
  addStatusEvent(bike, { kind: 'rent', from: day(-3), to: day(5), clientName: 'Nine', clientPhone: '66800000041' }, BOSS);
  before();
  const rider = add('Test Courier', 'courier', '66800000004');
  logClientIn({ channel: 'whatsapp', key: 'wa:work:66800000041', address: '66800000041@s.whatsapp.net', phone: '66800000041', text: 'Ok 11 am tomorow I’ll wait', name: 'Nine' });
  line('66800000041', 'we', 'Can we change tomorrow morning 11am? No extra payment.', 12);
  line('66800000041', 'them', 'Ok 11 am tomorow I’ll wait', 10);
  line('66800000041', 'them', 'Thanks', 9);
  await fresh();
  const rowsNow = await ag.agreementsNow(Date.now(), []);
  assert.deepEqual(rowsNow.map((x) => [x.plate, x.act, x.day, x.time]), [['5401', 'swap', NEXT, '11:00']]);

  await alerts.alertsTick(Date.now());
  const e = ev.liveEvents().find((x) => x.kind === 'agreed');
  assert.ok(e, 'тревога есть');
  assert.equal(e.level, 'red', 'вечером накануне на утро — уже срочно');
  assert.match(pult.screenText?.(e.title) || JSON.stringify(e.title), /Договорились, а ехать некому: Honda CBR500R 5401/);
  assert.match(JSON.stringify(e.text), /завтра в 11:00/);

  // Клиент «ждёт ответа» по этому же разговору: ИИ хочет закрыть — код не даёт
  const wait = ev.openEvent({ module: 'phone', kind: 'phone_wait', level: 'red', key: 'phone:wait:t', chatKey: 'wa:work:66800000041', title: 'Клиент ждёт ответа на рабочем телефоне: Nine', text: '', data: { acts: [{ act: 'noreply', value: '1', label: 'Ответ не нужен' }] } });
  say((text) => ({ option: pick(text, /^close$/), decision: 'закрыть', because: 'ответ не нужен' }));
  logClientIn({ channel: 'whatsapp', key: 'wa:work:66800000004', address: '66800000004@s.whatsapp.net', phone: '66800000004', text: 'ok', name: 'Test Courier' });
  line('66800000004', 'them', 'ok', 30);
  const card = await (await import('../src/pultCard.js')).cardOf({ e: wait.id }, desk.DESK, Date.now());
  const opts = await desk.optionsOf(card, wait, Date.now());
  assert.equal(opts.some((o) => o.trust === 'close' && o.id === 'close'), false, 'варианта «закрыть» нет');
  assert.deepEqual(desk.inspect({ id: 'close', type: 'act', trust: 'close' }, {}, '', { pact: rowsNow[0] }), { bad: 'договорились о времени, а ехать некому' });
  // Личной переписки с сотрудниками ещё нет: спросить некого — тревога с кнопками сразу у владельца
  for (let i = 0; i < 2; i += 1) await tick();
  const told = tg.find((m) => /ехать некому/.test(plain(m)));
  assert.ok(told, 'владелец узнал');
  assert.deepEqual(keys(told).slice(0, 3).map((b) => b.text), ['Везу сам', 'Клиент приедет сам', 'Уже не нужно']);
  // Курьер на связи с рабочего телефона
  (await import('../src/waLine.js')).workLine.connected = () => true;
  desk._quiet.clear();
  for (let i = 0; i < 3; i += 1) await tick();
  assert.equal(ev.eventById(wait.id).doneAt, null, 'разговор не закрыт');
  assert.equal(rows().some((c) => c.trust === 'close'), false);

  const c = rows().find((x) => x.kind === 'agreed');
  assert.ok(c, 'диспетчер предложил решение');
  assert.equal(c.state, 'ask', 'первые случаи решает владелец');
  assert.equal(c.trust, 'agreed');
  assert.match(c.words, /Поменяйте, пожалуйста, Honda CBR500R 5401 у клиента завтра, 11:00/);
  assert.match(c.decision, /Test Courier/);
  assert.ok(rider.id);

  // «Клиент приедет сам» — строка уходит и больше не появляется
  const done = await alerts.decideOnPult(e.id, { act: 'agreed', value: 'comes' }, BOSS);
  assert.match(JSON.stringify(done.text), /клиент приедет сам/);
  await alerts.alertsTick(Date.now());
  assert.equal(ev.liveEvents().some((x) => x.kind === 'agreed'), false);
});

test('исполнитель есть — тревоги нет: менеджер едет сам, задание взяли, технику уже поменяли; время давно прошло', async () => {
  reset();
  const tel = '66800000042';
  const bike = unit('5402', 'ADV 350');
  addStatusEvent(bike, { kind: 'rent', from: day(-3), to: day(1), clientName: 'Ten', clientPhone: tel }, BOSS);
  before();
  db.raw.prepare('DELETE FROM wp_messages').run();
  line(tel, 'them', 'Can you pick up the bike tomorrow at 2 pm?', 20);
  line(tel, 'we', 'Yes sir', 18);
  await fresh();
  const open = (tasks = [], now = Date.now()) => ag.openAgreement(`wa:work:${tel}`, now, tasks);
  assert.equal((await open()).act, 'collect');
  const job = { plate: '5402', day: 1, task: 'pickup', nobody: false, who: ['Test Courier'], contact: '' };
  assert.equal(await open([job]), null, 'задание взяли');
  assert.equal(await open([{ ...job, nobody: true, who: [] }]), null, 'задание в группе есть, до времени далеко');
  assert.ok(await open([{ ...job, nobody: true, who: [] }], Date.parse(`${NEXT}T12:30:00+07:00`)), 'полтора часа до времени, а никто не взял');
  assert.equal(await open([], Date.parse(`${NEXT}T17:30:00+07:00`)), null, 'время давно прошло');
  line(tel, 'we', 'I will come at 2pm', 16);
  assert.equal(await open(), null, 'менеджер едет сам');
  db.raw.prepare("DELETE FROM wp_messages WHERE text LIKE 'I will%'").run();
  assert.ok(await open());
  db.raw.prepare("INSERT INTO wp_chats (key, kind, name, at) VALUES (?, 'partner', 'P', ?)").run(`wa:work:${tel}`, at(0));
  assert.equal(await open(), null, 'партнёр — не клиент');
  db.raw.prepare('DELETE FROM wp_chats').run();
  addStatusEvent(bike, { kind: 'free', from: day(0) }, BOSS);
  await fresh();
  assert.equal(await open(), null, 'техника уже у нас');
});
