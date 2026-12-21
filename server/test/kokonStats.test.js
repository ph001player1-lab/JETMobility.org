// kokoncar.com в «Маркетинге»: счётчик на сайте (POST /api/public/hit → web_stats), цифры Wix
// по ключу (wix_stats) и блок «🌐 kokoncar.com» в отчёте. Данные — выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
// Порядок загрузки — как у сервера (index.js → staffPortal.js)
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const { publicRoute } = await import('../src/publicApi.js');
const { recordHit, siteSummary } = await import('../src/siteStats.js');
const wix = await import('../src/wixStats.js');
const { marketingReport } = await import('../src/marketing.js');
const { bangkokDay } = await import('../src/util.js');

const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
const DESK = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36';
const DAY = '2099-03-10';

const beacon = (body, { origin = 'https://www.kokoncar.com', ua = UA, ip = '203.0.113.20' } = {}) => Object.assign(
  Readable.from([Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]),
  { method: 'POST', headers: { 'content-type': 'text/plain;charset=UTF-8', origin, 'user-agent': ua, host: 'jetmobility.org' }, socket: { remoteAddress: ip } }
);
function fakeRes() {
  const res = { status: 0, headersSent: false };
  res.writeHead = (s) => { res.status = s; return res; };
  res.setHeader = () => {};
  res.end = () => { res.headersSent = true; };
  return res;
}
const hit = (h) => recordHit({ site: 'kokoncar.com', ip: '198.51.100.1', ua: UA, at: Date.now(), ...h }, DAY);

test('счётчик: просмотр, первый визит с источником, fbclid, gclid, нажатия, роботы не считаются', () => {
  assert.equal(hit({ event: 'view', path: '/ru/cars?x=1', ref: 'https://www.google.com/search?q=rent', query: '', first: true }), true);
  assert.equal(hit({ event: 'view', path: '/ru/cars/haval', ref: 'https://www.google.com/', first: false }), true);
  assert.equal(hit({ event: 'view', path: '/', ref: '', query: '?fbclid=AbC', first: true, ip: '198.51.100.2', ua: DESK }), true);
  assert.equal(hit({ event: 'view', path: '/scooters', ref: '', query: '?gclid=xyz', first: true, ip: '198.51.100.3' }), true);
  assert.equal(hit({ event: 'view', path: '/', query: '?utm_source=Instagram', first: true, ip: '198.51.100.4' }), true);
  assert.equal(hit({ event: 'click', target: 'wa', path: '/ru/cars/haval' }), true);
  assert.equal(hit({ event: 'click', target: 'tg', path: '/' }), true);
  assert.equal(hit({ event: 'click', target: 'tel', path: '/' }), true);
  // Чужие цели, роботы, пустой браузер и чужой сайт — мимо
  assert.equal(hit({ event: 'click', target: 'evil' }), false);
  assert.equal(hit({ event: 'view', path: '/', ua: 'Googlebot/2.1' }), false);
  assert.equal(hit({ event: 'view', path: '/', ua: '' }), false);
  assert.equal(hit({ event: 'scroll', path: '/' }), false);
  assert.equal(recordHit({ site: 'evil.example', event: 'view', path: '/', ua: UA }, DAY), false);

  const s = siteSummary('kokoncar.com', DAY, DAY);
  assert.equal(s.since, DAY);
  assert.equal(s.totals.views, 5);
  assert.equal(s.totals.visits, 4);
  assert.equal(s.totals.visitors, 4);
  assert.deepEqual(s.totals.clicks, { wa: 1, tg: 1, tel: 1, mail: 0 });
  const refs = Object.fromEntries(s.refs.map((x) => [x.value, x.n]));
  assert.equal(refs.google, 1);
  assert.equal(refs['facebook.com'], 1);
  assert.equal(refs['прямой заход'], 2);
  const utm = Object.fromEntries(s.utm.map((x) => [x.value, x.n]));
  assert.equal(utm['google-ads'], 1);
  assert.equal(utm.instagram, 1);
  // Путь без параметров и в нижнем регистре
  assert.ok(s.pages.some((x) => x.value === '/ru/cars'));
  assert.equal(s.byDay[0].clicks, 2);
});

