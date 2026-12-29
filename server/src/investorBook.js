/**
 * ============================================================================
 * Отчёт инвесторов книгой: Excel и Google-таблица (решение владельца 29.12)
 * ============================================================================
 * Одни и те же листы для обоих: «Итог», листы по годам (машины × месяцы), «По месяцам» и «Все операции» с фильтром,
 * дальше —
 *   владельцу и админу: лист на каждого инвестора с его машинами, «Кредиты в кассе», «Сверка» (что исправлено,
 *     поделено, спорно) — всё, что инвестору не показываем;
 *   одному инвестору: лист на каждую его машину; ни других инвесторов, ни допов, ни наших расходов, ни имён клиентов.
 * Цифры — из investor.js (carPart): те же, что на экране «Финансы» → «📈 Инвесторы». Итоги — формулами, поэтому фильтр
 * в Excel и правка строки сразу видны в сумме.
 *
 * Никому ничего не отправляем: файл скачивает и передаёт сам владелец. Google-таблица — на аккаунте владельца, робот
 * портала в ней редактор; обновляется кнопкой и раз в сутки. Ссылка — в настройке investors.sheet, в коде её нет.
 *
 *   GET  /api/staff/finance/investors/excel?id=<all или номер инвестора>.<с>.<по>
 *   POST /api/staff/finance/investors/sheet  { link? }  — обновить таблицу (link — подключить другую)
 * ============================================================================
 */

import * as db from './db.js';
import { HttpError, sendJson, readJson } from './http.js';
import { robotEmail, sheetsCall, SheetsError } from './google/sheets.js';
import { writeBook, col, tabTitle, cellValue, CELL_STYLES } from './xlsxBook.js';
import { listVehicles } from './fleetStore.js';
import { canonKey } from './plateAlias.js';
import { vehicleColours, colourName } from './vehicleNames.js';
import { ledgerInfo, moneyEvents, reportStart } from './investorLedger.js';
import { rentalOf, vehicleCalendars, dayOf } from './vehicleMoney.js';
import { investorAccount, reportPeople, termsOf, carPart, monthsBetween, lastDay, needBoss, startDayOf, payoutsOf } from './investor.js';

const sum = (list, fn) => list.reduce((s, x) => s + (fn(x) || 0), 0);
const cents = (n) => Math.round((Number(n) || 0) * 100) / 100;
const isIso = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(v));
const dmy = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
const dm = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;

/* ------------------------------------------------------------------ Данные */

const COST_KIND = { insurance: 'Страховка', tax: 'Налог', loan: 'Кредит за машину', clean: 'Химчистка' };
const kindOf = (cat) => COST_KIND[cat] || 'Ремонт и запчасти';
const MARKS = { fix: 'Исправлено', split: 'Поделено', swap: 'Пересадка' };
const SOURCES = { plan: 'Платёж по плану', ledger: 'Сверено', ws: 'Касса', group: 'Рабочая группа', portal: 'Портал' };

/** Машина для людей: марка, модель и номер; одинаковых у инвесторов несколько — ещё и цвет: «Haval Jolion серый 6594» */
export function carLabels(terms) {
  const cars = new Map(listVehicles().map((v) => [canonKey(v.plate), v]));
  const same = new Map();
  const models = new Map(terms.map((t) => [canonKey(t.plate), t.model]));
  for (const m of models.values()) same.set(m, (same.get(m) || 0) + 1);
  return new Map([...models].map(([key, model]) => {
    const v = cars.get(key);
    const colour = same.get(model) > 1 && v ? colourName(vehicleColours(v)[0], 'ru') : '';
    return [key, [model, colour, v?.plate || key].filter(Boolean).join(' ')];
  }));
}

