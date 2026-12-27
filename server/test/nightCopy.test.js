// 🌙 Ночная копия: два файла в Telegram (Excel и база), «Скачать всё» и напоминание по понедельникам.
// Имена, телефоны и номера машин здесь выдуманные.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { Writable, Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

const dataDir = tempDataDir();
const uploads = fs.mkdtempSync(path.join(os.tmpdir(), 'night-up-'));
fs.mkdirSync(path.join(uploads, 'cars'));
fs.writeFileSync(path.join(uploads, 'cars', 'фото 1.jpg'), Buffer.alloc(5000, 7));
process.env.UPLOADS_DIR = uploads;
process.env.STAFF_EMAILS = 'main@example.com';

// Telegram-заглушка: что прислали; broken — чаты, которым сейчас не доставить
const tg = [];
const broken = new Set();
const tgServer = http.createServer((req, res) => {
  const parts = [];
  req.on('data', (c) => parts.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(parts);
    const text = raw.toString('latin1');
    const json = (req.headers['content-type'] || '').includes('json') ? JSON.parse(raw) : null;
    const chat = json ? String(json.chat_id) : /name="chat_id"\r\n\r\n(-?\d+)/.exec(text)?.[1];
    if (broken.has(chat)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }));
      return;
    }
    const file = /filename="([^"]+)"[^]*?\r\n\r\n/.exec(text);
    const start = file ? file.index + file[0].length : 0;
    tg.push({ method: req.url.split('/').pop(), chat, text: json?.text || '', silent: json ? json.disable_notification : text.includes('name="disable_notification"\r\n\r\ntrue'),
      name: file?.[1] || null, data: file ? raw.subarray(start, raw.lastIndexOf('\r\n--')) : null,
      caption: json ? '' : Buffer.from(/name="caption"\r\n\r\n([^]*?)\r\n--/.exec(text)?.[1] || '', 'latin1').toString('utf8') });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, result: { message_id: tg.length } }));
  });
});
await new Promise((r) => tgServer.listen(0, '127.0.0.1', r));
process.env.TELEGRAM_BOT_TOKEN = '1:test';
process.env.TELEGRAM_API_BASE = `http://127.0.0.1:${tgServer.address().port}`;
after(() => tgServer.close());

await import('../src/staffPortal.js');
await import('../src/analyst.js');
const db = await import('../src/db.js');
const { nightlyBackup, remindArchive, nightPeople, backupAll, backupNight, backupNightSave } = await import('../src/backupNight.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { dataWorkbook } = await import('../src/dataSheet.js');
const { excelDate, writeXlsx } = await import('../src/xlsxWrite.js');
const { readSheets } = await import('../src/xlsx.js');
const { unzip } = await import('../src/zip.js');
const { listCopies } = await import('../src/dbCopy.js');

const now = Date.now();
const day = (n) => new Date(now + 7 * 3600000 + n * 86400000).toISOString().slice(0, 10);
const bkk = (d, h) => Date.parse(`${d}T${String(h).padStart(2, '0')}:10:00+07:00`);

const addStaff = db.raw.prepare('INSERT INTO access_staff (email, name, role_id, telegram_id, active, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 1, ?5, ?5)');
addStaff.run('main@example.com', 'Главный', 'admin', '101', new Date(now).toISOString());
addStaff.run('boss@example.com', 'Владелец', 'owner', '102', new Date(now).toISOString());
addStaff.run('silent@example.com', 'Без телеграма', 'owner', null, new Date(now).toISOString());
saveVehicle({ plate: '9001', type: 'scooter', brand: 'Honda', model: 'ADV 350', clientModel: 'Honda ADV 350' }, 'main@example.com');

const clear = () => tg.splice(0);
const nights = () => db.raw.prepare("SELECT status, error, sent_to, week FROM db_backups WHERE kind = 'nightly' ORDER BY id").all().map((r) => ({ ...r }));
const admin = { email: 'main@example.com', name: 'Главный', roleId: 'admin', role: 'admin' };

class Res extends Writable {
  constructor() { super(); this.parts = []; this.headers = {}; }
  writeHead(status, headers) { this.status = status; this.headers = headers; return this; }
  setHeader() {}
  _write(chunk, enc, cb) { this.parts.push(Buffer.from(chunk)); setImmediate(cb); }
  get body() { return Buffer.concat(this.parts); }
}
const call = async (fn, staff, body) => {
  const res = new Res();
  const req = body ? Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { headers: { 'content-type': 'application/json' }, method: 'POST' }) : { headers: {}, method: 'GET' };
  const end = new Promise((r) => res.once('finish', r));
  await fn(staff, req, res);
  await end;
  await new Promise((r) => setImmediate(r));
  return res;
};

