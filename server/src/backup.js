/**
 * ============================================================================
 * Резервная копия базы
 * ============================================================================
 *   — «Настройки» → «💾 Резервная копия»: владелец и админ скачивают базу кнопкой
 *     в любой момент и могут отправить копию на почту сразу;
 *   — раз в неделю (понедельник, с 03:00 по Бангкоку; если сервер был выключен —
 *     в первый день недели, когда он работает) копия уходит письмом всем владельцам
 *     и админам, в портале остаётся отметка, в Telegram бот пишет лично владельцам
 *     и админам (у кого указан Telegram ID), что копия отправлена.
 *
 * Копия — снимок SQLite (VACUUM INTO, база при этом работает), сжатый gzip.
 * Из копии убраны служебные секреты входа (секрет кодов, сессии, коды из писем):
 * если базу когда-нибудь восстановят из копии, всем просто нужно будет войти заново.
 * Фото техники и файлы наблюдателя лежат отдельно на диске — в копию базы не входят.
 * Каждую ночь та же копия и Excel уходят в Telegram, архив с фото — «Скачать всё» (backupNight.js).
 *
 * GET  /api/staff/backup           — размер базы, история, когда следующая отправка
 * GET  /api/staff/backup/download  — скачать копию (.db.gz)
 * POST /api/staff/backup/send      — отправить копию на почту сейчас
 * ============================================================================
 */

import { escapeHtml as esc } from './util.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import * as db from './db.js';
import { config } from './config.js';
import { HttpError, sendJson } from './http.js';
import { roleOf } from './roles.js';
import { ADMIN_ROLE, activeStaff } from './access.js';
import { mailEnabled, sendMail } from './mail.js';
import { telegramEnabled, sendMessage } from './telegram/api.js';
import { stopwatch } from './metrics.js';

const gzip = promisify(zlib.gzip);
const BKK = 7 * 3600000;
const DAY = 86400000;
// Отправка по понедельникам с этого часа (Бангкок)
const SEND_HOUR = 3;
const CHECK_MS = 30 * 60 * 1000;
// Неудачную отправку повторяем не чаще, чем раз в 6 часов
const RETRY_MS = 6 * 3600000;
// Больше — письмо не пройдёт (у Gmail предел 25 МБ вместе с кодировкой вложения)
const MAIL_MAX_BYTES = 15 * 1024 * 1024;
const HISTORY = 20;