/** Всё для листов за [from, to]: people, rows (месяц × машина), lines (движения), loans (в расчёт не входит) */
export async function bookData({ from, to, id = null }, now = Date.now()) {
  const people = reportPeople().filter((p) => !id || p.id === Number(id));
  const months = monthsBetween(from, to);
  const parts = people.flatMap((p) => months.flatMap((month) => termsOf(p, month).map((term) => ({ p, month, term }))));
  const labels = carLabels(parts.map((x) => x.term));
  const calendars = await vehicleCalendars(now);
  const rows = [];
  const lines = [];
  const loans = [];
  for (const { p, month, term } of parts) {
    const a = from > `${month}-01` ? from : `${month}-01`;
    const b = to < lastDay(month) ? to : lastDay(month);
    const x = carPart(term, a, b);
    const car = labels.get(canonKey(term.plate));
    const of = (...cats) => cents(sum(x.mine.filter((c) => cats.includes(c.cat)), (c) => c.thb - c.covered));
    const insurance = of('insurance');
    const tax = of('tax');
    const loan = of('loan');
    const repair = cents(x.costs - insurance - tax - loan);
    if (x.rents.length || x.mine.length) rows.push({ person: p.name, month, car, plate: term.plate, percent: term.percent, rent: x.rent, share: x.share, insurance, tax, repair, loan, costs: cents(x.costs), amount: cents(x.amount), zeroed: x.amount !== x.net });
    const base = { person: p.name, car, percent: term.percent };
    const spans = await calendars({ id: term.vehicleId, plate: term.plate });
    for (const r of x.rents) {
      const when = rentalOf(r, spans);
      const dates = when.from ? `, ${dm(when.from)}${when.to ? `–${dm(when.to)}` : ''}` : '';
      const text = r.swap ? `${r.thb < 0 ? 'Пересадка клиента на другую машину' : 'Клиент пересел с другой машины'}: ${r.swap.days} из ${r.swap.all} дн.` : r.src === 'ledger' && r.text ? r.text : `${r.thb < 0 ? 'Возврат за аренду' : 'Аренда'}${dates}`;
      lines.push({ ...base, day: r.day, kind: r.swap ? 'Пересадка' : r.thb < 0 ? 'Возврат аренды' : 'Аренда', rent: r.thb, share: cents((r.thb * term.percent) / 100), cost: null, net: cents((r.thb * term.percent) / 100), text, note: r.note || '', mark: r.mark || '', src: r.src });
    }
    for (const c of x.mine) {
      const thb = cents(c.thb - c.covered);
      if (!thb) continue;
      // Текст расхода после сверки пишут люди, в нём бывает имя клиента, — инвестору только статья
      lines.push({ ...base, day: c.day, kind: kindOf(c.cat), rent: null, share: null, cost: thb, net: -thb, text: (c.src === 'ledger' || c.bank) && c.text ? c.text : kindOf(c.cat), note: c.note || (c.src === 'ledger' ? '' : c.text || ''), mark: c.mark || '', src: c.src });
    }
    for (const c of moneyEvents(term.plate).costs) if (c.payer === 'capital' && c.day >= a && c.day <= b) loans.push({ ...base, day: c.day, thb: c.thb, text: c.text || '', note: c.note || '', src: c.src });
  }
  const byDay = (x, y) => x.day.localeCompare(y.day) || x.car.localeCompare(y.car, 'ru') || Number(x.rent === null) - Number(y.rent === null);
  lines.sort(byDay);
  loans.sort((x, y) => x.day.localeCompare(y.day));
  return {
    from, to, now, people: people.map((p) => ({
      id: p.id, name: p.name, percent: p.investorPercent, start: startDayOf(p, now), debtFrom: investorAccount(p, now).debtFrom || startDayOf(p, now),
      // Остаток взаиморасчётов до начала — только в книге, которая начинается с первого дня расчёта
      opening: from <= startDayOf(p, now) ? Number(p.investorOpening) || 0 : 0,
      payouts: payoutsOf(p.id).filter((x) => x.paid_on >= from && x.paid_on <= to).sort((x, y) => x.paid_on.localeCompare(y.paid_on)),
      paid: cents(sum(payoutsOf(p.id).filter((x) => x.paid_on >= from && x.paid_on <= to), (x) => x.amount))
    })), rows, lines, loans
  };
}

/* ------------------------------------------------------------------- Листы */

const S = (v, s, f) => ({ v, s, ...(f ? { f } : {}) });
const heads = (list) => list.map((t) => (typeof t === 'object' ? t : S(t, /[฿%]$/.test(t) ? 'headNum' : 'head')));
const M = 'По месяцам';
const FIRST = 5; // первая строка данных на листах с фильтром
// Колонки «По месяцам» с деньгами: буква → поле
const MONEY_COLS = [['F', 'rent'], ['G', 'share'], ['H', 'insurance'], ['I', 'tax'], ['J', 'repair'], ['K', 'loan'], ['L', 'costs'], ['M', 'amount']];
const MONEY_HEADS = ['Аренда, ฿', 'Доля инвестора, ฿', 'Страховка, ฿', 'Налог, ฿', 'Ремонт и запчасти, ฿', 'Кредит, ฿', 'Расходы, ฿', 'К выплате, ฿'];
const N_MONEY = MONEY_COLS.length;

