/**
 * 🎯 Карточка объекта на пульте (решение владельца 01.01.2027, эскиз утверждён): нажал на самолётик, документ, красную строку,
 * переписку или курьера — тут же факты, что предлагаем, кого спросить и что сделать. Другие экраны открывать не нужно.
 *   GET  /pult/card?v=&d=&o= | ?e= | ?chat= | ?person= | ?task= | ?give=1&v= | ?card=<ключ карточки>  — карточка;
 *   POST /pult/card { ref, ask | act | undo | close }             — спросить, сделать, вернуть, закрыть вопрос;
 *   POST /pult/card { backup }                                    — кого спросить, если ответа нет.
 *
 * Каждое действие сервер собирает заново и проверяет сам: пока карточка была открыта, бронь могли снять или технику занять.
 * Клиенту — только туда, где он писал сам; нажатие диспетчера — его решение, модули автопилота для этого не нужны.
 */

import * as db from './db.js';
import { HttpError, readJson, sendJson } from './http.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { addDaysIso, bangkokDay, digits, DAY_MS } from './util.js';
import { eventById, liveEvents } from './apEvents.js';
import { decideOnPult, resolveEvent, alertsTick } from './apAlerts.js';
import { AHEAD, dayNo, insteadOf, saidLast, swapOf, swapPaid, turnOf } from './pultFacts.js';
import { pultFactsNow, dropPultCache } from './pult.js';
import { dealAt, dealById, dealsOfVehicle } from './deals.js';
import { chatByKey, heldBy, releaseChat } from './botChats.js';
import { isWorkKey } from './waLine.js';
import { bookedReport } from './deliveries.js';
import { roster, clientChannels, send, tasksOfCard, closeTask, setBackup } from './apTasks.js';
import { readReply } from './apPeople.js';
import { scriptOf } from './chatTranslate.js';
import { noReplyNeeded } from './thanksText.js';
import { forClient, forStaff, sameText, withDates } from './pultTexts.js';
import { MEDIA } from './workLeads.js';
import { refsOf } from './analystBookingAnswer.js';
import { dayOffNow } from './daysOff.js';
import { isWorkTime } from './officeNet.js';
import { L, phrasesOf } from './phrase.js';
import { handoverTeam, handoverRequest } from './requestWork.js';
import { cancelAct, moveAct, datesAct, readyAct, repairAct, fixedAct, taxAct, parkingAct, taskOffAct, fetchAct, bringAct, shiftAct, noReplyAct, notClientAct, runAct, undoAct, actsDone } from './pultActs.js';
import { monthHooks } from './apRegistry.js';
import { planOf, lastPlace } from './returnPlan.js';
import { deliveryPrices } from './kb.js';

/** Место в готовом тексте, которое диспетчер должен заполнить: с ним вопрос не уйдёт */
const BLANK = '____';
const boss = (staff) => { if (!isOwnerOrAdmin(staff)) throw new HttpError(403, 'forbidden'); };
const full = (v) => `${v.model} ${v.plate}`;
const rub = (n) => `${new Intl.NumberFormat('ru-RU').format(Math.round(n || 0))} ฿`;
const dm = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', timeZone: 'UTC' });

let Q = null;
const q = () => Q || (Q = {
  last: db.raw.prepare("SELECT who, text, at FROM wp_messages WHERE chat = ? ORDER BY at DESC, n DESC LIMIT 1"),
  talk: db.raw.prepare("SELECT who, text, media, at FROM wp_messages WHERE chat = ? AND (text != '' OR media IS NOT NULL) ORDER BY at DESC, n DESC LIMIT 8"),
  since: db.raw.prepare("SELECT text, media FROM wp_messages WHERE chat = ? AND who = 'them' AND at > COALESCE((SELECT MAX(at) FROM wp_messages WHERE chat = ? AND who = 'we'), '') ORDER BY at DESC LIMIT 20"),
  theirs: db.raw.prepare("SELECT text FROM wp_messages WHERE chat = ? AND who = 'them' AND text != '' ORDER BY at DESC LIMIT 5")
});

/* ------------------------------------------------------------ Слова */

const words = (now) => {
  const today = bangkokDay(now);
  const iso = (o) => new Date(Date.parse(`${today}T00:00:00Z`) + o * DAY_MS).toISOString().slice(0, 10);
  const date = (o) => (o === null || o === undefined ? 'без срока' : dm.format(Date.parse(`${iso(o)}T00:00:00Z`)));
  const day = (o) => ({ '-1': 'вчера', 0: 'сегодня', 1: 'завтра' }[o] || date(o));
  return { today, iso, date, day, span: (a, b) => (b === null ? L`с ${date(a)}` : a === b ? date(a) : `${date(a)} – ${date(b)}`) };
};
const ago = (ms) => { const m = Math.max(1, Math.round(ms / 60000)); return m < 60 ? L`${m} мин` : m < 2880 ? L`${Math.round(m / 60)} ч` : L`${Math.round(m / 1440)} дн.`; };
const cleanName = (s) => { const t = String(s || '').replace(/^[~@\s]+/, '').trim(); return digits(t).length >= 7 || /@/.test(t) ? '' : t; };
/** Как назвать клиента: имя, а без имени — последние цифры номера, по ним он находится в WhatsApp */
const callName = (names, phone) => names.map(cleanName).find(Boolean) || (digits(phone).length >= 7 ? L`Клиент …${digits(phone).slice(-3)}` : 'Клиент без имени');
const WAY = { bot: 'WhatsApp бота', work: 'рабочий телефон', telegram: 'Telegram' };

/* ------------------------------------------------------------ Клиент */

/** Последнее слово в переписке: на номере бота — bot_messages, на рабочем телефоне — его история */
function lastWord(key, now) {
  const c = chatByKey(key);
  const mine = c ? saidLast(c) : null;
  const wp = isWorkKey(key) ? q().last.get(key) : null;
  if (wp && (!mine || wp.at > mine.last_at)) {
    // «Спасибо», «ок» и слова недельной давности ответа не ждут
    const list = wp.who === 'them' && now - Date.parse(wp.at) < WAIT_MS ? q().since.all(key, key) : [];
    const wait = list.some((m) => m.media || !noReplyNeeded(m.text)) ? 'client' : 'us';
    return { client: wp.who === 'them', at: Date.parse(wp.at), text: wp.text || '', wait };
  }
  return mine ? { client: mine.last_who === 'client', at: Date.parse(mine.last_at), text: mine.last_text || '', wait: turnOf(c, now).wait } : null;
}
const WAIT_MS = 3 * DAY_MS;
const TALK_LANGS = new Set(['ru', 'en', 'th', 'zh']);
/** Язык клиента: выбран в переписке, виден по словам на рабочем телефоне, иначе по стране номера */
function clientLang(keys, phone) {
  for (const k of keys) {
    const l = db.getChatLanguage(k);
    if (TALK_LANGS.has(l)) return l;
    if (!isWorkKey(k)) continue;
    const s = q().theirs.all(k).map((m) => scriptOf(m.text)).find(Boolean);
    if (s) return s === 'latin' ? 'en' : TALK_LANGS.has(s) ? s : 'en';
  }
  return /^(?:\+?7|8)\d{10}$/.test(String(phone || '').replace(/[^\d+]/g, '')) ? 'ru' : 'en';
}

const sameClient = (a, b) => {
  const tail = (x) => digits(x?.phone).slice(-9);
  if (tail(a).length >= 7 && tail(b).length >= 7) return tail(a) === tail(b);
  return !a?.name || !b?.name || String(a.name).trim().toLowerCase() === String(b.name).trim().toLowerCase();
};
/**
 * Карточка сделки этого отрезка. Две брони могут стоять на одни дни, поэтому «идёт в этот день» мало: сначала та же запись
 * (портал или отчёт группы), потом тот же первый день и тот же клиент. Не нашли точно — действий с бронью не предлагаем.
 */
function dealOf(env, r, s) {
  const kind = s.k === 'b' ? 'booking' : 'rent';
  const list = env.dealsOf(r.id).filter((c) => c.kind === kind && !['cancelled', 'issued', 'moved'].includes(c.state));
  const has = (c) => { const d = dealById(c.id, env.now); return d && refsOf(d).some((x) => `${x.src}:${x.ref}` === s.ref); };
  const exact = s.ref ? list.find(has) : null;
  if (exact) return exact;
  const near = list.filter((c) => String(c.from || '').slice(0, 10) === env.w.iso(s.a) && sameClient(c.client, s.client));
  if (near.length === 1) return near[0];
  if (kind === 'booking') return null;
  const at = dealAt(r.id, 'rent', s.a > 0 ? `${env.w.iso(s.a)}T12:00:00+07:00` : new Date(env.now).toISOString(), env.now);
  return at ? list.find((c) => c.id === at.id) || null : null;
}

