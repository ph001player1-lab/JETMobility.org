/**
 * ============================================================================
 * 🔎 Аналитик — вывод по вопросу (решение владельца 13.12, вариант 2)
 * ============================================================================
 * Владелец видит не «что где записано», а вывод: что Аналитик считает, почему, насколько уверен,
 * что против, каким может быть другой ответ и что это бы подтвердило. Решает: «Да, внести»,
 * «Проверь ещё» или «Нет, по-другому».
 *
 *  - Факты: всё, что известно по вопросу, — каждый с источником и временем (рабочая группа, портал,
 *    бухгалтер, договор, Автопрокат, заявка, ответ в группе, заметка владельца). Телефоны в текстах
 *    скрыты: ИИ они не нужны.
 *  - Вывод пишет ИИ (модель Аналитика, «Персонал»): каждая строка «Почему» и «Против» обязана ссылаться
 *    на факт; строку без факта портал не показывает. Проценты — от правил (их проверяет история точности).
 *    ИИ не согласен с правилом — «⚠ сомневаюсь», сам Аналитик по такому вопросу ничего не делает.
 *  - ИИ выключен, бюджет исчерпан или ответ не разобрали — вывод по правилам (без затрат).
 *  - Порядок источников (главнее — выше): рабочая группа → действия в портале → бухгалтер и финансовая
 *    группа → договор → Автопрокат (только для сравнения). Ясный отчёт группы побеждает, если против него
 *    не два других источника.
 *  - Кэш: вывод хранится у вопроса (analyst_hypotheses.explain) по языку и пересчитывается, только когда
 *    изменились факты. «Проверь ещё»: глубже в прошлое (30 дней и финансовая группа), своими словами
 *    (заметка — новый факт) или вопрос в рабочей группе (по правилам вопросов: 10–19, перерыв 1 час).
 * ============================================================================
 */
import crypto from 'node:crypto';
import * as db from './db.js';
import { nowIso, DAY_MS, bangkokDay } from './util.js';
import { HttpError, sendJson, readJson } from './http.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { mayAnswerKind } from './analystMoney.js';
import { evidenceOf } from './analystEvidence.js';
import { plateKey, getPortalSnapshot } from './fleet.js';
import { canonKey } from './plateAlias.js';
import { cashHistoryDays, cashHistoryOf } from './cashHistory.js';
import { aiAllowed } from './itSettings.js';
import { statusOptions, bestKey } from './analystStatus.js';
import { isBookingMode, bookingLabel } from './analystBookings.js';
import { AI_WAIT_CODES } from './ai/codes.js';

export const SOURCE_ORDER = ['group', 'portal', 'acc', 'doc', 'ws', 'book'];
const LANGS = new Set(['ru', 'en', 'th']);
const LANG_NAME = { ru: 'Russian', en: 'English', th: 'Thai' };
const MONEY_SRC = ['contract', 'group', 'portal', 'acc'];
const DEEP_DAYS = 60;
const TEXT_MAX = 300;
// ИИ выключен, нет ключа, исчерпан лимит или бюджет — обычное дело, не ошибка в журнале сервера
const QUIET_AI = new Set(AI_WAIT_CODES);
// Кто смотрит основание для ИИ: без права на фото (фото ИИ не отправляем)
const SYSTEM = { email: 'ai:analyst', name: '🔎 Аналитик', role: 'ai_analyst' };

const q = {
  hyp: db.raw.prepare('SELECT * FROM analyst_hypotheses WHERE id = ?'),
  setExplain: db.raw.prepare('UPDATE analyst_hypotheses SET explain = ? WHERE id = ?'),
  fin: db.raw.prepare(`SELECT ts, author_name, text FROM fin_reports WHERE ts >= ? AND ts < ? AND text IS NOT NULL AND text != ''
    ORDER BY ts DESC LIMIT 60`)
};

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const clip = (s, n = TEXT_MAX) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
// Телефоны и длинные номера — не в ИИ и не в вывод
const maskPhones = (s) => String(s || '').replace(/\+?\d[\d\s-]{7,}\d/g, '[phone]');
const addDay = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const dayNum = (d) => Date.parse(`${d}T00:00:00Z`) / DAY_MS;

/* ------------------------------------------------------------ Что смотреть */

/** Машина, сообщение группы, документы и строки бухгалтера по вопросу (как «Основание» во вкладке) */
export function paramsOf(kind, d = {}) {
  if (kind === 'status') {
    const days = Array.isArray(d.days) && d.days[0] ? [d.days[0], d.days[1] || d.days[0]]
      : (d.mode === 'ws_booking' || d.mode === 'ws_rent') && d.from ? [d.from, d.to || d.seen || d.from] : null;
    // Аренда ↔ бронь: оба сообщения — об аренде (факт) и о брони (под вопросом)
    if (d.mode === 'book_overlap' && d.v === 2) {
      const pair = [[d.rentMsg, 'rent'], [d.bookMsg, 'book']].filter((x) => x[0]);
      return { plate: d.plate || '', msg: pair.map((x) => String(x[0])).join(','), tags: pair.map((x) => x[1]), docs: d.bookDoc?.id ? [d.bookDoc.id] : [], days };
    }
    return { plate: d.plate || '', msg: d.msgId ? String(d.msgId) : '', docs: [], days };
  }
  if (kind === 'link') {
    const c = d.c || {};
    const ref = String(c.ref || '');
    return { plate: c.plate || '', msg: ref.startsWith('group:') ? ref.slice(6) : '', docs: [] };
  }
  if (kind === 'field') {
    const froms = d.values ? d.values.map((v) => v.from) : [d.from];
    const docs = froms.map((f) => /^(?:contract|return):(\d+)$/.exec(String(f || ''))).filter(Boolean).map((m) => m[1]);
    // Налог и страховка: сообщение рабочей группы (новая дата или фото документа)
    // VIN, год, цвет, пробег с фото: само сообщение с фото техпаспорта или панели (book:/dash:)
    const msg = froms.map((f) => /^(?:group|photo|book|dash|carphoto):(.+)$/.exec(String(f || ''))).find(Boolean)?.[1] || '';
    return { plate: d.plate || '', msg, docs };
  }
  if (kind === 'pay') {
    const p = d.pay || {};
    const list = d.rentals || [];
    const r = list.find((x) => x.key === d.best) || list[0] || {};
    const key = String(p.key || '');
    return { plate: r.plate || '', msg: key.startsWith('g') ? key.slice(1) : '', docs: [],
      acc: p.day ? { from: addDay(p.day, -1), to: addDay(p.day, 1), kind: 'income' } : null, days: p.day ? [p.day, p.day] : null };
  }
  if (kind === 'expense') {
    const e = d.expense || {};
    const list = d.cars || [];
    const c = list.find((x) => String(x.vehicleId) === String(d.best)) || list[0] || {};
    return { plate: c.plate || '', msg: c.msgId || d.msgId || '', docs: [],
      acc: e.date ? { from: addDay(e.date, -1), to: addDay(e.date, 1), kind: 'expense' } : null, days: e.date ? [e.date, e.date] : null };
  }
  if (kind === 'money') {
    const r = d.rental || {};
    const to = r.toDay || r.fromDay ? addDay(r.toDay || r.fromDay, 1) : '';
    const from = r.fromDay ? (dayNum(to) - dayNum(r.fromDay) > 39 ? addDay(to, -39) : addDay(r.fromDay, -1)) : '';
    return { plate: r.plate || '', msg: '', docs: r.contractId ? [String(r.contractId)] : [],
      acc: from ? { from, to, kind: 'income' } : null, days: r.fromDay ? [r.fromDay, r.toDay || r.fromDay] : null };
  }
  if (kind === 'fleet') return { plate: d.plate || '', msg: '', docs: [] };
  // Запись Наблюдателя: само сообщение группы (закреплено) и машина
  if (kind === 'obs') return { plate: d.plate || '', msg: d.messageId ? String(d.messageId) : '', docs: [] };
  // Действие по сообщению группы (ремонт, сервис, поломка, доставка, агент) и деньги из сообщения
  if (kind === 'act') {
    const ref = String(d.ref || '');
    const msg = d.messageId ? String(d.messageId) : ref.startsWith('group:') ? ref.slice(6) : '';
    const days = d.from ? [String(d.from).slice(0, 10), String(d.to || d.from).slice(0, 10)] : null;
    return { plate: d.plate || '', msg, docs: [], days };
  }
  if (kind === 'invpay') {
    const p = d.pay || {};
    const [type, ...rest] = String(p.src || '').split(':');
    return { plate: '', msg: type === 'note' || type === 'msg' ? rest.join(':') : '', docs: [],
      acc: p.day ? { from: addDay(p.day, -1), to: addDay(p.day, 1), kind: 'expense' } : null, days: p.day ? [p.day, p.day] : null };
  }
  if (kind === 'cash' && d.mode === 'repair_cost') {
    return { plate: d.plate || '', msg: '', docs: [], acc: d.from ? { from: d.from, to: addDay(d.to, 3), kind: 'expense' } : null, days: d.from ? [d.from, d.to] : null };
  }
  if (kind === 'cash') {
    return { plate: d.plate || '', msg: d.messageId ? String(d.messageId) : '', docs: [],
      acc: d.day ? { from: addDay(d.day, -1), to: addDay(d.day, 1), kind: d.dir === 'in' ? 'income' : 'expense' } : null, days: d.day ? [d.day, d.day] : null };
  }
  return { plate: '', msg: '', docs: [] };
}

