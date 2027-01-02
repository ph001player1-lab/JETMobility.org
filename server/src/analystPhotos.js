/**
 * ============================================================================
 * 🔎 Аналитик ⑦ — фото рабочей группы (решение владельца 14.12)
 * ============================================================================
 * Аналитик смотрит фото, которые сотрудники присылают в рабочую группу, в те же часы, что проверяет
 * сообщения (11:00, 14:00, 17:00, 20:00):
 *  1. Сортировка — дешёвая модель смотрит лист из 12 уменьшенных фото (лист рисует Chromium; без него —
 *     фото по одному) и говорит, что на каждом: приборная панель, техпаспорт, налог, чек, документ клиента,
 *     сама машина, другое. Каждое фото — один раз, ответ сохраняется (analyst_photo_reads).
 *  2. Чтение — только панель и техпаспорт, в полном размере, моделью Аналитика:
 *     - панель: пробег (ODO, не TRIP) и топливо. Пробег — в карточку по правилу Инспектора (наибольший,
 *       ручная правка человека главнее, странный рост — не пишем); пробег в тексте отчёта и на фото
 *       расходятся больше чем на 100 км — вопрос с фото. Топливо только показываем;
 *     - техпаспорт (เล่มทะเบียน): VIN (номер рамы), год, цвет, марка, госномер, дата регистрации. Пустые
 *       поля карточки — заполняет сам (с «Отменить»); то, что ввёл человек, — не трогает, другое значение
 *       на фото — вопрос «в карточке так, на фото так». Госномер техпаспорта не совпадает с отчётом — вопрос.
 *     Документы клиентов только узнаются при сортировке: с них ничего не читаем.
 *  3. Уверенность ≥ порога (90 %) — делает сам и пишет в «Сделал сам» с фото; ниже — спрашивает.
 *  4. Лимиты в день (карточка Аналитика в «Персонале»): сортировка 300, чтение 40, старые фото 200.
 * Старые фото (до запуска, за год) — по 200 в день, только техпаспорта: заполнить VIN и год по парку.
 * Цвет машин без цвета — один раз с фото самой машины (analystColours.js).
 * Нет VIN или года, а техпаспорта на фото нигде нет (старые фото уже просмотрены) — просьба в рабочей
 * группе «пришлите фото техпаспорта», не больше 2 в день (analystQuestions.js, вид «regbook»).
 * ============================================================================
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import * as db from './db.js';
import { DAY_MS, nowIso } from './util.js';
import { todayIso } from './dates.js';
import { listVehicles, getVehicle, fillVehicleField, clearFilledField, updateVehicleStats, setVehicleField, isModelYear } from './fleetStore.js';
import { isSold } from './sold.js';
import { mediaFile } from './journal/journal.js';
import { samePlate } from './analystMoney.js';
import { chromiumPath, inChromium } from './docs/pdf.js';
import { kmWriteCheck, kmSaid, kmOfOther } from './inspector.js';
import { bookLists } from './analystQuiet.js';
import { PHOTO_RULES } from './analystPhotoRules.js';
import { colourProposals, readColours } from './analystColours.js';

// Базовая уверенность правил (analyst.js добавляет их к RULES)
export { PHOTO_RULES };
export const PHOTO_SLOTS = [11, 14, 17, 20];
export const PHOTO_KINDS = ['dashboard', 'book', 'tax', 'receipt', 'client_doc', 'vehicle', 'other'];
export const PHOTO_PURPOSES = ['analyst_photo_sort', 'analyst_photo_read'];
export const LIMIT_DEFAULTS = { sort: 300, read: 40, back: 200 };
const LIMIT_MAX = 2000;
const SHEET = 12;              // фото на листе сортировки (4 × 3)
const ONE_BY_ONE = 8;          // без Chromium — столько фото в одном запросе сортировки
const BACK_DAYS = 365;         // старые фото — за год
const FRESH_DAYS = 3;          // при первом запуске «новыми» считаются фото за 3 дня
const DASH_DAYS = 60;          // панели старше — для предложений не берём
const KM_GAP = 100;            // пробег в тексте и на фото расходится больше — вопрос
const JUMP_ASK_DAYS = 14;      // странный рост с фото — вопрос, только по свежим фото
const WRITE_KM = new Set(['near', 'ok']);   // kmWriteCheck: можно записать самому
const SHOOT_MS = 24 * 60 * 60000;   // фото панелей одного дня: выдачу и соседние машины снимают подряд
const SAME_KM = 2;             // одна и та же цифра на панели (скутер переставили — ещё километр-два)
const SURE_OK = 80;            // уверенность чтения от 80 — как у правила; ниже — вопрос
const PHOTO_MAX_BYTES = 5 * 1024 * 1024;
const SHEET_TIMEOUT_MS = 40000;
const BKK_MS = 7 * 3600000;
const BY = 'ai:analyst';
const MARKS_TTL_MS = 60000;

const q = {
  candidates: db.raw.prepare(`SELECT m.id, m.message_id, m.mime, w.ts
    FROM wa_media m JOIN wa_messages w ON w.id = m.message_id
    LEFT JOIN wa_messages r ON r.id = m.report_id
    LEFT JOIN analyst_photo_reads a ON a.media_id = m.id
    WHERE a.media_id IS NULL AND m.mime LIKE 'image/%' AND w.source = 'live' AND w.status != 'ignored'
      AND w.ts >= ? AND w.ts < ?
      AND instr(COALESCE(w.text, ''), '[portal ') = 0 AND instr(COALESCE(r.text, ''), '[portal ') = 0
    ORDER BY w.ts DESC, m.id LIMIT ?`),
  countLeft: db.raw.prepare(`SELECT COUNT(*) AS n
    FROM wa_media m JOIN wa_messages w ON w.id = m.message_id
    LEFT JOIN wa_messages r ON r.id = m.report_id
    LEFT JOIN analyst_photo_reads a ON a.media_id = m.id
    WHERE a.media_id IS NULL AND m.mime LIKE 'image/%' AND w.source = 'live' AND w.status != 'ignored'
      AND w.ts >= ? AND w.ts < ?
      AND instr(COALESCE(w.text, ''), '[portal ') = 0 AND instr(COALESCE(r.text, ''), '[portal ') = 0`),
  countDone: db.raw.prepare('SELECT COUNT(*) AS n FROM analyst_photo_reads WHERE backfill = 1'),
  addSorted: db.raw.prepare(`INSERT OR IGNORE INTO analyst_photo_reads (media_id, message_id, ts, kind, sorted_at, error, backfill)
    VALUES (?, ?, ?, ?, ?, ?, ?)`),
  toRead: db.raw.prepare(`SELECT a.media_id, a.message_id, a.ts, a.kind, a.backfill, m.mime FROM analyst_photo_reads a
    JOIN wa_media m ON m.id = a.media_id
    WHERE a.read_at IS NULL AND a.error IS NULL AND a.kind IN ('book', 'dashboard') AND (a.backfill = 0 OR a.kind = 'book')
    ORDER BY a.ts DESC LIMIT 400`),
  saveRead: db.raw.prepare('UPDATE analyst_photo_reads SET read_at = ?, result = ?, error = ? WHERE media_id = ?'),
  setVehicle: db.raw.prepare('UPDATE analyst_photo_reads SET vehicle_id = ? WHERE media_id = ?'),
  readRow: db.raw.prepare('SELECT * FROM analyst_photo_reads WHERE media_id = ?'),
  books: db.raw.prepare(`SELECT * FROM analyst_photo_reads WHERE kind = 'book' AND read_at IS NOT NULL AND result IS NOT NULL
    ORDER BY ts DESC LIMIT 2000`),
  dashes: db.raw.prepare(`SELECT * FROM analyst_photo_reads WHERE kind = 'dashboard' AND read_at IS NOT NULL AND result IS NOT NULL
    AND ts >= ? ORDER BY ts DESC LIMIT 2000`),
  msg: db.raw.prepare('SELECT id, ts, text, kind, data FROM wa_messages WHERE id = ?'),
  mediaMsg: db.raw.prepare('SELECT message_id, report_id FROM wa_media WHERE id = ?'),
  msgPlates: db.raw.prepare('SELECT plate, role FROM wa_message_plates WHERE message_id = ?'),
  msgMedia: db.raw.prepare("SELECT id, message_id, mime FROM wa_media WHERE message_id = ? AND mime LIKE 'image/%' ORDER BY id LIMIT 6"),
  usd: db.raw.prepare(`SELECT COALESCE(SUM(usd), 0) AS usd, COUNT(*) AS n FROM ai_usage
    WHERE at >= ? AND purpose IN ('analyst_photo_sort', 'analyst_photo_read')`),
  regAnswered: db.raw.prepare(`SELECT 1 FROM analyst_questions WHERE key LIKE ? AND (state = 'answered' OR (state = 'gone' AND instr(data, '"dropped"') > 0)) AND at >= ? LIMIT 1`),
  openPhotoHyp: db.raw.prepare(`SELECT 1 FROM analyst_hypotheses WHERE state = 'open' AND key LIKE ? LIMIT 1`)
};

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const clip = (s, n = 160) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(n) || 0)));
const modelOf = (v) => v.clientModel || `${v.brand || ''} ${v.model || ''}`.trim();
const carOf = (v) => [modelOf(v), v.plate ? `#${v.plate}` : ''].filter(Boolean).join(' ');

/* ------------------------------------------------------------ Лимиты и счётчики */

