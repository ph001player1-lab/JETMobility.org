// ❓ Спросить и поручить с пульта (решение владельца 01.01.2027): лично — только если человек сам писал на этот номер;
// ответ приходит в ту же карточку с переводом; молчит 30 минут — спрашиваем запасного, ещё 15 — красное и Telegram.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const access = await import('../src/access.js');
const tasks = await import('../src/apTasks.js');
const ev = await import('../src/apEvents.js');
const { setLink } = await import('../src/apRegistry.js');
const staff = await import('../src/apStaff.js');
const people = await import('../src/apPeople.js');
const { workLine } = await import('../src/waLine.js');
const { rememberTranslation } = await import('../src/chatTranslate.js');
const { logClientIn } = await import('../src/botChats.js');
const journal = await import('../src/journal/journal.js');

const BOSS = { id: 1, email: 'owner@example.com', name: 'Owner Test', role: 'admin', roleId: 'owner', perms: [] };
const add = (name, roleId, whatsapp) => access.saveStaff({ name, email: `${name.toLowerCase().replace(/\W+/g, '')}@example.com`, roleId, whatsapp, active: true }, 'test', { isAdminEmail: () => false });
add('Owner Test', 'owner', '66800000001');
add('Test Courier', 'courier', '66800000002');
add('Test Manager', 'manager', '66800000003');
add('Jack Test', 'manager', '66800000005');

const GROUP = '120363000000000009@g.us';
const ME = '66800000099';
let connected = true;
setLink(() => ({ connected, group: GROUP, me: ME }));
const sent = [];
staff.setStaffSend(async (to, text, quote, opts) => { sent.push({ to, text, opts }); return `OUT${sent.length}`; });
tasks.setClientSend(async (c, text) => { sent.push({ to: c.address, text, client: true }); return `OUT${sent.length}`; });

// Среда, 14:00 в Бангкоке: не ночь
const DAY = Date.parse('2027-03-10T07:00:00Z');
const key = (p) => people.personKey(p);
const courier = () => tasks.roster(DAY).find((p) => p.name === 'Test Courier');
const channel = (p, id) => p.channels.find((c) => c.id === id);
const wrote = (phone, text = 'Hello', name = 'Test') => logClientIn({ channel: 'whatsapp', key: `wa:${phone}`, address: `${phone}@s.whatsapp.net`, phone, text, name });
const work = (phone, text, who = 'them', at = new Date(DAY - 3600000).toISOString()) => db.raw.prepare('INSERT INTO wp_messages (id, chat, at, who, text) VALUES (?, ?, ?, ?, ?)').run(`W${Math.random()}`, `wa:work:${phone}`, at, who, text);
let n = 0;
const group = (phone, text, at, quotedId = null) => {
  n += 1;
  journal.storeMessage({ id: `G${n}`, source: 'live', ts: new Date(at).toISOString(), author: phone, authorName: 'Test', text, mediaCount: 0, quotedId });
  return `G${n}`;
};
const code = (c) => (err) => err.code === c || err.message === c;

test('личный канал закрыт, пока человек сам не писал; рабочий телефон открыт по его истории', () => {
  assert.equal(channel(courier(), 'bot').state, 'closed');
  assert.equal(channel(courier(), 'work').state, 'wait', 'телефон ещё не привязан');
  assert.equal(channel(courier(), 'group').state, 'open');
  workLine.connected = () => true;
  assert.equal(channel(courier(), 'work').state, 'closed', 'переписки на рабочем телефоне нет');
  work('66800000002', 'you there?', 'we');
  assert.equal(channel(courier(), 'work').state, 'closed', 'писали только мы — первым не пишем');
  work('66800000002', 'ok boss');
  assert.equal(channel(courier(), 'work').state, 'open');
  wrote('66800000002');
  assert.equal(channel(courier(), 'bot').state, 'open');
});

test('клиенту — только туда, где он писал сам', async () => {
  const to = { type: 'client', chats: ['wa:66800000077'], phone: '66800000077', name: 'Client', lang: 'en' };
  await assert.rejects(tasks.send({ card: 'v:1', to, channel: 'bot', text: 'Will you come today?' }, BOSS, DAY), code('not_written'));
  assert.equal(sent.length, 0);
  assert.deepEqual(tasks.clientChannels(to), []);
  wrote('66800000077', 'Hi, I need a scooter', 'Client');
  assert.deepEqual(tasks.clientChannels(to).map((c) => [c.id, c.state]), [['bot', 'open']]);
});

