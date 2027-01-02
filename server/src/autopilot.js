/**
 * 🧭 Автопилот — основа (решение владельца 01.01.2027).
 *
 * Каждый модуль (оплата, скидка, ответы сотрудникам, рабочий телефон, тревоги, договор, печать,
 * расходы по чекам, курьеры) включают отдельной кнопкой «Автопилот». Состояния модуля:
 *   manual — ручной режим: модуль никому не пишет и ничего не записывает;
 *   auto   — автопилот работает;
 *   wait   — включить нельзя, не хватает данных (missing: чего именно).
 * Правило в коде, а не в подсказке ИИ: isOn(key) — единственная проверка перед любым действием модуля.
 * Пропали данные (удалили реквизиты, отвязали телефон) — модуль сам возвращается в ожидание.
 * «⛔ Остановить автопилот» выключает все модули разом, выбор кнопок при этом не теряется.
 *
 * Реквизиты вносят владелец или админ в портале. В коде, журнале и сообщениях — только последние 4 знака.
 */

import { createHash } from 'node:crypto';
import { peopleNow, setLang, DAY_LIMIT } from './apPeople.js';
import * as db from './db.js';
import { nowIso, digits } from './util.js';
import { HttpError, readJson, sendJson } from './http.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { logEvent } from './apEvents.js';
import { candidates } from './dailyReports.js';
import { MODULES, checks, registerModule } from './apRegistry.js';
import { saleStops, stopSale, allowSale } from './saleStop.js';
import { shopQrOk, shopQrWithSum } from './docs/promptpay.js';
import { qrSvg } from './docs/qr.js';

export { MODULES, registerModule };

const KEY = 'autopilot';
const PAY_KEY = 'autopilot_requisites';
// QR магазина, с которым проверочная оплата с суммой прошла: сам код здесь не хранится, только его отпечаток
const QR_SUM_KEY = 'autopilot_qr_sum';
const QR_TEST_THB = 1;

const parse = (v, def) => { try { return JSON.parse(v) ?? def; } catch { return def; } };
const state = () => parse(db.getSetting(KEY), {}) || {};
const save = (s) => db.setSetting(KEY, JSON.stringify(s));

/* ------------------------------------------------------------ Готовность */

/** Чего не хватает модулю: [] — можно включать */
export function missingOf(key, staff = null) {
  const check = checks.get(key);
  if (!check) return ['building'];
  try { return check(staff) || []; } catch (err) {
    console.error(`Autopilot: check of ${key} failed:`, err.message);
    return ['error'];
  }
}

export const stopped = () => state().stopped || null;

/** Модуль работает: кнопка нажата, данные есть, общей остановки нет. Проверять перед каждым действием */
export function isOn(key) {
  const s = state();
  return Boolean(!s.stopped && s.modules?.[key]?.on && !missingOf(key).length);
}

function moduleView(key, s, staff) {
  const m = s.modules?.[key] || {};
  const missing = missingOf(key, staff);
  return { key, on: Boolean(m.on), mode: missing.length ? 'wait' : m.on ? 'auto' : 'manual', working: isOn(key), missing, at: m.at || null, by: m.by || null };
}

// Кто и что переключил — в журнал пульта (его видят только владелец и админ)
const note = (staff, title, module = 'base') => logEvent({ module, kind: 'switch', title, by: staff?.name || staff?.email || null });

/* ------------------------------------------------------------ Кнопки */

/** Включить или выключить модуль. Нет данных — 409 с перечнем недостающего */
export function setModule(key, on, staff) {
  if (!MODULES.includes(key)) throw new HttpError(404, 'unknown_module');
  if (on) {
    const missing = missingOf(key, staff);
    if (missing.length) throw new HttpError(409, 'not_ready', `not ready: ${missing.join(', ')}`);
  }
  const s = state();
  const was = Boolean(s.modules?.[key]?.on);
  // Решения и тревоги получает тот, кто включил: другим они не нужны, пока их не добавят
  if (on && ['alerts', 'discount', 'pay'].includes(key) && !recipients().length) {
    const me = mine(staff);
    if (me) s.recipients = [me.id];
  }
  s.modules = { ...s.modules, [key]: { on: Boolean(on), at: nowIso(), by: staff?.name || staff?.email || null } };
  save(s);
  if (was !== Boolean(on)) {
    note(staff, `${MODULE_NAMES[key]}: ${on ? 'автопилот включён' : 'ручной режим'}`, key);
    console.log(`Autopilot: ${key} ${on ? 'on' : 'off'}`);
  }
  return moduleView(key, state(), staff);
}

