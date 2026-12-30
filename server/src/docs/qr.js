/**
 * QR-код для PDF (памятка в договоре): та же библиотека qrcode-generator, что в портале
 * (web/staff/qrcode.js, лицензия MIT) — без новых зависимостей. Результат — <svg>.
 *
 * Папка web в контейнере лежит отдельно от сервера (SITE_DIR), поэтому путь — только от неё: путь от этого файла
 * работал у разработчика, а на сервере файла там нет, и код молча пропадал. Стережёт test/imagePaths.test.js.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

let lib = null;
function qrcode() {
  if (lib) return lib;
  const src = fs.readFileSync(path.join(config.site.dir, '..', 'staff', 'qrcode.js'), 'utf8');
  const mod = { exports: {} };
  new Function('module', 'exports', 'define', src)(mod, mod.exports, undefined);
  lib = mod.exports;
  return lib;
}

/** Текст → SVG (масштабируется по размеру блока); '' — если не вышло */
export function qrSvg(text) {
  try {
    const qr = qrcode()(0, 'M');
    qr.addData(String(text));
    qr.make();
    return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  } catch (err) {
    console.error(`QR failed: ${err.message}`);
    return '';
  }
}
