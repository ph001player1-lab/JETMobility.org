/**
 * 💰 «Всё пришло?» — владелец подтверждает деньги по чекам одним ответом (решение владельца 01.01.2027).
 *   20:00 — одно сообщение в финансовую группу со всеми чеками за день и отметкой владельца; выдача сегодня — спрашиваем сразу.
 *   «ок» — предоплаты записаны в «Финансы» на бронь и на нужный счёт; «ок, кроме рублей» — по остальному бот просит клиента проверить перевод,
 *   бронь держим. Нет ответа до утра — красная тревога: ключи не отдаём.
 *   Туда же — деньги, которые сотрудники передали владельцу, и у кого сколько на руках (apCash.js): вечером одно сообщение, не три.
 *   Помесячная оплата из группы (monthPay.js) — такой же вопрос: «ок» продлевает аренду до следующей оплаты, «не пришло» — нет.
 * Ответить можно в группе (с цитатой или сразу после вопроса), в Telegram и на пульте — кнопками.
 */
import * as db from './db.js';
import { nowIso, bangkokDay } from './util.js';
import { formatThb, formatShortDate } from './format.js';
import { normalizeLanguage } from './i18n.js';
import { at } from './apTexts.js';
import { stopped } from './autopilot.js';
import { onAction, cashHooks, monthHooks } from './apRegistry.js';
import './monthPay.js';
import { L as phrase } from './phrase.js';
import { openEvent, closeEvent, logEvent, eventById, liveEvents } from './apEvents.js';
import { notify } from './apAlerts.js';
import { withChat } from './apChat.js';
import { activeStaff } from './access.js';
import { alexeyKey, setMark } from './accountMarks.js';
import { botBookingPaid } from './operations.js';
import { sumText, readMoneyAnswer } from './apPay.js';
import { dealById, moneyDeals, put, paidCount, FIRST_BY_HAND } from './apDealStore.js';

const MODULE = 'pay';
const HOUR = 3600000;
const BOT = { email: 'autopilot', name: 'Autopilot', role: 'admin', roleId: 'admin', perms: [] };
const ASK_HOUR = 20;
const DAY_FROM = 9;
const URGENT_WAIT = 2 * HOUR;
const FOOT_DAY = 'autopilot_cash_day';
const MARK = (id) => `[portal #pay${id}]`;
const WHERE = { thb: 'счёт компании', rub: 'рубли', usdt: 'USDT', intl: 'перевод из-за границы, SCB' };
const hour = (now) => new Date(now + 7 * HOUR).getUTCHours();
const unit = (d) => [d.model, d.plate].filter(Boolean).join(' ');

/** Владелец → отметка @ в финансовой группе */
export function ownerTag() {
  const s = activeStaff().find((x) => x.roleId === 'owner' && x.workStatus !== 'fired' && String(x.whatsapp || x.phones?.[0] || '').replace(/\D/g, '').length >= 8);
  if (!s) return null;
  const n = String(s.whatsapp || s.phones[0]).split(/[,;/]+/)[0].replace(/\D/g, '');
  return n.length >= 8 ? { id: n, at: n, phones: [n, ...(s.phones || [])], name: s.name } : null;
}

const itemsOf = (deals) => deals.map((d, i) => ({ id: d.id, n: i + 1, sum: d.pay_amount, cur: d.pay_cur, model: unit(d) }));
const line = (d, n) => `${n}. ${db.getRequest(d.request_id)?.client_name || 'Клиент'}: ${sumText(d.pay_amount, d.pay_cur)}, ${WHERE[d.way] || ''}. ${unit(d)}, выдача ${formatShortDate(d.date_from)}`;

async function toFinance(text, quoted = null, mentions = []) {
  const { wabotSend, wabotSettings } = await import('./wabot.js');
  const group = wabotSettings().financeGroup;
  if (!group) return null;
  try { return String(await wabotSend(group, text, quoted, mentions.length ? { mentions } : {}) || '') || null; } catch (err) {
    console.error('Autopilot: money question not sent:', err.code || err.message);
    return null;
  }
}

const actsOf = (deals, items) => [{ act: 'money', value: 'all', label: 'Всё пришло', main: true }, ...items.map((i) => ({ act: 'money', value: `no:${i.id}`, label: items.length === 1 ? 'Не дошло' : `Не дошло: ${i.n}` }))];

