/**
 * 💵 Наличные: слова клиента (решение владельца 01.01.2027). Бухгалтера нет, деньги считают по отчётам сотрудников, поэтому
 * бот сверяет их с самим клиентом: «У нас записано, что вы отдали наличными 3 650 ฿ вместе с залогом. Всё верно?»
 *   «да»                → сошлось, владельцу ничего не пишем
 *   другая сумма, «нет», «я переводил» → владельцу три стороны рядом: клиент, сотрудник, касса — и две кнопки
 *   молчит              → не напоминаем, через двое суток вопрос забывается
 * Пишем только в переписку, которую клиент начал сам с номером компании или с ботом в Telegram (CLAUDE.md), днём, не раньше
 * чем через 20 минут после отчёта, один вопрос на получение и не больше одного в день на клиента. Пока с клиентом говорит
 * человек — ждём. Не поняли, какие суммы в отчёте, — не спрашиваем: гадать при клиенте нельзя.
 */

import * as db from './db.js';
import { nowIso, digits, DAY_MS } from './util.js';
import { formatThb } from './format.js';
import { normalizeLanguage } from './i18n.js';
import { at } from './apTexts.js';
import { isOn } from './autopilot.js';
import { openEvent, closeEvent, eventByKey } from './apEvents.js';
import { deliver } from './apAlerts.js';
import { currentRates, moneyOf } from './finance.js';
import { cashBook, cashSince, invalidateCash } from './cashOnHand.js';
import { vehicleByPlate } from './fleetStore.js';
import { plateKey } from './fleet.js';
import { thbOf } from './apExpense.js';
import { sumText } from './apPay.js';
import { chatByAddress, heldBy, clientWrote, writtenWaChat, logOut } from './botChats.js';
import { isWorkKey } from './waLine.js';
import { guardStops } from './botGuard.js';
import { autoSend } from './autoSend.js';
import { samePhone } from './phoneMatch.js';
import { senderOf } from './staffSender.js';
import { handoffAnswer } from './botHandoff.js';
import { L, J } from './phrase.js';

const MODULE = 'receipts';
const MIN = 60000, HOUR = 60 * MIN;
const ASK_AFTER_MS = 20 * MIN;      // отчёт ещё правят, клиент ещё у стойки
const QUIET_MS = 10 * MIN;          // идёт разговор — не вклиниваемся
const FORGET_MS = 2 * DAY_MS;
const NO_SUM_MS = 30 * MIN;         // сказал «нет» и не назвал сумму — пишем владельцу как есть
const ASK_FROM = 9, ASK_TO = 21;
const MIN_THB = 500;
const PER_TICK = 3;
/** Возврат не спрашиваем: там деньги идут клиенту */
const KINDS = new Set(['issue', 'changed', 'extension', 'payment', 'booking']);

const parse = (s, fallback = {}) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const iso = (ms) => new Date(ms).toISOString();
/** До 5 % (не меньше 300 ฿) — это курс и сдача, а не расхождение */
const close = (a, b) => Math.abs(a - b) <= Math.max(300, Math.max(a, b) * 0.05);

