/**
 * 📄 Договор на автопилоте (решение владельца 01.01.2027): бронь встала → PDF договора клиенту в тот же чат.
 * Клиент присылает фото паспорта и прав сюда же: ИИ только читает фото, а подходят ли документы, решает код (paperVerdict).
 * Не хватает фото или права не подходят — бот скажет клиенту до выдачи; всё в порядке — данные вписаны, договор прислан заново.
 * Бронь поменяли — договор обновится сам, отменили — удалится. Договор, который правил или подписал человек, бот не трогает.
 * Выдачу модуль не останавливает: чего не хватает, видно на пульте. Пишем только в чат, где клиент писал сам (apChat.js).
 */
import * as db from './db.js';
import { bangkokDay, addDaysIso, nowIso } from './util.js';
import { formatShortDate, rentalDays } from './format.js';
import { normalizeLanguage } from './i18n.js';
import { at } from './apTexts.js';
import { isOn, stopped, missingOf } from './autopilot.js';
import { registerModule, onAction, paperHooks } from './apRegistry.js';
import { openEvent, closeEvent, logEvent, eventByKey } from './apEvents.js';
import { withChat } from './apChat.js';
import { dealById, dealsForPapers, bookedFrom, put } from './apDealStore.js';
import { sameName } from './apPay.js';
import { BOT_STAFF, receiptFile, dealReceipt } from './apDeal.js';
import { aiAllowed } from './itSettings.js';
import { recognizeContractPhotos } from './ai/recognize.js';
import { chromiumPath } from './docs/pdf.js';
import { checkoutTime } from './rentRules.js';
import { bookingForContract } from './opsRegistry.js';
import { heldBy, logOut } from './botChats.js';
import {
  saveBotContract, botMayEdit, documentPdf, documentsPdf, sampleContractPdf, contractToIssue, deleteDocument, savePendingPhotos, moveDealPhotos, dropPendingPhotos, fileName
} from './documents.js';

const MODULE = 'contract';
registerModule(MODULE, () => [...(chromiumPath() ? [] : ['pdf']), ...(aiAllowed('contract_photos').ok ? [] : ['ai'])]);
// Принтер в офисе (Brother DCP-T420W, Wi-Fi): договоры на день печатает кнопка на пульте. Сервер в облаке до офисной сети не достаёт:
// сам он начнёт, когда владелец выберет способ — компьютер рядом с принтером или почта принтера
registerModule('print', () => ['printer']);

const works = (d) => (d.data.test ? !stopped() && !missingOf(MODULE).length : isOn(MODULE));
const KEY = (d) => `papers:${d.id}`;
const HOUR = 3600000;
const hour = (now) => new Date(now + 7 * HOUR).getUTCHours();
const quiet = (now) => { const h = hour(now); return h < 9 || h >= 21; };
const unit = (d) => [d.model, d.plate].filter(Boolean).join(' ');

let Q = null;
const q = () => Q || (Q = {
  op: db.raw.prepare('SELECT state FROM op_drafts WHERE id = ?'),
  doc: db.raw.prepare("SELECT * FROM documents WHERE id = ? AND kind = 'contract'")
});
const docOf = (d) => (d.data.doc?.id ? q().doc.get(d.data.doc.id) || null : null);
const opState = (d) => (d.op_id ? q().op.get(d.op_id)?.state || null : null);

/** Сколько ждём следующее фото альбома, прежде чем ответить один раз на все; ожидание PDF в разговоре */
export const _timing = { albumMs: 5000, pdfMs: 20000, settleMs: 10 * 60000 };

/* ------------------------------------------------------------ Документы клиента */

/** Больше фото по одной брони ИИ не читает: дальше смотрит человек */
const MAX_PHOTOS = 12;
const DOCS = { passport: 'passport', id_card: 'passport', licence: 'licence' };
const has = (v) => String(v ?? '').trim();
/** Дата документа: буддийский год (2570) — обычным; не дата — '' */
const docDate = (v) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(has(v));
  if (!m) return '';
  const y = Number(m[1]) > 2400 ? Number(m[1]) - 543 : Number(m[1]);
  return y > 1900 && y < 2200 ? `${y}-${m[2]}-${m[3]}` : '';
};
// Кириллические А, В, С, Е, М в правах — те же категории, что латинские
const CYR = { А: 'A', В: 'B', С: 'C', Е: 'E', М: 'M', Т: 'T', Д: 'D' };
/**
 * Категории прав → { a, b, known }: a — мотоцикл и скутер, b — машина; known — это европейские буквы (A, B), по ним можно
 * сказать «нет». Другие страны (Class C, R, G) — known: false, решает человек. Тайские права — словами
 */
