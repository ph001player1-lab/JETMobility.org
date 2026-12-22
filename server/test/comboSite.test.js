// Комбо на сайте и у агента (решение владельца 22.12): нужная модель свободна часть срока — сайт показывает её дни
// и замену на остальные (без госномеров), клиент выбирает «Бронировать комбо», заявка из кода — с кусками.
// Агент в «＋ Операция» видит варианты комбо под свободной техникой. Данные выдуманные
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
// Порядок загрузки — как у сервера (index.js → staffPortal.js): у модулей есть взаимные импорты
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const { handleClientText, SITE_DRAFT_WAIT } = await import('../src/client.js');
const drafts = await import('../src/siteDrafts.js');
const { publicRoute } = await import('../src/publicApi.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { addStatusEvent } = await import('../src/vehicleStatus.js');
const ops = await import('../src/operations.js');
const price = await import('../src/price.js');
const fleet = await import('../src/fleet.js');
const { todayIso } = await import('../src/dates.js');
(await import('../src/groupTexts.js')).useRequestsLang(() => 'ru');

SITE_DRAFT_WAIT.ms = 0;
const BY = { email: 'admin450@test.dev', name: 'Test Admin', role: 'admin' };
const AGENT = { email: 'agent450@test.dev', name: 'Test Agent', role: 'agent' };
const DAY = 86400000;
const shift = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const FROM = shift(todayIso(), 30);
const TO = shift(FROM, 8);
const ADV = 'Test Site ADV 350';
const PCX = 'Test Site PCX 160';

saveVehicle({ plate: '7851', type: 'scooter', brand: 'Test', model: 'ADV', clientModel: ADV }, BY.email);
saveVehicle({ plate: '7852', type: 'scooter', brand: 'Test', model: 'PCX', clientModel: PCX }, BY.email);
price.applyChanges({ seasons: [{ name: 'Весь год', color: '#2e86c1', periods: [{ from: '01.01', to: '31.12' }] }] }, BY);
const [season] = price.listSeasons();
price.applyChanges({ rates: [{ model: ADV, day: 700, deposit: 3000 }, { model: PCX, day: 500, deposit: 2000 }].map((c) => ({
  seasonId: season.id, scope: 'model', key: c.model, model: c.model, tiers: [c.day, c.day, c.day, c.day, c.day], deposit: c.deposit, overKm: 5
})) }, BY);
// ADV занята в последние 3 дня из 9: бронь другого клиента
addStatusEvent({ plate: '7851' }, { kind: 'reserve', from: shift(FROM, 6), to: TO, clientName: 'Test Other', clientPhone: '+66 81 000 4500' }, BY);
const fresh = () => { fleet.invalidateFleet(); fleet.resetHolds(); };

const post = (body) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
  method: 'POST', headers: { 'content-type': 'application/json', host: 'jetmobility.org' }, socket: { remoteAddress: '203.0.113.45' }
});
const get = () => ({ method: 'GET', headers: { host: 'jetmobility.org' }, socket: { remoteAddress: '203.0.113.46' } });
function fakeRes() {
  const res = { status: 0, body: null };
  res.writeHead = (s) => { res.status = s; return res; };
  res.setHeader = () => {};
  res.end = (b) => { res.body = b ? JSON.parse(String(b)) : null; };
  return res;
}
function fakeChat(id) {
  const out = [];
  const ui = {
    b: (s) => s, esc: (s) => s, restartHint: () => '',
    send: async (text) => { out.push({ text, options: [] }); },
    choices: async (text, options) => { out.push({ text, options: options.map((o) => o.id) }); },
    ack: async () => {}, closeChoices: async () => {}
  };
  return { chat: { channel: 'whatsapp', key: `wa:${id}`, id, name: 'Test Client', phone: `+${id}`, ui }, out, last: () => out[out.length - 1] };
}

