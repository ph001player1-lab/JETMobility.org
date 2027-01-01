/**
 * ↩️ Как вернётся техника (решение владельца 01.01.2027, модуль «Курьеры»): клиент привезёт сам или забираем у него, где и
 * во сколько. До сих пор это знал только менеджер: задания «To pick up» писал он один, руками. Теперь источники по порядку:
 *   1. сказал клиент в переписке или решил диспетчер на пульте — таблица return_plans;
 *   2. форма брони и договор («забрать технику у клиента») — gameDesk.js, placeOf;
 *   3. не знает никто — строка на пульте, а не молчание (apReturns.js).
 * Здесь только чтение и запись плана: вопросы клиенту — apReturns.js, отправка курьерам — apCouriers.js.
 */
import * as db from './db.js';
import { bangkokDay, nowIso, DAY_MS } from './util.js';
import { plateKey } from './fleet.js';
import { taskTime } from './courierTasks.js';

const parse = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };
let Q = null;
const q = () => Q || (Q = {
  one: db.raw.prepare('SELECT * FROM return_plans WHERE plate_key = ? AND day = ?'),
  put: db.raw.prepare(`INSERT INTO return_plans (plate_key, day, state, chat_key, asked_at, time, place, fee, said, by_name, at)
    VALUES (@plate_key, @day, @state, @chat_key, @asked_at, @time, @place, @fee, @said, @by_name, @at)
    ON CONFLICT (plate_key, day) DO UPDATE SET state = excluded.state, chat_key = excluded.chat_key, asked_at = excluded.asked_at, time = excluded.time,
      place = excluded.place, fee = excluded.fee, said = excluded.said, by_name = excluded.by_name, at = excluded.at`),
  drop: db.raw.prepare('DELETE FROM return_plans WHERE plate_key = ? AND day = ?'),
  chat: db.raw.prepare('SELECT * FROM return_plans WHERE chat_key = ? AND day >= ? ORDER BY at DESC LIMIT 1'),
  open: db.raw.prepare("SELECT * FROM return_plans WHERE state IN ('asked', 'where') AND chat_key IS NOT NULL AND day >= ? ORDER BY id"),
  reports: db.raw.prepare(`SELECT m.kind, m.ts, m.data FROM wa_message_plates p JOIN wa_messages m ON m.id = p.message_id
    WHERE p.plate = ? AND m.kind IN ('issue', 'booking', 'changed') AND m.status != 'ignored' AND m.ts > ? ORDER BY m.ts DESC LIMIT 12`),
  task: db.raw.prepare(`SELECT 1 FROM wa_message_plates p JOIN wa_messages m ON m.id = p.message_id
    WHERE p.plate = ? AND m.kind IN ('pickup_task', 'change_task') AND m.status != 'ignored' AND m.ts > ? LIMIT 1`)
});

/** Что решено или спрошено: state — asked (спросили), where (заберём, ждём время и место), pickup, office, extend */
export const planOf = (plate, day) => q().one.get(plateKey(plate), day) || null;
export function savePlan({ plate, day, ...x }) {
  const was = planOf(plate, day) || {};
  q().put.run({ plate_key: plateKey(plate), day, state: 'asked', chat_key: null, asked_at: null, time: null, place: null, fee: null, said: null, by_name: null,
    ...Object.fromEntries(Object.entries(was).filter(([k]) => k !== 'id')), ...x, at: nowIso() });
  return planOf(plate, day);
}
/** Вернуть, как было до решения на пульте: before — прежняя строка или null */
export function restorePlan(plate, day, before) {
  if (!before) return q().drop.run(plateKey(plate), day);
  const { id, plate_key: key, ...rest } = before;
  return savePlan({ plate: key || plate, ...rest, day });
}
export const planOfChat = (chatKey, now = Date.now()) => q().chat.get(chatKey, bangkokDay(now)) || null;
export const plansOpen = (now = Date.now()) => q().open.all(bangkokDay(now));

/** Место и время возврата для плана дня и «Моего маршрута»; null — в этой таблице решения нет */
export function returnPlace(plate, day) {
  const p = planOf(plate, day);
  if (!p || !['pickup', 'office', 'where'].includes(p.state)) return null;
  return { delivery: p.state !== 'office', address: p.place || '', time: p.time || '', ...(p.fee !== null ? { fee: p.fee } : {}) };
}