/** Клиент отрезка аренды или брони: кто, дни, деньги, как забронировал, где с ним говорить */
function party(env, r, s) {
  const brief = dealOf(env, r, s);
  const link = brief ? { id: brief.id, num: brief.num } : null;
  const card = link ? dealById(link.id, env.now) : null;
  const m = s.k === 'b' ? env.moves.find((x) => x.kind === 'booking' && x.plate === r.plate && (link && x.dealId ? x.dealId === link.id : x.from === s.a && (!x.name || !s.client?.name || x.name === s.client.name))) || null : null;
  const phone = s.client?.phone || card?.client?.phone || '';
  const chat = m?.chat || env.talk.chatOfPhone(phone)?.chat_key || null;
  const request = m?.requestId ? db.getRequest(m.requestId) : (chat && env.talk.byChat.get(chat)) || null;
  const channels = clientChannels({ chats: [chat], phone });
  const keys = channels.map((c) => c.chat);
  const last = keys.map((k) => lastWord(k, env.now)).filter(Boolean).sort((a, b) => b.at - a.at)[0] || null;
  const p0 = card?.parts?.[card.parts.length - 1] || null;
  const by = cleanName(p0?.by);
  const sw = swapOf(env.rows, r, s);
  const paid = m?.paid || Math.max(0, (brief?.money?.in || 0) - (brief?.money?.out || 0)) || swapPaid(sw, env.now);
  return {
    swap: sw && { car: full(sw.row), same: sw.same },
    name: callName([s.client?.name, card?.client?.name, request?.client_name, chat && chatByKey(chat)?.name], phone), phone, a: s.a, b: s.b, k: s.k, dates: env.w.span(s.a, s.b), card, dealId: link?.id || null, num: link?.num || null,
    request, channels, keys, lang: clientLang(keys, phone), last, paid, receipt: Boolean(m?.receipt), confirmed: Boolean(m?.confirmed), extras: brief?.extras || null, by, docId: card?.docId || null,
    how: p0 ? [p0.src === 'group' ? 'отчёт в группе' : 'внесли в портале', by, p0.start ? env.w.date(dayNo(new Date(p0.start).toISOString(), env.now)) : ''].filter(Boolean).join(', ') : request ? L`заявка ${request.id}` : ''
  };
}
const moneyWord = (p) => (p.swap ? (p.swap.same ? L`оплачено вместе с арендой ${p.swap.car}` : L`продолжает аренду ${p.swap.car}`) : p.paid ? (p.k === 'b' ? L`предоплата ${rub(p.paid)}` : L`заплатил ${rub(p.paid)}`) : p.receipt ? 'чек прислал' : p.k === 'b' ? 'без предоплаты' : 'оплата не записана');
const wayWord = (p) => (p.channels.length ? p.channels.map((c) => WAY[c.id]).join(', ') : 'нам не писал');
const talkWord = (p, now) => (!p.last ? 'переписки нет' : p.last.wait === 'client' ? L`клиент ждёт ответа ${ago(now - p.last.at)}` : p.last.client ? L`клиент написал ${ago(now - p.last.at)} назад` : L`ответили ${ago(now - p.last.at)} назад, молчит`);
const partyView = (p, now) => ({
  name: p.name, state: p.k === 'r' ? 'аренда' : 'бронь', dates: p.dates, paid: moneyWord(p), tone: p.paid || p.receipt || p.swap || p.k === 'r' ? 'ok' : 'bad', how: p.how, way: wayWord(p),
  last: p.last?.text ? { text: p.last.text.slice(0, 240), client: p.last.client, ago: ago(now - p.last.at) } : null, chat: p.keys[0] || null, deal: p.dealId, request: p.request?.id || null, lang: p.lang
});

/* ------------------------------------------------------------ Кого спросить */

const ORDER = ['work', 'bot', 'telegram', 'group'];
const best = (channels) => ORDER.map((id) => channels.find((c) => c.id === id && c.state === 'open')).find(Boolean)?.id || null;
const MECH = ['service', 'manager', 'courier', 'owner', 'admin'];
const ROAD = ['courier', 'manager', 'service', 'owner', 'admin'];
const DESK = ['manager', 'owner', 'admin', 'service', 'courier'];

/**
 * Список адресатов: клиенты, потом сотрудники (сначала те, кого это касается), потом вся группа. Тексты готовы сразу:
 * по-русски для диспетчера и на языке адресата. clients — [[party, [ключи вопросов], переменные]]
 */
function askList(env, { clients = [], staff = [], vars = {}, order = DESK, first = [], group = true }) {
  const out = clients.map(([p, keys, v], i) => ({
    id: `client:${i}`, type: 'client', name: p.name, sub: 'клиент', lang: p.lang, channels: p.channels.map((c) => ({ id: c.id, state: c.state })), best: best(p.channels),
    texts: keys.map((k) => forClient(k, v, p.lang, env.today)), to: { type: 'client', chats: p.keys, phone: p.phone, name: p.name, lang: p.lang }, request: p.request?.id || null
  }));
  const couriers = new Map(env.view.couriers.people.map((c) => [c.id, c]));
  const rank = (p) => (first.includes(p.name) ? -1 : (order.indexOf(p.roleId) + 1 || 9) + (couriers.get(p.staffId)?.shift ? 0 : 0.5));
  const people = env.people.filter((p) => p.key !== env.me).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  for (const p of people) {
    const c = couriers.get(p.staffId);
    out.push({
      id: `person:${p.key}`, type: 'person', name: p.name, sub: [p.role, c ? (c.off ? 'сегодня выходной' : c.shift ? 'на смене' : 'сегодня не писал') : ''].filter(Boolean).join(', '), lang: p.lang,
      channels: p.channels.map((x) => ({ id: x.id, state: x.state })), best: best(p.channels), texts: staff.map((k) => forStaff(k, vars, p.lang, env.today)), mine: first.includes(p.name), to: { type: 'person', key: p.key }
    });
  }
  if (group) out.push({ id: 'group', type: 'group', name: 'Вся рабочая группа', sub: 'если касается всех', lang: 'group', channels: [{ id: 'group', state: env.people[0]?.channels.find((c) => c.id === 'group')?.state || 'off' }], best: 'group',
    texts: staff.map((k) => forStaff(k, vars, 'group', env.today)), to: { type: 'group' } });
  return out;
}

/** Ответы на вопросы этой карточки: что сказал человек. Последний ответ решает */
const answerOf = (asked, test) => asked.filter((t) => t.answer && test(t)).pop() || null;
const saidNo = (t) => Boolean(t) && (t.state === 'no' || readReply(t.answer.text) === 'no');

const toClientOf = (env) => (p, key, vars, more = null) => {
  const open = best(p.channels);
  if (!open) return null;
  const one = (v) => { const t = forClient(key, { ...vars, ...v }, p.lang, env.today); return { ru: t.ru, en: t.en, th: t.th, out: t.out }; };
  return { name: p.name, way: WAY[open], channel: open, lang: p.lang, party: p, ...one({}), ...(more ? { by: more.by, map: Object.fromEntries(more.map.map(([k, v]) => [k, one(v)])) } : {}) };
};

const form = (label, kind, prefill, more = {}) => ({ id: `form:${kind}`, label, form: { kind, prefill }, ...more });
const point = (label, to, key) => ({ id: `ask:${to}:${key}`, label, focus: { to, key } });
/** Кнопка «Назначить курьера»: выбирает человека на смене и готовый текст задания */
const assign = (list, key, label = 'Назначить курьера') => {
  const free = list.find((t) => t.type === 'person' && /на смене/.test(t.sub)) || list.find((t) => t.type === 'group');
  return free ? point(label, free.id, key) : null;
};

/* ------------------------------------------------------------ Техника */

const MODE = { in: 'возврат', out: 'выдача', late: 'опоздание', noreturn: 'возврат не записан', noissue: 'выдача не записана', clash: 'два клиента на одни дни', doc: 'налог и ОСАГО', svc: 'ремонт и ТО', park: '' };
const STATE = { fix: 'в сервисе', ask: 'проверить, где стоит', book: 'у нас, скоро выдача', free: 'у нас, свободна', rent: 'у клиента' };

function modeOf(r, d) {
  if (d && d !== 'park' && d in MODE) return d;
  if (r.clash.some((c) => c.second.a <= AHEAD)) return 'clash';
  if (r.group === 'ask') return r.segs.some((s) => s.k === 'r' && s.b !== null && s.b < 0) ? 'noreturn' : 'noissue';
  if (r.group === 'fix') return 'svc';
  if (r.group === 'book') return 'out';
  if (r.group === 'rent') return 'in';
  return 'park';
}

