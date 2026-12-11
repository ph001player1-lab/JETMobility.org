/**
 * ============================================================================
 * Личные настройки вида портала (у каждого сотрудника свои)
 * ============================================================================
 *   assistant: 'button' — кнопка ✨ справа внизу (над «＋ Операция») — так у новых сотрудников;
 *              'bar'    — строка ввода помощника всегда внизу экрана по центру
 *                         (＋ скриншот · вопрос · 🎙 · ↑).
 *   anim:      'all'       — все анимации в «Игре» (по умолчанию);
 *              'important' — только важные: деньги, ошибки, клиенты агентов, оплаты инвесторам;
 *              'off'       — без анимаций: техника и люди сразу на своих местах.
 *   emo:       'standard'  — обычная «Игра» (по умолчанию);
 *              'emotional' — сценки с персонажами поверх блоков по настоящим событиям (переключатель в шапке игры).
 * Меняет сам сотрудник (в окне помощника) или админ — любому («Настройки» →
 * «Вид портала»).
 * ============================================================================
 */

import * as db from './db.js';
import { HttpError, sendJson, readJson } from './http.js';
import { can } from './roles.js';
import { assignees } from './internalRequests.js';
import { config } from './config.js';

const ASSISTANT = ['button', 'bar'];
const ANIM = ['all', 'important', 'off'];
// Таблички над техникой и людьми в «Игре» (кнопка 🏷️): все / скрыты / только важные (по умолчанию)
const LABELS = ['all', 'off', 'important'];
// «Игра»: стандартный вид или эмоциональный (сценки по событиям)
const EMO = ['standard', 'emotional'];

const q = {
  get: db.raw.prepare('SELECT prefs FROM staff_prefs WHERE email = ?'),
  set: db.raw.prepare(`INSERT INTO staff_prefs (email, prefs, updated_at, updated_by) VALUES (?, ?, ?, ?)
    ON CONFLICT(email) DO UPDATE SET prefs = excluded.prefs, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
};

export function prefsOf(email) {
  let saved = {};
  try { saved = JSON.parse(q.get.get(String(email || '').toLowerCase())?.prefs || '{}') || {}; } catch { /* по умолчанию */ }
  return { assistant: ASSISTANT.includes(saved.assistant) ? saved.assistant : 'button', anim: ANIM.includes(saved.anim) ? saved.anim : 'all', labels: LABELS.includes(saved.labels) ? saved.labels : 'important',
    emo: EMO.includes(saved.emo) ? saved.emo : 'standard' };
}

// Один раз (декабрь 2026): помощник у всех — строкой ввода. Кто захочет кнопку — вернёт её
// сам (в окне помощника) или админ («Настройки» → «Вид портала»)
if (db.getSetting('prefs_assistant_bar') !== '1') {
  let moved = 0;
  for (const row of db.raw.prepare('SELECT email, prefs FROM staff_prefs').all()) {
    let p = {};
    try { p = JSON.parse(row.prefs || '{}') || {}; } catch { /* испорчено — запишем заново */ }
    if (p.assistant === 'bar') continue;
    q.set.run(row.email, JSON.stringify({ ...p, assistant: 'bar' }), new Date().toISOString(), 'default');
    moved++;
  }
  db.setSetting('prefs_assistant_bar', '1');
  if (moved) console.log(`View settings: assistant switched to the input bar for ${moved} staff`);
}

// Один раз (11.12.2026): у новых сотрудников помощник — кнопкой ✨. Тем, кто уже есть в портале
// (в «Доступах», входил в портал или в STAFF_EMAILS), записываем их нынешний вид — строку ввода,
// чтобы у них ничего не поменялось
if (db.getSetting('prefs_assistant_new_button') !== '1') {
  const emails = new Set(config.staff.extraEmails);
  for (const r of db.raw.prepare("SELECT email FROM access_staff WHERE email IS NOT NULL AND email <> ''").all()) emails.add(String(r.email).toLowerCase());
  for (const r of db.raw.prepare('SELECT DISTINCT email FROM staff_sessions').all()) emails.add(String(r.email).toLowerCase());
  let kept = 0;
  for (const email of emails) {
    let p = {};
    try { p = JSON.parse(q.get.get(email)?.prefs || '{}') || {}; } catch { /* испорчено — запишем заново */ }
    if (ASSISTANT.includes(p.assistant)) continue;
    q.set.run(email, JSON.stringify({ ...p, assistant: 'bar' }), new Date().toISOString(), 'default');
    kept++;
  }
  db.setSetting('prefs_assistant_new_button', '1');
  if (kept) console.log(`View settings: input bar kept for ${kept} current staff; new staff get the ✨ button`);
}

function save(email, input, by) {
  const next = { ...prefsOf(email) };
  if (input.assistant !== undefined) {
    if (!ASSISTANT.includes(input.assistant)) throw new HttpError(400, 'bad_value');
    next.assistant = input.assistant;
  }
  if (input.anim !== undefined) {
    if (!ANIM.includes(input.anim)) throw new HttpError(400, 'bad_value');
    next.anim = input.anim;
  }
  if (input.labels !== undefined) {
    if (!LABELS.includes(input.labels)) throw new HttpError(400, 'bad_value');
    next.labels = input.labels;
  }
  if (input.emo !== undefined) {
    if (!EMO.includes(input.emo)) throw new HttpError(400, 'bad_value');
    next.emo = input.emo;
  }
  q.set.run(String(email).toLowerCase(), JSON.stringify(next), new Date().toISOString(), by);
  return next;
}

/** POST /api/staff/prefs { assistant, anim, labels, emo } — свои настройки вида */
export async function prefsSelf(staff, req, res) {
  const body = await readJson(req);
  sendJson(res, 200, { prefs: save(staff.email, body, staff.email) });
}

/** GET|POST /api/staff/prefs/staff — админ: вид портала у каждого сотрудника ({ email, assistant, anim }) */
export async function prefsStaff(staff, req, res) {
  if (!can(staff, 'access.admin')) throw new HttpError(403, 'admin_only');
  if (req.method === 'POST') {
    const body = await readJson(req);
    const email = String(body.email || '').toLowerCase();
    if (!assignees().some((a) => a.email === email)) throw new HttpError(404, 'not_found');
    save(email, body, staff.email);
    console.log(`View settings of ${email} changed by ${staff.email}: ${JSON.stringify(prefsOf(email))}`);
  }
  sendJson(res, 200, { staff: assignees().map((a) => ({ ...a, ...prefsOf(a.email) })) });
}
