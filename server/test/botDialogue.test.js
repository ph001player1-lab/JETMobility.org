// Клиентский бот говорит без ошибок (решение владельца 30.12, авиационная система): семь жёстких правил вокруг ИИ.
// Разговор целиком — через Telegram, с заглушками Claude и Telegram. Случаи — из настоящих диалогов декабря
// (dialog_verdicts), имена, номера и модели выдуманные.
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
      try { body = JSON.parse(Buffer.concat(parts).toString() || '{}'); } catch { /* фото — не JSON */ }
      const out = await reply(body, req);
      res.writeHead(out === null ? 500 : 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out || { type: 'error', error: { type: 'api_error', message: 'down' } }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
};

// Claude: ответы по очереди (объект, функция от запроса или null — сбой); asked — что бот спросил
const asked = [];
let script = [];
let delay = 0;
const BLANK = { language: 'ru', intent: 'answer', reply: '', outro: '', vehicleType: '', dateFrom: '', dateTo: '', wishes: '', options: [], model: '', heard: '', heardText: '',
  handover: '', handoverTime: '', handoverClient: '', managerNote: '', handoffReason: '', unknownQuestion: '', suspicion: '' };
process.env.ANTHROPIC_BASE_URL = await serve(async (body) => {
  const text = body.messages?.[0]?.content?.map((c) => c.text || '').join('\n') || '';
  asked.push(text);
  if (delay) await new Promise((r) => setTimeout(r, delay));
  let next = script.length ? script.shift() : { reply: 'Хорошо.' };
  if (typeof next === 'function') next = next(text);
  if (next === null) return null;
  return { id: 'msg_test', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn',
    content: [{ type: 'text', text: JSON.stringify({ ...BLANK, ...next }) }], usage: { input_tokens: 10, output_tokens: 5 } };
});
const sent = [];
process.env.TELEGRAM_BOT_TOKEN = '1:test';
process.env.TELEGRAM_API_BASE = await serve((body, req) => {
  const method = req.url.split('/').pop();
  if (/^send/.test(method)) sent.push({ method, ...body });
  return { ok: true, result: { message_id: 1000 + sent.length } };
});

await import('../src/staffPortal.js');
process.env.ANTHROPIC_API_KEY = 'key-test';
const db = await import('../src/db.js');
const chats = await import('../src/botChats.js');
const { inChatOrder } = await import('../src/chatQueue.js');
const { _burstTiming } = await import('../src/burst.js');
const tg = await import('../src/channels/telegram.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const price = await import('../src/price.js');
const fleet = await import('../src/fleet.js');
const { addStatusEvent } = await import('../src/vehicleStatus.js');
const { todayIso } = await import('../src/dates.js');
const { t } = await import('../src/i18n.js');
const stumbles = await import('../src/botStumbles.js');
(await import('../src/groupTexts.js')).useRequestsLang(() => 'ru');
_burstTiming(5, 20);

const BY = { email: 'admin783@test.dev', name: 'Test Admin', role: 'admin' };
const shift = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const FROM = shift(todayIso(), 20);
const TO = shift(FROM, 9);
const FORZA = 'Honda Forza 300';
const ADV = 'Honda ADV 350';
const XMAX = 'Yamaha XMAX 300';
for (const [plate, model] of [['7831', FORZA], ['7832', ADV], ['7833', XMAX]]) saveVehicle({ plate, type: 'scooter', brand: model.split(' ')[0], model: model.split(' ').slice(1).join(' '), clientModel: model }, BY.email);
price.applyChanges({ seasons: [{ name: 'Весь год', color: '#2e86c1', periods: [{ from: '01.01', to: '31.12' }] }] }, BY);
const [season] = price.listSeasons();
price.applyChanges({ rates: [FORZA, ADV, XMAX].map((m) => ({ seasonId: season.id, scope: 'model', key: m, model: m, tiers: [900, 900, 900, 900, 900], deposit: 5000, overKm: 5 })) }, BY);
fleet.invalidateFleet();

let nextId = 78300;
let msgId = 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, what = 'ответ бота') => { for (let i = 0; i < 300; i += 1) { const v = await fn(); if (v) return v; await sleep(10); } throw new Error(`не дождались: ${what}`); };

