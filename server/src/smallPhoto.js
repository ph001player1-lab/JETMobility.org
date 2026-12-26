/**
 * Маленькие копии фото из рабочей группы (решение владельца 26.12): «Журнал группы» и Аналитик показывают плитки
 * 84 px, а само фото — в среднем 450 КБ; полсотни таких за раз на медленном интернете держали портал и зажигали «ОТКЛИК».
 * Копия делается при первом показе и лежит рядом с фото (имя-s.jpg); по нажатию открывается само фото.
 * Не вышло (нет библиотеки, битый файл) — отдаём само фото, как раньше.
 */

import fs from 'node:fs';

const SIDE = 480;
const QUALITY = 70;
// Не больше двух сразу: процессор нужен боту и порталу
const AT_ONCE = 2;

let lib;
const busy = new Map();
const broken = new Set();
const queue = [];
let running = 0;

async function sharpLib() {
  if (lib === undefined) {
    try {
      lib = (await import('sharp')).default;
      lib.concurrency(1);
      lib.cache(false);
    } catch (err) {
      lib = null;
      console.warn(`Small photos are off, full ones are shown: ${err.message.split('\n')[0]}`);
    }
  }
  return lib;
}

/** Где лежит маленькая копия: name.jpg → name-s.jpg */
export const smallPath = (file) => `${file.replace(/\.\w+$/, '')}-s.jpg`;

const turn = () => new Promise((go) => { if (running < AT_ONCE) { running++; go(); } else queue.push(go); });
const done = () => { const next = queue.shift(); if (next) next(); else running--; };

async function make(file, out) {
  await turn();
  const tmp = `${out}.${process.pid}.tmp`;
  try {
    const sharp = await sharpLib();
    if (!sharp) return file;
    // rotate() — повернуть по метке телефона; остальные метки (место съёмки) в копию не попадают
    await sharp(file).rotate().resize(SIDE, SIDE, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: QUALITY }).toFile(tmp);
    // Пока готовили, само фото удалили по сроку хранения — копию не оставляем
    if (!fs.existsSync(file)) { fs.rmSync(tmp, { force: true }); return file; }
    fs.renameSync(tmp, out);
    return out;
  } catch (err) {
    broken.add(file);
    fs.rmSync(tmp, { force: true });
    console.warn(`Small photo failed: ${err.message}`);
    return file;
  } finally {
    done();
  }
}

/** Путь маленькой копии (сделать, если ещё нет); не получилось — путь самого фото */
export async function smallPhoto(file) {
  const out = smallPath(file);
  if (fs.existsSync(out)) return out;
  if (lib === null || broken.has(file)) return file;
  if (!busy.has(file)) busy.set(file, make(file, out).finally(() => busy.delete(file)));
  return busy.get(file);
}
