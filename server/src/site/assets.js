/** Адрес файла сайта с меткой версии: site.js?v=<хеш> — после обновления браузер сразу берёт новый файл */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';

const assetVersions = new Map();
export function assetUrl(name) {
  const file = path.join(config.site.dir, name);
  try {
    const { mtimeMs } = fs.statSync(file);
    let known = assetVersions.get(name);
    if (!known || known.mtimeMs !== mtimeMs) {
      known = { mtimeMs, hash: crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex').slice(0, 10) };
      assetVersions.set(name, known);
    }
    return `/${name}?v=${known.hash}`;
  } catch {
    return `/${name}`;
  }
}

/** Версия табло (/tv): поменялись его скрипты или стиль — телевизор обновит страницу сам, без пульта */
export const tvVersion = () => `${assetUrl('tv.js')}|${assetUrl('tvplay.js')}|${assetUrl('tv.css')}`;
