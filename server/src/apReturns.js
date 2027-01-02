/**
 * ↩️ Как вернётся техника (модуль «Курьеры», решение владельца 01.01.2027): бот сам узнаёт, привезёт клиент технику в офис или
 * её забираем, где и во сколько, и из ответа получается задание «забрать» (returnPlan.js → pultFacts.js → apCouriers.js).
 *
 *   — спрашиваем в том же вечернем напоминании о возврате, что уходило и раньше (botReminders.js): второго сообщения нет, и
 *     уходит оно только в чат клиента, который писал сам (CLAUDE.md);
 *   — ответ читает код: «привезу», «заберите в 12 из отеля», «там же». Не понял — один раз переспросил, дальше отвечает ИИ;
 *   — переписку ведёт человек — ответ клиента всё равно учитываем, но ничего ему не пишем;
 *   — не знает никто — жёлтая строка на пульте: накануне с 17:00 и в день возврата.
 */
import * as db from './db.js';
import { bangkokDay, BANGKOK_MS, DAY_MS } from './util.js';
import { isOn } from './autopilot.js';
import { monthHooks } from './apRegistry.js';
import { logEvent } from './apEvents.js';
import { at } from './apTexts.js';
import { splitPlace, deliveryFee } from './apPay.js';
import { farDelivery } from './deliveryZone.js';
import { deliveryPrices } from './kb.js';
import { checkoutTime } from './rentRules.js';
import { normalizeLanguage } from './i18n.js';
import { vehicleByPlate } from './fleetStore.js';
import { heldBy } from './botChats.js';
import { planOf, savePlan, planOfChat, plansOpen, lastPlace, askedByHand } from './returnPlan.js';

