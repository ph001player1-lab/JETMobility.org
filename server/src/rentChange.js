/**
 * 🔁 Замена техники или перенос дня посреди аренды: проверяет код, а не ИИ (решение владельца 01.01.2027, авиационная
 * система). Клиент просит поменять мотоцикл или сдвинуть день — до ответа сервер смотрит в календарь портала:
 *   — что у клиента сейчас и до какого дня, какая техника за ним записана дальше;
 *   — в какие из ближайших рабочих дней обе машины свободны: новая — от замены до конца срока, старая — до замены;
 *   — есть ли разница в цене по прайсу.
 * Клиенту бот называет только подходящий день (или никакого), менеджеру в заявку уходит всё с номерами.
 * Автопрокат сюда не входит: источник — портал и рабочая группа. Только чтение.
 */
import * as db from './db.js';
import { bangkokDay, digits, DAY_MS } from './util.js';
import { recentMessages } from './botOutgoing.js';
import { requestOfChat } from './aiClientData.js';
import { samePhone } from './phoneMatch.js';
import { isDayOff } from './daysOff.js';
import { daysIn } from './daySpeak.js';
import { quoteDetail } from './pricing.js';
import { pricingNow } from './fleet.js';
import { J, L } from './phrase.js';

const HOUR = 3600000;
/** Разговор о замене: сообщения клиента за 12 часов («Подойдёт», «в 17:00» — ответы на тот же вопрос) */
const TALK = 12 * HOUR;
/** Сколько ближайших рабочих дней проверяем */
const DAYS = 5;

const WANTS = [
  /(?<!\p{L})(?:п[оа]|об|раз)м[еи]н\p{L}*|(?<!\p{L})м[еи]ня(?:ть|ем|ю|л[аи]?|йте)(?:ся)?(?!\p{L})|(?<!\p{L})зам[еи]н\p{L}*|(?<!\p{L})пересад\p{L}*|(?<!\p{L})пересе[сл]\p{L}*|(?<!\p{L})пер[еи]н[оёе][сш]\p{L}*|(?<!\p{L})(?:с|пере)дви[нг]\p{L}*|(?<!\p{L})отлож\p{L}*|(?<!\p{L})пр[оа]дл\p{L}*|(?<!\p{L})вместо(?!\p{L})/iu,
  /\b(?:swap\w*|switch\w*|chang(?:e|es|ed|ing)|chenge|exchang\w*|replac\w*|postpon\w*|resch?edul\w*|extend\w*|extention|extension|prolong\w*|instead|another\s+(?:bike|scooter|car|motorbike)|move\s+(?:it|the|to|my))\b/i,
  /เปลี่ยน|เลื่อน|ต่อ(?:เวลา|สัญญา|อีก)|แลก/u, /换|改(?:期|到|成)|延期|延长|推迟|续租/u
];
/** Просит заменить технику, перенести день или продлить (опечатки, RU, EN, TH, ZH) */
export const asksChange = (text) => { const s = String(text || ''); return WANTS.some((re) => re.test(s)); };

