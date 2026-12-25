/**
 * ============================================================================
 * 📋 Инвентаризация парка по фото (решение владельца 25.12)
 * ============================================================================
 * Сотрудник проходит по салону и цеху, снимает госномера и загружает все фото разом (до 150 за раз, можно частями,
 * с телефона и компьютера, хоть вдвоём — проверка общая). Дальше:
 *   1. ИИ Аналитика читает номера на каждом фото (ai/plates.js), на одном фото может быть несколько машин.
 *   2. Номер сверяется с парком и моделью (inventoryMatch.js); сомнение — «❓» с вариантами, решает человек.
 *   3. Сверяем с тем, что должно стоять у нас: всё, что не в аренде и не на внешней стоянке.
 *      «✅ Сошлось: 47 из 47» или «⚠ Не сошлось: 3» и группы: не хватает, стоит здесь, а по порталу в аренде,
 *      не наша, номер не прочитан, на месте.
 *   4. Завершили (кнопкой или сама через 2 часа без новых фото) — итог замораживается и остаётся в истории.
 *      Дальше Аналитик ищет ответ в отчётах; чего не нашёл — отмечают здесь кнопками (analystInventory.js).
 * Статусы техники инвентаризация не меняет. Сфотографировали меньше 60 % — «неполная», Аналитик её не разбирает.
 * Напоминание — по вторникам и пятницам в «🏠 Мой день» менеджера и механика, пока не проведут.
 * ============================================================================
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';
import * as db from './db.js';
import { HttpError, sendJson, readJson, readBody } from './http.js';
import { isGuest, isExternal, roleOf } from './roles.js';
import { isAiRole } from './access.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { DAY_MS, bangkokDay, nowIso } from './util.js';
import { getPortalSnapshot, plateKey } from './fleet.js';
import { canonKey, oldPlatesOf } from './plateAlias.js';
import { isSold } from './sold.js';
import { listParkings } from './parkings.js';
import { listVehicles } from './fleetStore.js';
import { photoMeta } from './photoCheck.js';
import { captionPhotos, compare, lastPlannedDay, rentOver, EXPLAINED, PARTIAL_SHARE } from './inventoryMatch.js';

export const DIR = path.join(config.dataDir, 'inventory');
const MAX_SHOT = 6 * 1024 * 1024;
const MAX_THUMB = 200 * 1024;
export const MAX_PHOTOS = 150;
const READERS = 4;                       // столько фото читаем одновременно
const TRIES = 3;                         // сбой связи с ИИ — повторяем
const IDLE_MS = 2 * 3600000;             // нет новых фото и ответов — завершаем сами
const REOPEN_MS = DAY_MS;                // дополнить завершённую можно в течение суток
const KEEP_PHOTOS_MS = 60 * DAY_MS;      // фото храним 60 дней, итоги — всегда
const RETRY_CODES = new Set(['ai_busy', 'ai_unreachable', 'ai_failed']);
// Ответы человека по расхождению
const ANSWERS = new Set(['other_place', 'other_service', 'unknown', 'visit', 'here']);

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const clip = (s, n = 200) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const who = (staff) => staff?.name || staff?.email || '';

let Q = null;
const q = () => Q || (Q = {
  add: db.raw.prepare('INSERT INTO inventories (at, by_email, by_name, last_at) VALUES (?, ?, ?, ?)'),
  one: db.raw.prepare('SELECT * FROM inventories WHERE id = ?'),
  open: db.raw.prepare('SELECT * FROM inventories WHERE finished_at IS NULL ORDER BY id DESC LIMIT 1'),
  last: db.raw.prepare('SELECT * FROM inventories ORDER BY id DESC LIMIT 1'),
  list: db.raw.prepare('SELECT * FROM inventories WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT ?'),
  touch: db.raw.prepare('UPDATE inventories SET last_at = ? WHERE id = ?'),
  answers: db.raw.prepare('UPDATE inventories SET answers = ? WHERE id = ?'),
  finish: db.raw.prepare('UPDATE inventories SET finished_at = ?, finished_by = ?, result = ? WHERE id = ?'),
  drop: db.raw.prepare('DELETE FROM inventories WHERE id = ?'),
  addPhoto: db.raw.prepare('INSERT INTO inventory_photos (inv_id, at, by_email, by_name, file, sha, shot_at) VALUES (?, ?, ?, ?, ?, ?, ?)'),
  photo: db.raw.prepare('SELECT * FROM inventory_photos WHERE id = ?'),
  photos: db.raw.prepare('SELECT * FROM inventory_photos WHERE inv_id = ? ORDER BY id'),
  bySha: db.raw.prepare('SELECT id FROM inventory_photos WHERE inv_id = ? AND sha = ? LIMIT 1'),
  count: db.raw.prepare('SELECT COUNT(*) AS n FROM inventory_photos WHERE inv_id = ?'),
  waiting: db.raw.prepare("SELECT id FROM inventory_photos WHERE state IN ('queued', 'reading') ORDER BY id"),
  setState: db.raw.prepare('UPDATE inventory_photos SET state = ?, tries = ?, error = ?, plates = ? WHERE id = ?'),
  setPicks: db.raw.prepare('UPDATE inventory_photos SET picks = ? WHERE id = ?'),
  setThumb: db.raw.prepare('UPDATE inventory_photos SET thumb = ? WHERE id = ?'),
  dropPhoto: db.raw.prepare('DELETE FROM inventory_photos WHERE id = ?'),
  old: db.raw.prepare("SELECT id, file, thumb FROM inventory_photos WHERE at < ? AND file != ''"),
  gone: db.raw.prepare("UPDATE inventory_photos SET file = '', thumb = NULL WHERE id = ?")
});

/* ------------------------------------------------------------ Права */

