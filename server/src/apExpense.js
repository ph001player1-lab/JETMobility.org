/**
 * 🧾 Расход сотрудника (решение владельца 01.01.2027: «порог поставь 0… в любом случае он записывает его, какая машина,
 * на какие работы. Спрашивать, за что, обязательно»).
 *   1. Сумма известна → расход сразу в «Финансах» от имени того, кто платил: ответа и кнопки запись не ждёт.
 *   2. Не сказано, какая машина или что сделали, — спрашиваем. Один вопрос за раз: лично, если переписка уже есть, иначе
 *      в группе цитатой его сообщения. Ответ дописывается в уже записанный расход.
 *   3. О каждом расходе от порога (на пульте, сначала 0 ฿) владелец получает сообщение в Telegram: чек, сумма, машина, кто
 *      платил; кнопки «Ок» и «Спросить, за что».
 *   4. Тот же расход уже внёс человек — второй раз не считаем, в том числе когда номер машины узнали из ответа.
 * Бухгалтера не спрашиваем. Сообщения сюда приводит apCash.js.
 */

import * as db from './db.js';
import fs from 'node:fs';
import { nowIso, digits, bangkokDay, escapeHtml, DAY_MS } from './util.js';
import { formatThb } from './format.js';
import { config } from './config.js';
import { isOn, recipients, expenseFrom } from './autopilot.js';
import { wa } from './apRegistry.js';
import { openEvent, closeEvent, logEvent } from './apEvents.js';
import { activeStaff, allStaff } from './access.js';
import { currentRates, categoryOfText } from './finance.js';
import { resolver, invalidateCash } from './cashOnHand.js';
import { looksLikeMoney } from './groupFinance.js';
import { personIn } from './cashAsk.js';
import { listVehicles, vehicleByPlate } from './fleetStore.js';
import { plateKey } from './fleet.js';
import { mediaFile } from './journal/journal.js';
import { nearest } from './journal/words.js';
import { needsCar, carInNote } from './expenseCar.js';
import { joinNote } from './expenseNote.js';
import { modelsNamed, fleetNames, vehicleModel, vehicleWords, isVehicleWord, coloursIn, colourFits, vehicleColours } from './vehicleNames.js';
import { scriptOf } from './chatTranslate.js';
import { personKey, langOf, mayWrite, inLang } from './apPeople.js';
import { say } from './apStaff.js';
import { L, J } from './phrase.js';
import { tg, sendMessage, sendPhoto, inlineKeyboard, telegramEnabled } from './telegram/api.js';

const MODULE = 'receipts';
const MIN = 60000, HOUR = 3600000;
/** Номер часто пишут следующим сообщением: столько ждём, прежде чем спросить */
const PAUSE_MS = 2 * MIN;
/** Один вопрос человеку за раз: следующий — после ответа или через столько */
const GAP_MS = 30 * MIN;
/** Сколько раз спрашиваем об одном расходе: сумма, машина и работы, остаток */
const MAX_ASKS = 3;
/** Ответ без цитаты: в группе — следующее сообщение за час, лично — за два */
const GROUP_REPLY_MS = HOUR, DIRECT_REPLY_MS = 2 * HOUR;
/** Владелец узнаёт о расходе, когда всё известно, или через столько — с пометкой, чего ждём */
const NOTICE_MS = 30 * MIN;
const GIVE_UP_MS = 3 * DAY_MS;

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const low = (s) => String(s || '').trim().toLowerCase();
const num = (v) => Number(String(v ?? '').replace(/[^\d.]/g, '')) || 0;
const iso = (ms) => new Date(ms).toISOString();
const list = (v) => [].concat(v || []);
const nameOf = (p) => p?.name || null;

let Q = null;
const q = () => Q || (Q = {
  one: db.raw.prepare('SELECT * FROM ap_cash WHERE id = ?'),
  asks: db.raw.prepare("SELECT * FROM ap_cash WHERE kind = 'expense' AND state = 'ask' ORDER BY COALESCE(asked_at, ts) DESC"),
  put: db.raw.prepare('UPDATE ap_cash SET state = ?, done_at = ?, done_by = COALESCE(?, done_by) WHERE id = ?'),
  save: db.raw.prepare('UPDATE ap_cash SET state = ?, data = ? WHERE id = ?'),
  data: db.raw.prepare('UPDATE ap_cash SET data = ? WHERE id = ?'),
  asked: db.raw.prepare('UPDATE ap_cash SET asked_id = ?, asked_at = ?, data = ? WHERE id = ?'),
  fill: db.raw.prepare('UPDATE ap_cash SET amount = ?, thb = ?, note = ?, data = ? WHERE id = ?'),
  ref: db.raw.prepare('UPDATE ap_cash SET ref = ? WHERE id = ?'),
  byRef: db.raw.prepare("SELECT * FROM ap_cash WHERE ref = ? AND kind = 'expense' ORDER BY id LIMIT 1"),
  has: db.raw.prepare('SELECT 1 FROM ap_cash WHERE message_id = ? LIMIT 1'),
  usedFor: db.raw.prepare("SELECT 1 FROM ap_cash WHERE kind = 'expense' AND json_extract(data, '$.ans') = ? AND id != ? LIMIT 1"),
  news: db.raw.prepare(`SELECT * FROM ap_cash WHERE kind = 'expense' AND ref LIKE 'expense:%' AND state IN ('ok', 'ask') AND ts >= ?
    AND json_extract(data, '$.notice') IS NULL ORDER BY ts LIMIT 20`),
  message: db.raw.prepare('SELECT id, ts, author, text FROM wa_messages WHERE id = ?'),
  replies: db.raw.prepare("SELECT id, ts, author, text FROM wa_messages WHERE quoted_id = ? AND TRIM(COALESCE(text, '')) != '' ORDER BY ts"),
  after: db.raw.prepare("SELECT id, ts, author, text FROM wa_messages WHERE author = ? AND ts > ? AND ts <= ? AND TRIM(COALESCE(text, '')) != '' ORDER BY ts LIMIT 1"),
  beside: db.raw.prepare("SELECT id, text FROM wa_messages WHERE author = ? AND id != ? AND kind = 'note' AND ts BETWEEN ? AND ? AND TRIM(COALESCE(text, '')) != '' ORDER BY ts LIMIT 6"),
  expense: db.raw.prepare('SELECT * FROM expenses WHERE id = ?'),
  same: db.raw.prepare('SELECT id, plate, category FROM expenses WHERE deleted_at IS NULL AND date BETWEEN ? AND ? AND ABS(thb - ?) <= MAX(1, ? * 0.01)')
});

