/**
 * ============================================================================
 * 🎨 Аналитик: цвет машины с фото (решение владельца 26.12)
 * ============================================================================
 * «Серая адвшка» — понятно, какая машина, только если портал знает цвета. Для машин без цвета (ни в поле «Цвет», ни в
 * названии) ИИ один раз смотрит лист из фото этой машины: отчёты рабочей группы, архив карточки, инвентаризация —
 * и называет цвет кузова. Уверен — цвет сам записывается в карточку («Сделал сам», «Отменить»); нет — подождёт новых
 * фото, никого не спрашивает. Введённое человеком не трогает. По 20 машин за проверку, в часы проверки фото.
 * ============================================================================
 */
import fs from 'node:fs';
import path from 'node:path';
import * as db from './db.js';
import { config } from './config.js';
import { DAY_MS } from './util.js';
import { plateKey } from './fleet.js';
import { listVehicles, getVehicle } from './fleetStore.js';
import { isSold } from './sold.js';
import { mediaFile } from './journal/journal.js';
import { mediaPath } from './vehicleMedia.js';
import { COLOUR_LIST, vehicleColours, vehicleModel } from './vehicleNames.js';

const KEY = 'analyst.colours';
const INVENTORY_DIR = path.join(config.dataDir, 'inventory');
const PER_PASS = 20;
const PHOTOS = 6;              // фото машины на листе
const SURE = 85;               // увереннее — пишем в карточку
const TRIES = 4;               // не увидел — ещё раз, только когда появятся новые фото
const AGAIN_MS = 3 * DAY_MS;
const MAX_BYTES = 5 * 1024 * 1024;

const q = {
  group: db.raw.prepare(`SELECT a.media_id AS id, a.message_id, a.ts, m.mime, p.plate, COALESCE(m.report_id, m.message_id) AS report
    FROM analyst_photo_reads a JOIN wa_media m ON m.id = a.media_id JOIN wa_message_plates p ON p.message_id = COALESCE(m.report_id, m.message_id)
    WHERE a.kind = 'vehicle' AND a.error IS NULL ORDER BY a.ts DESC`),
  archive: db.raw.prepare("SELECT id, vehicle_id, at, file FROM vehicle_media WHERE file != '' AND kind IN ('issue', 'return', 'swap', 'service', 'other') ORDER BY at DESC"),
  stock: db.raw.prepare("SELECT id, at, file, plates FROM inventory_photos WHERE file != '' AND state = 'done' ORDER BY at DESC")
};
const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const load = () => parse(db.getSetting(KEY) || '{}', {});

/** Фото каждой машины, новые первыми: Map(vehicleId → [{ src, id, at, file | mediaId, messageId }]) */
export function photosByVehicle(list = listVehicles()) {
  const byKey = new Map(list.map((v) => [plateKey(v.plate), v.id]));
  const out = new Map();
  const add = (id, p) => { if (!id) return; if (!out.has(id)) out.set(id, []); out.get(id).push(p); };
  // Отчёт об одной машине: в отчёте о двух — чьё фото, неизвестно
  const rows = q.group.all();
  const cars = new Map();
  for (const r of rows) { if (!cars.has(r.report)) cars.set(r.report, new Set()); cars.get(r.report).add(plateKey(r.plate)); }
  for (const r of rows) if (cars.get(r.report).size === 1) add(byKey.get(plateKey(r.plate)), { src: 'group', id: `g${r.id}`, at: r.ts, mediaId: r.id, messageId: r.message_id, mime: r.mime });
  for (const r of q.archive.all()) add(r.vehicle_id, { src: 'archive', id: `a${r.id}`, at: r.at, file: mediaPath(r.file) });
  for (const r of q.stock.all()) {
    // На снимке одна машина: иначе непонятно, чей цвет
    const seen = parse(r.plates, []);
    for (const p of seen.length === 1 ? seen : []) if (p.legible === 'clear' && p.number) add(byKey.get(plateKey(p.number)), { src: 'stock', id: `s${r.id}`, at: r.at, file: path.join(INVENTORY_DIR, path.basename(r.file)) });
  }
  for (const l of out.values()) l.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return out;
}

function imageOf(p) {
  try {
    const f = p.file || mediaFile(p.mediaId)?.path;
    const buf = f ? fs.readFileSync(f) : null;
    return buf?.length && buf.length <= MAX_BYTES ? { type: /^image\/(png|webp|gif)$/.test(p.mime || '') ? p.mime : 'image/jpeg', data: buf.toString('base64') } : null;
  } catch { return null; }
}

