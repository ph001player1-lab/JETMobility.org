// 📄 Договор PDF на автопилоте: бронь → договор в чат → фото паспорта и прав → проверка кодом → договор с данными.
// Не хватает фото или права не подходят — клиент узнаёт до выдачи; бронь поменяли или отменили — договор за ней.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { tempDataDir } from './helpers.js';

tempDataDir();

// Подставной Chromium: вместо PDF — сам текст страницы, чтобы проверить, что в договоре
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'contract-'));
const noPdf = path.join(dir, 'broken');
fs.writeFileSync(path.join(dir, 'chromium'), `#!/bin/sh
[ -f "${noPdf}" ] && exit 1
for a in "$@"; do case "$a" in --print-to-pdf=*) out="\${a#--print-to-pdf=}";; file:*) in="\${a#file://}";; esac; done
{ printf '%%PDF-1.4 '; cat "$in"; printf ' %%%%EOF'; } > "$out"
`, { mode: 0o755 });
process.env.CHROMIUM_PATH = path.join(dir, 'chromium');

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
let reads = 0;
const papers = [];
const NOBODY = { name: '', passport: '', nationality: '', birthDate: '', passportValidTo: '', license: '', licenseCategories: '', licenseValidTo: '', phone: '', address: '' };
let answer = {};
const asked = [];
const BLANK = { language: 'ru', intent: 'answer', reply: '', outro: '', vehicleType: '', dateFrom: '', dateTo: '', wishes: '', options: [], model: '', heard: '', heardText: '',
  handover: '', handoverTime: '', handoverClient: '', managerNote: '', handoffReason: '', unknownQuestion: '', suspicion: '' };
process.env.ANTHROPIC_BASE_URL = await serve((body) => {
  const content = [body.messages?.[0]?.content || []].flat();
  const photo = content.some((c) => c.type === 'image' || c.type === 'document');
  // Документы клиента читает другая задача: у неё своя анкета
  if (photo && /rental contract/.test(JSON.stringify(body.system))) {
    reads += 1;
    const p = papers.shift() || {};
    if (p.fail) return { type: 'error', error: { type: 'api_error', message: 'down' } };
    const doc = { renter: { ...NOBODY, ...p }, vehicle: { plate: '', plateNumber: '', model: '', color: '', mileage: '', fuel: '' }, booking: { from: '', to: '' }, photos: [{ index: 0, kind: p.kind || 'other' }], unsure: [], warnings: [] };
    delete doc.renter.kind;
    return { id: 'msg_test', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(doc) }], usage: { input_tokens: 10, output_tokens: 5 } };
  }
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
    id, key, said, own: said, mark: () => { seen = sent.length; },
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
const press = (data) => alerts.alertsCallback({ id: 'q', from: { id: 700001 }, message: { chat: { id: 700001 }, message_id: 5 } }, data);
const live = (kind) => ev.liveEvents().filter((e) => e.kind === kind);
const go = async (c, value = 'go') => { c.mark(); const e = ev.eventByKey(`pay:${store.activeDeal(c.key)?.id || 0}`); const r = await press(`pay:${e.id}:${value}`); await settle(); return r; };
const bkk = (day, hhmm) => Date.parse(`${day}T${hhmm}:00+07:00`);
const ct = await import('../src/apContract.js');
const docs = await import('../src/documents.js');
const pult = await import('../src/pult.js');
Object.assign(ct._timing, { albumMs: 350, pdfMs: 8000 });

const PASS = { kind: 'passport', name: 'IVAN PETROV', passport: '700000001', nationality: 'Russia', birthDate: '1990-05-01', passportValidTo: '2033-01-01' };
const LIC = { kind: 'licence', name: 'PETROV IVAN', license: 'Russia 99 00 000001', licenseCategories: 'A, B', licenseValidTo: '2032-01-01' };
const pdfs = (c) => sent.filter((m) => m.method === 'sendDocument' && String(m.chat_id) === String(c.id));
const dealOf = (c) => store.lastDeal(c.key, 0);
const docRow = (d) => db.raw.prepare('SELECT * FROM documents WHERE id = ?').get(d.data.doc?.id || 0);
const docData = (d) => JSON.parse(docRow(d).data);
/** Клиент прислал фото документов альбомом: каждое читается отдельно, ответ один */
async function album(c, ...list) {
  papers.push(...list);
  const from = sent.length;
  for (let i = 0; i < list.length; i += 1) await c.photo();
  await sleep(500); await settle();
  c.said = () => sent.slice(from).filter((m) => String(m.chat_id) === String(c.id)).map(plain);
  const { mark } = c;
  c.mark = () => { c.said = c.own; mark(); };
}
async function booked(opts = {}) {
  const c = client(opts);
  receipt = {};
  await c.confirm();
  if (store.activeDeal(c.key)?.state === 'approve') await go(c);
  const d = store.activeDeal(c.key);
  receipt = { amount: String(d.pay_amount), date: todayIso(), time: '14:20', ref: `REF${d.id}00${nextId}` };
  c.mark();
  c.out = await c.photo();
  await settle();
  c.out = c.said();
  return c;
}