function vehicleCard(env, r, { d, o = null, event = null }) {
  const { w } = env;
  // Красный самолётик: на эти дни технику ждут двое — сразу оба клиента, а не одна выдача
  const mode = d === 'out' && !event && r.clash.some((c) => c.second.a === o) ? 'clash' : modeOf(r, d);
  const bike = r.type !== 'car';
  const car = full(r);
  const key = `v:${r.id}`;
  const asked = tasksOfCard(key, env.now);
  const facts = [], acts = [];
  let clients = [], advice = '', ask = [];
  const add = (label, value, tone = '') => { if (value) facts.push([label, value, tone]); };
  const act = (...list) => { for (const a of list) if (a) acts.push(a); };
  const nextAfter = (from) => r.segs.filter((s) => s.k === 'b' && s.a >= from).sort((x, y) => x.a - y.a)[0] || null;
  const taxLine = () => { if (r.tax && r.tax.days <= 30) add('Налог и ОСАГО', r.tax.days < 0 ? L`истекли ${w.date(r.tax.days)}` : L`до ${w.date(r.tax.days)}`, r.tax.days < 0 ? 'bad' : 'warn'); };
  // Выдача — что сюда везут (доставка, замена на эту технику); возврат — что отсюда забирают
  const bring = mode === 'out' || mode === 'noissue';
  const tasks = env.view.couriers.tasks.filter((t) => (bring ? (t.task === 'deliver' && t.plate === r.plate && (o === null || t.day === o)) || (t.task === 'change' && t.plateTo === r.plate)
    : t.task !== 'deliver' && (t.plate === r.plate || t.plateTo === r.plate)));
  const taken = asked.filter((t) => t.kind === 'task' && ['taken', 'answered'].includes(t.state)).pop();
  // «Везу сам»: в группе никто не отозвался, а с рабочего телефона уже написали клиенту или переслали курьеру
  const ride = tasks.find((t) => t.hand)?.hand;
  const road = taken ? [L`${taken.answer?.by || taken.name}, подтверждено`, 'ok'] : ride ? [ride.how === 'sent' ? L`${ride.by}, поручили с рабочего телефона` : ride.how === 'driver' ? 'водитель едет, клиенту написали' : L`${ride.by}: везёт сам(а), клиенту написали`, 'ok'] : tasks.length && tasks[0].task === 'deliver' ? [tasks[0].who.length ? L`${tasks[0].who.join(', ')}, отмечен в отчёте о брони` : 'никто не назначен', tasks[0].who.length ? '' : 'bad']
    : tasks.length ? [tasks[0].who.length ? L`${tasks[0].who.join(', ')}, задание в группе` : 'задание в группе, никто не назначен', tasks[0].who.length ? '' : 'bad'] : null;
  const taskPlace = tasks[0] ? [tasks[0].now ? 'сейчас' : tasks[0].time, tasks[0].location].filter(Boolean).join(', ') : '';
  const places = (p) => [p?.request?.handover_time || p?.extras?.time, p?.request?.client_stay || p?.extras?.address].filter(Boolean).join(', ');

  if (mode === 'clash') {
    const { first, second } = (o !== null && r.clash.find((c) => c.second.a === o)) || r.clash.slice().sort((x, y) => x.second.a - y.second.a)[0] || {};
    if (!second) return vehicleCard(env, r, { d: modeOf({ ...r, clash: [] }, null), event });
    const A = party(env, r, first), B = party(env, r, second);
    clients = [A, B];
    add('Совпали дни', w.span(Math.max(first.a, second.a), first.b === null ? second.b : second.b === null ? first.b : Math.min(first.b, second.b)), 'bad');
    const altOf = (s) => (s.b === null ? [] : insteadOf(env.rows, r, Math.max(0, s.a), s.b));
    const altB = altOf(second), altA = first.k === 'b' ? altOf(first) : [];
    add('Свободна такая же', [...new Set([...altB, ...altA].filter((x) => x.same).map(full))].join(', ') || 'нет', altB.some((x) => x.same) ? 'ok' : 'warn');
    // Приоритет — у брони с оплатой; кто ответил «не нужна» — того и снимаем
    const no = [A, B].find((p) => p.k === 'b' && saidNo(answerOf(asked, (t) => t.target === 'client' && t.name === p.name)));
    const yes = [A, B].find((p) => p.k === 'b' && !no && (() => { const t = answerOf(asked, (x) => x.target === 'client' && x.name === p.name); return t && readReply(t.answer.text) === 'ok'; })());
    const unpaid = [A, B].filter((p) => p.k === 'b' && !p.paid && !p.receipt && !p.swap);
    // Один из них уже катается (замена посреди аренды): ему нужна техника только на совпавшие дни, бронь не снимаем
    const going = [A, B].find((p) => p.swap);
    const lap = [Math.max(first.a, second.a), first.b === null ? second.b : second.b === null ? first.b : Math.min(first.b, second.b)];
    const gap = going && lap[1] !== null ? insteadOf(env.rows, r, Math.max(0, lap[0]), lap[1])[0] : null;
    const weak = no || (unpaid.length === 1 && unpaid[0]) || (A.k === 'r' ? B : null);
    const alt = weak === A ? altA : altB;
    const other = weak === A ? B : A;
    if (no) advice = L`${no.name}: бронь не нужна, так и ответили. Снимите её.`;
    else if (weak && alt[0]?.same) advice = L`Перенести бронь (${weak.name}) на ${full(alt[0])}: модель та же, все дни свободна.`;
    else if (weak && !weak.paid && weak.k === 'b') advice = L`У брони (${weak.name}) предоплаты нет, ${other.swap ? 'второй клиент уже катается' : other.k === 'r' ? 'у второго клиента техника уже в аренде' : 'у второго клиента предоплата есть'}. ${alt.length ? L`Предложить ${full(alt[0])} или снять бронь.` : 'Такой же свободной нет: спросить и снять бронь.'}`;
    else if (weak) advice = alt.length ? L`${other.name} на технике, а у брони (${weak.name}) предоплата. Такой же свободной нет, ближе всего ${full(alt[0])}: спросите клиента.` : L`Свободной замены нет. Спросите, вернёт ли ${other.name} раньше.`;
    else if (going) advice = L`${going.name} уже катается, ${going.swap.same ? 'всё оплачено' : 'это продолжение аренды'}: бронь не снимаем. ${gap ? L`На ${w.span(...lap)} можно дать ${full(gap)}, или договоритесь со вторым клиентом.` : 'Свободной замены на эти дни нет, договоритесь со вторым клиентом.'}`;
    else if (yes) advice = L`${yes.name}: бронь нужна. ${altB.length ? L`Переносите вторую на ${full(altB[0])}.` : 'Свободной замены нет, решайте со вторым клиентом.'}`;
    else advice = unpaid.length === 2 ? 'Предоплаты нет у обоих. Спросите каждого, кому техника ещё нужна.' : 'Предоплата есть у обоих: одному нужна замена.';
    // Кто уже катается — тому замена только на совпавшие дни, и бронь у него не спрашивают
    const other1 = (p) => { const x = p.swap ? gap : (p === A ? altA : altB)[0]; return x && (p.swap || !x.same) ? full(x) : null; };
    ask = askList(env, {
      clients: [A, B].map((p) => [p, p.k === 'r' ? ['extend', 'when_return'] : [...(other1(p) ? ['other_model'] : []), ...(p.swap ? ['when_take'] : p.paid ? ['will_take', 'when_take'] : ['will_take', 'prepay', 'when_take'])], { car, o: p.k === 'r' ? p.b : p.swap ? lap[0] : p.a, to: other1(p) || '' }]),
      staff: ['who_booked', 'said_when', 'where'], vars: { car, name: (weak || B).name, o: (weak || B).a }, first: [A.by, B.by].filter(Boolean)
    });
    const moves = [moveAct(env, r, B, altB), first.k === 'b' ? moveAct(env, r, A, altA) : null].filter(Boolean);
    const drops = [B, A].filter((p) => p.k === 'b' && p.dealId && !p.swap).map((p) => cancelAct(env, r, p, { clash: true }));
    const mine = (p, list) => list.find((x) => p && x.id.endsWith(`:${p.dealId}`));
    const main = no ? mine(no, drops) : mine(weak || (yes ? [A, B].find((p) => p !== yes) : null), moves);
    if (main) main.tone = 'go';
    act(main, ...moves.filter((x) => x !== main), ...drops.filter((x) => x !== main), ...[B, A].filter((p) => p.k === 'b' && p.dealId).map((p) => { const x = datesAct(env, r, p); return x && { ...x, label: L`Поменять даты: ${p.name}` }; }));
  } else if (['in', 'late', 'noreturn'].includes(mode)) {
    const late = mode !== 'in';
    const s = r.segs.find((x) => x.k !== 's' && (o !== null ? x.b === o : late ? x.b !== null && x.b < 0 && x.k === 'r' : x.k === 'r' && x.a <= 0)) || r.segs.find((x) => x.k === 'r') || r.segs.find((x) => x.k === 'b');
    if (!s) return vehicleCard(env, r, { d: 'park', event });
    const p = party(env, r, s);
    clients = [p];
    // Помесячный клиент: срок — день следующей оплаты (monthPay.js)
    const month = s.k === 'r' ? monthHooks.of(r.plate, env.now) : null;
    add(month ? (late ? 'Оплата была' : 'Следующая оплата') : late ? 'Срок был' : 'Возврат', `${w.day(s.b)}${!late && s.b !== null && taskPlace ? `, ${taskPlace}` : ''}`, late ? 'bad' : '');
    // Как вернёт: сказал клиент или решил диспетчер (returnPlan.js); нет — задание из группы или договор
    const day = s.b === null ? null : addDaysIso(env.today, s.b), plan = day && !month ? planOf(r.plate, day) : null;
    const own = plan?.state === 'office' ? [L`привезёт сам${plan.time ? `, ${plan.time}` : ''}`, 'ok'] : plan?.state === 'pickup' ? [L`забираем: ${[plan.time || 'время не сказал', plan.place].filter(Boolean).join(', ')}`, plan.time ? 'ok' : 'warn']
      : plan?.state === 'where' ? ['просит забрать, время или место не назвал', 'warn'] : plan?.state === 'asked' && !tasks.length ? ['бот спросил, ответа пока нет', 'warn'] : null;
    if (!late && own) add('Как вернёт', own[0], own[1]);
    if (plan?.state !== 'office') add('Кто забирает', road?.[0] || (late ? '' : plan?.state === 'pickup' ? 'никто не назначен' : 'никто не назначен: привезёт сам или нужен курьер'), road?.[1] || 'warn');
    add('Переписка', talkWord(p, env.now), p.last?.wait === 'client' ? 'bad' : '');
    const n = nextAfter(s.b ?? 0);
    add('Следующая выдача', n ? `${w.day(n.a)}${n.client ? `, ${callName([n.client.name], n.client.phone)}` : ''}` : 'броней впереди нет', n && n.a - Math.max(0, s.b ?? 0) <= 1 ? 'warn' : 'ok');
    taxLine();
    ask = askList(env, { clients: [[p, month ? ['extend', 'when_return'] : late ? ['late'] : plan?.state === 'pickup' || plan?.state === 'office' ? ['when_return', 'extend'] : ['how_return', 'when_return', 'extend'], { car, o: s.b }]], staff: late ? ['returned', 'collect', 'where'] : ['collect', 'said_when', 'returned'], order: ROAD,
      vars: { car, name: p.name, o: late ? 0 : s.b, at: taskPlace ? `, ${taskPlace}` : '' } });
    const t = answerOf(asked, (x) => x.target === 'client');
    advice = t ? 'Клиент ответил: назначьте, кто заберёт, или продлите аренду.' : month ? 'Помесячный клиент. Спросите, продлевает ли он: оплатит – менеджер напишет в группу, и аренда продлится сама.' : late ? (n && n.a <= 1 ? 'Технику ждёт следующий клиент. Спросите, когда вернёт, и готовьте замену.' : 'Спросите клиента, когда вернёт. Если технику уже сдали, запишите возврат.')
      : road?.[1] === 'bad' ? 'Курьера на забор нет. Назначьте того, кто на смене.' : road ? 'Забор назначен, делать ничего не нужно.' : s.b <= 1 ? 'Спросите клиента, во сколько и где вернёт, потом назначьте курьера.' : 'Время есть. Можно заранее спросить, продлит ли.';
    const free = s.b === null || !n || n.a > (s.b ?? 0);
    const near = day && !month && !late && s.b <= 3;
    const fetch = near ? fetchAct(r, day, { time: plan?.time || '', place: plan?.place || tasks[0]?.location || lastPlace(r.plate, env.now), fee: plan?.fee ?? (tasks.length ? 0 : deliveryPrices().day), again: plan?.state === 'pickup' }) : null;
    if (fetch && !tasks.length && plan?.state !== 'office') fetch.tone = 'go';
    act(form('Записать возврат', 'return', { vehicleId: r.id }, { tone: late ? 'go' : '' }), fetch, near && plan?.state !== 'office' ? bringAct(r, day) : null, assign(ask, 'collect'), free ? form('Продлить аренду', 'extend', { vehicleId: r.id }) : null, form('Заменить технику', 'swap', { vehicleId: r.id }), ...tasks.map(taskOffAct));
  } else if (mode === 'out' || mode === 'noissue') {
    const s = r.segs.find((x) => x.k === 'b' && (o !== null ? x.a === o : mode === 'noissue' ? x.a < 0 : x.a >= 0));
    if (!s) return vehicleCard(env, r, { d: 'park', event });
    const p = party(env, r, s);
    clients = [p];
    const slot = env.board.pickups.find((c) => c.plate === r.plate) || null;
    // В заявке и форме брони места нет — оно в отчёте группы о брони
    const rep = bookedReport(r.plate, addDaysIso(env.today, s.a));
    const how = p.request?.handover || p.extras?.handover || (tasks.some((t) => t.task === 'deliver') || rep?.delivery ? 'delivery' : rep?.delivery === false ? 'pickup' : '');
    const where = places(p) || (how === 'delivery' ? taskPlace || (rep?.now ? '' : rep?.time) || '' : '');
    add(mode === 'noissue' ? 'Выдача была' : 'Выдача', [w.day(s.a), p.request?.handover_time || p.extras?.time || (rep?.now && s.a !== 0 ? '' : rep?.time) || ''].filter(Boolean).join(', '), mode === 'noissue' ? 'bad' : '');
    add('Как получит', how === 'delivery' ? L`доставка${where ? `: ${where}` : ''}` : how === 'pickup' ? 'заберёт в офисе' : 'не сказал', how ? '' : 'warn');
    if (how === 'delivery' || road) add('Кто везёт', road?.[0] || 'никто не назначен', road?.[1] ?? 'bad');
    add('Клиент подтвердил', p.confirmed ? 'да' : 'ещё нет', p.confirmed ? 'ok' : 'warn');
    add('Переписка', talkWord(p, env.now), p.last?.wait === 'client' ? 'bad' : '');
    const busy = r.segs.find((x) => x.k === 'r' && x.a <= 0 && (x.b === null || x.b >= 0));
    const ready = Boolean(slot?.ready);
    add('Техника', r.group === 'fix' ? L`в сервисе${r.repairUntil === null ? '' : L` до ${w.date(r.repairUntil)}`}` : busy ? L`у другого клиента до ${w.date(busy.b)}` : s.a === 0 ? (ready ? 'готова' : 'у нас, отметки «готова» нет') : 'у нас', r.group === 'fix' ? 'bad' : ready ? 'ok' : busy || s.a === 0 ? 'warn' : '');
    const doc = env.view.contracts?.flatMap((x) => x.items).find((c) => c.plate === r.plate);
    if (doc) add('Договор', doc.docId ? doc.num || 'есть' : 'ещё нет', doc.docId ? 'ok' : 'warn');
    taxLine();
    const at = where ? `, ${where}` : '';
    // Доставку никто не взял: первым стоит вопрос, который это решает
    const alone = how === 'delivery' && (!road || road[1] === 'bad');
    ask = askList(env, { clients: [[p, mode === 'noissue' ? ['got_it'] : p.paid || p.receipt ? ['when_take', 'will_take'] : ['will_take', 'when_take', 'prepay'], { car, o: s.a }]], staff: mode === 'noissue' ? ['issued', 'where'] : alone ? ['deliver', 'ready', 'said_when'] : ['ready', 'deliver', 'said_when'], order: how === 'delivery' ? ROAD : MECH,
      vars: { car, name: p.name, o: s.a, at } });
    const t = answerOf(asked, (x) => x.target === 'client');
    const alt = s.b === null ? [] : insteadOf(env.rows, r, Math.max(0, s.a), s.b);
    const here = event?.kind === 'here' || slot?.say === 'here';
    advice = here ? 'Клиент уже в офисе. Позовите того, кто рядом, и начните выдачу.' : saidNo(t) ? 'Клиент ответил, что техника не нужна. Снимите бронь.' : mode === 'noissue' ? 'Узнайте, выдали ли технику: запишите выдачу или снимите бронь.'
      : r.group === 'fix' ? (alt.length ? L`Техника в сервисе. Можно перенести бронь на ${full(alt[0])}.` : 'Техника в сервисе, замены нет. Спросите механика, когда будет готова.')
        : alone ? 'Назначьте курьера на доставку.' : !p.confirmed && !t ? 'Спросите клиента, во сколько и где получит.' : s.a === 0 && !ready && !busy ? 'Спросите механика, готова ли техника.' : 'Всё в порядке, делать ничего не нужно.';
    if (here) { const list = askList(env, { staff: ['here'], vars: { name: p.name } }); for (const x of ask) { const y = list.find((z) => z.id === x.id); if (y) x.texts = [...y.texts, ...x.texts]; } }
    const drop = p.dealId && !p.swap ? cancelAct(env, r, p) : null;
    if (drop && saidNo(t)) drop.tone = 'go';
    act(here ? assign(ask, 'here', 'Позвать сотрудника') : null, form(mode === 'noissue' ? 'Записать выдачу' : 'Начать выдачу', 'issue', { vehicleId: r.id }, { tone: here || mode === 'noissue' ? 'go' : '' }), s.a === 0 && mode === 'out' ? readyAct(r, ready) : null,
      how === 'pickup' ? null : assign(ask, 'deliver'), p.dealId ? datesAct(env, r, p) : null, p.dealId ? moveAct(env, r, p, r.group === 'fix' || busy ? alt : alt.filter((x) => x.same)) : null, drop, ...tasks.map(taskOffAct));
  } else if (mode === 'doc') {
    const days = r.tax?.days ?? null;
    add('Налог и ОСАГО', days === null ? 'срок не записан' : days < 0 ? L`истекли ${w.date(days)}` : L`до ${w.date(days)}, осталось дней: ${days}`, days === null || days < 0 ? 'bad' : 'warn');
    if (r.casco) add('КАСКО', L`до ${w.date(r.casco.days)}`, r.casco.days < 0 ? 'bad' : '');
    add('Сейчас', STATE[r.group]);
    const n = nextAfter(0);
    add('Ближайшая выдача', n ? w.day(n.a) : 'броней впереди нет', n && days !== null && days < n.a ? 'warn' : '');
    ask = askList(env, { staff: ['tax_paid', 'tax_do'], order: MECH, vars: { car, o: days ?? 0 } });
    const t = answerOf(asked, () => true);
    advice = t && t.state !== 'no' ? 'Ответ есть: если оплатили, запишите новый срок.' : days !== null && days < 0 ? 'Спросите механика, оплачено ли. Если нет, до оплаты лучше не выдавать.' : 'Спросите, кто займётся продлением, или поставьте задание.';
    act(taxAct(env, r), assign(ask, 'tax_do', 'Поставить задание'), r.group === 'free' || r.group === 'book' ? { ...repairAct(env, r, { label: 'Пока не выдавать', note: 'road tax renewal', days: 7 }), id: 'hold' } : null);
  } else if (mode === 'svc') {
    add('Сейчас', STATE[r.group]);
    if (r.group === 'fix') add('Обещали', r.repairUntil === null ? 'срок не указан' : w.day(r.repairUntil), r.repairLate || r.repairUntil === null ? 'bad' : '');
    if (r.care) add('ТО', r.care.kmLeft !== null && r.care.kmLeft !== undefined ? (r.care.kmLeft <= 0 ? L`просрочено на ${new Intl.NumberFormat('ru-RU').format(-r.care.kmLeft)} км` : L`через ${new Intl.NumberFormat('ru-RU').format(r.care.kmLeft)} км`) : r.care.daysLeft !== null && r.care.daysLeft !== undefined ? (r.care.daysLeft <= 0 ? L`просрочено на дней: ${-r.care.daysLeft}` : L`через дней: ${r.care.daysLeft}`) : '', r.care.level === 'due' ? 'bad' : 'warn');
    const n = nextAfter(0);
    add('Ближайшая выдача', n ? `${w.day(n.a)}${n.client ? `, ${callName([n.client.name], n.client.phone)}` : ''}` : 'броней впереди нет', n && (r.repairUntil === null || n.a <= r.repairUntil) && r.group === 'fix' ? 'bad' : '');
    taxLine();
    ask = askList(env, { staff: r.group === 'fix' ? ['repair', 'where'] : ['service', 'where'], order: MECH, vars: { car, o: r.repairUntil ?? 0 } });
    const t = answerOf(asked, () => true);
    advice = t ? 'Ответ есть: запишите новый срок или отметьте, что техника на ходу.' : n && r.group === 'fix' && (r.repairUntil === null || n.a <= r.repairUntil) ? 'Технику ждёт клиент. Спросите механика, успеет ли, и готовьте замену.' : r.repairLate ? 'Обещанный день прошёл. Спросите механика, что с ремонтом.' : 'Спросите механика о сроке.';
    if (r.group === 'fix') act(fixedAct(r), { ...repairAct(env, r, { label: 'Новый срок ремонта' }), id: 'until' });
    else if (r.group !== 'rent') act(repairAct(env, r, { label: 'Поставить на ТО', note: 'service', days: 1 }));
    const b = r.segs.find((x) => x.k === 'b' && x.a >= 0);
    if (b) { const p = party(env, r, b); const alt = b.b === null ? [] : insteadOf(env.rows, r, b.a, b.b); if (p.dealId) act(moveAct(env, r, p, alt)); }
  }
  if (mode === 'park' || (!facts.length && !clients.length)) {
    add('Сейчас', STATE[r.group]);
    const n = nextAfter(0);
    add('Ближайшая выдача', n ? `${w.day(n.a)}${n.client ? `, ${callName([n.client.name], n.client.phone)}` : ''}` : 'броней впереди нет');
    taxLine();
    ask = askList(env, { staff: ['where', ...(bike ? ['topbox'] : []), 'ready'], order: MECH, vars: { car, o: 0 } });
    advice = 'Срочного нет.';
    act(form('Забронировать', 'booking', { vehicleId: r.id }, { tone: 'go' }), form('Выдать', 'issue', { vehicleId: r.id }), repairAct(env, r));
  }
  act(parkingAct(r));
  return { key, kind: mode, title: car, sub: MODE[mode] || STATE[r.group], photo: env.photoOf(r.model, r.plate) || null, plate: r.plate, vehicleId: r.id, clients, facts, advice, ask, acts, asked, open: { vehicle: r.plate } };
}

