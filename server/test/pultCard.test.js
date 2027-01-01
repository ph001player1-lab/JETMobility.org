// 🎯 Карточка на пульте (решение владельца 01.01.2027): нажал — факты, предложение, кого спросить и что сделать. Действие
// проверяет код, его можно вернуть, клиенту пишем только в его переписку. Данные выдуманные; даты — от текущего дня.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/staffPortal.js');
const access = await import('../src/access.js');
const { saveVehicle, getVehicle } = await import('../src/fleetStore.js');
const { addStatusEvent, getEvent } = await import('../src/vehicleStatus.js');
const { getFleet, portalSnapshotNow } = await import('../src/fleet.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { logClientIn, messagesOf } = await import('../src/botChats.js');
const { setLink } = await import('../src/apRegistry.js');
const { bangkokDay } = await import('../src/util.js');
const tasks = await import('../src/apTasks.js');
const staffSay = await import('../src/apStaff.js');
const pult = await import('../src/pult.js');
const acts = await import('../src/pultActs.js');
const card = await import('../src/pultCard.js');
const texts = await import('../src/pultTexts.js');
const ev = await import('../src/apEvents.js');
const { alertsTick } = await import('../src/apAlerts.js');
const { couriersNow, swapOf } = await import('../src/pultFacts.js');

const BOSS = { id: 1, email: 'owner@example.com', name: 'Owner Test', role: 'admin', roleId: 'owner', perms: [] };
const add = (name, roleId, whatsapp) => access.saveStaff({ name, email: `${name.toLowerCase().replace(/\W+/g, '')}@example.com`, roleId, whatsapp, active: true }, 'test', { isAdminEmail: () => false });
add('Owner Test', 'owner', '66800000001');
add('Test Courier', 'courier', '66800000002');
add('Test Mechanic', 'service', '66800000003');

const DAY = 86400000;
const today = bangkokDay(Date.now());
const day = (o) => bangkokDay(Date.parse(`${today}T12:00:00+07:00`) + o * DAY);
const sent = [], group = [];
setLink(() => ({ connected: true, group: '120363000000000009@g.us', me: '66800000099' }));
tasks.setClientSend(async (c, text) => { sent.push({ to: c.address, text }); return `OUT${sent.length}`; });
staffSay.setStaffSend(async (to, text) => { sent.push({ to, text, staff: true }); return `OUT${sent.length}`; });
acts.setGroupPost(async (text) => { group.push(text); return { status: 'sent' }; });

const unit = (plate, model = 'ADV 350') => saveVehicle({ plate, type: 'scooter', brand: 'Honda', model, clientModel: `Honda ${model}` }, BOSS.email);
const A = unit('2701'), B = unit('2702'), C = unit('2703', 'X-ADV 750');
const book = (v, from, to, name, phone) => addStatusEvent(v, { kind: 'reserve', from: day(from), to: day(to), clientName: name, clientPhone: phone }, BOSS);
const first = book(A, 2, 6, 'Anna Test', '+66 80 000 0011');
book(A, 4, 9, 'Boris Test', '+7 900 000-00-12');
book(C, 1, 3, 'Carl Test', '+66 80 000 0013');
_setWsSnapshot({ updatedAt: new Date().toISOString(), windowFrom: new Date(Date.now() - 20 * DAY).toISOString(), windowTo: new Date(Date.now() + 30 * DAY).toISOString(), cars: [] });
const wrote = (phone, text, name) => logClientIn({ channel: 'whatsapp', key: `wa:${phone}`, address: `${phone}@s.whatsapp.net`, phone, text, name });
wrote('66800000011', 'Hello, I want the scooter', 'Anna Test');
wrote('66800000002', 'ok boss', 'Test Courier');

const fresh = async () => { await acts.freshen(); await getFleet(); pult.dropPultCache(); };
const look = async (ref) => { await fresh(); return card.cardOf(ref, BOSS); };
/** Запрос к карточке, как с экрана */
async function post(body, staff = BOSS) {
  await fresh();
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  req.headers = { 'content-type': 'application/json' };
  let out = '';
  const res = { statusCode: 0, writeHead(s) { this.statusCode = s; return this; }, setHeader() {}, end(x) { out += x || ''; } };
  await card.pultCardDoRoute(staff, req, res);
  return JSON.parse(out);
}
const act = (c, re) => c.acts.find((a) => re.test(a.label));
const code = (c) => (e) => e.code === c || e.message === c;

test('два клиента на одни дни: оба с деньгами и каналом, предложение — свободная такая же', async () => {
  const c = card.cardView(await look({ v: A.id, d: 'clash' }));
  assert.equal(c.kind, 'clash');
  assert.deepEqual(c.clients.map((p) => [p.name, p.paid]), [['Anna Test', 'без предоплаты'], ['Boris Test', 'без предоплаты']]);
  assert.equal(c.clients[0].way, 'WhatsApp бота');
  assert.equal(c.clients[1].way, 'нам не писал', 'клиенту, который не писал, с пульта не напишем');
  assert.match(c.clients[0].how, /внесли в портале, Owner Test/);
  assert.match(c.facts.find((f) => f[0] === 'Свободна такая же')[1], /Honda ADV 350 2702/);
  assert.match(c.advice, /Предоплаты нет у обоих/);
  assert.equal(JSON.stringify(c).includes('run'), false);
  assert.equal(/\+66 80 000|900 000/.test(JSON.stringify(c)), false, 'телефонов в ответе нет');
  // Клиенту из России — по-русски, остальным — по-английски; сотруднику не показываем служебное
  assert.deepEqual(c.ask.slice(0, 2).map((t) => [t.type, t.lang, t.best]), [['client', 'en', 'bot'], ['client', 'ru', null]]);
  assert.ok(c.ask.at(-1).type === 'group' && /\n\n/.test(c.ask.at(-1).texts[0].out), 'в группу — двумя языками');
});

test('вопрос клиенту уходит готовым переводом, ответ «нет» меняет предложение: снять бронь', async () => {
  let c = await look({ v: A.id, d: 'clash' });
  const q = c.ask[0].texts.find((t) => t.key === 'will_take');
  await post({ ref: { v: A.id, d: 'clash' }, ask: { to: 'client:0', channel: 'bot', text: q.ru } });
  assert.equal(sent.at(-1).text, q.out);
  assert.match(sent.at(-1).text, /^Hello! Could you please confirm: are you taking the Honda ADV 350 2701 on /);
  await assert.rejects(post({ ref: { v: A.id, d: 'clash' }, ask: { to: 'client:1', channel: 'bot', text: 'Привет' } }), code('channel_closed'));
  await new Promise((r) => { setTimeout(r, 5); });
  wrote('66800000011', 'No', 'Anna Test');
  await tasks.tasksTick();
  c = await look({ v: A.id, d: 'clash' });
  assert.equal(c.asked.at(-1).answer.text, 'No');
  assert.match(c.advice, /Anna Test: бронь не нужна/);
  assert.match(c.acts[0].label, /^Снять бронь: Anna Test/);
  assert.equal(c.acts[0].tone, 'go');
});

test('перенос: только на свободную, группа узнаёт, клиенту — сообщение, всё можно вернуть', async () => {
  const c = await look({ v: A.id, d: 'clash' });
  const m = act(c, /Перенести на .*: Anna/);
  assert.deepEqual(m.fields[0].options.map((x) => x[0]), ['2702'], 'та же модель и свободна все дни');
  const before = sent.length;
  const r = await post({ ref: { v: A.id, d: 'clash' }, act: m.id, values: { plate: '2702' }, tell: true });
  assert.equal(r.told, true);
  assert.match(sent.at(-1).text, /we will give you the Honda ADV 350 2702 instead of the Honda ADV 350 2701/);
  assert.equal(sent.length, before + 1);
  assert.match(group.at(-1), /^Booking changed\nHonda ADV 350 #2701 → Honda ADV 350 #2702/);
  const plates = (plate) => portalSnapshotNow().cars.find((x) => x.plate === plate).plan.length;
  await fresh();
  assert.deepEqual([plates('2701'), plates('2702')], [1, 1]);
  assert.notEqual(r.card.kind, 'clash', 'пересечения больше нет');
  const done = r.card.done[0];
  assert.ok(done.undo);
  const back = await post({ ref: { v: A.id }, undo: done.id });
  assert.equal(back.undone, true);
  await fresh();
  assert.deepEqual([plates('2701'), plates('2702')], [2, 0]);
  await assert.rejects(post({ ref: { v: A.id }, undo: done.id }), code('gone'), 'второй раз вернуть нельзя');
});

test('технику заняли, пока карточка была открыта: перенос не пройдёт', async () => {
  const c = await look({ v: A.id, d: 'clash' });
  const m = act(c, /Перенести на .*: Anna/);
  const x = book(B, 3, 5, 'Dina Test', '+66 80 000 0014');
  await fresh();
  await assert.rejects(acts.runAct({ key: `v:${A.id}`, plate: '2701' }, m, { plate: '2702' }, BOSS), code('busy'));
  const { undoEvent } = await import('../src/vehicleStatus.js');
  undoEvent(x.id, BOSS);
});

test('даты брони: занятые дни код не пропустит, свободные — меняет и возвращает', async () => {
  const c = await look({ v: A.id, d: 'clash' });
  const d = act(c, /Поменять даты: Anna/);
  await assert.rejects(post({ ref: { v: A.id, d: 'clash' }, act: d.id, values: { from: day(3), to: day(5) } }), code('busy'));
  await assert.rejects(post({ ref: { v: A.id, d: 'clash' }, act: d.id, values: { from: day(5), to: day(3) } }), code('bad_dates'));
  const r = await post({ ref: { v: A.id, d: 'clash' }, act: d.id, values: { from: day(1), to: day(3) }, tell: true });
  assert.equal(getEvent(first.id).date_from, day(1));
  assert.equal(sent.at(-1).text.includes('{'), false, 'даты подставлены');
  await post({ ref: { v: A.id }, undo: r.card.done[0].id });
  assert.equal(getEvent(first.id).date_from, day(2));
});

test('две брони с одного дня: снимается именно та, чью кнопку нажали', async () => {
  const D = unit('2704', 'Forza 300');
  const one = book(D, 2, 5, 'Fedor Test', '+66 80 000 0021');
  const two = book(D, 2, 4, 'Grace Test', '+66 80 000 0022');
  const c = await look({ v: D.id, d: 'clash' });
  const x = act(c, /Снять бронь: Grace/);
  await post({ ref: { v: D.id, d: 'clash' }, act: x.id, values: { code: 'ours' } });
  await fresh();
  const left = portalSnapshotNow().cars.find((v) => v.plate === '2704').plan;
  assert.deepEqual(left.map((p) => p.client?.name), ['Fedor Test']);
  assert.ok(one.id !== two.id);
});

test('снять бронь: причина, отчёт в группу, возврат одной кнопкой', async () => {
  const c = await look({ v: A.id, d: 'clash' });
  const x = act(c, /Снять бронь: Boris/);
  assert.equal(x.text, null, 'клиент нам не писал — сообщения ему нет');
  const r = await post({ ref: { v: A.id, d: 'clash' }, act: x.id, values: { code: 'ours' }, tell: true });
  assert.equal(r.told, null);
  await fresh();
  assert.equal(portalSnapshotNow().cars.find((v) => v.plate === '2701').plan.length, 1);
  await post({ ref: { v: A.id }, undo: r.card.done[0].id });
  await fresh();
  assert.equal(portalSnapshotNow().cars.find((v) => v.plate === '2701').plan.length, 2);
});

test('выдача завтра: факты, курьер одной кнопкой, задание уходит лично', async () => {
  const c = card.cardView(await look({ v: C.id, d: 'out', o: 1 }));
  assert.equal(c.kind, 'out');
  assert.deepEqual(c.facts.find((f) => f[0] === 'Выдача'), ['Выдача', 'завтра', '']);
  const courier = c.ask.find((t) => t.name === 'Test Courier');
  assert.equal(courier.best, 'bot');
  const q = courier.texts.find((t) => t.key === 'deliver');
  const r = await post({ ref: { v: C.id, d: 'out', o: 1 }, ask: { to: courier.id, channel: 'bot', text: q.ru } });
  assert.equal(r.card.asked.at(-1).kind, 'task');
  assert.match(sent.at(-1).text, /Please deliver Honda X-ADV 750 2703 to the client tomorrow/);
  assert.equal(messagesOf('wa:66800000013', 5).length, 0);
});

test('ремонт до даты и «уже на ходу»: статус, карточка техники, возврат', async () => {
  const c = await look({ v: B.id });
  const fix = act(c, /Поставить в ремонт/);
  await assert.rejects(post({ ref: { v: B.id }, act: fix.id, values: { to: day(-2) } }), code('bad_dates'));
  const r = await post({ ref: { v: B.id }, act: fix.id, values: { to: day(2), note: 'brakes' } });
  assert.equal(getVehicle(B.id).repair, 'in_repair');
  assert.equal(r.card.kind, 'svc');
  const back = await post({ ref: { v: B.id }, undo: r.card.done[0].id });
  assert.equal(getVehicle(B.id).repair, 'ok');
  assert.equal(back.card.kind, 'park');
});

test('налог: новый срок убирает тревогу с пульта сразу; вернуть можно', async () => {
  saveVehicle({ ...getVehicle(B.id), taxUntil: day(-5) }, BOSS.email);
  await fresh();
  await alertsTick();
  assert.ok(ev.liveEvents().some((e) => e.kind === 'tax' && e.plate === '2702'));
  const c = await look({ v: B.id, d: 'doc' });
  const t = act(c, /новый срок/);
  assert.equal(t.fields[0].value, day(-5).replace(/^\d{4}/, (y) => String(Number(y) + 1)));
  const r = await post({ ref: { v: B.id, d: 'doc' }, act: t.id });
  assert.equal(ev.liveEvents().some((e) => e.kind === 'tax' && e.plate === '2702'), false);
  await post({ ref: { v: B.id }, undo: r.card.done[0].id });
  assert.equal(getVehicle(B.id).taxUntil, day(-5));
});

test('переписка: «Ответ не нужен» убирает обещание; курьер: отметка смены на сегодня', async () => {
  const c = await look({ chat: 'wa:66800000011' });
  assert.equal(c.kind, 'chat');
  assert.ok(act(c, /Отвечу сам/).go.chat);
  const courier = access.activeStaff().find((s) => s.name === 'Test Courier');
  const on = async () => (await couriersNow([], Date.now())).people.find((p) => p.id === courier.id).shift;
  const was = await on();
  const r = await post({ ref: { person: courier.id }, act: 'shift' });
  assert.equal(await on(), !was);
  await post({ ref: { person: courier.id }, undo: r.card.done[0].id });
  assert.equal(await on(), was);
});

test('красный самолётик: на эти дни двое — сразу оба клиента; обычный — только выдача', async () => {
  const v = unit('2705', 'Forza 300');
  book(v, 2, 6, 'Dora Test', '+66 80 000 0014');
  book(v, 4, 9, 'Egor Test', '+66 80 000 0015');
  const red = await look({ v: v.id, d: 'out', o: '4' });
  assert.equal(red.kind, 'clash');
  assert.deepEqual(red.clients.map((p) => p.name), ['Dora Test', 'Egor Test']);
  const plain = await look({ v: v.id, d: 'out', o: '2' });
  assert.equal(plain.kind, 'out');
  assert.deepEqual(plain.clients.map((p) => p.name), ['Dora Test']);
});

test('«Дать задание»: техника по желанию, пустое место в тексте не уходит, всем курьерам — в группу с @', async () => {
  assert.equal((await look({ give: '1' })).ask.some((t) => t.id === 'couriers'), false, 'курьер один — пишем ему лично');
  add('Second Courier', 'courier', '66800000004');
  let c = card.cardView(await look({ give: '1' }));
  assert.equal(c.kind, 'give');
  assert.equal(c.clients.length, 0);
  const courier = c.ask.find((t) => t.name === 'Test Courier');
  const box = courier.texts.find((t) => t.key === 'topbox');
  assert.match(box.ru, /^____: есть ли кофр/);
  await assert.rejects(post({ ref: { give: 1 }, ask: { to: courier.id, channel: 'bot', text: box.ru } }), code('fill_blank'));
  c = card.cardView(await look({ give: '1', v: B.id }));
  const all = c.ask.find((t) => t.id === 'couriers');
  const drive = all.texts.find((t) => t.key === 'deliver');
  assert.match(drive.ru, /2702/);
  const n = sent.length;
  const r = await post({ ref: { give: 1, v: B.id }, ask: { to: 'couriers', channel: 'group', text: drive.ru, task: true } });
  assert.equal(sent.length, n + 1);
  const t = r.card.asked.at(-1);
  assert.equal(t.kind, 'task');
  // Задание видно в списке на пульте и открывается той же карточкой
  const listed = tasks.tasksNow(Date.now()).find((x) => x.id === t.id);
  assert.equal(listed.card, 'give');
  assert.equal(card.cardView(await look({ card: 'give' })).asked.at(-1).id, t.id);
  await post({ ref: { give: 1 }, close: t.id });
  assert.equal(tasks.tasksNow(Date.now()).find((x) => x.id === t.id)?.open ?? false, false);
});

test('карточка по ключу и «нет ответа»: открывается то, о чём спрашивали', async () => {
  assert.equal((await look({ card: `v:${B.id}` })).vehicleId, B.id);
  assert.equal((await look({ card: 'c:wa:66800000011' })).kind, 'chat');
  const e = ev.openEvent({ module: 'base', kind: 'noanswer', level: 'red', key: 'noanswer:test', title: 'Нет ответа: Test Courier', text: 'Ждём 46 мин.', data: { taskId: 999, card: `v:${B.id}`, acts: [{ act: 'taskoff', value: '1', label: 'Больше не ждать' }] } });
  const c = await look({ e: e.id });
  assert.equal(c.vehicleId, B.id);
  assert.ok(act(c, /Больше не ждать/));
  ev.closeEvent('noanswer:test', { answer: 'тест' });
});

test('запасной выбирается на пульте; «никого» — тоже выбор', async () => {
  const key = tasks.roster(Date.now()).find((p) => p.name === 'Test Mechanic').key;
  assert.equal((await post({ backup: key })).ok, true);
  assert.equal(tasks.backupPerson().key, key);
  await post({ backup: 'none' });
  assert.equal(tasks.backupPerson(), null);
  await post({ backup: '' });
});

test('вернули перенос после сообщения клиенту: портал напоминает написать снова', async () => {
  const v = unit('2706', 'PCX'), w = unit('2707', 'PCX');
  wrote('66800000016', 'Hi', 'Fred Test');
  book(v, 12, 15, 'Fred Test', '+66 80 000 0016');
  book(v, 14, 18, 'Gleb Test', '+66 80 000 0017');
  const c = await look({ v: v.id, d: 'clash' });
  const move = c.acts.find((a) => /Перенести/.test(a.label) && /Fred/.test(a.label));
  const r = await post({ ref: { v: v.id, d: 'clash' }, act: move.id, values: { to: String(w.id) }, tell: true });
  assert.equal(r.told, true);
  const back = await post({ ref: { v: v.id }, undo: r.card.done[0].id });
  assert.equal(back.warned, true);
  // Без сообщения клиенту напоминать не о чем
  const fix = act(await look({ v: w.id }), /Поставить в ремонт/);
  const only = await post({ ref: { v: w.id }, act: fix.id, values: { to: day(1) } });
  assert.equal((await post({ ref: { v: w.id }, undo: only.card.done[0].id })).warned, false);
});

test('фразы с именами, датами и суммами экран переводит по шаблону', async () => {
  const c = card.cardView(await look({ v: A.id, d: 'clash' }));
  const s = c.acts.find((a) => /^(Снять бронь|Перенести на)/.test(a.label)).label;
  assert.match(c.phrases[s][0], /^(Снять бронь: \{0\}|Перенести на \{0\}: \{1\})$/);
  const back = (x) => (c.phrases[x] ? c.phrases[x][0].replace(/\{(\d+)\}/g, (m, i) => back(c.phrases[x][1][i])) : x);
  for (const x of Object.keys(c.phrases)) assert.equal(back(x), x, 'шаблон с подстановками даёт ту же строку');
});

test('карточка — только владельцу и админу', async () => {
  await assert.rejects(post({ ref: { v: A.id }, act: 'parking' }, { email: 'm@example.com', roleId: 'manager', perms: [] }), (e) => e.status === 403);
});

test('тексты: на каждом языке, без пустых мест и русских слов в чужом языке', () => {
  const vars = { car: 'Honda ADV 350 2701', name: 'Клиент …123', o: 5, to: 'Honda ADV 350 2702', at: '' };
  for (const key of ['will_take', 'when_take', 'prepay', 'got_it', 'when_return', 'extend', 'late', 'sorry', 'trouble', 'other_model', 'moved', 'dropped', 'cancelled']) {
    for (const lang of ['ru', 'en', 'th', 'zh']) {
      const t = texts.forClient(key, vars, lang, today);
      assert.equal(/[{}]/.test(t.out + t.ru), false, `${key} ${lang}`);
      if (lang !== 'ru') assert.equal(/[а-яё]/i.test(t.out), false, `${key} ${lang}: ${t.out}`);
    }
  }
  for (const key of ['ready', 'deliver', 'collect', 'who_booked', 'said_when', 'returned', 'issued', 'where', 'topbox', 'repair', 'service', 'tax_paid', 'tax_do', 'here', 'answer_client', 'help', 'free_now']) {
    for (const lang of ['en', 'th', 'group']) assert.equal(/[а-яё{}]/i.test(texts.forStaff(key, vars, lang, today).out), false, `${key} ${lang}`);
  }
});

/* ---- Замена внутри аренды (решение владельца 01.01.2027, авиационная система) ---- */

test('замена посреди аренды узнаётся по отчёту или по номеру клиента; чужая бронь — нет', () => {
  const r = (a, b, phone, ref) => ({ k: 'r', a, b, client: { phone }, ref });
  const b = (a, c, phone, ref) => ({ k: 'b', a, b: c, client: { phone }, ref });
  const from = { id: 1, plate: '2711', model: 'Honda ADV 350', segs: [r(-2, 0, '+66 80 000 0041', 'group:R1')] };
  const same = b(0, 4, '', 'group:R1'), phone = b(1, 4, '66800000041', 'portal:9'), other = b(0, 4, '+66 80 000 0042', 'portal:10'), later = b(6, 9, '+66 80 000 0041', 'portal:11');
  const to = { id: 2, plate: '2712', model: 'Yamaha XMAX', segs: [same, phone, other, later] };
  const rows = [from, to];
  assert.deepEqual([swapOf(rows, to, same)?.same, swapOf(rows, to, phone)?.same, swapOf(rows, to, other), swapOf(rows, to, later)], [true, false, null, null]);
});

test('клиент катается и ждёт замену, на последний день та же техника у другого: бронь катающегося не снимаем', async () => {
  const E = unit('2713', 'ADV 350'), F = unit('2714', 'Forza 300');
  addStatusEvent(E, { kind: 'rent', from: day(-2), to: day(0), clientName: 'Dan Test', clientPhone: '+66 80 000 0043' }, BOSS);
  book(F, 0, 4, 'Dan Test', '+66 80 000 0043');
  book(F, 3, 9, 'Vera Test', '+66 80 000 0044');
  const c = await look({ v: F.id, d: 'clash' });
  const v = card.cardView(c);
  assert.equal(c.kind, 'clash');
  assert.match(v.clients.find((p) => p.name === 'Dan Test').paid, /продолжает аренду .*2713/);
  assert.equal(v.clients.find((p) => p.name === 'Dan Test').tone, 'ok');
  assert.match(String(v.advice), /У брони \(Vera Test\) предоплаты нет, второй клиент уже катается/);
  assert.equal(act(c, /Снять бронь: Dan Test/), undefined, 'кнопки «снять» у катающегося нет');
  assert.ok(act(c, /Снять бронь: Vera Test/));
});