export const thbOf = (amount, currency) => {
  const cur = String(currency || 'THB').toUpperCase().replace('USDT', 'USD');
  return Math.round(amount * (cur === 'THB' ? 1 : Number(currentRates().rates[cur]) || 0));
};
export const sumOf = (r) => (r.currency && r.currency !== 'THB' ? `${Number(r.amount).toLocaleString('en-US')} ${r.currency}` : formatThb(r.thb));
const expenseId = (r) => Number(/^expense:(\d+)$/.exec(r?.ref || '')?.[1]) || null;
const direct = (r) => String(r.message_id).startsWith('d:');
const carLabel = (v) => `${v.clientModel || v.model} ${v.plate}`;

/* ------------------------------------------------------------ За что и какая машина */

const PAY_STAFF = new Set(['salary', 'overtime']);
/** Расход всегда за машину: номер спрашиваем */
const CAR_CATS = new Set(['fuel', 'repair', 'wash', 'delivery']);
/** Статья сама не говорит, за что заплатили. Топливо, мойка, налог, связь понятны и без пояснения */
const WHAT_CATS = new Set(['repair', 'office', 'personal', 'other']);

// Слова, которые не отвечают на «что сделали»: оплата, сама статья, предлоги, вежливость
const EMPTY = new RegExp(`^(?:${[
  'pa(?:id|y|ys|ying|yment|yments)', 'spen[dt]', 'bought', 'buy', 'for', 'from', 'the', 'and', 'with', 'this', 'that', 'its', 'was', 'were', 'has', 'have', 'had', 'our', 'his', 'her', 'own', 'you', 'please', 'pls', 'plz', 'thanks?', 'thank', 'sir', 'boss', 'okay', 'yes', 'yep', 'sure', 'not', 'none', 'nope', 'got', 'roger',
  'cash', 'money', 'transfer(?:red)?', 'card', 'bank', 'ba(?:ht|th|hts|ths)', 'thb', 'bht', 'usd', 'usdt', 'rub', 'receipts?', 'bills?', 'che(?:ck|que)s?', 'slips?', 'invoices?', 'expen[sc]es?', 'costs?', 'price', 'total', 'sum', 'amount',
  'repair(?:s|ed|ing)?', 'fix(?:ed|ing|es)?', 'services?', 'servicing', 'workshops?', 'garages?', 'mechanics?', 'shop', 'office', 'personal', 'private', 'others?', 'misc', 'stuff', 'things?', 'something', 'work', 'done', 'photos?', 'pics?', 'pictures?', 'here', 'attached',
  'cars?', 'bikes?', 'scooters?', 'motor(?:bike|cycle)s?', 'moto', 'vehicles?', 'number', 'plates?', 'today', 'yesterday', 'tomorrow', 'morning', 'evening', 'now', 'company', 'client', 'customer',
  'оплат\\p{L}*', 'оплач\\p{L}*', 'плат\\p{L}*', 'заплат\\p{L}*', 'потрат\\p{L}*', 'трат\\p{L}*', 'куп(?:ил|ила|или|лен|лено)', 'для', 'это', 'как', 'что', 'его', 'наш\\p{L}*', 'при', 'под', 'над', 'без', 'был\\p{L}*', 'вот', 'там', 'тут',
  'расход\\p{L}*', 'чек\\p{L}*', 'квитанци\\p{L}*', 'фото', 'сумм\\p{L}*', 'итог\\p{L}*', 'налич\\p{L}*', 'нал', 'налом', 'перев[её]л\\p{L}*', 'перевод\\p{L}*', 'карт\\p{L}*', 'бат', 'бата', 'батов', 'бахт', 'баты', 'деньг\\p{L}*', 'денег', 'касс\\p{L}*',
  'ремонт\\p{L}*', 'почин\\p{L}*', 'сервис\\p{L}*', 'мастер\\p{L}*', 'механик\\p{L}*', 'офис\\p{L}*', 'личн\\p{L}*', 'проч\\p{L}*', 'друг\\p{L}*', 'разн\\p{L}*', 'работ\\p{L}*', 'машин\\p{L}*', 'байк\\p{L}*', 'скутер\\p{L}*', 'мото\\p{L}*', 'техник\\p{L}*', 'тачк\\p{L}*',
  'номер\\p{L}*', 'сегодня', 'вчера', 'завтра', 'утром', 'вечером', 'сейчас', 'нет', 'хорошо', 'понял\\p{L}*', 'принял\\p{L}*', 'ага', 'окей', 'спасибо', 'пожалуйста', 'клиент\\p{L}*', 'компани\\p{L}*'
].join('|')})$`, 'u');
const EMPTY_LONG = ['repair', 'repairs', 'receipt', 'expense', 'payment', 'service', 'workshop', 'office', 'personal', 'ремонт', 'ремонта', 'оплата', 'оплатил', 'расход', 'сервис'];
const EMPTY_TH = /ค่าใช้จ่าย|ค่าซ่อม|ซ่อมรถ|ซ่อม|จ่ายเงิน|จ่าย|เงินสด|โอนเงิน|โอน|ใบเสร็จ|บาท|ราคา|รถยนต์|มอเตอร์ไซค์|รถ|ออฟฟิศ|ส่วนตัว|อื่นๆ|อื่น|วันนี้|เมื่อวาน|ครับ|ค่ะ|คะ|ได้|โอเค|รับทราบ|ไม่มี|ไม่ใช่|ของ|ค่า|ที่|และ|คัน|นี้/g;

