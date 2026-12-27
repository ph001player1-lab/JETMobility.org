/**
 * ============================================================================
 * 🌙 Ночная копия в Telegram, архив «Скачать всё» и напоминание о нём
 * ============================================================================
 * Решение владельца 27.12: без сторонних хранилищ — копия каждый день приходит в Telegram, раз в неделю архив
 * сохраняют на свой компьютер. Фото из групп и сканы не копируем: они есть в WhatsApp.
 *
 *   — каждую ночь после 03:00 (Пхукет) бот присылает два файла без звука: Excel (dataSheet.js) — посмотреть, у кого
 *     какая техника, и базу (.db.gz) — восстановить портал. Та же база остаётся на сервере (dbCopy.js, 7 ночей);
 *   — не ушло — повтор раз в час, предупреждение одно за ночь;
 *   — получатели — главный админ; другим админам и владельцам включают галочкой в «Настройки → Резервная копия»;
 *   — по понедельникам с 10:00 бот напоминает скачать архив, если за 5 дней его не скачивали.
 *
 * GET  /api/staff/backup/all    — архив .zip: база, Excel, фото для сайта, «Как восстановить.txt»
 * GET  /api/staff/backup/night  — кому приходит, когда последняя, копии на сервере
 * POST /api/staff/backup/night  — кому присылать: { emails: [...] }
 * Восстановить — deploy/restore.sh, порядок — docs/RESTORE.md.
 * ============================================================================
 */
import fs from 'node:fs';
import path from 'node:path';
import * as db from './db.js';
import { config } from './config.js';
import { HttpError, sendJson, readJson } from './http.js';
import { ADMIN_ROLE, activeStaff } from './access.js';
import { telegramEnabled, sendMessage, sendDocument } from './telegram/api.js';
import { stopwatch } from './metrics.js';
import { escapeHtml as esc, bangkokDay } from './util.js';
import { snapshot, needBoss } from './backup.js';
import { dataWorkbook } from './dataSheet.js';
import { keepCopy, listCopies, PHOTOS } from './dbCopy.js';
import { zipParts } from './zip.js';

const NIGHT_HOUR = 3;
const RETRY_MS = 3600000;
const REMIND_HOUR = 10;
const REMIND_DAYS = 5;
const DAY = 86400000;
const TO_KEY = 'backup_night_to';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
// Больше бот в Telegram не отправит
const TG_MAX = 49 * 1024 * 1024;

