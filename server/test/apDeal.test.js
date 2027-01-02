// 💳 Оплата и бронь на автопилоте (решение владельца 01.01.2027): клиент подтвердил заявку → способ оплаты → реквизиты → чек → бронь стоит.
// Первые оплаты — через кнопку диспетчера; чужой, старый или неполный чек бронь не ставит; деньги в «Финансы» — только после ответа владельца.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import sharp from 'sharp';
import { tempDataDir } from './helpers.js';

tempDataDir();

const picture = await sharp({ create: { width: 300, height: 500, channels: 3, background: '#cde' } }).jpeg().toBuffer();
const serve = async (reply) => {
  const server = http.createServer((req, res) => {
    const parts = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', async () => {
      if (req.url.includes('/file/')) { res.writeHead(200, { 'Content-Type': 'image/jpeg' }); res.end(picture); return; }
      const raw = Buffer.concat(parts).toString('latin1');
      let body = {};
      try { body = JSON.parse(Buffer.concat(parts).toString() || '{}'); } catch { body = { chat_id: /name="chat_id"\r\n\r\n(\d+)/.exec(raw)?.[1], caption: Buffer.from(/name="caption"\r\n\r\n([\s\S]*?)\r\n--/.exec(raw)?.[1] || '', 'latin1').toString() }; }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(await reply(body, req)));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
};
const RECEIPT = { isReceipt: true, amount: '', currency: 'THB', date: '', time: '14:20', ref: '', toName: 'TEST COMPANY CO LTD', toAccount: 'xxx-x-x5678-9', status: 'done' };
let receipt = {};
let broken = false;
let answer = {};
const asked = [];
const BLANK = { language: 'ru', intent: 'answer', reply: '', outro: '', vehicleType: '', dateFrom: '', dateTo: '', wishes: '', options: [], model: '', heard: '', heardText: '',
  handover: '', handoverTime: '', handoverClient: '', managerNote: '', handoffReason: '', unknownQuestion: '', suspicion: '' };
process.env.ANTHROPIC_BASE_URL = await serve((body) => {
  const content = [body.messages?.[0]?.content || []].flat();
  const photo = content.some((c) => c.type === 'image' || c.type === 'document');
  if (!photo) asked.push(content.map((c) => c.text || '').join('\n'));
  const text = photo ? (broken ? 'не JSON' : JSON.stringify({ ...RECEIPT, ...receipt })) : JSON.stringify({ ...BLANK, reply: 'Хорошо, отвечаю на вопрос.', ...answer });
  return { id: 'msg_test', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', content: [{ type: 'text', text }], usage: { input_tokens: 10, output_tokens: 5 } };
});
const sent = [];
process.env.TELEGRAM_BOT_TOKEN = '1:test';
process.env.TELEGRAM_API_BASE = await serve((body, req) => {
  const method = req.url.split('/').pop();
  if (/^send/.test(method)) sent.push({ method, message_id: 1000 + sent.length + 1, ...body });
  if (method === 'getChat') return { ok: true, result: { id: body.chat_id, first_name: 'Test' } };
  if (method === 'getFile') return { ok: true, result: { file_path: 'photos/1.jpg', file_size: picture.length } };
  return { ok: true, result: { message_id: 1000 + sent.length } };
});
const wa = [];
process.env.INTERNAL_SECRET = 'test-secret';
process.env.WABOT_URL = await serve((body, req) => { if (req.url === '/send') wa.push(body); return { id: `WA${wa.length}`, ok: true }; });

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
const alerts = await import('../src/apAlerts.js');
const deal = await import('../src/apDeal.js');
const store = await import('../src/apDealStore.js');
const money = await import('../src/apMoney.js');
const P = await import('../src/apPay.js');
const { farPlace, ZONE_RULE } = await import('../src/deliveryZone.js');
const texts = await import('../src/apTexts.js');
const { crc16 } = await import('../src/docs/promptpay.js');
const out_ = await import('../src/botOutgoing.js');
(await import('../src/groupTexts.js')).useRequestsLang(() => 'ru');
_burstTiming(5, 20);

const FIN = '120363000000000001@g.us';
db.setSetting('wabot_settings', JSON.stringify({ financeGroup: FIN }));
const BY = { email: 'admin847@test.dev', name: 'Test Admin', role: 'admin', roleId: 'admin' };
access.saveStaff({ name: 'Owner Test', email: 'owner@example.com', roleId: 'owner', telegramId: '700001', whatsapp: '+66 80 000 0001', active: true }, 'test', { isAdminEmail: () => false });
const boss = { email: 'owner@example.com', name: 'Owner Test', roleId: 'owner', perms: [] };
const shift = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const FROM = shift(todayIso(), 20);
const TO = shift(FROM, 9);
const ADV = 'Honda ADV 350';
const XMAX = 'Yamaha XMAX 300';
const DUC = 'Ducati Monster 937';
for (const [plate, model, type] of [['8471', ADV, 'scooter'], ['8472', ADV, 'scooter'], ['8473', XMAX, 'scooter'], ['8474', DUC, 'motorcycle']]) {
  saveVehicle({ plate, type, brand: model.split(' ')[0], model: model.split(' ').slice(1).join(' '), clientModel: model }, BY.email);
}
price.applyChanges({ seasons: [{ name: 'Высокий', color: '#2e86c1', periods: [{ from: '01.01', to: '31.12' }] }] }, BY);
const [season] = price.listSeasons();
price.applyChanges({ rates: [ADV, XMAX, DUC].map((m) => ({ seasonId: season.id, scope: 'model', key: m, model: m, tiers: [1000, 1000, 1000, 1000, 1000], deposit: 5000, overKm: 5 })) }, BY);
fleet.invalidateFleet();

let nextId = 84700;
let msgId = 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const settle = async () => { let n = -1; for (let i = 0; i < 80 && n !== sent.length; i += 1) { n = sent.length; await sleep(40); } };
const plain = (m) => String(m.text || m.caption || (m.method === 'sendPhoto' ? '[фото]' : '')).replace(/<[^>]+>/g, '');
function client({ model = ADV, lang = 'ru', from = FROM, to = TO, type = 'scooter', handover = 'delivery', time = '14:00, Patong, Test Hotel' } = {}) {
  nextId += 1;
  const id = nextId;
  const key = `tg:${id}`;
  const who = { id, first_name: 'Test', username: `test_client_${id}` };
  let seen = sent.length;
  const said = () => sent.slice(seen).filter((m) => String(m.chat_id) === String(id)).map(plain);
  const send = async (more) => {
    seen = sent.length;
    const message = { message_id: msgId += 1, chat: { id, type: 'private' }, from: who, date: Math.floor(Date.now() / 1000), ...more };
    await inChatOrder(key, () => tg.handleTelegramPrivateMessage(message));
    await sleep(80); await settle();
    return said();
  };
  const c = {
    id, key, said, mark: () => { seen = sent.length; },
    say: (text) => send({ text }),
    photo: (caption) => send({ photo: [{ file_id: 'p1', width: 300, height: 500 }], caption }),
    press: async (data) => {
      seen = sent.length;
      const [action, ...rest] = data.split(':');
      await inChatOrder(key, () => tg.handleTelegramClientCallback({ id: String(msgId += 1), data, from: who, message: { message_id: msgId, chat: { id }, text: 'x' } }, action, rest.join(':')));
      await settle();
      return said();
    },
    // Клиент уже выбрал всё, карточка заявки перед ним: жмёт «Всё верно»
    confirm: async (more = {}) => {
      await send({ text: 'Здравствуйте' });
      db.setChatLanguage(key, lang);
      db.saveSession(key, { step: 'confirm', at: new Date().toISOString(), lead: true, vehicleType: type, dateFrom: from, dateTo: to, model, estimateThb: 10000, freeUnits: '', handover, handoverTime: time, confirmPhone: '+66800000099', confirmName: 'Test Client', ...more });
      return c.press('confirm:yes');
    }
  };
  return c;
}
const toBoss = () => sent.filter((m) => String(m.chat_id) === '700001').map(plain);
const press = (data) => alerts.alertsCallback({ id: 'q', from: { id: 700001 }, message: { chat: { id: 700001 }, message_id: 5 } }, data);
const live = (kind) => ev.liveEvents().filter((e) => e.kind === kind);
const go = async (c, value = 'go') => { c.mark(); const e = ev.eventByKey(`pay:${store.activeDeal(c.key)?.id || 0}`); const r = await press(`pay:${e.id}:${value}`); await settle(); return r; };
const bookings = (plate) => db.raw.prepare("SELECT * FROM op_drafts WHERE status = 'done' AND hint = 'booking'").all().map((r) => ({ ...r, form: JSON.parse(r.form) })).filter((r) => !plate || String(r.result).includes(plate) || true);
const cash = () => db.raw.prepare("SELECT * FROM cash_moves WHERE kind = 'booking' AND deleted_at IS NULL").all();
const bkk = (day, hhmm) => Date.parse(`${day}T${hhmm}:00+07:00`);

/* ------------------------------------------------------------ Правила без сервера */

test('у каждого ответа автопилота есть четыре языка', () => {
  for (const key of texts.AP_TEXT_KEYS) assert.deepEqual([...texts.apTextLangs(key)].sort(), ['en', 'ru', 'th', 'zh'], key);
});

test('время и адрес доставки: опечатки, языки, часть дня', () => {
  const s = (t) => { const r = P.splitPlace(t); return [r.time, r.sure, r.place]; };
  assert.deepEqual(s('14:00, Patong, Test Hotel'), ['14:00', true, 'Patong, Test Hotel']);
  assert.deepEqual(s('к 9.30 отель Рассвет, Раваи'), ['09:30', true, 'отель Рассвет, Раваи']);
  assert.deepEqual(s('around 2pm Kata Beach'), ['14:00', true, 'Kata Beach']);
  assert.deepEqual(s('утром, Чалонг'), ['10:00', false, 'Чалонг']);
  assert.deepEqual(s('в 5 вечера Карон'), ['17:00', true, 'Карон']);
  assert.deepEqual(s('Bang Tao'), [null, false, 'Bang Tao']);
  assert.deepEqual(s(''), [null, false, '']);
  assert.equal(P.deliveryFee('14:00', { day: 500, overtime: 900, early: 800 }), 500);
  assert.equal(P.deliveryFee('10:30', { day: 500, overtime: 900, early: 800 }), 800);
  assert.equal(P.deliveryFee('21:00', { day: 500, overtime: 900, early: 800 }), 900);
});

test('другой остров — не наше место; мощный мотоцикл бот сам не оформляет', () => {
  for (const s of ['доставка на Панган', 'Koh Samui please', 'пирс Донсак', 'Пхи-Пхи', 'Krabi airport', 'เกาะสมุย']) assert.equal(farPlace(s), true, s);
  for (const s of ['Patong', 'Равай', 'Bang Tao', 'аэропорт', 'Kata', 'Phuket Town', '']) assert.equal(farPlace(s), false, s);
  assert.equal(P.isPowerful('Ducati Monster 937', 'motorcycle'), true);
  assert.equal(P.isPowerful('Royal Enfield Meteor', 'motorcycle'), true);
  assert.equal(P.isPowerful('Honda Rebel 300', 'motorcycle'), false);
  assert.equal(P.isPowerful('Honda ADV 350', 'scooter'), false);
});

test('сумма в рублях и USDT – в большую сторону, свой курс важнее банковского', () => {
  assert.deepEqual(P.payAmount('thb', 3200, {}), { amount: 3200, cur: 'THB' });
  assert.deepEqual(P.payAmount('rub', 3200, { RUB: 0.4 }), { amount: 8000, cur: 'RUB' });
  assert.deepEqual(P.payAmount('rub', 3200, { RUB: 0.4 }, { rate: 2.71 }), { amount: 8680, cur: 'RUB' });
  assert.deepEqual(P.payAmount('usdt', 3200, { USD: 33 }), { amount: 97, cur: 'USDT' });
  assert.equal(P.payAmount('rub', 3200, {}), null);
});

test('слова клиента: оплатил, способ, реквизиты ещё раз, передумал', () => {
  for (const s of ['оплатил', 'Перевела только что', 'я оплатила', 'paid', 'I have just paid', 'โอนแล้ว', 'перевёл']) assert.equal(P.saysPaid(s), true, s);
  for (const s of ['ещё не оплатил', 'как оплатить?', 'когда оплачу, пришлю', 'I will be paid tomorrow', 'оплатил?']) assert.equal(P.saysPaid(s), false, s);
  const all = ['thb', 'rub', 'usdt'];
  assert.equal(P.wayFrom('а можно рублями на сбер', all), 'rub');
  assert.equal(P.wayFrom('usdt trc20', all), 'usdt');
  assert.equal(P.wayFrom('тайский перевод', all), 'thb');
  assert.equal(P.wayFrom('рубли или usdt?', all), null);
  assert.equal(P.wayFrom('а страховка есть?', all), null);
  assert.equal(P.asksDetails('скиньте реквизиты ещё раз'), true);
  assert.equal(P.quits('Передумали, не нужно'), true);
  assert.equal(P.quits('шлем не нужен'), false);
  assert.equal(P.quits('можно отменить потом?'), false);
});

test('чек: сумма, валюта, дата, получатель, статус; скрытые цифры счёта', () => {
  const now = bkk('2027-01-05', '15:00');
  const want = { amount: 3200, cur: 'THB', since: '2027-01-05', name: 'Test Company Co., Ltd.', accounts: ['1234567890', '0800000001'] };
  const read = (x) => P.checkReceipt({ ...RECEIPT, amount: '3,200.00', date: '2027-01-05', ref: 'ab 12345678', toAccount: 'xxx-x-x6789-0', ...x }, want, now);
  assert.deepEqual([read({}).ok, read({}).ref, read({}).amount], [true, 'AB12345678', 3200]);
  assert.deepEqual(read({ amount: '320' }).problems, ['amount']);
  assert.deepEqual(read({ currency: 'RUB' }).problems, ['currency']);
  assert.deepEqual(read({ date: '2026-12-20' }).problems, ['old']);
  assert.deepEqual(read({ date: '2027-02-05' }).problems, ['future']);
  assert.deepEqual(read({ toAccount: 'xxx-x-x1111-2' }).problems, ['account']);
  assert.deepEqual(read({ toAccount: '', toName: 'Someone Else' }).problems, ['name']);
  assert.deepEqual(read({ toAccount: '', toName: 'บริษัท ทดสอบ' }).problems, []);
  assert.deepEqual(read({ status: 'pending' }).problems, ['status']);
  assert.equal(read({ amount: '' }).clear, false);
  assert.equal(read({ isReceipt: false }).receipt, false);
  assert.equal(read({ ref: '' }).ref, '2027-01-05 14:20 3200 THB');
  assert.equal(P.toNumber('9.600,50'), 9600.5);
  assert.equal(P.toNumber('9 600'), 9600);
  assert.equal(P.sameAccount('**** 4321', '2200000000004321'), true);
  assert.equal(P.sameAccount('+7 900 000-00-01', '79000000001'), true);
  assert.equal(P.sameAccount('TXyz...9kLm', 'TXyzAAAAAAAAAAAAAAAAAAAAAAAAAA9kLm'), true);
});

test('«Всё пришло?»: ответ владельца одним сообщением', () => {
  const items = [{ id: 11, n: 1, sum: 3200, cur: 'THB', model: 'Honda ADV 350 8471' }, { id: 12, n: 2, sum: 8000, cur: 'RUB', model: 'Yamaha XMAX 300 8473' }, { id: 13, n: 3, sum: 97, cur: 'USDT', model: 'Honda ADV 350 8472' }];
  const r = (s, list = items) => { const a = P.readMoneyAnswer(s, list); return a && [a.ok, a.no]; };
  for (const s of ['ок', 'Да, всё пришло', '+', '👍', 'ok', 'все получил']) assert.deepEqual(r(s), [[11, 12, 13], []], s);
  assert.deepEqual(r('ок, кроме рублей'), [[11, 13], [12]]);
  assert.deepEqual(r('всё кроме 2'), [[11, 13], [12]]);
  assert.deepEqual(r('2 не пришло'), [[11, 13], [12]]);
  assert.deepEqual(r('1 да, 2 нет'), [[11], [12]]);
  assert.deepEqual(r('рубли не пришли, остальное ок'), [[11, 13], [12]]);
  assert.deepEqual(r('ничего не пришло'), [[], [11, 12, 13]]);
  assert.deepEqual(r('нет', [items[0]]), [[], [11]]);
  assert.equal(r('посмотрю позже'), null);
  assert.equal(r('а кто это?'), null);
});

test('держим технику до вечера, поздно – до полудня завтра, на сегодня – два часа', () => {
  const at = (ms) => new Date(ms + 7 * 3600000).toISOString().slice(0, 16);
  assert.equal(at(P.holdUntil('2027-01-20', bkk('2027-01-05', '12:00'))), '2027-01-05T22:00');
  assert.equal(at(P.holdUntil('2027-01-20', bkk('2027-01-05', '20:00'))), '2027-01-06T12:00');
  assert.equal(at(P.holdUntil('2027-01-05', bkk('2027-01-05', '12:00'))), '2027-01-05T14:00');
});

test('номер счёта в ответе ИИ – только из правил компании или от самого клиента', () => {
  const known = ['Office phone: +66 80 000 0001', 'мой номер +7 900 000-00-01'];
  assert.deepEqual(out_.strangeNumbers('Переведите на 2200 0000 0000 4321, Сбер', known), ['2200 0000 0000 4321']);
  assert.equal(out_.strangeNumbers('PromptPay 081-234-5678', known).length, 1);
  assert.equal(out_.strangeNumbers('Кошелёк TXyzAAAAAAAAAAAAAAAAAAAAAAAAAA9kLm', known).length, 1);
  assert.deepEqual(out_.strangeNumbers('Наш телефон +66 80 000 0001, ваш 89000000001. Аренда 12 500 ฿ с 05.01 по 12.01.2027, карта https://maps.example/12345678901', known), []);
  // Перечень машин и цен через пробел — не номер счёта, а карта, телефон и счёт — номер
  for (const t of ['Honda ADV 350 1124 284 7037', '10 000 20 000 30 000', '1 200 1 500 1 800 ฿']) assert.deepEqual(out_.strangeNumbers(t, known), [], t);
  for (const t of ['4000 0000 0000 0002', '081 234 5678', '123 4 56789 0', '0200 1234 5678', '+7 900 000 00 02']) assert.equal(out_.strangeNumbers(t, known).length, 1, t);
  for (const t of ['Я тут https://maps.app.goo.gl/9aBcD1234567890', 'https://www.google.com/maps?q=9.5123456,100.0123456']) assert.equal(out_.hidePayNumbers(t), t);
  assert.equal(out_.hidePayNumbers('Счёт: 1234567890\nК оплате: 4 000 ฿'), 'Счёт: [number hidden]\nК оплате: 4 000 ฿');
});

/* ------------------------------------------------------------ Весь путь */

test('без реквизитов модуль не включается, заявка идёт менеджерам как раньше', async () => {
  assert.throws(() => ap.setModule('pay', true, boss));
  const c = client();
  const out = await c.confirm();
  assert.match(out.join('\n'), /Заявка #/);
  assert.equal(store.activeDeal(c.key), null);
});

test('включили: реквизиты – только в портале', () => {
  ap.saveRequisites('thb', { bank: 'Test Bank', account: '1234567890', name: 'Test Company Co., Ltd.', promptpay: '0800000001' }, boss);
  ap.setModule('pay', true, boss);
  assert.equal(ap.isOn('pay'), true);
});

let first = null;
test('первая оплата: клиент ждёт, диспетчеру – кнопка; после неё реквизиты и QR', async () => {
  receipt = {};
  const c = first = client();
  const out = await c.confirm();
  assert.equal(out.length, 1);
  assert.match(out[0], /Проверяю технику|Сейчас ночь/);
  const d = store.activeDeal(c.key);
  assert.equal(d.state, 'approve');
  assert.equal(d.prepay_thb > 0 && d.prepay_thb < d.rent_thb, true, JSON.stringify([d.rent_thb, d.prepay_thb]));
  assert.equal(d.extras_thb, 500);
  const r = db.getRequest(d.request_id);
  assert.equal(r.taken_by_name, 'Автопилот');
  assert.match(toBoss().at(-1), /Отправить реквизиты: Test Client, Honda ADV 350 847\d/);
  assert.match(toBoss().at(-1), /Доставка: 14:00, Patong, Test Hotel/);
  await go(c);
  const told = c.said().join('\n');
  assert.match(told, /Предоплата сейчас: /);
  assert.match(told, /Счёт: 1234567890/);
  assert.match(told, /Получатель: Test Company/);
  assert.match(told, /QR для приложения/);
  assert.match(told, /пришлите, пожалуйста, сюда чек/);
  assert.equal(store.activeDeal(c.key).state, 'details');
  // Второй раз та же кнопка ничего не отправит
  c.mark();
  await press(`pay:${ev.eventsSince('2020-01-01').find((e) => e.key === `pay:${d.id}`).id}:go`);
  await settle();
  assert.deepEqual(c.said(), []);
});

test('ИИ знает, что реквизиты отправлены, но самих реквизитов не видит', async () => {
  asked.length = 0;
  const out = await first.say('А шлемы дадите?');
  assert.match(out.join('\n'), /отвечаю на вопрос/);
  assert.match(asked.at(-1), /payment details for the prepayment/);
  assert.doesNotMatch(asked.at(-1), /1234567890/);
  // Выдуманный (или подсунутый) счёт клиенту не уходит даже со второй попытки
  answer = { reply: 'Можно и на карту 2200 0000 0000 4321, так быстрее.' };
  const bad = (await first.say('А на карту можно?')).join('\n');
  answer = {};
  assert.doesNotMatch(bad, /4321/);
  assert.match(bad, /так быстрее/);
  assert.match((await first.say('я оплатил')).join('\n'), /чек/i);
});

test('паспорт вместо чека – обычное фото; неполная сумма – решает человек', async () => {
  receipt = { isReceipt: false };
  await first.photo();
  assert.equal(store.activeDeal(first.key).state, 'details');
  const d = store.activeDeal(first.key);
  receipt = { amount: '100', date: todayIso(), ref: 'REF000100' };
  const out = await first.photo();
  assert.match(out.join('\n'), /Чек/i);
  assert.equal(store.activeDeal(first.key).state, 'receipt');
  const e = live('receipt')[0];
  assert.match(e.text, /сумма меньше нужной/);
  assert.equal(bookings().length, 0);
  await press(`pay:${e.id}:wrong`); await settle();
  assert.equal(store.activeDeal(first.key).state, 'details');
  assert.equal(store.activeDeal(first.key).id, d.id);
});

test('чек сошёлся: бронь стоит, отчёт с предоплатой, в «Финансах» денег ещё нет', async () => {
  const d = store.activeDeal(first.key);
  receipt = { amount: String(d.pay_amount), date: todayIso(), ref: 'REF000777', toAccount: 'xxx-x-x6789-0' };
  const out = (await first.photo()).join('\n');
  assert.match(out, /всё получили/);
  assert.match(out, /за вами с/);
  assert.match(out, /залог 5 000/);
  const done = store.dealById(d.id);
  assert.deepEqual([done.state, done.money], ['booked', 'wait']);
  const [b] = bookings();
  assert.equal(b.id, done.op_id);
  assert.equal(b.form.prepay.paid, d.prepay_thb);
  assert.equal(b.form.paid, '0');
  assert.equal(b.form.deliveryAddress, 'Patong, Test Hotel');
  assert.equal(b.form.requestId, d.request_id);
  assert.equal(cash().length, 0);
  assert.equal(live('approve').length + live('receipt').length, 0);
  // Тот же экран второй раз — уже не чек новой брони
  assert.equal(store.activeDeal(first.key), null);
});

test('тот же чек у другого клиента бронь не ставит', async () => {
  const c = client({ from: shift(FROM, 30), to: shift(TO, 30) });
  await c.confirm(); await go(c);
  const d = store.activeDeal(c.key);
  receipt = { amount: String(d.pay_amount), date: todayIso(), ref: 'ref 000777', toAccount: 'xxx-x-x6789-0' };
  await c.photo();
  assert.equal(store.dealById(d.id).state, 'receipt');
  assert.match(live('receipt')[0].text, /уже присылали/);
  // Диспетчер проверил и принял
  c.mark();
  await press(`pay:${live('receipt')[0].id}:take`); await settle();
  assert.match(c.said().join('\n'), /всё получили/);
  assert.equal(store.dealById(d.id).state, 'booked');
});

test('по каждому чеку сразу: вопрос владельцу в финансовую группу и диспетчеру; «ок» – записано, «не пришло» – клиента просим проверить', async () => {
  wa.length = 0;
  const before = toBoss().length;
  const out = await money.moneyTick(bkk(todayIso(), '20:01'));
  assert.equal(out.asked, 2);
  const fin = wa.filter((m) => m.to === FIN);
  assert.equal(fin.length, 2);
  for (const m of fin) { assert.match(m.text, /@66800000001 (?:клиент прислал чек|выдача сегодня), деньги пришли\?/); assert.match(m.text, /1\. Test Client: .* ฿, счёт компании/); }
  // Первые оплаты диспетчер видит в Telegram каждую
  assert.equal(toBoss().slice(before).filter((t) => /Деньги пришли\?/.test(t)).length, 2);
  assert.equal((await money.moneyTick(bkk(todayIso(), '20:05'))).asked, 0);
  const [a, b] = store.moneyDeals();
  const said = [];
  const quote = (d) => live('money').find((e) => e.data.items[0].id === d.id).data.sentIds[0];
  const [qa, qb] = [quote(a), quote(b)];
  assert.equal(await money.payFinReply('чужое', 'ок', async (t) => said.push(t)), false);
  assert.equal(await money.payFinReply(qa, 'ок', async (t) => said.push(t), bkk(todayIso(), '20:10')), true);
  assert.equal(await money.payFinReply(qb, 'не пришло', async (t) => said.push(t), bkk(todayIso(), '20:10')), true);
  await settle();
  assert.match(said[0], /Записал/);
  assert.match(said[1], /Не дошло: Honda ADV 350/);
  assert.equal(store.dealById(a.id).money, 'ok');
  assert.equal(store.dealById(b.id).money, 'missing');
  assert.equal(cash().length, 1);
  assert.equal(cash()[0].thb, a.prepay_thb);
  assert.equal(cash()[0].op_id, a.op_id);
  assert.match(sent.filter((m) => m.chat_id === Number(b.chat_key.slice(3)) || String(m.chat_id) === b.chat_key.slice(3)).map(plain).at(-1), /не дош/i);
  assert.equal(live('money').length, 0);
  assert.equal(live('nomoney').length, 1);
  // Клиент прислал новый скрин — спросим ещё раз; потом деньги пришли
  const c = { key: b.chat_key };
  receipt = { amount: String(b.pay_amount), date: todayIso(), ref: 'REF000999', toAccount: 'xxx-x-x6789-0' };
  const id = Number(c.key.slice(3));
  await inChatOrder(c.key, () => tg.handleTelegramPrivateMessage({ message_id: msgId += 1, chat: { id, type: 'private' }, from: { id, first_name: 'Test' }, date: 1, photo: [{ file_id: 'p2', width: 300, height: 500 }] }));
  await settle();
  assert.equal(store.dealById(b.id).money, 'wait');
  assert.equal(live('nomoney').length, 0);
});

test('владелец молчит: утром – красная тревога, кнопка записывает деньги', async () => {
  await money.moneyTick(bkk(todayIso(), '20:30'));
  const [e] = live('money');
  assert.equal(e.level, 'yellow');
  const alarm = await money.moneyTick(bkk(shift(todayIso(), 1), '09:01'));
  assert.equal(alarm.alarms, 1);
  assert.equal(live('money')[0].level, 'red');
  assert.match(toBoss().at(-1), /ключи не отдаём/);
  await press(`money:${e.id}:all`); await settle();
  assert.equal(store.moneyDeals().length, 0);
  assert.equal(cash().length, 2);
});

test('последняя машина – одному клиенту; освободилась – второй узнаёт', async () => {
  const from = shift(FROM, 60), to = shift(TO, 60);
  const a = client({ model: XMAX, from, to });
  await a.confirm(); await go(a);
  assert.equal(store.activeDeal(a.key).state, 'details');
  const b = client({ model: XMAX, from, to });
  assert.match((await b.confirm()).join('\n'), /Yamaha XMAX 300/);
  assert.equal(store.activeDeal(b.key).state, 'queue');
  // Первый передумал
  await a.say('Передумали, не нужно');
  assert.equal(store.activeDeal(a.key), null);
  b.mark();
  await deal.dealTick(bkk(todayIso(), '12:00')); await settle();
  assert.match(b.said().join('\n'), /свобод/);
  assert.equal(store.activeDeal(b.key).state, 'again');
  await b.say('да');
  assert.equal(store.activeDeal(b.key).state, 'approve');
  assert.match(b.said().join('\n'), /Проверяю технику|Сейчас ночь/);
});

test('срок вышел: одно напоминание, потом машина свободна, а «скиньте реквизиты» продолжает', async () => {
  const c = client({ from: shift(FROM, 90), to: shift(TO, 90) });
  await c.confirm(); await go(c);
  const d = store.activeDeal(c.key);
  const day = shift(todayIso(), 1);
  store.put(d, { hold_until: new Date(bkk(day, '14:00')).toISOString() }, { sentAt: new Date(bkk(day, '10:00')).toISOString() });
  c.mark();
  await deal.dealTick(bkk(day, '12:30')); await settle();
  assert.equal(c.said().length, 1);
  await deal.dealTick(bkk(day, '12:40')); await settle();
  assert.equal(c.said().length, 1);
  await deal.dealTick(bkk(day, '14:01')); await settle();
  assert.equal(store.dealById(d.id).state, 'off');
  assert.equal(c.said().length, 1, 'после напоминания ещё раз не пишем');
  assert.equal(live('unpaid').length, 1);
  assert.match((await c.say('скиньте реквизиты ещё раз')).join('\n'), /1234567890/);
  assert.equal(store.dealById(d.id).state, 'details');
  await c.say('передумал');
});

test('другой остров и мощный мотоцикл: первое – менеджерам, второе – всегда через кнопку', async () => {
  const c = client({ from: shift(FROM, 120), to: shift(TO, 120), time: 'пирс Донсак, на Панган' });
  const said = (await c.confirm()).join('\n');
  assert.match(said, /Заявка #/);
  assert.ok(said.includes(ZONE_RULE.ru), 'клиент сразу узнаёт, что возим только по Пхукету');
  assert.equal(store.activeDeal(c.key), null);
  // Живёт на Самуи, но заберёт в офисе: обычная бронь
  const own = client({ from: shift(FROM, 140), to: shift(TO, 140), handover: 'pickup', time: '12:00, потом едем на Самуи' });
  assert.doesNotMatch((await own.confirm()).join('\n'), /только на Пхукете/);
  await own.say('передумал');
  const m = client({ model: DUC, type: 'motorcycle', from: shift(FROM, 120), to: shift(TO, 120), handover: 'pickup', time: '15:00' });
  await m.confirm();
  assert.equal(store.activeDeal(m.key).state, 'approve');
  assert.match(live('approve').find((e) => e.chatKey === m.key).text, /категории A/);
  // «Возьму сам» — заявка у менеджеров, клиент знает
  await go(m, 'self');
  assert.equal(store.activeDeal(m.key), null);
  assert.match(m.said().join('\n'), /менеджер/);
  assert.equal(db.getRequest(live('approve').length ? 0 : store.lastDeal(m.key, 0).request_id).status, 'new');
});

test('остановили автопилот: незаконченное уходит менеджерам, чек увидит человек', async () => {
  const c = client({ from: shift(FROM, 150), to: shift(TO, 150) });
  await c.confirm(); await go(c);
  const d = store.activeDeal(c.key);
  ap.setStopped(true, boss);
  await deal.dealTick(); await settle();
  assert.equal(store.dealById(d.id).state, 'off');
  assert.equal(db.getRequest(d.request_id).status, 'new');
  ap.setStopped(false, boss);
});

/* ------------------------------------------------------------ Незанятые заявки и запрет продажи */

const { pickupTick, setReplay, readyToBook } = await import('../src/apPickup.js');
const { stopSale, allowSale, saleStops } = await import('../src/saleStop.js');
const { setDayOff } = await import('../src/daysOff.js');
const push = await import('../src/push.js');
/** Как шифрует разработчик: открытым ключом сервера */
const seal = (text) => {
  const pub = Buffer.from(push.vapidKeys().pub, 'base64url');
  const e = crypto.createECDH('prime256v1');
  e.generateKeys();
  const eph = e.getPublicKey();
  const key = Buffer.from(crypto.hkdfSync('sha256', e.computeSecret(pub), Buffer.concat([eph, pub]), 'kokon one-off sealed', 32));
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(text), c.final()]);
  return Buffer.concat([eph, iv, c.getAuthTag(), ct]).toString('base64url');
};
const noon = () => bkk(shift(todayIso(), 1), '12:00');
/** Заявка, которую создали при выключенном автопилоте: её никто не взял */
async function untaken(opts) {
  ap.setModule('pay', false, boss);
  const c = client(opts);
  await c.confirm();
  ap.setModule('pay', true, boss);
  const r = db.raw.prepare('SELECT * FROM requests WHERE client_chat_id = ? ORDER BY id DESC LIMIT 1').get(String(c.id));
  assert.equal(r.status, 'new');
  c.mark();
  return { c, r };
}

test('«не продаём до даты»: клиентам модели нет, сотрудники видят парк; срок прошёл или сняли – снова в продаже', async () => {
  const [a, b] = [shift(FROM, 200), shift(TO, 200)];
  const has = async (staff) => (await fleet.findAvailableModels('scooter', a, b, { staff })).some((o) => o.model === ADV && o.units > 0);
  assert.equal(await has(false), true);
  const day = Date.parse(`${shift(a, -3)}T12:00:00+07:00`);
  // Опечатки в пробелах и регистре не мешают
  stopSale({ model: 'honda adv350', until: shift(todayIso(), 30) }, boss);
  assert.equal(saleStops().length, 1);
  assert.equal(await has(false), true, 'после срока модель свободна');
  const near = async (staff) => (await fleet.findAvailableModels('scooter', shift(todayIso(), 2), shift(todayIso(), 4), { staff })).some((o) => o.model === ADV && o.units > 0);
  assert.equal(await near(false), false);
  assert.equal(await near(true), true);
  assert.equal(saleStops(day).length, 0);
  assert.throws(() => stopSale({ model: ADV, until: shift(todayIso(), 90) }, boss), /bad_until/);
  assert.equal(allowSale(ADV), true);
  assert.equal(allowSale(ADV), false);
  assert.equal(await near(false), true);
});

test('заявку никто не взял: автопилот ведёт её к оплате, один раз', async () => {
  const { c, r } = await untaken({ from: shift(FROM, 200), to: shift(TO, 200) });
  // Ночью и сразу после создания не трогаем
  assert.deepEqual(await pickupTick(bkk(shift(todayIso(), 1), '03:00')), []);
  assert.deepEqual((await pickupTick(noon())).filter((x) => x.id === r.id), [{ id: r.id, did: 'deal' }]);
  await settle();
  assert.equal(store.activeDeal(c.key).state, 'approve');
  assert.match(toBoss().at(-1), /Отправить реквизиты/);
  assert.equal(c.said().length, 1);
  assert.deepEqual((await pickupTick(noon())).filter((x) => x.id === r.id), []);
  await go(c);
  assert.match(c.said().join('\n'), /1234567890/);
  await c.say('передумал');
});

test('техники нет – сразу похожая; дата прошла – спрашиваем новую; отвечает человек – не вмешиваемся', async () => {
  const gone = await untaken({ model: XMAX, from: shift(todayIso(), 2), to: shift(todayIso(), 5) });
  const late = await untaken({ from: todayIso(), to: shift(todayIso(), 5) });
  const own = await untaken({ from: shift(FROM, 220), to: shift(TO, 220) });
  db.raw.prepare("INSERT INTO bot_messages (chat_key, at, who, text) VALUES (?, ?, 'manager', 'Здравствуйте, я вам помогу')").run(own.c.key, new Date(Date.now() + 1000).toISOString());
  stopSale({ model: XMAX, until: shift(todayIso(), 10) }, boss);
  const did = [...await pickupTick(noon()), ...await pickupTick(noon())];
  await settle();
  assert.equal(did.find((x) => x.id === gone.r.id)?.did, 'offer');
  assert.match(gone.c.said().join('\n'), /Honda ADV 350/);
  assert.equal(db.getSession(gone.c.key).dateFrom, gone.r.date_from);
  assert.equal(did.find((x) => x.id === late.r.id)?.did, 'dates');
  assert.match(late.c.said().join('\n'), /уже прошла/);
  assert.equal(did.some((x) => x.id === own.r.id), false);
  assert.deepEqual(own.c.said(), []);
  allowSale(XMAX);
});

test('комбо с двумя заменами из прошлой версии: план снят, клиенту – причина и то, что свободно на весь срок', async () => {
  const { comboOneSwap923 } = await import('../src/oneOffFixes.js');
  const [from, to] = [shift(FROM, 240), shift(TO, 240)];
  const { c, r } = await untaken({ from, to });
  await pickupTick(noon());
  await settle();
  const d = store.activeDeal(c.key);
  assert.equal(d.state, 'approve');
  const plan = (n) => JSON.stringify({ model: 'Honda Forza 750', segments: Array.from({ length: n }, (_, i) => ({ from: shift(from, i * 3), to: i === n - 1 ? to : shift(from, i * 3 + 2), model: ADV, plate: `847${i + 1}` })) });
  db.raw.prepare("UPDATE requests SET model = 'Honda Forza 750', combo = ?, free_units = '8471, 8472, 8473' WHERE id = ?").run(plan(3), r.id);
  // Одна замена – по правилу; эту заявку ведёт человек – оба плана остаются как есть
  const one = await untaken({ from, to }), own = await untaken({ from, to });
  db.raw.prepare('UPDATE requests SET combo = ? WHERE id = ?').run(plan(2), one.r.id);
  db.raw.prepare("UPDATE requests SET combo = ?, status = 'taken', taken_by_id = 'manager1' WHERE id = ?").run(plan(3), own.r.id);
  await comboOneSwap923();
  assert.match(db.getSetting('fix:combo-one-923'), new RegExp(`: ${r.id}; left as is: ${own.r.id}$`));
  const q = db.getRequest(r.id);
  assert.deepEqual([q.status, q.combo, q.free_units, q.date_from], ['new', null, null, from]);
  assert.equal(store.dealById(d.id).state, 'off');
  assert.equal(live('approve').some((e) => e.data?.dealId === d.id), false, 'вопрос владельцу снят');
  assert.ok(db.getRequest(one.r.id).combo && db.getRequest(own.r.id).combo);
  db.raw.prepare("UPDATE requests SET status = 'taken', taken_by_id = 'manager1' WHERE id = ?").run(one.r.id);
  c.mark();
  assert.equal((await pickupTick(noon())).find((x) => x.id === r.id)?.did, 'offer');
  await settle();
  const said = c.said().join('\n');
  assert.match(said, /не больше одного раза/);
  assert.doesNotMatch(said, /Здравствуйте/, 'посреди разговора второй раз не здороваемся');
  assert.match(said, /Honda ADV 350|Yamaha XMAX/);
  assert.doesNotMatch(said, /1234567890/);
  // Второй раз то же самое не пишем
  c.mark();
  assert.equal((await pickupTick(noon())).some((x) => x.id === r.id), false);
  await comboOneSwap923();
  assert.equal(db.getRequest(r.id).status, 'new');
  db.raw.prepare("UPDATE requests SET archived_at = ? WHERE id IN (?, ?, ?)").run(new Date().toISOString(), r.id, one.r.id, own.r.id);
});

test('вопрос, где даты и техника уже выбраны: бот отвечает на последнее сообщение ещё раз, один раз', async () => {
  const c = client();
  await c.say('Здравствуйте');
  await c.say('Можно QR для депозита, чтобы забронировать?');
  db.saveSession(c.key, { step: 'combo', vehicleType: 'scooter', dateFrom: FROM, dateTo: TO, combo: { segments: [] }, at: new Date().toISOString() });
  const id = Number(db.raw.prepare("INSERT INTO requests (created_at, channel, client_chat_id, client_name, status, kind, lang, comment) VALUES (?, 'telegram', ?, 'Test', 'new', 'question', 'ru', 'вопрос')").run(new Date().toISOString(), String(c.id)).lastInsertRowid);
  const calls = [];
  setReplay(async (chat, text) => { calls.push(text); return true; });
  const did = await pickupTick(noon());
  assert.deepEqual(did.filter((x) => x.id === id), [{ id, did: 'answer' }]);
  assert.deepEqual(calls, ['Можно QR для депозита, чтобы забронировать?']);
  await pickupTick(noon());
  assert.equal(calls.length, 1);
  assert.equal(readyToBook({ step: 'ai', dateFrom: FROM, dateTo: TO }), false);
  assert.equal(readyToBook({ step: 'ai', dateFrom: '2020-01-01', dateTo: TO, model: ADV }), false);
});

test('подхват: «Thank you» после просьбы об оплате не мешает; по заявке «Бот зовёт человека» второй раз не приходит', async () => {
  const c = client({ lang: 'en' });
  await c.say('Could you send the QR for deposit to reserve?');
  await c.say('Thank you');
  db.saveSession(c.key, { step: 'ai', vehicleType: 'scooter', dateFrom: FROM, dateTo: TO, focus: ADV, at: new Date().toISOString() });
  db.raw.prepare("INSERT INTO requests (created_at, channel, client_chat_id, client_name, status, kind, lang, comment) VALUES (?, 'telegram', ?, 'Test', 'new', 'question', 'en', 'question')").run(new Date().toISOString(), String(c.id));
  const calls = [];
  setReplay(async (chat, text) => { if (chat.chat_key === c.key) calls.push(text); return true; });
  await pickupTick(noon());
  assert.deepEqual(calls, ['Could you send the QR for deposit to reserve?']);
});

test('выдача сегодня, а офис закрыт: бот предлагает первый рабочий день, а не отправляет реквизиты', async () => {
  const day = shift(todayIso(), 1);
  const { c, r } = await untaken({ from: day, to: shift(day, 4), lang: 'en' });
  setDayOff(day, true);
  try {
    const did = await pickupTick(noon());
    await settle();
    assert.equal(did.find((x) => x.id === r.id)?.did, 'open');
    const said = c.said().join('\n');
    assert.match(said, /office is closed today/);
    assert.match(said, /Honda ADV 350/);
    assert.equal(db.getSession(c.key).dateFrom, shift(day, 1));
    assert.equal(db.getSession(c.key).dateTo, r.date_to);
    assert.equal(store.activeDeal(c.key), null);
  } finally { setDayOff(day, false); }
});

test('один QR магазина: пока не проверен – «введите сумму», проверен – сумма уже внутри', async () => {
  const f = (id, v) => `${id}${String(v.length).padStart(2, '0')}${v}`;
  const body = [f('00', '01'), f('01', '11'), f('30', f('00', 'A000000677010112') + f('01', '111111111111111') + f('02', 'TESTSHOP000001')), f('53', '764'), f('58', 'TH')].join('');
  const qr = `${body}6304${crc16(`${body}6304`)}`;
  const was = ap.requisites().thb;
  ap.saveRequisites('thb', { name: 'Test Shop', qr }, boss);
  const thb = async () => {
    const c = client({ model: XMAX });
    await c.confirm(); await go(c);
    if (store.activeDeal(c.key)?.state === 'way') { c.mark(); await deal.dealChoice({ ...c.chat?.(), key: c.key }, 'thb').catch(() => null); }
    const told = c.said().join('\n');
    store.put(store.activeDeal(c.key), { state: 'off' });
    return told;
  };
  const first_ = await thb();
  assert.match(first_, /введите сумму/, first_);
  db.setSetting('autopilot_qr_sum', '');
  await ap.autopilotRoute({ ...boss, role: 'owner' }, Object.assign(Readable.from([Buffer.from('{"qrSum":true}')]), { method: 'POST', headers: { 'content-type': 'application/json' } }), { writeHead() {}, setHeader() {}, end() {} });
  const second = await thb();
  assert.match(second, /уже внутри/, second);
  assert.doesNotMatch(second, /введите сумму/i);
  ap.saveRequisites('thb', was, boss);
});

test('номер для СБП: карта – сразу, номер спрашиваем у диспетчера один раз, ответ цифрами уходит клиенту и запоминается', async () => {
  const before = ap.requisites().rub;
  ap.saveRequisites('rub', { card: '2200 0000 0000 0004', bank: 'Test Bank', name: 'Test Owner' }, boss);
  const c = client({ from: shift(FROM, 260), to: shift(TO, 260) });
  await c.confirm();
  await go(c);
  await c.say('А можно по СБП, по номеру телефона?');
  assert.match(c.said().join('\n'), /2200/);
  assert.match(c.said().join('\n'), /уточняю/);
  const e = live('sbp')[0];
  assert.match(e.title, /Номер телефона для СБП/);
  // Опечатка в номере не проходит, вопрос остаётся
  assert.match((await alerts.decideOnPult(e.id, { act: 'sbp', value: 'own:900 000' }, { ...boss })).text, /Нужен российский номер/);
  assert.equal(ev.eventById(e.id).doneAt, null);
  c.mark();
  const said = await alerts.decideOnPult(e.id, { act: 'sbp', value: 'own:8 900 000-00-01' }, { ...boss });
  await settle();
  assert.match(said.text, /Отправил клиенту/);
  assert.match(c.said().join('\n'), /7 ?\(?900\)?/);
  assert.equal(ap.requisites().rub.phone, '79000000001');
  await c.say('передумал');
  if (!before) db.setSetting('autopilot_requisites', JSON.stringify({ ...ap.requisites(), rub: undefined }));
});

test('разовая правка: телефон к карте из зашифрованного файла; внесённый не меняем; кто ждал номер, получает его', async () => {
  const { sbpPhone906 } = await import('../src/oneOffFixes.js');
  const FLAG = 'fix:sbp-phone-906', all = ap.requisites();
  const reset = (rub) => { db.setSetting(FLAG, ''); db.setSetting('autopilot_requisites', JSON.stringify({ ...ap.requisites(), rub })); };
  const card = { card: '2200000000000004', bank: 'Test Bank', name: 'Test Owner' };
  const file = path.join(fs.mkdtempSync(path.join(process.env.DATA_DIR, 'sbp-')), 'x.txt');
  reset(card);
  fs.writeFileSync(file, 'не тот ключ');
  await sbpPhone906(file);
  assert.deepEqual([db.getSetting(FLAG) || '', ap.requisites().rub.phone || ''], ['', ''], 'чужой сервер — ничего');
  const c = client({ from: shift(FROM, 300), to: shift(TO, 300) });
  await c.confirm(); await go(c);
  await c.say('А можно по СБП, по номеру телефона?');
  assert.equal(live('sbp').length, 1);
  c.mark();
  fs.writeFileSync(file, seal(JSON.stringify({ phone: '79000000001' })));
  await sbpPhone906(file); await settle();
  assert.deepEqual([ap.requisites().rub.phone, ap.requisites().rub.card], ['79000000001', card.card]);
  assert.match(db.getSetting(FLAG), /: added$/);
  assert.equal(live('sbp').length, 0);
  const said = c.said().join('\n');
  assert.match(said, /2200/); assert.match(said, /По номеру телефона: \+?7 ?\(?900/);
  // Чек на этот телефон — наш: сверяем и карту, и номер
  assert.equal(P.sameAccount('+7 (900) ***-**-01', '79000000001'), true);
  await c.say('передумал');
  reset({ ...card, phone: '79000000002' });
  await sbpPhone906(file);
  assert.equal(ap.requisites().rub.phone, '79000000002', 'внесённый в портале не трогаем');
  reset(undefined);
  await sbpPhone906(file);
  assert.match(db.getSetting(FLAG), /no rouble details yet/);
  db.setSetting('autopilot_requisites', JSON.stringify(all));
});

test('слова клиента про СБП и дата рядом с адресом', () => {
  assert.equal(P.asksSbp('по номеру телефона можно?'), true);
  assert.equal(P.asksSbp('мой номер телефона +7 900 000-00-01'), false);
  for (const [text, time] of [['on 01.01 Test Hotel', null], ['с 02.01 Test Hotel', null], ['14:30, Test Hotel', '14:30'], ['Test Hotel 10.30', '10:30']]) {
    assert.equal(P.splitPlace(text).time || null, time, text);
  }
});

test('разовая правка: реквизиты из зашифрованного файла, модули включены, продажа остановлена; чужой сервер – ничего', async () => {
  const { autopilotOn884 } = await import('../src/oneOffFixes.js');
  const now = Date.parse('2027-01-01T20:00:00+07:00');
  const dir = fs.mkdtempSync(path.join(process.env.DATA_DIR, 'sealed-'));
  const file = path.join(dir, 'x.txt');
  fs.writeFileSync(file, 'не тот ключ');
  await autopilotOn884(file, now);
  assert.equal(db.getSetting('fix:autopilot-on-884') || '', '');
  const had = ap.requisites().thb;
  fs.writeFileSync(file, seal(JSON.stringify({ thb: { bank: 'Other Bank', account: '9999999999', name: 'OTHER' }, usdt: { network: 'TRC20', address: `T${'x'.repeat(33)}` } })));
  await autopilotOn884(file, now);
  // Внесённое в портале не трогаем
  assert.deepEqual(ap.requisites().thb, had);
  assert.match(db.getSetting('fix:autopilot-on-884'), /^done .*: on pay, discount, alerts/);
  assert.equal(ap.isOn('pay') && ap.isOn('alerts'), true);
  assert.deepEqual(saleStops(now).map((x) => x.model), ['Honda ADV 350', 'Honda Forza 300', 'Yamaha XMAX']);
  assert.equal(JSON.stringify(db.getSetting('fix:autopilot-on-884')).includes('9999'), false);
  // Второй запуск ничего не меняет
  allowSale('Honda ADV 350', now);
  await autopilotOn884(file, now);
  assert.equal(saleStops(now).length, 2);
  for (const m of ['Honda Forza 300', 'Yamaha XMAX']) allowSale(m, now);
});

test('никто не ответил: диспетчер пишет ответ своими словами в Telegram – клиент получает его', async () => {
  const c = client();
  await c.say('Здравствуйте');
  const e = ev.openEvent({ module: 'alerts', kind: 'promise', level: 'red', key: `promise:${c.key}:test`, chatKey: c.key, title: 'Бот обещал менеджера, никто не ответил', text: 'Клиент: «Можно кофр?»', data: { reply: true, own: 'answer', acts: [] }, again: true });
  c.mark();
  const said = await alerts.decideOnPult(e.id, { act: 'answer', value: 'own:Кофр есть, поставим бесплатно' }, { ...boss });
  await settle();
  assert.match(said.text, /Отправил клиенту/);
  assert.match(c.said().join('\n'), /Кофр есть/);
  assert.equal(ev.eventById(e.id).doneAt !== null, true);
});
