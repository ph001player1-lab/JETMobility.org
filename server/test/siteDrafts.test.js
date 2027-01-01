// Бронь с сайта через WhatsApp или Telegram: сайт сохраняет черновик под кодом (JM-XXXXX), клиент
// сам пишет нам с этим кодом, бот создаёт заявку обычным путём. Данные — выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
// Порядок загрузки — как у сервера (index.js → staffPortal.js): у модулей есть взаимные импорты
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const { handleClientText, SITE_DRAFT_WAIT } = await import('../src/client.js');
const drafts = await import('../src/siteDrafts.js');
const { publicRoute } = await import('../src/publicApi.js');
const { chatForRequest } = await import('../src/botChats.js');
(await import('../src/groupTexts.js')).useRequestsLang(() => 'ru');

SITE_DRAFT_WAIT.ms = 0;

function fakeChat(channel, id, extra = {}) {
  const out = [];
  const ui = {
    b: (s) => s, esc: (s) => s, restartHint: () => '',
    send: async (text) => { out.push({ text, options: [] }); },
    choices: async (text, options) => { out.push({ text, options: options.map((o) => o.id) }); },
    ack: async () => {}, closeChoices: async () => {}
  };
  const key = channel === 'whatsapp' ? `wa:${id}` : `tg:${id}`;
  return { chat: { channel, key, id, name: 'Test Client', ui, ...extra }, out, last: () => out[out.length - 1] };
}

const lastRequest = (chatId) => db.raw.prepare('SELECT * FROM requests WHERE client_chat_id = ? ORDER BY id DESC LIMIT 1').get(String(chatId));
const draft = (data) => ({ type: 'car', model: 'Test Car', from: '2027-03-10', to: '2027-03-15', lang: 'ru', ...data });

const post = (body, host = 'jetmobility.org') => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
  method: 'POST', headers: { 'content-type': 'application/json', host }, socket: { remoteAddress: '203.0.113.7' }
});
function fakeRes() {
  const res = { status: 0, body: null };
  res.writeHead = (s) => { res.status = s; return res; };
  res.setHeader = () => {};
  res.end = (b) => { res.body = b ? JSON.parse(String(b)) : null; };
  return res;
}

test('код в сообщении: WhatsApp «Код заявки: JM-…» и Telegram «/start bk_…»', () => {
  assert.equal(drafts.draftCodeIn('Здравствуйте! Хочу забронировать…\n\nКод заявки: JM-4K7QX'), '4K7QX');
  assert.equal(drafts.draftCodeIn('Booking code: jm-4k7qx'), '4K7QX');
  assert.equal(drafts.draftCodeIn('/start bk_4K7QX'), '4K7QX');
  // Похожие символы (0, O, 1, I, L) в код не входят; без кода — null
  assert.equal(drafts.draftCodeIn('Код заявки: JM-40OIL'), null);
  assert.equal(drafts.draftCodeIn('/start'), null);
  assert.equal(drafts.draftCodeIn('просто текст'), null);
});

test('WhatsApp: клиент прислал код — заявка с датами, моделью и адресом, черновик закрыт', async () => {
  drafts.saveDraft('WA2CD', draft({ stay: 'Test Hotel, Patong', message: 'нужно детское кресло', handover: 'delivery', delivery: ['to'], estimateThb: 7500 }), 'wa');
  const c = fakeChat('whatsapp', '66810000101', { phone: '+66810000101' });
  await handleClientText(c.chat, 'Здравствуйте! Хочу забронировать Test Car с 10 мар. по 15 мар.\nДоставка: Test Hotel, Patong\n\nКод заявки: JM-WA2CD');
  const r = lastRequest('66810000101');
  assert.ok(r, 'заявка создана');
  assert.equal(r.channel, 'whatsapp');
  assert.equal(r.model, 'Test Car');
  assert.equal(r.date_from, '2027-03-10');
  assert.equal(r.date_to, '2027-03-15');
  assert.equal(r.client_stay, 'Test Hotel, Patong');
  assert.equal(r.handover, 'delivery');
  assert.match(r.comment || '', /детское кресло/);
  // Ответ клиенту: заявка принята, цена и адрес; доставка — спрашиваем время
  const reply = c.last().text;
  assert.match(reply, new RegExp(`#${r.id}`));
  assert.match(reply, /7 500/);
  assert.match(reply, /Test Hotel, Patong/);
  assert.equal(db.getSession(c.chat.key).step, 'siteWhen');
  const d = drafts.draftByCode('WA2CD');
  assert.ok(d.claimedAt);
  assert.equal(d.requestId, r.id);
  assert.equal(d.channel, 'whatsapp');

  // Ответ на «к какому времени» — в заявку
  await handleClientText(c.chat, 'к 14:00');
  assert.match(db.getRequest(r.id).handover_time || '', /к 14:00/);
  assert.equal(db.getSession(c.chat.key)?.step || null, null);

  // Тот же код ещё раз из того же чата — «заявка уже есть», новой нет
  const before = db.raw.prepare('SELECT COUNT(*) n FROM requests').get().n;
  await handleClientText(c.chat, 'Код заявки: JM-WA2CD');
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM requests').get().n, before);
});

