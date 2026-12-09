// Счетовод ④: читает каждое сообщение рабочей группы (кроме отметок смены и сообщений портала),
// пачкой по нескольку; фото чеков и переводов — только с суммой в подписи или рядом с денежным
// сообщением того же автора; паспорта и договоры («чувствительные» фото) — никогда. Свой бот,
// своя роль задач. ИИ в тестах подменяется. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempDataDir } from './helpers.js';

tempDataDir();
process.env.ANTHROPIC_API_KEY = 'key-test';

const db = await import('../src/db.js');
const access = await import('../src/access.js');
const it = await import('../src/itSettings.js');
const gf = await import('../src/groupFinance.js');
const { mediaDir } = await import('../src/journal/journal.js');

const by = 'admin@test';
access.saveStaff({ name: 'Test Kostya', email: 'kostya@test.dev', roleId: 'courier', active: true, whatsapp: '66800000011' }, by, { isAdminEmail: () => false });
const KOSTYA = '66800000011@c.us';

const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
const msg = (id, min, text, kind = 'note', author = KOSTYA) =>
  run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status) VALUES (?, 'test', ?, ?, 'Kostya', ?, ?, 'parsed')", id, ago(min), author, text, kind);
fs.mkdirSync(mediaDir, { recursive: true });
const photo = (messageId, sensitive = 0) => {
  const file = `${messageId}-${Math.random().toString(36).slice(2)}.jpg`;
  fs.writeFileSync(path.join(mediaDir, file), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  return Number(run("INSERT INTO wa_media (message_id, file, mime, bytes, created_at, sensitive) VALUES (?, ?, 'image/jpeg', 4, ?, ?)",
    messageId, file, new Date().toISOString(), sensitive).lastInsertRowid);
};
const row = (id) => db.raw.prepare('SELECT * FROM fin_ai WHERE message_id = ?').get(id);
const answer = (relevant, extra = {}) => ({ relevant, summary: relevant ? 'деньги' : '', moves: [], balances: [], unsure: false, question: '', ...extra });

test('читает всё, где есть текст; отметки смены, фото без текста и сообщения портала — нет', () => {
  assert.equal(gf.wantsReading({ text: 'Привет, еду на Карон', kind: 'note' }), true);
  assert.equal(gf.wantsReading({ text: 'Выдал PCX, взял 3500', kind: 'issue' }), true);
  assert.equal(gf.wantsReading({ text: '👍', kind: 'note' }), false);
  assert.equal(gf.wantsReading({ text: '', kind: 'media' }), false);
  assert.equal(gf.wantsReading({ text: 'пришёл', kind: 'shift_start' }), false);
  assert.equal(gf.wantsReading({ text: 'Выдача 2 000 [portal #12]', kind: 'issue' }), false);
});

test('фото: своё — если в подписи сумма; соседнее — если сообщение про деньги; паспорт — никогда', () => {
  // своё фото с суммой
  msg('m1', 30, 'чек 1500');
  const own = photo('m1');
  assert.deepEqual(gf.photosFor({ message_id: 'm1' }).map((p) => p.id), [own]);
  // своё фото без суммы — не берём
  msg('m2', 60, 'смотри');
  photo('m2');
  assert.deepEqual(gf.photosFor({ message_id: 'm2' }), []);
  // фото отдельным сообщением рядом (той же минутой) с «сдал кассу 4000»
  msg('m3', 120, 'сдал кассу 4000');
  msg('m3p', 120, '', 'media');
  const near = photo('m3p');
  // паспорт рядом — «чувствительное», никогда не уходит
  msg('m3s', 121, '', 'media');
  photo('m3s', 1);
  assert.deepEqual(gf.photosFor({ message_id: 'm3' }).map((p) => p.id), [near]);
  // фото другого автора рядом — не его
  msg('m4', 200, 'перевёл 2000');
  msg('m4p', 200, '', 'media', '66800000099@c.us');
  photo('m4p');
  assert.deepEqual(gf.photosFor({ message_id: 'm4' }), []);
});

test('фото к отчёту о возврате (техника) и фото, привязанное к другому отчёту, — не чеки', () => {
  msg('r1', 500, 'Возврат PCX 1234, вернул залог 3000', 'return');
  photo('r1');
  assert.deepEqual(gf.photosFor({ message_id: 'r1' }), []);
  // отдельное фото рядом с «оплата 1500», но уже привязанное к отчёту о возврате
  msg('r2', 600, 'Возврат ADV 5678', 'return');
  msg('r2p', 600, '', 'media');
  const p = photo('r2p');
  run('UPDATE wa_media SET report_id = ? WHERE id = ?', 'r2', p);
  msg('r3', 600, 'оплата 1500 переводом');
  assert.deepEqual(gf.photosFor({ message_id: 'r3' }), []);
});

test('уже приложенное к другому сообщению фото второй раз не идёт; задача «фото» выключена — без фото', () => {
  msg('m5', 300, 'оплата 1000');
  msg('m5p', 300, '', 'media');
  const p = photo('m5p');
  msg('m6', 301, 'залог 3000');
  run("INSERT INTO fin_ai (message_id, ts, author, kind, text, status, photos, photo_ids, created_at, updated_at) VALUES ('m6', ?, ?, 'note', 'залог 3000', 'done', 1, ?, ?, ?)",
    ago(301), KOSTYA, JSON.stringify([p]), ago(1), ago(1));
  assert.deepEqual(gf.photosFor({ message_id: 'm5' }), []);
  // роль Счетовода: «фото» закрыто — фото не берём, текст читаем
  msg('m7', 400, 'чек 700');
  photo('m7');
  access.saveRole({ id: 'ai_ledger', perms: { photos: 'none' } }, by);
  assert.deepEqual(gf.photosFor({ message_id: 'm7' }), []);
  assert.equal(it.aiAllowed('finance_photo').code, 'ai_task_off');
  assert.equal(it.aiAllowed('group_finance').ok, true);
  access.saveRole({ id: 'ai_ledger', perms: { photos: 'on' } }, by);
  assert.equal(access.aiLedgerTaskAllowed('finance_photo'), true);
});

test('проход: текст — пачкой, фото — отдельно; ответ раскладывается по сообщениям, пропущенное — в очередь', async () => {
  run('DELETE FROM wa_messages');
  run('DELETE FROM fin_ai');
  run('DELETE FROM wa_media');
  msg('t1', 10, 'Еду на Карон');
  msg('t2', 9, 'Выдал PCX, взял 3500 наличными');
  msg('t3', 8, 'сдал кассу 4000');
  msg('t4', 7, 'чек на бензин 300');
  const fuel = photo('t4');
  msg('s1', 6, 'пришёл', 'shift_start');
  msg('fresh', 1, 'оплата 500'); // моложе 3 минут — ждёт
  const calls = { one: [], batch: [] };
  const ai = {
    one: async (opts) => { calls.one.push(opts); return { result: answer(true, { summary: 'бензин' }), model: opts.model, usd: 0.01 }; },
    batch: async (opts) => {
      calls.batch.push(opts);
      // ИИ ответил на 1 и 2, про третье забыл
      return { result: { messages: [{ n: '1', ...answer(false) }, { n: '2', ...answer(true) }] }, model: opts.model, usd: 0.03 };
    }
  };
  await gf.scanGroupFinance(ai);
  assert.equal(calls.batch.length, 1);
  assert.deepEqual(calls.batch[0].items.map((x) => x.text), ['Еду на Карон', 'Выдал PCX, взял 3500 наличными', 'сдал кассу 4000']);
  assert.equal(calls.batch[0].items[1].author, 'Test Kostya');
  assert.equal(calls.one.length, 1);
  assert.equal(calls.one[0].text, 'чек на бензин 300');
  assert.equal(calls.one[0].images.length, 1);
  // Модель Счетовода (Sonnet по умолчанию; Opus для текста не тратим)
  assert.equal(calls.batch[0].model, 'claude-sonnet-5-5');
  assert.equal(row('t1').status, 'done');
  assert.equal(JSON.parse(row('t1').result).relevant, false);
  assert.equal(JSON.parse(row('t2').result).relevant, true);
  assert.equal(JSON.parse(row('t2').result).n, undefined);
  assert.equal(row('t2').usd, 0.01);
  // пропущенное ИИ — снова в очереди, с ошибкой
  assert.equal(row('t3').status, 'queued');
  assert.equal(row('t3').error, 'ai_missed');
  assert.equal(row('t4').photos, 1);
  assert.deepEqual(JSON.parse(row('t4').photo_ids), [fuel]);
  assert.equal(row('s1').status, 'skip');
  assert.equal(row('fresh').status, 'queued');
  // Следующий проход дочитывает пропущенное
  calls.batch.length = 0;
  ai.batch = async (opts) => { calls.batch.push(opts); return { result: { messages: [{ n: '1', ...answer(true) }] }, model: opts.model, usd: 0.01 }; };
  await gf.scanGroupFinance(ai);
  assert.deepEqual(calls.batch[0].items.map((x) => x.text), ['сдал кассу 4000']);
  assert.equal(row('t3').status, 'done');
});

test('выключенный Счетовод — сообщения ждут в очереди, не теряются', async () => {
  msg('w1', 20, 'расход 250 мойка');
  it.saveAiBot('ledger', { on: false });
  const ai = { one: async () => { throw Object.assign(new Error('off'), { code: 'ai_bot_off' }); }, batch: async () => { throw Object.assign(new Error('off'), { code: 'ai_bot_off' }); } };
  await gf.scanGroupFinance(ai);
  assert.equal(row('w1').status, 'queued');
  assert.equal(row('w1').attempts, 0);
  it.saveAiBot('ledger', { on: true });
});

test('Счетовод — свой бот: деньги не у ② и роль ② их не закрывает', () => {
  assert.equal(it.aiBotOf('group_finance'), 'ledger');
  assert.equal(it.aiBotOf('finance_report'), 'ledger');
  assert.equal(it.aiBotOf('finance_photo'), 'ledger');
  access.saveRole({ id: 'ai_docs', perms: { contracts: 'none', ops: 'none', vehicles: 'none', translate: 'none', dialogs: 'none' } }, by);
  assert.equal(it.aiAllowed('group_finance').ok, true);
  access.saveRole({ id: 'ai_ledger', perms: { group: 'none' } }, by);
  assert.equal(it.aiAllowed('group_finance').code, 'ai_task_off');
  assert.equal(it.aiAllowed('finance_report').ok, true);
  access.saveRole({ id: 'ai_ledger', perms: { group: 'on' } }, by);
});
