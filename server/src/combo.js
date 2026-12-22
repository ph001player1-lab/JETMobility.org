/**
 * Комбо-режим (решение владельца 22.12): нужная клиенту модель свободна не на весь срок —
 * бот предлагает её на свободные дни, а на остальные — замену. Мы сами привозим замену и забираем,
 * замены бесплатные, каждая модель считается по своей цене за свои дни.
 *
 * Правила:
 *  - аренда от 3 дней; нужная модель свободна хотя бы треть срока (иначе — другая модель на все дни);
 *  - не больше 2 замен (до 3 кусков: А → Б → А);
 *  - подмена: сначала та же модель (другая машина); машины — мест не меньше, чем у нужной, из них
 *    сначала самая дешёвая (решение владельца 22.12); байки — сначала ближайшие (тот же тип, цена ближе),
 *    нет таких — любой байк, хоть скутер вместо Харлея; класс ниже можно;
 *  - цена куска — по прайсу его машины за его дни, ступень тарифа — по всему сроку аренды;
 *  - залог один — самый большой из моделей комбо.
 *
 * comboPlan(...) → { model, type, from, to, days, wantedDays, swaps, sameModel, segments, total, deposit } или null.
 *   segments: [{ from, to, days, model, plate, wanted, perDay, total }]
 */

import { comboGrid, plateKey, priceFor } from './fleet.js';
import { freeOnDates } from './vehicleStatus.js';
import { quoteDetail } from './pricing.js';

export const COMBO_MIN_DAYS = 3;
export const COMBO_MAX_SWAPS = 2;

const BIKES = new Set(['scooter', 'motorcycle']);
const DAY = 86400000;
const iso = (t) => new Date(t).toISOString().slice(0, 10);

/* Число мест у машины: по названию модели, иначе по кузову (минивэн и рамный внедорожник — 7, остальные — 5) */
const SEATS = [
  [/staria|h-?1\b|hiace|commuter|carnival|starex/i, 11],
  [/alphard|vellfire|innova|xpander|veloz|avanza|ertiga|stargazer|sienta|freed|mobilio|serena|voxy|noah|odyssey|fortuner|pajero|mu-?x|everest|terra\b|land ?cruiser|prado|sorento|santa ?fe|palisade|outlander|cx-?8|xc90|minivan|mpv|7 ?seat/i, 7]
];
export function seatsOf(model) {
  const name = String(model || '');
  for (const [re, n] of SEATS) if (re.test(name)) return n;
  return 5;
}

/** Модель в парке по имени: точное, иначе — в названии есть эти слова (как в календаре модели) */
function resolveModel(units, model, vehicleType) {
  const want = String(model || '').trim().toLowerCase();
  const ofType = (u) => u.model && (!vehicleType || u.type === vehicleType || (BIKES.has(vehicleType) && BIKES.has(u.type)));
  const exact = units.find((u) => ofType(u) && u.model.toLowerCase() === want);
  if (exact) return exact.model;
  if (want.length < 3) return null;
  return units.find((u) => ofType(u) && (u.model.toLowerCase().includes(want) || want.includes(u.model.toLowerCase())))?.model || null;
}

/**
 * План комбо для модели на даты или null (комбо не нужно или невозможно). staff — для сотрудников
 * (видят и карточки «нет в Автопрокате»); except — своя заявка клиента не держит машину.
 */
export async function comboPlan(model, from, to, { vehicleType = null, except = null, staff = false } = {}) {
  if (!model || !from || !to || to < from) return null;
  const days = Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1;
  if (days < COMBO_MIN_DAYS || days > 366) return null;
  const grid = await comboGrid(from, to, { except, staff });
  return planFrom(grid, model, from, to, { vehicleType });
}

