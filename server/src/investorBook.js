/**
 * ============================================================================
 * Отчёт инвесторов книгой: Excel и Google-таблица (решение владельца 29.12)
 * ============================================================================
 * Одни и те же листы для обоих: «Итог», листы инвесторов или машин, листы по годам (машины × месяцы), «По месяцам» и
 * «Все операции» с фильтром.
 *   владельцу и админу: лист на каждого инвестора — сверху всё вместе, ниже каждая машина; «Сравнение с бухгалтером»,
 *     «Кредиты в кассе», «Сверка» (что исправлено, поделено, спорно) — всё, что инвестору не показываем;
 *   одному инвестору: лист на каждую его машину; ни других инвесторов, ни допов, ни наших расходов, ни имён клиентов.
 * Любая сумма раскрывается: в примечании — из чего она сложилась, по нажатию — её строки в «Все операции». Поэтому
 * операции стоят по порядку «инвестор — машина — статья — дата»: строки одной суммы идут подряд (detail()).
 * В примечаниях — только дата, сумма и за что: имён клиентов и пометок для владельца там нет, лист можно показать инвестору.
 * Цифры — из investor.js (carPart): те же, что на экране «Финансы» → «📈 Инвесторы». Итоги — формулами, поэтому фильтр
 * в Excel и правка строки сразу видны в сумме.
 *
 * Никому ничего не отправляем: файл скачивает и передаёт сам владелец. Google-таблицы — на аккаунте владельца, робот
 * портала в них редактор: общая (для нас) и своя у каждого инвестора — отдельный файл, те же листы, что в его Excel.
 * Обновляются кнопкой и раз в сутки. Ссылки — в настройках investors.sheet и investors.sheet.<номер>, в коде их нет.
 * Один файл не бывает и общим, и чьим-то (setInvestorSheet): иначе инвестор увидел бы всех.
 *
 *   GET  /api/staff/finance/investors/excel?id=<all или номер инвестора>.<с>.<по>
 *   POST /api/staff/finance/investors/sheet  { link?, id? }  — обновить все таблицы (link — подключить: id инвестора, без id — общую)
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
import { investorAccount, reportPeople, termsOf, carPart, exitsOf, monthsBetween, lastDay, needBoss, startDayOf, payoutsOf, payoutOrigin } from './investor.js';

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
const ORIGINS = { acc: 'Отчёт бухгалтера', own: 'Список владельца', group: 'Рабочая группа' };
const sourceOf = (x) => ORIGINS[x.origin] || SOURCES[x.src] || '';
// Порядок статей в «Все операции» — как колонки в таблицах
const GROUPS = ['rent', 'insurance', 'tax', 'repair', 'loan', 'sale'];
const isCost = (x) => x.group !== 'rent' && x.group !== 'sale';
const groupOf = (cat) => (['insurance', 'tax', 'loan'].includes(cat) ? cat : 'repair');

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
    // Выкупили машину: цена — отдельной колонкой, поверх доли и расходов
    const exit = term.exit;
    const sale = exit && exit.day >= a && exit.day <= b ? exit.thb : 0;
    if (x.rents.length || x.mine.length || sale) rows.push({ person: p.name, month, car, plate: term.plate, percent: term.percent, rent: x.rent, share: x.share, insurance, tax, repair, loan, costs: cents(x.costs), sale, amount: cents(x.amount + sale), zeroed: x.amount !== x.net });
    const base = { person: p.name, car, plate: term.plate, month, percent: term.percent };
    const spans = await calendars({ id: term.vehicleId, plate: term.plate });
    if (sale) lines.push({ ...base, group: 'sale', day: exit.day, kind: 'Выкуп машины', rent: null, share: null, cost: null, net: sale, text: `Компания выкупила машину. Аренда инвестора – по ${dmy(exit.rent_to)}, его расходы – по ${dmy(exit.costs_to)}`, note: '', mark: '', src: '', origin: '' });
    for (const r of x.rents) {
      const when = rentalOf(r, spans);
      const dates = when.from ? `, ${dm(when.from)}${when.to ? `–${dm(when.to)}` : ''}` : '';
      const text = r.swap ? `${r.thb < 0 ? 'Пересадка клиента на другую машину' : 'Клиент пересел с другой машины'}: ${r.swap.days} из ${r.swap.all} дн.` : r.src === 'ledger' && r.text ? r.text : `${r.thb < 0 ? 'Возврат за аренду' : 'Аренда'}${dates}`;
      lines.push({ ...base, group: 'rent', day: r.day, kind: r.swap ? 'Пересадка' : r.thb < 0 ? 'Возврат аренды' : 'Аренда', rent: r.thb, share: cents((r.thb * term.percent) / 100), cost: null, net: cents((r.thb * term.percent) / 100), text, note: r.note || '', mark: r.mark || '', src: r.src, origin: r.origin, was: r.was });
    }
    for (const c of x.mine) {
      const thb = cents(c.thb - c.covered);
      if (!thb) continue;
      // Текст расхода после сверки пишут люди, в нём бывает имя клиента, — инвестору только статья
      lines.push({ ...base, group: groupOf(c.cat), day: c.day, kind: kindOf(c.cat), rent: null, share: null, cost: thb, net: -thb, text: (c.src === 'ledger' || c.bank) && c.text ? c.text : kindOf(c.cat), note: c.note || (c.src === 'ledger' ? '' : c.text || ''), mark: c.mark || '', src: c.src, origin: c.origin, was: c.was, monthly: c.monthly });
    }
    for (const c of moneyEvents(term.plate).costs) if (c.payer === 'capital' && c.day >= a && c.day <= b) loans.push({ ...base, day: c.day, thb: c.thb, text: c.text || '', note: c.note || '', src: c.src, origin: c.origin });
  }
  // Что стоит в сверке после выкупа: в расчёт не входит, в сравнении с бухгалтером видно, почему
  const after = [];
  for (const p of people) {
    for (const [key, x] of exitsOf(p.id)) {
      const { income, costs } = moneyEvents(key);
      const late = (e, last) => e.src === 'ledger' && e.day > last && e.day >= from && e.day <= to;
      for (const e of income) if (e.type === 'rent' && late(e, x.rent_to)) after.push({ person: p.name, car: labels.get(key), day: e.day, kind: 'Аренда', what: e.text || 'Аренда', origin: e.origin, acc: e.was ?? e.thb, last: x.rent_to });
      for (const e of costs) if (e.payer === 'investor' && late(e, x.costs_to)) after.push({ person: p.name, car: labels.get(key), day: e.day, kind: kindOf(e.cat), what: e.text || kindOf(e.cat), origin: e.origin, acc: e.was ?? cents(e.thb - e.covered), last: x.costs_to });
    }
  }
  const order = new Map(people.map((p, i) => [p.name, i]));
  lines.sort((x, y) => order.get(x.person) - order.get(y.person) || x.car.localeCompare(y.car, 'ru') || GROUPS.indexOf(x.group) - GROUPS.indexOf(y.group) || x.day.localeCompare(y.day));
  loans.sort((x, y) => x.day.localeCompare(y.day));
  return {
    from, to, now, people: people.map((p) => ({
      id: p.id, name: p.name, percent: p.investorPercent, start: startDayOf(p, now), debtFrom: investorAccount(p, now).debtFrom || startDayOf(p, now),
      // Остаток взаиморасчётов до начала — только в книге, которая начинается с первого дня расчёта
      opening: from <= startDayOf(p, now) ? Number(p.investorOpening) || 0 : 0,
      payouts: payoutsOf(p.id).filter((x) => x.paid_on >= from && x.paid_on <= to).sort((x, y) => x.paid_on.localeCompare(y.paid_on)),
      paid: cents(sum(payoutsOf(p.id).filter((x) => x.paid_on >= from && x.paid_on <= to), (x) => x.amount))
    })), rows, lines, loans, after: after.filter((x) => x.car), cols: moneyCols(rows)
  };
}

/* ------------------------------------------------------------------- Листы */

