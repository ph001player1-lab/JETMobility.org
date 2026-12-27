// Источник заявки не теряется (решение владельца 27.12, два сайта): метка в Telegram из двух кодов, текст
// кнопки сайта без метки, заявка-вопрос менеджеру берёт источник переписки, «откуда узнали» после вопроса —
// один раз и не мешает разговору, метка на кнопках kokoncar.com, старые заявки. Данные выдуманные.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import vm from 'node:vm';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
delete process.env.TELEGRAM_BOT_TOKEN;
// WhatsApp-бот — заглушка: что ушло клиенту
const sent = [];
const stub = http.createServer((rq, rs) => {
  let raw = '';
  rq.on('data', (c) => { raw += c; });
  rq.on('end', () => {
    const body = JSON.parse(raw || '{}');
    if (rq.url === '/send') sent.push({ to: body.to || body.jid, text: body.text || '' });
    rs.writeHead(200, { 'Content-Type': 'application/json' });
    rs.end(JSON.stringify({ ok: true, id: `m${sent.length}` }));
  });
});
await new Promise((ok) => stub.listen(0, '127.0.0.1', ok));
after(() => { stub.closeAllConnections(); stub.close(); });
process.env.INTERNAL_SECRET = 'test';
process.env.WABOT_URL = `http://127.0.0.1:${stub.address().port}`;

await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const m = await import('../src/marketing.js');
const client = await import('../src/client.js');
const wabot = await import('../src/wabot.js');
const { _burstTiming } = await import('../src/burst.js');
_burstTiming(20, 60);
wabot.saveWabotSettings({ mode: 'on' });
db.raw.prepare("INSERT INTO catalog_models (model, type, updated_at) VALUES ('Honda Forza 350', 'scooter', '2026-12-01'), ('Lambretta V200', 'scooter', '2026-12-01')").run();
const agent = m.saveSource({ name: 'Агент Тест', kind: 'agent', code: 'testagent' });

/** Источник чата — так же, как в жизни: сообщением с меткой */
const mark = (key, code) => m.rememberChatRef(key, `/start ref_${code}`);
const requestsOf = (chatId) => db.raw.prepare('SELECT * FROM requests WHERE client_chat_id = ? ORDER BY id').all(String(chatId));

/** Сообщение клиента в WhatsApp — тем же путём, что и в жизни; ждём ответа бота */
let msg = 0;
async function wa(n, text, extra = {}) {
  const jid = `6680000${n}@s.whatsapp.net`;
  const before = sent.length;
  const body = JSON.stringify({ kind: 'client', id: `W${++msg}`, jid, phone: `6680000${n}`, name: 'Test Client', text, ts: new Date().toISOString(), ...extra });
  const req = Object.assign(new (await import('node:stream')).Readable({ read() {} }), { method: 'POST', headers: { 'content-type': 'application/json' } });
  req.push(body); req.push(null);
  const res = { headersSent: false, writeHead() { return this; }, setHeader() {}, end() {} };
  await wabot.handleWabotInternal(req, res, new URL('http://x/internal/wabot/message'));
  for (let i = 0; i < 60 && sent.length === before; i++) await new Promise((ok) => setTimeout(ok, 25));
  await new Promise((ok) => setTimeout(ok, 150));
  return sent.slice(before).filter((x) => x.to === jid).map((x) => x.text);
}

test('Telegram: коды сайта и агента в одной ссылке; длинные коды и черновик брони — как раньше', () => {
  const jet = m.siteSourceShort('jetmobility.org');
  const ag = m.sourceByCode(agent?.code || 'testagent').short;
  assert.deepEqual(m.refsFromText(`/start ref_${jet}`.toLowerCase()), ['jetmobility']);
  assert.deepEqual(m.refsFromText(`/start ref_${jet}-${ag}`.toLowerCase()), ['jetmobility', 'testagent']);
  assert.deepEqual(m.refsFromText('/start ref_kokoncar'), ['kokoncar']);
  assert.deepEqual(m.refsFromText('/start bk_ABC123'), []);
  m.rememberChatRef('tg:501', `/start ref_${jet}-${ag}`.toLowerCase());
  assert.equal(m.chatRefOf('tg:501'), 'testagent', 'клиент агента остаётся за агентом');
});

