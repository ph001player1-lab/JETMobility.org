/**
 * Задания курьерам из рабочей группы WhatsApp: «To pick up …» (забрать технику у клиента) и
 * «To change …» (замена) — для «🏠 Мой маршрут» курьера.
 *
 * Кому поручено — по строке «@…» (наблюдатель сопоставляет номер WhatsApp с «Доступами», как в «Журнале»).
 * Без «@» задание видят все курьеры с пометкой «никому не поручено».
 * Задание закрыто, когда после него по той же машине пришёл отчёт «Accepted» / «Changed» в группе
 * или портал записал возврат или замену (событие по машине после задания); старше 2 дней — не показываем.
 * Деньги («To receive», «To return»…) — строками как в сообщении: что взять с клиента и что ему вернуть.
 */

import { listMessages, toEvent } from './journal/journal.js';
import { staffPhones } from './staffUsers.js';
import { plateKey } from './fleet.js';
import { handoverSaid } from './bookingWhen.js';

let offNow = () => [];
/** Снятые на пульте задания (pultFacts.js) */
export const setTasksOff = (fn) => { offNow = fn; };

const TASK_KINDS = ['pickup_task', 'change_task'];
const DONE_KINDS = ['return', 'changed'];
const KEEP_MS = 2 * 86400000;
// Последнее событие машины в портале, которое закрывает задание: возврат — забор, замена или выдача другой — замену
const PICKUP_DONE = new Set(['return', 'p_free', 'changed']);
const CHANGE_DONE = new Set(['return', 'p_free', 'changed', 'p_rent', 'issue']);
// Строки с деньгами, которые нужны курьеру в дороге (взять, вернуть, удержать, доставка и забор)
const MONEY_KEYS = new Set(['to_receive', 'to_return', 'to_deduct', 'pickup_fee', 'delivery', 'return_deposit', 'left', 'other']);

const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const norm = (s) => clip(s, 80).toLowerCase().replace(/^[@~]+/, '');

/** Время из «Time:» — «14:00», «2pm», «14.30» → «14:00» (для порядка в маршруте); нет — '' */
export function taskTime(text) {
  const s = String(text || '').toLowerCase();
  const m = s.match(/\b(\d{1,2})[:.](\d{2})\b/);
  if (m && Number(m[1]) < 24 && Number(m[2]) < 60) return `${m[1].padStart(2, '0')}:${m[2]}`;
  const ap = s.match(/\b(\d{1,2})\s*(am|pm)\b/);
  if (ap && Number(ap[1]) >= 1 && Number(ap[1]) <= 12) {
    const h = (Number(ap[1]) % 12) + (ap[2] === 'pm' ? 12 : 0);
    return `${String(h).padStart(2, '0')}:00`;
  }
  return '';
}

/** Сообщение группы (строка wa_messages) → задание; phones — имена сотрудников по номеру */
export function taskOf(row, phones, withClients) {
  const e = toEvent(row, phones, withClients);
  const f = e.fields || {};
  const main = e.plates.find((p) => p.role === 'main' || p.role === 'from') || e.plates[0] || null;
  const to = e.plates.find((p) => p.role === 'to') || null;
  return {
    id: e.id,
    ts: e.ts,
    task: row.kind === 'change_task' ? 'change' : 'pickup',
    plate: main?.plate || '',
    model: main?.model || f.model || '',
    plateTo: to?.plate || '',
    modelTo: to?.model || '',
    time: clip(f.time, 40),
    at: taskTime(f.time),
    location: clip(f.location, 200),
    money: (f.money || []).filter((m) => MONEY_KEYS.has(m.key)).map((m) => clip(m.text, 120)).filter(Boolean).slice(0, 6),
    helmets: Number.isFinite(f.helmets) ? f.helmets : null,
    contact: withClients ? clip(f.contact, 80) : '',
    notes: (f.notes || []).map((n) => clip(n, 160)).filter(Boolean).slice(0, 4),
    assignees: (f.assignees || []).map((a) => clip(a, 60)).filter(Boolean),
    author: clip(e.author, 60)
  };
}

/** Поручено этому сотруднику: имя из «Доступов» совпадает с «@…» (номер наблюдатель уже заменил именем) */
export const assignedTo = (task, name) => Boolean(name) && task.assignees.some((a) => norm(a) === norm(name));

/** Снято на пульте (pultFacts.js) */
export const isTaskOff = (id) => offNow().includes(String(id));

/**
 * Открытые задания для «Мой маршрут». who — имя курьера (null — все: владелец и админ «смотрят как»).
 * cars — снимок портала: событие по машине после задания (возврат, замена в портале) закрывает его.
 */
export async function courierTasks({ who = null, now = Date.now(), cars = [], withClients = false } = {}) {
  const since = new Date(now - KEEP_MS).toISOString();
  const rows = listMessages({ kinds: TASK_KINDS, from: since, limit: 100 });
  if (!rows.length) return [];
  const phones = await staffPhones().catch(() => new Map());
  // Отчёты после задания: «Accepted» / «Changed» по той же машине
  const later = listMessages({ kinds: DONE_KINDS, from: since, limit: 200 }).map((r) => ({
    ts: r.ts, keys: (JSON.parse(r.data || '{}').plates || []).map((p) => plateKey(p.plate))
  }));
  const carBy = new Map(cars.map((c) => [plateKey(c.plate), c]));
  // Диспетчер снял задание на пульте — его нет ни там, ни в маршруте
  const off = new Set(offNow());
  const out = [];
  for (const row of rows) {
    if (off.has(String(row.id))) continue;
    const t = taskOf(row, phones, withClients);
    const key = plateKey(t.plate);
    if (!key) continue;
    const keys = [key, plateKey(t.plateTo)].filter(Boolean);
    if (later.some((x) => x.ts > t.ts && x.keys.some((k) => keys.includes(k)))) continue;
    // Портал: после задания машину вернули или заменили (событие «свободна» / замена), не просто оплата
    const car = carBy.get(key);
    const lastAt = Date.parse(car?.last?.at || '') || 0;
    const closing = t.task === 'change' ? CHANGE_DONE : PICKUP_DONE;
    if (car && lastAt > Date.parse(t.ts) && closing.has(car.last.kind)) continue;
    const mine = who ? assignedTo(t, who) : false;
    if (who && t.assignees.length && !mine) continue;
    out.push({ ...t, kind: 'task', day: 0, now: !t.at && handoverSaid(row.text, { time: t.time }).time === 'now', mine, nobody: !t.assignees.length });
  }
  // Сначала по времени из «Time:» (без времени — в конце), затем по порядку сообщений
  return out.sort((a, b) => (a.at || '99').localeCompare(b.at || '99') || a.ts.localeCompare(b.ts)).slice(0, 20);
}