/** Ответы на вопрос: ключ, подпись для ИИ, процент (если правило его считало) */
export function optionsOf(h) {
  const d = h.data || {};
  const car = (x) => [x.model, x.plate ? `#${x.plate}` : ''].filter(Boolean).join(' ');
  if (h.kind === 'link') {
    return [...(d.requests || []).map((r) => ({ key: String(r.id), label: `request #${r.id} ${clip(r.name, 40)} ${r.model || ''} ${r.from || ''}–${r.to || ''}`.trim() })),
      { key: 'none', label: 'none of these requests' }];
  }
  if (h.kind === 'merge') return [{ key: 'yes', label: `merge into request #${d.mainId}` }, { key: 'no', label: 'do not merge' }];
  if (h.kind === 'status') {
    // Варианты — статусы словами (withStatusOptions); у каждого — источники, которые за него
    if (d.options?.length) {
      const src = { group: 'work group', portal: 'portal', ws: 'Avtoprokat' };
      // Даты брони и пересечения броней — свои подписи (analystBookings.js)
      if (isBookingMode(d)) return d.options.map((o) => ({ key: o.key, label: `${bookingLabel(o)}${o.srcs.length ? ` (supported by: ${o.srcs.map((x) => src[x] || x).join(', ')})` : ''}` }));
      return d.options.map((o) => ({ key: o.key,
        label: `${o.status === 'none' ? 'no such booking, do not enter it in the portal' : o.status}${o.from ? ` from ${String(o.from).slice(0, 16).replace('T', ' ')}` : ''}${o.to ? ` until ${o.to}` : ''} (supported by: ${o.srcs.map((x) => src[x] || x).join(', ')})` }));
    }
    return [{ key: 'portal', label: `portal is right (${d.portalStatus || '?'})` }, { key: 'ws', label: `Avtoprokat is right (${d.wsStatus || '?'})` }];
  }
  if (h.kind === 'field') {
    // Продление налога или страховки: был старый срок, вариант — новый
    const was = Object.prototype.hasOwnProperty.call(d, 'old') ? `, was ${d.old || 'empty'}` : '';
    return [...(d.values || []).map((v) => ({ key: String(v.value), label: `${d.field} = ${v.value} (from ${v.from}${was}${v.note ? `: «${clip(v.note, 120)}»` : ''})` })),
      { key: 'none', label: was ? 'not renewed / none of these dates' : 'none of these values' }];
  }
  if (h.kind === 'pay') {
    return [...(d.rentals || []).map((r) => ({ key: r.key, pct: r.pct, label: `rental ${car(r)} ${r.fromDay || ''}–${r.toDay || ''}${r.why?.length ? ` (${r.why.join(', ')})` : ''}` })),
      { key: 'none', pct: d.nonePct, label: 'not a rental payment' }];
  }
  if (h.kind === 'expense') {
    return [...(d.cars || []).map((c) => ({ key: String(c.vehicleId), pct: c.pct, label: `car ${car(c)}${c.why?.length ? ` (${c.why.join(', ')})` : ''}` })),
      { key: 'none', pct: d.nonePct, label: 'not a car expense' }];
  }
  if (h.kind === 'money') {
    const sum = (k) => d[k === 'portal' ? 'received' : k];
    return [...MONEY_SRC.filter((k) => sum(k) !== null && sum(k) !== undefined).map((k) => ({ key: k, label: `${k} sum ${sum(k)} THB is right` })),
      { key: 'ok', label: 'all is fine, nothing to fix' }];
  }
  if (h.kind === 'fleet') return (d.options || []).map((key) => ({ key, label: fleetLabel(d, key) }));
  if (h.kind === 'obs' && d.dateTypo) {
    const t = d.dateTypo;
    if (t.impossible) return t.options.map((x, i) => ({ key: i ? `alt${i}` : 'fix', ...(t.options.length === 1 ? { pct: d.aiConf } : {}), label: `the right dates are ${spanEn(x)}` }));
    return [{ key: 'fix', pct: d.aiConf, label: `wrong month in the report: the rent is ${spanEn(t.now)}, in rent until ${t.now.to}` },
      { key: 'keep', label: `the dates are right as written: ${spanEn(t.was)}` }];
  }
  if (h.kind === 'obs') {
    return [{ key: 'fix', pct: d.aiConf, label: `the AI version is right: ${recEn(d.fix)}` },
      { key: 'keep', label: `the Observer record is right: ${recEn(d.record)}` }];
  }
  if (h.kind === 'invpay') {
    return [...(d.people || []).map((p) => ({ key: String(p.id), label: `paid to investor ${p.name} (cars ${(p.plates || []).map((n) => `#${n}`).join(', ')})` })),
      { key: 'none', label: 'not a payout to an investor' }];
  }
  if (h.kind === 'cash' && d.mode === 'repair_cost') {
    return [{ key: 'yes', label: 'there were repair costs — enter the expense' }, { key: 'no', label: 'the repair had no costs' }];
  }
  if (h.kind === 'cash') {
    return [{ key: 'yes', pct: d.aiConf, label: `enter it in Finances: ${actEn(d)}` },
      { key: 'no', label: 'do not enter it (already entered, not company money or misread)' }];
  }
  if (h.kind === 'act') {
    if (d.mode === 'agent') {
      const list = d.agents || (d.agentId ? [{ id: d.agentId, name: d.agentName, reasons: d.reasons || [] }] : []);
      return [...list.map((x) => ({ key: String(x.id), label: `agent ${x.name}${x.reasons?.length ? ` (match: ${x.reasons.join(', ')})` : ''}` })),
        { key: 'none', label: 'not an agent deal' }];
    }
    if (d.mode === 'repair_overlap') {
      return [...(d.variants || []).map((x) => ({ key: `move:${x.plate}`, label: `offer the client #${x.plate} ${x.model || ''}${x.same ? ' (same model)' : ' (similar)'}` })),
        ...(d.shortUntil ? [{ key: 'shorten', label: `finish the repair by ${d.shortUntil}` }] : []),
        { key: 'self', label: 'the owner decides himself' }];
    }
    return [{ key: 'yes', pct: d.aiConf, label: `do it: ${actEn(d)}` }, { key: 'no', label: 'do not do it (misread or not needed)' }];
  }
  return [];
}

/** Действие или деньги по сообщению — для ИИ */
function actEn(d) {
  const car = [d.model, d.plate ? `#${d.plate}` : ''].filter(Boolean).join(' ') || 'no vehicle';
  if (d.amount) return `${d.dir === 'in' ? 'income' : 'expense'} ${d.amount} ${d.currency || 'THB'}, ${d.category || 'other'}, ${car}, ${d.day || ''}${d.own ? `, paid by ${d.author || 'the author'} from own money` : ''}`;
  return {
    repair_until: `${car} in repair until ${d.until}`,
    repair_done: `${car} repair finished${d.swapBack ? ' (a client was moved back to it)' : ''}`,
    repair_cost: `${car} was in repair ${d.from || ''}–${d.to || ''}, no repair cost found`,
    service_book: `${car} service book: ${(d.works || []).join(', ') || '—'}${d.km ? `, ${d.km} km` : ''}${d.nextKm ? `, next at ${d.nextKm} km` : ''}`,
    breakdown: `${car} broke down at a client: task to a manager (replace the vehicle), then a repair job for the mechanic`,
    delivery: `delivery task for a courier ${d.when || ''}${d.amount ? `, collect ${d.amount} ${d.currency || 'THB'}` : ''}`,
    repair_overlap: `${car} in repair until ${d.until}, but a ${d.what === 'rent' ? 'rental' : 'booking'} starts ${d.from}`,
    agent: `deal ${car} ${d.from || ''}–${d.to || ''} marked «Agent» without a name`
  }[d.mode] || d.mode;
}

/** Запись Наблюдателя для ИИ: вид, машины, даты */
const spanEn = (x) => `${x?.from || '?'}→${x?.to || '?'}`;

/** Проверки ошибки в месяце словами (для ИИ): что сошлось с новыми датами */
/** Что о датах сказал сам клиент (или автор отчёта) */
const proofEn = (p) => (!p ? 'the client request and chat do not say which dates are right'
  : p.src === 'author' ? 'the author wrote the right dates in an answer to the bot'
    : p.src === 'request' ? `confirmed by the client request${p.requestId ? ` #${p.requestId}` : ''}` : 'confirmed by the chat with the client');
function dateChecksEn(t) {
  const c = t.checks || {};
  const yn = (v) => (v === true ? 'yes' : v === false ? 'NO' : 'cannot check');
  return [`days in the report ${t.n ?? '?'} match: ${yn(c.days)}`, `price per day × days = report sum ${t.sum ?? '?'} THB: ${yn(c.sum)}`,
    `continues the previous rent (ended ${t.prevEnd || '?'}): ${yn(c.cont)}`,
    `inside the Avtoprokat rent${t.wsFrom ? ` ${t.wsFrom}→${t.wsTo}` : ''} while the written dates are not: ${yn(c.ws)}`].join('; ');
}

function recEn(r) {
  if (!r) return '?';
  const pl = (x) => (x ? `#${x}` : '?');
  return [r.kind, (r.main || []).length ? r.main.map(pl).join(', ') : '', r.from || r.to ? `${pl(r.from)} → ${pl(r.to)}` : '',
    r.parts ? r.parts.map((p) => `${p.plate ? pl(p.plate) : p.model || '?'} ${p.from}→${p.to}`).join(', then ') : r.dFrom || r.dTo ? `${r.dFrom || '?'}→${r.dTo || '?'}` : '', r.status === 'review' ? '(Observer did not understand it)' : '']
    .filter(Boolean).join(' ');
}

/** Карточки «Парка» и Автопроката: что значит каждый ответ — для ИИ */
function fleetLabel(d, key) {
  if (key.startsWith('same:')) {
    const s = (d.similar || []).find((x) => x.key === key) || {};
    const where = d.mode === 'nows' ? 'Avtoprokat vehicle' : 'portal card';
    return `same vehicle as the ${where} ${s.model || ''} ${s.plate ? `#${s.plate}` : 'without a plate'}${s.typo ? ' (plates differ by one digit)' : ''}: fix the plate in Avtoprokat`;
  }
  const c = d.card || {};
  return {
    change: `the vehicle got a new plate: rename the portal card #${d.plate} → #${d.newPlate || '?'} (all history stays with the vehicle)`,
    keep: 'the vehicle is in use: keep the portal card, it must be entered in Avtoprokat',
    rented: 'the vehicle is rented now: keep the card, enter it in Avtoprokat with the rental (clients don\'t see it until then)',
    archive: 'the vehicle is gone: move the portal card to the archive',
    add: `add a portal card from Avtoprokat data (${c.type || '?'}, «${c.clientModel || d.model}»${c.like ? `, like #${c.like}` : ''})`,
    wsfix: 'a real vehicle without a plate in Avtoprokat: enter the plate in Avtoprokat',
    ignore: 'the vehicle is gone: hide it from the warnings',
    alias: 'one vehicle, the names just differ: remember the Avtoprokat name',
    portal: 'the portal model is right: fix the name in Avtoprokat',
    card: 'the Avtoprokat model is right: the portal card is wrong (the owner fixes it)',
    none: 'something else: the owner handles it'
  }[key] || key;
}

/** Что считает правило: ответ и процент */
function rulePick(h, options) {
  const best = h.data?.best === undefined || h.data?.best === null ? null : String(h.data.best);
  const pick = options.some((o) => o.key === best) ? best : options[0]?.key || null;
  const opt = options.find((o) => o.key === pick);
  const pct = Number.isFinite(opt?.pct) ? opt.pct : Number(h.confidence) || 0;
  return { pick, pct: Math.max(0, Math.min(99, Math.round(pct))) };
}

/* ------------------------------------------------------------ Факты */

/**
 * Всё, что известно по вопросу: [{ id: 'F1', src, at, k, … }]. src — источник (group, portal, acc, doc, ws,
 * req, fin, answer, note); k — вид. Тексты — с телефонами, закрытыми [phone]
 */
export async function factsOf(h, { deep = false, notes = [] } = {}) {
  const d = h.data || {};
  const p = paramsOf(h.kind, d);
  const facts = [];
  const push = (f) => facts.push({ id: `F${facts.length + 1}`, ...f });
  if (h.kind === 'link' || h.kind === 'merge') {
    for (const r of (d.requests || []).slice(0, 6)) {
      push({ src: 'req', at: r.at || null, k: 'req', reqId: r.id, name: clip(r.name, 60), model: r.model || null, from: r.from || null, to: r.to || null, why: r.why || null });
    }
  }
  if (h.kind === 'link' && d.c) {
    const c = d.c;
    push({ src: String(c.ref || '').startsWith('group:') ? 'group' : 'portal', at: c.at || null, k: 'deal', kind: c.kind || null, plate: c.plate || null,
      model: c.model || null, from: c.from || null, to: c.to || null, name: clip(c.name, 60) || null });
  }
  if (h.kind === 'pay' && d.pay) {
    const pay = d.pay;
    push({ src: pay.src === 'group' ? 'group' : 'portal', at: pay.day || null, k: 'money', thb: pay.thb ?? null, who: clip(pay.who, 40) || null, note: maskPhones(clip(pay.note, 160)) || null });
  }
  if (h.kind === 'invpay' && d.pay) {
    push({ src: String(d.pay.src).startsWith('expense') ? 'portal' : 'group', at: d.pay.day || null, k: 'expense', thb: d.pay.thb ?? null, category: null, who: null, note: maskPhones(clip(d.pay.text, 160)) || null });
  }
  if (h.kind === 'expense' && d.expense) {
    const e = d.expense;
    push({ src: 'portal', at: e.date || null, k: 'expense', thb: e.thb ?? null, category: e.category || null, who: clip(e.who, 40) || null, note: maskPhones(clip(e.text, 160)) || null });
  }
  if (h.kind === 'money') {
    const r = d.rental || {};
    for (const k of MONEY_SRC) {
      const v = d[k === 'portal' ? 'received' : k];
      if (v !== null && v !== undefined) push({ src: k === 'contract' ? 'doc' : k, at: null, k: 'sum', sumOf: k, thb: v, plate: r.plate || null, from: r.fromDay || null, to: r.toDay || null });
    }
  }
  if (h.kind === 'field') {
    // Откуда значение: карточка — портал, фото и сообщения — рабочая группа, договор — документ
    const srcOf = (from) => {
      const f = String(from || '');
      if (f.startsWith('ws')) return 'ws';
      if (f === 'card') return 'portal';
      if (/^(?:group|photo|book|dash):/.test(f)) return 'group';
      return 'doc';
    };
    for (const v of d.values || []) push({ src: srcOf(v.from), at: null, k: 'value', field: d.field, value: String(v.value), from: v.from || null });
  }
  if (h.kind === 'fleet') fleetFacts(d, push, deep);
  // Аренда ↔ бронь (решение 18.12): аренда — факт, под вопросом только бронь; клиенты — по телефону
  if (h.kind === 'status' && d.mode === 'book_overlap' && d.type === 'rent') {
    const via = (x) => (x?.src === 'group' ? 'work group report' : 'portal');
    if (d.a) push({ src: d.a.src === 'group' ? 'group' : 'portal', at: d.a.at || null, k: 'overlap', role: 'rent', from: d.a.from || null, to: d.a.to || null, via: via(d.a) });
    push({ src: d.b?.src === 'group' ? 'group' : 'portal', at: d.b?.at || null, k: 'overlap', role: 'book', from: d.b?.from || null, to: d.b?.to || null, via: via(d.b) });
    if (d.v === 2) {
      const cmp = d.case === 'same' ? 'same' : d.case === 'unknown' ? 'unknown' : 'different';
      push({ src: 'portal', at: null, k: 'clients', cmp });
      if (d.elsewhere) push({ src: 'portal', at: null, k: 'moved', kind: d.elsewhere.kind, plate: d.elsewhere.plate, model: d.elsewhere.model || null, from: d.elsewhere.from, to: d.elsewhere.to });
    }
  }
  // Две брони разных клиентов на одни дни (решение 29.12): обе — брони, под вопросом, кому дать другую машину
  if (h.kind === 'status' && d.mode === 'book_overlap' && d.case === 'clash') {
    for (const x of [d.a, d.b]) push({ src: x.src === 'group' ? 'group' : 'portal', at: x.at || null, k: 'overlap', role: 'book', from: x.from || null, to: x.to || null, via: x.src === 'group' ? 'work group report' : 'portal' });
    push({ src: 'portal', at: null, k: 'clients', cmp: 'different' });
  }
  if (h.kind === 'obs') {
    // Две записи одного сообщения: как записал Наблюдатель и как прочитал ИИ (с его «почему»)
    push({ src: 'portal', at: d.ts || null, k: 'rec', side: 'observer', rec: d.record || null, diff: d.diff || [] });
    push({ src: 'group', at: d.ts || null, k: 'rec', side: 'ai', rec: d.fix || null, diff: d.diff || [], why: d.aiWhy || null });
    // Ошибка в месяце: с какими датами сверял и что сошлось
    if (d.dateTypo) push({ src: d.dateTypo.checks?.ws ? 'ws' : 'group', at: d.ts || null, k: 'datecheck', ...d.dateTypo });
  }
  if (h.kind === 'act' || h.kind === 'cash') {
    // Само сообщение (если его нет в базе — из вопроса), как его понял ИИ, и по агенту — откуда совпадение
    if (d.text && !p.msg) push({ src: 'group', at: d.ts || null, k: 'msg', author: clip(d.author, 40), text: maskPhones(clip(d.text, TEXT_MAX)), pinned: true });
    // Агент и «ремонт задевает бронь» — не из одного сообщения: их «как понял ИИ» не нужен
    if (d.messageId) push({ src: 'group', at: d.ts || null, k: 'act', act: actEn(d), why: d.aiWhy || null });
    if (d.mode === 'agent') {
      for (const x of (d.agents || (d.agentId ? [{ name: d.agentName, reasons: d.reasons }] : [])).filter((y) => y.reasons?.length).slice(0, 4)) {
        push({ src: 'req', at: null, k: 'agent', name: clip(x.name, 40), reasons: x.reasons.join(', ') });
      }
    }
    if (d.mode === 'repair_overlap') {
      for (const x of (d.variants || []).slice(0, 4)) push({ src: 'portal', at: null, k: 'free', plate: x.plate, model: x.model || null, same: Boolean(x.same), from: d.from, to: d.to });
    }
  }
  let ev = null;
  if (p.plate || p.msg || p.docs.length || p.acc) {
    ev = await evidenceOf({ plate: p.plate, msg: p.msg, tags: p.tags || [], docs: p.docs, acc: p.acc, msgLimit: deep ? 15 : 4 }, SYSTEM).catch(() => null);
  }
  // Поля карточки (VIN, год, цвет, пробег, налог, страховка): статус и календарь машины к вопросу не относятся
  const statusFacts = h.kind !== 'field';
  if (ev?.portal && statusFacts) {
    const x = ev.portal;
    // «Свободна сейчас» — без дат: у свободной машины from/to — даты ближайшей брони, читалось бы «свободна 18.12–22.12».
    // Сами брони — отрезками календаря ниже
    const free = x.status === 'free';
    push({ src: 'portal', at: x.source?.at || null, k: 'status', status: x.status, from: free ? null : x.from, to: free ? null : x.to, client: free ? null : clip(x.client, 60) || null,
      overdue: x.overdue || false, by: x.source?.by || null, via: x.source?.kind || null });
  }
  if (ev?.ws && !ev.ws.off && !ev.ws.missing && statusFacts) {
    push({ src: 'ws', at: ev.ws.changedAt || null, k: 'status', status: ev.ws.status, from: ev.ws.from, to: ev.ws.to });
  }
  // Календарь — только отрезки на дни вопроса (или вокруг сегодня)
  if (ev?.cal && statusFacts) {
    const [a, b] = p.days || [ev.cal.today, ev.cal.today];
    const near = (s) => s.from <= addDay(b, 3) && s.to >= addDay(a, -3);
    for (const s of (ev.cal.portal || []).filter(near).slice(0, 6)) push({ src: 'portal', at: null, k: 'seg', kind: s.kind, from: s.from, to: s.to, client: clip(s.client, 60) || null });
    for (const s of (ev.cal.ws || []).filter(near).slice(0, 6)) push({ src: 'ws', at: null, k: 'seg', kind: s.kind, from: s.from, to: s.to, client: clip(s.client, 60) || null });
  }
  for (const m of ev?.messages || []) {
    if (!deep && Date.now() - Date.parse(m.ts) > DEEP_DAYS * DAY_MS && !m.pinned) continue;
    push({ src: 'group', at: m.ts, k: 'msg', author: clip(m.author, 40), text: maskPhones(clip(m.text, deep ? 500 : TEXT_MAX)), pinned: m.pinned || false, ...(m.tag ? { tag: m.tag } : {}) });
  }
  for (const doc of ev?.docs || []) push({ src: 'doc', at: doc.at || null, k: 'doc', kind: doc.kind, number: doc.number });
  for (const day of ev?.acc?.days || []) {
    const lines = day.lines || [];
    const mine = lines.filter((l) => l.mine);
    for (const l of (mine.length ? mine : lines).slice(0, deep ? 8 : 3)) push({ src: 'acc', at: day.day, k: 'acc', text: maskPhones(clip(l.text, 160)), thb: l.thb ?? null, mine: Boolean(l.mine) });
  }
  // Глубже: финансовая группа (бухгалтер) в дни вопроса
  if (deep && p.days) {
    const from = `${addDay(p.days[0], -2)}T00:00:00Z`;
    const to = `${addDay(p.days[1], 3)}T00:00:00Z`;
    const pk = plateKey(p.plate);
    const thb = h.kind === 'pay' ? Number(d.pay?.thb) : h.kind === 'expense' ? Number(d.expense?.thb) : h.kind === 'invpay' ? Number(d.pay?.thb) : null;
    const hit = (t) => (pk && String(t).replace(/\D/g, ' ').split(/\s+/).includes(pk))
      || (thb && String(t).replace(/[,\s]/g, '').includes(String(thb)));
    for (const r of q.fin.all(from, to).filter((r) => hit(r.text)).slice(0, 6)) {
      push({ src: 'fin', at: r.ts, k: 'msg', author: clip(r.author_name, 40), text: maskPhones(clip(r.text, 400)) });
    }
  }
  if (h.kind !== 'field' && h.kind !== 'fleet') cashFacts(h, p, push, deep);
  for (const n of notes) push({ src: n.src === 'answer' ? 'answer' : 'note', at: n.at, k: 'note', author: clip(n.by, 40), text: maskPhones(clip(n.text, 500)) });
  return facts;
}

/**
 * Касса Автопроката (cashHistory.js): что было с этой машиной в дни вопроса, а по деньгам — у кого в тот день та же сумма.
 * Только справка: статусов и сумм по ней портал не меняет
 */
function cashFacts(h, p, push, deep) {
  const d = h.data || {};
  const [a, b] = p.days || [addDay(bangkokDay(), -14), bangkokDay()];
  const around = deep ? 30 : 3;
  const thb = Math.round(Number(d.pay?.thb ?? d.expense?.thb ?? (d.currency === 'THB' ? d.amount : 0)) || 0);
  const same = (r) => thb > 0 && Math.abs((r.income || r.expense) - thb) <= 1;
  const others = thb && p.days ? cashHistoryDays(addDay(a, -1), addDay(b, 1)).filter(same) : [];
  const own = p.plate ? cashHistoryOf(p.plate, addDay(a, -around), addDay(b, around)) : [];
  const far = (r) => Math.min(Math.abs(dayNum(r.day) - dayNum(a)), Math.abs(dayNum(r.day) - dayNum(b)));
  const seen = new Set();
  for (const r of [...others, ...own.sort((x, y) => Number(same(y)) - Number(same(x)) || far(x) - far(y))]) {
    const id = [r.at, r.plate, r.purpose, r.income, r.expense].join('|');
    if (seen.has(id)) continue;
    if (seen.size >= (deep ? 12 : 5)) break;
    seen.add(id);
    push({ src: 'book', at: r.day, k: 'cash', plate: r.plate, purpose: r.purpose, income: r.income, expense: r.expense, client: clip(r.client, 40) || null,
      text: maskPhones(clip(r.text, 120)) || null, same: same(r) });
  }
}

/** Факты по карточке «Парка» или Автопроката: что есть, похожие, события портала, сообщения группы */
function fleetFacts(d, push, deep) {
  const day = (x) => String(x || '').slice(0, 10);
  if (d.mode === 'plate') {
    push({ src: 'portal', at: null, k: 'card', side: 'portal', model: d.model, plate: d.plate, status: d.portalStatus || null });
    push({ src: 'group', at: d.ts || null, k: 'newplate', plate: d.newPlate, why: d.why || [], kind: d.kind || null, from: d.dFrom || null, to: d.dTo || null, until: d.until || null });
    if (d.text) push({ src: 'group', at: d.ts || null, k: 'msg', author: clip(d.author, 40), text: maskPhones(clip(d.text, deep ? 500 : TEXT_MAX)), pinned: true });
    if (d.msgs) push({ src: 'group', at: d.msgs.lastAt || null, k: 'count', n30: d.msgs.n30, n90: d.msgs.n90, by: 'newplate' });
    return;
  }
  if (d.mode === 'nosheet') {
    push({ src: 'ws', at: null, k: 'card', side: 'ws', model: d.model, plate: d.plate || null, status: d.wsStatus || null,
      busy: (d.wsBusy || []).map((x) => `${x.kind} ${day(x.from)}→${day(x.to)}`).join(', ') || null });
  } else {
    push({ src: 'portal', at: null, k: 'card', side: 'portal', model: d.model, plate: d.plate, status: d.portalStatus || null, wsModel: d.wsModel || null });
  }
  for (const x of d.similar || []) push({ src: d.mode === 'nows' ? 'ws' : 'portal', at: null, k: 'similar', model: x.model, plate: x.plate || null, typo: Boolean(x.typo) });
  if (d.portal) push({ src: 'portal', at: d.portal.last?.at || null, k: 'events', n: d.portal.n90, last: d.portal.last?.kind || null });
  if (d.msgs) push({ src: 'group', at: d.msgs.lastAt || null, k: 'count', n30: d.msgs.n30, n90: d.msgs.n90, by: d.msgs.by });
  if (d.twins?.length) push({ src: 'portal', at: null, k: 'twins', plates: d.twins.map((x) => `#${x}`).join(', ') });
  // Деньги как факты: возврат залога и оплата продления после начала аренды
  if (d.refund) push({ src: 'money', at: d.refund.at, k: 'money', what: 'refund', thb: d.refund.thb ?? null, who: clip(d.refund.by, 40) || null, note: null });
  if (d.extension) push({ src: 'money', at: d.extension.at, k: 'money', what: 'extension', thb: d.extension.thb ?? null, who: clip(d.extension.by, 40) || null, note: null });
  if (d.said) push({ src: 'group', at: null, k: 'said', model: d.model, wsModel: d.wsModel, portal: d.said.portal, ws: d.said.ws });
  // Без госномера сообщения нашлись по модели — показываем их (по госномеру их покажет evidenceOf)
  if (d.msgs?.by === 'model') {
    for (const m of (d.msgs.list || []).slice(0, deep ? 5 : 3)) push({ src: 'group', at: m.ts, k: 'msg', author: clip(m.author, 40), text: maskPhones(clip(m.text, deep ? 500 : TEXT_MAX)) });
  }
}

/** Факт одной строкой — для ИИ (по-английски, без телефонов) */
function factText(f) {
  const span = f.from || f.to ? ` ${f.from || '?'}→${f.to || '?'}` : '';
  const src = { group: 'work group', portal: 'portal', acc: 'accountant report', doc: 'contract/document', ws: 'Avtoprokat (only for comparison)',
    req: 'client request', fin: 'accountant group', answer: 'answer in the work group', note: 'owner note', money: 'money in the portal (Finance)',
    book: 'Avtoprokat cash book (old system, reference only)' }[f.src] || f.src;
  const at = f.at ? `, ${String(f.at).slice(0, 16).replace('T', ' ')}` : '';
  let body = '';
  const pinNote = f.tag === 'rent' ? ' (the RENTAL report — a fact)' : f.tag === 'book' ? ' (the BOOKING report — in question)' : f.pinned ? ' (the portal relies on this message)' : '';
  if (f.k === 'msg' || f.k === 'note') body = `${f.author ? `${f.author}: ` : ''}"${f.text}"${pinNote}`;
  else if (f.k === 'status') body = `status ${f.status || '?'}${span}${f.client ? `, client ${f.client}` : ''}${f.overdue ? ', overdue' : ''}${f.via ? `, set by ${f.via}${f.by ? ` (${f.by})` : ''}` : ''}`;
  else if (f.k === 'seg') body = `calendar: ${f.kind}${span}${f.client ? `, ${f.client}` : ''}`;
  else if (f.k === 'req') body = `request #${f.reqId}: ${f.name || ''} ${f.model || ''}${span}${f.why ? ` (match: ${[].concat(f.why).join(', ')})` : ''}`;
  else if (f.k === 'deal') body = `${f.kind || 'deal'} ${f.model || ''} #${f.plate || '?'}${span}${f.name ? `, client ${f.name}` : ''}`;
  else if (f.k === 'money') body = `money ${f.what === 'refund' ? '(deposit returned) ' : f.what === 'extension' ? '(extension paid) ' : ''}${f.thb} THB${f.who ? ` by ${f.who}` : ''}${f.note ? `: "${f.note}"` : ''}`;
  else if (f.k === 'expense') body = `expense ${f.thb} THB ${f.category || ''}${f.who ? ` by ${f.who}` : ''}${f.note ? `: "${f.note}"` : ''}`;
  else if (f.k === 'sum') body = `${f.sumOf} total for the rental: ${f.thb} THB`;
  else if (f.k === 'value') body = `${f.field} = ${f.value} (from ${f.from})`;
  else if (f.k === 'doc') body = `${f.kind} No ${f.number}`;
  else if (f.k === 'acc') body = `${f.mine ? '(this car) ' : ''}"${f.text}"${f.thb !== null ? ` = ${f.thb} THB` : ''}`;
  else if (f.k === 'cash') body = `#${f.plate}: ${f.purpose} ${f.income ? `+${f.income}` : `-${f.expense}`} THB${f.client ? `, client ${f.client}` : ''}${f.text ? `: "${f.text}"` : ''}${f.same ? ' (the same sum as in question)' : ''}`;
  else if (f.k === 'card') body = `${f.side === 'ws' ? 'Avtoprokat' : 'portal'} card: ${f.model || '?'} ${f.plate ? `#${f.plate}` : 'without a plate'}${f.status ? `, status ${f.status}` : ''}${f.busy ? `, busy: ${f.busy}` : ''}${f.wsModel ? `, Avtoprokat name «${f.wsModel}»` : ''}`;
  else if (f.k === 'newplate') body = `the ${f.kind || 'report'} names plate #${f.plate} which is not in the fleet${f.until ? `; the portal rent of this vehicle ends ${String(f.until).slice(0, 10)}` : ''}; matches this vehicle by: ${[].concat(f.why || []).join(', ') || '—'}`;
  else if (f.k === 'similar') body = `unmatched vehicle with the same model: ${f.model || '?'} ${f.plate ? `#${f.plate}` : 'without a plate'}${f.typo ? ' (plate differs by one digit)' : ''}`;
  else if (f.k === 'events') body = `portal actions with this plate in 90 days: ${f.n}${f.last ? `, last: ${f.last}` : ''}`;
  else if (f.k === 'count') body = `work group messages ${f.by === 'newplate' ? 'with the new plate' : `about this vehicle (${f.by === 'model' ? 'found by model name, the vehicle has no plate' : 'by plate'})`}: ${f.n30} in 30 days, ${f.n90} in 90 days`;
  else if (f.k === 'twins') body = `the portal already has other vehicles of this model: ${f.plates}`;
  else if (f.k === 'said') body = `work group messages with this plate name the portal model «${f.model}» ${f.portal} times and the Avtoprokat model «${f.wsModel}» ${f.ws} times`;
  else if (f.k === 'act') body = `AI reading of the message: ${f.act}${f.why ? ` — ${f.why}` : ''}`;
  else if (f.k === 'agent') body = `agent ${f.name} matches: ${f.reasons}`;
  else if (f.k === 'free') body = `${f.model || ''} #${f.plate} is free${f.from ? ` ${f.from}→${f.to || f.from}` : ''}${f.same ? ' (same model)' : ''}`;
  else if (f.k === 'datecheck') body = f.impossible
    ? `the report dates ${spanEn(f.was)} are impossible (return before the start); possible: ${f.options.map(spanEn).join(' or ')}; ${proofEn(f.proof)}`
    : `the report dates ${spanEn(f.was)} look like a wrong month; with the month corrected ${spanEn(f.now)}: ${dateChecksEn(f)}${f.proof ? `; ${proofEn(f.proof)}` : ''}`;
  else if (f.k === 'overlap') body = f.role === 'rent' ? `RENTAL${span} (${f.via}) — the vehicle was issued: a fact, not in question` : `BOOKING${span} (${f.via}) — in question: what happened to it`;
  else if (f.k === 'clients') body = `the rental client and the booking client are ${f.cmp === 'same' ? 'the SAME person (same phone or name)' : f.cmp === 'different' ? 'DIFFERENT people (different phones or names)' : 'unknown (one side has no phone or name)'}`;
  else if (f.k === 'moved') body = `the booking client (same phone) has a ${f.kind} on ${f.model || ''} #${f.plate}${span}`;
  else if (f.k === 'rec') body = f.side === 'ai' ? `AI reading of the message: ${recEn(f.rec)}${f.why ? ` — ${f.why}` : ''}` : `Observer record of the message: ${recEn(f.rec)}`;
  return `${f.id} [${src}${at}] ${body}`;
}

/* ------------------------------------------------------------ Вывод по правилам */

/** Без ИИ: почему — факты в пользу ответа правила (по порядку источников), против — то, что расходится */
export function ruleReason(h, facts, options) {
  const { pick, pct } = rulePick(h, options);
  const rank = (f) => { const i = SOURCE_ORDER.indexOf(f.src); return i < 0 ? 9 : i; };
  const why = [];
  const against = [];
  const add = (list, f) => { if (f && list.length < 4 && !list.some((x) => x.fact === f.id)) list.push({ fact: f.id }); };
  const msgs = facts.filter((f) => f.k === 'msg' && f.src === 'group').sort((a, b) => Number(b.pinned) - Number(a.pinned));
  if (h.kind === 'status' && h.data?.options?.length) {
    // За вариант — его источники (сообщение группы, статус в портале, отрезок Автопроката), против — источники других
    const opt = (key) => h.data.options.find((o) => o.key === key) || null;
    const of = (src, o) => {
      if (src === 'group') return msgs.slice(0, 2);
      const seg = facts.find((f) => f.k === 'seg' && f.src === src && f.kind === o.status && (!o.from || !f.from || f.from <= String(o.to || o.from).slice(0, 10)));
      return [seg || facts.find((f) => f.k === 'status' && f.src === src)];
    };
    const mine = opt(pick);
    for (const src of mine?.srcs || []) of(src, mine).forEach((f) => add(why, f));
    for (const o of h.data.options.filter((x) => x.key !== pick)) {
      for (const src of o.srcs.filter((x) => !(mine?.srcs || []).includes(x))) of(src, o).forEach((f) => add(against, f));
    }
  } else if (h.kind === 'status') {
    const portal = facts.find((f) => f.k === 'status' && f.src === 'portal');
    const ws = facts.find((f) => f.k === 'status' && f.src === 'ws');
    const side = pick === 'ws' ? [ws, portal] : [portal, ws];
    if (pick !== 'ws') msgs.slice(0, 2).forEach((f) => add(why, f));
    add(why, side[0]);
    add(against, side[1]);
  } else if (h.kind === 'link' || h.kind === 'merge') {
    add(why, facts.find((f) => f.k === 'req' && String(f.reqId) === pick) || facts.find((f) => f.k === 'req'));
    add(why, facts.find((f) => f.k === 'deal'));
    msgs.slice(0, 1).forEach((f) => add(why, f));
  } else if (h.kind === 'field') {
    add(why, facts.find((f) => f.k === 'value' && f.value === pick));
    facts.filter((f) => f.k === 'value' && f.value !== pick).forEach((f) => add(against, f));
  } else if (h.kind === 'fleet') {
    const fact = (k) => facts.find((f) => f.k === k);
    if (String(pick).startsWith('same:')) add(why, fact('similar'));
    ['newplate', 'said', 'count', 'events', 'card'].forEach((k) => add(why, fact(k)));
    msgs.slice(0, 2).forEach((f) => add(why, f));
    add(against, fact('twins'));
  } else if (h.kind === 'obs') {
    // За ответ — само сообщение и запись, с которой согласен; против — другая запись
    const rec = (side) => facts.find((f) => f.k === 'rec' && f.side === side);
    msgs.slice(0, 1).forEach((f) => add(why, f));
    add(why, rec(pick === 'keep' ? 'observer' : 'ai'));
    add(against, rec(pick === 'keep' ? 'ai' : 'observer'));
    add(pick === 'keep' ? against : why, facts.find((f) => f.k === 'datecheck'));
  } else if (h.kind === 'act' || h.kind === 'cash') {
    // За — сообщение и как его понял ИИ; агент — совпадения; ремонт и бронь — свободная машина
    msgs.slice(0, 1).forEach((f) => add(why, f));
    add(why, facts.find((f) => f.k === 'act'));
    facts.filter((f) => f.k === 'agent' && (pick === 'none' || f.name)).slice(0, 2).forEach((f) => add(pick === 'none' ? against : why, f));
    if (String(pick).startsWith('move:')) add(why, facts.find((f) => f.k === 'free' && `move:${f.plate}` === pick));
    add(why, facts.find((f) => f.k === 'status' && f.src === 'portal'));
    if (h.kind === 'cash') facts.filter((f) => f.k === 'acc').slice(0, 2).forEach((f) => add(against, f));
  } else if (h.kind === 'money') {
    const val = facts.find((f) => f.k === 'sum' && f.sumOf === pick);
    add(why, val);
    facts.filter((f) => f.k === 'sum' && f !== val && val && f.thb === val.thb).forEach((f) => add(why, f));
    facts.filter((f) => f.k === 'sum' && val && f.thb !== val.thb).forEach((f) => add(against, f));
  } else {
    add(why, facts.find((f) => f.k === 'money' || f.k === 'expense'));
    msgs.slice(0, 2).forEach((f) => add(why, f));
    facts.filter((f) => f.k === 'acc' && f.mine).slice(0, 2).forEach((f) => add(why, f));
    // Касса Автопроката: та же сумма у этой машины — за, у другой — против
    const car = [...(h.data?.rentals || []), ...(h.data?.cars || [])].find((x) => String(x.key ?? x.vehicleId) === String(pick))?.plate;
    const booked = facts.filter((f) => f.k === 'cash' && f.same);
    const mine = booked.find((f) => car && canonKey(f.plate) === canonKey(car));
    add(mine || !car ? why : against, mine || booked[0]);
    add(why, facts.find((f) => f.k === 'status' && f.src === 'portal'));
  }
  // Ответы в группе и заметки владельца — всегда на виду
  facts.filter((f) => f.k === 'note').forEach((f) => add(why, f));
  why.sort((a, b) => rank(facts.find((f) => f.id === a.fact)) - rank(facts.find((f) => f.id === b.fact)));
  // Второй по вероятности ответ
  const others = options.filter((o) => o.key !== pick);
  const withPct = others.filter((o) => Number.isFinite(o.pct)).sort((a, b) => b.pct - a.pct);
  const altOpt = withPct[0] || others[0] || null;
  const alt = altOpt ? { pick: altOpt.key, pct: Number.isFinite(altOpt.pct) ? altOpt.pct : Math.max(0, 100 - pct) } : null;
  return { by: 'rules', pick, pct, why, against, alt, confirm: null, doubt: null, text: null };
}

/* ------------------------------------------------------------ Вывод ИИ */

const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['pick', 'agree', 'summary', 'why', 'against', 'alt', 'confirm', 'doubt'],
  properties: {
    pick: { type: 'string', description: 'Key of the answer you consider right (one of the option keys)' },
    agree: { type: 'boolean', description: 'true if you agree with the rule answer' },
    summary: { type: 'string', description: 'One short sentence: what is most likely true' },
    why: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['fact', 'text'],
      properties: { fact: { type: 'string', description: 'Fact id like F3' }, text: { type: 'string' } } } },
    against: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['fact', 'text'],
      properties: { fact: { type: 'string' }, text: { type: 'string' } } } },
    alt: { type: 'object', additionalProperties: false, required: ['pick', 'text'],
      properties: { pick: { type: 'string', description: 'Second most likely option key, or empty' }, text: { type: 'string' } } },
    confirm: { type: 'string', description: 'What fact would confirm the conclusion or the alternative (short), or empty' },
    doubt: { type: 'string', description: 'If you disagree with the rule answer: why (short). Otherwise empty' }
  }
};

