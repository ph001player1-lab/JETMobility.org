/**
 * 🤝 Договорились о времени — значит, это задание (решение владельца 02.01.2027, авиационная система).
 *
 * С рабочего телефона клиенту предложили поменять мотоцикл «завтра в 11», он ответил «ok 11 am tomorrow I'll wait». Никто
 * не поставил задание, а ИИ-диспетчер дважды закрыл разговор: «ответ клиенту не нужен». Клиент ждал бы, а везти некому.
 *
 * Время, согласие и дело (поменять, отвезти, забрать) находит код, а не ИИ. Исполнитель есть, если после договорённости:
 *   — задание с этой техникой или этим клиентом кто-то взял, или его переслали курьеру, и он ответил;
 *   — менеджер написал клиенту, что едет сам;
 *   — сотрудник ответил «ок» на вопрос с пульта;
 *   — в группе или в портале уже есть отчёт: поменяли, выдали, вернули.
 * Клиент сам приедет в офис — исполнитель не нужен. Исполнителя нет — тревога «Договорились, а ехать некому» (apAlerts.js), и
 * закрыть такой разговор диспетчер не может (desk.js). Опечатки, русский и английский. Только чтение.
 */
import * as db from './db.js';
import { addDaysIso, bangkokDay, digits, DAY_MS } from './util.js';
import { plateKey } from './fleet.js';
import { unmix, nearest } from './journal/words.js';
import { handRide, rideSaid } from './handRide.js';
import { noReplyNeeded } from './thanksText.js';

const MIN = 60000;
const HOUR = 60 * MIN;
/** Договорённость старше не ищем: «15.12 в 11» пишут и за несколько дней */
const LOOK_MS = 6 * DAY_MS;
/** Время прошло столько назад — дело уже не о том, кто поедет */
const PAST_MS = 3 * HOUR;
/** Раньше искать водителя незачем: задания ставят накануне */
const AHEAD_MS = 36 * HOUR;
/** Сколько ждём согласия после предложенного времени и где ищем дело рядом с ним */
const REPLY_MS = 14 * HOUR;
const NEAR_MS = 3 * HOUR;

const B = '(?<!\\p{L})', E = '(?!\\p{L})';
const re = (s, f = 'iu') => new RegExp(s, f);

/* ------------------------------------------------------------ Время и день в сообщении */