/** Проводить может любой свой сотрудник; гость, агент и инвестор — нет (по роли: у владельца тоже бывает доля инвестора) */
export function mayInventory(staff) {
  if (!staff) return false;
  if (isOwnerOrAdmin(staff)) return true;
  const role = roleOf(staff);
  return Boolean(role) && !['none', 'agent', 'investor'].includes(role) && !isAiRole(role) && !isGuest(staff) && !isExternal(staff);
}
function need(staff) {
  if (!mayInventory(staff)) throw new HttpError(403, 'no_access');
}

/* ------------------------------------------------------------ Сверка */

/** Где стоит техника (внешняя стоянка), в снимке статусов нет — берём из карточек */
export function withParking(cars) {
  const places = new Map(listParkings().map((p) => [p.id, { id: p.id, name: p.name }]));
  const at = new Map(listVehicles().filter((v) => v.parkingId).map((v) => [v.id, places.get(v.parkingId) || null]));
  return cars.map((c) => ({ ...c, parking: at.get(c.vehicleId) || null }));
}
async function snapshotCars() {
  return withParking(((await getPortalSnapshot())?.cars || []).filter((c) => c.vehicleId));
}
const fleetOf = (cars) => cars.map((c) => {
  const key = plateKey(c.plate);
  return { vehicleId: c.vehicleId, key, keys: [key, ...oldPlatesOf(canonKey(key))], plate: c.plate, model: c.model || '', type: c.type || null };
});
const isHere = (c) => c.status !== 'rent' && !c.parking;

/** Когда начали снимать: фото могли сделать раньше, чем загрузить (не больше чем за 12 часов) */
function sinceOf(inv, photos) {
  const from = Date.parse(inv.at) - 12 * 3600000;
  const shots = photos.map((p) => Date.parse(p.shot_at || '')).filter((ms) => Number.isFinite(ms) && ms >= from);
  return new Date(Math.min(Date.parse(inv.at), ...shots)).toISOString();
}