const SYSTEM_PROMPT = (lang) => `You are the Analyst of a vehicle rental company in Phuket. You check data between the staff portal,
the WhatsApp work group, the accountant and Avtoprokat (an old rental system). The owner must decide one question.
Write your conclusion for the owner in ${LANG_NAME[lang] || 'Russian'}: plain short sentences, no jargon.

Source priority (higher wins): 1) work group reports, 2) actions in the portal, 3) accountant and accountant group,
4) contract, 5) Avtoprokat and its cash book — only for comparison, it is often late. A clear work group report wins unless two other
sources contradict it; then say so and be less sure.

A rental outranks a booking: an issue with a report and photos is a fact. When a rental overlaps a booking, never question
the rental because of the booking; decide only what happened to the booking. If the clients are different and the booking
pickup day has passed with no trace of the booking client, the booking client did not come.

Rules:
- Use ONLY the facts given. Every «why» and «against» line must cite exactly one fact id (F1, F2…) it is based on.
- Never invent dates, sums, names or phone numbers. Phones are hidden as [phone] — do not ask for them.
- «pick» and «alt.pick» must be option keys from the list. The rule answer is given; set agree=false only with a clear reason in «doubt».
- At most 4 «why» lines and 3 «against» lines, each under 160 characters.
- Write «summary» as a fact about the vehicle (for example «Бронь 19.12–24.12», «В аренде до 20.12», «Свободна с 10.12»),
  never as «верно в портале» or «верно в Автопрокате»: the owner decides what is true, not which system is right.`;