/** Клиент в Telegram: пишет, жмёт кнопки; said() — что бот прислал ему с прошлого вопроса */
function client(lang = 'ru') {
  nextId += 1;
  const id = nextId;
  const key = `tg:${id}`;
  if (lang) db.setChatLanguage(key, lang);
  const from = { id, first_name: 'Test', username: `test_client_${id}` };
  let seen = sent.length;
  const mine = () => sent.slice(seen).filter((m) => String(m.chat_id) === String(id));
  const text = (m) => String(m.text || m.caption || '').replace(/<[^>]+>/g, '');
  // Как сервер (index.js, runUpdate): по очереди чата, кроме простого текста, пока ИИ думает
  const post = (msg) => {
    const update = { message: { message_id: msgId += 1, chat: { id, type: 'private' }, from, date: Math.floor(Date.now() / 1000), ...msg } };
    return inChatOrder(tg.joinsThinking(update) ? null : key, () => tg.handleTelegramPrivateMessage(update.message));
  };
  const c = {
    id, key, post,
    mark: () => { seen = sent.length; },
    said: () => mine().map(text),
    raw: mine,
    session: () => db.getSession(key),
    /** Написать и дождаться ответа (n сообщений) */
    say: async (v, n = 1) => { c.mark(); await post({ text: v }); if (n) await waitFor(() => mine().length >= n, `«${v}»`); await settle(key); return c.said(); },
    press: async (data, { messageId = 500, caption = '' } = {}) => {
      const [action, ...rest] = data.split(':');
      await inChatOrder(key, () => tg.handleTelegramClientCallback({ id: String(msgId += 1), data, from, message: { message_id: messageId, chat: { id }, caption } }, action, rest.join(':')));
      return c.said();
    }
  };
  return c;
}
/** Дождаться, пока чат успокоится */
const settle = async (key) => { let n = -1; for (let i = 0; i < 40 && n !== sent.length; i += 1) { n = sent.length; await sleep(25); } return key; };
const requestsOf = (id) => db.raw.prepare('SELECT * FROM requests WHERE client_chat_id = ? ORDER BY id').all(String(id));
const notesOf = (id) => db.raw.prepare('SELECT text FROM request_notes WHERE request_id = ? ORDER BY id').all(id).map((r) => r.text);
/** Тип и даты известны, модели показаны — как после подбора */
const shownTo = (c, extra = {}) => db.saveSession(c.key, { step: 'ai', at: new Date().toISOString(), vehicleType: 'scooter', dateFrom: FROM, dateTo: TO, shown: [FORZA, ADV], lastShown: [FORZA, ADV], ...extra });

/* ------------------------------------------------ 1. Один ответ на всё, двойное нажатие — одно */

test('клиент дописал, пока ИИ думал, — один ответ на всё, а не два подряд', async () => {
  const c = client();
  shownTo(c);
  delay = 120;
  asked.length = 0;
  script = [{ reply: 'Ответ только на первое.' }, { reply: 'Ответ на оба вопроса: да, шлемы даём, да, можно на Самуи.' }];
  c.mark();
  c.post({ text: 'Шлемы есть?' });
  await waitFor(() => asked.length === 1, 'первый запрос к ИИ');
  c.post({ text: 'И на Самуи можно?' });
  await waitFor(() => c.said().length, 'ответ');
  await settle(c.key);
  delay = 0;
  assert.deepEqual(c.said(), ['Ответ на оба вопроса: да, шлемы даём, да, можно на Самуи.']);
  assert.equal(asked.length, 2, 'ИИ подумал ещё раз — над обоими сообщениями');
  assert.match(asked[1], /Шлемы есть\?[\s\S]*И на Самуи можно\?/);
});