/** В словах есть, что сделали или купили: «замена масла», «parking» — да; «ремонт», «paid 1200 for ADV» — нет */
export function saysWork(text, by = '') {
  // «By Andrey», «через Пашу» — кто, а не что
  const s = String(text || '').normalize('NFKC').replace(/(?<!\p{L})(?:by|via|через)\s+\p{Lu}\p{L}*/giu, ' ');
  // «ТО» — плановое обслуживание, а не местоимение
  if (/(?<!\p{L})ТО(?!\p{L})/u.test(s)) return true;
  const names = new Set(low(by).split(/\s+/));
  const fleet = vehicleWords(listVehicles());
  return (s.toLowerCase().replace(/ё/g, 'е').replace(EMPTY_TH, ' ').match(/[\p{L}\p{M}]{3,}/gu) || [])
    .some((w) => !EMPTY.test(w) && !names.has(w) && !(w.length >= 6 && nearest(w, EMPTY_LONG, 1)) && !isVehicleWord(w, fleet));
}

/** Какая машина названа: номер; модель, если она в парке одна (или одна такого цвета); несколько — options */
export function carSaid(text, answer = false) {
  const t = String(text || '');
  const named = carInNote(t);
  if (named) return { car: named, options: [] };
  if (answer) {
    const bare = new Map((t.match(/(?<!\d)\d{2,5}(?!\d)/g) || []).map((x) => vehicleByPlate(x)).filter(Boolean).map((v) => [v.id, v]));
    if (bare.size === 1) return { car: [...bare.values()][0], options: [] };
  }
  const fleet = listVehicles();
  const { models, how, number } = modelsNamed(t, fleetNames(fleet));
  if (!models.length || how === 'brand' || number === 'off' || (how === 'typo' && !answer)) return { car: null, options: [] };
  let hit = fleet.filter((v) => models.includes(vehicleModel(v)));
  const colour = coloursIn(t);
  if (colour.length && hit.length > 1) { const exact = hit.filter((v) => colourFits(colour, vehicleColours(v)) === 2); if (exact.length) hit = exact; }
  return hit.length === 1 ? { car: hit[0], options: [] } : { car: null, options: hit.length <= 8 ? hit.map((v) => v.plate) : [] };
}

/** Числа в словах, кроме номеров техники */
const otherSums = (t) => [...String(t).matchAll(/\d[\d\s,.]*/g)].map((m) => num(m[0].replace(/[\s,]/g, ''))).filter((v) => v >= 20 && !vehicleByPlate(String(v)));

/** Чего не хватает расходу: [] или из amount | payee | what | plate */
export function lacks(r, d) {
  if (!(r.thb > 0)) return ['amount'];
  if (PAY_STAFF.has(d.category) && !d.staffId) return ['payee'];
  const other = !d.category || d.category === 'other';
  const need = [];
  if (!d.told && (d.why || (WHAT_CATS.has(d.category || 'other') && !saysWork(`${r.note || ''} ${d.text || ''}`, d.by)))) need.push('what');
  // «Прочее»: про машину спрашиваем вместе с «за что»; объяснили словами, номера нет — значит не за машину
  const car = CAR_CATS.has(d.category) || needsCar(d.category, r.note) || (other && !d.told);
  if (car && !d.noCar && !vehicleByPlate(d.plate)) need.push('plate');
  return need;
}

/* ------------------------------------------------------------ Вопрос */