/* ------------------------------------------------------------ Переписка */

const LEAD = { wait: 'ждёт ответа', promised: 'обещали и не вернулись', priced: 'получил цену и пропал' };
const CURRENCY = { THB: '฿', USD: '$', USDT: 'USDT', EUR: '€', RUB: '₽' };
/** Клиент с рабочего телефона, которого не довели (workLeads.js): факты, готовые тексты, что предлагаем */
function leadPart(env, lead) {
  const o = lead?.offer || null;
  const ahead = Boolean(o) && o.from !== null;
  const car = o?.models.length === 1 ? o.models[0] : '';
  const facts = [];
  if (o?.models.length) facts.push(['Предложили', o.models.join(', '), '']);
  if (o && o.from !== null) facts.push(['Даты', env.w.span(o.from, o.to), '']);
  if (o) facts.push(['Цена', [o.more ? L`от ${`${new Intl.NumberFormat('ru-RU').format(o.sum)} ${CURRENCY[o.cur]}`}` : `${new Intl.NumberFormat('ru-RU').format(o.sum)} ${CURRENCY[o.cur]}`, L`назвали ${ago(env.now - o.at)} назад`].join(', '), '']);
  if (o?.free !== null && o?.free !== undefined) facts.push(['Свободно на эти даты', o.free ? String(o.free) : 'нет', o.free ? 'ok' : 'bad']);
  const need = car && ahead && o.free ? 'still_free' : car && ahead && o.free === 0 ? 'gone_now' : car ? 'still' : 'still_any';
  // «Уже занята» — только тому, кто пропал после цены: остальным эту технику могли придержать на словах
  const more = ahead && o.free ? [need] : [];
  const keys = lead?.kind === 'priced' ? [need, ...(need === 'still_free' ? ['still'] : [])] : lead?.kind === 'promised' ? ['back', 'sorry', ...more] : ['sorry', ...more];
  const advice = !lead ? '' : lead.kind === 'wait' ? 'Клиент ждёт ответа. Напишите отсюда или попросите того, кто отвечает с рабочего телефона.'
    : lead.kind === 'promised' ? 'Клиенту обещали ответ и не вернулись. Спросите сотрудника, что решили, или напишите клиенту сами.'
      : o.free ? 'Техника на эти даты свободна. Спросите, закрепить ли её.' : o.free === 0 ? 'На эти даты такой техники уже нет. Предложите похожую.' : 'Спросите, нужна ли ещё аренда.';
  return { facts, keys, advice, vars: { car, ...(ahead ? { span: [o.from, o.to] } : {}) } };
}

