// 🔐 Ответы владельца по срочным делам одной зашифрованной правкой (решение владельца 02.01.2027): вежливый отказ, снятая бронь,
// закрытая заявка, обмен, который отменил менеджер. Клиенту уходит только то, что владелец разрешил. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { tempDataDir } from './helpers.js';

const dir = tempDataDir();
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const access = await import('../src/access.js');
const push = await import('../src/push.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { statusHistories, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { closeRequestQuiet } = await import('../src/requestDeals.js');
const { logClientIn, chatByKey } = await import('../src/botChats.js');
const ev = await import('../src/apEvents.js');
const journal = await import('../src/journal/journal.js');
const { ownerAnswers904 } = await import('../src/oneOffFixes.js');

const NOW = Date.now(), HOUR = 3600000;
const day = (n) => new Date(NOW + 7 * HOUR + n * 24 * HOUR).toISOString().slice(0, 10);
const dmy = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(2, 4)}`;
const stage = (id) => db.raw.prepare('SELECT stage, lost_note FROM request_stages WHERE request_id = ?').get(id);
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
const ask = (phone) => {
  logClientIn({ channel: 'whatsapp', key: `wa:${phone}`, address: `${phone}@s.whatsapp.net`, name: 'Test Client', phone, text: 'Hello' });
  return db.createRequest({ channel: 'whatsapp', kind: 'question', clientChatId: `${phone}@s.whatsapp.net`, clientName: 'Test Client', clientPhone: phone, lang: 'en', status: 'new' }).id;
};
access.saveStaff({ name: 'Test Boss', email: 'boss904@example.com', roleId: 'owner', active: true }, 'test', { isAdminEmail: () => false });

test('заявка закрывается тихо: отказ с причиной, второй раз и чужую закрытую не трогаем', () => {
  const a = ask('66800000941');
  assert.equal(closeRequestQuiet(a, { stage: 'lost', reason: 'other', note: 'взял в другом месте', by: 'Test' }), 'closed');
  assert.deepEqual({ ...stage(a) }, { stage: 'lost', lost_note: 'взял в другом месте' });
  assert.equal(closeRequestQuiet(a, { stage: 'done' }), 'already');
  assert.equal(stage(a).stage, 'lost');
  assert.equal(closeRequestQuiet(999999), 'already');
});

test('обмена не будет: аренда продлена до оплаченного дня, тревоги и заявка закрыты, клиенту ничего не ушло; повтор ничего не делает', async () => {
  saveVehicle({ plate: '7941', type: 'scooter', brand: 'Honda', model: 'ADV 350', clientModel: 'Honda ADV 350' }, 'boss904@example.com');
  const phone = '66800000942', key = `wa:${phone}`;
  journal.storeMessage({ id: 'OA1', source: 'live', ts: new Date(NOW - 72 * HOUR).toISOString(), author: '66800000009', authorName: 'Test Writer', mediaCount: 0,
    text: `Rented\nHonda ADV 350 #7941\n\nFrom: ${dmy(day(-3))}\nTo: ${dmy(day(-1))}\nRent: 2,000 thb\n\nContact\n+66 80 000 0942` });
  invalidateStatuses();
  const before = statusHistories(NOW).get('7941')?.rent;
  assert.ok(before, 'аренда открыта');
  const request = ask(phone), polite = ask('66800000943');
  ev.openEvent({ module: 'alerts', kind: 'promise', level: 'red', key: `promise:${key}:1`, title: 'Бот обещал менеджера', chatKey: key, requestId: request });
  ev.openEvent({ module: 'alerts', kind: 'noreturn', level: 'yellow', key: 'noreturn:7941:x', title: 'Возврат не записан', plate: '7941' });
  const sent = [];
  globalThis.fetch = async (url, o = {}) => { sent.push([String(url), String(o.body || '')]); return new Response(JSON.stringify({ ok: true, id: 'X' }), { status: 200, headers: { 'content-type': 'application/json' } }); };
  const file = path.join(process.env.DATA_DIR || dir, 'answers.txt');
  fs.writeFileSync(file, seal(JSON.stringify({
    polite: { chat: 'wa:66800000943', request: polite, note: 'страховка не подошла', text: 'Thank you for letting us know.' },
    keep: { chats: [key], plate: '7941', tail: '0000942', until: day(2), request, note: 'остаётся на своей технике' },
  })));
  await ownerAnswers904(file, NOW, { times: 0, ms: 1 });
  assert.match(db.getSetting('fix:owner-answers-904'), /^done .*closed without a message.*rental until/);
  assert.equal(statusHistories(NOW).get('7941').rent.until, day(2));
  assert.equal(ev.liveEvents().filter((e) => e.chatKey === key || e.plate === '7941').length, 0);
  assert.equal(stage(request).stage, 'done');
  assert.equal(stage(polite).stage, 'lost');
  assert.ok(chatByKey('wa:66800000943').no_reply_at, 'никто не ждёт — просто «ответ не нужен»');
  assert.equal(sent.filter(([u]) => /\/send/.test(u)).length, 0);
  await ownerAnswers904(file, NOW, { times: 0, ms: 1 });
  assert.equal(sent.filter(([u]) => /\/send/.test(u)).length, 0);
});

test('чужая аренда не продлевается: телефон не тот', async () => {
  const until = statusHistories(NOW).get('7941').rent.until;
  db.setSetting('fix:owner-answers-904', '');
  const file = path.join(process.env.DATA_DIR || dir, 'answers2.txt');
  fs.writeFileSync(file, seal(JSON.stringify({ keep: { chats: ['wa:66800000999'], plate: '7941', tail: '0000999', until: day(9), request: 999998, note: 'x' } })));
  await ownerAnswers904(file, NOW, { times: 0, ms: 1 });
  assert.match(db.getSetting('fix:owner-answers-904'), /rental not found/);
  assert.equal(statusHistories(NOW).get('7941').rent.until, until);
});