/* ------------------------------------------------------------ Правила без сервера */

test('категории прав: буквы на любом языке, слитно, словами; чужие страны решает человек', () => {
  const k = (s) => { const c = ct.licenceCategories(s); return [c.a, c.b, c.known]; };
  assert.deepEqual(k('A, B'), [true, true, true]);
  assert.deepEqual(k('А, В, М'), [true, true, true]); // кириллица
  assert.deepEqual(k('A1 B B1'), [true, true, true]);
  assert.deepEqual(k('AB'), [true, true, true]);
  assert.deepEqual(k('B, B1, AM, M'), [false, true, true]);
  assert.deepEqual(k('Private Motorcycle Driving Licence'), [true, false, true]);
  assert.deepEqual(k('ใบอนุญาตขับรถยนต์ส่วนบุคคล'), [false, true, true]);
  assert.deepEqual(k('Class C'), [false, false, false]);
  assert.deepEqual(k(''), [false, false, false]);
});

test('подходят ли документы – решает код', () => {
  const V = (list, more = {}) => { let p = {}; for (const x of list) p = ct.addPaper(p, x.kind, x); return ct.paperVerdict({ ...p, ...more }, { type: 'scooter', from: '2027-02-01', to: '2027-02-10' }); };
  assert.equal(V([PASS, LIC]).ok, true);
  assert.deepEqual(V([]).missing, ['passport', 'licence']);
  assert.deepEqual(V([PASS]).missing, ['licence']);
  assert.deepEqual(V([PASS, { ...LIC, licenseValidTo: '2027-02-05' }]).bad.map((b) => b.key), ['why_licence_old']);
  assert.deepEqual(V([{ ...PASS, passportValidTo: '2026-01-01' }, LIC]).bad.map((b) => b.key), ['why_passport_old']);
  assert.deepEqual(V([PASS, { ...LIC, licenseCategories: 'B' }]).bad.map((b) => b.key), ['why_no_a']);
  // Лицевая сторона без категорий: просим вторую, а не отказываем
  assert.deepEqual(V([PASS, { ...LIC, licenseCategories: '' }]).missing, ['categories']);
  assert.equal(V([PASS, { ...LIC, licenseCategories: '' }, { kind: 'licence', licenseCategories: 'A B' }]).ok, true);
  assert.deepEqual(V([PASS, { ...LIC, licenseCategories: '' }], { asked: { categories: 1 } }).staff, ['categories']);
  assert.deepEqual(V([PASS, { ...LIC, licenseCategories: 'Class C' }]).staff, ['categories']);
  // Буддийский год, чужое имя, возраст, удостоверение вместо паспорта
  assert.equal(V([PASS, { ...LIC, licenseValidTo: '2575-01-01' }]).ok, true);
  assert.deepEqual(V([PASS, { ...LIC, name: 'JOHN SMITH' }]).staff, ['name']);
  assert.deepEqual(V([{ ...PASS, birthDate: '2010-01-01' }, LIC]).staff, ['age']);
  assert.deepEqual(V([{ ...PASS, kind: 'id_card' }, LIC]).missing, ['passport']);
  assert.equal(V([{ ...PASS, kind: 'id_card', nationality: 'Thai' }, LIC]).ok, true);
  assert.deepEqual(V([{ kind: 'passport', name: 'IVAN PETROV' }, LIC]).retake, ['passport']);
  assert.deepEqual(V([{ kind: 'passport', name: 'IVAN PETROV' }, LIC], { asked: { passport: 1 } }).staff, ['passport']);
});

/* ------------------------------------------------------------ Договор после брони */

ap.saveRequisites('thb', { bank: 'KBank', account: '1234567890', name: 'Test Company' }, boss);
ap.setRecipients(['owner@example.com'], boss);

test('модуль выключен: бронь ставится, договор не уходит', async () => {
  ap.setModule('pay', true, boss);
  const c = await booked({ model: XMAX, from: shift(FROM, 40), to: shift(TO, 40) });
  assert.equal(dealOf(c).state, 'booked');
  assert.equal(pdfs(c).length, 0);
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM documents').get().n, 0);
  assert.deepEqual(ap.missingOf('contract'), []);
  assert.deepEqual(ap.missingOf('print'), ['printer']);
  ap.setModule('contract', true, boss);
});

