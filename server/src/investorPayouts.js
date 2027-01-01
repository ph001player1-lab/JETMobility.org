/**
 * ============================================================================
 * Выплаты инвесторам: Аналитик ⑦ находит их в записях бухгалтера сам
 * ============================================================================
 * Решение владельца 24.12: кнопка «Записать выплату» остаётся, но ждать её не нужно — выплата
 * записывается и по факту: расход в портале, «Expense:» рабочей группы, касса WS, таблица
 * бухгалтера, сообщение в финансовой или рабочей группе.
 *
 * Что считаем выплатой инвестору:
 *  - запись названа выплатой: статья «Выплаты владельцам машин», слово «инвестор» (или «partnership»);
 *  - и ясно, кому: госномер машины инвестора (inv_plate, 96) или его имя (inv_name, 93).
 *    Одного имени мало: у инвестора и сотрудника имена бывают одинаковые;
 *  - выплата названа, а кому — непонятно: вопрос бухгалтеру в финансовой группе (inv_ask);
 *  - запись с номером чужой машины (доля другого владельца) или аренда офиса — не выплата инвестору.
 * Одни и те же деньги в двух местах (расход и таблица бухгалтера, кнопка и расход) — одна выплата:
 * та же сумма (±1 %) рядом по дате; остальные записи о ней связываются с ней (в прибыли она не вычитается
 * дважды). Новых расходов не создаёт и суммы не меняет.
 * Выплата в месяце начала расчётов — за месяц до них: в счёт не идёт, если в записи не назван другой месяц.
 * Удалили найденную выплату — запись больше не предлагается (inv_pay_no:<запись>). Исчезла сама запись
 * (расход удалили, таблицу исправили) — через 6 часов убираем и выплату.
 */
import * as db from './db.js';
import { DAY_MS, bangkokDay, digits } from './util.js';
import { investors, staffById } from './access.js';
import { currentRates, valueOf, expenseNotes } from './finance.js';
import { ratesOn } from './fxDays.js';
import { portalExpensesBetween } from './operations.js';
import { canonKey } from './plateAlias.js';
import { investorCars, wsOwnerRows, payoutBySrc, payoutById, payoutsOf, sourcesOf, linkSource, recordFoundPayout, undoFoundPayout, withdrawFoundPayout, sameSum, SAME_DAYS } from './investor.js';

export const INVPAY_RULES = { inv_plate: 96, inv_name: 93, inv_ask: 60 };
const OK_DAYS = 14;                   // две недели без возражений — подтвердилась
const GONE_MS = 6 * 3600000;          // запись исчезла: ждём, вдруг её перечитывают

let Q = null;
const q = () => Q || (Q = {
  tables: db.raw.prepare("SELECT id, day, data FROM fin_reports WHERE source != 'portal' AND status = 'parsed' AND data IS NOT NULL AND day >= ? ORDER BY ts, id"),
  finTexts: db.raw.prepare(`SELECT id, ts, author_name, text FROM fin_reports WHERE source = 'wa' AND kind = 'text' AND status = 'note' AND ts >= ?
    AND instr(COALESCE(text, ''), '[portal ') = 0 AND text LIKE '%' || ? || '%'`),
  waTexts: db.raw.prepare(`SELECT id, ts, author_name, text FROM wa_messages WHERE ts >= ? AND COALESCE(status, '') != 'ignored'
    AND instr(COALESCE(text, ''), '[portal ') = 0 AND text LIKE '%' || ? || '%'`),
  expense: db.raw.prepare('SELECT 1 FROM expenses WHERE id = ? AND deleted_at IS NULL'),
  message: db.raw.prepare("SELECT 1 FROM wa_messages WHERE id = ? AND COALESCE(status, '') != 'ignored'")
});

const round = (n) => Math.round(Number(n) || 0);
const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const daysApart = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / DAY_MS;

