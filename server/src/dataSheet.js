/**
 * ============================================================================
 * 📗 Данные портала одним файлом Excel (решение владельца 27.12)
 * ============================================================================
 * Уходит каждую ночь в Telegram вместе с базой (backup.js) и лежит в «Скачать всё». Портал не работает — по первому
 * листу видно, у кого какая техника и до какого числа. Восстановить портал из Excel нельзя: для этого база (.db.gz).
 *
 * Ничего не пересчитываем: берём готовое — «Парк» (fleet.js), карточки (deals.js), «Клиенты» (crm.js), «Финансы».
 * ============================================================================
 */
import * as db from './db.js';
import { getPortalSnapshot } from './fleet.js';
import { listVehicles } from './fleetStore.js';
import { isSold } from './sold.js';
import { allDeals } from './deals.js';
import { allClients } from './crm.js';
import { currentRates, moneyByDay, profitByDay, openDebts, CATEGORY_LABEL } from './finance.js';
import { depositsHeldOn, addDays } from './finClose.js';
import { bangkokDay } from './util.js';
import { changeOfExpense } from './changeGiven.js';
import { writeXlsx } from './xlsxWrite.js';

const MONEY_DAYS = 100;
const TYPE = { scooter: 'Скутер', motorcycle: 'Мотоцикл', car: 'Автомобиль' };
const STATUS = { rent: 'В аренде', free: 'Свободна', reserve: 'Бронь', service: 'На ремонте' };
const RENT = { active: 'Идёт', overdue: 'Просрочена', closed: 'Закончена' };
const BOOKING = { planned: 'Ждёт выдачи', waiting: 'День выдачи настал', missed: 'Не выдана', issued: 'Выдана', cancelled: 'Отменена' };
const REPAIR = { ok: '', needs_repair: 'Нужен ремонт', in_repair: 'В ремонте' };
const OP = { booking: 'Бронь', cancel: 'Отмена брони', issue: 'Выдача', extension: 'Продление', payment: 'Оплата', return: 'Возврат', changed: 'Замена', pickup_task: 'Задание забрать', income: 'Приход', deposit_refund: 'Возврат залога' };
const CHANNEL = { whatsapp: 'WhatsApp', telegram: 'Telegram', site: 'Сайт' };
const phoneKey = (p) => String(p || '').replace(/\D/g, '').slice(-9);
const breathe = () => new Promise((r) => setImmediate(r));

const c = (title, width, type = 'text') => ({ title, width, type });
const dealNo = (d) => `${d.kind === 'booking' ? 'Б' : 'А'}-${String(d.num).padStart(4, '0')}`;
const plates = (d) => [...new Set((d.vehicles || []).map((v) => v.plate))].join(' → ') || d.plate;
/** Последний день: у карточки конец — следующая полночь или момент возврата */
const lastDay = (d) => d.to || d.until || (d.end ? bangkokDay(Date.parse(d.end)) : '');