/** Сверка идущей инвентаризации: подписи к фото и группы */
function calc(inv, photos, cars) {
  // Не прочиталось (сбой, лимит ИИ) — машину можно указать руками, как у фото без номера
  const failed = new Set(photos.filter((p) => p.state === 'error').map((p) => p.id));
  const read = photos.filter((p) => ['done', 'error'].includes(p.state)).map((p) => ({ id: p.id, plates: parse(p.plates, []), picks: parse(p.picks, {}) }));
  const here = new Set(cars.filter(isHere).map((c) => c.vehicleId));
  const rented = new Set(cars.filter((c) => c.status === 'rent').map((c) => c.vehicleId));
  const { captions, seen } = captionPhotos(read, fleetOf(cars), here, rented, isSold);
  const groups = compare({ cars, seen, answers: parse(inv.answers, {}), since: sinceOf(inv, photos), day: bangkokDay(Date.now()) });
  const pick = (status) => Object.entries(captions).flatMap(([id, list]) => list.filter((c) => c.status === status).map((c) => ({ photo: Number(id), ...c })));
  // Не наши — один раз по номеру; фото, где машины нет совсем, — тоже «не прочитал»
  const strangers = [...new Map(pick('not_ours').map((c) => [c.number || `${c.photo}:${c.i}`, c])).values()];
  const blank = read.filter((p) => !captions[p.id].length).map((p) => ({ photo: p.id, i: null, number: '', read: '', model: '', status: 'unsure', why: failed.has(p.id) ? 'failed' : 'empty', vehicle: null, candidates: [] }));
  const skipped = new Set(photos.filter((p) => parse(p.picks, {}).empty).map((p) => p.id));
  const unsure = [...pick('unsure'), ...blank.filter((x) => !skipped.has(x.photo))];
  return { ...groups, captions, strangers, unsure, open: groups.open + unsure.filter(isOpenAsk).length };
}

// Фото без техники и номер, который виден не полностью, — не расхождение: показываем, но «Сошлось» не портит
function isOpenAsk(x) { return !['empty', 'cut'].includes(x.why); }
const LISTS = ['missing', 'repair', 'rentHere', 'moved', 'external', 'late', 'ok', 'strangers', 'unsure'];
/** Замороженный итог + ответы, которые пришли уже после завершения (в портале, в группе, из отчётов) */
function frozen(inv) {
  const r = parse(inv.result, null) || {};
  const answers = parse(inv.answers, {});
  const out = { expected: r.expected || 0, found: r.found || 0, partial: Boolean(r.partial), captions: r.captions || {} };
  for (const k of LISTS) out[k] = r[k] || [];
  for (const k of ['missing', 'rentHere']) out[k] = out[k].map((x) => ({ ...x, answer: answers[x.vehicleId] || null }));
  out.open = [...out.missing, ...out.rentHere].filter((x) => !EXPLAINED.has(x.answer?.a)).length + out.unsure.filter(isOpenAsk).length;
  return out;
}

const photoView = (p, captions) => ({ id: p.id, at: p.at, by: p.by_name || '', state: p.state, error: p.error || null,
  file: Boolean(p.file), thumb: Boolean(p.thumb), items: captions[p.id] || [], empty: Boolean(parse(p.picks, {}).empty) });

async function viewOf(inv, staff) {
  const photos = q().photos.all(inv.id);
  const open = !inv.finished_at;
  const c = open ? calc(inv, photos, await snapshotCars()) : frozen(inv);
  const { captions, ...groups } = c;
  const { questionOf } = await import('./analystInventory.js');
  return { id: inv.id, at: inv.at, by: inv.by_name || '', finishedAt: inv.finished_at, finishedBy: inv.finished_by || null, mine: Boolean(inv.by_email && inv.by_email === staff?.email),
    reading: photos.filter((p) => ['queued', 'reading'].includes(p.state)).length, failed: photos.filter((p) => p.state === 'error').length,
    canReopen: !open && q().last.get()?.id === inv.id && Date.now() - Date.parse(inv.finished_at) < REOPEN_MS,
    ...groups, openCount: groups.open, open, photos: photos.map((p) => photoView(p, captions)), question: open ? null : questionOf(inv.id) };
}

/** Строка истории */
function shortOf(inv) {
  const f = frozen(inv);
  return { id: inv.id, at: inv.at, by: inv.by_name || '', finishedAt: inv.finished_at, expected: f.expected, found: f.found, partial: f.partial,
    missing: f.missing.length, rentHere: f.rentHere.length, strangers: f.strangers.length, unsure: f.unsure.length, open: f.open };
}

/* ------------------------------------------------------------ Чтение фото */

let reader = null;
/** Для тестов: вместо ИИ */
export const _setReader = (fn) => { reader = fn; };
let working = 0;
const queue = [];
const idle = [];
/** Дождаться, пока все фото прочитаны (тесты) */
export const whenRead = () => (working || queue.length ? new Promise((ok) => idle.push(ok)) : Promise.resolve());

