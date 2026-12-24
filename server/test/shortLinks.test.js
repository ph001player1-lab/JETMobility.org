// Короткие ссылки агентов (решение владельца 24.12): /k7m, /t/k7m, /w/k7m и «Code: K7M» вместо имени агента;
// прежние ссылки (?ref=код, start=ref_код, «[ref:код]») работают, заявки остаются за агентом. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const m = await import('../src/marketing.js');
const { handleSite } = await import('../src/site/index.js');
const { publicRoute } = await import('../src/publicApi.js');
const { aiWanted } = await import('../src/botAi.js');

m.saveSettings({ waNumber: '66800000000', tgBot: 'TestRent_bot' });
const id = m.saveSource({ name: 'Test Coral Nick', kind: 'agent', code: 'testcoralnick', costType: 'commission', costValue: 10 });
const agent = m.sourceById(id);
const SHORT = agent.short;
const OTHER = m.sourceById(m.saveSource({ name: 'Test Palm', kind: 'agent', code: 'testpalm' }));

function fakeRes() {
  const res = { status: 0, headers: {}, body: '', headersSent: false };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.writeHead = (s, h = {}) => { res.status = s; Object.assign(res.headers, h); return res; };
  res.end = (b) => { res.body = b ? String(b) : ''; };
  return res;
}
async function open(path, host = 'jetmobility.org') {
  const res = fakeRes();
  await handleSite({ method: 'GET', headers: { host }, socket: { remoteAddress: '203.0.113.9' } }, res, new URL(`https://${host}${path}`));
  return res;
}

test('короткий код есть у каждого источника: буква-цифра-буква, свой; код источника после создания не меняется', () => {
  const list = m.allSources();
  assert.ok(list.length > 5);
  for (const s of list) assert.match(s.short, /^[a-hjkmnp-z][2-9][a-hjkmnp-z]$/, s.code);
  assert.equal(new Set(list.map((s) => s.short)).size, list.length);
  m.saveSource({ id, name: 'Test Coral Nick 2', kind: 'agent', code: 'newname', costType: 'commission', costValue: 12 });
  const s = m.sourceById(id);
  assert.deepEqual([s.name, s.code, s.short, s.costValue], ['Test Coral Nick 2', 'testcoralnick', SHORT, 12]);
  // Новый источник не может взять чужой короткий код своим именем
  assert.throws(() => m.saveSource({ name: 'X', kind: 'agent', code: SHORT }), /code_taken/);
});

test('ссылки агента короткие и без имени — ни в адресе, ни в сообщении', async () => {
  const l = m.sourceLinks(agent);
  assert.deepEqual(l, { site: `https://jetmobility.org/${SHORT}`, tg: `https://jetmobility.org/t/${SHORT}`, wa: `https://jetmobility.org/w/${SHORT}` });
  const wa = await open(`/w/${SHORT}`);
  assert.equal(wa.status, 302);
  assert.equal(wa.headers['Cache-Control'], 'no-store');
  assert.equal(decodeURIComponent(wa.headers.Location), `https://wa.me/66800000000?text=Hello! I'd like to rent a vehicle. Code: ${SHORT.toUpperCase()}`);
  assert.equal((await open(`/T/${SHORT.toUpperCase()}`)).headers.Location, `https://t.me/TestRent_bot?start=ref_${SHORT}`);
  for (const v of [...Object.values(l), decodeURIComponent(wa.headers.Location)]) assert.ok(!/coral|nick/i.test(v), v);
  // kokoncar.com живёт на Wix: там прежний вид ссылки, но с коротким кодом
  const site = m.allSources().find((s) => s.code === 'kokoncar');
  assert.equal(m.sourceLinks(site).site, `https://kokoncar.com/?ref=${site.short}`);
});

test('неизвестный и выключенный код — 404, а не главная', async () => {
  const free = ['a2a', 'b3b', 'c4c', 'd5d'].find((c) => !m.sourceByCode(c));
  for (const p of [`/${free}`, `/t/${free}`, `/w/${free}`, '/abc', '/123']) assert.notEqual((await open(p)).status, 302, p);
  assert.equal(m.sourceByShort(free), null);
  assert.equal(m.shortTarget('w', free), null);
  m.saveSource({ id: OTHER.id, name: OTHER.name, kind: 'agent', active: false });
  assert.equal(m.sourceByShort(OTHER.short), null);
  m.saveSource({ id: OTHER.id, name: OTHER.name, kind: 'agent', active: true });
});

