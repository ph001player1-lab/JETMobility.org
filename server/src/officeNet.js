/**
 * ============================================================================
 * Сеть офиса — для «Игры»: кто вне рабочего времени работает в офисе, а кто из дома
 * ============================================================================
 * Админ, находясь в офисе, нажимает в «Настройках» → «Вид портала»: «Мы сейчас
 * в офисе — запомнить сеть». Запоминается только адрес интернета офиса
 * (IPv4 — целиком, IPv6 — первые 4 группы: у всех устройств одной сети они
 * одинаковые). Адреса сотрудников нигде не хранятся: с каждым пульсом портала
 * сервер только сравнивает адрес с сетью офиса и помнит в памяти «в офисе / нет».
 * Вне рабочего времени (до 10:00 и после 19:00) касания портала не из сети офиса —
 * «на связи из дома»: человек есть в «Команде», но не в офисе (game.js).
 * ============================================================================
 */

import * as db from './db.js';
import { HttpError, sendJson, readJson, clientIp } from './http.js';
import { can } from './roles.js';
import { LIMITS } from './dashboard.js';

const KEY = 'office_nets';
const MAX_NETS = 5;
// Когда последний раз видели пульс из каждой сети офиса (только в памяти)
const seen = new Map();

/** Адрес → ключ сети: IPv4 целиком, IPv6 — первые 4 группы (/64); непонятное — null */
export function netKey(ip) {
  let a = String(ip || '').trim().toLowerCase();
  if (a.startsWith('::ffff:') && a.includes('.')) a = a.slice(7);
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(a)) return a.split('.').every((x) => Number(x) <= 255) ? a : null;
  if (!a.includes(':') || !/^[0-9a-f:]+$/.test(a)) return null;
  // Развернуть «::» до 8 групп
  const [head, tail = null] = a.split('::');
  const h = head ? head.split(':') : [];
  const t = tail === null ? [] : tail ? tail.split(':') : [];
  const groups = tail === null ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

/** Рабочее время по Пхукету (10:00–19:00, как в «Обзоре»): днём сеть не важна */
export function isWorkTime(ms) {
  const h = new Date(ms + 7 * 3600000).getUTCHours();
  return h >= LIMITS.workFromHour && h < LIMITS.workToHour;
}

/** Сохранённые сети офиса: [{ net, by, at }] */
export function officeNets() {
  try {
    const list = JSON.parse(db.getSetting(KEY) || '[]');
    return Array.isArray(list) ? list.filter((x) => x && typeof x.net === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Запрос — из сети офиса? true / false; null — сеть офиса ещё не задана (или адрес не понять).
 * Отмечает, когда последний раз видели эту сеть офиса
 */
export function fromOffice(req, now = Date.now()) {
  const nets = officeNets();
  if (!nets.length) return null;
  const key = netKey(clientIp(req));
  if (!key) return null;
  const hit = nets.some((x) => x.net === key);
  if (hit) seen.set(key, now);
  return hit;
}

function view(req) {
  const here = netKey(clientIp(req));
  return {
    nets: officeNets().map((x) => ({ ...x, seenAt: seen.has(x.net) ? new Date(seen.get(x.net)).toISOString() : null, here: x.net === here })),
    // Откуда сейчас сам админ: адрес не показываем — только «эта сеть уже сохранена» или нет
    hereKnown: Boolean(here),
    hereSaved: Boolean(here) && officeNets().some((x) => x.net === here)
  };
}

/** GET /api/staff/office-net — сети офиса (админ) */
export async function officeNetRoute(staff, req, res) {
  if (!can(staff, 'access.admin')) throw new HttpError(403, 'admin_only');
  if (req.method === 'GET') return sendJson(res, 200, view(req));
  // POST { action: 'add' } — запомнить сеть, из которой сейчас админ; { action: 'remove', net }
  const body = await readJson(req);
  const list = officeNets();
  if (body.action === 'add') {
    const key = netKey(clientIp(req));
    if (!key) throw new HttpError(400, 'bad_network');
    if (!list.some((x) => x.net === key)) {
      list.push({ net: key, by: staff.name || staff.email, at: new Date().toISOString() });
      while (list.length > MAX_NETS) list.shift();
    }
    seen.set(key, Date.now());
  } else if (body.action === 'remove') {
    const i = list.findIndex((x) => x.net === String(body.net || ''));
    if (i < 0) throw new HttpError(404, 'not_found');
    list.splice(i, 1);
  } else {
    throw new HttpError(400, 'bad_action');
  }
  db.setSetting(KEY, JSON.stringify(list));
  sendJson(res, 200, view(req));
}

/** Для тестов */
export function _resetOfficeNets() {
  db.setSetting(KEY, '[]');
  seen.clear();
}