let one;
test('бронь встала: договор PDF сразу, с суммой, предоплатой и просьбой о документах; вопрос «откуда узнали» – после него', async () => {
  one = await booked();
  const d = dealOf(one);
  assert.equal(d.state, 'booked');
  const row = docRow(d);
  assert.equal(row.created_by, 'autopilot');
  const x = JSON.parse(row.data);
  assert.equal(x.prepaid, d.prepay_thb);
  assert.equal(x.baseTotal, d.rent_thb);
  assert.equal(x.from, `${FROM}T14:00`);
  assert.equal(x.to.slice(0, 10), TO);
  assert.deepEqual(x.extras.map((e) => [e.key, e.thb]), [['delivery', 500]]);
  assert.equal(x.deposit, 5000);
  const i = one.out.findIndex((t) => /Ваш договор/.test(t));
  assert.match(one.out[i], new RegExp(`Ваш договор ${row.number}\\..*фото главной страницы паспорта и водительских прав с двух сторон`));
  assert.equal(one.out.findIndex((t) => /за вами|забронирован/i.test(t)) < i, true, one.out.join('\n---\n'));
  const how = one.out.findIndex((t) => /узнали/i.test(t));
  assert.equal(how === -1 || how > i, true);
  // Пробег и топливо впишут при выдаче: в договоре пусто, а не «пустой бак»
  const { renderDocument } = await import('../src/docs/templates.js');
  assert.equal(typeof renderDocument, 'function');
  const pdf = (await docs.documentPdf(row)).toString();
  assert.match(pdf, /Пробег, топливо и комплект впишем при выдаче/);
  assert.doesNotMatch(pdf, />0\/8</);
  // Файл виден в переписке портала
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM bot_messages WHERE chat_key = ? AND media = 'document' AND who = 'bot'").get(one.key).n, 1);
});

test('ИИ знает, что договор отправлен и чего не хватает', () => {
  const line = deal.dealForAi(one.key);
  assert.match(line, /rental contract .* is already in this chat/);
  assert.match(line, /main page of the passport and both sides of the driving licence/);
});

test('прислал только паспорт – бот просит права; всё пришло – один ответ и договор с данными', async () => {
  await album(one, PASS);
  assert.deepEqual(one.said(), ['Спасибо, получили! Осталось фото водительских прав с двух сторон.']);
  assert.equal(docData(dealOf(one)).renter.passport, '');
  await album(one, { ...LIC, licenseCategories: '' }, { kind: 'licence', licenseCategories: 'А, В' });
  const said = one.said();
  assert.equal(said.length, 1, said.join('\n---\n'));
  assert.match(said[0], /Документы в порядке ✅ Вписали их в договор/);
  assert.equal(pdfs(one).length, 2);
  const x = docData(dealOf(one));
  assert.deepEqual([x.renter.name, x.renter.passport, x.renter.nationality, x.renter.license], ['IVAN PETROV', '700000001', 'Russia', 'Russia 99 00 000001']);
  assert.equal(x.prepaid, dealOf(one).prepay_thb);
  // Документы ждут выдачи вместе с договором
  const pending = path.join(process.env.DATA_DIR, 'pending-wa', String(dealOf(one).data.doc.id));
  assert.equal(fs.readdirSync(pending).length, 3);
  // Больше документы не читаем: обычное фото идёт обычным путём
  const n = reads;
  await one.photo();
  assert.equal(reads, n);
  assert.match(deal.dealForAi(one.key), /checked and accepted/);
});

test('права без категории A: клиент узнаёт сразу, на пульте кнопка; другой документ подошёл – тревога закрылась', async () => {
  const c = await booked({ model: XMAX });
  await album(c, PASS, { ...LIC, licenseCategories: 'B' });
  const said = c.said().join('\n');
  assert.match(said, /В правах нет категории A, а для Yamaha XMAX 300 она нужна\. Есть ли у вас другой документ/);
  assert.equal(pdfs(c).length, 1);
  assert.equal(live('papers').length, 1);
  assert.match(live('papers')[0].title, /Документы не подходят: Yamaha XMAX 300 8473/);
  await album(c, { ...LIC, license: 'IDP 0000001', licenseCategories: 'A B' });
  assert.match(c.said().join('\n'), /Документы в порядке/);
  assert.equal(live('papers').length, 0);
  assert.equal(docData(dealOf(c)).renter.license, 'IDP 0000001');
});

