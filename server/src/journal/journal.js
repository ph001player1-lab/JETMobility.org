/**
 * ============================================================================
 * Журнал рабочей группы WhatsApp: сообщения → операции, фото, табель смен
 * ============================================================================
 * Источники сообщений:
 *   live   — наблюдатель (observer/) читает группу через WhatsApp Web;
 *   export — история из файла «Экспорт чата» (загружает админ в портале).
 * Каждое сообщение разбирается (parse.js) и хранится вместе с разбором:
 * вид операции, госномера, поля. Ошибку разбора сотрудник может исправить
 * в портале — исправленное больше не перезаписывается.
 * Фото (только live) привязываются к отчёту: сотрудники сначала шлют альбом,
 * потом отвечают на него текстом. Фото к броням, выдачам и заменам могут
 * содержать паспорт и договор — их удаляем через 90 дней после возврата
 * машины; остальные храним год.
 * ============================================================================
 */

import { bangkokDay as bangkokDate } from '../util.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';
import * as db from '../db.js';
import { parseMessage as parseRaw, parseAmended as parseAmendedRaw, contactIn, fillParts, BOT_TALK } from './parse.js';
import { canonParsed, canonKey } from '../plateAlias.js';
import { withTwins } from '../plateTwins.js';
import { parseExport } from './exportImport.js';
import { smallPath } from '../smallPhoto.js';

// Разбор отчёта: сменённый госномер (plateAlias.js) сразу ведёт к нынешнему номеру машины
// Две машины с одними цифрами номера («Filano #1455» и «Ducati #1455») различаем до разбора (plateTwins.js)
export const parseReport = withTwins((text, ref) => canonParsed(parseRaw(text, ref)));
const parseMessage = parseReport;
const parseAmended = withTwins((text, add, ref) => canonParsed(parseAmendedRaw(text, add, ref)));

// Увеличивайте при изменении parse.js — при старте сервер переразберёт старые сообщения
// 2 — «250 euro» — сумма в EUR; топливо и пробег второй машины на следующей строке
// 3 — строка «Courier:» / «Кто вёз:» (курьер поездки для Диспетчера ⑥)
export const PARSER_VERSION = 3;

// cancel — «Booking cancelled»: сама бронь снимается в cancelReport.js
export const OPERATION_KINDS = ['booking', 'cancel', 'issue', 'return', 'pickup_task', 'change_task', 'changed', 'reschedule', 'extension', 'payment', 'service'];
export const SHIFT_KINDS = ['shift_start', 'shift_end'];
// Отчёты, к фото которых могут попасть паспорт и договор
const SENSITIVE_KINDS = new Set(['booking', 'issue', 'changed']);
const SENSITIVE_KEEP_DAYS = 90;
const MEDIA_KEEP_DAYS = 365;
const DAY_MS = 86400000;
const BANGKOK_MS = 7 * 3600000;

export const mediaDir = path.join(config.dataDir, 'wa-media');

