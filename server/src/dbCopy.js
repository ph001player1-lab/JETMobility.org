/**
 * ============================================================================
 * 💾 Копии базы на сервере и восстановление из копии (решение владельца 27.12)
 * ============================================================================
 * Копии лежат в /data/backups:
 *   deploy-…  — перед каждой выкаткой (update.sh), полная, последние 5;
 *   night-…   — ночная (backup.js), та же, что уходит в Telegram, последние 7;
 *   before-restore-… — база, которую заменили при восстановлении, последние 3.
 *
 * Команды (их запускают deploy/update.sh и deploy/restore.sh, сервер для них не нужен):
 *   node src/dbCopy.js save             — копия перед выкаткой
 *   node src/dbCopy.js list             — какие копии есть
 *   node src/dbCopy.js check ФАЙЛ       — что внутри копии и годится ли она
 *   node src/dbCopy.js restore ФАЙЛ     — заменить базу (сервер остановлен); прежняя остаётся рядом
 *   node src/dbCopy.js undo             — вернуть базу, которая была до последнего восстановления
 * ФАЙЛ — .db.gz из Telegram или письма, .zip из «Скачать всё» (с фото для сайта), просто .db или имя копии из list.
 *
 * db.js здесь не подключаем: он применил бы миграции новой версии к рабочей базе ещё до выкатки.
 * ============================================================================
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { unzipBase } from './zip.js';
import { MIGRATIONS, migrate } from './migrations.js';

export const KEEP = { deploy: 5, night: 7, 'before-restore': 3 };
export const PHOTOS = 'site-photos/';
const NEEDED = ['settings', 'fleet_vehicles', 'requests', 'crm_clients'];
const FILE = /^(deploy|night|before-restore)-\d{4}-\d{2}-\d{2}-\d{6}\.db(\.gz)?$/;

export const copiesDir = (dataDir) => path.join(dataDir, 'backups');
const stamp = (now) => new Date(now + 7 * 3600000).toISOString().slice(0, 19).replace('T', '-').replaceAll(':', '');

/** Копии на сервере, новые первыми: { name, kind, at, bytes } */
export function listCopies(dataDir) {
  let names = [];
  try { names = fs.readdirSync(copiesDir(dataDir)); } catch { return []; }
  return names.filter((n) => FILE.test(n)).map((name) => {
    const d = /(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})(\d{2})\.db/.exec(name);
    return { name, kind: FILE.exec(name)[1], at: new Date(`${d[1]}T${d[2]}:${d[3]}:${d[4]}+07:00`).toISOString(), bytes: fs.statSync(path.join(copiesDir(dataDir), name)).size };
  }).sort((a, b) => b.at.localeCompare(a.at));
}

/** Лишние старые копии одного вида — убрать */
export function pruneCopies(dataDir, kind) {
  for (const c of listCopies(dataDir).filter((x) => x.kind === kind).slice(KEEP[kind])) {
    for (const ext of ['', '-wal', '-shm']) fs.rmSync(path.join(copiesDir(dataDir), c.name + ext), { force: true });
  }
}

/** Положить готовую сжатую копию (ночная) */
export async function keepCopy(dataDir, kind, gz, now = Date.now()) {
  const dir = copiesDir(dataDir);
  await fs.promises.mkdir(dir, { recursive: true });
  const name = `${kind}-${stamp(now)}.db.gz`;
  const part = path.join(dir, `${name}.part`);
  try {
    await fs.promises.writeFile(part, gz, { flush: true });
    await fs.promises.rename(part, path.join(dir, name));
  } finally { await fs.promises.rm(part, { force: true }); }
  pruneCopies(dataDir, kind);
  return name;
}