async function aiReason(h, facts, options, rule, lang) {
  const { askStructured } = await import('./ai/claude.js');
  const text = [
    `Question type: ${h.kind}. Rule: ${h.rule}. Rule answer: ${rule.pick} (${rule.pct}%).`,
    `Options:\n${options.map((o) => `- ${o.key}: ${o.label}${Number.isFinite(o.pct) ? ` (${o.pct}%)` : ''}`).join('\n')}`,
    `Facts:\n${facts.map(factText).join('\n') || '(none)'}`
  ].join('\n\n');
  const { result } = await askStructured({ system: SYSTEM_PROMPT(lang), content: [{ type: 'text', text }], schema: SCHEMA,
    purpose: 'analyst_reason', bot: 'analyst', effort: 'xhigh', staff: null });
  return result;
}

/** Ответ ИИ — только то, что опирается на факты и известные ответы */
export function checkAi(r, facts, options, rule) {
  if (!r || typeof r !== 'object') return null;
  const ids = new Set(facts.map((f) => f.id));
  const keys = new Set(options.map((o) => o.key));
  const lines = (list, max) => (Array.isArray(list) ? list : [])
    .filter((x) => x && ids.has(String(x.fact)) && clip(x.text, 200))
    .slice(0, max).map((x) => ({ fact: String(x.fact), text: maskPhones(clip(x.text, 200)) }));
  const why = lines(r.why, 4);
  if (!why.length) return null;
  const pickAi = keys.has(String(r.pick)) ? String(r.pick) : rule.pick;
  // Не согласен с правилом — сомневается (вывод — по-прежнему ответ правила, Аналитик сам ничего не делает)
  const disagree = pickAi !== rule.pick || r.agree === false;
  const altKey = r.alt && keys.has(String(r.alt.pick)) && String(r.alt.pick) !== rule.pick ? String(r.alt.pick) : (disagree ? pickAi : null);
  const altRule = rule.alt?.pick === altKey ? rule.alt.pct : null;
  return {
    by: 'ai', pick: rule.pick, pct: rule.pct, text: maskPhones(clip(r.summary, 240)) || null,
    why, against: lines(r.against, 3),
    alt: altKey && altKey !== rule.pick ? { pick: altKey, pct: altRule ?? Math.max(0, 100 - rule.pct), text: maskPhones(clip(r.alt?.text, 200)) || null } : null,
    confirm: maskPhones(clip(r.confirm, 200)) || null,
    doubt: disagree ? (maskPhones(clip(r.doubt, 200)) || '—') : null,
    aiPick: disagree ? pickAi : null
  };
}

