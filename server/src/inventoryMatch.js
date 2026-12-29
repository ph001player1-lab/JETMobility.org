/**
 * ============================================================================
 * 📋 Инвентаризация — правила сверки (решение владельца 25.12), без базы и ИИ
 * ============================================================================
 *  - номер с фото → машина парка. В парке десятки пар номеров с разницей в одну цифру (9564 и 9565), поэтому
 *    номер сверяется ещё и с моделью, а при сомнении — вопрос с вариантами, а не догадка;
 *  - номер виден не полностью и ни к одной нашей не подошёл — «не разглядел», а не «не наша»;
 *  - что должно стоять у нас (не в аренде и не на внешней стоянке) ↔ что на фото → группы результата. Техника в
 *    ремонте может быть в чужом сервисе: не нашли на фото — не пропала; срок аренды вышел, а она здесь — не
 *    оформлен возврат.
 * Фото, чтение, кнопки — inventory.js; вопросы в рабочую группу — analystInventory.js
 * ============================================================================
 */
import { plateParts } from './plateTwins.js';

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9а-яё]/gi, '');
const digitsOf = (s) => String(s || '').replace(/\D/g, '');
const isCar = (type) => type === 'car';

// Сфотографировали меньше этой доли — инвентаризация неполная: в группе не спрашиваем
export const PARTIAL_SHARE = 0.6;
// Объяснения, после которых расхождения больше нет
export const EXPLAINED = new Set(['other_place', 'other_service', 'here', 'visit', 'returned', 'rented', 'repair', 'sold']);

/** Номера отличаются одной цифрой: другая цифра на том же месте или одной цифры не видно с краю */
export function nearPlate(a, b) {
  if (!a || !b || a === b) return false;
  if (a.length === b.length) {
    let diff = 0;
    for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) diff += 1;
    return diff === 1;
  }
  const [long, short] = a.length > b.length ? [a, b] : [b, a];
  return short.length >= 3 && long.length - short.length === 1 && (long.startsWith(short) || long.endsWith(short));
}

/** Обрезанный номер (видно 1–2 цифры) — начало или конец номера машины */
const cutOf = (num, key) => num.length <= 2 && key.length > num.length && (key.startsWith(num) || key.endsWith(num));

/** Модель на фото ↔ машина парка: 'yes' — та же модель, 'no' — точно другая (вид или марка), 'maybe' — не видно */
export function modelFit(read, v) {
  const kind = String(read.kind || '');
  if (kind && kind !== 'unknown' && v.type && isCar(kind) !== isCar(v.type)) return 'no';
  const model = norm(read.model);
  if (model && model === norm(v.model)) return 'yes';
  const brand = norm(read.brand);
  const mine = norm(v.model);
  if (brand.length >= 2 && brand !== 'unknown' && mine) return mine.startsWith(brand) || brand.startsWith(mine) ? 'maybe' : 'no';
  return 'maybe';
}

const carOf = (v) => ({ vehicleId: v.vehicleId, plate: v.plate, model: v.model });

/**
 * Одна прочитанная табличка → { status, why, vehicle, candidates }.
 * status: ours | not_ours | unsure. why у unsure: unread (номера не видно), digit (наш номер отличается одной
 * цифрой), model (номер наш, а модель другая), cut (номер виден не полностью); у not_ours: sold (такая была, продана).
 * fleet: [{ vehicleId, key, keys, plate, model, type }]; missing — Set машин, которые должны стоять у нас и ещё
 * не найдены; rented — Set машин в аренде; sold — (номер) → была ли такая
 */