test('вопрос клиенту: уходит на его языке, ответ — в ту же карточку с переводом', async () => {
  rememberTranslation('Вы приедете сегодня?', 'en', 'Will you come today?');
  rememberTranslation('Yes, at 5 pm', 'ru', 'Да, в 17:00');
  const t = await tasks.send({ card: 'v:1', title: 'Выдача', to: { type: 'client', chats: ['wa:66800000077'], name: 'Client', lang: 'en' }, channel: 'bot', text: 'Вы приедете сегодня?' }, BOSS);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(sent.at(-1).text, 'Will you come today?');
  assert.equal(t.ru, 'Вы приедете сегодня?');
  assert.equal(t.open, true);
  wrote('66800000077', 'Yes, at 5 pm', 'Client');
  await tasks.tasksTick();
  await new Promise((r) => setTimeout(r, 20));
  const [done] = tasks.tasksOfCard('v:1');
  assert.equal(done.state, 'answered');
  assert.equal(done.answer.text, 'Yes, at 5 pm');
  assert.equal(done.answer.ru, 'Да, в 17:00');
});

test('сообщение клиенту после действия ответа не ждёт', async () => {
  const t = await tasks.send({ card: 'v:9', kind: 'note', to: { type: 'client', chats: ['wa:66800000077'], lang: 'en' }, channel: 'bot', text: 'Your booking is moved.', ru: 'Бронь перенесена.' }, BOSS, DAY);
  assert.equal(t.state, 'done');
  assert.equal(t.ru, 'Бронь перенесена.');
});

test('сотруднику лично: ответ не становится заявкой, цитата на чужое — не нам', async () => {
  const t = await tasks.send({ card: 'v:2', kind: 'task', to: { type: 'person', key: key('66800000002') }, channel: 'bot', text: 'Please pick up Honda ADV 350 #1001 at 15:00' }, BOSS, DAY);
  assert.equal(sent.at(-1).to, '66800000002@s.whatsapp.net');
  const from = { phone: '66800000002', chatKey: 'wa:66800000002', channel: 'bot', name: 'Test Courier' };
  assert.equal(tasks.heardStaff({ ...from, text: 'hello', quotedId: 'SOMETHING' }, DAY + 60000), false);
  assert.equal(tasks.heardStaff({ ...from, text: 'ok' }, DAY + 120000), true);
  assert.equal(tasks.taskById(t.id).state, 'taken');
  assert.equal(tasks.heardStaff({ ...from, text: 'on my way' }, DAY + 180000), true, 'дописал — туда же');
  assert.equal(tasks.taskById(t.id).more.length, 1);
  assert.equal(tasks.heardStaff({ ...from, text: 'new question' }, DAY + 3600000), false, 'через час — уже другой разговор');
});

test('лайк — «ок», палец вниз — «не могу», прочее — не ответ', async () => {
  const ask = () => tasks.send({ card: 'v:3', kind: 'task', to: { type: 'person', key: key('66800000002') }, channel: 'work', text: 'Wash #1002 please' }, BOSS, DAY);
  const id = () => `OUT${sent.length}`;
  const a = await ask();
  assert.equal(sent.at(-1).to, 'work/66800000002@s.whatsapp.net');
  assert.equal(tasks.heardReaction({ id: id(), emoji: '😂', author: '66800000002' }, DAY + 1000), false);
  assert.equal(tasks.heardReaction({ id: id(), emoji: '👍🏼', author: '66800000002' }, DAY + 1000), true);
  assert.equal(tasks.taskById(a.id).state, 'taken');
  const b = await ask();
  tasks.heardReaction({ id: id(), emoji: '👎', author: '66800000002' }, DAY + 1000);
  assert.equal(tasks.taskById(b.id).state, 'no');
});

