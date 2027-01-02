/**
 * 💸 Скидка на автопилоте (решение владельца 01.01.2027).
 *   клиент просит скидку → «Какую скидку вы хотите?» (asked)
 *   → назвал → «Спрошу у руководства. Если согласуют, забронируете сегодня и внесёте предоплату?» (promised)
 *   → «да» → вопрос руководству: кнопки в Telegram и на пульте (wait) → ответ клиенту и сразу оформление (given / refused).
 * Клиент не готов бронировать — руководство не беспокоим, выясняем, что мешает.
 * Согласованная цена действует на эту модель и эти даты неделю; поменял — цена снова по прайсу.
 * Числа из слов клиента достаёт код (readDiscount), ИИ скидку не обещает и цифр не называет.
 */

import { accidentOf, saysAccident } from './accidentTalk.js';
import { activeDeal } from './apDealStore.js';
import * as db from './db.js';
import { nowIso, DAY_MS, offHoursSince } from './util.js';
import { formatThb, formatShortDate, rentalDays } from './format.js';
import { normalizeLanguage } from './i18n.js';
import { at } from './apTexts.js';
import { g } from './groupTexts.js';
import { telegramMissing, isOn } from './autopilot.js';
import { registerModule, onAction } from './apRegistry.js';
import { openEvent, closeEvent, logEvent, eventById, eventByKey } from './apEvents.js';
import { notify } from './apAlerts.js';
import { findAvailableModels } from './fleet.js';
import { prepayPlan } from './prepay.js';
import { handoffAnswer } from './botHandoff.js';
import { withChat } from './apChat.js';
import { messagesOf } from './botChats.js';

const MODULE = 'discount';
registerModule(MODULE, (staff) => telegramMissing(staff));

const HOUR = 3600000;
/** Разговор о скидке не закончили — через столько забываем */
const TALK_MS = 24 * HOUR;
const GIVEN_MS = 7 * DAY_MS;
/** Руководство молчит — столько минут до «ещё жду ответ» */
const SLOW_MIN = 40;

let Q = null;
const q = () => Q || (Q = {
  add: db.raw.prepare(`INSERT INTO ap_discounts (chat_key, state, model, date_from, date_to, list_thb, asked, asked_thb, session, created_at, updated_at)
    VALUES (:chat, :state, :model, :from, :to, :list, :asked, :sum, :session, :now, :now)`),
  open: db.raw.prepare("SELECT * FROM ap_discounts WHERE chat_key = ? AND state IN ('asked', 'promised', 'wait') AND updated_at >= ? ORDER BY id DESC LIMIT 1"),
  one: db.raw.prepare('SELECT * FROM ap_discounts WHERE id = ?'),
  last: db.raw.prepare("SELECT * FROM ap_discounts WHERE chat_key = ? AND model = ? AND date_from = ? AND date_to = ? AND state = ? AND decided_at >= ? ORDER BY id DESC LIMIT 1"),
  said: db.raw.prepare('UPDATE ap_discounts SET state = :state, asked = :asked, asked_thb = :sum, updated_at = :now WHERE id = :id'),
  state: db.raw.prepare('UPDATE ap_discounts SET state = :state, updated_at = :now WHERE id = :id'),
  decide: db.raw.prepare("UPDATE ap_discounts SET state = :state, given_thb = :given, decided_at = :now, decided_by = :by, updated_at = :now WHERE id = :id AND state = 'wait'"),
  told: db.raw.prepare('UPDATE ap_discounts SET told_at = ? WHERE id = ?'),
  drop: db.raw.prepare("UPDATE ap_discounts SET state = 'dropped', updated_at = ? WHERE chat_key = ? AND state IN ('first', 'asked', 'promised')"),
  first: db.raw.prepare("SELECT * FROM ap_discounts WHERE chat_key = ? AND state = 'first' AND updated_at >= ? ORDER BY id DESC LIMIT 1"),
  waiting: db.raw.prepare("SELECT * FROM ap_discounts WHERE state = 'wait' ORDER BY id")
});

const parse = (v) => { try { return JSON.parse(v || 'null'); } catch { return null; } };
const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const isoDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));

/* ------------------------------------------------------------ Слова клиента */

