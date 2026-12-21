/**
 * ============================================================================
 * Цифры Wix для kokoncar.com («Маркетинг» → блок «🌐 kokoncar.com»)
 * ============================================================================
 * kokoncar.com работает на Wix. Wix сам считает посетителей и визиты; раз в час
 * берём их по дням за последние 62 дня (больше Wix за раз не отдаёт) и храним
 * в wix_stats: это история до нашего счётчика (siteStats.js, POST /api/public/hit)
 * и сверка с ним. Ещё — сколько раз отправили форму «Связаться» на сайте: эти
 * письма уходят на почту Wix и в портал не попадают.
 *   visitors — уникальные посетители за день (Wix), sessions — визиты,
 *   forms    — отправленные формы.
 * Ключ: WIX_API_KEY (в Wix: «Настройки» → «API-ключи», право только «Аналитика»),
 * на сервер — через deploy/set-secret.sh. Без ключа модуль молчит. Номер сайта
 * WIX_SITE_ID (по умолчанию — kokoncar.com) не секрет: он есть в коде страниц.
 * ============================================================================
 */

import * as db from './db.js';
import { bangkokDay } from './util.js';

const API = (process.env.WIX_API_BASE || 'https://www.wixapis.com').replace(/\/+$/, '');
const SITE_ID = process.env.WIX_SITE_ID || '3514409a-f62a-48fe-93f2-b49a0bed25c7';
const EVERY_MS = 60 * 60 * 1000;
const DAYS = 62;
const DAY_MS = 86400000;
const METRICS = { TOTAL_UNIQUE_VISITORS: 'visitors', TOTAL_SESSIONS: 'sessions', TOTAL_FORMS_SUBMITTED: 'forms' };
const STATE_KEY = 'wix_stats_state';

const q = {
  put: db.raw.prepare(`INSERT INTO wix_stats (day, metric, n) VALUES (?, ?, ?)
    ON CONFLICT(day, metric) DO UPDATE SET n = excluded.n`),
  range: db.raw.prepare('SELECT day, metric, n FROM wix_stats WHERE day >= ? AND day <= ?'),
  first: db.raw.prepare('SELECT MIN(day) d FROM wix_stats')
};

export const wixKeySet = () => Boolean(process.env.WIX_API_KEY);

function readState() {
  try { return JSON.parse(db.getSetting(STATE_KEY) || 'null') || {}; } catch { return {}; }
}

/**
 * Забрать цифры у Wix и записать по дням. Сегодняшний день Wix отдаёт неполным —
 * при следующем запросе он перезапишется. fetchImpl — для тестов.
 */
export async function fetchWixStats(now = Date.now(), fetchImpl = fetch) {
  const key = process.env.WIX_API_KEY;
  if (!key) return { ok: false, error: 'no_key' };
  const from = bangkokDay(now - (DAYS - 1) * DAY_MS);
  const to = bangkokDay(now + DAY_MS);
  const params = new URLSearchParams({ 'dateRange.startDate': `${from}T00:00:00.000Z`, 'dateRange.endDate': `${to}T00:00:00.000Z` });
  for (const m of Object.keys(METRICS)) params.append('measurementTypes', m);
  const at = new Date(now).toISOString();
  try {
    const res = await fetchImpl(`${API}/analytics/v2/site-analytics/data?${params}`, {
      headers: { Authorization: key, 'wix-site-id': SITE_ID }, signal: AbortSignal.timeout(30000)
    });
    if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ? `ключ не подходит (Wix: ${res.status})` : `Wix ответил ${res.status}`);
    const data = await res.json();
    let rows = 0;
    db.raw.exec('BEGIN');
    try {
      for (const m of data?.data || []) {
        const metric = METRICS[m.type];
        if (!metric) continue;
        for (const v of m.values || []) {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v.date)) || !Number.isFinite(Number(v.value))) continue;
          q.put.run(v.date, metric, Math.round(Number(v.value)));
          rows++;
        }
      }
      db.raw.exec('COMMIT');
    } catch (err) {
      db.raw.exec('ROLLBACK');
      throw err;
    }
    db.setSetting(STATE_KEY, JSON.stringify({ at, ok: true, error: null, rows }));
    return { ok: true, rows };
  } catch (err) {
    const error = String(err.message || err).slice(0, 200);
    db.setSetting(STATE_KEY, JSON.stringify({ ...readState(), at, ok: false, error }));
    return { ok: false, error };
  }
}

/** Цифры Wix за дни [fromDay, toDay]: итоги и по дням */
export function wixSummary(fromDay, toDay) {
  const days = new Map();
  for (const r of q.range.all(fromDay, toDay)) {
    if (!days.has(r.day)) days.set(r.day, { day: r.day, visitors: 0, sessions: 0, forms: 0 });
    days.get(r.day)[r.metric] = r.n;
  }
  const byDay = [...days.values()].sort((a, b) => b.day.localeCompare(a.day));
  const sum = (k) => byDay.reduce((s, d) => s + d[k], 0);
  const state = readState();
  return {
    keySet: wixKeySet(),
    since: q.first.get()?.d || null,
    checkedAt: state.at || null,
    ok: state.ok ?? null,
    error: state.error || null,
    totals: { visitors: sum('visitors'), sessions: sum('sessions'), forms: sum('forms') },
    byDay
  };
}

export function startWixStats() {
  if (!wixKeySet()) return;
  const run = () => fetchWixStats().then((r) => {
    if (!r.ok) console.error('Wix stats failed:', r.error);
  });
  setTimeout(run, 20 * 1000).unref();
  setInterval(run, EVERY_MS).unref();
}
