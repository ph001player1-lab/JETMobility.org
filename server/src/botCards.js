/**
 * Фото техники для клиентского бота (WhatsApp, Telegram).
 *
 * Главное фото модели на сайте — вырезанная картинка (WebP на прозрачном фоне),
 * а мессенджерам нужен JPEG. Карточку рисует тот же Chromium, что печатает PDF
 * (docs/pdf.js): модель на тёмном фоне в цветах сайта, вверху JET MOBILITY,
 * внизу название. Готовые карточки лежат в uploads/botcards и рисуются заново,
 * только если фото модели поменяли.
 *
 * Обычное фото (JPEG) отправляем как есть. Нет Chromium или фото — null:
 * бот пишет вариант текстом.
 */

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from './config.js';
import { chromiumPath } from './docs/pdf.js';
import { slugify } from './site/urls.js';

const CARD_VERSION = 'v1';
const W = 1080;
const H = 810;
const TIMEOUT_MS = 25000;
const MAX_FILE = 8 * 1024 * 1024;
const memory = new Map();

const isJpeg = (file) => /\.jpe?g$/i.test(file);
const MIME = { '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' };

/** Файл на сервере для адреса фото с сайта ('/img/…', '/uploads/…'); внешние адреса — null */
function fileOf(url) {
  const v = String(url || '');
  if (v.includes('..')) return null;
  if (v.startsWith('/img/')) return path.join(config.site.dir, v.slice(1));
  if (v.startsWith('/uploads/')) return path.join(config.site.uploadsDir, v.slice('/uploads/'.length));
  return null;
}

function readable(file) {
  try {
    const st = fs.statSync(file);
    return st.isFile() && st.size > 0 && st.size <= MAX_FILE ? st : null;
  } catch {
    return null;
  }
}

/** Модель из каталога сайта: главное фото и галерея (адреса) */
async function catalogEntry(model) {
  // Каталог сайта — динамический импорт: publicApi тянет за собой половину сервера
  const { getCatalog } = await import('./publicApi.js');
  const data = await getCatalog();
  const low = String(model || '').trim().toLowerCase();
  return (data.models || []).find((m) => m.model.toLowerCase() === low) || null;
}

/** Страница, которая рисует карточку на canvas и кладёт JPEG (data URL) в <pre id="out"> */
function cardHtml(dataUrl, title) {
  return `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#0d0f12">
<canvas id="c" width="${W}" height="${H}"></canvas><pre id="out"></pre>
<script>
const img = new Image();
img.onload = () => {
  const c = document.getElementById('c'), x = c.getContext('2d');
  const g = x.createRadialGradient(${W / 2}, ${H * 0.58}, 40, ${W / 2}, ${H * 0.58}, ${W * 0.68});
  g.addColorStop(0, '#3d2412'); g.addColorStop(0.55, '#1b120c'); g.addColorStop(1, '#0d0f12');
  x.fillStyle = g; x.fillRect(0, 0, ${W}, ${H});
  // Тень под техникой
  const s = x.createRadialGradient(${W / 2}, ${H * 0.8}, 10, ${W / 2}, ${H * 0.8}, ${W * 0.36});
  s.addColorStop(0, 'rgba(0,0,0,.55)'); s.addColorStop(1, 'rgba(0,0,0,0)');
  x.save(); x.translate(0, ${H * 0.8}); x.scale(1, 0.16); x.fillStyle = s; x.fillRect(0, -${H * 3}, ${W}, ${H * 6}); x.restore();
  const k = Math.min(${W * 0.84} / img.width, ${H * 0.62} / img.height);
  const w = img.width * k, h = img.height * k;
  x.drawImage(img, (${W} - w) / 2, ${H * 0.8} - h + ${H * 0.02}, w, h);
  // JET MOBILITY и название модели
  x.fillStyle = '#ff7a00'; x.fillRect(56, 58, 46, 6);
  x.fillStyle = '#ffffff'; x.font = 'bold 30px "DejaVu Sans", Arial, sans-serif'; x.textBaseline = 'top';
  x.fillText('JET MOBILITY', 56, 76);
  x.fillStyle = 'rgba(255,255,255,.62)'; x.font = '22px "DejaVu Sans", Arial, sans-serif';
  x.fillText('Phuket', 56, 114);
  x.fillStyle = '#ffffff'; x.font = 'bold 44px "DejaVu Sans", Arial, sans-serif'; x.textBaseline = 'alphabetic';
  let t = ${JSON.stringify(String(title || ''))};
  while (t.length > 4 && x.measureText(t).width > ${W - 112}) t = t.slice(0, -2);
  x.fillText(t, 56, ${H - 52});
  document.getElementById('out').textContent = c.toDataURL('image/jpeg', 0.88);
};
img.onerror = () => { document.getElementById('out').textContent = 'ERR'; };
img.src = ${JSON.stringify(dataUrl)};
</script></body></html>`;
}