/** Лимиты в день: { sort, read, back } (карточка Аналитика в «Персонале») */
export function photoLimits() {
  const saved = parse(db.getSetting('analyst.photo_limits') || '{}', {});
  const out = {};
  for (const k of Object.keys(LIMIT_DEFAULTS)) {
    const n = Number(saved[k]);
    out[k] = Number.isFinite(n) && n >= 0 ? clamp(n, 0, LIMIT_MAX) : LIMIT_DEFAULTS[k];
  }
  return out;
}

export function setPhotoLimits(input = {}) {
  const cur = photoLimits();
  for (const k of Object.keys(LIMIT_DEFAULTS)) {
    if (input[k] === undefined || input[k] === null || input[k] === '') continue;
    const n = Number(input[k]);
    if (!Number.isFinite(n) || n < 0) continue;
    cur[k] = clamp(n, 0, LIMIT_MAX);
  }
  db.setSetting('analyst.photo_limits', JSON.stringify(cur));
  return cur;
}

const bkkDay = (now) => todayIso(new Date(now));

/** Сделано сегодня: { day, sort, read, back } */
function dayCounts(now) {
  const day = bkkDay(now);
  const saved = parse(db.getSetting('analyst.photo_day') || '{}', {});
  return saved.day === day ? { day, sort: saved.sort || 0, read: saved.read || 0, back: saved.back || 0 } : { day, sort: 0, read: 0, back: 0 };
}
const saveCounts = (c) => db.setSetting('analyst.photo_day', JSON.stringify(c));

/** Граница «новых» фото: при первом запуске — 3 дня назад; старше — старые (по 200 в день) */
function sinceIso(now) {
  let s = db.getSetting('analyst.photo_since');
  if (!s) {
    s = new Date(now - FRESH_DAYS * DAY_MS).toISOString();
    db.setSetting('analyst.photo_since', s);
  }
  return s;
}

/** Старые фото: сколько просмотрено и сколько осталось */
export function backfillState(now = Date.now()) {
  const since = sinceIso(now);
  const from = new Date(Date.parse(since) - BACK_DAYS * DAY_MS).toISOString();
  const left = q.countLeft.get(from, since).n;
  const done = q.countDone.get().n;
  return { done, left, total: done + left, finished: left === 0 };
}

/** Часы проверки: '2026-12-14T11' — пора (ещё не было), иначе null */
export function photoSlot(now = Date.now()) {
  const local = new Date(now + BKK_MS);
  const h = local.getUTCHours();
  const slot = [...PHOTO_SLOTS].reverse().find((s) => h >= s);
  if (slot === undefined) return null;
  const id = `${local.toISOString().slice(0, 10)}T${slot}`;
  return db.getSetting('analyst.photo_slot') === id ? null : id;
}

/** Сколько проверок осталось сегодня (включая эту) — дневной лимит делим поровну */
function slotsLeft(now) {
  const h = new Date(now + BKK_MS).getUTCHours();
  return Math.max(1, PHOTO_SLOTS.filter((s) => s >= h || s === [...PHOTO_SLOTS].reverse().find((x) => h >= x)).length);
}
const share = (left, now) => Math.max(0, Math.ceil(left / slotsLeft(now)));

