// Пересадка, о которой отчёта не было (решение владельца 31.12): клиент вернул не ту машину, что числится в его аренде.
// Инвестору — только дни его машины; день неизвестен — не делим, а показываем в ночной проверке. Туда же — аренда
// дороже, чем в отчёте: в неё попал залог или доставка. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const { saveStaff } = await import('../src/access.js');
const { saveVehicle, listVehicles } = await import('../src/fleetStore.js');
const { quietSwaps, withQuiet } = await import('../src/swapShares.js');
const { moneyEvents, saveLedger, unclearSwaps } = await import('../src/investorLedger.js');
const { findOddities } = await import('../src/sanityCheck.js');
const { invalidateDeals } = await import('../src/deals.js');
const { invalidateStatuses } = await import('../src/vehicleStatus.js');

const DAY = 86400000;
const NOW = Date.now();
const iso = (ms) => new Date(ms + 7 * 3600000).toISOString().slice(0, 10);
const ago = (n) => iso(NOW - n * DAY);
const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
const [ANN, BOB, EVA, KIM] = ['+66 80 000 0001', '+66 80 000 0002', '+7 900 000-00-01', '+66 80 000 0003'];

const card = (id, phone, ...segments) => ({ id, phone, segments: segments.map(([key, from, to]) => ({ key, from, to })) });
const back = (id, key, phone, day) => ({ id, key, phone, day });

test('клиент вернул машину, которую ему не выдавали: с дня, когда её освободили, он ездил на ней', () => {
  const cards = [card('c1', '1', ['8201', '2026-05-10', '2026-05-21']), card('c2', '2', ['8364', '2026-05-01', '2026-05-14'])];
  const returns = [back('r1', '8364', '2', '2026-05-14'), back('r2', '8364', '1', '2026-05-17')];
  const list = quietSwaps(cards, returns);
  assert.deepEqual(list, [{ card: 'c1', key: '8364', other: '8201', day: '2026-05-14', back: '2026-05-17', ref: 'r2' }]);
  assert.deepEqual(withQuiet(cards, list), [card('c1', '1', ['8201', '2026-05-10', '2026-05-13'], ['8364', '2026-05-14', '2026-05-17']), cards[1]]);
  // Машина до него стояла свободной — когда пересел, неизвестно: ничего не делим
  const free = quietSwaps([cards[0]], returns);
  assert.equal(free[0].day, null);
  assert.deepEqual(withQuiet([cards[0]], free), [cards[0]]);
});

test('не пересадка: свою вернули, две машины у клиента, опечатка в номере, чужой возврат, повтор отчёта', () => {
  const mine = card('c1', '1', ['8201', '2026-05-10', '2026-05-21']);
  const none = (cards, returns, why) => assert.deepEqual(quietSwaps(cards, returns), [], why);
  none([mine], [back('r', '8201', '1', '2026-05-21')], 'вернул свою');
  none([mine], [back('r', '8211', '1', '2026-05-21')], 'опечатка в одной цифре');
  none([mine], [back('r', '8364', '9', '2026-05-17')], 'другой клиент');
  none([mine], [back('r', '8364', '1', '2026-05-17'), back('r2', '8201', '1', '2026-05-21')], 'свою вернул позже — было две');
  none([mine, card('c3', '1', ['8302', '2026-05-12', '2026-05-20'])], [back('r', '8302', '1', '2026-05-17')], 'вторая аренда того же клиента');
  none([mine, card('c3', '1', ['8302', '2026-05-12', '2026-05-20'])], [back('r', '8404', '1', '2026-05-17')], 'две открытые аренды — непонятно, какая');
  none([mine, card('c2', '2', ['8364', '2026-05-01', '2026-05-25'])], [back('r', '8364', '1', '2026-05-17')], 'машина в аренде у другого');
  none([mine], [back('r', '8364', '1', '2026-07-01')], 'аренда давно кончилась');
});

