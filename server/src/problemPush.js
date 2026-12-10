/**
 * Push «⚠ Новые ошибки отдела» на телефон (решение владельца): когда в отделах сотрудника появилась
 * новая ошибка (● — не предупреждение). Менеджер — продажи, механик — сервис, владелец и админ — все
 * отделы (deptsOf в dashboard.js).
 *
 * Сводкой, не чаще раза в час и только в рабочее время (10:00–19:00 по Пхукету): то, что появилось
 * ночью, придёт утром одной сводкой. Об ошибке, о которой уже сообщили, второй раз не пишем, пока она
 * не исчезнет. Первый раз (новый телефон, первый запуск) ничего не шлём — только запоминаем, что уже есть:
 * старые ошибки и так видны на ⚠ в портале.
 */
import crypto from 'node:crypto';
import * as db from './db.js';
import { problemsCached, deptsOf, problemKey } from './dashboard.js';
import { isWorkTime } from './officeNet.js';
import { pushEmails, pushStaff, pushToEmail } from './push.js';

const KEY = 'push_problem_state';
const TICK_MS = 5 * 60 * 1000;
const FIRST_MS = 2 * 60 * 1000;
const GAP_MS = 60 * 60 * 1000;
const SHOW = 3;

const TEXTS = {
  ru: { title: '⚠ Новые ошибки отдела: {n}', more: 'и ещё {n}' },
  en: { title: '⚠ New errors in your department: {n}', more: 'and {n} more' },
  th: { title: '⚠ ข้อผิดพลาดใหม่ในแผนกของคุณ: {n}', more: 'และอีก {n}' }
};
const T = (lang, key, vars = {}) => (TEXTS[lang] || TEXTS.ru)[key].replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));

// В настройке — не заголовки ошибок, а короткие отпечатки
const hash = (s) => crypto.createHash('sha1').update(s).digest('base64url').slice(0, 12);
// Та же ошибка на другом языке: вид, код и куда ведёт (заголовок у каждого языка свой)
const place = (p) => [p.group, p.code || '', p.target?.tab || '', p.target?.q || ''].join('|');

function load() {
  try {
    const v = JSON.parse(db.getSetting(KEY) || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

/** Текст сводки на языке устройства: сколько и первые три заголовка */
async function payloadFor(lang, fresh, problemsOf, now) {
  let list = fresh;
  if (lang !== 'en') {
    try {
      const local = await problemsOf(lang, now);
      list = fresh.map((p) => local.find((x) => x.level === 'error' && place(x) === place(p)) || p);
    } catch { /* нет перевода — по-английски */ }
  }
  const titles = list.slice(0, SHOW).map((p) => p.title);
  if (list.length > SHOW) titles.push(T(lang, 'more', { n: list.length - SHOW }));
  return { title: T(lang, 'title', { n: list.length }), body: titles.join(' · ').slice(0, 200), tag: 'problems', url: '/?open=alerts' };
}

/**
 * Один обход: кому из подписанных есть что прислать. Зависимости подставляют тесты.
 * Возвращает [{ email, n }] — кому и сколько новых ошибок отправили.
 */
export async function tickProblemPush({
  now = Date.now(), emails = pushEmails, staffOf = pushStaff, send = pushToEmail, problemsOf = problemsCached, workTime = isWorkTime
} = {}) {
  const list = emails();
  if (!list.length) return [];
  const all = await problemsOf('en', now);
  const state = load();
  const stamp = new Date(now).toISOString();
  const sent = [];
  let changed = false;
  for (const email of list) {
    const depts = deptsOf(await staffOf(email));
    if (!depts.length) continue;
    const errors = all.filter((p) => p.level === 'error' && depts.includes(p.category));
    const keys = errors.map((p) => hash(problemKey(p)));
    let st = state[email];
    if (!st || typeof st.seen !== 'object') {
      // Первый раз — только запомнить, что уже есть
      state[email] = { at: null, seen: Object.fromEntries(keys.map((k) => [k, stamp])) };
      changed = true;
      continue;
    }
    // Исправленные забываем: если ошибка вернётся, она снова новая
    const current = new Set(keys);
    for (const k of Object.keys(st.seen)) if (!current.has(k)) { delete st.seen[k]; changed = true; }
    const fresh = errors.filter((p, i) => !st.seen[keys[i]]);
    if (!fresh.length || !workTime(now)) continue;
    if (st.at && now - Date.parse(st.at) < GAP_MS) continue;
    const texts = {};
    for (const lang of Object.keys(TEXTS)) texts[lang] = await payloadFor(lang, fresh, problemsOf, now);
    const n = await send(email, (lang) => texts[lang] || texts.ru);
    // Устройств нет (отписался) — не отмечаем: появится телефон — придёт следующей сводкой
    if (!n) continue;
    for (let i = 0; i < errors.length; i++) if (!st.seen[keys[i]]) st.seen[keys[i]] = stamp;
    st.at = stamp;
    changed = true;
    sent.push({ email, n: fresh.length });
  }
  if (changed) db.setSetting(KEY, JSON.stringify(state));
  if (sent.length) console.log(`Problem push: ${sent.map((s) => s.n).join('+')} new error(s) to ${sent.length} employee(s)`);
  return sent;
}

let timer = null;
let busy = false;
const run = async () => {
  if (busy) return;
  busy = true;
  try { await tickProblemPush(); } catch (err) { console.error('Problem push failed:', err.message); } finally { busy = false; }
};

export function startProblemPush() {
  if (timer) return;
  setTimeout(run, FIRST_MS).unref?.();
  timer = setInterval(run, TICK_MS);
  timer.unref?.();
}
