/**
 * Вход «не держится»: код принят, а следующий запрос портала приходит без cookie входа
 * (браузер его не сохранил: файлы cookie запрещены, встроенный браузер приложения и т. п.).
 * Портал сообщает об этом сам — админ видит в «Доступах», на каком устройстве и в каком браузере.
 *
 *   POST /api/staff/login-trouble { email } — без входа; принимается только сразу после входа
 *   по коду с этой почтой (иначе чужие отметки ставить нельзя)
 */
import * as db from './db.js';
import { readJson, sendJson } from './http.js';
import { browserOf } from './push.js';

const KEY = 'login_trouble';
const WINDOW_MS = 10 * 60000;          // сообщение принимаем 10 минут после входа по коду
const KEEP_MS = 14 * 86400000;         // в «Доступах» показываем две недели
const recent = new Map();              // почта → когда вошла по коду (в памяти)

/** Вход по коду прошёл — следующие 10 минут портал может сообщить, что вход не сохранился */
export function noteLogin(email, now = Date.now()) {
  recent.set(String(email).toLowerCase(), now);
  if (recent.size > 200) for (const [k, at] of recent) if (now - at > WINDOW_MS) recent.delete(k);
}

function load() {
  try { return JSON.parse(db.getSetting(KEY) || '{}') || {}; } catch { return {}; }
}

/** Почта → { at, browser }: у кого вход не сохранялся за последние две недели */
export function loginTroubles(now = Date.now()) {
  const out = new Map();
  for (const [email, x] of Object.entries(load())) if (now - Date.parse(x.at) < KEEP_MS) out.set(email, x);
  return out;
}

/** Успешный вход с этой почтой — прежняя отметка больше не нужна */
export function clearTrouble(email) {
  const all = load();
  const key = String(email).toLowerCase();
  if (!all[key]) return;
  delete all[key];
  db.setSetting(KEY, JSON.stringify(all));
}

/** POST /api/staff/login-trouble { email } */
export async function loginTroubleRoute(req, res) {
  const now = Date.now();
  const body = await readJson(req);
  const email = String(body.email || '').trim().toLowerCase();
  const at = recent.get(email);
  if (!at || now - at > WINDOW_MS) return sendJson(res, 200, { ok: false });
  recent.delete(email);    // одна отметка на один вход
  const browser = browserOf(req.headers['user-agent']);
  const all = load();
  all[email] = { at: new Date(now).toISOString(), browser };
  for (const [k, x] of Object.entries(all)) if (now - Date.parse(x.at) >= KEEP_MS) delete all[k];
  db.setSetting(KEY, JSON.stringify(all));
  console.warn(`Login: ${email} signed in, but the browser did not keep the login cookie (${browser || 'unknown browser'})`);
  return sendJson(res, 200, { ok: true });
}
