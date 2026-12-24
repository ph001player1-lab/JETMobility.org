/**
 * ============================================================================
 * Статистика сайтов для вкладки «Маркетинг»
 * ============================================================================
 * Из того же журнала Caddy, что и трафик (traffic.js): только сайты
 * (jetmobility.org, kokoncar.com), только открытые страницы (GET, ответ 200),
 * без поисковых роботов. По дням и домену считаем:
 *   page    — просмотры страниц по адресу;
 *   ref     — откуда пришли (домен ссылки: google.com, instagram.com…;
 *             «прямой заход» — без ссылки); переходы внутри сайта не считаем;
 *   utm     — метка рекламы utm_source;
 *   device  — телефон / компьютер / планшет (по уникальным посетителям);
 * и уникальных посетителей (обезличенно: хеш адреса и браузера за день).
 * Люди (web_people): посетитель, у которого страница открылась по-настоящему —
 * сработал скрипт сайта (на kokoncar.com — счётчик, на jetmobility.org — site.js
 * шлёт «seen»). Роботы, превью ссылок в мессенджерах и сканеры скрипт не запускают.
 * uid человека — хеш месяца, сайта, адреса и браузера: «уникальные за период» —
 * число разных uid (в пределах календарного месяца один человек — один uid).
 * kokoncar.com работает на Wix, до журнала Caddy не доходит: его открытия
 * страниц и нажатия кнопок связи (click: wa / tg / tel / mail) присылает
 * скрипт-счётчик с сайта (addHit), visit — визиты (первый просмотр за визит).
 * ============================================================================
 */

import crypto from 'node:crypto';
import * as db from './db.js';
import { noteSiteHit } from './gameLive.js';

export const SITE_HOSTS = ['jetmobility.org', 'kokoncar.com'];
const BOT_UA = /bot|crawl|spider|slurp|preview|scan|python|curl|wget|httpclient|go-http|java\/|headless|lighthouse/i;

const q = {
  // Источник по коду короткой ссылки (marketing.js сюда не импортируем — он сам читает эту статистику)
  short: db.raw.prepare('SELECT code FROM marketing_sources WHERE short = ? AND active = 1'),
  add: db.raw.prepare(`INSERT INTO web_stats (day, host, dim, value, n) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(day, host, dim, value) DO UPDATE SET n = n + excluded.n`),
  visitor: db.raw.prepare('INSERT OR IGNORE INTO web_visitors (day, host, hash) VALUES (?, ?, ?)'),
  person: db.raw.prepare('INSERT OR IGNORE INTO web_people (day, host, uid) VALUES (?, ?, ?)'),
  prunePeople: db.raw.prepare('DELETE FROM web_people WHERE day < ?'),
  pruneStats: db.raw.prepare('DELETE FROM web_stats WHERE day < ?'),
  pruneVisitors: db.raw.prepare('DELETE FROM web_visitors WHERE day < ?')
};

const siteOf = (host) => {
  const h = String(host || '').toLowerCase().replace(/:\d+$/, '').replace(/^www\./, '');
  return SITE_HOSTS.includes(h) ? h : null;
};

/** Домен ссылки без «www.», «m.», «l.» (l.facebook.com → facebook.com) */
function refDomain(referer, site) {
  if (!referer) return 'прямой заход';
  let host;
  try {
    host = new URL(referer).hostname.toLowerCase();
  } catch {
    return 'прямой заход';
  }
  host = host.replace(/^(www|m|l|lm|mobile)\./, '');
  if (host === site || host.endsWith(`.${site}`)) return null;
  // google.co.th, google.ru → google
  if (/(^|\.)google\./.test(host)) return 'google';
  if (/(^|\.)yandex\./.test(host)) return 'yandex';
  return host.slice(0, 60);
}

const deviceOf = (ua) => (/ipad|tablet/i.test(ua) ? 'планшет' : /mobi|android|iphone/i.test(ua) ? 'телефон' : 'компьютер');

/** Накопитель для одной порции журнала */
export const createAcc = () => ({ stats: new Map(), visitors: new Map(), people: new Set() });

/** Обезличенный человек: один и тот же весь календарный месяц (day — «ГГГГ-ММ-ДД») */
export const uidOf = (day, site, ip, ua) => crypto.createHash('sha1').update(`${String(day).slice(0, 7)}|${site}|${ip}|${ua}`).digest('hex').slice(0, 16);