/** Наши открытые вопросы о чеках. «money» называются и вопросы Аналитика (ownerAsk.js): у них другие данные и другие ответы */
const moneyAsks = () => liveEvents().filter((e) => e.module === MODULE && e.kind === 'money');

/** Спросить владельца о чеках: одно сообщение. urgent — выдача сегодня, до вечера не ждём */
async function ask(deals, now, { urgent = false, cash = null, month = null } = {}) {
  const handed = cash?.items || [];
  const items = [...itemsOf(deals), ...handed.map((h, i) => ({ id: h.id, n: deals.length + i + 1, sum: h.sum, cur: h.cur, model: h.model }))];
  if (month) items.push({ id: month.id, n: 1, sum: month.sum, cur: month.cur, model: month.model });
  const key = `money:${bangkokDay(now)}:${items[0].id}`;
  const list = month ? month.line : [...deals.map((d, i) => line(d, i + 1)), ...handed.map((h, i) => `${deals.length + i + 1}. ${h.line}`)].join('\n');
  const one = items.length === 1 && !handed.length;
  const title = month ? phrase`Помесячная оплата: ${sumText(month.sum, month.cur)}. Деньги пришли?` : urgent ? 'Выдача сегодня. Деньги пришли?' : one ? `Оплата по чеку: ${sumText(deals[0].pay_amount, deals[0].pay_cur)}. Деньги пришли?` : `Деньги за день: ${items.length}. Всё пришло?`;
  const e = openEvent({ module: MODULE, kind: 'money', level: 'yellow', key, title, text: list, plate: month?.plate || null, data: { items, ...(month ? { month: 1 } : {}), askedAt: nowIso(), urgent, sentIds: [], acts: actsOf(deals, items) }, again: true });
  const tag = ownerTag();
  const text = [`${tag ? `@${tag.at} ` : ''}${month ? 'помесячная оплата, деньги пришли?' : urgent ? 'выдача сегодня, деньги пришли?' : one ? 'клиент прислал чек, деньги пришли?' : 'деньги за сегодня. Всё пришло?'}`, '', list, ...(cash?.foot ? ['', cash.foot] : []), '',
    items.length > 1 ? 'Ответьте «ок», или «ок, кроме 2», или «ок, кроме рублей».' : 'Ответьте «ок» или «не пришло».', MARK(e.id)].join('\n');
  const id = await toFinance(text, null, tag ? [tag.id] : []);
  save(e, { sentIds: id ? [id] : [] });
  if (month) monthHooks.asked(month.id, e.id);
  for (const d of deals) put(d, {}, { asked: e.id, askedAt: new Date(now).toISOString() });
  // Первые оплаты диспетчер видит в Telegram каждую (решение владельца 01.01); не ушло в группу — тоже: вопрос не пропадёт
  if (!id || ((deals.length || month) && paidCount() + monthHooks.askedCount() <= FIRST_BY_HAND)) await notify(eventById(e.id), { icon: '💰' }).catch(() => null);
  logEvent({ module: MODULE, kind: 'ask', title: month ? 'Спросил о помесячной оплате' : urgent ? 'Спросил о деньгах: выдача сегодня' : `Спросил о деньгах за день: ${items.length}`, text: list });
  return e;
}

/** Обновить данные события, не трогая слова */
function save(e, more, patch = {}) {
  const cur = eventById(e.id);
  return openEvent({ module: cur.module, kind: cur.kind, level: patch.level || cur.level, key: cur.key, title: patch.title || cur.title, text: cur.text, data: { ...cur.data, ...more } });
}

