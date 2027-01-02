/**
 * 💳 Оплата и бронь на автопилоте (решение владельца 01.01.2027): «чек = бронь».
 *   клиент подтвердил заявку → сумма и «как удобнее оплатить?» → реквизиты → чек → бронь стоит, договор и выдача дальше.
 * Первые оплаты и мощные мотоциклы — только после кнопки диспетчера. Последнюю свободную машину держим за одним клиентом.
 * Реквизиты берём из портала (autopilot.js); ИИ их не знает и не называет. Чек читает ИИ, а подходит ли он, решает код (apPay.js).
 * Деньги подтверждает владелец: вечерний список в финансовой группе (apMoney.js).
 * Не наше (доставка не на Пхукет, агент, проблемный клиент) — заявка идёт менеджерам, как раньше, а диспетчер узнаёт причину (apPickup.js).
 */
import * as db from './db.js';
import { nowIso, bangkokDay } from './util.js';
import { formatThb, formatShortDate, rentalDays } from './format.js';
import { normalizeLanguage } from './i18n.js';
import { at } from './apTexts.js';
import { isOn, stopped, missingOf, telegramMissing, requisites, saveRequisites, tellRequisites, payWays, recipients, shopQr } from './autopilot.js';
import { dayOffNow } from './daysOff.js';
import { registerModule, onAction, paperHooks } from './apRegistry.js';
import { openEvent, closeEvent, logEvent, eventByKey } from './apEvents.js';
import { notify, sameDayText } from './apAlerts.js';
import { withChat } from './apChat.js';
import { agreedPrice } from './apDiscount.js';
import { fleetRows, freeOn, dayNo } from './pultFacts.js';
import { findAvailableModels, plateKey } from './fleet.js';
import { prepayPlan, levelOf } from './prepay.js';
import { clientByContact } from './crm.js';
import { deliveryPrices } from './kb.js';
import { currentRates } from './finance.js';
import { botBooking } from './operations.js';
import { dealAt, invalidateDeals } from './deals.js';
import { isTestRequest } from './staffSender.js';
import { handoffAnswer } from './botHandoff.js';
import { promptPayPayload } from './docs/promptpay.js';
import { qrSvg } from './docs/qr.js';
import { botNote } from './requestMerge.js';
import { comboOf } from './comboText.js';
import { comboCheck } from './comboBooking.js';
import { AUTO_ID, AUTO_NAME, HOLDS, FIRST_BY_HAND, holdsOf, dealById, dealOfRequest, activeDeal, lastDeal, dealForReceipt, liveDeals, paidCount, refUsed, put, openDeal } from './apDealStore.js';
import {
  isPowerful, splitPlace, deliveryFee, payAmount, sumText, holdUntil, saysPaid, wayFrom, asksSbp, asksDetails, quits, readReceipt, checkReceipt, RECEIPT_PROBLEMS
} from './apPay.js';
import { ZONE_RULE, ZONE_ASK, farDelivery } from './deliveryZone.js';

export { activeDeal };

const MODULE = 'pay';
registerModule(MODULE, (staff) => [...(payWays().length ? [] : ['requisites']), ...telegramMissing(staff)]);

export { FIRST_BY_HAND };
const HOUR = 3600000;
export const BOT_STAFF = { email: AUTO_ID, name: 'Autopilot', role: 'admin', roleId: 'admin', perms: [] };
const KEY = (d, what = 'pay') => `${what}:${d.id}`;
const iso = (ms) => new Date(ms).toISOString();
const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const hour = (now) => new Date(now + 7 * HOUR).getUTCHours();
const isNight = (now) => { const h = hour(now); return h >= 22 || h < 8; };
const period = (d) => `${formatShortDate(d.date_from)} – ${formatShortDate(d.date_to)}`;
const contactOf = (r, chat = null) => r?.client_phone || chat?.phone || (r?.client_username ? `@${String(r.client_username).replace(/^@/, '')}` : '');
const unitName = (d) => [d.model, d.plate].filter(Boolean).join(' ');

/** Работает ли для этой сделки: проба сотрудника («тест») идёт и при выключенном модуле, если всё готово */
const works = (test) => (test ? !stopped() && !missingOf(MODULE).length : isOn(MODULE));

/* ------------------------------------------------------------ Какая машина */

/**
 * Свободные машины модели на весь срок. Строже, чем у менеджера: в день возврата одного клиента ту же машину другому
 * бот не выдаёт. held — сколько свободных сейчас оплачивают другие; offer — цена модели; null — модели нет
 */
async function unitsFor({ type, model, from, to, dealId = 0 }, now = Date.now()) {
  const offer = (await findAvailableModels(type, from, to)).find((x) => same(x.model, model)) || null;
  if (!offer) return { offer: null, free: [], held: 0 };
  const rows = new Map((await fleetRows(now)).map((r) => [plateKey(r.plate), r]));
  const a = dayNo(from, now), b = dayNo(to, now);
  const fit = offer.freePlates.map((p) => rows.get(plateKey(p))).filter((r) => r && freeOn(r, a, b) && !r.segs.some((s) => s.k !== 's' && (s.b === a || s.a === b)));
  const taken = new Set(liveDeals().filter((d) => d.id !== dealId && !d.data.test && HOLDS.includes(d.state) && (!d.hold_until || d.hold_until > iso(now)))
    .flatMap(holdsOf).filter((h) => h.from <= to && h.to >= from).map((h) => plateKey(h.plate)));
  // Сначала те, где точно всё записано; потом машины с незаписанным возвратом
  const free = fit.filter((r) => !taken.has(plateKey(r.plate))).sort((x, y) => (x.group === 'ask') - (y.group === 'ask'));
  return { offer, free, held: fit.length - free.length };
}

/**
 * Комбо (нужная модель и замена): на каждый кусок — своя свободная машина, цена — сумма кусков. Ответ как у unitsFor;
 * free[0].plan — куски с номерами. Машину из плана заняли — берём другую той же модели
 */
async function comboUnits({ type, combo, from, to, dealId = 0 }, now) {
  const segs = [];
  for (const s of combo) {
    const u = await unitsFor({ type, model: s.model, from: s.from, to: s.to, dealId }, now);
    const list = u.free.filter((r) => plateKey(r.plate) !== plateKey(segs.at(-1)?.plate));
    const row = list.find((r) => plateKey(r.plate) === plateKey(s.plate)) || list[0];
    if (!row) return { offer: u.offer && { ...u.offer, model: comboName(combo) }, free: [], held: u.held };
    segs.push({ from: s.from, to: s.to, model: s.model, plate: row.plate, vehicleId: row.id });
  }
  const c = await comboCheck(segs, from, to).catch(() => null);
  if (!c?.free) return { offer: null, free: [], held: 0 };
  return { offer: { model: comboName(segs), price: { total: c.total, deposit: c.deposit } }, free: [{ id: segs[0].vehicleId, plate: segs[0].plate, group: '', plan: segs }], held: 0 };
}
const comboName = (segs) => [...new Set(segs.map((s) => s.model))].join(' + ');
const stock = (x, now) => (x.combo?.length ? comboUnits(x, now) : unitsFor(x, now));
/** Что свободно по этой сделке сейчас */
const stockOf = (d, now) => stock({ type: d.data.type, model: d.model, from: d.date_from, to: d.date_to, dealId: d.id, combo: d.data.combo }, now);
/** Машина (или куски комбо) — в сделку */
const unitPatch = (row) => ({ vehicle_id: row?.id || null, plate: row?.plate || null });