/* ------------------------------------------------------------ Кэш и вызов */

const sigOf = (facts, rule) => crypto.createHash('sha1').update(JSON.stringify([facts, rule.pick, rule.pct])).digest('hex').slice(0, 16);
const inflight = new Map();

/**
 * Вывод по вопросу на языке lang: { reason, facts, deep, notes, checked, at }. Тот же набор фактов —
 * из кэша (без нового запроса к ИИ). force — пересчитать (после «Проверь ещё»)
 */
export async function explainHypothesis(id, lang = 'ru', { force = false, deep = null } = {}) {
  lang = LANGS.has(lang) ? lang : 'ru';
  const key = `${id}:${lang}`;
  if (inflight.has(key) && !force) return inflight.get(key);
  const job = (async () => {
    const row = q.hyp.get(Number(id) || 0);
    if (!row) throw new HttpError(404, 'not_found');
    const h = await withStatusOptions({ ...row, data: parse(row.data, {}) });
    const ex = parse(row.explain, {});
    const isDeep = deep === null ? Boolean(ex.deep) : deep;
    const notes = ex.notes || [];
    const options = optionsOf(h);
    const facts = await factsOf(h, { deep: isDeep, notes });
    const rule = ruleReason(h, facts, options);
    const sig = sigOf(facts, rule);
    const cached = ex.byLang?.[lang];
    // Вывод по правилам из-за недоступного ИИ — не навсегда: ИИ снова доступен — пересчитать
    const retryAi = Boolean(cached?.aiError) && row.state === 'open' && aiAllowed('analyst').ok;
    if (!force && cached && ex.sig === sig && !retryAi) return viewOf(ex, facts, cached, options);
    let reason = rule;
    if (row.state === 'open') {
      try {
        reason = checkAi(await aiReason(h, facts, options, rule, lang), facts, options, rule) || rule;
      } catch (err) {
        // ИИ выключен, бюджет исчерпан, сбой — вывод по правилам
        if (!QUIET_AI.has(err.code)) console.error(`Analyst reason #${id}:`, err.code || err.message);
        reason = { ...rule, aiError: err.code || 'error' };
      }
    }
    const next = { ...ex, sig, deep: isDeep, notes, at: nowIso(), byLang: { ...(ex.sig === sig ? ex.byLang : {}), [lang]: reason } };
    q.setExplain.run(JSON.stringify(next), row.id);
    return viewOf(next, facts, reason, options);
  })();
  inflight.set(key, job);
  try { return await job; } finally { inflight.delete(key); }
}

