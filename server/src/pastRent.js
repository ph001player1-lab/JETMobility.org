/**
 * ============================================================================
 * «＋ Прошлая аренда» в карточке техники
 * ============================================================================
 * Аренда, которой нет в портале: была до перехода на портал, тест для сотрудника, бесплатно для своих.
 * Вносят владелец, админ и менеджер (как правку карточек — canFixDeals). Запись — событие техники
 * kind 'past' (vehicle_events, цена и причина): закрытая аренда на свои даты в календаре, карточках
 * и сверке аренд; текущий статус техники она не меняет. Ошиблись — админ удаляет карточку «Удалить».
 * На даты, где уже есть аренда этой техники, внести нельзя (иначе в карточке будет «пересечение»).
 * ============================================================================
 */
import { HttpError, sendJson, readJson } from './http.js';
import { canFixDeals } from './roles.js';
import { addPastRent, StatusError } from './vehicleStatus.js';
import { getVehicle, logFleet } from './fleetStore.js';
import { dealsOfVehicle, invalidateDeals } from './deals.js';
import { invalidateFleet } from './fleet.js';
import { invalidateRentRecon } from './rentRecon.js';

const HOUR = 3600000;
const dayStart = (iso) => Date.parse(`${iso}T00:00:00+07:00`);
const isIso = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(dayStart(v));

/** Аренда этой техники, которая задевает дни from–to (как их покажет календарь: с полудня до полудня) */
export function overlapOf(vehicleId, from, to) {
  if (!isIso(from) || !isIso(to)) return null;
  const a = dayStart(from) + 12 * HOUR;
  const b = Math.max(dayStart(to) + 12 * HOUR, a + 12 * HOUR);
  const cards = dealsOfVehicle(vehicleId)?.cards || [];
  return cards.find((c) => c.kind === 'rent' && Date.parse(c.span.from) < b && Date.parse(c.span.to) > a) || null;
}

/** POST /api/staff/fleet/past-rent { vehicleId, from, to, clientName?, clientPhone?, price, reason?, note? } */
export async function pastRentRoute(staff, req, res) {
  if (!canFixDeals(staff)) throw new HttpError(403, 'read_only');
  const body = await readJson(req);
  const vehicle = getVehicle(Number(body.vehicleId));
  if (!vehicle) throw new HttpError(404, 'not_found');
  const clash = overlapOf(vehicle.id, body.from, body.to);
  if (clash) {
    const no = clash.num ? `А-${String(clash.num).padStart(4, '0')}` : '';
    throw Object.assign(new HttpError(409, 'past_overlap'), { detail: [no, clash.span.from.slice(0, 10), (clash.end || clash.span.to).slice(0, 10)].filter(Boolean).join(' · ') });
  }
  let e;
  try {
    e = addPastRent(vehicle, body, staff);
  } catch (err) {
    if (err instanceof StatusError) throw new HttpError(400, err.code);
    throw err;
  }
  logFleet(staff.email, vehicle.plate, 'past_rent', { from: e.date_from, to: e.date_to, price: e.price, reason: e.reason || '' });
  invalidateDeals();
  invalidateFleet();
  invalidateRentRecon();
  sendJson(res, 200, { ok: true, id: e.id });
}
