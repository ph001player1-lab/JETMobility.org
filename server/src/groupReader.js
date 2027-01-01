/**
 * ============================================================================
 * 📖 Отчёты рабочей группы: первым читает ИИ, сразу (решение владельца 24.12)
 * ============================================================================
 * Люди пишут отчёты с ошибками («3.01.217», «Reservation», «Depositv»), а код ищет точные слова. Поэтому:
 *  1. Сообщение записано (код — черновик, чтобы портал не ждал) → через 15 секунд тишины его читает ИИ Аналитика.
 *     Он видит отчёт вместе с тем, что портал знает о машине: аренды, брони, клиенты (последние 4 цифры телефона),
 *     Автопрокат, — и прошлые сообщения автора: поправку «Correction …» относит к тому отчёту, который исправляют.
 *     Поправку номера («Correction / Honda CRV #7323») код вносит ещё до ИИ (analystPlates.js: correctPlate).
 *  2. Здравый смысл проверяет код (senseOf): есть ли такой госномер и та ли модель, есть ли такая дата в тексте
 *     и не прошла ли она, сходятся ли дни и сумма, тот ли клиент.
 *  3. Всё сошлось и ИИ уверен на 90% и больше — запись исправлена сама («Сделал сам», «Отменить»).
 *  4. Сомнение — вопрос автору ответом на его отчёт, сразу, с готовыми вариантами. Владельцу такие вопросы не идут.
 *  5. ИИ недоступен (выключен, лимит, ошибка) — остаётся запись кода; ИИ прочитает позже: каждые 5 минут — отчёты
 *     за сутки, 4 раза в день — всё непроверенное за 60 дней (analystObserver.js).
 * ============================================================================
 */
import * as db from './db.js';
import { DAY_MS } from './util.js';
import { aiAllowed } from './itSettings.js';
import { listVehicles } from './fleetStore.js';
import { canonKey } from './plateAlias.js';
import { twinText } from './plateTwins.js';
import { statusHistories, contactOf, sameModel, modelKey, invalidateStatuses } from './vehicleStatus.js';
import { portalSnapshotNow, getPortalSnapshot, invalidateFleet } from './fleet.js';
import { recordOf, numberInText, checkObserver, plateFixOf, recheckMessage } from './analystObserver.js';
import { dateInText, isBack, onlyMissing } from './reportProof.js';
import { saysVehicle } from './vehicleNames.js';
import { quotedMessage } from './quotedReport.js';

/** Тишина после сообщения: люди шлют отчёт частями и сразу правят */
export const READ_WAIT_MS = 15000;
const READ_MAX_MS = 60000;
const BUSY_RETRY_MS = 10000;
/** Вопрос «чего не хватает в отчёте» ждёт чтения ИИ не дольше */
const HOLD_MS = 3 * 60000;
const PREV = 4;

let Q = null;
const q = () => Q || (Q = {
  prev: db.raw.prepare(`SELECT id, ts, kind, status, text, data FROM wa_messages WHERE author = ? AND ts < ? AND ts >= ? AND source = 'live'
    AND TRIM(COALESCE(text, '')) != '' AND instr(text, '[portal ') = 0 AND kind != 'media' ORDER BY ts DESC LIMIT ?`),
  msg: db.raw.prepare('SELECT id, ts, kind, status, text, data, author, repeat_of FROM wa_messages WHERE id = ?'),
  question: db.raw.prepare("SELECT question FROM analyst_questions WHERE msg_id = ? AND state IN ('asked', 'answered', 'unclear') ORDER BY id DESC LIMIT 1"),
  checked: db.raw.prepare('SELECT 1 FROM analyst_obs_checks WHERE message_id = ?'),
  hypByKey: db.raw.prepare("SELECT id FROM analyst_hypotheses WHERE key = ? AND state = 'open'"),
  unread: db.raw.prepare(`SELECT 1 FROM wa_messages m WHERE m.source = 'live' AND m.ts > ? AND m.repeat_of IS NULL
    AND m.kind NOT IN ('media', 'question', 'shift_start', 'shift_end') AND instr(COALESCE(m.text, ''), '[portal ') = 0
    AND m.edited_by IS NULL AND m.id NOT IN (SELECT message_id FROM analyst_obs_checks) LIMIT 1`)
});

