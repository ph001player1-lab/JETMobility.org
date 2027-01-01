// 💸 Скидка на автопилоте (решение владельца 01.01.2027): бот узнаёт, какую скидку хотят, берёт обещание забронировать сегодня,
// решает руководство кнопкой, бот сразу возвращается с ответом. Числа из слов клиента достаёт код, а не ИИ.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();

const serve = async (reply) => {
  const server = http.createServer((req, res) => {
    const parts = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', async () => {
      let body = {};
      try { body = JSON.parse(Buffer.concat(parts).toString() || '{}'); } catch { /* не JSON */ }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(await reply(body, req)));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
};
const asked = [];
let script = [];
const BLANK = { language: 'ru', intent: 'answer', reply: '', outro: '', vehicleType: '', dateFrom: '', dateTo: '', wishes: '', options: [], model: '', heard: '', heardText: '',
  handover: '', handoverTime: '', handoverClient: '', managerNote: '', handoffReason: '', unknownQuestion: '', suspicion: '' };
process.env.ANTHROPIC_BASE_URL = await serve((body) => {
  asked.push(body.messages?.[0]?.content?.map((c) => c.text || '').join('\n') || '');
  const next = script.length ? script.shift() : { reply: 'Хорошо.' };
  return { id: 'msg_test', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ ...BLANK, ...next }) }], usage: { input_tokens: 10, output_tokens: 5 } };
});
const sent = [];
process.env.TELEGRAM_BOT_TOKEN = '1:test';
process.env.TELEGRAM_API_BASE = await serve((body, req) => {
  const method = req.url.split('/').pop();
  if (/^send/.test(method)) sent.push({ method, message_id: 1000 + sent.length + 1, ...body });
  if (method === 'getChat') return { ok: true, result: { id: body.chat_id, first_name: 'Test', username: 'test_client' } };
  return { ok: true, result: { message_id: 1000 + sent.length } };
});