const FAR_WHY = 'доставка за пределы Пхукета';
/** Просит привезти за пределы Пхукета. Заберёт сам — неважно, где он живёт */
const tooFar = (r, session) => (session.handover || r.handover) !== 'pickup' && [session.handoverTime || r.handover_time, r.client_stay].filter(Boolean).some(farDelivery);
/** Почему эту заявку оформляет человек; null — оформляет бот */
function notOurs(chat, r, session, test, now = Date.now()) {
  if (r.sender && !test) return 'это не клиент';
  if (r.status === 'taken' && r.taken_by_id !== AUTO_ID) return `заявку ведёт ${r.taken_by_name || 'менеджер'}`;
  if (!r.model || !r.date_from || !r.date_to) return 'нет модели или дат';
  if (r.date_from < bangkokDay(now)) return 'дата начала прошла';
  if (r.date_from === bangkokDay(now) && dayOffNow(now)) return 'офис сегодня закрыт';
  if (!contactOf(r, chat)) return 'нет телефона и ника';
  if (tooFar(r, session)) return FAR_WHY;
  return null;
}

/* ------------------------------------------------------------ Начало */

/** Модель, даты и место заявки одной строкой: бот отказался — второй раз берётся, только если они поменялись */
export const sigOf = (r) => (r ? [r.model, r.date_from, r.date_to, r.handover, r.handover_time].map((x) => String(x || '')).join('|') : '');

/** Вернуть заявку менеджерам: карточка в группы, как у обычной новой */
async function toManagers(d, why, { tell = null } = {}) {
  const was = d.state;
  d = put(d, { state: 'off' }, { why });
  closeEvent(KEY(d), { answer: why });
  release(d.request_id);
  const r = db.getRequest(d.request_id);
  if (r && !d.data.test) {
    botNote(r.id, `Автопилот передал заявку: ${why}`);
    if (r.status === 'new') {
      const { publishRequest } = await import('./staff.js');
      await publishRequest(r).catch((err) => console.error(`Autopilot: request #${r.id} not posted:`, err.message));
    }
  }
  logEvent({ module: MODULE, kind: 'manager', title: `Заявка ${d.request_id} у менеджеров: ${why}`, text: `${d.model}, ${period(d)}. Был шаг «${was}».`, data: { why, sig: sigOf(r) }, chatKey: d.chat_key, requestId: d.request_id });
  if (tell) await tell.ui.send(at(db.getChatLanguage(d.chat_key), 'pay_human'));
  return d;
}

function release(requestId) {
  db.raw.prepare("UPDATE requests SET status = 'new', taken_by_id = NULL, taken_by_name = NULL, taken_at = NULL WHERE id = ? AND status = 'taken' AND taken_by_id = ?").run(requestId, AUTO_ID);
}

/**
 * Клиент подтвердил заявку. true — дальше ведёт бот (клиенту уже ответили, в группу заявку не шлём);
 * false — обычный путь: «заявка №…», карточка менеджерам
 */
export async function dealStart(chat, langCode, request, session = {}, now = Date.now()) {
  const test = isTestRequest(request);
  if (!works(test)) return false;
  const lang = normalizeLanguage(langCode);
  const prev = dealOfRequest(request.id);
  if (prev?.state === 'booked') return false;
  if (prev?.state === 'receipt') { await chat.ui.send(at(lang, 'pay_reading')); return true; }
  const back = (why) => {
    if (prev && prev.state !== 'off') { put(prev, { state: 'off' }, { why }); closeEvent(KEY(prev), { answer: why }); release(request.id); }
    logEvent({ module: MODULE, kind: 'manager', title: `Заявка ${request.id} менеджерам: ${why}`, data: { why, sig: sigOf(request) }, chatKey: chat.key, requestId: request.id });
    return false;
  };
  const why = notOurs(chat, request, session, test, now);
  // Ответ один для всех (deliveryZone.js): клиент узнаёт его сразу и называет место на Пхукете, менеджер это увидит в заявке
  if (why === FAR_WHY) await chat.ui.send(`${ZONE_RULE[lang] || ZONE_RULE.en}\n\n${ZONE_ASK[lang] || ZONE_ASK.en}`);
  if (why) return back(why);
  const client = await clientByContact(contactOf(request, chat)).catch(() => null);
  const level = levelOf(client);
  if (level === 'problem') return back('клиент с меткой «Проблемный»');
  const from = request.date_from, to = request.date_to;
  const plan0 = comboOf(session.combo) || comboOf(request.combo);
  const combo = plan0?.segments[0].from === from && plan0.segments.at(-1).to === to ? plan0.segments : null;
  const u = await stock({ type: request.vehicle_type, model: request.model, from, to, dealId: prev?.id, combo }, now);
  if (!u.offer || (!u.free.length && !u.held)) return back('нет машины, свободной весь срок с запасом в день');
  const agreed = agreedPrice(chat.key, { model: request.model, dateFrom: from, dateTo: to }, now);
  const rent = Math.round(agreed?.thb || session.estimateThb || request.estimate_thb || u.offer.price?.total || 0);
  if (!(rent > 0)) return back('нет цены');
  const plan = prepayPlan({ from, to, total: rent, level, prepayOnly: Boolean(client?.tags?.includes('prepay_only')) });
  const place = splitPlace(session.handoverTime || request.handover_time || '');
  const delivery = request.handover === 'delivery';
  const row = u.free.find((x) => plateKey(x.plate) === plateKey(prev?.plate)) || u.free[0] || null;
  const d = openDeal({ requestId: request.id, chatKey: chat.key, state: row ? 'approve' : 'queue', from, to, rent, prepay: plan.required ? plan.standard : 0 }, {
    ...unitPatch(row), model: u.offer.model, extras_thb: delivery ? deliveryFee(place.time, deliveryPrices()) : 0, hold_until: row ? iso(holdUntil(from, now)) : null
  }, {
    type: request.vehicle_type, combo: row?.plan || combo || undefined, deposit: u.offer.price?.deposit || 0, delivery, time: place.time, sure: place.sure, place: place.place, list: agreed?.list || null, agreedBy: agreed?.by || null, more: u.free.length - 1, test: test || undefined,
    asked: undefined, unclear: undefined, reminded: undefined, why: undefined,
    session: { vehicleType: request.vehicle_type, dateFrom: from, dateTo: to, model: request.model, handover: request.handover || null, handoverTime: request.handover_time || null, estimateThb: rent }
  });
  if (!test) db.takeRequest(request.id, AUTO_ID, AUTO_NAME);
  if (!row) {
    logEvent({ module: MODULE, kind: 'queue', title: `${chat.name || 'Клиент'} ждёт ${d.model}: последнюю оплачивает другой`, chatKey: chat.key, requestId: request.id });
    await chat.ui.send(at(lang, 'pay_taken', { model: d.model }));
    return true;
  }
  const powerful = row.plan ? row.plan.some((s) => isPowerful(s.model, request.vehicle_type)) : isPowerful(d.model, request.vehicle_type);
  const byHand = powerful || paidCount() < FIRST_BY_HAND;
  // Ту же бронь диспетчер уже разрешил (клиент уточнил время или получил скидку) — второй раз не спрашиваем
  const okBefore = prev?.approved_at && plateKey(prev.plate) === plateKey(d.plate) && prev.date_from === from && prev.date_to === to;
  if (!byHand || okBefore) { await proceed(chat, lang, okBefore ? put(d, { approved_at: prev.approved_at, approved_by: prev.approved_by }) : d, now); return true; }
  await askDispatcher(d, request, { powerful, name: chat.name }, now);
  await chat.ui.send(at(lang, isNight(now) ? 'pay_check_night' : 'pay_check'));
  return true;
}

