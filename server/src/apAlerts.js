/**
 * 🚨 Тревоги пульта (решение владельца 01.01.2027). Раз в минуту код смотрит на факты (pultFacts.js, monitor.js):
 *   red    — нужен человек сейчас. Пульт — всегда, Telegram — когда у модуля «Тревоги» включён автопилот;
 *   yellow — подождёт, только пульт.
 * Одно событие — одно сообщение: повтор не присылаем, прошло само — закрывается само. Нового красного сразу больше
 * трёх — одно общее сообщение, а не поток. Ночью (22:00–08:00) будит только авария, поломка и полиция.
 * Выдача на сегодня: бот оформляет сам, диспетчеру сразу уходит сообщение с подробностями.
 */

import { autopilotLeads, dealOfRequest } from './apDealStore.js';
import * as db from './db.js';
import { config } from './config.js';
import { bangkokDay, escapeHtml, workingMinutes, DAY_MS } from './util.js';
import { telegramMissing, recipients, isOn } from './autopilot.js';
import { registerModule, onAction, actions, desk, monthHooks } from './apRegistry.js';
import { openEvent, keepOnly, closeEvent, eventById, saveSent, logEvent, liveEvents } from './apEvents.js';
import { fleetRows, freeOn, insteadOf, dayNo, couriersNow, AHEAD } from './pultFacts.js';
import { plateKey } from './fleet.js';
import { openPromises, RED_AFTER_MS } from './promises.js';
import { agreementsNow } from './agreements.js';
import { checkChange, changeNote } from './rentChange.js';
import { J, L } from './phrase.js';
import { chatByKey, chatForRequest, markNoReply, holdChat } from './botChats.js';
import { senderOf } from './staffSender.js';
import { urgentWords } from './botHandoff.js';
import { saysAccident } from './accidentTalk.js';
import { sendMessage, inlineKeyboard, answerCallback, telegramEnabled, tg } from './telegram/api.js';
import { candidates } from './dailyReports.js';
import { normalizeLanguage } from './i18n.js';

const MIN = 60000;
const HOUR = 60 * MIN;
const MODULE = 'alerts';
/** Больше стольких новых красных за раз — одно общее сообщение */
/** Заявку взяли, клиент написал, а ведущий молчит: столько ждём, прежде чем спросить диспетчера */
const LEAD_MS = 3 * HOUR;
const FLOOD = 3;
/** О двойной брони спросили в группе: столько рабочих минут ждём ответа, дальше решает владелец (решение 01.01.2027) */
const CLASH_MIN = 60;
/** «Time: now», а курьера нет: столько ждём, пока кто-то возьмёт */
const COURIER_MIN = 15;
const MAX_ASKS = 8;
const NIGHT = { from: 22, to: 8 };

registerModule(MODULE, (staff) => telegramMissing(staff));

let Q = null;
const q = () => Q || (Q = {
  said: db.raw.prepare("SELECT chat_key, at, text FROM bot_messages WHERE who = 'client' AND at >= ? AND text IS NOT NULL ORDER BY at"),
  requests: db.raw.prepare("SELECT * FROM requests WHERE created_at >= ? AND date_from = ? AND channel != 'test' AND merged_into IS NULL AND archived_at IS NULL AND kind != 'question'"),
  group: db.raw.prepare('SELECT text FROM wa_messages WHERE ts >= ? AND text IS NOT NULL AND length(text) <= 200'),
  clashAsked: db.raw.prepare(`SELECT h.target, q.asked_at FROM analyst_hypotheses h JOIN analyst_questions q ON q.deal = 'hyp:' || h.id
    WHERE h.state = 'open' AND h.rule IN ('booking_clash', 'booking_ahead') AND q.state IN ('asked', 'escalated') AND q.asked_at IS NOT NULL AND q.answered_at IS NULL`),
  replies: db.raw.prepare("SELECT author_name, text FROM wa_messages WHERE quoted_id = ? AND text IS NOT NULL ORDER BY ts LIMIT 20")
});

/** Техника, о двойной брони которой в группе спросили час назад и больше, а ответа нет */
function silentClash(now) {
  const out = new Set();
  for (const r of q().clashAsked.all()) if (workingMinutes(Date.parse(r.asked_at), now) >= CLASH_MIN) out.add(String(r.target).replace(/^car:/, ''));
  return out;
}

/**
 * «Time: now», а везти некому: задания группы и доставки броней без «@», которые никто не взял. Взял — значит, ответил
 * «ok» на сообщение в группе или на вопрос с пульта; спросили с пульта и ждём ответа — об этом своя тревога
 */