/** Лист «По месяцам»: строка — машина за месяц; над шапкой — сумма того, что оставил фильтр */
function monthsSheet(data) {
  const last = FIRST + data.rows.length - 1;
  const grid = [[S('По месяцам', 'title')],
    [S('Сумма ниже считает только строки, которые видны после фильтра.', 'note')],
    [S('Итого', 'total'), S('', 'total'), S('', 'total'), S('', 'total'), S('', 'total'), ...MONEY_COLS.map(([c, k]) => S(cents(sum(data.rows, (r) => r[k])), 'totalMoney', `SUBTOTAL(109,${c}${FIRST}:${c}${last})`))],
    heads(['Инвестор', 'Год', 'Месяц', 'Машина', 'Доля, %', ...MONEY_HEADS])];
  data.rows.forEach((r, i) => {
    const n = FIRST + i;
    grid.push([r.person, S(Number(r.month.slice(0, 4)), 'year'), S(`${r.month}-01`, 'month'), r.car, S(r.percent / 100, 'pct'), S(r.rent, 'money'), S(r.share, 'money', `ROUND(F${n}*E${n},2)`),
      S(r.insurance, 'money'), S(r.tax, 'money'), S(r.repair, 'money'), S(r.loan, 'money'), S(r.costs, 'money', `SUM(H${n}:K${n})`),
      // Минус месяца обнуляется по условию — тогда это не формула, а решение
      r.zeroed ? S(r.amount, 'money') : S(r.amount, 'money', `G${n}-L${n}`)]);
  });
  return { name: M, widths: [18, 8, 11, 32, 10, 13, 20, 14, 11, 22, 12, 13, 14], grid, freeze: 4, filter: { row: 4, cols: 13, last } };
}

/** Сумма из «По месяцам» по условиям: conds — [[буква колонки, ячейка с условием]], keep — те же условия для готового значения */
function pick(data, letter, conds, keep) {
  const last = FIRST + data.rows.length - 1;
  const range = (c) => `'${M}'!$${c}$${FIRST}:$${c}$${last}`;
  const key = MONEY_COLS.find(([c]) => c === letter)[1];
  return { v: cents(sum(data.rows.filter(keep), (r) => r[key])), f: `SUMIFS(${range(letter)},${conds.map(([c, ref]) => `${range(c)},${ref}`).join(',')})` };
}
const picks = (data, conds, keep, style = 'money') => MONEY_COLS.map(([c]) => { const x = pick(data, c, conds, keep); return S(x.v, style, x.f); });

/** Строка «Всего» под таблицей: суммы колонок from…to (номера с 0) по строкам a…b */
const totalRow = (title, blanks, rows, first, n, letters) => [S(title, 'total'), ...Array.from({ length: blanks }, () => S('', 'total')),
  ...letters.map((k) => { const c = col(k); return S(cents(sum(rows, (r) => cellValue(r[k] || {}))), 'totalMoney', `SUM(${c}${first}:${c}${n})`); })];

