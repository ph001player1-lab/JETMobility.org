/**
 * Ролик, музыка и фото для телевизора в офисе (/tv). Готовит их сервис tv/ (папка /tv-media), здесь — только раздача.
 *
 * Трафик сервера ограничен, поэтому (решение владельца 31.12.2026):
 *   — потока нет: файл отдаётся целиком, один раз, телевизор крутит его из своей памяти. Кусками не отдаём;
 *   — в сутки уходит не больше DAY_BYTES, сколько бы экранов ни смотрело: дальше ролик и музыка — завтра,
 *     а телевизор показывает табло и фото;
 *   — с одного адреса — не чаще нескольких файлов в минуту: страница открытая.
 */
import fs from 'node:fs';
import path from 'node:path';
import * as db from './db.js';
import { config } from './config.js';
import { HttpError, clientIp, rateLimiter, sendJson } from './http.js';
import { bangkokDay } from './util.js';

export const DAY_BYTES = 1e9;
/** Из них фото: ролик и музыка этот запас не занимают, поэтому без картинки телевизор не останется */
const PHOTO_BYTES = 5e7;
const SENT_KEY = 'tv.sent';
const TYPES = { '.mp4': 'video/mp4', '.mp3': 'audio/mpeg', '.jpg': 'image/jpeg' };
/** Такие имена даёт tv/make.js: версия внутри имени, поэтому браузер может хранить файл сколько угодно */
const NAME = /^(?:video-[0-9a-f]{8}\.mp4|music-[a-z]{2,10}-[0-9a-f]{8}\.mp3|photo-[0-9a-f]{8}-\d{2}\.jpg)$/;

const url = (file) => `/api/public/tv/file?f=${encodeURIComponent(file)}`;

/** Что готово: null — сервис tv ещё собирает или выключен (тогда на телевизоре обычное табло) */
export function tvList(dir = config.site.tvMediaDir) {
  let list;
  try { list = JSON.parse(fs.readFileSync(path.join(dir, 'list.json'), 'utf8')); } catch { return null; }
  const has = (f) => typeof f === 'string' && NAME.test(f) && fs.existsSync(path.join(dir, f));
  const item = (x) => ({ url: url(x.file), size: Number(x.size) || 0, sec: Number(x.sec) || 0 });
  return {
    v: String(list.v || ''), done: list.done === true, credit: 'Kevin MacLeod · incompetech.com · CC BY 4.0',
    video: has(list.video?.file) ? item(list.video) : null,
    music: (list.music || []).filter((m) => has(m.file)).map((m) => ({ key: String(m.key), ...item(m), tracks: (m.tracks || []).map((t) => ({ at: Number(t.at) || 0, title: String(t.title) })) })),
    photos: (list.photos || []).filter(has).map(url)
  };
}

/* ------------------------------------------------------------ Дневной потолок */

function sentToday(day) {
  try { const s = JSON.parse(db.getSetting(SENT_KEY) || '{}'); return s.day === day ? Number(s.bytes) || 0 : 0; } catch { return 0; }
}
function addSent(day, bytes) { db.setSetting(SENT_KEY, JSON.stringify({ day, bytes: Math.max(0, sentToday(day) + bytes) })); }
/** Сколько ещё можно отдать сегодня */
export const leftToday = (now = Date.now()) => Math.max(0, DAY_BYTES - sentToday(bangkokDay(now)));

/* ------------------------------------------------------------ GET /api/public/tv и /api/public/tv/file?f=… */

const listLimiter = rateLimiter(60 * 1000, 60);
const fileLimiter = rateLimiter(60 * 1000, 80);

export async function tvListRoute(req, res) {
  if (!listLimiter.hit(clientIp(req))) throw new HttpError(429, 'too_many_requests');
  sendJson(res, 200, tvList() || { v: '', done: false, video: null, music: [], photos: [] }, { 'X-Robots-Tag': 'noindex, nofollow' });
}

export async function tvFileRoute(req, res) {
  if (!fileLimiter.hit(clientIp(req))) throw new HttpError(429, 'too_many_requests');
  const name = new URL(req.url, 'http://localhost').searchParams.get('f') || '';
  if (!NAME.test(name)) throw new HttpError(404, 'not_found');
  const file = path.join(config.site.tvMediaDir, name);
  let size;
  try { size = fs.statSync(file).size; } catch { throw new HttpError(404, 'not_found'); }
  const day = bangkokDay(Date.now());
  // Место занимаем сразу на весь файл: десять одновременных запросов потолок не пробьют
  if (size > DAY_BYTES - (name.startsWith('photo-') ? 0 : PHOTO_BYTES) - sentToday(day)) {
    res.setHeader('Retry-After', '3600');
    throw new HttpError(429, 'daily_limit');
  }
  addSent(day, size);
  res.writeHead(200, {
    'Content-Type': TYPES[path.extname(name)], 'Content-Length': size, 'Accept-Ranges': 'none',
    'Cache-Control': 'public, max-age=31536000, immutable', 'X-Robots-Tag': 'noindex, nofollow', 'X-Content-Type-Options': 'nosniff'
  });
  let sent = 0;
  const stream = fs.createReadStream(file);
  stream.on('data', (chunk) => { sent += chunk.length; });
  // Телевизор выключили посреди загрузки — неотданное возвращаем
  res.on('close', () => { stream.destroy(); if (sent < size) addSent(day, sent - size); });
  stream.on('error', (err) => { console.error(`TV file ${name} failed:`, err.message); res.destroy(); });
  stream.pipe(res);
}