/** Полная копия рабочей базы перед выкаткой; сервер при этом работает */
export async function saveCopy(dataDir, now = Date.now()) {
  const live = path.join(dataDir, 'kokon.db');
  if (!fs.existsSync(live)) return null;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kokon-copy-'));
  try {
    const src = new DatabaseSync(live, { readOnly: true });
    try { src.prepare('VACUUM INTO ?').run(path.join(tmp, 'copy.db')); } finally { src.close(); }
    const dir = copiesDir(dataDir);
    fs.mkdirSync(dir, { recursive: true });
    const name = `deploy-${stamp(now)}.db.gz`;
    const part = path.join(dir, `${name}.part`);
    try {
      await pipeline(fs.createReadStream(path.join(tmp, 'copy.db')), zlib.createGzip({ level: 6 }), fs.createWriteStream(part, { flush: true }));
      fs.renameSync(part, path.join(dir, name));
    } finally { fs.rmSync(part, { force: true }); }
    pruneCopies(dataDir, 'deploy');
    return name;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Что внутри файла: { db: Buffer, photos: [[имя, () => Buffer]] }. Вид узнаём по содержимому, а не по имени */
export function openCopy(file) {
  const raw = fs.readFileSync(file);
  let photos = [];
  let body = raw;
  if (raw.readUInt32LE(0) === 0x04034b50) {
    const files = unzipBase(raw);
    const base = [...files.keys()].find((n) => /(^|\/)[^/]+\.db(\.gz)?$/.test(n));
    if (!base) throw new Error('В архиве нет базы (.db.gz)');
    body = files.get(base)();
    // Чужие пути («../») из архива не берём
    photos = [...files].filter(([n]) => n.startsWith(PHOTOS) && !n.endsWith('/') && !n.split('/').includes('..') && !n.includes('\\')).map(([n, get]) => [n.slice(PHOTOS.length), get]);
  }
  if (body[0] === 0x1f && body[1] === 0x8b) body = zlib.gunzipSync(body);
  if (body.toString('latin1', 0, 15) !== 'SQLite format 3') throw new Error('Это не копия базы портала');
  return { db: body, photos };
}

/** Проверить базу-копию (файл изменится: применяются миграции): { warn, lines } или ошибка */
export function inspect(dbFile) {
  const d = new DatabaseSync(dbFile);
  try {
    const broken = d.prepare('PRAGMA integrity_check').all().map((r) => r.integrity_check).filter((x) => x !== 'ok');
    if (broken.length) throw new Error(`Копия повреждена: ${broken[0]}`);
    const tables = new Set(d.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
    const missing = NEEDED.filter((t) => !tables.has(t));
    if (missing.length) throw new Error(`Это не база портала: нет ${missing.join(', ')}`);
    const version = d.prepare('PRAGMA user_version').get().user_version;
    if (version > MIGRATIONS.length) throw new Error(`Копия сделана более новой версией портала (схема ${version}, здесь ${MIGRATIONS.length}). Сначала обновите портал: bash /opt/kokon/app/deploy/update.sh`);
    const log = console.log;
    console.log = () => {};
    try { migrate(d); } finally { console.log = log; }
    const n = (sql) => { try { return Object.values(d.prepare(sql).get())[0]; } catch { return null; } };
    const last = [n('SELECT MAX(ts) FROM wa_messages'), n('SELECT MAX(at) FROM bot_messages'), n('SELECT MAX(created_at) FROM requests')].filter(Boolean).map(Date.parse).filter(Number.isFinite);
    return {
      lines: [
        `техники в парке: ${n('SELECT COUNT(*) FROM fleet_vehicles')}, клиентов: ${n('SELECT COUNT(*) FROM crm_clients')}, заявок: ${n('SELECT COUNT(*) FROM requests')}, сообщений группы: ${n('SELECT COUNT(*) FROM wa_messages') ?? 0}`,
        last.length ? `последняя запись: ${new Date(Math.max(...last) + 7 * 3600000).toISOString().slice(0, 16).replace('T', ' ')} по Пхукету` : 'записей с датами нет'
      ]
    };
  } finally { d.close(); }
}

const inTemp = (fn) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kokon-restore-'));
  try { return fn(tmp); } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
};

/** Имя из списка копий сервера или путь к файлу */
export const findCopy = (dataDir, name) => (FILE.test(name) && fs.existsSync(path.join(copiesDir(dataDir), name)) ? path.join(copiesDir(dataDir), name) : name);

export function checkCopy(file) {
  const c = openCopy(file);
  return inTemp((tmp) => {
    fs.writeFileSync(path.join(tmp, 'c.db'), c.db);
    const r = inspect(path.join(tmp, 'c.db'));
    if (c.photos.length) r.lines.push(`фото для сайта: ${c.photos.length}`);
    return r;
  });
}

/** Рабочую базу никто не держит (сервер остановлен); заодно журнал записи сливается в файл */
function closeLive(live) {
  const d = new DatabaseSync(live);
  try {
    d.exec('PRAGMA busy_timeout = 3000');
    const r = d.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
    if (r.busy) throw new Error('busy');
    d.exec('BEGIN EXCLUSIVE; COMMIT');
  } catch (err) {
    if (/busy|locked/i.test(err.message)) throw new Error('База занята: сначала остановите сервер', { cause: err });
    // Повреждённую базу тоже откладываем как есть
  } finally { d.close(); }
}

const move = (from, to) => { for (const ext of ['-wal', '-shm', '']) if (fs.existsSync(from + ext)) fs.renameSync(from + ext, to + ext); };

/** Заменить рабочую базу копией. Прежняя — в backups/before-restore-…: ничего не удаляется */
export function restoreCopy(dataDir, uploadsDir, file, now = Date.now()) {
  const live = path.join(dataDir, 'kokon.db');
  const c = openCopy(file);
  const fresh = `${live}.new`;
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(fresh, c.db, { flush: true });
  let info;
  try { info = inspect(fresh); } catch (err) { fs.rmSync(fresh, { force: true }); throw err; }
  let before = null;
  if (fs.existsSync(live)) {
    try { closeLive(live); } catch (err) { fs.rmSync(fresh, { force: true }); throw err; }
    before = `before-restore-${stamp(now)}.db`;
    fs.mkdirSync(copiesDir(dataDir), { recursive: true });
    move(live, path.join(copiesDir(dataDir), before));
  }
  try { fs.renameSync(fresh, live); } catch (err) {
    if (before) move(path.join(copiesDir(dataDir), before), live);
    throw err;
  }
  for (const ext of ['-wal', '-shm']) fs.rmSync(fresh + ext, { force: true });
  // База уже на месте: фото, которое не записалось, восстановлению не мешает
  let photos = 0;
  let lost = null;
  for (const [name, get] of c.photos) {
    try {
      const to = path.join(uploadsDir, name);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, get());
      photos++;
    } catch (err) { lost = err.message; }
  }
  if (lost) info.lines.push(`не записались фото для сайта: ${c.photos.length - photos} (${lost})`);
  pruneCopies(dataDir, 'before-restore');
  return { before, photos, lines: info.lines };
}

/** Вернуть базу, которая была до последнего восстановления */
export function undoRestore(dataDir) {
  const before = listCopies(dataDir).find((c) => c.kind === 'before-restore');
  if (!before) return null;
  const live = path.join(dataDir, 'kokon.db');
  for (const ext of ['-wal', '-shm', '']) fs.rmSync(live + ext, { force: true });
  move(path.join(copiesDir(dataDir), before.name), live);
  return before.name;
}

const size = (n) => `${(n / 1048576).toFixed(1)} МБ`;
const KIND_NAME = { deploy: 'перед выкаткой', night: 'ночная', 'before-restore': 'была до восстановления' };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, file] = process.argv.slice(2);
  const dataDir = process.env.DATA_DIR || '/data';
  const uploadsDir = process.env.UPLOADS_DIR || path.join(dataDir, 'uploads');
  try {
    if (cmd === 'save') {
      const name = await saveCopy(dataDir);
      if (name) console.log(name); else console.error('Базы ещё нет — копировать нечего');
    } else if (cmd === 'list') {
      const all = listCopies(dataDir);
      for (const c of all) console.log(`${c.name}  —  ${KIND_NAME[c.kind]}, ${size(c.bytes)}`);
      if (!all.length) console.log('Копий на сервере пока нет');
    } else if (cmd === 'check' && file) {
      for (const l of checkCopy(findCopy(dataDir, file)).lines) console.log(`✓ ${l}`);
    } else if (cmd === 'restore' && file) {
      const r = restoreCopy(dataDir, uploadsDir, findCopy(dataDir, file));
      for (const l of r.lines) console.log(`✓ ${l}`);
      if (r.photos) console.log(`✓ фото для сайта вернулись: ${r.photos}`);
      if (r.before) console.log(`✓ прежняя база сохранена: ${r.before}`);
    } else if (cmd === 'undo') {
      const name = undoRestore(dataDir);
      console.log(name ? `✓ вернул прежнюю базу (${name})` : 'Возвращать нечего');
    } else {
      console.error('Команды: save, list, check ФАЙЛ, restore ФАЙЛ, undo');
      process.exit(2);
    }
  } catch (err) {
    console.error(`✖ ${err.message}`);
    process.exit(10);
  }
}