export function matchRead(read, fleet, { missing = new Set(), rented = new Set(), sold = () => false } = {}) {
  const num = digitsOf(read.number);
  const unsure = (why, list) => ({ status: 'unsure', why, vehicle: null, candidates: list.slice(0, 8).map(carOf) });
  const ours = (v) => ({ status: 'ours', why: null, vehicle: carOf(v), candidates: [] });
  if (read.legible === 'no' || !num) {
    // Номера не видно: варианты — та же модель, сначала те, кого ещё не хватает
    const same = fleet.filter((v) => modelFit(read, v) === 'yes');
    return unsure('unread', [...same.filter((v) => missing.has(v.vehicleId)), ...same.filter((v) => !missing.has(v.vehicleId))]);
  }
  const clear = read.legible === 'clear';
  // Цифры одни на две машины («1กย 1455» и «2กง 1455»): решают буквы таблички, потом модель на фото
  const same = fleet.filter((v) => (v.keys || [v.key]).includes(num) || plateParts(v.plate).tail === num);
  const lettered = plateParts(read.plate).letters;
  const byLetters = lettered ? same.filter((v) => plateParts(v.plate).letters === lettered) : [];
  const fits = same.filter((v) => modelFit(read, v) === 'yes');
  const could = same.filter((v) => modelFit(read, v) !== 'no');
  const twins = [byLetters, fits, could, same].find((l) => l.length) || [];
  if (same.length > 1 && twins.length > 1) return unsure('model', twins);
  const exact = twins[0] || null;
  const near = fleet.filter((v) => v !== exact && nearPlate(v.key, num) && (v.key.length === num.length || !clear));
  const nearYes = near.filter((v) => modelFit(read, v) === 'yes');
  if (exact) {
    const fit = modelFit(read, exact);
    if (fit === 'no') return unsure('model', [exact, ...nearYes]);
    if (fit === 'maybe' && nearYes.length) return unsure('digit', [...nearYes, exact]);
    if (!clear && nearYes.length) return unsure('digit', [exact, ...nearYes]);
    // По порталу она в аренде, а соседний номер той же модели должен стоять здесь и не найден — вдруг это он
    const twin = rented.has(exact.vehicleId) ? nearYes.filter((v) => missing.has(v.vehicleId)) : [];
    return twin.length ? unsure('digit', [exact, ...twin]) : ours(exact);
  }
  if (nearYes.length) return unsure('digit', nearYes);
  if (!clear) {
    const maybe = near.filter((v) => modelFit(read, v) !== 'no');
    if (maybe.length) return unsure('digit', maybe);
    if (!sold(num)) return unsure('cut', fleet.filter((v) => cutOf(num, v.key) && modelFit(read, v) === 'yes'));
  }
  return { status: 'not_ours', why: sold(num) ? 'sold' : null, vehicle: null, candidates: [] };
}

/** Решение человека по табличке важнее прочитанного: { vehicleId } — эта машина, { no } — не наша, { skip } — не считать */
function picked(pick, m, byId) {
  if (!pick) return m;
  if (pick.skip) return { ...m, status: 'skip', picked: true };
  if (pick.no) return { ...m, status: 'not_ours', vehicle: null, picked: true };
  const v = byId.get(Number(pick.vehicleId));
  return v ? { ...m, status: 'ours', vehicle: carOf(v), picked: true } : m;
}

/**
 * Все фото → подписи и машины на них. photos: [{ id, plates: [...], picks: { 0: …, add: [id] } }].
 * Два прохода: сначала уверенные, потом сомнительные — уже зная, кого не хватает.
 * → { captions: { [photoId]: [{ i, number, read, model, status, why, vehicle, candidates, picked }] }, seen: Map(vehicleId → [photoId]) }
 */