export function licenceCategories(text) {
  const s = has(text).toUpperCase().replace(/[АВСЕМТД]/g, (c) => CYR[c]);
  const words = { a: /MOTOR\s*-?\s*(?:CYCLE|BIKE)|จักรยานยนต์|МОТОЦ/i.test(has(text)), b: /\b(?:PRIVATE\s+)?CARS?\b|AUTOMOBILE|รถยนต์|ЛЕГКОВ/i.test(has(text)) };
  const marks = s.split(/[^A-Z0-9]+/).filter(Boolean);
  // «B, B1, AM» и слитно «AB»; AM и M — мопед, мотоциклом не считаем
  const a = words.a || marks.some((x) => /^A[12]?$/.test(x) || /^AB/.test(x));
  const b = words.b || marks.some((x) => /^(?:B|BE|B96)$/.test(x) || /^AB/.test(x));
  return { a, b, known: a || b, any: marks.length > 0 || words.a || words.b };
}

/** Прочитанное с одного фото — к тому, что уже есть: у прав две стороны, у паспорта одна главная */
export function addPaper(papers, kind, renter) {
  const p = structuredClone(papers || {});
  const doc = DOCS[kind];
  if (!doc) return p;
  // Попросили другой документ — прежний забываем, чтобы старый срок не мешал новому
  if ((p.redo || []).includes(doc)) { p[doc] = null; p.redo = p.redo.filter((x) => x !== doc); }
  const old = p[doc] || {};
  const pick = (k, own = k) => has(renter?.[k]) || old[own] || '';
  if (doc === 'passport') {
    p.passport = { kind: old.kind === 'passport' ? 'passport' : kind, name: pick('name'), number: pick('passport', 'number'), nationality: pick('nationality'), birth: docDate(renter?.birthDate) || old.birth || '', until: docDate(renter?.passportValidTo) || old.until || '' };
  } else {
    const until = docDate(renter?.licenseValidTo);
    p.licence = {
      name: pick('name'), number: pick('license', 'number'), birth: docDate(renter?.birthDate) || old.birth || '',
      categories: [...new Set([old.categories, has(renter?.licenseCategories)].filter(Boolean))].join(', '),
      // Две бумаги (национальные и международные): смотрим самую позднюю дату, а разницу увидит человек
      until: [until, old.until].filter(Boolean).sort().pop() || '', ...(old.mixed || (until && old.until && until !== old.until) ? { mixed: true } : {})
    };
  }
  return p;
}

const age = (birth, day) => {
  if (!birth) return null;
  const n = Number(day.slice(0, 4)) - Number(birth.slice(0, 4));
  return day.slice(5) < birth.slice(5) ? n - 1 : n;
};
const isThai = (s) => /thai|ไทย|таиланд|тайск/i.test(has(s));

/**
 * Подходят ли документы (решает код, не ИИ):
 *   missing — чего нет: passport, licence, categories; retake — фото есть, но не читается; bad — не подходит (клиенту скажем почему);
 *   staff — посмотреть человеку, клиента этим не беспокоим; ok — можно вписывать в договор
 */
export function paperVerdict(papers, { type, from, to }) {
  const p = papers || {};
  const asked = p.asked || {};
  const missing = [], retake = [], bad = [], staff = [];
  const pass = p.passport, lic = p.licence;
  // Удостоверение вместо паспорта годится только гражданину Таиланда
  if (!pass || (pass.kind === 'id_card' && pass.nationality && !isThai(pass.nationality))) missing.push('passport');
  else if (!pass.name || !pass.number) (asked.passport ? staff : retake).push('passport');
  if (pass?.until && pass.until < to && !missing.includes('passport')) bad.push({ key: 'why_passport_old', doc: 'passport', date: pass.until });
  if (!lic) missing.push('licence');
  else {
    const car = type === 'car';
    const c = licenceCategories(lic.categories);
    if (!lic.number && !lic.until && !c.any) (asked.licence ? staff : retake).push('licence');
    else {
      if (lic.until && lic.until < to) bad.push({ key: 'why_licence_old', doc: 'licence', date: lic.until });
      if (!(car ? c.b : c.a)) {
        if (c.known) bad.push({ key: car ? 'why_no_b' : 'why_no_a', doc: 'licence' });
        else if (c.any || asked.categories) staff.push('categories');
        else missing.push('categories');
      }
      if (lic.mixed) staff.push('dates');
    }
  }
  if (pass?.name && lic?.name && sameName(pass.name, lic.name) === false) staff.push('name');
  const years = age(pass?.birth || lic?.birth, from);
  if (years !== null && years < 18) staff.push('age');
  return { missing, retake, bad, staff, ok: !missing.length && !retake.length && !bad.length && !staff.length };
}