test('Telegram: «/start bk_…» — заявка без доставки, сразу дальше', async () => {
  drafts.saveDraft('TG3EF', draft({ type: 'scooter', model: 'Test Scooter', lang: 'en' }), 'tg');
  const c = fakeChat('telegram', 70001, { username: 'test_client' });
  await handleClientText(c.chat, '/start bk_TG3EF');
  const r = lastRequest(70001);
  assert.ok(r);
  assert.equal(r.channel, 'telegram');
  assert.equal(r.model, 'Test Scooter');
  assert.equal(r.vehicle_type, 'scooter');
  assert.notEqual(db.getSession(c.chat.key)?.step, 'siteWhen');
  // Язык — из черновика (сайт был на английском)
  assert.equal(db.getChatLanguage(c.chat.key), 'en');
});

test('чужой или старый код — бот читает сообщение как обычно, заявку по коду не создаёт', async () => {
  drafts.saveDraft('PDX4G', draft({}), 'wa', Date.now() - 4 * 86400000);
  assert.equal(drafts.draftByCode('PDX4G').fresh, false);
  const c = fakeChat('telegram', 70002);
  await handleClientText(c.chat, '/start bk_PDX4G');
  assert.equal(lastRequest(70002), undefined);

  // Код, уже занятый другим чатом, — тоже не наш
  drafts.saveDraft('USE5H', draft({}), 'tg');
  const a = fakeChat('telegram', 70003);
  await handleClientText(a.chat, '/start bk_USE5H');
  assert.ok(lastRequest(70003));
  const b = fakeChat('telegram', 70004);
  await handleClientText(b.chat, '/start bk_USE5H');
  assert.equal(lastRequest(70004), undefined);
});

test('вопрос из формы «Связаться с нами» в Telegram: бот отвечает на текст вопроса', async () => {
  drafts.saveDraft('QQ6JK', { kind: 'question', message: 'Можно ли взять машину без депозита?', lang: 'ru' }, 'tg');
  const c = fakeChat('telegram', 70005);
  await handleClientText(c.chat, '/start bk_QQ6JK');
  assert.ok(c.out.length > 0, 'бот ответил');
  assert.ok(drafts.draftByCode('QQ6JK').claimedAt);
});

test('POST /api/public/draft: черновик без контактов, проверки кода, типа и дат', async () => {
  const route = publicRoute('POST', '/api/public/draft');
  const res = fakeRes();
  await route(post({ code: 'AP7MN', via: 'tg', type: 'car', model: 'Test Car', from: '2099-01-10', to: '2099-01-12', stay: 'Test Villa', delivery: ['to', 'back'], lang: 'ru', refs: [] }), res);
  assert.equal(res.status, 200);
  const d = drafts.draftByCode('AP7MN');
  assert.equal(d.via, 'tg');
  assert.equal(d.data.model, 'Test Car');
  assert.equal(d.data.stay, 'Test Villa');
  assert.deepEqual(d.data.delivery, ['to', 'back']);
  assert.equal(d.data.handover, 'delivery');
  assert.equal(d.data.host, 'jetmobility.org');
  assert.equal(d.data.phone, undefined);

  await assert.rejects(route(post({ code: 'BAD0', type: 'car', model: 'X', from: '2099-01-10', to: '2099-01-12' }), fakeRes()), { code: 'invalid_code' });
  await assert.rejects(route(post({ code: 'AP8MN', type: 'boat', model: 'X', from: '2099-01-10', to: '2099-01-12' }), fakeRes()), { code: 'invalid_type' });
  await assert.rejects(route(post({ code: 'AP9MN', type: 'car', model: 'X', from: '2099-01-12', to: '2099-01-10' }), fakeRes()));
  // Вопрос: только текст
  const q = fakeRes();
  await route(post({ code: 'QA2MN', via: 'tg', kind: 'question', message: 'Есть ли детские кресла?' }), q);
  assert.equal(drafts.draftByCode('QA2MN').data.kind, 'question');
  await assert.rejects(route(post({ code: 'QA3MN', via: 'tg', kind: 'question', message: '' }), fakeRes()), { code: 'message_required' });
  // Ловушка для роботов — ответ «ок», черновика нет
  await route(post({ code: 'HP4MN', type: 'car', model: 'X', from: '2099-01-10', to: '2099-01-12', website: 'spam' }), fakeRes());
  assert.equal(drafts.draftByCode('HP4MN'), null);
});