async function noCourier(tasks, now) {
  const late = tasks.filter((t) => t.now && t.nobody && !t.day && t.ts && now - Date.parse(t.ts) >= COURIER_MIN * MIN);
  if (!late.length) return [];
  const { tasksOfCard } = await import('./apTasks.js');
  const { readReply } = await import('./apPeople.js');
  return late.filter((t) => !q().replies.all(t.msg || t.id).some((m) => readReply(m.text) === 'ok')
    && !(t.vehicleId && tasksOfCard(`v:${t.vehicleId}`, now).some((x) => x.kind === 'task' && x.at >= t.ts && ['wait', 'taken', 'answered'].includes(x.state))));
}

const name = (r) => `${r.model} ${r.plate}`.trim();
const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const dayText = (o, now) => {
  if (o === null || o === undefined) return 'даты нет';
  if (o === 0) return 'сегодня';
  if (o === 1) return 'завтра';
  const d = new Date(Date.parse(`${bangkokDay(now)}T00:00:00Z`) + o * DAY_MS);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
};
const isoOf = (o, now) => new Date(Date.parse(`${bangkokDay(now)}T00:00:00Z`) + o * DAY_MS).toISOString().slice(0, 10);
/** Что обещали клиенту сделать */
const AGREED = { swap: 'Поменять технику', deliver: 'Отвезти клиенту', collect: 'Забрать у клиента' };
const num = (n) => new Intl.NumberFormat('ru-RU').format(Math.round(n));
const thb = (n) => `${num(n)} ฿`;
const bkkHour = (now) => new Date(now + 7 * HOUR).getUTCHours();
const isNight = (now) => { const h = bkkHour(now); return h >= NIGHT.from || h < NIGHT.to; };

/* ------------------------------------------------------------ Беда у клиента */

// «Если сломается», «что при аварии», «страховка от ДТП» — вопрос до аренды, а не беда
const MAYBE = /(?<!\p{L})(?:если|вдруг|в\s+случае|при\s+(?:дтп|авари\p{L}*|поломк\p{L}*)|страхов\p{L}*|залог|депозит|if|in\s+case|what\s+happens|insur\p{L}*|deposit|cover\p{L}*|would|should)(?!\p{L})|如果|保险|ถ้า|ประกัน/iu;
/** Клиент пишет, что беда уже случилась */
export const saysTrouble = (text) => { const s = String(text || '').trim(); return saysAccident(s) || (Boolean(s) && s.length <= 600 && urgentWords(s) && !MAYBE.test(s)); };

/* ------------------------------------------------------------ Что сейчас не так */

/** Задания курьерам — как на пульте */
async function returnsNow(now) {
  const [{ fleetNow }, { unknownReturns, returnsLate }] = await Promise.all([import('./gameDesk.js'), import('./apReturns.js')]);
  returnsLate(now);
  return unknownReturns(await fleetNow(), now);
}
async function tasksNow(now) {
  const { fleetNow } = await import('./gameDesk.js');
  return (await couriersNow(await fleetNow(), now)).tasks;
}

