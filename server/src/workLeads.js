/**
 * 📱 Кого не довели на рабочем телефоне (решение владельца 01.01.2027): список на «🧭 Пульте».
 *
 * Три группы, клиент — только в одной, в самой срочной:
 *   wait     — последнее слово за клиентом, и это не «спасибо» и не «ок»;
 *   promised — мы написали «уточню и вернусь» и больше ничего не написали;
 *   priced   — получил цену и пропал: сделки нет ни в портале, ни в отчётах группы, а даты аренды ещё впереди.
 *
 * Правила в коде, без ИИ: слова по-русски и по-английски, с опечатками. Только чтение: сам список никому не пишет.
 * Написать клиенту может диспетчер своей кнопкой в карточке, и только в переписку, которую клиент начал сам (apTasks.js).
 * «Ответ не нужен» убирает строку, пока клиент не напишет снова; «Это не клиент» — навсегда.
 */
import * as db from './db.js';
import { nowIso, digits, bangkokDay, DAY_MS } from './util.js';
import { listVehicles } from './fleetStore.js';
import { fleetNames, modelsNamed, vehicleModel } from './vehicleNames.js';
import { noReplyNeeded, isPolite, asksFor } from './thanksText.js';
import { senderOf } from './staffSender.js';
import { setKind } from './workPhone.js';
import { dayNo, freeOn } from './pultFacts.js';

const MIN = 60000;
const HOUR = 60 * MIN;
/** Ждёт ответа: вопрос или просьба — от 10 минут до недели; просто слова или фото — двое суток: потом это уже не вопрос к нам */
const WAIT = [10 * MIN, 7 * DAY_MS];
const SAID = [10 * MIN, 2 * DAY_MS];
const PROMISED = [HOUR, 14 * DAY_MS];
/** Цена без дат в переписке считается свежей две недели; с датами — пока аренда не должна была начаться */
const PRICED = [10 * HOUR, 14 * DAY_MS];
const OFFER_DAYS = 60;
const PRIVATE = new Set(['supplier', 'private']);

let Q = null;
const q = () => Q || (Q = {
  chats: db.raw.prepare("SELECT chat, MAX(at) AS at FROM wp_messages WHERE chat LIKE 'wa:work:%' AND at >= ? GROUP BY chat"),
  list: db.raw.prepare('SELECT at, who, name, text, media FROM wp_messages WHERE chat = ? AND at >= ? ORDER BY at, n'),
  top: db.raw.prepare('SELECT (SELECT COALESCE(MAX(n), 0) FROM wp_messages) AS a, (SELECT COUNT(*) FROM wa_messages) AS b, (SELECT COALESCE(MAX(id), 0) FROM vehicle_events) AS c, (SELECT COUNT(*) FROM wp_hidden) AS d'),
  hidden: db.raw.prepare('SELECT chat, at FROM wp_hidden'),
  hide: db.raw.prepare('INSERT INTO wp_hidden (chat, at, by_name) VALUES (?, ?, ?) ON CONFLICT(chat) DO UPDATE SET at = excluded.at, by_name = excluded.by_name'),
  show: db.raw.prepare('DELETE FROM wp_hidden WHERE chat = ?'),
  kinds: db.raw.prepare('SELECT key, kind, name FROM wp_chats'),
  kind: db.raw.prepare('SELECT kind, name, why, by_name, at FROM wp_chats WHERE key = ?'),
  back: db.raw.prepare('UPDATE wp_chats SET kind = ?, name = ?, why = ?, by_name = ?, at = ? WHERE key = ?'),
  forget: db.raw.prepare('DELETE FROM wp_chats WHERE key = ?'),
  reports: db.raw.prepare("SELECT ts, text FROM wa_messages WHERE source = 'live' AND ts >= ? AND text IS NOT NULL"),
  requests: db.raw.prepare("SELECT client_phone AS phone, client_name AS name, status FROM requests WHERE client_phone IS NOT NULL AND client_phone != '' ORDER BY id"),
  events: db.raw.prepare("SELECT client_phone AS phone, client_name AS name FROM vehicle_events WHERE client_phone IS NOT NULL AND client_phone != '' AND undone_at IS NULL ORDER BY id"),
  bot: db.raw.prepare('SELECT last_at, last_client_at FROM bot_chats WHERE chat_key = ?')
});