test('метка в сообщении: новая на всех языках, прежняя и Telegram — один и тот же внутренний код', () => {
  const K = SHORT.toUpperCase();
  for (const text of [`Hello! I'd like to rent a vehicle. Code: ${K}`, `Здравствуйте!\n\nКод: ${K}`, `你好\n代码：${K}`, `สวัสดี\nรหัส: ${K}`, `code: ${SHORT}`,
    '[ref:testcoralnick]', `[ref:${SHORT}]`, '/start ref_testcoralnick', `/start ref_${SHORT}`]) {
    assert.deepEqual(m.refsFromText(text), ['testcoralnick'], text);
  }
  assert.deepEqual(m.refsFromText(`Booking code: JM-4K7QX\n\nCode: ${OTHER.short.toUpperCase()} ${K}`), ['testpalm', 'testcoralnick']);
  // Другие «коды» — не метка
  for (const text of ['Code: 831', 'code: abc', 'Код заявки: JM-4K7QX', `Code: ${K}-55`, `promocode ${K}`, 'What is the code: a2a?'.replace('a2a', 'zzz'), 'hello', '']) {
    assert.deepEqual(m.refsFromText(text), [], text);
    assert.equal(m.hasSourceMark(text), false, text);
  }
  assert.equal(m.hasSourceMark(`Hi. Code: ${K}`), true);
  assert.equal(m.hasSourceMark('[ref:unknown]'), true);
  assert.equal(aiWanted(`Hello! I'd like to rent a vehicle. Code: ${K}`), false, 'готовое сообщение ссылки — обычное меню бота, как раньше');
});

test('чат, переход и заявка с сайта записаны на агента его внутренним кодом', async () => {
  m.rememberChatRef('wa:10000000476', `Hello! Code: ${SHORT.toUpperCase()}`);
  assert.equal(m.chatRefOf('wa:10000000476'), 'testcoralnick');
  assert.equal(m.countVisit(SHORT), true);
  assert.equal(db.raw.prepare("SELECT n FROM marketing_visits WHERE code = 'testcoralnick'").get().n, 1);
  assert.equal(m.resolveSiteRefs([{ code: 'jetmobility', at: Date.now() }, { code: SHORT, at: Date.now() - 5000 }]), 'testcoralnick');
  assert.equal(m.resolveSiteRefs([{ code: 'testcoralnick', at: Date.now() }]), 'testcoralnick', 'код, который браузер запомнил раньше');
  // Старый код из памяти браузера → короткий (для сообщения WhatsApp)
  const res = fakeRes();
  await publicRoute('GET', '/api/public/short')({ headers: {}, socket: { remoteAddress: '203.0.113.9' } }, res, new URL('https://jetmobility.org/api/public/short?codes=testcoralnick,nothing-here'));
  assert.deepEqual(JSON.parse(res.body).short, { testcoralnick: SHORT });
});

test('статистика сайта: короткая ссылка — просмотр главной, а не отдельная страница; «сейчас на сайте» — имя источника', async () => {
  const { addEntry, createAcc } = await import('../src/siteStats.js');
  const { siteOnline } = await import('../src/gameLive.js');
  const acc = createAcc();
  const hit = (uri) => addEntry(acc, { status: 200, ts: Date.now() / 1000, request: { host: 'jetmobility.org', method: 'GET', uri, client_ip: '203.0.113.50', headers: { 'User-Agent': ['Mozilla/5.0 (iPhone) Mobile Safari'] } } }, '2026-12-24');
  hit(`/${SHORT}`);
  hit(`/ru/${SHORT}`);
  hit('/cars');
  const pages = [...acc.stats.keys()].filter((k) => k.includes('|page|')).map((k) => k.split('|')[3]).sort();
  assert.deepEqual(pages, ['/', '/cars', '/ru']);
  assert.ok(siteOnline(Date.now()).sources.some((s) => s.name === 'ref:testcoralnick'));
});
