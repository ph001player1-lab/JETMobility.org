// Пробег с фото панели (решение владельца 27.12): немного больше — Аналитик пишет сам; меньше или скачок — вопрос с двумя
// цифрами; панель соседней машины — молчит; машина проехала дальше — это не ошибка. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const journal = await import('../src/journal/journal.js');
const ph = await import('../src/analystPhotos.js');
const { saveVehicle, getVehicle, updateVehicleStats, setVehicleField } = await import('../src/fleetStore.js');
const { kmWriteCheck, autoWriteMileage } = await import('../src/inspector.js');
const { scanAnalyst, recheckAnalyst, confidenceOf } = await import('../src/analyst.js');
const { hypQuestionText } = await import('../src/analystQuestions.js');
const ask = await import('../src/analystAsk.js');
const { fixMileageScore616, fixMileage3652 } = await import('../src/oneOffFixes.js');

const DAY = 86400000;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const get = (sql, ...args) => db.raw.prepare(sql).get(...args);

/** Машина с пробегом, записанным days дней назад роботом (или человеком) */
const car = (plate, km, days = 10, by = 'ai:inspector', type = 'scooter') => {
  const v = saveVehicle({ plate, type, brand: 'Test', model: `Km ${plate}`, clientModel: `Test Km ${plate}` }, 'admin@test');
  if (km) {
    updateVehicleStats(v.id, { mileage: km }, by);
    run("UPDATE fleet_log SET at = ? WHERE plate = ? AND details LIKE '%mileage%'", iso(now - days * DAY), plate);
  }
  return getVehicle(v.id);
};
let n = 0;
/** Отчёт с фото панели: что прочитал ИИ (km, sure) и какой пробег в тексте (text) */
const dash = (plate, km, { sure = 95, text = null, ago = 3600e3 } = {}) => {
  const id = `TKM_${++n}`;
  journal.storeMessage({ id, source: 'live', ts: iso(now - ago), author: '66800000052', authorName: 'Test Writer', text: `#${plate} photos`, mediaCount: 1 });
  if (!get('SELECT 1 FROM wa_message_plates WHERE message_id = ?', id)) run("INSERT INTO wa_message_plates (message_id, plate, role) VALUES (?, ?, 'main')", id, plate);
  if (text) run('UPDATE wa_messages SET data = ? WHERE id = ?', JSON.stringify({ fields: { mileage: [{ plate, km: text }] } }), id);
  const mediaId = journal.saveMedia(id, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(id), Buffer.from([0xff, 0xd9])]), 'image/jpeg');
  run(`INSERT INTO analyst_photo_reads (media_id, message_id, ts, kind, sorted_at, read_at, result) VALUES (?, ?, ?, 'dashboard', ?, ?, ?)`,
    mediaId, id, iso(now - ago), iso(now), iso(now), JSON.stringify({ isDashboard: true, km, unit: 'km', fuel: 'half', sure }));
  return mediaId;
};
const propose = (v) => {
  const out = [];
  const hyps = [];
  ph.photoProposals(now, out, hyps);
  const mine = (p) => p.data?.vehicleId === v.id && p.data.field === 'mileage';
  return { self: out.find(mine) || null, ask: hyps.find(mine) || null };
};

test('немного больше — пишет сам, даже если цифру видно неидеально', () => {
  const a = car('8101', 24033, 11);
  dash('8101', 24250, { sure: 99 });
  const b = car('8102', 9000, 5);
  dash('8102', 9400, { sure: 62 });
  for (const v of [a, b]) {
    const p = propose(v);
    assert.equal(p.self?.confidence, ph.PHOTO_RULES.photo_km);
    assert.equal(p.ask, null);
  }
});

test('долгая аренда: 200 км в день — ещё сам, больше — вопрос с двумя цифрами', () => {
  const long = car('8103', 10000, 20);
  dash('8103', 13500);
  assert.ok(propose(long).self, '3 500 км за 20 дней');
  const jump = car('8104', 20000, 4);
  dash('8104', 23700);
  const p = propose(jump);
  assert.equal(p.self, null);
  assert.equal(p.ask.data.jump, true);
  assert.deepEqual(p.ask.data.values.map((x) => [x.value, x.from.split(':')[0]]), [['20000', 'card'], ['23700', 'dash']]);
  assert.match(hypQuestionText({ kind: 'field', data: p.ask.data }), /which mileage is right — 20,000 km or 23,700 km\?/);
});

test('на фото меньше, чем было в карточке, — вопрос; старое фото и разница до 100 км — молчит', () => {
  const low = car('8105', 15000, 3);
  dash('8105', 12000);
  const p = propose(low);
  assert.equal(p.self, null);
  assert.equal(p.ask.data.lower, true);
  assert.deepEqual(p.ask.data.values.map((x) => x.value), ['15000', '12000']);
  const near = car('8106', 15000, 3);
  dash('8106', 14950);
  assert.deepEqual(propose(near), { self: null, ask: null });
  // Фото старше записи в карточке — машина просто проехала дальше
  const later = car('8107', 15000, 1);
  dash('8107', 14000, { ago: 2 * DAY });
  assert.deepEqual(propose(later), { self: null, ask: null });
});