const PAYOUT = /\binvest(?:or|ors|ment|er)?\b|инвестор|นักลงทุน|\bpartner\s?-?ship\b/i;
const PAID = /\b(?:paid|pay(?:ing|ment|out)?|sent|transfer(?:red)?|gave|give)\b|выплат|оплат|перев[её]л|перевод|отдал|จ่าย|โอน/i;
const OFFICE = /\boffice\b|\bоффис|офис|สำนักงาน|\brental of\b/i;
const FREE_WORDS = ['invest', 'инвест', 'Инвест', 'นักลงทุน'];
// «May» — только с большой буквы: «may» бывает глаголом
const MONTHS = [/\bjan(?:uary)?\b|январ|ม\.?ค\.|มกราคม/i, /\bfeb(?:ruary)?\b|феврал|ก\.พ\.|กุมภาพันธ์/i, /\bmar(?:ch)?\b|март|มี\.?ค\.|มีนาคม/i, /\bapr(?:il)?\b|апрел|เม\.?ย\.|เมษายน/i,
  /\bMay\b|(?<!\p{L})[Мм]а[йя](?!\p{L})|พ\.ค\.|พฤษภาคม/u, /\bjune?\b|июн|มิ\.?ย\.|มิถุนายน/i, /\bjuly?\b|июл|ก\.ค\.|กรกฎาคม/i, /\baug(?:ust)?\b|август|ส\.ค\.|สิงหาคม/i,
  /\bsept?(?:ember)?\b|сентябр|ก\.ย\.|กันยายน/i, /\boct(?:ober)?\b|октябр|ต\.ค\.|ตุลาคม/i, /\bnov(?:ember)?\b|ноябр|พ\.ย\.|พฤศจิกายน/i, /\bdec(?:ember)?\b|декабр|ธ\.ค\.|ธันวาคม/i];

/** Выплата за время до начала расчётов: назван месяц раньше начала или деньги отданы в самом первом месяце */
export function beforeStart(row, since) {
  const paidIn = row.day.slice(0, 7);
  const named = MONTHS.flatMap((re, i) => {
    if (!re.test(row.text || '')) return [];
    const mm = String(i + 1).padStart(2, '0');
    const year = Number(paidIn.slice(0, 4));
    return [`${year}-${mm}` <= paidIn ? `${year}-${mm}` : `${year - 1}-${mm}`];
  });
  return named.length ? named.every((m) => m < since) : paidIn <= since;
}

/* ------------------------------------------------------------ Кому */

const LAT = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p',
  р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
const words = (s) => String(s || '').toLowerCase().split(/[^\p{L}]+/u).filter((w) => w.length >= 3).map((w) => [...w].map((c) => LAT[c] ?? c).join(''));

