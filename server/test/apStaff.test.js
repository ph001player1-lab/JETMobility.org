// 💬 Ответы сотрудникам и агентам на автопилоте (решение владельца 01.01.2027): по данным портала, на языке человека,
// число или дата не из портала — не отправляем; болтовню и чужие разговоры не трогаем; первым не пишем; выключен — молчим.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
process.env.ANTHROPIC_API_KEY = 'key-test';
process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:9';
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const access = await import('../src/access.js');
const ap = await import('../src/autopilot.js');
const ev = await import('../src/apEvents.js');
const { actions } = await import('../src/apRegistry.js');
const staff = await import('../src/apStaff.js');
const people = await import('../src/apPeople.js');
const work = await import('../src/apWork.js');
const { BOT_TALK } = await import('../src/journal/parse.js');
const journal = await import('../src/journal/journal.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { saveSource } = await import('../src/marketing.js');
const { todayIso } = await import('../src/dates.js');
const { invalidateFleet } = await import('../src/fleet.js');
const price = await import('../src/price.js');

const BOSS = { email: 'owner@example.com', name: 'Owner Test', role: 'admin', roleId: 'owner', perms: [] };
const noAdmin = { isAdminEmail: () => false };
const add = (name, roleId, whatsapp, more = {}) => access.saveStaff({ name, email: `${name.toLowerCase().replace(/\W+/g, '')}@example.com`, roleId, whatsapp, active: true, ...more }, 'test', noAdmin);
add('Owner Test', 'owner', '66800000001', { telegramId: '700001' });
add('Test Courier', 'courier', '66800000002');
add('Test Manager', 'manager', '66800000003');
const agentRole = access.saveRole({ name: 'Test agent role', perms: { agent_mode: 'on', op_booking: 'edit' } }, 'test');
const sourceId = saveSource({ name: 'Test Desk', kind: 'agent', code: 'testdesk', costType: 'commission', costValue: 10 });
add('Test Agent', agentRole.id, '66800000004', { sourceId });

const shift = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const TODAY = todayIso();
const FROM = shift(TODAY, 20);
const TO = shift(FROM, 4);
const ADV = 'Honda ADV 350';
const XMAX = 'Yamaha XMAX 300';
for (const [plate, model] of [['8471', ADV], ['8472', ADV], ['8473', XMAX]]) {
  saveVehicle({ plate, type: 'scooter', brand: model.split(' ')[0], model: model.split(' ').slice(1).join(' '), clientModel: model }, BOSS.email);
}
price.applyChanges({ seasons: [{ name: 'Высокий', color: '#2e86c1', periods: [{ from: '01.01', to: '31.12' }] }] }, BOSS);
const [season] = price.listSeasons();
price.applyChanges({ rates: [ADV, XMAX].map((m) => ({ seasonId: season.id, scope: 'model', key: m, model: m, tiers: [1000, 1000, 1000, 1000, 1000], deposit: 5000, overKm: 5 })) }, BOSS);
invalidateFleet();

const GROUP = '120363000000000009@g.us';
const ME = '66800000099';
let connected = true;
staff.setStaffLink(() => ({ connected, group: GROUP, me: ME }));
const sent = [];
staff.setStaffSend(async (to, text, quote) => { sent.push({ to, text, quote }); return `BOT${sent.length}`; });
let ai = async () => ({ text: 'SKIP' });
let asked = [];
staff.setStaffAi(async (args) => { asked.push(args); return ai(args); });
const tool = (args, name) => args.tools.find((t) => t.name === name);

let now = Date.now();
let n = 0;
const write = (author, text, more = {}) => {
  n += 1;
  const id = `G${n}`;
  journal.storeMessage({ id, source: 'live', ts: new Date(now).toISOString(), author, authorName: more.name || 'Test', text, mediaCount: 0, quotedId: more.quotedId || null });
  return id;
};
/** Прошла минута тишины — бот читает группу */
const pass = async (ms = staff.WAIT_MS + 1000) => { now += ms; return staff.staffTick(now); };
const fresh = () => { sent.length = 0; asked = []; };

test('без связи, группы или ИИ модуль не включается; выключен — в группе молчит', async () => {
  connected = false;
  assert.throws(() => ap.setModule('staff', true, BOSS), (e) => e.code === 'not_ready' && /whatsapp/.test(e.message));
  connected = true;
  write('66800000003', 'ADV 350, available?');
  await pass();
  assert.equal(sent.length, 0);
  assert.equal(ap.setModule('staff', true, BOSS).mode, 'auto');
  await pass(0);
  await pass();
  assert.equal(sent.length, 0, 'написанное до включения не трогаем');
});

test('вопрос в группе: ждёт тишины, отвечает цитатой по данным портала, помечает как разговор', async () => {
  fresh();
  ai = async (args) => {
    const r = JSON.parse(await tool(args, 'free_on_dates').run({ from: FROM, to: TO, words: 'ADV350' }));
    const m = r.models[0];
    return { text: `Yes, free: ${m.model} #${m.units.map((u) => u.plate).join(', #')}. Rent: ${m.priceForPeriod.toLocaleString('en-US')} thb` };
  };
  const id = write('66800000003', `🏍️ADV 350\nDate: ${FROM.slice(8)}.${FROM.slice(5, 7)}\nDay: 5\navailable?`);
  await pass(20000);
  assert.equal(sent.length, 0, 'человек ещё может дописать');
  await pass(30000);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, GROUP);
  assert.equal(sent[0].quote.id, id);
  assert.match(sent[0].text, /Honda ADV 350 #8471, #8472\. Rent: 5,000 thb/);
  assert.ok(sent[0].text.endsWith(BOT_TALK));
  await pass();
  assert.equal(sent.length, 1, 'второй раз не отвечает');
  // Наблюдатель видит это сообщение в группе: разговор, а не отчёт
  const row = journal.storeMessage({ id: 'BOT1', source: 'live', ts: new Date(now).toISOString(), author: ME, authorName: 'Rent Assistant', text: sent[0].text, mediaCount: 0 });
  assert.equal(row.botTalk, true);
  assert.equal(row.status, 'ignored');
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM wa_message_plates WHERE message_id = 'BOT1'").get().n, 0);
  await pass();
  assert.equal(sent.length, 1, 'на себя не отвечает');
});

test('число не из портала: поправляет, а не вышло — молчит и отдаёт на пульт; ответ с пульта уходит цитатой', async () => {
  fresh();
  ai = async (args) => { await tool(args, 'free_on_dates').run({ from: FROM, to: TO, words: 'XMAX' }); return { text: 'Yamaha XMAX 300 #8473 is free. Rent: 4,200 thb' }; };
  const id = write('66800000003', `xMax how much for ${FROM.slice(8)}.${FROM.slice(5, 7)}, 5 days?`);
  await pass();
  assert.equal(sent.length, 0);
  assert.equal(asked.length, 2, 'дал исправиться один раз');
  assert.match(JSON.stringify(asked[1].messages.at(-1)), /4200|4,200/);
  const e = ev.liveEvents().find((x) => x.kind === 'staff_ask');
  assert.match(e.title, /Test Manager/);
  assert.equal(await actions.get('staffsay')({ event: e, value: 'own:5,000 thb', who: BOSS }), 'Отправил.');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].quote.id, id);
  assert.equal(ev.liveEvents().some((x) => x.kind === 'staff_ask'), false);
});