const tailOf = (v) => { const d = digits(v); return d.length >= 8 ? d.slice(-9) : ''; };
const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/* ------------------------------------------------------------ Слова */

const L = '(?<![\\p{L}\\p{N}])';
const R = '(?![\\p{L}\\p{N}])';
/** «I will get back to you», «let me chek», «уточню и напишу». Вопрос клиенту — не обещание */
const PROMISE = new RegExp([
  `${L}(?:w[iy]l+|['’]?ll|gonna|going to|let me|need to|have to)\\s+(?:\\p{L}+\\s+){0,2}?(?:g[eo]t\\s*ba?c?k|che?c?k|ask|conf[ie]rm|find out|look|see|tex?t|write|send|let (?:you|u) know|inform|update|contact|call|an?swer|reply|be back|come back)${R}`,
  `${L}(?:i|we) can (?:double )?(?:check|ask|confirm)${R}`, `${L}(?:get|come|be) (?:right )?back (?:to|with) (?:you|u)${R}`, `${L}give me (?:a|an|one|few|some|\\d+)${R}`, `^\\P{L}*(?:ok(?:ay)?\\P{L}+)?(?:just )?(?:one|1|a|wait a|just a) (?:moment|minute|min|second|sec)${R}`,
  `${L}(?:уточн[юи]м?|провер[юи]м?|узна(?:ю|ем)|сообщ(?:у|им)|напиш(?:у|ем)|отпиш(?:усь|емся)|верн(?:усь|емся|ёмся)|свяж(?:усь|емся)|перезвон(?:ю|им)|спрош(?:у|ем)|спросим|пришл(?:ю|[её]м)|скин(?:у|ем)|отправ(?:лю|им)|дам знать|посмотр(?:ю|им))${R}`,
  `^\\P{L}*(?:(?:одну|ок|хорошо)\\P{L}+)*(?:минут(?:у|к|ку|очку)|секунд(?:у|очку))${R}`
].join('|'), 'iu');
/** Вежливый конец разговора: «Happy New Year to you too», «all good, see you soon», «thank you for your support» */
const BYE = new RegExp(`^(?:${[
  '(?:wish \\p{L}+ )?(?:a )?(?:very )?happy (?:new year|holidays?|birthday)(?: 20\\d\\d)?(?: (?:to|for) \\p{L}+(?: \\p{L}+)?)?(?: too)?', 'merry christmas.*', '(?:and )?(?:to )?(?:you|u) too', 'all good', 'see (?:you|u|ya)(?: \\p{L}+){0,2}',
  'thanks?(?: you| u)?(?: (?:so|very) much| a lot)? for \\p{L}+(?: \\p{L}+){0,3}', '(?:и )?(?:вас|тебя|вам)(?: тоже)?(?: с)?', '(?:и )?(?:вас |тебя |всех )?(?:тоже )?с (?:нов\\p{L}+ год\\p{L}+|наступ\\p{L}+|праздник\\p{L}+).*', 'взаимно', 'спасибо за \\p{L}+(?: \\p{L}+){0,2}',
  'до (?:встречи|свидания|связи|завтра)', 'have a (?:nice|good|great|lovely|safe) \\p{L}+(?: too)?', '(?:and )?happy 20\\d\\d(?: to (?:you|u))?(?: too)?'
].join('|')})$`, 'iu');
/** «sir», «mam», «boss» — обращение, на смысл не влияет */
const CALL = new RegExp(`${L}(?:sir|mam|ma'?am|madam|miss|boss|bro|my friend|friend|dear)${R}`, 'giu');
/** «I will send to my friends» — рассказывает о себе, а не просит */
const wants = (text) => asksFor(String(text || '').replace(new RegExp(`${L}(?:i|we)\\s*(?:['’]?ll|will|gonna|am going to|can)${R}[^.!?\\n]*`, 'giu'), ' ').replace(new RegExp(`${L}(?:напишу|отправлю|пришлю|скину)${R}`, 'giu'), ' '));
const ends = (text) => {
  if (noReplyNeeded(text)) return true;
  const s = String(text || '').trim();
  if (!s || s.length > 200 || /[?？]/.test(s)) return false;
  const bits = s.split(/[.,!\n;…—–)]+/u).map((x) => x.replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(CALL, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean);
  return bits.some((x) => BYE.test(x)) && bits.every((x) => BYE.test(x) || isPolite(x.replace(/(\p{L})\1+/gu, '$1')) || isPolite(x));
};
const isPromise = (text) => { const s = String(text || ''); return s.length <= 400 && !/[?？]\s*$/.test(s.trim()) && PROMISE.test(s); };

