/**
 * ============================================================================
 * 🔎 Аналитик ⑦ — налог и страховка (план Аналитика, шаг 1; решение владельца 13.12)
 * ============================================================================
 * Цель — свести предупреждения «Налог и страховка (พ.ร.บ.)» к нулю. У каждой машины, где срок
 * налога истёк, истекает за 30 дней или не заполнен (и где истекает добровольная страховка), Аналитик
 * ищет продление:
 *  - расход «Налог» или «Страховка» по этой машине (касса портала, Счетовод из групп, бухгалтер) — не
 *    раньше чем за 90 дней до старого срока. Новый срок — старый + 1 год (rule doc_expense, 92 %).
 *    Оплата позже срока больше чем на месяц, срока не было или неясно, какая страховка (พ.ร.บ. или
 *    добровольная) — дата оплаты + 1 год, но только вопросом владельцу или админу (doc_guess, 80 %);
 *  - сообщение рабочей или финансовой группы с госномером и словами tax / ภาษี / พ.ร.บ. / insurance /
 *    налог / страховка: новая дата в тексте — она (doc_text, 95 %); фото — ИИ читает срок с фото
 *    документа, один раз на сообщение (doc_photo, 93 %); «renewed / paid» без даты — вопрос (doc_guess).
 * Ничего не нашёл, а срок истёк или осталось ≤ 7 дней — вопрос в рабочей группе (analystQuestions.js,
 * вид «tax»): «новая дата или фото документа»; не больше 3 таких вопросов в день.
 * Записывает через поле карточки (setVehicleDocs) с «Отменить» в журнале Аналитика: отмена вернёт
 * старую дату, только если человек её не правил.
 * ============================================================================
 */
import fs from 'node:fs';
import { twinText } from './plateTwins.js';
import * as db from './db.js';
import { DAY_MS, nowIso } from './util.js';
import { listVehicles, getVehicle, setVehicleDocs } from './fleetStore.js';
import { isSold } from './sold.js';
import { docState, addMonths } from './vehicleCare.js';
import { todayIso } from './dates.js';
import { samePlate } from './analystMoney.js';
import { mediaFile } from './journal/journal.js';

// Базовая уверенность правил (analyst.js добавляет их к RULES)
export const DOC_RULES = { doc_text: 95, doc_answer: 95, doc_photo: 93, doc_expense: 92, doc_guess: 80 };
export const DOC_FIELDS = ['taxUntil', 'cascoUntil'];
export const EARLY_DAYS = 90; // продлевают заранее — до 90 дней до срока
const LATE_DAYS = 31;        // оплата позже срока больше чем на месяц — срок от даты оплаты (спросит)
const NO_DATE_DAYS = 365;    // срока не было — смотрим оплаты за год
export const ASK_DAYS = 7;   // ничего не нашёл, осталось ≤ 7 дней или истёк — вопрос в рабочей группе
export const TAX_PER_DAY = 3; // вопросов «налог продлили?» в день — не засорять группу
const READS_PER_SCAN = 3;    // фото документов, которые ИИ читает за один обход
const PHOTOS_PER_MSG = 3;
const PHOTO_MAX_BYTES = 5 * 1024 * 1024;

const DOC_WORDS = /\btax(es)?\b|ภาษี|налог|พ\.?\s?ร\.?\s?บ|\bprb\b|compulsory|осаго|insur|ประกัน|страхов|casco|каско/i;
const CASCO_WORDS = /casco|каско|\bclass\s?[1-3]\b|ชั้น\s?[1-3]|first class|voluntary|добровольн|full cover/i;
const TAX_WORDS = /\btax(es)?\b|ภาษี|налог|พ\.?\s?ร\.?\s?บ|\bprb\b|compulsory|осаго|обязательн/i;
// Продление уже сделано (не «please renew» и не вопрос «renewed?»)
const RENEW_WORDS = /\brenewed\b|\bpaid\b|\bpayed\b|\bdone\b|\bextended\b|ต่อแล้ว|จ่ายแล้ว|ชำระแล้ว|продлил|продлили|продлено|оплатил|оплачен|сделано|готово/i;
const NOT_YET = /\bnot yet\b|\bnot renewed\b|\bnot paid\b|\btomorrow\b|\bnext week\b|^\s*no\b|ещё нет|еще нет|пока нет|не продл|не оплат|ยังไม่/i;
const YES = /^\s*(yes|yep|yeah|ok|okay|done|да|ок|👍)(?![\p{L}])/iu;

