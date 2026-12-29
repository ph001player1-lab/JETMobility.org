/**
 * Как пришли деньги отчёта: через кассу бухгалтера или мимо неё (решение владельца 25.12 — «сверять наличные с наличными»).
 *
 * Бухгалтер считает наличные в офисе. Переводы Алексею (рубли, USDT, баты) и на счёт компании она не видит,
 * поэтому раньше каждая такая оплата выглядела в сверке как разница. Здесь деньги операции делятся на части:
 *   cash     — наличные: их и сравниваем с отчётом бухгалтера;
 *   transfer — перевод: на какой счёт (account), сколько, какая машина;
 *   early    — оплачено раньше, при брони;
 *   debt     — клиент ещё должен.
 * Сумма частей равна деньгам операции (залог валютой — по записи бухгалтера: 500 $ в отчёте группы названы «15,000 thb»).
 * Способ берём из строк отчёта («transferred to company account»,
 * «Rus card», «630 usdt»); если он не назван — считаем наличными, чтобы сверка показала вопрос, а не спрятала его.
 * Часть, которую подтверждает запись бухгалтера, — на день её записи (отчёт группы бывает позже).
 */

import * as db from './db.js';
import { amountsIn, moneyParts } from './journal/parse.js';
import { lidPhones } from './journal/journal.js';
import { allStaff } from './access.js';
import { bangkokDay, digits } from './util.js';
import { markWays } from './accountMarks.js';
import { joinNote } from './expenseNote.js';

const OWNER = /alex|алекс|boss|босс|kokon/i;
const COMPANY = /company|jet ?mobility|счёт компании|счет компании/i;
const CASH = /\bcash\b|налич|เงินสด/i;
// Деньги получены, а не обещаны
const GOT = /received|получено|transferred|already|payment|extension|month\s*:/i;
const NOT_YET = /to receive|to collect|will transfer|not received|no booking|no payment/i;
const MOVED = /transfer|перевод|wallet|\bbank\b|(?:thai|rus\w*|bank|credit|debit)\s+card|company account|usdt/i;
const DIGITAL = new Set(['RUB', 'USDT']); // без слова «cash» — это всегда перевод

let nameQ = null;
/** Имя по упоминанию «@66…» или внутреннему номеру WhatsApp */
export function nameOf(num, people) {
  const phone = lidPhones()[num] || num;
  const staff = people.find((s) => { const d = String(s.phone || '').replace(/\D/g, ''); return d.length >= 9 && phone.endsWith(d.slice(-9)); });
  if (staff) return staff.name;
  nameQ ||= db.raw.prepare("SELECT author_name FROM wa_messages WHERE author IN (?, ?) AND author_name IS NOT NULL AND author_name != '' ORDER BY ts DESC LIMIT 1");
  return nameQ.get(phone, `lid:${num}`)?.author_name || null;
}

/**
 * Счёт перевода: alexey — счета Алексея (по валютам), company — счёт компании, unknown — получатель не назван.
 * Рубли переводом всегда получает Алексей (решение владельца 26.12: «no need to ask every time») — если в строке
 * прямо не написано «to @кому-то другому»: тогда other — деньги у этого человека
 */
export function accountOf(line, currency, people) {
  const cur = /rus\w*\s+(?:card|bank)|rub\s+bank/i.test(line) ? 'RUB' : /usdt/i.test(line) ? 'USDT' : /thai\s+card/i.test(line) ? 'THB' : currency;
  if (COMPANY.test(line)) return { account: 'company', currency: cur };
  const named = /@\D{0,3}(\d{8,})/.exec(line);
  const who = named ? nameOf(named[1], people) : null;
  if (OWNER.test(line) || (who && OWNER.test(who))) return { account: 'alexey', currency: cur };
  if (cur === 'RUB') return who && /\bto\s*@/i.test(line) ? { account: 'other', currency: cur, who } : { account: 'alexey', currency: cur };
  return { account: 'unknown', currency: cur, ...(who ? { who } : {}) };
}

