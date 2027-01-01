/**
 * Аналитик ⑦ спрашивает людей сам (решение владельца 22.12):
 *  — догадки владелец не разбирает: они сами идут вопросом в рабочую группу, деньги — бухгалтеру
 *    в финансовую группу на тайском, с отметкой @;
 *  — в сообщении один вопрос с номерами вариантов; ответ, понятый на 90% и больше, Аналитик вносит сам;
 *  — после внесения проверяет, ушло ли предупреждение из «Обзора»;
 *  — счёт дня «закрыл N, новых M, ждут людей K».
 * Здесь — варианты ответа, разбор ответа (цифра, да/нет, иначе ИИ), внесение, тексты и счёт дня.
 * Отправка, напоминания и очередь — analystQuestions.js
 */
import * as db from './db.js';
import { DAY_MS } from './util.js';
import { activeStaff } from './access.js';
import { todayIso } from './dates.js';
import { onlyMissing } from './reportProof.js';
import { hasDate, spanSaid } from './reportDates.js';
import { amountsIn } from './journal/parse.js';
import { nearest } from './journal/words.js';

// Денежные догадки — бухгалтеру (финансовая группа), остальные — в рабочую группу
export const ACC_KINDS = new Set(['pay', 'expense', 'money', 'twin', 'cash', 'invpay']);
// Сколько вариантов показывать в одном вопросе
const MAX_OPTIONS = 6;
// Ответ понят — вносит сам (решение 22.12)
export const APPLY_PCT = 90;

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const clip = (s, n = 300) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const dm = (iso) => (iso ? `${String(iso).slice(8, 10)}.${String(iso).slice(5, 7)}` : '…');
const thb = (n) => (n === null || n === undefined ? '—' : Number(n).toLocaleString('en-US'));
const car = (x) => [x?.model, x?.plate ? `#${x.plate}` : ''].filter(Boolean).join(' ');

/* ------------------------------------------------------------ Варианты ответа */

/** «2026-12-05» и «2026-12-05T10:00…» → «05.12» / «05.12 10:00»; скобки-пояснения для ИИ («supported by», «match») — прочь */
const tidyLabel = (s) => String(s || '')
  .replace(/\s*\((?:supported by|match|acc|name|gap|full|model|edge)[^)]*\)/gi, '')
  .replace(/\b(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?Z?)?/g, (m, y, mo, d, t) => `${d}.${mo}${t ? ` ${t}` : ''}`)
  .replace(/\s+/g, ' ').trim();

/**
 * Варианты ответа для вопроса людям: [{ key, label }] — коротко, по-английски, без имён клиентов
 * (заявка — номером, модель и даты). Ключи — те же, что у ответа во вкладке (decideHypothesis)
 */
export async function groupOptions(h) {
  const d = h.data || {};
  let opts;
  if (h.kind === 'status' && d.mode === 'ws_rent') {
    // Аренда только в Автопрокате: «кто брал и сколько заплатил» или «ошибка» (решение 25.12)
    opts = (await import('./analystWsRent.js')).wsRentOptions(d);
  } else if (h.kind === 'fleet') {
    opts = fleetOptions(d);
  } else if (h.kind === 'field' && d.mode === 'which') {
    // «Чей это техпаспорт?» — машины словами
    opts = [...(d.values || []).map((v) => ({ key: String(v.value), label: v.note || `vehicle ${v.value}` })), { key: 'none', label: 'another vehicle' }];
  } else if (h.kind === 'field') {
    opts = fieldOptions(d);
  } else if (h.kind === 'status' && !(d.options || []).some((o) => BOOKING_ST.test(o.status))) {
    opts = d.options?.length ? d.options.map((o) => ({ key: o.key, label: statusWords(o) }))
      : [{ key: 'portal', label: statusWords({ status: d.portalStatus }) }, { key: 'ws', label: statusWords({ status: d.wsStatus }) }];
  } else if (h.kind === 'link') {
    opts = [...(d.requests || []).map((r) => ({ key: String(r.id), label: `request #${r.id} ${r.model || ''} ${dm(r.from)}–${dm(r.to)}` })),
      { key: 'none', label: 'none of these requests' }];
  } else if (h.kind === 'twin') {
    opts = [{ key: 'same', label: 'the same money — count it once' }, { key: 'apart', label: 'different money — count both' }];
  } else if (h.kind === 'obs' && d.dateTypo?.impossible) {
    // Возврат раньше выдачи: только возможные сроки, «как написано» — не ответ (решение 26.12)
    opts = [...d.dateTypo.options.map((x, i) => ({ key: i ? `alt${i}` : 'fix', label: `${dm(x.from)}–${dm(x.to)}` })), { key: OTHER_DATES, label: 'other dates (please write them)' }];
  } else if (h.kind === 'obs' && d.dateTypo) {
    const span = (x) => `${x.from ? dm(x.from) : '…'}–${dm(x.to)}`;
    opts = [{ key: 'fix', label: `${span(d.dateTypo.now)} (wrong month in the report)` }, { key: 'keep', label: `${span(d.dateTypo.was)}, as written` }];
  } else if (h.kind === 'obs') {
    // Отчёт прочитан по-другому: только то, чем варианты отличаются (решение 24.12)
    const { obsOptions } = await import('./groupReader.js');
    opts = obsOptions(d);
  } else {
    const { optionsOf } = await import('./analystReason.js');
    opts = optionsOf(h);
  }
  return opts.slice(0, MAX_OPTIONS).map((o) => ({ key: String(o.key), label: tidyLabel(o.label) }))
    .filter((o) => o.key && o.label);
}