function totalSheet(data, full, title) {
  const grid = [[S(title, 'title')], [S(`Период: с ${dmy(data.from)} по ${dmy(data.to)}. Все суммы в батах.`, 'note')], []];
  const table = (name, head, rows, makeRow, blanks, extra = 0) => {
    grid.push([S(name, 'sub')], heads(head));
    const first = grid.length + 1;
    const made = rows.map((r, i) => makeRow(r, first + i));
    grid.push(...made);
    if (made.length > 1) grid.push(totalRow('Всего', blanks, made, first, first + made.length - 1, Array.from({ length: N_MONEY + extra }, (_, i) => i + blanks + 1)));
    grid.push([]);
  };
  const years = [...new Set(data.rows.map((r) => r.month.slice(0, 4)))].sort();
  const personYears = data.people.flatMap((p) => years.filter((y) => data.rows.some((r) => r.person === p.name && r.month.startsWith(y))).map((y) => ({ p, y })));
  const cars = [...new Map(data.rows.map((r) => [`${r.person}|${r.car}`, r])).values()].sort((a, b) => data.people.findIndex((p) => p.name === a.person) - data.people.findIndex((p) => p.name === b.person));
  // Инвестору выплаты показываем, только когда они внесены: без них «осталось» было бы неправдой
  const paid = full || data.people.some((p) => p.paid || p.opening);
  // «Осталось» — только за весь расчёт: выплата в одном месяце бывает за прошлые
  const whole = data.people.every((p) => data.from <= p.start);
  const more = paid ? (whole ? ['Остаток на начало, ฿', 'Выплачено, ฿', 'Осталось, ฿'] : ['Выплачено, ฿']) : [];
  table(full ? 'По инвесторам' : 'Итог', ['Инвестор', 'Доля, %', ...MONEY_HEADS, ...more], data.people, (p, n) => {
    const m = picks(data, [['A', `$A${n}`]], (r) => r.person === p.name);
    return [p.name, S(p.percent / 100, 'pct'), ...m, ...(!more.length ? [] : whole ? [S(p.opening, 'money'), S(p.paid, 'money'), S(cents(m[N_MONEY - 1].v + p.opening - p.paid), 'money', `J${n}+K${n}-L${n}`)] : [S(p.paid, 'money')])];
  }, 1, more.length);
  table('По годам', ['Инвестор', 'Год', ...MONEY_HEADS], personYears, ({ p, y }, n) => [p.name, S(Number(y), 'year'), ...picks(data, [['A', `$A${n}`], ['B', `$B${n}`]], (r) => r.person === p.name && r.month.startsWith(y))], 1);
  table('По машинам', ['Инвестор', 'Машина', ...MONEY_HEADS], cars, (c, n) => [c.person, c.car, ...picks(data, [['A', `$A${n}`], ['D', `$B${n}`]], (r) => r.person === c.person && r.car === c.car)], 1);
  const notes = [`К выплате = доля от аренды минус страховка, налоги, ремонт, запчасти и химчистка${data.rows.some((r) => r.loan) ? ', платежи по кредиту за машину и банковские расходы по нему' : ''}.`, 'Аренда стоит в том месяце, когда за неё заплатили, расход – в месяце оплаты.'];
  for (const p of data.people) if (p.opening) notes.push(`${full ? `${p.name}: о` : 'О'}статок на начало ${Math.abs(p.opening).toLocaleString('ru-RU')} ฿ – ${p.opening < 0 ? 'столько инвестор был должен компании' : 'столько компания была должна инвестору'} до ${dmy(p.start)}.`);
  if (full) {
    notes.push('Допы (доставка, шлемы, кресла) и залоги в расчёт не входят. Мойка, топливо, такси и переработки – расходы компании.');
    if (data.loans.length) notes.push('Платежи по кредиту вычтены помесячно, по плану. Как их записали в кассе – лист «Кредиты в кассе»: он для сверки и в расчёт не входит.');
    for (const p of data.people) if (p.debtFrom > data.from) notes.push(`${p.name}: долг в балансе компании – с ${dmy(p.debtFrom)}, раньше – только расчёт.`);
  }
  if (whole && data.people.some((p) => cents(sum(data.rows.filter((r) => r.person === p.name), (r) => r.amount) + p.opening - p.paid) < 0)) notes.push('Минус в «Осталось» – столько инвестор должен компании.');
  grid.push([S('Как посчитано', 'sub')], ...notes.map((t) => [S(t, 'note')]));
  return { name: 'Итог', widths: [20, 32, 13, 20, 14, 11, 22, 13, 14, 21, 14, 14, 14], grid, freeze: 0 };
}

/** Лист года: машины — строками, месяцы — колонками; к выплате, аренда, расходы */
function yearSheet(data, year) {
  const months = monthsBetween(data.from > `${year}-01-01` ? data.from : `${year}-01-01`, data.to < `${year}-12-31` ? data.to : `${year}-12-31`);
  const cars = [...new Map(data.rows.filter((r) => r.month.startsWith(year)).map((r) => [`${r.person}|${r.car}`, r])).values()]
    .sort((a, b) => data.people.findIndex((p) => p.name === a.person) - data.people.findIndex((p) => p.name === b.person));
  const grid = [[S(`${year} год`, 'title')], [S('Все суммы в батах. 0 – в этом месяце аренды и расходов не было.', 'note')], []];
  for (const [title, letter] of [['К выплате', 'M'], ['Аренда', 'F'], ['Расходы инвестора', 'L']]) {
    grid.push([S(title, 'sub')]);
    const h = grid.length + 1;
    grid.push([S('Инвестор', 'head'), S('Машина', 'head'), ...months.map((m) => S(`${m}-01`, 'headMonth')), S('Всего', 'headNum')]);
    const first = h + 1;
    const made = cars.map((c, i) => {
      const n = first + i;
      const cells = months.map((m, k) => { const x = pick(data, letter, [['A', `$A${n}`], ['D', `$B${n}`], ['C', `${col(k + 2)}$${h}`]], (r) => r.person === c.person && r.car === c.car && r.month === m); return S(x.v, 'money', x.f); });
      return [c.person, c.car, ...cells, S(cents(sum(cells, (x) => x.v)), 'totalMoney', `SUM(C${n}:${col(months.length + 1)}${n})`)];
    });
    grid.push(...made, totalRow('Всего', 1, made, first, first + made.length - 1, Array.from({ length: months.length + 1 }, (_, i) => i + 2)), []);
  }
  return { name: String(year), widths: [18, 32, ...months.map(() => 11), 13], grid, freeze: 0 };
}