/** Что обещали клиенту: слова для карточки и готовое задание сотруднику (pultTexts.js) */
const PACT = { swap: { label: 'поменять', key: 'swap' }, deliver: { label: 'отвезти', key: 'deliver' }, collect: { label: 'забрать', key: 'collect' } };

function chatCard(env, key, event = null) {
  const c = chatByKey(key);
  const work = isWorkKey(key);
  const lead = env.view.leads?.find((x) => x.key === key) || null;
  const own = work ? leadPart(env, lead) : null;
  const t = env.view.talks.find((x) => x.key === key) || null;
  const last = lastWord(key, env.now);
  if (!c && !last) throw new HttpError(404, 'not_found');
  const request = (event?.requestId && db.getRequest(event.requestId)) || env.talk.byChat.get(key) || null;
  const owed = env.talk.owed?.get(key) || null;
  const phone = c?.phone || request?.client_phone || (work ? `+${digits(key)}` : '');
  const name = callName([c?.name, request?.client_name, lead?.name], phone);
  const channels = clientChannels({ chats: [key], phone });
  const keys = channels.map((x) => x.chat);
  const lang = clientLang(keys, phone);
  const p = { name, phone, channels, keys, lang, last, request };
  const held = c ? heldBy(key) : null;
  const facts = [], acts = [];
  const add = (label, value, tone = '') => { if (value) facts.push([label, value, tone]); };
  add('Клиент пишет', channels.map((x) => WAY[x.id]).join(', ') || (c?.channel === 'telegram' ? 'Telegram' : 'WhatsApp'));
  if (owed) add('Ждёт менеджера', ago(env.now - owed.since), 'bad');
  else if (last) add('Переписка', talkWord(p, env.now), last.wait === 'client' ? 'bad' : '');
  if (request) add('Заявка', [`№ ${request.id}`, request.model === 'Question' ? 'вопрос' : request.model, request.date_from ? env.w.span(dayNo(request.date_from, env.now), dayNo(request.date_to, env.now)) : ''].filter(Boolean).join(', '));
  add('Кто ведёт', held ? held.name : request?.taken_by_name || (work && !c ? '' : 'бот'));
  if (own) facts.push(...own.facts);
  const trouble = event?.kind === 'trouble';
  const mine = env.moves.filter((m) => m.chat === key && m.plate).concat(env.rows.flatMap((r) => r.segs.filter((s) => s.k === 'r' && s.a <= 0 && (s.b === null || s.b >= 0) && s.client?.phone && phone && digits(s.client.phone).slice(-9) === digits(phone).slice(-9)).map(() => ({ plate: r.plate, model: r.model, vehicleId: r.id, rent: true }))));
  const now = mine.find((x) => x.rent) || mine[0] || null;
  if (now) add(now.rent ? 'Сейчас у клиента' : 'Бронь', full(now));
  else if (lead?.has) add('Техника клиента', full(lead.has));
  // Договорились о времени (agreements.js): дело, день, час и кто едет
  const pact = event?.kind === 'agreed' ? event.data : null, ride = pact ? PACT[pact.act] || PACT.collect : null;
  const pactDay = pact ? dayNo(pact.day, env.now) : 0;
  if (pact) { add('Договорились', L`${ride.label} ${env.w.day(pactDay)}, ${pact.time}`, 'warn'); add('Кто едет', 'никто не назначен', 'bad'); }
  // Просит замену или перенос — что подходит по календарю, уже посчитано в тревоге (rentChange.js)
  // Берём только проверку кода (rentChange.js), а не хвост сообщения клиента
  const extra = (event?.text || '').split(CHECKED)[1]?.trim() || '';
  if (extra) add('По календарю', extra);
  const ask = askList(env, { clients: [[p, trouble ? ['trouble'] : own?.keys || ['sorry'], own && !trouble ? own.vars : { car: now ? full(now) : '' }]], staff: trouble ? ['help', 'answer_client'] : event?.kind === 'here' ? ['here', 'answer_client'] : pact ? [ride.key] : ['answer_client', 'said_when'], order: trouble ? MECH : pact ? ROAD : DESK,
    first: [request?.taken_by_name, held?.name].filter(Boolean), vars: { name, car: now ? full(now) : '', o: pact ? pactDay : 0, ...(pact ? { at: `, ${[pact.time, phone].filter(Boolean).join(', ')}` } : {}) } });
  const asked = tasksOfCard(`c:${key}`, env.now);
  const waits = Boolean(owed) || last?.wait === 'client';
  const advice = pact ? 'Клиенту обещали время, а задания нет. Назначьте, кто поедет, или отметьте, что клиент приедет сам.' : lead && !trouble ? own.advice : trouble ? 'Узнайте, что случилось и где клиент. Потом отправьте механика или замените технику.' : event?.kind === 'here' ? 'Клиент в офисе. Позовите того, кто рядом.'
    : owed ? 'Клиенту обещали человека. Ответьте сами или попросите того, кто ведёт разговор.' : waits && held ? 'Разговор ведёт человек, клиент ждёт ответа.' : waits ? 'Клиент ждёт ответа. Бот отвечает сам, вмешиваться не обязательно.' : 'Слово за клиентом, делать ничего не нужно.';
  if (pact) { const a = assign(ask, ride.key, 'Назначить, кто едет'); if (a) acts.push({ ...a, tone: 'go' }); }
  if (c) acts.push({ id: 'self', label: 'Отвечу сам', go: { chat: key }, tone: waits && !pact ? 'go' : '' });
  if (trouble) { const a = ask.find((x) => x.type === 'person'); if (a) acts.push(point('Отправить механика', a.id, 'help')); if (now?.vehicleId) acts.push(form('Заменить технику', 'swap', { vehicleId: now.vehicleId })); }
  if (lead?.offer?.unit && lead.kind !== 'wait') acts.push(form('Забронировать', 'booking', { vehicleId: lead.offer.unit, bookFrom: env.w.iso(lead.offer.from), bookTo: env.w.iso(lead.offer.to), clientName: lead.name || '', clientPhone: phone, requestId: request?.id || null }));
  if (lead) acts.push(noReplyAct(key, name, c ? async (staff) => { const { markNoReply } = await import('./botChats.js'); markNoReply(key, { name: staff.name || staff.email }); } : null), notClientAct(key, name));
  else if (c && waits && !pact) acts.push({ id: 'noreply', label: 'Ответ не нужен', quick: true, does: ['Строка исчезнет, пока клиент не напишет снова.'],
    run: async (v, staff) => { const { markNoReply } = await import('./botChats.js'); markNoReply(key, { name: staff.name || staff.email }); if (event && !event.doneAt) resolveEvent(event.id, staff, 'ответ не нужен'); return { title: L`${name}: ответ не нужен` }; } });
  if (held) acts.push({ id: 'release', label: 'Вернуть разговор боту', quick: true, does: ['Дальше клиенту снова отвечает бот.'], run: async () => { releaseChat(key); return { title: L`${name}: разговор ведёт бот` }; } });
  if (request && ['new', 'taken'].includes(request.status)) {
    const team = handoverTeam(env.staff).filter((x) => !x.me);
    if (team.length) acts.push({ id: 'handover', label: 'Передать другому', does: [L`Заявку ${request.id} поведёт этот сотрудник, он получит уведомление.`], fields: [{ name: 'to', type: 'select', label: 'Кому', value: String(team[0].id), options: team.map((x) => [String(x.id), x.name]) }],
      run: async (v, staff) => { await handoverRequest(request.id, staff, { to: v.to, comment: 'с пульта', tell: false }, true); return { title: L`Заявка ${request.id}: передали, ${team.find((x) => String(x.id) === String(v.to))?.name || ''}` }; } });
  }
  return { key: `c:${key}`, kind: trouble ? 'trouble' : 'chat', title: name, sub: t?.step === 5 ? 'чек или бронь есть' : trouble ? 'авария или поломка' : pact ? 'договорились о времени' : lead ? LEAD[lead.kind] : 'переписка', plate: now?.plate || null, clients: [], quote: !lead && last?.text && last.client ? last.text.slice(0, 400) : '', facts,
    // Переписки рабочего телефона в портале нет — последние слова видны прямо в карточке
    said: lead ? q().talk.all(key).reverse().map((m) => ({ client: m.who === 'them', text: (m.text || MEDIA[m.media] || 'вложение').slice(0, 400), ago: ago(env.now - Date.parse(m.at)) })) : null, advice, ask, acts, asked,
    open: { chat: c ? key : null, request: request?.id || null, vehicle: now?.plate || null } };
}

