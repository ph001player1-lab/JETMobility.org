// 📎 Фото и файлы клиенту из переписки портала: до 10 фото альбомом, файлы документами, договор
// клиента PDF; текст — подписью у первого. Только в чат, где клиент писал сам (CLAUDE.md).
// В переписке портала — миниатюры фото и файл с названием.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable, Writable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();

// Telegram-заглушка: фото и файлы приходят формой (multipart) — запоминаем метод и тело как текст
const tg = [];
const tgServer = http.createServer((req, res) => {
  const parts = [];
  req.on('data', (ch) => parts.push(ch));
  req.on('end', () => {
    const raw = Buffer.concat(parts).toString('latin1');
    const method = req.url.split('/').pop();
    tg.push({ method, raw });
    const n = tg.length;
    const result = method === 'sendMediaGroup'
      ? [...raw.matchAll(/name="photo\d+"/g)].map((_, i) => ({ message_id: n * 100 + i }))
      : { message_id: n * 100 };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, result }));
  });
});
await new Promise((r) => tgServer.listen(0, '127.0.0.1', r));
process.env.TELEGRAM_BOT_TOKEN = '1:test';
process.env.TELEGRAM_API_BASE = `http://127.0.0.1:${tgServer.address().port}`;

// Бот WhatsApp — заглушка: запоминаем запросы (без самих файлов)
const wa = [];
const waServer = http.createServer((rq, rs) => {
  let raw = '';
  rq.on('data', (c) => { raw += c; });
  rq.on('end', () => {
    const body = JSON.parse(raw || '{}');
    wa.push({ path: rq.url, ...body, bytes: body.data ? Buffer.from(body.data, 'base64').length : 0, data: undefined });
    rs.writeHead(200, { 'Content-Type': 'application/json' });
    rs.end(JSON.stringify(rq.url === '/send-album' ? { album: { id: 'ALB1' } } : { id: `W${wa.length}` }));
  });
});
await new Promise((ok) => waServer.listen(0, '127.0.0.1', ok));
process.env.INTERNAL_SECRET = 'test';
process.env.WABOT_URL = `http://127.0.0.1:${waServer.address().port}`;
after(() => { tgServer.close(); waServer.close(); });

await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const c = await import('../src/botChats.js');
const { botsChatSend, botsFile, botsChatCatalog } = await import('../src/botsPortal.js');
const media = await import('../src/chatMedia.js');
const { chromiumPath } = await import('../src/docs/pdf.js');

const at = new Date().toISOString();
const addStaff = db.raw.prepare('INSERT INTO access_staff (name, email, telegram_id, whatsapp, role_id, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)');
addStaff.run('Test Admin', 'boss@test.dev', null, null, 'admin', at, at);
addStaff.run('Test Mech', 'mech@test.dev', null, null, 'service', at, at);
const boss = { email: 'boss@test.dev', name: 'Test Admin', role: 'admin' };
const mech = { email: 'mech@test.dev', name: 'Test Mech', role: 'service' };