/** Все условия на сейчас: [{ kind, level, key, title, text, … }] — без записи в базу */
export async function conditions(now = Date.now(), { rows = null, board = null, tasks = [], returns = [] } = {}) {
  const cars = rows || await fleetRows(now);
  const { staffBoard, saysReady } = await import('./monitor.js');
  const b = board || await staffBoard(now);
  const out = [];
  const add = (kind, level, key, title, text, more = {}) => out.push({ kind, level, key: `${kind}:${key}`, title, text, ...more });
  const byPlate = new Map(cars.map((c) => [c.plate, c]));
  // Возврат сегодня или завтра, а привезёт клиент технику или забирать — не знает никто (apReturns.js)
  for (const x of returns) {
    add('howreturn', 'yellow', `${x.plate}:${x.day}`, L`Как вернут, неизвестно: ${name(x)}`,
      x.where ? L`Возврат ${dayText(x.o, now)}. Клиент просит забрать, но точного времени или места не назвал.`
        : x.asked ? L`Возврат ${dayText(x.o, now)}. Бот спросил клиента, привезёт он или забирать, ответа пока нет.` : L`Возврат ${dayText(x.o, now)}. Клиент боту не писал, спросить его бот не может.`,
      { plate: x.plate, data: { vehicleId: x.vehicleId, o: x.o, asked: Boolean(x.asked) } });
  }
  const silent = silentClash(now);

  for (const r of cars) for (const { first, second } of r.clash) {
    if (second.a > AHEAD) continue;
    const alt = second.b === null ? [] : insteadOf(cars, r, Math.max(0, second.a), second.b);
    const till = first.k === 'r' ? L`в аренде до ${dayText(first.b, now)}` : L`забронирована ${dayText(first.a, now)} – ${dayText(first.b, now)}`;
    const mute = silent.has(plateKey(r.plate));
    add('clash', second.a <= 3 || mute ? 'red' : 'yellow', `${r.plate}:${isoOf(second.a, now)}`, L`Два клиента на одну технику: ${name(r)}`,
      J([L`Она ${till}, а ${dayText(second.a, now)} её ждёт другой клиент${second.client?.name ? L` (${second.client.name})` : ''}.`, alt.length ? L`Свободны на эти дни: ${alt.map(name).join(', ')}.` : 'Свободной замены такого типа нет.', mute ? 'В группе спросили, за час никто не ответил.' : '']),
      { plate: r.plate, data: { vehicleId: r.id, from: isoOf(second.a, now), instead: alt } });
  }

  for (const c of b.returns) {
    const r = byPlate.get(c.plate);
    const waits = r && r.next !== null && r.next <= 1;
    if (c.level >= 2) add('late', waits ? 'red' : 'yellow', `${c.plate}:${bangkokDay(c.at)}`, L`Не вернули вовремя: ${`${c.model} ${c.plate}`}`,
      L`Срок был ${dayText(Math.round((Date.parse(`${bangkokDay(c.at)}T00:00:00Z`) - Date.parse(`${bangkokDay(now)}T00:00:00Z`)) / DAY_MS), now)}, ${waits ? L`а ${dayText(r.next, now)} её ждёт следующий клиент` : 'следующей брони рядом нет'}.`,
      { plate: c.plate, data: { dealId: c.link?.deal || null, vehicleId: r?.id || null } });
  }

  // Бот обещал менеджера, а человек не ответил (promises.js): отдельной строкой, «зовёт человека» про тот же разговор не повторяем
  const owed = openPromises(now);
  const called = new Set();
  for (const c of [...b.requests, ...b.pickups]) {
    const link = c.link || {};
    const what = [c.model === 'Question' ? '' : c.model, c.plate].filter(Boolean).join(' ');
    if (c.say === 'here') add('here', c.level >= 2 ? 'red' : 'yellow', `${link.chat || link.request || c.plate}:${bangkokDay(now)}`, L`Клиент ждёт в офисе: ${what || 'без заявки'}`,
      L`Пришёл ${Math.max(1, Math.floor((now - c.since) / MIN))} мин назад.`, { plate: c.plate || null, chatKey: link.chat || null, requestId: link.request || null, data: { dealId: link.deal || null } });
    const callKey = link.chat || (link.request ? chatForRequest(db.getRequest(link.request) || {})?.chat_key : null) || null;
    if (owed.has(callKey) ? owed.get(callKey).kind !== 'lead' : c.say === 'bot' && db.getRequest(link.request)?.kind === 'question') continue;
    if (c.say === 'bot' || c.say === 'wait') called.add(callKey);
    if (c.say === 'bot' || c.say === 'wait') add('call', c.level >= 2 ? 'red' : 'yellow', `${link.request || link.chat}:${bangkokDay(c.since)}`,
      L`${c.say === 'bot' ? 'Бот зовёт человека' : 'Клиент ждёт ответа'}: ${what || 'вопрос'}`, J([link.request ? L`Заявка ${link.request}.` : '', L`Ждёт с ${new Date(c.since + 7 * HOUR).toISOString().slice(11, 16)}.`]),
      { chatKey: callKey, requestId: link.request || null });
  }

  // Видно, даже если у клиента уже есть бронь. Взятый разговор — в «call», а ведущий молчит давно — здесь
  for (const [chatKey, x] of owed) {
    const red = x.urgent || now - x.since >= RED_AFTER_MS;
    if (x.kind === 'lead' && (now - x.since < LEAD_MS || called.has(chatKey))) continue;
    const chat = chatByKey(chatKey);
    const who = chat?.name || '';
    // Просит замену или перенос — тут же, что подходит по календарю
    const change = chat ? await checkChange({ key: chatKey, id: chat.address, channel: chat.channel, phone: chat.phone, username: chat.username }, '', { now, rows, talk: now - x.since + 12 * HOUR }).catch(() => null) : null;
    add('promise', red || x.why ? 'red' : 'yellow', `${chatKey}:${x.since}`, x.why ? L`Бот не оформит заявку ${x.requestId}${who ? L`, ${who}` : ''}: ${x.why}` : L`${x.kind === 'lead' ? 'Клиент ждёт ответа менеджера' : 'Бот обещал менеджера, никто не ответил'}${who ? L`: ${who}` : ''}`,
      J([J([x.requestId ? L`Заявка ${x.requestId}.` : '', L`Ждёт с ${new Date(x.since + 7 * HOUR).toISOString().slice(11, 16)}, ${dayText(dayNo(new Date(x.since).toISOString(), now), now)}.`, x.text ? L`Клиент: «${x.text.slice(0, 700)}»` : '']), change ? changeNote(change, 'ru', now) : ''], '\n'),
      { chatKey, requestId: x.requestId, data: { urgent: x.urgent, reply: true, own: 'answer', ownHint: 'Ответ клиенту', ownGo: 'Отправить', acts: [{ act: 'takereq', value: '1', label: 'Возьму сам' }, { act: 'noreply', value: '1', label: 'Ответ не нужен' }] } });
  }

  const seen = new Set();
  for (const m of q().said.all(new Date(now - 3 * HOUR).toISOString())) {
    if (seen.has(m.chat_key) || !saysTrouble(m.text)) continue;
    const chat = chatByKey(m.chat_key);
    if (senderOf({ channel: chat?.channel, phone: chat?.phone, chatId: chat?.address })) continue;
    seen.add(m.chat_key);
    add('trouble', 'red', `${m.chat_key}:${bangkokDay(Date.parse(m.at))}`, L`Авария или поломка у клиента${chat?.name ? L`: ${chat.name}` : ''}`, L`«${String(m.text).slice(0, 300)}»`, { chatKey: m.chat_key });
  }

  for (const t of await noCourier(tasks, now)) {
    const r = byPlate.get(t.plate);
    add('courier', 'red', t.id, L`Нужно сейчас, а курьера нет: ${`${t.model} ${t.plate}`.trim()}`,
      J([t.task === 'deliver' ? 'Отвезти клиенту.' : t.task === 'change' ? 'Поменять у клиента.' : 'Забрать у клиента.', L`Написали в группе в ${new Date(Date.parse(t.ts) + 7 * HOUR).toISOString().slice(11, 16)}, никто не взял.`, t.location ? L`Место: ${t.location}` : '']),
      { plate: t.plate, data: { vehicleId: r?.id || null, task: t.id, deliver: t.task === 'deliver' } });
  }

  // Клиенту обещали время, он согласился, а задания или исполнителя нет (agreements.js)
  for (const x of await agreementsNow(now, tasks)) {
    const o = dayNo(x.day, now), left = x.due - now;
    const soon = left <= 3 * HOUR || (bkkHour(now) >= 17 && left <= 18 * HOUR && x.time < '13:00');
    add('agreed', soon ? 'red' : 'yellow', `${x.chatKey}:${x.day}:${x.time}`, L`Договорились, а ехать некому: ${name(x)}`,
      J([L`${AGREED[x.act]} ${dayText(o, now)} в ${x.time}${x.name ? L`, ${x.name}` : ''}.`, x.said ? L`Клиент: «${String(x.said).replace(/\s+/g, ' ').slice(0, 300)}»` : '', 'Задания нет, никто не назначен.']),
      { plate: x.plate, chatKey: x.chatKey, data: { vehicleId: x.vehicleId, act: x.act, o, day: x.day, time: x.time, phone: x.phone,
        acts: [{ act: 'agreed', value: 'me', label: 'Везу сам' }, { act: 'agreed', value: 'comes', label: 'Клиент приедет сам' }, { act: 'agreed', value: 'off', label: 'Уже не нужно' }] } });
  }

  const ask = cars.filter((r) => r.group === 'ask');
  for (const r of ask) {
    const back = r.segs.find((s) => s.k === 'r' && s.b !== null && s.b < 0);
    const out0 = r.segs.find((s) => s.k === 'b' && s.a < 0);
    const month = back && monthHooks.of(r.plate, now);
    // Помесячный клиент: срок — день оплаты. Ждёт следующий клиент — красное
    if (month) add('noreturn', r.next !== null && r.next <= 1 ? 'red' : 'yellow', `${r.plate}:${isoOf(back.b, now)}`, L`Помесячная оплата не записана: ${name(r)}`,
      J([L`Следующая оплата была ${dayText(back.b, now)}.`, r.next !== null && r.next <= 1 ? L`${dayText(r.next, now)} технику ждёт другой клиент.` : 'Спросите клиента, продлевает ли он.']), { plate: r.plate, data: { vehicleId: r.id, month: 1 } });
    else if (back) add('noreturn', 'yellow', `${r.plate}:${isoOf(back.b, now)}`, L`Возврат не записан: ${name(r)}`, L`Аренда закончилась ${dayText(back.b, now)}.`, { plate: r.plate, data: { vehicleId: r.id } });
    else if (out0) add('noissue', 'yellow', `${r.plate}:${isoOf(out0.a, now)}`, L`Выдача не записана: ${name(r)}`, L`Бронь началась ${dayText(out0.a, now)}.`, { plate: r.plate, data: { vehicleId: r.id } });
  }
  for (const r of cars) {
    if (r.tax && r.tax.level !== 'ok') add('tax', 'yellow', `${r.plate}:${r.tax.until}`, L`${r.tax.level === 'expired' ? 'Налог и ОСАГО истекли' : 'Скоро кончаются налог и ОСАГО'}: ${name(r)}`,
      r.tax.level === 'expired' ? L`Срок был ${dayText(r.tax.days, now)}.` : L`Осталось дней: ${r.tax.days}.`, { plate: r.plate, data: { vehicleId: r.id, days: r.tax.days } });
    if (r.repairLate) add('repair', 'yellow', `${r.plate}:${isoOf(r.repairUntil, now)}`, L`Срок ремонта прошёл: ${name(r)}`, L`Обещали ${dayText(r.repairUntil, now)}.`, { plate: r.plate, data: { vehicleId: r.id } });
    if (r.care && ['due', 'soon'].includes(r.care.level)) add('service', 'yellow', `${r.plate}:${r.care.nextKm || r.care.nextDate}`, L`${r.care.level === 'due' ? 'Пора на ТО' : 'Скоро ТО'}: ${name(r)}`,
      r.care.kmLeft !== null ? (r.care.kmLeft <= 0 ? L`Просрочено на ${num(-r.care.kmLeft)} км.` : L`По пробегу осталось ${num(r.care.kmLeft)} км.`) : (r.care.daysLeft <= 0 ? L`Просрочено на дней: ${-r.care.daysLeft}.` : L`Осталось дней: ${r.care.daysLeft}.`), { plate: r.plate, data: { vehicleId: r.id } });
  }

  // Накануне после 17:00 техника на завтра должна быть отмечена «готова» (фото или слово в группе)
  if (bkkHour(now) >= 17) {
    const said = q().group.all(new Date(now - DAY_MS).toISOString()).map((m) => m.text).filter(saysReady);
    for (const r of cars) {
      const s = r.segs.find((x) => x.k === 'b' && x.a === 1);
      const digits = r.plate.replace(/\D/g, '');
      if (s && r.status !== 'rent' && !said.some((t) => digits && new RegExp(`(?<!\\d)${digits.slice(-4)}(?!\\d)`).test(t))) add('ready', 'yellow', `${r.plate}:${isoOf(1, now)}`, L`Нет отметки «готова» на завтра: ${name(r)}`, 'Механик или менеджер присылает фото и слово «ready» в рабочую группу.', { plate: r.plate, data: { vehicleId: r.id } });
    }
  }
  return out;
}