const S = (v, s, f) => ({ v, s, ...(f ? { f } : {}) });
const heads = (list) => list.map((t) => (typeof t === 'object' ? t : S(t, /[฿%]$/.test(t) ? 'headNum' : 'head')));
const M = 'По месяцам';
const FIRST = 5; // первая строка данных на листах с фильтром
// Колонки с деньгами: поле → шапка и ширина. «Выкуп машины» — только в книге, где машину выкупили
const MONEY = [['rent', 'Аренда, ฿', 13], ['share', 'Доля инвестора, ฿', 20], ['insurance', 'Страховка, ฿', 14], ['tax', 'Налог, ฿', 11], ['repair', 'Ремонт и запчасти, ฿', 22], ['loan', 'Кредит, ฿', 13],
  ['costs', 'Расходы, ฿', 14], ['sale', 'Выкуп машины, ฿', 18], ['amount', 'К выплате, ฿', 14]];
/** Колонки денег этой книги: letter — буква на листе «По месяцам», там они начинаются с F */
const moneyCols = (rows) => MONEY.filter(([key]) => key !== 'sale' || rows.some((x) => x.sale)).map(([key, head, width], i) => ({ key, head, width, letter: col(5 + i) }));
const headsOf = (data) => data.cols.map((c) => c.head);
const letterOf = (data, key) => data.cols.find((c) => c.key === key)?.letter;
const HINT = 'Наведите на сумму – увидите, из чего она сложилась. Нажмите на синюю – откроются её строки.';

/* ------------------------------------------- Расшифровка: что стоит за суммой */

const OPS = 'ops'; // лист «Все операции»
const LINKED = { text: 'textLink', money: 'moneyLink', totalMoney: 'totalMoneyLink' };
const MAX_NOTE = 20;
const money = (n) => cents(n).toLocaleString('ru-RU');
const valueOf = (x) => x.cost ?? x.rent ?? x.net;

/** Дата операции в ячейке; известен только месяц — месяц и год */
const dayCell = (x) => S(x.day, x.monthly ? 'month' : 'day');
const whenOf = (x) => (x.monthly ? dmy(x.day).slice(3) : dmy(x.day));

/** Текст примечания: каждая операция — дата, сумма и за что; длинный список по нескольким машинам — итогом на машину */
function noteOf(list) {
  const cars = [...new Set(list.map((x) => x.car))];
  if (cars.length > 1 && list.length > MAX_NOTE) return cars.map((car) => `${car} – ${money(sum(list.filter((x) => x.car === car), valueOf))} ฿`).join('\n');
  const shown = list.length > MAX_NOTE ? new Set([...list].sort((a, b) => Math.abs(valueOf(b)) - Math.abs(valueOf(a))).slice(0, MAX_NOTE)) : new Set(list);
  const rest = list.filter((x) => !shown.has(x));
  return [...list.filter((x) => shown.has(x)).sort((a, b) => a.day.localeCompare(b.day)).map((x) => `${whenOf(x)} – ${money(valueOf(x))} ฿ – ${x.text || x.kind}${cars.length > 1 ? ` – ${x.car}` : ''}`),
    ...(rest.length ? [`…и ещё ${rest.length} на ${money(sum(rest, valueOf))} ฿`] : [])].join('\n');
}

/**
 * Из каких операций сложилась сумма: { note, to }. keep — какие строки в неё входят. place — где лежат строки (лист,
 * первая строка, последняя колонка). Строки идут подряд — открываем ровно их, и в сумме они дают ячейку (exact); расходы одного месяца по разным
 * статьям лежат не подряд — открываем все расходы машины; по нескольким машинам сразу — только примечание.
 */
function detail(data, keep, place = data.place) {
  const at = [];
  place.lines.forEach((x, i) => { if (keep(x)) at.push(i); });
  if (!at.length) return null;
  const list = at.map((i) => place.lines[i]);
  let [a, b] = [at[0], at[at.length - 1]];
  const exact = b - a === at.length - 1;
  if (!exact) {
    const { person, car } = list[0];
    if (list.some((x) => x.car !== car)) return { note: noteOf(list), to: null };
    const costs = list.every(isCost);
    const wide = place.lines.map((x, i) => (x.person === person && x.car === car && (!costs || isCost(x)) ? i : -1)).filter((i) => i >= 0);
    [a, b] = [wide[0], wide[wide.length - 1]];
  }
  return { note: noteOf(list), to: { key: place.key, ref: `A${place.row + a}:${place.last}${place.row + b}`, exact } };
}
const open = (cell, d) => (d && cell.v ? { ...cell, note: d.note, ...(d.to ? { s: LINKED[cell.s] || cell.s, to: d.to } : {}) } : cell);
/** Какие операции входят в колонку денег; у доли и «к выплате» своих операций нет */
const inColumn = (key) => (['share', 'amount'].includes(key) ? null : (x) => (key === 'costs' ? isCost(x) : x.group === key));
const openColumn = (data, cell, key, keep, place) => { const own = inColumn(key); return own ? open(cell, detail(data, (x) => own(x) && keep(x), place)) : cell; };
const goTo = (text, key, anchor) => ({ v: text, s: 'textLink', to: { key, anchor } });

/* ------------------------------------------------ Выплаты: что стоит за «Выплачено» */