test('пока ИИ думал, разговор взял менеджер — бот молчит', async () => {
  const c = client();
  shownTo(c);
  delay = 100;
  asked.length = 0;
  script = [{ reply: 'Поздний ответ бота.' }];
  c.mark();
  c.post({ text: 'Сколько стоит залог?' });
  await waitFor(() => asked.length === 1);
  chats.holdChat(c.key, BY);
  await sleep(200);
  delay = 0;
  assert.deepEqual(c.said(), []);
});

test('«старт» два раза подряд — одно приветствие; посреди разговора бот не здоровается заново', async () => {
  const c = client();
  c.mark();
  await c.post({ text: '/start' });
  await c.post({ text: '/start' });
  await settle(c.key);
  assert.deepEqual(c.said(), [t('ru', 'lead_hello')]);
  script = [{ reply: 'Скутер или мотоцикл?' }];
  await c.say('хочу взять байк');
  const [again] = await c.say('/start');
  assert.equal(again, t('ru', 'lead_ask'));
});

test('«Хочу этот» два раза за секунду — один вопрос «как и когда»', async () => {
  const c = client();
  shownTo(c);
  c.mark();
  const press = { messageId: 777, caption: `${FORZA}\n9 000 ฿` };
  await Promise.all([c.press(`pick:${FORZA}`, press), c.press(`pick:${FORZA}`, press)]);
  await settle(c.key);
  const asks = () => c.said().filter((x) => /Почти готово/.test(x)).length;
  assert.equal(asks(), 1, c.said().join('\n---\n'));
  assert.equal(c.session().step, 'when');
  const total = c.said().length;
  // Кнопка под другим сообщением с той же моделью сразу после — тоже молча
  await c.press(`pick:${FORZA}`, { messageId: 778, caption: FORZA });
  await settle(c.key);
  assert.equal(c.said().length, total);
});

test('«Хочу этот» под старым фото после «старт»: бот помнит модель и спрашивает даты, а не здоровается', async () => {
  const c = client();
  await c.say('/start');
  c.mark();
  await c.press(`pick:${ADV}`, { messageId: 801, caption: ADV });
  await settle(c.key);
  assert.equal(c.said().length, 1);
  assert.match(c.said()[0], /Honda ADV 350.*На какие даты/);
  assert.equal(c.session().focus, ADV);
});

/* ------------------------------------------------ 2. Сторож на выходе */

test('почти тот же ответ второй раз, английские слова, не тот язык — ИИ переписывает, клиент брака не видит', async () => {
  const c = client();
  shownTo(c);
  const long = 'У нас есть Honda Forza 300 и Honda ADV 350, оба свободны на ваши даты. Какой больше нравится?';
  script = [{ reply: long }];
  assert.deepEqual(await c.say('что посоветуете для двоих'), [long]);
  asked.length = 0;
  script = [{ reply: `${long} 🙂` }, { reply: 'Для двоих удобнее Forza: сиденье шире.' }];
  assert.deepEqual(await c.say('а для дальних поездок?'), ['Для двоих удобнее Forza: сиденье шире.']);
  assert.equal(asked.length, 2);
  script = [{ reply: 'Самый economical вариант — Honda ADV 350.' }, { reply: 'Самый экономичный вариант — Honda ADV 350.' }];
  assert.deepEqual(await c.say('что дешевле по бензину'), ['Самый экономичный вариант — Honda ADV 350.']);
  script = [{ reply: 'Sure! Both scooters are free for your dates.' }, { reply: 'Да, оба скутера свободны на ваши даты.' }];
  assert.deepEqual(await c.say('они точно есть?'), ['Да, оба скутера свободны на ваши даты.']);
});

