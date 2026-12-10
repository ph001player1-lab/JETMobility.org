// Правки сообщений рабочей группы (решение владельца, 10.12): WhatsApp присылает исправленный текст «нового вида» —
// зашифрованным секретом исходного сообщения. Наблюдатель расшифровывает, портал переразбирает отчёт (госномер,
// суммы); не прочитали — отчёт в «Разобрать» с пометкой. Ручная правка в портале главнее правки из WhatsApp
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const journal = await import('../src/journal/journal.js');
const { openSecret, sealSecret, secretKey, secretStore, bareJid, unpad } = await import('../../observer/src/msgSecret.js');

const LID = '111222333444555@lid';
const PN = '66800000001@s.whatsapp.net';

test('ключ правки — как у WhatsApp: HKDF-SHA256 (соль — нули), info = id + отправитель + отправитель правки + «Message Edit»', () => {
  const secret = crypto.randomBytes(32);
  // То же, что HKDF в библиотеке WhatsApp (как расшифровка голосов в опросах): HMAC(нули, секрет) → HMAC(…, info‖1)
  const info = Buffer.from(`ABC123${PN}${PN}Message Edit`);
  const prk = crypto.createHmac('sha256', Buffer.alloc(32)).update(secret).digest();
  const expected = crypto.createHmac('sha256', prk).update(Buffer.concat([info, Buffer.from([1])])).digest();
  assert.deepEqual(secretKey(secret, 'ABC123', `66800000001:7@s.whatsapp.net`, PN), expected, 'номер устройства «:7» в адресе не участвует');
  assert.equal(bareJid('66800000001:12@s.whatsapp.net'), PN);
  assert.equal(bareJid(''), '');
});

test('расшифровка: подходит любой вид адреса автора (телефон или @lid), чужой секрет — null', () => {
  const secret = crypto.randomBytes(32);
  const plain = Buffer.from('RENT HD Sposter Black #9546');
  // WhatsApp взял внутренний номер (@lid) — мы знаем оба адреса автора
  const sealed = sealSecret({ secret, origId: 'MSG1', origSender: LID, modSender: LID, plain });
  const out = openSecret({ secret, origId: 'MSG1', senders: [PN, `111222333444555:3@lid`], payload: sealed.payload, iv: sealed.iv });
  assert.equal(out?.toString(), plain.toString());
  assert.equal(openSecret({ secret: crypto.randomBytes(32), origId: 'MSG1', senders: [PN, LID], payload: sealed.payload, iv: sealed.iv }), null, 'другой секрет');
  assert.equal(openSecret({ secret, origId: 'MSG2', senders: [PN, LID], payload: sealed.payload, iv: sealed.iv }), null, 'другое сообщение');
  assert.equal(openSecret({ secret, origId: 'MSG1', senders: [PN], payload: sealed.payload, iv: sealed.iv }), null, 'нет нужного адреса');
});

test('хранилище секретов: сутки, после перезапуска — из файла; хвост-дополнение снимается', () => {
  let now = 1_000_000;
  const store = secretStore({ ttlMs: 1000, now: () => now });
  assert.equal(store.put('A', Buffer.from([1, 2, 3]), [PN, null]), true);
  assert.equal(store.put('B', null, [PN]), false, 'без секрета не храним');
  const copy = secretStore({ ttlMs: 1000, now: () => now });
  copy.load(JSON.parse(JSON.stringify(store.toJSON())));
  assert.deepEqual([...copy.get('A').secret], [1, 2, 3]);
  assert.deepEqual(copy.get('A').senders, [PN]);
  now += 2000;
  store.put('C', Buffer.from([9]), [PN]);
  assert.equal(store.get('A'), null, 'старше суток (здесь — секунды) — забыли');
  assert.deepEqual([...unpad(Buffer.from([7, 7, 7, 2, 2]))], [7, 7, 7]);
  assert.equal(unpad(Buffer.from([7, 40])), null);
});

const store = (id, text, kind = 'issue') => {
  journal.storeMessage({ id, source: 'live', ts: '2026-12-10T08:32:42.000Z', author: '66800000001', authorName: 'Tester', text, mediaCount: 0 });
  return db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(id);
};
const RENT = (plate) => `RENT\n\nHD Sposter Black #${plate}\n\nDate: 9.12.26\nReturn: 12.12.26\nDay: 3\n\nPrice: 2.100 * 3 = 6.300 thb\nDeposit: 20.300 thb`;

test('правку прочитали: отчёт переразобран — госномер найден, «Разобрать» снято, пометка «изменено в WhatsApp»', () => {
  const before = store('E1', RENT(''));
  assert.equal(before.status, 'review', 'без госномера — в «Разобрать»');
  assert.equal(journal.editMessage('E1', RENT('9546')), true);
  const row = db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get('E1');
  assert.notEqual(row.status, 'review');
  assert.equal(row.wa_edit, 'ok');
  assert.ok(db.raw.prepare("SELECT 1 FROM wa_message_plates WHERE message_id = 'E1' AND plate = '9546'").get(), 'госномер 9546 у отчёта');
  const ev = journal.toEvent(row, new Map(), true);
  assert.equal(ev.waEdit, 'ok');
  assert.ok(ev.plates.some((p) => p.plate === '9546'));
});

test('правку не прочитали: отчёт — в «Разобрать» с пометкой; исправленное вручную в портале не трогаем', () => {
  const ok = store('E2', 'Booking Honda CBR650R #8209 From: 10.12.26 To: 19.12.26');
  assert.notEqual(ok.status, 'review');
  assert.equal(journal.markEditUnread('E2'), true);
  const row = db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get('E2');
  assert.equal(row.status, 'review');
  assert.equal(journal.toEvent(row, new Map(), true).waEdit, 'unread');
  // Ручная правка в портале главнее: правка из WhatsApp её не перезаписывает
  db.raw.prepare("UPDATE wa_messages SET edited_by = 'boss@test', status = 'parsed' WHERE id = 'E2'").run();
  assert.equal(journal.editMessage('E2', 'Booking Honda CBR650R #1111'), false);
  journal.markEditUnread('E2');
  assert.equal(db.raw.prepare("SELECT status FROM wa_messages WHERE id = 'E2'").get().status, 'parsed', 'исправлено вручную — в «Разобрать» не возвращаем');
  assert.equal(journal.markEditUnread('NOPE'), false);
});