function linesSheet(data, full) {
  const last = FIRST + data.lines.length - 1;
  const letters = [['G', 'rent'], ['H', 'share'], ['I', 'cost'], ['J', 'net']];
  const grid = [[S('Все операции', 'title')],
    [S('Сумма ниже считает только строки, которые видны после фильтра.', 'note')],
    [S('Итого', 'total'), ...Array.from({ length: 5 }, () => S('', 'total')), ...letters.map(([c, k]) => S(cents(sum(data.lines, (r) => r[k])), 'totalMoney', `SUBTOTAL(109,${c}${FIRST}:${c}${last})`))],
    heads(['Дата', 'Год', 'Месяц', 'Инвестор', 'Машина', 'Вид', 'Аренда, ฿', 'Доля инвестора, ฿', 'Расход, ฿', 'К выплате, ฿', S('Описание', 'headText'), ...(full ? ['Пояснение', 'Откуда', 'Отметка'] : [])])];
  for (const x of data.lines) {
    grid.push([S(x.day, 'day'), S(Number(x.day.slice(0, 4)), 'year'), S(`${x.day.slice(0, 7)}-01`, 'month'), x.person, x.car, x.kind, S(x.rent, 'money'), S(x.share, 'money'), S(x.cost, 'money'), S(x.net, 'money'), S(x.text, 'desc'),
      ...(full ? [x.note, SOURCES[x.src] || '', x.mark ? S(MARKS[x.mark] || x.mark, 'mark') : ''] : [])]);
  }
  return { name: 'Все операции', widths: [12, 8, 11, 18, 32, 19, 13, 20, 13, 14, 46, ...(full ? [50, 16, 13] : [])], grid, freeze: 4, filter: { row: 4, cols: full ? 14 : 11, last } };
}

/** Таблица одной машины по месяцам: на листе инвестора — одна под другой, в файле инвестору — отдельным листом */
function carBlock(data, grid, person, car, style = 'sub') {
  const rows = data.rows.filter((r) => r.person === person && r.car === car);
  grid.push([S(car, style)]);
  const t = grid.length;
  grid.push(heads(['Месяц', ...MONEY_HEADS]));
  const first = grid.length + 1;
  const made = rows.map((r, i) => [S(`${r.month}-01`, 'month'), ...picks(data, [['D', `$A$${t}`], ['C', `$A${first + i}`]], (x) => x.car === car && x.month === r.month)]);
  grid.push(...made, totalRow('Всего', 0, made, first, first + made.length - 1, MONEY_COLS.map((_, i) => i + 1)), []);
}
const CAR_WIDTHS = [14, 13, 20, 14, 11, 22, 12, 13, 14];

function personSheet(data, p) {
  const grid = [[S(`${p.name} · ${p.percent} % от аренды`, 'title')], []];
  for (const car of [...new Set(data.rows.filter((r) => r.person === p.name).map((r) => r.car))].sort((a, b) => a.localeCompare(b, 'ru'))) carBlock(data, grid, p.name, car);
  return { name: p.name, widths: CAR_WIDTHS.map((w, i) => (i ? w : 34)), grid, freeze: 0 };
}

function carSheet(data, car) {
  const mine = data.lines.filter((x) => x.car === car);
  const grid = [];
  carBlock(data, grid, mine[0].person, car, 'title');
  grid.push([S('Операции', 'sub')], heads(['Дата', 'Вид', 'Аренда, ฿', 'Доля, ฿', 'Расход, ฿', S('Описание', 'headText')]));
  for (const x of mine) grid.push([S(x.day, 'day'), x.kind, S(x.rent, 'money'), S(x.share, 'money'), S(x.cost, 'money'), S(x.text, 'desc')]);
  return { name: car, widths: [32, 19, 20, 14, 13, 40, 12, 13, 14], grid, freeze: 0 };
}

/** «Выплаты»: когда и сколько отдали инвестору, начиная с остатка до начала расчёта */
function payoutsSheet(data, full) {
  const grid = [[S('Выплаты инвестору', 'title')], [S('Минус в остатке на начало – столько инвестор был должен компании.', 'note')], [], heads(['Дата', 'Инвестор', 'Выплачено, ฿', S('Как', 'headText'), ...(full ? [S('Примечание', 'headText')] : [])])];
  const first = grid.length + 1;
  const made = data.people.flatMap((p) => p.payouts.map((x) => [S(x.paid_on, 'day'), p.name, S(x.amount, 'money'), S(x.method || '', 'desc'), ...(full ? [S(x.note || '', 'desc')] : [])]));
  grid.push(...made, totalRow('Всего', 1, made, first, first + made.length - 1, [2]), []);
  const opening = data.people.filter((p) => p.opening);
  if (opening.length) grid.push(heads(['До даты', 'Инвестор', 'Остаток, ฿']), ...opening.map((p) => [S(p.start, 'day'), p.name, S(p.opening, 'money')]));
  return { name: 'Выплаты', widths: [14, 20, 15, 38, ...(full ? [40] : [])], grid, freeze: 4 };
}