const placeText = (d) => (d.data.delivery ? `Доставка: ${[d.data.time ? `${d.data.time}${d.data.sure ? '' : ' (примерно)'}` : 'время не назвал', d.data.place || 'адрес не назвал'].join(', ')}, ${formatThb(d.extras_thb)}` : `Заберёт в офисе${d.data.time ? `: ${d.data.time}` : ''}`);

async function askDispatcher(d, r, { powerful, name }, now) {
  const today = d.date_from === bangkokDay(now);
  const e = openEvent({
    module: MODULE, kind: 'approve', level: 'red', key: KEY(d), chatKey: d.chat_key, requestId: d.request_id, plate: d.plate, again: true,
    title: `${d.data.test ? '🧪 Проба. ' : ''}${today ? 'На сегодня. ' : ''}Отправить реквизиты: ${r.client_name || name || 'клиент'}, ${unitName(d)}`,
    text: [`${period(d)}, ${rentalDays(d.date_from, d.date_to)} сут., ${formatThb(d.rent_thb)}${d.data.list ? ` (скидка согласована, по прайсу ${formatThb(d.data.list)})` : ''}.`,
      d.prepay_thb ? `Предоплата ${formatThb(d.prepay_thb)}, залог ${formatThb(d.data.deposit)}.` : `Без предоплаты по правилам, залог ${formatThb(d.data.deposit)}.`,
      ...(d.data.combo ? ['Две машины по очереди:', ...d.data.combo.map((s) => `${formatShortDate(s.from)} – ${formatShortDate(s.to)}: ${s.model} ${s.plate}`)] : []),
      `${placeText(d)}.`, `Клиент: ${[r.client_name || name, contactOf(r)].filter(Boolean).join(', ')}.`,
      powerful ? 'Мощный мотоцикл: проверьте права категории A.' : d.data.combo ? '' : d.data.more > 0 ? `Свободно ещё таких: ${d.data.more}.` : 'Это последняя свободная на эти даты.'].filter(Boolean).join('\n'),
    data: { dealId: d.id, acts: [{ act: 'pay', value: 'go', label: d.prepay_thb ? 'Отправить реквизиты' : 'Забронировать', main: true }, { act: 'pay', value: 'self', label: 'Возьму сам' }] }
  });
  await notify(e, { icon: today ? '🛵' : '💳' }).catch((err) => console.error('Autopilot: payment question not sent:', err.message));
}

/** Разрешено: без предоплаты — сразу бронь, иначе способ оплаты */
async function proceed(chat, lang, d, now = Date.now()) {
  return d.prepay_thb ? askWay(chat, lang, d, now) : finish(chat, lang, d, now);
}

/* ------------------------------------------------------------ Способ и реквизиты */

/**
 * Рубли предлагаем тем, кто пишет по-русски. Перевод из-за границы идёт день-два: на сегодня его не предлагаем.
 * Других способов нет — предлагаем что есть
 */
function waysFor(lang, d, now = Date.now()) {
  const all = payWays();
  const fit = all.filter((w) => (w === 'rub' ? lang === 'ru' : w === 'intl' ? lang !== 'th' && d.date_from > bangkokDay(now) : true));
  return fit.length ? fit : all;
}

/** Модель для клиента; у комбо — с днями каждой машины */
const label = (d) => {
  const segs = [];
  for (const s of d.data.combo || []) { const last = segs.at(-1); if (last?.model === s.model) last.to = s.to; else segs.push({ ...s }); }
  return segs.length > 1 ? segs.map((s) => `${s.model} (${formatShortDate(s.from)} – ${formatShortDate(s.to)})`).join(' + ') : d.model;
};

function planText(ui, lang, d) {
  const fee = d.data.delivery && d.extras_thb ? at(lang, 'pay_delivery', { sum: formatThb(d.extras_thb) }) : '';
  const rest = d.rent_thb + d.extras_thb - d.prepay_thb;
  return at(lang, d.data.deposit ? 'pay_plan' : 'pay_plan_nodep', { model: ui.esc(label(d)), period: period(d), rent: formatThb(d.rent_thb), delivery: fee, prepay: formatThb(d.prepay_thb), rest: formatThb(rest), deposit: formatThb(d.data.deposit || 0) });
}

async function askWay(chat, lang, d, now) {
  const ways = waysFor(lang, d, now);
  const { ui } = chat;
  d = put(d, { state: 'way', hold_until: iso(holdUntil(d.date_from, now)) });
  ui.allowRepeat = true;
  if (ways.length === 1) return sendDetails(chat, lang, d, ways[0], { head: planText(ui, lang, d), now });
  return ui.choices(`${planText(ui, lang, d)}\n\n${at(lang, 'pay_way')}`, ways.map((w) => ({ id: `pay:${w}`, title: at(lang, `way_${w}`) })));
}

// Строка реквизитов без значения («Счёт:» при одном PromptPay) не нужна
const EMPTY = '\u0001';
const noEmpty = (text) => text.split('\n').filter((l) => !l.includes(EMPTY)).join('\n');

const groups = (n, size = 4) => String(n).replace(new RegExp(`(\\d{${size}})(?=\\d)`, 'g'), '$1 ');

async function qrPng(text) {
  const svg = qrSvg(text);
  if (!svg) return null;
  const { default: sharp } = await import('sharp');
  return sharp(Buffer.from(svg), { density: 300 }).resize(720, 720, { fit: 'contain', background: '#fff' }).flatten({ background: '#fff' }).png().toBuffer();
}

