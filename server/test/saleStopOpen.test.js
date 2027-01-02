// «Не продаём» без даты (решение владельца 02.01.2027: Ламбретты, пока не подтвердили техсостояние): модели нет у бота, на сайте,
// у агентов и в комбо ни на какие дни; сотрудники видят парк как есть. Запрет сняли — всё как было. Имена и номера выдуманные
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
await import('../src/staffPortal.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { addStatusEvent } = await import('../src/vehicleStatus.js');
const { comboPlan } = await import('../src/combo.js');
const price = await import('../src/price.js');
const fleet = await import('../src/fleet.js');
const { stopSale, allowSale, saleStops, isPaused, isStopped } = await import('../src/saleStop.js');
const { catalogFacts } = await import('../src/botAi.js');
const { aheadAlts } = await import('../src/analystBookings.js');
const { getCatalog, resetCatalog } = await import('../src/publicApi.js');
const { freeOnDates } = await import('../src/apWork.js');
const { todayIso } = await import('../src/dates.js');

const BY = { email: 'boss908@test.dev', name: 'Test Boss', role: 'owner' };
const shift = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const FROM = shift(todayIso(), 20);
const TO = shift(FROM, 9);
const LAMB = 'Test Lambretta V200';
const ADV = 'Test ADV 350';
const CAR = 'Test City';
saveVehicle({ plate: '7911', type: 'scooter', brand: 'Test', model: 'Lambretta', clientModel: LAMB }, BY.email);
saveVehicle({ plate: '7912', type: 'scooter', brand: 'Test', model: 'ADV', clientModel: ADV }, BY.email);
saveVehicle({ plate: '7913', type: 'car', brand: 'Test', model: 'City', clientModel: CAR }, BY.email);
price.applyChanges({ seasons: [{ name: 'Весь год', color: '#2e86c1', periods: [{ from: '01.01', to: '31.12' }] }] }, BY);
const [season] = price.listSeasons();
price.applyChanges({ rates: [LAMB, ADV, CAR].map((m) => ({ seasonId: season.id, scope: 'model', key: m, model: m, tiers: [500, 500, 500, 500, 500], deposit: 3000, overKm: 5 })) }, BY);
// ADV занята последние 3 дня из 10: замена на эти дни — только Ламбретта
addStatusEvent({ plate: '7912' }, { kind: 'reserve', from: shift(FROM, 7), to: TO, clientName: 'Test Other', clientPhone: '+66 80 000 0911' }, BY);

const names = async (from, to, staff = false) => (await fleet.findAvailableModels('scooter', from, to, { staff })).map((o) => o.model);
const fresh = () => { fleet.invalidateFleet(); resetCatalog(); };

test('без даты: клиентам модели нет ни завтра, ни через полгода; сотрудники видят; сняли — снова есть', async () => {
  fresh();
  assert.ok((await names(FROM, TO)).includes(LAMB));
  // Форма без даты: пусто, null или поля нет; регистр и пробелы не мешают
  for (const until of ['', null, undefined]) assert.equal(stopSale({ model: 'test lambretta  v-200', until, why: 'техсостояние не подтверждено' }, BY).until, null);
  assert.equal(saleStops().length, 1);
  assert.equal(isPaused(LAMB), true);
  for (const n of [1, 20, 180]) {
    assert.ok(!(await names(shift(todayIso(), n), shift(todayIso(), n + 3))).includes(LAMB), `через ${n} дней`);
    assert.ok((await names(shift(todayIso(), n), shift(todayIso(), n + 3), true)).includes(LAMB));
  }
  assert.equal(saleStops(Date.now() + 300 * 86400000).length, 1, 'сам запрет не снимается');
  assert.ok(!(await fleet.busyModels('scooter', FROM, TO)).some((m) => m.model === LAMB), 'среди занятых на сайте тоже нет');
  // Неверная дата — по-прежнему ошибка
  assert.throws(() => stopSale({ model: LAMB, until: '31.01' }, BY), /bad_until/);
  assert.equal(allowSale(LAMB), true);
  assert.ok((await names(FROM, TO)).includes(LAMB));
});

test('в комбо и в замены модель под запретом не попадает: ни клиенту, ни сотруднику', async () => {
  fresh();
  const plan = await comboPlan(ADV, FROM, TO, { vehicleType: 'scooter' });
  assert.ok(plan.segments.some((s) => s.model === LAMB), 'без запрета замена — Ламбретта');
  const booking = { plate: '7912', a: { from: shift(FROM, 7), to: TO }, b: { from: shift(FROM, 7), to: TO } };
  const snap = async () => (await fleet.getPortalSnapshot()).cars;
  assert.ok(aheadAlts(booking, await snap()).alts.some((x) => x.plate === '7911'));
  stopSale({ model: LAMB, until: null }, BY);
  for (const staff of [false, true]) assert.equal(await comboPlan(ADV, FROM, TO, { vehicleType: 'scooter', staff }), null);
  assert.deepEqual(aheadAlts(booking, await snap()).alts, []);
  allowSale(LAMB);
});

test('каталог сайта и факты бота: модель «сейчас не сдаём», цену не называем; сотруднику — пометка', async () => {
  fresh();
  const line = async () => (await catalogFacts()).split('\n').find((l) => l.includes(LAMB));
  assert.match(await line(), /500/);
  stopSale({ model: LAMB, until: null }, BY);
  fresh();
  assert.match(await line(), /NOT RENTED OUT NOW/);
  assert.doesNotMatch(await line(), /500/);
  const item = (await getCatalog()).models.find((m) => m.model === LAMB);
  assert.ok(!item || item.soldOut === true);
  const staff = (await freeOnDates({ from: FROM, to: TO, type: 'scooter' })).models;
  assert.match(staff.find((m) => m.model === LAMB).notForSaleNow, /do not offer/);
  assert.equal(staff.find((m) => m.model === ADV).notForSaleNow, undefined);
  // С датой — модель занята до даты, из каталога не пропадает
  stopSale({ model: LAMB, until: shift(todayIso(), 5) }, BY);
  assert.equal(isPaused(LAMB), false);
  assert.equal(isStopped(LAMB), true);
  allowSale(LAMB);
});