const jpeg = (n = 1) => `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, n)]).toString('base64')}`;
const png = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString('base64')}`;
const pdf = (text = 'test') => `data:application/pdf;base64,${Buffer.from(`%PDF-1.4\n% ${text}\n%%EOF`).toString('base64')}`;

let n = 9100;
/** Клиент написал боту в Telegram (и оставил заявку — чтобы переписку видели и менеджеры) */
function tgClient() {
  const chat = String(++n);
  c.logClientIn({ channel: 'telegram', key: `tg:${chat}`, address: chat, name: 'Test Client', text: 'Hi' });
  const r = db.createRequest({ channel: 'telegram', clientChatId: chat, clientName: 'Test Client', model: 'Honda Click 160', dateFrom: '2026-12-20', dateTo: '2026-12-27', lang: 'en' });
  return { key: `tg:${chat}`, chat, r };
}
/** Клиент написал в WhatsApp с номера phone */
function waClient(digits) {
  c.logClientIn({ channel: 'whatsapp', key: `wa:${digits}`, address: `${digits}@s.whatsapp.net`, name: 'Test WA', phone: `+${digits}`, text: 'Hello' });
  return { key: `wa:${digits}` };
}
/** Договор клиента в «Документах» */
function contract(phone, number) {
  const data = { renter: { name: 'Test Renter', phone }, model: 'Honda ADV 350', plate: '1234', from: '2026-12-10', to: '2026-12-19', lang: 'en' };
  return Number(db.raw.prepare("INSERT INTO documents (kind, number, lang, data, created_by, created_at, updated_at) VALUES ('contract', ?, 'en', ?, 'boss@test.dev', ?, ?)")
    .run(number, JSON.stringify(data), at, at).lastInsertRowid);
}

/** POST /api/staff/bots/chat/send как из портала */
async function send(staff, body) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  req.headers = { 'content-type': 'application/json' };
  let status = 0;
  let out = '';
  const res = { writeHead: (s) => { status = s; }, end: (b) => { out = b; } };
  try {
    await botsChatSend(staff, req, res);
  } catch (err) {
    return { status: err.status, code: err.code };
  }
  return { status, ...JSON.parse(out) };
}
/** GET-маршрут с потоковым ответом (файл) */
async function get(fn, staff, path) {
  const chunks = [];
  let status = 0;
  let headers = {};
  const res = new Writable({ write(ch, _e, cb) { chunks.push(ch); cb(); } });
  res.writeHead = (s, h) => { status = s; headers = h || {}; };
  const sent = new Promise((ok) => res.on('finish', ok));
  try {
    await fn(staff, {}, res, new URL(`http://x${path}`));
  } catch (err) {
    return { status: err.status, code: err.code };
  }
  await sent;
  return { status, headers, body: Buffer.concat(chunks) };
}
/** Каталог отвечает JSON-ом через sendJson */
async function getJson(fn, staff, path) {
  let status = 0;
  let out = '';
  const res = { writeHead: (s) => { status = s; }, end: (b) => { out = b; } };
  try {
    await fn(staff, {}, res, new URL(`http://x${path}`));
  } catch (err) {
    return { status: err.status, code: err.code };
  }
  return { status, ...JSON.parse(out) };
}

test('тип файла: по содержимому, а не только по названию; имя без пути и лишних знаков', () => {
  assert.deepEqual(media.docType('a.pdf', Buffer.from('%PDF-1.7 x')), { ext: 'pdf', mime: 'application/pdf' });
  assert.equal(media.docType('a.pdf', Buffer.from('MZ not a pdf')), null, 'программа под видом PDF — нет');
  assert.equal(media.docType('a.exe', Buffer.from('%PDF-')), null);
  assert.equal(media.docType('price.xlsx', Buffer.from('PK\x03\x04rest')).ext, 'xlsx');
  assert.equal(media.docType('notes.txt', Buffer.from('hello')).ext, 'txt');
  assert.equal(media.docType('bin.txt', Buffer.from([0x68, 0, 0x69])), null, 'текст без нулевых байтов');
  assert.equal(media.cleanFileName('C:\\Users\\x\\Прайс 2026<>.PDF'), 'Прайс 2026.pdf');
  assert.equal(media.cleanFileName('../../etc/passwd'), 'passwd');
});

