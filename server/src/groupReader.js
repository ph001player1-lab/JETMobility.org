/**
 * ============================================================================
 * 📖 Отчёты рабочей группы: первым читает ИИ, сразу (решение владельца 24.12)
 * ============================================================================
 * Люди пишут отчёты с ошибками («3.01.217», «Reservation», «Depositv»), а код ищет точные слова. Поэтому:
 *  1. Сообщение записано (код — черновик, чтобы портал не ждал) → через 15 секунд тишины его читает ИИ Аналитика.
 *     Он видит отчёт вместе с тем, что портал знает о машине: аренды, брони, клиенты (последние 4 цифры телефона),
 *     Автопрокат, — и прошлые сообщения автора: поправку «Correction …» относит к тому отчёту, который исправляют.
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
import { statusHistories, contactOf, sameModel, modelKey } from './vehicleStatus.js';
import { portalSnapshotNow, getPortalSnapshot } from './fleet.js';
import { recordOf, numberInText, checkObserver, recheckMessage } from './analystObserver.js';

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
  const list = [...rec.main, rec.from, rec.to, ...[...String(row.text || '').matchAll(/#\s?(\d{2,5})\b/g)].map((m) => m[1])];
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
  const quoted = row.quoted_id ? q().msg.get(row.quoted_id) : null;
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
  for (const key of platesOf(row, rec)) {
    const v = fleet.find((x) => canonKey(String(x.plate)) === key);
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
  previousOf(row).forEach((p, i) => {
    const r = recordOf(p);
    const plate = r.to || r.main[0];
    out.push(`P${i + 1} (earlier message of the author, ${String(new Date(Date.parse(p.ts) + BKK_MS).toISOString()).slice(5, 16).replace('T', ' ')}${p.id === row.quoted_id ? ', this message replies to it' : ''}; recorded as ${r.kind}${plate ? ` #${plate}` : ''}${r.dFrom ? ` ${r.dFrom}…${r.dTo || '?'}` : ''}): """${maskPhones(clip(p.text, 350))}"""`);
  });
  const asked = q().question.get(row.id)?.question;
  if (asked) out.push(`Our bot asked the author about this message: """${clip(asked, 200)}"""`);
  return out;
}

/* ------------------------------------------------------------ Здравый смысл */

/** День и месяц даты стоят в тексте: «3.01», «03/01», «3 Jan» */
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
export function dateInText(iso, text) {
  const [, m, d] = String(iso).split('-').map(Number);
  const s = String(text || '').toLowerCase();
  return new RegExp(`(^|\\D)0?${d}\\s*[./\\-]\\s*0?${m}(\\D|$)`).test(s)
    || new RegExp(`(^|\\D)0?${d}(st|nd|rd|th)?\\s*(of\\s+)?${MONTHS[m - 1]}`).test(s) || new RegExp(`${MONTHS[m - 1]}[a-z]*\\.?\\s*0?${d}(\\D|$)`).test(s)
    || new RegExp(iso.replace(/-/g, '[-./]')).test(s);
}

const spanOf = (r) => (isDay(r.dFrom) && isDay(r.dTo) ? dayNum(r.dTo) - dayNum(r.dFrom) : null);

/** Модель из отчёта — про эту машину: «vulcan 650» ≈ «Kawasaki Vulcan S 650» (все слова от 3 знаков есть в названии) */
function modelFits(said, names) {
  if (sameModel(said, names)) return true;
  const words = (String(said).toLowerCase().match(/\p{L}+|\d+/gu) || []).filter((w) => w.length >= 3);
  return words.length > 0 && names.some((n) => { const k = modelKey(n); return words.every((w) => k.includes(w)); });
}

/**
 * Какую модель отчёт называет у этого номера. У замены две машины и две модели: модель старой к новой не относится
 * («From: R.E Meteor350 #3652», «To: vulcan 650: 6907»). Не названа — null: сверять не с чем
 */
function modelFor(row, fix, plate) {
  const own = (parse(row.data, {}).plates || []).find((x) => x.model && canonKey(String(x.plate)) === canonKey(String(plate)))?.model;
  if (own || !(fix.from || fix.to)) return own || fix.model;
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
  const text = textOf(row);
  const f = parse(row.data, {}).fields || {};
  const has = (...k) => k.some((x) => diff.includes(x));
  if (has('plate', 'plateFrom', 'plateTo')) {
    const fleet = listVehicles();
    // Только номера, которые меняем: остальное записано как было
    const fresh = [...(has('plate') ? [...fix.main, fix.from, fix.to] : []), has('plateFrom') && fix.from, has('plateTo') && fix.to];
    for (const p of [...new Set(fresh.filter(Boolean))]) {
      const v = fleet.find((x) => canonKey(String(x.plate)) === canonKey(String(p)));
      if (!v) { bad.add('plate'); continue; }
      const model = modelFor(row, fix, p);
      if (model && !modelFits(model, [nameOf(v), v.clientModel, v.model].filter(Boolean))) bad.add('plate');
      // Номера нет в тексте — ИИ догадался по машине: не тот клиент — не догадка, а ошибка
      const named = numberInText(digits(p), text);
      const mine = digits(contactOf(f.contact)?.phone).slice(-8);
      const h = statusHistories(now).get(canonKey(String(p)));
      const others = [h?.rent, ...(h?.bookings || [])].filter((x) => x && !(x.src === 'group' && x.ref === row.id))
        .map((x) => digits((x.client || x.contact)?.phone).slice(-8)).filter((x) => x.length === 8);
      if (!named && !(mine.length === 8 && others.includes(mine))) bad.add('client');
    }
  }
  const day = dayOf(Date.parse(row.ts));
  if (isDay(fix.dFrom) && isDay(fix.dTo) && fix.dTo < fix.dFrom) bad.add('order');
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
  return [...bad];
}