test('сайт: модель свободна 6 из 9 дней — в ответе комбо с ценами по моделям, без госномеров', async () => {
  fresh();
  const res = fakeRes();
  const url = new URL(`http://x/api/public/availability?type=scooter&from=${FROM}&to=${TO}&model=${encodeURIComponent(ADV)}`);
  await publicRoute('GET', '/api/public/availability')(get(), res, url);
  assert.equal(res.status, 200);
  const c = res.body.wanted?.combo;
  assert.ok(c, 'комбо есть');
  assert.equal(c.wantedDays, 6);
  assert.equal(c.days, 9);
  assert.equal(c.total, 6 * 700 + 3 * 500);
  assert.equal(c.deposit, 3000);
  assert.deepEqual(c.segments.map((s) => [s.from, s.to, s.model, s.wanted]), [[FROM, shift(FROM, 5), ADV, true], [shift(FROM, 6), TO, PCX, false]]);
  assert.doesNotMatch(JSON.stringify(res.body), /785[12]/, 'госномера сайту не отдаём');
});

test('сайт: «Бронировать комбо» → черновик с планом, код в WhatsApp → заявка с кусками', async () => {
  fresh();
  const res = fakeRes();
  await publicRoute('POST', '/api/public/draft')(post({ code: 'CB4MN', via: 'wa', type: 'scooter', model: ADV, from: FROM, to: TO, combo: true, lang: 'ru', refs: [] }), res);
  assert.equal(res.status, 200);
  const d = drafts.draftByCode('CB4MN');
  assert.equal(d.data.combo.segments.length, 2);
  assert.equal(d.data.estimateThb, 6 * 700 + 3 * 500);
  assert.equal(d.data.freeUnits, '7851, 7852');
  assert.equal(drafts.draftBrief(d).combo.segments[1].plate, '7852');

  const c = fakeChat('66810004501');
  db.setChatLanguage(c.chat.key, 'ru');
  await handleClientText(c.chat, `Здравствуйте! Хочу забронировать ${ADV}\n\nКод заявки: JM-CB4MN`);
  const r = db.raw.prepare('SELECT * FROM requests WHERE client_chat_id = ? ORDER BY id DESC LIMIT 1').get(c.chat.id);
  assert.ok(r, 'заявка создана');
  const combo = JSON.parse(r.combo);
  assert.deepEqual(combo.segments.map((s) => s.plate), ['7851', '7852']);
  assert.match(c.out.map((m) => m.text).join('\n'), /🔀/);
});

test('сайт: без «Бронировать комбо» и при свободной на весь срок модели — обычная заявка', async () => {
  fresh();
  const res = fakeRes();
  await publicRoute('POST', '/api/public/draft')(post({ code: 'CB5MN', via: 'wa', type: 'scooter', model: ADV, from: FROM, to: TO, lang: 'ru', refs: [] }), res);
  assert.equal(drafts.draftByCode('CB5MN').data.combo, undefined);
  const free = fakeRes();
  await publicRoute('POST', '/api/public/draft')(post({ code: 'CB6MN', via: 'wa', type: 'scooter', model: PCX, from: FROM, to: TO, combo: true, lang: 'ru', refs: [] }), free);
  assert.equal(drafts.draftByCode('CB6MN').data.combo, undefined, 'PCX свободна весь срок — комбо не нужно');
});

test('агент: в списке свободной техники — варианты комбо с машинами и ценой', async () => {
  // Свои даты: заявка из теста выше держит эти машины на FROM–TO
  const F2 = shift(FROM, 20);
  const T2 = shift(F2, 8);
  addStatusEvent({ plate: '7851' }, { kind: 'reserve', from: shift(F2, 6), to: T2, clientName: 'Test Other', clientPhone: '+66 81 000 4502' }, BY);
  fresh();
  const res = fakeRes();
  await ops.opFree(AGENT, get(), res, new URL(`http://x/api/staff/op/free?from=${F2}&to=${T2}`));
  const body = res.body;
  assert.deepEqual(body.items.map((x) => x.plate), ['7852']);
  const c = body.combos.find((x) => x.model === ADV);
  assert.ok(c, 'комбо ADV есть');
  assert.equal(c.total, 6 * 700 + 3 * 500);
  assert.deepEqual(c.segments.map((s) => [s.plate, s.from, s.to]), [['7851', F2, shift(F2, 5)], ['7852', shift(F2, 6), T2]]);
  assert.ok(c.segments.every((s) => s.vehicleId), 'у кусков есть id машин — форма брони их отправит');
  // Аренда короче 3 дней — комбо не предлагаем
  const short = fakeRes();
  await ops.opFree(AGENT, get(), short, new URL(`http://x/api/staff/op/free?from=${shift(F2, 5)}&to=${shift(F2, 6)}`));
  assert.deepEqual(short.body.combos, []);
});