test('приветствие посреди разговора бот не пишет', async () => {
  const c = client();
  shownTo(c);
  script = [{ reply: 'Залог 5 000 ฿, вернём в день сдачи.' }];
  await c.say('какой залог');
  script = [{ reply: 'Здравствуйте! 👋 Да, шлемы бесплатно.' }];
  assert.deepEqual(await c.say('а шлемы платные?'), ['Да, шлемы бесплатно.']);
});

test('вопрос уже у менеджера — «Передать?» второй раз не спрашиваем', async () => {
  const c = client();
  shownTo(c);
  script = [{ intent: 'offer_manager', reply: 'Такие условия решает менеджер. Передать ему ваш вопрос?', handoffReason: 'other', managerNote: 'wants to pay by card' }];
  assert.match((await c.say('можно оплатить картой в рассрочку?'))[0], /Передать/);
  script = [];
  await c.say('Escalate it please');
  assert.equal(requestsOf(c.id).length, 1, '«Escalate it please» — это согласие');
  script = [{ intent: 'offer_manager', reply: 'Скидку решает менеджер. Передать ему?', handoffReason: 'other', managerNote: 'asks for a free helmet' }];
  const said = (await c.say('и шлем в подарок?')).join('\n');
  assert.doesNotMatch(said, /Передать/);
  assert.match(said, /уже у менеджера/);
});

/* ------------------------------------------------ 3. Карточка заявки один раз и на языке клиента */

test('карточка — один раз; вопрос — короткое «Всё верно?»; поменялось время — только эта строка', async () => {
  const c = client();
  shownTo(c);
  await c.press(`pick:${FORZA}`, { messageId: 900, caption: FORZA });
  script = [{ intent: 'book', model: FORZA, handover: 'delivery', handoverTime: 'today around 14:00, villa in Rawai', handoverClient: 'около 14:00, вилла в Раваи' }];
  const card = (await c.say('привезите на виллу в Раваи около 14')).join('\n');
  assert.match(card, /Проверьте|Скутер/);
  assert.match(card, /Доставка: около 14:00, вилла в Раваи/, 'клиент видит свой язык');
  assert.doesNotMatch(card, /today|around/);
  script = [{ reply: 'Да, залог вернём сразу после осмотра.' }];
  const short = (await c.say('залог сразу вернёте?')).join('\n');
  assert.match(short, /^Да, залог вернём сразу после осмотра\.\n\n/);
  assert.doesNotMatch(short, /Forza|Доставка|9[\s\u00a0]?000/, 'карточка второй раз не нужна');
  assert.deepEqual(c.raw().at(-1).reply_markup.inline_keyboard.flat().map((b) => b.callback_data)[0], 'confirm:yes');
  script = [{ intent: 'answer', reply: 'Хорошо.', handover: 'delivery', handoverTime: '16:00, villa in Rawai', handoverClient: '16:00, вилла в Раваи' }];
  const changed = (await c.say('лучше в 16:00')).join('\n');
  assert.match(changed, /Поменял[\s\S]*16:00, вилла в Раваи/);
  assert.doesNotMatch(changed, /Forza/);
  await c.press('confirm:yes', { messageId: 901 });
  await settle(c.key);
  const [r] = requestsOf(c.id);
  assert.ok(r, c.said().join('\n---\n'));
  assert.equal(r.model, FORZA);
  assert.equal(r.handover_time, '16:00, villa in Rawai', 'группе — на её языке');
});

test('место без времени — бот один раз спрашивает время и помнит место', async () => {
  const c = client();
  shownTo(c);
  await c.press(`pick:${FORZA}`, { messageId: 910, caption: FORZA });
  script = [{ intent: 'book', model: FORZA, handover: 'delivery', handoverTime: 'hotel Andaman, time not specified yet', handoverClient: 'отель Андаман' }];
  assert.equal((await c.say('в отель Андаман'))[0], t('ru', 'when_ask_time'));
  script = [{ intent: 'book', model: FORZA, handover: 'delivery', handoverTime: '10:00', handoverClient: 'в 10:00' }];
  const card = (await c.say('в 10')).join('\n');
  assert.match(card, /Доставка: в 10:00, отель Андаман/);
  assert.equal(c.session().handoverTime, '10:00, hotel Andaman');
});