const STAFF_WHY = {
  passport: 'паспорт на фото не читается', licence: 'права на фото не читаются', categories: 'категории в правах другой страны или не видны', dates: 'на фото прав разные сроки',
  name: 'имя в правах и в паспорте разное', age: 'клиенту меньше 18 лет'
};
const BAD_WHY = {
  why_passport_old: (b) => `паспорт действует до ${b.date}`, why_licence_old: (b) => `права действуют до ${b.date}`, why_no_a: () => 'в правах нет категории A', why_no_b: () => 'в правах нет категории B'
};
const NEED = { passport: 'фото паспорта', licence: 'фото прав', categories: 'фото прав с категориями' };

const verdictOf = (d) => paperVerdict(d.data.papers, { type: d.data.type, from: d.date_from, to: d.date_to });
const settled = (d) => Boolean(d.data.papers?.ok || d.data.papers?.skip);
const listFor = (lang, keys) => keys.map((k) => at(lang, `item_${k}`)).join(at(lang, 'and'));
/** Что ещё просить: чего нет и что не прочиталось */
const asksOf = (v) => [...new Set([...v.missing, ...v.retake])];

/** Состояние документов для пульта и ИИ: ok | wait (ждём фото) | bad (не подходят) | look (посмотреть человеку) */
export function papersState(d) {
  if (settled(d)) return { state: 'ok', why: '' };
  const v = verdictOf(d);
  if (v.bad.length) return { state: 'bad', why: v.bad.map((b) => BAD_WHY[b.key](b)).join(', ') };
  if (asksOf(v).length) return { state: 'wait', why: asksOf(v).map((k) => NEED[k]).join(', ') };
  return { state: 'look', why: v.staff.map((k) => STAFF_WHY[k]).join(', ') };
}

/** Событие на пульт: документы посмотреть человеку. Кнопка «Документы подходят» вписывает их в договор */
function tellDispatcher(d, title, text) {
  openEvent({
    module: MODULE, kind: 'papers', level: 'yellow', key: KEY(d), title: `${title}: ${unit(d)}, выдача ${formatShortDate(d.date_from)}`, text, chatKey: d.chat_key, requestId: d.data.test ? null : d.request_id, plate: d.plate, again: true,
    data: { dealId: d.id, acts: [{ act: 'papers', value: 'ok', label: 'Документы подходят', main: true }, { act: 'papers', value: 'skip', label: 'Проверим при выдаче' }] }
  });
}

/* ------------------------------------------------------------ Договор */