const MODULE = 'couriers';
const HOUR = 3600000;
/** На уточняющий вопрос ждём ответ столько; позже это уже другой разговор */
const TALK_MS = 14 * HOUR;
const EVENING_H = 17;
const hourOf = (now) => new Date(now + BANGKOK_MS).getUTCHours();
const WHICH = '(переспросили)';
const LOCALE = { ru: 'ru-RU', th: 'th-TH-u-ca-gregory', zh: 'zh-CN' };
const longDate = (iso, lang) => new Date(`${iso}T00:00:00Z`).toLocaleDateString(LOCALE[lang] || 'en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });

let Q = null;
const q = () => Q || (Q = {
  lastOut: db.raw.prepare("SELECT auto, text FROM bot_messages WHERE chat_key = ? AND who NOT IN ('client', 'system') ORDER BY id DESC LIMIT 1"),
  after: db.raw.prepare("SELECT at, text FROM bot_messages WHERE chat_key = ? AND who = 'client' AND at > ? AND deleted_at IS NULL ORDER BY id LIMIT 6")
});

/* ------------------------------------------------------------ Прочитать ответ */

const W = (s) => `(?<!\\p{L})(?:${s})(?!\\p{L})`;
// «Приедете за байком?» — едем мы; «приеду», «привезём» — едет он. Опечатки: «превезу», «забирите»
const OFFICE = new RegExp([
  W('пр[иеё]в[еёи]з(?:у|[её]м|ем|ти|ть)|пр[иеё]гон(?:ю|им)|при?ед(?:у|ем)|подъед(?:у|ем)|под[ьъ]?ед(?:у|ем)|доставл(?:ю|им)\\s+сам\\p{L}*|верн(?:у|[её]м|ем)\\s+(?:сам\\p{L}*|в\\s+оф\\p{L}*)|сам(?:и|а)?|(?:в|до|к\\s+вам\\s+в)\\s+оф+ис\\p{L}*'),
  W('(?:i|we)\\s*(?:\'ll|will|can|\'m|\'re|am|are)?\\s*(?:going\\s+to\\s+)?(?:bring|drop|return|come|ride|drive)(?:ing)?|bring\\s+(?:it\\s+)?(?:back|to)|drop\\s*(?:it\\s+)?off|drop-?off|(?:to|at|in)\\s+(?:the\\s+|your\\s+)?(?:office|ofice|shop)|office|myself|ourselves'),
  'ไปคืน|คืนที่ร้าน|คืนที่ออฟฟิศ|ออฟฟิศ|เอาไปส่ง|自己|送回|到店|办公室|去店|店里'
].join('|'), 'iu');
const PICKUP = new RegExp([
  W('заб[еи]р\\p{L}*|забрать|забор|приед[еи]те|приезжайте|под[ъь]?ед[еи]те|подъезжайте|заезжайте|заед[еи]те|курьер\\p{L}*'),
  W('pick\\s*-?\\s*(?:it\\s+|me\\s+)?up|pickup|collect(?:ion)?|(?:you|someone|somebody)\\s+(?:can\\s+|could\\s+)?(?:come|take)|come\\s+(?:to|and|get)|take\\s+it\\s+from|courier'),
  'มารับ|มาเอา|รับที่|ให้มา|来取|上门|取车|来拿|来收'
].join('|'), 'iu');
const NO_PICKUP = new RegExp(`${W('не\\s+(?:надо|нужно)\\s+(?:забирать|приезжать|курьер\\p{L}*)|без\\s+курьера|no\\s+(?:need|pick\\s*-?up)|don\'?t\\s+(?:need|pick|come)')}|ไม่ต้องมารับ|不用来`, 'iu');
const EXTEND = new RegExp(`${W('прод[лп]\\p{L}*|ещ[её]\\s+на|остав(?:лю|им|ить)\\s+(?:ещ[её]|себе)|extend\\p{L}*|extension|(?:one|two|three|\\d+)\\s+more\\s+(?:day|week|month)s?|keep\\s+(?:it|the)|longer')}|เช่าต่อ|ต่ออีก|ต่อเวลา|续租|延长|多租`, 'iu');
const SAME = new RegExp(`${W('там\\s+же|оттуда\\s+же|тот\\s+же\\s+(?:адрес|отель)|то\\s+же\\s+место|где\\s+(?:отдавали|выдавали|привозили)|same\\s+(?:place|address|hotel|location|spot)|where\\s+you\\s+(?:delivered|dropped|brought)\\p{L}*')}|ที่เดิม|老地方|同一|原来`, 'iu');
const BARE = /^[\s.!,👍👌🙏✅]*(?:(?:ok(?:ay)?|да|ок(?:ей)?|хорошо|понял\p{L}*|спасибо|принято|yes|yep|sure|thanks?|thank you|got it|noted|ค่ะ|ครับ|โอเค|ขอบคุณ\p{L}*|好的?|谢谢|可以)[\s.!,👍👌🙏✅]*)*$/iu;

/** Как вернёт: 'office' | 'pickup' | 'extend' | 'both' — сказано и то и другое | 'bare' — просто «ок» | null */
export function readHow(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  if (EXTEND.test(s)) return 'extend';
  if (NO_PICKUP.test(s)) return 'office';
  const office = OFFICE.test(s), pickup = PICKUP.test(s);
  if (office && pickup) return 'both';
  return office ? 'office' : pickup ? 'pickup' : BARE.test(s) ? 'bare' : null;
}

const FILLER = new RegExp(W('да|нет|можно|можете|могли\\s+бы|пожалуйста|лучше|давайте|у\\s+(?:нас|меня)|от\\s+(?:нас|меня)|нас|меня|байк|мотоцикл|скутер|машин[уаы]|авто|его|е[её]|завтра|сегодня|из|с|yes|no|please|pls|can|could|you|would|like|want|better|the|it|my|our|us|me|from|for|bike|scooter|car|motorbike|tomorrow|today|and|thanks?|we|are|i|am|is'), 'giu');
// Это не адрес: встречный вопрос, приветствие, «узнаю и напишу»
const NOT_PLACE = new RegExp(`${W('сколько|как(?:ой|ая|ое|ие|ую)|когда|почему|зачем|что|кто|есть\\s+ли|можно\\s+ли|позже|попозже|потом|узна\\p{L}*|уточн\\p{L}*|напишу|напишем|сообщу|скажу|отпишусь|подума\\p{L}*|реш(?:у|им|аем)|не\\s+зна\\p{L}*|подожд\\p{L}*|минут\\p{L}*|здравствуйте|привет|добр\\p{L}+\\s+(?:день|утр\\p{L}*|вечер)|депозит\\p{L}*|залог\\p{L}*|оплат\\p{L}*')}|${W('how|what|when|why|who|which|is\\s+there|do\\s+you|does|did|later|let\\s+you\\s+know|let\\s+me|will\\s+(?:tell|write|check|send|know)|\'ll\\s+(?:tell|write|check|send|know)|don\'?t\\s+know|not\\s+sure|wait|minutes?|moment|hello|hi|good\\s+(?:morning|afternoon|evening|day)|deposit|pay(?:ment)?')}|เท่าไหร่|เมื่อไหร่|ทำไม|อะไร|เดี๋ยวบอก|สวัสดี|มัดจำ|多少|什么时候|什么|为什么|你好|稍后|等一下|押金`, 'iu');
/** Время и место из ответа: { time, place, same } */
export function readWhere(text) {
  const raw = String(text || '').trim();
  const link = /https?:\/\/\S+/.exec(raw)?.[0] || '';
  const s = raw.replace(link, ' ');
  const same = SAME.test(s);
  const { time, place } = splitPlace(s.replace(PICKUP_ALL, ' ').replace(SAME, ' '));
  // Остались одни служебные слова («можно у нас, пожалуйста») — места человек не назвал
  const left = place.replace(FILLER, ' ').replace(/[\s,.;:!?–—-]+/g, ' ').trim();
  const named = (left.match(/[\p{L}\d]/gu) || []).length >= 3 ? place.replace(/^(?:(?:да|yes|пожалуйста|please|можно|у\s+нас|у\s+меня|из|from|at|in|в)(?!\p{L})[\s,]*)+/iu, '').replace(/[\s,]*(?:please|пожалуйста)[\s.!]*$/iu, '').trim() : '';
  return { time, place: [NOT_PLACE.test(named) ? '' : named, link].filter(Boolean).join(' ').slice(0, 200), same };
}
const PICKUP_ALL = new RegExp(PICKUP.source, 'giu');

/* ------------------------------------------------------------ Спросить и ответить */

async function placeOfReturn(plate, day) {
  const { withPlaces } = await import('./gameDesk.js');
  return withPlaces([{ kind: 'return', plate, at: `${day}T12:00:00+07:00` }])[0].place;
}
/** Уже известно: сказал клиент, есть в договоре или брони, написал менеджер */
async function known(plate, day, now) {
  const p = planOf(plate, day);
  if (p && p.state !== 'asked') return true;
  return Boolean(await placeOfReturn(plate, day)) || askedByHand(plate, now);
}

/** Дополнить напоминание о возврате вопросом? Слова для текста или null (botReminders.js) */
export async function returnQuestion(r, now = Date.now()) {
  if (!isOn(MODULE) || r.kind !== 'return' || planOf(r.plate, r.day) || await known(r.plate, r.day, now)) return null;
  return { hour: checkoutTime(), fee: deliveryPrices().day };
}
export const returnAsked = (r, now = Date.now()) => savePlan({ plate: r.plate, day: r.day, state: 'asked', chat_key: r.chatKey, asked_at: new Date(now).toISOString() });

const carBy = (p) => vehicleByPlate(p.plate_key) || { plate: p.plate_key, model: '' };
const shown = (p) => carBy(p).model || p.plate_key;
const wordsOf = (p, lang) => ({ what: shown(p), date: longDate(p.day, lang), hour: checkoutTime(), fee: deliveryPrices().day });

/** Записать, что узнали. Возвращает ключ ответа клиенту; null — не наше */
function apply(p, text, how) {
  const save = (x) => savePlan({ plate: p.plate_key, day: p.day, said: String(text).slice(0, 400), by_name: 'клиент', ...x });
  if (how === 'office') { const time = splitPlace(text).time; save({ state: 'office', time, place: null, fee: null }); return 'ret_office'; }
  const got = readWhere(text);
  // Поправка («нет, в 15:00», «другой отель: …») меняет только то, что клиент назвал
  const was = ['where', 'pickup'].includes(p.state) ? p : {};
  const time = got.time || was.time || null;
  const last = lastPlace(carBy(p).plate);
  // Место не назвал — значит, там же, куда привозили: он увидит его в ответе и поправит
  const place = got.place || was.place || last || null;
  // За пределами Пхукета не забираем: говорим сразу и ждём адрес на Пхукете или «привезём в офис»
  if (place && farDelivery(place)) { save({ state: 'where', time, place: null }); return 'ret_far'; }
  if (time && place) { save({ state: 'pickup', time, place, fee: deliveryFee(time, deliveryPrices()) }); return 'ret_pickup'; }
  save({ state: 'where', time, place });
  return time ? 'ret_place' : place ? 'ret_time' : 'ret_where';
}

/** Клиент ответил на вечерний вопрос. true — ответ учтён, дальше сообщение не идёт */
export async function returnReply(chat, text, now = Date.now()) {
  if (!isOn(MODULE)) return false;
  const p = planOfChat(chat.key, now);
  if (!p || !['asked', 'where', 'pickup', 'office'].includes(p.state)) return false;
  const again = p.said === WHICH && now - Date.parse(p.at) < TALK_MS;
  if (p.state === 'asked' && !again && q().lastOut.get(chat.key)?.auto !== 'return') return false;
  if (p.state === 'where' && now - Date.parse(p.at) > TALK_MS) return false;
  const lang = normalizeLanguage(db.getChatLanguage(chat.key) || 'en');
  const how = readHow(text);
  // Уже записали: учитываем только поправку сразу после нашего «Записали…»
  if (p.state === 'pickup' || p.state === 'office') return fix(chat, p, text, how, lang);
  if (how === 'extend') { savePlan({ plate: p.plate_key, day: p.day, state: 'extend', said: String(text).slice(0, 400), by_name: 'клиент' }); return false; }
  // «А шлем можно оставить?» — вопрос, а не адрес: на него ответит обычный бот, а мы ждём дальше
  const where = p.state === 'where' && how !== 'bare' && !(how === null && /[?？]|ไหม|吗/.test(text)) ? readWhere(text) : null;
  let key = null;
  if (how === 'office' || how === 'pickup') key = apply(p, text, how);
  // «Ок» на вопрос из двух вариантов и «заберите, в офис не поедем» — переспрашиваем один раз
  else if (p.state === 'asked' && (how === 'both' || how === 'bare') && !again) { savePlan({ plate: p.plate_key, day: p.day, said: WHICH }); key = 'ret_which'; }
  else if (where && how !== 'both' && (where.time || where.place || where.same)) key = apply(p, text, 'pickup');
  return key ? reply(chat, p, key, lang) : false;
}
async function fix(chat, p, text, how, lang) {
  if (q().lastOut.get(chat.key)?.text !== textOf(p, p.state === 'office' ? 'ret_office' : 'ret_pickup', lang) || how === 'bare' || how === 'both') return false;
  if (how === 'extend') { savePlan({ plate: p.plate_key, day: p.day, state: 'extend', said: String(text).slice(0, 400), by_name: 'клиент' }); return false; }
  const got = how === null && !/[?？]|ไหม|吗/.test(text) && p.state === 'pickup' ? readWhere(text) : {};
  const to = how || (got.time || got.place ? 'pickup' : null);
  if (!to || (to === 'office' && p.state === 'office')) return false;
  const key = apply(p, text, to);
  return key ? reply(chat, p, key, lang) : false;
}
const textOf = (cur, key, lang) => at(lang, key, { ...wordsOf(cur, lang), ...(cur.time ? { time: cur.time } : {}), ...(cur.place ? { place: cur.place } : {}), ...(cur.fee ? { fee: cur.fee } : {}) });
async function reply(chat, p, key, lang) {
  const cur = planOf(p.plate_key, p.day);
  await chat.ui.send(textOf(cur, key, lang));
  if (['pickup', 'office'].includes(cur.state)) logEvent({ module: MODULE, kind: 'return', title: `${cur.state === 'office' ? 'Клиент привезёт сам' : 'Забираем у клиента'}: ${shown(p)} ${p.plate_key}`, text: [cur.time, cur.place].filter(Boolean).join(', '), chatKey: chat.key, plate: p.plate_key });
  return true;
}
/** Разговор ведёт человек, бот молчит: что клиент ответил о возврате, всё равно запоминаем */
export function returnsLate(now = Date.now()) {
  if (!isOn(MODULE)) return 0;
  let n = 0;
  for (const p of plansOpen(now)) {
    if (!heldBy(p.chat_key)) continue;
    for (const m of q().after.all(p.chat_key, p.state === 'asked' ? p.asked_at || p.at : p.at)) {
      const how = readHow(m.text);
      if (how !== 'office' && how !== 'pickup') continue;
      apply(planOf(p.plate_key, p.day), m.text, how);
      n += 1;
    }
  }
  return n;
}

/** Возвраты, по которым никто не знает, привезут технику или забирать: для строки на пульте (apAlerts.js) */
export async function unknownReturns(cars, now = Date.now()) {
  if (!isOn(MODULE)) return [];
  const { dayPlan } = await import('./gameDesk.js');
  const out = [];
  for (const o of hourOf(now) >= EVENING_H ? [0, 1] : [0]) {
    for (const x of dayPlan(cars, now, true, o)) {
      if (x.kind !== 'return' || x.done || Date.parse(x.at) < now || monthHooks.of(x.plate, now)) continue;
      const day = bangkokDay(Date.parse(x.at)), p = planOf(x.plate, day);
      if (await known(x.plate, day, now) && p?.state !== 'where') continue;
      out.push({ o, day, plate: x.plate, model: x.model, vehicleId: cars.find((c) => c.plate === x.plate)?.vehicleId || null, asked: p?.asked_at || null, where: p?.state === 'where' });
    }
  }
  return out;
}
export const plannedFor = (plate, o, now = Date.now()) => planOf(plate, bangkokDay(now + o * DAY_MS));
