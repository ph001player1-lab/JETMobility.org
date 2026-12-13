/**
 * ============================================================================
 * Фото при возврате — новые, а не старые с выдачи
 * ============================================================================
 * Портал сжимает фото перед отправкой, поэтому байты одного и того же снимка
 * при выдаче и при возврате разные. Сравниваем «отпечаток» картинки (dHash,
 * 64 бита): его считает браузер по самой картинке, и после пересжатия он почти
 * не меняется. Ещё браузер присылает sha256 исходного файла (до сжатия) — по нему
 * узнаём фото, скачанное из рабочей группы WhatsApp, и дату съёмки (EXIF, а без
 * неё — дату файла на телефоне).
 *
 *   то же фото, что уже есть у этой техники (карточка или отчёт в группе)
 *     → не принимаем: «Это фото уже было при выдаче — сделайте новое»
 *   снято раньше дня выдачи → предупреждение «Фото старое», сохранить можно
 * ============================================================================
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as db from './db.js';
import { mediaDir } from './journal/journal.js';
import { mediaPath } from './vehicleMedia.js';
import { recentEvents } from './vehicleStatus.js';
import { bangkokDay } from './util.js';

const SAME_BITS = 6; // отпечатки отличаются не больше чем на 6 бит из 64 — это тот же снимок
const CARD_DAYS = 400; // фото из карточки техники — за год с запасом
const GROUP_DAYS = 120; // фото из отчётов группы — за 4 месяца

const q = {
  card: db.raw.prepare('SELECT id, at, kind, hash, file FROM vehicle_media WHERE vehicle_id = ? AND at >= ? ORDER BY at DESC LIMIT 400'),
  lastIssue: db.raw.prepare("SELECT at FROM vehicle_media WHERE vehicle_id = ? AND kind = 'issue' ORDER BY at DESC LIMIT 1"),
  group: db.raw.prepare(`
    SELECT md.id, md.file, m.ts, m.kind FROM wa_media md
    JOIN wa_messages m ON m.id = COALESCE(md.report_id, md.message_id)
    JOIN wa_message_plates p ON p.message_id = m.id AND p.role IN ('main', 'to')
    WHERE p.plate = ? AND m.ts >= ? AND md.sensitive = 0 AND (md.mime IS NULL OR md.mime LIKE 'image/%')
    ORDER BY m.ts DESC LIMIT 200`),
  groupIssue: db.raw.prepare(`
    SELECT m.ts FROM wa_messages m JOIN wa_message_plates p ON p.message_id = m.id AND p.role IN ('main', 'to')
    WHERE p.plate = ? AND m.kind = 'issue' ORDER BY m.ts DESC LIMIT 1`)
};

/* ----------------------------------------------------------- Что прислал браузер */

export const cleanPh = (v) => (/^[0-9a-f]{16}$/i.test(String(v || '')) ? String(v).toLowerCase() : null);
export const cleanSha = (v) => (/^[0-9a-f]{64}$/i.test(String(v || '')) ? String(v).toLowerCase() : null);
/** Дата съёмки: только правдоподобная (с 2015 года и не позже завтрашнего дня) */
export function cleanShot(v, now = Date.now()) {
  const ms = Date.parse(String(v || ''));
  if (!Number.isFinite(ms) || ms < Date.UTC(2015, 0, 1) || ms > now + 86400000) return null;
  return new Date(ms).toISOString();
}
/** Отпечаток, sha256 исходного файла и дата съёмки — из адреса загрузки (?ph=&sha=&shot=) */
export const photoMeta = (url, now = Date.now()) => ({
  ph: cleanPh(url.searchParams.get('ph')), sha: cleanSha(url.searchParams.get('sha')), shot: cleanShot(url.searchParams.get('shot'), now)
});

/** Сколько бит различаются у двух отпечатков (16 hex-символов) */
export function hamming(a, b) {
  let n = 0;
  for (let i = 0; i < 16; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) { n += x & 1; x >>= 1; }
  }
  return n;
}

const shaCache = new Map(); // файл на диске → sha256 (файлы не меняются)
function shaOfFile(full) {
  if (shaCache.has(full)) return shaCache.get(full);
  let sha = null;
  try { sha = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex'); } catch { /* файла нет */ }
  if (shaCache.size > 5000) shaCache.clear();
  shaCache.set(full, sha);
  return sha;
}
const shaOf = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

/* ------------------------------------------------------------------ Проверка */

const sinceIso = (days, now) => new Date(now - days * 86400000).toISOString();
const plateDigits = (plate) => String(plate || '').replace(/\D/g, '');

/**
 * Это фото уже было у этой техники? photo — { ph, sha } от браузера, buffer — сжатое фото.
 * → { kind: 'issue' | 'return' | … | 'group', at } или null
 */
export function sameAsEarlier(vehicle, photo, buffer, now = Date.now()) {
  if (!vehicle?.id) return null;
  // Сжатое фото читаем, только если в карточке есть старые фото без отпечатка
  let mine;
  const mineOf = () => {
    if (mine === undefined) {
      const b = typeof buffer === 'function' ? buffer() : buffer;
      mine = b ? shaOf(b) : null;
    }
    return mine;
  };
  for (const r of q.card.all(vehicle.id, sinceIso(CARD_DAYS, now))) {
    if (r.hash && photo?.ph && hamming(r.hash, photo.ph) <= SAME_BITS) return { kind: r.kind, at: r.at };
    // Старые фото карточки без отпечатка — только точное совпадение файла
    if (!r.hash && mineOf() && shaOfFile(mediaPath(r.file)) === mineOf()) return { kind: r.kind, at: r.at };
  }
  const digits = plateDigits(vehicle.plate);
  if (photo?.sha && digits) {
    for (const r of q.group.all(digits, sinceIso(GROUP_DAYS, now))) {
      const full = path.join(mediaDir, r.file);
      if (!full.startsWith(mediaDir + path.sep)) continue;
      if (shaOfFile(full) === photo.sha) return { kind: r.kind === 'issue' ? 'issue' : 'group', at: r.ts };
    }
  }
  return null;
}

/** День последней выдачи этой техники (по Бангкоку): карточка, статус «Аренда», отчёт в группе */
export function lastIssueDay(vehicle) {
  if (!vehicle?.id) return null;
  const days = [];
  const card = q.lastIssue.get(vehicle.id);
  if (card) days.push(bangkokDay(Date.parse(card.at)));
  const rent = recentEvents(vehicle.plate, 10).find((e) => e.kind === 'rent' && e.from);
  if (rent) days.push(String(rent.from).slice(0, 10));
  const digits = plateDigits(vehicle.plate);
  const group = digits ? q.groupIssue.get(digits) : null;
  if (group) days.push(bangkokDay(Date.parse(group.ts)));
  return days.length ? days.sort().pop() : null;
}

/**
 * Пометки к фото возврата: [{ same: { kind, at } } | { old: 'YYYY-MM-DD' } | null] по порядку.
 * buffers(i) — сжатое фото i (читается только когда нужно)
 */
export function returnPhotoFlags(vehicle, photos, buffers, now = Date.now()) {
  if (!vehicle?.id) return photos.map(() => null);
  const issued = lastIssueDay(vehicle);
  return photos.map((p, i) => {
    const same = sameAsEarlier(vehicle, p, () => buffers(i), now);
    if (same) return { same };
    if (issued && p?.shot && bangkokDay(Date.parse(p.shot)) < issued) return { old: bangkokDay(Date.parse(p.shot)) };
    return null;
  });
}
