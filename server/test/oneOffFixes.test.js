// Разовое исправление: вопросы #48, #49 присоединяются к заявке #50 того же клиента, клиенту — ничего
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
// Порядок загрузки — как у сервера (index.js → staffPortal.js): у модулей есть взаимные импорты
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const { _oneOffFixes } = await import('../src/oneOffFixes.js');

const CHAT = 990008904;
const notes = (id) => db.raw.prepare('SELECT kind, text FROM request_notes WHERE request_id = ? ORDER BY id').all(id);

test('#48, #49 (вопросы) → в #50; «откуда узнали» с пожеланием клиента — в историю', async () => {
  for (let i = 1; i <= 47; i++) db.createRequest({ channel: 'whatsapp', clientChatId: `x${i}`, clientName: 'X', vehicleType: 'scooter', dateFrom: '2026-12-10', dateTo: '2026-12-12' });
  const q48 = db.createRequest({ channel: 'telegram', kind: 'question', clientChatId: CHAT, clientName: 'P', comment: 'Мотоцикл ~500 cc, доставка на пляж Сурин?' });
  const q49 = db.createRequest({ channel: 'telegram', kind: 'question', clientChatId: CHAT, clientName: 'P', comment: 'Стоимость и условия доставки на Сурин' });
  const r50 = db.createRequest({ channel: 'telegram', clientChatId: CHAT, clientName: 'P', vehicleType: 'motorcycle', model: 'Honda CBR500R',
    dateFrom: '2026-12-07', dateTo: '2026-12-08', estimateThb: 2760, heardFrom: 'другое: Покажите какие еще есть варианты, не сильно мощных мотоциклов ≈ 500сс' });
  assert.deepEqual([q48.id, q49.id, r50.id], [48, 49, 50]);

  for (const fix of _oneOffFixes) await fix();

  for (const id of [48, 49]) {
    const d = db.getRequest(id);
    assert.equal(d.merged_into, 50);
    assert.ok(d.archived_at);
  }
  const main = db.getRequest(50);
  assert.equal(main.model, 'Honda CBR500R');
  assert.equal(main.heard_from, null);
  assert.match(main.comment, /#48: .*Сурин/);
  assert.match(main.comment, /#49: .*Сурин/);
  const list = notes(50).map((n) => n.text).join('\n');
  assert.match(list, /Покажите какие еще есть варианты/);
  assert.match(list, /#48/);
  assert.match(list, /#49/);
  assert.match(db.getSetting('fix:req48-50-merge'), /^done/);
  assert.match(db.getSetting('fix:req47-mgzs'), /^skipped/);

  // Второй раз не выполняется
  const before = notes(50).length;
  for (const fix of _oneOffFixes) await fix();
  assert.equal(notes(50).length, before);
});

test('#509: аренда Haval 3961 — с заявки #108 на #107, «Не пришёл» снят; на #108 остаётся Forza; второй раз — ничего', async () => {
  const { rental3961ToRequest107 } = await import('../src/oneOffFixes.js');
  const { dealContext, dealOf } = await import('../src/requestDeals.js');
  // На чужих данных (первый прогон выше) правка пропущена — здесь включаем её заново
  assert.match(db.getSetting('fix:req107-jolion-509'), /^skipped/);
  const last = () => db.raw.prepare('SELECT MAX(id) AS id FROM requests').get().id;
  while (last() < 106) db.createRequest({ channel: 'whatsapp', clientChatId: `y${last()}`, clientName: 'Y', vehicleType: 'scooter', dateFrom: '2026-12-10', dateTo: '2026-12-12' });
  const dates = { dateFrom: '2026-12-19', dateTo: '2027-01-16' };
  const car = db.createRequest({ channel: 'whatsapp', clientChatId: '66800000107@s.whatsapp.net', clientName: 'T', vehicleType: 'car', model: 'MG HS', ...dates });
  const bike = db.createRequest({ channel: 'whatsapp', clientChatId: '66800000107@s.whatsapp.net', clientName: 'T', vehicleType: 'scooter', model: 'Honda Forza 300', ...dates });
  assert.deepEqual([car.id, bike.id], [107, 108]);
  db.raw.prepare("INSERT INTO request_stages (request_id, stage, stage_at, stage_by, lost_reason, lost_note) VALUES (107, 'lost', '2026-12-22T03:52:55.000Z', 'Test Manager', 'no_show', '')").run();
  const link = db.raw.prepare(`INSERT INTO request_links (request_id, ref, kind, plate, model, date_from, date_to, state, how, by_name, at)
    VALUES (108, ?, ?, ?, ?, '2026-12-19', '2027-01-16', 'linked', 'analyst', 'Аналитик', '2026-12-19T11:54:57.000Z')`);
  const JOLION = ['group:ACA9DF70D4EE0BD57D376AD0133EA18E', 'group:AC1919A1517C1AD366F6FE15209BFD67'];
  link.run('group:FORZA-BOOKING', 'booking', null, null);
  link.run(JOLION[0], 'booking', null, null);
  link.run(JOLION[1], 'rent', '3961', 'Haval Jolion');
  link.run('group:FORZA-RENT', 'rent', '7400', 'Honda Forza300');
  db.setSetting('fix:req107-jolion-509', '');

  await rental3961ToRequest107();
  const linked = (id) => db.raw.prepare("SELECT ref FROM request_links WHERE request_id = ? AND state = 'linked' ORDER BY ref").all(id).map((x) => x.ref);
  assert.deepEqual(linked(107), [...JOLION].sort());
  assert.deepEqual(linked(108), ['group:FORZA-BOOKING', 'group:FORZA-RENT']);
  // Самих аренд в тестовой базе нет: без снимка парка этап берётся из связи (со снимком было бы «Завершена»)
  const ctx = { ...(await dealContext()), snapOk: false };
  const [a, b] = [107, 108].map((id) => dealOf(db.getRequest(id), ctx));
  assert.deepEqual([a.stage, a.linked.plate, a.lost], ['rent', '3961', null]);
  assert.deepEqual([b.stage, b.linked.plate, b.linked.ref], ['rent', '7400', 'group:FORZA-RENT']);
  assert.match(db.getSetting('fix:req107-jolion-509'), /^done/);
  const n = notes(107).length;
  await rental3961ToRequest107();
  assert.equal(notes(107).length, n);
});

test('сроки налога (#753): год вперёд, только если в карточке старый срок, и один раз', async () => {
  const { saveVehicle, getVehicle, setVehicleDocs } = await import('../src/fleetStore.js');
  const { taxDates753 } = await import('../src/oneOffFixes.js');
  const car = (plate, taxUntil) => saveVehicle({ plate, type: 'car', brand: 'Test', model: `Tax ${plate}`, clientModel: `Test Tax ${plate}`, taxUntil }, 'admin@test').id;
  const a = car('3782', '2026-12-02');
  const b = car('5145', '2027-01-09');
  const c = car('4329', '2027-06-01');   // срок уже поменяли
  const d = car('5738', '');             // срока нет
  const other = car('7701', '2026-12-02');
  const until = (id) => getVehicle(id).taxUntil;
  db.setSetting('fix:tax-dates-753', '');
  await taxDates753();
  assert.deepEqual([a, b, c, d, other].map(until), ['2027-12-02', '2028-01-09', '2027-06-01', '', '2026-12-02']);
  assert.match(db.getSetting('fix:tax-dates-753'), /: 3782, 5145$/);
  // В журнале парка видно, что было и что стало
  const log = db.raw.prepare("SELECT details FROM fleet_log WHERE plate = '3782' AND action = 'docs' ORDER BY id DESC").get();
  assert.match(log.details, /2026-12-02 → 2027-12-02/);
  // Вернули руками — второй раз не правит
  setVehicleDocs(a, { taxUntil: '2026-12-02' }, 'admin@test');
  await taxDates753();
  assert.equal(until(a), '2026-12-02');
});