const PAID = 'Выплаты';
const paidLines = (data, person = null) => data.people.filter((p) => !person || p.name === person).flatMap((p) => p.payouts.map((x) => ({ p, x })));
/** Откуда выплата — словами, для владельца и админа */
const ORIGIN = { expense: 'Расход портала', cashbook: 'Касса Автопроката', accountant: 'Таблица бухгалтера', fin: 'Финансовая группа', group: 'Рабочая группа', hand: 'Кнопка «Записать выплату»', check: 'Список владельца, сверка' };
export const originText = (list) => list.map((o) => [`${ORIGIN[o.kind]}${o.id ? ` №${o.id}` : ''}${o.day ? ` ${o.kind === 'accountant' ? 'за ' : ''}${dmy(o.day)}` : ''}${o.by ? ` (${o.by})` : ''}`, o.text].filter(Boolean).join(': ')).join('; ');
/** Сумма выплат инвестора (или всех): в примечании — каждая выплата, по нажатию — ровно эти строки листа «Выплаты» */
function openPaid(data, full, cell, person = null) {
  const list = paidLines(data, person);
  if (!list.length) return cell;
  const a = FIRST + paidLines(data).findIndex((r) => r.x === list[0].x);
  const many = new Set(list.map((r) => r.p.name)).size > 1;
  const shown = list.slice(-MAX_NOTE);
  const rest = list.slice(0, -MAX_NOTE);
  const note = [...(rest.length ? [`Раньше ещё ${rest.length} на ${money(sum(rest, (r) => r.x.amount))} ฿`] : []),
    ...shown.map(({ p, x }) => [dmy(x.paid_on), `${money(x.amount)} ฿`, x.method, full ? x.note : '', many ? p.name : ''].filter(Boolean).join(' – '))].join('\n');
  return open(cell, { note, to: { key: 'payouts', ref: `A${a}:${full ? 'F' : 'D'}${a + list.length - 1}`, exact: true } });
}
/** Сколько выплачено: формула по листу «Выплаты», условие — ячейка с именем инвестора */
function paidSum(data, person, ref, sign = 1) {
  const n = paidLines(data).length;
  const own = data.people.find((p) => p.name === person).paid;
  const range = (c) => `'${PAID}'!$${c}$${FIRST}:$${c}$${FIRST + n - 1}`;
  return S(own ? sign * own : 0, 'money', n ? `${sign < 0 ? '-' : ''}SUMIFS(${range('C')},${range('B')},${ref})` : undefined);
}
const openingNote = (p) => `До ${dmy(p.start)}. ${p.opening < 0 ? 'Минус – столько инвестор был должен компании.' : 'Столько компания была должна инвестору.'}`;
const leftNote = (amount, p) => `К выплате ${money(amount)} ฿${p.opening ? `, остаток на начало ${money(p.opening)} ฿` : ''}${p.paid ? `, выплачено ${money(p.paid)} ฿` : ''}.${amount + p.opening - p.paid < 0 ? ' Минус – столько инвестор должен компании.' : ''}`;

/** Лист «По месяцам»: строка — машина за месяц; над шапкой — сумма того, что оставил фильтр */
function monthsSheet(data) {
  const last = FIRST + data.rows.length - 1;
  const grid = [[S('По месяцам', 'title')],
    [S('Сумма ниже считает только строки, которые видны после фильтра.', 'note')],
    [S('Итого', 'total'), S('', 'total'), S('', 'total'), S('', 'total'), S('', 'total'), ...data.cols.map(({ letter: c, key: k }) => S(cents(sum(data.rows, (r) => r[k])), 'totalMoney', `SUBTOTAL(109,${c}${FIRST}:${c}${last})`))],
    heads(['Инвестор', 'Год', 'Месяц', 'Машина', 'Доля, %', ...headsOf(data)])];
  const saleCol = letterOf(data, 'sale');
  data.rows.forEach((r, i) => {
    const n = FIRST + i;
    const own = (key, f) => openColumn(data, S(r[key], 'money', f), key, (x) => x.person === r.person && x.car === r.car && x.month === r.month);
    grid.push([r.person, S(Number(r.month.slice(0, 4)), 'year'), S(`${r.month}-01`, 'month'), r.car, S(r.percent / 100, 'pct'), own('rent'), S(r.share, 'money', `ROUND(F${n}*E${n},2)`),
      own('insurance'), own('tax'), own('repair'), own('loan'), own('costs', `SUM(H${n}:K${n})`), ...(saleCol ? [own('sale')] : []),
      // Минус месяца обнуляется по условию — тогда это не формула, а решение
      r.zeroed ? S(r.amount, 'money') : S(r.amount, 'money', `G${n}-L${n}${saleCol ? `+${saleCol}${n}` : ''}`)]);
  });
  return { name: M, widths: [18, 8, 11, 32, 10, ...data.cols.map((c) => c.width)], grid, freeze: 4, filter: { row: 4, cols: 5 + data.cols.length, last } };
}

/** Сумма из «По месяцам» по условиям: conds — [[буква колонки, ячейка с условием]], keep — те же условия для готового значения */
function pick(data, letter, conds, keep) {
  const last = FIRST + data.rows.length - 1;
  const range = (c) => `'${M}'!$${c}$${FIRST}:$${c}$${last}`;
  const { key } = data.cols.find((c) => c.letter === letter);
  return { v: cents(sum(data.rows.filter(keep), (r) => r[key])), f: `SUMIFS(${range(letter)},${conds.map(([c, ref]) => `${range(c)},${ref}`).join(',')})` };
}
const picks = (data, conds, keep, place) => data.cols.map(({ letter, key }) => { const x = pick(data, letter, conds, keep); return openColumn(data, S(x.v, 'money', x.f), key, keep, place); });

/** Строка «Всего» под таблицей: суммы колонок letters (номера с 0) по строкам first…n; explain(номер по порядку, ячейка) — расшифровка */
const totalRow = (title, blanks, rows, first, n, letters, explain = (i, cell) => cell) => [S(title, 'total'), ...Array.from({ length: blanks }, () => S('', 'total')),
  ...letters.map((k, i) => { const c = col(k); return explain(i, S(cents(sum(rows, (r) => cellValue(r[k] || {}))), 'totalMoney', `SUM(${c}${first}:${c}${n})`)); })];
/** Расшифровка для «Всего» под колонками денег */
const explainMoney = (data, keep, place) => (i, cell) => (i < data.cols.length ? openColumn(data, cell, data.cols[i].key, keep, place) : cell);