/** Данные договора: из брони портала (её могли поправить), чего в ней нет — из сделки */
function contractData(d, b) {
  const from = b?.from || d.date_from, to = b?.to || d.date_to;
  const x = b?.extras || {};
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(x.time || d.data.time || '') ? x.time || d.data.time : '';
  const delivery = b ? Boolean(x.address || x.deliveryFee) || d.data.delivery : d.data.delivery;
  const place = has(x.address || d.data.place).slice(0, 80);
  const rent = b?.total ?? d.rent_thb;
  const p = d.data.papers || {};
  const r = d.data.test ? null : db.getRequest(d.request_id);
  const papers = settled(d) ? p : {};
  const fee = x.deliveryFee ?? d.extras_thb;
  return {
    vehicleId: b?.vehicleId || d.vehicle_id, bookingOpId: d.op_id || null, requestId: d.data.test ? null : d.request_id,
    renter: {
      name: papers.passport?.name || papers.licence?.name || b?.clientName || r?.client_name || '', phone: b?.clientPhone || r?.client_phone || (r?.client_username ? `@${String(r.client_username).replace(/^@/, '')}` : ''),
      passport: papers.passport?.number || b?.clientPassport || '', nationality: papers.passport?.nationality || b?.clientNationality || '', license: papers.licence?.number || b?.clientLicense || '', address: b?.clientAddress || ''
    },
    from: `${from}T${time || '12:00'}`, to: `${to}T${checkoutTime()}`, pickupPlace: delivery ? place : '', returnPlace: '',
    baseTotal: rent, priceMode: 'full', extras: delivery && (fee || place) ? [{ key: 'delivery', thb: fee || 0, qty: 1, ...(time ? { time } : {}) }] : [],
    deposit: x.deposit ?? d.data.deposit ?? 0, depositCur: x.depositCur || 'THB', depositMethod: 'cash',
    ...(rent ? { priceFrom: { src: 'booking', vehicleId: b?.vehicleId || d.vehicle_id, days: rentalDays(from, to), base: rent, at: (b?.at || d.created_at || '').slice(0, 10), now: null } } : {}),
    prepaid: prepaidOf(d, b)
  };
}
/** Предоплата в договоре: по чеку сразу; деньги не дошли — не считаем, пока не придут */
const prepaidOf = (d, b) => (d.money === 'missing' ? b?.prepaid || 0 : Math.max(d.prepay_thb || 0, b?.prepaid || 0));
/** Что в договоре видит клиент: поменялось — пришлём новый */
const markOf = (x) => JSON.stringify([x.vehicleId, x.from, x.to, x.baseTotal, x.extras.map((e) => e.thb), x.deposit, x.pickupPlace]);

/** Завести или обновить договор; в пробе («тест») он только рисуется */
function saveContract(d, lang) {
  const b = d.op_id ? bookingForContract(d.op_id) : null;
  const data = contractData(d, b);
  const mark = markOf(data);
  if (d.data.test) return { d: put(d, {}, { doc: { ...(d.data.doc || {}), no: 'TEST', mark } }), pdf: (waits) => sampleContractPdf({ lang, data }, waits), name: 'contract-test.pdf' };
  const { prepaid, ...rest } = data;
  const fresh = !d.data.doc?.id;
  const row = saveBotContract({ id: d.data.doc?.id || null, lang, data: rest, prepaid }, BOT_STAFF);
  if (fresh) moveDealPhotos(d.id, row.id);
  d = put(d, {}, { doc: { ...(d.data.doc || {}), id: row.id, no: row.number, mark, prepaid } });
  return { d, pdf: (waits) => documentPdf(row, waits), name: fileName(row) };
}

/** PDF файлом в чат клиента; в переписке портала он открывается */
async function sendPdf(chat, buffer, name, caption) {
  await chat.ui.flush?.();
  if (chat.channel === 'whatsapp') {
    await (await import('./wabot.js')).wabotSendFiles(chat.id, { files: [{ buffer, name, mime: 'application/pdf', ext: 'pdf' }], caption, logText: caption }, { who: 'bot' });
    return;
  }
  const { sendDocument } = await import('./telegram/api.js');
  const msg = await sendDocument(chat.id, buffer, name, chat.ui.esc(caption), 'application/pdf');
  logOut({ key: chat.key, text: caption, who: 'bot', media: 'document', file: { buffer, ext: 'pdf', name }, extId: msg?.message_id ?? null });
}

