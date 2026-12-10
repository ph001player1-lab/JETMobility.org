/**
 * ============================================================================
 * Удалить статус (аренда, бронь, ремонт) — только админ, с причиной
 * ============================================================================
 * Статус поставили по ошибке (не та техника, не та кнопка) — админ удаляет карточку целиком:
 *  - события портала (смена статуса, выдача, бронь) — отменяются, как отмена в «Операциях»;
 *  - отчёты рабочей группы — сами сообщения не трогаем, по этой технике их больше не считаем;
 *  - ремонт — в карточке техники снимается «в ремонте», записи журнала «Парка» скрыты,
 *    авто-заявки механику по этому ремонту — «не нужна».
 * Деньги (оплаты, залоги) и документы не меняются: ошибочную оплату отменяют в «Операциях».
 * Бронь из «＋ Операция» удаляют не здесь, а «✖ Отменить» (там же — что делать с предоплатой).
 * Что удалили, кто и почему — в таблице status_deletes (список «Удалённые» в карточке техники),
 * в «Персонал» → «Журнал» и сообщением в рабочую группу (с меткой портала — журнал его не считает).
 * ============================================================================
 */

import * as db from './db.js';
import { HttpError, sendJson, readJson } from './http.js';
import { canDeleteDeals } from './roles.js';
import { dealById, invalidateDeals, deleteBlock } from './deals.js';
import { undoEvent, getEvent, invalidateStatuses, PORTAL_MARK } from './vehicleStatus.js';
import { getVehicle, setRepair, logFleet } from './fleetStore.js';
import { invalidateFleet } from './fleet.js';
import { dropAutoRepairJobs } from './serviceJobs.js';
import { addStatusDelete } from './statusHidden.js';
import { postFleetEvent } from './wabot.js';
import { bangkokDay as dayOf } from './util.js';

const PFX = { rent: 'А', booking: 'Б', service: 'С' };
const PFX_EN = { rent: 'R', booking: 'B', service: 'S' };
const HEAD = { rent: 'Rented', booking: 'Booking', service: 'Service' };

const noOf = (c, pfx = PFX) => (c.num ? `${pfx[c.kind]}-${String(c.num).padStart(4, '0')}` : '');
const dm = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : '');

/** С какого по какое (для записи и сообщения) */
function datesOf(c) {
  if (c.kind === 'booking') return { from: c.from || null, to: c.to || null };
  const first = c.parts[0];
  const from = first.start !== null && first.start !== undefined ? dayOf(first.start) : null;
  return { from, to: c.end !== null && c.end !== undefined ? dayOf(c.end) : c.until || null };
}

// Статусы «Сервис» из портала за время ремонта (с заметкой и без) — их тоже отменяем
let svcEvents = null;
const serviceEvents = (key, from, to) => (svcEvents ||= db.raw.prepare(
  "SELECT id FROM vehicle_events WHERE plate_key = ? AND kind = 'service' AND undone_at IS NULL AND at >= ? AND at <= ?"
)).all(key, new Date(from).toISOString(), new Date(to).toISOString());

/** Что скрыть: события портала, отчёты группы (по этой технике), записи ремонта в журнале «Парка» */
function refsOf(c) {
  const refs = new Set();
  const add = (src, ref, key) => {
    if (ref === null || ref === undefined) return;
    if (src === 'portal') refs.add(`portal:${ref}`);
    else if (src === 'group') refs.add(`group:${ref}:${key}`);
  };
  for (const p of c.parts) {
    if (c.kind === 'booking') {
      add(p.src, p.ref, p.key);
      // Та же бронь второй раз (другой отчёт с теми же датами) — иначе она займёт место удалённой
      for (const d of p.dups || []) add(d.src, d.ref, p.key);
    } else if (c.kind === 'rent') {
      for (const s of p.steps || [p.opener]) add(s.src, s.ref, p.key);
    } else {
      for (const id of p.logIds || []) refs.add(`log:${id}`);
      // «В ремонте» из смены статуса — событие портала этого ремонта (минута до входа — минута после выхода)
      for (const s of p.steps || []) if (s.kind === 'p_service' && s.src === 'portal') refs.add(`portal:${s.ref}`);
      if (p.start !== null && p.start !== undefined) {
        for (const e of serviceEvents(p.key, p.start - 60000, (p.end ?? Date.now()) + 60000)) refs.add(`portal:${e.id}`);
      }
    }
  }
  return refs;
}

