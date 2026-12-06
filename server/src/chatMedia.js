/**
 * ============================================================================
 * Фото в переписке с клиентами (вкладка «Боты», чат в заявке)
 * ============================================================================
 * Фото клиента (WhatsApp, Telegram), фото техники от бота и фото менеджера
 * сохраняем файлом в DATA_DIR/chat-media — в переписке они видны миниатюрой,
 * по нажатию — крупно. Имя файла — по содержимому: одно и то же фото (бот
 * показывает модель многим клиентам) хранится один раз. Файлы старше
 * полугода удаляются (в переписке тогда — «фото больше не хранится»).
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
