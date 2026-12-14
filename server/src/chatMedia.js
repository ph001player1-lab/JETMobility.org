/**
 * ============================================================================
 * Фото в переписке с клиентами (вкладка «Боты», чат в заявке)
 * ============================================================================
 * Фото клиента (WhatsApp, Telegram), фото техники от бота и фото менеджера
 * сохраняем файлом в DATA_DIR/chat-media — в переписке они видны миниатюрой,
 * по нажатию — крупно. Имя файла — по содержимому: одно и то же фото (бот
 * показывает модель многим клиентам) хранится один раз. Файлы старше
 * полугода удаляются (в переписке тогда — «фото больше не хранится»).
 * Файлы, которые менеджер отправил клиенту (PDF, Word, Excel, текст), лежат там же
 * ('doc:…'): в переписке их можно открыть. Тип файла проверяем по содержимому:
 * клиенту не уйдёт программа под видом документа.
 * ============================================================================
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';

const DIR = path.join(config.dataDir, 'chat-media');
const MAX_BYTES = 10 * 1024 * 1024;
const KEEP_MS = 180 * 86400000;
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };

/** Тип картинки по первым байтам (не верим подписи файла) */
export function imageMime(b) {
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x89 && b.toString('ascii', 1, 4) === 'PNG') return 'image/png';
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (b.toString('ascii', 0, 4) === 'GIF8') return 'image/gif';
  return null;
}

/** Сохранить фото; ответ — ссылка для bot_messages.media_ref ('file:…') или null (не картинка, слишком большое) */
export function saveChatImage(buffer) {
  try {
    if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > MAX_BYTES) return null;
    const type = imageMime(buffer);
    if (!type) return null;
    const name = `${crypto.createHash('sha1').update(buffer).digest('hex').slice(0, 32)}.${EXT[type]}`;
    fs.mkdirSync(DIR, { recursive: true });
    const file = path.join(DIR, name);
    if (fs.existsSync(file)) {
      // То же фото снова — срок хранения считаем заново
      const now = new Date();
      fs.utimesSync(file, now, now);
    } else {
      fs.writeFileSync(file, buffer);
    }
    cleanupSometimes();
    return `file:${name}`;
  } catch (err) {
    console.error('Chat photo not saved:', err.message);
    return null;
  }
}

/** Файл фото по ссылке из базы: { path, mime } или null */
export function chatImageFile(ref) {
  const m = /^file:([0-9a-f]{32})\.(jpg|png|webp|gif)$/.exec(String(ref || ''));
  if (!m) return null;
  const file = path.join(DIR, `${m[1]}.${m[2]}`);
  return fs.existsSync(file) ? { path: file, mime: MIME[m[2]] } : null;
}

/* ------------------------------------------------ Файлы для клиента */

export const MAX_FILE_BYTES = 16 * 1024 * 1024;
export const DOC_TYPES = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  txt: 'text/plain',
  csv: 'text/csv'
};
const OLE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

/** Имя файла для клиента: без пути и странных знаков, до 100 знаков, расширение — как было */
export function cleanFileName(name) {
  const base = String(name || '').split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f<>:"|?*]+/g, ' ').replace(/\s+/g, ' ').trim();
  const m = /^(.*?)(\.[A-Za-z0-9]{1,5})?$/.exec(base);
  const stem = (m[1] || 'file').slice(0, 90).trim() || 'file';
  return `${stem}${(m[2] || '').toLowerCase()}`;
}

/** Тип файла по расширению и содержимому: { ext, mime } или null (не наш тип или содержимое не совпало) */
export function docType(name, buffer) {
  const ext = /\.([a-z0-9]{1,5})$/i.exec(String(name || ''))?.[1]?.toLowerCase();
  if (!ext || !DOC_TYPES[ext] || !Buffer.isBuffer(buffer) || buffer.length < 4) return null;
  const ok = ext === 'pdf' ? buffer.toString('latin1', 0, 5) === '%PDF-'
    : ext === 'docx' || ext === 'xlsx' ? buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 3 && buffer[3] === 4
      : ext === 'doc' || ext === 'xls' ? buffer.length >= 8 && buffer.subarray(0, 8).equals(OLE)
        : !buffer.subarray(0, 8192).includes(0);
  return ok ? { ext, mime: DOC_TYPES[ext] } : null;
}

/** Сохранить файл, отправленный клиенту; ответ — ссылка для media_ref ('doc:…') или null */
export function saveChatFile(buffer, ext) {
  try {
    if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > MAX_FILE_BYTES || !DOC_TYPES[ext]) return null;
    const name = `${crypto.createHash('sha1').update(buffer).digest('hex').slice(0, 32)}.${ext}`;
    fs.mkdirSync(DIR, { recursive: true });
    const file = path.join(DIR, name);
    if (fs.existsSync(file)) {
      const now = new Date();
      fs.utimesSync(file, now, now);
    } else {
      fs.writeFileSync(file, buffer);
    }
    cleanupSometimes();
    return `doc:${name}`;
  } catch (err) {
    console.error('Chat file not saved:', err.message);
    return null;
  }
}

/** Файл по ссылке из базы: { path, mime, ext } или null */
export function chatFile(ref) {
  const m = /^doc:([0-9a-f]{32})\.([a-z0-9]{1,5})$/.exec(String(ref || ''));
  if (!m || !DOC_TYPES[m[2]]) return null;
  const file = path.join(DIR, `${m[1]}.${m[2]}`);
  return fs.existsSync(file) ? { path: file, mime: DOC_TYPES[m[2]], ext: m[2] } : null;
}

let lastCleanup = 0;
/** Раз в сутки: удалить фото старше полугода */
function cleanupSometimes() {
  const now = Date.now();
  if (now - lastCleanup < 86400000) return;
  lastCleanup = now;
  try {
    for (const name of fs.readdirSync(DIR)) {
      const file = path.join(DIR, name);
      if (now - fs.statSync(file).mtimeMs > KEEP_MS) fs.unlinkSync(file);
    }
  } catch (err) {
    console.error('Chat photos cleanup failed:', err.message);
  }
}