function totalSheet(data, full, title) {
  const nMoney = data.cols.length;
  const grid = [[S(title, 'title')], [S(`Период: с ${dmy(data.from)} по ${dmy(data.to)}. Все суммы в батах. ${HINT}`, 'note')], []];
  const carAt = (person, car) => (full ? goTo(car, `person:${person}`, car) : goTo(car, `car:${car}`));
  const table = (name, head, rows, makeRow, blanks, extra = 0, explainMore = (i, cell) => cell) => {
    grid.push([S(name, 'sub')], heads(head));
    const first = grid.length + 1;
    const made = rows.map((r, i) => makeRow(r, first + i));
    grid.push(...made);
    if (made.length > 1) grid.push(totalRow('Всего', blanks, made, first, first + made.length - 1, Array.from({ length: nMoney + extra }, (_, i) => i + blanks + 1), (i, cell) => (i < nMoney ? explainMoney(data, () => true)(i, cell) : explainMore(i - nMoney, cell))));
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
  table(full ? 'По инвесторам' : 'Итог', ['Инвестор', 'Доля, %', ...headsOf(data), ...more], data.people, (p, n) => {
    const m = picks(data, [['A', `$A${n}`]], (r) => r.person === p.name);
    const given = openPaid(data, full, paidSum(data, p.name, `$A${n}`), p.name);
    const amount = m[nMoney - 1].v;
    const [a, b, c] = [1, 2, 3].map((i) => col(nMoney + i));
    return [full ? goTo(p.name, `person:${p.name}`) : p.name, S(p.percent / 100, 'pct'), ...m, ...(!more.length ? [] : whole
      ? [p.opening ? { ...S(p.opening, 'money'), note: openingNote(p) } : S(0, 'money'), given, { ...S(cents(amount + p.opening - p.paid), 'money', `${a}${n}+${b}${n}-${c}${n}`), note: leftNote(amount, p) }] : [given])];
  }, 1, more.length, (i, cell) => (more[i] === 'Выплачено, ฿' ? openPaid(data, full, cell) : cell));
  table('По годам', ['Инвестор', 'Год', ...headsOf(data)], personYears, ({ p, y }, n) => [p.name, S(Number(y), 'year'), ...picks(data, [['A', `$A${n}`], ['B', `$B${n}`]], (r) => r.person === p.name && r.month.startsWith(y))], 1);
  table('По машинам', ['Инвестор', 'Машина', ...headsOf(data)], cars, (c, n) => [c.person, carAt(c.person, c.car), ...picks(data, [['A', `$A${n}`], ['D', `$B${n}`]], (r) => r.person === c.person && r.car === c.car)], 1);
  const notes = [`К выплате = доля от аренды минус страховка, налоги, ремонт, запчасти и химчистка${data.rows.some((r) => r.loan) ? ', платежи по кредиту за машину и банковские расходы по нему' : ''}${letterOf(data, 'sale') ? ', плюс цена машины, которую компания выкупила' : ''}.`, 'Аренда стоит в том месяце, когда за неё заплатили, расход – в месяце оплаты.'];
  for (const p of data.people) if (p.opening) notes.push(`${full ? `${p.name}: о` : 'О'}статок на начало ${Math.abs(p.opening).toLocaleString('ru-RU')} ฿ – ${p.opening < 0 ? 'столько инвестор был должен компании' : 'столько компания была должна инвестору'} до ${dmy(p.start)}.`);
  if (data.lines.some((x) => x.monthly && x.group === 'loan')) notes.push('Платежи по кредиту стоят помесячно, без числа: известны сумма в месяц и с какого месяца её платят, а точный день – нет.');
  if (full) {
    notes.push('Допы (доставка, шлемы, кресла) и залоги в расчёт не входят. Мойка, топливо, такси и переработки – расходы компании.');
    if (data.loans.length) notes.push('Платежи по кредиту вычтены помесячно, по плану. Как их записали в кассе – лист «Кредиты в кассе»: он для сверки и в расчёт не входит.');
    for (const p of data.people) if (p.debtFrom > data.from) notes.push(`${p.name}: долг в балансе компании – с ${dmy(p.debtFrom)}, раньше – только расчёт.`);
  }
  if (whole && data.people.some((p) => cents(sum(data.rows.filter((r) => r.person === p.name), (r) => r.amount) + p.opening - p.paid) < 0)) notes.push('Минус в «Осталось» – столько инвестор должен компании.');
  grid.push([S('Как посчитано', 'sub')], ...notes.map((t) => [S(t, 'note')]));
  return { name: 'Итог', widths: [20, 32, ...data.cols.map((x) => (x.key === 'amount' ? 21 : x.width)), 14, 14, 14], grid, freeze: 0 };
}

/** «К выплате»: своих операций нет — показываем, как получилось: доля минус расходы */
function openAmount(data, cell, keep) {
  const rows = data.rows.filter(keep);
  const d = detail(data, keep);
  if (!d) return cell;
  const costs = [['insurance', 'Страховка'], ['tax', 'Налог'], ['repair', 'Ремонт и запчасти'], ['loan', 'Кредит']].map(([k, t]) => [t, sum(rows, (r) => r[k])]).filter(([, v]) => v);
  const note = [`Доля от аренды: ${money(sum(rows, (r) => r.share))} ฿`, ...costs.map(([t, v]) => `${t}: −${money(v)} ฿`), ...(sum(rows, (r) => r.sale) ? [`Выкуп машины: +${money(sum(rows, (r) => r.sale))} ฿`] : []), ...(rows.some((r) => r.zeroed) ? ['Минус месяца обнулён по условиям'] : [])].join('\n');
  // Сумма строк тут — не «к выплате»: из аренды идёт только доля
  return open(cell, { note, to: d.to && { ...d.to, exact: false } });
}

/** Лист года: машины — строками, месяцы — колонками; к выплате, аренда, расходы */
function yearSheet(data, year) {
  const months = monthsBetween(data.from > `${year}-01-01` ? data.from : `${year}-01-01`, data.to < `${year}-12-31` ? data.to : `${year}-12-31`);
  const cars = [...new Map(data.rows.filter((r) => r.month.startsWith(year)).map((r) => [`${r.person}|${r.car}`, r])).values()]
    .sort((a, b) => data.people.findIndex((p) => p.name === a.person) - data.people.findIndex((p) => p.name === b.person));
  const grid = [[S(`${year} год`, 'title')], [S(`Все суммы в батах. 0 – в этом месяце аренды и расходов не было. ${HINT}`, 'note')], []];
  for (const [title, key] of [['К выплате', 'amount'], ['Аренда', 'rent'], ['Расходы инвестора', 'costs']]) {
    const letter = letterOf(data, key);
    grid.push([S(title, 'sub')]);
    const why = (cell, keep) => (key === 'amount' ? openAmount(data, cell, keep) : openColumn(data, cell, key, keep));
    const h = grid.length + 1;
    grid.push([S('Инвестор', 'head'), S('Машина', 'head'), ...months.map((m) => S(`${m}-01`, 'headMonth')), S('Всего', 'headNum')]);
    const first = h + 1;
    const made = cars.map((c, i) => {
      const n = first + i;
      const cells = months.map((m, k) => { const x = pick(data, letter, [['A', `$A${n}`], ['D', `$B${n}`], ['C', `${col(k + 2)}$${h}`]], (r) => r.person === c.person && r.car === c.car && r.month === m); return why(S(x.v, 'money', x.f), (r) => r.person === c.person && r.car === c.car && r.month === m); });
      return [c.person, c.car, ...cells, why(S(cents(sum(cells, (x) => x.v)), 'totalMoney', `SUM(C${n}:${col(months.length + 1)}${n})`), (r) => r.person === c.person && r.car === c.car && r.month.startsWith(year))];
    });
    grid.push(...made, totalRow('Всего', 1, made, first, first + made.length - 1, Array.from({ length: months.length + 1 }, (_, i) => i + 2), (i, cell) => why(cell, (r) => (i < months.length ? r.month === months[i] : r.month.startsWith(year)))), []);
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
    grid.push([dayCell(x), S(Number(x.day.slice(0, 4)), 'year'), S(`${x.day.slice(0, 7)}-01`, 'month'), x.person, x.car, x.kind, S(x.rent, 'money'), S(x.share, 'money'), S(x.cost, 'money'), S(x.net, 'money'), S(x.text, 'desc'),
      ...(full ? [x.note, sourceOf(x), x.mark ? S(MARKS[x.mark] || x.mark, 'mark') : ''] : [])]);
  }
  return { key: OPS, name: 'Все операции', widths: [12, 8, 11, 18, 32, 19, 13, 20, 13, 14, 46, ...(full ? [50, 16, 13] : [])], grid, freeze: 4, filter: { row: 4, cols: full ? 14 : 11, last } };
}

/** Таблица одной машины по месяцам: на листе инвестора — одна под другой (имя инвестора — в A1), в файле инвестору — отдельным листом */
function carBlock(data, grid, person, car, { style = 'sub', shared = true, place } = {}) {
  const rows = data.rows.filter((r) => r.person === person && r.car === car);
  grid.push([S(car, style)]);
  const t = grid.length;
  grid.push(heads(['Месяц', ...headsOf(data)]));
  const first = grid.length + 1;
  const made = rows.map((r, i) => [S(`${r.month}-01`, 'month'), ...picks(data, [...(shared ? [['A', '$A$1']] : []), ['D', `$A$${t}`], ['C', `$A${first + i}`]], (x) => x.person === person && x.car === car && x.month === r.month, place)]);
  grid.push(...made, totalRow('Всего', 0, made, first, first + made.length - 1, data.cols.map((_, i) => i + 1), explainMoney(data, (x) => x.person === person && x.car === car, place)), []);
}

/** Лист инвестора: сверху всё вместе — по машинам, сколько осталось отдать, по месяцам; ниже — каждая машина */
function personSheet(data, p) {
  const key = `person:${p.name}`;
  const mine = (r) => r.person === p.name;
  const rows = data.rows.filter(mine);
  const cars = [...new Set(rows.map((r) => r.car))].sort((a, b) => a.localeCompare(b, 'ru'));
  const letters = data.cols.map((_, i) => i + 1);
  const grid = [[S(p.name, 'title'), S(`${p.percent} % от аренды`, 'note')], [S(`${HINT} Нажмите на машину – перейдёте к её месяцам.`, 'note')], [], [S('Все машины', 'sub')], heads(['Машина', ...headsOf(data)])];
  let first = grid.length + 1;
  let made = cars.map((car, i) => [goTo(car, key, car), ...picks(data, [['A', '$A$1'], ['D', `$A${first + i}`]], (r) => mine(r) && r.car === car)]);
  grid.push(...made, totalRow('Всего', 0, made, first, first + made.length - 1, letters, explainMoney(data, mine)));
  // «Осталось» — только за весь расчёт: выплата в одном месяце бывает за прошлые
  if (data.from <= p.start && (p.paid || p.opening)) {
    const n = grid.length;
    const amount = cents(sum(rows, (r) => r.amount));
    const line = (title, cell, s = 'text') => [S(title, s), ...Array.from({ length: data.cols.length - 1 }, () => S('', s)), cell];
    grid.push(
      line('Остаток на начало', { ...S(p.opening, 'money'), note: openingNote(p) }),
      line('Выплачено', openPaid(data, true, paidSum(data, p.name, '$A$1', -1), p.name)),
      line('Осталось', { ...S(cents(amount + p.opening - p.paid), 'totalMoney', `SUM(${col(data.cols.length)}${n}:${col(data.cols.length)}${n + 2})`), note: leftNote(amount, p) }, 'total')
    );
  }
  grid.push([]);
  if (cars.length > 1) {
    grid.push([S('Все машины по месяцам', 'sub')], heads(['Месяц', ...headsOf(data)]));
    first = grid.length + 1;
    made = [...new Set(rows.map((r) => r.month))].sort().map((m, i) => [S(`${m}-01`, 'month'), ...picks(data, [['A', '$A$1'], ['C', `$A${first + i}`]], (r) => mine(r) && r.month === m)]);
    grid.push(...made, totalRow('Всего', 0, made, first, first + made.length - 1, letters, explainMoney(data, mine)), []);
  }
  const anchors = new Map();
  for (const car of cars) {
    anchors.set(car, grid.length + 1);
    carBlock(data, grid, p.name, car);
  }
  return { key, name: p.name, widths: [34, ...data.cols.map((c) => c.width)], grid, freeze: 0, anchors };
}

function carSheet(data, car) {
  const lines = data.lines.filter((x) => x.car === car);
  const months = data.rows.filter((r) => r.person === lines[0].person && r.car === car).length;
  const grid = [];
  // Операции — на этом же листе, под таблицей: название, шапка, месяцы, «Всего», пусто, пояснение, «Операции», шапка
  const sold = lines.some((x) => x.group === 'sale');
  const place = { key: `car:${car}`, row: months + 8, last: sold ? 'G' : 'F', lines };
  carBlock(data, grid, lines[0].person, car, { style: 'title', shared: false, place });
  grid.push([S(HINT, 'note')], [S('Операции', 'sub')], heads(['Дата', 'Вид', 'Аренда, ฿', 'Доля, ฿', 'Расход, ฿', ...(sold ? ['Выкуп, ฿'] : []), S('Описание', 'headText')]));
  if (grid.length + 1 !== place.row) throw new Error('investorBook: car sheet layout');
  for (const x of lines) grid.push([dayCell(x), x.kind, S(x.rent, 'money'), S(x.share, 'money'), S(x.cost, 'money'), ...(sold ? [S(x.group === 'sale' ? x.net : null, 'money')] : []), S(x.text, 'desc')]);
  return { key: place.key, name: car, widths: [32, 19, 20, 14, 13, ...(sold ? [22, 40, 14] : [40, 13, 14]), ...(letterOf(data, 'sale') ? [18] : []), 14], grid, freeze: 0 };
}

/** «Выплаты»: когда и сколько отдали инвестору, начиная с остатка до начала расчёта; владельцу и админу — откуда запись */
function payoutsSheet(data, full) {
  const grid = [[S(full ? 'Выплаты инвесторам' : 'Выплаты инвестору', 'title')], [S('Минус в остатке на начало – столько инвестор был должен компании.', 'note')], [],
    heads(['Дата', 'Инвестор', 'Выплачено, ฿', S('Как', 'headText'), ...(full ? [S('Примечание', 'headText'), S('Откуда запись', 'headText')] : [])])];
  const first = grid.length + 1;
  if (first !== FIRST) throw new Error('investorBook: payouts sheet layout');
  const made = paidLines(data).map(({ p, x }) => [S(x.paid_on, 'day'), p.name, S(x.amount, 'money'), S(x.method || '', 'desc'), ...(full ? [S(x.note || '', 'desc'), S(originText(payoutOrigin(x)), 'desc')] : [])]);
  grid.push(...made, totalRow('Всего', 1, made, first, first + made.length - 1, [2]), []);
  const opening = data.people.filter((p) => p.opening);
  if (opening.length) grid.push(heads(['До даты', 'Инвестор', 'Остаток, ฿']), ...opening.map((p) => [S(p.start, 'day'), p.name, S(p.opening, 'money')]));
  return { key: 'payouts', name: PAID, widths: [14, 20, 15, 24, ...(full ? [34, 60] : [])], grid, freeze: 4 };
}

function loansSheet(data) {
  const grid = [[S('Кредиты и взносы: как записано в кассе', 'title')], [S('Для сверки. Платежи по кредиту вычтены помесячно, колонка «Кредит». Строки ниже второй раз не вычитаются.', 'note')], [], heads(['Дата', 'Инвестор', 'Машина', 'Сумма, ฿', 'Описание', 'Откуда'])];
  const first = grid.length + 1;
  const made = data.loans.map((x) => [S(x.day, 'day'), x.person, x.car, S(x.thb, 'money'), [x.text, x.note].filter(Boolean).join(' · '), sourceOf(x)]);
  grid.push(...made, totalRow('Всего', 2, made, first, first + made.length - 1, [3]));
  return { name: 'Кредиты в кассе', widths: [12, 18, 32, 13, 56, 16], grid, freeze: 4 };
}

/** Чем расчёт отличается от отчётов бухгалтера: [{ person, car, day | when, what, kind, from, acc, calc, why }] */
export function accountantDiff(data, info = ledgerInfo()) {
  if (!info) return [];
  const list = [];
  for (const x of data.lines) {
    if (x.src !== 'ledger') continue;
    const calc = valueOf(x);
    const acc = x.was ?? (x.origin === 'own' || x.origin === 'group' ? 0 : calc);
    if (cents(acc - calc)) list.push({ person: x.person, car: x.car, day: x.day, monthly: x.monthly, what: x.text || x.kind, kind: x.group === 'rent' ? 'Аренда' : x.kind, from: sourceOf(x), acc, calc, why: x.mark === 'fix' ? x.note.replace(/^.*?(?=В кассе )/, '') : x.note });
  }
  for (const x of data.loans) if (x.src === 'ledger') list.push({ person: x.person, car: x.car, day: x.day, what: x.text, kind: COST_KIND.loan, from: ORIGINS.acc, acc: x.thb, calc: 0, why: 'Вместо этой записи в расчёте – платежи по кредиту помесячно и банковские расходы' });
  for (const x of data.after) list.push({ person: x.person, car: x.car, day: x.day, what: x.what, kind: x.kind, from: ORIGINS[x.origin] || SOURCES.ledger, acc: x.origin === 'own' || x.origin === 'group' ? 0 : x.acc, calc: 0, why: `Машину выкупили: ${x.kind === 'Аренда' ? 'аренда' : 'расходы'} после ${dmy(x.last)} – наши` });
  for (const x of info.skipped) {
    const row = x.day >= data.from && x.day <= data.to && (data.rows.find((r) => canonKey(r.plate) === canonKey(x.plate) && r.month === x.day.slice(0, 7)) || data.rows.find((r) => canonKey(r.plate) === canonKey(x.plate)));
    if (row) list.push({ person: row.person, car: row.car, day: x.day, what: x.text, kind: kindOf(x.cat), from: ORIGINS.acc, acc: x.thb, calc: 0, why: x.why || '' });
  }
  // Одинаковые платежи каждый месяц — одной строкой
  const same = new Map();
  for (const x of list) { const k = [x.car, x.what, x.kind, x.from, x.acc, x.calc].join('|'); same.set(k, [...(same.get(k) || []), x]); }
  const order = new Map(data.people.map((p, i) => [p.name, i]));
  return [...same.values()].flatMap((g) => {
    if (g.length < 3 || g[0].kind !== COST_KIND.loan) return g;
    const days = g.map((x) => x.day).sort();
    const month = (d) => `${d.slice(5, 7)}.${d.slice(0, 4)}`;
    return [{ ...g[0], day: days[0], when: `${month(days[0])}–${month(days[days.length - 1])}`, what: `${g[0].what}: ${g.length} × ${money(g[0].calc || g[0].acc)} ฿`, acc: cents(sum(g, (x) => x.acc)), calc: cents(sum(g, (x) => x.calc)), why: 'Платежи помесячно' }];
  }).sort((a, b) => order.get(a.person) - order.get(b.person) || a.car.localeCompare(b.car, 'ru') || Number(a.kind !== 'Аренда') - Number(b.kind !== 'Аренда') || a.day.localeCompare(b.day));
}

/** «Сравнение с бухгалтером»: по каждой машине — сколько у бухгалтера, сколько в расчёте и из каких строк разница */
function compareSheet(data) {
  const info = ledgerInfo();
  if (!info) return null;
  const list = accountantDiff(data, info);
  const cars = [...new Map(data.rows.filter((r) => info.plates.has(canonKey(r.plate))).map((r) => [`${r.person}|${r.car}`, r])).values()]
    .sort((a, b) => data.people.findIndex((p) => p.name === a.person) - data.people.findIndex((p) => p.name === b.person) || a.car.localeCompare(b.car, 'ru'));
  const end = info.to < data.to ? info.to : data.to;
  const grid = [[S('Сравнение с отчётами бухгалтера', 'title')],
    [S(`С ${dmy(data.from > info.from ? data.from : info.from)} по ${dmy(end)}. Расходы – только расходы инвестора: ремонт, страховка, налоги, кредит. Мойка, топливо, такси, допы и залоги не входят.`, 'note')], [],
    [S('По машинам', 'sub')],
    heads(['Машина', 'Инвестор', 'Аренда у бухгалтера, ฿', 'Разница, ฿', 'Аренда в расчёте, ฿', 'Расходы у бухгалтера, ฿', 'Разница, ฿', 'Расходы в расчёте, ฿'])];
  const first = grid.length + 1;
  // Строки отличий — ниже: таблица машин, «Всего», пусто, заголовок, шапка
  const from = first + cars.length + 4;
  const last = from + Math.max(list.length, 1) - 1;
  const ops = (c) => `'Все операции'!$${c}$${FIRST}:$${c}$${FIRST + data.lines.length - 1}`;
  const upTo = `"<="&DATE(${Number(end.slice(0, 4))},${Number(end.slice(5, 7))},${Number(end.slice(8, 10))})`;
  const made = cars.map((c, i) => {
    const n = first + i;
    const mine = list.filter((x) => x.person === c.person && x.car === c.car);
    const calc = (rent) => cents(sum(data.lines.filter((x) => x.person === c.person && x.car === c.car && x.day <= end && (rent ? x.group === 'rent' : isCost(x))), valueOf));
    const diff = (rent) => cents(sum(mine.filter((x) => (x.kind === 'Аренда') === rent), (x) => x.calc - x.acc));
    const pair = (rent, [a, b, k], letter) => [S(cents(calc(rent) - diff(rent)), 'money', `${k}${n}-${b}${n}`),
      S(diff(rent), 'money', `SUMIFS($G$${from}:$G$${last},$A$${from}:$A$${last},$A${n},$D$${from}:$D$${last},"${rent ? '' : '<>'}Аренда")`),
      S(calc(rent), 'money', `SUMIFS(${ops(letter)},${ops('D')},$B${n},${ops('E')},$A${n},${ops('A')},${upTo})`)];
    return [mine.length ? { ...S(c.car, 'textLink'), to: { key: 'compare', ref: `A${from + list.indexOf(mine[0])}:I${from + list.indexOf(mine[mine.length - 1])}` } } : c.car, c.person, ...pair(true, ['C', 'D', 'E'], 'G'), ...pair(false, ['F', 'G', 'H'], 'I')];
  });
  grid.push(...made, totalRow('Всего', 1, made, first, first + made.length - 1, [2, 3, 4, 5, 6, 7]), [],
    [S('Что отличается', 'sub')], heads(['Машина', 'Что', 'Дата', 'Статья', 'Откуда', 'У бухгалтера, ฿', 'Разница, ฿', 'В расчёте, ฿', S('Почему', 'headText')]));
  if (grid.length + 1 !== from) throw new Error('investorBook: compare sheet layout');
  list.forEach((x, i) => grid.push([x.car, S(x.what, 'wrap'), x.when ? x.when : dayCell(x), x.kind, x.from, S(x.acc, 'money'), S(cents(x.calc - x.acc), 'money', `H${from + i}-F${from + i}`), S(x.calc, 'money'), S(x.why, 'why')]));
  if (!list.length) grid.push([S('Отличий нет.', 'note')]);
  return { key: 'compare', name: 'Сравнение с бухгалтером', widths: [32, 40, 17, 20, 19, 17, 15, 15, 90], grid, freeze: 0 };
}

/** «Сверка»: строки, которых в кассе нет в таком виде, и то, что ещё нужно выяснить */
function checkSheet(data) {
  const info = ledgerInfo();
  const grid = [[S('Сверка', 'title')], [S(info ? `Сверено с кассой, рабочей группой и бухгалтером: с ${dmy(info.from)} по ${dmy(info.to)}. Дальше – по записям портала и группы.` : 'Сверенных месяцев нет: всё – по записям портала и группы.', 'note')], []];
  const marked = data.lines.filter((x) => x.mark);
  if (marked.length) {
    grid.push([S('Исправлено и поделено', 'sub')], heads(['Дата', 'Машина', 'Что', 'Сумма, ฿', 'Пояснение']));
    for (const x of marked) grid.push([dayCell(x), x.car, MARKS[x.mark] || x.mark, S(x.rent ?? -x.cost, 'money'), S(x.note || x.text, 'wrap')]);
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
  data.place = { key: OPS, row: FIRST, last: full ? 'N' : 'K', lines: data.lines };
  const sheets = [
    totalSheet(data, full, full ? 'Инвесторы: расчёт' : `Отчёт инвестора: ${data.people[0].name}`),
    ...(full ? data.people.filter((p) => data.rows.some((r) => r.person === p.name)).map((p) => personSheet(data, p)) : [...new Set(data.lines.map((x) => x.car))].map((c) => carSheet(data, c))),
    ...years.map((y) => yearSheet(data, y)), monthsSheet(data), linesSheet(data, full),
    ...(data.people.some((p) => p.payouts.length) ? [payoutsSheet(data, full)] : []), ...(full ? [compareSheet(data)] : []), ...(full && data.loans.length ? [loansSheet(data)] : []), ...(full ? [checkSheet(data)] : [])
  ].filter(Boolean).map((s) => {
    // Два листа с одним именем Excel не откроет
    let name = tabTitle(s.name);
    for (let i = 2; taken.has(name.toLowerCase()); i += 1) name = `${tabTitle(s.name).slice(0, 28)} ${i}`;
    taken.add(name.toLowerCase());
    return { ...s, name };
  });
  // Переходы: лист известен по ключу, имя и строка — только теперь
  const byKey = new Map(sheets.filter((s) => s.key).map((s) => [s.key, s]));
  for (const s of sheets) {
    s.grid = s.grid.map((r) => (r || []).map((c) => {
      if (!c?.to) return c;
      const { to, ...cell } = c;
      const target = byKey.get(to.key);
      return target ? { ...cell, to: { sheet: target.name, ref: to.ref || `A${target.anchors?.get(to.anchor) || 1}`, ...(to.exact ? { exact: true } : {}) } } : cell;
    }));
  }
  return sheets;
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

/** who — номер инвестора; без него — общая таблица, для владельца и админа */
const sheetKey = (who) => (who ? `investors.sheet.${who}` : 'investors.sheet');
const sheetState = (who = null) => { try { return JSON.parse(db.getSetting(sheetKey(who)) || '{}') || {}; } catch { return {}; } };
const saveState = (x, who = null) => db.setSetting(sheetKey(who), JSON.stringify({ ...sheetState(who), ...x }));
/** Все, у кого может быть таблица: общая и каждый инвестор */
const sheetOwners = () => [null, ...reportPeople().map((p) => p.id)];

/** Для экрана: ссылка, когда обновляли, что не получилось */
export function investorSheetInfo(who = null) {
  const s = sheetState(who);
  return { link: s.id ? `https://docs.google.com/spreadsheets/d/${s.id}/edit` : null, at: s.at || null, error: s.error || null, robot: robotEmail() };
}

/** Таблицы инвесторов: { номер: { link, at, error } } */
export const investorSheets = () => Object.fromEntries(reportPeople().map((p) => { const { robot, ...x } = investorSheetInfo(p.id); return [p.id, x]; }));

/** Подключить таблицу по ссылке или id. Файл, занятый общей или другим инвестором, не берём: данные смешались бы */
export function setInvestorSheet(input, who = null) {
  const s = String(input || '').trim();
  const id = /\/spreadsheets\/d\/([\w-]{20,})/.exec(s)?.[1] || (/^[\w-]{20,}$/.test(s) ? s : null);
  if (!id) throw new HttpError(400, 'bad_link');
  if (who && !reportPeople().some((p) => p.id === who)) throw new HttpError(404, 'unknown_investor');
  if (db.raw.prepare("SELECT key, value FROM settings WHERE key LIKE 'investors.sheet%'").all().some((x) => x.key !== sheetKey(who) && x.value.includes(`"${id}"`))) throw new HttpError(400, 'sheet_taken');
  // Другой файл — в нём наших вкладок ещё нет
  if (id !== sheetState(who).id) saveState({ id, tabs: [], at: null, error: null }, who);
  return id;
}

const rgb = (hex) => ({ red: parseInt(hex.slice(0, 2), 16) / 255, green: parseInt(hex.slice(2, 4), 16) / 255, blue: parseInt(hex.slice(4, 6), 16) / 255 });
/** В таблице с русскими настройками между аргументами формулы «;», а запятая — дробная часть */
export function localFormula(f, locale) {
  let comma = false;
  try { comma = new Intl.NumberFormat(String(locale || 'en_US').replace('_', '-')).format(1.5).includes(','); } catch { /* незнакомая локаль — как в Америке */ }
  return `=${comma ? f.replace(/'[^']*'|"[^"]*"|,/g, (x) => (x === ',' ? ';' : x)) : f}`;
}

/** Ячейка для Google. gidOf — номер листа по имени: переход по нажатию там — ссылка на лист и строки */
function googleCell(raw, locale, gidOf) {
  if (raw === null || raw === undefined || raw === '') return {};
  const c = typeof raw === 'object' ? raw : { v: raw };
  const x = CELL_STYLES[c.s] || {};
  const v = cellValue(c);
  const gid = c.to ? gidOf(c.to.sheet) : undefined;
  const link = gid === undefined ? null : `#gid=${gid}&range=${c.to.ref}`;
  // У ячейки с формулой ссылку принимает только сама формула; число остаётся числом
  const value = c.f ? { formulaValue: localFormula(link ? `HYPERLINK("${link}",${c.f})` : c.f, locale) } : typeof v === 'number' ? { numberValue: v } : v ? { stringValue: String(v) } : null;
  const isDate = ['day', 'month', 'headMonth'].includes(c.s);
  const format = {
    ...(x.bold || x.size || x.color ? { textFormat: { ...(link && !c.f ? { link: { uri: link } } : {}), ...(link ? { underline: false } : {}), ...(x.bold ? { bold: true } : {}), ...(x.size ? { fontSize: x.size } : {}), ...(x.color ? { foregroundColor: rgb(x.color) } : {}) } } : {}),
    ...(x.fill ? { backgroundColor: rgb(x.fill) } : {}),
    ...(x.fmt ? { numberFormat: { type: isDate ? 'DATE' : x.fmt.includes('%') ? 'PERCENT' : 'NUMBER', pattern: x.fmt } } : {}),
    verticalAlignment: 'TOP', ...(x.wrap ? { wrapStrategy: 'WRAP' } : {}), ...(x.align ? { horizontalAlignment: x.align.toUpperCase() } : {})
  };
  return { ...(value ? { userEnteredValue: value } : {}), userEnteredFormat: format, ...(c.note ? { note: c.note } : {}) };
}

/** Листы, которые бывают только в общей таблице */
const OURS_ONLY = ['Сравнение с бухгалтером', 'Кредиты в кассе', 'Сверка'];

/** Записать книгу в таблицу: свои вкладки создать или переписать, лишние свои убрать; чужие вкладки не трогаем */
export async function writeInvestorSheet(now = Date.now(), who = null) {
  const { id, tabs: mine = [] } = sheetState(who);
  if (!id) return { status: 'off' };
  const min = reportStart() || reportPeople().map((p) => startDayOf(p, now)).sort()[0];
  if (!min) return { status: 'empty' };
  const sheets = await bookSheets({ from: min, to: lastDay(dayOf(now).slice(0, 7)), id: who }, now);
  const meta = await sheetsCall(id, 'GET', '?fields=properties.locale,sheets.properties(sheetId,title,index)');
  const locale = meta.properties?.locale;
  const have = new Map((meta.sheets || []).map((s) => [s.properties.title, s.properties.sheetId]));
  // В файле инвестора не должно быть листов про других и нашей сверки: подключили не тот файл — не пишем
  if (who) {
    const alien = new Set([...OURS_ONLY, ...reportPeople().filter((p) => p.id !== who).map((p) => tabTitle(p.name))]);
    const tab = [...have.keys()].find((t) => alien.has(t));
    if (tab) throw Object.assign(new Error('the file has sheets about other investors'), { code: 'mixed' });
  }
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
      { updateCells: { range: { sheetId }, fields: 'userEnteredValue,userEnteredFormat,note' } },
      { updateCells: { start: { sheetId, rowIndex: 0, columnIndex: 0 }, rows: s.grid.map((r) => ({ values: (r || []).map((c) => googleCell(c, locale, (name) => have.get(name))) })), fields: 'userEnteredValue,userEnteredFormat,note' } },
      ...s.widths.map((w, i) => ({ updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: i, endIndex: i + 1 }, properties: { pixelSize: Math.round(w * 7.5) }, fields: 'pixelSize' } })),
      ...(s.filter ? [{ setBasicFilter: { filter: { range: { sheetId, startRowIndex: s.filter.row - 1, endRowIndex: s.filter.last, startColumnIndex: 0, endColumnIndex: s.filter.cols } } } }] : [])
    );
  });
  // Инвестора убрали или год ушёл из периода — вкладка, которую создали мы, больше не нужна
  const names = sheets.map((s) => s.name);
  for (const t of mine) if (!names.includes(t) && have.has(t)) requests.push({ deleteSheet: { sheetId: have.get(t) } });
  await sheetsCall(id, 'POST', ':batchUpdate', { requests });
  // Пока писали, подключили другой файл — отметка не про него
  if (sheetState(who).id === id) saveState({ tabs: names, at: new Date(now).toISOString(), error: null }, who);
  return { status: 'ok', tabs: names.length };
}