const isoOf = (o, now) => new Date(Date.parse(`${bangkokDay(now)}T00:00:00Z`) + o * DAY_MS).toISOString().slice(0, 10);
const noOf = (iso, now) => Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${bangkokDay(now)}T00:00:00Z`)) / DAY_MS);

let Q = null;
const q = () => Q || (Q = {
  requests: db.raw.prepare("SELECT * FROM requests WHERE created_at >= ? AND merged_into IS NULL AND archived_at IS NULL AND kind IS NOT 'question' ORDER BY id DESC LIMIT 500")
});

/** Отрезки этого клиента: по номеру телефона (чата и его заявок) и по брони, привязанной к его заявке */
async function ownSegs(rows, chat, now) {
  const list = q().requests.all(new Date(now - 180 * DAY_MS).toISOString()).filter((r) => requestOfChat(r, chat));
  const phones = [...new Set([chat.phone, ...list.map((r) => r.client_phone)].filter(Boolean))];
  const linked = new Set();
  if (list.length) {
    const { lightDeals } = await import('./requestDeals.js');
    for (const d of lightDeals(list, now).values()) {
      if (d.linked?.ref) linked.add(String(d.linked.ref));
      if (d.booking?.plate && d.booking.from && d.booking.state !== 'cancelled') linked.add(`${digits(d.booking.plate)}|${String(d.booking.from).slice(0, 10)}`);
    }
  }
  const mine = [];
  for (const row of rows) for (const s of row.segs) {
    if (s.k === 's' || s.ws || (s.b !== null && s.b < -1)) continue;
    const phone = s.client?.phone && phones.some((p) => samePhone(p, s.client.phone, { aIntl: p === chat.phone && chat.channel === 'whatsapp' }));
    if (phone || linked.has(String(s.ref)) || linked.has(`${digits(row.plate)}|${isoOf(s.a, now)}`)) mine.push({ row, s });
  }
  return mine;
}

/** Почему технику нельзя отдать с дня a по день b: [{ kind: 'out'|'back'|'late'|'booked'|'fix', day }] */
function hurdles(row, mine, a, b) {
  const out = [];
  for (const s of row.segs) {
    if (mine.includes(s)) continue;
    if (s.k === 's') { if (row.group === 'fix' && (row.repairUntil === null || row.repairLate || row.repairUntil >= a)) out.push({ kind: 'fix', day: row.repairUntil }); continue; }
    if (s.b !== null && s.b < 0) { if (s.k === 'r') out.push({ kind: 'late', day: s.b }); continue; }
    if (s.k === 'r' && s.a <= 0 && (s.b === null || s.b >= a)) out.push({ kind: s.b === a ? 'back' : 'out', day: s.b });
    else if (s.a < b && (s.b === null || s.b > a) && s.a > 0) out.push({ kind: 'booked', day: s.a });
  }
  return out;
}

/** Доплата за дни после замены: разница по прайсу, ступень — по всему сроку. null — цену не посчитать */
function extraPay(current, target, a, b, whole, now) {
  const pricing = pricingNow();
  const at = (row) => quoteDetail(pricing, digits(row.plate), isoOf(a, now), isoOf(b, now), whole);
  const x = at(current), y = at(target);
  return x && y ? { perDay: y.perDay - x.perDay, total: y.total - x.total, days: y.days } : null;
}

/**
 * Проверка по базе: null — клиент ни о какой замене не просит или аренды и брони у него нет. Иначе
 * { current, target, end, days: [{ day, ok, why }], ok: [дни], asked: [дни, которые назвали клиент или менеджер], extra }
 */
export async function checkChange(chat, text = '', { now = Date.now(), rows = null, talk = TALK } = {}) {
  // «Завтра» считаем от дня, когда это написали
  const said = [{ who: 'client', text, at: new Date(now).toISOString() }, ...recentMessages(chat.key, 20).filter((m) => ['client', 'manager'].includes(m.who) && now - Date.parse(m.at) < talk)];
  if (!said.some((m) => m.who === 'client' && asksChange(m.text))) return null;
  const { fleetRows } = await import('./pultFacts.js');
  const fleet = rows || await fleetRows(now);
  const mine = await ownSegs(fleet, chat, now);
  const current = mine.filter((x) => x.s.k === 'r' && x.s.a <= 0).sort((x, y) => (y.s.b ?? 999) - (x.s.b ?? 999))[0] || mine.filter((x) => x.s.k === 'b').sort((x, y) => x.s.a - y.s.a)[0];
  if (!current) return null;
  // Чем заменить: техника, которая за клиентом уже записана дальше
  const target = mine.filter((x) => x.s.k === 'b' && x.row.id !== current.row.id).sort((x, y) => x.s.a - y.s.a)[0] || null;
  const own = mine.map((x) => x.s);
  const ends = own.map((s) => s.b).filter((b) => b !== null);
  const end = Math.max(0, ...ends);
  const asked = [...new Set(said.flatMap((m) => daysIn(m.text, Date.parse(m.at))))].sort();
  const days = [];
  const look = (o) => {
    const day = isoOf(o, now);
    if (days.some((x) => x.day === day)) return;
    const why = [];
    if (isDayOff(day)) why.push({ kind: 'closed' });
    // Старую клиент держит до замены: её не должен ждать другой
    for (const h of hurdles(current.row, own, 0, Math.max(o, target ? o : end))) if (h.kind === 'booked' && h.day < (target ? o : Math.max(o, end))) why.push({ ...h, plate: current.row.plate });
    if (target) for (const h of hurdles(target.row, own, o, Math.max(end, o + 1))) why.push({ ...h, plate: target.row.plate });
    days.push({ day, ok: !why.length, why });
  };
  for (const d of asked) { const o = noOf(d, now); if (o >= 0 && o <= 60) look(o); }
  for (let o = 0, n = 0; o <= 20 && n < DAYS; o += 1) if (!isDayOff(isoOf(o, now))) { look(o); n += 1; }
  days.sort((x, y) => x.day.localeCompare(y.day));
  const from = days.find((x) => x.ok)?.day || days.find((x) => !x.why.some((w) => w.kind === 'closed'))?.day;
  const a = from ? noOf(from, now) : 0;
  const start = Math.min(...own.map((s) => s.a));
  return {
    current: { plate: current.row.plate, model: current.row.model, until: current.s.b === null ? null : isoOf(current.s.b, now), rent: current.s.k === 'r' },
    target: target ? { plate: target.row.plate, model: target.row.model, from: isoOf(target.s.a, now), until: target.s.b === null ? null : isoOf(target.s.b, now) } : null,
    end: isoOf(end, now), days, ok: days.filter((x) => x.ok).map((x) => x.day), asked,
    extra: target && a <= end ? extraPay(current.row, target.row, a, end, end - start + 1, now) : null
  };
}

/* ------------------------------------------------------------ Словами */

const dm = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
const num = (n) => new Intl.NumberFormat('ru-RU').format(Math.abs(Math.round(n))).replace(/\s/g, ' ');
const SAY = {
  ru: {
    // L`…` — чтобы портал показал строку на своём языке (phrase.js)
    head: 'Проверено по календарю', now: (c) => { const v = `${c.model} ${c.plate}`, till = c.until ? L` до ${dm(c.until)}` : ''; return c.rent ? L`у клиента ${v}${till}` : L`бронь клиента ${v}${till}`; },
    next: (t) => L`замена на ${`${t.model} ${t.plate}`}${t.until ? L` до ${dm(t.until)}` : ''}`,
    ok: (l) => L`подходят дни: ${l.map(dm).join(', ')}`, none: 'ни один из ближайших дней пока не подходит', day: (d, why) => L`${dm(d)} – ${why}`,
    closed: 'офис закрыт', out: (p, d) => L`${p} у другого клиента${d ? L` до ${d}` : ''}`, back: (p) => L`${p} в этот день только возвращают`, late: (p) => L`${p}: возврат прошлого клиента не записан`,
    booked: (p, d) => L`${p} с ${d} ждёт другой клиент`, fix: (p) => L`${p} в ремонте`, same: 'цена за день одинаковая, доплаты за аренду нет', more: (x) => L`доплата по прайсу ${num(x.total)} ฿ за ${x.days} дн.`, less: (x) => L`по прайсу дешевле на ${num(x.total)} ฿ за ${x.days} дн.`
  },
  en: {
    head: 'Checked with the calendar', now: (c) => `${c.rent ? 'client has' : 'client booked'} ${c.model} #${c.plate}${c.until ? ` until ${dm(c.until)}` : ''}`, next: (t) => `change to ${t.model} #${t.plate}${t.until ? ` until ${dm(t.until)}` : ''}`,
    ok: (l) => `days that fit: ${l.map(dm).join(', ')}`, none: 'none of the next days fits yet', day: (d, why) => `${dm(d)} – ${why}`,
    closed: 'office closed', out: (p, d) => `#${p} is with another client${d ? ` until ${d}` : ''}`, back: (p) => `#${p} comes back only that day`, late: (p) => `#${p}: return by the previous client is not recorded`,
    booked: (p, d) => `#${p} is booked by another client from ${d}`, fix: (p) => `#${p} is in repair`, same: 'same price per day, no extra rent', more: (x) => `extra by the price list ${num(x.total)} thb for ${x.days} days`, less: (x) => `cheaper by the price list by ${num(x.total)} thb for ${x.days} days`
  }
};