/* ------------------------------------------------------------ Telegram */

const portalUrl = (e) => {
  if (!config.staff?.url) return null;
  const open = e.chatKey ? `chat:${e.chatKey}` : e.requestId ? `request:${e.requestId}` : '';
  return open ? `${config.staff.url}/?open=${encodeURIComponent(open)}` : `${config.staff.url}/#pult`;
};

/** Кнопки решения из самого события (data.acts, data.own) — те же, что на пульте */
const decisions = (e) => [
  ...(e.data?.acts || []).map((a) => [{ text: a.label, callback_data: `ap:${a.act}:${e.id}:${a.value}` }]),
  ...(e.data?.own && !e.data.ownHint ? [[{ text: '✍️ Своя цифра', callback_data: `ap:own:${e.id}:` }]] : [])
];

/** Отправить событие получателям. Где нужно решение, «Принял» нет: закрыть, не решив, нельзя */
export async function deliver(e, { icon = '🔴', to = null } = {}) {
  const url = portalUrl(e);
  const asks = decisions(e);
  const last = [...(url ? [{ text: 'Открыть', url }] : []), ...(asks.length ? [] : [{ text: '✅ Принял', callback_data: `ap:ok:${e.id}` }])];
  const rows = [...asks, ...(last.length ? [last] : [])];
  const text = `${icon} <b>${escapeHtml(e.title)}</b>${e.text ? `\n${escapeHtml(e.text)}` : ''}${e.data?.reply ? '\n<i>Нажмите кнопку или ответьте на это сообщение своими словами.</i>' : ''}`;
  const sent = [];
  for (const c of to || recipients()) {
    try {
      const m = await sendMessage(c.telegramId, text, { disable_web_page_preview: true, reply_markup: inlineKeyboard(rows) });
      sent.push({ chat: String(c.telegramId), id: m?.message_id || null });
    } catch (err) { console.error(`Autopilot: alert ${e.id} not delivered:`, err.message); }
  }
  if (sent.length) saveSent(e.id, [...(e.tg || []), ...sent]);
  return sent.length;
}