const q = {
  insert: db.raw.prepare(`
    INSERT OR IGNORE INTO wa_messages (id, source, ts, author, author_name, text, media_count, quoted_id, album_id, kind, status, data, parser)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  plate: db.raw.prepare('INSERT OR IGNORE INTO wa_message_plates (message_id, plate, role) VALUES (?, ?, ?)'),
  clearPlates: db.raw.prepare('DELETE FROM wa_message_plates WHERE message_id = ?'),
  get: db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?'),
  stale: db.raw.prepare('SELECT id, ts, text, status, data, repeat_of FROM wa_messages WHERE parser < ? AND edited_by IS NULL'),
  update: db.raw.prepare('UPDATE wa_messages SET kind = ?, status = ?, data = ?, parser = ? WHERE id = ?'),
  fix: db.raw.prepare('UPDATE wa_messages SET kind = ?, status = ?, data = ?, edited_by = ?, edited_at = ? WHERE id = ?'),
  media: db.raw.prepare('SELECT id, message_id, report_id, mime, sensitive FROM wa_media WHERE report_id = ? OR message_id = ? ORDER BY id'),
  mediaById: db.raw.prepare('SELECT * FROM wa_media WHERE id = ?'),
  addMedia: db.raw.prepare('INSERT INTO wa_media (message_id, report_id, file, mime, bytes, created_at, sensitive, delete_after) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
  linkQuoted: db.raw.prepare(`
    UPDATE wa_media SET report_id = ?, sensitive = ?, delete_after = CASE WHEN ? = 1 THEN NULL ELSE delete_after END
    WHERE report_id IS NULL AND (message_id = ? OR message_id IN (SELECT id FROM wa_messages WHERE album_id = ?))`),
  linkRecent: db.raw.prepare(`
    UPDATE wa_media SET report_id = ?, sensitive = ?, delete_after = CASE WHEN ? = 1 THEN NULL ELSE delete_after END
    WHERE report_id IS NULL AND message_id IN (
      SELECT id FROM wa_messages WHERE author = ? AND kind = 'media' AND ts BETWEEN ? AND ?)`),
  waitingReport: db.raw.prepare(`
    SELECT id, kind, repeat_of FROM wa_messages WHERE (quoted_id = ? OR quoted_id = ?) AND kind != 'media' ORDER BY ts LIMIT 1`),
  // Подпись — у одного из фото альбома: остальные фото того же альбома — к этому отчёту
  linkAlbum: db.raw.prepare(`
    UPDATE wa_media SET report_id = ?, sensitive = ?, delete_after = CASE WHEN ? = 1 THEN NULL ELSE delete_after END
    WHERE report_id IS NULL AND message_id IN (SELECT id FROM wa_messages WHERE album_id = ? OR id = ?)`),
  albumReport: db.raw.prepare(`
    SELECT id, kind, repeat_of FROM wa_messages WHERE album_id = ? AND kind != 'media' AND id != ? ORDER BY ts LIMIT 1`),
  // Повтор отчёта: кандидаты — живые отчёты того же вида за 10 минут до, ещё не повторы и учитываемые
  repeatCandidates: db.raw.prepare(`
    SELECT id, ts, author, kind, text, data, status, edited_by FROM wa_messages
    WHERE source = 'live' AND kind = ? AND status != 'ignored' AND repeat_of IS NULL AND ts >= ? AND ts <= ? AND id != ?
    ORDER BY ts DESC`),
  setRepeat: db.raw.prepare("UPDATE wa_messages SET repeat_of = ?, status = 'ignored' WHERE id = ?"),
  repeatsOf: db.raw.prepare('SELECT id, ts FROM wa_messages WHERE repeat_of = ? ORDER BY ts'),
  moveMedia: db.raw.prepare('UPDATE wa_media SET report_id = ? WHERE report_id = ? OR (message_id = ? AND report_id IS NULL)'),
  // Прошлое текстовое сообщение того же автора: фото до него к новому отчёту не относятся
  // Имя, под которым номер пишет в группе (для упоминаний «@66…»)
  nameOf: db.raw.prepare("SELECT author_name FROM wa_messages WHERE author = ? AND author_name IS NOT NULL AND author_name != '' ORDER BY ts DESC LIMIT 1"),
  prevText: db.raw.prepare(`
    SELECT ts FROM wa_messages WHERE author = ? AND ts < ? AND id != ? AND kind != 'media' ORDER BY ts DESC LIMIT 1`)
};

// Фото без подписи, отправленные отдельно прямо перед отчётом, берём только для
// передачи машины (выдача, возврат, замена, ремонт) и только за 5 минут до отчёта
const RECENT_PHOTO_KINDS = new Set(['issue', 'return', 'changed', 'service']);
const RECENT_PHOTO_MS = 5 * 60000;

const sha = (value) => crypto.createHash('sha1').update(value).digest('hex').slice(0, 24);

const stripPlaceholders = (text) => String(text || '')
  .replace(/<(image|video|audio|sticker|document|gif) omitted>|<attached:[^>]*>/gi, '')
  // «<Без медиафайлов>», «<Media omitted>», «<Сообщение изменено>» (Android, другие языки)
  // и прочие пометки выгрузки: «<album message>», «<unknown message>», «<Без медиафайлов>»…
  .replace(/<[^<>\n]{2,40}>/g, '')
  .trim();

/**
 * «Отпечаток» текста для поиска одного и того же сообщения в живых данных и в
 * выгрузке. Тексты там отличаются мелочами: упоминания («@~Nic» в выгрузке,
 * «@66…» у наблюдателя), служебные пометки, пробелы и знаки — их не учитываем.
 */
export function textKey(text) {
  return String(text || '')
    .replace(/<[^<>\n]{2,40}>/g, ' ')
    .replace(/@\u2068[^\u2069]*\u2069/g, ' ')
    .replace(/@\S+/g, ' ')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/**
 * Один и тот же ли это текст. Разные выгрузки по-разному пишут упоминания
 * («@~Rungchai Bum», «@Kokon Car») — поэтому допускаем одно небольшое различие
 * внутри текста. Сообщения из одних эмодзи, знаков и упоминаний — без упоминаний.
 */
export function sameText(a, b) {
  const ka = textKey(a);
  const kb = textKey(b);
  if (!ka || !kb) {
    // Одни эмодзи, знаки или упоминания: сравниваем то, что осталось без упоминаний
    const raw = (t) => String(t || '').replace(/<[^<>\n]{2,40}>/g, '').replace(/@\u2068[^\u2069]*\u2069/g, '').replace(/@\S+/g, '').replace(/\s+/g, '');
    return !ka && !kb && raw(a) === raw(b);
  }
  if (ka === kb) return true;
  if (Math.min(ka.length, kb.length) < 24) return false;
  // Отличаются только в одном месте и не больше чем на 16 знаков (остаток упоминания)
  const n = Math.min(ka.length, kb.length);
  let head = 0;
  while (head < n && ka[head] === kb[head]) head++;
  let tail = 0;
  while (tail < n - head && ka[ka.length - 1 - tail] === kb[kb.length - 1 - tail]) tail++;
  if (Math.max(ka.length, kb.length) - (head + tail) <= 16) return true;
  // Длинные отчёты: несколько мелких различий (упоминания вида «@Alexey Kokon Car»,
  // ссылки в другом виде) — сравниваем по парам соседних знаков
  return n >= 60 && dice(ka, kb) >= 0.9;
}

/** Похожесть строк 0…1 по парам соседних знаков (коэффициент Дайса) */
function dice(a, b) {
  const pairs = new Map();
  for (let i = 0; i < a.length - 1; i++) {
    const p = a.slice(i, i + 2);
    pairs.set(p, (pairs.get(p) || 0) + 1);
  }
  let common = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const p = b.slice(i, i + 2);
    const left = pairs.get(p);
    if (left) { common++; pairs.set(p, left - 1); }
  }
  return (2 * common) / (a.length + b.length - 2);
}

const WINDOW_MS = 180000;

/** Автор для сравнения выгрузок: номер — цифрами, имя — строчными буквами */
const authorKey = (author) => {
  const digits = String(author || '').replace(/\D/g, '');
  return digits.length >= 8 ? digits : String(author || '').trim().toLowerCase();
};

/** Уже есть то же сообщение того же автора из выгрузки (±90 секунд: в выгрузке Android время до минуты) */
function exportTwin(ts, author, text, batch) {
  const at = Date.parse(ts);
  const who = authorKey(author);
  // Сообщения из этой же выгрузки не сравниваем: повтор отчёта с исправлением — отдельное сообщение
  return db.raw.prepare("SELECT id, author, author_name, text FROM wa_messages WHERE source = 'export' AND ts BETWEEN ? AND ?")
    .all(new Date(at - 90000).toISOString(), new Date(at + 90000).toISOString())
    .some((row) => !batch.has(row.id) && sameText(row.text, text) && (authorKey(row.author) === who || authorKey(row.author_name) === who));
}
// Такие строки выгрузки наблюдатель передаёт без текста (место, опрос, контакт,
// файл) — по ним проверку не делаем, иначе будут ложные «пропущено»
const NOT_AUDITED = /^(location:|live location|poll:|contact card|.*\.vcf\b|.*\(file attached\)|<attached:)/i;
/** Авторы совместимы: если у обоих номер — номера совпадают; имя из контактов сверить нельзя */
const sameAuthor = (a, b) => {
  const ka = authorKey(a);
  const kb = authorKey(b);
  return !/^\d+$/.test(ka) || !/^\d+$/.test(kb) || ka === kb;
};

const twinsOf = (source, ts, text, author = null) => {
  const at = Date.parse(ts);
  return db.raw.prepare('SELECT id, author, text FROM wa_messages WHERE source = ? AND ts BETWEEN ? AND ?')
    .all(source, new Date(at - WINDOW_MS).toISOString(), new Date(at + WINDOW_MS).toISOString())
    .filter((row) => sameText(row.text, text) && (!author || sameAuthor(row.author, author)));
};

function savePlates(id, plates) {
  q.clearPlates.run(id);
  for (const p of plates || []) q.plate.run(id, p.plate, p.role);
}

/* ------------------------------------------------- Повтор отчёта */

/**
 * Повтор отчёта (решение владельца 13.12). Менеджер отправляет тот же отчёт в группу второй раз через
 * секунды — отличается только упоминание @ (кто принял наличные). Раньше второй отчёт открывал вторую
 * аренду, и у машины было по две карточки на одну аренду. Теперь повтор хранится, но не учитывается
 * (status 'ignored', repeat_of — первый отчёт), его фото — к первому. Повтор — это:
 *   живой отчёт того же автора, того же вида, по тем же машинам, не позже 10 минут после первого, и
 *   текст тот же без упоминаний — или почти тот же (одно мелкое исправление) при тех же датах.
 * Во втором случае в повторе что-то исправили (сумму, контакт) — первый отчёт получает исправленный текст,
 * если его не правили вручную в портале. Разные даты — это уже другой отчёт, его не склеиваем.
 */
export const REPEAT_MS = 10 * 60000;
const REPEAT_KINDS = new Set(OPERATION_KINDS);
const PORTAL_MARK = '[portal ';
const plateSet = (plates) => [...new Set((plates || []).map((p) => String(p.plate || '')).filter(Boolean))].sort().join(',');

/** Первый отчёт, который повторяет это сообщение: { row, fix } (fix — в повторе исправление) или null */
export function repeatOrigin(msg, parsed) {
  if (msg.source !== 'live' || !msg.text || String(msg.text).includes(PORTAL_MARK) || !REPEAT_KINDS.has(parsed.kind)) return null;
  const plates = plateSet(parsed.plates);
  if (!plates) return null;
  const at = Date.parse(msg.ts);
  const who = authorKey(msg.author);
  const key = textKey(msg.text);
  for (const row of q.repeatCandidates.all(parsed.kind, new Date(at - REPEAT_MS).toISOString(), msg.ts, msg.id)) {
    if (authorKey(row.author) !== who || String(row.text || '').includes(PORTAL_MARK)) continue;
    const data = JSON.parse(row.data || '{}');
    if (plateSet(data.plates) !== plates) continue;
    if (textKey(row.text) === key) return { row, fix: false };
    const f = data.fields || {};
    const g = parsed.fields || {};
    if (sameText(row.text, msg.text) && (f.from || null) === (g.from || null) && (f.to || null) === (g.to || null)) return { row, fix: true };
  }
  return null;
}

/** Склеить повтор с первым отчётом: повтор не учитывается, его фото — к первому, исправление — в первый */
function glueRepeat(repeat, origin) {
  q.setRepeat.run(origin.row.id, repeat.id);
  q.moveMedia.run(origin.row.id, repeat.id, repeat.id);
  if (origin.fix && !origin.row.edited_by) editMessage(origin.row.id, repeat.text, { repeat: true });
}

/** Аналитик: этот отчёт — повтор другого (analystSameRent.js). Обратно — unsetRepeat */
export function setRepeat(id, ofId) {
  q.setRepeat.run(ofId, id);
  q.moveMedia.run(ofId, id, id);
}
export function unsetRepeat(id, status) {
  db.raw.prepare('UPDATE wa_messages SET repeat_of = NULL, status = ? WHERE id = ?').run(status, id);
  db.raw.prepare('UPDATE wa_media SET report_id = ? WHERE message_id = ?').run(id, id);
}

/** Отчёт, к которому на самом деле относятся фото: у повтора — первый отчёт */
const mainReport = (r) => (r ? { id: r.repeat_of || r.id, kind: r.kind } : null);

/**
 * Разово (после выкатки): склеить повторы, пришедшие до этого правила. Идём по времени; то, что уже
 * склеено или исправлено человеком, не трогаем. Возвращает [{ repeat, of }]
 */
export function glueOldRepeats(since) {
  const rows = db.raw.prepare(`SELECT * FROM wa_messages WHERE source = 'live' AND ts >= ? AND status != 'ignored'
    AND repeat_of IS NULL AND edited_by IS NULL AND kind IN (${OPERATION_KINDS.map(() => '?').join(',')}) ORDER BY ts`)
    .all(since, ...OPERATION_KINDS);
  const glued = [];
  for (const row of rows) {
    const data = JSON.parse(row.data || '{}');
    const origin = repeatOrigin({ id: row.id, source: row.source, ts: row.ts, author: row.author, text: row.text },
      { kind: row.kind, plates: data.plates, fields: data.fields });
    if (!origin) continue;
    glueRepeat(row, origin);
    glued.push({ repeat: row.id, of: origin.row.id, ts: row.ts });
  }
  return glued;
}

/**
 * Сохранить сообщение. msg: { id, source, ts, author, authorName, text,
 * mediaCount, quotedId, albumId }. Возвращает разбор или null, если уже было.
 */
export function storeMessage(msg) {
  // Бот разговаривает с сотрудником: в журнале видно, но это не отчёт и его не читают ни ИИ, ни «Финансы»
  if (String(msg.text || '').includes(BOT_TALK)) {
    const said = `${String(msg.text).replaceAll(BOT_TALK, '').trim()}\n[portal #0 · Автопилот]`;
    const r = q.insert.run(msg.id, msg.source, msg.ts, String(msg.author || ''), msg.authorName || null, said, msg.mediaCount || 0, msg.quotedId || null,
      msg.albumId || null, 'note', 'ignored', JSON.stringify({ plates: [], fields: {} }), PARSER_VERSION);
    return r.changes ? { kind: 'note', status: 'ignored', plates: [], fields: {}, botTalk: true } : null;
  }
  const parsed = parseMessage(msg.text, new Date(msg.ts));
  // Живое сообщение главнее копии из выгрузки (у живого есть фото): копию убираем
  if (msg.source === 'live' && msg.text) {
    for (const twin of twinsOf('export', msg.ts, msg.text, msg.author)) {
      q.clearPlates.run(twin.id);
      db.raw.prepare('DELETE FROM wa_messages WHERE id = ?').run(twin.id);
    }
  }
  const data = JSON.stringify({ plates: parsed.plates, fields: parsed.fields });
  const origin = repeatOrigin(msg, parsed);
  const result = q.insert.run(
    msg.id, msg.source, msg.ts, String(msg.author || ''), msg.authorName || null, msg.text || '',
    msg.mediaCount || 0, msg.quotedId || null, msg.albumId || null, parsed.kind, origin ? 'ignored' : parsed.status, data, PARSER_VERSION
  );
  if (!result.changes) return null;
  savePlates(msg.id, parsed.plates);
  if (origin) {
    // Повтор: не учитывается; его фото (и те, что придут к нему потом) — к первому отчёту
    linkMedia({ ...msg, kind: parsed.kind }, origin.row.id);
    glueRepeat({ id: msg.id, text: msg.text }, origin);
    return { ...parsed, repeatOf: origin.row.id };
  }
  if (msg.source === 'live' && parsed.kind !== 'media') linkMedia({ ...msg, kind: parsed.kind });
  return parsed;
}

/**
 * Сотрудник отредактировал сообщение в WhatsApp — переразбираем: госномер, даты, суммы (если его не исправляли
 * вручную в портале — ручная правка главнее). Отчёт, к которому раньше не нашли фото, ищет их снова
 */
export function editMessage(id, text, { repeat = false } = {}) {
  const row = q.get.get(id);
  // Исправленное человеком не трогаем; дописанное Аналитиком (ответ в группе) — разбираем вместе с дописанным
  if (!row || (row.edited_by && row.edited_by !== ANALYST)) return false;
  // Исправили повтор отчёта: повтор по-прежнему не учитывается, исправление — в первый отчёт
  if (row.repeat_of && !repeat) {
    db.raw.prepare("UPDATE wa_messages SET text = ?, wa_edit = 'ok', wa_edit_at = ? WHERE id = ?").run(text, new Date().toISOString(), id);
    const first = q.get.get(row.repeat_of);
    if (first && first.status !== 'ignored') editMessage(first.id, text, { repeat: true });
    return true;
  }
  const add = row.edited_by === ANALYST ? JSON.parse(row.data || '{}').analystAdd || '' : '';
  const parsed = add ? parseAmended(text, add, new Date(row.ts)) : parseMessage(text, new Date(row.ts));
  // Сам отчёт о брони исправили на «Booking cancelled»: этой брони больше нет, спрашивать «какая?» не нужно
  if (parsed.kind === 'cancel' && parsed.fields.cancel && (row.kind === 'booking' || JSON.parse(row.data || '{}').fields?.cancel?.own)) parsed.fields.cancel.own = true;
  // Исправление пришло повтором отчёта — это не правка в WhatsApp: отметку «исправлено» не ставим
  db.raw.prepare(`UPDATE wa_messages SET text = ?, kind = ?, status = ?, data = ?, parser = ?${repeat ? '' : ", wa_edit = 'ok', wa_edit_at = ?"} WHERE id = ?`)
    .run(text, parsed.kind, row.status === 'ignored' ? 'ignored' : parsed.status,
      JSON.stringify({ plates: parsed.plates, fields: parsed.fields, ...(add ? { analystAdd: add } : {}) }), PARSER_VERSION,
      ...(repeat ? [] : [new Date().toISOString()]), id);
  savePlates(id, parsed.plates);
  if (row.source === 'live' && parsed.kind !== 'media' && row.kind === 'media') {
    linkMedia({ id, ts: row.ts, author: row.author, quotedId: row.quoted_id, albumId: row.album_id, kind: parsed.kind });
  }
  return true;
}

const ANALYST = 'ai:analyst';

/**
 * Аналитик проверяет Наблюдателя (analystObserver.js): записать исправленную запись — вид, машины, даты — или
 * вернуть прежнюю («Отменить»). editedBy — кто исправил ('ai:analyst' или почта владельца или админа);
 * при «Отменить» — как было до правки (может быть пусто)
 */
export function setRecord(id, { kind, status, data, editedBy = null, editedAt = null }) {
  const obj = typeof data === 'string' ? JSON.parse(data || '{}') : data;
  db.raw.prepare('UPDATE wa_messages SET kind = ?, status = ?, data = ?, edited_by = ?, edited_at = ? WHERE id = ?')
    .run(kind, status, JSON.stringify(obj), editedBy, editedAt, id);
  savePlates(id, obj.plates || []);
  return q.get.get(id);
}

/**
 * Аналитик дописывает отчёт ответом автора в группе («To: 15.12», «Contact: …»): разбор отчёта вместе
 * с дописанным — только то, чего в отчёте не было (поля, исправленные человеком, остаются). Текст отчёта
 * не меняется, дописанное — в data.analystAdd. want — о чём спрашивали: на вопрос о контакте телефон или ник
 * засчитывается в любом виде. Возвращает { row, added: ['to', 'contact', …] } или null
 */
export function amendReport(id, addText, { want = [] } = {}) {
  const row = q.get.get(id);
  let add = String(addText || '').trim();
  if (!row || !add) return null;
  const data = JSON.parse(row.data || '{}');
  if (want.includes('contact') && !/^contact\s*:/im.test(add)) {
    const contact = contactIn(add);
    if (contact) add = `${add}\nContact: ${contact}`;
  }
  const extra = [data.analystAdd, add].filter(Boolean).join('\n');
  const parsed = parseAmended(row.text, extra, new Date(row.ts));
  const base = data.fields || {};
  const fields = { ...base };
  const added = [];
  for (const [k, v] of Object.entries(parsed.fields || {})) {
    if (k === 'money') continue;
    if (v === null || v === undefined || v === '') continue;
    if (base[k] === null || base[k] === undefined || base[k] === '') { fields[k] = v; added.push(k); }
  }
  const seen = new Set((base.money || []).map((m) => m.key));
  const money = [...(base.money || [])];
  for (const m of parsed.fields?.money || []) if (!seen.has(m.key)) { money.push(m); seen.add(m.key); added.push(`money:${m.key}`); }
  if (money.length) fields.money = money;
  const main = (data.plates || []).some((p) => p.role === 'main');
  const plates = main ? data.plates : (parsed.plates?.length ? parsed.plates : data.plates || []);
  if (!main && plates.some((p) => p.role === 'main')) added.push('plate');
  // Часть аренды без номера («Forza300 05.01–09.01»): номер — из ответа
  if (fillParts(row.kind, fields, plates, add, new Date(row.ts))) added.push('part');
  const status = row.status === 'ignored' ? 'ignored' : parsed.status === 'ok' ? 'ok' : row.status;
  db.raw.prepare('UPDATE wa_messages SET status = ?, data = ?, edited_by = COALESCE(edited_by, ?), edited_at = COALESCE(edited_at, ?) WHERE id = ?')
    .run(status, JSON.stringify({ ...data, plates, fields, analystAdd: extra }), ANALYST, new Date().toISOString(), id);
  savePlates(id, plates);
  return { row: q.get.get(id), added };
}

/**
 * Сообщение исправили в WhatsApp, а новую версию прочитать не удалось (например, наблюдатель перезапускался между
 * отправкой и правкой): отчёт — в «Разобрать» с пометкой, чтобы человек проверил. Исправленное вручную не трогаем
 */
export function markEditUnread(id) {
  const row = q.get.get(id);
  if (!row) return false;
  const review = !row.edited_by && row.status !== 'ignored' && OPERATION_KINDS.includes(row.kind);
  db.raw.prepare("UPDATE wa_messages SET wa_edit = 'unread', wa_edit_at = ?, status = CASE WHEN ? = 1 THEN 'review' ELSE status END WHERE id = ?")
    .run(new Date().toISOString(), review ? 1 : 0, id);
  return true;
}

/**
 * Сообщение удалили в группе — в журнале оно больше не считается. Удалили первый отчёт, у которого есть
 * повтор (менеджер заметил, что отправил дважды, и удалил первый), — считается повтор, фото переходят к нему
 */
export function revokeMessage(id) {
  const row = q.get.get(id);
  const done = Number(db.raw.prepare("UPDATE wa_messages SET status = 'ignored', data = json_set(COALESCE(data, '{}'), '$.revoked', 1) WHERE id = ?")
    .run(id).changes) > 0;
  if (done && row && !row.repeat_of && row.status !== 'ignored') {
    const next = q.repeatsOf.all(id).map((r) => q.get.get(r.id)).find((r) => r && !JSON.parse(r.data || '{}').revoked);
    if (next) {
      const parsed = parseMessage(next.text, new Date(next.ts));
      db.raw.prepare('UPDATE wa_messages SET repeat_of = NULL, status = ? WHERE id = ?').run(parsed.status, next.id);
      db.raw.prepare('UPDATE wa_messages SET repeat_of = ? WHERE repeat_of = ? AND id != ?').run(next.id, id, next.id);
      db.raw.prepare('UPDATE wa_media SET report_id = ? WHERE report_id = ?').run(next.id, id);
    }
  }
  return done;
}

/* --------------------------------------------------------- Фото */

/**
 * Отчёт пришёл: привязываем фото, на которые он ответил, или альбом того же автора за 15 минут до.
 * target — к какому отчёту привязать (у повтора — к первому)
 */
function linkMedia(report, target = report.id) {
  const sensitive = SENSITIVE_KINDS.has(report.kind) ? 1 : 0;
  let linked = 0;
  if (report.quotedId) linked = Number(q.linkQuoted.run(target, sensitive, sensitive, report.quotedId, report.quotedId).changes);
  if (report.albumId) linked += Number(q.linkAlbum.run(target, sensitive, sensitive, report.albumId, report.albumId).changes);
  if (!linked && RECENT_PHOTO_KINDS.has(report.kind)) {
    const at = Date.parse(report.ts);
    const prev = q.prevText.get(report.author, report.ts, report.id)?.ts;
    const from = Math.max(at - RECENT_PHOTO_MS, prev ? Date.parse(prev) + 1000 : 0);
    linked = Number(q.linkRecent.run(target, sensitive, sensitive, report.author,
      new Date(from).toISOString(), report.ts).changes);
  }
  // Подпись прямо под фото: само сообщение и есть фото отчёта
  db.raw.prepare('UPDATE wa_media SET report_id = ?, sensitive = ?, delete_after = CASE WHEN ? = 1 THEN NULL ELSE delete_after END WHERE message_id = ? AND report_id IS NULL')
    .run(target, sensitive, sensitive, report.id);
  return linked;
}

/** Фото от наблюдателя: файл на диск, запись в базу; если отчёт уже пришёл — сразу к нему */
export function saveMedia(messageId, buffer, mime) {
  const message = q.get.get(messageId);
  if (!message) throw new Error('unknown_message');
  // То же фото ещё раз: наблюдатель повторяет, если не дождался ответа сервера
  const same = db.raw.prepare('SELECT id, file FROM wa_media WHERE message_id = ? AND bytes = ?').all(messageId, buffer.length)
    .find((m) => { try { return fs.readFileSync(path.join(mediaDir, m.file)).equals(buffer); } catch { return false; } });
  if (same) return same.id;
  const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : mime?.startsWith('video/') ? 'mp4' : 'jpg';
  const month = message.ts.slice(0, 7);
  const name = `${sha(`${messageId}:${Date.now()}:${Math.random()}`)}.${ext}`;
  fs.mkdirSync(path.join(mediaDir, month), { recursive: true });
  fs.writeFileSync(path.join(mediaDir, month, name), buffer);
  // Отчёт уже пришёл: фото — ответ на него или из того же альбома, что и подпись
  // Фото с подписью — фото самого этого сообщения
  // У повтора отчёта фото — к первому отчёту
  const report = mainReport((message.kind !== 'media' ? message : null)
    || q.waitingReport.get(messageId, message.album_id || messageId)
    || (message.album_id ? q.albumReport.get(message.album_id, messageId) : null));
  const sensitive = report && SENSITIVE_KINDS.has(report.kind) ? 1 : 0;
  const deleteAfter = sensitive ? null : new Date(Date.parse(message.ts) + MEDIA_KEEP_DAYS * DAY_MS).toISOString();
  const info = q.addMedia.run(messageId, report?.id || null, `${month}/${name}`, mime || 'image/jpeg', buffer.length,
    new Date().toISOString(), sensitive, deleteAfter);
  return Number(info.lastInsertRowid);
}

/**
 * Фото и видео сообщения для показа (решение владельца 13.12): сколько фото и сколько видео на самом деле,
 * и честно — почему файла нет: 'export' — сообщение из выгрузки чата (в выгрузке файлов нет);
 * 'gone' — удалено по сроку хранения; 'hidden' — у человека нет права видеть фото группы;
 * 'lost' — файл не дошёл до портала. files — номера и типы файлов (только тем, кому открыты)
 */
export function mediaSummary(row, privateOk, limit = 50) {
  const all = q.media.all(row.id, row.id);
  const videos = all.filter((m) => String(m.mime || '').startsWith('video/')).length;
  const count = Number(row.media_count) || 0;
  let missing = null;
  if (!privateOk && (all.length || count)) missing = 'hidden';
  else if (!all.length && count) {
    const old = Date.now() - Date.parse(row.ts) > SENSITIVE_KEEP_DAYS * DAY_MS;
    missing = row.source === 'export' ? 'export' : old ? 'gone' : 'lost';
  }
  return {
    files: privateOk ? all.slice(0, limit).map((m) => ({ id: m.id, mime: m.mime || 'image/jpeg' })) : [],
    photos: all.length ? all.length - videos : count,
    videos,
    missing
  };
}

export function mediaFile(id) {
  const row = q.mediaById.get(Number(id));
  if (!row) return null;
  const file = path.join(mediaDir, row.file);
  return file.startsWith(mediaDir + path.sep) && fs.existsSync(file) ? { ...row, path: file } : null;
}

/**
 * Сроки хранения: фото к выдаче / брони / замене удаляем через 90 дней после
 * возврата этой машины (паспорта, договоры), остальные — через год.
 */
export function applyMediaRetention(now = Date.now()) {
  const pending = db.raw.prepare(`
    SELECT wa_media.id, m.ts, p.plate FROM wa_media
    JOIN wa_messages m ON m.id = wa_media.report_id
    JOIN wa_message_plates p ON p.message_id = m.id AND p.role IN ('main', 'to')
    WHERE wa_media.sensitive = 1 AND wa_media.delete_after IS NULL`).all();
  const returned = db.raw.prepare(`
    SELECT m.ts FROM wa_messages m JOIN wa_message_plates p ON p.message_id = m.id
    WHERE p.plate = ? AND m.ts > ? AND (m.kind = 'return' OR (m.kind = 'changed' AND p.role = 'from'))
    ORDER BY m.ts LIMIT 1`);
  const setDelete = db.raw.prepare('UPDATE wa_media SET delete_after = ? WHERE id = ?');
  for (const row of pending) {
    const ret = returned.get(row.plate, row.ts);
    if (ret) setDelete.run(new Date(Date.parse(ret.ts) + SENSITIVE_KEEP_DAYS * DAY_MS).toISOString(), row.id);
  }
  const expired = db.raw.prepare('SELECT id, file FROM wa_media WHERE delete_after IS NOT NULL AND delete_after < ?')
    .all(new Date(now).toISOString());
  const remove = db.raw.prepare('DELETE FROM wa_media WHERE id = ?');
  for (const row of expired) {
    // Вместе с маленькой копией
    for (const file of [row.file, smallPath(row.file)]) try { fs.rmSync(path.join(mediaDir, file), { force: true }); } catch { /* уже нет */ }
    remove.run(row.id);
  }
  return expired.length;
}

/* ------------------------------------------------- История из выгрузки */

/** Загрузка «Экспорта чата»: повторная загрузка того же файла ничего не задвоит */
export function importExport(rawText, staff, now = Date.now()) {
  const { messages } = parseExport(rawText);
  // Период выгрузки — по самим сообщениям (по нему же закрываются «не прочитано»)
  const times = messages.map((m) => m.ts).sort();
  const from = times[0] || null;
  const to = times[times.length - 1] || null;
  let added = 0;
  let skipped = 0;
  let operations = 0;
  // Проверка наблюдателя: сообщения выгрузки за время, когда он читал группу
  // (с небольшим запасом по краям), должны найтись среди живых
  const since = liveSince();
  const auditFrom = since ? since + 5 * 60000 : null;
  const auditTo = now - 5 * 60000;
  let checked = 0;
  const missed = [];
  const batch = new Set();
  // Выгрузка с Android «без медиа» теряет подписи к фото (а отчёты — почти всегда подписи)
  const bareMedia = messages.filter((m) => /^<[^<>\n]{2,40}>$/.test(m.text.trim())).length;
  const withCaption = messages.filter((m) => /^<[^<>\n]{2,40}>\s*\S/.test(m.text.trim())).length;
  const captionsLost = bareMedia >= 30 && withCaption === 0;
  db.raw.exec('BEGIN');
  try {
    for (const m of messages) {
      const text = stripPlaceholders(m.text);
      const mediaCount = (m.text.match(/<(image|video) omitted>|<attached:/gi) || []).length;
      // Фото без подписи в выгрузке бесполезны: самих файлов в ней нет
      if (!text) { skipped++; continue; }
      // То же сообщение уже пришло от наблюдателя
      const at = Date.parse(m.ts);
      const audited = auditFrom && at >= auditFrom && at <= auditTo && textKey(text) && !NOT_AUDITED.test(text);
      if (audited) checked++;
      if (twinsOf('live', m.ts, text, m.author).length) { skipped++; continue; }
      if (audited) missed.push(m.ts);
      // То же сообщение из другой выгрузки (другое устройство — время до минуты, другой id)
      if (exportTwin(m.ts, m.author, text, batch)) { skipped++; continue; }
      const id = `x:${sha(`${m.ts}|${m.author}|${text}`)}`;
      batch.add(id);
      const parsed = storeMessage({
        id, source: 'export', ts: m.ts,
        author: /^\+?[\d\s()-]{8,}$/.test(m.author) ? m.author.replace(/\D/g, '') : m.author,
        authorName: /^\+?[\d\s()-]{8,}$/.test(m.author) ? null : m.author,
        text, mediaCount
      });
      if (!parsed) { skipped++; continue; }
      added++;
      if (OPERATION_KINDS.includes(parsed.kind)) operations++;
    }
    db.raw.exec('COMMIT');
  } catch (err) {
    db.raw.exec('ROLLBACK');
    throw err;
  }
  const audit = auditFrom && checked ? { from: new Date(auditFrom).toISOString(), checked, missed: missed.length, missedAt: missed.slice(-20) } : null;
  const result = { added, skipped, operations, from, to, total: messages.length, audit, captionsLost };
  db.setSetting('journal_import', JSON.stringify({ ...result, at: new Date().toISOString(), by: staff?.email || null }));
  return result;
}

/**
 * Один раз после смены правил: отвязать фото, которые попали к отчёту только
 * «по времени» (тот же автор за 15 минут), если по новым правилам они к нему
 * не относятся — например, фото скутера у брони машины. Возвращает число фото.
 */
export function relinkMediaOnce() {
  if (db.getSetting('journal_media_relink') === '1') return 0;
  const rows = db.raw.prepare(`
    SELECT wa_media.id, m.ts AS mts, m.id AS mid, m.album_id AS malbum, r.id AS rid, r.ts AS rts, r.kind AS rkind,
           r.album_id AS ralbum, r.quoted_id AS rquoted, r.author AS rauthor
    FROM wa_media JOIN wa_messages m ON m.id = wa_media.message_id JOIN wa_messages r ON r.id = wa_media.report_id
    WHERE wa_media.report_id IS NOT NULL AND wa_media.report_id != wa_media.message_id`).all();
  const unlink = db.raw.prepare('UPDATE wa_media SET report_id = NULL, sensitive = 0, delete_after = ? WHERE id = ?');
  let n = 0;
  for (const row of rows) {
    const sameAlbum = row.ralbum && (row.malbum === row.ralbum || row.mid === row.ralbum);
    const quoted = row.rquoted && (row.mid === row.rquoted || row.malbum === row.rquoted);
    if (sameAlbum || quoted) continue;
    const prev = q.prevText.get(row.rauthor, row.rts, row.rid)?.ts;
    const from = Math.max(Date.parse(row.rts) - RECENT_PHOTO_MS, prev ? Date.parse(prev) + 1000 : 0);
    if (RECENT_PHOTO_KINDS.has(row.rkind) && Date.parse(row.mts) >= from) continue;
    unlink.run(new Date(Date.parse(row.mts) + MEDIA_KEEP_DAYS * DAY_MS).toISOString(), row.id);
    n++;
  }
  db.setSetting('journal_media_relink', '1');
  return n;
}

/** После улучшения разбора — переразобрать старые сообщения (кроме исправленных вручную) */
export function reparseStale() {
  const rows = q.stale.all(PARSER_VERSION);
  if (!rows.length) return 0;
  db.raw.exec('BEGIN');
  try {
    for (const row of rows) {
      const parsed = parseMessage(row.text, new Date(row.ts));
      // Повтор отчёта и удалённое в группе так и остаются неучтёнными
      const revoked = Boolean(JSON.parse(row.data || '{}').revoked);
      const keep = row.status === 'ignored' && (row.repeat_of || revoked);
      q.update.run(parsed.kind, keep ? 'ignored' : parsed.status,
        JSON.stringify({ plates: parsed.plates, fields: parsed.fields, ...(revoked ? { revoked: 1 } : {}) }), PARSER_VERSION, row.id);
      savePlates(row.id, parsed.plates);
    }
    db.raw.exec('COMMIT');
  } catch (err) {
    db.raw.exec('ROLLBACK');
    throw err;
  }
  return rows.length;
}

/**
 * Разово: отчёты за последние дни, где после дат первой машины идёт вторая машина со своими датами
 * («Changed the bikes»: новая машина и продление старой). Раньше даты операции брались из последнего блока —
 * перечитываем только такие сообщения (исправленные вручную или Аналитиком не трогаем). Возвращает номера
 */
export function reparseBlocks(sinceIso) {
  const rows = db.raw.prepare("SELECT id, ts, text, status, data, repeat_of FROM wa_messages WHERE ts >= ? AND edited_by IS NULL AND kind != 'chat'").all(sinceIso);
  const done = [];
  db.raw.exec('BEGIN');
  try {
    for (const row of rows) {
      const parsed = parseMessage(row.text, new Date(row.ts));
      if (!parsed.fields?.blocks?.length) continue;
      const revoked = Boolean(JSON.parse(row.data || '{}').revoked);
      const keep = row.status === 'ignored' && (row.repeat_of || revoked);
      q.update.run(parsed.kind, keep ? 'ignored' : parsed.status,
        JSON.stringify({ plates: parsed.plates, fields: parsed.fields, ...(revoked ? { revoked: 1 } : {}) }), PARSER_VERSION, row.id);
      savePlates(row.id, parsed.plates);
      done.push(row.id);
    }
    db.raw.exec('COMMIT');
  } catch (err) {
    db.raw.exec('ROLLBACK');
    throw err;
  }
  return done;
}

/** Разово (24.12): вопросы самого Аналитика, записанные в журнал как бронь («🔎 Booking … (#1234)»), — просто сообщения */
export function forgetBotQuestions() {
  const rows = db.raw.prepare("SELECT id, ts, text FROM wa_messages WHERE text LIKE '%[portal #an%' AND kind NOT IN ('note', 'chat') AND edited_by IS NULL").all()
    .map((row) => ({ ...row, parsed: parseMessage(row.text, new Date(row.ts)) })).filter((row) => row.parsed.kind === 'note');
  for (const row of rows) {
    q.update.run('note', 'ok', JSON.stringify({ plates: [], fields: {} }), PARSER_VERSION, row.id);
    savePlates(row.id, []);
  }
  return rows.length;
}

/**
 * Разово (#475): отчёты, где телефон клиента стоит под «Note!», а разбор раньше его там не видел. Дописывает
 * только контакт (и убирает эту строку из заметок и «кому поручено»); даты, деньги, вид, машины и отметка
 * «кто исправил» не меняются. Исправленные человеком — не трогаем. skip(contact) — такой контакт не вписывать.
 * Возвращает [{ id, ts, before }] — before: прежние данные, чтобы вернуть (setContactData)
 */
export function restoreContacts({ skip = () => false } = {}) {
  const rows = db.raw.prepare(`SELECT id, ts, text, data, edited_by FROM wa_messages WHERE status != 'ignored' AND repeat_of IS NULL
    AND (edited_by IS NULL OR edited_by = ?) AND kind IN (${OPERATION_KINDS.map(() => '?').join(',')}) ORDER BY ts`).all(ANALYST, ...OPERATION_KINDS);
  const done = [];
  for (const row of rows) {
    const data = JSON.parse(row.data || '{}');
    if (data.fields?.contact) continue;
    const ref = new Date(row.ts);
    const parsed = data.analystAdd ? parseAmended(row.text, data.analystAdd, ref) : parseMessage(row.text, ref);
    const contact = parsed.fields?.contact;
    if (!contact || skip(contact)) continue;
    const fields = { ...data.fields, contact };
    // Строка с этим телефоном (ником) больше не заметка и не «кому поручено»
    for (const k of ['notes', 'assignees']) {
      if (!Array.isArray(fields[k])) continue;
      const left = fields[k].filter((x) => (parsed.fields[k] || []).includes(x) || !sameContact(x, contact));
      if (left.length) fields[k] = left; else delete fields[k];
    }
    setContactData(row.id, { ...data, fields });
    done.push({ id: row.id, ts: row.ts, before: data });
  }
  return done;
}
const sameContact = (line, contact) => {
  const d = contact.replace(/\D/g, '');
  return d.length >= 7 ? String(line).replace(/\D/g, '').includes(d) : String(line).toLowerCase().includes(contact.replace(/^@/, '').toLowerCase());
};
export const setContactData = (id, data) => db.raw.prepare('UPDATE wa_messages SET data = ? WHERE id = ?').run(JSON.stringify(data), id);

/* ----------------------------------------------------------- Чтение */

const displayAuthor = (row, phones) => phones.get(row.author) || row.author_name || (/^\d{8,}$/.test(row.author) ? `+${row.author}` : row.author);

/** Сообщение для портала; без права journal.private — без фото, контакта и исходного текста */
export function toEvent(row, phones, privateOk) {
  const data = JSON.parse(row.data || '{}');
  const fields = { ...(data.fields || {}) };
  if (!privateOk) delete fields.contact;
  // Упоминания от наблюдателя — номерами: показываем имя сотрудника, если знаем
  if (fields.assignees?.length) {
    // Внутренний номер WhatsApp → телефон (по списку участников группы от наблюдателя);
    // не нашли имя: телефон — с «+», внутренний номер — с «@»
    const lids = lidPhones();
    fields.assignees = fields.assignees.map((a) => {
      if (!/^\d{8,}$/.test(a)) return a;
      const phone = lids[a] || a;
      return phones.get(phone) || q.nameOf.get(phone)?.author_name || q.nameOf.get(`lid:${a}`)?.author_name || (phone.length <= 12 ? `+${phone}` : `@${a}`);
    });
  }
  return {
    id: row.id,
    ts: row.ts,
    kind: row.kind,
    status: row.status,
    source: row.source,
    author: displayAuthor(row, phones),
    plates: data.plates || [],
    fields,
    text: privateOk ? row.text : undefined,
    edited: row.edited_by ? { by: row.edited_by === ANALYST ? '🔎 Аналитик' : row.edited_by, at: row.edited_at } : undefined,
    // Исправлено в WhatsApp: 'ok' — новая версия прочитана; 'unread' — прочитать не удалось, проверьте
    waEdit: row.wa_edit || undefined,
    ...(() => {
      const ms = mediaSummary(row, privateOk);
      return { media: ms.files, photos: ms.photos, videos: ms.videos, mediaMissing: ms.missing };
    })(),
    mediaCount: row.media_count,
    // Этот отчёт отправили в группу ещё раз (повтор не учитывается) — или это сам повтор
    repeats: row.repeat_of ? undefined : q.repeatsOf.all(row.id).map((r) => r.ts),
    repeatOf: row.repeat_of || undefined
  };
}

/**
 * Лента: операции (или выбранные виды), новые сверху.
 * filter: { kinds, plate, author, q, before, limit, status }
 */
export function listMessages(filter = {}) {
  const where = [];
  const params = [];
  const kinds = filter.kinds?.length ? filter.kinds : OPERATION_KINDS;
  where.push(`kind IN (${kinds.map(() => '?').join(',')})`);
  params.push(...kinds);
  if (filter.status) { where.push('status = ?'); params.push(filter.status); } else where.push("status != 'ignored'");
  // Фото из выгрузки — без самих файлов, в ленте от них толку нет
  if (kinds.includes('media')) where.push("NOT (kind = 'media' AND source = 'export')");
  if (filter.plate) { where.push('id IN (SELECT message_id FROM wa_message_plates WHERE plate = ?)'); params.push(canonKey(filter.plate)); }
  if (filter.author) { where.push('(author = ? OR author_name = ?)'); params.push(filter.author, filter.author); }
  if (filter.q) { where.push('text LIKE ?'); params.push(`%${String(filter.q).slice(0, 60)}%`); }
  if (filter.before) { where.push('ts < ?'); params.push(filter.before); }
  if (filter.from) { where.push('ts >= ?'); params.push(filter.from); }
  const limit = Math.min(Math.max(Number(filter.limit) || 50, 1), 200);
  return db.raw.prepare(`SELECT * FROM wa_messages WHERE ${where.join(' AND ')} ORDER BY ts DESC LIMIT ${limit}`).all(...params);
}

export function counts() {
  const rows = db.raw.prepare(`SELECT kind, status, COUNT(*) n FROM wa_messages GROUP BY kind, status`).all();
  const result = { review: 0, operations: 0, shifts: 0, messages: 0 };
  for (const r of rows) {
    result.messages += r.n;
    if (OPERATION_KINDS.includes(r.kind) && r.status !== 'ignored') result.operations += r.n;
    if (OPERATION_KINDS.includes(r.kind) && r.status === 'review') result.review += r.n;
    if (SHIFT_KINDS.includes(r.kind)) result.shifts += r.n;
  }
  const range = db.raw.prepare('SELECT MIN(ts) a, MAX(ts) b FROM wa_messages').get();
  return { ...result, from: range.a, to: range.b };
}

/**
 * Исправление разбора сотрудником: вид, госномер (для замены — откуда и куда),
 * статус ('ok' или 'ignored' — «не операция»). Исправленное сообщение больше
 * не переразбирается автоматически.
 */
export function fixMessage(id, change, staff) {
  const row = q.get.get(id);
  if (!row) return null;
  const data = JSON.parse(row.data || '{}');
  const kind = [...OPERATION_KINDS, ...SHIFT_KINDS, 'note'].includes(change.kind) ? change.kind : row.kind;
  const digits = (v) => String(v || '').replace(/\D/g, '').slice(0, 5);
  let plates = data.plates || [];
  if (kind === 'changed' || kind === 'change_task') {
    if (change.plateFrom !== undefined || change.plateTo !== undefined) {
      plates = [
        digits(change.plateFrom) && { plate: digits(change.plateFrom), role: 'from', model: null },
        digits(change.plateTo) && { plate: digits(change.plateTo), role: 'to', model: null }
      ].filter(Boolean);
    }
  } else if (change.plate !== undefined) {
    const model = plates.find((p) => p.role === 'main')?.model || null;
    plates = digits(change.plate) ? [{ plate: digits(change.plate), role: 'main', model }] : [];
  }
  const status = change.status === 'ignored' ? 'ignored' : 'ok';
  q.fix.run(kind, status, JSON.stringify({ plates, fields: data.fields || {} }), staff.email, new Date().toISOString(), id);
  savePlates(id, plates);
  return q.get.get(id);
}

/* ------------------------------------------------------------- Табель */


/**
 * Табель за месяц ('2026-11'): по каждому сотруднику и дню — первая отметка
 * «Morning» и последняя «Good night / Evening». Отметка конца смены до 05:00
 * относится к предыдущему дню.
 */
export function timesheet(month, phones) {
  const [y, m] = month.split('-').map(Number);
  const start = Date.UTC(y, m - 1, 1) - BANGKOK_MS;
  const end = Date.UTC(y, m, 1) - BANGKOK_MS + 5 * 3600000;
  const rows = db.raw.prepare(`SELECT ts, author, author_name, kind FROM wa_messages
    WHERE kind IN ('shift_start', 'shift_end') AND status != 'ignored' AND ts >= ? AND ts < ? ORDER BY ts`)
    .all(new Date(start).toISOString(), new Date(end).toISOString());
  const people = new Map();
  for (const row of rows) {
    const at = Date.parse(row.ts);
    const local = new Date(at + BANGKOK_MS);
    let date = bangkokDate(at);
    if (row.kind === 'shift_end' && local.getUTCHours() < 5) date = bangkokDate(at - DAY_MS);
    if (!date.startsWith(month)) continue;
    const name = displayAuthor(row, phones);
    if (!people.has(name)) people.set(name, {});
    const day = people.get(name)[date] ||= { start: null, end: null };
    if (row.kind === 'shift_start' && (!day.start || row.ts < day.start)) day.start = row.ts;
    if (row.kind === 'shift_end' && (!day.end || row.ts > day.end)) day.end = row.ts;
  }
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return {
    month,
    days: Array.from({ length: daysInMonth }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`),
    people: [...people].map(([name, days]) => {
      let hours = 0;
      let full = 0;
      for (const d of Object.values(days)) {
        if (d.start && d.end && d.end > d.start) {
          d.hours = Math.round(((Date.parse(d.end) - Date.parse(d.start)) / 3600000) * 10) / 10;
          hours += d.hours;
          full++;
        }
      }
      return { name, days, daysMarked: Object.keys(days).length, daysFull: full, hours: Math.round(hours * 10) / 10 };
    }).sort((a, b) => b.daysMarked - a.daysMarked || a.name.localeCompare(b.name))
  };
}

/* ------------------------------------------------- Состояние наблюдателя */

/**
 * С какого момента наблюдатель читает группу без перерыва: сверку с WS по
 * отчётам раньше этого времени не делаем (за перерыв в журнале могут быть дыры)
 */
/** Сколько сообщений группы наблюдатель передал сегодня (по Бангкоку) */
export function liveToday(now = Date.now()) {
  const dayStart = Math.floor((now + 7 * 3600000) / 86400000) * 86400000 - 7 * 3600000;
  const row = db.raw.prepare("SELECT COUNT(*) n FROM wa_messages WHERE source = 'live' AND ts >= ?").get(new Date(dayStart).toISOString());
  return { date: new Date(now + 7 * 3600000).toISOString().slice(0, 10), received: row?.n || 0 };
}

/**
 * Внутренние номера WhatsApp (LID) участников рабочей группы → телефоны.
 * Присылает наблюдатель; нужно, чтобы упоминания «@7302065160246» стали именами.
 */
export function saveLidPhones(pairs) {
  const map = lidPhones();
  for (const [lid, phone] of pairs) {
    if (/^\d{6,20}$/.test(String(lid)) && /^\d{6,20}$/.test(String(phone))) map[lid] = String(phone);
  }
  db.setSetting('wa_lid_phones', JSON.stringify(map));
}

export function lidPhones() {
  try {
    return JSON.parse(db.getSetting('wa_lid_phones') || '{}');
  } catch {
    return {};
  }
}

/** Время последнего сообщения, полученного наблюдателем (не из выгрузки) */
export function lastLiveAt() {
  const row = db.raw.prepare("SELECT MAX(ts) ts FROM wa_messages WHERE source = 'live'").get();
  return row?.ts ? Date.parse(row.ts) : null;
}

export function liveSince() {
  const value = db.getSetting('wa_live_since');
  return value ? Date.parse(value) : null;
}

export function setObserverConnected(connected, now = Date.now()) {
  const wasDown = db.getSetting('wa_down_since');
  if (connected) {
    // Перерыв больше 30 минут — начинаем отсчёт заново
    if (!liveSince() || (wasDown && now - Date.parse(wasDown) > 30 * 60000)) db.setSetting('wa_live_since', new Date(now).toISOString());
    if (wasDown) db.setSetting('wa_down_since', '');
  } else if (!wasDown) {
    db.setSetting('wa_down_since', new Date(now).toISOString());
  }
}