export const MODULE_NAMES = {
  pay: 'Оплата и бронь', discount: 'Скидки', staff: 'Ответы сотрудникам и агентам', alerts: 'Тревоги в Telegram', receipts: 'Расходы и деньги на руках',
  contract: 'Договор PDF', couriers: 'Курьеры', phone: 'Рабочий телефон', print: 'Печать договоров'
};

/** Общая кнопка: остановить всё или продолжить */
export function setStopped(on, staff) {
  const s = state();
  if (Boolean(s.stopped) !== Boolean(on)) {
    s.stopped = on ? { at: nowIso(), by: staff?.name || staff?.email || null } : null;
    save(s);
    note(staff, on ? 'Автопилот остановлен целиком' : 'Автопилот снова работает');
    console.log(`Autopilot: ${on ? 'stopped' : 'resumed'}`);
  }
  return stopped();
}

/* ------------------------------------------------------------ Кому решения и тревоги */

const mine = (staff) => {
  const email = String(staff?.email || '').toLowerCase();
  return email ? candidates().find((c) => c.telegramId && String(c.email || '').toLowerCase() === email) || null : null;
};

/** Кто получает решения и тревоги в Telegram: только выбранные, у кого Telegram привязан */
export function recipients() {
  const ids = state().recipients || [];
  return candidates().filter((c) => c.telegramId && ids.includes(c.id));
}

/** Есть кому слать: выбранный получатель или тот, кто сейчас включает */
export const telegramMissing = (staff) => (recipients().length || mine(staff) ? [] : ['telegram']);

export function setRecipients(ids, staff) {
  if (!Array.isArray(ids)) throw new HttpError(400, 'bad_list');
  const allowed = new Map(candidates().filter((c) => c.telegramId).map((c) => [c.id, c]));
  const list = [...new Set(ids.map(String))].filter((id) => allowed.has(id));
  save({ ...state(), recipients: list });
  note(staff, `Тревоги получают: ${list.map((id) => allowed.get(id).name).join(', ') || 'никто'}`, 'alerts');
  return recipients();
}

/* ------------------------------------------------------------ Расходы: с какой суммы писать владельцу */

/** Порог, ฿: о расходе меньше него владельцу не пишем. Сначала 0 — о каждом (решение владельца 01.01.2027) */
export const expenseFrom = () => Math.max(0, Number(state().expenseFrom) || 0);
export function setExpenseFrom(value, staff) {
  const typed = String(value ?? '').replace(/[\s,]/g, ''), n = typed ? Number(typed) : NaN;
  if (!Number.isInteger(n) || n < 0 || n > 1000000) throw new HttpError(400, 'bad_sum');
  if (n === expenseFrom()) return n;
  save({ ...state(), expenseFrom: n });
  note(staff, n ? `О расходах пишем владельцу от ${n} ฿` : 'О расходах пишем владельцу о каждом', 'receipts');
  return n;
}

/* ------------------------------------------------------------ Реквизиты */

/** Карта: 16–19 цифр и контрольная цифра (опечатка в одной цифре не пройдёт) */
export function cardOk(value) {
  const n = digits(value);
  if (n.length < 16 || n.length > 19) return false;
  let sum = 0;
  [...n].reverse().forEach((c, i) => { let d = Number(c); if (i % 2) { d *= 2; if (d > 9) d -= 9; } sum += d; });
  return sum % 10 === 0;
}
const NETWORKS = { TRC20: /^T[1-9A-HJ-NP-Za-km-z]{33}$/, ERC20: /^0x[0-9a-fA-F]{40}$/, BEP20: /^0x[0-9a-fA-F]{40}$/ };
/** PromptPay: телефон (10 цифр с нуля), налоговый номер или паспорт (13), кошелёк (15) */
const promptPayOk = (value) => { const n = digits(value); return (n.length === 10 && n[0] === '0') || n.length === 13 || n.length === 15; };

const clip = (v, n = 80) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** Свой курс: пусто — по курсу банка */
const rateOf = (v, min, max) => {
  const s = String(v ?? '').replace(',', '.').trim();
  if (!s) return {};
  const n = Number(s);
  if (!(n >= min && n <= max)) throw new HttpError(400, 'bad_rate');
  return { rate: Math.round(n * 1000) / 1000 };
};