await import('../src/staffPortal.js');
process.env.ANTHROPIC_API_KEY = 'key-test';
const db = await import('../src/db.js');
const { inChatOrder } = await import('../src/chatQueue.js');
const { _burstTiming } = await import('../src/burst.js');
const tg = await import('../src/channels/telegram.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const price = await import('../src/price.js');
const fleet = await import('../src/fleet.js');
const access = await import('../src/access.js');
const { todayIso } = await import('../src/dates.js');
const ap = await import('../src/autopilot.js');
const ev = await import('../src/apEvents.js');
const disc = await import('../src/apDiscount.js');
const alerts = await import('../src/apAlerts.js');
(await import('../src/groupTexts.js')).useRequestsLang(() => 'ru');
_burstTiming(5, 20);

const BY = { email: 'admin848@test.dev', name: 'Test Admin', role: 'admin', roleId: 'admin' };
access.saveStaff({ name: 'Owner Test', email: 'owner@example.com', roleId: 'owner', telegramId: '700001', active: true }, 'test', { isAdminEmail: () => false });
const boss = { email: 'owner@example.com', name: 'Owner Test', roleId: 'owner', perms: [] };
const shift = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const FROM = shift(todayIso(), 20);
const TO = shift(FROM, 9);
const ADV = 'Honda ADV 350';
const XMAX = 'Yamaha XMAX 300';
for (const [plate, model] of [['8481', ADV], ['8482', XMAX]]) saveVehicle({ plate, type: 'scooter', brand: model.split(' ')[0], model: model.split(' ').slice(1).join(' '), clientModel: model }, BY.email);
price.applyChanges({ seasons: [{ name: 'Весь год', color: '#2e86c1', periods: [{ from: '01.01', to: '31.12' }] }] }, BY);
const [season] = price.listSeasons();
price.applyChanges({ rates: [ADV, XMAX].map((m) => ({ seasonId: season.id, scope: 'model', key: m, model: m, tiers: [1000, 1000, 1000, 1000, 1000], deposit: 5000, overKm: 5 })) }, BY);
fleet.invalidateFleet();
ap.setModule('discount', true, boss);

let nextId = 84800;
let msgId = 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const settle = async () => { let n = -1; for (let i = 0; i < 60 && n !== sent.length; i += 1) { n = sent.length; await sleep(30); } };
const plain = (m) => String(m.text || m.caption || '').replace(/<[^>]+>/g, '');
function client({ model = ADV, lang = 'ru' } = {}) {
  nextId += 1;
  const id = nextId;
  const key = `tg:${id}`;
  db.setChatLanguage(key, lang);
  db.saveSession(key, { step: 'ai', at: new Date().toISOString(), vehicleType: 'scooter', dateFrom: FROM, dateTo: TO, shown: [ADV, XMAX], lastShown: [ADV, XMAX], focus: model, handover: 'delivery', handoverTime: '14:00, Patong' });
  let seen = sent.length;
  const said = () => sent.slice(seen).filter((m) => String(m.chat_id) === String(id)).map(plain);
  return {
    id, key, said, mark: () => { seen = sent.length; },
    say: async (text) => {
      seen = sent.length;
      const message = { message_id: msgId += 1, chat: { id, type: 'private' }, from: { id, first_name: 'Test', username: `test_client_${id}` }, date: Math.floor(Date.now() / 1000), text };
      await inChatOrder(key, () => tg.handleTelegramPrivateMessage(message));
      // Ждём сам ответ, а не 60 мс: на занятой машине он приходит позже
      for (let i = 0; i < 100 && !said().length; i += 1) await sleep(20);
      await settle();
      return said();
    }
  };
}
const toBoss = () => sent.filter((m) => String(m.chat_id) === '700001');
const press = (data) => alerts.alertsCallback({ id: 'q', from: { id: 700001 }, message: { chat: { id: 700001 }, message_id: 5 } }, data);

test('какую скидку хотят – из слов: процент, сумма, цена за день, «сколько дадите»; опечатки и языки', () => {
  const r = (s, list = 10000, days = 10) => disc.readDiscount(s, list, days);
  assert.deepEqual(r('15%'), { thb: 8500, pct: 15 });
  assert.deepEqual(r('хочу 15 проц'), { thb: 8500, pct: 15 });
  assert.deepEqual(r('процентов 15'), { thb: 8500, pct: 15 });
  assert.deepEqual(r('за 8000 заберу'), { thb: 8000, pct: 20 });
  assert.deepEqual(r('8 000 бат и беру'), { thb: 8000, pct: 20 });
  assert.deepEqual(r('8к'), { thb: 8000, pct: 20 });
  assert.deepEqual(r('850 в день'), { thb: 8500, pct: 15 });
  assert.deepEqual(r('давайте за 900'), { thb: 9000, pct: 10 });
  assert.deepEqual(r('скиньте 1500'), { thb: 8500, pct: 15 });
  assert.deepEqual(r('9 折'), { thb: 9000, pct: 10 });
  assert.deepEqual(r('800 per day please'), { thb: 8000, pct: 20 });
  assert.deepEqual(r('максимальную'), { best: true });
  assert.deepEqual(r('а сколько можете скинуть?'), { best: true });
  assert.equal(r('а шлемы есть?'), null);
  assert.equal(r('12000'), null, 'дороже прайса – не скидка');
  assert.equal(r('99%'), null);
});

test('просьба о скидке – не «есть модели подешевле?»', () => {
  for (const s of ['а скидку дадите?', 'можно скидочку', 'сделаете дешевле?', 'any discount?', 'best price?', 'ลดได้ไหม', '可以便宜点吗']) assert.equal(disc.asksDiscount(s), true, s);
  for (const s of ['есть модели подешевле?', 'покажите что-то дешевле', 'something cheaper?', 'какой залог?', 'привезите в 10']) assert.equal(disc.asksDiscount(s), false, s);
});

test('кнопки руководству: сколько просят и на ступень меньше', () => {
  assert.deepEqual(disc.offersFor(10000, { thb: 8500, pct: 15 }), [{ pct: 15, total: 8500 }, { pct: 10, total: 9000 }]);
  assert.deepEqual(disc.offersFor(10000, { best: true }), [{ pct: 10, total: 9000 }, { pct: 5, total: 9500 }]);
  assert.deepEqual(disc.offersFor(10000, { thb: 5000, pct: 50 }).map((o) => o.pct), [20, 10]);
});

test('полный путь: скидка → обещание → кнопка в Telegram → клиенту новая цена и сразу подтверждение, цена в заявке', async () => {
  const c = client();
  assert.deepEqual(await c.say('А скидку сделаете?'), ['Готов обсудить. Какую скидку вы хотите?']);
  const [promise] = await c.say('процентов 15');
  assert.match(promise, /Спрошу у руководства про 8[\s\u00a0]?500 ฿ за Honda ADV 350.*забронируете сегодня и внесёте предоплату\?/);
  assert.equal(toBoss().length, 0, 'пока клиент не согласился – руководство не беспокоим');
  assert.deepEqual(await c.say('да, конечно'), ['Спасибо! Уточняю у руководства и сразу напишу сюда.']);
  const [q] = toBoss();
  const rows = q.reply_markup.inline_keyboard.flat();
  assert.deepEqual(rows.filter((b) => b.callback_data).map((b) => b.text.replace(/\u00a0/g, ' ')), ['Дать 15 %: 8 500 ฿', 'Дать 10 %: 9 000 ฿', 'Отказать', '✍️ Своя цифра']);
  assert.match(plain(q), /По прайсу 10[\s\u00a0]000 ฿/);
  c.mark();
  await press(rows.find((b) => b.text.startsWith('Дать 10')).callback_data.slice(3));
  await settle();
  const said = c.said().join('\n');
  assert.match(said, /согласовали 9[\s\u00a0]?000 ฿ вместо 10[\s\u00a0]?000 ฿, это скидка 10 %/);
  assert.match(said, /Всё верно\?/);
  await c.say('да');
  const [r] = db.raw.prepare('SELECT * FROM requests WHERE client_chat_id = ?').all(String(c.id));
  assert.equal(r.model, ADV);
  assert.equal(r.estimate_thb, 9000);
  assert.match(db.raw.prepare('SELECT text FROM request_notes WHERE request_id = ?').all(r.id).map((x) => x.text).join('\n'), /Скидка согласована: 9[\s\u00a0]000 ฿ вместо 10[\s\u00a0]000 ฿ \(−10 %\), решение: Owner Test/);
  assert.equal(ev.liveEvents().filter((e) => e.kind === 'discount').length, 0);
  assert.equal(asked.length, 0, 'весь торг – без ИИ');
});

test('другая модель или даты – цена снова по прайсу', () => {
  const key = `tg:${nextId}`;
  assert.equal(disc.agreedPrice(key, { model: ADV, dateFrom: FROM, dateTo: TO }).thb, 9000);
  assert.equal(disc.agreedPrice(key, { model: XMAX, dateFrom: FROM, dateTo: TO }), null);
  assert.equal(disc.agreedPrice(key, { model: ADV, dateFrom: FROM, dateTo: shift(TO, 1) }), null);
});

test('своя цифра сообщением; непонятное – переспросили, вопрос остаётся', async () => {
  const c = client({ model: XMAX });
  await c.say('скидка 20% возможна?');
  await c.say('да');
  const id = ev.liveEvents().find((e) => e.kind === 'discount').id;
  await press(`own:${id}:`);
  const from = { chat: { id: 700001 }, from: { id: 700001 } };
  assert.equal(await alerts.alertsTelegram({ ...from, text: '95' }), true);
  assert.match(plain(toBoss().at(-1)), /Не понял цифру/);
  c.mark();
  assert.equal(await alerts.alertsTelegram({ ...from, text: '12' }), true);
  await settle();
  assert.match(c.said().join('\n'), /согласовали 8[\s\u00a0]?800 ฿/);
  assert.equal(await alerts.alertsTelegram({ ...from, text: '9 500' }), false, 'решено – дальше сообщения о деньгах идут своим путём');
});

test('отказ – предлагает похожую дешевле; второй раз руководство не спрашиваем', async () => {
  const c = client();
  await c.say('дайте скидку 25 процентов');
  await c.say('да');
  const e = ev.liveEvents().find((x) => x.kind === 'discount');
  c.mark();
  const said = await alerts.decideOnPult(e.id, { act: 'disc', value: '0' }, boss);
  await settle();
  assert.equal(said.text, 'Отказали');
  assert.match(c.said().join('\n'), /скидку не согласовали.*похожую модель дешевле/);
  assert.match((await c.say('ну а скидка?')).join('\n'), /цена окончательная/);
  assert.equal(ev.liveEvents().filter((x) => x.kind === 'discount').length, 0);
  assert.equal(await alerts.decideOnPult(e.id, { act: 'disc', value: '77' }, boss), null, 'только то, что предложено');
});

test('не готов бронировать – руководство не беспокоим, выясняем, что мешает', async () => {
  const c = client();
  await c.say('скидка будет? 10%');
  assert.match((await c.say('нет, я ещё думаю')).join('\n'), /Что мешает забронировать сегодня/);
  assert.equal(ev.liveEvents().filter((x) => x.kind === 'discount').length, 0);
});

test('модуль выключен – бот отвечает как раньше', async () => {
  ap.setModule('discount', false, boss);
  const c = client();
  asked.length = 0;
  script = [{ reply: 'Цена окончательная.' }];
  assert.deepEqual(await c.say('скидку дадите?'), ['Цена окончательная.']);
  assert.equal(asked.length, 1);
  ap.setModule('discount', true, boss);
});

test('просил скидку до выбора модели – вернулись к ней, когда модель стала известна', async () => {
  const c = client();
  db.saveSession(c.key, { step: 'ai', at: new Date().toISOString(), vehicleType: 'scooter' });
  script = [{ intent: 'offer_manager', handoffReason: 'bargain', reply: 'Передать менеджеру?' }];
  assert.match((await c.say('а скидку даёте, если надолго?')).join('\n'), /какая модель и на какие даты/);
  db.saveSession(c.key, { step: 'ai', at: new Date().toISOString(), vehicleType: 'scooter', dateFrom: FROM, dateTo: TO, shown: [ADV], lastShown: [ADV], handover: 'delivery', handoverTime: '14:00, Patong' });
  script = [{ intent: 'book', model: ADV, reply: 'Отличный выбор.' }];
  assert.deepEqual(await c.say('беру адв'), ['Готов обсудить. Какую скидку вы хотите?']);
});