/* Слова вместо кодов (решение 24.12): в группу не уходят «r_none», «cascoUntil», «from expense:60» */

// Варианты про бронь (b_…, две брони, даты брони) — свои подписи: bookingLabel в analystBookings.js
const BOOKING_ST = /^(b_|two$)/;
const STATUS_EN = { rent: 'rented', free: 'free', reserve: 'booked', service: 'in repair', r_none: 'not rented now', none: 'there is no such booking', r_other: 'another date (please write it)' };
/** «rented from 22.12 until 30.12», «in repair until 31.12», «free» */
export function statusWords(o) {
  const st = STATUS_EN[o?.status] || String(o?.status || '?').replace(/_/g, ' ');
  // «Свободна с …» — день не важен, важен ответ «свободна»
  if (['free', 'r_none', 'none', 'r_other'].includes(o?.status)) return st;
  return `${st}${o?.from ? ` from ${dm(o.from)}` : ''}${o?.to ? ` until ${dm(o.to)}` : ''}`;
}

const DOC_EN = { cascoUntil: 'insurance', taxUntil: 'road tax' };
const FIELD_EN = { mileage: 'mileage', vin: 'VIN number', year: 'year of manufacture', color: 'colour', serviceDate: 'last service date' };
/** Поле карточки словами: «insurance», «mileage» */
export const fieldWords = (f) => DOC_EN[f] || FIELD_EN[f] || String(f || 'data').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
export const isDocField = (f) => Boolean(DOC_EN[f]);
/** Срок — с годом (11.12.2027), пробег — «55,854 km» */
export const valueWords = (f, v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v)) ? `${dm(v)}.${String(v).slice(0, 4)}`
  : f === 'mileage' && Number(v) ? `${Number(v).toLocaleString('en-US')} km` : String(v));

let msgDay = null;
/** Откуда значение — словами: «group report of 12.12», «dashboard photo of 13.12», «paid 20,701 ฿ on 11.12» */
export function sourceWords(from, note = '') {
  const [src, id = ''] = [String(from || '').split(':')[0], String(from || '').split(':').slice(1).join(':')];
  if (src === 'card') return 'in the portal now';
  if (src === 'ws') return 'from Avtoprokat';
  if (src === 'contract') return 'from the contract';
  if (src === 'expense') {
    // «insurance 20,701 ฿ · 2026-12-11 · Имя»: сумма и день, без имени
    const sum = /[\d,.\s]*\d\s*฿/.exec(note)?.[0]?.trim();
    const day = /\d{4}-\d{2}-\d{2}/.exec(note)?.[0];
    return sum ? `paid ${sum}${day ? ` on ${dm(day)}` : ''}` : 'from the expenses';
  }
  const what = { group: 'group report', dash: 'dashboard photo', book: 'registration book photo', carphoto: 'vehicle photo', photo: 'photo', fin: 'finance group message' }[src];
  if (!what) return '';
  msgDay ||= db.raw.prepare('SELECT ts FROM wa_messages WHERE id = ?');
  const ts = id ? msgDay.get(id)?.ts : null;
  return ts ? `${what} of ${dm(todayIso(new Date(ts)))}` : what;
}

/** Варианты по полю карточки: значение и откуда оно */
function fieldOptions(d) {
  const values = (d.values || []).filter((v) => String(v.value || '').trim());
  if (isDocField(d.field)) {
    return [...values.map((v) => ({ key: String(v.value), label: `yes, valid until ${valueWords(d.field, v.value)}` })),
      { key: 'none', label: values.length > 1 ? 'none of these dates' : 'no, not renewed or another date' }];
  }
  return [...values.map((v) => {
    const src = sourceWords(v.from, v.note);
    return { key: String(v.value), label: `${values.length === 1 ? 'yes, ' : ''}${valueWords(d.field, v.value)}${src ? ` (${src})` : ''}` };
  }), { key: 'none', label: values.length === 1 ? 'no, it is different' : 'none of these' }];
}