// Куда ушли деньги: «transferred to …», «на счёт …», «Алексею». «from …», «от …» — это откуда, не наш счёт
const MOVE_WORD = /\btr\w{1,4}f\w*|\b(?:sent|send|paid|acc\w*|card|bank|wallet)\b|перев[еёо]?[дл]|перечис|отправ|скинул|карт[уаые]|сч[её]т|โอน|บัญชี/i;
const FROM_PART = /(?:\b(?:from|by)\b|(?<![а-яё])(?:от|со?|из)(?![а-яё])|จาก).*?(?=\b(?:to|into)\b|(?<![а-яё])на(?![а-яё])|เข้า|ให้|[,;()\n]|$)/gi;
const TO_PART = /(?:\b(?:to|into|on)\b|→|->|(?<![а-яё])на(?![а-яё])|เข้า|ให้|ไปที่)\s*([^,;()\n]{1,80})/gi;
const OUR_COMPANY = /\bcomp\w*|\bcopmany|\bjet|\boffice\s+acc|компани|фирм|เจ็?[ทต]|บริษัท|(?:^|\s)บ\./i;
const OUR_OWNER = /\bal[eiy]?[kx]+s?\w*|\bboss\b|\b[kc]o[kc]on|ал[её]?кс|л[её]ш[еуа]|босс|шеф|อเล็?ก/i;
const TO_OWNER = /(?<![а-яё])(?:ал[её]?кс[её]ю|л[её]ше|боссу|шефу)(?![а-яё])/i;

/**
 * На чей счёт перевели — по пояснению прихода, как его пишут люди: «Transferred to Alexey», «trasfered to compny account»,
 * «на карту Алексея», «โอนเข้าบัญชี…บ.เจ็ทโมบิลิตี้». Клиент с тем же именем («transfer from Alexey») — не наш счёт.
 * Возвращает 'alexey' | 'company' | null (в пояснении не сказано — остаётся как было)
 */
export function accountSaid(text, people = []) {
  const s = String(text || '').replace(/@\D{0,3}(\d{8,})/g, (m, n) => nameOf(n, people) || m).replace(FROM_PART, ' ');
  if (!MOVE_WORD.test(s)) return null;
  for (const m of s.matchAll(TO_PART)) {
    if (OUR_COMPANY.test(m[1])) return 'company';
    if (OUR_OWNER.test(m[1])) return 'alexey';
  }
  return TO_OWNER.test(s) ? 'alexey' : null;
}

/** Строки отчёта о полученных переводах: [{ account, currency, amount, thb, booking }] */
export function transferLines(text, rates, people = allStaff()) {
  const out = [];
  // «Received: 108,140 rub (transferred to @…) + 500 usd (in cash by @…)» — перевод и наличные: берём только перевод
  const lines = String(text || '').split('\n').flatMap((l) => {
    const parts = moneyParts(l);
    return parts ? parts.filter((p) => !p.cash).map((p) => (p.text.includes(':') ? p.text : `${l.slice(0, l.indexOf(':') + 1)} ${p.text}`)) : [l];
  });
  for (const line of lines) {
    const at = line.indexOf(':');
    const amounts = amountsIn(at >= 0 ? line.slice(at + 1) : line);
    if (!amounts.length || CASH.test(line) || NOT_YET.test(line) || !GOT.test(line)) continue;
    const digital = amounts.find((a) => DIGITAL.has(a.currency));
    if (!digital && !MOVED.test(line)) continue;
    const main = digital || amounts[0];
    const baht = amounts.find((a) => a.currency === 'THB');
    out.push({ ...accountOf(line, main.currency, people), amount: main.amount, paid: main.currency,
      thb: baht ? baht.amount : main.amount * (Number(rates[main.currency]) || 0), booking: /booking/i.test(line) });
  }
  return out;
}

const KEYS = ['revenue', 'prepaid', 'deposit'];
// Рубли брони по курсу её дня и по курсу дня выдачи расходятся до 15% — это одни и те же деньги
const SAME_MONEY = 0.15;
const near = (a, b, part) => Math.abs(a - b) <= Math.max(a, b) * part;