test('неотправленные черновики и числа для отчёта Маркетинга', () => {
  const t0 = Date.parse('2027-05-01T05:00:00Z');
  drafts.saveDraft('RP2AB', draft({}), 'wa', t0);
  drafts.saveDraft('RP3AB', draft({}), 'tg', t0 + 60000);
  drafts.claimDraft('RP3AB', { chatKey: 'tg:1', channel: 'telegram', requestId: null });
  const from = '2027-05-01T00:00:00.000Z';
  const to = '2027-05-02T00:00:00.000Z';
  // Только что нажали — ещё не «не отправили» (ждём 30 минут)
  assert.equal(drafts.unsentDrafts(from, to, t0 + 5 * 60000).length, 0);
  const later = t0 + 2 * 3600000;
  assert.deepEqual(drafts.unsentDrafts(from, to, later).map((d) => d.code), ['RP2AB']);
  assert.deepEqual(drafts.draftCounts(from, to, later), { made: 2, wa: 0, tg: 1, unsent: 1 });
});

test('заявка «только телефон» находит чат WhatsApp по последним цифрам номера', () => {
  db.raw.prepare(`INSERT INTO bot_chats (chat_key, channel, address, name, phone, created_at, last_at, last_client_at)
    VALUES ('wa:66812340000', 'whatsapp', '66812340000@s.whatsapp.net', 'Test', NULL, ?, ?, ?)`).run(new Date().toISOString(), new Date().toISOString(), new Date().toISOString());
  const r = db.createRequest({ channel: 'site', clientName: 'Test Site', clientPhone: '081 234 0000', vehicleType: 'car' });
  assert.equal(chatForRequest(db.getRequest(r.id))?.chat_key, 'wa:66812340000');
  // Номер другой страны с теми же последними цифрами — не тот клиент
  const other = db.createRequest({ channel: 'site', clientName: 'Test Other', clientPhone: '+7 912 812 340000', vehicleType: 'car' });
  assert.equal(chatForRequest(db.getRequest(other.id)), null);
});

test('код в портале: «JM-…», «jm …» и пять знаков — один код; у заявки виден код и что выбрал клиент', async () => {
  const { siteCodeLookup } = await import('../src/siteCodes.js');
  assert.equal(drafts.codeOfQuery('JM-WA2CD'), 'WA2CD');
  assert.equal(drafts.codeOfQuery(' jm wa2cd '), 'WA2CD');
  assert.equal(drafts.codeOfQuery('wa2cd'), 'WA2CD');
  assert.equal(drafts.codeOfQuery('honda'), null);
  assert.equal(drafts.codeOfQuery('JM-WA2C'), null);
  // Клиент прислал код в WhatsApp — код привязан к его заявке
  drafts.saveDraft('WB5CD', draft({ stay: 'Test Hotel, Kata', delivery: ['to'], estimateThb: 7500 }), 'wa');
  const c = fakeChat('whatsapp', '66810000303', { phone: '+66810000303' });
  await handleClientText(c.chat, 'Хочу забронировать Test Car\n\nКод заявки: JM-WB5CD');
  const r = lastRequest('66810000303');
  const site = drafts.draftsByRequest().get(r.id);
  assert.equal(site?.[0]?.code, 'JM-WB5CD');
  assert.equal(site[0].model, 'Test Car');
  assert.deepEqual(site[0].delivery, ['to']);
  assert.equal(site[0].stay, 'Test Hotel, Kata');
  assert.equal(site[0].channel, 'whatsapp');
  const found = siteCodeLookup('SN-nope') || siteCodeLookup('jm-wb5cd');
  assert.equal(found.found, true);
  assert.equal(found.request.id, r.id);
  assert.deepEqual(siteCodeLookup('JM-ZZZZZ'), { code: 'JM-ZZZZZ', found: false });
});