const picture = (ui, text) => (ui.photos === false ? null : qrPng(text).catch((err) => { console.error('Autopilot: QR failed:', err.message); return null; }));

const untilText = (lang, d, now) => {
  const t = Date.parse(d.hold_until) + 7 * HOUR;
  const time = new Date(t).toISOString().slice(11, 16);
  return at(lang, new Date(t).toISOString().slice(0, 10) === bangkokDay(now) ? 'until_today' : 'until_tomorrow', { time });
};

async function sendDetails(chat, lang, d, way, { head = '', now = Date.now() } = {}) {
  const { ui } = chat;
  ui.allowRepeat = true;
  const r = db.getRequest(d.request_id);
  // Пока клиент выбирал, машину могли забронировать в офисе
  const u = await stockOf(d, now);
  const row = u.free.find((x) => plateKey(x.plate) === plateKey(d.plate)) || u.free[0];
  if (!row) {
    if (u.held) { put(d, { state: 'queue', vehicle_id: null, plate: null, hold_until: null }); return ui.send(at(lang, 'pay_taken', { model: ui.esc(d.model) })); }
    put(d, { state: 'off' }, { why: 'технику забронировали' });
    logEvent({ module: MODULE, kind: 'gone', title: `${d.model}: пока оформляли, технику забронировали`, chatKey: d.chat_key, requestId: d.request_id });
    return ui.send(at(lang, 'pay_gone', { model: ui.esc(d.model) }));
  }
  const req = requisites()[way];
  const pay = req ? payAmount(way, d.prepay_thb, currentRates().rates, req) : null;
  if (!pay) return toManagers(d, 'не посчитать сумму в этой валюте', { tell: chat });
  // Один QR магазина, без счёта: нарисовать его нечем или некуда — ведёт человек
  const code = way === 'thb' && req.qr && !req.promptpay ? shopQr(req.qr, pay.amount) : null;
  const shop = code && await picture(ui, code.text);
  if (way === 'thb' && !req.account && !req.promptpay && !shop) return toManagers(d, 'QR для оплаты не отправился', { tell: chat });
  d = put(d, { state: 'details', way, pay_amount: pay.amount, pay_cur: pay.cur, ...unitPatch(row), hold_until: iso(holdUntil(d.date_from, now)) }, { combo: row.plan, sentAt: iso(now), unclear: undefined, reminded: undefined });
  const sum = pay.cur === 'THB' ? formatThb(pay.amount) : `${sumText(pay.amount, pay.cur)} (${formatThb(d.prepay_thb)})`;
  const v = (x) => (x ? ui.esc(x) : EMPTY);
  let text = '';
  if (way === 'thb') text = at(lang, req.account || req.promptpay ? 'pay_thb' : code.sum ? 'pay_shop_in' : 'pay_shop', { sum, bank: v(req.account && req.bank), account: v(req.account), name: v(req.name) });
  if (way === 'rub') text = at(lang, 'pay_rub', { sum, bank: v(req.bank), to: [req.card ? at(lang, 'to_card', { n: groups(req.card) }) : '', req.phone ? at(lang, 'to_phone', { n: `+${req.phone}` }) : ''].filter(Boolean).join('\n'), name: v(req.name) });
  if (way === 'usdt') text = at(lang, 'pay_usdt', { sum, network: v(req.network), address: v(req.address) });
  if (way === 'intl') text = at(lang, 'pay_intl', { sum, bank: v(req.bank), account: v(req.account), name: v(req.name), swift: v(req.swift), address: v(req.address) });
  const after = at(lang, 'pay_after', { model: ui.esc(d.model), until: untilText(lang, d, now) });
  const qr = shop || (way === 'thb' && req.promptpay ? await picture(ui, promptPayPayload(req.promptpay, pay.amount)) : null);
  await ui.send([head, noEmpty(text), qr ? '' : after].filter(Boolean).join('\n\n'));
  if (qr) { await ui.photo(qr, at(lang, shop && !code.sum ? 'pay_shop_qr' : 'pay_qr', { sum })); await ui.send(after); }
  logEvent({ module: MODULE, kind: 'details', title: `Реквизиты отправлены: ${r?.client_name || chat.name || 'клиент'}, ${unitName(d)}`, text: `${sumText(pay.amount, pay.cur)}, держим до ${iso(Date.parse(d.hold_until) + 7 * HOUR).slice(11, 16)}.`, chatKey: d.chat_key, requestId: d.request_id, plate: d.plate });
  return true;
}

/** Клиент нажал или написал номер способа оплаты */
export async function dealChoice(chat, value, now = Date.now()) {
  const d = activeDeal(chat.key);
  const lang = normalizeLanguage(db.getChatLanguage(chat.key));
  if (!d || !['way', 'details'].includes(d.state) || !works(d.data.test) || !waysFor(lang, d, now).includes(value)) return false;
  await chat.ui.closeChoices?.(at(lang, `way_${value}`));
  await sendDetails(chat, lang, d, value, { now });
  return true;
}

/** Слова клиента, пока идёт оформление. false — он о другом, отвечает ИИ */
export async function dealReply(chat, text, now = Date.now()) {
  const said = String(text || '').trim();
  if (!said) return false;
  const lang = normalizeLanguage(db.getChatLanguage(chat.key));
  let d = activeDeal(chat.key);
  if (!d) {
    // Срок вышел, а клиент вернулся с «оплатил» или «скиньте реквизиты» — продолжаем с того же места
    const old = lastDeal(chat.key, now - 24 * HOUR);
    if (old?.state !== 'off' || !old.pay_amount || !old.data.expired || !works(old.data.test)) return false;
    if (saysPaid(said)) { await chat.ui.send(at(lang, 'pay_send_receipt')); return true; }
    if (!asksDetails(said)) return false;
    await sendDetails(chat, lang, old, old.way, { now });
    return true;
  }
  if (!works(d.data.test)) return false;
  if (quits(said)) {
    put(d, { state: 'off' }, { why: 'клиент передумал' });
    closeEvent(KEY(d), { answer: 'клиент передумал' });
    logEvent({ module: MODULE, kind: 'quit', title: `Клиент передумал: ${unitName(d)}`, text: said.slice(0, 200), chatKey: d.chat_key, requestId: d.request_id });
    return false;
  }
  if (d.state === 'again') {
    const yes = handoffAnswer(said);
    if (yes === 'no') { put(d, { state: 'off' }, { why: 'клиент передумал' }); return false; }
    if (yes !== 'yes') return false;
    const r = db.getRequest(d.request_id);
    put(d, { state: 'off' });
    if (await dealStart(chat, lang, r, d.data.session || {}, now)) return true;
    await toManagers(d, 'не получилось продолжить', { tell: chat });
    return true;
  }
  const ways = waysFor(lang, d, now);
  if (['way', 'details'].includes(d.state) && ways.includes('rub') && asksSbp(said)) return sbpPhone(chat, lang, d, now);
  if (d.state === 'way') {
    const way = wayFrom(said, ways);
    if (way) { await sendDetails(chat, lang, d, way, { now }); return true; }
    if (asksDetails(said)) { await askWay(chat, lang, d, now); return true; }
    return false;
  }
  if (d.state === 'details') {
    if (saysPaid(said)) { await chat.ui.send(at(lang, 'pay_send_receipt')); return true; }
    const way = wayFrom(said, ways);
    if (way && way !== d.way) { await sendDetails(chat, lang, d, way, { now }); return true; }
    if (asksDetails(said)) { await sendDetails(chat, lang, d, d.way, { now }); return true; }
  }
  return false;
}

