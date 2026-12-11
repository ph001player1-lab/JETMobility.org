/**
 * QR-код для PDF (памятка в договоре): та же библиотека qrcode-generator, что в портале
 * (web/staff/qrcode.js, лицензия MIT) — без новых зависимостей. Результат — <svg>.
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

let lib = null;
function qrcode() {
  if (lib) return lib;
  const src = fs.readFileSync(fileURLToPath(new URL('../../../web/staff/qrcode.js', import.meta.url)), 'utf8');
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