function enqueue(id) {
  if (!queue.includes(id)) queue.push(id);
  pump();
}
function pump() {
  while (working < READERS && queue.length) {
    working += 1;
    readPhoto(queue.shift()).catch((err) => console.error('Inventory: reading failed:', err.message)).finally(() => {
      working -= 1;
      pump();
      if (!working && !queue.length) idle.splice(0).forEach((ok) => ok());
    });
  }
}

/** Ответ ИИ → то, что сохраняем: номер — только 1–4 цифры */
const cleanPlates = (list) => (Array.isArray(list) ? list : []).slice(0, 20).map((x) => {
  const number = String(x?.number || '').replace(/\D/g, '');
  const ok = number.length >= 1 && number.length <= 4;
  return { number: ok ? number : '', plate: clip(x?.plate, 30), legible: ok && ['clear', 'partly'].includes(x?.legible) ? x.legible : 'no',
    kind: ['car', 'scooter', 'motorcycle'].includes(x?.kind) ? x.kind : 'unknown', brand: clip(x?.brand, 40), model: clip(x?.model, 60) };
});

async function readPhoto(id) {
  const p = q().photo.get(id);
  if (!p || p.state === 'done' || !p.file) return;
  q().setState.run('reading', p.tries, null, null, id);
  try {
    const image = { type: 'image/jpeg', data: fs.readFileSync(path.join(DIR, p.file)).toString('base64') };
    const models = [...new Set((await snapshotCars()).map((c) => c.model).filter(Boolean))].sort();
    const read = reader || (await import('./ai/plates.js')).readPlates;
    const plates = cleanPlates(await read(image, models, p));
    q().setState.run('done', p.tries + 1, null, JSON.stringify(plates), id);
  } catch (err) {
    const code = err.code || 'failed';
    const tries = p.tries + 1;
    if (RETRY_CODES.has(code) && tries < TRIES) {
      q().setState.run('queued', tries, code, null, id);
      setTimeout(() => enqueue(id), 5000 * tries).unref?.();
      return;
    }
    console.error(`Inventory: photo #${id}:`, code, err.detail || err.message || '');
    q().setState.run('error', tries, code, null, id);
  }
}

/* ------------------------------------------------------------ Маршруты */

const invOf = (id) => {
  const inv = q().one.get(Number(id) || 0);
  if (!inv) throw new HttpError(404, 'not_found');
  return inv;
};
const openInv = (id) => {
  const inv = invOf(id);
  if (inv.finished_at) throw new HttpError(409, 'finished');
  return inv;
};

/** GET /api/staff/inventory?id= — идущая (или последняя, или выбранная из истории) проверка, история, напоминание */
export async function inventoryGet(staff, req, res, url) {
  need(staff);
  const asked = Number(url.searchParams.get('id')) || 0;
  const open = q().open.get() || null;
  const inv = asked ? invOf(asked) : open || q().last.get() || null;
  const cars = await snapshotCars();
  sendJson(res, 200, {
    openId: open?.id || null,
    view: inv ? await viewOf(inv, staff) : null,
    history: q().list.all(20).map(shortOf),
    due: inventoryDue(),
    expected: cars.filter(isHere).length,
    max: MAX_PHOTOS,
    cars: cars.map((c) => ({ id: c.vehicleId, plate: c.plate, model: c.model || '' })).sort((a, b) => a.model.localeCompare(b.model) || String(a.plate).localeCompare(String(b.plate))),
    places: listParkings().filter((p) => !p.archived).map((p) => p.name)
  });
}

