/**
 * Доставка брони — задание курьеру (решение владельца 01.01.2027). Раньше пульт видел только «To pick up» и «To change»,
 * а «Booking & delivery … Time: now» в «Курьерах» не было: владелец видел заявку в группе, а на пульте — «заданий нет».
 *
 * Где и когда выдаём: форма брони в портале, а чего в ней нет — отчёт группы об этой же брони (машина и первый день).
 * Бронь перенесли на другую технику — отчёт остался на прежней: ищем его там. Выдали, отменили или перенесли бронь —
 * задание уходит само: строим его от живых броней, а не от сообщений.
 */
import * as db from './db.js';
import { bangkokDay } from './util.js';
import { plateKey } from './fleet.js';
import { datesFor } from './journal/parse.js';
import { handoverSaid } from './bookingWhen.js';
import { taskOf, taskTime } from './courierTasks.js';

const HOUR = 3600000;
let Q = null;
const q = () => Q || (Q = {
  booked: db.raw.prepare(`SELECT m.* FROM wa_message_plates p JOIN wa_messages m ON m.id = p.message_id
    WHERE p.plate = ? AND m.kind = 'booking' AND m.status != 'ignored' ORDER BY m.ts DESC LIMIT 12`),
  movedFrom: db.raw.prepare("SELECT plate FROM booking_cancels WHERE date_from = ? AND comment LIKE ? ORDER BY id DESC LIMIT 3")
});
const clockAt = (ts) => new Date(Date.parse(ts) + 7 * HOUR).toISOString().slice(11, 16);

/**
 * Отчёт группы о брони этой техники с выдачей в этот день: { row, time: '15:30' | '', now, delivery } или null.
 * now — «Time: now»: везём сразу, время — когда написали
 */
export function bookedReport(plate, day) {
  const look = (p) => {
    for (const row of q().booked.all(String(p))) {
      let fields = {};
      try { fields = JSON.parse(row.data || '{}')?.fields || {}; } catch { continue; }
      if (datesFor(fields, String(p)).from !== day) continue;
      const said = handoverSaid(row.text, fields, day);
      // «now» в брони на другой день — это не «прямо сейчас»: времени просто нет
      const word = said.time === 'now';
      const now = word && bangkokDay(Date.parse(row.ts)) >= day;
      return { row, time: word ? (now ? clockAt(row.ts) : '') : said.time, now, delivery: said.delivery };
    }
    return null;
  };
  const own = look(plate);
  if (own) return own;
  for (const x of q().movedFrom.all(day, `Бронь перенесена на #${plate} (%`)) {
    const r = plateKey(x.plate) === plateKey(plate) ? null : look(x.plate);
    if (r) return r;
  }
  return null;
}

/**
 * Строка плана на день (gameDesk.js, withPlaces) + место и время из отчёта группы. Место и время, которые перенос из
 * Автопроката поставил сам, не считаем: лучше без времени, чем ложная тревога. report — отчёт, если он есть
 */
export function whereTo(x) {
  if (x.kind !== 'pickup') return x;
  const p = x.place;
  const mine = { delivery: p && !p.placeGuess ? p.delivery : null, time: p && !p.timeGuess ? p.time : '', address: p?.address || '' };
  const r = bookedReport(x.plate, bangkokDay(Date.parse(x.at)));
  if (r) { mine.delivery ??= r.delivery; mine.time ||= r.time; }
  return { ...x, report: r, place: mine.delivery === null && !mine.time ? null : mine };
}

/** Номер задания: техника и день — правка отчёта или второй отчёт о той же брони задание не удвоят */
export const deliveryId = (plate, day) => `d:${plateKey(plate)}:${day}`;

/**
 * Что отвезти: list — выдачи плана (gameDesk.js, dayPlan) с day: 0 — сегодня, 1 — завтра; phones — имена по номерам WhatsApp.
 * Поля — как у заданий группы (courierTasks.js): пульт и карточка читают их одинаково
 */
export function deliveryTasks(list, { phones = new Map(), withClients = true } = {}) {
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    const x = whereTo(raw);
    if (x.kind !== 'pickup' || x.done || x.place?.delivery !== true) continue;
    const dayIso = bangkokDay(Date.parse(x.at));
    const id = deliveryId(x.plate, dayIso);
    if (seen.has(id)) continue;
    seen.add(id);
    const t = x.report ? taskOf(x.report.row, phones, withClients) : null;
    const now = Boolean(x.report?.now) && x.place.time === x.report.time;
    out.push({
      id, msg: x.report?.row.id || null, ts: x.report?.row.ts || null, kind: 'task', task: 'deliver', day: x.day || 0, plate: x.plate, model: x.model, plateTo: '', modelTo: '', now,
      time: now ? '' : x.place.time, at: taskTime(x.place.time), location: x.place.address || t?.location || '', money: t?.money || [], helmets: t?.helmets ?? null,
      contact: t?.contact || '', notes: t?.notes || [], assignees: t?.assignees || [], author: t?.author || '', nobody: !t?.assignees.length, mine: false
    });
  }
  return out.sort((a, b) => a.day - b.day || (a.at || '99').localeCompare(b.at || '99'));
}