export function captionPhotos(photos, fleet, here, rented, sold) {
  const byId = new Map(fleet.map((v) => [v.vehicleId, v]));
  const run = (missing) => {
    const captions = {};
    const seen = new Map();
    const see = (id, photo) => { if (!seen.has(id)) seen.set(id, []); if (!seen.get(id).includes(photo)) seen.get(id).push(photo); };
    for (const p of photos) {
      captions[p.id] = (p.plates || []).map((read, i) => {
        const m = picked(p.picks?.[i], matchRead(read, fleet, { missing, rented, sold }), byId);
        if (m.status === 'ours') see(m.vehicle.vehicleId, p.id);
        return { i, number: digitsOf(read.number), read: String(read.plate || read.number || '').slice(0, 30), model: String(read.model || read.brand || '').slice(0, 60), ...m };
      });
      for (const id of p.picks?.add || []) {
        const v = byId.get(Number(id));
        if (!v) continue;
        captions[p.id].push({ i: `add:${v.vehicleId}`, number: v.key, read: '', model: v.model, status: 'ours', why: null, vehicle: carOf(v), candidates: [], picked: true });
        see(v.vehicleId, p.id);
      }
    }
    return { captions, seen };
  };
  const first = run(new Set());
  const out = run(new Set([...here].filter((id) => !first.seen.has(id))));
  for (const p of photos) {
    for (const c of out.captions[p.id]) {
      if (c.status !== 'unsure') continue;
      // «Одна цифра» или обрезанный номер — а этот вариант уже найден на другом фото и других нет: повтор той же машины
      if (['digit', 'cut'].includes(c.why) && c.candidates.length === 1 && out.seen.has(c.candidates[0].vehicleId)) {
        Object.assign(c, { status: 'ours', vehicle: c.candidates[0], repeat: true });
      } else if (c.why === 'unread') {
        // Номера не видно, но вся техника этой модели уже найдена (сняли ещё раз сзади) — спрашивать нечего
        const same = fleet.filter((v) => modelFit(p.plates[c.i], v) === 'yes' && (here.has(v.vehicleId) || rented.has(v.vehicleId)));
        if (same.length && same.every((v) => out.seen.has(v.vehicleId))) Object.assign(c, { status: 'skip', covered: true, candidates: [] });
      }
    }
  }
  return out;
}

/** Срок аренды вышел (сегодня последний день — тоже): техника здесь — значит, не оформлен возврат */
export const rentOver = (until, day) => Boolean(until && day && String(until).slice(0, 10) <= day);
const eventAfter = (car, kind, since) => car.last?.kind === kind && since && String(car.last.at) > since;

/**
 * Сверка. cars — машины снимка портала; seen — из captionPhotos; answers — { [vehicleId]: { a, note, by, at, src } };
 * since — когда начали снимать (ISO): вернули или выдали уже после — не расхождение; day — день проверки.
 * → { expected, found, ok, missing, repair, rentHere (over — срок аренды вышел), moved, external, late, open }
 */
export function compare({ cars, seen, answers = {}, since = null, day = null }) {
  const row = (c, extra = {}) => ({ vehicleId: c.vehicleId, plate: c.plate, model: c.model || '', type: c.type || null, status: c.status,
    until: c.until || null, parking: c.parking?.name || null, last: c.last ? { kind: c.last.kind, at: c.last.at, by: c.last.by || '' } : null,
    photos: seen.get(c.vehicleId) || [], answer: answers[c.vehicleId] || null, ...extra });
  const out = { ok: [], missing: [], repair: [], rentHere: [], moved: [], external: [], late: [] };
  for (const c of cars) {
    if (!c.vehicleId) continue;
    const on = seen.has(c.vehicleId);
    if (c.status === 'rent') {
      if (!on) continue;
      // Выдали уже после фото — на фото она и должна была стоять
      if (eventAfter(c, 'issue', since)) out.ok.push(row(c, { note: 'issued_after' }));
      else out.rentHere.push(row(c, { over: rentOver(c.until, day) }));
    } else if (c.parking) (on ? out.moved : out.external).push(row(c));
    else if (on) out.ok.push(row(c));
    else if (eventAfter(c, 'return', since)) out.late.push(row(c));
    else if (c.status === 'service') out.repair.push(row(c));
    else out.missing.push(row(c));
  }
  const expected = out.ok.length + out.missing.length;
  const open = [...out.missing, ...out.rentHere].filter((x) => !EXPLAINED.has(x.answer?.a)).length;
  return { ...out, expected, found: out.ok.length, open, partial: expected > 0 && out.ok.length < Math.ceil(expected * PARTIAL_SHARE) };
}

/** Последний вторник или пятница (сегодня тоже) для дня «YYYY-MM-DD» */
export function lastPlannedDay(day) {
  let d = Date.parse(`${day}T00:00:00Z`);
  for (let i = 0; i < 7; i += 1, d -= 86400000) if ([2, 5].includes(new Date(d).getUTCDay())) break;
  return new Date(d).toISOString().slice(0, 10);
}
