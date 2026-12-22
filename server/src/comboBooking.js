/**
 * Бронь-комбо в портале (решение владельца 22.12): одна бронь — куски на 2–3 машинах подряд
 * (нужная модель на свободные дни, замена на остальные). Здесь — проверка кусков из формы брони:
 * идут подряд без пропусков и покрывают весь срок, у каждой машины свободны её дни, цена каждого
 * куска — по прайсу его машины (ступень — по всему сроку), залог — самый большой.
 *
 * comboCheck(raw, from, to, { exceptOpId }) → { segments, total, deposit, free, days } или бросает HttpError 400:
 *   segments: [{ from, to, days, vehicleId, plate, model, perDay, total, free }]
 */

import { HttpError } from './http.js';
import { getVehicle, vehicleByPlate } from './fleetStore.js';
import { getFleet, getPortalSnapshot, plateKey } from './fleet.js';
import { freeOnDates } from './vehicleStatus.js';
import { quoteDetail } from './pricing.js';
import { COMBO_MAX_SWAPS, comboOf } from './combo.js';

const DAY = 86400000;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const nextDay = (iso) => new Date(Date.parse(`${iso}T00:00:00Z`) + DAY).toISOString().slice(0, 10);
const daysOf = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY) + 1;
const nameOf = (v) => v.clientModel || [v.brand, v.model].filter(Boolean).join(' ') || v.plate;

/** Куски из формы: массив или комбо заявки (JSON с segments) */
function segmentsOf(raw) {
  if (Array.isArray(raw)) return raw;
  return comboOf(raw)?.segments || null;
}

export async function comboCheck(raw, from, to, { exceptOpId = null } = {}) {
  const list = segmentsOf(raw);
  if (!list || list.length < 2 || list.length > COMBO_MAX_SWAPS + 1) throw new HttpError(400, 'combo_bad');
  const segs = list.map((s) => ({ from: String(s.from || '').slice(0, 10), to: String(s.to || '').slice(0, 10), vehicleId: Number(s.vehicleId) || 0, plate: String(s.plate || '') }))
    .sort((a, b) => a.from.localeCompare(b.from));
  // Подряд, без пропусков и наложений, ровно на срок брони
  if (segs[0].from !== from || segs[segs.length - 1].to !== to) throw new HttpError(400, 'combo_bad');
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (!ISO.test(s.from) || !ISO.test(s.to) || s.to < s.from) throw new HttpError(400, 'combo_bad');
    if (i && s.from !== nextDay(segs[i - 1].to)) throw new HttpError(400, 'combo_bad');
  }
  const days = daysOf(from, to);
  const [{ pricing }, snap] = await Promise.all([getFleet(), getPortalSnapshot().catch(() => null)]);
  let total = 0;
  let priced = true;
  let deposit = 0;
  const out = [];
  for (const s of segs) {
    const v = (s.vehicleId && getVehicle(s.vehicleId)) || (s.plate && vehicleByPlate(s.plate)) || null;
    if (!v) throw new HttpError(400, 'combo_vehicle');
    // Соседние куски на одной машине — это не замена
    if (out.length && out[out.length - 1].vehicleId === v.id) throw new HttpError(400, 'combo_bad');
    const n = daysOf(s.from, s.to);
    const q = pricing ? quoteDetail(pricing, plateKey(v.plate), s.from, s.to, days) : null;
    if (q?.total) total += q.total; else priced = false;
    deposit = Math.max(deposit, Number(q?.deposit || 0));
    const car = snap?.cars.find((c) => c.vehicleId === v.id);
    const free = car ? freeOnDates(car, s.from, s.to, exceptOpId) : null;
    out.push({ from: s.from, to: s.to, days: n, vehicleId: v.id, plate: v.plate, model: nameOf(v), perDay: q?.perDay || null, total: q?.total || null, free });
  }
  return { segments: out, days, total: priced ? total : null, deposit: deposit || null, free: out.every((s) => s.free !== false) };
}

/**
 * Снимок цены брони-комбо для «🧮 Расчёт» (форма, карточка брони): строка на кусок —
 * «Honda ADV 350 · 7801 12.01–18.01 · 7 × 700 = 4 900». Нет цены хоть у одного куска — null
 */
export function comboSnap(c, at = new Date().toISOString()) {
  if (!c?.total) return null;
  return { at, days: c.days, tier: null, total: c.total, combo: true,
    parts: c.segments.map((s) => ({ season: `${s.model} · ${s.plate}`, from: s.from, to: s.to, days: s.days, price: s.perDay, sum: s.total })) };
}

/** Куски брони для отчёта группы: «12.01–18.01 · Honda ADV 350 · 7801» */
export const comboReportLines = (segments) => segments.map((s) => `${s.from.slice(8, 10)}.${s.from.slice(5, 7)}–${s.to.slice(8, 10)}.${s.to.slice(5, 7)} · ${s.model} · ${s.plate}`);