const BKK_MS = 7 * 3600000;
const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const dayOf = (ms) => new Date(ms + BKK_MS).toISOString().slice(0, 10);
const dayNum = (d) => Math.round(Date.parse(`${d}T00:00:00Z`) / DAY_MS);
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(v));
const digits = (v) => String(v || '').replace(/\D/g, '');

/** Телефоны в тексте для ИИ — только последние 4 цифры: по ним видно, тот же клиент или другой */
export const maskPhones = (s) => String(s || '').replace(/\+?\d[\d\s()-]{7,}\d/g, (x) => {
  const d = digits(x);
  return d.length >= 8 ? `[phone …${d.slice(-4)}]` : x;
});
/** Текст отчёта вместе с тем, что автор дописал ответом боту */
export const textOf = (row) => {
  const add = parse(row.data, {}).analystAdd;
  return add ? `${row.text || ''}\n${add}` : String(row.text || '');
};

/* ------------------------------------------------------------ Что портал знает */

const who = (x) => {
  const c = x?.client || x?.contact || null;
  const d = digits(c?.phone);
  return d.length >= 8 ? `client …${d.slice(-4)}` : c?.name ? `client ${clip(c.name, 24)}` : 'client unknown';
};
/** Госномера из записи и из текста (#1234), нынешние номера машин */
function platesOf(row, rec) {
  const list = [...rec.main, rec.from, rec.to, ...[...twinText(row.text).matchAll(/#\s?(\d{2,5})\b/g)].map((m) => m[1])];
  return [...new Set(list.filter(Boolean).map((p) => canonKey(String(p))))].slice(0, 4);
}

/** Одной цифрой отличается (или две соседние переставлены) */
function nearPlate(a, b) {
  if (a.length !== b.length || a === b) return false;
  const diff = [...a].map((c, i) => (c === b[i] ? -1 : i)).filter((i) => i >= 0);
  return diff.length === 1 || (diff.length === 2 && diff[1] === diff[0] + 1 && a[diff[0]] === b[diff[1]] && a[diff[1]] === b[diff[0]]);
}

const nameOf = (v) => clip([v.brand, v.model].filter(Boolean).join(' '), 40);

/** Прошлые сообщения автора за сутки и то, на которое он ответил: P1, P2… (новые — первые) */
export function previousOf(row) {
  const ts = Date.parse(row.ts);
  const list = q().prev.all(row.author || '', row.ts, new Date(ts - DAY_MS).toISOString(), PREV);
  // Ответили на альбом — значит, на отчёт с этими фото (quotedReport.js)
  const quoted = quotedMessage(row.quoted_id);
  if (quoted && !list.some((x) => x.id === quoted.id) && String(quoted.text || '').trim() && !String(quoted.text).includes('[portal ')) list.unshift(quoted);
  return list.slice(0, PREV + 1);
}

/**
 * Что портал знает об отчёте — строками для ИИ: машины (аренды, брони, Автопрокат), прошлые сообщения автора,
 * наш вопрос по этому сообщению. То, что записано из самого сообщения, не показываем: это и проверяем
 */
export function contextOf(row, { now = Date.now(), snap = portalSnapshotNow() } = {}) {
  const out = [];
  const rec = recordOf(row);
  const at = Date.parse(row.ts);
  const hist = statusHistories(now);
  const fleet = listVehicles();
  const near = (from, to) => from < at + 120 * DAY_MS && to > at - 45 * DAY_MS;
  const fixed = plateFixOf(row.id);
  for (const key of platesOf(row, rec)) {
    const v = fleet.find((x) => canonKey(String(x.plate)) === key);
    if (fixed?.was && canonKey(String(fixed.was)) === key) {
      out.push(`#${key} in the text is the author's mistake: the vehicle is #${fixed.now} (already corrected in the record, the plate is right)`);
      continue;
    }
    if (!v) {
      const like = fleet.filter((x) => nearPlate(digits(x.plate), key)).slice(0, 4).map((x) => `#${x.plate} ${nameOf(x)}`);
      out.push(`#${key}: no such vehicle in the fleet${like.length ? `; similar plates: ${like.join(', ')}` : ''}`);
      continue;
    }
    const h = hist.get(key);
    const items = [];
    const mine = (x) => x.src === 'group' && x.ref === row.id;
    for (const r of [...(h?.rents || []), ...(h?.rent ? [{ ...h.rent, from: h.rent.start, to: null }] : [])]) {
      if (mine(r)) continue;
      const end = r.to || (isDay(r.until) ? Date.parse(r.until) : now);
      if (near(r.from, end)) items.push(`rent ${dayOf(r.from)}…${r.to ? `${dayOf(r.to)} (returned)` : r.until || '? (still rented)'} ${who(r)}`);
    }
    for (const b of (h?.allBookings || []).filter((x) => !mine(x) && near(Date.parse(x.from), Date.parse(x.to)))) {
      items.push(`${b.cancelled ? 'cancelled booking' : 'booking'} ${b.from}…${b.to} ${who(b)}`);
    }
    const c = (snap?.cars || []).find((x) => canonKey(String(x.plate)) === key);
    const ws = (c?.wsBook || []).map((x) => `${x.from}…${x.to || '?'}`);
    out.push(`#${v.plate} ${nameOf(v)}: ${items.slice(-6).join('; ') || 'no rents or bookings near these dates'}${ws.length ? `; Avtoprokat bookings: ${ws.slice(0, 4).join(', ')}` : ''}`);
  }
  const quoted = quotedMessage(row.quoted_id)?.id;
  previousOf(row).forEach((p, i) => {
    const r = recordOf(p);
    const plate = r.to || r.main[0];
    out.push(`P${i + 1} (earlier message of the author, ${String(new Date(Date.parse(p.ts) + BKK_MS).toISOString()).slice(5, 16).replace('T', ' ')}${p.id === quoted ? ', this message replies to it' : ''}; recorded as ${r.kind}${plate ? ` #${plate}` : ''}${r.dFrom ? ` ${r.dFrom}…${r.dTo || '?'}` : ''}): """${maskPhones(clip(p.text, 350))}"""`);
  });
  const asked = q().question.get(row.id)?.question;
  if (asked) out.push(`Our bot asked the author about this message: """${clip(asked, 200)}"""`);
  return out;
}

/* ------------------------------------------------------------ Здравый смысл */

export { dateInText };

const spanOf = (r) => (isDay(r.dFrom) && isDay(r.dTo) ? dayNum(r.dTo) - dayNum(r.dFrom) : null);

/** Модель из отчёта — про эту машину: «vulcan 650» ≈ «Kawasaki Vulcan S 650» (все слова от 3 знаков есть в названии) */
function modelFits(said, names, v, fleet) {
  if (sameModel(said, names)) return true;
  // Как пишут люди: «Tracer900», «HD Sposter», «адвшка»
  if (saysVehicle(said, v, fleet)) return true;
  const words = (String(said).toLowerCase().match(/\p{L}+|\d+/gu) || []).filter((w) => w.length >= 3);
  return words.length > 0 && names.some((n) => { const k = modelKey(n); return words.every((w) => k.includes(w)); });
}

/**
 * Какую модель отчёт называет у этого номера. У замены две машины и две модели: модель старой к новой не относится
 * («From: R.E Meteor350 #3652», «To: vulcan 650: 6907»). Модель из шапки — только у первой машины отчёта: у машины,
 * на которую клиент пересядет, она своя (решение 29.12). Не названа — null: сверять не с чем
 */
function modelFor(row, fix, plate) {
  const same = (x) => canonKey(String(x)) === canonKey(String(plate));
  const own = (parse(row.data, {}).plates || []).find((x) => x.model && same(x.plate))?.model;
  if (own) return own;
  if (!(fix.from || fix.to) && same(fix.parts?.[0]?.plate || fix.main[0] || plate)) return fix.model;
  const part = (fix.parts || []).find((p) => p.plate && p.model && same(p.plate));
  if (part) return part.model;
  const line = textOf(row).split('\n').find((l) => new RegExp(`(?<![\\d.,/])${digits(plate)}(?!\\d|[.,/]\\d)`).test(l));
  const words = line && line.slice(0, line.search(new RegExp(`(?<![\\d.,/])${digits(plate)}(?!\\d|[.,/]\\d)`))).replace(/^\W*(from|to)\b/i, '').replace(/[^\p{L}\p{N} ]+/gu, ' ').trim();
  return words && /\p{L}{3}/u.test(words) ? words : null;
}

/**
 * Сходится ли новая запись (fix) со здравым смыслом. diff — что меняем. Пустой список — всё сошлось, иначе коды:
 * plate — номера нет в парке или не та модель; client — машину держит другой клиент; order — «по» раньше «с»;
 * past — даты уже прошли или дальше года; date — такой даты в тексте нет; days — дни не сходятся с датами;
 * sum — сумма не сходится с ценой за день
 */
export function senseOf(row, fix, diff, { now = Date.now() } = {}) {
  const bad = new Set();
  // Какая именно машина не сошлась — о ней и спросим (решение 29.12: спрашивали о первой, а сомневались во второй)
  let odd = null;
  const text = textOf(row);
  const f = parse(row.data, {}).fields || {};
  const has = (...k) => k.some((x) => diff.includes(x));
  if (has('plate', 'plateFrom', 'plateTo', 'parts')) {
    const fleet = listVehicles();
    // Только номера, которые меняем: остальное записано как было
    const fresh = [...(has('plate', 'parts') ? [...fix.main, fix.from, fix.to] : []), has('plateFrom') && fix.from, has('plateTo') && fix.to];
    for (const p of [...new Set(fresh.filter(Boolean))]) {
      const v = fleet.find((x) => canonKey(String(x.plate)) === canonKey(String(p)));
      if (!v) { bad.add('plate'); odd ||= { plate: String(p) }; continue; }
      const model = modelFor(row, fix, p);
      if (model && !modelFits(model, [nameOf(v), v.clientModel, v.model].filter(Boolean), v, listVehicles())) {
        bad.add('plate');
        odd ||= { plate: String(p), said: clip(model, 40), ours: nameOf(v) };
      }
      // Номера нет в тексте — ИИ догадался по машине: не тот клиент — не догадка, а ошибка
      const named = numberInText(digits(p), text);
      const mine = digits(contactOf(f.contact)?.phone).slice(-8);
      const h = statusHistories(now).get(canonKey(String(p)));
      const others = [h?.rent, ...(h?.bookings || [])].filter((x) => x && !(x.src === 'group' && x.ref === row.id))
        .map((x) => digits((x.client || x.contact)?.phone).slice(-8)).filter((x) => x.length === 8);
      if (!named && !(mine.length === 8 && others.includes(mine))) { bad.add('client'); odd ||= { plate: String(p) }; }
    }
  }
  const day = dayOf(Date.parse(row.ts));
  if (isDay(fix.dFrom) && isDay(fix.dTo) && fix.dTo < fix.dFrom) bad.add('order');
  if (has('parts') && fix.parts?.some((p) => dayNum(p.from) > dayNum(day) + 400 || p.to < addDays(day, -1))) bad.add('past');
  if (has('dFrom', 'dTo')) {
    const far = (d) => isDay(d) && (dayNum(d) > dayNum(day) + 400 || dayNum(d) < dayNum(day) - 370);
    if (far(fix.dFrom) || far(fix.dTo) || (['booking', 'issue', 'extension'].includes(fix.kind) && isDay(fix.dTo) && fix.dTo < day)) bad.add('past');
    const span = spanOf(fix);
    const exact = Number(f.days) > 0 && span !== null && (span === Number(f.days) || span === Number(f.days) - 1);
    for (const [k, d] of [['dFrom', fix.dFrom], ['dTo', fix.dTo]]) if (diff.includes(k) && !exact && !dateInText(d, text)) bad.add('date');
    if (Number(f.days) > 0 && span !== null && !exact) bad.add('days');
  }
  if (has('rent') && fix.rent && f.perDay?.amount && Number(f.days) > 0 && (f.perDay.currency || 'THB') === fix.rent.currency) {
    const want = f.perDay.amount * Number(f.days);
    if (Math.abs(want - fix.rent.amount) > want * 0.1) bad.add('sum');
  }
  // Какая машина не сошлась — рядом со списком, но не в нём: список сравнивают и хранят как есть
  return Object.defineProperty([...bad], 'odd', { value: odd || null });
}

const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/**
 * Отчёт прочитан верно, но сам себе противоречит: «10 days», а даты на 22 дня; «по» раньше «с». Что тогда верно —
 * знает только автор: { dTo } — дата по числу дней (вариант ответа), или null
 */
export function selfDoubt(row, rec, habit = null) {
  if (!['booking', 'issue', 'extension'].includes(rec.kind)) return null;
  const f = parse(row.data, {}).fields || {};
  const days = Number(f.days);
  if ((f.blocks || []).length || !(days > 0 && days <= 400)) return null;
  const span = spanOf(rec);
  if (span === null || Math.abs(span - days) <= 1 || span === days - 1) return null;
  // Сколько дней — столько и дат, если автор не считает сутками
  const to = addDays(rec.dFrom, days + (habit ?? -1));
  return to < rec.dFrom ? null : { dTo: to, days, span };
}

/* ------------------------------------------------------------ Вопрос автору */

const KIND_EN = { booking: 'booking', cancel: 'booking cancelled', issue: 'rental start', extension: 'extension', return: 'return', changed: 'vehicle change', payment: 'payment',
  service: 'repair', pickup_task: 'pick-up task', change_task: 'vehicle change task', reschedule: 'new date or time', expense: 'expense', expense_report: 'expense report', income: 'income',
  note: 'not a report, nothing to record' };
const CUR = { THB: '฿', USD: '$', EUR: '€', RUB: '₽' };
const dmy = (d) => `${d.slice(8)}.${d.slice(5, 7)}.${d.slice(2, 4)}`;
const moneyEn = (m) => `${Number(m.amount).toLocaleString('en-US')} ${CUR[m.currency] || m.currency || '฿'}`;
/** Как сотрудники называют эти деньги: при возврате залог отдают, а доставка — это забор */
const moneyName = (k, kind) => (k === 'rent' ? 'rent' : isBack(kind) ? { deposit: 'deposit returned', delivery: 'pick-up fee' }[k] : k);
const spanEn = (r) => (isDay(r.dFrom) && isDay(r.dTo) ? `${dmy(r.dFrom)}–${dmy(r.dTo)}` : isDay(r.dFrom) ? `from ${dmy(r.dFrom)}, no return date` : isDay(r.dTo) ? `until ${dmy(r.dTo)}` : '');

/** Аренда с пересадками: «#4596 04.01–10.01 → #284 10.01–24.01 → #4596 24.01–04.02» */
const partsEn = (list) => list.map((p) => `${p.plate ? `#${p.plate}` : p.model || '#?'} ${dmy(p.from).slice(0, 5)}–${dmy(p.to).slice(0, 5)}`).join(' → ');
/** Суммы, пробег и топливо, которыми варианты отличаются */
function sumsEn(rec, diff, kind) {
  const out = ['rent', 'deposit', 'delivery'].filter((k) => diff.includes(k) && rec[k]).map((k) => `${moneyName(k, kind)} ${moneyEn(rec[k])}`);
  if (diff.includes('km') && rec.km) out.push(`mileage ${Number(rec.km).toLocaleString('en-US')} km`);
  if (diff.includes('fuel') && rec.fuel !== null && rec.fuel !== undefined) out.push(`fuel ${rec.fuel}%`);
  return out;
}

/** Запись словами — только то, чем варианты отличаются и что в ней есть: «booking · #181 · 03.01.27–07.01.27» */
function recordWords(rec, diff, kind = rec.kind) {
  const has = (...k) => k.some((x) => diff.includes(x));
  if (rec.kind === 'note') return KIND_EN.note;
  const out = [];
  if (has('kind')) out.push(KIND_EN[rec.kind] || 'another report');
  if (has('plate', 'plateFrom', 'plateTo', 'kind', 'parts')) {
    if ((rec.from || rec.to) && !rec.main.length) out.push(`${rec.from ? `#${rec.from}` : 'old vehicle not named'} → ${rec.to ? `#${rec.to}` : 'new vehicle not named'}`);
    else if (rec.main.length) out.push(rec.main.map((p) => `#${p}`).join(', '));
  }
  if (has('parts') && rec.parts) return [...out.filter((x) => !x.startsWith('#')), partsEn(rec.parts), ...sumsEn(rec, diff, kind)].join(' · ');
  if (has('dFrom', 'dTo', 'parts') || (has('kind') && (rec.dFrom || rec.dTo))) out.push(spanEn(rec));
  return [...out, ...sumsEn(rec, diff, kind)].filter(Boolean).join(' · ');
}

/** «Is this message …?» — чем ИИ счёл сообщение, которое код принял за переписку */
const ASK_NOTE = { booking: 'a booking', cancel: 'about a cancelled booking', pickup_task: 'a pick-up task', change_task: 'a task to change a vehicle', reschedule: 'a new date or time' };
const NAME_EN = { parts: 'which vehicle the client has on which days', plate: 'the plate', plateFrom: 'the old vehicle', plateTo: 'the new vehicle', dFrom: 'the start date', dTo: 'the return date', km: 'the mileage', fuel: 'the fuel level' };
/** «the return date and the rent» */
function namesOf(d) {
  const both = ['dFrom', 'dTo'].every((k) => (d.diff || []).includes(k));
  const list = [...new Set((d.diff || []).map((k) => (k === 'kind' ? 'what happened' : both && /^d(From|To)$/.test(k) ? 'the dates' : NAME_EN[k] || `the ${moneyName(k, d.fix?.kind)}`)))];
  return list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0] || 'this report';
}

// «What happened here?» — виды отчётов обычными словами
const KIND_ASK = { booking: 'a new booking', cancel: 'the booking is cancelled', issue: 'the vehicle was given to the client', return: 'the vehicle came back', extension: 'the client extended the rental',
  changed: 'the client changed the vehicle', payment: 'the client paid', service: 'the vehicle needs repair', pickup_task: 'a task to pick up the vehicle', change_task: 'a task to change the vehicle',
  reschedule: 'a new date or time' };

/** Варианты ответа: как прочитал ИИ и как записано сейчас. Одинаковые словами — выбирать не из чего */
export function obsOptions(d) {
  const diff = d.diff || [];
  // Другое событие: варианты — словами, как сказал бы человек
  if (d.event) return [{ key: 'fix', label: d.event }, { key: 'keep', label: KIND_ASK[d.record?.kind] || KIND_EN[d.record?.kind] || 'as recorded' }];
  if (d.typo?.swap) return [{ key: 'fix', label: `#${d.typo.now}` }, { key: 'keep', label: `the client changed from #${d.typo.now} to #${d.typo.was}` }];
  const fix = recordWords(d.fix, diff);
  if (!fix) return [];
  if (onlyMissing(d)) return [{ key: 'fix', label: `yes, ${fix}` }, { key: 'keep', label: d.record.kind === 'note' ? 'no, it is just a message' : 'no, leave it empty' }];
  const keep = recordWords(d.record, diff, d.fix.kind);
  return fix === keep ? [] : [{ key: 'fix', label: fix }, { key: 'keep', label: keep || 'leave it empty' }];
}

/** Что не сошлось — чтобы автор понял, почему спрашиваем */
function senseWords(d) {
  const n = (k) => (d.sense || []).includes(k);
  const car = d.odd?.plate || d.fix?.to || d.fix?.main?.[0];
  if (n('plate') && d.odd) return d.odd.ours ? `#${car} is a ${d.odd.ours} in our fleet, the report says ${d.odd.said}.` : `There is no #${car} in our fleet.`;
  if (n('plate')) return `I can't match #${car || '?'} with this model in our fleet.`;
  if (n('client')) return `#${car || '?'} looks right, but another client is on it.`;
  if (n('order')) return 'The end date is before the start date.';
  if (n('past')) return 'These dates look wrong.';
  if (n('days')) return 'The number of days does not match the dates.';
  if (n('sum')) return 'The total does not match the price per day.';
  return '';
}

/** Текст вопроса — ответом на сам отчёт: чего в нём нет или что не сходится (решение 25.12: простыми словами) */
export function obsQuestion(d) {
  const plate = digits(d.record?.to || d.record?.main?.[0] || d.plate);
  // Модель автор не написал — берём из парка
  const model = d.model || (plate && nameOf(listVehicles().find((v) => canonKey(v.plate) === canonKey(plate)))) || '';
  const what = [String(model).replace(/\s+/g, ' ').trim(), plate ? `#${plate}` : ''].filter(Boolean).join(' ') || 'This report';
  // Неясно только, что произошло: спрашиваем прямо, без слова «отчёт» и названий видов
  if (d.event || ((d.diff || []).length === 1 && d.diff[0] === 'kind' && d.record?.kind !== 'note' && !senseWords(d))) return `${what}: what happened here?`;
  if (onlyMissing(d)) {
    if (d.record.kind === 'note') return `Is this message ${ASK_NOTE[d.fix.kind] || `a ${KIND_EN[d.fix.kind] || ''} report`.replace(/ {2,}/, ' ')}${plate ? ` for ${what}` : ''}?`;
    return `${what}: I can't clearly see ${namesOf(d)} in this report. Is it ${recordWords(d.fix, d.diff)}?`;
  }
  // Два срока в одном отчёте («From … To …» дважды): какой из них записать
  const dates = [d.fix?.dFrom, d.fix?.dTo, d.record?.dFrom, d.record?.dTo];
  if (!senseWords(d) && ['dFrom', 'dTo'].every((k) => d.diff.includes(k)) && d.diff.length === 2 && dates.every((x) => isDay(x) && dateInText(x, d.text))) {
    return `${what}: this report has two rental periods. Which one is this report about?`;
  }
  return `${what}: ${senseWords(d) || `I'm not sure about ${namesOf(d)} in this report.`} Which is right?`;
}

/* ------------------------------------------------------------ Сразу после сообщения */

let waiting = new Set();
let timer = null;
let firstAt = 0;
let propose = null;
let askWith = null;
let reading = false;

/** Кто вносит прочитанное (analyst.js: proposeNow) — ставит Аналитик при запуске; до этого ничего не читаем */
export function setReader(fn, ask = null) { propose = fn; askWith = ask; }

/** Пришло или исправлено сообщение группы — прочитать его ИИ после 15 секунд тишины (не дольше минуты) */
export function readSoon(id, { edited = false, wait = READ_WAIT_MS } = {}) {
  if (!id || !propose) return false;
  // Исправленное читаем заново: прежняя проверка была по старому тексту
  if (edited) recheckMessage(id);
  if (!waiting.size) firstAt = Date.now();
  waiting.add(String(id));
  clearTimeout(timer);
  timer = setTimeout(() => { readNow().catch((err) => console.error('Group reader failed:', err.message)); },
    Math.max(0, Math.min(wait, firstAt + READ_MAX_MS - Date.now())));
  timer.unref?.();
  return true;
}

/** Прочитать накопившиеся сообщения одним запросом */
async function readNow() {
  const ids = [...waiting];
  if (!ids.length || !propose) return null;
  waiting = new Set();
  const { analystOn, analystTasks } = await import('./analyst.js');
  if (!analystOn() || !analystTasks().status) return { off: true };
  // Свежий снимок: брони и Автопрокат для подсказки ИИ
  await getPortalSnapshot().catch(() => null);
  reading = true;
  let out;
  // Номер с ошибкой, а машина ясна — исправляем до ИИ: иначе он спросит автора. Остальное в отчёте ИИ прочитает как обычно
  const { plateNow } = await import('./analystPlates.js');
  for (const id of ids) {
    try { if (await plateNow(id, propose)) recheckMessage(id); } catch (err) { console.error(`Group reader: plate of ${id} failed:`, err.message); }
  }
  try { out = await checkObserver({ propose, ids, ask: askWith }); } finally { reading = false; }
  // Идёт другая проверка — эти сообщения чуть позже
  if (out?.busy) for (const id of ids) readSoon(id, { wait: BUSY_RETRY_MS });
  else for (const id of ids) {
    try { await askClash(id, propose); } catch (err) { console.error(`Group reader: bookings of ${id} failed:`, err.message); }
  }
  return out;
}

/**
 * Новая бронь из группы легла на бронь другого клиента (решение 29.12): спросить автора сразу, пока он у телефона, —
 * кому дать другую машину. Одно сообщение — один вопрос: о записи уже спросили или пересечений два — остальное в
 * обычную очередь. true — вопрос задан
 */
export async function askClash(id, put = propose, ask = null) {
  if (!put) return false;
  const { clashOfMessage } = await import('./analystBookings.js');
  const { askHypNow, askedAbout } = await import('./analystQuestions.js');
  if (askedAbout(id)) return false;
  invalidateStatuses();
  invalidateFleet();
  const list = clashOfMessage(id, (await getPortalSnapshot())?.cars);
  let done = false;
  for (const p of list) {
    const got = await put(p);
    // Такая же свободна — бронь уже переехала сама: остальные пересечения посчитает обход, их может уже не быть
    if (got === 'applied') break;
    if (got !== 'asked' || done) continue;
    const h = q().hypByKey.get(p.key);
    if (h) { await (ask || askHypNow)(h.id); done = true; }
  }
  if (list.length) console.log(`Group reader: report ${id} overlaps bookings of other clients — ${list.length}`);
  return done;
}

/** Каждые 5 минут: отчёты за сутки, которые ИИ не прочитал сразу (был недоступен, портал перезапускали) */
export async function readMissed(fn, now = Date.now()) {
  const from = new Date(now - DAY_MS).toISOString();
  if (waiting.size || reading || !aiAllowed('analyst').ok || !q().unread.get(from)) return null;
  return checkObserver({ now, propose: fn, since: now - DAY_MS });
}

/** Отчёт только что пришёл и ИИ его ещё читает — вопрос «чего не хватает» подождёт (не дольше 3 минут) */
export function stillReading(msg, now = Date.now()) {
  return Boolean(msg && propose) && now - Date.parse(msg.ts) < HOLD_MS && aiAllowed('analyst').ok && !q().checked.get(msg.id);
}