test('до 03:00 тишина; потом главному админу два файла без звука, второй раз за ночь — нет', async () => {
  const d = day(1);
  assert.equal(await nightlyBackup(bkk(d, 2)), null);
  assert.equal(tg.length, 0);
  const r = await nightlyBackup(bkk(d, 3));
  assert.equal(r.status, 'ok');
  assert.deepEqual(tg.map((x) => [x.method, x.chat, x.silent]), [['sendDocument', '101', true], ['sendDocument', '101', true]]);
  assert.match(tg[0].name, /^JetMobility-.*\.xlsx$/);
  assert.match(tg[1].name, /^kokon-db-.*\.db\.gz$/);
  assert.match(tg[1].caption, /Из неё восстанавливают портал/);
  assert.equal(await nightlyBackup(bkk(d, 4)), null);
  assert.equal(tg.length, 2);
  assert.equal(listCopies(dataDir).filter((c) => c.kind === 'night').length, 1, 'та же база осталась на сервере');
});

test('база из Telegram открывается, секретов входа в ней нет, проверка восстановления её принимает', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'night-db-'));
  const gz = path.join(dir, tg[1].name);
  fs.writeFileSync(gz, tg[1].data);
  fs.writeFileSync(path.join(dir, 'x.db'), zlib.gunzipSync(tg[1].data));
  const copy = new DatabaseSync(path.join(dir, 'x.db'));
  assert.equal(copy.prepare("SELECT COUNT(*) n FROM fleet_vehicles WHERE plate = '9001'").get().n, 1);
  assert.equal(copy.prepare("SELECT COUNT(*) n FROM settings WHERE key = 'auth_secret'").get().n, 0);
  copy.close();
  const out = execFileSync(process.execPath, ['--no-warnings', 'src/dbCopy.js', 'check', gz], { env: { ...process.env, DATA_DIR: dir }, encoding: 'utf8' });
  assert.match(out, /1/);
  clear();
});

test('Telegram не принял: повтор через час, строка в истории одна, копия на сервере одна', async () => {
  const d = day(2);
  broken.add('101');
  assert.equal((await nightlyBackup(bkk(d, 3))).status, 'failed');
  assert.equal(await nightlyBackup(bkk(d, 3) + 20 * 60000), null, 'раньше чем через час не повторяем');
  assert.equal((await nightlyBackup(bkk(d, 4) + 60000)).status, 'failed');
  broken.clear();
  assert.equal((await nightlyBackup(bkk(d, 5) + 120000)).status, 'ok');
  assert.deepEqual(nights().map((x) => [x.week, x.status, x.sent_to]), [[day(1), 'ok', 'Главный'], [d, 'ok', 'Главный']]);
  assert.equal(listCopies(dataDir).filter((c) => c.kind === 'night').length, 2);
  clear();
});