let Q = null;
const q = () => Q || (Q = {
  byMessage: db.raw.prepare("SELECT * FROM ap_cash WHERE message_id = ? AND kind = 'client'"),
  add: db.raw.prepare(`INSERT OR IGNORE INTO ap_cash (message_id, n, ts, kind, from_name, to_name, amount, currency, thb, state, asked_at, ref, data)
    VALUES (@message_id, 0, @ts, 'client', @from_name, @to_name, @thb, 'THB', @thb, @state, @asked_at, @ref, @data)`),
  put: db.raw.prepare('UPDATE ap_cash SET state = ?, done_at = ?, done_by = ?, data = ? WHERE id = ?'),
  waiting: db.raw.prepare("SELECT * FROM ap_cash WHERE kind = 'client' AND state IN ('asked', 'no') AND ref = ? ORDER BY id DESC LIMIT 1"),
  open: db.raw.prepare("SELECT * FROM ap_cash WHERE kind = 'client' AND state IN ('asked', 'no') ORDER BY id"),
  today: db.raw.prepare("SELECT 1 FROM ap_cash WHERE kind = 'client' AND ref = ? AND asked_at > ? LIMIT 1"),
  fix: db.raw.prepare(`INSERT OR IGNORE INTO ap_cash (message_id, n, ts, kind, from_name, to_name, amount, currency, thb, state, done_at, done_by, ref, note, data)
    VALUES (@message_id, 0, @ts, 'fix', @from_name, @to_name, @thb, 'THB', @thb, 'ok', @ts, @by, NULL, 'Поправка: как сказал клиент', '{}')`),
  report: db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?'),
  // Клиент этой машины по журналу: выдача или бронь, которая идёт в этот день
  renter: db.raw.prepare(`SELECT client_name, client_phone FROM vehicle_events WHERE plate_key = ? AND undone_at IS NULL AND client_phone IS NOT NULL AND client_phone != ''
    AND date_from <= ? AND (date_to IS NULL OR date_to >= ?) ORDER BY at DESC LIMIT 1`),
  requests: db.raw.prepare("SELECT client_phone, client_chat_id, client_name FROM requests WHERE client_chat_id IS NOT NULL AND client_phone IS NOT NULL AND created_at > ? ORDER BY id DESC"),
  lastOut: db.raw.prepare("SELECT who, auto FROM bot_messages WHERE chat_key = ? AND who NOT IN ('client', 'system') ORDER BY id DESC LIMIT 1"),
  after: db.raw.prepare('SELECT at, who, text, auto FROM bot_messages WHERE chat_key = ? AND at > ? ORDER BY id LIMIT 12')
});

/* ------------------------------------------------------------ Что записал сотрудник */

const merge = (list) => {
  const m = new Map();
  for (const x of list) m.set(x.currency, (m.get(x.currency) || 0) + Number(x.amount));
  return [...m].map(([currency, amount]) => ({ currency, amount: Math.round(amount * 100) / 100 }));
};
const inThb = (list) => list.reduce((s, x) => s + thbOf(x.amount, x.currency), 0);
const fits = (list, thb) => list.length > 0 && Math.abs(inThb(list) - thb) <= Math.max(60, thb * 0.015);

/**
 * Принятые наличные по валютам, как их отдавал клиент: «3 650 ฿ и 300 $». В отчёте рядом стоят перевод и предоплата —
 * берём только тот набор строк, который даёт ровно принятую сумму. Не сложилось — null: не спрашиваем
 */
export function givenCash(row, r) {
  if (!row) return r.cur?.length ? null : [{ currency: 'THB', amount: r.thb }];
  let m;
  try { m = moneyOf(row, currentRates().rates); } catch { return null; }
  const clean = (l) => (l || []).filter((x) => x.amount > 0 && x.currency).map((x) => ({ currency: String(x.currency).toUpperCase(), amount: Number(x.amount) }));
  for (const list of [clean(m.inHand), clean(m.inCash)]) {
    if (fits(list, r.thb)) return merge(list);
    if (list.length < 2 || list.length > 6) continue;
    for (let mask = 1; mask < 2 ** list.length - 1; mask += 1) {
      const part = list.filter((_, i) => mask & (1 << i));
      if (fits(part, r.thb)) return merge(part);
    }
  }
  const dep = clean(m.depCur);
  if (r.dep > 0 && dep.length && r.thb - r.dep >= 0 && Math.abs(inThb(dep) - r.dep) <= Math.max(60, r.dep * 0.03)) return merge([...(r.thb - r.dep >= 1 ? [{ currency: 'THB', amount: r.thb - r.dep }] : []), ...dep]);
  const foreign = [...clean(m.inHand), ...clean(m.inCash), ...dep].some((x) => x.currency !== 'THB') || /\$|€|₽|\b(?:usd|eur|euro?s?|rub|usdt|gbp|aud)\b|долл|евро|руб/i.test(row.text || '');
  return foreign ? null : [{ currency: 'THB', amount: r.thb }];
}

/** Отдал ровно залог («Received: 500 usd in cash», залог 500 usd) — так и пишем */
function onlyDeposit(row, r, given) {
  if (r.dep > 0 && r.thb - r.dep < 50) return true;
  if (!row || !(r.dep > 0)) return false;
  let dep;
  try { dep = merge((moneyOf(row, currentRates().rates).depCur || []).filter((x) => x.amount > 0 && x.currency)); } catch { return false; }
  return dep.length === given.length && dep.every((x) => given.some((y) => y.currency === x.currency && Math.abs(y.amount - x.amount) < 1));
}