function viewOf(ex, facts, reason, options) {
  return { reason, facts, deep: Boolean(ex.deep), notes: ex.notes || [], checked: ex.checked || null, asked: ex.asked || null, at: ex.at || null,
    options: options.map((o) => o.key) };
}

/** Статус: варианты словами по нынешнему снимку портала (и что из них Аналитик считает вероятнее) */
export async function withStatusOptions(h) {
  if (h.kind !== 'status') return h;
  const snap = await getPortalSnapshot().catch(() => null);
  const car = (snap?.cars || []).find((c) => plateKey(c.plate) === plateKey(h.data.plate)) || null;
  const options = statusOptions(h.data, car);
  return { ...h, data: { ...h.data, options, best: bestKey(h.data, options) } };
}

/**
 * В (решение 13.12): прежде чем Аналитик сам поменяет статус — вывод ИИ. Не согласен с правилом —
 * сам не делает, спрашивает владельца (в заголовке — оба ответа). ИИ недоступен — по правилам (null)
 */
export async function aiSecondOpinion(p, lang = 'ru') {
  if (!aiAllowed('analyst').ok) return null;
  const h = await withStatusOptions({ id: 0, kind: p.kind, rule: p.rule, confidence: p.confidence,
    data: { ...p.data, best: p.data.best ?? (p.data.choice === 'portal' ? 'portal' : null) } });
  const options = optionsOf(h);
  if (!options.length) return null;
  try {
    const facts = await factsOf(h);
    const rule = ruleReason(h, facts, options);
    const r = checkAi(await aiReason(h, facts, options, rule, lang), facts, options, rule);
    return r ? { agree: !r.aiPick, aiPick: r.aiPick || null, doubt: r.doubt || null, rulePick: rule.pick } : null;
  } catch (err) {
    if (!QUIET_AI.has(err.code)) console.error(`Analyst second opinion ${p.key}:`, err.code || err.message);
    return null;
  }
}

