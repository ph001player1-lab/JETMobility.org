// kokoncar.com в «Маркетинге»: счётчик на сайте (POST /api/public/hit → web_stats), цифры Wix
// по ключу (wix_stats) и блок «🌐 kokoncar.com» в отчёте; люди на сайтах (web_people) —
// уникальные за период. Данные — выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
// Порядок загрузки — как у сервера (index.js → staffPortal.js)
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const { publicRoute } = await import('../src/publicApi.js');
const { recordHit, siteSummary, sitePeople } = await import('../src/siteStats.js');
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
  // Люди: 4 разных адреса/браузера; нажатия людей не добавляют
  assert.equal(s.totals.people, 4);
  assert.equal(s.byDay[0].people, 4);
  assert.equal(s.peopleSince, DAY);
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

test('люди за период: один человек в разные дни месяца — один, новый месяц — снова; роботы — нет', () => {
  const at = (day, ip, ua = UA) => recordHit({ site: 'kokoncar.com', event: 'view', path: '/', ip, ua, first: true }, day);
  at('2099-05-01', '192.0.2.1');
  at('2099-05-02', '192.0.2.1');
  at('2099-05-03', '192.0.2.1');
  at('2099-05-03', '192.0.2.2');
  at('2099-05-03', '192.0.2.3', DESK);
  at('2099-06-01', '192.0.2.1');
  // Робот и «seen» с ботом — не люди
  assert.equal(at('2099-05-03', '192.0.2.9', 'facebookexternalhit/1.1 bot'), false);
  const may = sitePeople('2099-05-01', '2099-05-31');
  assert.equal(may.byHost.get('kokoncar.com'), 3);
  assert.equal(may.byDay.get('2099-05-03|kokoncar.com'), 3);
  assert.equal(may.byDay.get('2099-05-01|kokoncar.com'), 1);
  // Сумма по дням (5) больше, чем людей за период (3)
  assert.equal(siteSummary('kokoncar.com', '2099-05-01', '2099-05-31').totals.visitors, 5);
  assert.equal(siteSummary('kokoncar.com', '2099-05-01', '2099-05-31').totals.people, 3);
  // Июнь — новый месяц, тот же человек считается заново
  assert.equal(sitePeople('2099-06-01', '2099-06-30').byHost.get('kokoncar.com'), 1);
  // «seen» — только человек, без просмотров страниц
  const views = siteSummary('jetmobility.org', '2099-05-10', '2099-05-10').totals.views;
  assert.equal(recordHit({ site: 'jetmobility.org', event: 'seen', ip: '192.0.2.5', ua: UA }, '2099-05-10'), true);
  assert.equal(recordHit({ site: 'jetmobility.org', event: 'seen', ip: '192.0.2.5', ua: 'curl/8.0' }, '2099-05-10'), false);
  assert.equal(sitePeople('2099-05-10', '2099-05-10').byHost.get('jetmobility.org'), 1);
  assert.equal(siteSummary('jetmobility.org', '2099-05-10', '2099-05-10').totals.views, views);
});

test('POST /api/public/hit с jetmobility.org: только «seen», человек попадает в «Маркетинг»', async () => {
  const route = publicRoute('POST', '/api/public/hit');
  const today = bangkokDay();
  const people = () => sitePeople(today, today).byHost.get('jetmobility.org') || 0;
  const before = people();
  const viewsBefore = siteSummary('jetmobility.org', today, today).totals.views;
  for (const req of [
    beacon({ e: 'seen' }, { origin: 'https://jetmobility.org', ip: '203.0.113.71' }),
    beacon({ e: 'seen' }, { origin: 'https://jetmobility.org', ip: '203.0.113.71' }),
    beacon({ e: 'seen' }, { origin: 'https://www.jetmobility.org', ip: '203.0.113.72', ua: DESK }),
    // Просмотры и нажатия с jetmobility.org так не принимаем: их считает журнал Caddy
    beacon({ e: 'view', p: '/', f: 1 }, { origin: 'https://jetmobility.org', ip: '203.0.113.73' }),
    beacon({ e: 'click', t: 'wa' }, { origin: 'https://jetmobility.org', ip: '203.0.113.73' })
  ]) {
    const res = fakeRes();
    await route(req, res);
    assert.equal(res.status, 204);
  }
  assert.equal(people(), before + 2);
  assert.equal(siteSummary('jetmobility.org', today, today).totals.views, viewsBefore);
  // Источник «jetmobility.org»: посетители = люди за период (+ переходы по ссылкам с кодом)
  const rep = await marketingReport('today');
  const src = rep.sources.find((s) => s.kind === 'site' && s.host === 'jetmobility.org');
  assert.equal(src.metrics.visitors, people());
  assert.equal(src.metrics.visits, src.metrics.refVisits + src.metrics.visitors);
  assert.equal(rep.peopleSince['jetmobility.org'] <= today, true);
});

test('Wix: без ключа молчит, с ключом пишет по дням, плохой ключ — понятная ошибка', async () => {
  delete process.env.WIX_API_KEY;
  assert.equal(wix.wixKeySet(), false);
  assert.deepEqual(await wix.fetchWixStats(), { ok: false, error: 'no_key' });

  process.env.WIX_API_KEY = 'test-key';
  let asked = null;
  const totals = [];
  const fake = async (url, opts) => {
    // Итог уникальных за период: отдельный запрос только с TOTAL_UNIQUE_VISITORS
    if (!/TOTAL_SESSIONS/.test(url)) {
      const from = new URL(url).searchParams.get('dateRange.startDate').slice(0, 10);
      totals.push(from);
      return { ok: true, status: 200, json: async () => ({ data: [{ type: 'TOTAL_UNIQUE_VISITORS', total: from === '2099-03-10' ? 80 : 120, values: [] }] }) };
    }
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
  // Итоги уникальных за периоды «Маркетинга»: сегодня, 7 дней, с 1-го числа
  assert.deepEqual(totals, ['2099-03-10', '2099-03-04', '2099-03-01']);
  assert.equal(wix.wixSummary('2099-03-10', '2099-03-10').totals.people, 80);
  assert.equal(wix.wixSummary('2099-03-01', '2099-03-10').totals.people, 120);

  // Повтор не удваивает: те же дни перезаписываются
  await wix.fetchWixStats(Date.parse('2099-03-10T12:00:00Z'), fake);
  const s = wix.wixSummary('2099-03-09', '2099-03-10');
  assert.equal(s.keySet, true);
  assert.equal(s.ok, true);
  // За дни вне периодов «Маркетинга» итога нет — только сумма по дням
  assert.deepEqual(s.totals, { people: null, visitors: 151, sessions: 95, forms: 1 });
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
  assert.equal(k.funnel.visitors, k.counter.totals.people);
  assert.equal(typeof k.funnel.wixApprox, 'boolean');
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