/* ------------------------------------------------------------ Курьер и прочее */

function personCard(env, id) {
  const p = env.people.find((x) => String(x.staffId) === String(id) || x.key === String(id)) || null;
  const c = env.view.couriers.people.find((x) => String(x.id) === String(p?.staffId ?? id));
  if (!c) throw new HttpError(404, 'not_found');
  const mine = env.view.couriers.tasks.filter((t) => t.who.some((x) => x.trim().toLowerCase() === String(c.name).trim().toLowerCase()));
  const nobody = env.view.couriers.tasks.filter((t) => t.nobody);
  const name = c.name || 'Имя не записано';
  const ask = askList(env, { staff: ['free_now'], order: ROAD }).filter((t) => t.type === 'person' && t.to.key === p?.key);
  for (const t of nobody) for (const a of ask) a.texts.push({ ...forStaff(t.task === 'deliver' ? 'deliver' : 'collect', { car: `${t.model} ${t.plate}`, o: t.day || 0, at: [t.time, t.location].filter(Boolean).length ? `, ${[t.time, t.location].filter(Boolean).join(', ')}` : '' }, a.lang, env.today), key: `${t.task === 'deliver' ? 'deliver' : 'collect'}:${t.id}`, title: t.task === 'deliver' ? L`Отвезти ${t.model} ${t.plate}` : L`Забрать ${t.model} ${t.plate}` });
  return {
    key: `p:${p?.key || id}`, kind: 'person', title: name, sub: c.shift ? 'на смене' : 'сегодня не на смене', plate: null, clients: [],
    facts: [['Был на связи', c.at ? L`${ago(env.now - c.at)} назад` : 'не видели', c.shift ? 'ok' : 'warn'], ['Заданий', String(mine.length || 'нет'), ''], ...mine.map((t) => [t.task === 'deliver' ? 'Отвезти' : 'Задание', [t.day ? 'завтра' : '', `${t.model} ${t.plate}`, t.time, t.location].filter(Boolean).join(', '), ''])],
    advice: !p ? 'В «Доступах» нет номера WhatsApp: написать отсюда нельзя.' : nobody.length ? L`Без курьера заданий: ${nobody.length}. Можно отдать ему.` : 'Спросите, где сейчас и свободен ли.',
    ask, acts: [shiftAct({ ...c, name }, env.today), ...mine.map(taskOffAct)], asked: tasksOfCard(`p:${p?.key || id}`, env.now), open: {}
  };
}

