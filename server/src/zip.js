/**
 * Архив zip без сторонних библиотек: чтение (выгрузки Excel, восстановление из копии) и запись (Excel и
 * «Скачать всё» — backup.js). Файл Excel (.xlsx) — тоже zip.
 */
import fs from 'node:fs';
import zlib from 'node:zlib';

const MAX_ENTRY_BYTES = 60 * 1024 * 1024;
const MAX_BASE_BYTES = 1024 * 1024 * 1024;

/** Файлы zip-архива: имя → содержимое (Buffer); error — чем отвечать, если это не архив */
export function unzip(buffer, error = 'not_zip', maxEntry = MAX_ENTRY_BYTES) {
  // Конец центрального каталога: подпись 0x06054b50 в последних 64 КБ
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65558); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error(error);
  const count = buffer.readUInt16LE(eocd + 10);
  let p = buffer.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let n = 0; n < count; n++) {
    if (buffer.readUInt32LE(p) !== 0x02014b50) throw new Error(error);
    const method = buffer.readUInt16LE(p + 10);
    const compSize = buffer.readUInt32LE(p + 20);
    const size = buffer.readUInt32LE(p + 24);
    const nameLen = buffer.readUInt16LE(p + 28);
    const extraLen = buffer.readUInt16LE(p + 30);
    const commentLen = buffer.readUInt16LE(p + 32);
    const local = buffer.readUInt32LE(p + 42);
    const name = buffer.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (size > maxEntry) throw new Error('too_big');
    const lNameLen = buffer.readUInt16LE(local + 26);
    const lExtraLen = buffer.readUInt16LE(local + 28);
    const start = local + 30 + lNameLen + lExtraLen;
    const raw = buffer.subarray(start, start + compSize);
    files.set(name, () => (method === 0 ? raw : zlib.inflateRawSync(raw)));
  }
  return files;
}
export const unzipBase = (buffer) => unzip(buffer, 'not_zip', MAX_BASE_BYTES);

/** Время файла для zip (время Пхукета) */
function dosTime(ms) {
  const d = new Date(ms + 7 * 3600000);
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
    date: ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate()
  };
}

/**
 * Файлы архива: { name, data } — содержимое, { name, data, pack: true } — ещё и сжать, { name, file, size } — с диска
 * как есть (фото уже сжаты). Размер архива известен заранее, содержимое читается по одному файлу.
 */
function header(e, central) {
  const name = Buffer.from(e.name, 'utf8');
  const b = Buffer.alloc((central ? 46 : 30) + name.length);
  let p = b.writeUInt32LE(central ? 0x02014b50 : 0x04034b50, 0);
  if (central) p = b.writeUInt16LE(20, p);
  p = b.writeUInt16LE(20, p);
  p = b.writeUInt16LE(0x0800, p); // имена в UTF-8
  p = b.writeUInt16LE(e.method, p);
  p = b.writeUInt16LE(e.time, p);
  p = b.writeUInt16LE(e.date, p);
  p = b.writeUInt32LE(e.crc, p);
  p = b.writeUInt32LE(e.packed, p);
  p = b.writeUInt32LE(e.size, p);
  b.writeUInt16LE(name.length, p);
  if (central) b.writeUInt32LE(e.offset, 42);
  name.copy(b, central ? 46 : 30);
  return b;
}

function prepare(entries, now) {
  const stamp = dosTime(now);
  return entries.map((e) => {
    if (e.file) return { name: e.name, file: e.file, size: e.size, packed: e.size, method: 0, ...stamp };
    const body = e.pack ? zlib.deflateRawSync(e.data) : e.data;
    return { name: e.name, body, crc: zlib.crc32(e.data), size: e.data.length, packed: body.length, method: e.pack ? 8 : 0, ...stamp };
  });
}

/** Архив по частям: { size, parts() } — size байт, parts — асинхронный перебор кусков */
export function zipParts(entries, now = Date.now()) {
  const list = prepare(entries, now);
  const size = list.reduce((sum, e) => sum + 76 + 2 * Buffer.byteLength(e.name) + e.packed, 22);
  if (size > 0xfff00000 || list.length > 65000) throw new Error('too_big');
  async function* parts() {
    let offset = 0;
    for (const e of list) {
      let body = e.body;
      if (e.file) {
        body = await fs.promises.readFile(e.file);
        // Размер архива уже объявлен: файл, изменившийся за эти секунды, испортил бы его
        if (body.length !== e.size) throw new Error(`file_changed: ${e.name}`);
        e.crc = zlib.crc32(body);
      }
      e.offset = offset;
      const head = header(e, false);
      yield head;
      if (body.length) yield body;
      offset += head.length + body.length;
    }
    const central = Buffer.concat(list.map((e) => header(e, true)));
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(list.length, 8);
    end.writeUInt16LE(list.length, 10);
    end.writeUInt32LE(central.length, 12);
    end.writeUInt32LE(offset, 16);
    yield Buffer.concat([central, end]);
  }
  return { size, parts };
}

/** Небольшой архив целиком в памяти (Excel): entries — { name, data } */
export async function zipBuffer(entries, now = Date.now()) {
  const out = [];
  for await (const part of zipParts(entries.map((e) => ({ ...e, pack: true })), now).parts()) out.push(part);
  return Buffer.concat(out);
}