/** Короткое «Почему» для действия, которое Аналитик сделал сам (без ИИ): правило и главный факт */
export function autoWhy(p) {
  const d = p.data || {};
  if (p.kind === 'link') return { rule: p.rule, match: d.why || null };
  if (p.kind === 'status') return { rule: p.rule, src: d.src || null, wsStatus: d.wsStatus || null, portalStatus: d.portalStatus || null };
  if (p.kind === 'field') return { rule: p.rule, from: d.from || null };
  return { rule: p.rule };
}

/* ------------------------------------------------------------ «Проверь ещё» */

/**
 * how: 'deep' — глубже в прошлое и финансовая группа; 'note' — своими словами (text);
 * 'group' — вопрос в рабочей группе (по правилам вопросов). Возвращает вывод и что изменилось
 */
export async function checkMore(id, how, { text = '', lang = 'ru', staff = null } = {}) {
  const row = q.hyp.get(Number(id) || 0);
  if (!row) throw new HttpError(404, 'not_found');
  if (row.state !== 'open') throw new HttpError(409, 'already_decided');
  const ex = parse(row.explain, {});
  const before = ex.byLang?.[lang] || ex.byLang?.ru || null;
  if (how === 'group') {
    const { queueHypQuestion } = await import('./analystQuestions.js');
    const asked = await queueHypQuestion({ ...row, data: parse(row.data, {}) }, staff);
    const next = { ...parse(q.hyp.get(row.id).explain, {}), asked: { at: nowIso(), ...asked } };
    q.setExplain.run(JSON.stringify(next), row.id);
    return { ...(await explainHypothesis(id, lang)), queued: asked };
  }
  if (how === 'note') {
    const note = clip(text, 500);
    if (!note) throw new HttpError(400, 'empty');
    ex.notes = [...(ex.notes || []), { src: 'note', at: nowIso(), by: staff?.name || staff?.email || '', text: note }].slice(-6);
    q.setExplain.run(JSON.stringify(ex), row.id);
  } else if (how !== 'deep') throw new HttpError(400, 'bad_how');
  const out = await explainHypothesis(id, lang, { force: true, deep: how === 'deep' ? true : null });
  const after = out.reason;
  const changed = Boolean(before) && (before.pick !== after.pick || before.pct !== after.pct || Boolean(before.doubt) !== Boolean(after.doubt) || before.aiPick !== after.aiPick);
  const checked = { at: nowIso(), how, changed, before: before ? { pick: before.pick, pct: before.pct, doubt: Boolean(before.doubt) } : null };
  const saved = parse(q.hyp.get(row.id).explain, {});
  q.setExplain.run(JSON.stringify({ ...saved, checked }), row.id);
  return { ...out, checked };
}

