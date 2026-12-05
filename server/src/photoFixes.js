/**
 * Исправленные копии загруженных фото моделей.
 *
 * Редактор фото в портале убирал белый фон только снаружи — заливкой от краёв
 * картинки. Белые места, со всех сторон окружённые техникой (между спицами,
 * у руля, в раме), оставались. Очищенные копии таких фото лежат в репозитории:
 *   web/site/img/models/<имя загруженного файла>-clean.webp
 * для /uploads/models/<имя загруженного файла>.webp.
 *
 * При запуске сервер ставит модели очищенную копию — только если у неё всё ещё
 * то самое старое фото. Фото, загруженное позже, не трогаем. Новый адрес
 * (/img/…) — ещё и затем, чтобы браузеры не показали старое фото из кэша:
 * загрузки кэшируются на год.
 */

import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import * as db from './db.js';
import { catalogMap, setCatalogFields } from './fleetStore.js';

const SUFFIX = '-clean.webp';

/** Имена загруженных файлов, для которых есть очищенная копия */
function cleanCopies() {
  try {
    return new Set(fs.readdirSync(path.join(config.site.dir, 'img', 'models'))
      .filter((f) => f.endsWith(SUFFIX))
      .map((f) => f.slice(0, -SUFFIX.length)));
  } catch {
    return new Set();
  }
}

/** Заменить старые фото очищенными копиями; вернёт число заменённых */
export function applyPhotoFixes() {
  const copies = cleanCopies();
  if (!copies.size) return 0;
  let fixed = 0;
  for (const [model, entry] of catalogMap()) {
    const m = /^\/?uploads\/models\/([a-z0-9-]+)\.(webp|png)$/.exec(String(entry.photo || '').trim());
    if (!m || !copies.has(m[1])) continue;
    const photo = `img/models/${m[1]}${SUFFIX}`;
    for (const c of setCatalogFields(model, { photo }) || []) {
      db.logCatalogChange({ model, field: c.field, oldValue: c.oldValue, newValue: c.newValue, email: 'system', name: 'Очистка фона на фото' });
      fixed += 1;
    }
  }
  if (fixed) console.log(`Photo fixes: ${fixed} model photo(s) replaced with cleaned copies`);
  return fixed;
}
