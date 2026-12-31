// 📝 Отчёт составляет бот, сотрудник отвечает «ок» (решение владельца 01.01.2027): клиент, залог и даты — из портала,
// пробег и топливо — с фото; не видно — просим цифры; второе «ок» второй записи не делает; полный отчёт человека не трогаем.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { tempDataDir } from './helpers.js';

tempDataDir();
process.env.ANTHROPIC_API_KEY = 'key-test';
process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:9';
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const access = await import('../src/access.js');
const draft = await import('../src/apDraft.js');
const people = await import('../src/apPeople.js');
const journal = await import('../src/journal/journal.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { bangkokDay } = await import('../src/util.js');

const BOSS = { email: 'owner@example.com', name: 'Owner Test', role: 'admin', roleId: 'owner', perms: [] };
access.saveStaff({ name: 'Test Courier', email: 'courier@example.com', roleId: 'courier', whatsapp: '66800000002', active: true }, 'test', { isAdminEmail: () => false });
const card = (plate, brand, model, type, mileage) => saveVehicle({ plate, type, brand, model, clientModel: `${brand} ${model}`, mileage }, BOSS.email);
card('7032', 'Honda', 'ADV 350', 'scooter', '13500');
card('350', 'Honda', 'Forza 300', 'scooter', '9000');
card('5145', 'Honda', 'CBR500R', 'motorcycle', '20100');
invalidateFleet();

const AUTHOR = '66800000002';
const who = { key: people.personKey(AUTHOR), name: 'Test Courier', agent: false };
let now = Date.now();
const day = (n) => { const [y, m, d] = bangkokDay(now + n * 86400000).split('-'); return `${d}.${m}.${y.slice(2)}`; };
const picture = (await sharp({ create: { width: 60, height: 40, channels: 3, background: '#234' } }).jpeg().toBuffer());

let n = 0;
/** Сообщение в группу: строка журнала, как её видит автопилот */
const group = (text, { photo = false, author = AUTHOR, quotedId = null } = {}) => {
  n += 1; now += 1000;
  const id = `G${n}`;
  journal.storeMessage({ id, source: 'live', ts: new Date(now).toISOString(), author, authorName: 'Test', text, mediaCount: photo ? 1 : 0, quotedId });
  if (photo) journal.saveMedia(id, picture, 'image/jpeg');
  return db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(id);
};
let seen = {};
let looks = 0;
draft.setDraftReader(async (images) => { looks += images.length; return { odometer: 0, unit: 'km', fuel_percent: -1, sure: 0, ...seen }; });
draft.setDraftLoader(async () => picture);
draft.setDraftReread(async () => {});
const thumbs = [];
draft.setDraftThumb(async (id) => { thumbs.push(id); return true; });
const posted = [];
draft.setDraftPost(async (report, images) => { posted.push({ report, images: images.length }); return `P${posted.length}`; });
const said = [];
const out = async (t) => { said.push(t); return `B${said.length}`; };
const start = (row, place = 'group') => draft.draftStart({ who, place, author: AUTHOR, text: row.text, list: [row], out, now });
const reply = (row, more = {}) => draft.draftReply({ who, place: 'group', author: AUTHOR, text: row.text, list: [row], quotedId: row.quoted_id, out, now, ...more });
const last = () => said.at(-1);

test('что считать коротким отчётом, а что нет', async () => {
  const { fleetRows } = await import('../src/pultFacts.js');
  const rows = await fleetRows(now);
  const hit = (t) => { const r = draft.draftIntent(t, rows); return r ? `${r.kind}:${r.row.plate}` : null; };
  for (const [t, want] of [['accepted 7032', 'return:7032'], ['Accepted ADV350 #7032', 'return:7032'], ['принял адв 350 7032', 'return:7032'], ['7032 back', 'return:7032'], ['รับคืน 7032 แล้ว', 'return:7032'],
    ['Delivered 5145', 'issue:5145'], ['выдал 5145', 'issue:5145'], ['ส่งรถ 5145 แล้ว', 'issue:5145'], ['acepted 7032', 'return:7032']]) assert.equal(hit(t), want, t);
  for (const t of ['Can you pick up 7032?', 'need to return 7032 tomorrow', 'Please pick up 7032', 'GN', 'I am back', 'завтра забрать 7032', 'ไปรับ 7032 ได้ไหม', '7032',
    'Accepted\nHonda ADV350 #7032\nLocation: office\nFuel: 80%\nMileage: 13,980\nReturned: 300 usd in cash\nContact +66 80 000 0009']) assert.equal(hit(t), null, t);
});

test('возврат: залог и клиент из отчёта о выдаче, пробег и топливо с фото, «ок» — отчёт записан один раз', async () => {
  group(`Rented\nHonda ADV350 #7032\n\nLocation: office\nFuel: 90%\nMileage: 13,500\n\nFrom: ${day(-5)}\nTo: ${day(0)}\n6 days\n\nRent: 6,000 thb\nDeposit: 300 usd\n\nReceived: 6,000 thb + 300 usd (in cash)\n\nHelmet: 1\nContact\n+66 80 000 0009`, { author: '66800000003' });
  now += 3600000;
  seen = { odometer: 13980, fuel_percent: 80, sure: 95 };
  const row = group('accepted 7032', { photo: true });
  assert.equal(await start(row), true);
  assert.match(last(), /Accepted\nHonda ADV 350 #7032/);
  assert.match(last(), /Fuel: 80%\nMileage: 13,980/);
  assert.match(last(), /Returned: 300 usd in cash/);
  assert.doesNotMatch(last(), /80 000 0009/, 'телефон клиента в черновике не пишем');
  assert.equal(draft.hasDraft(who.key, 'group', now), true);
  assert.equal(await reply(group('ok')), true);
  const saved = db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(row.id);
  assert.equal(saved.kind, 'return');
  assert.equal(saved.status, 'ok', saved.text);
  assert.match(saved.text, /Contact\n\+?66 ?80 ?000 ?0009/);
  assert.deepEqual(JSON.parse(saved.data).fields.mileage?.map((x) => x.km), [13980]);
  assert.equal(thumbs.length, 1, 'реакция вместо ещё одного сообщения');
  assert.equal(draft.hasDraft(who.key, 'group', now), false);
  assert.equal(await reply(group('ok')), false, 'второе «ок» уже не о черновике');
  assert.equal(posted.length, 0);
});

test('пробега не видно — просим; ответ цифрами; странный пробег переспрашиваем', async () => {
  seen = {};
  const row = group('7032 returned', { photo: true });
  assert.equal(await start(row), true);
  assert.match(last(), /can't see the mileage/);
  assert.doesNotMatch(last(), /Accepted/, 'сначала одно — пробег');
  assert.equal(await reply(group('1398')), true);
  assert.match(last(), /Mileage: 1,398/, 'сказал цифрами сам — верим');
  assert.equal(await reply(group('km 13990, fuel full')), true);
  assert.match(last(), /Fuel: 100%\nMileage: 13,990/);
  assert.equal(await reply(group('no')), true);
  assert.match(last(), /not recording/);
  assert.equal(draft.hasDraft(who.key, 'group', now), false);
  // Приборы прочитаны, но меньше прежнего пробега — не записываем молча
  seen = { odometer: 1398, sure: 95 };
  assert.equal(await start(group('accepted 7032', { photo: true })), true);
  assert.match(last(), /Mileage 1,398\? Before it was/);
  seen = { odometer: 13995, sure: 95, fuel_percent: 50 };
  assert.equal(await reply(group('', { photo: true })), true, 'снял ещё раз');
  assert.match(last(), /Mileage: 13,995/);
  await reply(group('no'));
});

test('выдача: даты, суммы и место из брони; залог с двумя вариантами — спросить какой', async () => {
  group(`Booking\nHonda CBR500R #5145\n\nFrom: ${day(0)}\nTo: ${day(4)}\n5 days\n\nRent: 7,500 thb\nDeposit: 9,000 thb/ 300 usd\nDelivery: 500 thb\n\nLocation: Test Hotel\nHelmet: 2\nContact\n+66 80 000 0010`, { author: '66800000003' });
  seen = { odometer: 20350, fuel_percent: 100, sure: 90 };
  const row = group('Delivered 5145', { photo: true });
  assert.equal(await start(row), true);
  assert.match(last(), /Which deposit: 9,000 thb \/ 300 usd\?/);
  assert.equal(await reply(group('usd')), true);
  assert.match(last(), /Rented\nHonda CBR500R #5145/);
  assert.match(last(), new RegExp(`From: ${day(0)}\nTo: ${day(4)}\n5 days`));
  assert.match(last(), /Rent: 7,500 thb\nDeposit: 300 usd\nDelivery: 500 thb/);
  // Поправка своими словами — через ИИ, но новых чисел он не добавит
  draft.setDraftFix(async (report) => ({ understood: true, report: report.replace('Test Hotel', 'Other Hotel').replace('7,500', '8,888') }));
  assert.equal(await reply(group('location is Other Hotel', { quotedId: `B${said.length}` })), true);
  assert.match(last(), /did not get it/, 'чужое число — поправку не принимаем');
  draft.setDraftFix(async (report) => ({ understood: true, report: report.replace('Test Hotel', 'Other Hotel') }));
  assert.equal(await reply(group('location is Other Hotel', { quotedId: `B${said.length - 1}` })), true);
  assert.match(last(), /Location: Other Hotel/);
  assert.doesNotMatch(last(), /80 000 0010/);
  assert.equal(await reply(group('ok thanks')), true);
  const saved = db.raw.prepare('SELECT kind, status, text, data FROM wa_messages WHERE id = ?').get(row.id);
  assert.equal(saved.kind, 'issue');
  assert.match(saved.text, /Contact/);
});

test('в группе чужие слова за ответ не принимаем', async () => {
  seen = { odometer: 14100, fuel_percent: 60, sure: 95 };
  await start(group('accepted 7032', { photo: true }));
  assert.equal(await reply(group('We need to buy oil and filters for all bikes this week, who can go to the shop?')), false);
  assert.equal(await reply(group('ok', { quotedId: 'SOMEONE-ELSE' })), false, 'цитата другого сообщения');
  now += 30 * 60000;
  assert.equal(await reply(group('ok')), false, 'полчаса спустя «ок» без цитаты — уже о другом');
  assert.equal(await reply(group('ok', { quotedId: `B${said.length}` })), true, 'цитатой — можно');
});

test('личный чат: сначала фото, потом слова; отчёт с фото уходит в группу; по-тайски', async () => {
  people.setLang(who.key, 'th');
  seen = { odometer: 14200, fuel_percent: 70, sure: 95 };
  looks = 0;
  draft.keepPhoto(who.key, 'D1', now); draft.keepPhoto(who.key, 'D2', now);
  assert.equal(draft.earlyCount(who.key), 2);
  const row = { id: 'D3', ts: new Date(now).toISOString(), text: 'รับคืน 7032 แล้ว', media_count: 0 };
  assert.equal(await start(row, 'direct'), true);
  assert.equal(looks, 2);
  assert.match(last(), /เช็กให้หน่อย/);
  assert.match(last(), /Mileage: 14,200/);
  const direct = (text) => ({ id: `D${n += 1}`, ts: new Date(now).toISOString(), text, media_count: 0 });
  const ok = direct('ใช่ครับ');
  const args = { who, place: 'direct', author: AUTHOR, text: ok.text, list: [ok], quotedId: null, out, now };
  const [a, b] = await Promise.all([draft.draftReply(args), draft.draftReply(args)]);
  assert.ok(a && b);
  assert.equal(posted.length, 1, 'двойное «ок» — один отчёт');
  assert.equal(posted[0].images, 2);
  assert.match(posted[0].report, /^Accepted\nHonda ADV 350 #7032/);
  assert.match(last(), /บันทึกแล้ว/);
  people.setLang(who.key, null);
});

test('отчёт не ушёл — черновик остаётся, можно повторить', async () => {
  draft.setDraftPost(async () => { throw Object.assign(new Error('offline'), { code: 'wabot_offline' }); });
  await start({ id: 'D50', ts: new Date(now).toISOString(), text: 'accepted 7032', media_count: 1 }, 'direct');
  const ok = { id: 'D51', ts: new Date(now).toISOString(), text: 'ok', media_count: 0 };
  await assert.rejects(draft.draftReply({ who, place: 'direct', author: AUTHOR, text: 'ok', list: [ok], quotedId: null, out, now }), /offline/);
  assert.equal(draft.hasDraft(who.key, 'direct', now), true);
});