const q = {
  expenses: db.raw.prepare(`SELECT id, date, thb, category, plate, vehicle_id, vendor, note, by_name FROM expenses
    WHERE deleted_at IS NULL AND category IN ('tax', 'insurance') AND date >= ? ORDER BY date DESC, id DESC`),
  // Сообщения групп со словами про налог и страховку (SQLite LIKE без учёта регистра — только латиница)
  groupMsgs: db.raw.prepare(`SELECT id, ts, author_name, text, media_count FROM wa_messages
    WHERE source = 'live' AND ts >= ? AND status != 'ignored' AND instr(COALESCE(text, ''), '[portal ') = 0
      AND (text LIKE '%tax%' OR text LIKE '%insur%' OR text LIKE '%prb%' OR text LIKE '%casco%' OR text LIKE '%ภาษี%'
        OR text LIKE '%พ.ร.บ%' OR text LIKE '%พรบ%' OR text LIKE '%ประกัน%' OR text LIKE '%алог%' OR text LIKE '%трахов%'
        OR text LIKE '%аско%' OR text LIKE '%ОСАГО%' OR text LIKE '%осаго%')
    ORDER BY ts DESC LIMIT 400`),
  msgPlates: db.raw.prepare('SELECT plate FROM wa_message_plates WHERE message_id = ?'),
  finMsgs: db.raw.prepare(`SELECT id, ts, author_name, text FROM fin_reports
    WHERE ts >= ? AND text IS NOT NULL AND text != ''
      AND (text LIKE '%tax%' OR text LIKE '%insur%' OR text LIKE '%prb%' OR text LIKE '%casco%' OR text LIKE '%ภาษี%'
        OR text LIKE '%พ.ร.บ%' OR text LIKE '%พรบ%' OR text LIKE '%ประกัน%' OR text LIKE '%алог%' OR text LIKE '%трахов%'
        OR text LIKE '%аско%' OR text LIKE '%ОСАГО%' OR text LIKE '%осаго%')
    ORDER BY ts DESC LIMIT 400`),
  media: db.raw.prepare(`SELECT id, mime FROM wa_media WHERE (message_id = ? OR report_id = ?) AND mime LIKE 'image/%'
    ORDER BY id LIMIT ${PHOTOS_PER_MSG}`),
  read: db.raw.prepare('SELECT result, error FROM analyst_doc_reads WHERE message_id = ?'),
  saveRead: db.raw.prepare(`INSERT INTO analyst_doc_reads (message_id, at, result, error) VALUES (?, ?, ?, ?)
    ON CONFLICT(message_id) DO UPDATE SET at = excluded.at, result = excluded.result, error = excluded.error`),
  openDoc: db.raw.prepare(`SELECT 1 FROM analyst_hypotheses WHERE state = 'open' AND key LIKE ? LIMIT 1`),
  plannedDoc: db.raw.prepare(`SELECT 1 FROM analyst_actions WHERE state = 'planned' AND key LIKE ? LIMIT 1`)
};

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const clip = (s, n = 160) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
export const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const bkkDay = (iso) => todayIso(new Date(Date.parse(iso)));
const modelOf = (v) => v.clientModel || `${v.brand || ''} ${v.model || ''}`.trim();
const isDay = (x) => /^\d{4}-\d{2}-\d{2}$/.test(String(x || ''));

/* ------------------------------------------------------------ Разбор текста */

function validDay(y, m, d) {
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return new Date(`${iso}T00:00:00Z`).toISOString().slice(0, 10) === iso ? iso : null;
}

/** Даты с годом из текста: «10.03.2027», «10/03/27», «2027-03-10», тайский год «10.03.2570» → 2027. По возрастанию */
export function datesIn(text) {
  const s = String(text || '');
  const out = new Set();
  for (const m of s.matchAll(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g)) {
    let y = Number(m[1]);
    if (y > 2400) y -= 543;
    const iso = validDay(y, Number(m[2]), Number(m[3]));
    if (iso) out.add(iso);
  }
  for (const m of s.matchAll(/\b(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})\b/g)) {
    let y = Number(m[3]);
    if (y < 100) y += 2000;
    if (y > 2400) y -= 543;
    const iso = validDay(y, Number(m[2]), Number(m[1]));
    if (iso) out.add(iso);
  }
  return [...out].sort();
}