/** Фото для листа: из разных отчётов и мест, не шесть кадров одной выдачи */
function pickPhotos(list) {
  const groups = new Map();
  for (const p of list) { const k = p.messageId || `${p.src}:${String(p.at).slice(0, 10)}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(p); }
  const out = [];
  for (let i = 0; out.length < PHOTOS && i < 4; i += 1) for (const g of groups.values()) if (g[i] && out.length < PHOTOS) out.push(g[i]);
  return out;
}

const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['seen', 'colour', 'sure'],
  properties: {
    seen: { type: 'boolean', description: 'true if the painted body of this vehicle is visible on at least one photo' },
    colour: { type: 'string', enum: [...COLOUR_LIST, 'unknown'], description: 'Main body colour' },
    sure: { type: 'integer', description: '0–100: how sure you are about the colour of THIS vehicle' }
  }
};
const SYSTEM = `You name the body colour of a rental vehicle (car, scooter or motorcycle) from photos taken by the staff of a rental company.
- The colour is the main painted colour of the body panels. Ignore the seat, wheels, black plastic, luggage box, stickers, reflections and light.
- "grey" includes dark grey and graphite; "silver" only for a light metallic silver; matte black is "black"; pearl white is "white"; navy is "blue".
- Photos may be mixed up: some can show another vehicle, a person or a document. Judge only the vehicle of the named model (and plate, when it is visible).
- If this vehicle is not visible, the photos show it in different colours, or the light makes the colour doubtful, answer with a low "sure". Never guess.`;

async function aiColour(v, images, sheet) {
  const { askStructured, photoContent } = await import('./ai/claude.js');
  const what = `Vehicle: ${vehicleModel(v)}, plate number ${v.plate}. What colour is it?`;
  const content = sheet
    ? [{ type: 'text', text: `One sheet with ${images.length} numbered photos.` }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: sheet } }, { type: 'text', text: what }]
    : photoContent(images.slice(0, 2), what);
  const { result } = await askStructured({ system: SYSTEM, content, schema: SCHEMA, purpose: 'analyst_photo_sort', bot: 'analyst', helper: true, effort: 'low', staff: null });
  return result || null;
}

/** Кому посмотреть цвет сейчас: цвета нет, фото есть, ещё не смотрели (или не увидели, а фото стали новее) */
export function colourQueue(now = Date.now()) {
  const list = listVehicles().filter((v) => !isSold(v.plate) && !vehicleColours(v).length);
  if (!list.length) return [];
  const photos = photosByVehicle(list);
  const seen = load();
  return list.map((v) => ({ v, photos: photos.get(v.id) || [], was: seen[v.id] || null })).filter(({ photos: p, was }) => p.length
    && (!was || (!(was.colour && was.sure >= SURE) && was.n < TRIES && now - was.at >= AGAIN_MS && String(p[0].at) > String(was.last))));
}

/** Посмотреть цвета (до 20 машин). ai — для тестов: { colour(v, images), sheet(images) } → сколько машин посмотрел */
export async function readColours(now = Date.now(), { ai = {} } = {}) {
  let n = 0;
  for (const { v, photos, was } of colourQueue(now).slice(0, PER_PASS)) {
    const used = [];
    const images = [];
    for (const p of pickPhotos(photos)) { const img = imageOf(p); if (img) { used.push(p); images.push(img); } }
    let r = null;
    if (images.length) {
      const sheet = await (ai.sheet || (await import('./analystPhotos.js')).makeSheet)(images).catch(() => null);
      r = await (ai.colour || aiColour)(v, images, sheet);
    }
    const colour = r?.seen && COLOUR_LIST.includes(r.colour) ? r.colour : null;
    const group = used.find((p) => p.src === 'group');
    const all = load();
    all[v.id] = { at: now, n: (was?.n || 0) + 1, last: photos[0].at, colour, sure: colour ? Math.max(0, Math.min(100, Math.round(Number(r.sure) || 0))) : 0,
      day: used[0]?.at || photos[0].at, src: used[0]?.src || null, ...(group ? { photo: { mediaId: group.mediaId, messageId: group.messageId } } : {}) };
    db.setSetting(KEY, JSON.stringify(all));
    if (images.length) n += 1;
  }
  return n;
}

const title = (c) => c[0].toUpperCase() + c.slice(1);
/** Предложения: цвет в пустое поле карточки (правило photo_colour, kind 'field' — делает и отменяет analystPhotos.js) */
export function colourProposals(out) {
  for (const [id, s] of Object.entries(load())) {
    if (!s.colour || s.sure < SURE) continue;
    const v = getVehicle(Number(id));
    if (!v || vehicleColours(v).length) continue;
    out.push({ key: `photo:${v.id}:colour:${s.colour}`, rule: 'photo_colour', kind: 'field', target: `veh:${v.id}`, confidence: 92,
      data: { vehicleId: v.id, plate: v.plate, model: vehicleModel(v), field: 'color', value: title(s.colour), at: s.day,
        from: s.photo ? `carphoto:${s.photo.messageId}` : 'carphoto', photo: s.photo || {} } });
  }
}