/**
 * Удалить карточку: возвращает { no, refs, wa }. Ошибки — HttpError (нет такой, нельзя, нет причины)
 */
export async function deleteDeal(id, reasonInput, staff, now = Date.now()) {
  const reason = String(reasonInput || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (reason.length < 3) throw new HttpError(400, 'reason_required');
  const c = dealById(id, now);
  if (!c) throw new HttpError(404, 'not_found');
  const block = deleteBlock(c);
  if (block) throw new HttpError(409, block);
  const last = c.parts[c.parts.length - 1];
  const vehicle = getVehicle(last.v.id);
  const refs = refsOf(c);

  // События портала — отменить (уже отменённые пропускаем)
  for (const ref of refs) {
    if (!ref.startsWith('portal:')) continue;
    const e = getEvent(Number(ref.slice(7)));
    if (e && !e.undone_at) undoEvent(e.id, staff);
  }
  // Ремонт ещё идёт — снять «в ремонте» в карточке техники; запись об этом тоже скрыта
  if (c.kind === 'service' && c.open) {
    for (const vid of new Set(c.parts.map((p) => p.v.id))) {
      const v = getVehicle(vid);
      if (v?.repair === 'in_repair') {
        const logId = setRepair(v.id, 'ok', staff.email);
        if (logId) refs.add(`log:${logId}`);
      }
      dropAutoRepairJobs(vid, now);
    }
  }

  const { from, to } = datesOf(c);
  const no = noOf(c);
  const client = c.client ? [c.client.name, c.client.phone ? `…${String(c.client.phone).replace(/\D/g, '').slice(-4)}` : ''].filter(Boolean).join(' ') : '';
  const delId = addStatusDelete({ kind: c.kind, no, plateKey: last.key, plate: last.v.plate, from, to, client, reason, refs: [...refs] }, staff, now);
  logFleet(staff.email, last.v.plate, 'status_delete', { card: no, kind: c.kind, from, to, reason });
  invalidateStatuses();
  invalidateDeals();
  invalidateFleet();

  // В рабочую группу — что статус удалён (метка портала: журнал и разбор денег это не считают)
  const name = vehicle ? (vehicle.clientModel || `${vehicle.brand} ${vehicle.model}`.trim()) : '';
  const span = [dm(from), dm(to)].filter(Boolean).join(' → ');
  const text = ['Deleted (entered by mistake)', `#${last.v.plate} ${name}`.trim(),
    `${HEAD[c.kind]}${span ? `: ${span}` : ''}${noOf(c, PFX_EN) ? ` · ${noOf(c, PFX_EN)}` : ''}`,
    `Reason: ${reason}`, `${PORTAL_MARK}del${delId} · ${staff.name || staff.email}]`].join('\n');
  const wa = await postFleetEvent(text);
  console.log(`Deal ${no || c.id} («${c.kind}», #${last.v.plate}) deleted by ${staff.email}: ${refs.size} record(s) hidden`);
  return { no, refs: refs.size, wa: wa.status };
}

/** POST /api/staff/deal/delete { id, reason } — удалить статус (только админ) */
export async function dealDeleteRoute(staff, req, res) {
  if (!canDeleteDeals(staff)) throw new HttpError(403, 'admin_only');
  const body = await readJson(req);
  sendJson(res, 200, { ok: true, ...(await deleteDeal(body.id, body.reason, staff)) });
}