test('Telegram: 3 фото альбомом с подписью у первого + файл документом; в переписке — фото и файл с названием', async () => {
  const { key, chat } = tgClient();
  tg.length = 0;
  const out = await send(boss, { key, text: 'Photos & price', images: [jpeg(1), jpeg(2), jpeg(3)], files: [{ name: 'Price list.pdf', data: pdf() }] });
  assert.equal(out.status, 200);
  assert.equal(out.failed, undefined);
  assert.deepEqual(tg.map((x) => x.method), ['sendMediaGroup', 'sendDocument']);
  assert.match(tg[0].raw, new RegExp(`name="chat_id"\\r\\n\\r\\n${chat}`));
  assert.equal([...tg[0].raw.matchAll(/name="photo\d+"; filename=/g)].length, 3);
  assert.match(tg[0].raw, /"caption":"<b>[^"]+<\/b>\\nPhotos &amp; price"/, 'подпись (с именем менеджера) — у первого фото');
  assert.match(tg[1].raw, /filename="Price list\.pdf"/);
  assert.doesNotMatch(tg[1].raw, /name="caption"/, 'у файла подписи нет — она уже у альбома');
  const mine = out.messages.filter((m) => m.who === 'manager');
  assert.equal(mine.filter((m) => m.photo).length, 3);
  const file = mine.find((m) => m.file);
  assert.equal(file.file.name, 'Price list.pdf');
  assert.equal(mine[0].text, 'Photos & price', 'текст — у первого');
  assert.deepEqual(mine.map((m) => m.media), ['photo', 'photo', 'photo', 'document']);
});

test('Telegram: одно фото — обычным фото; только файл — подпись у файла', async () => {
  const { key } = tgClient();
  tg.length = 0;
  assert.equal((await send(boss, { key, text: '', images: [jpeg()] })).status, 200);
  assert.deepEqual(tg.map((x) => x.method), ['sendPhoto']);
  tg.length = 0;
  assert.equal((await send(boss, { key, text: 'Contract', files: [{ name: 'c.pdf', data: pdf() }] })).status, 200);
  assert.deepEqual(tg.map((x) => x.method), ['sendDocument']);
  assert.match(tg[0].raw, /name="caption"/);
});

