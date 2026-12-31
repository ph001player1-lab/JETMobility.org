/**
 * HTML → PDF через Chromium из командной строки (--print-to-pdf), без
 * сторонних npm-пакетов. На сервере Chromium ставится в образ бота
 * (server/Dockerfile), путь можно задать в CHROMIUM_PATH. Документы печатаются
 * по одному; временные файлы (в них личные данные клиента) сразу удаляются.
 * Всё нужное (шрифты, логотип, фото, подписи) уже встроено в HTML — сеть
 * Chromium не нужна, её отключаем (JavaScript не выключаем — без него Chromium не печатает).
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CANDIDATES = [process.env.CHROMIUM_PATH, '/usr/bin/chromium-browser', '/usr/bin/chromium'].filter(Boolean);
// Chromium изредка зависает на старте: обычно документ готов за пару секунд. Ждём недолго,
// останавливаем и запускаем заново с чистым профилем — человек получает договор, а не ошибку.
const WAITS_MS = [20000, 45000];

export class PdfError extends Error {
  constructor(code) { super(code); this.code = code; }
}

export function chromiumPath() {
  return CANDIDATES.find((p) => {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }) || null;
}

let queue = Promise.resolve();

/**
 * Chromium запускаем строго по одному: документы (PDF) и карточки бота — общая очередь.
 * Каждый запуск — несколько сотен МБ памяти; два-три сразу могли бы её исчерпать.
 */
export function inChromium(task) {
  const run = queue.then(task);
  queue = run.catch(() => {});
  return run;
}

/** HTML страницы A4 → Buffer с PDF (по одному документу за раз); waits — сколько ждать каждый запуск */
export function htmlToPdf(html, waits = WAITS_MS) {
  return inChromium(async () => {
    for (let i = 0; ; i++) {
      try {
        return await print(html, waits[i]);
      } catch (err) {
        if (err.code !== 'pdf_timeout' || i + 1 >= waits.length) throw err;
        console.error(`PDF: Chromium did not answer in ${waits[i]} ms, starting it again`);
      }
    }
  });
}

/** Файл PDF записан до конца: Chromium мог напечатать документ и зависнуть уже на выходе */
function complete(file) {
  try {
    return fs.readFileSync(file).subarray(-1024).includes('%%EOF');
  } catch {
    return false;
  }
}

async function print(html, waitMs) {
  const bin = chromiumPath();
  if (!bin) throw new PdfError('pdf_unavailable');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokon-pdf-'));
  const src = path.join(dir, 'doc.html');
  const out = path.join(dir, 'doc.pdf');
  fs.writeFileSync(src, html);
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(bin, [
        '--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--disable-extensions',
        '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-sync',
        '--proxy-server=socks5://127.0.0.1:9',
        '--no-pdf-header-footer', '--print-to-pdf-no-header',
        `--user-data-dir=${path.join(dir, 'profile')}`, `--print-to-pdf=${out}`, `file://${src}`
      ], { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, HOME: dir } });
      let stderr = '';
      child.stderr.on('data', (chunk) => { if (stderr.length < 8000) stderr += chunk; });
      const timer = setTimeout(() => { child.kill('SIGKILL'); if (complete(out)) resolve(); else reject(new PdfError('pdf_timeout')); }, waitMs);
      child.on('error', (err) => { clearTimeout(timer); reject(err); });
      child.on('exit', (code) => {
        clearTimeout(timer);
        if (fs.existsSync(out) && fs.statSync(out).size > 0) resolve();
        else reject(new Error(`chromium exit ${code}: ${stderr.slice(-600)}`));
      });
    });
    return fs.readFileSync(out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
