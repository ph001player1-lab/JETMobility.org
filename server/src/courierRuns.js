/**
 * 🛵 Дела курьеров (миграция 114, решение владельца 01.01.2027): одно дело — одна строка courier_runs, сколько бы раз о нём
 * ни написали в группе. Здесь хранение и слова задания; кому и когда отправить — apCouriers.js.
 *
 * Дело узнаём по работе, технике и дню («забрать 4039 второго января»), а не по номеру сообщения: задание из группы, из брони
 * и от самого бота об одном и том же — одно дело, второй раз курьеру не пишем.
 */
import crypto from 'node:crypto';
import * as db from './db.js';
import { addDaysIso, bangkokDay, DAY_MS } from './util.js';
import { plateKey } from './fleet.js';

const parse = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };
let Q = null;
const q = () => Q || (Q = {
  add: db.raw.prepare("INSERT INTO courier_runs (job, task, day, at, state, sig, data) VALUES (:job, :task, :day, :at, :state, :sig, :data)"),
  one: db.raw.prepare('SELECT * FROM courier_runs WHERE id = ?'),
  job: db.raw.prepare("SELECT * FROM courier_runs WHERE job = ? AND state != 'cancelled' ORDER BY id DESC LIMIT 1"),
  since: db.raw.prepare('SELECT * FROM courier_runs WHERE day >= ? ORDER BY id'),
  open: db.raw.prepare("SELECT * FROM courier_runs WHERE state IN ('asked', 'taken') ORDER BY id")
});
const view = (r) => (r ? { ...r, data: parse(r.data) } : null);

/** Дата внутри строки времени: «4:30pm (30.12)», «10:00 31/12». «4.30pm» и «16:30» — часы, а не дата */
const dateIn = (time) => /(?<![\d.:])([0-3]?\d)[./]([01]?\d)(?!\d)/u.exec(String(time || '').replace(/\d{1,2}(?::\d{2}\s*(?:[ap]m)?|[.]\d{2}\s*(?:[ap]m|น))/giu, ' '));

/** «Time: 4:30pm (30.12)»: день из самого задания; нет — день, когда написали (группа) или день плана (бронь, возврат) */
export function jobDay(t, now = Date.now()) {
  const today = bangkokDay(now);
  if (/^[dr]:/.test(t.id)) return addDaysIso(today, t.day || 0);
  const from = t.ts ? bangkokDay(Date.parse(t.ts)) : today;
  const m = dateIn(t.time);
  if (!m) return from;
  const year = Number(from.slice(0, 4));
  for (const y of [year, year + 1]) {
    const iso = `${y}-${String(m[2]).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
    const gap = (Date.parse(iso) - Date.parse(from)) / DAY_MS;
    if (gap >= 0 && gap <= 31) return iso;
  }
  return from;
}
export const jobOf = (t, now = Date.now()) => `${t.task}:${plateKey(t.plate)}:${jobDay(t, now)}`;

const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
/** Отпечаток: поменялись время, место, техника или деньги — курьеру нужна новая версия */
export const sigOf = (t) => crypto.createHash('sha1').update([t.now ? 'now' : norm(t.time), norm(t.location), norm(t.plateTo), ...(t.money || []).map(norm)].join('|')).digest('hex').slice(0, 16);

export function addRun({ job, task, day, state = 'asked', sig, data = {} }, now = Date.now()) {
  return view(q().one.get(Number(q().add.run({ job, task, day, state, sig, data: JSON.stringify(data), at: new Date(now).toISOString() }).lastInsertRowid)));
}
const COLUMNS = new Set(['state', 'sig', 'data', 'copy_id', 'taken_by', 'taken_key', 'taken_at', 'pdf_at', 'done_at']);
export function setRun(id, patch) {
  const keys = Object.keys(patch).filter((k) => COLUMNS.has(k));
  if (keys.length) db.raw.prepare(`UPDATE courier_runs SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => (k === 'data' ? JSON.stringify(patch[k]) : patch[k] ?? null)), id);
  return view(q().one.get(id));
}
export const runOfJob = (job) => view(q().job.get(job));
export const runById = (id) => view(q().one.get(Number(id) || 0));
export const openRuns = () => q().open.all().map(view);
/** Дела со вчера по ключу — для пульта: кто взял, кого спросили */
export function runsByJob(now = Date.now()) {
  const out = new Map();
  for (const r of q().since.all(addDaysIso(bangkokDay(now), -1))) if (r.state !== 'cancelled') out.set(r.job, view(r));
  return out;
}

