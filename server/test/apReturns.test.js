// ↩️ Привезёт клиент технику или забираем (модуль «Курьеры»): спрашиваем в том же вечернем напоминании, ответ читает код, из
// «заберите в 12 из отеля» получается задание курьеру; не знает никто — жёлтая строка на пульте. Данные выдуманные.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-03-10T18:30:00+07:00') });
const atTime = (iso) => mock.timers.setTime(Date.parse(iso));
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateStatuses, addStatusEvent } = await import('../src/vehicleStatus.js');
const fleet = await import('../src/fleet.js');
const { fleetNow, forgetFleetNow } = await import('../src/gameDesk.js');
const { fleetRows, couriersNow } = await import('../src/pultFacts.js');
const { setModule } = await import('../src/autopilot.js');
const { setLink } = await import('../src/apRegistry.js');
await import('../src/apCouriers.js');
const r = await import('../src/apReturns.js');
const plans = await import('../src/returnPlan.js');
const chats = await import('../src/botChats.js');
const alerts = await import('../src/apAlerts.js');
const cards = await import('../src/pultCard.js');
const pult = await import('../src/pult.js');
const { storeMessage } = await import('../src/journal/journal.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { t } = await import('../src/i18n.js');
const { at: apText } = await import('../src/apTexts.js');
const { bangkokDay, addDaysIso } = await import('../src/util.js');

const BOSS = { id: 1, email: 'owner@example.com', name: 'Owner Test', role: 'owner', roleId: 'owner', perms: [] };
setLink(() => ({ connected: true, group: '1@g.us', me: '66800000099' }));
_setWsSnapshot({ updatedAt: new Date().toISOString(), windowFrom: '2027-02-01T00:00:00Z', windowTo: '2027-06-01T00:00:00Z', cars: [] });
const day = (o) => addDaysIso(bangkokDay(Date.now()), o);
const fresh = () => { invalidateStatuses(); fleet.invalidateFleet(); forgetFleetNow(); pult.dropPultCache(); };
let n = 0;
/** Клиент, который сам писал боту, и его аренда до завтра; вечером ему ушёл вопрос */
function rented(plate, { lang = 'ru', wrote = true } = {}) {
  const v = saveVehicle({ plate, type: 'scooter', brand: 'Test', model: `Scoot ${plate}`, clientModel: `Test Scoot ${plate}` }, BOSS.email);
  const phone = `6680001${plate}`, key = `wa:${phone}`;
  addStatusEvent(v, { kind: 'rent', from: day(-3), to: day(1), clientName: 'Client Test', clientPhone: `+${phone}` }, BOSS, Date.now());
  if (wrote) { chats.logClientIn({ channel: 'whatsapp', key, address: `${phone}@s.whatsapp.net`, name: 'Client Test', phone, text: 'hi' }); db.setChatLanguage(key, lang); }
  fresh();
  return { v, plate, phone, key, r: { ref: `x${n += 1}`, kind: 'return', day: day(1), plate, chatKey: key, what: `Test Scoot ${plate}` } };
}
const asked = (x) => { chats.logOut({ key: x.key, text: 'q', who: 'bot', auto: 'return' }); r.returnAsked(x.r); };
const chatOf = (x, out) => ({ key: x.key, ui: { send: async (s) => { out.push(s); chats.logOut({ key: x.key, text: s, who: 'bot' }); } } });
const answer = async (x, text) => { const out = []; const taken = await r.returnReply(chatOf(x, out), text); return { taken, out, plan: plans.planOf(x.plate, day(1)) }; };

test('ответ читает код: русский, английский, тайский, китайский, опечатки', () => {
  for (const [s, how] of [
    ['Привезу сам', 'office'], ['превезу к 15', 'office'], ['сами приедем в офис', 'office'], ["I'll bring it to the office", 'office'], ['We will return it at 2pm', 'office'], ['No need', 'office'], ['no need to pick up', 'office'], ['จะเอาไปคืนที่ร้าน', 'office'], ['我自己送回', 'office'],
    ['Заберите в 12 из отеля', 'pickup'], ['забирите пожалуйста', 'pickup'], ['Можно забрать у нас?', 'pickup'], ['Приезжайте к 11', 'pickup'], ['pick up please', 'pickup'], ['Can you collect it at 11am from Blue Hotel', 'pickup'], ['มารับได้ไหม', 'pickup'], ['请来取', 'pickup'],
    ['Хотим продлить на 2 дня', 'extend'], ['продлим до субботы', 'extend'], ['can we extend', 'extend'], ['one more day please', 'extend'], ['เช่าต่อ', 'extend'],
    ['ok', 'bare'], ['Хорошо, спасибо', 'bare'], ['👍', 'bare'], ['В офис не поедем, заберите', 'both'], ['А сколько стоит ещё один байк?', null], ['Давайте завтра поменяем байк', null]
  ]) assert.equal(r.readHow(s), how, s);
});

test('место и время из ответа; служебные слова — не место', () => {
  const at = (s) => { const x = r.readWhere(s); return [x.time || null, x.place]; };
  assert.deepEqual(at('Заберите в 12:30 из Blue Hotel'), ['12:30', 'Blue Hotel']);
  assert.equal(r.readWhere('pick up at 11am from Blue Hotel please').time, '11:00');
  assert.match(r.readWhere('pick up at 11am from Blue Hotel please').place, /Blue Hotel/);
  assert.deepEqual(at('Можно забрать у нас, пожалуйста?'), [null, '']);
  assert.match(r.readWhere('https://maps.app.goo.gl/abc123').place, /maps\.app\.goo\.gl\/abc123/);
  assert.equal(r.readWhere('там же в 13:00').same, true);
  assert.equal(r.readWhere('там же в 13:00').place, '');
});

test('модуль выключен — прежнее напоминание без вопроса', async () => {
  const x = rented('8801');
  assert.equal(await r.returnQuestion(x.r), null);
  setModule('couriers', true, BOSS);
  const q = await r.returnQuestion(x.r);
  assert.ok(q.hour && q.fee > 0);
  for (const lang of ['ru', 'en', 'th', 'zh']) assert.doesNotMatch(t(lang, 'remind_return_how', { date: 'D', what: 'W', ...q }), /[{}]|undefined/);
  for (const lang of ['ru', 'en', 'th', 'zh']) for (const k of ['ret_office', 'ret_pickup', 'ret_where', 'ret_place', 'ret_time', 'ret_which']) assert.doesNotMatch(apText(lang, k, { what: 'W', date: 'D', hour: 'H', fee: 1, time: 'T', place: 'P' }), /[{}]|undefined/, `${lang} ${k}`);
});

test('«заберите в 12:30 из отеля» — ответ клиенту, план и задание курьеру', async () => {
  const x = rented('8802');
  asked(x);
  assert.equal(await r.returnQuestion(x.r), null, 'второй раз не спрашиваем');
  const { taken, out, plan } = await answer(x, 'Заберите в 12:30 из Blue Hotel');
  assert.equal(taken, true);
  assert.deepEqual([plan.state, plan.time, plan.place, plan.fee], ['pickup', '12:30', 'Blue Hotel', 500]);
  assert.match(out[0], /12:30/); assert.match(out[0], /Blue Hotel/); assert.match(out[0], /500/);
  fresh();
  const task = (await couriersNow(await fleetNow(), Date.now())).tasks.find((y) => y.plate === '8802');
  assert.deepEqual([task.task, task.day, task.time, task.location, task.nobody], ['pickup', 1, '12:30', 'Blue Hotel', true]);
  assert.equal((await answer(x, 'Спасибо!')).taken, false, 'дальше обычный разговор');
});

test('не хватает места или времени — один вопрос, потом ответ складывается', async () => {
  const x = rented('8803', { lang: 'en' });
  asked(x);
  const a = await answer(x, 'Pick up please');
  assert.deepEqual([a.taken, a.plan.state], [true, 'where']);
  const b = await answer(x, 'Green Villa 12, Rawai');
  assert.equal(b.taken, true, JSON.stringify(b.plan));
  assert.equal(b.plan.state, 'where');
  assert.match(b.out[0], /What time/);
  const c = await answer(x, '11am');
  assert.deepEqual([c.plan.state, c.plan.time], ['pickup', '11:00']);
  assert.match(c.plan.place, /Green Villa 12/);
});

test('за пределами Пхукета не забираем: говорим сразу, ждём адрес на Пхукете или офис', async () => {
  const x = rented('8821');
  asked(x);
  const a = await answer(x, 'Заберите в 14:00 с Самуи, отель Test Hotel');
  assert.deepEqual([a.taken, a.plan.state, a.plan.place || null], [true, 'where', null]);
  assert.match(a.out[0], /только на Пхукете/);
  const b = await answer(x, 'Тогда Test Villa 5, Раваи, в 15:00');
  assert.deepEqual([b.plan.state, b.plan.time], ['pickup', '15:00']);
  assert.match(b.plan.place, /Test Villa 5/);
});

test('«там же» — куда привозили; привезёт сам; продлить — ведёт обычный бот; «ок» — переспросили один раз', async () => {
  const x = rented('8804');
  storeMessage({ id: 'RT1', source: 'live', ts: new Date(Date.now() - 3 * 864e5).toISOString(), author: '66800000003', authorName: 'Jay', text: `Rented\nTest Scoot 8804 #8804\n\nFrom: 07.03.27\nTo: 11.03.27\n\nRent: 3,000 thb\nDeposit: 2,000 thb\n\nTime: 11am\nLocation: Old Place Resort\n\nContact\n+66 80 001 8804`, mediaCount: 0 });
  fresh();
  asked(x);
  const a = await answer(x, 'Заберите там же в 13:00');
  assert.deepEqual([a.plan.state, a.plan.time, a.plan.place], ['pickup', '13:00', 'Old Place Resort']);
  const y = rented('8805');
  asked(y);
  const b = await answer(y, 'привезу сам');
  assert.deepEqual([b.taken, b.plan.state], [true, 'office']);
  const z = rented('8806');
  asked(z);
  const c = await answer(z, 'хотим продлить на 3 дня');
  assert.deepEqual([c.taken, c.plan.state, c.out.length], [false, 'extend', 0]);
  const w = rented('8807');
  asked(w);
  const d = await answer(w, 'ок');
  assert.equal(d.taken, true);
  assert.match(d.out[0], /привезёте|забрать/);
  assert.equal((await answer(w, 'ок')).taken, false, 'второй раз не переспрашиваем');
  assert.equal((await answer(w, 'сам привезу')).plan.state, 'office');
});

test('встречный вопрос, приветствие, «узнаю и напишу» — не адрес: отвечает обычный бот, а мы ждём место дальше', async () => {
  const x = rented('8811');
  asked(x);
  assert.equal((await answer(x, 'заберите пожалуйста')).plan.state, 'where');
  for (const s of ['А шлем можно оставить?', 'Сколько это стоит', 'Добрый день', 'Сейчас узнаю и напишу', 'спасибо', 'Do you have a smaller helmet?', "I'll let you know later", 'а депозит вернёте долларами']) {
    const r1 = await answer(x, s);
    assert.deepEqual([r1.taken, r1.plan.state, r1.plan.place || null], [false, 'where', null], s);
  }
  const b = await answer(x, 'Blue Hotel, в 12');
  assert.deepEqual([b.taken, b.plan.state, b.plan.place, b.plan.time], [true, 'pickup', 'Blue Hotel', '12:00']);
});

test('поправка сразу после «Записали…»: другое время, другой адрес, привезу сам; потом — обычный разговор', async () => {
  const x = rented('8812');
  asked(x);
  await answer(x, 'Заберите в 12:30 из Blue Hotel');
  const a = await answer(x, 'нет, лучше в 15:00');
  assert.deepEqual([a.taken, a.plan.state, a.plan.time, a.plan.place], [true, 'pickup', '15:00', 'Blue Hotel']);
  assert.match(a.out[0], /15:00/);
  const b = await answer(x, 'Другой отель: Green Villa 12');
  assert.match(b.plan.place, /Green Villa 12/);
  assert.equal(b.plan.time, '15:00');
  assert.equal((await answer(x, 'ок, спасибо')).taken, false);
  const c = await answer(x, 'хотя нет, привезу сам');
  assert.deepEqual([c.taken, c.plan.state, c.plan.place || null], [true, 'office', null]);
  chats.logOut({ key: x.key, text: 'Что-нибудь ещё?', who: 'bot' });
  const d = await answer(x, 'в 17:00 заберите паспорт');
  assert.deepEqual([d.taken, d.plan.state], [false, 'office']);
});

test('ответ не на наш вопрос не трогаем: последним писал не бот с этим вопросом', async () => {
  const x = rented('8808');
  asked(x);
  chats.logOut({ key: x.key, text: 'Здравствуйте, это менеджер', who: 'manager' });
  assert.equal((await answer(x, 'заберите документы')).taken, false);
});

test('не знает никто — жёлтая строка на пульте и два действия в карточке; решили — строка ушла, «вернуть» возвращает', async () => {
  const x = rented('8809', { wrote: false });
  const list = async () => { fresh(); const cars = await fleetNow(); return alerts.conditions(Date.now(), { rows: await fleetRows(Date.now()), board: { requests: [], pickups: [], returns: [], done: 0 }, returns: await r.unknownReturns(cars, Date.now()) }); };
  const row = (await list()).find((c) => c.kind === 'howreturn' && c.plate === '8809');
  assert.ok(row, 'строка есть');
  assert.equal(row.level, 'yellow');
  assert.match(row.text, /не писал/);
  const card = async () => { fresh(); return cards.cardOf({ card: `v:${x.v.id}` }, BOSS, Date.now()); };
  let c = await card();
  const pick = c.acts.find((a) => a.id === 'retplan:pickup');
  assert.ok(pick, c.acts.map((a) => a.id || a.label).join(', '));
  assert.ok(c.acts.some((a) => a.id === 'retplan:office'));
  await assert.rejects(async () => pick.run({ time: '12:00', place: '', fee: '500' }, BOSS), (e) => e.code === 'bad_place' || e.message === 'bad_place');
  const done = await pick.run({ time: '12:00', place: 'Red Villa', fee: '0' }, BOSS);
  assert.match(done.title, /Red Villa/);
  assert.equal((await list()).some((q) => q.kind === 'howreturn' && q.plate === '8809'), false);
  c = await card();
  assert.match(cards.cardView(c).facts.map((f) => f.join(' ')).join('\n'), /забираем: 12:00, Red Villa/);
  plans.restorePlan('8809', day(1), done.undo.before);
  assert.equal((await list()).some((q) => q.kind === 'howreturn' && q.plate === '8809'), true);
});

test('днём до 17:00 завтрашние не тревожат; говорит человек — ответ клиента всё равно записан', async () => {
  atTime('2027-03-10T15:00:00+07:00');
  fresh();
  assert.equal((await r.unknownReturns(await fleetNow(), Date.now())).length, 0);
  atTime('2027-03-10T18:40:00+07:00');
  const x = rented('8810');
  asked(x);
  chats.holdChat(x.key, { name: 'Jay', email: 'jay@example.com' });
  atTime('2027-03-10T18:45:00+07:00');
  chats.logClientIn({ channel: 'whatsapp', key: x.key, address: `${x.phone}@s.whatsapp.net`, name: 'Client Test', phone: x.phone, text: 'заберите в 14:00 из Palm Hotel' });
  assert.ok(chats.heldBy(x.key));
  assert.equal(r.returnsLate(Date.now()), 1);
  assert.deepEqual([plans.planOf('8810', day(1)).state, plans.planOf('8810', day(1)).time], ['pickup', '14:00']);
});