const q = {
  add: db.raw.prepare('INSERT INTO db_backups (at, kind, by_email, week, bytes, gz_bytes, sent_to, status, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
  last: db.raw.prepare('SELECT * FROM db_backups ORDER BY id DESC LIMIT ?'),
  weekDone: db.raw.prepare("SELECT id FROM db_backups WHERE kind = 'auto' AND week = ? AND status IN ('ok', 'too_big') LIMIT 1"),
  lastAuto: db.raw.prepare("SELECT * FROM db_backups WHERE kind = 'auto' ORDER BY id DESC LIMIT 1")
};

const low = (s) => String(s || '').trim().toLowerCase();
const bkk = (ms) => new Date(ms + BKK);
/** Понедельник недели по Бангкоку — ключ еженедельной отправки */
function weekOf(ms) {
  const d = bkk(ms);
  const back = (d.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - back * DAY).toISOString().slice(0, 10);
}
/** Когда следующая плановая отправка (ISO) */
function nextAuto(now) {
  const week = weekOf(now);
  const thisMonday = Date.parse(`${week}T0${SEND_HOUR}:00:00+07:00`);
  return new Date(q.weekDone.get(week) ? thisMonday + 7 * DAY : Math.max(thisMonday, now)).toISOString();
}
const stamp = (ms) => bkk(ms).toISOString().slice(0, 16).replace('T', '-').replace(':', '');
const mb = (n) => (n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} КБ` : `${(n / 1048576).toFixed(n < 10 * 1048576 ? 1 : 0)} МБ`);

const isBoss = (staff) => [ADMIN_ROLE, 'owner'].includes(roleOf(staff));
export function needBoss(staff) {
  if (!isBoss(staff)) throw new HttpError(403, 'owner_or_admin_only');
}

/** Кому отправлять: главные админы из настроек сервера, админы и владельцы из «Доступов» */
function recipients() {
  const emails = new Set(config.staff.extraEmails.map(low).filter(Boolean));
  const chats = new Set();
  for (const s of activeStaff()) {
    if (s.roleId !== ADMIN_ROLE && s.roleId !== 'owner') continue;
    if (s.email) emails.add(low(s.email));
    if (s.telegramId) chats.add(String(s.telegramId));
  }
  return { emails: [...emails], chats: [...chats] };
}

const dbFile = () => path.join(config.dataDir, 'kokon.db');
// Размер базы — вместе с журналом записи (WAL): свежие данные сначала лежат там
const dbBytes = () => ['', '-wal'].reduce((sum, ext) => { try { return sum + fs.statSync(dbFile() + ext).size; } catch { return sum; } }, 0);

/* ------------------------------------------------------------ Снимок */

let running = null;
// Секреты, которых нет в копии: входы в портал, ключ подписи, токен бота скидок
const SECRET_SQL = ['DELETE FROM staff_sessions', 'DELETE FROM login_codes', "DELETE FROM settings WHERE key IN ('auth_secret', 'disc_tg_token')"];
// Копия для разработчика (/diag/portal) — ещё и без ключа push-уведомлений: ключей у разработчика нет совсем
const DEV_SECRET_SQL = [...SECRET_SQL, "DELETE FROM settings WHERE key IN ('push_vapid')"];

/** Снимок базы без секретов входа, сжатый: { name, gz, bytes }; forDeveloper — без единого ключа */
export function snapshot(now = Date.now(), { forDeveloper = false } = {}) {
  if (forDeveloper) return makeSnapshot(now, DEV_SECRET_SQL);
  if (running) return running;
  running = makeSnapshot(now, SECRET_SQL).finally(() => { running = null; });
  return running;
}

function makeSnapshot(now, secretSql) {
  return (async () => {
    const tmp = path.join(config.dataDir, `backup-${process.pid}-${now}-${crypto.randomBytes(3).toString('hex')}.db`);
    try {
      db.raw.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
      const copy = new DatabaseSync(tmp);
      try {
        for (const sql of secretSql) {
          try { copy.exec(sql); } catch { /* таблицы может не быть */ }
        }
      } finally {
        copy.close();
      }
      const raw = await fs.promises.readFile(tmp);
      return { name: `kokon-db-${stamp(now)}.db.gz`, gz: await gzip(raw, { level: 9 }), bytes: raw.length };
    } finally {
      fs.promises.rm(tmp, { force: true }).catch(() => {});
    }
  })();
}

/* ------------------------------------------------------------ Письмо и Telegram */

async function tellTelegram(chats, text) {
  if (!telegramEnabled) return 0;
  let n = 0;
  for (const chatId of chats) {
    // Бот пишет только тем, кто хотя бы раз нажал у него «Старт»
    await sendMessage(chatId, text, { disable_web_page_preview: true }).then(() => { n++; })
      .catch((err) => console.error(`Backup message to ${chatId} failed:`, err.message));
  }
  return n;
}

const dmyhm = (ms) => { const d = bkk(ms).toISOString(); return `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)} ${d.slice(11, 16)}`; };

/**
 * Отправить копию на почту владельцам и админам; kind — 'auto' (раз в неделю) или 'send' (кнопкой).
 * Отметка в портале и сообщение в Telegram — в любом случае (и об ошибке тоже)
 */
export async function sendBackup(kind, by = null, now = Date.now()) {
  // Счётчик схемы: копия ушла (или была слишком большой для письма) / не ушла
  const done = stopwatch('backup');
  let result;
  try {
    result = await sendBackupOnce(kind, by, now);
  } catch (err) {
    done(false, err);
    throw err;
  }
  done(result.status !== 'failed', result.error || result.code || null);
  return result;
}

async function sendBackupOnce(kind, by, now) {
  const { emails, chats } = recipients();
  const week = kind === 'auto' ? weekOf(now) : null;
  const link = `${config.staff.url}/#settings`;
  let snap = null;
  try {
    if (!mailEnabled) throw new Error('mail_off');
    if (!emails.length) throw new Error('no_recipients');
    snap = await snapshot(now);
    const when = dmyhm(now);
    if (snap.gz.length > MAIL_MAX_BYTES) {
      // Слишком большая для письма: шлём письмо без вложения — скачать можно в портале
      await sendMail({
        to: emails,
        subject: `Резервная копия базы JET Mobility — ${when} (скачайте в портале)`,
        text: `Копия базы на ${when} — ${mb(snap.gz.length)} в сжатом виде, это больше предела для письма.\nСкачайте её в портале: «Настройки» → «Резервная копия» → «Только база».\n${link}`
      });
      q.add.run(new Date(now).toISOString(), kind, by, week, snap.bytes, snap.gz.length, emails.join(', '), 'too_big', null);
      await tellTelegram(chats, `💾 <b>Резервная копия базы</b> (${mb(snap.gz.length)}) больше предела для письма — письмо ушло без вложения. Скачайте копию в портале: «Настройки» → «Резервная копия».\n\n👉 ${link}`);
      return { status: 'too_big', to: emails, gzBytes: snap.gz.length };
    }
    await sendMail({
      to: emails,
      subject: `Резервная копия базы JET Mobility — ${when}`,
      text: [
        `Во вложении — копия базы портала на ${when} (${mb(snap.gz.length)}, сжатый файл SQLite).`,
        'Храните письмо: из него можно восстановить заявки, клиентов, парк, деньги и журнал.',
        'Фото техники и файлы наблюдателя хранятся отдельно и в копию базы не входят.',
        `Скачать свежую копию в любой момент: «Настройки» → «Резервная копия» в портале.\n${link}`
      ].join('\n\n'),
      attachments: [{ filename: snap.name, content: snap.gz.toString('base64') }]
    });
    q.add.run(new Date(now).toISOString(), kind, by, week, snap.bytes, snap.gz.length, emails.join(', '), 'ok', null);
    await tellTelegram(chats, `💾 <b>Резервная копия базы отправлена на почту</b>\n${emails.join(', ')}\nФайл ${snap.name} · ${mb(snap.gz.length)}${kind === 'auto' ? '\nСледующая — через неделю.' : ''}\n\n👉 ${link}`);
    console.log(`Backup (${kind}) sent to ${emails.length} address(es), ${snap.gz.length} bytes`);
    return { status: 'ok', to: emails, gzBytes: snap.gz.length };
  } catch (err) {
    const code = ['mail_off', 'no_recipients'].includes(err.message) ? err.message : 'send_failed';
    console.error(`Backup (${kind}) failed:`, err.message);
    q.add.run(new Date(now).toISOString(), kind, by, week, snap?.bytes || null, snap?.gz.length || null, emails.join(', '), 'failed', err.message.slice(0, 300));
    // Об ошибке плановой отправки — один раз за неделю (повторы идут молча); нажавший кнопку видит ошибку в портале
    if (kind === 'auto' && db.getSetting('backup_fail_week') !== week) {
      db.setSetting('backup_fail_week', week);
      const why = { mail_off: 'почта портала не настроена (ключ Resend)', no_recipients: 'нет почты ни у одного владельца или админа' }[code] || esc(err.message.slice(0, 200));
      await tellTelegram(chats, `⚠️ <b>Резервная копия базы не отправлена</b>: ${why}.\nСкачайте копию вручную: «Настройки» → «Резервная копия».\n\n👉 ${link}`);
    }
    return { status: 'failed', code, error: err.message };
  }
}

