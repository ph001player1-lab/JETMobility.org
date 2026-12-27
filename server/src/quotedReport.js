/**
 * На какое сообщение ответили (решение владельца 27.12).
 *
 * Для WhatsApp альбом фото и текст отчёта — разные сообщения. Люди отвечают на альбом, а он пустой: «Correction» к отчёту
 * с 18 фото портал три раза принял за сообщение ни о чём. Поэтому ответ на альбом или на любое его фото — это ответ на
 * отчёт с этими фото.
 */
import * as db from './db.js';

let Q = null;
const q = () => Q || (Q = {
  msg: db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?'),
  // Подписи бывают у нескольких фото: отчёт о работе важнее простой подписи
  report: db.raw.prepare(`SELECT * FROM wa_messages WHERE album_id = ? AND TRIM(COALESCE(text, '')) != ''
    ORDER BY kind IN ('note', 'question', 'media'), repeat_of IS NOT NULL, ts LIMIT 1`)
});
const empty = (row) => !String(row?.text || '').trim();

/** Сообщение, на которое ответили; у альбома — отчёт с его фото. null — такого сообщения в портале нет */
export function quotedMessage(quotedId) {
  if (!quotedId) return null;
  const row = q().msg.get(String(quotedId)) || null;
  if (row && !empty(row)) return row;
  return q().report.get(row?.album_id || String(quotedId)) || row;
}

/** Альбом, к которому относится отчёт: ответ на него — тоже ответ на отчёт */
export const albumOf = (messageId) => (messageId ? q().msg.get(String(messageId))?.album_id || null : null);