const TRIES = 5;
/** Собрать PDF и отправить; false — не вышло (попробуем ещё раз), после пяти раз — на пульт */
async function deliver(chat, lang, d, key, waits) {
  let made = null;
  try {
    made = saveContract(d, lang === 'ru' ? 'ru' : 'en');
    d = made.d;
    const v = verdictOf(d);
    const need = settled(d) ? [] : asksOf(v);
    const text = key === 'doc_ask' && !need.length ? at(lang, 'doc_only', { no: d.data.doc.no }) : at(lang, key, { no: d.data.doc.no, list: listFor(lang, need) });
    await sendPdf(chat, await made.pdf(waits), made.name, text);
  } catch (err) {
    const tries = (d.data.doc?.tries || 0) + 1;
    put(d, {}, { doc: { ...(d.data.doc || {}), tries, next: key } });
    console.error(`Autopilot: contract for deal ${d.id} not sent (${tries}):`, err.code || err.message);
    if (tries === TRIES) {
      openEvent({ module: MODULE, kind: 'nocontract', level: 'yellow', key: `contract:${d.id}`, title: `Договор не ушёл клиенту: ${unit(d)}, выдача ${formatShortDate(d.date_from)}`, text: 'Бронь стоит. Договор можно открыть и отправить из портала: «Документы».', chatKey: d.chat_key, requestId: d.data.test ? null : d.request_id, plate: d.plate, data: { dealId: d.id } });
    }
    return false;
  }
  put(d, {}, { doc: { ...d.data.doc, sentAt: nowIso(), tries: undefined, next: undefined, change: undefined } });
  closeEvent(`contract:${d.id}`, { answer: 'договор отправлен' });
  logEvent({ module: MODULE, kind: 'contract', title: `Договор ${d.data.doc.no} отправлен: ${unit(d)}`, chatKey: d.chat_key, requestId: d.data.test ? null : d.request_id, plate: d.plate });
  return true;
}

/** Бронь только что встала (apDeal.finish): договор сразу. PDF не успел — просим документы, договор придёт следом */
export async function contractAfter(chat, lang, d) {
  // Комбо: договор на две машины пишет человек
  if (!works(d) || d.data.combo?.length) return false;
  if (await deliver(chat, lang, d, 'doc_ask', [_timing.pdfMs])) return true;
  const cur = dealById(d.id);
  const need = settled(cur) ? [] : asksOf(verdictOf(cur));
  if (need.length) await chat.ui.send(at(lang, 'doc_later', { list: listFor(lang, need) }));
  return false;
}

/* ------------------------------------------------------------ Фото паспорта и прав */

const waiting = new Map(); // сделка → таймер: альбом приходит по одному фото, отвечаем один раз

/**
 * Клиент прислал фото или файл. true — это его документы, ответим сами; false — не документы или брони нет, идёт обычным путём.
 * load() → Buffer
 */
export async function contractPhoto(chat, { media, mime = null, load }, now = Date.now()) {
  if (!['photo', 'document'].includes(media) || (media === 'document' && mime && !/^image\/|pdf$/i.test(mime))) return false;
  let d = dealsForPapers(chat.key, bangkokDay(now)).find((x) => works(x) && !settled(x) && !docOf(x)?.event_id && opState(x) !== 'issued');
  if (!d || (d.data.papers?.n || 0) >= MAX_PHOTOS) return false;
  const raw = await Promise.resolve(load()).catch(() => null);
  const file = raw ? await receiptFile(raw, mime) : null;
  if (!file) return false;
  let read = null;
  try {
    read = (await recognizeContractPhotos([{ data: file.data.toString('base64'), type: file.mime }], BOT_STAFF, bangkokDay(now), 'ru')).result;
  } catch (err) {
    // ИИ не ответил: фото уйдёт менеджеру обычным путём, а на пульте будет видно, что документы посмотреть
    console.error(`Autopilot: document photo of deal ${d.id} not read:`, err.code || err.message);
    tellDispatcher(d, 'Фото от клиента не прочитано', 'ИИ не ответил. Посмотрите фото в переписке: если это паспорт и права, нажмите «Документы подходят».');
    return false;
  }
  d = dealById(d.id);
  const kinds = [...new Set((read.photos || []).map((p) => p.kind).filter((k) => DOCS[k]))];
  let papers = { ...(d.data.papers || {}), n: (d.data.papers?.n || 0) + 1 };
  if (!kinds.length) { put(d, {}, { papers }); return false; }
  const id = d.data.doc?.id || 0;
  for (const kind of kinds) {
    const tag = DOCS[kind];
    if ((papers.redo || []).includes(tag) && !d.data.test) dropPendingPhotos(id, tag, id ? 0 : d.id);
    papers = addPaper(papers, kind, read.renter);
  }
  // Фото уйдут в рабочую группу вместе с выдачей, как при обычном договоре
  if (!d.data.test && file.mime === 'image/jpeg') savePendingPhotos(id, [file.data], { tag: DOCS[kinds[0]], deal: id ? 0 : d.id });
  d = put(d, {}, { papers: { ...papers, pending: new Date(now).toISOString() } });
  clearTimeout(waiting.get(d.id));
  const timer = setTimeout(() => { waiting.delete(d.id); answerPapers(d.id).catch((err) => console.error(`Autopilot: answer about documents of deal ${d.id} failed:`, err.message)); }, _timing.albumMs);
  timer.unref?.();
  waiting.set(d.id, timer);
  return true;
}