test('имена разные: клиенту – «проверим», решает диспетчер кнопкой', async () => {
  const c = await booked({ from: shift(FROM, 60), to: shift(TO, 60) });
  await album(c, PASS, { ...LIC, name: 'JOHN SMITH' });
  assert.match(c.said().join('\n'), /Документы получили, спасибо! Проверим/);
  const e = live('papers')[0];
  assert.match(e.text, /имя в правах и в паспорте разное/);
  c.mark();
  await press(`papers:${e.id}:ok`);
  await settle();
  assert.match(c.said().join('\n'), /Документы в порядке/);
  assert.equal(docData(dealOf(c)).renter.passport, '700000001');
  assert.equal(live('papers').length, 0);
});

test('обычное фото – не документ: ответа о документах нет; ИИ молчит – фото не теряется, на пульте строка', async () => {
  const c = await booked({ from: shift(FROM, 80), to: shift(TO, 80) });
  await album(c, { kind: 'other' });
  assert.doesNotMatch(c.said().join('\n'), /Осталось фото|Документы/);
  await album(c, { fail: true }, { fail: true });
  assert.equal(live('papers').length, 1);
  assert.match(live('papers')[0].title, /Фото от клиента не прочитано/);
  const e = live('papers')[0];
  await press(`papers:${e.id}:skip`);
  assert.equal(live('papers').length, 0);
  assert.equal(await ct.contractTick(bkk(shift(FROM, 80), '10:00')), 0);
});

/* ------------------------------------------------------------ Бронь поменяли, отменили, PDF не вышел */