test('метку стёрли, текст кнопки остался — сайт известен; похожие слова клиента — нет', () => {
  // Тексты jetmobility.org берём из самого сайта: поменяют их там — тест напомнит поправить правило
  const src = fs.readFileSync(new URL('../../web/site/i18n.js', import.meta.url), 'utf8');
  const texts = [...src.matchAll(/'wa\.(general|model|modelDates|which)': '([^']+)'/g)];
  assert.equal(texts.length, 16, 'четыре текста на четырёх языках');
  for (const [, key, v] of texts) {
    const text = v.replace('{model}', 'Honda Forza 350').replace('{from}', '05.01').replace('{to}', '09.01');
    assert.equal(m.sourceOfSiteText(text), 'jetmobility', `${key}: ${text}`);
  }
  for (const text of ['Hello! I am interested in renting Lambretta V200.', "Hello! I'd like to rent a vehicle.", 'Hello! I’d  like to rent a vehicle. ', 'Hello! I am looking for a model similar to Honda Forza 350.']) {
    assert.equal(m.sourceOfSiteText(text), 'kokoncar', text);
  }
  for (const text of ['Hello! I am interested in renting a scooter for a week', 'Hello! I am interested in your prices', 'Здравствуйте! Интересует скутер', 'Hi, how much is Honda Forza 350?', '']) {
    assert.equal(m.sourceOfSiteText(text), null, text);
  }
});

test('заявка из переписки всегда получает её источник — даже если вызов о нём забыл', () => {
  mark('wa:66800000601', 'kokoncar');
  m.rememberHeard('tg:602', m.resolveHeard('repeat'));
  const a = db.createRequest({ channel: 'whatsapp', kind: 'question', clientChatId: '66800000601@s.whatsapp.net', clientPhone: '+66800000601' });
  assert.equal(a.source_ref, 'kokoncar');
  const b = db.createRequest({ channel: 'telegram', kind: 'question', clientChatId: 602 });
  assert.equal(b.source_ref, null);
  assert.equal(b.heard_from, 'уже брал(а) у нас');
  // Указан свой источник, пишет сотрудник, чат неизвестен — не трогаем
  assert.equal(db.createRequest({ channel: 'whatsapp', clientChatId: '66800000601@s.whatsapp.net', clientPhone: '+66800000601', sourceRef: 'gmaps' }).source_ref, 'gmaps');
  assert.equal(db.createRequest({ channel: 'whatsapp', clientChatId: '66800000601@s.whatsapp.net', clientPhone: '+66800000601', sender: 'staff' }).source_ref, null);
  assert.equal(db.createRequest({ channel: 'whatsapp', clientChatId: '66800000699@s.whatsapp.net', clientPhone: '+66800000699' }).source_ref, null);
});

test('сайтов два: в списке названы оба, «ваш сайт» без имени — не выдумываем какой', () => {
  const labels = m.heardOptions().map((o) => o.label);
  assert.ok(labels.includes('jetmobility.org') && labels.includes('kokoncar.com'));
  assert.equal(m.resolveHeard(m.heardKeyOfText('kokon car сайт'), 'kokon car сайт').code, 'kokoncar');
  assert.equal(m.resolveHeard(m.heardKeyOfText('Jet Mobility'), 'Jet Mobility').code, 'jetmobility');
  assert.deepEqual(m.resolveHeard(m.heardKeyOfText('нашёл ваш сайт'), 'нашёл ваш сайт'), { code: null, text: 'сайт' });
});

/** Чат Telegram: всё, что ответил бот */
function tgChat(id) {
  const out = [];
  const ui = {
    b: (s) => s, esc: (s) => s, restartHint: () => '',
    send: async (text) => { out.push({ text, options: [] }); },
    choices: async (text, options) => { out.push({ text, options: options.map((o) => o.id) }); },
    askContact: async (text) => { out.push({ text }); }, ack: async () => {}, closeChoices: async () => {}
  };
  return { chat: { channel: 'telegram', key: `tg:${id}`, id, name: 'Ann', username: `ann${id}`, ui }, out };
}