const W = (words) => `(?<![\\p{L}])(?:${words})(?![\\p{L}])`;
const ASKS = new RegExp([
  W('скид\\p{L}*|скин(?:ь|е)те|скинете|сброс(?:ь|и)те|уступ(?:ите|ишь|ка)|поторгу\\p{L}*|торг'),
  W('(?:по)?дешевле'), W('discounts?|(?:best|better|good|great|nice|special|any|cheaper)\\s+deals?|(?:make|give|do|offer)\\s+(?:me\\s+|us\\s+)?(?:a\\s+)?deal|(?:best|better|last|lower|good)\\s+price|cheaper|any\\s+offer'),
  'ส่วนลด|ลด(?:ราคา|ได้|หน่อย|อีก)|折扣|便宜[点些一]|优惠|打折'
].join('|'), 'iu');
// «Есть модели подешевле?» — это другая модель, а не скидка на эту
const OTHER_MODEL = new RegExp(`${W('модел\\p{L}*|вариант\\p{L}*|что-?(?:нибудь|то)|друг\\p{L}*|есть\\s+(?:что|ли)|model|another|other|something|option')}|รุ่น|คันอื่น|别的|其他|车型`, 'iu');
const CHEAPER_ONLY = new RegExp(`${W('(?:по)?дешевле|cheaper|deals?')}`, 'iu');

/** Клиент просит скидку на то, что уже выбрал */
export function asksDiscount(text) {
  const s = String(text || '');
  if (!ASKS.test(s) || s.length > 500 || saysAccident(s)) return false;
  const strong = ASKS.test(s.replace(new RegExp(CHEAPER_ONLY.source, 'giu'), ' '));
  return strong || !OTHER_MODEL.test(s);
}

const NUM = '(\\d{1,3}(?:[ \\u00a0,.]\\d{3})+|\\d+(?:[.,]\\d+)?)';
const toNum = (v) => (/^\d{1,3}(?:[ \u00a0,.]\d{3})+$/.test(v) ? Number(v.replace(/[^\d]/g, '')) : Number(v.replace(',', '.')));
const PCT_WORD = '(?:%|％|проц\\p{L}*|percent|per\\s*cent|pct|เปอร์เซ็น\\p{L}*)';
const PCT = new RegExp(`${NUM}\\s*(?:${PCT_WORD}|折)`, 'iu');
// «Процентов 15», «ลด 10 เปอร์เซ็นต์» — слово раньше числа
const PCT_BEFORE = new RegExp(`${PCT_WORD}\\s*(?:на\\s*)?${NUM}`, 'iu');
const SUM = new RegExp(`${NUM}\\s*(к|k|тыс\\p{L}*|тыщ\\p{L}*|พัน|千)?(?![\\p{L}\\d])`, 'giu');
const PER_DAY = new RegExp(`${W('в\\s+(?:день|сутки)|за\\s+(?:день|сутки)|сутки|per\\s+day|a\\s+day|daily|/\\s*day')}|/\\s*(?:день|сут|day)|ต่อวัน|วันละ|每天|一天`, 'iu');
const OFF = new RegExp(`${W('скидк\\p{L}*\\s+(?:в\\s+|на\\s+)?|скиньте|скинь|сбросьте|сброс|минус|уступите|discount\\s+(?:of\\s+)?|minus|less')}|\\d\\s*(?:฿|thb|baht|бат\\p{L}*)?\\s*off(?!\\p{L})|ลด`, 'iu');
const BEST = new RegExp(`${W('максимальн\\p{L}*|какую\\s+(?:дад|мож)\\p{L}*|сколько\\s+(?:дад|мож|скин)\\p{L}*|любую|не\\s+знаю|побольше|на\\s+ваше|best|maximum|max|any|as\\s+much|whatever|you\\s+(?:can|tell)|don.?t\\s+know')}|เท่าไหร่ก็ได้|มากที่สุด|最多|随便|尽量`, 'iu');

/**
 * Какую скидку хочет клиент: { thb, pct } — сумма за весь срок и процент; { best: true } — «сколько дадите»; null — не понять.
 * list — цена по прайсу за весь срок, days — суток
 */