test('не к нам: слова другому человеку, отчёт, болтовня, ответ коллеги, вопрос портала', async () => {
  fresh();
  ai = async () => ({ text: 'This must not be sent' });
  write('66800000003', '@Test Courier, can you pick up the bike?');
  write('66800000002', 'GN');
  await pass();
  assert.equal(asked.length, 0, 'без вопроса к нам ИИ не тратим');
  const q = write('66800000003', 'What time is the delivery today?');
  now += 5000;
  write('66800000002', '3pm', { quotedId: q });
  await pass();
  assert.equal(sent.length, 0, 'коллега ответил сам');
  journal.storeMessage({ id: 'PORTAL1', source: 'live', ts: new Date(now).toISOString(), author: ME, authorName: 'Rent Assistant', text: 'Which bike?\n[portal #12 · x]', mediaCount: 0 });
  write('66800000002', 'ADV or XMAX?', { quotedId: 'PORTAL1' });
  await pass();
  assert.equal(asked.length, 0, 'ответы порталу читает портал');
  ai = async () => ({ text: 'SKIP' });
  write('66800000003', 'Only red, yes?');
  await pass();
  assert.equal(asked.length, 1);
  assert.equal(sent.length, 0, 'ИИ решил, что это не к нам');
});

test('ИИ недоступен — вопрос не теряется, он на пульте; ответили в группе — закрывается сам', async () => {
  fresh();
  ai = async () => { throw Object.assign(new Error('overloaded'), { code: 'ai_down' }); };
  const id = write('66800000003', 'Is there a suitcase for the motorcycle for tomorrow?');
  await pass();
  assert.equal(sent.length, 0);
  assert.equal(ev.liveEvents().filter((x) => x.kind === 'staff_ask').length, 1);
  write('66800000001', 'Yes, there is', { quotedId: id });
  assert.equal(staff.closeAnswered(), 1);
  assert.equal(ev.liveEvents().filter((x) => x.kind === 'staff_ask').length, 0);
});