test('лишняя бронь уходит с табло без сообщений, срок первой техники — до конца оплаченного; чужой номер брони и другой отчёт не трогаем', async () => {
  saveVehicle({ plate: '7942', type: 'scooter', brand: 'Honda', model: 'ADV 350', clientModel: 'Honda ADV 350' }, 'boss904@example.com');
  saveVehicle({ plate: '7943', type: 'scooter', brand: 'Honda', model: 'ADV 350', clientModel: 'Honda ADV 350' }, 'boss904@example.com');
  journal.storeMessage({ id: 'OA2', source: 'live', ts: new Date(NOW - 72 * HOUR).toISOString(), author: '66800000009', authorName: 'Test Writer', mediaCount: 0,
    text: `Rented\nHonda ADV 350 #7942\n\nFrom: ${dmy(day(-3))}\nTo: ${dmy(day(0))}\nRent: 2,000 thb\n\nContact\n+66 80 000 0944` });
  journal.storeMessage({ id: 'OA3', source: 'live', ts: new Date(NOW - 71 * HOUR).toISOString(), author: '66800000009', authorName: 'Test Writer', mediaCount: 0,
    text: `Booking\nHonda ADV 350 #7943\n\nFrom: ${dmy(day(1))}\nTo: ${dmy(day(4))}\nRent: 2,000 thb\nReceived: 1,000 thb\n\nContact\n+66 80 000 0945` });
  invalidateStatuses();
  const { bookingCards, invalidateDeals } = await import('../src/deals.js');
  invalidateDeals();
  const card = () => bookingCards(NOW).find((c) => c.parts.at(-1).v.plate === '7943');
  const num = card().num;
  const sent = [];
  globalThis.fetch = async (url, o = {}) => { sent.push([String(url), String(o.body || '')]); return new Response(JSON.stringify({ ok: true, id: 'X' }), { status: 200, headers: { 'content-type': 'application/json' } }); };
  const run = async (name, data) => {
    db.setSetting('fix:owner-answers-904', '');
    const file = path.join(process.env.DATA_DIR || dir, name);
    fs.writeFileSync(file, seal(JSON.stringify(data)));
    await ownerAnswers904(file, NOW, { times: 0, ms: 1 });
    invalidateDeals();
    return db.getSetting('fix:owner-answers-904');
  };
  const wrong = { drop: [{ num: num + 500, plate: '7943', from: day(1), refund: 'returned', note: 'x' }], until: [{ plate: '7942', ref: 'OTHER', to: day(4) }] };
  assert.match(await run('a3.txt', wrong), /not found.*not needed/);
  assert.equal(card().state, 'planned');
  const right = { drop: [{ num, plate: '7943', from: day(1), refund: 'returned', note: 'предоплату вернули' }], until: [{ plate: '7942', ref: 'OA2', to: day(4) }] };
  assert.match(await run('a4.txt', right), new RegExp(`removed.*${day(4)}`));
  assert.equal(card().state, 'cancelled');
  assert.equal(statusHistories(NOW).get('7942').rent.until, day(4));
  assert.equal(sent.filter(([u]) => /\/send/.test(u)).length, 0);
  assert.match(await run('a5.txt', right), /not found.*not needed/);

  // Пересадка из отчёта не состоялась: срок и деньги целиком остаются у первой техники, у второй движения денег нет
  saveVehicle({ plate: '7944', type: 'scooter', brand: 'Honda', model: 'ADV 350', clientModel: 'Honda ADV 350' }, 'boss904@example.com');
  saveVehicle({ plate: '7945', type: 'scooter', brand: 'Honda', model: 'ADV 350', clientModel: 'Honda ADV 350' }, 'boss904@example.com');
  journal.storeMessage({ id: 'OA4', source: 'live', ts: new Date(NOW - 70 * HOUR).toISOString(), author: '66800000009', authorName: 'Test Writer', mediaCount: 0,
    text: `Rented\nHonda ADV 350 #7944\n\nFrom: ${dmy(day(-3))}\nTo: ${dmy(day(0))}\nRent: 7,000 thb\nReceived: 7,000 thb\n\nContact\n+66 80 000 0946` });
  const row = db.raw.prepare("SELECT data FROM wa_messages WHERE id = 'OA4'").get();
  const data = JSON.parse(row.data);
  data.plates.push({ plate: '7945', role: 'later', model: 'ADV 350' });
  data.fields.blocks = [{ plate: '7945', from: day(0), to: day(4), same: true }];
  db.raw.prepare("UPDATE wa_messages SET data = ? WHERE id = 'OA4'").run(JSON.stringify(data));
  db.raw.prepare("INSERT INTO wa_message_plates (message_id, plate, role) VALUES ('OA4', '7945', 'later')").run();
  invalidateStatuses();
  assert.match(await run('a6.txt', { until: [{ plate: '7944', ref: 'OA4', to: day(4), only: true }] }), new RegExp(day(4)));
  assert.equal(statusHistories(NOW).get('7944').rent.until, day(4));
  const after = JSON.parse(db.raw.prepare("SELECT data FROM wa_messages WHERE id = 'OA4'").get().data);
  assert.deepEqual([after.plates.map((p) => p.plate), after.fields.blocks, after.fields.to], [['7944'], undefined, day(4)]);
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM wa_message_plates WHERE message_id = 'OA4' AND plate = '7945'").get().n, 0);
});