/** POST /api/staff/inventory/photo?ph=&sha=&shot= — фото (JPEG телом); нет идущей проверки — начинается новая */
export async function inventoryPhotoAdd(staff, req, res, url) {
  need(staff);
  const buffer = await readBody(req, MAX_SHOT);
  if (buffer.length < 1000 || buffer[0] !== 0xff || buffer[1] !== 0xd8) throw new HttpError(400, 'bad_photo');
  const at = nowIso();
  const inv = q().open.get() || q().one.get(q().add.run(at, staff.email || null, who(staff), at).lastInsertRowid);
  const meta = photoMeta(url);
  // Тот же файл второй раз (загрузили дважды) — не читаем и не платим
  const same = meta.sha ? q().bySha.get(inv.id, meta.sha) : null;
  if (same) return sendJson(res, 200, { ok: true, inv: inv.id, id: same.id, same: true });
  if (q().count.get(inv.id).n >= MAX_PHOTOS * 2) throw new HttpError(400, 'too_many_photos');
  const file = `i${inv.id}-${Date.now()}-${crypto.randomBytes(5).toString('hex')}.jpg`;
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, file), buffer);
  const id = Number(q().addPhoto.run(inv.id, at, staff.email || null, who(staff), file, meta.sha, meta.shot).lastInsertRowid);
  q().touch.run(at, inv.id);
  enqueue(id);
  sendJson(res, 200, { ok: true, inv: inv.id, id });
}

/**
 * POST /api/staff/inventory/trouble { lost, count, error, mb } — телефон не смог загрузить часть фото: причину — в журнал
 * сервера (Настройки → Сервер), иначе её видно только на экране сотрудника
 */
export async function inventoryTrouble(staff, req, res) {
  need(staff);
  const b = await readJson(req);
  const word = (v, max) => String(v ?? '').replace(/[^\p{L}\p{N} .,:;()/_-]+/gu, ' ').trim().slice(0, max);
  const count = Object.entries(b.count && typeof b.count === 'object' ? b.count : {}).slice(0, 5).map(([k, n]) => `${word(k, 30)} ${Number(n) || 0}`).join(', ');
  console.warn(`Inventory: ${Number(b.lost) || 0} photos not uploaded from the phone (${count}) — ${word(b.error, 160)}, up to ${Number(b.mb) || 0} MB; ${word(req.headers['user-agent'], 160)}`);
  sendJson(res, 200, { ok: true });
}

/** POST /api/staff/inventory/thumb?id= — маленькая копия для списка (её делает телефон) */
export async function inventoryThumbAdd(staff, req, res, url) {
  need(staff);
  const p = q().photo.get(Number(url.searchParams.get('id')) || 0);
  if (!p?.file) throw new HttpError(404, 'not_found');
  const buffer = await readBody(req, MAX_THUMB);
  if (buffer[0] !== 0xff || buffer[1] !== 0xd8) throw new HttpError(400, 'bad_photo');
  const thumb = p.file.replace(/\.jpg$/, '-t.jpg');
  fs.writeFileSync(path.join(DIR, thumb), buffer);
  q().setThumb.run(thumb, p.id);
  sendJson(res, 200, { ok: true });
}

/** GET /api/staff/inventory/photo?id=&s=1 — фото (s=1 — маленькое) */
export async function inventoryPhotoGet(staff, req, res, url) {
  need(staff);
  const p = q().photo.get(Number(url.searchParams.get('id')) || 0);
  if (!p?.file) throw new HttpError(404, 'not_found');
  const file = url.searchParams.get('s') === '1' && p.thumb ? p.thumb : p.file;
  res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=86400' });
  fs.createReadStream(path.join(DIR, file)).on('error', () => res.end()).pipe(res);
}

function removeFiles(p) {
  for (const f of [p.file, p.thumb]) if (f) fs.rmSync(path.join(DIR, f), { force: true });
}

/**
 * POST /api/staff/inventory/act { act, id, … }:
 *  pick { photo, i, vehicleId } — «это такая-то наша»; no { photo, i } — «не наша»; skip { photo, i } — «не считать»
 *  (i = null — на фото машину не нашли); clear { photo, i } — вернуть как прочитал ИИ; undo { photo } — убрать все правки фото;
 *  answer { vehicleId, a, note } — где машина (a = '' — убрать ответ); reread { photo }; remove { photo };
 *  finish; reopen — дополнить; drop — удалить начатую
 */