export function readDiscount(text, list, days = 1) {
  const s = String(text || '').trim();
  if (!s || !(list > 0)) return null;
  const out = (thb) => {
    const sum = Math.round(thb / 10) * 10;
    if (!(sum > 0) || sum >= list || sum < list * 0.2) return null;
    return { thb: sum, pct: Math.round((1 - sum / list) * 1000) / 10 };
  };
  const p = PCT.exec(s) || PCT_BEFORE.exec(s);
  if (p) {
    let n = toNum(p[1]);
    // «8 折» по-китайски — платят 80 %
    if (/折$/u.test(p[0].trim())) n = n < 10 ? 100 - n * 10 : 100 - n;
    return n > 0 && n <= 80 ? out(list * (1 - n / 100)) : null;
  }
  if (new RegExp(W('половин\\p{L}*|вдвое|half'), 'iu').test(s)) return out(list / 2);
  const nums = [...s.matchAll(SUM)].map((m) => toNum(m[1]) * (m[2] ? 1000 : 1)).filter((n) => n >= 10);
  for (const n of nums) {
    if (PER_DAY.test(s) && n * days < list) { const r = out(n * days); if (r) return r; }
    if (OFF.test(s) && n < list * 0.8) { const r = out(list - n); if (r) return r; }
    const whole = out(n);
    if (whole) return whole;
    // «Давайте за 700» при цене 850 в день — это цена за день
    if (days > 1 && n >= (list / days) * 0.4 && n < list / days) { const r = out(n * days); if (r) return r; }
  }
  if (!nums.length && BEST.test(s)) return { best: true };
  return null;
}

/** Что предложить руководству кнопками: сколько просит клиент и на ступень меньше */
export function offersFor(list, want) {
  const pcts = [];
  const push = (n) => { const v = Math.round(n * 10) / 10; if (v >= 1 && !pcts.includes(v)) pcts.push(v); };
  const asked = want?.pct || 0;
  if (!asked) { push(10); push(5); } else if (asked > 30) { push(20); push(10); } else {
    push(asked);
    push(asked > 5 ? Math.max(5, Math.floor((asked * 0.7) / 5) * 5) : 0);
  }
  return pcts.map((pct) => ({ pct, total: want?.thb && pct === asked ? want.thb : Math.round((list * (1 - pct / 100)) / 10) * 10 }));
}

/* ------------------------------------------------------------ Разговор с клиентом */

const openOf = (chatKey, now = Date.now()) => q().open.get(String(chatKey), new Date(now - TALK_MS).toISOString());

/** Согласованная цена на эту модель и эти даты; null — нет */
export function agreedPrice(chatKey, { model, dateFrom, dateTo } = {}, now = Date.now()) {
  if (!model || !isoDay(dateFrom) || !isoDay(dateTo)) return null;
  const d = q().last.get(String(chatKey), model, dateFrom, dateTo, 'given', new Date(now - GIVEN_MS).toISOString());
  return d?.given_thb ? { id: d.id, thb: d.given_thb, list: d.list_thb, pct: Math.round((1 - d.given_thb / d.list_thb) * 1000) / 10, by: d.decided_by } : null;
}

/** Что ИИ должен знать о скидке этого клиента; null — ничего */
export function discountForAi(chatKey, now = Date.now()) {
  const d = openOf(chatKey, now);
  if (d?.state === 'wait') return `the management is deciding on a discount for ${d.model} right now; the system will write the answer itself. Never name or promise any discount, keep answering other questions`;
  if (d?.state === 'asked') return `the system has just asked the client what discount they want for ${d.model}; the system reads the number itself. Never name or promise any discount`;
  if (d?.state === 'promised') return `the system has just asked the client whether they will book ${d.model} today if the management agrees to ${d.asked_thb ? `${d.asked_thb} THB` : 'a discount'}; waiting for a clear yes. If the client hesitates, find out what holds them back. Never promise the discount`;
  return null;
}

/** «Скидка согласована: 9 000 ฿ вместо 10 000 ฿» — менеджерам в заявку; null — скидки нет */
export function discountNote(chatKey, session) {
  const a = agreedPrice(chatKey, session);
  return a ? g('bot.discount', { sum: formatThb(a.thb), list: formatThb(a.list), pct: a.pct, by: a.by || '—' }) : null;
}

/** Модель, даты и цена, о которых идёт разговор; null — не хватает */
async function subjectOf(state) {
  const model = state?.model || state?.focus || (state?.lastShown?.length === 1 ? state.lastShown[0] : null);
  if (!model || !state?.vehicleType || !isoDay(state.dateFrom) || !isoDay(state.dateTo)) return null;
  const all = await findAvailableModels(state.vehicleType, state.dateFrom, state.dateTo).catch(() => []);
  const o = all.find((x) => same(x.model, model));
  const list = Math.round(o?.price?.total || 0);
  return list > 0 ? { model: o.model, from: state.dateFrom, to: state.dateTo, list, days: rentalDays(state.dateFrom, state.dateTo), units: o.units ?? o.freePlates.length, plates: o.freePlates } : null;
}