/**
 * Перевод по СБП идёт по номеру телефона, а его в реквизитах может не быть. Карту отправляем сразу, номер спрашиваем у
 * диспетчера: он отвечает цифрами, бот запоминает номер и досылает клиенту (решение владельца 01.01.2027)
 */
async function sbpPhone(chat, lang, d, now) {
  if (d.state === 'way' || d.way !== 'rub' || requisites().rub?.phone) await sendDetails(chat, lang, d, 'rub', { now });
  if (requisites().rub?.phone || activeDeal(chat.key)?.state !== 'details') return true;
  await chat.ui.send(at(lang, 'pay_sbp_wait'));
  const e = openEvent({ module: MODULE, kind: 'sbp', level: 'red', key: KEY(d, 'sbp'), chatKey: d.chat_key, requestId: d.request_id, again: true,
    title: `Номер телефона для СБП: ${db.getRequest(d.request_id)?.client_name || chat.name || 'клиент'}`,
    text: 'Клиент хочет перевести рубли по номеру телефона. Номер карты у него уже есть. Напишите номер, к которому привязан счёт: отправлю клиенту и запомню.',
    data: { dealId: d.id, reply: true, own: 'sbp', ownHint: 'Номер телефона, +7…', ownGo: 'Отправить', acts: [] } });
  if (e.fresh !== false) await notify(e, { icon: '📱' }).catch((err) => console.error('Autopilot: SBP question not sent:', err.message));
  return true;
}

onAction('sbp', async ({ event, value, who }) => {
  if (!event || event.doneAt) return 'Уже решено';
  const n = String(value || '').replace(/\D/g, '').replace(/^8(?=\d{10}$)/, '7').replace(/^(?=9\d{9}$)/, '7');
  if (!/^7\d{10}$/.test(n)) return { text: 'Нужен российский номер: +7 и 10 цифр', keep: true };
  const change = saveRequisites('rub', { ...requisites().rub, phone: n }, who);
  if (change) tellRequisites(change).catch((err) => console.error('Autopilot: requisites notice failed:', err.message));
  closeEvent(event.id, { by: who.name || who.email || 'пульт', answer: 'номер внесён' });
  const d = activeDeal(event.chatKey);
  if (d?.state !== 'details' || d.way !== 'rub') return 'Запомнил. Этому клиенту номер уже не нужен';
  const sent = await withChat(event.chatKey, async (chat) => { await sendDetails(chat, normalizeLanguage(db.getChatLanguage(event.chatKey)), d, 'rub'); return true; });
  return sent ? 'Отправил клиенту и запомнил' : 'Запомнил, но клиенту сейчас не отправить: нет связи с мессенджером';
});

/* ------------------------------------------------------------ Чек */

