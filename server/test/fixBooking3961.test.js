// Разовое исправление 3961 → 1891 (oneOffFixes.js, решение владельца 22.12): бронь Б-0118 на 3961 закрыта с причиной
// «перенесена на #1891», без денег и без сообщения в группу; второй доход 22.12 (отчёт по 1891 с той же предоплатой)
// уходит как повтор. Второй запуск ничего не делает. Данные выдуманные, кроме номеров сообщений и машин
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const journal = await import('../src/journal/journal.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { statusHistories, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { dealByNo, invalidateDeals } = await import('../src/deals.js');
const fin = await import('../src/finance.js');
const { fixBooking3961Moved } = await import('../src/oneOffFixes.js');

const RATES = { THB: 1, RUB: 0.4127, USD: 32.5, EUR: 36 };
const ID_3961 = 'AC59918DED2E9B16287667993819F055';
const ID_1891 = 'AC0E7E028F6D7FE341C661AA7074A8E6';
const text = (plate, rentLine) => `Booking & delivery
Haval Jolion Ultra #${plate}

From: 22.12.26
To: 18.01.27
28 days

${rentLine}
Delivery: 500 thb/ 1,380 rub

Total: 108,800 rub (transferred)

Left amount: deposit (500 usd/ 400 euro)

Contact
+7 900 000-39-61`;
const rowOf = (id) => db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(id);

test('Б-0118 на 3961 закрыта «перенесена на #1891»; доход 22.12 — один раз, в батах из отчёта; второй запуск — ничего', async () => {
  saveVehicle({ plate: '3961', type: 'car', brand: 'Haval', model: 'Jolion Ultra', clientModel: 'Haval Jolion Ultra' }, 'admin@test');
  saveVehicle({ plate: '1891', type: 'car', brand: 'Haval', model: 'Jolion Ultra', clientModel: 'Haval Jolion Ultra' }, 'admin@test');
  // Как в группе: в первом отчёте опечатка «run», второй — через 5 дней на другую машину с той же оплатой
  journal.storeMessage({ id: ID_3961, source: 'live', ts: '2026-12-17T07:47:33.000Z', author: '66800003961', authorName: 'Test Manager',
    text: text('3961', 'Rent: 38,920 thb/ 107,420 run'), mediaCount: 0 });
  journal.storeMessage({ id: ID_1891, source: 'live', ts: '2026-12-22T04:45:59.000Z', author: '66800003961', authorName: 'Test Manager',
    text: text('1891', 'Rent: 38,920 thb/ 107,420 rub'), mediaCount: 0 });
  invalidateStatuses();
  invalidateDeals();
  fin.resetPrepayRepeats();
  // Номер карточки брони на 3961 — как в портале (карточки появляются при первом подсчёте сделок)
  dealByNo('Б-0001');
  const card = db.raw.prepare("SELECT id FROM deal_cards WHERE kind = 'booking' AND plate_key = '3961'").get();
  assert.ok(card, 'бронь на 3961 видна');
  db.raw.prepare('UPDATE deal_cards SET num = 118 WHERE id = ?').run(card.id);
  invalidateDeals();
  assert.equal(statusHistories().get('3961').bookings.length, 1);

  await fixBooking3961Moved();

  invalidateStatuses();
  invalidateDeals();
  assert.equal(dealByNo('Б-0118').state, 'cancelled', 'бронь закрыта, в истории осталась');
  assert.equal(statusHistories().get('3961').bookings.length, 0, '3961 больше не занята');
  assert.equal(statusHistories().get('1891').bookings.length, 1, 'бронь на 1891 в силе');
  const cancel = db.raw.prepare('SELECT * FROM booking_cancels').get();
  assert.equal(cancel.reason, 'other');
  assert.match(cancel.comment, /Перенесена на #1891/);
  assert.equal(cancel.prepaid, 0, 'деньги не трогаем');
  assert.equal(cancel.by_name, 'Бот (исправление)');
  // Деньги: первый отчёт — баты из отчёта, второй — повтор
  fin.resetPrepayRepeats();
  assert.equal(fin.moneyOf(rowOf(ID_3961), RATES).moneyIn, 39420);
  assert.equal(fin.moneyOf(rowOf(ID_1891), RATES).moneyIn, 0);
  assert.match(db.getSetting('fix:3961-moved-464'), /^done .*Б-0118 closed as moved to 1891.*counted once/);

  await fixBooking3961Moved();
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM booking_cancels').get().n, 1);
});

test('бронь уже закрыта (Аналитик успел) — второй отмены нет', async () => {
  db.raw.prepare('DELETE FROM settings WHERE key = ?').run('fix:3961-moved-464');
  await fixBooking3961Moved();
  assert.match(db.getSetting('fix:3961-moved-464'), /booking already closed/);
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM booking_cancels').get().n, 1);
});