let queue = Promise.resolve();

/** Нарисовать карточку в Chromium (по одной за раз) → Buffer JPEG или null */
function render(dataUrl, title) {
  const run = queue.then(() => renderNow(dataUrl, title));
  queue = run.catch(() => {});
  return run;
}

async function renderNow(dataUrl, title) {
  const bin = chromiumPath();
  if (!bin) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokon-card-'));
  const src = path.join(dir, 'card.html');
  fs.writeFileSync(src, cardHtml(dataUrl, title));
  try {
    const dom = await new Promise((resolve, reject) => {
      const child = spawn(bin, [
        '--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--disable-extensions',
        '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-sync',
        '--proxy-server=socks5://127.0.0.1:9', '--virtual-time-budget=6000',
        `--user-data-dir=${path.join(dir, 'profile')}`, '--dump-dom', `file://${src}`
      ], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HOME: dir } });
      let out = '';
      child.stdout.on('data', (chunk) => { out += chunk; });
      child.stderr.on('data', () => {});
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('card_timeout')); }, TIMEOUT_MS);
      child.on('error', (err) => { clearTimeout(timer); reject(err); });
      child.on('exit', () => { clearTimeout(timer); resolve(out); });
    });
    const m = /data:image\/jpeg;base64,([A-Za-z0-9+/=]+)/.exec(dom);
    return m ? Buffer.from(m[1], 'base64') : null;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Карточка готова на диске? Иначе — нарисовать и сохранить */
async function cardFor(model, url, file, st) {
  const hash = crypto.createHash('sha1').update(`${CARD_VERSION}|${url}|${st.size}|${st.mtimeMs}|${model}`).digest('hex').slice(0, 12);
  const name = `${slugify(model) || 'model'}-${hash}.jpg`;
  const dir = path.join(config.site.uploadsDir, 'botcards');
  const cached = path.join(dir, name);
  if (memory.has(name)) return memory.get(name);
  if (readable(cached)) return fs.readFileSync(cached);
  const mime = MIME[path.extname(file).toLowerCase()] || 'image/webp';
  const jpeg = await render(`data:${mime};base64,${fs.readFileSync(file).toString('base64')}`, model);
  if (!jpeg || jpeg.length < 2000) return null;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(cached, jpeg);
  } catch (err) {
    console.error('Bot card not saved:', err.message);
    memory.set(name, jpeg);
    if (memory.size > 100) memory.delete(memory.keys().next().value);
  }
  return jpeg;
}

/** Фото модели для чата: JPEG (Buffer) или null — тогда вариант текстом */
export async function modelPhoto(model) {
  try {
    const entry = await catalogEntry(model);
    if (!entry?.photo) return null;
    const file = fileOf(entry.photo);
    const st = file && readable(file);
    if (!st) return null;
    if (isJpeg(file)) return fs.readFileSync(file);
    return await cardFor(entry.model, entry.photo, file, st);
  } catch (err) {
    console.error(`Bot photo for ${model} failed:`, err.message);
    return null;
  }
}

/** Ещё фото модели (галерея сайта, только JPEG), без главного — до n штук */
export async function moreModelPhotos(model, n = 3) {
  try {
    const entry = await catalogEntry(model);
    if (!entry) return [];
    const out = [];
    for (const g of entry.gallery || []) {
      if (out.length >= n) break;
      if (g.src === entry.photo) continue;
      const file = fileOf(g.src);
      if (file && isJpeg(file) && readable(file)) out.push(fs.readFileSync(file));
    }
    return out;
  } catch (err) {
    console.error(`Bot gallery for ${model} failed:`, err.message);
    return [];
  }
}

/** Описание модели для ИИ (подобрать и коротко объяснить, почему подходит) и залог из каталога */
export async function modelInfo(model) {
  try {
    const entry = await catalogEntry(model);
    if (!entry) return null;
    return { description: String(entry.descriptions?.en || entry.description || '').replace(/\s+/g, ' ').slice(0, 220), deposit: entry.deposit || null, photo: Boolean(entry.photo) };
  } catch {
    return null;
  }
}