/** Картинка чека — в JPEG разумного размера; PDF — как есть; null — не картинка */
export async function receiptFile(buffer, mime) {
  if (mime === 'application/pdf' || buffer.subarray(0, 5).toString() === '%PDF-') return { data: buffer, mime: 'application/pdf' };
  try {
    const { default: sharp } = await import('sharp');
    return { data: await sharp(buffer).rotate().resize(1800, 2400, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#fff' }).jpeg({ quality: 88 }).toBuffer(), mime: 'image/jpeg' };
  } catch { return null; }
}

/**
 * Клиент прислал фото или файл. true — это чек, ответили; false — не чек или сделки нет, идёт обычным путём.
 * load() → Buffer; бывает, что чек пришёл после срока или повторно, когда деньги не дошли
 */
export async function dealReceipt(chat, { media, mime = null, load }, now = Date.now()) {
  if (!['photo', 'document'].includes(media)) return false;
  let d = dealForReceipt(chat.key, now);
  if (!d) return false;
  if (media === 'document' && mime && !/^image\/|pdf$/i.test(mime)) return false;
  const lang = normalizeLanguage(db.getChatLanguage(chat.key));
  const raw = await Promise.resolve(load()).catch(() => null);
  const file = raw ? await receiptFile(raw, mime) : null;
  if (!file) return false;
  // Модуль выключили, а реквизиты у клиента уже есть: чек увидит человек
  if (!works(d.data.test)) {
    if (d.state === 'booked') return false;
    d = put(d, { state: 'off' });
    await toManagers(d, 'пришёл чек, а автопилот выключен');
    return false;
  }
  let read = null;
  try { read = await readReceipt(file.data, file.mime); } catch (err) { console.error('Autopilot: receipt not read:', err.message); }
  const req = requisites()[d.way] || {};
  const check = read ? checkReceipt(read, { amount: d.pay_amount, cur: d.pay_cur, since: bangkokDay(Date.parse(d.data.sentAt || d.created_at)), name: req.name, accounts: [req.account, req.promptpay, req.card, req.phone, d.way === 'usdt' && req.address],
    sure: d.way === 'intl' || (d.way === 'thb' && !req.account && !req.promptpay) }, now)
    : { receipt: true, clear: false, ok: false, problems: [], broken: true };
  if (!check.receipt) return false;

  if (d.state === 'booked') {
    // Деньги не дошли, клиент прислал новый скрин — спросим владельца ещё раз
    put(d, { money: 'wait' }, { asked: undefined, again: (d.data.again || 0) + 1, extraRef: check.ref || null });
    closeEvent(KEY(d, 'nomoney'), { answer: 'клиент прислал новый чек' });
    logEvent({ module: MODULE, kind: 'receipt2', title: `Новый чек по брони: ${unitName(d)}`, chatKey: d.chat_key, requestId: d.request_id, plate: d.plate });
    await chat.ui.send(at(lang, 'pay_reading'));
    return true;
  }
  if (!check.clear && !check.broken && !d.data.unclear) {
    put(d, {}, { unclear: 1 });
    await chat.ui.send(at(lang, 'pay_unclear'));
    return true;
  }
  if (check.ref && refUsed(check.ref, d.id)) { check.problems.push('used'); check.ok = false; }
  d = put(d, { state: 'receipt', receipt: { ...read, problems: check.problems }, receipt_at: d.receipt_at || nowIso(), ...(check.ok ? { receipt_ref: check.ref } : {}) });
  logEvent({ module: MODULE, kind: 'receipt', title: `Чек: ${unitName(d)}, ${check.amount ? sumText(check.amount, d.pay_cur) : 'сумма не видна'}`, text: check.problems.map((p) => RECEIPT_PROBLEMS[p]).join(', '), chatKey: d.chat_key, requestId: d.request_id, plate: d.plate });
  if (check.ok) { await finish(chat, lang, d, now); return true; }
  await chat.ui.send(at(lang, 'pay_reading'));
  const why = check.broken ? 'прочитать чек не получилось' : !check.clear ? 'сумма на чеке не видна' : check.problems.map((p) => RECEIPT_PROBLEMS[p]).join(', ');
  await askReceipt(d, why, file);
  return true;
}

async function askReceipt(d, why, file) {
  const r = db.getRequest(d.request_id);
  const c = d.receipt || {};
  const e = openEvent({
    module: MODULE, kind: 'receipt', level: 'red', key: KEY(d), chatKey: d.chat_key, requestId: d.request_id, plate: d.plate, again: true,
    title: `Проверьте чек: ${r?.client_name || 'клиент'}, ${unitName(d)}`,
    text: [`Что не так: ${why}.`, `Ждём ${sumText(d.pay_amount, d.pay_cur)}.`,
      [c.amount && `На чеке: ${c.amount} ${c.currency || ''}`.trim(), c.date && [c.date, c.time].filter(Boolean).join(' '), c.toName && `получатель ${c.toName}`].filter(Boolean).join(', ')].filter(Boolean).join('\n'),
    data: { dealId: d.id, acts: [{ act: 'pay', value: 'take', label: 'Принять чек', main: true }, { act: 'pay', value: 'wrong', label: 'Не тот чек' }] }
  });
  await notify(e, { icon: '🧾' }).catch((err) => console.error('Autopilot: receipt question not sent:', err.message));
  if (!file) return;
  const { sendPhoto, sendDocument, telegramEnabled } = await import('./telegram/api.js');
  if (!telegramEnabled) return;
  for (const p of recipients()) {
    await (file.mime === 'application/pdf' ? sendDocument(p.telegramId, file.data, 'receipt.pdf', '', file.mime) : sendPhoto(p.telegramId, file.data)).catch((err) => console.error('Autopilot: receipt picture not sent:', err.message));
  }
}

/* ------------------------------------------------------------ Бронь */

/** Поставить бронь: своя машина, а занята — другая той же модели. null — свободных не осталось */
async function book(d, now) {
  const r = db.getRequest(d.request_id);
  const u = await stockOf(d, now);
  const units = [...u.free.filter((x) => plateKey(x.plate) === plateKey(d.plate)), ...u.free.filter((x) => plateKey(x.plate) !== plateKey(d.plate))];
  const ref = d.receipt_ref ? `, ref ${d.receipt_ref}` : '';
  const form = {
    bookFrom: d.date_from, bookTo: d.date_to, clientName: r?.client_name || 'Client', clientPhone: contactOf(r), requestId: d.data.test ? null : d.request_id,
    total: String(d.rent_thb), deposit: d.data.deposit ? String(d.data.deposit) : '', handover: d.data.delivery ? 'delivery' : 'pickup',
    ...(d.data.delivery ? { deliveryFee: String(d.extras_thb), deliveryAddress: d.data.place || '' } : {}), deliveryTime: d.data.time || '',
    note: ['Booked by the bot.', d.prepay_thb ? `Receipt: ${sumText(d.pay_amount, d.pay_cur).replace('฿', 'THB').replace('₽', 'RUB')}${ref}.` : '', d.data.time && d.data.sure ? '' : 'Time to be confirmed.'].filter(Boolean).join(' '),
    discountComment: d.data.agreedBy ? `Автопилот, согласовал(а): ${d.data.agreedBy}` : ''
  };
  for (const x of units) {
    try {
      if (d.data.test) return put(d, { state: 'booked', ...unitPatch(x), money: 'none' });
      const done = await botBooking({ ...form, vehicleId: x.id, ...(x.plan ? { combo: x.plan } : {}) }, BOT_STAFF, { prepaid: d.prepay_thb });
      return put(d, { state: 'booked', ...unitPatch(x), op_id: done.opId, money: d.prepay_thb ? 'wait' : 'none' }, { combo: x.plan });
    } catch (err) { if (err.code !== 'booking_busy') throw err; }
  }
  return null;
}

/** Последний шаг: бронь стоит, клиенту — номер и что взять с собой, диспетчеру — подробности о выдаче на сегодня */
async function finish(chat, lang, d, now) {
  const { ui } = chat;
  let done = null;
  try { done = await book(d, now); } catch (err) { console.error(`Autopilot: booking for request #${d.request_id} failed:`, err.code || err.message); }
  if (!done) return noVehicle(chat, lang, d, now);
  d = done;
  closeEvent(KEY(d), { answer: 'бронь стоит' });
  invalidateDeals();
  const link = d.data.test ? null : dealAt(d.vehicle_id, 'reserve', `${d.date_from}T12:00:00+07:00`);
  const id = link?.num || `№${d.request_id}`;
  const rest = d.rent_thb + d.extras_thb - d.prepay_thb;
  const when = [formatShortDate(d.date_from), d.data.time, d.data.delivery ? ui.esc(d.data.place || '') : ''].filter(Boolean).join(', ');
  const how = [at(lang, d.data.delivery ? 'how_delivery' : 'how_pickup', { when }).trim(), at(lang, d.data.deposit ? 'pay_collect_dep' : 'pay_collect', { sum: formatThb(rest), deposit: formatThb(d.data.deposit || 0) })].join('\n');
  await ui.send(at(lang, d.prepay_thb ? 'pay_done' : 'pay_booked', { model: ui.esc(label(d)), from: formatShortDate(d.date_from), to: formatShortDate(d.date_to), id, how }));
  logEvent({ module: MODULE, kind: 'booked', title: `Бронь ${id}: ${unitName(d)}, ${period(d)}`, text: d.prepay_thb ? `Предоплата ${sumText(d.pay_amount, d.pay_cur)} по чеку.` : 'Без предоплаты по правилам.', data: { dealId: d.id }, chatKey: d.chat_key, requestId: d.request_id, plate: d.plate });
  // 📄 Договор PDF — сразу следом (apContract.js, свой модуль). Не вышло — допишет раз в минуту
  await (await import('./apContract.js')).contractAfter(chat, lang, d).catch((err) => console.error(`Autopilot: contract for deal ${d.id} failed:`, err.code || err.message));
  if (d.data.test) return true;
  const r = db.getRequest(d.request_id);
  if (d.date_from === bangkokDay(now)) {
    const text = [sameDayText({ ...r, estimate_thb: d.rent_thb }, { model: d.model, plate: d.plate }), `Бронь: ${id}`, d.prepay_thb ? `Предоплата: ${sumText(d.pay_amount, d.pay_cur)}, чек есть. Ключи – после подтверждения денег.` : 'Предоплаты нет.', `Взять при выдаче: ${formatThb(rest)}${d.data.deposit ? ` и залог ${formatThb(d.data.deposit)}` : ''}`].join('\n');
    const e = openEvent({ module: 'alerts', kind: 'today', level: 'yellow', key: `today:${d.request_id}`, title: `Выдача на сегодня: ${unitName(d)}`, text, requestId: d.request_id, chatKey: d.chat_key, plate: d.plate, again: true });
    await notify(e, { icon: '🛵' }).catch((err) => console.error('Autopilot: same-day issue not sent:', err.message));
  }
  const { askHeardAfter } = await import('./client.js');
  await askHeardAfter(chat, lang, r).catch((err) => console.error('Autopilot: source question failed:', err.message));
  return true;
}

async function noVehicle(chat, lang, d) {
  const paid = Boolean(d.receipt_at);
  if (!paid) { put(d, { state: 'off' }, { why: 'технику забронировали' }); closeEvent(KEY(d), { answer: 'технику забронировали' }); await chat.ui.send(at(lang, 'pay_gone', { model: chat.ui.esc(d.model) })); return true; }
  d = put(d, { state: 'receipt' });
  const all = await findAvailableModels(d.data.type, d.date_from, d.date_to).catch(() => []);
  const like = all.filter((o) => o.units > 0 && !same(o.model, d.model)).sort((a, b) => Math.abs((a.price?.total || 0) - d.rent_thb) - Math.abs((b.price?.total || 0) - d.rent_thb)).slice(0, 3);
  const e = openEvent({
    module: MODULE, kind: 'nocar', level: 'red', key: KEY(d), chatKey: d.chat_key, requestId: d.request_id, again: true,
    title: `Клиент оплатил, а бронь не встала: ${d.model}, ${period(d)}`,
    text: [`Чек на ${sumText(d.pay_amount, d.pay_cur)} принят. Свободной ${d.model} на эти даты нет или бронь не записалась.`, like.length ? `Похожие и свободные: ${like.map((o) => `${o.model} (${formatThb(o.price?.total || 0)})`).join(', ')}.` : '', 'Напишите клиенту из переписки или освободите машину и нажмите «Забронировать».'].filter(Boolean).join('\n'),
    data: { dealId: d.id, acts: [{ act: 'pay', value: 'take', label: 'Забронировать ещё раз', main: true }, { act: 'pay', value: 'self', label: 'Возьму сам' }] }
  });
  await notify(e, { icon: '🔴' }).catch((err) => console.error('Autopilot: alert not sent:', err.message));
  await chat.ui.send(at(lang, 'pay_reading'));
  return true;
}

/* ------------------------------------------------------------ Кнопки диспетчера */

onAction(MODULE, async ({ event, value, who }) => {
  const d = dealById(event?.data?.dealId);
  if (!d || event.doneAt) return 'Уже решено';
  const now = Date.now();
  const say = async (fn, ok) => {
    const got = await withChat(d.chat_key, async (chat) => {
      const { releaseChat } = await import('./botChats.js');
      // Решение владельца важнее паузы: разговор снова ведёт бот
      releaseChat(chat.key);
      return fn(chat, normalizeLanguage(db.getChatLanguage(chat.key)));
    });
    return got === null ? { text: 'Чат клиента недоступен', keep: true } : ok;
  };
  if (value === 'go') {
    if (d.state !== 'approve') return 'Уже решено';
    const r = db.getRequest(d.request_id);
    if (r?.status === 'taken' && r.taken_by_id !== AUTO_ID && !d.data.test) { put(d, { state: 'off' }); closeEvent(event.id, { by: who.name, answer: 'ведёт менеджер' }); return `Заявку уже ведёт ${r.taken_by_name}`; }
    const next = put(d, { approved_at: nowIso(), approved_by: who.name });
    closeEvent(event.id, { by: who.name, answer: 'реквизиты' });
    return say((chat, lang) => proceed(chat, lang, next, now), d.prepay_thb ? 'Отправляю реквизиты' : 'Ставлю бронь');
  }
  if (value === 'self') {
    closeEvent(event.id, { by: who.name, answer: 'возьмёт сам' });
    return say((chat) => toManagers(d, `взял(а) ${who.name}`, { tell: chat }), 'Заявка у менеджеров');
  }
  if (value === 'take') {
    if (d.state !== 'receipt') return 'Уже решено';
    closeEvent(event.id, { by: who.name, answer: 'чек принят' });
    const c = d.receipt || {};
    const ref = String(c.ref || '').replace(/\s+/g, '').toUpperCase();
    const next = put(d, { receipt: { ...c, takenBy: who.name }, ...(ref.length >= 5 && !refUsed(ref, d.id) ? { receipt_ref: ref } : {}) });
    return say((chat, lang) => finish(chat, lang, next, now), 'Чек принят');
  }
  if (value === 'wrong') {
    if (d.state !== 'receipt') return 'Уже решено';
    closeEvent(event.id, { by: who.name, answer: 'не тот чек' });
    put(d, { state: 'details', receipt_at: null, receipt_ref: null, hold_until: iso(holdUntil(d.date_from, now)) }, { unclear: undefined });
    return say((chat, lang) => chat.ui.send(at(lang, 'pay_unclear')), 'Попросил другой чек');
  }
  if (value === 'mgr') { closeEvent(event.id, { by: who.name, answer: 'менеджеру' }); await toManagers(d, 'не оплатил вовремя'); return 'Заявка у менеджеров'; }
  if (value === 'drop') { closeEvent(event.id, { by: who.name, answer: 'закрыто' }); return 'Закрыто'; }
  return null;
});

/* ------------------------------------------------------------ Что знает ИИ */

const WAY_EN = { thb: 'transfer in Thai baht by QR or account number', rub: 'roubles to a Russian card', usdt: 'USDT', intl: 'international bank transfer, Wise or Revolut (not for a rental that starts today)' };
/** Сделки ещё нет: ИИ отвечает о предоплате сам и ведёт к брони, а не к менеджеру; null — модуль выключен */
export function payForAi() {
  if (!isOn(MODULE)) return null;
  return `booking and prepayment are made right in this chat by the system, without a manager: when the client has chosen the vehicle, the dates and how to get it, use "book"; after the client confirms the request card the system itself names the prepayment and sends the payment details. Ways: ${payWays().map((w) => WAY_EN[w]).join('; ')}. Roubles only for Russian-speaking clients. Cash and cards are not accepted for the prepayment; the rest and the deposit are paid when the client gets the vehicle. Asked how to pay, whether a prepayment is possible or to send a QR or an account — say this briefly and continue the booking, it is not a reason to call a manager. Never write payment details yourself`;
}

/** Строка для ИИ-консультанта: на каком шаге оформление; null — ни на каком */
export function dealForAi(chatKey, now = Date.now()) {
  const d = activeDeal(chatKey) || lastDeal(chatKey, now - 14 * 24 * HOUR);
  if (!d || (d.state === 'off') || !works(d.data.test)) return null;
  const what = `${d.model}, ${d.date_from} – ${d.date_to}, rent ${d.rent_thb} THB`;
  const never = 'The system itself sends payment details and confirms receipts. Never write or invent any bank account, card, phone or wallet, never say that money has arrived, never promise that a manager will send the details';
  switch (d.state) {
    case 'approve': return `booking in progress (${what}): the system is checking the vehicle and will send the payment details here itself within minutes. ${never}. Answer other questions as usual`;
    case 'way': return `booking in progress (${what}): the system has asked how the client wants to pay (${payWays().map((w) => WAY_EN[w]).join(', ')}). ${never}. Answer the question and gently bring the client back to choosing the payment method`;
    case 'details': return `booking in progress (${what}): the payment details for the prepayment of ${d.prepay_thb} THB are already in this chat, the vehicle is held until ${iso(Date.parse(d.hold_until) + 7 * HOUR).slice(0, 16).replace('T', ' ')} Phuket time. After paying the client sends a photo of the receipt here. ${never}. Answer the question; if it fits, remind briefly about the receipt`;
    case 'receipt': return `the client has sent a payment receipt for ${what}; it is being checked, the system will answer here itself. ${never}`;
    case 'queue': return `the last free ${d.model} for ${d.date_from} – ${d.date_to} is being paid for by another client right now; the system will write if it becomes free. Offer similar free models. ${never}`;
    case 'again': return `the system has just told the client that ${d.model} for ${d.date_from} – ${d.date_to} is free again and asked whether to book it`;
    case 'booked': return `the booking is confirmed: ${what}, prepayment ${d.prepay_thb} THB${d.prepay_thb ? ' received by receipt' : ' not needed'}, to pay on receipt ${d.rent_thb + d.extras_thb - d.prepay_thb} THB and the deposit ${d.data.deposit || 0} THB; ${d.data.delivery ? `delivery ${[d.data.time, d.data.place].filter(Boolean).join(', ') || 'time and place not agreed yet'}` : `pickup at the office${d.data.time ? ` at ${d.data.time}` : ''}`}. ${paperHooks.ai(d)}Do not collect the booking again`;
    default: return null;
  }
}

/** Модель и даты сделки — когда сам разговор уже очищен (клиент просит скидку после реквизитов) */
export const dealSession = (chatKey) => activeDeal(chatKey)?.data.session || null;

/* ------------------------------------------------------------ Раз в минуту */

const quiet = (now) => { const h = hour(now); return h < 9 || h >= 21; };
const REMIND_MS = 2 * HOUR;
const SLOW_MS = 40 * 60000;

let busy = false;
/** Сроки: напомнить один раз, отпустить машину, сказать тому, кто ждал. Возвращает, сколько сделок тронули */
export async function dealTick(now = Date.now()) {
  if (busy) return 0;
  busy = true;
  let n = 0;
  try {
    for (const d of liveDeals()) {
      try { n += await step(d, now) ? 1 : 0; } catch (err) { console.error(`Autopilot: deal ${d.id} step failed:`, err.message); }
    }
  } finally { busy = false; }
  return n;
}

async function step(d, now) {
  // Модуль выключили или остановили всё: незаконченное — менеджерам
  if (!works(d.data.test)) {
    if (d.state === 'receipt') return false;
    await toManagers(d, 'автопилот выключен');
    return true;
  }
  const r = db.getRequest(d.request_id);
  // Заявку взял человек или её закрыли — бот отходит
  if (!r || (!d.data.test && r.status === 'taken' && r.taken_by_id !== AUTO_ID) || r.archived_at || r.merged_into) {
    if (d.state === 'receipt') return false;
    put(d, { state: 'off' }, { why: 'заявку ведёт человек' });
    closeEvent(KEY(d), { answer: 'заявку ведёт человек' });
    return true;
  }
  if (d.state === 'receipt') return false;
  const tell = (key, params) => withChat(d.chat_key, (chat) => (chat.stopped?.() ? null : chat.ui.send(at(db.getChatLanguage(chat.key), key, params))));
  if (d.state === 'queue') {
    if (d.date_from < bangkokDay(now)) { put(d, { state: 'off' }); return true; }
    if (quiet(now)) return false;
    const u = await stockOf(d, now);
    if (u.free.length) { put(d, { state: 'again', hold_until: iso(holdUntil(d.date_from, now)) }); await tell('pay_free_again', { model: d.model }); return true; }
    // Тот, кто был первым, оплатил: свободных не осталось
    if (!u.held) { put(d, { state: 'off' }, { why: 'технику забронировали' }); await tell('pay_gone', { model: d.model }); return true; }
    return false;
  }
  const left = Date.parse(d.hold_until || d.updated_at) - now;
  if (d.state === 'approve') {
    const e = eventByKey(KEY(d));
    if (e && !d.data.nudged && now - Date.parse(d.updated_at) > SLOW_MS && !isNight(now)) { put(d, {}, { nudged: 1 }); await notify(e, { icon: '💳 Напоминаю.' }).catch(() => null); return true; }
    // Диспетчер не ответил за весь срок — клиент не должен ждать дальше
    if (left <= 0 && !isNight(now)) { await toManagers(d, 'диспетчер не ответил'); return true; }
    return false;
  }
  if (left <= 0) {
    d = put(d, { state: 'off' }, { why: 'чека нет', expired: 1 });
    if (d.pay_amount && !quiet(now) && !d.data.reminded) await tell('pay_expired', { model: d.model });
    if (!d.data.test && d.pay_amount) {
      openEvent({ module: MODULE, kind: 'unpaid', level: 'yellow', key: KEY(d, 'unpaid'), title: `Не оплатил: ${r.client_name || 'клиент'}, ${unitName(d)}`, text: `Ждали ${sumText(d.pay_amount, d.pay_cur)}. Техника снова свободна.`, chatKey: d.chat_key, requestId: d.request_id, plate: d.plate, again: true,
        data: { dealId: d.id, acts: [{ act: 'pay', value: 'mgr', label: 'Отдать менеджеру', main: true }, { act: 'pay', value: 'drop', label: 'Закрыть' }] } });
    }
    logEvent({ module: MODULE, kind: 'expired', title: `Срок вышел: ${unitName(d)} снова свободна`, chatKey: d.chat_key, requestId: d.request_id, plate: d.plate });
    return true;
  }
  // Одно напоминание: реквизиты у клиента давно, до срока недолго
  if (d.state === 'details' && !d.data.reminded && left <= REMIND_MS && now - Date.parse(d.data.sentAt || d.updated_at) >= HOUR && !quiet(now)) {
    put(d, {}, { reminded: 1 });
    const lang = normalizeLanguage(db.getChatLanguage(d.chat_key));
    await tell('pay_remind', { model: d.model, until: untilText(lang, d, now) });
    return true;
  }
  return false;
}

export function startDeals() {
  setInterval(() => dealTick().catch((err) => console.error('Autopilot: deals failed:', err.message)), 60000).unref?.();
}