test('язык человека: сам пишет по-тайски, выбрал на пульте или ответил на вопрос; спрашиваем один раз', () => {
  const key = people.personKey('66800000002');
  assert.deepEqual(people.langOf(key), { lang: 'en', how: 'default', at: null });
  assert.match(people.langQuestion(key), /Thai or English/);
  people.logSay({ key, place: 'direct', kind: 'answer', text: 'x', asked: true });
  assert.equal(people.langQuestion(key), '', 'второй раз не спрашиваем');
  for (const [said, lang] of [['ไทย', 'th'], ['Thai pls', 'th'], ['тайский', 'th'], ['englsh', 'en'], ['English', 'en'], ['ок', null], ['I speak Thai and a little bit of English with all clients', null]]) assert.equal(people.readLang(said), lang, said);
  assert.equal(people.heardLang(key, 'ไทยค่ะ'), 'th');
  assert.equal(people.langOf(key).lang, 'th');
  assert.equal(people.writesIn(['รับรถแล้ว', 'โอเค', 'ส่งแล้ว', 'ok']), 'th');
  assert.equal(people.writesIn(['ok', 'รับรถแล้ว']), null, 'мало сообщений — не гадаем');
  people.setLang(key, 'en', { by: 'test' });
  assert.equal(people.heardLang(key, 'ไทย') || people.langOf(key).lang, 'th', 'передумал — слушаем');
  people.setLang(key, null);
  assert.throws(() => people.setLang(key, 'de'), (e) => e.status === 400);
});

test('«да / нет / не понял» на трёх языках', () => {
  for (const t of ['ok', 'okey', 'Да', 'принял', 'ครับ', 'ได้ครับ', '👍', '+', 'ใช่ค่ะ']) assert.equal(people.readReply(t), 'ok', t);
  for (const t of ['ได้ไหม', 'ไม่เป็นไร', 'Kawasaki', 'Yesterday']) assert.equal(people.readReply(t), null, t);
  for (const t of ['no', "can't", 'ไม่ว่าง', 'не могу', 'занят']) assert.equal(people.readReply(t), 'no', t);
  for (const t of ['???', 'ไม่เข้าใจ', 'не понял', 'what do you mean']) assert.equal(people.readReply(t), 'unclear', t);
  for (const t of ['no problem', 'tomorrow at 3', 'Haval']) assert.notEqual(people.readReply(t), 'no', t);
});

test('не больше шести сообщений в день и не ночью; ответы на его вопросы не в счёт', () => {
  const key = people.personKey('66800000003');
  const noon = Date.parse(`${TODAY}T05:00:00Z`);
  for (let i = 0; i < people.DAY_LIMIT; i += 1) { assert.equal(people.mayWrite(key, noon), true); people.logSay({ key, place: 'group', kind: 'task', text: 'x' }, noon); people.logSay({ key, place: 'group', kind: 'answer', text: 'x' }, noon); }
  assert.equal(people.mayWrite(key, noon), false);
  assert.equal(people.mayWrite(people.personKey('66800000002'), Date.parse(`${TODAY}T16:00:00Z`)), false, '23:00 — ночь');
  const row = people.peopleNow(noon).find((p) => p.key === key);
  assert.equal(row.name, 'Test Manager');
  assert.equal(people.peopleNow(noon).some((p) => p.name === 'Test Agent'), false, 'агенты — не сотрудники');
});

test('проверка ответа кодом: чужая машина у номера, телефон, итоги компании, номер — агенту', () => {
  const facts = [JSON.stringify({ from: FROM, models: [{ model: ADV, units: [{ plate: '8471' }], priceForPeriod: 5000 }] })];
  const check = (text, more = {}) => work.checkAnswer(text, { facts, question: '', models: [ADV, XMAX], ...more });
  assert.deepEqual(check('Honda ADV 350 #8471 is free, 5,000 thb'), []);
  assert.ok(check('Yamaha XMAX 300 #8471 is free').length, 'номер от другой модели');
  assert.ok(check('Honda ADV 350 #8479 is free').length, 'такого номера портал не называл');
  assert.ok(check('Call +66 80 000 0005').length);
  assert.ok(check('Our profit is good').length);
  assert.ok(check('Honda ADV 350 #8471 is free', { agent: true }).length, 'агенту госномер не показываем');
});