/** Задание «To pick up» об этой технике уже написал человек */
export const askedByHand = (plate, now = Date.now()) => Boolean(q().task.get(String(plate), new Date(now - 40 * 3600000).toISOString()));

const OFFICE = /(?<!\p{L})(?:office|офис\p{L}*|our (?:shop|office))(?!\p{L})/iu;
const fieldsOf = (plate, now) => q().reports.all(String(plate), new Date(now - 120 * DAY_MS).toISOString()).map((r) => ({ kind: r.kind, ts: r.ts, fields: parse(r.data).fields || {} }));

/** Куда привозили: место из последнего отчёта группы о выдаче или брони этой техники. Офис — не место */
export function lastPlace(plate, now = Date.now()) {
  for (const r of fieldsOf(plate, now)) {
    const s = String(r.fields.location || '').trim();
    if (s.length > 3 && !(OFFICE.test(s) && s.length < 40)) return s.slice(0, 200);
  }
  return '';
}

/** Какой залог взяли на самом деле: { amount, currency } | { options } — в отчёте два варианта | null */
export function depositOf(fields) {
  const money = fields?.money || [];
  const dep = money.filter((m) => m.key === 'deposit' && m.amounts?.length);
  if (!dep.length) return null;
  const exact = [...dep].reverse().find((m) => m.amounts.length === 1);
  if (exact) return exact.amounts[0];
  const options = dep.at(-1).amounts.slice(0, 3);
  // «Received: 7,000 thb + 300 usd»: валюта из строки полученного решает
  const got = money.filter((m) => m.key === 'received' || (m.key === 'total' && /received/i.test(m.text || ''))).flatMap((m) => m.amounts || []);
  const hit = options.filter((o) => o.currency !== 'THB' && got.some((g) => g.currency === o.currency && g.amount === o.amount));
  return hit.length === 1 ? hit[0] : { options };
}

const sum = (a) => `${Number(a.amount).toLocaleString('en-US')} ${String(a.currency || 'THB').toLowerCase()}`;
/** Номер задания «забрать»: техника и день */
export const returnId = (plate, day) => `r:${plateKey(plate)}:${day}`;

/**
 * Что забрать у клиентов: list — возвраты плана (dayPlan + withPlaces) с day: 0 — сегодня, 1 — завтра. Задание из группы об этой
 * же технике главнее: taken — номера, по которым оно уже есть. Поля — как у заданий группы
 */
export function pickupTasks(list, { taken = new Set(), withClients = true, now = Date.now() } = {}) {
  const out = [];
  for (const x of list) {
    if (x.kind !== 'return' || x.done || x.place?.delivery !== true || taken.has(plateKey(x.plate))) continue;
    const day = bangkokDay(Date.parse(x.at));
    const id = returnId(x.plate, day);
    if (out.some((t) => t.id === id)) continue;
    const last = fieldsOf(x.plate, now).find((r) => ['issue', 'booking'].includes(r.kind));
    const dep = depositOf(last?.fields);
    const contact = typeof last?.fields.contact === 'string' ? last.fields.contact : [last?.fields.contact?.name, last?.fields.contact?.phone].filter(Boolean).join(' ');
    out.push({
      id, msg: null, ts: null, kind: 'task', task: 'pickup', day: x.day || 0, plate: x.plate, model: x.model, plateTo: '', modelTo: '', now: false,
      time: x.place.time || '', at: taskTime(x.place.time), location: x.place.address || lastPlace(x.plate, now),
      money: [...(x.place.fee > 0 ? [`To receive: ${sum({ amount: x.place.fee })} (pick up)`] : []),
        ...(dep ? [`To return: ${dep.options ? dep.options.map(sum).join(' / ') : sum(dep)} (deposit)`] : [])],
      helmets: last?.fields.helmets ?? null, contact: withClients ? String(contact || '').slice(0, 80) : '', notes: [], assignees: [], author: '', nobody: true, mine: false
    });
  }
  return out;
}