const CLEAN = {
  thb(x) {
    // qr — содержимое QR магазина: бот рисует тот же код; сумма внутри — после проверочной оплаты (shopQr)
    const qr = String(x.qr || '').trim();
    const out = { bank: clip(x.bank, 60), account: digits(x.account), name: clip(x.name, 120), promptpay: digits(x.promptpay), ...(qr ? { qr } : {}) };
    if (!out.account && !out.promptpay && !qr) return null;
    if (qr && !shopQrOk(qr)) throw new HttpError(400, 'bad_qr');
    if (out.account && (out.account.length < 10 || out.account.length > 12)) throw new HttpError(400, 'bad_account');
    if (out.account && !out.bank) throw new HttpError(400, 'bank_required');
    if (out.promptpay && !promptPayOk(out.promptpay)) throw new HttpError(400, 'bad_promptpay');
    if (!out.name) throw new HttpError(400, 'name_required');
    return out;
  },
  rub(x) {
    // rate — рублей за 1 бат
    const out = { bank: clip(x.bank, 60), card: digits(x.card), phone: digits(x.phone), name: clip(x.name, 80), ...rateOf(x.rate, 0.5, 20) };
    if (!out.card && !out.phone) return null;
    if (out.card && !cardOk(out.card)) throw new HttpError(400, 'bad_card');
    if (out.phone && !/^[78]\d{10}$/.test(out.phone)) throw new HttpError(400, 'bad_phone');
    if (out.phone && !out.bank) throw new HttpError(400, 'bank_required');
    if (!out.name) throw new HttpError(400, 'name_required');
    return out;
  },
  usdt(x) {
    const address = String(x.address || '').trim();
    if (!address) return null;
    const network = String(x.network || 'TRC20').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!NETWORKS[network]) throw new HttpError(400, 'bad_network');
    if (!NETWORKS[network].test(address)) throw new HttpError(400, 'bad_address');
    // rate — бат за 1 USDT
    return { network, address, ...rateOf(x.rate, 15, 60) };
  },
  // Перевод из-за границы (Wise, Revolut, банк): приходит в батах на тайский счёт
  intl(x) {
    const out = { bank: clip(x.bank, 60), account: digits(x.account), name: clip(x.name, 80), swift: String(x.swift || '').toUpperCase().replace(/[^A-Z0-9]/g, ''), address: clip(x.address, 200) };
    if (!out.account) return null;
    if (out.account.length < 10 || out.account.length > 12) throw new HttpError(400, 'bad_account');
    if (!out.bank) throw new HttpError(400, 'bank_required');
    if (!/^[A-Z]{6}[A-Z0-9]{2}(?:[A-Z0-9]{3})?$/.test(out.swift)) throw new HttpError(400, 'bad_swift');
    if (!out.name) throw new HttpError(400, 'name_required');
    return out;
  }
};
export const PAY_WAYS = Object.keys(CLEAN);

/** Полные реквизиты — только для сообщения клиенту и формы владельца */
export const requisites = () => parse(db.getSetting(PAY_KEY), {}) || {};
export const payWays = () => PAY_WAYS.filter((k) => requisites()[k]);
const tail = (v) => (v ? `…${String(v).slice(-4)}` : '');
const shortWay = (k, x) => (!x ? 'нет' : k === 'usdt' ? `${x.network} ${tail(x.address)}` : [tail(x.account || x.promptpay || x.card || x.phone), x.card && x.phone ? `телефон ${tail(x.phone)}` : '', x.qr ? `QR ${tail(x.qr)}` : ''].filter(Boolean).join(' + '));

const printOf = (qr) => createHash('sha256').update(String(qr)).digest('hex').slice(0, 24);
/** Сумму в QR магазина подставляем только после проверочной оплаты. Сменили QR — проверка нужна заново */
export const qrSumOk = (qr) => Boolean(qr) && db.getSetting(QR_SUM_KEY) === printOf(qr);

/** QR магазина для клиента: { text, sum } — с суммой, если проверено; иначе прежний код, сумму клиент вводит сам */
export function shopQr(qr, amount) {
  const text = qrSumOk(qr) ? shopQrWithSum(qr, amount) : null;
  return text ? { text, sum: true } : { text: qr, sum: false };
}

/** Сумма в QR магазина: проверена ли; draw — с проверочным кодом на 1 ฿ (картинка большая, на пульт каждую минуту не нужна) */
const qrSumView = (draw) => {
  const qr = requisites().thb?.qr;
  if (!qr) return null;
  if (!draw) return { ok: qrSumOk(qr) };
  const text = shopQrWithSum(qr, QR_TEST_THB);
  const svg = text && qrSvg(text);
  return { ok: qrSumOk(qr), thb: QR_TEST_THB, test: svg ? `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}` : null };
};