const AND = { ru: ' и ', en: ' and ', th: ' และ ', zh: ' 和 ' };
export const cashWords = (list, lang) => [...list].sort((a, b) => Number(b.currency === 'THB') - Number(a.currency === 'THB')).map((x) => sumText(x.amount, x.currency)).join(AND[lang] || ' + ');

/** То же для владельца: «3 650 ฿ + 300 USD» */
const plain = (list) => cashWords(list, null);

/* ------------------------------------------------------------ Чей это чат */

/** Телефон клиента: из отчёта, иначе — кто сейчас с этой машиной */
function clientOf(row, r) {
  const f = parse(row?.data).fields || {};
  const raw = typeof f.contact === 'string' ? f.contact : [f.contact?.phone, f.contact?.name].filter(Boolean).join(' ');
  const phone = (String(raw || '').match(/\+?\d[\d\s().-]{6,18}\d/) || [])[0] || null;
  if (phone && digits(phone).length >= 8) return { phone, name: null };
  const day = new Date(r.at + 7 * HOUR).toISOString().slice(0, 10);
  const e = r.plate ? q().renter.get(plateKey(r.plate), day, day) : null;
  return e ? { phone: e.client_phone, name: e.client_name } : null;
}

/** Чат, который клиент начал сам: WhatsApp компании или Telegram-бот. Рабочий телефон — не здесь: там только ответы на входящие */
function chatOfClient(phone, now) {
  const wa = writtenWaChat(phone);
  const list = wa && !isWorkKey(wa.chat_key) ? [wa] : [];
  for (const x of q().requests.all(iso(now - 90 * DAY_MS))) {
    if (!samePhone(phone, x.client_phone)) continue;
    const c = chatByAddress(x.client_chat_id);
    if (c && clientWrote(c) && !isWorkKey(c.chat_key) && !list.some((y) => y.chat_key === c.chat_key)) list.push(c);
  }
  // Писал и туда и туда — где писал позже
  return list.filter((c) => !senderOf({ channel: c.channel, phone: c.phone || (c.channel === 'whatsapp' ? c.chat_key.slice(3) : null), chatId: c.address }))
    .sort((a, b) => String(b.last_client_at || '').localeCompare(String(a.last_client_at || '')))[0] || null;
}

const langFor = (chat) => {
  const saved = db.getChatLanguage(chat.chat_key);
  return saved ? normalizeLanguage(saved) : /[Ѐ-ӿ]/.test(chat.name || '') ? 'ru' : /[฀-๿]/.test(chat.name || '') ? 'th' : 'en';
};

/* ------------------------------------------------------------ Вопрос */

let send = async (chat, text) => {
  if (chat.channel === 'telegram') {
    const [{ sendMessage }, { escapeHtml }] = await Promise.all([import('./telegram/api.js'), import('./format.js')]);
    const sent = await sendMessage(chat.address, escapeHtml(text));
    logOut({ key: chat.chat_key, text, who: 'bot', extId: sent?.message_id ?? null, auto: 'cash' });
    return;
  }
  await (await import('./wabot.js')).wabotSend(chat.address, text, null, { auto: 'cash' });
};
let mayWa = async (chat) => {
  const [{ waMayAuto }, { allowedPhone }] = await Promise.all([import('./wabot.js'), import('./botReminders.js')]);
  return waMayAuto(chat.address) && allowedPhone(chat.phone || chat.chat_key.slice(3));
};
/** Тестам */
export function setClientCashSend(fn, may = async () => true) { send = fn; mayWa = may; }