test('POST /api/public/hit: только с kokoncar.com, всегда 204, мусор не считается', async () => {
  const route = publicRoute('POST', '/api/public/hit');
  const today = bangkokDay();
  const before = siteSummary('kokoncar.com', today, today).totals.views;
  let res = fakeRes();
  await route(beacon({ e: 'view', p: '/en', r: '', q: '?ref=testsrc', f: 1 }), res);
  assert.equal(res.status, 204);
  assert.equal(siteSummary('kokoncar.com', today, today).totals.views, before + 1);
  // Чужой сайт, без Origin, не JSON, массив — 204, но ничего не записано
  for (const req of [
    beacon({ e: 'view', p: '/' }, { origin: 'https://evil.example' }),
    beacon({ e: 'view', p: '/' }, { origin: '' }),
    beacon('not json'),
    beacon([1, 2])
  ]) {
    res = fakeRes();
    await route(req, res);
    assert.equal(res.status, 204);
  }
  assert.equal(siteSummary('kokoncar.com', today, today).totals.views, before + 1);
  res = fakeRes();
  await route(beacon({ e: 'click', t: 'wa', p: '/en' }, { origin: 'https://kokoncar.com' }), res);
  assert.equal(siteSummary('kokoncar.com', today, today).totals.clicks.wa, 1);
});

test('Wix: без ключа молчит, с ключом пишет по дням, плохой ключ — понятная ошибка', async () => {
  delete process.env.WIX_API_KEY;
  assert.equal(wix.wixKeySet(), false);
  assert.deepEqual(await wix.fetchWixStats(), { ok: false, error: 'no_key' });

  process.env.WIX_API_KEY = 'test-key';
  let asked = null;
  const fake = async (url, opts) => {
    asked = { url, opts };
    return {
      ok: true, status: 200,
      json: async () => ({ data: [
        { type: 'TOTAL_UNIQUE_VISITORS', values: [{ date: '2099-03-09', value: 70 }, { date: '2099-03-10', value: 81 }, { date: 'bad', value: 5 }] },
        { type: 'TOTAL_SESSIONS', values: [{ date: '2099-03-10', value: 95 }] },
        { type: 'TOTAL_FORMS_SUBMITTED', values: [{ date: '2099-03-10', value: 1 }] },
        { type: 'SOMETHING_ELSE', values: [{ date: '2099-03-10', value: 7 }] }
      ] })
    };
  };
  const r = await wix.fetchWixStats(Date.parse('2099-03-10T12:00:00Z'), fake);
  assert.deepEqual(r, { ok: true, rows: 4 });
  assert.equal(asked.opts.headers.Authorization, 'test-key');
  assert.match(asked.opts.headers['wix-site-id'], /^[0-9a-f-]{36}$/);
  assert.match(asked.url, /dateRange\.startDate=2099-01-08T00%3A00%3A00\.000Z/);
  assert.match(asked.url, /dateRange\.endDate=2099-03-11T00%3A00%3A00\.000Z/);
  assert.match(asked.url, /measurementTypes=TOTAL_FORMS_SUBMITTED/);

  // Повтор не удваивает: те же дни перезаписываются
  await wix.fetchWixStats(Date.parse('2099-03-10T12:00:00Z'), fake);
  const s = wix.wixSummary('2099-03-09', '2099-03-10');
  assert.equal(s.keySet, true);
  assert.equal(s.ok, true);
  assert.deepEqual(s.totals, { visitors: 151, sessions: 95, forms: 1 });
  assert.deepEqual(s.byDay[0], { day: '2099-03-10', visitors: 81, sessions: 95, forms: 1 });
  assert.equal(s.since, '2099-03-09');

  const bad = await wix.fetchWixStats(Date.now(), async () => ({ ok: false, status: 403 }));
  assert.equal(bad.ok, false);
  assert.match(bad.error, /ключ не подходит \(Wix: 403\)/);
  const after = wix.wixSummary('2099-03-09', '2099-03-10');
  assert.equal(after.ok, false);
  assert.match(after.error, /403/);
  // Старые цифры остаются
  assert.equal(after.totals.visitors, 151);
  delete process.env.WIX_API_KEY;
});

test('«Маркетинг»: блок kokoncar.com — счётчик, Wix и путь до оплаты', async () => {
  const rep = await marketingReport('today');
  const k = rep.kokon;
  assert.equal(k.host, 'kokoncar.com');
  assert.ok(k.counter.totals.views >= 1);
  assert.equal(k.funnel.visitors, k.counter.totals.visitors);
  assert.equal(k.funnel.clicks, k.counter.totals.clicks.wa + k.counter.totals.clicks.tg);
  for (const key of ['chats', 'leads', 'booked', 'paid', 'revenue']) assert.equal(typeof k.funnel[key], 'number');
  assert.equal(typeof k.wix.keySet, 'boolean');
  // Чат с меткой сайта за сегодня попадает в «Написали боту»
  const src = rep.sources.find((s) => s.kind === 'site' && /kokoncar\.com$/.test(String(s.host || '')));
  assert.ok(src, 'источник kokoncar.com есть в реестре');
  {
    db.raw.prepare('INSERT OR REPLACE INTO chat_refs (chat_key, code, at) VALUES (?, ?, ?)').run('wa:test-kokon', src.code, new Date().toISOString());
    assert.equal((await marketingReport('today')).kokon.funnel.chats, k.funnel.chats + 1);
  }
});