const CAT_EN = { tax: 'road tax', insurance: 'insurance', repair: 'repair', fuel: 'fuel', wash: 'washing', delivery: 'taxi or delivery' };
export function question(r, d) {
  const need = list(d.need), s = r.thb > 0 ? sumOf(r) : 'It', c = CAT_EN[d.category], v = vehicleByPlate(d.plate);
  const about = [s, c, v && `${v.clientModel || v.model} #${v.plate}`].filter(Boolean).join(', ');
  if (need.includes('amount')) return 'I see the expense, but not the sum. How much was it?';
  if (need.includes('payee')) return `${s}: who got this money? Write the name.`;
  if (d.why) return `${about}: what exactly was it for? The owner asks.${need.includes('plate') ? ' Write the vehicle number too.' : ''}`;
  const no = ' Not for a vehicle? Write «no».';
  if (need.includes('what') && need.includes('plate')) return c ? `${s}, ${c}: which vehicle and what was done? Write the number and the work.` : `What was ${s} for, and which vehicle? Write what it was and the number.${no}`;
  if (need.includes('what')) return c ? `${about}: what was done?` : `What was ${s} for?`;
  return `${s}, ${c || 'expense'}: which vehicle? Write the number.${d.options?.length ? ` We have ${d.options.join(', ')}.` : ''}${c ? '' : no}`;
}

/** Вопрос о расходе из личного чата: уходит ответом там же, словами question() */
export const asksHere = (r) => { const d = parse(r.data, {}); return r.state === 'ask' && direct(r) && !d.why && !d.mute && d.asked === list(d.need).join('+'); };

/** Открытая личная переписка: номер бота, иначе рабочий телефон, если его автопилот включён (иначе ответ не прочитаем) */
async function privateLine(key, now) {
  const { roster } = await import('./apTasks.js');
  const p = roster(now).find((x) => x.key === key);
  const open = (id) => p?.channels.find((c) => c.id === id && c.state === 'open' && c.address);
  return open('bot') || (isOn('phone') ? open('work') : null) || null;
}

/** Спросить недостающее. Расход к этому времени уже записан (кроме случая, когда не видна сумма) */
async function ask(r, d, now) {
  q().save.run('ask', JSON.stringify(d), r.id);
  const cur = () => q().one.get(r.id);
  const sign = list(d.need).join('+');
  if (d.mute || d.asked === sign || (d.asks || 0) >= MAX_ASKS) return cur();
  // Личный чат: вопрос уходит ответом на его сообщение (cashDirect)
  if (direct(r) && !d.why) { q().asked.run(r.asked_id, iso(now), JSON.stringify({ ...d, asked: sign, asks: (d.asks || 0) + 1 }), r.id); return cur(); }
  const src = direct(r) ? null : q().message.get(r.message_id);
  const phone = src?.author || d.phone, key = d.key || personKey(phone);
  if (!key || (!d.why && now - Date.parse(r.ts) < PAUSE_MS) || !mayWrite(key, now) || !wa.link().connected) return cur();
  // Предыдущий вопрос этому человеку ещё без ответа — ждём: так ясно, на что он отвечает
  if (!d.why && q().asks.all().some((x) => x.id !== r.id && x.asked_at && parse(x.data, {}).key === key && now - Date.parse(x.asked_at) < GAP_MS)) return cur();
  const { lang } = langOf(key, phone);
  const text = question(r, d);
  try {
    const line = await privateLine(key, now);
    const { group } = wa.link();
    let id = null;
    if (line) {
      const head = src ? (String(src.text || '').trim() ? `Your message in the group «${String(src.text).trim().replace(/\s+/g, ' ').slice(0, 80)}».` : 'Your receipt photo in the group.') : '';
      id = await say({ place: 'direct', to: line.address, key, kind: 'cash', lang, ask: false, text: await inOwn([head, text].filter(Boolean).join('\n'), lang) }, now);
    } else if (src && group) {
      id = await say({ place: 'group', to: group, key, kind: 'cash', lang, text, quote: { id: src.id, participant: String(src.author).startsWith('lid:') ? undefined : `${digits(src.author)}@s.whatsapp.net`, text: String(src.text || '').slice(0, 200) } }, now);
    } else return cur();
    q().asked.run(id, iso(now), JSON.stringify({ ...d, key, via: line ? line.id : 'group', asked: sign, asks: (d.asks || 0) + 1 }), r.id);
  } catch (err) { console.error(`Autopilot expense: question about row ${r.id} not sent:`, err.code || err.message); }
  return cur();
}
export const inOwn = async (text, lang) => (lang === 'en' ? text : inLang(text, lang));

/* ------------------------------------------------------------ Запись */