const promiseText = (lang, d) => {
  if (!d.asked_thb) return at(lang, 'disc_promise_best', { model: d.model });
  const plan = prepayPlan({ from: d.date_from, to: d.date_to, total: d.asked_thb });
  return at(lang, plan.required ? 'disc_promise' : 'disc_promise_free', { sum: formatThb(d.asked_thb), model: d.model });
};

/**
 * Клиент просит скидку. Отвечаем здесь (true) — или false: модуль выключен либо решение уже было.
 * state — что известно о брони (модель, даты)
 */
export async function discountStart(chat, langCode, { text = '', state = null } = {}, now = Date.now()) {
  // При аварии не торгуемся (accidentTalk.js)
  if (accidentOf(chat.key)) return false;
  if (!isOn(MODULE)) return false;
  const lang = normalizeLanguage(langCode);
  const cur = openOf(chat.key, now);
  if (cur?.state === 'wait') { await chat.ui.send(at(lang, 'disc_slow')); return true; }
  // Реквизиты уже отправлены, а клиент просит скидку: разговор очищен, модель и даты — в сделке (apDeal.js)
  const s = await subjectOf(state) || await subjectOf(activeDeal(chat.key)?.data.session);
  if (!s) {
    // Что за скидка — вспомним, когда станет ясно, на какую модель и даты (discountPending)
    q().drop.run(nowIso(), chat.key);
    q().add.run({ chat: chat.key, state: 'first', model: null, from: null, to: null, list: null, asked: String(text).slice(0, 200), sum: null, session: null, now: nowIso() });
    await chat.ui.send(at(lang, 'disc_first'));
    return true;
  }
  // Уже решили на эту модель и даты — второй раз руководство не спрашиваем
  const done = ['given', 'refused'].map((st) => q().last.get(chat.key, s.model, s.from, s.to, st, new Date(now - GIVEN_MS).toISOString())).find(Boolean);
  if (done) {
    await chat.ui.send(done.state === 'given' ? at(lang, 'disc_full', { model: s.model, sum: formatThb(done.given_thb), list: formatThb(done.list_thb) }) : at(lang, 'disc_no_again', { model: s.model, list: formatThb(done.list_thb) }));
    return true;
  }
  q().drop.run(nowIso(), chat.key);
  const want = readDiscount(text, s.list, s.days);
  const row = { chat: chat.key, state: want && !want.best ? 'promised' : 'asked', model: s.model, from: s.from, to: s.to, list: s.list, asked: want?.pct ? `${want.pct} %` : null, sum: want?.thb || null, session: JSON.stringify(state || {}), now: nowIso() };
  const id = Number(q().add.run(row).lastInsertRowid);
  logEvent({ module: MODULE, kind: 'asked', title: `${chat.name || 'Клиент'}: просит скидку на ${s.model}`, text: String(text).slice(0, 300), chatKey: chat.key });
  await chat.ui.send(row.state === 'promised' ? promiseText(lang, q().one.get(id)) : at(lang, 'disc_ask'));
  return true;
}

/** Просил скидку до выбора модели — теперь модель и даты известны: возвращаемся к скидке. false — не просил */
export async function discountPending(chat, lang, state, now = Date.now()) {
  if (!isOn(MODULE) || !state?.model) return false;
  const d = q().first.get(String(chat.key), new Date(now - TALK_MS).toISOString());
  if (!d || !(await subjectOf(state))) return false;
  return discountStart(chat, lang, { text: d.asked || '', state }, now);
}

// «Да» — на наш вопрос, а не на «Привезти к 10?»: последнее сообщение бота с вопросом — о скидке или брони сегодня
const OUR_QUESTION = /руковод|скидк|соглас|забронир|сегодня|management|discount|agree|book|today|ผู้บริหาร|ส่วนลด|อนุมัติ|จอง|วันนี้|管理|折扣|同意|预订|今天/iu;
function answersUs(key) {
  const last = messagesOf(key, 12).filter((m) => m.who === 'bot' && m.text && !m.deleted).pop();
  return !last || !/[?？]/.test(last.text) || OUR_QUESTION.test(last.text);
}