/* ------------------------------------------------------------ Раз в неделю */

/** Проверка по расписанию: понедельник после 03:00 (или позже на неделе), если за эту неделю ещё не отправляли */
export async function weeklyBackup(now = Date.now()) {
  const week = weekOf(now);
  if (now < Date.parse(`${week}T0${SEND_HOUR}:00:00+07:00`)) return null;
  if (q.weekDone.get(week)) return null;
  const last = q.lastAuto.get();
  if (last && last.week === week && now - Date.parse(last.at) < RETRY_MS) return null;
  return sendBackup('auto', null, now);
}

export function startBackups() {
  const run = () => weeklyBackup().catch((err) => console.error('Weekly backup failed:', err.message));
  setTimeout(run, 3 * 60 * 1000).unref();
  setInterval(run, CHECK_MS).unref();
}

/* ------------------------------------------------------------ Маршруты */

const view = (r) => ({ id: r.id, at: r.at, kind: r.kind, by: r.by_email || null, bytes: r.bytes, gzBytes: r.gz_bytes, to: r.sent_to || '', status: r.status, error: r.error || null });

/** Последняя копия (любая: по расписанию или по кнопке) — для вкладки «Схема»: когда и как ушла */
export function lastBackup() {
  const r = q.last.all(1)[0];
  return r ? { at: r.at, kind: r.kind, status: r.status } : null;
}

export async function backupRoute(staff, req, res) {
  needBoss(staff);
  const now = Date.now();
  const lastAuto = q.lastAuto.get();
  const { emails, chats } = recipients();
  sendJson(res, 200, {
    bytes: dbBytes(),
    mail: mailEnabled,
    mailMax: MAIL_MAX_BYTES,
    to: emails,
    telegram: chats.length,
    next: nextAuto(now),
    lastAuto: lastAuto ? view(lastAuto) : null,
    history: q.last.all(HISTORY).map(view)
  });
}

export async function backupDownload(staff, req, res) {
  needBoss(staff);
  const now = Date.now();
  // Разработчик (/diag/portal) получает копию без единого ключа; в журнал копий его просмотр не пишется
  const snap = await snapshot(now, { forDeveloper: Boolean(staff.readOnly) });
  q.add.run(new Date(now).toISOString(), 'download', low(staff.email), null, snap.bytes, snap.gz.length, null, 'ok', null);
  console.log(`Backup downloaded by ${staff.email}, ${snap.gz.length} bytes`);
  res.writeHead(200, {
    'Content-Type': 'application/gzip',
    'Content-Length': snap.gz.length,
    'Cache-Control': 'no-store',
    'Content-Disposition': `attachment; filename="${snap.name}"`
  });
  res.end(snap.gz);
}

export async function backupSendNow(staff, req, res) {
  needBoss(staff);
  const r = await sendBackup('send', low(staff.email));
  if (r.status === 'failed') throw new HttpError(r.code === 'send_failed' ? 502 : 400, r.code);
  sendJson(res, 200, r);
}