/* ------------------------------------------------ 4. Наличие */

test('период свободен, только если одна и та же машина свободна весь срок', async () => {
  const days = Array.from({ length: 6 }, (_, i) => shift(FROM, i));
  // Первая свободна 1–3-й день, вторая — 4–6-й: раньше выходило «свободна все шесть дней»
  assert.deepEqual(fleet.unitRanges([[1, 1, 1, 0, 0, 0], [0, 0, 0, 1, 1, 1]], days), [{ from: days[0], to: days[2] }, { from: days[3], to: days[5] }]);
  assert.deepEqual(fleet.unitRanges([[1, 1, 1, 1, 0, 0], [0, 1, 1, 0, 0, 0], [1, 1, 1, 1, 0, 0]], days), [{ from: days[0], to: days[3] }], 'вложенные и одинаковые — один раз');
  assert.deepEqual(fleet.unitRanges([[0, 0, 0, 0, 0, 0]], days), []);
});

test('модель занята — бот говорит «не на все даты свободна», а не «только что забронировали»', async () => {
  const c = client();
  addStatusEvent({ plate: '7833' }, { kind: 'reserve', from: shift(FROM, 2), to: shift(FROM, 4), clientName: 'Test Other', clientPhone: '+66 80 000 4783' }, BY);
  fleet.invalidateFleet();
  shownTo(c, { shown: [XMAX, ADV], lastShown: [XMAX, ADV] });
  c.mark();
  await c.press(`pick:${XMAX}`, { messageId: 920, caption: XMAX });
  await settle(c.key);
  assert.match(c.said().join('\n'), /XMAX 300/);
  assert.doesNotMatch(c.said().join('\n'), /только что забронировали/);
});

/* ------------------------------------------------ 5. Выбор модели */

test('короткое название — выбор; вопрос про другую модель — не выбор', async () => {
  const c = client();
  shownTo(c);
  script = [{ intent: 'book', model: '', reply: '' }];
  await c.say('беру форзу 300');
  assert.equal(c.session().model, FORZA);
  assert.equal(c.session().step, 'when');
  script = [{ reply: 'ADV 350 выше и мягче на плохой дороге. Куда привезти Forza?' }];
  await c.say('а чем адв 350 лучше?');
  assert.equal(c.session().model, FORZA, 'вопрос модель не меняет');
});

test('«да» на предложенную модель — она и есть, без «какой вариант?»', async () => {
  const c = client();
  shownTo(c);
  script = [{ reply: 'Тогда советую Honda ADV 350. Оформляем?' }];
  await c.say('дорога будет плохая');
  script = [{ intent: 'book', model: FORZA, reply: '' }];
  await c.say('Да');
  assert.equal(c.session().model, ADV);
});

/* ------------------------------------------------ 6. Не знает — сразу менеджер */

test('бот не знал ответа — вопрос сразу у менеджеров, один раз', async () => {
  const c = client();
  shownTo(c);
  script = [{ reply: 'Уточню у менеджера, он ответит здесь. Какая модель больше нравится?', unknownQuestion: 'Какого года Forza 300?' }];
  await c.say('какого года форза?');
  const [q] = await waitFor(() => { const list = requestsOf(c.id); return list.length ? list : null; }, 'вопрос менеджерам');
  assert.equal(q.kind, 'question');
  assert.match(q.comment, /Какого года Forza 300\?/);
  script = [{ reply: 'Менеджер ответит здесь, вопрос уже у него. А какие планы на поездку?', unknownQuestion: 'Какого года Forza 300' }];
  await c.say('так какой год?');
  assert.equal(requestsOf(c.id).length, 1);
  assert.equal(notesOf(q.id).filter((x) => /Какого года/.test(x)).length, 0, 'второй раз тот же вопрос не пишем');
});