/** Деньги дошли: предоплата — в «Финансах» на эту бронь, на том счёте, куда платили */
export function moneyOk(d, who) {
  if (!['wait', 'missing'].includes(d.money)) return false;
  let move = null;
  if (d.op_id) {
    move = botBookingPaid(d.op_id, { thb: d.prepay_thb, amount: d.pay_amount, currency: d.pay_cur === 'USDT' ? 'USD' : d.pay_cur, note: `Предоплата по чеку, подтвердил(а) ${who || 'владелец'}` }, BOT);
    // Перевод из-за границы приходит на другой счёт: какой он в «Финансах», решает человек
    if (d.way !== 'intl') setMark(`pm${move.id}`, d.way === 'thb' ? 'company' : alexeyKey(d.pay_cur), { who: null, currency: d.pay_cur, by: who || 'autopilot', how: 'autopilot' });
  }
  put(d, { money: 'ok', money_at: nowIso(), money_by: who || null }, { asked: undefined, moveId: move?.id });
  closeEvent(`nomoney:${d.id}`, { by: who, answer: 'деньги пришли' });
  logEvent({ module: MODULE, kind: 'money_ok', title: `Деньги пришли: ${unit(d)}, ${sumText(d.pay_amount, d.pay_cur)}`, chatKey: d.chat_key, requestId: d.request_id, plate: d.plate, by: who });
  return true;
}

/** Деньги не дошли: клиента просим проверить перевод, бронь держим, на пульте — красное */
export async function moneyMissing(d, who, now = Date.now()) {
  if (d.money !== 'wait') return false;
  d = put(d, { money: 'missing', money_at: nowIso(), money_by: who || null }, { asked: undefined, tell: 1 });
  openEvent({ module: MODULE, kind: 'nomoney', level: 'red', key: `nomoney:${d.id}`, again: true, chatKey: d.chat_key, requestId: d.request_id, plate: d.plate,
    title: `Перевод не дошёл: ${unit(d)}, ${sumText(d.pay_amount, d.pay_cur)}`, text: `Выдача ${formatShortDate(d.date_from)}. Бот просит клиента проверить перевод. Ключи не отдаём, бронь держим.`,
    data: { dealId: d.id, acts: [{ act: 'money', value: `ok:${d.id}`, label: 'Деньги пришли', main: true }] } });
  await tellMissing(d, now);
  return true;
}

// Ночью клиента не будим: скажем утром (moneyTick)
async function tellMissing(d, now) {
  if (hour(now) < DAY_FROM || hour(now) >= 22) return;
  const sent = await withChat(d.chat_key, (chat) => chat.ui.send(at(normalizeLanguage(db.getChatLanguage(chat.key)), 'pay_not_yet', { sum: sumText(d.pay_amount, d.pay_cur) }))).catch((err) => { console.error('Autopilot: client not told about the transfer:', err.message); return null; });
  if (sent !== null) put(d, {}, { tell: undefined });
}

/** Чьи деньги: «h12» — передал сотрудник, «m5» — помесячная оплата, число — чек клиента */
const hooksOf = (id) => (/^h\d+$/.test(String(id)) ? cashHooks : /^m\d+$/.test(String(id)) ? monthHooks : null);
const waits = (id) => (hooksOf(id) ? hooksOf(id).waiting(id) : dealById(id)?.money === 'wait');
/** Разложить ответ по чекам; закрыть вопрос, когда решено всё. Возвращает, что не дошло */
async function apply(e, answer, who, now) {
  const missing = [];
  for (const id of answer.ok.filter(hooksOf)) hooksOf(id).settle(id, true, who);
  for (const id of answer.no.filter(hooksOf)) if (hooksOf(id).settle(id, false, who)) missing.push({ [hooksOf(id) === monthHooks ? 'month' : 'cash']: e.data.items.find((i) => i.id === id) });
  for (const id of answer.ok.filter((x) => !hooksOf(x))) { const d = dealById(id); if (d) { try { moneyOk(d, who); } catch (err) { console.error(`Autopilot: prepayment of deal ${id} not recorded:`, err.code || err.message); fail(d); } } }
  for (const id of answer.no.filter((x) => !hooksOf(x))) { const d = dealById(id); if (d && await moneyMissing(d, who, now)) missing.push(d); }
  const left = e.data.items.filter((i) => waits(i.id) && (hooksOf(i.id) || dealById(i.id)?.data.asked === e.id));
  if (!left.length) closeEvent(e.id, { by: who, answer: missing.length ? `не дошло: ${missing.length}` : 'всё пришло' });
  return { missing, left };
}