test('вопрос ушёл менеджеру — один раз «откуда узнали»; разговор с ИИ после ответа продолжается', async () => {
  const c = tgChat(701);
  db.setChatLanguage(c.chat.key, 'ru');
  db.saveSession(c.chat.key, { step: 'ai', type: 'scooter', model: 'Honda Forza 350', at: new Date().toISOString() });
  const q = await client.questionForManager(c.chat, 'Можно ли с собакой?', { lang: 'ru' });
  assert.equal(await client.askHeardAfterQuestion(c.chat, 'ru', q), true);
  assert.match(c.out.at(-1).text, /Пока менеджер готовит ответ.*откуда вы о нас узнали/s);
  assert.ok(c.out.at(-1).options.includes('heard:@kokoncar') && c.out.at(-1).options.includes('heard:@jetmobility'));
  await client.handleClientChoice(c.chat, 'heard', '@kokoncar');
  assert.equal(requestsOf(701)[0].source_ref, 'kokoncar');
  const s = db.getSession(c.chat.key);
  assert.equal(s.step, 'ai');
  assert.equal(s.model, 'Honda Forza 350', 'разговор не потерян');
  // Второй раз не спрашиваем
  assert.equal(await client.askHeardAfterQuestion(c.chat, 'ru', q), false);
});

test('не спрашиваем: срочное, агент и B2B, источник известен, уже спрашивали', async () => {
  const c = tgChat(702);
  const ask = (r, o) => client.askHeardAfterQuestion(c.chat, 'ru', { id: 1, source_ref: null, heard_from: null, sender: null, priority: 'question', ...r }, o);
  assert.equal(await ask({}, { priority: 'urgent' }), false);
  assert.equal(await ask({ priority: 'urgent' }), false);
  assert.equal(await ask({ sender: 'b2b' }), false);
  assert.equal(await ask({ source_ref: 'gmaps' }), false);
  assert.equal(await ask({ heard_from: 'друзья, знакомые' }), false);
  assert.equal(c.out.length, 0, 'клиенту ничего не ушло');
  mark(c.chat.key, 'kokoncar');
  assert.equal(await ask({}), false);
});

test('WhatsApp: сообщение вместо ответа видит ведущий, вопрос снят; ответ словами — в заявку', async () => {
  db.setChatLanguage('wa:66800000801', 'ru');
  db.setChatLanguage('wa:66800000802', 'ru');
  for (const n of ['0801', '0802']) {
    const jid = `6680000${n}@s.whatsapp.net`;
    const r = db.createRequest({ channel: 'whatsapp', kind: 'question', clientChatId: jid, clientPhone: `+6680000${n}`, lang: 'ru', comment: 'Вопрос' });
    db.saveSession(`wa:6680000${n}`, { step: 'heardAfter', afterRequest: r.id, at: new Date().toISOString(), keep: { step: 'ai', type: 'car' } });
  }
  const said1 = await wa('0801', 'А детское кресло у вас есть?');
  const [first] = requestsOf('66800000801@s.whatsapp.net');
  assert.equal(requestsOf('66800000801@s.whatsapp.net').length, 1, 'второго обращения нет');
  assert.equal(first.heard_from, null);
  assert.ok(first.status === 'new' && said1.length && !/Что (вас|хотите)|какой транспорт/i.test(said1[0]), `клиент получил ответ по своему обращению, а не меню заново: ${said1[0]}`);
  assert.equal(db.getSession('wa:66800000801')?.type, 'car', 'вопрос снят, разговор с ИИ на месте');
  // Фото паспорта вместо ответа — тоже ведущему, а не «не понимаю файлы»
  db.saveSession('wa:66800000801', { step: 'heardAfter', afterRequest: first.id, at: new Date().toISOString() });
  await wa('0801', '', { media: 'photo' });
  assert.notEqual(db.getSession('wa:66800000801')?.step, 'heardAfter');
  assert.equal(requestsOf('66800000801@s.whatsapp.net').length, 1);

  const said = await wa('0802', 'из гугл карт');
  assert.equal(requestsOf('66800000802@s.whatsapp.net')[0].source_ref, 'gmaps');
  assert.match(said.join(' '), /Спасибо/);
  assert.equal(db.getSession('wa:66800000802').type, 'car');
});