const reasons = (S, list, now) => list.map((w) => (w.kind === 'closed' ? S.closed : S[w.kind](w.plate, w.day === null || w.day === undefined ? '' : dm(isoOf(w.day, now))))).filter((x, i, a) => a.indexOf(x) === i).join(', ');

/** Строка для менеджера и пульта: с номерами и причинами */
export function changeNote(c, lang = 'ru', now = Date.now()) {
  if (!c) return '';
  const S = SAY[lang] || SAY.en;
  const bad = c.days.filter((d) => !d.ok && (c.asked.includes(d.day) || !c.ok.length)).slice(0, 3);
  const pay = c.extra ? (!c.extra.total ? S.same : c.extra.total > 0 ? S.more(c.extra) : S.less(c.extra)) : '';
  const list = [[S.now(c.current), c.target ? S.next(c.target) : ''].filter(Boolean).join(', '), c.ok.length ? S.ok(c.ok) : S.none, ...bad.map((d) => S.day(d.day, reasons(S, d.why, now))), pay];
  return L`${S.head}: ${L`${J(list, '; ')}.`}`;
}

/** Блок для ИИ: без номеров и других клиентов — только дни, которые можно называть */
export function changeForAi(c) {
  if (!c) return '';
  return [
    `Change of this client's rental, checked by the system right now: the client ${c.current.rent ? 'has' : 'has booked'} ${c.current.model}${c.current.until ? ` until ${dm(c.current.until)}` : ''}${c.target ? `, the next vehicle planned for them is ${c.target.model}` : ''}.`,
    c.ok.length ? `Days you may name for the change: ${c.ok.map(dm).join(', ')}. Any other day does not fit.` : 'No day is confirmed by the calendar yet: do NOT name or suggest any day.',
    `Rules: never offer or confirm another day, never say why it does not fit, never promise there is no extra payment; a manager confirms the change. ${c.ok.length ? '' : 'Say that a manager will check the vehicles and write the exact day and time here. '}If the client names a day themselves, pass it to the manager without saying it suits us.`
  ].join('\n');
}