function loansSheet(data) {
  const grid = [[S('Кредиты и взносы: как записано в кассе', 'title')], [S('Для сверки. Платежи по кредиту вычтены помесячно, колонка «Кредит». Строки ниже второй раз не вычитаются.', 'note')], [], heads(['Дата', 'Инвестор', 'Машина', 'Сумма, ฿', 'Описание', 'Откуда'])];
  const first = grid.length + 1;
  const made = data.loans.map((x) => [S(x.day, 'day'), x.person, x.car, S(x.thb, 'money'), [x.text, x.note].filter(Boolean).join(' · '), SOURCES[x.src] || '']);
  grid.push(...made, totalRow('Всего', 2, made, first, first + made.length - 1, [3]));
  return { name: 'Кредиты в кассе', widths: [12, 18, 32, 13, 56, 16], grid, freeze: 4 };
}

/** «Сверка»: строки, которых в кассе нет в таком виде, и то, что ещё нужно выяснить */
function checkSheet(data) {
  const info = ledgerInfo();
  const grid = [[S('Сверка', 'title')], [S(info ? `Сверено с кассой, рабочей группой и бухгалтером: с ${dmy(info.from)} по ${dmy(info.to)}. Дальше – по записям портала и группы.` : 'Сверенных месяцев нет: всё – по записям портала и группы.', 'note')], []];
  const marked = data.lines.filter((x) => x.mark);
  if (marked.length) {
    grid.push([S('Исправлено и поделено', 'sub')], heads(['Дата', 'Машина', 'Что', 'Сумма, ฿', 'Пояснение']));
    for (const x of marked) grid.push([S(x.day, 'day'), x.car, MARKS[x.mark] || x.mark, S(x.rent ?? -x.cost, 'money'), S(x.note || x.text, 'wrap')]);
    grid.push([]);
  }
  const names = new Set(data.rows.map((r) => canonKey(r.plate)));
  const open = (info?.questions || []).filter((x) => !(x.plates || []).length || x.plates.some((k) => names.has(canonKey(k))));
  if (open.length) {
    grid.push([S('Нужно выяснить', 'sub')], heads(['Дата', 'Машина', 'Как посчитано сейчас', 'Изменит на, ฿', 'Что неясно']));
    for (const x of open) grid.push([x.when || '', S(x.car || '', 'wrap'), S(x.now || '', 'wrap'), S(x.thb ?? null, 'money'), S(x.text || '', 'wrap')]);
  }
  return { name: 'Сверка', widths: [24, 34, 34, 16, 90], grid, freeze: 0 };
}

/** Листы книги. id — один инвестор и файл для него; без id — для владельца и админа, со всеми и со сверкой */
export async function bookSheets({ from, to, id = null }, now = Date.now()) {
  const data = await bookData({ from, to, id }, now);
  const full = !id;
  if (!data.rows.length) return [{ name: 'Итог', widths: [60], freeze: 0, grid: [[S(full ? 'Инвесторы' : 'Отчёт инвестора', 'title')], [S(`С ${dmy(from)} по ${dmy(to)} аренды и расходов по машинам не было.`, 'note')]] }];
  const years = [...new Set(data.rows.map((r) => r.month.slice(0, 4)))].sort();
  const taken = new Set();
  return [
    totalSheet(data, full, full ? 'Инвесторы: расчёт' : `Отчёт инвестора: ${data.people[0].name}`),
    ...years.map((y) => yearSheet(data, y)), monthsSheet(data), linesSheet(data, full),
    ...(full ? data.people.filter((p) => data.rows.some((r) => r.person === p.name)).map((p) => personSheet(data, p)) : [...new Set(data.lines.map((x) => x.car))].map((c) => carSheet(data, c))),
    ...(data.people.some((p) => p.payouts.length) ? [payoutsSheet(data, full)] : []), ...(full && data.loans.length ? [loansSheet(data)] : []), ...(full ? [checkSheet(data)] : [])
  ].map((s) => {
    // Два листа с одним именем Excel не откроет
    let name = tabTitle(s.name);
    for (let i = 2; taken.has(name.toLowerCase()); i += 1) name = `${tabTitle(s.name).slice(0, 28)} ${i}`;
    taken.add(name.toLowerCase());
    return { ...s, name };
  });
}

/* ------------------------------------------------------------------- Excel */

