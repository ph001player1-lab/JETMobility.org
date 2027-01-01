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
 * У каждой аренды — с какого по какое число (решение владельца 31.12): колонки «Начало аренды» и «Конец аренды» и примечания
 * сумм; несколько оплат одной аренды показывают одни и те же даты. Откуда даты — rentalOf().
 * В примечаниях — только дата, сумма и за что: имён клиентов и пометок для владельца там нет, лист можно показать инвестору.
 * Лист целиком виден на экране ноутбука при 100 % (решение владельца 31.12): колонки узкие, «฿» — в пояснении, а не в
 * каждой шапке; инвестору «Итог» — столбиком, последняя строка словами говорит, кто кому должен. Ширину листов проверяет тест.
 * Цифры — из investor.js (carPart): те же, что на экране «Финансы» → «📈 Инвесторы». Итоги — формулами, поэтому фильтр
 * в Excel и правка строки сразу видны в сумме.
 *
 * Никому ничего не отправляем: файл скачивает и передаёт сам владелец. Google-таблицы — на аккаунте владельца, робот
 * портала в них редактор: общая (для нас) и своя у каждого инвестора — отдельный файл, те же листы, что в его Excel.
 * Общая обновляется кнопкой и раз в сутки. Таблица инвестора — до первой закрытой сверки; дальше она не меняется, а каждая
 * закрытая сверка добавляет в неё одну вкладку (closingTab, pushClosings; решение владельца 01.01.2027). Ссылки — в настройках investors.sheet и investors.sheet.<номер>, в коде их нет.
 * Один файл не бывает и общим, и чьим-то (setInvestorSheet): иначе инвестор увидел бы всех.
 *
 *   GET  /api/staff/finance/investors/excel?id=<all или номер инвестора>.<с>.<по> (инвестору — только свой номер)
 *   POST /api/staff/finance/investors/sheet  { link?, id? }  — обновить все таблицы (link — подключить: id инвестора, без id — общую)
 * ============================================================================
 */

import * as db from './db.js';
import { HttpError, sendJson, readJson } from './http.js';
import { robotEmail, sheetsCall, SheetsError } from './google/sheets.js';
import { version } from './serverStats.js';
import { writeBook, col, tabTitle, cellValue, CELL_STYLES } from './xlsxBook.js';
import { listVehicles } from './fleetStore.js';
import { canonKey } from './plateAlias.js';
import { vehicleColours, colourName } from './vehicleNames.js';
import { ledgerInfo, moneyEvents, reportStart } from './investorLedger.js';
import { rentalOf, vehicleCalendars, dayOf } from './vehicleMoney.js';
import { investorAccount, reportPeople, termsOf, carPart, exitsOf, monthsBetween, lastDay, needBoss, accountDay, closedDay, payoutsOf, payoutOrigin } from './investor.js';

const sum = (list, fn) => list.reduce((s, x) => s + (fn(x) || 0), 0);
const cents = (n) => Math.round((Number(n) || 0) * 100) / 100;
const isIso = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(v));
const dmy = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
const dm = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;

/* ------------------------------------------------------------------ Данные */

const COST_KIND = { insurance: 'Страховка', tax: 'Налог', loan: 'Кредит за машину', clean: 'Химчистка' };
const kindOf = (cat) => (cat === 'rent' ? 'Аренда' : COST_KIND[cat] || 'Ремонт и запчасти');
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
  // С какого дня показываем каждого: была сверка — с её дня, всё раньше уже в её остатке
  const firstDay = new Map(people.map((p) => [p.id, [from, closedDay(p, now) || from].sort()[1]]));
  const parts = people.flatMap((p) => months.filter((month) => lastDay(month) >= firstDay.get(p.id)).flatMap((month) => termsOf(p, month).map((term) => ({ p, month, term }))));
  const labels = carLabels(parts.map((x) => x.term));
  const calendars = await vehicleCalendars(now);
  const rows = [];
  const lines = [];
  const loans = [];
  for (const { p, month, term } of parts) {
    const own = firstDay.get(p.id);
    const a = own > `${month}-01` ? own : `${month}-01`;
    const b = to < lastDay(month) ? to : lastDay(month);
    if (a > b) continue;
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
      const text = r.swap ? `${r.thb < 0 ? 'Пересадка клиента на другую машину' : 'Клиент пересел с другой машины'}: ${r.swap.days} из ${r.swap.all} дн.` : r.src === 'ledger' && r.text ? r.text : r.thb < 0 ? 'Возврат за аренду' : 'Аренда';
      lines.push({ ...base, group: 'rent', day: r.day, start: when.from, end: when.to, kind: r.swap ? 'Пересадка' : r.thb < 0 ? 'Возврат аренды' : 'Аренда', rent: r.thb, share: cents((r.thb * term.percent) / 100), cost: null, net: cents((r.thb * term.percent) / 100), text, note: r.note || '', mark: r.mark || '', src: r.src, origin: r.origin, was: r.was });
    }
    for (const c of x.mine) {
      const thb = cents(c.thb - c.covered);
      if (!thb) continue;
      // Текст расхода после сверки пишут люди, в нём бывает имя клиента, — инвестору только статья
      lines.push({ ...base, group: groupOf(c.cat), day: c.day, kind: kindOf(c.cat), rent: null, share: null, cost: thb, net: -thb, text: (c.src === 'ledger' || c.bank) && c.text ? c.text : kindOf(c.cat), note: c.note || (c.src === 'ledger' ? '' : c.text || ''), mark: c.mark || '', src: c.src, origin: c.origin, was: c.was, monthly: c.monthly });
    }
    for (const c of moneyEvents(term.plate).costs) if (c.payer === 'capital' && c.day >= a && c.day <= b) loans.push({ ...base, day: c.day, thb: c.thb, text: c.text || '', note: c.note || '', src: c.src, origin: c.origin });
  }
  const order = new Map(people.map((p, i) => [p.name, i]));
  // После сверки ни аренды, ни расходов ещё не было: машины всё равно в отчёте, с нулями, — иначе он был бы пустым
  for (const p of people) {
    if (!closedDay(p, now) || rows.some((r) => r.person === p.name)) continue;
    const mine = parts.filter((x) => x.p === p);
    for (const { month, term } of mine.filter((x) => x.month === mine[mine.length - 1].month)) {
      rows.push({ person: p.name, month, car: labels.get(canonKey(term.plate)), plate: term.plate, percent: term.percent, rent: 0, share: 0, insurance: 0, tax: 0, repair: 0, loan: 0, costs: 0, sale: 0, amount: 0, zeroed: false });
    }
  }
  rows.sort((x, y) => order.get(x.person) - order.get(y.person));
  // Аренда идёт и после сверки, а заплатили за неё до сверки: в отчёте её нет — говорим почему
  const settled = [];
  for (const p of people) {
    const day = closedDay(p, now);
    if (!day || from > day || day > to) continue;
    const back = (n) => dayOf(Date.parse(`${day}T00:00:00Z`) - n * 86400000);
    for (const term of termsOf(p, day.slice(0, 7))) {
      const spans = await calendars({ id: term.vehicleId, plate: term.plate });
      for (const r of carPart(term, back(62), back(1)).rents) {
        const when = rentalOf(r, spans);
        if (!(when.to >= day)) continue;
        const car = labels.get(canonKey(term.plate));
        const same = settled.find((x) => x.person === p.name && x.car === car && x.start === when.from);
        if (same) same.thb += r.thb;
        else settled.push({ person: p.name, car, start: when.from, end: when.to, day: r.day, thb: r.thb });
      }
    }
  }
  // Что стоит в сверке после выкупа: в расчёт не входит, в сравнении с бухгалтером видно, почему
  const after = [];
  for (const p of people) {
    for (const [key, x] of exitsOf(p.id)) {
      const { income, costs } = moneyEvents(key);
      const late = (e, last) => e.src === 'ledger' && e.day > last && e.day >= firstDay.get(p.id) && e.day <= to;
      for (const e of income) if (e.type === 'rent' && late(e, x.rent_to)) after.push({ person: p.name, car: labels.get(key), day: e.day, kind: 'Аренда', what: e.text || 'Аренда', origin: e.origin, acc: e.was ?? e.thb, last: x.rent_to });
      for (const e of costs) if (e.payer === 'investor' && late(e, x.costs_to)) after.push({ person: p.name, car: labels.get(key), day: e.day, kind: kindOf(e.cat), what: e.text || kindOf(e.cat), origin: e.origin, acc: e.was ?? cents(e.thb - e.covered), last: x.costs_to });
    }
  }
  lines.sort((x, y) => order.get(x.person) - order.get(y.person) || x.car.localeCompare(y.car, 'ru') || GROUPS.indexOf(x.group) - GROUPS.indexOf(y.group) || x.day.localeCompare(y.day));
  loans.sort((x, y) => x.day.localeCompare(y.day));
  return {
    from, to, now, people: people.map((p) => ({
      id: p.id, name: p.name, percent: p.investorPercent, start: accountDay(p, now), from: firstDay.get(p.id), debtFrom: investorAccount(p, now).debtFrom || accountDay(p, now),
      // Остаток на день сверки — только в книге, которая с этого дня и начинается (общая — раньше него)
      checked: from <= accountDay(p, now) ? closedDay(p, now) : null, opening: from <= accountDay(p, now) ? Number(p.investorOpening) || 0 : 0,
      payouts: payoutsOf(p.id).filter((x) => x.paid_on >= firstDay.get(p.id) && x.paid_on <= to).sort((x, y) => x.paid_on.localeCompare(y.paid_on)),
      paid: cents(sum(payoutsOf(p.id).filter((x) => x.paid_on >= firstDay.get(p.id) && x.paid_on <= to), (x) => x.amount))
    })), rows, lines, loans, settled: settled.filter((x) => x.car && x.thb > 0), after: after.filter((x) => x.car), cols: moneyCols(rows)
  };
}

