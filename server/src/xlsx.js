/**
 * Минимальное чтение файлов Excel (.xlsx) без сторонних библиотек: файл — это
 * zip-архив с XML. Достаём первый лист и общие строки, возвращаем строки
 * таблицы как массивы значений (текст или число). Формулы не считаем — берём
 * сохранённые в файле значения. Для выгрузок WS (Касса) этого достаточно.
 */

import zlib from 'node:zlib';

const MAX_ENTRY_BYTES = 60 * 1024 * 1024;

/** Файлы zip-архива: имя → содержимое (Buffer) */
function unzip(buffer) {
  // Конец центрального каталога: подпись 0x06054b50 в последних 64 КБ
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65558); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not_xlsx');
  const count = buffer.readUInt16LE(eocd + 10);
  let p = buffer.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let n = 0; n < count; n++) {
    if (buffer.readUInt32LE(p) !== 0x02014b50) throw new Error('not_xlsx');
    const method = buffer.readUInt16LE(p + 10);
    const compSize = buffer.readUInt32LE(p + 20);
    const size = buffer.readUInt32LE(p + 24);
    const nameLen = buffer.readUInt16LE(p + 28);
    const extraLen = buffer.readUInt16LE(p + 30);
    const commentLen = buffer.readUInt16LE(p + 32);
    const local = buffer.readUInt32LE(p + 42);
    const name = buffer.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (size > MAX_ENTRY_BYTES) throw new Error('too_big');
    const lNameLen = buffer.readUInt16LE(local + 26);
    const lExtraLen = buffer.readUInt16LE(local + 28);
    const start = local + 30 + lNameLen + lExtraLen;
    const raw = buffer.subarray(start, start + compSize);
    files.set(name, () => (method === 0 ? raw : zlib.inflateRawSync(raw)));
  }
  return files;
}

const decode = (text) => text
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(Number(d)))
  .replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&amp;/g, '&');

/** Текст из <si>…</si> / <is>…</is>: все <t> подряд (в «богатом» тексте их несколько) */
const textOf = (xml) => [...xml.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => decode(m[1])).join('');

/** Номер колонки по адресу ячейки: A → 0, B → 1, AA → 26 */
function columnOf(ref) {
  let n = 0;
  for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** Строки листа: [[значение, …], …] (пустые ячейки — null); keepRows — номер строки как в Excel (пустые строки — []) */
function sheetRows(sheet, shared, keepRows) {
  const rows = [];
  for (const rowMatch of sheet.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>|<row\b([^>]*)\/>/g)) {
    const row = [];
    for (const c of (rowMatch[2] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1];
      const body = c[2] || '';
      const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
      const type = /\bt="([^"]+)"/.exec(attrs)?.[1];
      const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let value = null;
      if (type === 's') value = shared[Number(v)] ?? null;
      else if (type === 'inlineStr') value = textOf(body);
      else if (type === 'str' || type === 'e') value = v != null ? decode(v) : null;
      else if (type === 'b') value = v === '1';
      else if (v != null) value = Number(v);
      const col = ref ? columnOf(ref) : row.length;
      row[col] = value;
    }
    const cells = Array.from(row, (x) => (x === undefined ? null : x));
    const n = Number(/\br="(\d+)"/.exec(rowMatch[1] || rowMatch[3] || '')?.[1]);
    if (keepRows && n > 0 && n <= 100000) {
      while (rows.length < n - 1) rows.push([]);
      rows[n - 1] = cells;
    } else if (rowMatch[2] !== undefined) rows.push(cells);
  }
  return rows;
}

function openBook(buffer) {
  const files = unzip(buffer);
  const read = (name) => files.get(name)?.().toString('utf8') || null;
  const shared = [...(read('xl/sharedStrings.xml') || '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]));
  const workbook = read('xl/workbook.xml') || '';
  const rels = read('xl/_rels/workbook.xml.rels') || '';
  // Листы по порядку в книге: имя и файл
  const sheets = [...workbook.matchAll(/<sheet\b([^>]*)\/?>/g)].map((m) => {
    const id = /\br:id="([^"]+)"/.exec(m[1])?.[1];
    // Атрибуты связи — в любом порядке (Excel: Id, Type, Target; openpyxl и другие: Target раньше Id)
    const rel = id && [...rels.matchAll(/<Relationship\b([^>]*)>/g)].find((r) => new RegExp(`\\bId="${id}"`).test(r[1]))?.[1];
    const target = rel && /\bTarget="([^"]+)"/.exec(rel)?.[1];
    return { name: decode(/\bname="([^"]*)"/.exec(m[1])?.[1] || ''), path: target ? `xl/${target.replace(/^\/?xl\//, '')}` : null };
  });
  return { read, shared, sheets };
}

/** Строки первого листа: [[значение, …], …] (пустые ячейки — null) */
export function readFirstSheet(buffer) {
  const { read, shared, sheets } = openBook(buffer);
  const sheet = (sheets[0]?.path && read(sheets[0].path)) || read('xl/worksheets/sheet1.xml');
  if (!sheet) throw new Error('not_xlsx');
  return sheetRows(sheet, shared, false);
}

/** Все листы книги: [{ name, rows }]; строка rows[i] — строка i+1 в Excel (пустые строки сохраняются) */
export function readSheets(buffer) {
  const { read, shared, sheets } = openBook(buffer);
  const out = [];
  for (const s of sheets) {
    const xml = s.path && read(s.path);
    if (xml) out.push({ name: s.name, rows: sheetRows(xml, shared, true) });
  }
  if (!out.length) throw new Error('not_xlsx');
  return out;
}