const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/**
 * Отчёт прочитан верно, но сам себе противоречит: «10 days», а даты на 22 дня; «по» раньше «с». Что тогда верно —
 * знает только автор: { dTo } — дата по числу дней (вариант ответа), или null
 */
export function selfDoubt(row, rec) {
  if (!['booking', 'issue', 'extension'].includes(rec.kind)) return null;
  const f = parse(row.data, {}).fields || {};
  const days = Number(f.days);
  if ((f.blocks || []).length || !(days > 0 && days <= 400)) return null;
  const span = spanOf(rec);
  if (span === null || Math.abs(span - days) <= 1 || span === days - 1) return null;
  const to = addDays(rec.dFrom, days - 1);
  return to < rec.dFrom ? null : { dTo: to, days, span };
}

/* ------------------------------------------------------------ Вопрос автору */

const KIND_EN = { booking: 'booking', issue: 'rental start', extension: 'extension', return: 'return', changed: 'vehicle change', payment: 'payment',
  service: 'repair', pickup_task: 'pick-up task', expense: 'expense', expense_report: 'expense report', income: 'income', note: 'not a report, nothing to record' };
const CUR = { THB: '฿', USD: '$', EUR: '€', RUB: '₽' };
const dmy = (d) => (isDay(d) ? `${d.slice(8)}.${d.slice(5, 7)}.${d.slice(2, 4)}` : '?');
const moneyEn = (m) => (m ? `${Number(m.amount).toLocaleString('en-US')} ${CUR[m.currency] || m.currency || '฿'}` : 'not given');

/** Запись словами — только то, чем варианты отличаются: «booking · #181 · 03.01.27–07.01.27» */
function recordWords(rec, diff) {
  const has = (...k) => k.some((x) => diff.includes(x));
  const out = [];
  if (has('kind')) out.push(KIND_EN[rec.kind] || rec.kind || 'not a report');
  if (rec.kind === 'note') return out.join(' · ') || KIND_EN.note;
  if (has('plate', 'plateFrom', 'plateTo', 'kind')) {
    if (rec.from || rec.to) out.push(`#${rec.from || '?'} → #${rec.to || '?'}`);
    else out.push(rec.main.length ? rec.main.map((p) => `#${p}`).join(', ') : 'no plate');
  }
  if (has('dFrom', 'dTo') || (has('kind') && (rec.dFrom || rec.dTo))) out.push(`${dmy(rec.dFrom)}–${dmy(rec.dTo)}`);
  if (has('rent')) out.push(`rent ${moneyEn(rec.rent)}`);
  if (has('deposit')) out.push(`deposit ${moneyEn(rec.deposit)}`);
  if (has('delivery')) out.push(`delivery ${moneyEn(rec.delivery)}`);
  if (has('km')) out.push(`mileage ${rec.km || '?'} km`);
  if (has('fuel')) out.push(`fuel ${rec.fuel ?? '?'}%`);
  return out.join(' · ');
}

/** Варианты ответа: как прочитал ИИ и как записано сейчас. Одинаковые словами — выбирать не из чего */
export function obsOptions(d) {
  const diff = d.diff || [];
  const fix = recordWords(d.fix, diff);
  const keep = recordWords(d.record, diff);
  return fix && keep && fix !== keep ? [{ key: 'fix', label: fix }, { key: 'keep', label: keep }] : [];
}

/** Что не сошлось — чтобы автор понял, почему спрашиваем */
function senseWords(d) {
  const n = (k) => (d.sense || []).includes(k);
  const car = d.fix?.to || d.fix?.main?.[0];
  if (n('plate')) return `I can't match #${car || '?'} with this model in our fleet.`;
  if (n('client')) return `#${car || '?'} looks right, but another client is on it.`;
  if (n('order')) return 'The end date is before the start date.';
  if (n('past')) return 'These dates look wrong.';
  if (n('days')) return 'The number of days does not match the dates.';
  if (n('sum')) return 'The total does not match the price per day.';
  return '';
}

/** Текст вопроса — ответом на сам отчёт */
export function obsQuestion(d) {
  const plate = d.record?.to || d.record?.main?.[0] || d.plate;
  const what = [d.model && String(d.model).replace(/\s+/g, ' ').trim(), plate ? `#${plate}` : ''].filter(Boolean).join(' ');
  return [`Please check this report${what ? ` (${what})` : ''}.`, senseWords(d), 'Which is right?'].filter(Boolean).join(' ');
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
  try { out = await checkObserver({ propose, ids, ask: askWith }); } finally { reading = false; }
  // Идёт другая проверка — эти сообщения чуть позже
  if (out?.busy) for (const id of ids) readSoon(id, { wait: BUSY_RETRY_MS });
  return out;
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
