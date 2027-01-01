// Комбо в боте (решение владельца 22.12): нужная модель свободна только часть срока — бот предлагает её
// на свободные дни и замену на остальные (привозим и забираем сами, каждая модель по своей цене).
// Клиент согласился — заявка менеджерам с кусками по датам и машинам. Данные выдуманные
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
// Порядок загрузки — как у сервера (index.js → staffPortal.js): у модулей есть взаимные импорты
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const { handleClientText, handleClientChoice } = await import('../src/client.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { addStatusEvent } = await import('../src/vehicleStatus.js');
const { formatStaffRequest } = await import('../src/format.js');
const { comboPlan } = await import('../src/combo.js');
const price = await import('../src/price.js');
const fleet = await import('../src/fleet.js');
const { todayIso } = await import('../src/dates.js');
(await import('../src/groupTexts.js')).useRequestsLang(() => 'ru');

const BY = { email: 'admin437@test.dev', name: 'Test Admin', role: 'admin' };
const DAY = 86400000;
const shift = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const FROM = shift(todayIso(), 20);
const TO = shift(FROM, 9);
const dm = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
const ADV = 'Test Combo ADV 350';
const PCX = 'Test Combo PCX 160';

saveVehicle({ plate: '7801', type: 'scooter', brand: 'Test', model: 'ADV', clientModel: ADV }, BY.email);
saveVehicle({ plate: '7802', type: 'scooter', brand: 'Test', model: 'PCX', clientModel: PCX }, BY.email);
price.applyChanges({ seasons: [{ name: 'Весь год', color: '#2e86c1', periods: [{ from: '01.01', to: '31.12' }] }] }, BY);
const [season] = price.listSeasons();
price.applyChanges({ rates: [{ model: ADV, day: 700, deposit: 3000 }, { model: PCX, day: 500, deposit: 2000 }].map((c) => ({
  seasonId: season.id, scope: 'model', key: c.model, model: c.model, tiers: [c.day, c.day, c.day, c.day, c.day], deposit: c.deposit, overKm: 5
})) }, BY);
// ADV занята в последние 3 дня из 10: бронь другого клиента
addStatusEvent({ plate: '7801' }, { kind: 'reserve', from: shift(FROM, 7), to: TO, clientName: 'Test Other', clientPhone: '+66 81 000 4370' }, BY);
const fresh = () => { fleet.invalidateFleet(); };

function fakeChat(id) {
  const out = [];
  const ui = {
    b: (s) => s, esc: (s) => s, restartHint: () => '',
    send: async (text) => { out.push({ text, options: [] }); },
    choices: async (text, options) => { out.push({ text, options: options.map((o) => o.id) }); },
    ack: async () => {}, closeChoices: async () => {}
  };
  return { chat: { channel: 'telegram', key: `tg:${id}`, id, name: 'Ann', ui }, out, last: () => out[out.length - 1] };
}
const lastRequest = (chatId) => db.raw.prepare('SELECT * FROM requests WHERE client_chat_id = ? ORDER BY id DESC LIMIT 1').get(String(chatId));

test('план: ADV на 7 дней, PCX на 3 — каждая по своей цене, залог больший', async () => {
  fresh();
  const plan = await comboPlan(ADV, FROM, TO, { vehicleType: 'scooter' });
  assert.ok(plan, 'комбо есть');
  assert.equal(plan.wantedDays, 7);
  assert.deepEqual(plan.segments.map((s) => [s.from, s.to, s.plate]), [[FROM, shift(FROM, 6), '7801'], [shift(FROM, 7), TO, '7802']]);
  assert.equal(plan.total, 7 * 700 + 3 * 500);
  assert.equal(plan.deposit, 3000);
});

test('обычный бот: модель свободна 7 из 10 дней — первым вариантом комбо, согласие — заявка с кусками', async () => {
  fresh();
  const c = fakeChat(4371);
  db.setChatLanguage(c.chat.key, 'ru');
  await handleClientText(c.chat, `Здравствуйте! Интересует ${ADV}`);
  await handleClientChoice(c.chat, 'type', 'scooter');
  await handleClientText(c.chat, `${dm(FROM)} - ${dm(TO)}`);
  const offer = c.last();
  assert.match(offer.text, /🔀 Test Combo ADV 350 можно взять на 7 из ваших 10 дн/);
  assert.match(offer.text, new RegExp(`• ${dm(shift(FROM, 7))}–${dm(TO)} — ${PCX} \\(3 дн\\.\\) — 1[\\s\\u00a0]?500`));
  assert.match(offer.text, /Ехать никуда не нужно/);
  assert.doesNotMatch(offer.text, /занята/);
  assert.equal(offer.options[0], 'model:0');
  const options = db.getSession(c.chat.key).options;
  assert.equal(options[0].combo.segments.length, 2);
  assert.ok(!options.slice(1).some((o) => o.model === ADV), 'ADV на все дни не предлагаем');

  await handleClientChoice(c.chat, 'model', '0');
  assert.equal(db.getSession(c.chat.key).step, 'when');
  await handleClientText(c.chat, 'заберу сам в офисе около 11');
  const card = c.last();
  assert.match(card.text, /🔀 Комбо:/);
  assert.match(card.text, /Test Combo PCX 160 \(3 дн\.\)/);

  await handleClientChoice(c.chat, 'confirm', 'yes');
  const r = lastRequest(4371);
  assert.equal(r.model, ADV);
  assert.equal(r.estimate_thb, 7 * 700 + 3 * 500);
  assert.equal(JSON.parse(r.combo).segments.length, 2);
  const group = formatStaffRequest(r);
  assert.match(group, /🔀 Комбо — клиент согласен на замену \(замен: 1/);
  assert.match(group, new RegExp(`• ${dm(FROM)}–${dm(shift(FROM, 6))} · ${ADV} · 7801`));
  assert.match(group, new RegExp(`• ${dm(shift(FROM, 7))}–${dm(TO)} · ${PCX} · 7802`));
  assert.doesNotMatch(group, /Свободны \(госномер\)/);
});

/** Комбо показано (как после ИИ): шаг 'combo' с планом */
async function atCombo(id) {
  // Заявки прошлых тестов машины не держат
  db.raw.prepare('UPDATE requests SET archived_at = ? WHERE archived_at IS NULL').run(new Date().toISOString());
  fresh();
  const c = fakeChat(id);
  db.setChatLanguage(c.chat.key, 'ru');
  const combo = await comboPlan(ADV, FROM, TO, { vehicleType: 'scooter' });
  db.saveSession(c.chat.key, { step: 'combo', vehicleType: 'scooter', dateFrom: FROM, dateTo: TO, combo, at: new Date().toISOString() });
  return c;
}

test('заявка-комбо машину не держит: ADV и PCX свободны, пока нет брони (решение владельца 22.12)', async () => {
  fresh();
  const free = await fleet.findAvailableModels('scooter', shift(FROM, 7), TO);
  assert.ok(free.some((o) => o.model === PCX), 'PCX на дни замены свободна');
  const early = await fleet.findAvailableModels('scooter', FROM, shift(FROM, 6));
  assert.ok(early.some((o) => o.model === ADV), 'ADV на первые дни свободна');
});

test('ответ на комбо: «1» — к заявке, «другую модель» — список на все дни без комбо, «другие даты» — даты', async () => {
  let c = await atCombo(4372);
  await handleClientText(c.chat, '1');
  let s = db.getSession(c.chat.key);
  assert.equal(s.step, 'when');
  assert.equal(s.model, ADV);
  assert.equal(s.freeUnits, '7801, 7802');

  c = await atCombo(4373);
  await handleClientText(c.chat, 'давайте другую модель');
  s = db.getSession(c.chat.key);
  assert.equal(s.step, 'model');
  assert.ok(!s.options.some((o) => o.combo), 'второй раз комбо не предлагаем');
  assert.ok(s.options.some((o) => o.model === PCX));

  c = await atCombo(4374);
  await handleClientText(c.chat, 'Другие даты');
  assert.equal(db.getSession(c.chat.key).step, 'dates');

  // Кнопка (Telegram) — то же, что ответ «1»
  c = await atCombo(4375);
  await handleClientChoice(c.chat, 'combo', 'yes');
  assert.equal(db.getSession(c.chat.key).step, 'when');
});

test('показанное раньше комбо изменилось: модель сняли с продажи – бот не оформляет старое, показывает новое', async () => {
  const c = await atCombo(4378);
  const { stopSale, allowSale } = await import('../src/saleStop.js');
  stopSale({ model: ADV, until: shift(FROM, 3) }, BY);
  fresh();
  try {
    await handleClientText(c.chat, '1');
    const s = db.getSession(c.chat.key);
    assert.notEqual(s.step, 'when');
    assert.ok(c.out.some((m) => /измени/i.test(m.text)), 'клиенту сказали, что вариант изменился');
  } finally { allowSale(ADV); fresh(); }
});

test('после комбо клиент сменил выбор — «Изменить» снимает комбо, заявка без кусков', async () => {
  const c = await atCombo(4376);
  await handleClientText(c.chat, 'Да, подходит');
  assert.equal(db.getSession(c.chat.key).step, 'when');
  await handleClientText(c.chat, 'заберу сам около 12');
  await handleClientChoice(c.chat, 'confirm', 'edit');
  assert.equal(db.getSession(c.chat.key).combo, null);
  // Вопрос при показанном комбо (без ИИ) — комбо показываем снова, номера действуют
  const q = await atCombo(4377);
  await handleClientText(q.chat, 'а шлем дадите?');
  assert.equal(db.getSession(q.chat.key).step, 'combo');
  assert.match(q.last().text, /🔀/);
});