/** Один ответ на все присланные фото: чего не хватает, что не подходит или «всё в порядке» с новым договором */
async function answerPapers(id, now = Date.now()) {
  return withChat(dealById(id)?.chat_key, async (chat) => {
    let d = dealById(id);
    // Пока ждали, пришло ещё фото или уже ответили
    if (!d?.data.papers?.pending || waiting.has(id)) return false;
    const papers = { ...d.data.papers };
    delete papers.pending;
    const lang = normalizeLanguage(db.getChatLanguage(chat.key));
    const v = verdictOf(d);
    const ask = asksOf(v);
    // Разговор ведёт человек или модуль выключили: клиенту не пишем, данные останутся
    if (!works(d) || heldBy(chat.key)) { put(d, {}, { papers }); return false; }
    if (v.ok) return accept(chat, lang, put(d, {}, { papers: { ...papers, ok: 'bot' } }));
    papers.asked = { ...(papers.asked || {}), ...Object.fromEntries(ask.map((k) => [k, 1])) };
    if (v.bad.length) papers.redo = [...new Set(v.bad.map((b) => b.doc))];
    d = put(d, {}, { papers });
    const parts = [];
    if (v.retake.length) parts.push(at(lang, 'doc_retake', { list: listFor(lang, v.retake) }));
    if (v.missing.length) parts.push(at(lang, 'doc_more', { list: listFor(lang, v.missing) }));
    if (v.bad.length) {
      const why = v.bad.map((b) => at(lang, b.key, { date: b.date ? formatShortDate(b.date) : '', to: formatShortDate(d.date_to), model: d.model })).join(' ');
      parts.push(at(lang, 'doc_bad', { why }));
    }
    if (!parts.length) parts.push(at(lang, 'doc_check'));
    await chat.ui.send(chat.ui.esc(parts.join('\n\n')));
    const s = papersState(d);
    if (v.bad.length) tellDispatcher(d, 'Документы не подходят', `${s.why}. Клиенту сказали и попросили другой документ.`);
    else if (papers.n >= MAX_PHOTOS && ask.length) tellDispatcher(d, 'Проверьте документы', `Фото много, а не видно: ${s.why}. Дальше бот фото не читает, посмотрите в переписке.`);
    else if (v.staff.length && !ask.length) tellDispatcher(d, 'Проверьте документы', `${s.why}. Фото в переписке. Клиенту написали, что проверим.`);
    logEvent({ module: MODULE, kind: 'papers', title: `Документы клиента: ${unit(d)}`, text: s.why, chatKey: d.chat_key, requestId: d.data.test ? null : d.request_id, plate: d.plate });
    return true;
  });
}

/** Документы приняты (кодом или диспетчером): вписать в договор и прислать его; брони ещё нет — впишем, когда встанет */
async function accept(chat, lang, d) {
  closeEvent(KEY(d), { answer: 'документы в порядке' });
  logEvent({ module: MODULE, kind: 'papers', title: `Документы в порядке: ${unit(d)}`, chatKey: d.chat_key, requestId: d.data.test ? null : d.request_id, plate: d.plate });
  if (d.state !== 'booked') { await chat.ui.send(at(lang, 'doc_saved')); return true; }
  const row = docOf(d);
  // Договор правил человек — его не трогаем: данные впишут при выдаче
  if (row && !botMayEdit(row)) { await chat.ui.send(at(lang, 'doc_saved')); return true; }
  if (!await deliver(chat, lang, d, 'doc_done', [_timing.pdfMs])) await chat.ui.send(at(lang, 'doc_saved'));
  return true;
}