/** Под пустым «Left amount:» строками — что клиент ещё не отдал: { charge — аренда и доставка в батах, deposit — залог не взят } */
function leftBlock(text, rates) {
  const out = { charge: 0, deposit: false };
  const lines = String(text || '').split('\n').map((l) => l.trim());
  const at = lines.findIndex((l) => /^left(?: amount)?\s*:?$/i.test(l));
  if (at < 0) return out;
  for (const l of lines.slice(at + 1)) {
    if (!l) continue;
    if (!/^(rent|delivery|helmet|extension|deposit)\b/i.test(l) || /received|получен/i.test(l)) break;
    if (/^deposit/i.test(l)) { out.deposit = true; continue; }
    const amounts = amountsIn(l);
    const a = amounts.find((x) => x.currency === 'THB') || amounts[0];
    if (a) out.charge += a.currency === 'THB' ? a.amount : a.amount * (Number(rates[a.currency]) || 0);
  }
  return out;
}

/** Бухгалтер записала ровно те деньги, что названы в отчёте («500 usd») */
const namedIn = (text, money) => Boolean(money) && money.currency !== 'THB'
  && String(text || '').split('\n').some((l) => amountsIn(l).some((a) => a.currency === money.currency && Math.abs(a.amount - money.amount) < 0.5));

/**
 * Деньги операции по частям: [{ way, key, thb, day, plates, account?, currency?, amount?, moveId?, src? }].
 * row — строка «Финансов» (отчёт группы или запись портала), m — её посчитанные деньги, prepaid — новая предоплата,
 * twins — записи бухгалтера, склеенные с этим отчётом.
 */