function setQrSum(on, staff) {
  const qr = requisites().thb?.qr;
  if (!qr) throw new HttpError(409, 'not_ready');
  if (on === qrSumOk(qr)) return;
  db.setSetting(QR_SUM_KEY, on ? printOf(qr) : '');
  note(staff, on ? 'QR магазина: сумма внутри, проверочная оплата прошла' : 'QR магазина: сумму клиент вводит сам', 'pay');
}

/** Сохранить один способ оплаты. Возвращает, что изменилось, — для уведомления владельцу и админам */
export function saveRequisites(way, input, staff) {
  if (!CLEAN[way]) throw new HttpError(404, 'unknown_way');
  const all = requisites();
  const before = all[way] || null;
  const next = CLEAN[way](input && typeof input === 'object' ? input : {});
  if (JSON.stringify(before) === JSON.stringify(next)) return null;
  if (next) all[way] = next; else delete all[way];
  db.setSetting(PAY_KEY, JSON.stringify(all));
  const change = { way, was: shortWay(way, before), now: shortWay(way, next), by: staff?.name || staff?.email || '' };
  note(staff, `Реквизиты ${way.toUpperCase()}: ${change.was} → ${change.now}`, 'pay');
  return change;
}

// Подменить реквизиты — увести деньги клиентов: о каждой правке сразу узнают все владельцы и админы
export async function tellRequisites(...changes) {
  const { sendMessage, telegramEnabled } = await import('./telegram/api.js');
  if (!telegramEnabled) return;
  const text = `🔐 Реквизиты для клиентов изменены: ${changes.map((c) => `${c.way.toUpperCase()} ${c.was} → ${c.now}`).join('; ')}. Изменил(а): ${changes[0].by}. Если это не вы – остановите автопилот на пульте.`;
  for (const id of new Set(candidates().map((x) => x.telegramId).filter(Boolean).map(String))) {
    await sendMessage(id, text).catch((err) => console.error('Autopilot: requisites notice failed:', err.message));
  }
}

/* ------------------------------------------------------------ Портал */

export function autopilotView(staff, { qr = false } = {}) {
  const s = state();
  const modules = MODULES.map((k) => moduleView(k, s, staff));
  return {
    modules, stopped: s.stopped || null, working: modules.filter((m) => m.working).length,
    recipients: recipients().map((c) => c.id),
    people: candidates().map((c) => ({ id: c.id, name: c.name, telegram: Boolean(c.telegramId) })),
    requisites: requisites(), saleStops: saleStops(), networks: Object.keys(NETWORKS), staff: peopleNow(), dayLimit: DAY_LIMIT, expenseFrom: expenseFrom(), qrSum: qrSumView(qr)
  };
}

const boss = (staff) => { if (!isOwnerOrAdmin(staff)) throw new HttpError(403, 'forbidden'); };

/** Каталог сайта помнит модели несколько минут: запрет и разрешение должны быть видны сразу */
const freshSite = async () => (await import('./publicApi.js')).resetCatalog();

/** GET — состояние; POST { module, on } | { stop } | { recipients } | { person, lang } | { way, requisites } | { expenseFrom } | { qrSum } | { stopSale: { model, until } } | { allowSale: model } */
export async function autopilotRoute(staff, req, res) {
  boss(staff);
  if (req.method === 'POST') {
    const body = await readJson(req);
    if (typeof body.stop === 'boolean') setStopped(body.stop, staff);
    else if (body.module) setModule(String(body.module), body.on === true, staff);
    else if (body.recipients) setRecipients(body.recipients, staff);
    else if (typeof body.qrSum === 'boolean') setQrSum(body.qrSum, staff);
    else if (body.expenseFrom !== undefined) setExpenseFrom(body.expenseFrom, staff);
    else if (body.stopSale) { const x = stopSale(body.stopSale, staff); await freshSite(); note(staff, x.until ? `Не продаём до ${x.until}: ${x.model}` : `Не продаём, пока не снимете запрет: ${x.model}`); } else if (body.allowSale) { if (allowSale(String(body.allowSale))) { await freshSite(); note(staff, `Снова продаём: ${String(body.allowSale).slice(0, 80)}`); } } else if (body.person) setLang(String(body.person), body.lang ? String(body.lang) : null, { by: staff.name || staff.email });
    else if (body.way) {
      const change = saveRequisites(String(body.way), body.requisites, staff);
      if (change) tellRequisites(change).catch((err) => console.error('Autopilot: requisites notice failed:', err.message));
    } else throw new HttpError(400, 'bad_request');
  }
  return sendJson(res, 200, autopilotView(staff, { qr: true }));
}