const codeOf = (err) => (err.code === 'mixed' ? 'mixed' : err instanceof SheetsError ? { 0: 'no_robot', 403: 'no_access', 404: 'not_found' }[err.status] || 'failed' : 'failed');
const running = new Map();
/** Через сколько минут повторить, если связь с Google оборвалась: иначе таблица до суток показывала бы старые суммы */
export const SHEET_RETRY = [1, 5, 15, 60];
const failed = new Map();
const retry = new Map();
/** Обновить таблицу; два нажатия подряд — одна запись. Ошибка — в состоянии и в ответе, без падения; обрыв связи — повтор сам */
export function refreshInvestorSheet(now = Date.now(), who = null) {
  clearTimeout(retry.get(who));
  if (!running.has(who)) {
    running.set(who, writeInvestorSheet(now, who).then((r) => { failed.delete(who); return r; }, (err) => {
      const error = codeOf(err);
      saveState({ error }, who);
      const tries = failed.get(who) || 0;
      const minutes = error === 'failed' ? SHEET_RETRY[tries] : null;
      failed.set(who, tries + 1);
      if (minutes) retry.set(who, setTimeout(() => refreshInvestorSheet(Date.now(), who), minutes * 60000).unref());
      console.error(`Investors → Google${who ? ` (investor ${who})` : ''} failed: ${err.message}${err.cause?.code ? ` (${err.cause.code})` : ''}${minutes ? `, retry in ${minutes} min` : ''}`);
      return { status: 'error', error };
    }).finally(() => { running.delete(who); }));
  }
  return running.get(who);
}