/** Ответ клиента на вопрос о скидке; false — он о другом, разговор идёт дальше */
export async function discountReply(chat, text, now = Date.now()) {
  if (!isOn(MODULE) || !String(text || '').trim()) return false;
  const d = openOf(chat.key, now);
  if (!d || d.state === 'wait' || accidentOf(chat.key, now)) return false;
  const lang = normalizeLanguage(db.getChatLanguage(chat.key));
  const days = rentalDays(d.date_from, d.date_to);
  const want = readDiscount(text, d.list_thb, days);
  if (d.state === 'asked') {
    if (!want) return false;
    q().said.run({ id: d.id, state: 'promised', asked: want.best ? 'сколько дадите' : `${want.pct} %`, sum: want.thb || null, now: nowIso() });
    await chat.ui.send(promiseText(lang, q().one.get(d.id)));
    return true;
  }
  const answer = answersUs(chat.key) ? handoffAnswer(text) : null;
  // Передумал о сумме — спрашиваем уже про новую
  if (answer !== 'yes' && want?.thb && want.thb !== d.asked_thb) {
    q().said.run({ id: d.id, state: 'promised', asked: `${want.pct} %`, sum: want.thb, now: nowIso() });
    await chat.ui.send(promiseText(lang, q().one.get(d.id)));
    return true;
  }
  if (answer === 'yes') { await askBoss(chat, d); await chat.ui.send(at(lang, 'disc_wait')); return true; }
  if (answer === 'no') {
    q().state.run({ id: d.id, state: 'dropped', now: nowIso() });
    await chat.ui.send(at(lang, 'disc_later'));
    return true;
  }
  return false;
}

/* ------------------------------------------------------------ Руководство */

const KEY = (id) => `disc:${id}`;

async function askBoss(chat, d) {
  q().state.run({ id: d.id, state: 'wait', now: nowIso() });
  const s = await subjectOf({ ...parse(d.session), model: d.model }).catch(() => null);
  const want = d.asked_thb ? { thb: d.asked_thb, pct: Math.round((1 - d.asked_thb / d.list_thb) * 1000) / 10 } : { best: true };
  const offers = offersFor(d.list_thb, want);
  const days = rentalDays(d.date_from, d.date_to);
  const e = openEvent({
    module: MODULE, kind: 'discount', level: 'red', key: KEY(d.id), chatKey: chat.key,
    title: `Скидка: ${chat.name || 'клиент'}, ${d.model}`,
    text: [`${formatShortDate(d.date_from)} – ${formatShortDate(d.date_to)}, ${days} сут. По прайсу ${formatThb(d.list_thb)}.`,
      d.asked_thb ? `Просит ${formatThb(d.asked_thb)}, это ${want.pct} %.` : 'Просит максимальную скидку, цифру не назвал.',
      'Обещает забронировать сегодня.', s ? `Свободно таких на эти даты: ${s.units}.` : 'Сейчас на эти даты такая модель не свободна.'].join(' '),
    data: { discountId: d.id, offers, acts: [...offers.map((o) => ({ act: 'disc', value: String(o.pct), label: `Дать ${o.pct} %: ${formatThb(o.total)}`, main: true })), { act: 'disc', value: '0', label: 'Отказать' }], own: 'disc' }
  });
  await notify(e, { icon: '💸' }).catch((err) => console.error('Autopilot: discount question not sent:', err.message));
}

/** Своя цифра: «12 %», «за 9500», «9500» → сумма за весь срок; null — не понять */
export function ownDecision(text, list, days = 1) {
  const s = String(text || '').trim();
  if (/^(?:0|нет|отказ\p{L}*|no)$/iu.test(s)) return { thb: list, refuse: true };
  // Голое число до 80 — процент: «12»
  if (/^\d{1,2}(?:[.,]\d)?$/.test(s) && Number(s.replace(',', '.')) <= 80) return readDiscount(`${s} %`, list, days);
  const r = readDiscount(s, list, days);
  return r?.thb ? r : null;
}