/** Госномера в тексте: «#3652», «3652» (без дат и сумм) */
export function platesIn(text) {
  const s = twinText(text)
    .replace(/\b\d{1,4}[./-]\d{1,2}[./-]\d{2,4}\b/g, ' ')
    .replace(/\b\d[\d,.]*\s*(฿|thb|baht|бат|\$|usd|₽|руб|€|eur)/gi, ' ')
    .replace(/(฿|\$|₽|€)\s*\d[\d,.]*/g, ' ');
  return [...new Set([...s.matchAll(/(?:#\s?)?\b(\d{3,5})\b/g)].map((m) => m[1]))];
}

/** Какой документ: 'tax' (налог и พ.ร.บ. — одно поле «Налог до»), 'casco' или null (непонятно) */
export function docOfText(text, category = null, thb = null) {
  const s = String(text || '');
  if (CASCO_WORDS.test(s)) return 'casco';
  if (category === 'tax' || TAX_WORDS.test(s)) return 'tax';
  if (category === 'insurance' && thb !== null && thb !== undefined) {
    if (thb <= 2000) return 'tax';      // พ.ร.บ.: несколько сотен батов
    if (thb >= 5000) return 'casco';    // добровольная страховка — тысячи
  }
  return null;
}

const fieldOf = (doc) => (doc === 'casco' ? 'cascoUntil' : 'taxUntil');

/**
 * Дата похожа на новый срок: не раньше чем через 2 месяца от сегодня и позже старого срока больше чем на 3 месяца
 * (напоминание «истекает 20.12» — это старый срок, не продление)
 */
export const isNewTerm = (x, old, today) => isDay(x) && x > addDays(today, 60) && (!isDay(old) || x > addDays(old, 90));

/** Новый срок по дню оплаты: вовремя — старый + 1 год; поздно или срока не было — день оплаты + 1 год (спросит) */
export function renewedUntil(old, payDay) {
  if (isDay(old) && payDay <= addDays(old, LATE_DAYS)) return { value: addMonths(old, 12), late: false };
  return { value: addMonths(payDay, 12), late: true };
}

/* ------------------------------------------------------------ Фото документа */

const READ_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['doc', 'until', 'plate', 'sure'],
  properties: {
    doc: { type: 'string', enum: ['tax', 'prb', 'casco', 'other'] },
    until: { type: 'string', description: 'Expiry date YYYY-MM-DD in the Gregorian calendar (Thai Buddhist year minus 543), empty if not visible' },
    plate: { type: 'string', description: 'Plate number as printed on the document, empty if not visible' },
    sure: { type: 'integer', description: '0–100: how sure you are about the expiry date' }
  }
};
const READ_SYSTEM = `You read photos of a Thai vehicle document for a scooter, motorcycle and car rental company in Phuket.
Decide which document it is: the annual vehicle tax sticker or tax receipt (ป้ายภาษี, ใบเสร็จรับเงินภาษีรถ) → "tax";
the compulsory motor insurance policy (พ.ร.บ., CMI) → "prb"; a voluntary motor insurance policy (ประกันภัยภาคสมัครใจ, ชั้น 1/2/3) → "casco";
anything else (a transfer slip, a receipt without dates, a person) → "other".
Give its EXPIRY date (วันสิ้นอายุ, หมดอายุ, ถึงวันที่, valid until) as YYYY-MM-DD in the Gregorian calendar: a Thai Buddhist year minus 543.
Give the plate number printed on it. If you cannot read the expiry date for sure, return an empty date. Never guess.`;

/**
 * ИИ читает срок с фото документа в сообщении группы — один раз на сообщение.
 * { doc, until, plate, sure } | null; cache: false — только из сохранённого (без вызова ИИ)
 */
export async function readDocPhoto(messageId, { cache = false } = {}) {
  const saved = q.read.get(String(messageId));
  if (saved) return saved.result ? parse(saved.result, null) : null;
  if (cache) return null;
  const images = [];
  for (const m of q.media.all(String(messageId), String(messageId))) {
    const f = mediaFile(m.id);
    if (!f) continue;
    try {
      const buf = fs.readFileSync(f.path);
      if (buf.length <= PHOTO_MAX_BYTES) images.push({ type: m.mime || 'image/jpeg', data: buf.toString('base64') });
    } catch { /* файл удалили по сроку хранения */ }
  }
  if (!images.length) {
    q.saveRead.run(String(messageId), nowIso(), null, 'no_photo');
    return null;
  }
  try {
    const { askStructured, photoContent } = await import('./ai/claude.js');
    const { result } = await askStructured({ system: READ_SYSTEM, content: photoContent(images, 'Read the document.'), schema: READ_SCHEMA,
      purpose: 'analyst_doc', bot: 'analyst', effort: 'medium', staff: null });
    const r = {
      doc: ['tax', 'prb', 'casco', 'other'].includes(result?.doc) ? result.doc : 'other',
      until: isDay(result?.until) ? result.until : '',
      plate: clip(result?.plate, 20),
      sure: Math.max(0, Math.min(100, Math.round(Number(result?.sure) || 0)))
    };
    q.saveRead.run(String(messageId), nowIso(), JSON.stringify(r), null);
    return r;
  } catch (err) {
    // ИИ выключен, нет ключа или лимит — не сохраняем: прочитает, когда ИИ снова будет доступен
    console.error(`Analyst doc photo ${messageId}:`, err.code || err.message);
    return null;
  }
}

/* ------------------------------------------------------------ Что проверить */

/** Сроки, которые ищем: налог — истёк, ≤ 30 дней или пусто; страховка — истекает (пустую — только по документу) */
function docTargets(today) {
  const out = [];
  for (const v of listVehicles()) {
    if (isSold(v.plate)) continue;
    for (const field of DOC_FIELDS) {
      const until = v[field] || '';
      const st = docState(until, today);
      if (st && st.level === 'ok') continue;
      out.push({ v, field, until, st, strict: field === 'cascoUntil' && !until });
    }
  }
  return out;
}

/** Ключ предложения: машина, поле, старый срок и новый — новое доказательство с другой датой — новый ключ */
const keyOf = (vid, field, old, value) => `doc:${vid}:${field}:${old || 'none'}:${value}`;

/**
 * Предложения Аналитика по срокам налога и страховки (kind 'field' с old — продление).
 * out — уверенные (сделает сам по порогу), hyps — вопросы владельцу и админу
 */
export async function docProposals(now, out, hyps, { aiReads = READS_PER_SCAN } = {}) {
  const today = todayIso(new Date(now));
  const targets = docTargets(today);
  if (!targets.length) return;
  const since = targets.reduce((min, t) => {
    const from = isDay(t.until) ? addDays(t.until, -EARLY_DAYS) : addDays(today, -NO_DATE_DAYS);
    return from < min ? from : min;
  }, today);
  const expenses = q.expenses.all(since);
  const sinceIso = `${since}T00:00:00+07:00`;
  const groupMsgs = q.groupMsgs.all(new Date(Date.parse(sinceIso)).toISOString());
  const finMsgs = q.finMsgs.all(new Date(Date.parse(sinceIso)).toISOString());
  let reads = aiReads;

  // Фото без госномера в подписи: госномер прочитает ИИ (только если в тексте нет номера)
  const msgItems = [];
  for (const m of groupMsgs) {
    if (!DOC_WORDS.test(m.text || '')) continue;
    const plates = new Set([...platesIn(m.text), ...q.msgPlates.all(m.id).map((r) => r.plate)]);
    msgItems.push({ src: 'group', id: m.id, ts: m.ts, text: m.text || '', media: m.media_count > 0, plates: [...plates] });
  }
  for (const m of finMsgs) {
    if (!DOC_WORDS.test(m.text || '')) continue;
    msgItems.push({ src: 'fin', id: m.id, ts: m.ts, text: m.text || '', media: false, plates: platesIn(m.text) });
  }

  for (const t of targets) {
    const { v, field, until } = t;
    const from = isDay(until) ? addDays(until, -EARLY_DAYS) : addDays(today, -NO_DATE_DAYS);
    const base = { vehicleId: v.id, plate: v.plate, model: modelOf(v), field, old: until };
    const ev = [];   // { rule, value, from, note, at, conf }

    // 1. Расходы «Налог» / «Страховка» по этой машине
    const exp = expenses.filter((e) => e.date >= from && e.date <= today
      && (Number(e.vehicle_id) === v.id || (!e.vehicle_id && samePlate(e.plate, v.plate))));
    for (const e of exp) {
      const text = `${e.vendor || ''} ${e.note || ''}`;
      const doc = docOfText(text, e.category, e.thb);
      if (doc && fieldOf(doc) !== field) continue;
      if (!doc && field !== 'taxUntil') continue;
      if (t.strict && !doc) continue;
      const r = renewedUntil(until, e.date);
      ev.push({ rule: r.late || !doc || !until ? 'doc_guess' : 'doc_expense', value: r.value, from: `expense:${e.id}`, at: e.date,
        note: clip(`${e.category} ${Number(e.thb || 0).toLocaleString('en-US')} ฿ · ${e.date}${text.trim() ? ` · ${text}` : ''}${e.by_name ? ` · ${e.by_name}` : ''}`) });
      break;   // хватит последней оплаты
    }

    // 2. Сообщения групп
    for (const m of msgItems) {
      const day = bkkDay(m.ts);
      if (day < from || day > today) continue;
      // Документ по словам; слова общие («insurance») — по тексту только налог, по фото — что на фото
      const doc = docOfText(m.text);
      if (doc && fieldOf(doc) !== field) continue;
      const byText = Boolean(doc) || field === 'taxUntil';
      let mine = m.plates.some((p) => samePlate(p, v.plate));
      // Новая дата в тексте (напоминание «истекает 20.12» — не продление)
      const fresh = datesIn(m.text).filter((x) => isNewTerm(x, until, today));
      if (mine && fresh.length && byText) {
        ev.push({ rule: 'doc_text', value: fresh[fresh.length - 1], from: `${m.src}:${m.id}`, at: m.ts, note: clip(m.text) });
        continue;
      }
      // Фото документа: срок читает ИИ (подпись без номера — номер с фото)
      if (m.media && (mine || !m.plates.length)) {
        let r = await readDocPhoto(m.id, { cache: true });
        if (!r && reads > 0 && !q.read.get(String(m.id))) { reads -= 1; r = await readDocPhoto(m.id); }
        if (r && !mine && r.plate) mine = samePlate(r.plate, v.plate);
        if (r && mine && r.until && r.doc !== 'other' && fieldOf(r.doc === 'prb' ? 'tax' : r.doc) === field
          && isNewTerm(r.until, until, today)) {
          ev.push({ rule: 'doc_photo', value: r.until, from: `photo:${m.id}`, at: m.ts, note: clip(m.text), conf: r.sure >= 80 ? null : Math.min(85, r.sure) });
          continue;
        }
      }
      // «Renewed / paid» без даты — день сообщения как день оплаты (только вопросом)
      if (mine && byText && !t.strict && RENEW_WORDS.test(m.text) && !NOT_YET.test(m.text) && !m.text.includes('?')) {
        const r = renewedUntil(until, day);
        ev.push({ rule: 'doc_guess', value: r.value, from: `${m.src}:${m.id}`, at: m.ts, note: clip(m.text) });
      }
    }
    if (!ev.length) continue;

    const strong = ev.filter((e) => e.rule !== 'doc_guess');
    const values = [...new Set(strong.map((e) => e.value))];
    if (values.length === 1) {
      const best = strong.slice().sort((a, b) => (DOC_RULES[b.rule] - DOC_RULES[a.rule]))[0];
      const conf = best.conf ?? DOC_RULES[best.rule];
      out.push({ key: keyOf(v.id, field, until, best.value), rule: best.rule, kind: 'field', target: `veh:${v.id}`, confidence: conf,
        data: { ...base, value: best.value, from: best.from, note: best.note, at: best.at, also: strong.filter((e) => e !== best).map((e) => e.from).slice(0, 3) } });
      continue;
    }
    if (values.length > 1) {
      const vals = values.slice(-4).map((value) => { const e = strong.find((x) => x.value === value); return { value, from: e.from, note: e.note }; });
      hyps.push({ key: `${keyOf(v.id, field, until, 'multi')}:${values.join(',')}`, rule: 'doc_text', kind: 'field', target: `veh:${v.id}`, confidence: 60,
        data: { ...base, values: vals, best: null } });
      continue;
    }
    // Только догадки: самая свежая — вопросом
    const g = ev.slice().sort((a, b) => String(b.at).localeCompare(String(a.at)))[0];
    out.push({ key: keyOf(v.id, field, until, g.value), rule: 'doc_guess', kind: 'field', target: `veh:${v.id}`, confidence: DOC_RULES.doc_guess,
      data: { ...base, value: g.value, from: g.from, note: g.note, at: g.at } });
  }
}

/* ------------------------------------------------------------ Запись и отмена */

/** Продление в силе: в карточке всё ещё старый срок */
export const renewalValid = (d) => {
  const v = getVehicle(d.vehicleId);
  return Boolean(v) && String(v[d.field] || '') === String(d.old || '');
};

/** Записать новый срок (налог или страховка); true — записан */
export function writeDoc(vehicleId, field, value, by) {
  if (!DOC_FIELDS.includes(field) || !isDay(value)) return false;
  return Boolean(setVehicleDocs(vehicleId, { [field]: value }, by));
}

/** Отменить: вернуть старый срок, только если в карточке всё ещё то, что записал Аналитик */
export function undoDoc(d, by) {
  const v = getVehicle(d.vehicleId);
  if (!v || String(v[d.field] || '') !== String(d.value || '')) return false;
  return Boolean(setVehicleDocs(d.vehicleId, { [d.field]: d.old || '' }, by));
}

/* ------------------------------------------------------------ Вопрос в рабочей группе */

const openFor = (vid, field) => Boolean(q.openDoc.get(`doc:${vid}:${field}:%`) || q.plannedDoc.get(`doc:${vid}:${field}:%`));

/** Кого спросить в группе: налог истёк или осталось ≤ 7 дней, а Аналитик ничего не нашёл и не спрашивает вас */
export function docAskList(today = todayIso()) {
  const out = [];
  for (const v of listVehicles()) {
    if (isSold(v.plate)) continue;
    const st = docState(v.taxUntil, today);
    if (!st || st.days > ASK_DAYS || openFor(v.id, 'taxUntil')) continue;
    out.push({ vehicleId: v.id, plate: v.plate, what: [modelOf(v), v.plate ? `#${v.plate}` : ''].filter(Boolean).join(' '), until: st.until, days: st.days });
  }
  return out.sort((a, b) => a.days - b.days);
}

/** Вопрос ещё нужен: срок тот же, и Аналитик по нему ничего не предлагает */
export function docAskOpen(d) {
  const v = getVehicle(d.vehicleId);
  return Boolean(v) && String(v.taxUntil || '') === String(d.until || '') && !openFor(v.id, 'taxUntil');
}

/**
 * Ответ на вопрос «налог продлили?»: новая дата в тексте, фото документа, «not yet» или «yes» без даты.
 * { state: 'answered' | 'unclear', result, proposal? } — proposal analystQuestions передаёт Аналитику
 */
export async function docAnswer(row, d, replies, now = Date.now()) {
  const v = getVehicle(d.vehicleId);
  if (!v) return { state: 'answered', result: 'gone' };
  const old = v.taxUntil || '';
  const today = todayIso(new Date(now));
  const base = { vehicleId: v.id, plate: v.plate, model: modelOf(v), field: 'taxUntil', old };
  const prop = (rule, value, from, note, at, conf = DOC_RULES[rule]) => ({
    key: keyOf(v.id, 'taxUntil', old, value), rule, kind: 'field', target: `veh:${v.id}`, confidence: conf,
    data: { ...base, value, from, note: clip(note), at, question: row.id }
  });
  let yes = null;
  let no = false;
  for (const r of replies) {
    const text = String(r.text || '');
    const fresh = datesIn(text).filter((x) => isNewTerm(x, old, today));
    if (fresh.length) return { state: 'answered', result: 'date', proposal: prop('doc_answer', fresh[fresh.length - 1], `answer:${row.id}`, text, r.ts) };
    if (r.media_count > 0) {
      const read = await readDocPhoto(r.id);
      if (read?.until && ['tax', 'prb'].includes(read.doc) && isNewTerm(read.until, old, today)
        && (!read.plate || samePlate(read.plate, v.plate))) {
        return { state: 'answered', result: 'photo', proposal: prop('doc_photo', read.until, `photo:${r.id}`, text, r.ts, read.sure >= 80 ? DOC_RULES.doc_photo : Math.min(85, read.sure)) };
      }
    }
    if (NOT_YET.test(text)) no = true;
    else if (YES.test(text) || RENEW_WORDS.test(text)) yes = r;
  }
  if (no) return { state: 'answered', result: 'not_yet' };
  if (yes) {
    const r = renewedUntil(old, bkkDay(yes.ts));
    return { state: 'answered', result: 'ask_owner', proposal: prop('doc_guess', r.value, `answer:${row.id}`, yes.text, yes.ts) };
  }
  return { state: 'unclear', result: 'unclear' };
}