test('в отчёт попала панель соседней машины — не пишет и не спрашивает', () => {
  const own = car('8110', 38000, 5);
  dash('8110', 38800, { text: 38800 });
  const other = car('8111', 24000, 5);
  dash('8111', 38800, { text: 24300 });
  assert.deepEqual(propose(other), { self: null, ask: null }, 'в тексте 24 300, на фото панель 8110');
  const empty = car('8112', null);
  dash('8112', 38800);
  assert.deepEqual(propose(empty), { self: null, ask: null }, 'в пустую карточку чужой пробег не пишет');
  assert.equal(propose(own).ask, null);
  // Такого пробега ни у кого не было — вопрос остаётся
  const real = car('8113', 24000, 5);
  dash('8113', 31000, { text: 24300 });
  assert.equal(propose(real).ask.data.textKm, 24300);
});

test('панель скутера попала в альбомы двух машин (29.12): у каждой есть своё фото с пробегом из отчёта — не спрашивает', async () => {
  // Скутер в отчётах не назван: такого пробега никто не говорил
  const suv = car('8114', 64000, 5);
  dash('8114', 65172, { text: 65172 });
  dash('8114', 27806, { text: 65172, ago: 3500e3 });
  const pickup = car('8115', 73000, 5);
  dash('8115', 27806, { text: 73857, ago: 3400e3 });
  dash('8115', 73857, { text: 73857, ago: 3300e3 });
  for (const v of [suv, pickup]) assert.deepEqual(propose(v), { self: null, ask: null });
  assert.equal(ph.strayDash(suv.id, 27806, iso(now - 3500e3), { textKm: 65172 }), 'own');
  // Чужое фото одно, у второй машины его нет: пробег из отчёта всё равно подтверждён своим фото
  const alone = car('8116', 12000, 5);
  dash('8116', 12500, { text: 12500 });
  dash('8116', 41000, { text: 12500, ago: 3500e3 });
  assert.equal(propose(alone).ask, null);
  // Вопрос, заданный по старым правилам, закрывается сам
  const d = { vehicleId: suv.id, plate: '8114', field: 'mileage', old: getVehicle(suv.id).mileage, value: 27806, overwrite: true, textKm: 65172, at: iso(now - 3500e3), photo: { mediaId: 0 } };
  assert.equal(ph.photoStillValid(d), false);
});

test('одна цифра на фото у двух машин — чужая для обеих; своя, чуть больше карточки, записывается', () => {
  const a = car('8117', 9000, 5);
  dash('8117', 52000, { text: 9100 });
  const b = car('8118', 30000, 5);
  dash('8118', 52001, { ago: 3500e3 });
  const empty = car('8119', null);
  dash('8119', 52000, { ago: 3400e3 });
  for (const v of [a, b, empty]) assert.deepEqual(propose(v), { self: null, ask: null });
  // У соседа та же цифра, но карточка этой машины почти такая же — это её панель
  const own = car('8121', 61000, 5);
  dash('8121', 61200);
  const other = car('8122', 15000, 5);
  dash('8122', 61200, { ago: 3500e3 });
  assert.equal(propose(own).self?.data.value, 61200);
  assert.equal(propose(other).ask, null);
});

test('ошибка в тексте отчёта — вопрос остаётся: своё фото подтверждает другую цифру или снято в другой день', () => {
  // Утром выдали с 14 000, вечером вернули: в тексте 41 250, на панели 14 250
  const v = car('8123', 14000, 5);
  dash('8123', 14000, { text: 14000, ago: 8 * 3600e3 });
  dash('8123', 14250, { text: 41250 });
  assert.equal(propose(v).ask?.data.textKm, 41250);
  // Та же цифра у другой машины неделю назад — не повод молчать
  const w = car('8124', 20000, 5);
  dash('8124', 33333, { text: 20400 });
  car('8125', 5000, 5);
  dash('8125', 33333, { ago: 8 * DAY });
  assert.equal(propose(w).ask?.data.textKm, 20400);
});

test('человек уменьшил пробег ответом в группе — роботы не возвращают старое число', () => {
  const v = car('8120', 9000, 5);
  assert.ok(setVehicleField(v.id, 'mileage', 7000, 'ai:analyst'));
  assert.equal(kmWriteCheck(getVehicle(v.id), 9000, iso(now - 3600e3)), 'manual_later');
  const id = 'TKM_OLD';
  journal.storeMessage({ id, source: 'live', ts: iso(now - 2 * DAY), author: '66800000052', authorName: 'Test Writer', text: '#8120 Mileage 9000', mediaCount: 0 });
  run('UPDATE wa_messages SET data = ? WHERE id = ?', JSON.stringify({ fields: { mileage: [{ plate: '8120', km: 9000 }] } }), id);
  autoWriteMileage(now);
  assert.equal(getVehicle(v.id).mileage, 7000);
});

