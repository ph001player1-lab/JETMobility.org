// 🔎 Аналитик: отчёт группы с госномером, которого нет в парке (решение владельца 16.12). Опечатка в одну цифру и
// та же модель — сам переписывает номер в записи («Отменить» возвращает); номер другой, но модель и даты аренды
// сходятся — вопрос «сменили госномер?», «Да» меняет номер машины; ничего не нашёл — вопрос автору. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const journal = await import('../src/journal/journal.js');
const an = await import('../src/analyst.js');
const { plateProposals } = await import('../src/analystPlates.js');
const { recordOf } = await import('../src/analystObserver.js');
const { saveVehicle, getVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { addStatusEvent, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { bangkokDay } = await import('../src/util.js');
const { aliasOf } = await import('../src/plateAlias.js');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const admin = { email: 'admin354@test.dev', name: 'Test Admin', role: 'admin' };
const HOUR = 3600e3;
const DAY = 24 * HOUR;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const dm = (offset) => { const [, m, d] = bangkokDay(now + offset * DAY).split('-'); return `${d}.${m}`; };
const fresh = () => { invalidateStatuses(); invalidateFleet(); };
const reset = () => { for (const t of ['analyst_actions', 'analyst_hypotheses', 'analyst_questions']) run(`DELETE FROM ${t}`); };
db.setSetting('analyst.dry', '0');
_setWsSnapshot(null);
let n = 0;
const msg = (text, ms = now - 2 * HOUR) => {
  const id = `T354_${++n}`;
  journal.storeMessage({ id, source: 'live', ts: iso(ms), author: '66800000054', authorName: 'Test Writer', text, mediaCount: 0 });
  return id;
};
const row = (id) => db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(id);
const car = (plate, brand, model, type = 'scooter') => saveVehicle({ plate, type, brand, model, clientModel: `${brand} ${model}` }, admin.email);

test('опечатка в одну цифру, та же модель — сам переписывает номер в записи; Наблюдатель не виноват; «Отменить» возвращает', async () => {
  reset();
  car('3531', 'Honda', 'Click');
  fresh();
  const id = msg(`Rented\nHonda Click #3537\nFrom: ${dm(0)}\nTo: ${dm(4)}`);
  const props = [];
  const hyps = [];
  await plateProposals(now, props, hyps);
  const p = props.find((x) => x.target === `msg:${id}`);
  assert.ok(p, 'предложение есть');
  assert.equal(p.rule, 'plate_typo');
  assert.equal(p.confidence, 90, 'одна цифра + модель');
  assert.deepEqual(p.data.fix.main, ['3531']);
  assert.equal(hyps.length, 0);

  await an.scanAnalyst(now);
  const a = db.raw.prepare("SELECT * FROM analyst_actions WHERE rule = 'plate_typo'").get();
  assert.ok(a, 'сделал сам');
  assert.deepEqual(recordOf(row(id)).main, ['3531'], 'в записи — номер парка');
  assert.equal(db.raw.prepare('SELECT verdict FROM analyst_obs_checks WHERE message_id = ?').get(id)?.verdict, 'ok', 'Наблюдатель записал как написано — не ошибка');
  await an.undoAction(a.id, admin);
  assert.deepEqual(recordOf(row(id)).main, ['3537'], '«Отменить» — номер как в сообщении');
});

test('сообщению больше 2 дней — опечатку не правит сам, только вопрос', async () => {
  reset();
  car('3541', 'Yamaha', 'NMAX');
  fresh();
  const id = msg(`Rented\nYamaha NMAX #3514\nFrom: ${dm(-4)}\nTo: ${dm(2)}`, now - 4 * DAY);
  const props = [];
  await plateProposals(now, props, []);
  const p = props.find((x) => x.target === `msg:${id}`);
  assert.equal(p.confidence, 85, 'переставлены две цифры, но старое — ниже порога');
});

test('номер другой, модель в парке одна и продление с конца её аренды — ставит машину сам и спрашивает «сменили госномер?», «Да» меняет номер', async () => {
  reset();
  const v = car('3540', 'Test', 'Atto', 'car');
  addStatusEvent(v, { kind: 'rent', to: bangkokDay(now - 2 * DAY), clientName: 'Test Client' }, admin, now - 6 * DAY);
  fresh();
  const id = msg(`Extension of the rental\nTest Atto #3599\nFrom ${dm(-1)} To ${dm(4)}\n6 days\n750 thb per day`);
  const props = [];
  const hyps = [];
  await plateProposals(now, props, hyps);
  const p = props.find((x) => x.target === `msg:${id}`);
  assert.deepEqual(p.data.fix.main, ['3540'], 'такая модель в парке одна');
  assert.deepEqual(p.data.typo.why, ['model', 'single', 'rented']);
  assert.equal(hyps.length, 0, 'про смену номера — следующим обходом');

  await an.scanAnalyst(now);
  assert.deepEqual(recordOf(row(id)).main, ['3540']);
  await an.scanAnalyst(now);
  const row0 = db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE rule = 'fleet_plate'").get();
  assert.ok(row0, 'вопрос записан');
  assert.equal(row0.state, 'open');
  const h = JSON.parse(row0.data);
  assert.deepEqual([h.mode, h.newPlate, h.vehicleId], ['plate', '3599', v.id]);
  assert.equal(await an.decideHypothesis(row0.id, 'change', admin), true);
  assert.equal(getVehicle(v.id).plate, '3599', 'номер машины сменён');
  assert.equal(aliasOf('3540')?.new_key, '3599', 'старый номер помним');
  fresh();
  // Теперь номер есть в парке — больше не спрашивает
  const props2 = [];
  const hyps2 = [];
  await plateProposals(now, props2, hyps2);
  assert.equal(hyps2.filter((x) => x.data.messageId === id).length, 0);
});

test('ничего похожего — вопрос автору в группе (только свежий отчёт, один раз)', async () => {
  reset();
  const id = msg('Accepted\nTest Ghost #3577\nAll good');
  const oldId = msg('Accepted\nTest Ghost #3578\nAll good', now - 5 * DAY);
  const asked = [];
  const ask = async (r, text) => { asked.push([r.id, text]); return true; };
  await plateProposals(now, [], [], { ask });
  const mine = asked.filter(([x]) => x === id);
  assert.equal(mine.length, 1);
  assert.match(mine[0][1], /#3577 is not in our fleet/);
  assert.equal(asked.filter(([x]) => x === oldId).length, 0, 'старое сообщение — автора не дёргаем');
});