test('WhatsApp: 2 фото альбомом с подписью у первого + файл документом', async () => {
  const { key } = waClient('66811110001');
  wa.length = 0;
  const out = await send(boss, { key, text: 'Prices', images: [jpeg(1), jpeg(2)], files: [{ name: 'Prices.xlsx', data: `data:application/octet-stream;base64,${Buffer.from('PK\x03\x04xlsx').toString('base64')}` }] });
  assert.equal(out.status, 200);
  assert.deepEqual(wa.map((x) => x.path), ['/send-album', '/send-image', '/send-image', '/send-document']);
  assert.equal(wa[0].count, 2);
  assert.match(wa[1].caption, /\*.+\*\nPrices/, 'подпись у первого фото');
  assert.equal(wa[2].caption, undefined);
  assert.ok(wa[1].album && wa[2].album, 'фото — в альбоме');
  assert.equal(wa[3].fileName, 'Prices.xlsx');
  assert.equal(wa[3].mimetype, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.equal(wa[3].caption, undefined);
  assert.equal(out.messages.find((m) => m.file).file.name, 'Prices.xlsx');
});

test('договор клиента PDF: только договор этого клиента (по телефону)', async () => {
  const { key } = waClient('66811110002');
  const own = contract('+66 81 111 0002', 'JM-2026-0901');
  const other = contract('+66 89 999 0000', 'JM-2026-0902');
  wa.length = 0;
  const bad = await send(boss, { key, text: '', docs: [other] });
  assert.equal(bad.status, 403);
  assert.equal(bad.code, 'doc_not_client');
  assert.equal(wa.length, 0, 'ничего не ушло');
  const out = await send(boss, { key, text: 'Your contract', docs: [own] });
  if (!chromiumPath()) {
    // Без Chromium PDF не собрать (так в CI) — понятная ошибка, клиенту ничего не ушло
    assert.equal(out.status, 503);
    assert.equal(out.code, 'pdf_unavailable');
    assert.equal(wa.length, 0);
    return;
  }
  assert.equal(out.status, 200);
  assert.deepEqual(wa.map((x) => x.path), ['/send-document']);
  assert.equal(wa[0].mimetype, 'application/pdf');
  assert.match(wa[0].fileName, /JM-2026-0901/);
  assert.match(wa[0].caption, /Your contract/);
  assert.ok(wa[0].bytes > 500, 'настоящий PDF');
  assert.match(out.messages.find((m) => m.file).file.name, /JM-2026-0901/);
});

test('проверки: не JPEG, чужой тип файла, больше 10 фото, пусто, клиент не писал', async () => {
  const { key } = tgClient();
  tg.length = 0;
  assert.equal((await send(boss, { key, images: [png] })).code, 'bad_image');
  assert.equal((await send(boss, { key, files: [{ name: 'x.exe', data: pdf() }] })).code, 'bad_file');
  assert.equal((await send(boss, { key, files: [{ name: 'fake.pdf', data: 'data:application/pdf;base64,TVo=' }] })).code, 'bad_file');
  assert.equal((await send(boss, { key, images: Array.from({ length: 11 }, (_, i) => jpeg(i)) })).code, 'too_many');
  assert.equal((await send(boss, { key, files: Array.from({ length: 6 }, (_, i) => ({ name: `f${i}.pdf`, data: pdf() })) })).code, 'too_many');
  assert.equal((await send(boss, { key, text: ' ' })).code, 'empty');
  assert.equal(tg.length, 0, 'ничего не ушло клиенту');
  // WhatsApp: клиент ни разу не писал на номер компании — первыми не пишем, и с вложениями тоже
  // (в Telegram бот и не может написать первым: чат есть, только если клиент начал его сам)
  db.raw.prepare("INSERT INTO bot_chats (chat_key, channel, address, name, created_at, last_at) VALUES ('wa:66815550001', 'whatsapp', '66815550001@s.whatsapp.net', 'Silent', ?, ?)").run(at, at);
  wa.length = 0;
  const silent = await send(boss, { key: 'wa:66815550001', images: [jpeg()], files: [{ name: 'a.pdf', data: pdf() }] });
  assert.equal(silent.status, 409);
  assert.equal(silent.code, 'not_written');
  assert.equal(wa.length, 0, 'в WhatsApp ничего не ушло');
});

test('файл из переписки: открыт тому, кому открыта переписка; PDF — в окне, остальное — скачать', async () => {
  const { key } = tgClient();
  const out = await send(boss, { key, files: [{ name: 'Прайс.pdf', data: pdf('price') }, { name: 'list.csv', data: `data:text/csv;base64,${Buffer.from('a,b\n1,2').toString('base64')}` }] });
  const [p, csv] = out.messages.filter((m) => m.file);
  const r = await get(botsFile, boss, `/api/staff/bots/file?id=${p.id}`);
  assert.equal(r.status, 200);
  assert.equal(r.headers['Content-Type'], 'application/pdf');
  assert.match(r.headers['Content-Disposition'], /^inline; filename\*=UTF-8''%D0%9F/);
  assert.match(r.body.toString(), /% price/);
  const r2 = await get(botsFile, boss, `/api/staff/bots/file?id=${csv.id}`);
  assert.match(r2.headers['Content-Disposition'], /^attachment;/);
  assert.match(r2.headers['Content-Security-Policy'], /sandbox/);
  // Механику переписки клиентов не открыты — и файлы тоже
  const denied = await get(botsFile, mech, `/api/staff/bots/file?id=${p.id}`);
  assert.equal(denied.status, 403);
  assert.equal((await get(botsFile, boss, '/api/staff/bots/file?id=999999')).status, 404);
});

test('каталог: права как у переписки; нет чата — 404', async () => {
  const { key } = tgClient();
  const ok = await getJson(botsChatCatalog, boss, `/api/staff/bots/chat/catalog?key=${key}&model=Honda`);
  assert.equal(ok.status, 200);
  assert.ok(Array.isArray(ok.models) && Array.isArray(ok.photos));
  assert.equal((await getJson(botsChatCatalog, boss, '/api/staff/bots/chat/catalog?key=tg:404404')).status, 404);
});