/** «Дать задание» — не из объекта: кому угодно, готовым текстом; технику выбирают из списка, и она встаёт в текст */
function giveCard(env, r) {
  const ask = askList(env, { staff: ['topbox', 'where', 'deliver', 'collect', 'cash', 'repair', 'free_now'], order: MECH, vars: { car: r ? full(r) : BLANK, o: 0 } });
  const couriers = ask.filter((t) => t.type === 'person' && env.people.some((p) => p.key === t.to.key && p.roleId === 'courier'));
  const all = ask.find((t) => t.type === 'group');
  if (couriers.length > 1 && all) ask.splice(ask.indexOf(all), 0, { ...all, id: 'couriers', name: 'Все курьеры', sub: 'в группе, с отметкой @', to: { type: 'group', keys: couriers.map((t) => t.to.key) } });
  return {
    key: 'give', kind: 'give', title: 'Дать задание', sub: r ? full(r) : '', plate: r?.plate || null, vehicleId: r?.id || null, clients: [], facts: [], quote: '',
    advice: 'Одному человеку – лично. В группу – только если касается всех.', ask, acts: [], asked: tasksOfCard('give', env.now), open: {}
  };
}

/** Событие без техники и переписки (деньги, расход, вопрос сотрудника): его кнопки — те же, что в Telegram */
function eventCard(env, e) {
  const ask = askList(env, { staff: ['money'], order: DESK, vars: { name: e.title } });
  return { key: `e:${e.id}`, kind: 'event', title: e.title.split(': ')[0], sub: e.title.includes(': ') ? e.title.slice(e.title.indexOf(': ') + 2) : '', plate: e.plate || null, clients: [], quote: '', facts: e.text ? [['Что произошло', e.text, '']] : [],
    advice: '', ask, acts: [], asked: tasksOfCard(`e:${e.id}`, env.now), open: { chat: e.chatKey || null, request: e.requestId || null, vehicle: e.plate || null } };
}

/* ------------------------------------------------------------ Сборка */

const FROM_EVENT = { courier: 'out', nocrew: 'out', courierword: 'out', clash: 'clash', late: 'late', noreturn: 'noreturn', howreturn: 'in', noissue: 'noissue', ready: 'out', tax: 'doc', repair: 'svc', service: 'svc' };
const CHATTY = new Set(['promise', 'call', 'agreed', 'trouble', 'here', 'today', 'papers', 'nocontract', 'discount']);
/** Тревоги этого объекта: их решения и «Принял» — в той же карточке */
const eventsFor = (card, list) => list.filter((e) => e.level !== 'info' && ((card.vehicleId && e.plate === card.plate && (e.kind in FROM_EVENT || e.kind === 'here')) || (card.key.startsWith('c:') && e.chatKey === card.key.slice(2))));

/** Карточка со всем, что нужно серверу (действия с run). ref: { v, d, o } | { e } | { chat } | { person } | { task } */
const CHECKED = /Проверено по календарю:/; // не перевод: метка в тексте тревоги
export async function cardOf(ref, staff, now = Date.now()) {
  const raw = await pultFactsNow(now);
  const deals = new Map();
  const people = roster(now);
  const env = { ...raw, now, staff, people, me: people.find((p) => staff.id && p.staffId === staff.id)?.key || null, w: words(now), today: bangkokDay(now),
    dealsOf: (id) => { if (!deals.has(id)) deals.set(id, dealsOfVehicle(id, { contacts: true, money: true, now })?.cards || []); return deals.get(id); } };
  env.toClient = toClientOf(env);
  const byId = (id) => env.rows.find((r) => r.id === Number(id)) || null;
  const byPlate = (plate) => (plate ? env.rows.find((r) => r.plate === String(plate)) || null : null);
  let event = null, card = null;
  if (ref.card) ref = fromKey(ref.card);
  if (ref.e) {
    event = eventById(Number(ref.e));
    if (!event) throw new HttpError(404, 'not_found');
    // «Нет ответа» — открываем то, о чём спрашивали
    const from = event.kind === 'noanswer' ? event.data?.card : null;
    if (from && from !== `e:${event.id}`) { try { card = await cardOf({ card: from }, staff, now); } catch { card = null; } }
    const r = byId(event.data?.vehicleId) || byPlate(event.plate);
    const road = ['courier', 'nocrew', 'courierword'].includes(event.kind);
    const d = road && !event.data?.deliver ? 'in' : FROM_EVENT[event.kind];
    if (card) { /* карточка вопроса уже собрана */ }
    else if (d && r) card = vehicleCard(env, r, { d, o: event.kind === 'clash' ? dayNo(event.data?.from, now) : event.kind === 'ready' ? 1 : road && event.data?.deliver ? 0 : null, event });
    else if (event.kind === 'here' && r) card = vehicleCard(env, r, { d: 'out', event });
    else if (CHATTY.has(event.kind) && event.chatKey) card = chatCard(env, event.chatKey, event);
    else card = eventCard(env, event);
  } else if (ref.give) card = giveCard(env, byId(ref.v));
  else if (ref.v) {
    const r = byId(ref.v);
    if (!r) throw new HttpError(404, 'not_found');
    card = vehicleCard(env, r, { d: ref.d || null, o: ref.o === undefined || ref.o === null || ref.o === '' ? null : Number(ref.o) });
  } else if (ref.chat) card = chatCard(env, String(ref.chat), liveEvents().find((e) => e.chatKey === String(ref.chat) && ['agreed', 'promise', 'trouble', 'here', 'call'].includes(e.kind)) || null);
  else if (ref.person) card = personCard(env, ref.person);
  else if (ref.task) {
    const t = env.view.couriers.tasks.find((x) => String(x.id) === String(ref.task));
    const r = t && byPlate(t.plate);
    if (!r) throw new HttpError(404, 'not_found');
    card = vehicleCard(env, r, t.task === 'deliver' ? { d: 'out', o: t.day } : { d: 'in' });
  } else throw new HttpError(400, 'bad_request');

  // Решения самой тревоги (скидка, деньги, «Ответ не нужен») и «Принял» — там же
  const list = event ? [event] : eventsFor(card, liveEvents());
  card.events = list.filter((e) => !e.doneAt).map((e) => e.id);
  for (const e of list) {
    if (e.doneAt) continue;
    for (const a of e.data?.acts || []) if (!(a.act === 'noreply' && card.acts.some((x) => x.id === 'noreply'))) card.acts.push({ id: `ev:${e.id}:${a.act}:${a.value}`, label: a.label, tone: a.main ? 'go' : '', quick: true, does: [], run: async (v, who) => decided(e.id, a.act, a.value, who) });
    if (e.data?.own) card.acts.push({ id: `own:${e.id}`, label: 'Ответить своими словами', does: ['Ответ обработается так же, как в Telegram.'], fields: [{ name: 'v', type: 'text', label: e.data.ownHint || 'Своя цифра: 12 % или 9 500', value: '' }],
      run: async (v, who) => { if (!String(v.v || '').trim()) throw new HttpError(400, 'empty'); return decided(e.id, e.data.own, `own:${String(v.v).trim()}`, who); } });
  }
  if (list.some((e) => !e.doneAt && !e.data?.acts && !e.data?.own)) card.acts.push({ id: 'seen', label: 'Принял, убрать с пульта', quick: true, does: ['Строка исчезнет, пока что-то не изменится.'],
    run: async (v, who) => { for (const e of list) if (!e.doneAt && !e.data?.acts) resolveEvent(e.id, who, 'принял'); return { title: 'Принято' }; } });
  return card;
}
async function decided(id, act, value, staff) {
  const said = await decideOnPult(id, { act, value: String(value) }, staff);
  if (!said) throw new HttpError(409, 'gone');
  if (said.keep) throw Object.assign(new HttpError(409, 'not_done'), { said: said.text });
  return { title: said.text };
}