/* ------------------------------------------------ 7. Два сбоя подряд — человек */

test('«вы меня не поняли» дважды — бот сам зовёт менеджера и больше не переспрашивает', async () => {
  const c = client();
  shownTo(c);
  script = [{ reply: 'Forza или ADV?' }];
  await c.say('вы меня не поняли');
  assert.equal(requestsOf(c.id).length, 0, 'один сбой — ещё не повод');
  asked.length = 0;
  const said = (await c.say('я же написал, мне нужен другой')).join('\n');
  assert.match(said, /Позвал менеджера/);
  assert.equal(asked.length, 0);
  const [q] = requestsOf(c.id);
  assert.match(q.comment, /Бот не справился/);
  assert.equal(stumbles.stumblesSince(new Date(Date.now() - 60000).toISOString()).filter((x) => x.called).length, 1);
});

test('залог рублёвым переводом: ИИ согласился дважды — клиент видит правило, а не обещание; про аренду рублями отвечаем как обычно', async () => {
  const c = client();
  shownTo(c);
  script = [{ reply: 'Залог 5 000 ฿, вернём в день сдачи.' }];
  await c.say('Какой залог за ADV?');
  asked.length = 0;
  script = [{ reply: 'Да, конечно! Скутер привезём к отелю.' }, { reply: 'Залог можно перевести рублями на Сбер. Скутер привезём к отелю.' }];
  const said = (await c.say('Можно рублями на сбер?')).join('\n');
  assert.match(asked[1], /rouble bank transfer/, 'ИИ попросили переписать');
  assert.match(said, /Рублёвым переводом залог не принимаем/);
  assert.match(said, /привезём к отелю/, 'остальной ответ на месте');
  assert.ok(!/можно перевести рублями/.test(said));
  asked.length = 0;
  script = [{ reply: 'Аренду можно перевести рублями на Сбер.' }];
  assert.deepEqual(await c.say('А аренду рублями переводом?'), ['Аренду можно перевести рублями на Сбер.']);
  assert.equal(asked.length, 1);
});

test('ИИ не ответил два раза подряд — тоже человек, а не меню по кругу', async () => {
  const c = client();
  shownTo(c);
  script = [null, null, null, null, null, null];
  await c.say('какой скутер лучше для новичка?');
  script = [null, null, null, null, null, null];
  const said = (await c.say('ну так какой посоветуете?')).join('\n');
  script = [];
  assert.match(said, /Позвал менеджера/);
});

/* ------------------------------------------------ 8. Клиент пришёл в офис */

test('«я в офисе» (код с табло) — бот отвечает без ИИ, менеджеру вопрос сразу; повтор не дублируется', async () => {
  const { ARRIVED_TEXT } = await import('../src/botArrived.js');
  const c = client('en');
  shownTo(c);
  asked.length = 0;
  const said = (await c.say(ARRIVED_TEXT)).join('\n');
  assert.equal(asked.length, 0, 'ИИ не нужен');
  assert.ok(said.includes(t('en', 'at_office').split('\n')[0].replace(/<[^>]+>/g, '').slice(0, 20)), said);
  const [q] = requestsOf(c.id);
  assert.equal(q.kind, 'question');
  assert.match(q.comment, /офис/i);
  script = [{ language: 'en', reply: 'The manager is coming to you.' }];
  await c.say('I am in the office, where is everybody');
  assert.equal(requestsOf(c.id).length, 1, 'второй карточки нет');
});

/* ------------------------------------------------ 9. День, когда офис не работает (решение владельца 31.12) */