/* ---------- Личный чат */

const chat = (phone, name = 'Test') => {
  const got = [];
  const c = { key: `wa:${phone}`, jid: `${phone}@s.whatsapp.net`, phone, name };
  return { got, say: (text, kind = 'staff', more = {}) => staff.staffDirect(c, { id: `D${n += 1}`, text, ...more }, { kind, name }, { reply: async (t) => { got.push(t); return `R${got.length}`; }, now }) };
};

test('личный чат сотрудника: ответ, приписка о языке один раз; не знает — заявкой и на пульт', async () => {
  fresh();
  const c = chat('66800000003', 'Test Manager');
  ai = async (args) => { await tool(args, 'day_plan').run({ day: TODAY }); return { text: 'No pick-ups today.' }; };
  assert.equal(await c.say('What do we have today?'), true);
  assert.match(c.got[0], /No pick-ups today\.\n\n.*Thai or English/s);
  assert.equal(await c.say('ไทย'), true);
  assert.match(c.got[1], /ภาษาไทย/);
  ai = async () => ({ text: 'UNSURE: нужна скидка' });
  assert.equal(await c.say('Can we give him 30% off?'), false, 'прежний путь: заявка команде');
  const e = ev.liveEvents().find((x) => x.kind === 'staff_ask');
  assert.match(e.text, /нужна скидка/);
  ev.closeEvent(e.id, {});
  assert.equal(await c.say('2'), false, 'цифра из старого меню — не вопрос');
});

test('агент бронирует для клиента: без госномеров, цена из портала, второе «да» не бронирует', async () => {
  fresh();
  const booked = [];
  staff.setStaffBook(async (form, who) => { booked.push({ form, who }); return { opId: 900 + booked.length }; });
  const c = chat('66800000004', 'Test Agent');
  ai = async (args) => {
    assert.equal(args.tools.some((t) => ['vehicle', 'day_plan', 'group_reports'].includes(t.name)), false, 'чужих броней агент не видит');
    const free = await tool(args, 'free_on_dates').run({ from: FROM, to: TO, words: 'ADV' });
    assert.doesNotMatch(free, /847\d/);
    const far = JSON.parse(await tool(args, 'prepare_booking').run({ model: 'ADV 350', from: FROM, to: TO, client_name: 'Test Client', client_phone: '+66 80 000 0077', place: 'Test Hotel, Koh Samui', time: '3pm' }));
    assert.equal(far.error, 'delivery_only_in_phuket');
    const r = JSON.parse(await tool(args, 'prepare_booking').run({ model: 'ADV 350', from: FROM, to: TO, client_name: 'Test Client', client_phone: '+66 80 000 0077', place: 'Test Hotel, Patong', time: '3pm' }));
    assert.equal(r.ok, true, JSON.stringify(r));
    return { text: 'Here is the card.' };
  };
  assert.equal(await c.say(`Book ADV 350 for my client, ${FROM} - ${TO}, Test Hotel 3pm`, 'agent'), true);
  assert.match(c.got[0], /Honda ADV 350/);
  assert.match(c.got[0], /Rent: 5\s?000 ฿/);
  assert.match(c.got[0], /Delivery.*Test Hotel, Patong/);
  assert.match(c.got[0], /Time: 15:00/);
  assert.doesNotMatch(c.got[0], /847\d/);
  assert.equal(booked.length, 0, 'без «да» брони нет');
  assert.equal(await c.say('yes', 'agent'), true);
  assert.equal(booked.length, 1);
  assert.equal(booked[0].form.total, '5000');
  assert.equal(booked[0].form.deliveryTime, '15:00');
  assert.equal(booked[0].who.sourceId, sourceId);
  assert.match(c.got[1], /Booked: Honda ADV 350/);
  await c.say('yes', 'agent');
  assert.equal(booked.length, 1);
});

test('время доставки словами', () => {
  for (const [s, t] of [['3pm', '15:00'], ['15:30', '15:30'], ['12 am', '00:00'], ['at 9.15', '09:15'], ['noon', null], ['25', null]]) assert.equal(staff.hourOf(s), t, s);
});