onAction('papers', async ({ event, value, who }) => {
  const d = dealById(event?.data?.dealId);
  if (!d || event.doneAt || !['ok', 'skip'].includes(value)) return 'Уже решено';
  const papers = { ...(d.data.papers || {}) };
  delete papers.pending;
  if (value === 'skip') {
    put(d, {}, { papers: { ...papers, skip: who.name } });
    closeEvent(event.id, { by: who.name, answer: 'проверим при выдаче' });
    return 'Хорошо, документы проверят при выдаче';
  }
  const next = put(d, {}, { papers: { ...papers, ok: who.name } });
  closeEvent(event.id, { by: who.name, answer: 'документы подходят' });
  if (!works(next)) return 'Отметил. Договор-модуль выключен, клиенту не пишу';
  const said = await withChat(next.chat_key, (chat) => accept(chat, normalizeLanguage(db.getChatLanguage(chat.key)), next)).catch((err) => { console.error('Autopilot: contract after the button failed:', err.message); return null; });
  return said ? 'Документы приняты, договор обновлён' : 'Документы приняты';
});

/** Фото или файл клиента: сначала чек (apDeal.js), потом паспорт и права. Файл скачиваем один раз. true — ответили */
export async function clientFile(chat, { load, ...item }) {
  let file = null;
  const once = () => file || (file = Promise.resolve(load()));
  for (const [what, take] of [['receipt', dealReceipt], ['document photo', contractPhoto]]) {
    try { if (await take(chat, { ...item, load: once })) return true; } catch (err) { console.error(`Autopilot: ${what} from ${chat.key} failed:`, err.message); }
  }
  return false;
}

/* ------------------------------------------------------------ Раз в минуту */

const REMIND_FROM = 12;
const NOTE_FROM = 17;
const FRESH_MS = 4 * HOUR;

let busy = false;
/** Договоры и документы по броням впереди: дослать, обновить, удалить, напомнить. Возвращает, сколько тронули */
export async function contractTick(now = Date.now()) {
  if (busy || !isOn(MODULE)) return 0;
  busy = true;
  let n = 0;
  try {
    for (const d of bookedFrom(addDaysIso(bangkokDay(now), -1))) {
      if (d.data.test) continue;
      try { n += await step(d, now) ? 1 : 0; } catch (err) { console.error(`Autopilot: contract of deal ${d.id} failed:`, err.code || err.message); }
    }
  } finally { busy = false; }
  return n;
}

async function step(d, now) {
  const today = bangkokDay(now);
  const state = opState(d);
  const row = docOf(d);
  const over = () => { closeEvent(KEY(d), { answer: state === 'cancelled' ? 'бронь отменили' : 'технику выдали' }); closeEvent(`contract:${d.id}`, { answer: 'не нужен' }); };
  if (state === 'cancelled') {
    if (d.data.doc?.off) return false;
    if (row && botMayEdit(row)) deleteDocument(row.id, BOT_STAFF);
    put(d, {}, { doc: { ...(d.data.doc || {}), off: true } });
    over();
    return true;
  }
  if (state === 'issued' || row?.event_id || d.date_from < today) { if (eventByKey(KEY(d)) || eventByKey(`contract:${d.id}`)) over(); return false; }
  // Договор удалил человек — второй не делаем
  if (d.data.doc?.id && !row) return false;
  const free = !quiet(now) && !heldBy(d.chat_key);
  const say = (fn) => withChat(d.chat_key, (chat) => fn(chat, normalizeLanguage(db.getChatLanguage(chat.key))));

  // Ответ на фото не ушёл: сервер перезапустился
  const pending = Date.parse(d.data.papers?.pending || '');
  if (pending && now - pending > 60000 && !waiting.has(d.id)) return Boolean(await answerPapers(d.id, now));

  const doc = d.data.doc || {};
  if (!doc.sentAt || doc.next) {
    if (!free || (doc.tries || 0) >= TRIES || (row && !botMayEdit(row))) return note(d, now);
    return Boolean(await say((chat, lang) => deliver(chat, lang, dealById(d.id), doc.next || 'doc_ask')));
  }
  if (row && botMayEdit(row)) {
    const b = bookingForContract(d.op_id);
    if (b) {
      const data = contractData(d, b);
      const mark = markOf(data);
      // Правят бронь — подождём, пока закончат, и пришлём один раз
      if (mark !== doc.mark) {
        if (doc.change?.mark !== mark) { put(d, {}, { doc: { ...doc, change: { mark, at: now } } }); return true; }
        if (free && now - doc.change.at >= _timing.settleMs) return Boolean(await say((chat, lang) => deliver(chat, lang, dealById(d.id), 'doc_new')));
      } else if (data.prepaid !== doc.prepaid) { saveContract(d, row.lang); return true; }
    }
  }
  return remind(d, now, free, say);
}