/* ------------------------------------------------------------ Фото с диска */

function photoOf(mediaId, mime) {
  const f = mediaFile(mediaId);
  if (!f) return null;
  try {
    const buf = fs.readFileSync(f.path);
    if (!buf.length || buf.length > PHOTO_MAX_BYTES) return null;
    return { type: /^image\/(jpeg|png|gif|webp)$/.test(mime || f.mime || '') ? (mime || f.mime) : 'image/jpeg', data: buf.toString('base64') };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------ Лист сортировки (Chromium) */

function sheetHtml(urls) {
  return `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#fff">
<canvas id="c" width="1600" height="900"></canvas><pre id="out"></pre>
<script>
const urls = ${JSON.stringify(urls)};
let left = urls.length;
const imgs = urls.map((u) => { const i = new Image(); i.onload = i.onerror = () => { left -= 1; if (!left) draw(); }; i.src = u; return i; });
function draw() {
  const c = document.getElementById('c'), x = c.getContext('2d');
  x.fillStyle = '#ffffff'; x.fillRect(0, 0, 1600, 900);
  imgs.forEach((img, n) => {
    const col = n % 4, row = Math.floor(n / 4), X = col * 400, Y = row * 300;
    if (img.naturalWidth) {
      const k = Math.min(396 / img.naturalWidth, 296 / img.naturalHeight);
      const w = img.naturalWidth * k, h = img.naturalHeight * k;
      x.drawImage(img, X + 2 + (396 - w) / 2, Y + 2 + (296 - h) / 2, w, h);
    }
    x.strokeStyle = '#000'; x.lineWidth = 2; x.strokeRect(X + 1, Y + 1, 398, 298);
    x.fillStyle = '#ffeb3b'; x.fillRect(X + 4, Y + 4, 52, 40);
    x.fillStyle = '#000'; x.font = 'bold 30px "DejaVu Sans", Arial, sans-serif'; x.textBaseline = 'top';
    x.fillText(String(n + 1), X + 12, Y + 9);
  });
  document.getElementById('out').textContent = c.toDataURL('image/jpeg', 0.8);
  document.querySelectorAll('script').forEach((s) => s.remove());
}
</script></body></html>`;
}

/** Лист 4 × 3 с номерами 1..N → JPEG base64 или null (нет Chromium, не вышло) */
export function makeSheet(images) {
  return inChromium(async () => {
    const bin = chromiumPath();
    if (!bin || !images.length) return null;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokon-sheet-'));
    const src = path.join(dir, 'sheet.html');
    fs.writeFileSync(src, sheetHtml(images.map((i) => `data:${i.type};base64,${i.data}`)));
    try {
      const dom = await new Promise((resolve, reject) => {
        const child = spawn(bin, [
          '--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--disable-extensions',
          '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-sync',
          '--proxy-server=socks5://127.0.0.1:9', '--virtual-time-budget=10000',
          `--user-data-dir=${path.join(dir, 'profile')}`, '--dump-dom', `file://${src}`
        ], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HOME: dir } });
        let out = '';
        child.stdout.on('data', (chunk) => { out += chunk; });
        child.stderr.on('data', () => {});
        const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('sheet_timeout')); }, SHEET_TIMEOUT_MS);
        child.on('error', (err) => { clearTimeout(timer); reject(err); });
        child.on('exit', () => { clearTimeout(timer); resolve(out); });
      });
      const m = /data:image\/jpeg;base64,([A-Za-z0-9+/=]+)/.exec(dom);
      return m ? m[1] : null;
    } catch (err) {
      console.error('Analyst photo sheet:', err.message);
      return null;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

/* ------------------------------------------------------------ ИИ: сортировка и чтение */

const SORT_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['photos'],
  properties: {
    photos: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['n', 'kind'],
      properties: { n: { type: 'integer' }, kind: { type: 'string', enum: PHOTO_KINDS } } } }
  }
};
const SORT_SYSTEM = `You sort photos from the staff work chat of a scooter, motorcycle and car rental company in Phuket, Thailand.
For every photo number say what it shows:
"dashboard" — the instrument panel of a vehicle with the odometer or fuel gauge;
"book" — the Thai vehicle registration book (เล่มทะเบียน) or registration certificate: a page with the vehicle's data (frame number, engine number, brand, colour, year);
"tax" — a tax sticker, tax receipt or insurance policy (ป้ายภาษี, พ.ร.บ., ประกันภัย);
"receipt" — a receipt, invoice, bank transfer slip or cash money;
"client_doc" — a person's passport, ID card, driving licence, a signed contract, or a person;
"vehicle" — the vehicle itself: body, wheels, damage, parking, keys;
"other" — anything else.
Answer for every photo number. If unsure between "book" and another kind, choose "book" only when vehicle data fields are clearly printed.`;

const DASH_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['isDashboard', 'km', 'unit', 'fuel', 'sure'],
  properties: {
    isDashboard: { type: 'boolean' },
    km: { type: 'integer', description: 'Total odometer reading (ODO). Never the TRIP meter. 0 if not visible' },
    unit: { type: 'string', enum: ['km', 'mi', 'unknown'] },
    fuel: { type: 'string', enum: ['empty', 'quarter', 'half', 'three_quarters', 'full', 'unknown'] },
    sure: { type: 'integer', description: '0–100: how sure you are about the odometer reading' }
  }
};
const DASH_SYSTEM = `You read a photo of a vehicle instrument panel for a rental company in Phuket, Thailand.
Read the TOTAL odometer (ODO), not the trip meter (TRIP A/B). Digits only, as an integer. If the odometer is not visible or not readable for sure, return 0.
Say the unit (km or mi) and the fuel level. Never guess digits.`;