/** Обновить все подключённые: общую и каждого инвестора → первая ошибка, если была */
export async function refreshInvestorSheets(now = Date.now()) {
  const owners = sheetOwners().filter((who) => sheetState(who).id);
  if (!owners.length) return { status: 'off' };
  const results = await Promise.all(owners.map((who) => refreshInvestorSheet(now, who)));
  return results.find((r) => r.status === 'error') || { status: 'ok', sheets: owners.length };
}

export async function investorSheetRoute(staff, req, res) {
  needBoss(staff);
  const body = await readJson(req).catch(() => ({}));
  const who = Number(body?.id) > 0 ? Number(body.id) : null;
  if (body?.link) setInvestorSheet(body.link, who);
  // Подключили одну — пишем её; кнопка «Обновить» — все сразу
  const r = body?.link ? await refreshInvestorSheet(Date.now(), who) : await refreshInvestorSheets();
  sendJson(res, 200, { ok: r.status !== 'error' && r.status !== 'off', error: r.error || (r.status === 'off' ? 'no_sheet' : null), sheet: investorSheetInfo(), sheets: investorSheets() });
}

/** Раз в сутки (и сразу после подключения) таблицы обновляются сами; не получилось — следующая попытка через 3 часа */
export function startInvestorSheet() {
  const old = (s) => s.id && (!s.at || s.error || Date.now() - Date.parse(s.at) > 23 * 3600000);
  const run = () => { if (robotEmail()) for (const who of sheetOwners()) if (old(sheetState(who))) refreshInvestorSheet(Date.now(), who); };
  setTimeout(run, 4 * 60 * 1000).unref();
  setInterval(run, 3 * 3600000).unref();
}