/* ------------------------------------------------------------------- Листы */

const S = (v, s, f) => ({ v, s, ...(f ? { f } : {}) });
const heads = (list) => list.map((t) => (typeof t === 'object' ? t : S(t, 'head')));
const N = (t) => S(t, 'headNum'); // шапка над числами
const M = 'По месяцам';
const FIRST = 5; // первая строка данных на листах с фильтром
// Колонки с деньгами: поле → шапка и ширина. «Выкуп машины» — только в книге, где машину выкупили
const MONEY = [['rent', 'Аренда', 10], ['share', 'Доля инвестора', 10.5], ['insurance', 'Страховка', 11], ['tax', 'Налог', 8], ['repair', 'Ремонт и запчасти', 10], ['loan', 'Кредит', 9.5],
  ['costs', 'Расходы', 10.5], ['sale', 'Выкуп машины', 9.5], ['amount', 'К выплате', 11.5]];
/** Колонки денег этой книги: letter — буква на листе «По месяцам», там они начинаются с F */
const moneyCols = (rows) => MONEY.filter(([key]) => key !== 'sale' || rows.some((x) => x.sale)).map(([key, head, width], i) => ({ key, head, width, letter: col(5 + i) }));
const headsOf = (data) => data.cols.map((c) => N(c.head));
const letterOf = (data, key) => data.cols.find((c) => c.key === key)?.letter;
/** Ширина колонки с именами: по самому длинному, чтобы ничего не обрезалось и не было пустого места */
const fit = (list, min, max) => Math.min(max, Math.max(min, ...list.map((t) => Math.ceil(String(t).length * 0.95))));
const wideOf = (data) => ({ person: fit(data.people.map((p) => `${p.name}  `), 10, 20), car: fit(data.rows.map((r) => r.car), 16, 32) });
const HINT = 'Суммы в батах. Наведите на сумму – увидите, из чего она сложилась. Нажмите на синюю – откроются её строки.';
const FILTERED = 'Суммы в батах. Строка «Итого» считает только то, что видно после фильтра.';

/* ------------------------------------------- Расшифровка: что стоит за суммой */

const OPS = 'ops'; // лист «Все операции»
/** Колонки «Все операции»: [поле, шапка, ширина]. В файле инвестора его имя не повторяем. Букву колонки берём отсюда же */
const opsCols = (data, full) => [['day', 'Дата оплаты', 10.5], ['year', 'Год', 6], ['month', 'Месяц', 8.5], ...(full ? [['person', 'Инвестор', wideOf(data).person]] : []), ['car', 'Машина', wideOf(data).car], ['kind', 'Вид', 17],
  ['start', 'Начало аренды', 10.5], ['end', 'Конец аренды', 10.5], ['rent', N('Аренда'), 10], ['share', N('Доля инвестора'), 10.5], ['cost', N('Расход'), 9.5], ['net', N('К выплате'), 10.5], ['text', S('Описание', 'headText'), 28],
  ...(full ? [['note', 'Пояснение', 50], ['source', 'Откуда', 16], ['mark', 'Отметка', 13]] : [])];
const opsLetter = (data, key) => col(data.ops.findIndex(([k]) => k === key));
const PLANNED = 'У аренды, которая ещё идёт, конец – по договору.';
const LINKED = { text: 'textLink', money: 'moneyLink', totalMoney: 'totalMoneyLink' };
const MAX_NOTE = 20;
const money = (n) => cents(n).toLocaleString('ru-RU');
const valueOf = (x) => x.cost ?? x.rent ?? x.net;

/** Дата операции в ячейке; известен только месяц — месяц и год */
const dayCell = (x) => S(x.day, x.monthly ? 'month' : 'day');
const dateCell = (iso) => (iso ? S(iso, 'day') : '');
const whenOf = (x) => (x.monthly ? dmy(x.day).slice(3) : dmy(x.day));
/** С какого по какое число аренда: « 03.08–12.08.2026»; конец неизвестен — « с 03.08.2026» */
const periodOf = (x) => (!x.start ? '' : !x.end ? ` с ${dmy(x.start)}` : ` ${x.start.slice(0, 4) === x.end.slice(0, 4) ? dm(x.start) : dmy(x.start)}–${dmy(x.end)}`);

