/**
 * 📝 Отчёт составляет бот, сотрудник отвечает «ок» (решение владельца 01.01.2027).
 *   «принял ADV 7032» + фото → портал: клиент, залог, даты; фото: пробег и топливо → «проверь: …, ок?» → «ок» → отчёт записан
 * Не видно пробега — просим снять ещё раз или написать цифрами. Поправка словами («fuel 50», «залог вернул в батах») — исправляем и показываем снова.
 *
 * В рабочей группе отчёт ложится в то же сообщение сотрудника (как правка в WhatsApp): второй записи не будет.
 * В личном чате готовый отчёт с фото бот отправляет в рабочую группу — его видят все, и читают его так же, как любой отчёт.
 * Полный отчёт, написанный человеком, не трогаем.
 */

import fs from 'node:fs';
import * as db from './db.js';
import { bangkokDay, digits } from './util.js';
import { aiAllowed } from './itSettings.js';
import { logEvent } from './apEvents.js';
import { fleetRows, dayNo } from './pultFacts.js';
import { plateKey } from './fleet.js';
import { vehicleByPlate } from './fleetStore.js';
import { parseMessage, datesFor } from './journal/parse.js';
import { mediaFile, editMessage } from './journal/journal.js';
import { modelsByWords, numbersIn } from './apWork.js';
import { langOf, readReply } from './apPeople.js';

const HOUR = 3600000;
/** Черновик ждёт ответа столько; в группе без цитаты — меньше: слова могут быть уже не о нём */
const LIVE_MS = 6 * HOUR;
const NEAR_MS = 20 * 60000;
const PHOTO_MS = 10 * 60000;
const MAX_PHOTOS = 8;

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };

let Q = null;
const q = () => Q || (Q = {
  live: db.raw.prepare("SELECT * FROM ap_drafts WHERE person = ? AND place = ? AND kind IN ('return', 'issue') AND state IN ('ask', 'ready') AND updated_at >= ? ORDER BY id DESC LIMIT 1"),
  add: db.raw.prepare('INSERT INTO ap_drafts (created_at, updated_at, person, place, kind, plate, data, state, source_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
  put: db.raw.prepare('UPDATE ap_drafts SET updated_at = ?, data = ?, state = ?, message_id = COALESCE(?, message_id) WHERE id = ?'),
  take: db.raw.prepare("UPDATE ap_drafts SET state = 'done', updated_at = ? WHERE id = ? AND state IN ('ask', 'ready')"),
  stored: db.raw.prepare('UPDATE ap_drafts SET stored_id = ? WHERE id = ?'),
  off: db.raw.prepare("UPDATE ap_drafts SET state = 'off', updated_at = ? WHERE person = ? AND place = ? AND kind IN ('return', 'issue') AND state IN ('ask', 'ready')"),
  photos: db.raw.prepare(`SELECT m.id FROM wa_media m JOIN wa_messages w ON w.id = m.message_id WHERE w.author = ? AND w.ts BETWEEN ? AND ? AND COALESCE(m.mime, 'image/jpeg') LIKE 'image/%'
    ORDER BY m.id DESC LIMIT ?`),
  reports: db.raw.prepare(`SELECT m.ts, m.kind, m.data FROM wa_message_plates p JOIN wa_messages m ON m.id = p.message_id WHERE p.plate = ? AND m.status != 'ignored'
    AND m.ts >= ? AND m.ts <= ? AND m.kind IN ('booking', 'issue', 'extension') ORDER BY m.ts DESC LIMIT 12`),
  author: db.raw.prepare('UPDATE wa_messages SET author = ?, author_name = COALESCE(?, author_name) WHERE id = ?')
});

/* ------------------------------------------------------------ «Принял ADV 7032» */

const RETURN = /\b(?:acc?epted|acept\w*|returned|got (?:it )?back|took (?:it )?back|is back|came back|picked ?up|collected)\b|\bback\b|приня[лт]\p{L}*|забрал\p{L}*|вернул\p{L}*|รับรถคืน|รับกลับ|คืนรถ|คืนแล้ว|รับคืน|เก็บรถ|เก็บแล้ว|รับรถแล้ว/iu;
const ISSUE = /\b(?:rented|delivered|handed over|issued|gave (?:it |the (?:bike|car|scooter|key)s? )?to (?:the )?(?:client|customer))\b|выдал\p{L}*|отдал\p{L}*|доставил\p{L}*|ส่งรถ|ส่งแล้ว|ส่งมอบ|ปล่อยรถ/iu;
const NOT_NOW = /\?|\b(?:will|going to|need to|please|pls|can you|tomorrow|to (?:pick|deliver|return|collect|change))\b|завтра|нужно|надо|пожалуйста|พรุ่งนี้|ต้อง|ช่วย|ไหม|มั้ย/iu;
/** «Принял 12 500», «collected 5000 from 744», «отдал Джеки 20 000» — это про деньги (apCash.js), а не про технику */
const SUM_NEXT = /(?:принял\p{L}*|получил\p{L}*|забрал\p{L}*|отдал\p{L}*|вернул\p{L}*|acc?epted|received|collected|returned|gave|handed over|picked ?up|got|รับเงิน|ส่งเงิน)[^\d\n]{0,24}(?<![\d.,])(?:\d{1,3}(?:[ ,]\d{3})+(?!\d)|\d{5,}|\d+(?:[.,]\d+)?\s*[kк](?!\p{L})|\d{3,}\s*(?:thb|baht|bath|бат\p{L}*|฿|บาท|usdt?|\$|руб\p{L}*|from|от|จาก))(?!\s*(?:km|км|กม))/iu;
/** В отчёте человека уже есть главное — это полный отчёт */
const full = (f) => [f.mileage?.length, f.fuel?.length, f.location, f.contact, f.from, f.money?.length].filter(Boolean).length >= 3;

/** Короткое «принял / выдал <техника>»: { kind, plate, model } или null. rows — парк сейчас (pultFacts.js) */
export function draftIntent(text, rows) {
  const s = String(text || '').trim();
  if (!s || s.length > 240 || NOT_NOW.test(s) || SUM_NEXT.test(s)) return null;
  const kind = ISSUE.test(s) ? 'issue' : RETURN.test(s) ? 'return' : null;
  if (!kind) return null;
  const parsed = parseMessage(s, new Date());
  if (full(parsed.fields || {}) || ['booking', 'pickup_task', 'change_task', 'changed', 'extension', 'service', 'cancel'].includes(parsed.kind)) return null;
  const nums = new Set((s.match(/(?<![\d.,])\d{2,4}(?![\d.,]*\d)/g) || []).map(plateKey));
  const byPlate = rows.filter((r) => nums.has(plateKey(r.plate)));
  if (byPlate.length === 1) return { kind, row: byPlate[0] };
  if (byPlate.length > 1) {
    // «принял ADV 350 7032»: 350 — тоже чей-то номер; главный — у модели, которую назвали
    const named = modelsByWords(s.replace(/\d{2,4}/g, ' '), byPlate);
    const one = byPlate.filter((r) => named.has(r.model));
    return one.length === 1 ? { kind, row: one[0] } : null;
  }
  const words = s.replace(RETURN, ' ').replace(ISSUE, ' ');
  const named = modelsByWords(words, rows);
  const fit = rows.filter((r) => named.has(r.model) && (kind === 'return' ? ['rent', 'ask'].includes(r.group) : r.segs.some((x) => x.k === 'b' && x.a >= -1 && x.a <= 1)));
  return fit.length === 1 ? { kind, row: fit[0] } : null;
}

/* ------------------------------------------------------------ Что знает портал */

const amt = (a) => `${Number(a.amount).toLocaleString('en-US')} ${String(a.currency || 'THB').toLowerCase()}`;

/** Какой залог взяли на самом деле: { amount, currency } | { options } — в отчёте два варианта | null */
export function depositOf(fields) {
  const money = fields?.money || [];
  const dep = money.filter((m) => m.key === 'deposit' && m.amounts?.length);
  if (!dep.length) return null;
  const exact = [...dep].reverse().find((m) => m.amounts.length === 1);
  if (exact) return exact.amounts[0];
  const options = dep.at(-1).amounts.slice(0, 3);
  // «Received: 7,000 thb + 300 usd»: валюта из строки полученного решает
  const got = money.filter((m) => m.key === 'received' || (m.key === 'total' && /received/i.test(m.text || ''))).flatMap((m) => m.amounts || []);
  const hit = options.filter((o) => o.currency !== 'THB' && got.some((g) => g.currency === o.currency && g.amount === o.amount));
  return hit.length === 1 ? hit[0] : { options };
}

const line = (fields, key) => (fields?.money || []).find((m) => m.key === key)?.text || null;

/** Данные для отчёта из портала и прежних отчётов группы об этой машине */
export function knownFacts(kind, row, now = Date.now()) {
  const reports = q().reports.all(String(row.plate), new Date(now - 120 * 24 * HOUR).toISOString(), new Date(now + HOUR).toISOString())
    .map((r) => ({ kind: r.kind, ts: r.ts, fields: parse(r.data, {}).fields || {} }));
  const today = bangkokDay(now);
  if (kind === 'return') {
    const last = reports.find((r) => r.kind === 'issue') || reports.find((r) => r.kind === 'booking' && (datesFor(r.fields, row.plate).from || '9999') <= today);
    return { deposit: last ? depositOf(last.fields) : null, contact: last?.fields.contact || null, helmets: last?.fields.helmets ?? null };
  }
  const book = reports.find((r) => r.kind === 'booking' && Math.abs(dayNo(datesFor(r.fields, row.plate).from || '2000-01-01', now)) <= 3);
  if (!book) return { deposit: null };
  const f = book.fields, d = datesFor(f, row.plate);
  return { deposit: depositOf(f), contact: f.contact || null, helmets: f.helmets ?? null, from: d.from, to: d.to, location: f.location || null,
    lines: ['rent', 'delivery', 'booking_received'].map((k) => line(f, k)).filter(Boolean),
    due: (f.money || []).find((m) => m.key === 'left')?.amounts?.[0] || (f.money || []).find((m) => m.key === 'total')?.amounts?.[0] || (f.money || []).find((m) => m.key === 'rent')?.amounts?.[0] || null };
}

/* ------------------------------------------------------------ Фото приборов */

const DASH = {
  type: 'object', additionalProperties: false, required: ['odometer', 'unit', 'fuel_percent', 'sure'],
  properties: {
    odometer: { type: 'integer', description: 'Total odometer (ODO), digits only. Never the trip meter. 0 if it is not readable for sure' },
    unit: { type: 'string', enum: ['km', 'mi', 'unknown'] },
    fuel_percent: { type: 'integer', description: 'Fuel level 0-100 in steps of 10, -1 if the gauge is not visible' },
    sure: { type: 'integer', description: '0-100: how sure you are about the odometer' }
  }
};
let readDash = async (images) => {
  const { askStructured, photoContent } = await import('./ai/claude.js');
  const { result } = await askStructured({
    system: 'You read photos of a rental vehicle in Phuket. Find the instrument panel among the photos. Read the TOTAL odometer (ODO), never TRIP A/B, and the fuel gauge. Never guess digits: if a digit is unclear, return 0.',
    content: photoContent(images, 'Read the odometer and the fuel level.'), schema: DASH, purpose: 'staff_photo', bot: 'assistant', effort: 'medium', staff: null
  });
  return result;
};
/** Тестам */
export function setDraftReader(fn) { readDash = fn; }

async function dashboard(images) {
  if (!images.length || !aiAllowed('staff_photo').ok) return {};
  try {
    const r = await readDash(images);
    const km = Number(r?.odometer) > 0 && Number(r.sure) >= 80 ? Math.round(r.unit === 'mi' ? r.odometer * 1.60934 : r.odometer) : null;
    return { km, fuel: Number(r?.fuel_percent) >= 0 && Number(r.fuel_percent) <= 100 ? Math.round(r.fuel_percent) : null };
  } catch (err) {
    console.error('Autopilot draft: dashboard not read:', err.code || err.message);
    return {};
  }
}

const TYPE = (mime) => (/png/i.test(mime || '') ? 'image/png' : /webp/i.test(mime || '') ? 'image/webp' : 'image/jpeg');
/** Фото из группы (wa_media) и из личного чата (id сообщения → файл у модуля WhatsApp) */
async function imagesOf(photos) {
  const out = [];
  for (const p of photos.slice(0, MAX_PHOTOS)) {
    try {
      if (p.media) {
        const f = mediaFile(p.media);
        if (f) out.push({ type: TYPE(f.mime), data: fs.readFileSync(f.path).toString('base64') });
      } else if (p.wa) {
        const buffer = await loadDirect(p.wa);
        if (buffer) out.push({ type: 'image/jpeg', data: Buffer.from(buffer).toString('base64') });
      }
    } catch (err) { console.error('Autopilot draft: photo not loaded:', err.code || err.message); }
  }
  return out;
}
let loadDirect = async (id) => (await import('./wabot.js')).waMedia(id);
export function setDraftLoader(fn) { loadDirect = fn; }

// Фото из личного чата, пришедшие до слов: «принял 7032» напишут следом
const early = new Map();
export const keepPhoto = (key, id, now = Date.now()) => early.set(key, [...(early.get(key) || []).filter((p) => now - p.at < PHOTO_MS), { wa: id, at: now }].slice(-MAX_PHOTOS));

/** Фото из личного чата к этим словам (и присланные чуть раньше) → [{ type, data }] */
export async function directPhotos(key, list, now = Date.now()) {
  const photos = [...(early.get(key) || []).filter((p) => now - p.at < PHOTO_MS), ...list.filter((r) => r.media_count).map((r) => ({ wa: r.id }))];
  early.delete(key);
  return photos.length ? imagesOf(photos.slice(-3)) : [];
}

/* ------------------------------------------------------------ Отчёт */

const dmy = (iso) => { const [y, m, d] = iso.split('-'); return `${d}.${m}.${y.slice(2)}`; };
const num = (n) => Number(n).toLocaleString('en-US');

/** Отчёт обычными словами группы. contact: false — без телефона клиента (так показываем сотруднику) */
export function draftReport(kind, d, { contact = true } = {}) {
  if (d.text) return contact || !d.contact ? d.text : d.text.split(d.contact).join('').replace(/\n\s*Contact\s*:?\s*$/i, '').trim();
  const by = d.phone ? ` by @${d.phone}` : '';
  const dep = d.deposit && !d.deposit.options ? amt(d.deposit) : null;
  const tech = [d.location ? `Location: ${d.location}` : '', d.fuel !== null && d.fuel !== undefined ? `Fuel: ${d.fuel}%` : '', d.km ? `Mileage: ${num(d.km)}` : ''];
  const blocks = kind === 'return'
    ? [['Accepted', `${d.model} #${d.plate}`], tech, [d.received ? `Received: ${amt(d.received)} in cash${by}` : ''],
      [dep && !d.keep ? `Returned: ${dep} in cash (Deposit received in cash)` : '', d.keep ? 'Deposit is not returned yet' : ''], [Number(d.helmets) > 0 ? `Helmet: ${d.helmets}` : '']]
    : [['Rented', `${d.model} #${d.plate}`], tech, [d.from ? `From: ${dmy(d.from)}` : '', d.to ? `To: ${dmy(d.to)}` : '', d.from && d.to ? `${Math.round((Date.parse(d.to) - Date.parse(d.from)) / 86400000) + 1} days` : ''],
      [...(d.lines || []).slice(0, 1), dep ? `Deposit: ${dep}` : '', ...(d.lines || []).slice(1)],
      [d.due || dep ? `Received: ${[d.due ? amt(d.due) : '', dep].filter(Boolean).join(' + ')} (in cash${by})` : ''], [Number(d.helmets) > 0 ? `Helmet: ${d.helmets}` : '']];
  if (contact && d.contact) blocks.push(['Contact', d.contact]);
  return blocks.map((b) => b.filter(Boolean).join('\n')).filter(Boolean).join('\n\n');
}

/** Чего не хватает: km — нет пробега, kmSure — пробег не сходится с прежним, deposit — какой из двух залогов */
export function draftNeeds(d) {
  if (d.text) return [];
  const needs = [];
  if (!d.km) needs.push('km');
  else if (d.lastKm && (d.km < d.lastKm - 50 || d.km > d.lastKm + 15000) && d.kmSaid !== d.km) needs.push('kmSure');
  if (d.deposit?.options) needs.push('deposit');
  return needs;
}

const WORDS = {
  en: {
    check: 'Please check, and I will record it:', ok: 'All correct? Reply «ok», or just write what to change.', done: 'Recorded, thank you!', off: 'Okay, I am not recording it.',
    km: 'I can\'t see the mileage. Take one more photo of the dashboard, or just write the number.', kmSure: 'Mileage {km}? Before it was {last}. Please write the right number.', deposit: 'Which deposit: {list}?',
    what: 'Got the photos. Which vehicle is it, and what happened: came back or given to the client?', unread: 'Sorry, I did not get it. What should I change?'
  },
  th: {
    check: 'เช็กให้หน่อยนะ เดี๋ยวบันทึกให้เลย:', ok: 'ถูกต้องไหม? ตอบ ok หรือพิมพ์สิ่งที่ต้องแก้มาได้เลย', done: 'บันทึกแล้ว ขอบคุณนะ!', off: 'ได้ ยังไม่บันทึกนะ',
    km: 'ยังไม่เห็นเลขไมล์ ถ่ายหน้าปัดมาอีกรูป หรือพิมพ์ตัวเลขมาได้เลย', kmSure: 'เลขไมล์ {km} ใช่ไหม? ครั้งก่อน {last} ช่วยพิมพ์เลขที่ถูกต้องหน่อย', deposit: 'มัดจำอันไหน: {list}?',
    what: 'ได้รูปแล้ว คันไหน และเป็นรถที่รับคืนหรือส่งให้ลูกค้า?', unread: 'ขอโทษนะ ยังไม่เข้าใจ ต้องแก้ตรงไหน?'
  },
  ru: {
    check: 'Проверь, и я запишу:', ok: 'Всё верно? Ответь «ок» или напиши, что поправить.', done: 'Записал, спасибо!', off: 'Хорошо, не записываю.',
    km: 'Не вижу пробег. Сфоткай приборы ещё раз или напиши цифрами.', kmSure: 'Пробег {km}? В прошлый раз было {last}. Напиши верное число.', deposit: 'Какой залог: {list}?',
    what: 'Фото получил. Какая это техника и что с ней: вернули или отдали клиенту?', unread: 'Не понял. Что поправить?'
  }
};
const w = (lang, key, o = {}) => (WORDS[lang] || WORDS.en)[key].replace(/\{(\w+)\}/g, (_, k) => o[k] ?? '');

/** Сообщение сотруднику: чего не хватает или готовый отчёт на проверку. В группе тайскоязычному — вопрос на двух языках */
export function draftMessage(kind, d, lang, place) {
  const needs = draftNeeds(d);
  const langs = place === 'group' && lang === 'th' ? ['th', 'en'] : [lang];
  if (needs.length) {
    const o = { km: num(d.km || 0), last: num(d.lastKm || 0), list: (d.deposit?.options || []).map(amt).join(' / ') };
    return [`${d.model} #${d.plate}`, ...langs.map((l) => needs.map((k) => w(l, k, o)).join('\n'))].join('\n');
  }
  return [langs.map((l) => w(l, 'check')).join('\n'), draftReport(kind, d, { contact: false }), langs.map((l) => w(l, 'ok')).join('\n')].join('\n\n');
}

/* ------------------------------------------------------------ Поправки словами */

const FUEL = /(?:fuel|gas|petrol|бензин\p{L}*|топлив\p{L}*|น้ำมัน)\D{0,12}(\d{1,3})\s*%?|(?<!\d)(\d{1,3})\s*%/iu;
const FULL_TANK = /\bfull(?: tank)?\b|полный(?: бак)?|เต็ม/iu;
const KM = /(?:mileage|odo|km|пробег|км|ไมล์|กม\.?)\D{0,10}(\d[\d ,.]{1,9})|(\d[\d ,.]{1,9}\d)\s*(?:km|км|กม)/iu;
const bare = (s) => /^\D{0,3}(\d[\d ,.]{2,9})\D{0,3}$/u.exec(s)?.[1] || null;
const int = (s) => Number(String(s || '').replace(/\D/g, '')) || null;

/** Поправка простыми словами: какие поля изменились ({} — код не понял, спросим ИИ) */
export function readFix(text, d) {
  const s = String(text || '').trim();
  const out = {};
  const needs = draftNeeds(d);
  const fuel = FUEL.exec(s);
  if (fuel) { const v = Number(fuel[1] || fuel[2]); if (v <= 100) out.fuel = v; } else if (FULL_TANK.test(s)) out.fuel = 100;
  const km = KM.exec(s);
  const lone = bare(s);
  if (km) out.km = int(km[1] || km[2]);
  else if (lone && (needs.includes('km') || needs.includes('kmSure')) && int(lone) > 99) out.km = int(lone);
  if (out.km) out.kmSaid = out.km;
  if (d.deposit?.options) {
    const hit = d.deposit.options.filter((o) => numbersIn(s).has(Number(o.amount)) || (o.currency === 'USD' ? /usd|\$|dollar|доллар|ดอลลาร์/iu : o.currency === 'EUR' ? /eur|€|евро|ยูโร/iu : o.currency === 'RUB' ? /rub|₽|рубл|รูเบิล/iu : /thb|baht|bath|฿|бат|บาท/iu).test(s));
    if (hit.length === 1) out.deposit = hit[0];
  }
  return out;
}

const FIX = { type: 'object', additionalProperties: false, required: ['understood', 'report'],
  properties: { understood: { type: 'boolean' }, report: { type: 'string', description: 'The whole corrected report, same lines and format. Empty when not understood' } } };
let aiFix = async (report, said) => {
  const { askStructured } = await import('./ai/claude.js');
  const { result } = await askStructured({
    system: 'You correct a short vehicle report of a rental company. Apply only what the employee says (English, Thai or Russian), keep every other line unchanged, keep the report in English. Do not add facts. If the words are not a correction of this report, understood = false.',
    content: [{ type: 'text', text: `Report:\n${report}\n\nThe employee says:\n${said}` }], schema: FIX, purpose: 'staff_chat', bot: 'assistant', effort: 'medium', staff: null
  });
  return result;
};
/** Тестам */
export function setDraftFix(fn) { aiFix = fn; }

/** Поправка через ИИ: новые числа — только из слов сотрудника, машина прежняя. Текст отчёта или null */
async function fixByAi(kind, d, said) {
  if (!aiAllowed('staff_chat').ok) return null;
  const report = draftReport(kind, d);
  const r = await aiFix(report, said).catch((err) => { console.error('Autopilot draft: correction not read:', err.code || err.message); return null; });
  const text = String(r?.report || '').trim();
  if (!r?.understood || !text || !text.includes(`#${d.plate}`)) return null;
  const known = numbersIn(`${report}\n${said}`);
  return [...numbersIn(text)].every((n) => known.has(n)) && text.split('\n')[0] === report.split('\n')[0] ? text : null;
}

/* ------------------------------------------------------------ Разговор */

const live = (key, place, now) => q().live.get(key, place, new Date(now - LIVE_MS).toISOString()) || null;
export const hasDraft = (key, place, now = Date.now()) => Boolean(live(key, place, now));

/** Показать сотруднику черновик (или спросить недостающее) */
async function show(row, kind, d, { lang, place, out, now }) {
  const id = await out(draftMessage(kind, d, lang, place), { kind: 'draft', raw: true });
  q().put.run(new Date(now).toISOString(), JSON.stringify(d), draftNeeds(d).length ? 'ask' : 'ready', id, row);
}

/** «Принял ADV 7032» — начать черновик. true — бот ответил */
export async function draftStart({ who, place, author, text, list, out, now }) {
  if (!text) return false;
  const rows = await fleetRows(now);
  const hit = draftIntent(text, rows);
  if (!hit) return false;
  const { kind, row } = hit;
  const at = Date.parse(list.at(-1).ts);
  const photos = place === 'group'
    ? q().photos.all(String(author), new Date(at - PHOTO_MS).toISOString(), new Date(at + PHOTO_MS).toISOString(), MAX_PHOTOS).map((p) => ({ media: p.id })).reverse()
    : [...(early.get(who.key) || []).filter((p) => now - p.at < PHOTO_MS).map((p) => ({ wa: p.wa })), ...list.filter((r) => r.media_count).map((r) => ({ wa: r.id }))];
  early.delete(who.key);
  const parsed = parseMessage(text, new Date(now)).fields || {};
  const seen = await dashboard(await imagesOf(photos));
  const said = readFix(text, { km: null });
  const d = { plate: row.plate, model: row.model, phone: digits(author) || null, photos, location: parsed.location || null, received: null,
    km: said.km || parsed.mileage?.[0]?.km || seen.km || null, kmSaid: said.km || null, fuel: said.fuel ?? parsed.fuel?.[0]?.percent ?? seen.fuel ?? null,
    lastKm: vehicleByPlate(row.plate)?.mileage || null, ...knownFacts(kind, row, now) };
  if (parsed.location) d.location = parsed.location;
  const iso = new Date(now).toISOString();
  q().off.run(iso, who.key, place);
  const source = [...list].reverse().find((r) => String(r.text || '').trim())?.id || null;
  const id = Number(q().add.run(iso, iso, who.key, place, kind, row.plate, JSON.stringify(d), 'ask', source).lastInsertRowid);
  await show(id, kind, d, { lang: langOf(who.key, author).lang, place, out, now });
  return true;
}

/** Ответ на черновик: «ок», цифры, фото, поправка. true — это было о нём */
export async function draftReply({ who, place, author, text, list, quotedId, out, now }) {
  const row = live(who.key, place, now);
  if (!row) return false;
  const quoted = quotedId && String(quotedId) === row.message_id;
  if (place === 'group' && !quoted && (quotedId || now - Date.parse(row.updated_at) > NEAR_MS)) return false;
  const d = parse(row.data, {});
  const lang = langOf(who.key, author).lang;
  const talk = (k) => out(w(lang, k), { kind: 'talk', raw: true, ask: false });
  // Новый отчёт о другой машине — не поправка
  if (text && !quoted) { const other = draftIntent(text, await fleetRows(now)); if (other && plateKey(other.row.plate) !== plateKey(d.plate)) return false; }
  const at = new Date(now).toISOString();
  const media = list.filter((r) => r.media_count);
  if (media.length) {
    const more = place === 'group'
      ? q().photos.all(String(author), new Date(Date.parse(media[0].ts) - 60000).toISOString(), new Date(now + 60000).toISOString(), MAX_PHOTOS).map((p) => ({ media: p.id }))
      : media.map((r) => ({ wa: r.id }));
    const fresh = more.filter((p) => !d.photos.some((x) => x.media === p.media && x.wa === p.wa));
    d.photos = [...d.photos, ...fresh].slice(-MAX_PHOTOS);
    const seen = draftNeeds(d).some((k) => k === 'km' || k === 'kmSure') ? await dashboard(await imagesOf(fresh)) : {};
    if (seen.km) d.km = seen.km;
    if (seen.fuel !== null && seen.fuel !== undefined && (d.fuel === null || d.fuel === undefined)) d.fuel = seen.fuel;
    if (!text) {
      // Ещё одно фото к готовому черновику — молча; просили пробег — показываем, что вышло
      if (row.state === 'ready') q().put.run(at, JSON.stringify(d), 'ready', null, row.id); else await show(row.id, row.kind, d, { lang, place, out, now });
      return true;
    }
  }
  if (!text) return false;
  const words = text.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').length;
  const reply = readReply(text);
  if (reply === 'no' && words <= 3) { q().off.run(at, who.key, place); await talk('off'); return true; }
  if (reply === 'ok' && words <= 4) {
    if (row.state !== 'ready') { await show(row.id, row.kind, d, { lang, place, out, now }); return true; }
    return finish(row, d, { who, place, author, list, out, talk, now });
  }
  const fix = readFix(text, d);
  if (Object.keys(fix).length) Object.assign(d, fix);
  else {
    // В группе чужой разговор за поправку не принимаем: только цитата или короткие слова сразу
    if (place === 'group' && !quoted && words > 12) return false;
    const fixed = draftNeeds(d).length ? null : await fixByAi(row.kind, d, text);
    if (!fixed) {
      if (place === 'group' && !quoted) return false;
      await talk('unread');
      return true;
    }
    d.text = fixed;
  }
  await show(row.id, row.kind, d, { lang, place, out, now });
  return true;
}

let post = async (report, images, phone) => {
  const { wabotSend, wabotSettings, wabotGroupPhotos } = await import('./wabot.js');
  const group = wabotSettings().eventsGroup;
  if (!group) throw Object.assign(new Error('work group is not chosen'), { code: 'no_group' });
  const id = await wabotSend(group, report, null, phone && report.includes(`@${phone}`) ? { mentions: [phone] } : {});
  if (images.length) await wabotGroupPhotos(group, images.map((x) => Buffer.from(x.data, 'base64'))).catch((err) => console.error('Autopilot draft: photos not sent:', err.message));
  return id;
};
/** Тестам: fn(report, images, phone) → id сообщения группы */
export function setDraftPost(fn) { post = fn; }
let reread = async (id) => (await import('./groupReader.js')).readSoon(id, { edited: true });
export function setDraftReread(fn) { reread = fn; }

/** «Ок» — отчёт записан */
async function finish(row, d, { who, place, author, list, out, talk, now }) {
  // Отметка до записи: второе «ок» не запишет второй раз
  if (!q().take.run(new Date(now).toISOString(), row.id).changes) return true;
  const report = draftReport(row.kind, d);
  try {
    let id = null;
    if (place === 'group' && row.source_id && editMessage(row.source_id, report)) { id = row.source_id; await reread(id); } else {
      id = String(await post(report, place === 'direct' ? await imagesOf(d.photos || []) : [], d.phone));
      // Автор отчёта — сотрудник: вопросы по нему пойдут ему, а не боту. Ждём, пока Наблюдатель запишет текст и фото
      setTimeout(() => { try { q().author.run(String(author), who.name || null, id); } catch (err) { console.error('Autopilot draft: author not set:', err.message); } }, 8000).unref();
    }
    q().stored.run(id, row.id);
  } catch (err) {
    db.raw.prepare("UPDATE ap_drafts SET state = 'ready' WHERE id = ?").run(row.id);
    throw err;
  }
  logEvent({ module: 'staff', kind: 'draft', title: `Отчёт за сотрудника: ${row.kind === 'return' ? 'возврат' : 'выдача'} ${d.model} #${d.plate}`, text: who.name || '', plate: d.plate });
  // В группе — реакция вместо ещё одного сообщения
  if (place !== 'group' || !await thumb(list.at(-1).id, author)) await talk('done');
  return true;
}
let thumb = async (id, author) => {
  try { const { wabotReact } = await import('./wabot.js'); await wabotReact(id, author); return true; } catch { return false; }
};
export function setDraftThumb(fn) { thumb = fn; }

/** Фото без слов в личном чате: спросить один раз, что это. Возвращает текст или null (уже спрашивали) */
const asked = new Map();
export function photoQuestion(key, phone, now = Date.now()) {
  if (now - (asked.get(key) || 0) < PHOTO_MS) return null;
  asked.set(key, now);
  return w(langOf(key, phone).lang, 'what');
}
export const earlyCount = (key) => (early.get(key) || []).length;