/**
 * Карточки «нет в Автопрокате» и др. — варианты для сотрудников (решение 22.12): про машину, а не про систему.
 * «В аренде» — и у догадок, заведённых раньше (FLEET_ANSWERS в analystFleet.js его принимает)
 */
function fleetOptions(d) {
  const other = (s, where) => ({ key: s.key, label: `it is the ${where} ${s.model || ''} ${s.plate ? `#${s.plate}` : '(no plate)'} — the plate there is wrong` });
  if (d.mode === 'nows') {
    return [{ key: 'keep', label: 'yes, ours and free now — we will add it to Avtoprokat' },
      { key: 'rented', label: 'yes, ours and rented now — we will add it to Avtoprokat with the rental' },
      ...(d.similar || []).map((s) => other(s, 'Avtoprokat vehicle')),
      { key: 'archive', label: 'no: sold or returned to the owner' }];
  }
  if (d.mode === 'nosheet') {
    const has = (k) => (d.options || []).includes(k);
    return [...(has('add') ? [{ key: 'add', label: 'yes, it is ours — add it to the portal' }] : []),
      ...(d.similar || []).map((s) => other(s, 'portal card')),
      ...(has('wsfix') ? [{ key: 'wsfix', label: 'a real vehicle — we will enter its plate in Avtoprokat' }] : []),
      { key: 'ignore', label: 'no: sold or returned to the owner' }];
  }
  if (d.mode === 'model') {
    return [{ key: 'portal', label: `«${d.model}» — we will fix the name in Avtoprokat` },
      { key: 'card', label: `«${d.wsModel}» — the portal card is wrong` },
      { key: 'alias', label: 'both names mean this vehicle' }];
  }
  // «Сменили госномер» спрашивает сам analystPlates.js (автора отчёта) — второй вопрос не нужен
  return [];
}

/** Пары «да / нет» для коротких ответов: какой ключ значит «да», какой «нет» */
function yesNoKeys(h, opts) {
  const keys = opts.map((o) => o.key);
  const pair = (yes, no) => (keys.includes(yes) && keys.includes(no) && keys.length === 2 ? { yes, no } : null);
  if (h.kind === 'twin') return pair('same', 'apart');
  // «Is the mileage 8,000 km?» — одно значение и «нет»
  if (h.kind === 'field' && h.data?.mode !== 'which' && keys.length === 2 && keys[1] === 'none') return { yes: keys[0], no: 'none' };
  // «Is it 03.01 (wrong month)?», «Is it #5257?» — на «Which is right?» «да» ничего не значит
  // «I can't see the return date. Is it until 27.12?» — тоже «да / нет»
  if (h.kind === 'obs' && h.data?.dateTypo?.impossible) return pair('fix', OTHER_DATES);
  if (h.kind === 'obs' && (h.data?.dateTypo || (h.data?.typo && !h.data.typo.swap) || onlyMissing(h.data || {}))) return pair('fix', 'keep');
  return pair('yes', 'no');
}

// Ни один из возможных сроков не подходит: автор напишет даты сам
export const OTHER_DATES = 'dates';

const YES = /^(?:yes|yep|yeah|yup|ok|okay|correct|right|sure|да|ага|верно|ใช่|ถูก(?:ต้อง)?|ครับ|ค่ะ|คะ)(?:[\s!.,]|$)/i;
const NO = /^(?:no|nope|not|нет|неа|ไม่(?:ใช่)?)(?:[\s!.,]|$)/i;

/**
 * Ответ правилом: «2», «#2», «2.», «вариант 2», «ข้อ 2» → второй вариант (97%); «да» / «нет» — если вариантов два
 * и они «да / нет». null — правило не поняло (дальше ИИ)
 */
export function ruleAnswer(h, opts, text) {
  const t = String(text || '').trim();
  if (!t) return null;
  // «31.01–13.02», «31 jan to 13 feb»: в ответе сами даты, а не номер варианта
  if (h.kind === 'obs' && h.data?.dateTypo && hasDate(t)) {
    const spans = h.data.dateTypo.options || [h.data.dateTypo.now];
    const hit = spans.map((x, i) => (x.from && spanSaid(x, t) ? i : -1)).filter((i) => i >= 0);
    return hit.length === 1 ? { key: hit[0] ? `alt${hit[0]}` : 'fix', pct: 95, how: 'dates' } : null;
  }
  if (t.length > 60) return sumAnswer(h, opts, t) || valueAnswer(opts, t);
  // «2,049 THB» — сумма, а не вариант 2
  const m = t.match(/^(?:#|№\s*|no\.?\s*|option\s*|вариант\s*|ข้อ\s*)?(\d{1,2})(?![.,]\d{3})(?:\s*[.)!]?)(?:\s*$|\s*[-–—,:]\s*|\s+\D)/i);
  if (m) {
    const i = Number(m[1]) - 1;
    return opts[i] ? { key: opts[i].key, pct: 97, how: 'number' } : null;
  }
  const yn = yesNoKeys(h, opts);
  if (yn && t.length <= 25) {
    if (YES.test(t)) return { key: yn.yes, pct: 95, how: 'yes' };
    // «No, 973 USD» — может быть и «не 937, а 973»: решает не правило
    if (NO.test(t)) return h.kind === 'twin' && sumsIn(t).length ? null : { key: yn.no, pct: 95, how: 'no' };
  }
  return sumAnswer(h, opts, t) || valueAnswer(opts, t);
}

/* Ответ суммами (решение 30.12): «I received rent 973 USD and deposit 500 USD» вместо номера варианта */

// «Это другие деньги» и «не знаю» — не правилом: пусть прочитает ИИ
const OTHER_MONEY = /(?<!\p{L})(?:two|both|other|not|isn'?t|wasn'?t|didn'?t|never|twice|разн\p{L}*|друг\p{L}*|дв[ае]|об[ае]|отдельн\p{L}*|втор\p{L}*|не|нет)(?!\p{L})|คนละ|อีก|สอง|ไม่|ยัง/iu;
const OTHER_WORDS = ['another', 'different', 'separate', 'second', 'maybe', 'unsure'];
// «I don't understand», «не понимаю» — о самом вопросе, а не о деньгах
const ABOUT_QUESTION = /(?:do(?:es)?\s*n['’]?o?t|can\s*n?['’]?o?t|not)\s+(?:really\s+|clearly\s+)?(?:under\s*stand|undestand|clear|get)|не\s*(?:понял\p{L}*|понимаю|понятн\p{L}*|ясн\p{L}*)|ไม่(?:ค่อย)?เข้าใจ/giu;
const CUR_WORD = /^\s*(?:thb|baht|bath|usdt?|eur|euro|rub|[฿$€₽]|бат|доллар|евро|руб|บาท|ดอลลาร์|ยูโร)/i;

/** Суммы в ответе: без дат, времени, номеров машин и телефонов; числа до 31 — только с валютой */
function sumsIn(text, plate = '') {
  const s = String(text || '').replace(/[@+]?\d{8,}/g, ' ').replace(/#\s?\d+/g, ' ').replace(/(?<!\d)\d{1,2}(?:[:./]\d{1,2}){1,2}(?:[./]\d{2,4})?(?!\d)(?!\s*(?:usd|eur|thb|\$|€))/gi, ' ');
  return [...s.matchAll(/(?<![\d.,])(?:\d{1,3}(?:[ ,.]\d{3})+|\d+(?:[.,]\d{1,2})?)(?!\d)/g)]
    .filter((m) => m[0] !== String(plate))
    .map((m) => ({ n: /[ ,.]\d{3}/.test(m[0]) ? Number(m[0].replace(/[ ,.]/g, '')) : Number(m[0].replace(',', '.')), cur: CUR_WORD.test(s.slice(m.index + m[0].length)) || /[฿$€₽]\s*$/.test(s.slice(0, m.index)) }))
    .filter((x) => x.n > 31 || (x.cur && x.n > 0)).map((x) => x.n);
}

/**
 * В ответе названы суммы, и они подходят ровно к одному варианту:
 *  - «одни и те же деньги?» — названа её запись, а остальные суммы — из того же отчёта (залог, итог): одна оплата;
 *  - «какая сумма верна?» — названа сумма одного варианта, других нет.
 * Чужая сумма, «two payments», «другие деньги», «не знаю» — null: читает ИИ.
 */
export function sumAnswer(h, opts, text) {
  if (!['twin', 'money'].includes(h.kind)) return null;
  const d = h.data || {};
  const t = String(text || '').replace(ABOUT_QUESTION, ' ');
  if (OTHER_MONEY.test(t) || (t.toLowerCase().match(/[a-z]{5,}/g) || []).some((w) => nearest(w, OTHER_WORDS))) return null;
  const said = sumsIn(t, h.kind === 'twin' ? d.group?.plate : d.rental?.plate);
  if (!said.length) return null;
  const has = (list, n) => list.some((x) => x > 0 && Math.abs(x - n) <= 1);
  if (h.kind === 'money') {
    const sum = (k) => Number(d[k === 'portal' ? 'received' : k]) || 0;
    const hits = opts.filter((o) => sum(o.key) > 0 && said.every((n) => has([sum(o.key)], n)));
    return hits.length ? { key: hits[0].key, pct: 93, how: 'sums' } : null;
  }
  const list = d.portals || [];
  const all = (f) => list.reduce((s, p) => s + (Number(f(p)) || 0), 0);
  const whole = [all((p) => p.cur?.amount), all((p) => p.thb)];
  const each = list.map((p) => [Number(p.cur?.amount) || 0, Number(p.thb) || 0]);
  // Названа каждая её запись (или их сумма); сумма отчёта, которой у неё нет, — уже не «одни деньги»
  if (!said.some((n) => has(whole, n)) && !each.every((x) => said.some((n) => has(x, n)))) return null;
  const mine = [...whole, ...each.flat()];
  const deposits = String(d.group?.text || '').split('\n').filter((l) => /^\W*(?:depos|залог|депозит)/i.test(l)).flatMap((l) => amountsIn(l)).map((a) => a.amount);
  const report = String(d.group?.text || '').split('\n').flatMap((l) => amountsIn(l)).map((a) => a.amount);
  const theirs = [Number(d.partCur?.amount) || 0, Number(d.partThb) || 0].filter((n) => !has(mine, n));
  const known = [...mine, ...report, ...mine.flatMap((x) => (x > 0 ? deposits.map((y) => x + y) : []))].filter((n) => !has(theirs, n));
  return said.every((n) => has(known, n)) ? { key: 'same', pct: 95, how: 'sums' } : null;
}

/**
 * В ответе — значение ровно одного варианта (VIN, госномер, сумма: буквы и цифры, от 4 знаков), а других нет:
 * «The plate says VINAAA111» → тот вариант (93%)
 */
function valueAnswer(opts, t) {
  if (!opts.length) return null;
  const low = t.toLowerCase().replace(/\s+/g, '');
  const code = (k) => /^(?=.*\d)[a-z0-9-]{4,}$/i.test(String(k)) ? String(k).toLowerCase().replace(/\s+/g, '') : null;
  const hits = opts.filter((o) => code(o.key) && low.includes(code(o.key)));
  return hits.length === 1 ? { key: hits[0].key, pct: 93, how: 'value' } : null;
}

const AI_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: { option: { type: 'number' }, confidence: { type: 'number' }, why: { type: 'string' } },
  required: ['option', 'confidence', 'why']
};

/** Ответ своими словами (английский, русский, тайский) → вариант и уверенность ИИ. null — ИИ выключен или не понял */
export async function aiAnswer(question, opts, text) {
  if (!opts.length) return null;
  try {
    const { askStructured } = await import('./ai/claude.js');
    const { result: r } = await askStructured({
      system: `You read a short answer of rental company staff (English, Russian or Thai, often brief) to a numbered question from the company bot in a WhatsApp group.
Return the number of the option the answer means, or 0 if it does not clearly pick one of them, and your confidence 0–100 that this is what the person meant.
Never guess: an answer that is unrelated, asks back, says «don't know» or only partly matches → 0 or a low confidence.`,
      content: [{ type: 'text', text: `Question:\n${clip(question, 1200)}\n\nOptions:\n${opts.map((o, i) => `${i + 1}. ${o.label}`).join('\n')}\n\nAnswer: ${clip(text, 600)}` }],
      schema: AI_SCHEMA, purpose: 'analyst_answer', bot: 'analyst', effort: 'medium', staff: null
    });
    const n = Math.round(Number(r?.option) || 0);
    if (n < 1 || n > opts.length) return null;
    return { key: opts[n - 1].key, pct: Math.max(0, Math.min(100, Math.round(Number(r.confidence) || 0))), how: 'ai', why: clip(r.why, 200) };
  } catch (err) {
    console.error('Analyst answer AI failed:', err.code || err.message);
    return null;
  }
}

/** Правило, потом ИИ */
export async function readAnswer(h, opts, question, text) {
  return ruleAnswer(h, opts, text) || await aiAnswer(question, opts, text);
}

/**
 * Внести ответ как решение по догадке (от имени Аналитика, с пометкой, чей ответ):
 * 'applied' | 'form' (нужно окно портала — сделает человек) | 'gone' (уже не нужно) | 'bad' | 'error'
 */
export async function applyAnswer(h, key, who, text, where = 'ответ в группе') {
  const { decideHypothesis } = await import('./analyst.js');
  try {
    await decideHypothesis(h.id, key, { email: 'ai:analyst', name: `🔎 Аналитик по ответу ${clip(who, 60) || 'в группе'}` }, `${where}: «${clip(text, 200)}»`);
    return 'applied';
  } catch (err) {
    if (err.code === 'use_form') return 'form';
    if (err.code === 'gone' || err.code === 'already_decided' || err.code === 'not_found') return 'gone';
    if (err.code === 'bad_answer') return 'bad';
    // Перенос брони: названная машина занята на эти даты — переспросить
    if (err.code === 'busy') return 'busy';
    console.error(`Analyst: answer to hypothesis #${h.id} not applied:`, err.message);
    return 'error';
  }
}

/* ------------------------------------------------------------ Кого отметить @ */

/**
 * Автор отчёта → отметка: номер («66810007401») или «lid:…» (в рабочей группе пишут только сотрудники).
 * Номер — только если он в «Доступах» (сотрудник); lid сверить не с чем — группа и так только сотрудники
 */
export function tagOf(author) {
  const a = String(author || '').trim();
  if (!a) return null;
  if (a.startsWith('lid:')) return a.replace(/\D/g, '') ? { id: a, at: a.replace(/\D/g, '') } : null;
  const n = a.replace(/\D/g, '');
  if (n.length < 8) return null;
  const staff = activeStaff().some((s) => s.phones.includes(n));
  return staff ? { id: n, at: n } : null;
}

/** Бухгалтер (роль «Финансист») → отметка по номеру WhatsApp из «Доступов» */
export function accountantTag() {
  const s = activeStaff().find((x) => x.roleId === 'finance' && x.workStatus !== 'fired' && String(x.whatsapp || '').replace(/\D/g, '').length >= 8);
  if (!s) return null;
  const n = String(s.whatsapp).split(/[,;/]+/)[0].replace(/\D/g, '');
  return n.length >= 8 ? { id: n, at: n } : null;
}

// Статьи расходов по-тайски: вопрос читает бухгалтер
const CAT_THAI = {
  agents: 'ค่าคอมมิชชันตัวแทน', fuel: 'น้ำมัน', wash: 'ล้างรถ', delivery: 'ส่งรถ/แท็กซี่', repair: 'ซ่อม', office: 'สำนักงาน', insurance: 'ประกัน',
  tax: 'ภาษี', ads: 'โฆษณา', it: 'ไอที', salary: 'เงินเดือน', overtime: 'ค่าล่วงเวลา', other: 'อื่นๆ'
};

/* ------------------------------------------------------------ Сумма вопроса (для очереди: где больше денег — раньше) */

export function moneyOf(kind, d = {}) {
  const n = (x) => Math.abs(Number(x) || 0);
  if (kind === 'pay') return n(d.pay?.thb);
  if (kind === 'expense') return n(d.expense?.thb);
  if (kind === 'money') return Math.max(n(d.contract), n(d.group), n(d.received), n(d.acc));
  if (kind === 'twin') return n(d.group?.total);
  if (kind === 'invpay') return n(d.pay?.thb);
  if (kind === 'cash') return (d.currency || 'THB') === 'THB' ? n(d.amount) : 0;
  return n(d.money) || n(d.total) || n(d.price) || 0;
}

/* ------------------------------------------------------------ Вопрос бухгалтеру — по-тайски */

/** Текст вопроса бухгалтеру (без @ и номеров вариантов — их добавляет отправка) */
export function accQuestionThai(h) {
  const d = h.data || {};
  if (h.kind === 'pay') {
    const p = d.pay || {};
    return `เงิน ${thb(p.thb)} บาท วันที่ ${dm(p.day)}${p.who ? ` (${clip(p.who, 40)})` : ''}: เป็นค่าเช่าของรถคันไหนคะ?`;
  }
  if (h.kind === 'expense') {
    const e = d.expense || {};
    return `ค่าใช้จ่าย ${thb(e.thb)} บาท${e.category ? ` (${e.category})` : ''} วันที่ ${dm(e.date)}: เป็นของรถคันไหนคะ?`;
  }
  if (h.kind === 'money') {
    const r = d.rental || {};
    return `${car(r)} เช่า ${dm(r.fromDay)}–${dm(r.toDay)}: ตามสัญญา ${thb(d.contract)} บาท, รายงานกลุ่มงาน ${thb(d.group)} บาท, ในพอร์ทัล ${thb(d.received)} บาท, ในบัญชีของคุณ ${thb(d.acc)} บาท — ยอดไหนถูกต้องคะ?`;
  }
  if (h.kind === 'twin') {
    const g = d.group || {};
    const p = (d.portals || [])[0] || {};
    return twinThai(d, g, p) || `${g.plate ? `#${g.plate}` : ''} วันที่ ${dm(g.day || p.day)}: เงิน ${thb(p.thb)} บาท ในพอร์ทัล และ ${thb(g.total)} บาท ในรายงานกลุ่มงาน — เป็นเงินก้อนเดียวกันไหมคะ?`.trim();
  }
  if (h.kind === 'invpay') {
    const p = d.pay || {};
    return `จ่ายให้นักลงทุน ${thb(p.thb)} บาท วันที่ ${dm(p.day)}${p.text ? ` («${clip(p.text, 80)}»)` : ''}: จ่ายให้ใครคะ?`;
  }
  if (h.kind === 'cash' && d.mode === 'repair_cost') {
    return `ซ่อมรถ ${car(d)} วันที่ ${dm(d.from)}–${dm(d.to)} เสร็จแล้ว แต่ไม่พบค่าใช้จ่ายในการซ่อม: มีค่าซ่อมหรือค่าอะไหล่ไหมคะ?`;
  }
  if (h.kind === 'cash') {
    const what = d.dir === 'in' ? 'รายรับ' : 'รายจ่าย';
    const cat = CAT_THAI[d.category] || d.category;
    return `ข้อความในกลุ่มงาน: ${what} ${thb(d.amount)} ${d.currency || 'THB'}${cat ? ` (${cat})` : ''}${d.own ? `, พนักงาน${d.author ? ` ${clip(d.author, 30)}` : ''} จ่ายด้วยเงินส่วนตัว` : ''}${d.plate ? ` #${d.plate}` : ''} วันที่ ${dm(d.day)} — ต้องลงในระบบไหมคะ?`;
  }
  return 'ช่วยตรวจสอบรายการนี้หน่อยค่ะ';
}

// Части отчёта — по-тайски: в вопросе аренда сравнивается с арендой, залог с залогом
const PART_THAI = {
  rent: 'ค่าเช่า', deposit: 'เงินมัดจำ', left_deposit: 'เงินมัดจำ', prepaid: 'เงินจอง', booking_received: 'เงินจอง', extension: 'ค่าต่อเวลาเช่า', rent_delivery: 'ค่าเช่ารวมค่าส่ง', revenue: 'ค่าเช่าและบริการ',
  extras: 'ค่าบริการเสริม', delivery: 'ค่าส่งรถ', pickup_fee: 'ค่ารับรถ', helmet_fee: 'ค่าหมวกกันน็อก', box: 'ค่ากล่อง', child_seat: 'ค่าเบาะเด็ก', overtime: 'ค่าล่วงเวลา', fuel_fee: 'ค่าน้ำมัน',
  left: 'ยอดที่เหลือ', rest: 'ยอดที่เหลือ', rest_rent: 'ค่าเช่าที่เหลือ', extra_received: 'เงินที่จ่ายเพิ่ม', net: 'ยอดไม่รวมมัดจำ', in: 'ยอดรวม', total: 'ยอดรวม', received: 'ยอดที่ได้รับ', other: 'ยอดอื่นๆ'
};
// Общие суммы отчёта: рядом пишем, из чего они сложились
const WHOLE_PARTS = new Set(['in', 'total', 'received']);

/**
 * «Одни и те же деньги?» бухгалтеру: та же часть с той же частью и в той валюте, в которой платили (решение 30.12):
 * «ค่าเช่า 973 USD» и «ค่าเช่า 937 USD», а не 33,085 ฿ аренды и 49,244 ฿ вместе с залогом. Старые данные — ''
 */
function twinThai(d, g, p) {
  if (!p.what || !d.part) return '';
  const list = d.portals;
  const same = d.partCur && list.every((x) => x.cur?.currency === d.partCur.currency);
  const sumOf = (x) => (x.cur ? `${thb(x.cur.amount)} ${x.cur.currency}${same ? '' : ` (${thb(x.thb)} บาท)`}` : `${thb(x.thb)} บาท`);
  const mine = list.length > 1
    ? `${list.map(sumOf).join(' + ')} = ${same ? `${thb(list.reduce((s, x) => s + x.cur.amount, 0))} ${d.partCur.currency}` : `${thb(list.reduce((s, x) => s + x.thb, 0))} บาท`}` : sumOf(p);
  const theirs = same ? `${thb(d.partCur.amount)} ${d.partCur.currency}` : `${thb(d.partThb)} บาท`;
  const inside = WHOLE_PARTS.has(d.part) && g.deposit > 0 && g.revenue > 0 ? ` (ค่าเช่าและบริการ ${thb(g.revenue)} + เงินมัดจำ ${thb(g.deposit)} บาท)` : '';
  const who = /\p{L}{2,}/u.test(g.author || '') ? `รายงานของ ${clip(g.author, 30)}` : 'รายงานกลุ่มงาน';
  return `${car(g)} วันที่ ${dm(p.day)}: ในพอร์ทัลลง${PART_THAI[p.what]} ${mine} ส่วน${who}${g.day && g.day !== p.day ? ` วันที่ ${dm(g.day)}` : ''} เขียน${PART_THAI[d.part] || 'ยอดเงิน'} ${theirs}${inside} — เป็นเงินก้อนเดียวกันไหมคะ?`;
}

/** Подписи вариантов для бухгалтера — по-тайски, где можно (суммы, госномера и даты — как есть) */
export function accOptionsThai(h, opts) {
  const d = h.data || {};
  return opts.map((o) => {
    if (o.key === 'none') return { ...o, label: h.kind === 'pay' ? 'ไม่ใช่ค่าเช่า' : h.kind === 'invpay' ? 'ไม่ใช่การจ่ายให้นักลงทุน' : h.kind === 'expense' ? 'ไม่ใช่ค่าใช้จ่ายของรถ' : 'ไม่ใช่ทั้งหมด' };
    if (h.kind === 'pay') {
      const r = (d.rentals || []).find((x) => x.key === o.key) || {};
      return { ...o, label: `ค่าเช่า ${car(r)} ${dm(r.fromDay)}–${dm(r.toDay)}`.trim() };
    }
    if (h.kind === 'expense') {
      const c = (d.cars || []).find((x) => String(x.vehicleId) === o.key) || {};
      return { ...o, label: `รถ ${car(c)}`.trim() };
    }
    if (h.kind === 'invpay') {
      const x = (d.people || []).find((y) => String(y.id) === o.key) || {};
      return { ...o, label: `${x.name || ''}${x.plates?.length ? ` (${x.plates.map((n) => `#${n}`).join(', ')})` : ''}`.trim() };
    }
    if (h.kind === 'money') {
      const src = { contract: 'ตามสัญญา', group: 'รายงานกลุ่มงาน', portal: 'ในพอร์ทัล', acc: 'ในบัญชีของคุณ' };
      if (o.key === 'ok') return { ...o, label: 'ถูกต้องทั้งหมด ไม่ต้องแก้' };
      return { ...o, label: `${src[o.key] || o.key} ${thb(d[o.key === 'portal' ? 'received' : o.key])} บาท ถูกต้อง` };
    }
    if (h.kind === 'twin') return { ...o, label: o.key === 'same' ? 'เงินก้อนเดียวกัน (นับครั้งเดียว)' : 'คนละก้อน (นับทั้งสอง)' };
    if (h.kind === 'cash' && d.mode === 'repair_cost') return { ...o, label: o.key === 'yes' ? 'มีค่าใช้จ่าย' : 'ไม่มีค่าใช้จ่าย' };
    if (h.kind === 'cash') return { ...o, label: o.key === 'yes' ? 'ยังไม่ได้ลง ต้องลงในระบบ' : 'ไม่ต้องลง (ลงแล้ว / ไม่ใช่เงินบริษัท / อ่านผิด)' };
    return o;
  });
}

/* ------------------------------------------------------------ Счёт дня */

const qs = {
  applied: db.raw.prepare("SELECT COUNT(*) AS n FROM analyst_actions WHERE state = 'applied' AND applied_at >= ?"),
  actionsNew: db.raw.prepare('SELECT COUNT(*) AS n FROM analyst_actions WHERE at >= ?'),
  decided: db.raw.prepare("SELECT COUNT(*) AS n FROM analyst_hypotheses WHERE state IN ('yes', 'no') AND decided_at >= ?"),
  hypsNew: db.raw.prepare('SELECT COUNT(*) AS n FROM analyst_hypotheses WHERE at >= ?'),
  questionsNew: db.raw.prepare("SELECT COUNT(*) AS n FROM analyst_questions WHERE at >= ? AND COALESCE(deal, '') NOT LIKE 'hyp:%'"),
  waiting: db.raw.prepare("SELECT COUNT(*) AS n FROM analyst_questions WHERE state IN ('queued', 'asked')"),
  noAnswer: db.raw.prepare("SELECT data FROM analyst_questions WHERE state = 'expired' AND at >= ?")
};

/**
 * «🔎 Аналитик сегодня: закрыл N, новых M, ждут людей K» (с полуночи по Бангкоку):
 * закрыл — внёс сам и решённые догадки; новых — найденные расхождения (догадки, действия, вопросы);
 * ждут людей — вопросы в группах без ответа (заданные и в очереди)
 */
export function dayScore(now = Date.now()) {
  const start = new Date(Date.parse(`${todayIso(new Date(now))}T00:00:00+07:00`)).toISOString();
  const closed = qs.applied.get(start).n + qs.decided.get(start).n;
  const fresh = qs.actionsNew.get(start).n + qs.hypsNew.get(start).n + qs.questionsNew.get(start).n;
  const noAnswer = qs.noAnswer.all(new Date(now - 7 * DAY_MS).toISOString()).filter((r) => parse(r.data, {}).noAnswer).length;
  return { closed, fresh, waiting: qs.waiting.get().n, noAnswer };
}