/** Накануне днём — одно напоминание о фото; к вечеру и в день выдачи — строка на пульте */
async function remind(d, now, free, say) {
  if (settled(d)) return false;
  const need = asksOf(verdictOf(d));
  const papers = d.data.papers || {};
  if (need.length && !papers.reminded && !papers.redo?.length && free && addDaysIso(bangkokDay(now), 1) === d.date_from && hour(now) >= REMIND_FROM && now - Date.parse(d.data.doc.sentAt) > FRESH_MS) {
    put(d, {}, { papers: { ...papers, reminded: nowIso() } });
    await say((chat, lang) => chat.ui.send(chat.ui.esc(at(lang, 'doc_remind', { model: d.model, list: listFor(lang, need) }))));
    return true;
  }
  return note(d, now);
}
function note(d, now) {
  if (settled(d) || eventByKey(KEY(d))) return false;
  const today = bangkokDay(now);
  if (d.date_from !== today && !(addDaysIso(today, 1) === d.date_from && hour(now) >= NOTE_FROM)) return false;
  const s = papersState(d);
  // Нажали «Принял» — второй раз о том же не говорим
  if (d.data.papers?.noted === s.state) return false;
  put(d, {}, { papers: { ...(d.data.papers || {}), noted: s.state } });
  tellDispatcher(d, s.state === 'bad' ? 'Документы не подходят' : s.state === 'look' ? 'Проверьте документы' : 'Документов нет', s.state === 'wait' ? `Не прислал: ${s.why}. Возьмём при выдаче.` : `${s.why}.`);
  return true;
}

export function startContract() {
  setInterval(() => contractTick().catch((err) => console.error('Autopilot: contracts failed:', err.message)), 60000).unref?.();
}

/* ------------------------------------------------------------ Что знает ИИ */

paperHooks.ai = (d) => {
  if (!works(d)) return '';
  const s = papersState(d);
  const sent = d.data.doc?.sentAt ? `The rental contract ${d.data.doc.no} (PDF) is already in this chat. ` : '';
  const need = settled(d) ? [] : asksOf(verdictOf(d));
  const docs = s.state === 'ok' ? 'The passport and driving licence are checked and accepted. ' : need.length
    ? `Still needed from the client, as photos in this chat: ${need.map((k) => ({ passport: 'the main page of the passport', licence: 'both sides of the driving licence', categories: 'the side of the licence with the categories' }[k])).join(' and ')}; the system reads the photos and answers itself. `
    : s.state === 'bad' ? 'The documents sent do not fit, the system has already told the client why and asked for another one; never say they are accepted. ' : 'The documents are being checked by a manager; never say they are accepted. ';
  return `${sent}${docs}`;
};

/* ------------------------------------------------------------ Пульт: договоры на сегодня и завтра */

/** [{ day, items: [{ plate, model, num, docId, papers, why, auto }] }] — техника с выдачей в этот день, с договором и без */
export function contractDays(moves, now = Date.now()) {
  const day0 = bangkokDay(now);
  const deals = new Map(bookedFrom(day0).filter((d) => !d.data.test).map((d) => [`${String(d.plate).replace(/\D/g, '')}|${d.date_from}`, d]));
  return [0, 1].map((o) => {
    const day = addDaysIso(day0, o);
    const items = moves.filter((m) => m.kind === 'booking' && m.from === o && m.plate).map((m) => {
      const row = contractToIssue(m.plate, day);
      const d = deals.get(`${String(m.plate).replace(/\D/g, '')}|${day}`);
      const s = d ? papersState(d) : null;
      return { plate: m.plate, model: m.model, vehicle: m.vehicleId, dealId: m.dealId, docId: row?.id || null, num: row?.number || null, auto: Boolean(d && row), papers: s?.state || null, why: s?.why || '' };
    });
    return { day, items };
  });
}

/** Договоры на день одним файлом — на принтер; null — печатать нечего */
export async function contractsPdf(moves, day, now = Date.now()) {
  const set = contractDays(moves, now).find((x) => x.day === day);
  const rows = (set?.items || []).map((x) => x.docId && q().doc.get(x.docId)).filter(Boolean);
  return rows.length ? documentsPdf(rows) : null;
}