/** Тот же расход уже записан человеком: сумма, ±3 дня и машина (или статья, если машина не названа). own — наш собственный */
function twinOf(r, d, car, own = null) {
  const day = bangkokDay(Date.parse(r.ts));
  const span = (n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
  return q().same.all(span(-3), span(3), r.thb, r.thb).find((x) => {
    if (x.id === own) return false;
    const fits = (x.plate && car && plateKey(x.plate) === plateKey(car.plate)) || (!own && ((!x.plate && !car) || (x.category === d.category && (!x.plate || !car))));
    if (!fits) return false;
    // Тот же человек потратил столько же ещё раз: два бака на одну машину — две траты, а не повтор
    const src = q().byRef.get(`expense:${x.id}`);
    return !(src && src.message_id !== r.message_id && low(parse(src.data, {}).by) === low(d.by) && Math.abs(Date.parse(src.ts) - Date.parse(r.ts)) > 30 * MIN);
  }) || null;
}

function firstPhoto(ids) {
  for (const id of list(ids)) { try { const f = mediaFile(id); if (f) return fs.readFileSync(f.path); } catch (err) { console.error('Autopilot expense: receipt photo not read:', err.message); } }
  return null;
}

const CAT = { fuel: 'топливо', repair: 'ремонт', wash: 'мойка', delivery: 'доставка', office: 'офис', insurance: 'страховка', tax: 'налог', ads: 'реклама', it: 'связь и программы', salary: 'зарплата', overtime: 'переработка',
  owners: 'владельцам', refunds: 'возврат клиенту', agents: 'агентам', loan: 'кредит', vehicles: 'покупка техники', personal: 'личное', other: 'прочее' };
const catName = (d) => CAT[d.category] || CAT.other;

/**
 * Записать расход (или дополнить уже записанный) и спросить недостающее. r — строка ap_cash, said — новый ответ словами.
 * Возвращает строку: ok — всё известно, ask — ждём ответа, ref — номер расхода в «Финансах»
 */
export async function expense(r, { author = null, photos = [], receipt = null, said = null, now = Date.now() } = {}) {
  const d = parse(r.data, {});
  if (!d.by) d.by = nameOf(author);
  if (author?.role === 'finance') d.mute = 1;
  if (photos.length) d.photos = photos;
  if (PAY_STAFF.has(d.category) && !d.staffId) { const s = r.to_name ? allStaff().find((x) => low(x.name) === low(r.to_name) && x.active !== false) : null; if (s) d.staffId = s.id; }
  if (!vehicleByPlate(d.plate) && !d.noCar) {
    const x = carSaid(`${r.note || ''} ${d.text || ''}`);
    if (x.car) d.plate = x.car.plate; else if (x.options.length) d.options = x.options; else if (!direct(r)) besideCar(r, d);
  }
  d.need = lacks(r, d);
  if (d.need[0] === 'amount') return ask(r, d, now);
  const car = vehicleByPlate(d.plate), id = expenseId(r);
  const was = id ? q().expense.get(id) : null;
  // Узнали то, чего в записи ещё нет
  const more = Boolean(was && (said || (car && !was.plate) || (d.noCar && !was.no_car && !was.plate) || (d.staffId && !was.staff_id)));
  const twin = id && !(car && !was?.plate) ? null : twinOf(r, d, car, id);
  const ops = await import('./operations.js');
  if (twin) {
    if (id) ops.dropExpenseById(id, { email: 'autopilot' });
    q().ref.run(`twin:${twin.id}`, r.id);
    q().data.run(JSON.stringify(d), r.id);
    return done(r, d);
  }
  if (!id) {
    // Из кассы офиса — не из денег того, кто написал: в «Финансах» платит «Office», автор — в пояснении
    const office = d.paid === 'op', payer = r.from_name || d.by;
    const by = office ? null : allStaff().find((x) => low(x.name) === low(payer));
    const e = await ops.addExpense({ amount: String(r.amount), currency: r.currency === 'USDT' ? 'USD' : r.currency, category: d.category || 'other', method: d.method || 'cash', date: bangkokDay(Date.parse(r.ts)),
      note: [r.note, office && d.by].filter(Boolean).join(' · '), vehicleId: car?.id || null, staffId: d.staffId || null, noCar: d.noCar || null, ownerMoney: d.paid === 'owner' && d.category !== 'owners', quiet: true },
    { email: by?.email || 'autopilot', name: office ? 'Office' : payer || 'Autopilot' }, receipt || firstPhoto(d.photos), { pending: d.need.length > 0 });
    r.ref = `expense:${e.id}`;
    q().ref.run(r.ref, r.id);
    invalidateCash();
    logEvent({ module: MODULE, kind: 'expense', title: `Записал расход: ${formatThb(r.thb)}, ${catName(d)}${car ? `, ${carLabel(car)}` : ''}`, text: `${r.from_name || d.by || ''}: ${r.note || ''}`, plate: car?.plate });
  } else if (more) {
    ops.completeExpense(id, { category: d.category, vehicleId: car?.id || null, noCar: d.noCar || null, staffId: d.staffId || null, note: said });
    invalidateCash();
    if (!d.need.length) logEvent({ module: MODULE, kind: 'expense', title: `Уточнил расход: ${formatThb(r.thb)}, ${catName(d)}${car ? `, ${carLabel(car)}` : ''}`, text: `${d.by || ''}: ${said || ''}`, plate: car?.plate });
  }
  if (!d.need.length || d.mute) return done(r, d);
  return ask(r, d, now);
}
function done(r, d) {
  q().save.run('ok', JSON.stringify({ ...d, need: [] }), r.id);
  q().put.run('ok', nowIso(), null, r.id);
  closeEvent(`cash:exp:${r.id}`, { answer: 'записано' });
  return q().one.get(r.id);
}

/** Номер рядом: «fuel 300» и следом «7032» тем же человеком за 5 минут. Сообщения о других деньгах и ответы на другие вопросы не берём */
function besideCar(r, d) {
  const src = q().message.get(r.message_id);
  if (!src) return;
  const at = Date.parse(src.ts);
  const found = new Map(q().beside.all(src.author, src.id, iso(at - 5 * MIN), iso(at + 5 * MIN))
    .filter((x) => !q().usedFor.get(x.id, r.id) && !q().has.get(x.id) && !otherSums(x.text).length && !looksLikeMoney({ text: x.text, kind: 'note' }) && String(x.text).length <= 60).map((x) => carSaid(x.text, true).car).filter(Boolean).map((v) => [v.id, v]));
  if (found.size === 1) d.plate = [...found.values()][0].plate;
}

/* ------------------------------------------------------------ Ответы */

const PRIVATE = /личн|(?<!\p{L})(?:own|personal|private)(?!\p{L})|(?<!\p{L})my (?:bike|car|scooter)|ส่วนตัว/iu;
const UNSURE = /не знаю|не помню|no idea|not sure|don.?t (?:know|remember)|ไม่รู้|ไม่ทราบ|ไม่แน่ใจ|จำไม่ได้/iu;
const COMPANY = /^\s*(?:no(?:ne|pe)?|нет|ไม่มี|ไม่ใช่)(?!\p{L})|не за машин|без машин|no (?:vehicle|car|bike)|not (?:for )?(?:a |any )?(?:vehicle|car|bike)|(?<!\p{L})(?:company|office)(?!\p{L})|компани|офис|ไม่ใช่รถ|บริษัท|ออฟฟิศ/iu;

/** Ответ на вопрос о расходе → { amount?, note?, data } или null, если это не ответ */
export function fillExpense(r, text) {
  const d = parse(r.data, {}), need = list(d.need), t = String(text || '').trim();
  const out = {};
  if (!t || !need.length || UNSURE.test(t)) return null;
  if (need.includes('amount')) {
    const v = /(\d[\d\s,]*(?:\.\d+)?)\s*(k|к)?(?!\p{L})/iu.exec(t); if (!v) return null;
    out.amount = num(v[1].replace(/[\s,]/g, '')) * (v[2] ? 1000 : 1);
    return out.amount > 0 ? { ...out, data: d } : null;
  }
  if (need.includes('payee')) { const s = personIn(t, activeStaff()); if (!s) return null; d.staffId = s.id; return { data: d }; }
  // Пишет о других деньгах: своя сумма в сообщении — это новый расход, а не ответ
  const { car, options } = carSaid(t, true);
  const sums = otherSums(t);
  if (looksLikeMoney({ text: t, kind: 'note' }) && sums.length && !sums.some((v) => Math.abs(v - r.amount) <= Math.max(1, r.amount * 0.01))) return null;
  const words = saysWork(t, d.by);
  let hit = false;
  if (car && !vehicleByPlate(d.plate)) { d.plate = car.plate; delete d.options; hit = true; }
  else if (need.includes('plate')) {
    if (PRIVATE.test(t)) { d.noCar = 'private'; hit = true; } else if (COMPANY.test(t)) { d.noCar = 'company'; hit = true; } else if (options.length) { d.options = options; d.asked = ''; hit = true; }
  }
  const other = !d.category || d.category === 'other';
  if (words && (need.includes('what') || (other && !hit))) {
    out.note = t.slice(0, 300); d.told = 1; hit = true;
    if (other) d.category = categoryOfText(t) || 'other';
  }
  if (!hit) return null;
  return { ...out, data: d };
}

export async function applyFill(r, fill, { author = null, now = Date.now(), answer = null, by = null } = {}) {
  const amount = fill.amount || r.amount;
  if (answer) fill.data.ans = answer;
  if (fill.note) { fill.data.answer = fill.note; if (by) fill.data.answerBy = by; }
  const why = fill.note && fill.data.why;
  if (why) { delete fill.data.why; }
  q().fill.run(amount, thbOf(amount, r.currency), fill.note ? joinNote(r.note, fill.note) : r.note, JSON.stringify(fill.data), r.id);
  const row = await expense(q().one.get(r.id), { author, said: fill.note || null, now });
  await renew(row, Boolean(why)).catch((err) => console.error('Autopilot expense: notice not renewed:', err.message));
  return row;
}

/** Расход поправили в портале или удалили — вопрос подстраивается или снимается */
function byHand(r) {
  const id = expenseId(r); if (!id) return r;
  const e = q().expense.get(id);
  if (!e || e.deleted_at) { q().put.run('off', nowIso(), 'портал', r.id); closeEvent(`cash:exp:${r.id}`, { answer: 'расход убрали' }); return null; }
  const d = parse(r.data, {});
  let changed = false;
  if (e.plate && plateKey(e.plate) !== plateKey(d.plate)) { d.plate = e.plate; changed = true; }
  if (e.no_car && !d.noCar) { d.noCar = e.no_car; changed = true; }
  if (e.category !== (d.category || 'other')) { d.category = e.category; changed = true; }
  if (e.staff_id && !d.staffId) { d.staffId = e.staff_id; changed = true; }
  const note = joinNote(r.note, e.note);
  if (!changed && note === (r.note || '')) return r;
  q().fill.run(r.amount, r.thb, note, JSON.stringify(d), r.id);
  return q().one.get(r.id);
}

const NEED_RU = { amount: 'сколько', what: 'за что', plate: 'какая машина', payee: 'кому' };
const needRu = (need) => list(need).map((k) => NEED_RU[k]).join(' и ');

/** Раз в минуту: ответы в группе, отложенные вопросы, на следующий день — строка на пульте */
export async function readAnswers(now, react) {
  const who = resolver();
  for (const row of q().asks.all()) {
    const r = byHand(row); if (!r) continue;
    const d = parse(r.data, {});
    const src = direct(r) ? null : q().message.get(r.message_id);
    const author = who.fromPhone(src?.author || d.phone || '');
    if (!lacks(r, d).length) { await expense(r, { author, now }); continue; }
    if (!r.asked_at) { await expense(r, { author, now }); } else if (src) {
      // Цитатой — кто угодно; без цитаты — следующее же сообщение автора в течение часа, одно на один вопрос
      const next = q().after.get(src.author, r.asked_at, iso(Date.parse(r.asked_at) + GROUP_REPLY_MS));
      const said = [...(r.asked_id ? q().replies.all(r.asked_id) : []), ...q().replies.all(r.message_id), ...(next && !q().usedFor.get(next.id, r.id) ? [next] : [])];
      for (const x of said) {
        if (x.id === d.ans || Date.parse(x.ts) > now) continue;
        const fill = fillExpense(r, x.text);
        if (fill) { await applyFill(r, fill, { author, now, answer: x.id, by: who.fromPhone(x.author).name }); await react(x.id, x.author); break; }
      }
    }
    const cur = q().one.get(r.id);
    if (cur.state !== 'ask') continue;
    const c = parse(cur.data, {}), at = Date.parse(cur.asked_at || cur.ts);
    if (now - Date.parse(cur.ts) > GIVE_UP_MS && expenseId(cur)) { done(cur, { ...c, gave: 1 }); continue; }
    if (bangkokDay(at) !== bangkokDay(now) && new Date(now + 7 * HOUR).getUTCHours() >= 10) {
      const has = expenseId(cur);
      openEvent({ module: MODULE, kind: 'cash', level: 'yellow', key: `cash:exp:${cur.id}`, title: L`Расход без ответа: ${cur.thb > 0 ? sumOf(cur) : 'сумма не видна'}`,
        text: J([L`${c.by || author.name || 'Сотрудник'}: «${String(src?.text || c.text || 'фото чека').slice(0, 200)}».`, has ? 'Расход записан.' : '', L`Не знаем: ${list(c.need).map((k) => NEED_RU[k]).join(', ')}.`]),
        data: { own: 'cash', ownHint: 'Ответ за сотрудника', ownGo: 'Записать', row: cur.id, acts: [{ act: 'cash', value: `skip:${cur.id}`, label: has ? 'Убрать расход' : 'Не записывать' }] } });
    }
  }
}

/** Вопрос этому человеку лично, на который он может отвечать. quotedId — ответил цитатой */
export function waitingFor(name, now, quotedId = null) {
  const rows = q().asks.all().filter((r) => { const d = parse(r.data, {}); return r.asked_at && (direct(r) || ['bot', 'work'].includes(d.via)) && low(d.by) === low(name); });
  return (quotedId && rows.find((r) => r.asked_id === String(quotedId))) || (quotedId ? null : rows.find((r) => now - Date.parse(r.asked_at) < DIRECT_REPLY_MS)) || null;
}

/** Не записывать / убрать: решение на пульте */
export async function dropExpense(r, by) {
  const id = expenseId(r);
  if (id) (await import('./operations.js')).dropExpenseById(id, { email: 'autopilot' });
  q().put.run('off', nowIso(), by, r.id);
  invalidateCash();
  return Boolean(id);
}

/* ------------------------------------------------------------ Сообщение владельцу */

const PAID = { owner: 'деньги владельца', op: 'из кассы офиса', bank: 'со счёта компании' };
const ruToo = async (s) => { if (!s || scriptOf(s) === 'ru') return s; const t = await inLang(s, 'ru'); return t && t !== s ? `${t} («${s}»)` : s; };

/** Что за расход — для владельца, по-русски; слова сотрудника — с переводом */
export async function noticeText(r, head = '🧾') {
  const d = parse(r.data, {}), car = vehicleByPlate(d.plate), need = list(d.need);
  const where = car ? `, ${carLabel(car)}` : d.noCar === 'private' ? ', личная техника' : d.noCar ? ', не за машину' : '';
  const ai = d.answer ? String(r.note || '').replace(d.answer, '').replace(/^[\s·]+|[\s·]+$/g, '') : r.note;
  const says = d.text && !ai ? d.text : ai;
  const wait = r.state === 'ask' && need.length ? `❓ ${r.asked_at ? 'Спросил' : 'Не сказано'}: ${needRu(need)}.${r.asked_at ? ' Ответа пока нет.' : ''}` : d.mute && lacks(r, d).length ? `❓ Не сказано: ${needRu(lacks(r, d))}.` : '';
  return [
    `${head} <b>Расход ${escapeHtml(sumOf(r))}</b>: ${escapeHtml(`${catName(d)}${where}`)}`,
    says ? escapeHtml(await ruToo(String(says).slice(0, 200))) : '',
    d.answer ? `💬 ${escapeHtml(d.answerBy || d.by || 'Сотрудник')}: ${escapeHtml(await ruToo(d.answer))}` : '',
    escapeHtml(`${r.from_name || d.by || 'Сотрудник'}, ${PAID[d.paid] || (d.method === 'transfer' ? 'переводом' : d.method === 'card' ? 'картой' : 'наличными')}. Записано в «Финансы».`),
    wait
  ].filter(Boolean).join('\n');
}
function keys(r, d) {
  const url = config.staff?.url ? [{ text: 'Открыть «Финансы»', url: `${config.staff.url}/#finance` }] : [];
  if (d.seen) return inlineKeyboard([[{ text: `✅ ${d.seen}`.slice(0, 60), callback_data: `ap:cash:0:seen:${r.id}` }]]);
  const wait = d.why ? [{ text: `⏳ Спросил: ${d.by || 'сотрудник'}`.slice(0, 60), callback_data: `ap:cash:0:why:${r.id}` }] : [{ text: 'Спросить, за что', callback_data: `ap:cash:0:why:${r.id}` }];
  return inlineKeyboard([[{ text: '👍 Ок', callback_data: `ap:cash:0:seen:${r.id}` }, ...wait], ...(url.length ? [url] : [])]);
}

/** Новые расходы — получателям решений. Тому, кто сам записал, не пишем */
export async function notices(now) {
  if (!telegramEnabled) return 0;
  const from = expenseFrom(), all = recipients();
  let n = 0;
  for (const r of q().news.all(iso(now - 36 * HOUR))) {
    const d = parse(r.data, {});
    if (r.state === 'ask' && now - Date.parse(r.ts) < NOTICE_MS) continue;
    const to = all.filter((c) => low(c.name) !== low(d.by));
    if (r.thb < from || !to.length) { q().data.run(JSON.stringify({ ...d, notice: 'off' }), r.id); continue; }
    const text = await noticeText(r), photo = receiptPhoto(r);
    const sent = [];
    for (const c of to) {
      try {
        const m = photo ? await sendPhoto(c.telegramId, photo, text, 'image/jpeg', { reply_markup: keys(r, d) }) : await sendMessage(c.telegramId, text, { disable_web_page_preview: true, reply_markup: keys(r, d) });
        sent.push({ chat: String(c.telegramId), id: m?.message_id || null, photo: Boolean(photo) });
      } catch (err) { console.error(`Autopilot expense: notice about row ${r.id} not delivered:`, err.message); }
    }
    const fresh = parse(q().one.get(r.id).data, {});
    // Telegram недоступен — повторяем, но не бесконечно
    if (sent.length) { q().data.run(JSON.stringify({ ...fresh, notice: iso(now), tg: sent }), r.id); n += 1; } else q().data.run(JSON.stringify({ ...fresh, tries: (d.tries || 0) + 1, ...((d.tries || 0) >= 4 ? { notice: 'failed' } : {}) }), r.id);
  }
  return n;
}
function receiptPhoto(r) {
  const e = q().expense.get(expenseId(r) || 0);
  if (!e?.receipt) return null;
  try { return fs.readFileSync(`${config.dataDir}/expenses/${e.receipt}`); } catch { return null; }
}

/** Ответ пришёл: прежнее сообщение владельцу обновляется; он сам спрашивал — ответ приходит новым сообщением */
async function renew(r, answered = false) {
  const d = parse(r.data, {});
  if (!telegramEnabled || !d.tg?.length) return;
  if (!expenseId(r)) { for (const m of d.tg) await edit(m, `🧾 Расход ${escapeHtml(sumOf(r))} уже есть в «Финансах»: второй раз не записал.`, null); return; }
  if (answered) {
    for (const m of d.tg) await tg('editMessageReplyMarkup', { chat_id: m.chat, message_id: m.id, reply_markup: { inline_keyboard: [] } }).catch(() => null);
    const text = await noticeText(r, '💬'), sent = [];
    for (const chat of new Set(d.tg.map((m) => m.chat))) { const m = await sendMessage(chat, text, { disable_web_page_preview: true, reply_markup: keys(r, d) }).catch(() => null); if (m) sent.push({ chat, id: m.message_id || null, photo: false }); }
    if (sent.length) q().data.run(JSON.stringify({ ...parse(q().one.get(r.id).data, {}), tg: sent }), r.id);
    return;
  }
  const text = await noticeText(r);
  for (const m of d.tg) await edit(m, text, keys(r, d));
}
const edit = (m, text, markup) => tg(m.photo ? 'editMessageCaption' : 'editMessageText', { chat_id: m.chat, message_id: m.id, [m.photo ? 'caption' : 'text']: text, parse_mode: 'HTML', ...(markup ? { reply_markup: markup } : {}) }).catch(() => null);
const showKeys = async (r) => { const d = parse(r.data, {}); for (const m of d.tg || []) await tg('editMessageReplyMarkup', { chat_id: m.chat, message_id: m.id, reply_markup: keys(r, d) }).catch(() => null); };

/** «Ок» под сообщением о расходе */
export async function seen(r, by) {
  const d = parse(r.data, {});
  if (d.seen) return 'Уже отмечено';
  q().data.run(JSON.stringify({ ...d, seen: by || 'Ок' }), r.id);
  await showKeys(q().one.get(r.id));
  return 'Хорошо';
}

/** «Спросить, за что»: вопрос уходит сотруднику, ответ придёт сюда же */
export async function askWhy(r, by, now = Date.now()) {
  const d = parse(r.data, {});
  const person = d.by || 'сотрудник';
  if (d.mute) return { text: 'Бухгалтера бот не спрашивает', keep: true };
  if (!expenseId(r) || r.state === 'off') return { text: 'Этого расхода уже нет в «Финансах»', keep: true };
  if (d.why) return { text: `Уже спросил: ${person}`, keep: true };
  Object.assign(d, { why: by || 1, told: 0, asked: '', asks: 0 });
  delete d.seen;
  d.need = lacks(r, d);
  q().save.run('ask', JSON.stringify(d), r.id);
  q().asked.run(null, null, JSON.stringify(d), r.id);
  const row = await ask(q().one.get(r.id), d, now);
  await showKeys(row);
  return { text: row.asked_at ? `Спросил: ${person}. Ответ придёт сюда` : `Спрошу, как только можно будет написать: ${person}`, keep: true };
}