/* ------------------------------------------------------------ Слова задания */

const HEAD = {
  pickup: { en: 'To pick up', th: 'ไปรับรถคืน', ru: 'Забрать' },
  change: { en: 'To change', th: 'ไปเปลี่ยนรถ', ru: 'Поменять' },
  deliver: { en: 'To deliver', th: 'ไปส่งรถ', ru: 'Отвезти' }
};
const W = {
  en: { from: 'From', to: 'To', helmets: 'Helmets', time: 'Time', now: 'now', noTime: 'not set yet, we will write', place: 'Location', noPlace: 'not known yet, we will write', contact: 'Contact', note: 'Note', ok: 'Please reply "ok" if you take it.',
    changed: 'Changed, please check:', off: (h, c, d) => `Cancelled: ${h.toLowerCase()} ${c}, ${d}. No need to go.`, busy: (n, c) => `${n} takes ${c}. Thank you!`, pdf: (c) => `Contract for ${c}. Please ask the client to sign it.`, asked: 'asked', several: 'You take all of these:', notThis: 'If you cannot do one, write "no" and its number.' },
  th: { from: 'จาก', to: 'เป็น', helmets: 'หมวกกันน็อค', time: 'เวลา', now: 'ตอนนี้เลย', noTime: 'ยังไม่กำหนด จะแจ้งอีกที', place: 'สถานที่', noPlace: 'ยังไม่ทราบ จะแจ้งอีกที', contact: 'ติดต่อ', note: 'หมายเหตุ', ok: 'ถ้ารับงานนี้ ตอบ "ok" ได้เลย',
    changed: 'มีการเปลี่ยนแปลง ช่วยดูอีกทีนะคะ:', off: (h, c, d) => `ยกเลิก: ${h} ${c} ${d} ไม่ต้องไปแล้ว`, busy: (n, c) => `งาน ${c} ${n} รับไปแล้ว ขอบคุณค่ะ`, pdf: (c) => `สัญญาเช่า ${c} รบกวนให้ลูกค้าเซ็นด้วยนะคะ`, asked: 'ถามแล้ว', several: 'คุณรับงานทั้งหมดนี้:', notThis: 'ถ้างานไหนไปไม่ได้ ตอบ "no" พร้อมเลขทะเบียน' },
  ru: { from: 'Было', to: 'Стало', helmets: 'Шлемы', time: 'Время', now: 'сейчас', noTime: 'пока не знаем, напишем', place: 'Место', noPlace: 'пока не знаем, напишем', contact: 'Контакт', note: 'Примечание', ok: 'Если берёте, ответьте «ок».',
    changed: 'Изменилось, проверьте:', off: (h, c, d) => `Отменено: ${h.toLowerCase()} ${c}, ${d}. Ехать не нужно.`, busy: (n, c) => `${c}: едет ${n}. Спасибо!`, pdf: (c) => `Договор на ${c}. Дайте клиенту подписать.`, asked: 'спросили', several: 'Вы взяли все эти дела:', notThis: 'Какое-то не можете – напишите «нет» и номер.' }
};
// Название строки денег — на языке курьера, сама сумма — как в отчёте
const MONEY = [
  [/^to receive/i, 'รับเงิน', 'Получить'], [/^to collect/i, 'รับเงิน', 'Получить'], [/^to return/i, 'คืนเงิน', 'Вернуть'], [/^to deduct/i, 'หักเงิน', 'Удержать'], [/^total/i, 'รวม', 'Итого'],
  [/^left amount|^left/i, 'เหลือจ่าย', 'Осталось'], [/^deposit received/i, 'มัดจำที่รับแล้ว', 'Залог получен'], [/^deposit/i, 'มัดจำ', 'Залог'], [/^booking received/i, 'จองจ่ายแล้ว', 'Предоплата получена'], [/^received/i, 'รับแล้ว', 'Получено'],
  [/^rent/i, 'ค่าเช่า', 'Аренда'], [/^delivery/i, 'ค่าส่ง', 'Доставка'], [/^pick ?up/i, 'ค่ารับรถ', 'Забор']
];
const moneyIn = (line, lang) => {
  const m = /^([^:]{2,40}):\s*(.+)$/u.exec(line);
  const hit = lang !== 'en' && m ? MONEY.find(([re]) => re.test(m[1].trim())) : null;
  return hit ? `${hit[lang === 'th' ? 1 : 2]}: ${m[2]}` : line;
};