/** Сообщение диспетчеру от другого модуля (скидка, деньги): событие уже открыто. Работает ИИ-диспетчер — уйдёт его решением с основанием */
export const notify = (e, options) => (!telegramEnabled || desk.covers(e) ? Promise.resolve(0) : desk.takes(e) ? desk.ask(e, options) : deliver(e, options));

/* ------------------------------------------------------------ Выдача на сегодня */

const HOW = { delivery: 'доставка', pickup: 'заберёт в офисе' };
/** Что произошло и что взять с собой — по заявке клиента на сегодня */
export function sameDayText(r, row = null) {
  return [
    `Клиент: ${r.client_name || 'имя не назвал'}${r.client_phone ? `, ${r.client_phone}` : ''}`,
    `Техника: ${row ? name(row) : r.model || 'модель не выбрана'}`,
    `Аренда: ${r.date_from} – ${r.date_to}`,
    `Как: ${HOW[r.handover] || 'не сказал'}${r.handover_time ? `, ${r.handover_time}` : ''}`,
    r.estimate_thb ? `Сумма аренды: ${thb(r.estimate_thb)}` : null,
    r.comment ? `Заметка: ${String(r.comment).slice(0, 400)}` : null,
    'С собой: договор, документы на технику, ключи, шлемы по размеру.'
  ].filter(Boolean).join('\n');
}