function fail(d) {
  openEvent({ module: MODULE, kind: 'nomoney', level: 'red', key: `nomoney:${d.id}`, again: true, chatKey: d.chat_key, requestId: d.request_id, plate: d.plate, title: `Предоплата не записалась в «Финансы»: ${unit(d)}`,
    text: 'Деньги подтверждены, но запись не прошла. Попробуйте ещё раз.', data: { dealId: d.id, acts: [{ act: 'money', value: `ok:${d.id}`, label: 'Записать ещё раз', main: true }] } });
}

const summary = ({ missing, left }) => {
  const deals = missing.filter((d) => !d.cash && !d.month), handed = missing.filter((d) => d.cash), months = missing.filter((d) => d.month);
  return [
    deals.length ? `Понял. Не дошло: ${deals.map((d) => `${unit(d)}, ${sumText(d.pay_amount, d.pay_cur)}`).join('; ')}. Прошу клиента проверить перевод.` : '',
    handed.length ? `Не передали: ${handed.map((d) => `${d.cash.model || 'сотрудник'}, ${sumText(d.cash.sum, d.cash.cur)}`).join('; ')}. Записал на пульт.` : '',
    months.length ? `Понял. Аренду не продлеваю: ${months.map((d) => `${d.month.model}, ${sumText(d.month.sum, d.month.cur)}`).join('; ')}.` : '',
    !missing.length && !left.length ? '👌 Записал.' : '',
    left.length ? `Ещё ждут ответа: ${left.map((i) => i.n).join(', ')}.` : ''
  ].filter(Boolean).join(' ');
};

/* ------------------------------------------------------------ Ответы */

/** Ответ-цитата в финансовой группе. true — это было про деньги по чекам */
export async function payFinReply(quotedId, text, post, now = Date.now(), who = null) {
  const e = moneyAsks().find((x) => (x.data?.sentIds || []).includes(String(quotedId)));
  if (!e) return false;
  const answer = readMoneyAnswer(text, e.data.items);
  if (!answer) {
    if (/\d|не|no|ок/iu.test(text) && !e.data.unclear) { const id = await post('Не понял. Напишите «ок», если всё пришло, или номер того, что не дошло.'); save(e, { unclear: 1, sentIds: [...e.data.sentIds, ...(id ? [String(id)] : [])] }); }
    return true;
  }
  await post(summary(await apply(e, answer, who || ownerTag()?.name || 'владелец', now)));
  return true;
}

let L = null;
const later = () => L || (L = db.raw.prepare("SELECT ts, author, text FROM fin_reports WHERE source != 'portal' AND ts > ? AND COALESCE(text, '') NOT LIKE '%[portal %' ORDER BY ts LIMIT 1"));

/** Ответ без цитаты: первое же сообщение в группе после вопроса — от владельца, коротко и понятно */
async function freeAnswer(e, now) {
  if (e.data.free) return;
  const row = later().get(e.data.askedAt);
  if (!row) return;
  save(e, { free: 1 });
  const tag = ownerTag();
  if (!tag || String(row.text || '').length > 80 || !tag.phones.some((p) => String(p).replace(/\D/g, '') === String(row.author || '').replace(/\D/g, ''))) return;
  const answer = readMoneyAnswer(row.text, e.data.items);
  if (answer) await toFinance(summary(await apply(e, answer, tag.name, now)));
}

onAction('money', async ({ event, value, who }) => {
  if (!event || event.doneAt) return 'Уже решено';
  const now = Date.now();
  // «Деньги пришли» на красной карточке «Помесячная оплата не пришла»
  if (/^ok:m\d+$/.test(String(value))) return monthHooks.settle(String(value).slice(3), true, who.name) ? 'Аренда продлена' : 'Уже решено';
  if (value === 'all') {
    const { left } = await apply(event, { ok: event.data.items.map((i) => i.id).filter(waits), no: [] }, who.name, now);
    return left.length ? { text: 'Записалось не всё, проверьте пульт', keep: true } : event.data.month ? 'Аренда продлена' : 'Записал в «Финансы»';
  }
  const [what, id] = String(value).split(':');
  if (hooksOf(id)) {
    const { left } = await apply(event, { ok: [], no: [id] }, who.name, now);
    if (left.length) save(event, { acts: event.data.acts.filter((a) => a.value !== value) });
    return left.length ? { text: `Записал. Остальные: ${left.map((i) => i.n).join(', ')}`, keep: true } : event.data.month ? 'Аренду не продлеваю' : 'Записал, разберусь с сотрудником';
  }
  const d = dealById(id);
  if (!d) return 'Уже решено';
  if (what === 'ok') return moneyOk(d, who.name) ? 'Записал в «Финансы»' : 'Уже решено';
  const { left } = await apply(event, { ok: [], no: [d.id] }, who.name, now);
  if (!left.length) return 'Прошу клиента проверить';
  // Остальные ещё без ответа: кнопка решённого больше не нужна
  save(event, { acts: event.data.acts.filter((a) => a.value !== value) });
  return { text: `Прошу клиента проверить. Остальные: ${left.map((i) => i.n).join(', ')}`, keep: true };
});