test('открытый вопрос закрывается сам: Аналитик пишет пробег; проехала дальше — не ошибка', async () => {
  const v = car('8130', 5000, 5);
  dash('8130', 5200);
  db.setSetting('analyst.dry', '0');
  // Правило ошибочно «наказано»: три верных записи засчитаны как ошибки
  const bad = car('8131', 16037, 1);
  for (const km of [15000, 15500, 15907]) {
    run(`INSERT INTO analyst_actions (at, key, rule, kind, target, data, confidence, state, applied_at, verdict) VALUES (?, ?, 'photo_km', 'field', ?, ?, 92, 'applied', ?, 'wrong')`,
      iso(now), `photo:km:${bad.id}:${km}`, `veh:${bad.id}`, JSON.stringify({ vehicleId: bad.id, plate: '8131', field: 'mileage', value: km }), iso(now));
  }
  run("INSERT INTO analyst_rules (rule, applied, undone, confirmed, rejected) VALUES ('photo_km', 4, 0, 1, 3) ON CONFLICT(rule) DO UPDATE SET applied = 4, undone = 0, confirmed = 1, rejected = 3");
  assert.equal(confidenceOf('photo_km', 92), 77);
  await scanAnalyst(now);
  const hyp = get('SELECT * FROM analyst_hypotheses WHERE key = ?', `photo:km:${v.id}:5200`);
  assert.equal(hyp?.state, 'open', 'не доверяет себе — спрашивает');
  const data = JSON.parse(hyp.data);
  assert.deepEqual(data.values.map((x) => x.value), ['5000', '5200'], 'в вопросе обе цифры');

  await fixMileageScore616();
  await fixMileageScore616();
  const r = get("SELECT * FROM analyst_rules WHERE rule = 'photo_km'");
  assert.deepEqual([r.confirmed, r.rejected], [4, 0]);
  await scanAnalyst(now);
  assert.equal(getVehicle(v.id).mileage, 5200, 'записал сам');
  assert.equal(get('SELECT state FROM analyst_hypotheses WHERE id = ?', hyp.id).state, 'gone');

  // Поехала дальше — подтвердилось; пробег уменьшили — ошибся
  updateVehicleStats(v.id, { mileage: 5600 }, 'ai:inspector');
  await recheckAnalyst(now);
  assert.equal(get('SELECT verdict FROM analyst_actions WHERE key = ?', `photo:km:${v.id}:5200`).verdict, 'ok');
  const w = car('8132', 1000, 5);
  dash('8132', 1300);
  await scanAnalyst(now);
  assert.equal(getVehicle(w.id).mileage, 1300);
  setVehicleField(w.id, 'mileage', 1100, 'admin@test');
  await recheckAnalyst(now);
  assert.equal(get('SELECT verdict FROM analyst_actions WHERE key = ?', `photo:km:${w.id}:1300`).verdict, 'wrong');
});

test('разово 3652: чужой пробег заменён пробегом с фото, старые отчёты его не возвращают; поправили раньше — не трогает', async () => {
  const v = car('3652', 29654, 18);
  journal.storeMessage({ id: 'TKM_3652', source: 'live', ts: iso(now - 30 * DAY), author: '66800000052', authorName: 'Test Writer', text: '#3652', mediaCount: 0 });
  run('UPDATE wa_messages SET data = ? WHERE id = ?', JSON.stringify({ fields: { mileage: [{ plate: '3652', km: 29654 }] } }), 'TKM_3652');
  await fixMileage3652();
  autoWriteMileage(now);
  assert.equal(getVehicle(v.id).mileage, 23522);
  setVehicleField(v.id, 'mileage', 29654, 'admin@test');
  await fixMileage3652();
  assert.equal(getVehicle(v.id).mileage, 29654, 'второй раз не правит');
  db.setSetting('fix:mileage-3652-617', '');
  setVehicleField(v.id, 'mileage', 24000, 'admin@test');
  await fixMileage3652();
  assert.equal(getVehicle(v.id).mileage, 24000, 'уже другой пробег — не трогает');
});

test('одна цифра — вопрос «да / нет», а не «какой верный?»', () => {
  const h = { kind: 'field', data: { plate: '8140', model: 'Test Km', field: 'mileage', values: [{ value: '8000', from: 'dash:x' }] } };
  assert.equal(hypQuestionText(h), 'Test Km #8140: is the mileage 8,000 km?');
  const opts = [{ key: '8000', label: 'yes, 8,000 km' }, { key: 'none', label: 'no, it is different' }];
  assert.equal(ask.ruleAnswer(h, opts, 'yes').key, '8000');
  assert.equal(ask.ruleAnswer(h, opts, 'no').key, 'none');
});