/** Одна строка журнала Caddy (уже разобранный JSON) → в накопитель */
export function addEntry(acc, entry, day) {
  const request = entry.request;
  const site = siteOf(request?.host);
  if (!site || request.method !== 'GET' || Number(entry.status) !== 200) return;
  const uri = String(request.uri || '');
  const path = uri.split('?')[0].toLowerCase();
  if (path.startsWith('/api/') || path.startsWith('/img/') || path.startsWith('/uploads/') || /\.[a-z0-9]{2,5}$/.test(path)) return;
  const ua = request.headers?.['User-Agent']?.[0] || '';
  if (!ua || BOT_UA.test(ua)) return;
  const bump = (dim, value) => {
    const key = `${day}|${site}|${dim}|${value}`;
    acc.stats.set(key, (acc.stats.get(key) || 0) + 1);
  };
  // Короткая ссылка источника (/k7m, /ru/k7m) — это главная, а не отдельная страница
  const short = /^(\/(?:ru|th|zh))?\/([a-z0-9]{3})$/.exec(path);
  const source = short ? q.short.get(short[2]) : null;
  bump('page', source ? short[1] || '/' : path.slice(0, 120) || '/');
  const ref = refDomain(request.headers?.Referer?.[0], site);
  if (ref) bump('ref', ref);
  const params = new URLSearchParams(uri.includes('?') ? uri.slice(uri.indexOf('?') + 1) : '');
  const utm = params.get('utm_source');
  if (utm) bump('utm', utm.toLowerCase().slice(0, 40));
  const ip = request.client_ip || request.remote_ip || '';
  const hash = crypto.createHash('sha1').update(`${day}|${site}|${ip}|${ua}`).digest('hex').slice(0, 16);
  acc.visitors.set(`${day}|${site}|${hash}`, deviceOf(ua));
  // «Сейчас на сайте» для вкладки «Игра» — только в памяти, без адреса и браузера
  const code = source?.code || params.get('ref');
  const at = Number(entry.ts) > 0 ? Math.round(Number(entry.ts) * 1000) : Date.now();
  noteSiteHit({ key: hash, site, device: deviceOf(ua), at, source: utm ? `utm:${utm.toLowerCase().slice(0, 40)}` : code ? `ref:${code.slice(0, 40)}` : ref });
}

/** Записать накопленное; устройство считаем по новым за день посетителям */
export function saveAcc(acc) {
  if (!acc.stats.size && !acc.visitors.size && !acc.people?.size) return;
  db.raw.exec('BEGIN');
  try {
    for (const [key, n] of acc.stats) {
      const [day, host, dim, value] = key.split('|');
      q.add.run(day, host, dim, value, n);
    }
    for (const [key, device] of acc.visitors) {
      const [day, host, hash] = key.split('|');
      if (Number(q.visitor.run(day, host, hash).changes)) q.add.run(day, host, 'device', device, 1);
    }
    for (const key of acc.people || []) {
      const [day, host, uid] = key.split('|');
      q.person.run(day, host, uid);
    }
    db.raw.exec('COMMIT');
  } catch (err) {
    db.raw.exec('ROLLBACK');
    throw err;
  }
}

/* ------------------------------------------- Счётчик kokoncar.com (Wix) */

// kokoncar.com работает на Wix: до нашего сервера (и журнала Caddy) его посетители
// не доходят. Поэтому на сайт в Wix («Настройки» → «Свой код») добавлен маленький
// скрипт: он шлёт открытия страниц и нажатия кнопок связи на POST /api/public/hit
// (publicApi.js), а мы складываем их в те же таблицы, что и журнал Caddy.
// Нажатия: wa — WhatsApp, tg — Telegram, tel — звонок, mail — почта.
export const CLICK_TARGETS = ['wa', 'tg', 'tel', 'mail'];