const CUR = '(?:thb|baht|бат\\p{L}*|฿|usdt?|\\$|euro?|€|rub|руб\\p{L}*|₽)';
const SUM = '(\\d{1,3}(?:[ ,.]\\d{3})+|\\d{3,6})';
/** Цена аренды: «Rent: 13,440 thb», «9 days: 16,920 thb», «1 month: 75,000 thb», «Аренда 12 600 бат» */
const PRICE = [
  new RegExp(`${L}(?:r[ea]nt(?:al)?|аренда|total|итого)\\s*[:;.,–-]*\\s*${SUM}\\s*(${CUR})?`, 'iu'),
  new RegExp(`\\d+\\s*(?:days?|months?|weeks?|дн\\p{L}*|день|мес\\p{L}*|недел\\p{L}*)[^\\d\\n]{0,12}${SUM}\\s*(${CUR})`, 'iu')
];
/** Задание курьеру и отчёт о возврате, пересланные в личный чат, — не цена. «Booking & delivery» Ник шлёт и клиенту как предложение */
const REPORT = /^\s*(?:to (?:pick|deliver|change|return|collect)|returned|rented|extended|received|(?:car|bike)s? (?:returned|rented))/i;
const BAT = /thb|baht|бат|฿/i;
const num = (s) => Number(String(s).replace(/[ ,.]/g, ''));
/** Сумма аренды в тексте: { sum, cur } или null */
export function priceIn(text) {
  const s = String(text || '');
  if (!s || s.length > 1500 || REPORT.test(s)) return null;
  for (const re of PRICE) {
    const m = re.exec(s);
    if (!m) continue;
    const sum = num(m[1]);
    const cur = !m[2] || BAT.test(m[2]) ? 'THB' : /usdt/i.test(m[2]) ? 'USDT' : /usd|\$/i.test(m[2]) ? 'USD' : /eur|€/i.test(m[2]) ? 'EUR' : 'RUB';
    if (sum >= (cur === 'THB' ? 300 : 20)) return { sum, cur };
  }
  return null;
}