/** Ответ в рабочей группе на вопрос по гипотезе: новый факт, вывод пересчитывается (без ожидания) */
export function onGroupAnswer(hypId, answer) {
  const row = q.hyp.get(Number(hypId) || 0);
  if (!row || row.state !== 'open') return false;
  const ex = parse(row.explain, {});
  ex.notes = [...(ex.notes || []), { src: 'answer', at: answer.at || nowIso(), by: answer.by || '', text: clip(answer.text, 500) }].slice(-6);
  ex.checked = { at: nowIso(), how: 'group', changed: null, before: null };
  q.setExplain.run(JSON.stringify(ex), row.id);
  return true;
}

/* ------------------------------------------------------------ Маршруты */

/** Владелец и админ — любой вопрос, бухгалтер — денежный (решение 14.12) */
function guard(staff, id) {
  if (isOwnerOrAdmin(staff)) return;
  const row = q.hyp.get(Number(id) || 0);
  if (!row || !mayAnswerKind(staff, row.kind)) throw new HttpError(403, 'owner_or_admin');
}

/** POST /api/staff/analyst/explain { id, lang } */
export async function analystExplainRoute(staff, req, res) {
  const body = await readJson(req, 2048);
  guard(staff, body.id);
  sendJson(res, 200, await explainHypothesis(body.id, body.lang));
}

/** POST /api/staff/analyst/check { id, how: 'deep' | 'note' | 'group', text?, lang } */
export async function analystCheckRoute(staff, req, res) {
  const body = await readJson(req, 4096);
  guard(staff, body.id);
  sendJson(res, 200, await checkMore(body.id, String(body.how || ''), { text: body.text, lang: body.lang, staff }));
}