/** Решение руководства: value — процент, «own:<слова>» или 0. Ответ клиенту уходит сразу. Возвращает слова для кнопки */
export async function decideDiscount(id, value, by, now = Date.now()) {
  const d = q().one.get(Number(id));
  if (!d || d.state !== 'wait') return 'Уже решено';
  let given = null;
  const v = String(value ?? '');
  if (v.startsWith('own:')) {
    const own = ownDecision(v.slice(4), d.list_thb, rentalDays(d.date_from, d.date_to));
    if (!own) return { text: 'Не понял цифру. Напишите процент («12 %») или сумму за весь срок («9 500»).', keep: true };
    given = own.refuse ? null : own.thb;
  } else {
    const pct = Number(v.replace(',', '.'));
    if (!Number.isFinite(pct) || pct < 0 || pct > 80) return 'Не понял цифру';
    const o = parse(eventByKey(KEY(d.id)) ? JSON.stringify(eventByKey(KEY(d.id)).data) : 'null')?.offers?.find((x) => x.pct === pct);
    given = pct > 0 ? o?.total || Math.round((d.list_thb * (1 - pct / 100)) / 10) * 10 : null;
  }
  if (!q().decide.run({ id: d.id, state: given ? 'given' : 'refused', given, by, now: nowIso() }).changes) return 'Уже решено';
  const pct = given ? Math.round((1 - given / d.list_thb) * 1000) / 10 : 0;
  const said = given ? `Дали ${pct} %: ${formatThb(given)}` : 'Отказали';
  closeEvent(KEY(d.id), { by, answer: said });
  logEvent({ module: MODULE, kind: given ? 'given' : 'refused', title: `Скидка на ${d.model}: ${said.toLowerCase()}`, text: `По прайсу ${formatThb(d.list_thb)}. Просили: ${d.asked || '—'}.`, chatKey: d.chat_key, by });
  await tellClient(q().one.get(d.id), now).catch((err) => console.error(`Autopilot: discount answer to ${d.chat_key} not sent:`, err.message));
  return said;
}

async function tellClient(d) {
  return withChat(d.chat_key, async (chat) => {
    const lang = normalizeLanguage(db.getChatLanguage(chat.key));
    // Решение владельца важнее паузы: разговор снова ведёт бот
    const { releaseChat } = await import('./botChats.js');
    releaseChat(chat.key);
    q().told.run(nowIso(), d.id);
    const p = { model: d.model, list: formatThb(d.list_thb) };
    if (d.state === 'refused') return chat.ui.send(at(lang, 'disc_no', p));
    const pct = Math.round((1 - d.given_thb / d.list_thb) * 1000) / 10;
    const full = d.asked_thb && d.given_thb <= d.asked_thb;
    const { continueBooking } = await import('./client.js');
    // Клиент мог сказать новое, пока ждал (доставка, время) — берём свежий разговор, если он о той же машине
    const was = parse(d.session) || {};
    const live = db.getSession(chat.key) || {};
    const state = live.dateFrom === d.date_from && live.dateTo === d.date_to ? { ...was, ...live } : was;
    return continueBooking(chat, lang, { ...state, dateFrom: d.date_from, dateTo: d.date_to, model: d.model, estimateThb: d.given_thb, combo: null },
      at(lang, full ? 'disc_full' : 'disc_part', { ...p, sum: formatThb(d.given_thb), pct }));
  });
}

onAction('disc', async ({ event, value, who }) => decideDiscount(event?.data?.discountId, value, who.name));

/** Раз в минуту: руководство молчит — клиенту «ещё жду», руководству — напоминание (по одному разу) */
export async function discountTick(now = Date.now()) {
  if (!isOn(MODULE)) return 0;
  let n = 0;
  for (const d of q().waiting.all()) {
    if (d.told_at || now - Date.parse(d.updated_at) < SLOW_MIN * 60000 || offHoursSince(now) !== null) continue;
    q().told.run(nowIso(), d.id);
    n += 1;
    await withChat(d.chat_key, (chat) => (chat.stopped?.() ? null : chat.ui.send(at(db.getChatLanguage(chat.key), 'disc_slow')))).catch((err) => console.error('Autopilot: discount delay not told:', err.message));
    const e = eventByKey(KEY(d.id));
    if (e) await notify(eventById(e.id), { icon: '💸 Напоминаю.' }).catch(() => null);
  }
  return n;
}

export function startDiscounts() {
  setInterval(() => discountTick().catch((err) => console.error('Autopilot: discounts failed:', err.message)), 60000).unref?.();
}