export async function inventoryAct(staff, req, res) {
  need(staff);
  const b = await readJson(req);
  const act = String(b.act || '');
  const at = nowIso();
  if (['pick', 'no', 'skip', 'clear', 'undo', 'reread', 'remove'].includes(act)) {
    const p = q().photo.get(Number(b.photo) || 0);
    if (!p) throw new HttpError(404, 'not_found');
    const inv = openInv(p.inv_id);
    const picks = parse(p.picks, {});
    if (act === 'reread') {
      q().setState.run('queued', 0, null, null, p.id);
      enqueue(p.id);
    } else if (act === 'remove') {
      removeFiles(p);
      q().dropPhoto.run(p.id);
    } else if (act === 'undo') {
      q().setPicks.run('{}', p.id);
    } else {
      const i = b.i === null || b.i === undefined || b.i === '' ? null : String(b.i);
      const vehicleId = Number(b.vehicleId) || 0;
      if (act === 'pick' && !(await snapshotCars()).some((c) => c.vehicleId === vehicleId)) throw new HttpError(400, 'unknown_vehicle');
      const added = /^add:(\d+)$/.exec(i || '');
      if (added) picks.add = (picks.add || []).filter((id) => id !== Number(added[1]));
      if (act === 'pick') {
        if (i === null || added) picks.add = [...new Set([...(picks.add || []), vehicleId])];
        else picks[i] = { vehicleId, by: who(staff) };
      } else if (i === null) picks.empty = act !== 'clear';
      else if (!added) {
        if (act === 'clear') delete picks[i];
        else picks[i] = { [act]: 1, by: who(staff) };
      }
      q().setPicks.run(JSON.stringify(picks), p.id);
    }
    q().touch.run(at, inv.id);
    return sendJson(res, 200, { ok: true, view: await viewOf(q().one.get(inv.id), staff) });
  }
  const inv = act === 'drop' || act === 'finish' ? openInv(b.id) : invOf(b.id);
  if (act === 'answer') {
    const a = String(b.a || '');
    if (a && !ANSWERS.has(a)) throw new HttpError(400, 'bad_answer');
    saveAnswer(inv.id, Number(b.vehicleId) || 0, a ? { a, note: clip(b.note, 120), by: who(staff), at, src: 'portal' } : null);
    if (!inv.finished_at) q().touch.run(at, inv.id);
  } else if (act === 'finish') {
    if (q().photos.all(inv.id).some((p) => ['queued', 'reading'].includes(p.state))) throw new HttpError(409, 'still_reading');
    await finishInventory(inv, who(staff));
  } else if (act === 'reopen') {
    if (!inv.finished_at || q().last.get()?.id !== inv.id || Date.now() - Date.parse(inv.finished_at) > REOPEN_MS) throw new HttpError(409, 'too_late');
    q().finish.run(null, null, null, inv.id);
    q().touch.run(at, inv.id);
  } else if (act === 'drop') {
    // Удалить чужую начатую проверку — только владелец и админ
    if (!isOwnerOrAdmin(staff) && inv.by_email !== staff.email) throw new HttpError(403, 'no_access');
    for (const p of q().photos.all(inv.id)) { removeFiles(p); q().dropPhoto.run(p.id); }
    q().drop.run(inv.id);
    return sendJson(res, 200, { ok: true, view: null });
  } else throw new HttpError(400, 'bad_action');
  sendJson(res, 200, { ok: true, view: await viewOf(q().one.get(inv.id), staff) });
}

/** Ответ по машине (человек, группа или отчёт); null — убрать */
export function saveAnswer(invId, vehicleId, answer) {
  const inv = q().one.get(invId);
  if (!inv || !vehicleId) return;
  const answers = parse(inv.answers, {});
  if (answer) answers[vehicleId] = answer;
  else delete answers[vehicleId];
  q().answers.run(JSON.stringify(answers), invId);
}

export async function finishInventory(inv, by) {
  const c = calc(inv, q().photos.all(inv.id), await snapshotCars());
  const { open, ...result } = c;
  q().finish.run(nowIso(), by, JSON.stringify(result), inv.id);
  console.log(`Inventory #${inv.id} finished${by ? '' : ' by itself'}: ${c.found} of ${c.expected}, missing ${c.missing.length}, here but rented ${c.rentHere.length}, open ${open}${c.partial ? ', partial' : ''}`);
}

/**
 * Итоги проверок, завершённых до правил 25.12: ремонт — не «не хватает», обрезанный номер — не «не наша», вышел срок
 * аренды — не оформлен возврат. Один раз (oneOffFixes.js); машины и ответы не меняются. Возвращает, сколько поправил
 */