/** «all.2026-01-01.2026-12-31» → { id, from, to }: одним словом — чтобы файл открывался по ссылке на 10 минут (fileLinks.js) */
export function parseBookId(raw, now = Date.now()) {
  const [who, a, b] = String(raw || '').split('.');
  if (!isIso(a) || !isIso(b) || a > b || !(who === 'all' || Number(who) > 0)) throw new HttpError(400, 'bad_request');
  const min = reportStart() || reportPeople().map((p) => startDayOf(p, now)).sort()[0] || a;
  const end = lastDay(dayOf(now).slice(0, 7));
  const from = a < min ? min : a;
  const to = b > end ? end : b;
  if (from > to) throw new HttpError(400, 'bad_period');
  return { id: who === 'all' ? null : Number(who), from, to };
}

export async function investorExcel(staff, req, res, url) {
  needBoss(staff);
  const now = Date.now();
  const { id, from, to } = parseBookId(url.searchParams.get('id'), now);
  const person = id ? reportPeople().find((p) => p.id === id) : null;
  if (id && !person) throw new HttpError(404, 'unknown_investor');
  const body = await writeBook(await bookSheets({ from, to, id }, now), now);
  const period = from.slice(0, 7) === to.slice(0, 7) ? `${to.slice(5, 7)}.${to.slice(0, 4)}` : `${from.slice(5, 7)}.${from.slice(0, 4)}–${to.slice(5, 7)}.${to.slice(0, 4)}`;
  const name = `${person ? `Отчёт инвестора – ${person.name}` : 'Инвесторы'} – ${period}.xlsx`;
  res.writeHead(200, {
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Length': body.length, 'Cache-Control': 'no-store',
    'Content-Disposition': `attachment; filename="investors.xlsx"; filename*=UTF-8''${encodeURIComponent(name)}`
  });
  res.end(body);
}

/* ---------------------------------------------------------- Google-таблица */

const sheetState = () => { try { return JSON.parse(db.getSetting('investors.sheet') || '{}') || {}; } catch { return {}; } };
const saveState = (x) => db.setSetting('investors.sheet', JSON.stringify({ ...sheetState(), ...x }));

/** Для экрана: ссылка, когда обновляли, что не получилось */
export function investorSheetInfo() {
  const s = sheetState();
  return { link: s.id ? `https://docs.google.com/spreadsheets/d/${s.id}/edit` : null, at: s.at || null, error: s.error || null, robot: robotEmail() };
}

/** Подключить таблицу по ссылке или id */
export function setInvestorSheet(input) {
  const s = String(input || '').trim();
  const id = /\/spreadsheets\/d\/([\w-]{20,})/.exec(s)?.[1] || (/^[\w-]{20,}$/.test(s) ? s : null);
  if (!id) throw new HttpError(400, 'bad_link');
  if (id !== sheetState().id) saveState({ id, at: null, error: null });
  return id;
}

const rgb = (hex) => ({ red: parseInt(hex.slice(0, 2), 16) / 255, green: parseInt(hex.slice(2, 4), 16) / 255, blue: parseInt(hex.slice(4, 6), 16) / 255 });
/** В таблице с русскими настройками между аргументами формулы «;», а запятая — дробная часть */
export function localFormula(f, locale) {
  let comma = false;
  try { comma = new Intl.NumberFormat(String(locale || 'en_US').replace('_', '-')).format(1.5).includes(','); } catch { /* незнакомая локаль — как в Америке */ }
  return `=${comma ? f.replace(/'[^']*'|"[^"]*"|,/g, (x) => (x === ',' ? ';' : x)) : f}`;
}

function googleCell(raw, locale) {
  if (raw === null || raw === undefined || raw === '') return {};
  const c = typeof raw === 'object' ? raw : { v: raw };
  const x = CELL_STYLES[c.s] || {};
  const v = cellValue(c);
  const value = c.f ? { formulaValue: localFormula(c.f, locale) } : typeof v === 'number' ? { numberValue: v } : v ? { stringValue: String(v) } : null;
  const isDate = ['day', 'month', 'headMonth'].includes(c.s);
  const format = {
    ...(x.bold || x.size || x.color ? { textFormat: { ...(x.bold ? { bold: true } : {}), ...(x.size ? { fontSize: x.size } : {}), ...(x.color ? { foregroundColor: rgb(x.color) } : {}) } } : {}),
    ...(x.fill ? { backgroundColor: rgb(x.fill) } : {}),
    ...(x.fmt ? { numberFormat: { type: isDate ? 'DATE' : x.fmt.includes('%') ? 'PERCENT' : 'NUMBER', pattern: x.fmt } } : {}),
    verticalAlignment: 'TOP', ...(x.wrap ? { wrapStrategy: 'WRAP' } : {}), ...(x.align ? { horizontalAlignment: x.align.toUpperCase() } : {})
  };
  return { ...(value ? { userEnteredValue: value } : {}), userEnteredFormat: format };
}