/** Кого и о чём спросить сейчас: получения наличных за последние сутки, о которых ещё не спрашивали */
export async function askClients(now = Date.now()) {
  const hour = new Date(now + 7 * HOUR).getUTCHours();
  if (hour < ASK_FROM || hour >= ASK_TO) return 0;
  const since = cashSince();
  if (!since) return 0;
  let n = 0;
  for (const r of cashBook(currentRates().rates, since).receipts) {
    if (n >= PER_TICK) break;
    if (!KINDS.has(r.kind) || r.thb < MIN_THB || now - r.at < ASK_AFTER_MS || now - r.at > DAY_MS) continue;
    // Агент берёт деньги своего клиента и рассчитывается отдельно
    if (['agent', 'investor'].includes(r.who.role) || ['agent', 'investor'].includes(r.author?.role)) continue;
    const id = `c:${r.id}`;
    if (q().byMessage.get(id)) continue;
    const row = r.src === 'group' ? q().report.get(r.id) : null;
    const client = clientOf(row, r);
    const chat = client && chatOfClient(client.phone, now);
    // Чата нет — первыми не пишем. Отсканирует QR из договора и напишет сам — спросим
    if (!chat) continue;
    const car = vehicleByPlate(r.plate);
    const base = { message_id: id, ts: r.ts, from_name: client.name || chat.name || null, to_name: r.who.name || null, thb: r.thb, ref: chat.chat_key };
    const off = (why) => q().add.run({ ...base, state: 'off', asked_at: null, data: JSON.stringify({ why }) });
    const given = givenCash(row, r);
    if (!given) { off('sum'); continue; }
    if (q().today.get(chat.chat_key, iso(now - 20 * HOUR))) { off('asked'); continue; }
    if (heldBy(chat.chat_key) || guardStops(chat.chat_key) || now - Date.parse(chat.last_at || 0) < QUIET_MS) continue;
    if (chat.channel === 'whatsapp' && !(await mayWa(chat))) continue;
    const lang = langFor(chat);
    const model = car?.clientModel || car?.model || '';
    const text = at(lang, model ? 'cash_ask' : 'cash_ask_any', { model, sum: cashWords(given, lang), dep: !(r.dep > 0) ? '' : at(lang, onlyDeposit(row, r, given) ? 'cash_dep_only' : 'cash_dep') });
    try {
      const why = await autoSend(chat.chat_key, 'cash', () => send(chat, text), now);
      if (why) continue;
    } catch (err) { console.error(`Client cash: question about ${id} not sent:`, err.code || err.message); continue; }
    q().add.run({ ...base, state: 'asked', asked_at: iso(now), data: JSON.stringify({ cur: given, dep: r.dep, plate: r.plate, model, receipt: r.id, kind: r.kind, lang, author: r.author?.name || null, role: r.who.type }) });
    n += 1;
  }
  return n;
}

/* ------------------------------------------------------------ Ответ клиента */