/* ---- на настоящей базе: отчёты группы → карточки → деньги инвестора и ночная проверка ---- */
const investor = saveStaff({ name: 'Test Petr', roleId: 'investor', investorPercent: '65' }, 'test', { isAdminEmail: () => false });
for (const [plate, own] of [['8201', true], ['8364', false], ['8305', true], ['8406', false]]) {
  saveVehicle({ plate, type: 'scooter', brand: 'Test', model: `Bike ${plate}`, year: '2022', color: 'белый' }, 'admin@test');
  if (own) run('UPDATE fleet_vehicles SET investor_id = ? WHERE id = ?', investor.id, listVehicles().find((v) => v.plate === plate).id);
}
let n = 0;
function report(kind, plate, day, contact, { from, to, rent, received } = {}) {
  const id = `QS_${++n}`;
  const money = Object.entries({ rent, received }).filter(([, v]) => v).map(([key, v]) => ({ key, label: key, amounts: [{ amount: v, currency: 'THB' }], text: `${key}: ${v} thb` }));
  const data = { plates: [{ plate, role: 'main' }], fields: { ...(from ? { from, to } : {}), contact, money } };
  run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data) VALUES (?, 'live', ?, 'm@test', 'Tester', ?, ?, 'parsed', ?)", id, new Date(Date.parse(`${day}T14:00:00+07:00`)).toISOString(), `${kind} #${plate}`, kind, JSON.stringify(data));
  run("INSERT INTO wa_message_plates (message_id, plate, role) VALUES (?, ?, 'main')", id, plate);
  invalidateStatuses(); invalidateDeals();
  return id;
}

test('деньги за дни на другой машине инвестору не начисляем; день неизвестен — находка ночной проверки', () => {
  report('issue', '8364', ago(29), BOB, { from: ago(29), to: ago(16), rent: 14000 });
  report('issue', '8201', ago(20), ANN, { from: ago(20), to: ago(9), rent: 12000 });
  report('return', '8364', ago(16), BOB);
  report('return', '8364', ago(13), ANN);
  const moved = (key) => moneyEvents(key).income.filter((x) => x.src === 'swap');
  const all = (key) => moneyEvents(key).income.filter((x) => x.type === 'rent').reduce((s, x) => s + x.thb, 0);
  const lost = moved('8201');
  assert.ok(lost.length && lost.every((x) => x.thb < 0), 'дни после пересадки — не его');
  assert.equal(Math.round(all('8201') + all('8364')), 26000, 'в сумме ничего не потерялось и не прибавилось');
  assert.equal(findOddities(NOW).filter((x) => x.type === 'swap_quiet').length, 0, 'поделили сами — спрашивать нечего');
  // Вернул машину, которая до этого стояла свободной
  report('issue', '8305', ago(12), EVA, { from: ago(12), to: ago(4), rent: 9000 });
  const ref = report('return', '8406', ago(5), EVA);
  assert.equal(all('8305'), 9000, 'день неизвестен — не делим');
  assert.deepEqual(unclearSwaps(ago(30)).map((x) => [x.key, x.other]), [['8406', '8305']]);
  assert.deepEqual(findOddities(NOW).filter((x) => x.type === 'swap_quiet').map((x) => [x.key, x.plate, x.vars.other]), [[`swap_quiet:${ref}`, '8406', '8305']]);
});

test('за аренду записано больше, чем она стоит по отчёту, — ночная проверка показывает; округление и доставка — нет', () => {
  const [a, b] = [ago(40), ago(31)];
  report('issue', '8305', a, KIM, { from: a, to: b, rent: 10000 });
  const rows = (extra) => [{ plate: '8305', day: a, type: 'rent', thb: 10000, from: a, to: b }, ...(extra ? [{ plate: '8305', day: a, type: 'rent', thb: extra, from: a, to: b }] : [])];
  const odd = () => findOddities(NOW).filter((x) => x.type === 'rent_over').map((x) => [x.plate, x.vars.sum, x.vars.cost]);
  const save = (extra) => saveLedger({ from: a, to: b, rows: rows(extra), by: 'тест' });
  save(0); assert.deepEqual(odd(), []);
  save(500); assert.deepEqual(odd(), []);
  save(5000); assert.deepEqual(odd(), [['8305', 15000, 10000]]);
});

test('таблицу с арендой без даты начала не принимаем: деньги без аренды — чаще всего залог', () => {
  const [a, b] = [ago(40), ago(31)];
  const row = { plate: '8305', day: a, type: 'rent', thb: 9000 };
  for (const x of [{}, { from: '' }, { from: 'вчера' }, { from: b, to: a }]) assert.throws(() => saveLedger({ from: a, to: b, rows: [{ ...row, ...x }] }), /bad ledger rent dates/, JSON.stringify(x));
  // Возврат не записан — конца нет, но начало известно; залог, который не вошёл, хранится с причиной
  saveLedger({ from: a, to: b, rows: [{ ...row, from: a }], skipped: [{ plate: '8305', day: a, cat: 'rent', thb: 9000, text: 'Аренда', why: 'Это залог' }], by: 'тест' });
});