/** Новые заявки на сегодня: по одному сообщению на каждую, ночью тоже (клиент ждёт утром) */
async function sameDay(now, cars) {
  const out = [];
  for (const r of q().requests.all(new Date(now - DAY_MS).toISOString(), bangkokDay(now))) {
    // Оплату ведёт автопилот: о выдаче напишет, когда бронь встанет, — с чеком и суммой
    if (r.sender === 'staff' || r.sender === 'b2b' || autopilotLeads(r.id) || dealOfRequest(r.id)?.state === 'booked') continue;
    const units = String(r.free_units || '').split(',').map((x) => x.trim()).filter(Boolean);
    const row = units.length === 1 ? cars.find((c) => c.plate === units[0]) : null;
    const e = openEvent({ module: MODULE, kind: 'today', level: 'yellow', key: `today:${r.id}`, title: `Выдача на сегодня: заявка ${r.id}`, text: sameDayText(r, row), requestId: r.id, chatKey: chatForRequest(r)?.chat_key || null });
    if (e.fresh) out.push(e);
  }
  return out;
}

/* ------------------------------------------------------------ Раз в минуту */

let busy = false;
/** Проверка: открыть новое, закрыть прошедшее, отправить красное. Возвращает, что отправлено */
export async function alertsTick(now = Date.now()) {
  if (busy) return null;
  busy = true;
  try {
    const cars = await fleetRows(now);
    const tasks = await tasksNow(now).catch((err) => { console.error('Autopilot: couriers not checked:', err.message); return []; });
    const returns = await returnsNow(now).catch((err) => { console.error('Autopilot: returns not checked:', err.message); return []; });
    const list = await conditions(now, { rows: cars, tasks, returns });
    const kinds = new Map(['clash', 'courier', 'agreed', 'late', 'here', 'call', 'promise', 'trouble', 'noreturn', 'noissue', 'howreturn', 'tax', 'repair', 'service', 'ready'].map((k) => [k, []]));
    const fresh = [];
    for (const c of list) {
      kinds.get(c.kind).push(c.key);
      const e = openEvent({ module: MODULE, ...c });
      if (!e.closed && c.level === 'red' && (e.fresh || !e.tg?.length)) fresh.push({ ...e, level: 'red' });
    }
    // Беду закрывает только человек: через три часа сообщение уходит из окна, а дело может быть не решено
    for (const [kind, keys] of kinds) if (kind !== 'trouble') keepOnly(MODULE, kind, keys);
    const today = await sameDay(now, cars);
    if (!telegramEnabled || !isOn(MODULE)) return { sent: 0, fresh: fresh.length };
    for (const e of today) await deliver(e, { icon: '🛵' });
    // Аварию человек узнаёт сразу, остальное сначала разбирает ИИ-диспетчер (desk.js)
    const send = fresh.filter((e) => e.kind === 'trouble' || (!isNight(now) && !desk.covers(e)));
    // Клиент ждёт ответа — отдельным сообщением: на него отвечают прямо в Telegram. Остальное, если много, — одним
    const asks = send.filter((e) => e.kind === 'promise').slice(0, MAX_ASKS);
    const rest = send.filter((e) => !asks.includes(e));
    for (const e of asks) await deliver(e, { icon: '🙋' });
    if (rest.length > FLOOD) await deliverMany(rest);
    else for (const e of rest) await deliver(e);
    return { sent: send.length + today.length, fresh: fresh.length };
  } finally { busy = false; }
}

async function deliverMany(list) {
  const url = config.staff?.url ? `${config.staff.url}/#pult` : null;
  const text = [`🔴 <b>Нужна ваша помощь: ${list.length}</b>`, ...list.slice(0, 12).map((e) => `• ${escapeHtml(e.title)}`), list.length > 12 ? `… и ещё ${list.length - 12}` : ''].filter(Boolean).join('\n');
  for (const c of recipients()) {
    try {
      const m = await sendMessage(c.telegramId, text, { disable_web_page_preview: true, ...(url ? { reply_markup: inlineKeyboard([[{ text: 'Открыть пульт', url }]]) } : {}) });
      for (const e of list) saveSent(e.id, [...(eventById(e.id)?.tg || []), { chat: String(c.telegramId), id: m?.message_id || null, many: true }]);
    } catch (err) { console.error('Autopilot: alerts not delivered:', err.message); }
  }
}