const langOk = (lang) => (W[lang] ? lang : 'en');
const car = (model, plate) => `${model || ''} #${plate}`.trim();
export const carOf = (t) => (t.task === 'change' && t.plateTo ? `${car(t.model, t.plate)} → ${car(t.modelTo, t.plateTo)}` : car(t.model, t.plate));
const dm = (iso) => `${iso.slice(8)}.${iso.slice(5, 7)}`;
// «4:30pm (30.12)» — дата уже есть; «14:00» — дописываем
const timeLine = (t, day, w) => (t.now ? w.now : t.time ? (dateIn(t.time) ? t.time : `${t.time} (${dm(day)})`) : `${dm(day)}, ${w.noTime}`);

/** Задание целиком на языке курьера. changed — исправленное, второй раз «ок» не просим */
export function jobText(t, day, lang, { changed = false } = {}) {
  const l = langOk(lang), w = W[l];
  const what = t.task === 'change' && t.plateTo ? [`${w.from}: ${car(t.model, t.plate)}`, `${w.to}: ${car(t.modelTo, t.plateTo)}`] : [car(t.model, t.plate)];
  return [
    ...(changed ? [w.changed, ''] : []), HEAD[t.task]?.[l] || HEAD.pickup[l], ...what, '',
    ...(t.money?.length ? [...t.money.map((m) => moneyIn(m, l)), ''] : []),
    ...(t.helmets ? [`${w.helmets}: ${t.helmets}`, ''] : []),
    `${w.time}: ${timeLine(t, day, w)}`, `${w.place}: ${t.location || w.noPlace}`,
    ...(t.contact ? ['', `${w.contact}: ${t.contact}`] : []), ...(t.notes?.length ? ['', `${w.note}: ${t.notes.join('; ')}`] : []),
    ...(changed ? [] : ['', w.ok])
  ].join('\n').slice(0, 1400);
}
/** Одна короткая строка в рабочую группу: остальным видно, кто едет; «ок» можно ответить и здесь */
export function copyText(t, day, names, marks = []) {
  const line = (l) => `${HEAD[t.task]?.[l] || ''} ${carOf(t)}, ${timeLine(t, day, W[l])}. ${W[l].asked}: ${names.join(', ')}`;
  return [...(marks.length ? [marks.map((m) => `@${m}`).join(' ')] : []), line('en'), line('th')].join('\n');
}
export const offText = (t, day, lang) => W[langOk(lang)].off(HEAD[t.task]?.[langOk(lang)] || '', carOf(t), dm(day));
export const busyText = (t, name, lang) => W[langOk(lang)].busy(name, carOf(t));
export const pdfText = (t, lang) => W[langOk(lang)].pdf(car(t.model, t.plate));
/** «Вы взяли: забрать 4039, 12:00; отвезти 744, 11:00. Какое-то не можете — напишите номер» */
export function severalText(runs, lang) {
  const l = langOk(lang), w = W[l];
  const line = (r) => `${HEAD[r.task]?.[l] || ''} ${carOf(r.data.t)}, ${timeLine(r.data.t, r.day, w)}`;
  return [w.several, ...runs.map((r) => `• ${line(r)}`), w.notThis].join('\n').slice(0, 1400);
}
export const whenOf = (t, day) => timeLine(t, day, W.ru);
export const headRu = (task) => HEAD[task]?.ru || 'Забрать';