test('офис сегодня закрыт: бот говорит об этом первым сообщением и один раз, заявку принимает, ИИ предупреждён', async () => {
  const { setDayOff, dayName, dayOffVars } = await import('../src/daysOff.js');
  const { ARRIVED_TEXT } = await import('../src/botArrived.js');
  const today = todayIso();
  setDayOff(today, true);
  setDayOff(FROM, true);
  try {
    const c = client();
    asked.length = 0;
    script = [{ reply: 'Скутеры есть от 900 ฿ в сутки. На какие даты?' }];
    assert.deepEqual(await c.say('Здравствуйте, скутер на сегодня есть?', 2), [
      t('ru', 'day_off_hello', dayOffVars(today, 'ru')), 'Скутеры есть от 900 ฿ в сутки. На какие даты?']);
    assert.match(asked[0], /Office: CLOSED ALL DAY TODAY/);
    script = [{ reply: 'Да, шлемы входят.' }];
    assert.deepEqual(await c.say('Шлемы входят?'), ['Да, шлемы входят.'], 'второй раз за день не повторяем');

    // Карточка заявки: выдача в закрытый день — «менеджер подтвердит отдельно»
    db.setChatLanguage(c.key, 'ru');
    db.saveSession(c.key, { step: 'when', at: new Date().toISOString(), lead: true, vehicleType: 'scooter', dateFrom: FROM, dateTo: TO, model: FORZA, handover: 'pickup' });
    script = [{ intent: 'book', model: FORZA, handover: 'pickup', handoverTime: '11:00', handoverClient: '11:00', reply: '' }];
    const card = (await c.say('Заберу в 11:00')).join('\n');
    assert.ok(card.includes(t('ru', 'day_off_start', { date: dayName(FROM, 'ru') })), card);
    await c.press('confirm:yes');
    const done = (await settle(c.key), c.said().join('\n'));
    assert.match(done, /наш офис не работает/);
    assert.doesNotMatch(done, /скоро свяжется|19:00/);
    assert.equal(requestsOf(c.id).filter((r) => r.kind !== 'question').length, 1, 'заявка принята');

    // «Я в офисе» — менеджера зовём, но «подойдёт через минуту» не обещаем
    const d = client('en');
    shownTo(d);
    assert.deepEqual(await d.say(ARRIVED_TEXT), [t('en', 'at_office_off', dayOffVars(today, 'en'))]);
    assert.equal(requestsOf(d.id)[0].kind, 'question');
  } finally {
    setDayOff(today, false);
    setDayOff(FROM, false);
  }
  const e = client();
  script = [{ reply: 'На какие даты?' }];
  assert.deepEqual(await e.say('Нужен скутер'), ['На какие даты?'], 'на следующий день — как обычно');
});

/* ------------------------------------------------ Замена техники посреди аренды (01.01.2027) */

test('клиент просит поменять байк: день, который календарь не подтвердил, до клиента не доходит; менеджер видит проверку', async () => {
  const today = todayIso();
  const PHONE = '+66 80 000 0077';
  for (const [plate, model] of [['7841', ADV], ['7842', XMAX]]) saveVehicle({ plate, type: 'scooter', brand: model.split(' ')[0], model: model.split(' ').slice(1).join(' '), clientModel: model }, 'test');
  addStatusEvent({ plate: '7841' }, { kind: 'rent', from: shift(today, -3), to: shift(today, 1), clientName: 'Test Ann', clientPhone: PHONE }, BY);
  addStatusEvent({ plate: '7842' }, { kind: 'reserve', from: shift(today, 1), to: shift(today, 6), clientName: 'Test Ann', clientPhone: PHONE }, BY);
  addStatusEvent({ plate: '7842' }, { kind: 'reserve', from: shift(today, 5), to: shift(today, 9), clientName: 'Test Bob', clientPhone: '+66 80 000 0078' }, BY);
  fleet.invalidateFleet();
  const c = client();
  const r = db.createRequest({ channel: 'telegram', kind: 'booking', clientChatId: String(c.id), clientName: 'Test Ann', clientPhone: PHONE, lang: 'ru', model: ADV, vehicleType: 'scooter', dateFrom: shift(today, -3), dateTo: shift(today, 1) });
  db.raw.prepare("UPDATE requests SET status = 'taken', taken_by_id = 1, taken_by_name = 'Test Ben' WHERE id = ?").run(r.id);
  db.saveSession(c.key, { step: 'ai', at: new Date().toISOString() });
  const bad = (n) => `${Number(shift(today, n).slice(8))}.${shift(today, n).slice(5, 7)}`;
  const turn = { intent: 'manager', handoffReason: 'current_rental', managerNote: 'Client wants to swap the bike' };
  asked.length = 0;
  script = [{ ...turn, reply: `Передаю менеджеру. Подойдёт ли вам ${bad(2)}?` }, { ...turn, reply: `Передаю менеджеру вашу просьбу. Может быть, вам удобно ${bad(3)}?` }];
  const said = (await c.say('Давайте завтра поменяем байк')).join('\n');
  assert.match(asked[0], /do NOT name or suggest any day/, 'ИИ знает, что дня пока нет');
  assert.match(asked[1], /calendar does not confirm/, 'черновик вернули переписать');
  assert.match(said, /Передаю менеджеру вашу просьбу/);
  assert.match(said, /Менеджер проверит, когда техника свободна/);
  assert.equal(said.includes(bad(3)) || said.includes(bad(2)), false, said);
  const notes = db.raw.prepare("SELECT text FROM request_notes UNION ALL SELECT comment FROM requests WHERE kind = 'question'").all().map((x) => x.text || '').join('\n');
  assert.match(notes, /Проверено по календарю: у клиента Honda ADV 350 7841/);
  assert.match(notes, /7842 с \d\d\.\d\d ждёт другой клиент/);
});

