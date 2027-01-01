/**
 * ============================================================================
 * Ссылка на файл на 10 минут — чтобы файл открывался вне портала
 * ============================================================================
 * На телефоне портал установлен как приложение. «PDF», чек расхода, файл отчёта
 * бухгалтера, фото из журнала группы, вложение Помощника, скриншот в «Ошибках»,
 * файл, отправленный клиенту из переписки, отчёт инвесторов в Excel,
 * открываются в новом окне — а это уже обычный
 * браузер телефона, и входа в портал там нет (сервер отвечал «not_signed_in»).
 *
 * Поэтому портал сначала просит ссылку: сервер запоминает, кто просит и какой файл,
 * и 10 минут отдаёт этот файл по ссылке без входа. Права те же: файл отдаёт тот же
 * обработчик от имени того же сотрудника (доступ отозвали — ссылка не сработает).
 * Ссылки живут только в памяти: перезапуск сервера их забывает — это не страшно,
 * портал попросит новую при следующем нажатии.
 * ============================================================================
 */

import crypto from 'node:crypto';

/** Что можно открыть по такой ссылке (путь после /api/staff) */
export const FILE_PATHS = ['/docs/pdf', '/expenses/photo', '/finance/recon/file', '/journal/media', '/assistant/file', '/tickets/shot', '/bots/file', '/finance/investors/excel', '/finance/investors/closing', '/pult/contracts'];
const PARAMS = ['id', 'download'];
export const LINK_TTL_MS = 10 * 60 * 1000;
const MAX_LINKS = 5000;

const links = new Map(); // ссылка → { email, path, query, exp }

function sweep(now) {
  for (const [token, link] of links) if (link.exp <= now) links.delete(token);
  // Защита от переполнения: самые старые уходят первыми (Map хранит порядок добавления)
  while (links.size >= MAX_LINKS) links.delete(links.keys().next().value);
}

/** Путь файла как его пишет портал («/docs/pdf?id=5») → { path, query } или null, если такой файл так не открыть */
export function parseFilePath(raw) {
  let url;
  try {
    url = new URL(`/api/staff${String(raw || '').slice(0, 300)}`, 'http://portal');
  } catch {
    return null;
  }
  const path = url.pathname.replace(/^\/api\/staff/, '');
  if (!FILE_PATHS.includes(path) || !url.searchParams.get('id')) return null;
  const query = new URLSearchParams();
  for (const key of PARAMS) {
    const value = url.searchParams.get(key);
    if (value && /^[\w.-]{1,64}$/.test(value)) query.set(key, value);
  }
  if (!query.get('id')) return null;
  return { path, query: query.toString() };
}

/** Новая ссылка: { url, expiresAt } или null — такой файл по ссылке не открывается */
export function makeFileLink(email, raw, now = Date.now()) {
  const file = parseFilePath(raw);
  if (!file || !email) return null;
  sweep(now);
  const token = crypto.randomBytes(24).toString('base64url');
  const exp = now + LINK_TTL_MS;
  links.set(token, { email: String(email), ...file, exp });
  return { url: `/api/staff/file?t=${token}`, expiresAt: new Date(exp).toISOString() };
}

/** Ссылка ещё действует: { email, path, query } или null. Внутри 10 минут работает несколько раз (телефон может скачать файл повторно) */
export function fileLinkOf(token, now = Date.now()) {
  const link = links.get(String(token || ''));
  if (!link) return null;
  if (link.exp <= now) {
    links.delete(String(token));
    return null;
  }
  return { email: link.email, path: link.path, query: link.query };
}

/** Страница вместо файла: ссылка устарела или доступа больше нет (видит человек в браузере телефона) */
export function expiredPage() {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>JET Mobility</title>
<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;padding:24px;color:#1b1f24;background:#f6f7f9}p{max-width:520px}</style></head><body>
<p>⏱ Ссылка устарела. Вернитесь в портал и нажмите кнопку ещё раз.</p>
<p>⏱ This link has expired. Go back to the portal and tap the button again.</p>
<p>⏱ ลิงก์หมดอายุแล้ว กลับไปที่พอร์ทัลแล้วกดปุ่มอีกครั้ง</p>
</body></html>`;
}

/** Для тестов: забыть все ссылки */
export function _resetFileLinks() {
  links.clear();
}