/** Чья машина в записи: { ids: Set инвесторов, other: в записи чужая машина } */
function byPlate(row, cars) {
  const ids = new Set();
  if (row.plate) {
    // «276, 1839» — две машины одной строкой; среди них чужая — кому сколько, непонятно (mixed)
    const whole = cars.get(canonKey(row.plate));
    const list = whole ? [whole] : String(row.plate).split(/\D+/).filter(Boolean).map((n) => cars.get(canonKey(n)) || null);
    for (const car of list) if (car) ids.add(car.id);
    return { ids, other: !ids.size, mixed: ids.size > 0 && list.includes(null) };
  }
  const text = String(row.text || '');
  for (const [key, car] of cars) {
    const n = digits(key);
    if (!n) continue;
    // «#744»; без решётки — только 4 цифры и больше, и не сама сумма
    if (new RegExp(`#\\s?${n}(?!\\d)`).test(text) || (n.length >= 4 && Number(n) !== row.thb && new RegExp(`(?<![\\d.,])${n}(?![\\d.,]*\\d)`).test(text))) ids.add(car.id);
  }
  return { ids, other: !ids.size && /#\s?\d{2,5}(?!\d)/.test(text) };
}

function byName(row, people) {
  const has = new Set(words(row.text));
  return new Set(people.filter((p) => words(p.name).some((w) => !w.startsWith('invest') && has.has(w))).map((p) => p.id));
}

/* ------------------------------------------------------------ Где искать */

/** Записи, похожие на выплату: [{ src, type, day, thb, plate, text, sure }]; sure — это точно выплата (статья) */
function payRows(fromIso) {
  const { rates } = currentRates();
  const start = Date.parse(`${fromIso}T00:00:00+07:00`);
  const since = new Date(start).toISOString();
  const out = [];
  for (const e of portalExpensesBetween(start, Date.now() + DAY_MS)) {
    out.push({ src: `expense:${e.id}`, day: bangkokDay(e.at), thb: round(e.thb), plate: e.plate || '', text: e.note || '', sure: e.category === 'owners' });
  }
  const notes = expenseNotes().filter((n) => n.at >= start);
  for (const n of notes) out.push({ src: `note:${n.id}`, day: bangkokDay(n.at), thb: round(n.thb), plate: n.plate || '', text: n.text, sure: n.category === 'owners' });
  for (const r of wsOwnerRows(fromIso)) out.push({ src: r.src, day: bangkokDay(r.at), thb: round(r.thb), plate: r.plate, text: r.text, sure: true });
  // Таблица бухгалтера: за день — последняя (исправленную присылают ещё раз), как в «Закрытии дня»
  const tables = new Map();
  for (const r of q().tables.all(fromIso)) tables.set(r.day, r);
  const same = new Map();
  for (const r of tables.values()) {
    let data = {};
    try { data = JSON.parse(r.data) || {}; } catch { continue; }
    (data.expenses || []).forEach((x) => {
      const amount = Number(String(x.amount ?? '').replace(/[^\d.]/g, '')) || 0;
      const thb = round(!x.currency || x.currency === 'THB' ? amount : amount * (ratesOn(r.day, rates)[x.currency] || 0));
      const text = [x.category, x.vehicle, x.text].filter(Boolean).join(' · ');
      // Ключ — по содержанию строки: у исправленной таблицы другой номер
      const base = `fin:${r.day}:${amount}${x.currency || ''}:${digits(x.plate || '')}`;
      const nth = same.get(base) || 0;
      same.set(base, nth + 1);
      out.push({ src: nth ? `${base}:${nth}` : base, day: r.day, thb, plate: x.plate || '', text, sure: /partner\s?-?ship|\bowner\b/i.test(String(x.category || '')) });
    });
  }
  // Простые сообщения: «Paid investor Anna 13,395» — слово «инвестор», «заплатили» и сумма
  const seen = new Set(notes.map((n) => String(n.id)));
  const free = (type, r) => {
    const id = `${type}:${r.id}`;
    if (seen.has(String(r.id)) || seen.has(id) || !PAYOUT.test(r.text) || !PAID.test(r.text) || /\?\s*$/.test(r.text)) return;
    seen.add(id);
    const line = String(r.text).split('\n').find((l) => valueOf(l, ratesOn(r.ts, rates)).thb >= 100);
    if (line) out.push({ src: id, day: bangkokDay(Date.parse(r.ts)), thb: valueOf(line, ratesOn(r.ts, rates)).thb, plate: '', text: r.text, sure: false });
  };
  for (const w of FREE_WORDS) {
    for (const r of q().finTexts.all(since, w)) free('fintext', r);
    for (const r of q().waTexts.all(since, w)) free('msg', r);
  }
  return out.filter((r) => r.thb > 0 && (r.sure || PAYOUT.test(r.text)) && !OFFICE.test(r.text));
}

const typeOf = (src) => String(src || '').split(':')[0];

/* ------------------------------------------------------------ Предложения Аналитика */

/** Найти выплаты: уверенно — props, кому — непонятно — hyps (вопрос бухгалтеру) */
export function invPayProposals(now, props, push) {
  const cars = investorCars();
  if (!cars.size) return;
  const ids = new Set([...cars.values()].map((c) => c.id));
  const people = investors().filter((p) => ids.has(p.id));
  // Старые «выплаты владельцу» за сверенные месяцы — взносы за машину, а не доля: ищем с дня, когда долг пошёл в баланс
  const sinceMonth = (p) => (p?.investorDebtFrom || p?.investorCheckedOn || p?.investorSince)?.slice(0, 7);
  const since = people.map(sinceMonth).filter(Boolean).sort()[0] || bangkokDay(now).slice(0, 7);
  const sinceFor = (who) => (who.size === 1 && sinceMonth(people.find((p) => who.has(p.id)))) || since;
  // Была сверка: запись о выплате по этот день включительно — уже в её остатке, позже — выплата, за какой бы месяц ни была
  const checkedOf = (who) => { const days = [...who].map((id) => { const p = people.find((x) => x.id === id); return p?.investorDebtFrom ? null : p?.investorCheckedOn; }); return days.length && days.every(Boolean) ? days.sort()[0] : null; };
  const early = (row, who) => { const day = checkedOf(who); return day ? row.day <= day : beforeStart(row, sinceFor(who)); };
  const rows = payRows(`${since.slice(0, 7)}-01`);
  const present = new Set(rows.map((r) => r.src));
  const no = (src) => db.getSetting(`inv_pay_no:${src}`);
  // Уже записанные выплаты и записи, про которые ответили «не выплата»: та же сумма рядом по дате
  // из ДРУГОГО места — те же деньги. В одном месте две одинаковые суммы — две выплаты
  const known = people.flatMap((p) => payoutsOf(p.id).map((x) => ({ id: x.id, staffId: p.id, found: x.found, thb: x.amount, day: x.paid_on, srcs: sourcesOf(x) })));
  for (const row of rows) if (no(row.src) && !payoutBySrc(row.src)) known.push({ no: true, thb: row.thb, day: row.day, srcs: [row.src] });
  const twin = (row, ids) => known.filter((k) => !k.srcs.includes(row.src) && !k.srcs.some((s) => typeOf(s) === typeOf(row.src) && present.has(s))
    && sameSum(k.thb, row.thb) && daysApart(k.day, row.day) <= SAME_DAYS && (!ids.size || !k.staffId || ids.has(k.staffId)))
    .sort((x, y) => Number(Boolean(x.no)) - Number(Boolean(y.no)) || daysApart(x.day, row.day) - daysApart(y.day, row.day))[0];
  for (const row of rows) {
    if (payoutBySrc(row.src)) continue;
    const plate = byPlate(row, cars);
    if (plate.other) continue;
    const named = byName(row, people);
    const who = plate.ids.size ? plate.ids : named;
    const k = twin(row, who);
    // «2» — связь с выплатой отменили: больше не связываем
    if (k?.id && no(row.src) !== '2' && (k.srcs.length || who.size !== 1 || no(row.src))) { linkSource(k.id, row.src); k.srcs.push(row.src); continue; }
    if (no(row.src) || (k && !(k.id && !k.srcs.length)) || early(row, who)) continue;
    const pay = { src: row.src, day: row.day, thb: row.thb, plate: row.plate || '', text: clip(row.text, 200) };
    const list = people.map((p) => ({ id: p.id, name: p.name, plates: [...cars].filter(([, c]) => c.id === p.id).map(([n]) => n) }));
    const base = { key: `invpay:${row.src}`, kind: 'invpay', target: `invpay:${row.src}` };
    // Внесена кнопкой — запись свяжется с ней; следующая запись о тех же деньгах — тоже
    if (k) k.srcs.push(row.src);
    known.push({ thb: row.thb, day: row.day, staffId: who.size === 1 ? [...who][0] : null, srcs: [row.src] });
    // Номер одного инвестора, а имя другого — спросить
    const clash = plate.mixed || (plate.ids.size === 1 && named.size && ![...named].some((id) => plate.ids.has(id)));
    if (who.size === 1 && !clash) {
      const id = [...who][0];
      const rule = plate.ids.size ? 'inv_plate' : 'inv_name';
      const person = people.find((p) => p.id === id);
      props.push({ ...base, rule, confidence: INVPAY_RULES[rule], data: { pay, staffId: id, name: person.name, people: list } });
    } else {
      push({ hyp: { ...base, rule: 'inv_ask', confidence: INVPAY_RULES.inv_ask, data: { pay, people: list, best: who.size === 1 ? String([...who][0]) : null } } });
    }
  }
  withdrawGone(known.filter((k) => k.found && k.day >= `${since.slice(0, 7)}-01`), present, now);
}

/** Выплата, найденная по записи, которой больше нет: ждём 6 часов (таблицу могут перечитывать) и убираем */
function withdrawGone(found, present, now) {
  for (const k of found) {
    const key = `inv_pay_gone:${k.id}`;
    const seen = db.getSetting(key);
    if (k.srcs.some((s) => present.has(s))) { if (seen) db.setSetting(key, ''); continue; }
    if (!seen) { db.setSetting(key, String(now)); continue; }
    if (now - Number(seen) < GONE_MS) continue;
    if (withdrawFoundPayout(k.id)) console.log(`Investor payout #${k.id} withdrawn: its record is gone`);
    db.setSetting(key, '');
  }
}

/** Запись есть и выплатой ещё не стала; вопрос не нужен и тогда, когда такую же выплату внесли кнопкой */
export function invPayValid(d) {
  const { src, thb, day } = d.pay || {};
  if (!src || payoutBySrc(src) || db.getSetting(`inv_pay_no:${src}`)) return false;
  const [type, id] = [typeOf(src), src.slice(typeOf(src).length + 1)];
  if (type === 'expense' && !q().expense.get(Number(id))) return false;
  if ((type === 'note' || type === 'msg') && !q().message.get(id)) return false;
  if (d.staffId) return staffById(d.staffId)?.investorPercent !== null && staffById(d.staffId)?.investorPercent !== undefined;
  return !(d.people || []).some((p) => payoutsOf(p.id).some((x) => !x.src && sameSum(x.amount, thb) && daysApart(x.paid_on, day) <= SAME_DAYS));
}

/** Записать найденную выплату; true — сделано (номер выплаты — в d.payout для «Отменить») */
export function invPayApply(d, by, staffId = d.staffId) {
  if (!staffById(staffId)) return false;
  const r = recordFoundPayout({ staffId, amount: d.pay.thb, day: d.pay.day, note: d.pay.text, src: d.pay.src, by });
  d.payout = { id: r.id, linked: r.linked };
  console.log(`Investor payout ${d.pay.thb} THB to #${staffId} from ${d.pay.src}${r.linked ? ' (linked to the button entry)' : ''}`);
  return true;
}

/** Ответили «не выплата инвестору»: та же сумма из другого места тоже не предлагается */
export function invPayReject(d) { if (d.pay?.src) db.setSetting(`inv_pay_no:${d.pay.src}`, '1'); }

/** «Отменить»: убрать выплату (или связь) и больше эту запись не предлагать */
export function invPayUndo(d) {
  const sources = d.payout ? undoFoundPayout(d.payout) : null;
  if (!sources) return false;
  // «2» — выплата внесена кнопкой, отменили только связь: заново не связываем
  for (const src of new Set([d.pay.src, ...sources])) db.setSetting(`inv_pay_no:${src}`, d.payout.linked ? '2' : '1');
  return true;
}

/** Проверка: выплату удалили — не подтвердилось; две недели без возражений — подтвердилась */
export function invPayVerdict(d, appliedAt, now) {
  if (!payoutById(d.payout?.id)) return 'wrong';
  return now - Date.parse(appliedAt) > OK_DAYS * DAY_MS ? 'ok' : null;
}