/** Расчёт по готовым данным (тесты подают свои). grid — как comboGrid() в fleet.js */
export function planFrom(grid, model, from, to, { vehicleType = null } = {}) {
  const { units, carByPlate, holds, pricing, catalog } = grid;
  const dayList = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += DAY) dayList.push(iso(t));
  const n = dayList.length;
  if (n < COMBO_MIN_DAYS) return null;
  const name = resolveModel(units, model, vehicleType);
  if (!name) return null;
  const mine = units.filter((u) => u.model === name && u.plate && carByPlate.get(plateKey(u.plate)));
  if (!mine.length) return null;
  const type = mine[0].type || catalog?.get(name)?.type || vehicleType || null;
  if (!type) return null;

  // Кандидаты на подмену: машины — мест не меньше; байки — любые байки
  const wantSeats = type === 'car' ? seatsOf(name) : 0;
  const fits = (u) => u.model && u.plate && u.model !== name && carByPlate.get(plateKey(u.plate)) && (type === 'car'
    ? u.type === 'car' && seatsOf(u.model) >= wantSeats
    : BIKES.has(type) && BIKES.has(u.type));
  const others = units.filter(fits);

  // Цена модели за день (для близости подмены): прайс первой единицы на весь срок → каталог
  const refCache = new Map();
  const refPrice = (m, plate) => {
    if (refCache.has(m)) return refCache.get(m);
    const q = pricing && plate ? quoteDetail(pricing, plateKey(plate), from, to) : null;
    const c = priceFor(catalog?.get(m), n);
    const v = q?.perDay || c?.perDay || c?.fromPerDay || 0;
    refCache.set(m, v);
    return v;
  };
  const want = refPrice(name, mine[0].plate);
  // Порядок моделей подмены: машины — сначала дешевле (без цены — в конце), при равной цене — то же число мест;
  // байки — тот же тип, потом цена ближе
  const modelRank = new Map();
  const otherModels = [...new Set(others.map((u) => u.model))];
  const unitOf = (m) => others.find((u) => u.model === m);
  const carPrice = (m) => refPrice(m, unitOf(m).plate) || Infinity;
  otherModels.sort((a, b) => {
    if (type === 'car') {
      return carPrice(a) - carPrice(b) || Number(seatsOf(a) !== wantSeats) - Number(seatsOf(b) !== wantSeats) || a.localeCompare(b);
    }
    const ka = Number(unitOf(a).type !== type);
    const kb = Number(unitOf(b).type !== type);
    if (ka !== kb) return ka - kb;
    const da = want ? Math.abs(refPrice(a, unitOf(a).plate) - want) : 0;
    const db = want ? Math.abs(refPrice(b, unitOf(b).plate) - want) : 0;
    return da - db || a.localeCompare(b);
  });
  otherModels.forEach((m, i) => modelRank.set(m, i + 1));
  // «Стоимость» подмены на день для выбора лучшего плана: машины — цена (дешевле лучше), байки — место в порядке
  const subWeight = (m) => (type === 'car' && Number.isFinite(carPrice(m)) ? carPrice(m) : modelRank.get(m) * (type === 'car' ? 1e9 : 1));

  // День свободен у единицы: машина свободна, и заявки не держат все свободные единицы её модели в этот день
  const freeDays = new Map();
  const unitsOf = new Map();
  for (const u of [...mine, ...others]) {
    const car = carByPlate.get(plateKey(u.plate));
    freeDays.set(u.plate, dayList.map((d) => freeOnDates(car, d, d)));
    if (!unitsOf.has(u.model)) unitsOf.set(u.model, []);
    unitsOf.get(u.model).push(u.plate);
  }
  const usable = new Map();
  for (const [m, plates] of unitsOf) {
    const held = holds?.get(m)?.list || [];
    const ok = dayList.map((d, i) => {
      const freeN = plates.filter((p) => freeDays.get(p)[i]).length;
      const heldN = held.filter((h) => h.from <= d && h.to >= d).length;
      return freeN - heldN > 0;
    });
    for (const p of plates) {
      const f = freeDays.get(p);
      const row = f.map((x, i) => x && ok[i]);
      const pre = [0];
      row.forEach((x, i) => { pre[i + 1] = pre[i] + (x ? 1 : 0); });
      usable.set(p, pre);
    }
  }
  const freeOn = (plate, l, r) => { const pre = usable.get(plate); return pre[r + 1] - pre[l] === r - l + 1; };

  // Одна машина нужной модели свободна на весь срок — комбо не нужно
  if (mine.some((u) => freeOn(u.plate, 0, n - 1))) return null;

  const wantedPlates = mine.map((u) => u.plate);
  const subPlates = others.slice().sort((a, b) => modelRank.get(a.model) - modelRank.get(b.model) || a.plate.localeCompare(b.plate)).map((u) => u.plate);
  const modelOf = new Map([...mine, ...others].map((u) => [u.plate, u.model]));

  // Кусок [l, r]: нужная модель (вернуть ту же машину, если она свободна) или лучшая подмена
  const pickWanted = (l, r, prefer) => {
    if (prefer && wantedPlates.includes(prefer) && freeOn(prefer, l, r)) return prefer;
    return wantedPlates.find((p) => freeOn(p, l, r)) || null;
  };
  const pickSub = (l, r) => subPlates.find((p) => freeOn(p, l, r)) || null;

  // Лучше: больше дней на нужной модели → меньше кусков → подмена дешевле (машины) или ближе (байки)
  const better = (x, y) => { const i = x.findIndex((v, k) => v !== y[k]); return i >= 0 && x[i] < y[i]; };
  let best = null;
  const consider = (ranges) => {
    // Перебор: каждый кусок — нужная модель или подмена (жадно: нужная, если свободна)
    const segs = [];
    let firstWanted = null;
    for (const [l, r] of ranges) {
      const w = pickWanted(l, r, firstWanted);
      if (w) {
        if (!firstWanted) firstWanted = w;
        segs.push({ l, r, plate: w, wanted: true });
        continue;
      }
      const s = pickSub(l, r);
      if (!s) return;
      segs.push({ l, r, plate: s, wanted: false });
    }
    // Соседние куски на одной машине — это не замена
    for (let i = 1; i < segs.length; i += 1) if (segs[i].plate === segs[i - 1].plate) return;
    const wantedDays = segs.filter((s) => s.wanted).reduce((a, s) => a + s.r - s.l + 1, 0);
    if (!wantedDays || wantedDays * 3 < n) return;
    const rankSum = segs.reduce((a, s) => a + (s.wanted ? 0 : subWeight(modelOf.get(s.plate)) * (s.r - s.l + 1)), 0);
    const score = [-wantedDays, segs.length, rankSum];
    if (!best || better(score, best.score)) best = { segs, score, wantedDays };
  };
  for (let a = 1; a < n; a += 1) {
    consider([[0, a - 1], [a, n - 1]]);
    if (COMBO_MAX_SWAPS >= 2) for (let b = a + 1; b < n; b += 1) consider([[0, a - 1], [a, b - 1], [b, n - 1]]);
  }
  if (!best) return null;

  // Цены кусков: прайс машины за свои дни по ступени всего срока → цена каталога
  let total = 0;
  let priced = true;
  let deposit = 0;
  const segments = best.segs.map((s) => {
    const segFrom = dayList[s.l];
    const segTo = dayList[s.r];
    const segDays = s.r - s.l + 1;
    const m = modelOf.get(s.plate);
    const q = pricing ? quoteDetail(pricing, plateKey(s.plate), segFrom, segTo, n) : null;
    const c = priceFor(catalog?.get(m), n);
    const perDay = q?.perDay || c?.perDay || null;
    const sum = q?.total || (c?.perDay ? c.perDay * segDays : null);
    if (sum) total += sum; else priced = false;
    deposit = Math.max(deposit, Number(q?.deposit || c?.deposit || 0));
    return { from: segFrom, to: segTo, days: segDays, model: m, plate: s.plate, wanted: s.wanted, perDay, total: sum };
  });
  return {
    model: name, type, from, to, days: n, wantedDays: best.wantedDays, swaps: segments.length - 1,
    sameModel: segments.every((s) => s.wanted), segments, total: priced ? total : null, deposit: deposit || null
  };
}

// Разбор сохранённого комбо — в comboText.js (без зависимостей: его берёт и format.js)
export { comboOf, comboPlates, comboSwaps } from './comboText.js';
