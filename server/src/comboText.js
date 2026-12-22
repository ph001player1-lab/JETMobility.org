/**
 * Комбо в заявке и брони (combo.js): разбор сохранённого плана без зависимостей —
 * его используют и карточка заявки (format.js), и портал.
 */

/** Комбо из заявки или сессии (JSON или объект) — проверенное, иначе null */
export function comboOf(value) {
  let c = value;
  if (typeof value === 'string') { try { c = JSON.parse(value); } catch { return null; } }
  if (!c || !Array.isArray(c.segments) || c.segments.length < 2) return null;
  return c;
}

/** Госномера комбо по порядку кусков: «7920, 1234» */
export const comboPlates = (c) => [...new Set((comboOf(c)?.segments || []).map((s) => s.plate))].join(', ');

/** Дни замен: [{ day, fromPlate, toPlate, fromModel, toModel }] — в этот день курьер меняет машину */
export function comboSwaps(c) {
  const segs = comboOf(c)?.segments || [];
  return segs.slice(1).map((s, i) => ({ day: s.from, fromPlate: segs[i].plate, toPlate: s.plate, fromModel: segs[i].model, toModel: s.model }));
}