/* ------------------------------------------------------------ Кнопки в Telegram */

const readSaid = (r) => (r && typeof r === 'object' ? { text: r.text || '', keep: Boolean(r.keep) } : { text: r || '', keep: false });

// «Своя цифра»: ждём от этого человека сообщение с процентом или суммой
const OWN_MS = 30 * MIN;
const ownWait = new Map();
onAction('own', async ({ event, query }) => {
  if (!event || event.doneAt) return 'Уже решено';
  const chat = String(query?.message?.chat?.id || query?.from?.id || '');
  ownWait.set(chat, { id: event.id, until: Date.now() + OWN_MS });
  await sendMessage(chat, `${escapeHtml(event.title)}\nНапишите процент («12 %») или сумму за весь срок («9 500»). «0» – отказать.`).catch(() => null);
  return { text: 'Напишите свою цифру', keep: true };
});

/** Личное сообщение получателя тревог: своя цифра по скидке — после кнопки или ответом на само сообщение. true — разобрали здесь */
export async function alertsTelegram(msg, now = Date.now()) {
  const text = String(msg.text || '').trim();
  const chat = String(msg.chat?.id || '');
  if (!text || text.startsWith('/') || text.length > 600) return false;
  const who = candidates().find((c) => c.telegramId === String(msg.from?.id || ''));
  if (!who) return false;
  const to = msg.reply_to_message?.message_id;
  const asked = to ? liveEvents().find((e) => e.data?.reply && e.tg.some((m) => m.chat === chat && m.id === to)) : null;
  if (asked) {
    const said = readSaid(await runAction(asked.data.own, { event: asked, value: `own:${text}`, who }));
    await sendMessage(chat, escapeHtml(said.keep ? said.text : `✅ ${said.text}`)).catch(() => null);
    return true;
  }
  if (text.length > 60 || !recipients().some((r) => r.id === who.id)) return false;
  const wait = ownWait.get(chat);
  const replied = msg.reply_to_message?.message_id;
  const event = replied ? liveEvents().find((e) => e.data?.own && e.tg.some((m) => m.chat === chat && m.id === replied)) || (wait ? eventById(wait.id) : null)
    : wait && wait.until > now ? eventById(wait.id) : null;
  if (!event || event.doneAt || !event.data?.own) { ownWait.delete(chat); return false; }
  // Ни цифры, ни отказа — человек пишет о другом
  if (!/\d/.test(text) && !/^(?:нет|отказ\p{L}*|no)$/iu.test(text)) { ownWait.delete(chat); return false; }
  const said = readSaid(await runAction(event.data.own, { event, value: `own:${text}`, who }));
  if (!said.keep) ownWait.delete(chat);
  await sendMessage(chat, escapeHtml(said.keep ? said.text : `✅ ${said.text}`)).catch(() => null);
  return true;
}

/** Выполнить решение; ошибка — словами */
export async function runAction(name, { event, value, who, query = null }) {
  const fn = actions.get(name);
  if (!fn) return null;
  try { return await fn({ event, value, who, query }); } catch (err) {
    console.error(`Autopilot: button ${name} failed:`, err.message);
    return { text: 'Не получилось, откройте пульт', keep: true };
  }
}

/** Решение с пульта: только то, что событие предлагает */
export async function decideOnPult(id, { act, value }, staff) {
  const event = eventById(id);
  if (!event) return null;
  const own = event.data?.own === act && String(value).startsWith('own:');
  if (!own && !(event.data?.acts || []).some((a) => a.act === act && String(a.value) === String(value))) return null;
  return readSaid(await runAction(act, { event, value: String(value), who: { name: staff?.name || staff?.email || '', email: staff?.email || null } }));
}

onAction('ok', ({ event, who }) => {
  if (!event) return 'Уже решено';
  if (event.data?.acts && !event.doneAt) return { text: 'Здесь нужно решение: выберите кнопку', keep: true };
  return closeEvent(event.id, { by: who.name, answer: 'принял' }) ? 'Принято' : 'Уже решено';
});