/** Что уходит в портал: без телефонов, функций и служебного */
export function cardView(card, now = Date.now()) {
  const view = {
    ...Object.fromEntries(['key', 'kind', 'title', 'sub', 'photo', 'plate', 'vehicleId', 'quote', 'said', 'facts', 'advice', 'asked', 'open'].map((k) => [k, card[k] ?? null])),
    clients: card.clients.map((p) => partyView(p, now)),
    ask: card.ask.map(({ to, request, mine, ...t }) => t),
    acts: card.acts.map(({ run, text, ...a }) => ({ ...a, text: text ? { name: text.name, way: text.way, lang: text.lang, ru: text.ru, en: text.en, th: text.th, out: text.out, by: text.by || null, map: text.map || null } : null })),
    done: actsDone(card.key, now), off: dayOffNow(now) ? 'day' : isWorkTime(now) ? null : 'evening'
  };
  return { ...view, phrases: phrasesOf(view) };
}

/* ------------------------------------------------------------ Маршруты */

/** Ключ карточки из задания — обратно в ссылку на неё */
function fromKey(key) {
  const [k, ...rest] = String(key).split(':');
  const id = rest.join(':');
  const ref = { v: k === 'v' ? { v: id } : null, c: { chat: id }, p: { person: id }, e: { e: id }, give: { give: 1 } }[k];
  if (!ref || (k !== 'give' && !id)) throw new HttpError(404, 'not_found');
  return ref;
}
const refOf = (x) => ({ card: x.card || null, give: x.give || null, v: x.v || null, d: x.d || null, o: x.o ?? null, e: x.e || null, chat: x.chat || null, person: x.person || null, task: x.task || null });

export async function pultCardRoute(staff, req, res, url) {
  boss(staff);
  const ref = refOf(Object.fromEntries(url.searchParams));
  return sendJson(res, 200, cardView(await cardOf(ref, staff)));
}

/** Спросить: адресат и текст — из карточки; текст правили — переведёт apTasks.js */
export async function askFrom(card, body, staff) {
  const t = card.ask.find((x) => x.id === body.to);
  if (!t) throw new HttpError(404, 'not_found');
  const channel = String(body.channel || t.best || '');
  if (!t.channels.some((c) => c.id === channel)) throw new HttpError(409, 'channel_closed');
  const text = String(body.text || '').trim();
  if (text.includes(BLANK)) throw new HttpError(400, 'fill_blank');
  const ready = t.texts.find((x) => sameText(x, text)) || null;
  // В группе — двумя языками, даже если вопрос одному человеку
  const out = ready && channel === 'group' && t.type === 'person' ? null : ready?.out;
  return send({ card: card.key, kind: body.task || ready?.task ? 'task' : 'ask', to: t.to, channel, text: out || text, ru: ready ? ready.ru : null, title: `${card.title}${card.sub ? `, ${card.sub}` : ''}`, plate: card.plate || null, vehicleId: card.vehicleId || null, requestId: t.request || null }, staff);
}

/** Сделать: сначала само действие, потом сообщение клиенту. Не ушло — действие остаётся, портал скажет об этом */
export async function doFrom(card, body, staff) {
  const a = card.acts.find((x) => x.id === body.act && x.run);
  if (!a) throw new HttpError(409, 'gone');
  const values = Object.fromEntries((a.fields || []).map((f) => [f.name, String(body.values?.[f.name] ?? f.value ?? '').slice(0, 300)]));
  const done = await runAct(card, a, values, staff);
  let told = null;
  if (body.tell && a.text) {
    const t = a.text.by ? a.text.map[values[a.text.by]] || a.text : a.text;
    const own = typeof body.text === 'string' && body.text.trim() && !sameText(t, body.text.trim()) ? body.text.trim() : null;
    // Свой текст диспетчер пишет на языке портала
    const ownIn = /[\u0e00-\u0e7f]/.test(own || '') ? 'th' : /[а-яё]/i.test(own || '') ? 'ru' : 'en';
    const dates = values.from && values.to ? values : null;
    const put = (s, lang) => (dates ? withDates(s, dates, lang) : s);
    try {
      await send({ card: card.key, kind: 'note', to: { type: 'client', chats: a.text.party.keys, phone: a.text.party.phone, name: a.text.name, lang: a.text.lang }, channel: a.text.channel, text: put(own || t.out, own ? ownIn : a.text.lang), ru: own && ownIn !== 'ru' ? null : put(own || t.ru, 'ru'), title: card.title, plate: card.plate || null, vehicleId: card.vehicleId || null, requestId: a.text.party.request?.id || null }, staff);
      told = true;
    } catch (err) { console.error('Pult: client not told after the action:', err.code || err.message); told = false; }
  }
  return { title: done.title, told };
}

export async function pultCardDoRoute(staff, req, res) {
  boss(staff);
  const body = await readJson(req);
  // Запасной: кого спросить, если за 30 минут нет ответа
  if ('backup' in body) { setBackup(String(body.backup || '')); return sendJson(res, 200, { ok: true }); }
  const ref = refOf(body.ref || {});
  let card = await cardOf(ref, staff);
  let out = {};
  if (body.ask) await askFrom(card, body.ask, staff);
  else if (body.act) out = await doFrom(card, body, staff);
  else if (body.undo) {
    const done = actsDone(card.key).find((a) => a.id === Number(body.undo));
    // Клиенту сразу после действия ушло сообщение о перемене — после возврата оно неверно, портал напомнит написать снова
    const warned = Boolean(done) && tasksOfCard(card.key).some((t) => t.kind === 'note' && t.target === 'client' && Math.abs(Date.parse(t.at) - Date.parse(done.at)) < 60000);
    out = { title: await undoAct(body.undo, card.key, staff), undone: true, warned };
  }
  else if (body.close) closeTask(Number(body.close), staff, 'done');
  else throw new HttpError(400, 'bad_request');
  dropPultCache();
  // Решили — красная строка уходит сразу, а не через минуту
  if (body.act || body.undo) await alertsTick().catch((err) => console.error('Pult: alerts after the action:', err.message));
  dropPultCache();
  // Бронь снята или перенесена: прежний повод мог исчезнуть — показываем технику как есть
  try { card = await cardOf(ref, staff); } catch { card = card.vehicleId ? await cardOf({ v: card.vehicleId }, staff) : card; }
  return sendJson(res, 200, { ok: true, ...out, phrases: phrasesOf(out), card: cardView(card) });
}