const BOOK_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['isBook', 'plate', 'vin', 'year', 'color', 'brand', 'model', 'regDate', 'sure'],
  properties: {
    isBook: { type: 'boolean', description: 'true if this is a vehicle registration book page with vehicle data' },
    plate: { type: 'string', description: 'Registration plate number as printed, empty if not visible' },
    vin: { type: 'string', description: 'Frame / chassis number (เลขตัวรถ), letters and digits, empty if not visible' },
    year: { type: 'integer', description: 'Model year (รุ่นปี) in the Gregorian calendar; 0 if not visible' },
    color: { type: 'string', description: 'Colour (สี) translated to English, empty if not visible' },
    brand: { type: 'string', description: 'Brand (ยี่ห้อรถ) in English, empty if not visible' },
    model: { type: 'string', description: 'Model (แบบ / รุ่น), empty if not visible' },
    regDate: { type: 'string', description: 'Registration date YYYY-MM-DD in the Gregorian calendar (Thai Buddhist year minus 543), empty if not visible' },
    sure: { type: 'integer', description: '0–100: how sure you are about the frame number and the year' }
  }
};
const BOOK_SYSTEM = `You read a photo of a Thai vehicle registration book (เล่มทะเบียน) for a rental company in Phuket.
Read: the plate number (ทะเบียน), the frame / chassis number (เลขตัวรถ) — this is the VIN, the model year (รุ่นปี),
the colour (สี), the brand (ยี่ห้อรถ), the model (แบบ / รุ่น) and the registration date (วันจดทะเบียน).
Thai Buddhist years: subtract 543 to get the Gregorian year. Copy letters and digits exactly; if a field is not readable for sure, leave it empty (0 for the year). Never guess.`;

async function aiSort(images, sheet) {
  const { askStructured, photoContent } = await import('./ai/claude.js');
  const content = sheet
    ? [{ type: 'text', text: `One sheet with ${images.length} numbered photos (yellow numbers 1–${images.length} in the top-left corners).` },
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: sheet } }, { type: 'text', text: 'Sort every photo number.' }]
    : photoContent(images, `Sort photos 0–${images.length - 1}. Use the photo number as n.`);
  const { result } = await askStructured({ system: SORT_SYSTEM, content, schema: SORT_SCHEMA, purpose: 'analyst_photo_sort',
    bot: 'analyst', helper: true, effort: 'low', staff: null });
  return Array.isArray(result?.photos) ? result.photos : [];
}

async function aiRead(kind, image) {
  const { askStructured, photoContent } = await import('./ai/claude.js');
  const book = kind === 'book';
  const { result } = await askStructured({ system: book ? BOOK_SYSTEM : DASH_SYSTEM, content: photoContent([image], book ? 'Read the registration book.' : 'Read the instrument panel.'),
    schema: book ? BOOK_SCHEMA : DASH_SCHEMA, purpose: 'analyst_photo_read', bot: 'analyst', effort: 'medium', staff: null });
  return result || null;
}