test('бронь перенесли: через 10 минут клиенту новый договор, один раз; договор, который правил человек, бот не трогает', async () => {
  const d = dealOf(one);
  const op = db.raw.prepare('SELECT * FROM op_drafts WHERE id = ?').get(d.op_id);
  db.raw.prepare('UPDATE op_drafts SET form = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(op.form), total: String(d.rent_thb - 1000) }), d.op_id);
  one.mark();
  const t = bkk(shift(FROM, -5), '12:00');
  await ct.contractTick(t);
  await settle();
  assert.deepEqual(one.said(), []);
  await ct.contractTick(t + 11 * 60000);
  await settle();
  assert.equal(one.said().length, 1);
  assert.match(one.said()[0], /Обновили договор/);
  assert.equal(docData(dealOf(one)).baseTotal, d.rent_thb - 1000);
  assert.equal(docData(dealOf(one)).prepaid, d.prepay_thb);
  one.mark();
  await ct.contractTick(t + 40 * 60000);
  assert.deepEqual(one.said(), []);
  // Деньги не дошли: клиенту второй договор не нужен, но к оплате при выдаче – вся сумма
  store.put(dealOf(one), { money: 'missing' });
  await ct.contractTick(t + 41 * 60000);
  assert.equal(docData(dealOf(one)).prepaid, 0);
  store.put(dealOf(one), { money: 'ok' });
  await ct.contractTick(t + 42 * 60000);
  assert.equal(docData(dealOf(one)).prepaid, d.prepay_thb);
  assert.deepEqual(one.said(), []);
  // Правил человек
  db.raw.prepare("UPDATE documents SET updated_by = 'Jack' WHERE id = ?").run(dealOf(one).data.doc.id);
  db.raw.prepare('UPDATE op_drafts SET form = ? WHERE id = ?').run(op.form, d.op_id);
  await ct.contractTick(t + 60 * 60000);
  await ct.contractTick(t + 80 * 60000);
  assert.deepEqual(one.said(), []);
  assert.equal(docData(dealOf(one)).baseTotal, d.rent_thb - 1000);
});

test('PDF не собрался: клиента всё равно просим о документах, договор уходит позже; ночью не пишем', async () => {
  fs.writeFileSync(noPdf, '');
  const c = await booked({ from: shift(FROM, 100), to: shift(TO, 100) });
  assert.equal(pdfs(c).length, 0);
  assert.match(c.out.join('\n'), /Договор пришлю сюда же\. А пока пришлите/);
  fs.rmSync(noPdf);
  await ct.contractTick(bkk(shift(FROM, 1), '03:00'));
  assert.equal(pdfs(c).length, 0);
  await ct.contractTick(bkk(shift(FROM, 1), '11:00'));
  await settle();
  assert.equal(pdfs(c).length, 1);
  c.day = shift(FROM, 100);
  // Накануне днём – одно напоминание, вечером – строка на пульте
  c.mark();
  await ct.contractTick(bkk(shift(c.day, -1), '12:30'));
  await settle();
  assert.match(c.said().join('\n'), /Завтра выдача: Honda ADV 350\. .*фото главной страницы паспорта и водительских прав/);
  c.mark();
  await ct.contractTick(bkk(shift(c.day, -1), '13:30'));
  await ct.contractTick(bkk(shift(c.day, -1), '17:10'));
  await settle();
  assert.deepEqual(c.said(), []);
  const e = live('papers').find((x) => x.chatKey === c.key);
  assert.match(e.title, /Документов нет: Honda ADV 350/);
  // «Принял» – больше об этом не говорим
  ev.closeEvent(e.id, { by: 'Owner', answer: 'принял' });
  await ct.contractTick(bkk(c.day, '09:30'));
  assert.equal(live('papers').some((x) => x.chatKey === c.key), false);
  // Бронь отменили – договор удалён, чтобы его не распечатали
  const id = dealOf(c).data.doc.id;
  db.raw.prepare("UPDATE op_drafts SET state = 'cancelled' WHERE id = ?").run(dealOf(c).op_id);
  await ct.contractTick(bkk(shift(c.day, -1), '18:00'));
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM documents WHERE id = ?').get(id).n, 0);
});

/* ------------------------------------------------------------ Пульт и печать */

test('пульт: договоры на сегодня и завтра, печать одним файлом; чужому – нет', async () => {
  const day = shift(FROM, 0);
  const now = bkk(shift(day, -1), '18:00');
  const d = dealOf(one);
  const moves = [
    { kind: 'booking', from: 1, plate: d.plate, model: ADV, vehicleId: d.vehicle_id, dealId: 1 },
    { kind: 'booking', from: 1, plate: '8473', model: XMAX, vehicleId: 3, dealId: 2 },
    { kind: 'booking', from: 1, plate: '8474', model: DUC, vehicleId: 4, dealId: 3 },
    { kind: 'request', from: 1, plate: '', model: ADV }
  ];
  const days = ct.contractDays(moves, now);
  assert.deepEqual(days[0].items, []);
  assert.deepEqual(days[1].items.map((x) => [x.plate, Boolean(x.docId), x.papers]), [[d.plate, true, 'ok'], ['8473', true, 'ok'], ['8474', false, null]]);
  const pdf = (await ct.contractsPdf(moves, day, now)).toString();
  for (const x of days[1].items.filter((i) => i.num)) assert.match(pdf, new RegExp(x.num));
  assert.equal(await ct.contractsPdf(moves, shift(day, -1), now), null);
  await assert.rejects(() => pult.pultContractsRoute({ roleId: 'manager', role: 'manager', perms: [] }, {}, {}, new URL('http://x/?id=2027-01-05')), { status: 403 });
  const links = await import('../src/fileLinks.js');
  assert.equal(links.parseFilePath(`/pult/contracts?id=${day}`).path, '/pult/contracts');
});

test('форма договора: на эти даты уже есть договор автопилота – второй не нужен', async () => {
  const d = dealOf(one);
  let out = null;
  await docs.docsPrefill({ ...BY, perms: ['docs_view', 'docs_edit'] }, {}, { writeHead() {}, end(b) { out = JSON.parse(b); }, setHeader() {} }, new URL(`http://x/?vehicleId=${d.vehicle_id}&from=${FROM}&to=${TO}`));
  assert.equal(out.groupContract?.id, d.data.doc.id);
  assert.equal(out.groupContract.auto, true);
});

test('документы пришли раньше брони – не просим второй раз', async () => {
  const c = client({ from: shift(FROM, 130), to: shift(TO, 130) });
  receipt = {};
  await c.confirm();
  if (store.activeDeal(c.key)?.state === 'approve') await go(c);
  receipt = { isReceipt: false };
  await album(c, PASS, LIC);
  assert.match(c.said().join('\n'), /Документы получили, спасибо! Впишем их в договор/);
  const d = store.activeDeal(c.key);
  receipt = { amount: String(d.pay_amount), date: todayIso(), time: '14:20', ref: `REFX${d.id}` };
  await c.photo(); await settle();
  assert.match(c.said().join('\n'), /Ваш договор .*Документы у нас уже есть/);
  const row = docRow(dealOf(c));
  assert.equal(JSON.parse(row.data).renter.passport, '700000001');
  assert.equal(fs.readdirSync(path.join(process.env.DATA_DIR, 'pending-wa', String(row.id))).length, 2);
});

test('автопилот остановлен: ни договоров, ни чтения документов', async () => {
  const n = reads;
  ap.setStopped(true, boss);
  await one.photo();
  assert.equal(reads, n);
  assert.equal(await ct.contractTick(bkk(shift(FROM, -3), '12:00')), 0);
  ap.setStopped(false, boss);
});