/** Все листы: [{ name, cols, rows }] */
export async function dataSheets(now = Date.now()) {
  const today = bangkokDay(now);
  const { rates } = currentRates();
  // В отчётах часто только телефон — имя берём из базы клиентов
  const clients = await allClients(now);
  const names = new Map(clients.flatMap((x) => (/[\p{L}]/u.test(x.name) ? x.phones.map((p) => [phoneKey(p), x.name]) : [])));
  const nameOf = (who) => who?.name || names.get(phoneKey(who?.phone)) || '';
  const snap = await getPortalSnapshot();
  const park = listVehicles().filter((v) => !isSold(v.plate));
  await breathe();
  const deals = allDeals(now);
  const open = new Map(deals.filter((d) => d.kind === 'rent' && !d.end).map((d) => [d.vehicleId, d]));
  const deposits = new Map(depositsHeldOn(today).list.map((x) => [x.plate, x]));
  await breathe();

  const rented = snap.cars.filter((x) => x.status === 'rent').map((x) => {
    const d = open.get(x.vehicleId);
    // Клиент — из карточки «Парка»; нет имени или телефона — из договора или отчёта
    const all = [x.holder?.client, x.holder?.contact, d?.client].map((y) => (typeof y === 'string' ? { phone: y } : y || {}));
    const phone = all.map((y) => y.phone).find(Boolean) || '';
    const name = all.map((y) => y.name).find(Boolean) || nameOf({ phone });
    const until = x.until || d?.until || '';
    const late = until && until < today ? Math.round((Date.parse(today) - Date.parse(until)) / 86400000) : null;
    return { x, d, until, late, row: [x.plate, x.model, name, phone, (x.holder?.from || d?.from || '').slice(0, 10), until, late,
      deposits.get(x.plate)?.thb ?? null, d ? dealNo(d) : ''] };
  }).sort((a, b) => (a.until || '9').localeCompare(b.until || '9'));
  const holder = new Map(rented.map((r) => [r.x.vehicleId, r]));
  const state = new Map(snap.cars.map((x) => [x.vehicleId, x]));

  const bookings = deals.filter((d) => d.kind === 'booking' && ['planned', 'waiting', 'missed'].includes(d.state)).sort((a, b) => String(a.from).localeCompare(String(b.from)));
  const days = moneyByDay({ from: addDays(today, -MONEY_DAYS), to: today }, now);
  await breathe();
  const profit = new Map(profitByDay({ from: addDays(today, -MONEY_DAYS), to: today }, now).map((p) => [p.day, p]));
  await breathe();
  const debts = openDebts(rates, now, (row) => row.author_name || row.author || '');
  const requests = db.raw.prepare('SELECT * FROM requests ORDER BY id DESC').all();
  const expenses = db.raw.prepare('SELECT * FROM expenses WHERE deleted_at IS NULL ORDER BY date DESC, id DESC').all();

  return [
    { name: 'Сейчас в аренде', cols: [c('Номер', 9), c('Модель', 26), c('Клиент', 26), c('Телефон', 18), c('Выдана', 12, 'day'), c('До', 12, 'day'), c('Просрочено, дней', 12, 'warn'), c('Залог, ฿', 12, 'money'), c('Аренда №', 11)],
      rows: rented.map((r) => r.row) },
    { name: 'Брони', cols: [c('Выдача', 12, 'day'), c('Возврат', 12, 'day'), c('Номер', 12), c('Модель', 26), c('Клиент', 26), c('Телефон', 18), c('Оплачено, ฿', 12, 'money'), c('Доставка', 34), c('Время', 12), c('Состояние', 18), c('Бронь №', 11)],
      rows: bookings.map((d) => [d.from, d.to, plates(d), d.model, nameOf(d.client), d.client?.phone, (d.money?.in || 0) - (d.money?.out || 0) || null, d.extras?.address || d.extras?.place || '', d.extras?.time || '', BOOKING[d.state], dealNo(d)]) },
    { name: 'Парк', cols: [c('Номер', 9), c('Вид', 12), c('Модель', 26), c('Год', 8), c('Цвет', 14), c('Сейчас', 14), c('Клиент', 24), c('До', 12, 'day'), c('Пробег, км', 12, 'money'), c('Налог до', 12, 'day'), c('Страховка до', 13, 'day'), c('Ремонт', 14), c('VIN', 22), c('Комментарий', 40)],
      rows: park.map((v) => {
        const s = state.get(v.id);
        const r = holder.get(v.id);
        return [v.plate, TYPE[v.type] || v.type, v.clientModel || `${v.brand} ${v.model}`.trim(), v.year, v.color, STATUS[s?.status] || '', r?.row[2] || '', r?.until || (s?.status === 'reserve' ? s.until : '') || '', v.mileage || null, v.taxUntil, v.cascoUntil,
          REPAIR[v.repair] || '', v.vin, v.comment];
      }) },
    { name: 'Аренды', cols: [c('Аренда №', 11), c('Состояние', 13), c('С', 12, 'day'), c('По', 12, 'day'), c('Номер', 14), c('Модель', 26), c('Клиент', 26), c('Телефон', 18), c('Получено, ฿', 12, 'money'), c('Выдано назад, ฿', 13, 'money')],
      rows: deals.filter((d) => d.kind === 'rent').map((d) => [dealNo(d), RENT[d.state] || d.state, d.from, lastDay(d), plates(d), d.model, nameOf(d.client), d.client?.phone, d.money?.in || null, d.money?.out || null]) },
    { name: 'Прошлые брони', cols: [c('Бронь №', 11), c('Состояние', 14), c('Выдача', 12, 'day'), c('Возврат', 12, 'day'), c('Номер', 14), c('Модель', 26), c('Клиент', 26), c('Телефон', 18), c('Аренда №', 11)],
      rows: deals.filter((d) => d.kind === 'booking' && !['planned', 'waiting', 'missed'].includes(d.state)).map((d) => [dealNo(d), BOOKING[d.state] || d.state, d.from, d.to, plates(d), d.model, nameOf(d.client), d.client?.phone, d.issuedTo ? dealNo(d.issuedTo) : '']) },
    { name: 'Клиенты', cols: [c('Имя', 28), c('Телефоны', 30), c('Telegram', 18), c('Страна', 16), c('Аренд', 8, 'money'), c('Оплачено, ฿', 13, 'money'), c('Последняя аренда', 13, 'day'), c('Долг, ฿', 11, 'warn')],
      rows: clients.map((x) => [x.name, x.phones.join(', '), x.telegram ? `@${String(x.telegram).replace(/^@/, '')}` : '', x.country?.name || '', x.rentals || null, x.paid || null, x.lastAt ? bangkokDay(Date.parse(x.lastAt)) : '', x.debt || null]) },
    { name: 'Заявки', cols: [c('№', 7, 'id'), c('Пришла', 16, 'time'), c('Откуда', 12), c('Клиент', 24), c('Телефон', 18), c('Модель', 26), c('С', 12, 'day'), c('По', 12, 'day'), c('Ведёт', 18), c('В архиве', 12, 'day'), c('Комментарий', 50)],
      rows: requests.map((r) => [r.id, r.created_at, CHANNEL[r.channel] || r.channel, r.client_name, r.client_phone || (r.client_username ? `@${r.client_username}` : ''), r.model, r.date_from, r.date_to, r.taken_by_name || '', r.merged_into ? '' : r.archived_at ? bangkokDay(Date.parse(r.archived_at)) : '',
        r.merged_into ? `Объединена с №${r.merged_into}` : r.comment]) },
    { name: 'Деньги по дням', cols: [c('День', 12, 'day'), c('Выручка, ฿', 13, 'money'), c('Предоплаты, ฿', 13, 'money'), c('Залоги взяты, ฿', 13, 'money'), c('Залоги отданы, ฿', 13, 'money'), c('Расходы, ฿', 13, 'money'), c('Доля инвесторов, ฿', 13, 'money'), c('Прибыль, ฿', 13, 'money')],
      rows: [...days].reverse().filter((d) => d.revenue || d.prepaid || d.depositsIn || d.depositsOut || d.expenses).map((d) => {
        const p = profit.get(d.day);
        return [d.day, d.revenue, d.prepaid, d.depositsIn, d.depositsOut, p?.expenses ?? d.expenses, p?.investors || null, p?.profit ?? null];
      }) },
    { name: 'Операции', cols: [c('Когда', 16, 'time'), c('Что', 16), c('Номер', 14), c('Выручка, ฿', 12, 'money'), c('Предоплата, ฿', 12, 'money'), c('Залог взят, ฿', 12, 'money'), c('Выдано, ฿', 12, 'money'), c('Кто записал', 22)],
      rows: days.flatMap((d) => d.ops).sort((a, b) => b.at.localeCompare(a.at)).map((o) => [o.at, OP[o.kind] || o.kind, o.plates.join(', '), o.revenue || null, o.prepaid || null, o.deposit || null, o.out || null, o.author || '']) },
    { name: 'Расходы', cols: [c('День', 12, 'day'), c('Статья', 20), c('Сумма, ฿', 12, 'money'), c('Номер', 10), c('Комментарий', 50), c('Кто внёс', 22)],
      rows: expenses.map((e) => [e.date, CATEGORY_LABEL[changeOfExpense(e) ? 'change' : e.category] || e.category, e.thb, e.plate, [e.vendor, e.note].filter(Boolean).join(' · '), e.by_name]) },
    { name: 'Залоги', cols: [c('Номер', 9), c('Модель', 26), c('Залог, ฿', 12, 'money'), c('Взят', 16, 'time'), c('Клиент', 26), c('Телефон', 18)],
      rows: [...deposits.values()].map((x) => {
        const r = rented.find((y) => y.x.plate === x.plate);
        const v = park.find((y) => y.plate === x.plate);
        return [x.plate, v ? v.clientModel || `${v.brand} ${v.model}`.trim() : '', x.thb, x.at, r?.row[2] || '', r?.row[3] || ''];
      }) },
    { name: 'Долги клиентов', cols: [c('Номер', 12), c('Клиент', 26), c('Телефон', 18), c('Долг, ฿', 12, 'warn'), c('Заплатить до', 13, 'day'), c('Просрочено, дней', 12, 'money'), c('Пояснение', 40)],
      rows: debts.map((x) => {
        // Клиент долга — у кого эта машина была в день отчёта
        const d = deals.find((y) => y.kind === 'rent' && x.plates.some((pl) => y.vehicles.some((v) => v.plate === pl && v.from.slice(0, 10) <= x.ts.slice(0, 10) && v.to >= x.ts)));
        return [x.plates.join(', '), nameOf(d?.client), d?.client?.phone || '', x.amount, x.due, x.late || null, typeof x.note === 'string' ? x.note : ''];
      }) }
  ].map((s) => ({ ...s, rows: s.rows.map((r) => r.map((v) => (v === undefined ? null : v))) }));
}

export const sheetName = (now = Date.now()) => `JetMobility-${bangkokDay(now)}.xlsx`;

/** Готовый файл: { name, data: Buffer, rented, overdue } — числа для подписи в Telegram */
export async function dataWorkbook(now = Date.now()) {
  const sheets = await dataSheets(now);
  const rented = sheets[0].rows;
  return { name: sheetName(now), data: await writeXlsx(sheets, now), rented: rented.length, overdue: rented.filter((r) => r[6]).length, bookings: sheets[1].rows.length };
}