test('счётчик kokoncar.com ставит метку на кнопки, где её нет; остальные ссылки не трогает', () => {
  const handlers = {};
  const hits = [];
  const link = (href) => ({ href, getAttribute() { return this.href; }, setAttribute(_, v) { this.href = v; } });
  const context = {
    URL, encodeURIComponent, setTimeout, location: { hostname: 'www.kokoncar.com', pathname: '/bike', search: '', href: 'https://www.kokoncar.com/bike' },
    navigator: { sendBeacon: (_, b) => { hits.push(JSON.parse(b)); return true; } }, sessionStorage: { getItem: () => '1', setItem() {} },
    history: { pushState() {}, replaceState() {} }, document: { referrer: '', addEventListener: (n, f) => { handlers[n] = f; } }
  };
  context.window = { addEventListener() {} };
  vm.runInNewContext(fs.readFileSync(new URL('../../web/site/kokon-counter.js', import.meta.url), 'utf8'), context);
  const press = (href) => { const a = link(href); const ev = { target: { closest: () => a } }; handlers.pointerdown(ev); handlers.click(ev); return a.href; };
  assert.equal(press('https://t.me/Test_bot'), 'https://t.me/Test_bot?start=ref_kokoncar');
  assert.equal(press('https://t.me/Test_bot?start=ref_kokoncar'), 'https://t.me/Test_bot?start=ref_kokoncar');
  assert.equal(press('https://t.me/some_channel'), 'https://t.me/some_channel');
  const wa1 = new URL(press('https://wa.me/66800000001?text=Hello!%20I%20am%20interested'));
  assert.equal(wa1.searchParams.get('text'), 'Hello! I am interested [ref:kokoncar]');
  assert.deepEqual(m.refsFromText(wa1.searchParams.get('text')), ['kokoncar']);
  const wa2 = new URL(press('https://api.whatsapp.com/send?phone=66800000001'));
  assert.equal(wa2.searchParams.get('phone'), '66800000001');
  assert.match(wa2.searchParams.get('text'), /\[ref:kokoncar\]$/);
  const tagged = 'https://wa.me/66800000001?text=Hi%20%5Bref%3Akokoncar%5D';
  assert.equal(press(tagged), tagged);
  assert.equal(press('https://api.whatsapp.com/send?text=Look'), 'https://api.whatsapp.com/send?text=Look', '«Поделиться» — не заявка');
  assert.equal(press('tel:+66800000001'), 'tel:+66800000001');
  assert.equal(hits.filter((h) => h.e === 'click').length, 8, 'клики по-прежнему считаются по разу');
});

test('старые заявки: источник — из ответа боту и текста кнопки; агента задним числом не ставим', async () => {
  const { requestSources663 } = await import('../src/oneOffFixes.js');
  const at = new Date(Date.now() - 5 * 86400_000).toISOString();
  const old = (n, code) => {
    const r = db.createRequest({ channel: 'whatsapp', kind: 'question', clientChatId: `6680000${n}@s.whatsapp.net`, clientPhone: `+6680000${n}` });
    db.raw.prepare('UPDATE requests SET created_at = ?, source_ref = NULL, heard_from = NULL WHERE id = ?').run(at, r.id);
    if (code) db.raw.prepare('INSERT INTO chat_refs (chat_key, code, at) VALUES (?, ?, ?)').run(`wa:6680000${n}`, code, at);
    return r.id;
  };
  const friends = old('0901', '~друзья, знакомые');
  const byAgent = old('0902', 'testagent');
  const button = old('0903', null);
  db.raw.prepare("INSERT INTO bot_messages (chat_key, at, who, text) VALUES ('wa:66800000903', ?, 'client', 'Hello! I am interested in renting Lambretta V200.')").run(at);
  requestSources663();
  requestSources663();
  assert.equal(db.getRequest(friends).heard_from, 'друзья, знакомые');
  assert.equal(db.getRequest(byAgent).source_ref, null);
  assert.equal(db.getRequest(button).source_ref, 'kokoncar');
});