/** Текст примечания: каждая операция — дата, сумма и за что; длинный список по нескольким машинам — итогом на машину */
function noteOf(list) {
  const cars = [...new Set(list.map((x) => x.car))];
  if (cars.length > 1 && list.length > MAX_NOTE) return cars.map((car) => `${car} – ${money(sum(list.filter((x) => x.car === car), valueOf))} ฿`).join('\n');
  const shown = list.length > MAX_NOTE ? new Set([...list].sort((a, b) => Math.abs(valueOf(b)) - Math.abs(valueOf(a))).slice(0, MAX_NOTE)) : new Set(list);
  const rest = list.filter((x) => !shown.has(x));
  return [...list.filter((x) => shown.has(x)).sort((a, b) => a.day.localeCompare(b.day)).map((x) => `${whenOf(x)} – ${money(valueOf(x))} ฿ – ${x.text || x.kind}${periodOf(x)}${cars.length > 1 ? ` – ${x.car}` : ''}`),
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
/** Сколько выплачено: формула по листу «Выплаты», условие — ячейка с именем инвестора; в файле инвестора (ref нет) — все строки */
function paidSum(data, person, ref, sign = 1) {
  const n = paidLines(data).length;
  const own = data.people.find((p) => p.name === person).paid;
  const range = (c) => `'${PAID}'!$${c}$${FIRST}:$${c}$${FIRST + n - 1}`;
  return S(own ? sign * own : 0, 'money', n ? `${sign < 0 ? '-' : ''}${ref ? `SUMIFS(${range('C')},${range('B')},${ref})` : `SUM(${range('C')})`}` : undefined);
}
const openingName = (p) => (!p.opening ? `Остаток на ${dmy(p.start)}, по сверке` : `Долг ${p.opening < 0 ? 'инвестора' : 'компании'} до ${dmy(p.start)}`);
const openingNote = (p) => (!p.opening ? `На ${dmy(p.start)} никто никому не был должен.` : `До ${dmy(p.start)} ${p.opening < 0 ? 'инвестор был должен компании' : 'компания была должна инвестору'} ${money(Math.abs(p.opening))} ฿.`);
const paidThatDay = (p) => cents(sum(p.payouts.filter((x) => x.paid_on === p.checked), (x) => x.amount));
/** Последняя сверка — словами: когда, с каким остатком и почему до неё ничего не показано */
const checkedText = (p) => `последняя сверка – ${dmy(p.checked)}, остаток ${money(Math.abs(p.opening))} ฿${p.opening ? ` в пользу ${p.opening < 0 ? 'компании' : 'инвестора'}` : ''}${paidThatDay(p) ? `, в тот же день выплачено ${money(paidThatDay(p))} ฿` : ''}. Аренда и расходы до этого дня в неё вошли, поэтому здесь их нет.`;
const settledText = (x) => `${x.car}: аренда${periodOf(x)}, ${money(x.thb)} ฿, оплачена ${dmy(x.day)}, до сверки, и в неё вошла.`;
/** Чем кончился расчёт — словами: у суммы без минуса не надо гадать, кто кому должен */
const signed = (left) => (left.v < 0 ? `-(${left.f})` : left.f);
const resultName = (left) => (left < 0 ? 'Инвестор должен компании' : left > 0 ? 'Компания должна инвестору' : 'Никто никому не должен');
/** Показаны и месяцы до начала расчётов с инвестором: выплаты за них в портал не внесены, долга из них не делаем */
const onlyCalc = (data, p) => data.lines.some((x) => x.person === p.name && x.day < p.debtFrom);
/**
 * Сколько осталось во взаиморасчётах: { v — со знаком, f — формула, since }. Обычно — «к выплате», прежний долг и выплаты
 * вместе (parts — формула по их ячейкам). Если показаны месяцы до начала расчётов — только с того дня, с которого долг в
 * балансе, как в портале: иначе вышло бы, что за прошлое не платили ничего. ref — ячейка с именем (в файле инвестора нет).
 */
function leftOf(data, p, ref, parts) {
  const rows = data.rows.filter((r) => r.person === p.name);
  if (!onlyCalc(data, p)) return { v: cents(sum(rows, (r) => r.amount) + p.opening - p.paid), f: parts, since: null };
  const day = p.debtFrom;
  const given = p.payouts.filter((x) => x.paid_on >= day);
  const opening = day <= p.start ? p.opening : 0;
  const range = (sheet, c, n) => `'${sheet}'!$${c}$${FIRST}:$${c}$${FIRST + n - 1}`;
  const sumFrom = (sheet, n, c, who, when) => `SUMIFS(${range(sheet, c, n)}${ref ? `,${range(sheet, who, n)},${ref}` : ''},${range(sheet, when, n)},">="&DATE(${day.split('-').map(Number).join(',')}))`;
  // Расчёты начались с первого числа — хватает месяцев; с середины месяца — считаем по операциям
  const whole = day.endsWith('-01');
  const made = whole ? sum(rows.filter((r) => `${r.month}-01` >= day), (r) => r.amount) : sum(data.lines.filter((x) => x.person === p.name && x.day >= day), (x) => x.net);
  return {
    v: cents(made + opening - sum(given, (x) => x.amount)), since: day,
    f: `${whole ? sumFrom(M, data.rows.length, letterOf(data, 'amount'), 'A', 'C') : sumFrom('Все операции', data.lines.length, opsLetter(data, 'net'), ref ? opsLetter(data, 'person') : '', opsLetter(data, 'day'))}${opening ? `+(${opening})` : ''}${given.length ? `-${sumFrom(PAID, paidLines(data).length, 'C', 'B', 'A')}` : ''}`
  };
}
const leftNote = (data, amount, p) => (onlyCalc(data, p) ? `Расчёты – с ${dmy(p.debtFrom)}. Раньше – только расчёт: выплаты за те месяцы не внесены.` : fullNote(amount, p));
const fullNote = (amount, p) => `К выплате ${money(amount)} ฿${p.opening ? `, остаток на начало ${money(p.opening)} ฿` : ''}${p.paid ? `, выплачено ${money(p.paid)} ฿` : ''}.`;

/** Лист «По месяцам»: строка — машина за месяц; над шапкой — сумма того, что оставил фильтр */
function monthsSheet(data) {
  const last = FIRST + data.rows.length - 1;
  const grid = [[S('По месяцам', 'title')],
    [S(FILTERED, 'note')],
    [S('Итого', 'total'), S('', 'total'), S('', 'total'), S('', 'total'), S('', 'total'), ...data.cols.map(({ letter: c, key: k }) => S(cents(sum(data.rows, (r) => r[k])), 'totalMoney', `SUBTOTAL(109,${c}${FIRST}:${c}${last})`))],
    heads(['Инвестор', 'Год', 'Месяц', 'Машина', N('Доля, %'), ...headsOf(data)])];
  const saleCol = letterOf(data, 'sale');
  const wide = wideOf(data);
  data.rows.forEach((r, i) => {
    const n = FIRST + i;
    const own = (key, f) => openColumn(data, S(r[key], 'money', f), key, (x) => x.person === r.person && x.car === r.car && x.month === r.month);
    grid.push([r.person, S(Number(r.month.slice(0, 4)), 'year'), S(`${r.month}-01`, 'month'), r.car, S(r.percent / 100, 'pct'), own('rent'), S(r.share, 'money', `ROUND(F${n}*E${n},2)`),
      own('insurance'), own('tax'), own('repair'), own('loan'), own('costs', `SUM(H${n}:K${n})`), ...(saleCol ? [own('sale')] : []),
      // Минус месяца обнуляется по условию — тогда это не формула, а решение
      r.zeroed ? S(r.amount, 'money') : S(r.amount, 'money', `G${n}-L${n}${saleCol ? `+${saleCol}${n}` : ''}`)]);
  });
  return { name: M, widths: [wide.person, 6, 8.5, wide.car, 7, ...data.cols.map((c) => c.width)], grid, freeze: 4, filter: { row: 4, cols: 5 + data.cols.length, last } };
}

/** Сумма из «По месяцам» по условиям: conds — [[буква колонки, ячейка с условием]], keep — те же условия для готового значения; без условий — вся колонка */
function pick(data, letter, conds, keep) {
  const last = FIRST + data.rows.length - 1;
  const range = (c) => `'${M}'!$${c}$${FIRST}:$${c}$${last}`;
  const { key } = data.cols.find((c) => c.letter === letter);
  return { v: cents(sum(data.rows.filter(keep), (r) => r[key])), f: conds.length ? `SUMIFS(${range(letter)},${conds.map(([c, ref]) => `${range(c)},${ref}`).join(',')})` : `SUM(${range(letter)})` };
}
const picks = (data, conds, keep, place) => data.cols.map(({ letter, key }) => { const x = pick(data, letter, conds, keep); return openColumn(data, S(x.v, 'money', x.f), key, keep, place); });

/** Строка «Всего» под таблицей: суммы колонок letters (номера с 0) по строкам first…n; explain(номер по порядку, ячейка) — расшифровка */
const totalRow = (title, blanks, rows, first, n, letters, explain = (i, cell) => cell) => [S(title, 'total'), ...Array.from({ length: blanks }, () => S('', 'total')),
  ...letters.map((k, i) => { const c = col(k); return explain(i, S(cents(sum(rows, (r) => cellValue(r[k] || {}))), 'totalMoney', `SUM(${c}${first}:${c}${n})`)); })];
/** Расшифровка для «Всего» под колонками денег */
const explainMoney = (data, keep, place) => (i, cell) => (i < data.cols.length ? openColumn(data, cell, data.cols[i].key, keep, place) : cell);

/**
 * «Итог» одному инвестору: столбиком, от аренды до того, кто кому должен. Главная сумма — слева и сразу на экране.
 * whole — расчёт с первого дня: только тогда есть прежний долг и итог, выплата в одном месяце бывает за прошлые.
 */
function resultBlock(data, grid, { whole, paid }) {
  const [p] = data.people;
  const all = () => true;
  const total = (key) => pick(data, letterOf(data, key), [], all);
  const line = (title, cell, hint = '', s = 'text') => { grid.push([S(title, s), cell, ...(hint ? [S(hint, 'hint')] : [])]); return grid.length; };
  const [rent, share, costs, amount] = ['rent', 'share', 'costs', 'amount'].map(total);
  grid.push([S('Итог', 'sub')]);
  line('Аренда', openColumn(data, S(rent.v, 'money', rent.f), 'rent', all), 'всего заплатили клиенты');
  const a = line(`Доля инвестора, ${p.percent} %`, S(share.v, 'money', share.f));
  const spent = openColumn(data, S(costs.v ? -costs.v : 0, 'money', `-${costs.f}`), 'costs', all);
  // Строки расходов в «Все операции» — без минуса: ровно этой суммы они не дают
  line('Расходы инвестора', { ...spent, ...(spent.to ? { to: { ...spent.to, exact: false } } : {}) }, data.cols.filter((c) => ['insurance', 'tax', 'repair', 'loan'].includes(c.key) && data.rows.some((r) => r[c.key])).map((c) => c.head.toLowerCase()).join(', '));
  if (letterOf(data, 'sale')) { const x = total('sale'); line('Выкуп машины', openColumn(data, S(x.v, 'money', x.f), 'sale', all), [...new Set(data.rows.filter((r) => r.sale).map((r) => r.car))].join(', ')); }
  const zeroed = cents(sum(data.rows.filter((r) => r.zeroed), (r) => r.amount - (r.share - r.costs + r.sale)));
  const b = grid.length;
  if (zeroed) line('Обнулённые минусы месяцев', S(zeroed, 'money', `B${b + 2}-SUM(B${a}:B${b})`));
  const n = line(whole ? 'К выплате' : 'К выплате за период', S(amount.v, 'totalMoney', amount.f), `доля минус расходы${letterOf(data, 'sale') ? ' плюс выкуп' : ''}`, 'total');
  if (paid) {
    if (whole && (p.opening || p.checked)) line(openingName(p), { ...S(p.opening, 'money'), note: openingNote(p) });
    if (p.paid) line('Выплачено', openPaid(data, false, paidSum(data, p.name, null, -1), p.name));
    const left = leftOf(data, p, null, `SUM(B${n}:B${grid.length})`);
    if (whole) line(resultName(left.v), { ...S(Math.abs(left.v), 'totalMoney', signed(left)), note: leftNote(data, amount.v, p) }, left.since ? `расчёты – с ${dmy(left.since)}` : '', 'total');
  }
  grid.push([]);
}

function totalSheet(data, full, title) {
  const nMoney = data.cols.length;
  const checked = full ? null : data.people[0].checked;
  const grid = [[S(title, 'title')], [S(`С ${dmy(data.from)} по ${dmy(data.to)}. ${checked ? `Последняя сверка – ${dmy(checked)}. ` : ''}${HINT}`, 'note')], []];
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
  // Инвестору выплаты показываем, только когда они внесены: без них итог был бы неправдой
  const paid = full || data.people.some((p) => p.paid || p.opening || p.checked);
  // Кто кому должен — только за весь расчёт: выплата в одном месяце бывает за прошлые
  const whole = data.people.every((p) => data.from <= p.start);
  if (full) {
    const more = whole ? ['Остаток на начало', 'Выплачено', 'Мы должны', 'Должен нам'] : ['Выплачено'];
    table('По инвесторам', ['Инвестор', N('Доля, %'), ...headsOf(data), ...more.map(N)], data.people, (p, n) => {
      const m = picks(data, [['A', `$A${n}`]], (r) => r.person === p.name);
      const given = openPaid(data, full, paidSum(data, p.name, `$A${n}`), p.name);
      const amount = m[nMoney - 1].v;
      const [a, b, c] = [1, 2, 3].map((i) => `${col(nMoney + i)}${n}`);
      const left = leftOf(data, p, `$A${n}`, `${a}+${b}-${c}`);
      const owes = (sign) => ({ ...S(Math.max(0, sign * left.v), 'money', `MAX(0,ROUND(${sign < 0 ? `-(${left.f})` : left.f},2))`), ...(sign * left.v > 0 ? { note: leftNote(data, amount, p) } : {}) });
      return [goTo(p.name, `person:${p.name}`), S(p.percent / 100, 'pct'), ...m, ...(whole
        ? [p.opening ? { ...S(p.opening, 'money'), note: openingNote(p) } : S(0, 'money'), given, owes(1), owes(-1)] : [given])];
    }, 1, more.length, (i, cell) => (more[i] === 'Выплачено' ? openPaid(data, full, cell) : cell));
  } else resultBlock(data, grid, { whole, paid });
  // В файле инвестора он один: колонка с его именем только занимала бы место
  const who = (p) => (full ? [p] : []);
  const [c1, c2] = full ? ['A', 'B'] : ['', 'A'];
  const conds = (n, key) => [...(full ? [['A', `$${c1}${n}`]] : []), [key, `$${c2}${n}`]];
  table('По годам', [...who('Инвестор'), 'Год', ...headsOf(data)], personYears, ({ p, y }, n) => [...who(p.name), S(Number(y), 'year'), ...picks(data, conds(n, 'B'), (r) => r.person === p.name && r.month.startsWith(y))], full ? 1 : 0);
  table('По машинам', [...who('Инвестор'), 'Машина', ...headsOf(data)], cars, (c, n) => [...who(c.person), carAt(c.person, c.car), ...picks(data, conds(n, 'D'), (r) => r.person === c.person && r.car === c.car)], full ? 1 : 0);
  const notes = [`К выплате = доля от аренды минус расходы инвестора${letterOf(data, 'sale') ? ', плюс цена машины, которую компания выкупила' : ''}.`,
    `Расходы инвестора: страховка, налоги, ремонт, запчасти и химчистка${data.rows.some((r) => r.loan) ? ', платежи по кредиту за машину и банковские расходы по нему' : ''}.`,
    'Аренда стоит в том месяце, когда за неё заплатили, расход – в месяце оплаты.'];
  if (data.lines.some((x) => x.monthly && x.group === 'loan')) notes.push('Платежи по кредиту стоят помесячно, без числа: известны сумма в месяц и с какого месяца её платят, а точный день – нет.');
  if (full) {
    for (const p of data.people) if (p.checked) notes.push(`${p.name}: ${checkedText(p)}`);
    notes.push('Допы (доставка, шлемы, кресла) и залоги в расчёт не входят. Мойка, топливо, такси и переработки – расходы компании.');
    if (data.loans.length) notes.push('Платежи по кредиту вычтены помесячно, по плану. Как их записали в кассе – лист «Кредиты в кассе»: он для сверки и в расчёт не входит.');
    for (const p of data.people) if (onlyCalc(data, p)) notes.push(`${p.name}: «Мы должны» и «Должен нам» – с ${dmy(p.debtFrom)}. Раньше – только расчёт: выплаты за те месяцы не внесены.`);
  }
  else if (checked) notes.push(checkedText(data.people[0]).replace(/^./, (c) => c.toUpperCase()));
  for (const x of data.settled) notes.push(settledText(x));
  grid.push([S('Как посчитано', 'sub')], ...notes.map((t) => [S(t, 'note')]));
  const wide = wideOf(data);
  return { name: 'Итог', widths: [...(full ? [wide.person, wide.car] : [Math.max(30, wide.car)]), ...data.cols.map((x) => x.width), ...(full ? [10.5, 11.5, 9.5, 9.5] : [])], grid, freeze: 0 };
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
function yearSheet(data, year, full) {
  const names = full ? 2 : 1; // колонки слева: инвестор и машина; в файле инвестора — только машина
  const months = monthsBetween(data.from > `${year}-01-01` ? data.from : `${year}-01-01`, data.to < `${year}-12-31` ? data.to : `${year}-12-31`);
  const cars = [...new Map(data.rows.filter((r) => r.month.startsWith(year)).map((r) => [`${r.person}|${r.car}`, r])).values()]
    .sort((a, b) => data.people.findIndex((p) => p.name === a.person) - data.people.findIndex((p) => p.name === b.person));
  // Месяц целиком до последней сверки — пусто, а не 0: деньги были, но они уже в её остатке
  const before = (person, month) => lastDay(month) < data.people.find((p) => p.name === person).from;
  const grid = [[S(`${year} год`, 'title')], [S(`0 – в этом месяце аренды и расходов не было.${cars.some((c) => months.some((m) => before(c.person, m))) ? ' Пусто – месяц вошёл в последнюю сверку.' : ''} ${HINT}`, 'note')], []];
  for (const [title, key] of [['К выплате', 'amount'], ['Аренда', 'rent'], ['Расходы инвестора', 'costs']]) {
    const letter = letterOf(data, key);
    grid.push([S(title, 'sub')]);
    const why = (cell, keep) => (key === 'amount' ? openAmount(data, cell, keep) : openColumn(data, cell, key, keep));
    const h = grid.length + 1;
    grid.push([...(full ? [S('Инвестор', 'head')] : []), S('Машина', 'head'), ...months.map((m) => S(`${m}-01`, 'headMonth')), S('Всего', 'headNum')]);
    const first = h + 1;
    const made = cars.map((c, i) => {
      const n = first + i;
      const cells = months.map((m, k) => { if (before(c.person, m)) return S(null, 'money'); const x = pick(data, letter, [...(full ? [['A', `$A${n}`]] : []), ['D', `$${col(names - 1)}${n}`], ['C', `${col(k + names)}$${h}`]], (r) => r.person === c.person && r.car === c.car && r.month === m); return why(S(x.v, 'money', x.f), (r) => r.person === c.person && r.car === c.car && r.month === m); });
      return [...(full ? [c.person] : []), c.car, ...cells, why(S(cents(sum(cells, (x) => x.v)), 'totalMoney', `SUM(${col(names)}${n}:${col(months.length + names - 1)}${n})`), (r) => r.person === c.person && r.car === c.car && r.month.startsWith(year))];
    });
    grid.push(...made, totalRow('Всего', names - 1, made, first, first + made.length - 1, Array.from({ length: months.length + 1 }, (_, i) => i + names), (i, cell) => why(cell, (r) => (i < months.length ? r.month === months[i] : r.month.startsWith(year)))), []);
  }
  const wide = wideOf(data);
  return { name: String(year), widths: [...(full ? [wide.person] : []), wide.car, ...months.map(() => 8.5), 10.5], grid, freeze: 0 };
}

function linesSheet(data, full) {
  const last = FIRST + data.lines.length - 1;
  const sums = ['rent', 'share', 'cost', 'net'];
  const lead = data.ops.findIndex(([k]) => k === sums[0]);
  const grid = [[S('Все операции', 'title')],
    [S(`${FILTERED} ${PLANNED}`, 'note')],
    [S('Итого', 'total'), ...Array.from({ length: lead - 1 }, () => S('', 'total')), ...sums.map((k) => { const c = opsLetter(data, k); return S(cents(sum(data.lines, (r) => r[k])), 'totalMoney', `SUBTOTAL(109,${c}${FIRST}:${c}${last})`); })],
    heads(data.ops.map(([, head]) => head))];
  for (const x of data.lines) {
    grid.push([dayCell(x), S(Number(x.day.slice(0, 4)), 'year'), S(`${x.day.slice(0, 7)}-01`, 'month'), ...(full ? [x.person] : []), x.car, x.kind, dateCell(x.start), dateCell(x.end), ...sums.map((k) => S(x[k], 'money')), S(x.text, full ? 'why' : 'desc'),
      ...(full ? [x.note, sourceOf(x), x.mark ? S(MARKS[x.mark] || x.mark, 'mark') : ''] : [])]);
  }
  return { key: OPS, name: 'Все операции', widths: data.ops.map(([, , width]) => width), grid, freeze: 4, filter: { row: 4, cols: data.ops.length, last } };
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
  // Кто кому должен — только за весь расчёт: выплата в одном месяце бывает за прошлые
  if (data.from <= p.start && (p.paid || p.opening || p.checked)) {
    const n = grid.length;
    const amount = cents(sum(rows, (r) => r.amount));
    const line = (title, cell, s = 'text') => grid.push([S(title, s), ...Array.from({ length: data.cols.length - 1 }, () => S('', s)), cell]);
    if (p.opening || p.checked) line(openingName(p), { ...S(p.opening, 'money'), note: openingNote(p) });
    if (p.paid) line('Выплачено', openPaid(data, true, paidSum(data, p.name, '$A$1', -1), p.name));
    const c = col(data.cols.length);
    const left = leftOf(data, p, '$A$1', `SUM(${c}${n}:${c}${grid.length})`);
    line(resultName(left.v), { ...S(Math.abs(left.v), 'totalMoney', signed(left)), note: leftNote(data, amount, p) }, 'total');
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
  return { key, name: p.name, widths: [Math.max(26, wideOf(data).car), ...data.cols.map((c) => c.width)], grid, freeze: 0, anchors };
}

function carSheet(data, car) {
  const lines = data.lines.filter((x) => x.car === car);
  const months = data.rows.filter((r) => r.person === lines[0].person && r.car === car).length;
  const grid = [];
  // Операции — на этом же листе, под таблицей: название, шапка, месяцы, «Всего», пусто, пояснение, «Операции», шапка
  const sold = lines.some((x) => x.group === 'sale');
  const place = { key: `car:${car}`, row: months + 8, last: sold ? 'I' : 'H', lines };
  carBlock(data, grid, lines[0].person, car, { style: 'title', shared: false, place });
  grid.push([S(HINT, 'note')], [S('Операции', 'sub'), '', S(PLANNED, 'note')], heads(['Дата оплаты', 'Вид', 'Начало аренды', 'Конец аренды', N('Аренда'), N('Доля'), N('Расход'), ...(sold ? [N('Выкуп')] : []), S('Описание', 'headText')]));
  if (grid.length + 1 !== place.row) throw new Error('investorBook: car sheet layout');
  for (const x of lines) grid.push([dayCell(x), x.kind, dateCell(x.start), dateCell(x.end), S(x.rent, 'money'), S(x.share, 'money'), S(x.cost, 'money'), ...(sold ? [S(x.group === 'sale' ? x.net : null, 'money')] : []), S(x.text, 'desc')]);
  // Описание длиннее колонки: справа от него пусто, текст виден целиком
  return { key: place.key, name: car, widths: [11, 17, ...data.cols.slice(1).map((c) => Math.max(c.width, 9.5))], grid, freeze: 0 };
}

/** «Выплаты»: когда и сколько отдали инвестору, начиная с остатка до начала расчёта; владельцу и админу — откуда запись */
function payoutsSheet(data, full) {
  const grid = [[S(full ? 'Выплаты инвесторам' : 'Выплаты инвестору', 'title')], [S('Суммы в батах.', 'note')], [],
    heads(['Дата', 'Инвестор', N('Выплачено'), S('Как', 'headText'), ...(full ? [S('Примечание', 'headText'), S('Откуда запись', 'headText')] : [])])];
  const first = grid.length + 1;
  if (first !== FIRST) throw new Error('investorBook: payouts sheet layout');
  const made = paidLines(data).map(({ p, x }) => [S(x.paid_on, 'day'), p.name, S(x.amount, 'money'), S(x.method || '', full ? 'why' : 'desc'), ...(full ? [S(x.note || '', 'why'), S(originText(payoutOrigin(x)), 'why')] : [])]);
  grid.push(...made, totalRow('Всего', 1, made, first, first + made.length - 1, [2]), []);
  const opening = data.people.filter((p) => p.opening);
  if (opening.length) grid.push([S('Остаток на день сверки', 'sub')], heads(['До даты', 'Инвестор', N('Долг'), S('Кто должен', 'headText')]), ...opening.map((p) => [S(p.start, 'day'), p.name, S(Math.abs(p.opening), 'money'), S(p.opening < 0 ? 'инвестор компании' : 'компания инвестору', 'desc')]));
  return { key: 'payouts', name: PAID, widths: [11, wideOf(data).person, 11, 22, ...(full ? [30, 60] : [])], grid, freeze: 4 };
}

function loansSheet(data) {
  const grid = [[S('Кредиты и взносы: как записано в кассе', 'title')], [S('Для сверки. Платежи по кредиту вычтены помесячно, колонка «Кредит». Строки ниже второй раз не вычитаются.', 'note')], [], heads(['Дата', 'Инвестор', 'Машина', N('Сумма'), S('Описание', 'headText'), 'Откуда'])];
  const first = grid.length + 1;
  const made = data.loans.map((x) => [S(x.day, 'day'), x.person, x.car, S(x.thb, 'money'), S([x.text, x.note].filter(Boolean).join(' · '), 'why'), sourceOf(x)]);
  grid.push(...made, totalRow('Всего', 2, made, first, first + made.length - 1, [3]));
  return { name: 'Кредиты в кассе', widths: [11, wideOf(data).person, wideOf(data).car, 11, 60, 17], grid, freeze: 4 };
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
  for (const x of data.after) list.push({ person: x.person, car: x.car, day: x.day, what: x.what, kind: x.kind, from: ORIGINS[x.origin] || SOURCES.ledger, acc: x.origin === 'own' || x.origin === 'group' ? 0 : x.acc, calc: 0, why: `Машину выкупили: ${x.kind === 'Аренда' ? 'аренда' : 'расходы'} после ${dmy(x.last)} – ${x.kind === 'Аренда' ? 'наша' : 'наши'}` });
  for (const x of info.skipped) {
    const row = x.day >= data.from && x.day <= data.to && (data.rows.find((r) => canonKey(r.plate) === canonKey(x.plate) && r.month === x.day.slice(0, 7)) || data.rows.find((r) => canonKey(r.plate) === canonKey(x.plate)));
    if (row && x.day >= data.people.find((p) => p.name === row.person).from) list.push({ person: row.person, car: row.car, day: x.day, what: x.text, kind: kindOf(x.cat), from: ORIGINS.acc, acc: x.thb, calc: 0, why: x.why || '' });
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
  if (!info || !data.lines.length) return null;
  const list = accountantDiff(data, info);
  const cars = [...new Map(data.rows.filter((r) => info.plates.has(canonKey(r.plate))).map((r) => [`${r.person}|${r.car}`, r])).values()]
    .sort((a, b) => data.people.findIndex((p) => p.name === a.person) - data.people.findIndex((p) => p.name === b.person) || a.car.localeCompare(b.car, 'ru'));
  const end = info.to < data.to ? info.to : data.to;
  const grid = [[S('Сравнение с отчётами бухгалтера', 'title')],
    [S(`С ${dmy(data.from > info.from ? data.from : info.from)} по ${dmy(end)}${data.people.filter((p) => p.from > data.from).map((p) => `, ${p.name} – с ${dmy(p.from)}`).join('')}. Расходы – только расходы инвестора: ремонт, страховка, налоги, кредит. Мойка, топливо, такси, допы и залоги не входят. Суммы в батах.`, 'note')], [],
    [S('По машинам', 'sub')],
    heads(['Машина', 'Инвестор', ...['Аренда у бухгалтера', 'Разница', 'Аренда в расчёте', 'Расходы у бухгалтера', 'Разница', 'Расходы в расчёте'].map(N)])];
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
      S(calc(rent), 'money', `SUMIFS(${ops(letter)},${ops(opsLetter(data, 'person'))},$B${n},${ops(opsLetter(data, 'car'))},$A${n},${ops(opsLetter(data, 'day'))},${upTo})`)];
    return [mine.length ? { ...S(c.car, 'textLink'), to: { key: 'compare', ref: `A${from + list.indexOf(mine[0])}:I${from + list.indexOf(mine[mine.length - 1])}` } } : c.car, c.person, ...pair(true, ['C', 'D', 'E'], opsLetter(data, 'rent')), ...pair(false, ['F', 'G', 'H'], opsLetter(data, 'cost'))];
  });
  grid.push(...made, totalRow('Всего', 1, made, first, first + made.length - 1, [2, 3, 4, 5, 6, 7]), [],
    [S('Что отличается', 'sub')], heads(['Машина', 'Что', 'Дата', 'Статья', 'Откуда', N('У бухгалтера'), N('Разница'), N('В расчёте'), S('Почему', 'headText')]));
  if (grid.length + 1 !== from) throw new Error('investorBook: compare sheet layout');
  list.forEach((x, i) => grid.push([x.car, S(x.what, 'wrap'), x.when ? x.when : dayCell(x), x.kind, x.from, S(x.acc, 'money'), S(cents(x.calc - x.acc), 'money', `H${from + i}-F${from + i}`), S(x.calc, 'money'), S(x.why, 'why')]));
  if (!list.length) grid.push([S('Отличий нет.', 'note')]);
  return { key: 'compare', name: 'Сравнение с бухгалтером', widths: [wideOf(data).car, 26, 15, 17, 16, 12, 10, 11, 45], grid, freeze: 0 };
}

/** «Сверка»: строки, которых в кассе нет в таком виде, и то, что ещё нужно выяснить */
function checkSheet(data) {
  const info = ledgerInfo();
  const grid = [[S('Сверка', 'title')], [S(info ? `Сверено с кассой, рабочей группой и бухгалтером: с ${dmy(info.from)} по ${dmy(info.to)}. Дальше – по записям портала и группы.` : 'Сверенных месяцев нет: всё – по записям портала и группы.', 'note')], []];
  const marked = data.lines.filter((x) => x.mark);
  if (marked.length) {
    grid.push([S('Исправлено и поделено', 'sub')], heads(['Дата', 'Машина', 'Что', N('Сумма'), S('Пояснение', 'headText')]));
    for (const x of marked) grid.push([dayCell(x), x.car, MARKS[x.mark] || x.mark, S(x.rent ?? -x.cost, 'money'), S(x.note || x.text, 'why')]);
    grid.push([]);
  }
  const names = new Set(data.rows.map((r) => canonKey(r.plate)));
  const open = (info?.questions || []).filter((x) => !(x.plates || []).length || x.plates.some((k) => names.has(canonKey(k))));
  if (open.length) {
    grid.push([S('Нужно выяснить', 'sub')], heads(['Дата', 'Машина', 'Как посчитано сейчас', N('Изменит на'), S('Что неясно', 'headText')]));
    for (const x of open) grid.push([S(x.when || '', 'wrap'), S(x.car || '', 'wrap'), S(x.now || '', 'wrap'), S(x.thb ?? null, 'money'), S(x.text || '', 'why')]);
  }
  return { name: 'Сверка', widths: [12, wideOf(data).car, 34, 11, 86], grid, freeze: 0 };
}

/** Листы книги. id — один инвестор и файл для него; без id — для владельца и админа, со всеми и со сверкой */
export async function bookSheets({ from, to, id = null }, now = Date.now()) {
  const data = await bookData({ from, to, id }, now);
  const full = !id;
  if (!data.rows.length) {
    const p = full ? null : data.people[0];
    const text = p && to < p.start ? (closedDay(reportPeople().find((x) => x.id === p.id), now) ? `Последняя сверка – ${dmy(p.start)}, отчёт – с этого дня.` : `Расчёт с инвестором – с ${dmy(p.start)}.`) : `С ${dmy(from)} по ${dmy(to)} аренды и расходов по машинам не было.`;
    return [{ name: 'Итог', widths: [60], freeze: 0, grid: [[S(full ? 'Инвесторы' : 'Отчёт инвестора', 'title')], [S([text, p?.opening ? openingNote(p) : ''].filter(Boolean).join(' '), 'note')]] }];
  }
  const years = [...new Set(data.rows.map((r) => r.month.slice(0, 4)))].sort();
  const taken = new Set();
  data.ops = opsCols(data, full);
  data.place = { key: OPS, row: FIRST, last: col(data.ops.length - 1), lines: data.lines };
  const sheets = [
    totalSheet(data, full, full ? 'Инвесторы: расчёт' : `Отчёт инвестора: ${data.people[0].name}`),
    ...(full ? data.people.filter((p) => data.rows.some((r) => r.person === p.name)).map((p) => personSheet(data, p)) : [...new Set(data.lines.map((x) => x.car))].map((c) => carSheet(data, c))),
    ...years.map((y) => yearSheet(data, y, full)), monthsSheet(data), ...(data.lines.length ? [linesSheet(data, full)] : []),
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

/**
 * Закрытая сверка одной вкладкой: итог, машины, все операции и выплаты. Только готовые числа, без формул: после закрытия она
 * не меняется. data — bookData() за период сверки, c — { from, day, opening, share, costs, sale, paid, balance, settle }
 */
export function closingTab(data, c, now = Date.now()) {
  const [p] = data.people;
  const name = `Сверка ${dmy(c.day)}`;
  const grid = [[S(`${name}: ${p.name}`, 'title')],
    [S(`С ${dmy(c.from)} по ${dmy(c.day)}. Закрыта ${dmy(dayOf(now))}, дальше не меняется. Суммы в батах.`, 'note')], [], [S('Итог', 'sub')]];
  const line = (title, v, s = 'text', hint = '') => grid.push([S(title, s), S(v, s === 'total' ? 'totalMoney' : 'money'), ...(hint ? [S(hint, 'hint')] : [])]);
  line(`Остаток на ${dmy(c.from)}`, c.opening, 'text', c.opening ? (c.opening < 0 ? 'инвестор был должен компании' : 'компания была должна инвестору') : '');
  line(`Доля инвестора, ${p.percent} % от аренды`, c.share, 'text', `аренда ${money(c.rent)}`);
  line('Расходы инвестора', c.costs ? -c.costs : 0);
  const zeroed = cents(c.earned - c.share + c.costs - c.sale);
  if (zeroed) line('Обнулённые минусы месяцев', zeroed);
  if (c.sale) line('Выкуп машины', c.sale);
  if (c.paid) line('Выплачено', -c.paid);
  line(resultName(c.balance), Math.abs(c.balance), 'total');
  grid.push([S(c.settle === 'paid' ? 'Рассчитались, остаток – ноль.' : c.balance ? 'Остаток перешёл в следующий период.' : '', 'note')], []);
  const cars = [...new Map(data.rows.map((r) => [r.car, r])).keys()].sort((a, b) => a.localeCompare(b, 'ru'));
  if (cars.length) {
    const value = (rows, key) => S(cents(sum(rows, (r) => r[key])), 'money');
    grid.push([S('По машинам', 'sub')], heads(['Машина', ...headsOf(data)]), ...cars.map((car) => [car, ...data.cols.map(({ key }) => value(data.rows.filter((r) => r.car === car), key))]),
      [S('Всего', 'total'), ...data.cols.map(({ key }) => S(value(data.rows, key).v, 'totalMoney'))], []);
  }
  if (data.lines.length) {
    grid.push([S('Операции', 'sub'), '', S(PLANNED, 'note')], heads(['Машина', 'Дата оплаты', 'Вид', 'Начало аренды', 'Конец аренды', N('Аренда'), N('Доля'), N('Расход'), S('Описание', 'headText')]),
      ...data.lines.map((x) => [x.car, dayCell(x), x.kind, dateCell(x.start), dateCell(x.end), S(x.rent ?? (x.group === 'sale' ? x.net : null), 'money'), S(x.share, 'money'), S(x.cost, 'money'), S(x.text, 'desc')]), []);
  }
  if (p.payouts.length) grid.push([S('Выплаты', 'sub')], heads(['Дата', N('Выплачено'), S('Как', 'headText')]), ...p.payouts.map((x) => [S(x.paid_on, 'day'), S(x.amount, 'money'), S(x.method || '', 'desc')]));
  return { name, widths: [Math.max(36, wideOf(data).car), 11, 17, 11, 11, ...Array.from({ length: Math.max(4, data.cols.length - 4) }, () => 11)], grid, freeze: 0 };
}

/* ------------------------------------------------------------------- Excel */

/** С какого дня книга: общая — с начала сверенного расчёта, у инвестора — с последней сверки */
function bookStart(id, now) {
  const person = id ? reportPeople().find((p) => p.id === Number(id)) : null;
  return (person && closedDay(person, now)) || reportStart() || reportPeople().map((p) => accountDay(p, now)).sort()[0] || null;
}

/** «all.2026-01-01.2026-12-31» → { id, from, to }: одним словом — чтобы файл открывался по ссылке на 10 минут (fileLinks.js) */
export function parseBookId(raw, now = Date.now()) {
  const [who, a, b] = String(raw || '').split('.');
  if (!isIso(a) || !isIso(b) || a > b || !(who === 'all' || Number(who) > 0)) throw new HttpError(400, 'bad_request');
  const id = who === 'all' ? null : Number(who);
  const min = bookStart(id, now) || a;
  const end = lastDay(dayOf(now).slice(0, 7));
  const from = a < min ? min : a;
  const to = b > end ? end : b;
  // Весь период раньше первого дня инвестора: файл откроется и скажет, с какого дня расчёт
  if (from > to && a <= to && id) return { id, from: a, to };
  if (from > to) throw new HttpError(400, 'bad_period');
  return { id, from, to };
}

export async function investorExcel(staff, req, res, url) {
  const now = Date.now();
  // Инвестор скачивает только свой отчёт (кнопка в его кабинете); чужие и общий — владелец и админ
  const asked = Number(String(url.searchParams.get('id') || '').split('.')[0]) || 0;
  const own = asked > 0 && asked === Number(staff.staffId) && (staff.investorPercent ?? null) !== null;
  if (!own) needBoss(staff);
  const { id, from: begin, to } = parseBookId(url.searchParams.get('id'), now);
  const person = id ? reportPeople().find((p) => p.id === id) : null;
  if (id && !person) throw new HttpError(404, 'unknown_investor');
  // Себе — не раньше первого дня своего счёта: до него машины могли быть нашими
  const from = own && begin < accountDay(person, now) ? accountDay(person, now) : begin;
  if (own && from > to) throw new HttpError(400, 'bad_period');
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
  // frozen — в таблице закрытые сверки: сама она больше не обновляется
  return { ...(who && closings?.of(who).some((c) => !c.undone_at) ? { frozen: true } : {}), link: s.id ? `https://docs.google.com/spreadsheets/d/${s.id}/edit` : null, at: s.at || null, error: s.error || null, robot: robotEmail() };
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
  if (id !== sheetState(who).id) { saveState({ id, tabs: [], at: null, error: null }, who); if (who) closings?.forget(who); }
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
    verticalAlignment: 'TOP', ...(x.wrap ? { wrapStrategy: 'WRAP' } : {}), ...(x.align ? { horizontalAlignment: x.align.toUpperCase() } : {}),
    ...(x.indent ? { padding: { top: 2, right: 3, bottom: 2, left: 3 + 9 * x.indent } } : {}) // отступ от числа слева, как в Excel
  };
  return { ...(value ? { userEnteredValue: value } : {}), userEnteredFormat: format, ...(c.note ? { note: c.note } : {}) };
}

/** Листы, которые бывают только в общей таблице */
const OURS_ONLY = ['Сравнение с бухгалтером', 'Кредиты в кассе', 'Сверка'];

/**
 * Таблица посчитала не то, что мы (или «#REF!» вместо суммы) — записать туда само число: неверной суммы в таблице не бывает.
 * У каждой формулы рядом лежит готовое число (cell.v), с ним и сверяем. Возвращает, сколько ячеек пришлось поправить
 */
async function fixSheetNumbers(id, sheets, have) {
  const quote = (name) => encodeURIComponent(`'${name.replace(/'/g, "''")}'`);
  const res = await sheetsCall(id, 'GET', `/values:batchGet?valueRenderOption=UNFORMATTED_VALUE&${sheets.map((s) => `ranges=${quote(s.name)}`).join('&')}`);
  const bad = sheets.flatMap((s, i) => {
    const got = res.valueRanges?.[i]?.values || [];
    return s.grid.flatMap((r, row) => (r || []).flatMap((c, k) => {
      const want = c?.f ? cellValue(c) : null;
      return typeof want === 'number' && !(Math.abs(got[row]?.[k] - want) < 0.05) ? [{ at: `'${s.name}'!${col(k)}${row + 1}`, sheetId: have.get(s.name), row, k, want }] : [];
    }));
  });
  if (!bad.length) return 0;
  console.error(`Investors → Google: ${bad.length} formula(s) went wrong, numbers written instead: ${bad.slice(0, 8).map((x) => x.at).join(', ')}`);
  await sheetsCall(id, 'POST', ':batchUpdate', { requests: bad.map((x) => ({ updateCells: { start: { sheetId: x.sheetId, rowIndex: x.row, columnIndex: x.k }, rows: [{ values: [{ userEnteredValue: { numberValue: x.want } }] }], fields: 'userEnteredValue' } })) });
  return bad.length;
}

/** Вкладки файла: Map(название → номер) и язык таблицы. В файле инвестора листов про других быть не должно: не тот файл — не пишем */
async function tabsOf(id, who) {
  const meta = await sheetsCall(id, 'GET', '?fields=properties.locale,sheets.properties(sheetId,title,index)');
  const have = new Map((meta.sheets || []).map((s) => [s.properties.title, s.properties.sheetId]));
  if (who) {
    const alien = new Set([...OURS_ONLY, ...reportPeople().filter((p) => p.id !== who).map((p) => tabTitle(p.name))]);
    const tab = [...have.keys()].find((t) => alien.has(t));
    if (tab) throw Object.assign(new Error('the file has sheets about other investors'), { code: 'mixed' });
  }
  return { have, locale: meta.properties?.locale };
}

/** Записать листы во вкладки с теми же названиями: чего нет — создать. drop — свои прежние вкладки, которых в книге больше нет */
async function writeTabs(id, sheets, { have, locale }, drop = []) {
  const missing = sheets.filter((s) => !have.has(s.name));
  if (missing.length) {
    const res = await sheetsCall(id, 'POST', ':batchUpdate', { requests: missing.map((s) => ({ addSheet: { properties: { title: s.name } } })) });
    for (const r of res.replies || []) if (r.addSheet) have.set(r.addSheet.properties.title, r.addSheet.properties.sheetId);
  }
  // Сначала размеры всех листов, потом формулы: на столбец, которого в соседнем листе ещё нет, Google навсегда ставит #REF!
  const requests = sheets.flatMap((s, index) => {
    const sheetId = have.get(s.name);
    return [
      { clearBasicFilter: { sheetId } },
      { updateSheetProperties: { properties: { sheetId, index, gridProperties: { rowCount: s.grid.length + 20, columnCount: Math.max(s.widths.length, 6), frozenRowCount: s.freeze || 0, hideGridlines: true } }, fields: 'index,gridProperties(rowCount,columnCount,frozenRowCount,hideGridlines)' } }
    ];
  });
  sheets.forEach((s) => {
    const sheetId = have.get(s.name);
    requests.push(
      { updateCells: { range: { sheetId }, fields: 'userEnteredValue,userEnteredFormat,note' } },
      { updateCells: { start: { sheetId, rowIndex: 0, columnIndex: 0 }, rows: s.grid.map((r) => ({ values: (r || []).map((c) => googleCell(c, locale, (name) => have.get(name))) })), fields: 'userEnteredValue,userEnteredFormat,note' } },
      ...s.widths.map((w, i) => ({ updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: i, endIndex: i + 1 }, properties: { pixelSize: Math.round(w * 7.5) }, fields: 'pixelSize' } })),
      ...(s.filter ? [{ setBasicFilter: { filter: { range: { sheetId, startRowIndex: s.filter.row - 1, endRowIndex: s.filter.last, startColumnIndex: 0, endColumnIndex: s.filter.cols } } } }] : [])
    );
  });
  // Инвестора убрали или год ушёл из периода — вкладка, которую создали мы, больше не нужна
  const names = sheets.map((s) => s.name);
  for (const t of drop) if (!names.includes(t) && have.has(t)) requests.push({ deleteSheet: { sheetId: have.get(t) } });
  await sheetsCall(id, 'POST', ':batchUpdate', { requests });
  return fixSheetNumbers(id, sheets, have);
}

/** Закрытые сверки инвестора подключает investorClosings.js: прямой импорт замкнул бы модули в круг */
let closings = null;
export const setClosings = (x) => { closings = x; };

/**
 * Таблица инвестора после закрытой сверки. Прежние вкладки в последний раз пишем за эту сверку и подписываем её днём — дальше
 * они не меняются (и комментарии в них целы). Каждая сверка — своя вкладка, первой в файле. Отменили — вкладку помечаем
 */
async function pushClosings(who, now) {
  const state = sheetState(who);
  const tabs = await tabsOf(state.id, who);
  const all = closings.of(who);
  const live = (state.tabs || []).filter((t) => tabs.have.has(t));
  const first = all.find((c) => !c.undone_at);
  if (live.length && first) {
    const { sheets } = closings.book(first);
    await writeTabs(state.id, sheets, tabs, live);
    const mark = `${dm(first.day)}.${first.day.slice(2, 4)}`;
    await sheetsCall(state.id, 'POST', ':batchUpdate', { requests: sheets.map((s) => ({ updateSheetProperties: { properties: { sheetId: tabs.have.get(s.name), title: `${s.name} ${mark}` }, fields: 'title' } })) });
    for (const s of sheets) { tabs.have.set(`${s.name} ${mark}`, tabs.have.get(s.name)); tabs.have.delete(s.name); }
    if (sheetState(who).id === state.id) saveState({ tabs: [] }, who);
  }
  let added = 0;
  for (const c of all) {
    if (c.undone_at || c.sheet_gid) continue;
    const { tab } = closings.book(c);
    await writeTabs(state.id, [tab], tabs);
    closings.placed(c.id, tabs.have.get(tab.name));
    added += 1;
  }
  const gone = all.filter((c) => c.undone_at && c.sheet_gid && [...tabs.have.values()].includes(c.sheet_gid));
  if (gone.length) {
    await sheetsCall(state.id, 'POST', ':batchUpdate', { requests: gone.map((c) => ({ updateSheetProperties: { properties: { sheetId: c.sheet_gid, title: `Сверка ${dmy(c.day)} – отменена ${c.id}` }, fields: 'title' } })) });
    for (const c of gone) closings.placed(c.id, null);
  }
  if (sheetState(who).id === state.id) saveState({ at: new Date(now).toISOString(), error: null, version: version.commit }, who);
  return { status: 'ok', added };
}

/** Записать книгу в таблицу: свои вкладки создать или переписать, лишние свои убрать; чужие вкладки не трогаем */
export async function writeInvestorSheet(now = Date.now(), who = null) {
  const { id, tabs: mine = [] } = sheetState(who);
  if (!id) return { status: 'off' };
  // У инвестора есть закрытая сверка — дальше файл только пополняется сверками, текущие цифры — в портале
  if (who && closings?.of(who).length) return pushClosings(who, now);
  const min = bookStart(who, now);
  if (!min) return { status: 'empty' };
  const sheets = await bookSheets({ from: min, to: lastDay(dayOf(now).slice(0, 7)), id: who }, now);
  const fixed = await writeTabs(id, sheets, await tabsOf(id, who), mine);
  const names = sheets.map((s) => s.name);
  // Пока писали, подключили другой файл — отметка не про него
  if (sheetState(who).id === id) saveState({ tabs: names, at: new Date(now).toISOString(), error: null, version: version.commit }, who);
  return { status: 'ok', tabs: names.length, fixed };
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

/** Обновить таблицы, которые устарели: новая версия портала, прошла ошибка или больше суток */
export function updateInvestorSheets() {
  const old = (s) => s.id && (!s.at || s.error || s.version !== version.commit || Date.now() - Date.parse(s.at) > 23 * 3600000);
  // После закрытой сверки таблица не меняется: пишем, только пока в неё не попала новая сверка или отмена
  const due = (who) => { const s = sheetState(who); return who && closings?.of(who).length ? s.id && (s.error || closings.waiting(who) || s.tabs?.length) : old(s); };
  if (robotEmail()) for (const who of sheetOwners()) if (due(who)) refreshInvestorSheet(Date.now(), who);
}

/**
 * Раз в сутки, после выкатки и сразу после подключения таблицы обновляются сами. После выкатки — сразу за разовыми
 * правками (index.js), через 10 минут — запасная попытка; не получилось — следующая через 3 часа
 */
export function startInvestorSheet() {
  setTimeout(updateInvestorSheets, 10 * 60 * 1000).unref();
  setInterval(updateInvestorSheets, 3 * 3600000).unref();
}