const D = '(\\d{1,2})\\s*[./]\\s*(\\d{1,2})(?:\\s*[./ ]\\s*(?:20)?(\\d{2})(?!\\d))?';
const FROM = new RegExp(`${L}(?:from|с)\\s*[:;.–-]*\\s*${D}`, 'iu');
const TILL = new RegExp(`${L}(?:to|till|until|по|до)\\s*[:;.–-]*\\s*${D}`, 'iu');
const SPAN = new RegExp(`(?<!\\d)${D}\\s*(?:-|–|—|to|till|по|до)\\s*${D}`, 'iu');
/** Даты аренды в тексте: [«2027-01-08», «2027-01-15»] или null. Без года — ближайшие к дню сообщения */
export function datesIn(text, sentAt) {
  const s = String(text || '');
  const iso = (m, i, after) => {
    const [d, mo] = [Number(m[i]), Number(m[i + 1])];
    if (d < 1 || d > 31 || mo < 1 || mo > 12) return null;
    let y = m[i + 2] ? 2000 + Number(m[i + 2]) : Number(after.slice(0, 4));
    const day = () => `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    if (!m[i + 2] && day() < after) y += 1;
    const t = Date.parse(`${day()}T00:00:00Z`);
    return Number.isFinite(t) && new Date(t).getUTCDate() === d && t - Date.parse(sentAt) < 400 * DAY_MS ? day() : null;
  };
  const sent = bangkokDay(Date.parse(sentAt));
  const [f, t, both] = [FROM.exec(s), TILL.exec(s), SPAN.exec(s)];
  const a = f && t ? iso(f, 1, sent) : both ? iso(both, 1, sent) : null;
  const b = a && (f && t ? iso(t, 1, a) : iso(both, 4, a));
  return a && b && b >= a ? [a, b] : null;
}

/* ------------------------------------------------------------ Переписка */

const ABOUT = new RegExp(`${L}(?:rent\\p{L}*|bikes?|cars?|scooters?|motor\\p{L}*|booking|deposit|deliver\\p{L}*|helmets?|аренд\\p{L}*|байк\\p{L}*|скутер\\p{L}*|машин\\p{L}*|авто|мото\\p{L}*|депозит\\p{L}*|залог\\p{L}*|брон\\p{L}*|шлем\\p{L}*)${R}`, 'iu');

/** Последняя цена и всё, что предложили рядом с ней: модели, даты, сумма */
function offerOf(list) {
  let i = list.length - 1;
  while (i >= 0 && !(list[i].who === 'we' && priceIn(list[i].text))) i -= 1;
  if (i < 0) return null;
  const at = Date.parse(list[i].at);
  const near = list.filter((m) => m.who === 'we' && Math.abs(Date.parse(m.at) - at) < 2 * HOUR && priceIn(m.text));
  const sums = near.map((m) => priceIn(m.text)).filter((x) => x.cur === priceIn(list[i].text).cur);
  const low = sums.reduce((a, b) => (b.sum < a.sum ? b : a));
  let dates = near.map((m) => datesIn(m.text, m.at)).filter(Boolean).pop() || null;
  // Даты часто называет сам клиент до цены
  for (let j = i; !dates && j >= 0 && at - Date.parse(list[j].at) < 3 * DAY_MS; j -= 1) dates = datesIn(list[j].text, list[j].at);
  return { at, i, near, sum: low.sum, cur: low.cur, more: new Set(sums.map((x) => x.sum)).size > 1, dates };
}
const headOf = (m) => String(m.text || '').split('\n').map((x) => x.trim()).filter((x) => x && !/^bo+k+ing\b/i.test(x))[0] || '';
/** Какие модели предложили. Цена отдельным сообщением — модель названа выше, нами или самим клиентом */
function offered({ at, i, near }, list, names) {
  const named = (m) => { const r = modelsNamed(headOf(m), names); return r.how && r.how !== 'brand' ? r.models.slice(0, 1) : []; };
  let models = [...new Set(near.flatMap(named))];
  for (let j = i - 1; !models.length && j >= 0 && at - Date.parse(list[j].at) < DAY_MS; j -= 1) if (String(list[j].text || '').length <= 200) models = named(list[j]);
  return models;
}

export const MEDIA = { photo: 'фото', image: 'фото', video: 'видео', audio: 'голосовое', voice: 'голосовое', document: 'файл', location: 'точка на карте', contact: 'контакт', sticker: 'стикер' };
/** Что с разговором: { kind, since, text, offer } или null — делать нечего. done(at) — сделка этого клиента после дня at */
export function leadOf(list, { now, done = () => false, hiddenAt = '', met = false }) {
  const l = list.filter((m) => m.text || m.media);
  const last = l[l.length - 1];
  if (!last) return null;
  const ours = l.map((m) => m.who).lastIndexOf('we');
  const theirs = l.map((m) => m.who).lastIndexOf('them');
  // Клиент сюда ни разу не писал: только если он писал боту (met) и цену ему прислали с рабочего телефона
  if (theirs < 0 ? !met || last.at <= hiddenAt : l[theirs].at <= hiddenAt) return null;
  const offer = offerOf(l);
  const inside = (at, [min, max]) => now - at >= min && now - at <= max;
  const say = (m) => clip(m.text, 220) || MEDIA[m.media] || 'вложение';
  const open = l.slice(ours + 1).filter((m) => m.media || !ends(m.text));
  if (open.length && !open.every((m) => m.media === 'sticker')) {
    const first = Date.parse(open[0].at);
    if (inside(first, open.some((m) => wants(m.text)) ? WAIT : SAID)) return { kind: 'wait', since: first, text: say(open.filter((m) => m.text).pop() || open[open.length - 1]), offer };
  }
  // Последнее по делу из того, что написали мы: «👍» и «thank you» после обещания его не выполняют
  const ownLast = l.slice(0, ours + 1).filter((m) => m.who === 'we' && (m.media || isPromise(m.text) || !(isPolite(m.text) || ends(m.text)))).pop();
  if (ownLast && !open.length && !ownLast.media && isPromise(ownLast.text) && inside(Date.parse(ownLast.at), PROMISED)) return { kind: 'promised', since: Date.parse(ownLast.at), text: say(ownLast), offer };
  if (!offer || now - Date.parse(last.at) < PRICED[0] || now - offer.at < PRICED[0] || done(offer.at)) return null;
  if (offer.dates ? offer.dates[0] < bangkokDay(now) : now - offer.at > PRICED[1]) return null;
  // Уже напоминали, клиент молчит — второй раз не зовём
  if (l.slice(theirs + 1).some((m) => m.who === 'we' && Date.parse(m.at) - offer.at >= PRICED[0])) return null;
  return { kind: 'priced', since: offer.at, text: theirs < 0 ? '' : say(l[theirs]), offer };
}

/* ------------------------------------------------------------ Список */

const ORDER = { wait: 0, promised: 1, priced: 2 };
let cache = { key: '', at: 0, view: null };
export const dropLeads = () => { cache = { key: '', at: 0, view: null }; };

/** Кто из клиентов с рабочего телефона остался без ответа. rows — парк по дням (pultFacts.js): свободна ли техника сейчас */
export function workLeads(rows, now = Date.now()) {
  const t = q().top.get();
  const key = [t.a, t.b, t.c, t.d, bangkokDay(now)].join(':');
  if (cache.view && cache.key === key && now - cache.at < 60000) return cache.view;
  const since = new Date(now - OFFER_DAYS * DAY_MS).toISOString();
  const hidden = new Map(q().hidden.all().map((r) => [r.chat, r.at]));
  const kinds = new Map(q().kinds.all().map((r) => [r.key, r]));
  const vehicles = listVehicles();
  const names = fleetNames(vehicles);
  const modelOf = new Map(vehicles.map((v) => [v.id, vehicleModel(v)]));
  // Сделки по номеру телефона: отчёты группы, аренды и брони портала
  const reports = new Map();
  for (const r of q().reports.all(since)) for (const p of r.text.match(/\+?\d[\d \-()]{7,}\d/g) || []) { const k = tailOf(p); if (k && !(reports.get(k) > r.ts)) reports.set(k, r.ts); }
  const held = new Set(rows.flatMap((r) => r.segs.filter((s) => s.k !== 's' && (s.b === null || s.b >= 0)).map((s) => tailOf(s.client?.phone))).filter(Boolean));
  const known = new Map();
  const booked = new Set();
  for (const r of [...q().events.all(), ...q().requests.all()]) { const k = tailOf(r.phone); if (!k) continue; known.set(k, r.name || known.get(k) || ''); if (['booked', 'rented'].includes(r.status)) booked.add(k); }
  const out = [];
  for (const c of q().chats.all(new Date(now - PRICED[1] - 30 * DAY_MS).toISOString())) {
    const phone = digits(c.chat);
    const k = tailOf(phone);
    const kind = kinds.get(c.chat)?.kind;
    if (!k || PRIVATE.has(kind)) continue;
    const who = senderOf({ channel: 'whatsapp', phone, chatId: null });
    if (who?.kind === 'staff') continue;
    const list = q().list.all(c.chat, since);
    const main = q().bot.get(`wa:${phone}`) || null;
    const lead = leadOf(list, { now, met: Boolean(main?.last_client_at), hiddenAt: hidden.get(c.chat) || '', done: (at) => held.has(k) || booked.has(k) || (reports.get(k) || '') >= new Date(at - 2 * DAY_MS).toISOString() });
    if (!lead) continue;
    // Личные переписки телефона: клиент — тот, кого знает портал, или кто говорил об аренде
    if (!who && kind !== 'client' && kind !== 'partner' && !known.has(k) && !reports.has(k) && !lead.offer && !list.some((m) => ABOUT.test(m.text || ''))) continue;
    const agent = Boolean(who) || kind === 'partner';
    if (agent && lead.kind === 'priced') continue;      // клиент агента бронирует под своим номером
    const o = lead.offer;
    // Напомнили с номера бота — то же самое напоминание
    if (lead.kind === 'priced' && Date.parse(main?.last_at || 0) - o.at >= PRICED[0]) continue;
    // После этого говорили на номере бота — там своя строка в «Кто пишет прямо сейчас»
    if (lead.kind !== 'priced' && (main?.last_at || '') > c.at) continue;
    const dates = o?.dates ? o.dates.map((d) => dayNo(d, now)) : null;
    const ahead = dates && dates[0] >= 0;
    const models = o ? offered(o, list.filter((m) => m.text || m.media), names) : [];
    const name = clip(known.get(k) || kinds.get(c.chat)?.name || who?.name || list.map((m) => (m.who === 'them' ? m.name : '')).filter(Boolean).pop() || '', 60).replace(/^[+\d\s()-]{7,}$/, '');
    // Бронь под тем же именем на эти дни, но без телефона: клиент не пропал
    if (lead.kind === 'priced' && dates && name.length >= 4 && rows.some((r) => r.segs.some((s) => s.k !== 's' && String(s.client?.name || '').trim().toLowerCase() === name.toLowerCase() && s.a <= dates[1] && (s.b === null || s.b >= dates[0])))) continue;
    // Старое предложение, по которому уже ездят или ездили, строку только путает: вместо него — что у клиента сейчас
    const unit = rows.find((r) => r.segs.some((s) => s.k === 'r' && s.a <= 0 && (s.b === null || s.b >= 0) && tailOf(s.client?.phone) === k)) || rows.find((r) => r.segs.some((s) => s.k === 'b' && tailOf(s.client?.phone) === k)) || null;
    const fresh = o && !(unit && models.includes(modelOf.get(unit.id))) && (dates ? ahead : now - o.at <= PRICED[1]);
    const free = ahead && models.length ? rows.filter((r) => models.includes(modelOf.get(r.id)) && freeOn(r, dates[0], dates[1])) : null;
    out.push({
      key: c.chat, kind: lead.kind, since: lead.since, at: Date.parse(c.at), name,
      tail: phone.slice(-3), agent, text: lead.text, has: unit ? { model: unit.model, plate: unit.plate } : null, offer: fresh ? { at: o.at, models, sum: o.sum, cur: o.cur, more: o.more, from: dates?.[0] ?? null, to: dates?.[1] ?? null, free: free?.length ?? null, unit: free?.[0]?.id || null } : null
    });
  }
  const start = (x) => x.offer?.from ?? 999;
  const view = out.sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || (a.kind === 'priced' ? start(a) - start(b) || b.since - a.since : b.since - a.since));
  cache = { key, at: now, view };
  return view;
}

/** «Ответ не нужен»: строки нет, пока клиент не напишет снова */
export function hideLead(chat, staff) { q().hide.run(chat, nowIso(), staff?.name || staff?.email || null); dropLeads(); }
export function showLead(chat) { q().show.run(chat); dropLeads(); }
/** «Это не клиент»: в списке больше не появится, а бот с рабочего телефона в этом чате молчит. Возвращает прежнюю отметку */
export function notClientLead(chat, staff) {
  const was = q().kind.get(chat) || null;
  setKind(chat, 'private', { by: staff?.name || staff?.email || 'пульт', why: 'отметили на пульте', name: was?.name || '' });
  dropLeads();
  return was;
}
export function clientAgain(chat, was) {
  if (was) q().back.run(was.kind, was.name, was.why, was.by_name, was.at, chat); else q().forget.run(chat);
  dropLeads();
}