export function waysOf(row, m, { prepaid = 0, twins = [], rates, people }) {
  const day = bangkokDay(row.at);
  const plates = m.plates.map((p) => digits(p.plate)).filter(Boolean);
  const left = { revenue: m.revenue || 0, prepaid, deposit: m.deposit || 0 };
  const out = [];
  const put = (way, key, thb, extra = {}) => {
    const v = Math.min(thb, left[key]);
    if (!(v >= 0.5)) return 0;
    left[key] -= v;
    out.push({ way, key, thb: v, day, plates, ...extra });
    return v;
  };
  const spread = (way, thb, extra) => { let rest = thb; for (const k of KEYS) rest -= put(way, k, rest, extra); };

  if (row.portal) {
    const way = m.transferLike && !m.cashLike ? 'transfer' : 'cash';
    // Предоплата вошла в выручку при выдаче или осталась после отмены: денег в этот день не было
    if (m.prepaidUsed) spread('early', m.prepaidUsed);
    const c = m.inCur?.[0];
    // Бухгалтер видит только счёт компании: её «перевод» — туда, если в пояснении не сказано «Алексею». Рубли — всегда Алексею
    const note = joinNote(row.note, row.said);
    spread(way, Infinity, way === 'transfer' ? { account: c?.currency === 'RUB' ? 'alexey' : accountSaid(note, people) || 'company', currency: c?.currency || 'THB', amount: c?.amount || null, ...(note ? { note } : {}) } : {});
    return markWays(out, row.id);
  }

  // «Total: 108,800 rub (transferred…)» и ниже «Received: 108,800 rub» — одна оплата: равные суммы один раз.
  // Но «Booking received» и «Received» с одной суммой — две: бронь и доплата
  const lines = [];
  for (const x of transferLines(row.text, rates, people)) {
    const same = lines.find((y) => y.paid === x.paid && y.booking === x.booking && near(y.amount, x.amount, 0.01));
    if (!same) { lines.push(x); continue; }
    if (same.account === 'unknown') Object.assign(same, { account: x.account, currency: x.currency, who: x.who });
  }
  // 1. Что подтвердила бухгалтер — наличные на день её записи
  const coins = twins.filter((t) => t.cash && t.cover.deposit && namedIn(row.text, t.money));
  if (coins.length) {
    const sum = coins.reduce((s, t) => s + t.thb, 0);
    const alone = coins.length === twins.filter((t) => t.cover.deposit).length;
    for (const t of coins) out.push({ way: 'cash', key: 'deposit', thb: t.thb, day: bangkokDay(Date.parse(t.at)), plates: t.plate ? [digits(t.plate)] : plates, moveId: t.portalId });
    left.deposit = alone && near(sum, left.deposit, 0.35) ? 0 : Math.max(0, left.deposit - sum);
  }
  const took = new Map(); // строка отчёта → что в ней осталось после записи бухгалтера
  for (const t of twins.filter((x) => !coins.includes(x))) {
    const key = t.part === 'deposit' || t.cover.deposit ? 'deposit' : t.cover.prepaid ? 'prepaid' : t.cover.revenue && !t.paysFor ? 'revenue' : null;
    if (!key) continue;
    const at = { day: bangkokDay(Date.parse(t.at)), plates: t.plate ? [digits(t.plate)] : plates, moveId: t.portalId };
    if (t.cash) put('cash', key, t.thb, at);
    else {
      // Бухгалтер записала часть рублёвого перевода: на счёт — её рубли, а не пересчёт из бат; в строке отчёта остаётся разница
      const cur = t.money?.currency && t.money.currency !== 'THB' && t.money.amount ? t.money : null;
      const line = (cur && lines.find((x) => !x.booking && x.paid === cur.currency && x.amount)) || lines[0];
      const rest = cur && line?.paid === cur.currency ? line.amount - cur.amount : 0;
      // В отчёте не сказано, кому перевели, а бухгалтер написала — верим ей, автора отчёта не спрашиваем
      const note = t.note || '';
      const named = !line || line.account === 'unknown' ? accountSaid(note, people) : null;
      put('transfer', key, t.thb, { ...at, account: named || line?.account || 'unknown', currency: line?.currency || 'THB', ...(note ? { note } : {}), ...(line?.who && !named ? { who: line.who } : {}), ...(cur ? { paid: cur.currency, amount: cur.amount } : {}) });
      if (rest > line?.amount * 0.02) took.set(line, { amount: rest, lineThb: line.thb * (rest / line.amount) });
    }
  }
  // 2. Оплачено раньше, при брони
  if (m.prepaidUsed) spread('early', m.prepaidUsed);
  // 3. Клиент ещё должен
  if (row.kind !== 'booking') {
    const owed = leftBlock(row.text, rates);
    spread('debt', Math.max(m.debt || 0, owed.charge));
    if (owed.deposit) put('debt', 'deposit', Infinity);
  }
  // 4. Переводы из строк отчёта. Предоплату, которую уже посчитали раньше, второй раз не берём;
  // если строка похожа на неё («Received: 19,500 thb» повторили при выдаче) — только на непокрытую аренду, не на залог
  const later = row.kind !== 'booking' && m.prepaidUsed > 0;
  const uniq = lines.filter((x) => !(later && x.booking));
  const extra = (x) => ({ account: x.account, currency: x.currency, amount: x.amount, paid: x.paid, line: lines.indexOf(x), lineThb: x.thb, ...(took.get(x) || {}), ...(x.who ? { who: x.who } : {}) });
  const fresh = [];
  for (const x of uniq) {
    if (later && near(x.thb, m.prepaidUsed, SAME_MONEY)) put('transfer', 'revenue', x.thb, extra(x));
    else fresh.push(x);
  }
  const onlyTransfers = fresh.length > 0 && !m.cashLike;
  fresh.forEach((x, i) => spread('transfer', onlyTransfers && i === fresh.length - 1 ? Infinity : x.thb, extra(x)));
  if (!uniq.length && m.transferLike && !m.cashLike && !m.prepaidUsed) spread('transfer', Infinity, { account: m.inCur?.[0]?.currency === 'RUB' ? 'alexey' : 'unknown', currency: m.inCur?.[0]?.currency || 'THB' });
  // 5. Остальное — наличные
  spread('cash', Infinity);
  return markWays(out, row.id);
}