const WORDS = ['tomorrow', 'tonight', 'today', 'morning', 'evening', 'change', 'exchange', 'replace', 'deliver', 'delivery', 'collect', 'pickup', 'office', 'завтра', 'послезавтра', 'сегодня', 'поменять', 'поменяем', 'замена', 'привезем', 'привезти', 'забрать', 'заберем', 'офис', 'офисе'];
/** Нижний регистр, одна азбука в слове, опечатка в знакомом слове исправлена */
const plain = (text) => unmix(String(text || '')).toLowerCase().replace(/[’`]/g, "'").replace(/ё/g, 'е').replace(/\p{L}{5,}/gu, (w) => (WORDS.includes(w) ? w : nearest(w, WORDS) || w));

const DAYS = [
  [re(`${B}(?:после\\s?завтра|day after tomorrow)${E}`), 2],
  [re(`${B}(?:завтра|tomorrow|tomorow|tommorow|tmrw?|tmw)${E}|พรุ่งนี้`), 1],
  [re(`${B}(?:сегодня|today|tonight|this (?:morning|afternoon|evening))${E}|วันนี้`), 0]
];
const MONTH = { jan: 1, янв: 1, feb: 2, фев: 2, mar: 3, мар: 3, apr: 4, апр: 4, may: 5, мая: 5, jun: 6, июн: 6, jul: 7, июл: 7, aug: 8, авг: 8, sep: 9, сен: 9, oct: 10, окт: 10, nov: 11, ноя: 11, dec: 12, дек: 12 };
const MON = Object.keys(MONTH).join('|');
const dateOf = (d, m, from) => {
  for (const y of [Number(from.slice(0, 4)), Number(from.slice(0, 4)) + 1]) {
    const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const gap = (Date.parse(iso) - Date.parse(from)) / DAY_MS;
    if (gap >= 0 && gap <= 14) return iso;
  }
  return null;
};
/** День, названный в сообщении от числа from; null — не назван или назван не один */
function dayIn(s, from) {
  const said = DAYS.filter(([r]) => r.test(s)).map(([, n]) => addDaysIso(from, n));
  // «послезавтра» содержит «завтра»: берём первое совпавшее
  if (/после\s?завтра|day after tomorrow/u.test(s)) return addDaysIso(from, 2);
  const a = re(`(?<![\\d.:])([0-3]?\\d)(?:st|nd|rd|th)?\\s*(?:of\\s+)?(${MON})`).exec(s) || null;
  const b = re(`${B}(${MON})\\p{L}*\\s+([0-3]?\\d)(?!\\d|\\s*(?::|am|pm))`).exec(s);
  const c = /(?<![\d.:])([0-3]?\d)[./]([01]?\d)(?!\d|\s*(?:am|pm))/u.exec(s);
  for (const iso of [a && dateOf(a[1], MONTH[a[2]], from), b && dateOf(b[2], MONTH[b[1]], from), c && dateOf(c[1], c[2], from)]) if (iso) said.push(iso);
  const uniq = [...new Set(said)];
  return uniq.length === 1 ? uniq[0] : null;
}

const hm = (h, m = 0) => (h >= 0 && h < 24 && m >= 0 && m < 60 ? `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}` : null);
/** Час без «утра» и «вечера»: техника ездит днём, «в 3» — это 15:00 */
const day12 = (h) => (h >= 1 && h <= 7 ? h + 12 : h);
/** Время в сообщении: «11 am», «4.30pm», «11:00», «в 11», «at 3», «к трём» не разбираем. Два разных — null */
function timeIn(s) {
  const out = [];
  let rest = s.replace(/(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?m|p\.?m)(?!\p{L})\.?/gu, (all, h, m, ap) => { if (+h >= 1 && +h <= 12) out.push(hm((+h % 12) + (ap[0] === 'p' ? 12 : 0), +(m || 0))); return ' '; });
  rest = rest.replace(/(?<![\d.:])([01]?\d|2[0-3]):([0-5]\d)(?![\d:])/gu, (all, h, m) => { out.push(hm(/^[1-6]$/.test(h) ? +h + 12 : +h, +m)); return ' '; });
  rest = rest.replace(re(`(?<![\\d.:])(\\d{1,2})(?:[.:](\\d{2}))?\\s*(?:час\\p{L}*|ч)?\\s*(утра|вечера|дня)${E}`, 'giu'), (all, h, m, part) => { out.push(hm(part === 'утра' ? +h % 12 : (+h % 12) + 12, +(m || 0))); return ' '; });
  rest = rest.replace(re(`${B}(?:в|к|около|at|around|about|by)\\s+(\\d{1,2})(?:[.](00|1[3-9]|[2-5]\\d))?(?:\\s*(?:час\\p{L}*|ч|o'?clock))?(?![\\d:/%-]|\\.\\d|\\s*(?:\\d|дн|day|сут|hour|min|мин|thb|baht|бат|฿|bike|байк|мото|week|нед|month|мес))`, 'giu'), (all, h, m) => { if (+h <= 23) out.push(hm(day12(+h), +(m || 0))); return ' '; });
  if (re(`${B}(?:noon|полдень)${E}`).test(rest)) out.push('12:00');
  const uniq = [...new Set(out.filter(Boolean))];
  return uniq.length === 1 ? uniq[0] : null;
}

/* ------------------------------------------------------------ О чём речь и согласен ли */

const ACTS = {
  swap: re(`${B}(?:change|changing|exchange|swap(?:ping)?|replace(?:ment)?|помен\\p{L}*|смен(?:ить|им|ю)|замен\\p{L}*|обмен\\p{L}*)${E}`),
  deliver: re(`${B}(?:deliver(?:y|ing)?|bring(?:ing)?|drop\\s+(?:it|the\\s+\\p{L}+)?\\s*off|привез\\p{L}*|довез\\p{L}*|отвез\\p{L}*|достав\\p{L}*|подвез\\p{L}*)${E}`),
  collect: re(`${B}(?:pick\\s*(?:it|the\\s+\\p{L}+|you)?\\s*up|collect(?:ing)?|take\\s+(?:it|the\\s+\\p{L}+)\\s+back|забер\\p{L}*|забрать|забира\\p{L}*)${E}`)
};
/** Клиент приедет сам: исполнитель не нужен */
const COMES = [
  re(`${B}(?:at|to|in|from)\\s+(?:your|the|our|ur)?\\s*(?:office|shop|store|place of yours)${E}`), re(`${B}(?:в|из|до|у\\s+вас\\s+в)\\s+(?:ваш\\p{L}*\\s+|наш\\p{L}*\\s+)?офис\\p{L}*`),
  re(`${B}(?:i|we)(?:'ll|\\s+will|'m|\\s+am|\\s+can)?\\s+(?:come|be\\s+coming|return|bring|pick\\s*(?:it|the\\s+\\p{L}+)?\\s*up)\\s+(?:it\\s+|the\\s+\\p{L}+\\s+)?(?:back|myself|ourselves|to\\s+you)`), re(`${B}(?:сам[аи]?\\s+(?:приед\\p{L}*|подъед\\p{L}*|забер\\p{L}*|привез\\p{L}*)|(?:приед|подъед|забер|привез)\\p{L}*\\s+сам[аи]?)${E}`)
];
const comesHere = (s) => COMES.some((r) => r.test(s));
/** Мы сами пишем «приеду», «привезу в 11»: едет тот, кто пишет */
const SELF = re(`${B}(?:i|me)(?:'ll|\\s+will|'m|\\s+am|\\s+can)\\s+(?:be\\s+(?:there|at\\s+your)|come|coming|arriv\\p{L}*|bring\\p{L}*|deliver\\p{L}*|drive|meet)${E}|${B}(?:я\\s+)?(?:приеду|подъеду|привезу|заберу|буду\\s+у\\s+вас)${E}`);

const YES = re(`${B}(?:ok|okay|okey|oki|yes|yep|yeah|sure|fine|good|great|perfect|agreed?|deal|confirm(?:ed)?|works|i'?ll\\s+(?:wait|be\\s+(?:there|here|home|ready))|see\\s+you|waiting\\s+for\\s+you|да|ага|ок(?:ей)?|окей|хорошо|отлично|супер|договорились|подходит|устраивает|буду\\s+ждать|жд[уе]м?|соглас\\p{L}*|давайте|идет)${E}|ได้|โอเค|ตกลง|👍|👌|✅|🤝|🙏`);
const NO = re(`${B}(?:no|not|don'?t|can'?t|cannot|won'?t|cancel\\p{L}*|too\\s+(?:late|early)|another\\s+(?:time|day)|нет|не|неудобно|отмен\\p{L}*|поздно|рано|перенес\\p{L}*|передума\\p{L}*)${E}|ไม่`);
const SOFT_NO = re(`${B}(?:no\\s+(?:problem|worries|prob|need\\s+to\\s+(?:pay|worry))|не\\s+(?:проблема|вопрос)|нет\\s+проблем)${E}`, 'giu');
const refuses = (s) => NO.test(s.replace(SOFT_NO, ' '));
/** О другом клиенте («Customer will return the bike 4pm»), прайс и отчёт — не предложение этому клиенту */
const OTHER = re(`${B}(?:(?:the\\s+|another\\s+|other\\s+|prev\\p{L}*\\s+)?(?:customer|client|guest)s?|(?:друг\\p{L}*\\s+|предыдущ\\p{L}*\\s+)?клиент\\p{L}*)${E}`);
const REPORT = /(?:^|\n)\s*(?:deposit|rent|delivery|time|from|to|location|contact)[^\n]{0,24}:/iu;
const RANGE = /\d\s*(?:am|pm)?\s*[-–—]\s*\d{1,2}(?::\d{2})?\s*(?:am|pm)|\d{1,2}:\d{2}\s*[-–—]\s*\d{1,2}:\d{2}/iu;
const HOURS = re(`${B}(?:open(?:s|ing)?|close[sd]?|working\\s+hours|работаем|открыт\\p{L}*|закрыт\\p{L}*)${E}`);

const actIn = (s) => Object.keys(ACTS).find((k) => ACTS[k].test(s)) || null;

/**
 * Чем кончился разговор о времени. messages — [{ at, who: 'we' | 'them', text, media }] по порядку (без бота).
 * { act, day, time, at, ours, said, self, more } или null: не договорились, отменили или клиент приедет сам.
 * more — после согласия клиент написал ещё что-то, на что ждёт ответа
 */
export function agreedIn(messages) {
  let offer = null, deal = null, day = null;
  const list = messages.map((m) => ({ ...m, ms: Date.parse(m.at), s: plain(m.text) }));
  for (const [i, m] of list.entries()) {
    if (!m.s.trim() || m.s.length > 700 || REPORT.test(m.text || '')) continue;
    const from = bangkokDay(m.ms);
    const about = m.who === 'we' && OTHER.test(m.s);
    const time = about || RANGE.test(m.s) || HOURS.test(m.s) ? null : timeIn(m.s);
    const named = about ? null : dayIn(m.s, from);
    if (named) day = { iso: named, ms: m.ms };
    const no = refuses(m.s);
    const fresh = offer && offer.who !== m.who && m.ms - offer.ms <= REPLY_MS;
    if (fresh && !no && YES.test(m.s) && (!time || time === offer.time || offer.time === null) && (time || offer.time)) {
      deal = { i, day: named || offer.day, time: time || offer.time, at: m.at, ms: m.ms, ours: offer.who === 'we' ? offer.text : m.text, said: m.who === 'them' ? m.text : offer.text };
      offer = null;
      continue;
    }
    // «Не сможем», «давайте в другой день», «отмена» — прежней договорённости больше нет
    if (no && !time && (deal || offer) && /cancel|another|too |can'?t|cannot|won'?t|отмен|перенес|передума|неудобно|не смож|не получ|не над|not (?:today|tomorrow|need|coming)|don'?t (?:need|come)/u.test(m.s)) { deal = null; offer = null; continue; }
    if (!time) continue;
    // Названо новое время — это предложение: согласие на прежнее больше не в счёт
    const near = day && m.ms - day.ms <= NEAR_MS ? day.iso : null;
    const at = named || near || (Date.parse(`${from}T${time}:00+07:00`) > m.ms - 30 * MIN ? from : addDaysIso(from, 1));
    if (deal && deal.time === time && (!named || named === deal.day)) continue;
    offer = { who: m.who, day: at, time, ms: m.ms, text: m.text };
    deal = null;
  }
  if (!deal) return null;
  // Дело — рядом с договорённостью: в ней самой, перед ней, сразу после
  const around = list.filter((m) => m.s && Math.abs(m.ms - deal.ms) <= NEAR_MS && !(m.who === 'we' && OTHER.test(m.s)) && !REPORT.test(m.text || ''));
  if (around.some((m) => comesHere(m.s))) return null;
  const order = [...around].sort((a, b) => Math.abs(a.ms - deal.ms) - Math.abs(b.ms - deal.ms));
  const act = order.map((m) => actIn(m.s)).find(Boolean) || null;
  if (!act) return null;
  const after = list.slice(deal.i + 1);
  return {
    act: around.some((m) => ACTS.swap.test(m.s)) ? 'swap' : act, day: deal.day, time: deal.time, at: deal.at, ours: deal.ours, said: deal.said,
    self: around.some((m) => m.who === 'we' && SELF.test(m.s) && !/[?？]/.test(m.text || '')) || after.some((m) => m.who === 'we' && rideSaid(m.text) === 'me'),
    more: after.some((m, n) => m.who === 'them' && m.s.trim() && !noReplyNeeded(m.text) && !YES.test(m.s) && !after.slice(n + 1).some((x) => x.who === 'we'))
  };
}

/* ------------------------------------------------------------ Все договорённости сейчас */

let Q = null;
const q = () => Q || (Q = {
  // Рабочий телефон: вся переписка; слова бота отмечены в bot_messages
  phones: db.raw.prepare(`SELECT chat key FROM wp_messages WHERE at >= :from AND at <= :to AND chat LIKE 'wa:work:%' GROUP BY chat HAVING SUM(who = 'we') > 0 AND SUM(who = 'them') > 0`),
  phone: db.raw.prepare(`SELECT w.at, CASE w.who WHEN 'we' THEN 'we' ELSE 'them' END who, w.text, w.media FROM wp_messages w WHERE w.chat = :key AND w.at >= :from AND w.at <= :to
    AND NOT EXISTS (SELECT 1 FROM bot_messages b WHERE b.ext_id = w.id AND b.who = 'bot') ORDER BY w.at, w.n`),
  kind: db.raw.prepare('SELECT kind, name FROM wp_chats WHERE key = ?'),
  chats: db.raw.prepare("SELECT chat_key key FROM bot_messages WHERE at >= :from AND at <= :to AND deleted_at IS NULL AND chat_key NOT LIKE 'wa:work:%' GROUP BY chat_key HAVING SUM(who = 'manager') > 0 AND SUM(who = 'client') > 0"),
  chat: db.raw.prepare("SELECT at, CASE who WHEN 'manager' THEN 'we' ELSE 'them' END who, text, media FROM bot_messages WHERE chat_key = :key AND at >= :from AND at <= :to AND who IN ('manager', 'client') AND deleted_at IS NULL ORDER BY at, id"),
  reported: db.raw.prepare(`SELECT 1 FROM wa_message_plates p JOIN wa_messages m ON m.id = p.message_id WHERE p.plate = ? AND m.ts > ? AND m.ts <= ? AND m.kind IN ('changed', 'return', 'issue') AND m.status != 'ignored' LIMIT 1`),
  portal: db.raw.prepare("SELECT 1 FROM vehicle_events WHERE plate_key = ? AND at > ? AND at <= ? AND undone_at IS NULL AND kind IN ('rent', 'free') LIMIT 1")
});

const tailOf = (p) => digits(p).slice(-8);
const phonesIn = (text) => (String(text || '').match(/\+?\d[\d\s().-]{7,}\d/g) || []).map(tailOf);
const KIND_OFF = new Set(['partner', 'supplier', 'private']);

/** Сообщения разговора без бота за последние дни */
function messagesOf(key, now) {
  const args = { key, from: new Date(now - LOOK_MS).toISOString(), to: new Date(now).toISOString() };
  return /^wa:work:/.test(key) ? q().phone.all(args) : q().chat.all(args);
}

/** Кто едет: { by, how } — взяли; null — некому. tasks — задания пульта (couriersNow) */
async function whoGoes(x, now, tasks) {
  const plate = x.plate ? plateKey(x.plate) : '';
  const same = tasks.filter((t) => ((plate && [t.plate, t.plateTo].some((p) => p && plateKey(p) === plate)) || (x.phone && phonesIn(t.contact).includes(tailOf(x.phone)))));
  const left = Date.parse(`${x.day}T${x.time}:00+07:00`) - now;
  const job = same.find((t) => !t.nobody) || (left > 2 * HOUR ? same[0] : null);
  if (job) return { by: job.run?.by || job.hand?.by || (job.who || [])[0] || '', how: 'task' };
  if (x.self) return { by: 'менеджер', how: 'self' };
  // Слова «еду» клиенту или задание, пересланное курьеру, который ответил
  const ride = handRide({ plate: x.plate || '', contact: x.phone ? `+${digits(x.phone)}` : '', ts: x.at, day: 0 }, now);
  if (ride) return { by: ride.by, how: 'ride' };
  if (plate) {
    const to = new Date(now).toISOString();
    if (q().reported.get(plate, x.at, to) || q().portal.get(plate, x.at, to)) return { by: '', how: 'done' };
  }
  const { tasksOfCard } = await import('./apTasks.js');
  const { readReply } = await import('./apPeople.js');
  for (const card of [`c:${x.chatKey}`, x.vehicleId ? `v:${x.vehicleId}` : null].filter(Boolean)) {
    const t = tasksOfCard(card, now).find((y) => y.kind === 'task' && y.target === 'person' && y.at >= x.at && (y.state === 'taken' || (y.answer && readReply(y.answer.text) === 'ok')));
    if (t) return { by: t.answer?.by || t.name || '', how: 'asked' };
  }
  return null;
}

/** Техника клиента: аренда, которая идёт, или бронь на этот день */
async function vehicleOf(phone, name, day, now) {
  const { dealsOfClient } = await import('./deals.js');
  const list = phone ? dealsOfClient([phone], name || '', { now }) : [];
  const rent = list.find((d) => d.kind === 'rent' && ['active', 'overdue'].includes(d.state)) || null;
  const book = list.find((d) => d.kind === 'booking' && d.from && Math.abs(Date.parse(d.from) - Date.parse(day)) <= DAY_MS) || null;
  const d = rent || book;
  return d ? { plate: d.plate, model: d.model, vehicleId: d.vehicleId, kind: d.kind } : null;
}

async function one(key, now, tasks) {
  const deal = agreedIn(messagesOf(key, now));
  if (!deal) return null;
  const due = Date.parse(`${deal.day}T${deal.time}:00+07:00`);
  if (!Number.isFinite(due) || due < now - PAST_MS || due > now + AHEAD_MS) return null;
  const { chatByKey } = await import('./botChats.js');
  const chat = chatByKey(key);
  const work = /^wa:work:/.test(key), saved = work ? q().kind.get(key) : null;
  const phone = chat?.phone || (/^wa:/.test(key) ? `+${digits(key)}` : '');
  const { senderOf } = await import('./staffSender.js');
  if (KIND_OFF.has(saved?.kind) || senderOf({ channel: chat?.channel || 'whatsapp', phone, chatId: chat?.address || null })) return null;
  // Имя «-» или «.» в WhatsApp — не имя
  const name = [chat?.name, saved?.name].find((v) => /\p{L}/u.test(v || '')) || '';
  const car = await vehicleOf(phone, name, deal.day, now);
  // «Delivery / pick up fee» в прайсе есть всегда: что делать, решает то, что сейчас у клиента. Брони и аренды нет — говорить не о чем
  if (!car) return null;
  const act = car.kind === 'booking' ? 'deliver' : deal.act === 'swap' ? 'swap' : 'collect';
  const x = { ...deal, act, due, chatKey: key, phone, name, plate: car.plate || null, model: car.model || '', vehicleId: car.vehicleId || null };
  return { ...x, who: await whoGoes(x, now, tasks) };
}

/** Договорённость в этом разговоре, по которой ехать некому; нет или исполнитель есть — null */
export async function openAgreement(key, now = Date.now(), tasks = []) {
  if (!key) return null;
  const x = await one(key, now, tasks).catch((err) => { console.error('Agreements: chat not checked:', err.message); return null; });
  return x && !x.who ? x : null;
}
/** Все договорённости, по которым ехать некому */
export async function agreementsNow(now = Date.now(), tasks = []) {
  const args = { from: new Date(now - LOOK_MS).toISOString(), to: new Date(now).toISOString() };
  const out = [];
  for (const { key } of [...q().phones.all(args), ...q().chats.all(args)]) { const x = await openAgreement(key, now, tasks); if (x) out.push(x); }
  return out;
}