test('кому присылать: выбирают админ и владелец; без Telegram — не выбрать; менеджеру нельзя', async () => {
  assert.deepEqual(nightPeople().map((p) => [p.name, p.on]).sort(), [['Без телеграма', false], ['Владелец', false], ['Главный', true]]);
  const r = await call(backupNightSave, admin, { emails: ['boss@example.com', 'stranger@example.com'] });
  const info = JSON.parse(r.body);
  assert.deepEqual(info.people.filter((p) => p.on).map((p) => p.name), ['Владелец']);
  assert.doesNotMatch(r.body.toString(), /10[12]"/, 'номера чатов на экран не отдаём');
  await nightlyBackup(bkk(day(3), 3));
  assert.deepEqual([...new Set(tg.map((x) => x.chat))], ['102']);
  clear();
  const manager = { email: 'm@example.com', roleId: 'manager', role: 'manager' };
  for (const fn of [backupAll, backupNight, backupNightSave]) await assert.rejects(fn(manager, { headers: {} }, new Res()), /owner_or_admin_only/);
  // Никого не выбрали — копия остаётся на сервере, в истории видно почему
  await call(backupNightSave, admin, { emails: [] });
  assert.equal((await nightlyBackup(bkk(day(4), 3))).error, 'no_telegram');
  assert.equal(await nightlyBackup(bkk(day(4), 9)), null);
  assert.equal(tg.length, 0);
  await call(backupNightSave, admin, { emails: ['main@example.com'] });
});

/** Ближайший понедельник не раньше чем через n дней */
const monday = (n) => { for (let i = n; ; i++) if (new Date(`${day(i)}T00:00:00Z`).getUTCDay() === 1) return day(i); };

test('по понедельникам с 10:00 одно напоминание; скачали архив — не напоминаем', async () => {
  const m = monday(5);
  assert.equal(await remindArchive(bkk(m, 9)), null);
  assert.equal(await remindArchive(bkk(m, 10)), 1);
  assert.match(tg[0].text, /Скачать всё/);
  assert.match(tg[0].text, /ещё ни разу/);
  assert.equal(await remindArchive(bkk(m, 11)), null);
  assert.equal(await remindArchive(bkk(m, 10) + 86400000), null, 'во вторник молчим');
  clear();
  const res = await call(backupAll, admin);
  assert.equal(Number(res.headers['Content-Length']), res.body.length, 'размер объявлен точно');
  const files = unzip(res.body);
  assert.deepEqual([...files.keys()].map((n) => n.replace(/\d{4}-.*?(?=\.)/, '…')), ['kokon-db-….db.gz', 'JetMobility-….xlsx', 'Как восстановить.txt', 'site-photos/cars/фото 1.jpg']);
  assert.equal(files.get('site-photos/cars/фото 1.jpg')().length, 5000);
  const at = db.raw.prepare("SELECT at, gz_bytes FROM db_backups WHERE kind = 'archive'").all();
  assert.equal(at.length, 1);
  assert.equal(at[0].gz_bytes, res.body.length);
  // Через неделю после скачивания — снова напоминаем, через 3 дня — нет
  const near = [0, 1, 2, 3, 4].map((i) => day(i)).find((x) => new Date(`${x}T00:00:00Z`).getUTCDay() === 1);
  if (near) assert.equal(await remindArchive(bkk(near, 10)), null);
  assert.equal(await remindArchive(bkk(monday(12), 10)), 1);
  clear();
});

test('разработчику архив без ключей и без отметки о скачивании', async () => {
  const before = db.raw.prepare("SELECT COUNT(*) n FROM db_backups WHERE kind = 'archive'").get().n;
  db.setSetting('push_vapid', '{"private":"secret"}');
  const res = await call(backupAll, { ...admin, readOnly: true });
  const files = unzip(res.body);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'night-dev-'));
  fs.writeFileSync(path.join(dir, 'x.db'), zlib.gunzipSync([...files].find(([n]) => n.endsWith('.db.gz'))[1]()));
  const copy = new DatabaseSync(path.join(dir, 'x.db'));
  assert.equal(copy.prepare("SELECT COUNT(*) n FROM settings WHERE key IN ('push_vapid', 'auth_secret')").get().n, 0);
  copy.close();
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM db_backups WHERE kind = 'archive'").get().n, before);
});

test('Excel: листы, даты и числа ячейками, спецзнаки не ломают файл', async () => {
  const book = readSheets((await dataWorkbook(now)).data);
  const names = book.map((s) => s.name);
  assert.deepEqual(names.slice(0, 3), ['Сейчас в аренде', 'Брони', 'Парк']);
  for (const n of ['Аренды', 'Клиенты', 'Заявки', 'Деньги по дням', 'Залоги', 'Долги клиентов']) assert.ok(names.includes(n), n);
  assert.equal(book.find((s) => s.name === 'Парк').rows[1][0], '9001');
  assert.equal(excelDate('2026-12-27'), 46383);
  assert.equal(excelDate('2026-12-27T05:00:00.000Z'), 46383.5, 'время по Пхукету');
  assert.equal(excelDate('нет'), null);
  const odd = readSheets(await writeXlsx([{ name: 'А/Б: [тест]', cols: [{ title: 'Имя' }, { title: 'Сумма', type: 'money' }], rows: [['<b>&"\u0001 \uD83D Иван', 12500], [null, 0]] }]));
  assert.equal(odd[0].rows[1][0].replace('\uFFFD', '?'), '<b>&" ? Иван');
  assert.equal(Number(odd[0].rows[1][1]), 12500);
});