test('группа: двумя языками один раз, берёт первый «ок», второму — «задание занято»', async () => {
  rememberTranslation('Who can deliver #1003 now?', 'th', 'ใครส่ง #1003 ได้ตอนนี้?');
  const t = await tasks.send({ card: 'v:4', kind: 'task', to: { type: 'group' }, channel: 'group', text: 'Who can deliver #1003 now?' }, BOSS, DAY);
  assert.match(sent.at(-1).text, /ใครส่ง #1003[\s\S]*Who can deliver #1003 now\?/);
  const both = await tasks.send({ card: 'v:5', to: { type: 'group', keys: [key('66800000002')] }, channel: 'group', text: 'Is #1004 ready?\nรถ #1004 พร้อมไหม' }, BOSS, DAY);
  assert.equal(sent.at(-1).text.match(/#1004/g).length, 2, 'готовый двуязычный текст второй раз не переводим');
  assert.match(sent.at(-1).text, /^@66800000002\n/);
  tasks.closeTask(both.id, BOSS);
  group('66800000003', 'Booking & delivery tomorrow, 5 days', DAY + 30000);
  group('66800000002', 'ok', DAY + 60000);
  group('66800000005', 'ok', DAY + 90000);
  const before = sent.length;
  await tasks.tasksTick(DAY + 120000);
  const v = tasks.taskById(t.id);
  assert.equal(v.state, 'taken');
  assert.equal(v.answer.by, 'Test Courier');
  assert.equal(sent.length, before + 1);
  assert.match(sent.at(-1).text, /Test Courier has already taken it/);
  await tasks.tasksTick(DAY + 130000);
  assert.equal(sent.length, before + 1, 'второй проход ничего не повторяет');
});

test('молчит: через 30 минут — запасному, ещё через 15 — красное; ответ запасного закрывает', async () => {
  wrote('66800000005', 'Hi', 'Jack Test');
  const t = await tasks.send({ card: 'v:6', title: 'Honda Forza 300 1005', to: { type: 'person', key: key('66800000002') }, channel: 'bot', text: 'Where is #1005?' }, BOSS, DAY);
  const before = sent.length;
  await tasks.tasksTick(DAY + 29 * 60000);
  assert.equal(sent.length, before);
  await tasks.tasksTick(DAY + 31 * 60000);
  assert.equal(sent.length, before + 1);
  assert.equal(sent.at(-1).to, '66800000005@s.whatsapp.net');
  assert.match(sent.at(-1).text, /did not reply[\s\S]*Where is #1005\?/);
  assert.equal(ev.eventByKey(`noanswer:${t.id}`) ?? null, null);
  await tasks.tasksTick(DAY + 47 * 60000);
  assert.equal(ev.eventByKey(`noanswer:${t.id}`).level, 'red');
  assert.ok(tasks.taskById(t.id).red);
  assert.equal(tasks.heardStaff({ phone: '66800000005', chatKey: 'wa:66800000005', channel: 'bot', text: 'At the office', name: 'Jack Test' }, DAY + 50 * 60000), true);
  assert.equal(tasks.taskById(t.id).answer.by, 'Jack Test');
  assert.equal(ev.eventByKey(`noanswer:${t.id}`) ?? null, null, 'красное погасло');
});

test('старый вопрос диспетчера с другой моделью запасному не уходит: снят, её предлагает только владелец; просьба самого клиента и свой вопрос — уходят', async () => {
  const { saveVehicle } = await import('../src/fleetStore.js');
  for (const [plate, brand, model] of [['7961', 'Yamaha', 'Tracer 9 GT'], ['7962', 'Ducati', 'Hypermotard 950']]) saveVehicle({ plate, type: 'motorcycle', brand, model, clientModel: `${brand} ${model}`, taxUntil: '2028-12-01', cascoUntil: '2028-12-01' }, BOSS.email);
  wrote('66800000005', 'Hi', 'Jack Test'); wrote('66800000003', 'ok', 'Test Manager');
  const AI = { email: 'ai-dispatcher', name: 'ИИ-диспетчер', role: 'admin', roleId: 'admin', perms: [] };
  const ask = (who, text) => tasks.send({ card: 'v:61', title: 'Yamaha Tracer 9 GT 7961', plate: '7961', to: { type: 'person', key: key('66800000003') }, channel: 'bot', text }, who, DAY);
  const offer = await ask(AI, "Please contact him and ask if he's OK with the Ducati Hypermotard 950 7962");
  const own = await ask(AI, 'The client asks to swap the Tracer 9 GT 7961 for the Ducati Hypermotard 950 7962. Where is it now?');
  const boss = await ask(BOSS, 'Please offer him the Ducati Hypermotard 950 7962');
  const before = sent.length;
  await tasks.tasksTick(DAY + 31 * 60000);
  const texts = sent.slice(before).map((s) => s.text).join('\n');
  assert.equal(sent.length, before + 2);
  assert.doesNotMatch(texts, /OK with/);
  assert.match(texts, /asks to swap/);
  assert.match(texts, /offer him/);
  assert.equal(db.raw.prepare('SELECT state FROM ap_tasks WHERE id = ?').get(offer.id).state, 'off');
  for (const t of [own, boss]) assert.ok(db.raw.prepare('SELECT passed_at FROM ap_tasks WHERE id = ?').get(t.id).passed_at);
  await tasks.tasksTick(DAY + 47 * 60000);
  assert.equal(ev.eventByKey(`noanswer:${offer.id}`) ?? null, null, 'и красного по снятому нет');
  for (const t of [own, boss]) tasks.closeTask(t.id, BOSS, 'off');
});

test('ночью не торопим и никого не дёргаем', async () => {
  const late = Date.parse('2027-03-10T13:50:00Z'); // 20:50
  const t = await tasks.send({ card: 'v:7', to: { type: 'person', key: key('66800000002') }, channel: 'bot', text: 'Is #1006 clean?' }, BOSS, late);
  const before = sent.length;
  await tasks.tasksTick(late + 3 * 3600000);
  await tasks.tasksTick(Date.parse('2027-03-11T01:20:00Z')); // 08:20
  assert.equal(sent.length, before);
  await tasks.tasksTick(Date.parse('2027-03-11T01:31:00Z')); // 08:31
  assert.equal(sent.length, before + 1);
  tasks.closeTask(t.id, BOSS, 'off');
});

test('нет связи — честная ошибка, ничего не записано', async () => {
  connected = false;
  const count = () => db.raw.prepare('SELECT COUNT(*) n FROM ap_tasks').get().n;
  const was = count();
  await assert.rejects(tasks.send({ card: 'v:8', to: { type: 'person', key: key('66800000002') }, channel: 'bot', text: 'Hello?' }, BOSS, DAY), code('no_link'));
  await assert.rejects(tasks.send({ card: 'v:8', to: { type: 'group' }, channel: 'group', text: 'Hello?' }, BOSS, DAY), code('no_link'));
  assert.equal(count(), was);
  connected = true;
});

test('у спрошенного выходной: срочный вопрос диспетчера сразу запасному, несрочный ждёт; запасной тоже отдыхает — красное', async () => {
  const AI = { email: 'ai-dispatcher', name: 'ИИ-диспетчер', role: 'admin', roleId: 'admin', perms: [] };
  const ask = (level, text) => tasks.send({ card: 'v:71', title: 'Honda Forza 300 1071', to: { type: 'person', key: key('66800000008') }, channel: 'bot', text }, AI, DAY).then((t) => {
    const e = ev.openEvent({ module: 'alerts', kind: 'repair', key: `off:${t.id}`, level, title: 'Тест' });
    db.raw.prepare("INSERT INTO disp_cases (at, event_id, event_key, kind, title, state, risk, trust, option, decision, by, steps, task_id) VALUES (?, ?, ?, 'repair', 'Тест', 'done', 'small', 'ask_staff', '{}', 'спросить', 'rule', '[]', ?)").run(new Date(DAY).toISOString(), e.id, e.key, t.id);
    return t.id;
  });
  add('Test Mechanic', 'service', '66800000008');
  wrote('66800000008', 'ok', 'Test Mechanic'); wrote('66800000005', 'Hi', 'Jack Test');
  db.raw.exec("UPDATE ap_tasks SET state = 'off' WHERE state = 'wait'");
  const hot = await ask('red', 'Where is #1071 now?'), cold = await ask('yellow', 'Is the repair of #1071 finished?');
  work('66800000078', 'All mechanics off today', 'we', new Date(DAY - 1800000).toISOString());
  const row = (id) => db.raw.prepare('SELECT * FROM ap_tasks WHERE id = ?').get(id);
  db.raw.prepare("UPDATE bot_messages SET at = ? WHERE who = 'client'").run(new Date(DAY - 7200000).toISOString());
  db.raw.prepare("UPDATE wp_messages SET at = ? WHERE who = 'them'").run(new Date(DAY - 7200000).toISOString());
  db.raw.exec('DELETE FROM wa_messages');
  await tasks.tasksTick(DAY + 60000);
  assert.ok(row(hot).passed_at, 'полчаса не ждём');
  assert.equal(row(cold).passed_at, null);
  await tasks.tasksTick(DAY + 3 * 3600000);
  assert.equal(row(cold).passed_at, null);
  assert.equal(row(cold).red_at, null, 'красного по несрочному нет');
  const late = await ask('red', 'Is #1071 back?');
  work('66800000078', 'Jack off today', 'we', new Date(DAY - 1700000).toISOString());
  await tasks.tasksTick(DAY + 60000);
  assert.equal(row(late).passed_at, null);
  assert.ok(row(late).red_at, 'спросить некого — сразу на пульт');
});