const CUR = [
  ['THB', /^(?:฿|thb|ba(?:ht|th|t)s?|bht|бат\p{L}*|บาท|泰铢|铢)$/iu], ['USDT', /^(?:usdt|юсдт|тезер|tether)$/iu], ['USD', /^(?:\$|usd|dollars?|bucks?|долл\p{L}*|бакс\p{L}*|ดอลลาร์\p{M}*|美元|美金)$/iu],
  ['EUR', /^(?:€|eur|euros?|евро)$/iu], ['RUB', /^(?:₽|rub|rubles?|roubles?|руб\p{L}*|р|卢布)$/iu], ['GBP', /^(?:£|gbp|pounds?|фунт\p{L}*)$/iu], ['CNY', /^(?:¥|cny|rmb|yuan|юан\p{L}*|人民币|元)$/iu], ['AUD', /^aud$/iu]
];
const curOf = (w) => (w ? CUR.find(([, re]) => re.test(w))?.[0] || null : null);
const NUM = /([$€₽฿£¥#№]?)\s?(?<![\d.,:/])(\d{1,3}(?:[ \u00a0,.]\d{3})+(?!\d)|\d+(?:[.,]\d{1,2})?(?!\d))\s?(k|к|тыс(?:яч\p{L}*)?\.?)?(?![\p{L}\d]*:)\s*([\p{L}\p{M}]+|[$€₽฿£¥])?/giu;
const NOT_MONEY = /^(?:янв|фев|мар|апр|ма[йя]|июн|июл|авг|сен|окт|ноя|дек|числ|час|мин|дн[яе]|день|сут|недел|месяц|год|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|day|hour|week|month|year|am|pm|st|nd|rd|th|km|км|cc|วัน|ชั่วโมง|โมง|เดือน|天|小时|月|日|号|点)/iu;

/** Суммы, которые назвал клиент: [{ amount, currency | null }]. Даты, время, номера машин и телефоны — не суммы */
export function saidSums(text, plates = []) {
  const out = [];
  const s = String(text || '').replace(/\+\d[\d\s()-]{7,18}\d|(?<!\d)\d{9,}/g, ' ').replace(/\d{1,4}(?:[:/]\d{1,4})+/g, ' ');
  for (const m of s.matchAll(NUM)) {
    const [, pre, raw, kilo, word] = m;
    if (['#', '№'].includes(pre)) continue;
    const cur = curOf(pre) || curOf(word);
    if (!cur && word && NOT_MONEY.test(word)) continue;
    const flat = raw.replace(/[ \u00a0]/g, '');
    let amount = /^\d{1,3}(?:[.,]\d{3})+$/.test(flat) ? Number(flat.replace(/[.,]/g, '')) : Number(flat.replace(',', '.'));
    if (kilo) amount *= 1000;
    if (!Number.isFinite(amount) || amount <= 0 || amount > 9e6) continue;
    if (!cur && (amount < 100 || plates.includes(String(raw)))) continue;
    out.push({ amount, currency: cur });
  }
  return out;
}

const YES = /^(?:(?:да|ага|угу|верно|правильно|точно|именно|подтверждаю|в[сc][её] (?:верно|так|правильно|точно|ок|хорошо|сходится)|так и есть|совершенно верно|ок(?:ей)?|yes+|yep|yeah|yup|ok(?:ay)?|correct|right|exactly|true|confirm(?:ed)?|that'?s (?:right|correct)|all (?:good|correct|right)|it'?s (?:right|correct)|sure|ja|si|oui)(?![\p{L}])|ถูก|ใช่|ค่ะ|ครับ|โอเค|对|是|没错|正确|好)|^[\s👍👌✅🙏+]+$/iu;
const NO = /^(?:(?:нет|неа|не(?:\s|-)?(?:верно|так|правильно|совсем|то)|неправильно|неверно|ошибка|no+|nope|not (?:correct|right|true|quite|exactly)|wrong|incorrect)(?![\p{L}])|ไม่|不|没有)/iu;
const NONE = /(?<!\p{L})(?:не|ничего не|ещ[её] не)\s+(?:за)?(?:платил|оплачивал|отдавал|давал|вносил|передавал)\p{L}*|(?:did\s?n[o']?t|have\s?n[o']?t|never|not yet|not)\s+(?:pa(?:y|id)|g[ia]ve|given|hand)|ยังไม่(?:ได้)?จ่าย|ไม่ได้จ่าย|没(?:有)?付|还没付/iu;
const MOVED = /(?<!\p{L})(?:перев[её]л|перевод|перечисл|скинул|картой|на карту|по карте|крипт)\p{L}*|\b(?:transfer(?:red)?|by card|bank|wire[d]?|online|crypto|qr)\b|โอน|转账|刷卡/iu;
const CASH = /налич|\bcash\b|เงินสด|现金/iu;
const PAID = /(?<!\p{L})(?:отда|дал|дала|заплат|оплат|плат|внес|внёс|всего|итого|вместе|залог|депозит)\p{L}*|\b(?:gave|paid|pay|handed|total|deposit|altogether|only)\b|จ่าย|ให้|มัดจำ|付|给|押金|一共/iu;

/**
 * Что ответил клиент на «вы отдали …, всё верно?»: { is: 'ok' } | { is: 'other', thb, sums } | { is: 'none', moved } | { is: 'no' } | null
 * asked — { cur: [{ currency, amount }], thb, plate }
 */
export function readCash(text, asked) {
  const s = String(text || '').trim();
  if (!s || s.length > 400) return null;
  const ask = /[?？]/.test(s);
  const yes = YES.test(s) || (!ask && handoffAnswer(s) === 'yes'), no = !yes && NO.test(s);
  const sums = s.length <= 220 ? saidSums(s, [String(asked.plate || '')]) : [];
  if (sums.length && (yes || no || PAID.test(s) || CASH.test(s) || (!ask && s.length <= 60))) {
    // «300» рядом с «300 $» из вопроса — те же доллары; без валюты и без пары — баты
    const left = [...asked.cur];
    const said = sums.map((x) => {
      const i = left.findIndex((y) => (!x.currency || x.currency === y.currency || (x.currency === 'USD' && y.currency === 'USDT')) && Math.abs(x.amount - y.amount) <= Math.max(1, y.amount * 0.005));
      if (i < 0) return { amount: x.amount, currency: x.currency || 'THB' };
      const [y] = left.splice(i, 1);
      return { ...y, same: true };
    });
    if (said.every((x) => x.same) && (yes || !left.length)) return { is: 'ok' };
    const thb = inThb(said);
    if (sameMoney(merge(said), asked.cur) ?? close(thb, asked.thb)) return { is: 'ok' };
    // «Да, 3650. А продлить за 5000 можно?» — про деньги сказал «да», остальное — новый разговор
    if (yes && ask) return { is: 'ok' };
    if (!ask || no || PAID.test(s)) return { is: 'other', thb: Math.round(thb), sums: merge(said) };
  }
  if (!yes && NONE.test(s)) return { is: 'none', moved: MOVED.test(s) };
  if (!yes && MOVED.test(s) && !CASH.test(s) && !ask) return { is: 'none', moved: true };
  if (yes) return { is: 'ok' };
  return no ? { is: 'no' } : null;
}

/** Те же валюты — сравниваем каждую (округлил до сотни — не расхождение); другие, «всё вместе 13 500 бат», — null: сравниваем в батах */
function sameMoney(said, asked) {
  if (said.length !== asked.length || !asked.every((a) => said.some((x) => x.currency === a.currency))) return null;
  return asked.every((a) => Math.abs(said.find((x) => x.currency === a.currency).amount - a.amount) <= Math.max(thbOf(1, a.currency) > 5 ? 1 : 100, a.amount * 0.02));
}

const settle = (r, state, by, extra = {}) => q().put.run(state, nowIso(), by, JSON.stringify({ ...parse(r.data), ...extra }), r.id);

/** Три стороны рядом: что говорит клиент, что записал сотрудник, что в кассе */
function facts(r, answer, said) {
  const d = parse(r.data);
  const rec = (cashBook(currentRates().rates, cashSince() || iso(Date.now() - 30 * DAY_MS)).receipts).find((x) => x.id === d.receipt);
  const desk = (rec?.conf || []).filter((c) => c.entryId).reduce((s, c) => s + c.thb, 0);
  const car = vehicleByPlate(d.plate);
  const quote = String(said || '').slice(0, 160), sum = plain(d.cur);
  return [
    car ? `${car.clientModel || car.model} #${car.plate}.` : '',
    answer.is === 'other' ? L`Клиент: ${plain(answer.sums)} («${quote}»).` : answer.moved ? L`Клиент: платил переводом («${quote}»).` : answer.is === 'none' ? L`Клиент: не платил («${quote}»).` : L`Клиент: сумма неверная («${quote}»).`,
    !r.to_name ? L`В отчёте: ${sum}. Кто принял деньги, не сказано.` : d.dep > 0 ? L`Сотрудник ${r.to_name}: ${sum}, вместе с залогом.` : L`Сотрудник ${r.to_name}: ${sum}.`,
    desk > 0 ? L`В кассе: ${formatThb(desk)}.` : 'В кассу пока не сдано.'
  ];
}

/** Не сошлось: событие на пульт и сообщение владельцу в Telegram */
async function differs(r, answer, said) {
  const thb = answer.is === 'other' ? answer.thb : answer.is === 'none' ? 0 : null;
  settle(r, 'differs', null, { said: String(said || '').slice(0, 300), client: thb, sums: answer.sums || null });
  const gap = thb === null ? null : r.thb - thb;
  const e = openEvent({ module: MODULE, kind: 'cash', level: 'yellow', key: `cash:client:${r.id}`, again: true, chatKey: r.ref, plate: parse(r.data).plate || null,
    title: gap === null ? L`Клиент не согласен с суммой: ${r.from_name || 'имя не указано'}` : gap > 0 ? L`Клиент отдал меньше на ${formatThb(gap)}: ${r.from_name || 'имя не указано'}` : L`Клиент отдал больше на ${formatThb(-gap)}: ${r.from_name || 'имя не указано'}`,
    text: J(facts(r, answer, said)),
    data: { acts: [{ act: 'cash', value: `cstaff:${r.id}`, label: 'Верно у сотрудника', main: true }, ...(thb === null ? [{ act: 'cash', value: `done:${r.id}`, label: 'Разобрался' }] : [{ act: 'cash', value: `cclient:${r.id}`, label: 'Верно у клиента' }])] } });
  if (isOn(MODULE)) await deliver(eventByKey(`cash:client:${r.id}`) || e, { icon: '💵' }).catch((err) => console.error('Client cash: owner not told:', err.message));
}

/** Запомнить ответ. Возвращает, что сказать клиенту (ключ текста) или null — это был не ответ о деньгах */
async function take(r, text) {
  const d = parse(r.data);
  const a = readCash(text, { cur: d.cur, thb: r.thb, plate: d.plate });
  if (!a) return null;
  if (a.is === 'ok') {
    settle(r, 'ok', 'client', { said: String(text).slice(0, 200) });
    return 'cash_ok';
  }
  if (a.is === 'no') {
    if (r.state === 'no') return null;
    q().put.run('no', nowIso(), null, JSON.stringify({ ...d, said: String(text).slice(0, 200) }), r.id);
    return 'cash_how';
  }
  await differs(r, a, [r.state === 'no' ? d.said : '', text].filter(Boolean).join(' '));
  return 'cash_noted';
}

/**
 * Ответ клиента боту. true — разобрали здесь; «да» с вопросом или просьбой — деньги записали, разговор идёт дальше.
 * Короткое «да» — ответ на последнее сообщение бота: если после вопроса о деньгах бот писал о другом, это не про деньги
 */
export async function clientCashReply(chat, text, now = Date.now()) {
  const r = q().waiting.get(chat.key);
  if (!r || !isOn(MODULE) || now - Date.parse(r.asked_at) > FORGET_MS) return false;
  if (r.state === 'asked' && q().lastOut.get(chat.key)?.auto !== 'cash') return false;
  const key = await take(r, text);
  if (!key) return false;
  const lang = normalizeLanguage(db.getChatLanguage(chat.key) || parse(r.data).lang || 'en');
  // «Да. А когда вернёте залог?» — благодарность не нужна, нужен ответ на вопрос
  const more = key === 'cash_ok' && (/[?？]/.test(text) || String(text).trim().length > 60);
  if (more) return false;
  await chat.ui.send(at(lang, key));
  return true;
}

/* ------------------------------------------------------------ Раз в минуту */

/** Бот молчал (с клиентом говорил человек) — ответ о деньгах всё равно учитываем; старые вопросы забываем */
async function late(now) {
  for (const r of q().open.all()) {
    if (now - Date.parse(r.asked_at) > FORGET_MS) { settle(r, 'off', null, { why: 'silent' }); continue; }
    if (r.state === 'no') {
      if (now - Date.parse(r.done_at || r.asked_at) > NO_SUM_MS) await differs(r, { is: 'no' }, parse(r.data).said);
      continue;
    }
    for (const m of q().after.all(r.ref, r.asked_at)) {
      if (m.auto === 'cash') continue;
      if (m.who !== 'client') break;
      if (now - Date.parse(m.at) < 2 * MIN) break;
      if (!m.text) continue;
      if (await take(r, m.text)) break;
    }
  }
}

export async function clientCashTick(now = Date.now()) {
  if (!isOn(MODULE)) return 0;
  await late(now);
  return askClients(now);
}

/** Решение владельца: верно у сотрудника — всё остаётся; верно у клиента — у того, кто принимал, на руках станет столько, сколько назвал клиент */
export function decideClient(r, side, by) {
  const d = parse(r.data);
  let text = 'Записал: верно у сотрудника.';
  if (side === 'client') {
    const gap = r.thb - (d.client ?? r.thb);
    if (r.to_name && gap) {
      q().fix.run({ message_id: `fix:${r.id}`, ts: nowIso(), from_name: gap > 0 ? r.to_name : null, to_name: gap < 0 ? r.to_name : null, thb: Math.abs(gap), by });
      invalidateCash();
      text = gap > 0 ? L`Записал: верно у клиента. На руках у ${r.to_name} теперь на ${formatThb(gap)} меньше.` : L`Записал: верно у клиента. На руках у ${r.to_name} теперь на ${formatThb(-gap)} больше.`;
    } else text = 'Записал: верно у клиента. Кто принял деньги, в отчёте не сказано, поэтому ни у кого не поменял.';
  }
  settle(r, 'ok', by, { right: side });
  closeEvent(`cash:client:${r.id}`, { by, answer: side === 'client' ? 'верно у клиента' : 'верно у сотрудника' });
  return text;
}

/** Сколько клиентов подтвердили наличные за день — строкой в вечернее сообщение */
export function confirmedToday(fromIso) {
  const x = db.raw.prepare("SELECT COUNT(*) n, COALESCE(SUM(thb), 0) thb FROM ap_cash WHERE kind = 'client' AND state = 'ok' AND done_by = 'client' AND done_at >= ?").get(fromIso);
  return x.n ? `Клиенты подтвердили наличные: ${x.n} на ${formatThb(x.thb)}.` : '';
}