test('комбо и карточка: «1🔀», «Confirm», «пришлите QR» — ответ с первого раза; обещал карточку — карточка приходит', async () => {
  const { comboPlan } = await import('../src/combo.js');
  const from = shift(todayIso(), 60), to = shift(from, 9);
  addStatusEvent({ plate: '7831' }, { kind: 'reserve', from: shift(from, 7), to, clientName: 'Test Other', clientPhone: '+66 80 000 0009' }, BY);
  fleet.invalidateFleet();
  const combo = await comboPlan(FORZA, from, to, { vehicleType: 'scooter' });
  assert.ok(combo?.segments.length === 2, 'комбо есть');
  const place = { handover: 'delivery', handoverTime: 'to the hotel at 11:00', whenAsked: true };
  const at = (c, step) => db.saveSession(c.key, { step, lead: true, vehicleType: 'scooter', dateFrom: from, dateTo: to, combo, ...place, at: new Date().toISOString() });

  // «1🔀» → карточка без ИИ; «Confirm» → заявка
  let c = client('en');
  at(c, 'combo');
  asked.length = 0;
  let said = await c.say('1🔀');
  assert.match(said.at(-1), /Is everything correct/);
  assert.equal(c.session().step, 'confirm');
  await c.say('Comfirm, thank you');
  assert.equal(requestsOf(c.id).length, 1, 'заявка с первого подтверждения');
  assert.equal(asked.length, 0, 'ИИ для этого не нужен');

  // Клиент успел спросить другое (шаг «ai»), ИИ понял «беру» — карточка в том же ответе
  c = client('en');
  at(c, 'ai');
  script = [{ language: 'en', intent: 'book', model: FORZA, reply: 'Great, the combo it is. Please check and confirm the request below.' }];
  said = await c.say('I like this plan, let us take it', 2);
  assert.match(said.at(-1), /Is everything correct/);
  assert.equal(c.session().step, 'confirm');
  await c.say('Please send me the QR code to pay now');
  assert.equal(requestsOf(c.id).length, 1);

  // ИИ ответил на вопрос и пообещал карточку ниже — обещанное приходит
  c = client('en');
  at(c, 'ai');
  script = [{ language: 'en', intent: 'answer', reply: 'Delivery at 11:00 is fine. Please confirm the request card below.' }];
  said = await c.say('Will the driver come at 11?', 2);
  assert.match(said.at(-1), /Is everything correct/);
});