const q = {
  night: db.raw.prepare("SELECT * FROM db_backups WHERE kind = 'nightly' AND week = ? LIMIT 1"),
  add: db.raw.prepare('INSERT INTO db_backups (at, kind, by_email, week, bytes, gz_bytes, sent_to, status, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
  update: db.raw.prepare('UPDATE db_backups SET at = ?, bytes = ?, gz_bytes = ?, sent_to = ?, status = ?, error = ? WHERE id = ?'),
  last: db.raw.prepare('SELECT * FROM db_backups WHERE kind = ? ORDER BY id DESC LIMIT 1')
};
const low = (s) => String(s || '').trim().toLowerCase();
const mb = (n) => (n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} КБ` : `${(n / 1048576).toFixed(n < 10 * 1048576 ? 1 : 0)} МБ`);
const hourOf = (ms) => new Date(ms + 7 * 3600000).getUTCHours();
const dmy = (day) => `${day.slice(8, 10)}.${day.slice(5, 7)}.${day.slice(0, 4)}`;
const link = () => `${config.staff.url}/#settings`;

/* ------------------------------------------------------------ Кому */

/** Админы и владельцы: { email, name, chat, on } — on: ночная копия приходит */
export function nightPeople() {
  const list = activeStaff().filter((s) => [ADMIN_ROLE, 'owner'].includes(s.roleId))
    .map((s) => ({ email: low(s.email), name: s.name || s.email, chat: s.telegramId ? String(s.telegramId) : null, owner: s.roleId === 'owner' }));
  let chosen = null;
  try { chosen = JSON.parse(db.getSetting(TO_KEY) || 'null'); } catch { /* по умолчанию */ }
  if (!Array.isArray(chosen)) {
    // Не выбирали: главный админ сервера; у него нет Telegram — остальные админы, затем владельцы
    const main = config.staff.extraEmails.map(low);
    const withChat = list.filter((s) => s.chat);
    const first = [withChat.filter((s) => main.includes(s.email)), withChat.filter((s) => !s.owner), withChat].find((x) => x.length) || [];
    chosen = first.map((s) => s.email);
  }
  return list.map((s) => ({ ...s, on: chosen.includes(s.email) }));
}
const receivers = () => nightPeople().filter((s) => s.on && s.chat);

/* ------------------------------------------------------------ Каждую ночь */

let busy = false;

/** Проверка по расписанию: после 03:00, один раз за день; не ушло — повтор через час */
export async function nightlyBackup(now = Date.now()) {
  if (busy || hourOf(now) < NIGHT_HOUR) return null;
  const day = bangkokDay(now);
  const was = q.night.get(day);
  if (was && (was.status === 'ok' || was.error === 'no_telegram' || now - Date.parse(was.at) < RETRY_MS)) return null;
  busy = true;
  const done = stopwatch('backup');
  try {
    const r = await sendNight(day, now, was);
    done(r.status === 'ok' || r.error === 'no_telegram', r.error);
    return r;
  } finally {
    busy = false;
  }
}

async function sendNight(day, now, was) {
  const save = (r) => {
    const at = new Date(now).toISOString();
    if (was) q.update.run(at, r.bytes ?? null, r.gz ?? null, r.to || null, r.status, r.error || null, was.id);
    else q.add.run(at, 'nightly', null, day, r.bytes ?? null, r.gz ?? null, r.to || null, r.status, r.error || null);
    return r;
  };
  let snap;
  try {
    snap = await snapshot(now);
    // Копия на диске сервера — одна за ночь, даже если Telegram не отвечает
    if (!was?.gz_bytes) await keepCopy(config.dataDir, 'night', snap.gz, now);
  } catch (err) {
    console.error('Nightly copy failed:', err.message);
    await warn(day, `копия базы не собралась (${err.message.slice(0, 150)})`);
    return save({ status: 'failed', error: err.message.slice(0, 300) });
  }
  const size = { bytes: snap.bytes, gz: snap.gz.length };
  const people = telegramEnabled ? receivers() : [];
  if (!people.length) return save({ ...size, status: 'failed', error: 'no_telegram' });

  // Excel не собрался — база всё равно уходит: восстановить портал можно и без него
  let book = null;
  try { book = await dataWorkbook(now); } catch (err) { console.error('Nightly Excel failed:', err); }
  const sent = [];
  const errors = book ? [] : ['excel'];
  for (const p of people) {
    try {
      if (book) {
        await sendDocument(p.chat, book.data, book.name, `📗 <b>Данные портала на ${dmy(day)}</b>\nВ аренде ${book.rented}${book.overdue ? `, просрочено ${book.overdue}` : ''}, броней впереди ${book.bookings}.`, XLSX, { silent: true });
      }
      if (snap.gz.length > TG_MAX) {
        await sendMessage(p.chat, `💾 База (${mb(snap.gz.length)}) больше предела Telegram. Скачайте её в портале: «Настройки» → «Резервная копия».\n\n👉 ${link()}`, { disable_notification: true, disable_web_page_preview: true });
      } else {
        await sendDocument(p.chat, snap.gz, snap.name, `💾 <b>База портала</b> · ${mb(snap.gz.length)}. Из неё восстанавливают портал. Внутри данные клиентов: не пересылайте.`, 'application/gzip', { silent: true });
      }
      sent.push(p.name);
    } catch (err) {
      errors.push(`${p.name}: ${err.message.slice(0, 120)}`);
      console.error('Nightly copy was not delivered:', err.message);
    }
  }
  if (!sent.length) await warn(day, `Telegram не принял файлы (${errors.join('; ').slice(0, 200)})`);
  console.log(`Nightly copy: ${sent.length}/${people.length} received, base ${size.gz} bytes, Excel ${book?.data.length || 0} bytes`);
  return save({ ...size, to: sent.join(', '), status: sent.length ? 'ok' : 'failed', error: errors.join('; ').slice(0, 300) || null });
}

/** Предупреждение — одно за ночь */
async function warn(day, why) {
  if (!telegramEnabled || db.getSetting('backup_night_warned') === day) return;
  db.setSetting('backup_night_warned', day);
  for (const p of receivers()) {
    await sendMessage(p.chat, `⚠️ <b>Ночная копия не отправлена</b>: ${esc(why)}.\nПовторю через час. Скачать самому: «Настройки» → «Резервная копия».\n\n👉 ${link()}`, { disable_web_page_preview: true })
      .catch((err) => console.error('Nightly warning failed:', err.message));
  }
}

/* ------------------------------------------------------------ Напоминание об архиве */

const isMonday = (now) => new Date(now + 7 * 3600000).getUTCDay() === 1;

/** Понедельник с 10:00: архив не скачивали 5 дней — одно напоминание тем же людям */
export async function remindArchive(now = Date.now()) {
  if (!telegramEnabled || !isMonday(now) || hourOf(now) < REMIND_HOUR || hourOf(now) >= 21) return null;
  const day = bangkokDay(now);
  if (db.getSetting('backup_archive_reminded') === day) return null;
  const last = q.last.get('archive');
  if (last && now - Date.parse(last.at) < REMIND_DAYS * DAY) return null;
  const people = receivers();
  if (!people.length) return null;
  db.setSetting('backup_archive_reminded', day);
  const size = archiveSize();
  let n = 0;
  for (const p of people) {
    await sendMessage(p.chat, `💾 <b>Сохраните архив портала на компьютер</b>\n«Настройки» → «Резервная копия» → «Скачать всё»${size ? `, примерно ${mb(size)}` : ''}.\n${last ? `Прошлый раз скачивали ${dmy(bangkokDay(Date.parse(last.at)))}.` : 'Архив ещё ни разу не скачивали.'}\n\n👉 ${link()}`, { disable_web_page_preview: true })
      .then(() => { n++; }).catch((err) => console.error('Archive reminder failed:', err.message));
  }
  return n;
}

export function startNightCopies() {
  const run = async () => {
    await nightlyBackup().catch((err) => console.error('Nightly copy failed:', err.message));
    await remindArchive().catch((err) => console.error('Archive reminder failed:', err.message));
  };
  setTimeout(run, 5 * 60 * 1000).unref();
  setInterval(run, 20 * 60 * 1000).unref();
}

/* ------------------------------------------------------------ «Скачать всё» */

/** Фото для сайта: { name, file, size } — всё, что лежит в папке загрузок */
function photoFiles() {
  const root = config.site.uploadsDir;
  let list = [];
  try { list = fs.readdirSync(root, { recursive: true, withFileTypes: true }); } catch { return []; }
  return list.filter((f) => f.isFile()).flatMap((f) => {
    const file = path.join(f.parentPath, f.name);
    try { return [{ name: PHOTOS + path.relative(root, file).split(path.sep).join('/'), file, size: fs.statSync(file).size }]; } catch { return []; }
  });
}
/** Подождать, пока получатель примет кусок (или закроет соединение). Слушателей за собой убираем: кусков в архиве сотни */
const drained = (res) => new Promise((resolve) => {
  const done = () => { res.off('drain', done); res.off('close', done); resolve(); };
  res.on('drain', done);
  res.on('close', done);
});

/** Примерный размер архива: фото и последняя сжатая копия базы */
const archiveSize = () => photoFiles().reduce((n, f) => n + f.size, 0) + (listCopies(config.dataDir).find((c) => c.name.endsWith('.gz'))?.bytes || 0);

const HOW_TO = `Архив портала JET Mobility

Что внутри
  kokon-db-….db.gz   база портала: парк, аренды, брони, клиенты, заявки, деньги, настройки
  JetMobility-….xlsx  те же данные таблицей Excel, чтобы посмотреть без портала
  site-photos         фото техники для сайта

Чего нет
  Фото и видео из групп, сканы паспортов: они есть в WhatsApp.
  Ключей и паролей сервера.

Как восстановить портал
  1. Положите этот архив на сервер, например в папку /tmp.
  2. Выполните на сервере:  bash /opt/kokon/app/deploy/restore.sh /tmp/ИМЯ-АРХИВА.zip
  3. Команда проверит архив, спросит «да» и поднимет портал. Прежняя база сохранится рядом.
  4. Войдите в портал заново.

Подробно, в том числе для нового сервера: docs/RESTORE.md в репозитории проекта.
В архиве данные клиентов. Не пересылайте его посторонним.
`;

export async function backupAll(staff, req, res) {
  needBoss(staff);
  const now = Date.now();
  const snap = await snapshot(now, { forDeveloper: Boolean(staff.readOnly) });
  const book = await dataWorkbook(now).catch((err) => { console.error('Archive Excel failed:', err); return null; });
  const zip = zipParts([
    { name: snap.name, data: snap.gz },
    ...(book ? [{ name: book.name, data: book.data }] : []),
    { name: 'Как восстановить.txt', data: Buffer.from(`\uFEFF${HOW_TO.replace(/\n/g, '\r\n')}`) },
    ...photoFiles()
  ], now);
  res.writeHead(200, {
    'Content-Type': 'application/zip',
    'Content-Length': zip.size,
    'Cache-Control': 'no-store',
    'Content-Disposition': `attachment; filename="JetMobility-archive-${bangkokDay(now)}.zip"`
  });
  try {
    for await (const part of zip.parts()) {
      if (res.destroyed) return;
      if (!res.write(part)) await drained(res);
    }
    res.end();
  } catch (err) {
    // Заголовки ушли: оборванная загрузка честнее испорченного архива
    console.error('Archive failed:', err.message);
    res.destroy();
    return;
  }
  // Отметка — только когда архив ушёл целиком: по ней бот решает, напоминать ли в понедельник
  if (!staff.readOnly) {
    res.once('finish', () => {
      q.add.run(new Date(now).toISOString(), 'archive', low(staff.email), null, snap.bytes, zip.size, null, 'ok', null);
      console.log(`Archive downloaded, ${zip.size} bytes`);
    });
  }
}

/* ------------------------------------------------------------ Настройки */

/** Для «Настройки → Резервная копия» */
function nightInfo(now = Date.now()) {
  const last = q.last.get('nightly');
  const archive = q.last.get('archive');
  const copies = listCopies(config.dataDir);
  const today = bangkokDay(now);
  const doneToday = q.night.get(today)?.status === 'ok';
  const at3 = Date.parse(`${today}T0${NIGHT_HOUR}:00:00+07:00`);
  return {
    telegram: telegramEnabled,
    people: nightPeople().map((s) => ({ email: s.email, name: s.name, chat: Boolean(s.chat), on: s.on })),
    next: new Date(now < at3 ? at3 : doneToday ? at3 + DAY : now).toISOString(),
    last: last ? { at: last.at, status: last.status, to: last.sent_to || '', error: last.error || null } : null,
    archive: { bytes: archiveSize(), last: archive ? { at: archive.at, by: archive.by_email } : null },
    server: ['night', 'deploy'].map((kind) => { const list = copies.filter((c) => c.kind === kind); return { kind, count: list.length, last: list[0]?.at || null }; })
  };
}

export async function backupNight(staff, req, res) {
  needBoss(staff);
  sendJson(res, 200, nightInfo());
}

export async function backupNightSave(staff, req, res) {
  needBoss(staff);
  const body = await readJson(req);
  if (!Array.isArray(body.emails)) throw new HttpError(400, 'bad_request');
  const known = new Set(nightPeople().map((s) => s.email));
  db.setSetting(TO_KEY, JSON.stringify([...new Set(body.emails.map(low))].filter((e) => known.has(e))));
  sendJson(res, 200, nightInfo());
}