// Диспетчер ответил клиенту своими словами — из Telegram или с пульта: бот переводит и отправляет туда, где клиент писал сам
onAction('answer', async ({ event, value, who }) => {
  if (!event || event.doneAt) return 'Уже решено';
  const text = String(value || '').startsWith('own:') ? String(value).slice(4).trim() : '';
  const chat = event.chatKey ? chatByKey(event.chatKey) : null;
  if (text.length < 2 || !chat) return { text: 'Напишите ответ клиенту', keep: true };
  const { send, clientChannels } = await import('./apTasks.js');
  const to = { type: 'client', chats: [chat.chat_key], phone: chat.phone || null, name: chat.name || '', lang: normalizeLanguage(db.getChatLanguage(chat.chat_key) || 'en') };
  const line = clientChannels(to).find((c) => c.chat === chat.chat_key);
  if (!line || line.state !== 'open') return { text: 'Сейчас не отправить: нет связи с WhatsApp', keep: true };
  await send({ kind: 'note', to, channel: line.id, text, title: event.title, requestId: event.requestId || null }, { name: who.name || 'Диспетчер', email: who.email || null });
  closeEvent(event.id, { by: who.name || who.email || 'пульт', answer: text.slice(0, 200) });
  return event.kind === 'phone_wait' ? 'Отправил клиенту. Если он напишет ещё, спрошу снова' : 'Отправил клиенту. Дальше разговор ведёт бот';
});

// «Возьму сам»: заявка за диспетчером, бот в этом разговоре молчит два часа
onAction('takereq', async ({ event, who }) => {
  if (!event || event.doneAt) return 'Уже решено';
  const staff = { email: who.email || null, name: who.name || 'Диспетчер', role: who.role || 'admin' };
  if (!staff.email) return { text: 'Возьмите заявку в портале', keep: true };
  if (event.requestId && db.getRequest(event.requestId)?.status === 'new') {
    const { takeFromPortal } = await import('./requestWork.js');
    await takeFromPortal(event.requestId, staff);
  }
  if (event.chatKey) holdChat(event.chatKey, staff);
  closeEvent(event.id, { by: staff.name, answer: 'взял сам' });
  return 'Заявка ваша. Бот в этом разговоре молчит два часа';
});

// Договорились о времени (agreements.js): человек сказал, кто едет или что ехать не нужно
const AGREED_SAID = { me: 'везёт сам', comes: 'клиент приедет сам', off: 'уже не нужно' };
onAction('agreed', ({ event, value, who }) => {
  if (!event || event.doneAt) return 'Уже решено';
  const said = AGREED_SAID[value];
  if (!said) return { text: 'Выберите, кто едет', keep: true };
  return closeEvent(event.id, { by: who.name || who.email || 'пульт', answer: said }) ? L`Записал: ${said}` : 'Уже решено';
});

// Бот обещал менеджера, а отвечать уже не на что: клиент больше не ждёт, пока не напишет снова
onAction('noreply', ({ event, who }) => {
  if (!event || event.doneAt) return 'Уже решено';
  if (event.chatKey) markNoReply(event.chatKey, { name: who.name || who.email || '' });
  return closeEvent(event.id, { by: who.name || who.email || 'пульт', answer: 'ответ не нужен' }) ? 'Убрал: ответ не нужен' : 'Уже решено';
});

/** Кнопка под сообщением: слушаем только выбранных получателей */
export async function alertsCallback(query, value) {
  const who = candidates().find((c) => c.telegramId === String(query.from?.id || ''));
  const [action, id, ...rest] = String(value).split(':');
  const event = eventById(id);
  // Вопрос мог прийти не всем получателям тревог, а лично: нажать может тот, кому он пришёл
  const mine = who && (recipients().some((r) => r.id === who.id) || event?.tg.some((m) => m.chat === who.telegramId));
  if (!mine || !actions.has(action)) return answerCallback(query);
  const { text: said, keep } = readSaid(await runAction(action, { event, value: rest.join(':'), who, query }));
  await answerCallback(query, said || 'Готово');
  // Длинный ответ («внесите в …») в кнопку не помещается
  if (event?.data?.reply && said.length > 56 && query.message) await sendMessage(query.message.chat.id, escapeHtml(said)).catch(() => null);
  if (query.message && event && !keep) {
    await tg('editMessageReplyMarkup', { chat_id: query.message.chat.id, message_id: query.message.message_id, reply_markup: { inline_keyboard: [[{ text: `✅ ${said || 'Готово'}`.slice(0, 60), callback_data: `ap:ok:${event.id}` }]] } }).catch(() => null);
  }
  return undefined;
}

/** Решили на пульте: закрыть событие от имени сотрудника */
export function resolveEvent(id, staff, answer = 'решено на пульте') {
  const e = eventById(id);
  if (!e || !closeEvent(e.id, { by: staff?.name || staff?.email || null, answer })) return null;
  logEvent({ module: e.module, kind: 'solved', title: `Решено: ${e.title}`, by: staff?.name || staff?.email || null, chatKey: e.chatKey, requestId: e.requestId, plate: e.plate });
  return eventById(id);
}

export { freeOn, dayText };

export function startAlerts() {
  const tick = () => alertsTick().catch((err) => console.error('Autopilot: alerts failed:', err.message));
  setTimeout(tick, 150000).unref?.();
  setInterval(tick, 60000).unref?.();
}