/** Записать книгу в таблицу: свои вкладки создать или переписать, лишние свои убрать; чужие вкладки не трогаем */
export async function writeInvestorSheet(now = Date.now()) {
  const { id, tabs: mine = [] } = sheetState();
  if (!id) return { status: 'off' };
  const min = reportStart() || reportPeople().map((p) => startDayOf(p, now)).sort()[0];
  if (!min) return { status: 'empty' };
  const sheets = await bookSheets({ from: min, to: lastDay(dayOf(now).slice(0, 7)) }, now);
  const meta = await sheetsCall(id, 'GET', '?fields=properties.locale,sheets.properties(sheetId,title,index)');
  const locale = meta.properties?.locale;
  const have = new Map((meta.sheets || []).map((s) => [s.properties.title, s.properties.sheetId]));
  const missing = sheets.filter((s) => !have.has(s.name));
  if (missing.length) {
    const res = await sheetsCall(id, 'POST', ':batchUpdate', { requests: missing.map((s) => ({ addSheet: { properties: { title: s.name } } })) });
    for (const r of res.replies || []) if (r.addSheet) have.set(r.addSheet.properties.title, r.addSheet.properties.sheetId);
  }
  const requests = [];
  sheets.forEach((s, index) => {
    const sheetId = have.get(s.name);
    const rows = s.grid.length + 20;
    const columns = Math.max(s.widths.length, 6);
    requests.push(
      { clearBasicFilter: { sheetId } },
      { updateSheetProperties: { properties: { sheetId, index, gridProperties: { rowCount: rows, columnCount: columns, frozenRowCount: s.freeze || 0, hideGridlines: true } }, fields: 'index,gridProperties(rowCount,columnCount,frozenRowCount,hideGridlines)' } },
      { updateCells: { range: { sheetId }, fields: 'userEnteredValue,userEnteredFormat' } },
      { updateCells: { start: { sheetId, rowIndex: 0, columnIndex: 0 }, rows: s.grid.map((r) => ({ values: (r || []).map((c) => googleCell(c, locale)) })), fields: 'userEnteredValue,userEnteredFormat' } },
      ...s.widths.map((w, i) => ({ updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: i, endIndex: i + 1 }, properties: { pixelSize: Math.round(w * 7.5) }, fields: 'pixelSize' } })),
      ...(s.filter ? [{ setBasicFilter: { filter: { range: { sheetId, startRowIndex: s.filter.row - 1, endRowIndex: s.filter.last, startColumnIndex: 0, endColumnIndex: s.filter.cols } } } }] : [])
    );
  });
  // Инвестора убрали или год ушёл из периода — вкладка, которую создали мы, больше не нужна
  const names = sheets.map((s) => s.name);
  for (const t of mine) if (!names.includes(t) && have.has(t)) requests.push({ deleteSheet: { sheetId: have.get(t) } });
  await sheetsCall(id, 'POST', ':batchUpdate', { requests });
  saveState({ tabs: names, at: new Date(now).toISOString(), error: null });
  return { status: 'ok', tabs: names.length };
}

const codeOf = (err) => (err instanceof SheetsError ? { 0: 'no_robot', 403: 'no_access', 404: 'not_found' }[err.status] || 'failed' : 'failed');
let running = null;
/** Обновить таблицу; два нажатия подряд — одна запись. Ошибка — в состоянии и в ответе, без падения */
export function refreshInvestorSheet(now = Date.now()) {
  running ||= writeInvestorSheet(now).catch((err) => {
    saveState({ error: codeOf(err) });
    console.error(`Investors → Google failed: ${err.message}`);
    return { status: 'error', error: codeOf(err) };
  }).finally(() => { running = null; });
  return running;
}

export async function investorSheetRoute(staff, req, res) {
  needBoss(staff);
  const body = await readJson(req).catch(() => ({}));
  if (body?.link) setInvestorSheet(body.link);
  const r = await refreshInvestorSheet();
  sendJson(res, 200, { ok: r.status === 'ok', error: r.error || (r.status === 'off' ? 'no_sheet' : null), sheet: investorSheetInfo() });
}

/** Раз в сутки (и сразу после подключения) таблица обновляется сама; не получилось — следующая попытка через 3 часа */
export function startInvestorSheet() {
  const run = () => { const s = sheetState(); if (s.id && robotEmail() && (!s.at || Date.now() - Date.parse(s.at) > 23 * 3600000)) refreshInvestorSheet(); };
  setTimeout(run, 4 * 60 * 1000).unref();
  setInterval(run, 3 * 3600000).unref();
}