export function refreshOldResults() {
  let n = 0;
  for (const { id } of q().list.all(100)) {
    const inv = q().one.get(id);
    const r = parse(inv.result, null);
    if (!r || r.repair) continue;
    const day = bangkokDay(Date.parse(inv.finished_at));
    const plates = new Map(q().photos.all(id).map((p) => [p.id, parse(p.plates, [])]));
    const cut = (c, photo) => c.status === 'not_ours' && !c.picked && c.why !== 'sold' && plates.get(Number(photo))?.[c.i]?.legible === 'partly';
    const asCut = (c) => ({ ...c, status: 'unsure', why: 'cut', candidates: [] });
    r.repair = (r.missing || []).filter((x) => x.status === 'service');
    r.missing = (r.missing || []).filter((x) => x.status !== 'service');
    r.expected = (r.expected || 0) - r.repair.length;
    r.rentHere = (r.rentHere || []).map((x) => ({ ...x, over: rentOver(x.until, day) }));
    r.unsure = [...(r.unsure || []), ...(r.strangers || []).filter((c) => cut(c, c.photo)).map(asCut)];
    r.strangers = (r.strangers || []).filter((c) => !cut(c, c.photo));
    for (const [photo, list] of Object.entries(r.captions || {})) r.captions[photo] = list.map((c) => (cut(c, photo) ? asCut(c) : c));
    r.partial = r.expected > 0 && r.found < Math.ceil(r.expected * PARTIAL_SHARE);
    q().finish.run(inv.finished_at, inv.finished_by, JSON.stringify(r), id);
    n += 1;
  }
  return n;
}

/* ------------------------------------------------------------ Аналитику и «Моему дню» */

/** Последняя завершённая полная проверка (не старше days дней) с её расхождениями — analystInventory.js */
export function lastFinished(now = Date.now(), days = 3) {
  const inv = q().last.get();
  if (!inv?.finished_at || now - Date.parse(inv.finished_at) > days * DAY_MS) return null;
  const f = frozen(inv);
  return f.partial || !f.found ? null : { id: inv.id, at: inv.at, finishedAt: inv.finished_at, by: inv.by_name || '', byEmail: inv.by_email || null, ...f };
}
/** Расхождения проверки, которые ещё не объяснены */
export function openOf(invId) {
  const inv = q().one.get(Number(invId) || 0);
  if (!inv?.finished_at) return [];
  const f = frozen(inv);
  return [...f.missing.map((x) => ({ ...x, type: 'missing' })), ...f.rentHere.map((x) => ({ ...x, type: 'rent' }))].filter((x) => !EXPLAINED.has(x.answer?.a));
}

/** Пора провести? Последний вторник или пятница прошли без полной проверки. null — не пора */
export function inventoryDue(now = Date.now()) {
  const day = lastPlannedDay(bangkokDay(now));
  const done = q().list.all(10).find((inv) => !parse(inv.result, {}).partial);
  if (done && bangkokDay(Date.parse(done.finished_at)) >= day) return null;
  const open = q().open.get();
  return { day, last: done ? bangkokDay(Date.parse(done.finished_at)) : null, going: Boolean(open), by: open?.by_name || null };
}

/** Строка во «Входящих» «🏠 Моего дня» */
export function inventoryItems(now = Date.now()) {
  const due = inventoryDue(now);
  return due ? [{ kind: 'inventory', ...due }] : [];
}

/* ------------------------------------------------------------ Фоном */

/** Забытые — завершить (или убрать пустые), старые фото — стереть */
export async function tickInventory(now = Date.now()) {
  const inv = q().open.get();
  if (inv && now - Date.parse(inv.last_at) > IDLE_MS) {
    if (!q().count.get(inv.id).n) q().drop.run(inv.id);
    else if (!working && !queue.length) await finishInventory(inv, null);
  }
  for (const p of q().old.all(new Date(now - KEEP_PHOTOS_MS).toISOString())) {
    removeFiles(p);
    q().gone.run(p.id);
  }
}

let timer = null;
export function startInventory() {
  if (timer) return;
  // Перезапустились посреди чтения — дочитать
  for (const r of q().waiting.all()) enqueue(r.id);
  const run = () => tickInventory().catch((err) => console.error('Inventory:', err.message));
  timer = setInterval(run, 5 * 60000);
  timer.unref?.();
}