/* ------------------------------------------------------------ Раз в минуту */

let busy = false;
export async function moneyTick(now = Date.now()) {
  if (busy) return null;
  busy = true;
  const out = { asked: 0, alarms: 0 };
  try {
    // Общая остановка: новых вопросов нет, но ответы на заданные принимаем
    const open = moneyAsks();
    for (const e of open) await freeAnswer(e, now).catch((err) => console.error('Autopilot: money answer not read:', err.message));
    // Помесячные оплаты: прочитать отчёты и продлить, где спрашивать нечего, — и при общей остановке
    monthHooks.collect(now);
    if (stopped()) return out;
    const day = bangkokDay(now);
    const h = hour(now);
    const waiting = moneyDeals().filter((d) => d.money === 'wait');
    const fresh = waiting.filter((d) => !d.data.asked);
    // По каждому чеку сразу (решение владельца 01.01.2027): одно сообщение — один ответ. Ночные ждут утра
    if (h >= DAY_FROM && h < 22) for (const d of fresh) { await ask([d], now, { urgent: d.date_from <= day }); out.asked += 1; }
    if (h >= DAY_FROM && h < 22) for (const m of await monthHooks.due(now)) { await ask([], now, { month: m }); out.asked += 1; }
    // Вечером — наличные на руках и что осталось
    if (h >= ASK_HOUR && h < 23) {
      const cash = cashHooks.evening(now);
      const handed = (cash?.items || []).filter((x) => !open.some((e) => e.data.items?.some((i) => i.id === x.id)));
      if (handed.length) { await ask([], now, { cash: { ...cash, items: handed } }); out.asked += handed.length; }
      else if (cash?.foot && db.getSetting(FOOT_DAY) !== day) await toFinance(`${cash.foot}\n${MARK('day')}`);
      db.setSetting(FOOT_DAY, day);
    }
    if (h >= DAY_FROM && h < 22) for (const d of moneyDeals()) if (d.money === 'missing' && d.data.tell) await tellMissing(d, now);
    // Молчание: по срочным — через два часа, по вечерним — утром
    if (h >= DAY_FROM && h < 22) {
      for (const e of moneyAsks().filter((x) => x.level !== 'red')) {
        const age = now - Date.parse(e.data.askedAt);
        if (age < URGENT_WAIT || (!e.data.urgent && bangkokDay(Date.parse(e.data.askedAt)) === day)) continue;
        const red = save(e, {}, { level: 'red', title: e.data.month ? phrase`Помесячная оплата не подтверждена: ${e.data.items[0].model}` : `Деньги не подтверждены, ключи не отдаём: ${e.data.items.length}` });
        await notify(red, { icon: '🔴' }).catch((err) => console.error('Autopilot: money alarm not sent:', err.message));
        out.alarms += 1;
      }
    }
  } finally { busy = false; }
  return out;
}

/** Предоплаты, по которым деньги ещё не подтвердили, — для пульта: { n, thb } */
export function moneyWaiting() {
  const list = moneyDeals();
  return { n: list.length, thb: list.reduce((s, d) => s + d.prepay_thb, 0), text: list.length ? `${list.length} · ${formatThb(list.reduce((s, d) => s + d.prepay_thb, 0))}` : '' };
}

export const moneyQuestion = (now = Date.now()) => moneyAsks().find((e) => bangkokDay(Date.parse(e.at)) === bangkokDay(now)) || null;

export function startMoney() {
  setInterval(() => moneyTick().catch((err) => console.error('Autopilot: money check failed:', err.message)), 60000).unref?.();
}