const cleanPath = (p) => {
  const path = String(p || '/').split(/[?#]/)[0].toLowerCase().slice(0, 120);
  return path.startsWith('/') ? path : '/';
};

/**
 * Одно событие счётчика → в накопитель.
 * hit: { site, event: 'view' | 'click', path, ref, query, first, target, ua, ip, at }
 *   ref   — document.referrer страницы; query — location.search;
 *   first — первый просмотр за визит: только у него считаем «откуда пришли» и метку
 *           рекламы (на Wix страницы меняются без перезагрузки, referrer остаётся
 *           прежним — иначе каждый переход внутри сайта повторял бы источник).
 * Посетитель — обезличенно, как в журнале Caddy: хеш дня, сайта, адреса и браузера.
 */
export function addHit(acc, hit, day) {
  const site = siteOf(hit.site);
  const ua = String(hit.ua || '');
  if (!site || !ua || BOT_UA.test(ua)) return false;
  const bump = (dim, value) => {
    const key = `${day}|${site}|${dim}|${value}`;
    acc.stats.set(key, (acc.stats.get(key) || 0) + 1);
  };
  const path = cleanPath(hit.path);
  const person = () => acc.people.add(`${day}|${site}|${uidOf(day, site, hit.ip || '', ua)}`);
  // «Страница открылась у человека»: скрипт сайта сработал (jetmobility.org — site.js);
  // просмотры страниц там считает журнал Caddy, здесь — только человек
  if (hit.event === 'seen') {
    person();
    return true;
  }
  if (hit.event === 'click') {
    if (!CLICK_TARGETS.includes(hit.target)) return false;
    bump('click', hit.target);
    return true;
  }
  if (hit.event !== 'view') return false;
  bump('page', path);
  const params = new URLSearchParams(String(hit.query || '').replace(/^\?/, '').slice(0, 400));
  const utm = params.get('utm_source')?.toLowerCase().slice(0, 40)
    // Реклама Google ставит в ссылку gclid, а метку utm — не всегда
    || (params.get('gclid') ? 'google-ads' : null);
  let ref = null;
  if (hit.first) {
    bump('visit', 'all');
    ref = refDomain(String(hit.ref || '').slice(0, 300), site);
    // Facebook и Instagram часто прячут адрес ссылки, но оставляют fbclid
    if (ref === 'прямой заход' && params.get('fbclid')) ref = 'facebook.com';
    if (ref) bump('ref', ref);
    if (utm) bump('utm', utm);
  }
  const hash = crypto.createHash('sha1').update(`${day}|${site}|${hit.ip || ''}|${ua}`).digest('hex').slice(0, 16);
  acc.visitors.set(`${day}|${site}|${hash}`, deviceOf(ua));
  person();
  noteSiteHit({ key: hash, site, device: deviceOf(ua), at: hit.at || Date.now(), source: utm ? `utm:${utm}` : ref });
  return true;
}

/** Записать одно событие счётчика сразу (их немного: сотни в день) */
export function recordHit(hit, day) {
  const acc = createAcc();
  if (!addHit(acc, hit, day)) return false;
  saveAcc(acc);
  return true;
}

export function pruneSiteStats(statsBefore, visitorsBefore) {
  q.pruneStats.run(statsBefore);
  q.pruneVisitors.run(visitorsBefore);
  q.prunePeople.run(visitorsBefore);
}

/**
 * Люди на сайтах за дни [fromDay, toDay]: byHost — уникальные за весь период,
 * byDay («день|сайт») — за каждый день, since — с какого дня сайт так считает.
 */
export function sitePeople(fromDay, toDay) {
  const byHost = new Map(db.raw.prepare('SELECT host, COUNT(DISTINCT uid) n FROM web_people WHERE day >= ? AND day <= ? GROUP BY host').all(fromDay, toDay).map((r) => [r.host, r.n]));
  const byDay = new Map(db.raw.prepare('SELECT day, host, COUNT(*) n FROM web_people WHERE day >= ? AND day <= ? GROUP BY day, host').all(fromDay, toDay).map((r) => [`${r.day}|${r.host}`, r.n]));
  const all = new Map(db.raw.prepare('SELECT COUNT(DISTINCT host || uid) n FROM web_people WHERE day >= ? AND day <= ?').all(fromDay, toDay).map((r) => ['all', r.n]));
  const since = new Map(db.raw.prepare('SELECT host, MIN(day) d FROM web_people GROUP BY host').all().map((r) => [r.host, r.d]));
  return { byHost, byDay, total: all.get('all') || 0, since };
}

/** Сводка за дни [fromDay, toDay]: просмотры и посетители по дням и сайтам, страницы, откуда, метки, устройства */
export function siteStats(fromDay, toDay) {
  const rows = db.raw.prepare('SELECT day, host, dim, value, n FROM web_stats WHERE day >= ? AND day <= ?').all(fromDay, toDay);
  const visitors = db.raw.prepare('SELECT day, host, COUNT(*) n FROM web_visitors WHERE day >= ? AND day <= ? GROUP BY day, host').all(fromDay, toDay);
  const top = (dim) => {
    const m = new Map();
    for (const r of rows.filter((x) => x.dim === dim)) {
      const key = `${r.host}|${r.value}`;
      m.set(key, (m.get(key) || 0) + r.n);
    }
    return [...m].map(([k, n]) => { const [host, value] = k.split('|'); return { host, value, n }; }).sort((a, b) => b.n - a.n);
  };
  const views = new Map();
  for (const r of rows.filter((x) => x.dim === 'page')) {
    const key = `${r.day}|${r.host}`;
    views.set(key, (views.get(key) || 0) + r.n);
  }
  return {
    views: [...views].map(([k, n]) => { const [day, host] = k.split('|'); return { day, host, n }; }),
    visitors: visitors.map((v) => ({ day: v.day, host: v.host, n: v.n })),
    pages: top('page').slice(0, 20),
    refs: top('ref').slice(0, 20),
    utm: top('utm').slice(0, 20),
    devices: top('device'),
    clicks: top('click'),
    visits: top('visit')
  };
}

/**
 * Один сайт за дни [fromDay, toDay] — для блока «🌐 kokoncar.com» в «Маркетинге»:
 * посетители, просмотры, визиты, нажатия кнопок связи; откуда пришли, метки,
 * страницы, устройства; по дням. since — первый день, за который есть данные.
 */
export function siteSummary(host, fromDay, toDay) {
  const rows = db.raw.prepare('SELECT day, dim, value, n FROM web_stats WHERE host = ? AND day >= ? AND day <= ?').all(host, fromDay, toDay);
  const visitors = db.raw.prepare('SELECT day, COUNT(*) n FROM web_visitors WHERE host = ? AND day >= ? AND day <= ? GROUP BY day').all(host, fromDay, toDay);
  const since = db.raw.prepare('SELECT MIN(day) d FROM web_stats WHERE host = ?').get(host)?.d || null;
  const people = sitePeople(fromDay, toDay);
  const byDim = (dim) => {
    const m = new Map();
    for (const r of rows) if (r.dim === dim) m.set(r.value, (m.get(r.value) || 0) + r.n);
    return [...m].map(([value, n]) => ({ value, n })).sort((a, b) => b.n - a.n);
  };
  const days = new Map();
  const day = (d) => {
    if (!days.has(d)) days.set(d, { day: d, people: 0, visitors: 0, views: 0, visits: 0, clicks: 0 });
    return days.get(d);
  };
  for (const r of rows) {
    if (r.dim === 'page') day(r.day).views += r.n;
    else if (r.dim === 'visit') day(r.day).visits += r.n;
    else if (r.dim === 'click' && (r.value === 'wa' || r.value === 'tg')) day(r.day).clicks += r.n;
  }
  for (const v of visitors) day(v.day).visitors = v.n;
  for (const [key, n] of people.byDay) {
    const [d, h] = key.split('|');
    if (h === host) day(d).people = n;
  }
  const list = [...days.values()].sort((a, b) => b.day.localeCompare(a.day));
  const sum = (k) => list.reduce((s, d) => s + d[k], 0);
  const clicks = Object.fromEntries(CLICK_TARGETS.map((t) => [t, 0]));
  for (const c of byDim('click')) clicks[c.value] = c.n;
  return {
    since,
    peopleSince: people.since.get(host) || null,
    // people — уникальные люди за весь период (не сумма по дням); visitors — сумма посетителей по дням
    totals: { people: people.byHost.get(host) || 0, visitors: sum('visitors'), views: sum('views'), visits: sum('visits'), clicks },
    byDay: list,
    refs: byDim('ref').slice(0, 20),
    utm: byDim('utm').slice(0, 20),
    pages: byDim('page').slice(0, 20),
    devices: byDim('device')
  };
}