test('«Создать заявку» по коду: клиент назвал код по телефону — заявка на сотрудника, второй раз нельзя', async () => {
  const { requestFromCode, siteCodeLookup } = await import('../src/siteCodes.js');
  drafts.saveDraft('PH3KX', draft({ model: 'Test Bike', type: 'bike', from: '2027-04-01', to: '2027-04-08', stay: 'Test Villa', delivery: ['to', 'back'] }), 'wa');
  const staff = { email: 'manager@example.test', name: 'Test Manager', role: 'manager' };
  await assert.rejects(() => requestFromCode(staff, { code: 'JM-PH3KX', name: 'Test Client', phone: '12' }), (err) => err.code === 'contact_required');
  const res = await requestFromCode(staff, { code: 'jm-ph3kx', name: 'Test Client', phone: '+66 81 000 0202' });
  const r = db.getRequest(res.id);
  assert.equal(r.channel, 'site');
  assert.equal(r.model, 'Test Bike');
  assert.equal(r.date_from, '2027-04-01');
  assert.equal(r.client_stay, 'Test Villa');
  assert.equal(r.status, 'taken');
  assert.equal(r.taken_by_name, 'Test Manager');
  // Черновик закрыт этой заявкой; код теперь ведёт к ней
  assert.equal(siteCodeLookup('PH3KX').request.id, res.id);
  await assert.rejects(() => requestFromCode(staff, { code: 'PH3KX', name: 'Test Client', phone: '+66810000202' }),
    (err) => err.code === 'already_used' && err.requestId === res.id);
  // Только ник Telegram — тоже можно
  drafts.saveDraft('NK4QW', draft({ kind: 'question', message: 'есть ли детское кресло?' }), 'tg');
  const q = await requestFromCode(staff, { code: 'NK4QW', name: 'Test Nick', phone: '@test_nick_client' });
  const rq = db.getRequest(q.id);
  assert.equal(rq.client_username, 'test_nick_client');
  assert.equal(rq.kind, 'question');
});

// Решение владельца 01.01.2027 (#874): оставить один телефон нельзя – написать такому клиенту первыми мы не можем
test('jetmobility.org: заявка без WhatsApp и Telegram не принимается, в формах нет полей имени и телефона', async () => {
  const count = () => db.raw.prepare('SELECT COUNT(*) AS n FROM requests').get().n;
  const before = count();
  const body = { name: 'Test Client', phone: '+66 80 000 0001', model: 'Test Car', type: 'car', from: '2027-03-10', to: '2027-03-15', ms: 60000 };
  await assert.rejects(() => publicRoute('POST', '/api/public/request')(post(body), fakeRes()), (err) => err.status === 400 && err.code === 'messenger_only');
  assert.equal(count(), before, 'заявки нет');

  const { brandForHost } = await import('../src/site/brands.js');
  const common = await import('../src/site/common.js');
  const ctx = (host) => ({ t: (k) => k, brand: brandForHost(host), lang: 'en' });
  const form = common.contactMessenger(ctx('jetmobility.org'));
  assert.match(form, /data-contact-send="wa"/);
  assert.match(form, /data-contact-send="tg"/);
  assert.doesNotMatch(form, /name="(phone|name|email)"|type="submit"/);
  const dialog = common.bookingDialog(ctx('jetmobility.org'));
  assert.match(dialog, /data-send="wa"/);
  assert.doesNotMatch(dialog, /name="(phone|name|email)"|type="submit"|book-done/);
  // kokoncar не трогаем: там бота нет, форма прежняя
  assert.match(common.bookingDialog(ctx('www.kokoncar.com')), /name="phone"[\s\S]*type="submit"[\s\S]*id="book-done"/);
});