/** Ответ ИИ → то, что сохраняем (числа и строки проверены) */
export function cleanRead(kind, r) {
  if (kind === 'book') {
    let year = Math.round(Number(r?.year) || 0);
    if (year > 2400) year -= 543;
    const thisYear = new Date().getUTCFullYear();
    if (year < 1980 || year > thisYear + 1) year = 0;
    let regDate = /^\d{4}-\d{2}-\d{2}$/.test(String(r?.regDate || '')) ? String(r.regDate) : '';
    if (regDate && Number(regDate.slice(0, 4)) > 2400) regDate = `${Number(regDate.slice(0, 4)) - 543}${regDate.slice(4)}`;
    const vin = String(r?.vin || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    return {
      isBook: Boolean(r?.isBook), plate: clip(r?.plate, 20), vin: vin.length >= 6 && vin.length <= 20 ? vin : '', year: year || 0,
      color: clip(r?.color, 30), brand: clip(r?.brand, 30), model: clip(r?.model, 40), regDate, sure: clamp(r?.sure, 0, 100)
    };
  }
  const km = Math.round(Number(r?.km) || 0);
  return {
    isDashboard: Boolean(r?.isDashboard), km: km > 0 && km < 2000000 ? km : 0,
    unit: ['km', 'mi'].includes(r?.unit) ? r.unit : 'unknown',
    fuel: ['empty', 'quarter', 'half', 'three_quarters', 'full'].includes(r?.fuel) ? r.fuel : 'unknown',
    sure: clamp(r?.sure, 0, 100)
  };
}

/* ------------------------------------------------------------ Проверка (в часы проверки) */

/** Отсортировать пачку фото: [{ id, message_id, mime, ts }] → сколько отсортировано */
async function sortBatch(rows, backfill, ai) {
  const usable = [];
  for (const r of rows) {
    const img = photoOf(r.id, r.mime);
    if (img) usable.push({ r, img });
    else q.addSorted.run(r.id, r.message_id, r.ts, null, nowIso(), 'no_file', backfill ? 1 : 0);
  }
  let done = rows.length - usable.length;
  for (let i = 0; i < usable.length; i += SHEET) {
    const part = usable.slice(i, i + SHEET);
    let kinds = null;
    const sheet = await (ai.sheet || makeSheet)(part.map((x) => x.img)).catch(() => null);
    if (sheet) {
      const list = await (ai.sort || aiSort)(part.map((x) => x.img), sheet);
      kinds = part.map((_, n) => list.find((x) => Number(x.n) === n + 1)?.kind || null);
    } else {
      kinds = [];
      for (let k = 0; k < part.length; k += ONE_BY_ONE) {
        const chunk = part.slice(k, k + ONE_BY_ONE);
        const list = await (ai.sort || aiSort)(chunk.map((x) => x.img), null);
        chunk.forEach((_, n) => kinds.push(list.find((x) => Number(x.n) === n)?.kind || null));
      }
    }
    part.forEach((x, n) => {
      const kind = PHOTO_KINDS.includes(kinds[n]) ? kinds[n] : 'other';
      q.addSorted.run(x.r.id, x.r.message_id, x.r.ts, kind, nowIso(), null, backfill ? 1 : 0);
    });
    done += part.length;
  }
  return done;
}

/** Прочитать одно фото (панель или техпаспорт) и сохранить; результат или null */
async function readOne(row, ai) {
  const img = photoOf(row.media_id, row.mime);
  if (!img) {
    q.saveRead.run(nowIso(), null, 'no_file', row.media_id);
    return null;
  }
  const raw = await (ai.read || aiRead)(row.kind, img);
  const r = cleanRead(row.kind, raw);
  q.saveRead.run(nowIso(), JSON.stringify(r), null, row.media_id);
  return r;
}

/** Есть ли в тексте отчёта пробег для машины (тогда чтение панели — только проверка, в конце очереди) */
function textKmOf(messageId, plate) {
  const m = q.msg.get(messageId);
  const list = parse(m?.data || '{}', {})?.fields?.mileage || [];
  const hit = list.find((x) => !plate || !x.plate || samePlate(x.plate, plate)) || null;
  return hit && Number(hit.km) > 0 ? { km: Math.round(Number(hit.km)), messageId: m.id, text: m.text } : null;
}

/** Отчёт, к которому относится фото: сообщение с фото или отчёт, к которому его привязал Наблюдатель */
function reportOf(mediaId, messageId) {
  const link = q.mediaMsg.get(mediaId);
  const ids = [...new Set([link?.report_id, messageId, link?.message_id].filter(Boolean))];
  for (const id of ids) {
    const plates = q.msgPlates.all(id);
    const main = plates.filter((p) => p.role === 'main');
    if (main.length || plates.length) return { messageId: id, plates: main.length ? main.map((p) => p.plate) : plates.map((p) => p.plate) };
  }
  return { messageId: ids[0] || messageId, plates: [] };
}

/**
 * Проверка фото: раз в 5 минут из обхода Аналитика, работает в часы проверки.
 * ai — для тестов: { sheet(images), sort(images, sheet), read(kind, image) }
 */
export async function photoTick(now = Date.now(), { ai = {}, force = false } = {}) {
  const slot = force ? 'force' : photoSlot(now);
  if (!slot) return null;
  if (!force) db.setSetting('analyst.photo_slot', slot);
  return checkPhotos(now, { ai });
}

export async function checkPhotos(now = Date.now(), { ai = {} } = {}) {
  const limits = photoLimits();
  const c = dayCounts(now);
  const since = sinceIso(now);
  const out = { sorted: 0, read: 0, back: 0, colours: 0, errors: 0 };
  try {
    // 1. Новые фото — сортировка
    const freshN = Math.min(share(limits.sort - c.sort, now), limits.sort - c.sort);
    if (freshN > 0) {
      const rows = q.candidates.all(since, new Date(now + 60000).toISOString(), freshN);
      const n = await sortBatch(rows, false, ai);
      c.sort += n; out.sorted += n;
    }
    // 2. Старые фото за год — сортировка (по 200 в день), из них читаем только техпаспорта
    const backN = Math.min(share(limits.back - c.back, now), limits.back - c.back);
    if (backN > 0) {
      const from = new Date(Date.parse(since) - BACK_DAYS * DAY_MS).toISOString();
      const rows = q.candidates.all(from, since, backN);
      const n = await sortBatch(rows, true, ai);
      c.back += n; out.back += n;
    }
    saveCounts(c);
    // 3. Чтение: техпаспорта, панели без пробега в тексте, старые техпаспорта, панели с пробегом в тексте
    const readN = Math.min(share(limits.read - c.read, now), limits.read - c.read);
    if (readN > 0) {
      const dashFrom = new Date(now - DASH_DAYS * DAY_MS).toISOString();
      const rows = q.toRead.all().filter((r) => r.kind === 'book' || r.ts >= dashFrom).map((r) => {
        let prio = 4;
        if (r.kind === 'book') prio = r.backfill ? 3 : 1;
        else {
          const rep = reportOf(r.media_id, r.message_id);
          prio = textKmOf(rep.messageId, rep.plates[0] || null) ? 4 : 2;
        }
        return { ...r, prio };
      }).sort((a, b) => (a.prio - b.prio) || String(b.ts).localeCompare(String(a.ts))).slice(0, readN);
      for (const r of rows) {
        await readOne(r, ai);
        c.read += 1; out.read += 1;
        saveCounts(c);
      }
    }
    // 4. Цвет машин, у которых его нет в карточке, — по фото этой машины, один раз (analystColours.js)
    out.colours = await readColours(now, { ai });
  } catch (err) {
    // ИИ выключен, нет ключа, лимит — продолжим на следующей проверке (что уже сделано — сохранено)
    out.errors += 1;
    out.error = err.code || err.message;
    console.error('Analyst photos:', out.error);
  }
  saveCounts(c);
  marksCache = null;
  if (out.sorted || out.read || out.back || out.colours) console.log(`Analyst photos: sorted ${out.sorted}, old ${out.back}, read ${out.read}, colours ${out.colours}`);
  return out;
}

/**
 * Перечитать фото одного отчёта как свежие (разовые исправления, oneOffFixes.js): фото из прохода по старым
 * (backfill) рассортированы, но панели в них не читались — ставим их в очередь чтения; ещё не рассортированные —
 * сортируем сейчас как новые. Читает их обычная проверка фото (в часы проверки). { photos, queued, sorted }
 */
export async function rereadMessagePhotos(messageId, { ai = {} } = {}) {
  const rows = db.raw.prepare(`SELECT m.id, m.message_id, m.mime, w.ts, a.media_id AS done
    FROM wa_media m JOIN wa_messages w ON w.id = m.message_id LEFT JOIN analyst_photo_reads a ON a.media_id = m.id
    WHERE (m.message_id = ? OR m.report_id = ?) AND m.mime LIKE 'image/%' ORDER BY m.id`).all(String(messageId), String(messageId));
  const queue = db.raw.prepare(`UPDATE analyst_photo_reads SET backfill = 0
    WHERE media_id = ? AND backfill = 1 AND kind = 'dashboard' AND read_at IS NULL AND error IS NULL`);
  let queued = 0;
  for (const r of rows) if (r.done && queue.run(r.id).changes) queued++;
  const fresh = rows.filter((r) => !r.done);
  const sorted = fresh.length ? await sortBatch(fresh, false, ai) : 0;
  marksCache = null;
  return { photos: rows.length, queued, sorted };
}

/**
 * Ответ на просьбу «пришлите фото техпаспорта»: прочитать фото ответа сразу (без сортировки, они про эту
 * машину). Машина — та, о которой спрашивали, если на техпаспорте не другой госномер из парка.
 * vehicleId нет (просили списком) — машина по госномеру на самом техпаспорте.
 */
export async function readReplyBooks(messageId, vehicleId, { ai = {} } = {}) {
  const out = [];
  for (const m of q.msgMedia.all(String(messageId))) {
    const msg = q.msg.get(String(messageId));
    q.addSorted.run(m.id, m.message_id, msg?.ts || nowIso(), 'book', nowIso(), null, 0);
    const row = q.readRow.get(m.id);
    if (!row || row.read_at) continue;
    const r = await readOne({ media_id: m.id, message_id: m.message_id, kind: 'book', mime: m.mime }, ai).catch((err) => {
      console.error('Analyst regbook photo:', err.code || err.message);
      return null;
    });
    if (!r?.isBook) continue;
    const other = r.plate ? fleet().find((v) => samePlate(v.plate, r.plate)) : null;
    if (vehicleId && (!other || other.id === Number(vehicleId))) q.setVehicle.run(Number(vehicleId), m.id);
    out.push({ mediaId: m.id, read: r });
  }
  marksCache = null;
  return out;
}

/* ------------------------------------------------------------ Какая машина на фото */

const fleet = () => listVehicles().filter((v) => !isSold(v.plate));
const byPlate = (plate, list) => (plate ? list.find((v) => samePlate(v.plate, plate)) || null : null);

/**
 * Прочитанные фото с машинами: [{ row, read, vehicle, sure, msgVehicle, bookVehicle, which }]
 * which — техпаспорт с другим госномером, чем в отчёте (или госномера нет в парке): вопрос «чей»
 */
function resolved(now) {
  const list = fleet();
  const out = [];
  for (const row of q.books.all()) {
    const read = parse(row.result, null);
    if (!read?.isBook || row.vehicle_id === -1) continue;
    if (row.vehicle_id > 0) {
      const v = list.find((x) => x.id === row.vehicle_id);
      if (v) out.push({ row, read, vehicle: v, sure: read.sure, confirmed: true });
      continue;
    }
    const rep = reportOf(row.media_id, row.message_id);
    const msgVehicle = rep.plates.length === 1 ? byPlate(rep.plates[0], list) : null;
    const bookVehicle = byPlate(read.plate, list);
    if (bookVehicle && (!msgVehicle || msgVehicle.id === bookVehicle.id)) {
      out.push({ row, read, vehicle: bookVehicle, sure: read.sure });
    } else if (!read.plate && msgVehicle) {
      // Госномер на фото не виден — машина по отчёту: сам не пишет, спрашивает
      out.push({ row, read, vehicle: msgVehicle, sure: Math.min(read.sure, 88) });
    } else if (read.plate && (msgVehicle || bookVehicle)) {
      out.push({ row, read, vehicle: null, which: { msgVehicle, bookVehicle } });
    }
  }
  for (const row of q.dashes.all(new Date(now - DASH_DAYS * DAY_MS).toISOString())) {
    const read = parse(row.result, null);
    if (!read?.isDashboard || !(read.km > 0) || read.unit === 'mi') continue;
    const rep = reportOf(row.media_id, row.message_id);
    if (rep.plates.length !== 1) continue;
    const v = byPlate(rep.plates[0], list);
    if (v) out.push({ row, read, vehicle: v, sure: read.sure, rep });
  }
  return out;
}

/**
 * Чей ещё пробег на фото: в отчёт попала панель соседней машины (решение владельца 27.12) — не пишем и не спрашиваем.
 * К отчётам и карточкам добавляем фото, где панель сходится с текстом своего же отчёта (в тексте бывает опечатка).
 * Собираем один раз в минуту и только когда нужно
 */
let saidCache = null;
function kmSeen() {
  const now = Date.now();
  if (!saidCache || now - saidCache.at > 60000) {
    const list = kmSaid(now);
    const dashes = [];
    for (const it of resolved(now)) {
      if (it.row.kind !== 'dashboard' || !it.vehicle) continue;
      const own = textKmOf(it.rep.messageId, it.vehicle.plate);
      if (own && Math.abs(own.km - it.read.km) <= KM_GAP) list.push({ id: it.vehicle.id, km: it.read.km, at: it.row.ts });
      dashes.push({ media: it.row.media_id, id: it.vehicle.id, km: it.read.km, at: Date.parse(it.row.ts) });
    }
    saidCache = { at: now, list, dashes };
  }
  return saidCache;
}
const otherCar = (vehicleId, km, at) => kmOfOther(kmSeen().list, vehicleId, km, at);

/**
 * Чужая панель в альбоме, хотя такого пробега никто не называл (решение владельца 29.12: панель скутера попала к двум машинам):
 *  - 'own' — пробег из отчёта уже подтвердило другое фото этой же машины за тот же день;
 *  - 'twin' — та же цифра в тот же день на фото у другой машины: двум машинам сразу она принадлежать не может.
 * textKm — пробег из текста отчёта (нет — первое правило не действует: с чем сошлось, неизвестно). null — не чужая
 */
export function strayDash(vehicleId, km, at, { mediaId = null, textKm = null } = {}) {
  const t = Date.parse(at);
  const near = kmSeen().dashes.filter((x) => x.media !== mediaId && Math.abs(x.at - t) <= SHOOT_MS);
  if (textKm && Math.abs(textKm - km) > KM_GAP && near.some((x) => x.id === vehicleId && Math.abs(x.km - textKm) <= KM_GAP)) return 'own';
  return near.some((x) => x.id !== vehicleId && Math.abs(x.km - km) <= SAME_KM) ? 'twin' : null;
}
/** Для тестов: забыть собранное */
export const _forgetKmSaid = () => { saidCache = null; };

const norm = (field, v) => {
  const s = String(v ?? '').trim();
  if (field === 'vin') return s.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (field === 'year') return String(Number(s) || '');
  return s.toLowerCase();
};
const ruleOf = { vin: 'photo_vin', year: 'photo_year', color: 'photo_color' };
const confOf = (rule, sure) => (sure >= SURE_OK ? PHOTO_RULES[rule] : Math.min(85, sure));
const photoRef = (row) => ({ mediaId: row.media_id, messageId: row.message_id });

/* ------------------------------------------------------------ Предложения */

/**
 * Предложения по прочитанным фото (без вызовов ИИ): out — уверенные, hyps — вопросы владельцу и админу.
 * kind 'field' с data.photo; analyst.js проверяет, делает и отменяет их через функции ниже
 */
export function photoProposals(now, out, hyps) {
  colourProposals(out);
  saidCache = null;
  const items = resolved(now);
  const seenBook = new Set();
  for (const it of items) {
    const { row, read } = it;
    const from = `${row.kind === 'book' ? 'book' : 'dash'}:${row.message_id}`;
    const at = row.ts;
    const photo = photoRef(row);
    // Техпаспорт с чужим госномером — «чей это техпаспорт?»
    if (it.which) {
      const cands = [it.which.bookVehicle, it.which.msgVehicle].filter(Boolean).filter((v, i, a) => a.findIndex((x) => x.id === v.id) === i);
      const main = it.which.msgVehicle || it.which.bookVehicle;
      hyps.push({ key: `photo:which:${row.media_id}`, rule: 'photo_check', kind: 'field', target: `veh:${main.id}`, confidence: PHOTO_RULES.photo_check,
        data: { mode: 'which', field: 'book', vehicleId: main.id, plate: main.plate, model: modelOf(main), bookPlate: read.plate, from, at, photo,
          values: cands.map((v) => ({ value: String(v.id), from, note: carOf(v) })), best: it.which.bookVehicle ? String(it.which.bookVehicle.id) : null } });
      continue;
    }
    const v = it.vehicle;
    const base = { vehicleId: v.id, plate: v.plate, model: modelOf(v), from, at, photo };
    if (row.kind === 'book') {
      // Самый свежий техпаспорт машины — главный
      if (seenBook.has(v.id)) continue;
      seenBook.add(v.id);
      const note = clip([read.brand, read.model, read.plate ? `#${read.plate}` : '', read.regDate].filter(Boolean).join(' · '));
      for (const field of ['vin', 'year', 'color']) {
        const value = field === 'year' ? (read.year ? String(read.year) : '') : read[field];
        if (!value) continue;
        const card = v[field];
        // Модельный год — не из документа: книжка пишется поверх без вопроса
        if (!String(card ?? '').trim() || (field === 'year' && isModelYear(v) && norm(field, card) !== norm(field, value))) {
          out.push({ key: `photo:${v.id}:${field}:${norm(field, value)}`, rule: ruleOf[field], kind: 'field', target: `veh:${v.id}`,
            confidence: it.confirmed ? PHOTO_RULES[ruleOf[field]] : confOf(ruleOf[field], it.sure), data: { ...base, field, value, note } });
          continue;
        }
        // Цвет пишут по-разному («чёрный», «Black matte») — только заполняем пустой, не спорим
        if (field === 'color' || norm(field, card) === norm(field, value) || it.sure < SURE_OK) continue;
        hyps.push({ key: `photo:${v.id}:${field}:fix:${norm(field, value)}`, rule: 'photo_check', kind: 'field', target: `veh:${v.id}`,
          confidence: PHOTO_RULES.photo_check,
          data: { ...base, field, old: String(card), value, note, overwrite: true,
            values: [{ value: String(card), from: 'card' }, { value: String(value), from, note }], best: String(value) } });
      }
      continue;
    }
    // Панель: пробег
    if (it.sure < 50) continue;
    const km = read.km;
    const text = textKmOf(it.rep.messageId, v.plate);
    if (text) {
      if (Math.abs(text.km - km) <= KM_GAP || it.sure < SURE_OK || otherCar(v.id, km, at)
        || strayDash(v.id, km, at, { mediaId: row.media_id, textKm: text.km })) continue;
      hyps.push({ key: `photo:km:${row.media_id}`, rule: 'photo_check', kind: 'field', target: `veh:${v.id}`, confidence: PHOTO_RULES.photo_check,
        data: { ...base, field: 'mileage', old: v.mileage ?? null, value: km, overwrite: true, textKm: text.km,
          values: [{ value: String(text.km), from: `group:${text.messageId}`, note: clip(text.text) }, { value: String(km), from }], best: String(km) } });
      continue;
    }
    const check = kmWriteCheck(v, km, at);
    if (WRITE_KM.has(check)) {
      // Чуть больше карточки — своя панель, даже если она попала и к соседней машине
      if (otherCar(v.id, km, at) || (check !== 'near' && strayDash(v.id, km, at, { mediaId: row.media_id }))) continue;
      // Немного больше карточки — пишет сам, даже если цифру видно неидеально: ошибиться можно только на немного
      out.push({ key: `photo:km:${v.id}:${km}`, rule: 'photo_km', kind: 'field', target: `veh:${v.id}`,
        confidence: check === 'near' ? PHOTO_RULES.photo_km : confOf('photo_km', it.sure),
        data: { ...base, field: 'mileage', old: v.mileage ?? null, value: km } });
    } else if ((check === 'jump' || (check === 'lower' && v.mileage - km > KM_GAP)) && it.sure >= SURE_OK
      && now - Date.parse(at) <= JUMP_ASK_DAYS * DAY_MS && !otherCar(v.id, km, at)
      && !strayDash(v.id, km, at, { mediaId: row.media_id })) {
      hyps.push({ key: `photo:km:${row.media_id}`, rule: 'photo_check', kind: 'field', target: `veh:${v.id}`, confidence: PHOTO_RULES.photo_check,
        data: { ...base, field: 'mileage', old: v.mileage ?? null, value: km, overwrite: true, [check]: true,
          values: [{ value: String(v.mileage ?? ''), from: 'card' }, { value: String(km), from }], best: null } });
    }
  }
  // Один пробег на машину: самый большой (остальные — тот же ключ не повторится, следующий обход)
  const kmBest = new Map();
  for (const p of out) {
    if (!p.data?.photo || p.data.field !== 'mileage') continue;
    const cur = kmBest.get(p.data.vehicleId);
    if (!cur || cur.data.value < p.data.value) kmBest.set(p.data.vehicleId, p);
  }
  for (let i = out.length - 1; i >= 0; i -= 1) {
    const p = out[i];
    if (p.data?.photo && p.data.field === 'mileage' && kmBest.get(p.data.vehicleId) !== p) out.splice(i, 1);
  }
}

/* ------------------------------------------------------------ Проверить, сделать, отменить */

/** Ещё в силе? (перед действием и для открытых вопросов) */
export function photoStillValid(d) {
  if (d.mode === 'which') {
    const row = q.readRow.get(Number(d.photo?.mediaId) || 0);
    return Boolean(row) && !row.vehicle_id;
  }
  const v = getVehicle(d.vehicleId);
  if (!v) return false;
  if (d.field === 'mileage') {
    if (String(v.mileage ?? '') !== String(d.old ?? '')) return false;
    if (d.at && otherCar(v.id, Number(d.value), d.at)) return false;
    const check = d.overwrite ? null : kmWriteCheck(v, Number(d.value), d.at);
    if (check && !WRITE_KM.has(check)) return false;
    return check === 'near' || !d.at || !strayDash(v.id, Number(d.value), d.at, { mediaId: d.photo?.mediaId, textKm: d.textKm });
  }
  if (d.overwrite) return norm(d.field, v[d.field]) === norm(d.field, d.old);
  return !String(v[d.field] ?? '').trim() || (d.field === 'year' && isModelYear(v));
}

/** Сделать (уверенное предложение): заполнить пустое поле или записать пробег вперёд */
export function photoApply(d, by = BY) {
  if (!photoStillValid(d) || d.overwrite || d.mode === 'which') return false;
  if (d.field === 'mileage') return Boolean(updateVehicleStats(d.vehicleId, { mileage: Number(d.value) }, by));
  return fillVehicleField(d.vehicleId, d.field, d.value, by);
}

/** Отменить: вернуть как было, только если в карточке всё ещё то, что записал Аналитик */
export function photoUndo(d, by) {
  if (d.field === 'mileage') {
    const v = getVehicle(d.vehicleId);
    if (!v || String(v.mileage ?? '') !== String(d.value)) return false;
    return setVehicleField(d.vehicleId, 'mileage', d.old ?? null, by);
  }
  if (d.overwrite) return setVehicleField(d.vehicleId, d.field, d.old ?? '', by);
  return clearFilledField(d.vehicleId, d.field, d.value, by);
}

/** Ответ владельца или админа. true — что-то записано (или машина техпаспорта выбрана) */
export function photoDecide(h, answer, by) {
  const d = h.data;
  const a = String(answer || '');
  if (d.mode === 'which') {
    q.setVehicle.run(a === 'none' ? -1 : Number(a) || -1, Number(d.photo?.mediaId) || 0);
    marksCache = null;
    return a !== 'none';
  }
  if (a === 'none') return false;
  const v = getVehicle(d.vehicleId);
  if (!v) return false;
  if (d.field === 'mileage') {
    const km = Math.round(Number(a));
    if (!(km > 0) || String(v.mileage ?? '') === String(km)) return true;
    return d.overwrite ? setVehicleField(v.id, 'mileage', km, by.email) : Boolean(updateVehicleStats(v.id, { mileage: km }, by.email));
  }
  if (norm(d.field, v[d.field]) === norm(d.field, a)) return true;
  return String(v[d.field] ?? '').trim() ? setVehicleField(v.id, d.field, a, by.email) : fillVehicleField(v.id, d.field, a, by.email);
}

/* ------------------------------------------------------------ Отметка «📷 с фото» в карточке машины */

let marksCache = null;

/**
 * Значения карточки, которые совпадают с фото: { vehicleId: { vin|year|color|mileage: { at, mediaId, fuel? } } }
 * (VIN и год — с техпаспорта, пробег — с панели)
 */
export function photoMarks(now = Date.now()) {
  if (marksCache && now - marksCache.at < MARKS_TTL_MS) return marksCache.data;
  const data = {};
  const items = resolved(now);
  for (const it of items) {
    const v = it.vehicle;
    if (!v) continue;
    const put = (field) => {
      data[v.id] ||= {};
      if (!data[v.id][field]) data[v.id][field] = { at: it.row.ts, mediaId: it.row.media_id, ...(field === 'mileage' && it.read.fuel !== 'unknown' ? { fuel: it.read.fuel } : {}) };
    };
    if (it.row.kind === 'book') {
      for (const field of ['vin', 'year', 'color']) {
        const value = field === 'year' ? (it.read.year ? String(it.read.year) : '') : it.read[field];
        if (value && String(v[field] ?? '').trim() && norm(field, v[field]) === norm(field, value)) put(field);
      }
    } else if (v.mileage !== null && v.mileage !== undefined && Number(v.mileage) === it.read.km) put('mileage');
  }
  marksCache = { at: now, data };
  return data;
}

/* ------------------------------------------------------------ Просьба «пришлите фото техпаспорта» */

/** Кого попросить: нет VIN или года, техпаспорта на фото нет, старые фото уже просмотрены */
export function regbookAskList(now = Date.now()) {
  if (!backfillState(now).finished) return [];
  const withBook = new Set(resolved(now).filter((it) => it.row.kind === 'book' && it.vehicle).map((it) => it.vehicle.id));
  const since = new Date(now - 180 * DAY_MS).toISOString();
  const { none } = bookLists(now);
  const out = [];
  for (const v of fleet()) {
    if (String(v.vin || '').trim() && String(v.year || '').trim()) continue;
    if (withBook.has(v.id) || none.has(v.id)) continue;
    if (q.openPhotoHyp.get(`photo:${v.id}:%`)) continue;
    // Ответили «техпаспорта нет» (или прислали) за полгода — не спрашиваем снова
    if (q.regAnswered.get(`regbook:${plateKeyOf(v)}:%`, since)) continue;
    out.push({ vehicleId: v.id, plate: v.plate, what: carOf(v), missing: ['vin', 'year'].filter((f) => !String(v[f] || '').trim()) });
  }
  return out;
}

const plateKeyOf = (v) => String(v.plate || '').replace(/\D/g, '') || String(v.id);

/** Просьба ещё нужна: VIN или года нет, и техпаспорта машины на фото нет */
export function regbookOpen(d, now = Date.now()) {
  const v = getVehicle(d.vehicleId);
  if (!v || isSold(v.plate)) return false;
  if (String(v.vin || '').trim() && String(v.year || '').trim()) return false;
  return !resolved(now).some((it) => it.row.kind === 'book' && it.vehicle?.id === v.id);
}

/* ------------------------------------------------------------ Карточка Аналитика в «Персонале» */

/** Фото сегодня, лимиты, старые фото, расход ИИ на фото сегодня */
export function photoStats(now = Date.now()) {
  const c = dayCounts(now);
  const dayStart = new Date(Date.parse(`${c.day}T00:00:00+07:00`)).toISOString();
  const usd = q.usd.get(dayStart);
  return {
    today: { sort: c.sort, read: c.read, back: c.back },
    limits: photoLimits(),
    backfill: backfillState(now),
    usdToday: Math.round((usd.usd || 0) * 100) / 100,
    last: db.getSetting('analyst.photo_slot') || null
  };
}
