/**
 * ============================================================================
 * Бронь с сайта через WhatsApp или Telegram
 * ============================================================================
 * В окне брони на сайте (jetmobility.org) клиент выбирает модель, даты, доставку, адрес и пишет
 * комментарий, а потом нажимает «Отправить в WhatsApp» или «Отправить в Telegram». Сайт сохраняет
 * черновик заявки под коротким кодом (JM-XXXXX) и открывает:
 *   • WhatsApp — чат с номером компании, текст брони уже набран, в конце «Код заявки: JM-XXXXX»;
 *   • Telegram — нашего бота по ссылке t.me/<бот>?start=bk_XXXXX (бот получит «/start bk_XXXXX»).
 * Первым пишет клиент (CLAUDE.md), поэтому номеру компании ничего не грозит. Бот по коду достаёт
 * черновик и сразу создаёт заявку обычным путём (client.js → bookFromSite). Имя и номер — из самого
 * мессенджера: в черновике их нет, по коду ничего личного не узнать.
 * Код принимается 3 дня. Неотправленные черновики видны в «💬 Диалоги» («С сайта, не отправили»),
 * их число — в вечернем отчёте Маркетинга.
 * ============================================================================
 */

import * as db from './db.js';
import { comboOf } from './comboText.js';

// Без похожих символов (0/O, 1/I/L) — код легко прочитать и продиктовать
export const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const CODE_LEN = 5;
const BODY = `[${CODE_ALPHABET}]{${CODE_LEN}}`;
const CODE_RE = new RegExp(`^${BODY}$`);
// «Код заявки: JM-4K7QX» в тексте WhatsApp (на любом языке), «/start bk_4K7QX» в Telegram
const WA_CODE_RE = new RegExp(`(?:^|[^A-Za-z0-9])JM-(${BODY})(?![A-Za-z0-9])`, 'i');
const TG_CODE_RE = new RegExp(`^/start\\s+bk_(${BODY})\\s*$`, 'i');

// Сколько дней код принимается; сколько хранить черновики для отчётов
export const CLAIM_DAYS = 3;
const KEEP_DAYS = 90;
// Черновик без сообщения дольше этого — «не отправили»
export const UNSENT_AFTER_MIN = 30;

export const isDraftCode = (code) => CODE_RE.test(String(code || ''));

/** Код брони с сайта в сообщении клиента (WhatsApp или «/start bk_…» в Telegram) или null */
export function draftCodeIn(text) {
  const s = String(text || '').trim();
  const m = TG_CODE_RE.exec(s) || WA_CODE_RE.exec(s);
  const code = m ? m[1].toUpperCase() : null;
  return code && isDraftCode(code) ? code : null;
}

const q = {
  get: db.raw.prepare('SELECT * FROM site_drafts WHERE code = ?'),
  put: db.raw.prepare(`INSERT INTO site_drafts (code, created_at, updated_at, via, data) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(code) DO UPDATE SET updated_at = excluded.updated_at, via = excluded.via, data = excluded.data WHERE site_drafts.claimed_at IS NULL`),
  claim: db.raw.prepare('UPDATE site_drafts SET claimed_at = ?, chat_key = ?, channel = ?, request_id = ? WHERE code = ? AND claimed_at IS NULL'),
  unsent: db.raw.prepare('SELECT * FROM site_drafts WHERE claimed_at IS NULL AND created_at >= ? AND created_at < ? ORDER BY created_at DESC LIMIT ?'),
  made: db.raw.prepare('SELECT * FROM site_drafts WHERE created_at >= ? AND created_at < ?'),
  prune: db.raw.prepare('DELETE FROM site_drafts WHERE created_at < ?'),
  linked: db.raw.prepare('SELECT * FROM site_drafts WHERE request_id IS NOT NULL ORDER BY created_at')
};

const parse = (raw) => { try { return JSON.parse(raw) || {}; } catch { return {}; } };

const view = (r) => (r ? {
  code: r.code, createdAt: r.created_at, updatedAt: r.updated_at, via: r.via || null, data: parse(r.data),
  claimedAt: r.claimed_at || null, chatKey: r.chat_key || null, channel: r.channel || null, requestId: r.request_id || null
} : null);

let pruneAt = 0;

/**
 * Черновик с сайта: data — { type, model, from, to, delivery, stay, message, lang, sourceRef, host,
 * estimateThb, freeUnits, handover, handoverTime }. Тот же код ещё раз (клиент нажал вторую кнопку или
 * поменял даты) — черновик обновляется, пока по нему не создана заявка.
 */
export function saveDraft(code, data, via, now = Date.now()) {
  if (!isDraftCode(code)) throw new Error('bad_code');
  const at = new Date(now).toISOString();
  q.put.run(code, at, at, via === 'tg' ? 'tg' : 'wa', JSON.stringify(data || {}));
  if (now - pruneAt > 6 * 3600000) {
    pruneAt = now;
    q.prune.run(new Date(now - KEEP_DAYS * 86400000).toISOString());
  }
  return draftByCode(code);
}

/** Черновик по коду; fresh — код ещё принимается (не старше CLAIM_DAYS) */
export function draftByCode(code, now = Date.now()) {
  const d = view(q.get.get(String(code || '').toUpperCase()));
  if (d) d.fresh = now - Date.parse(d.createdAt) < CLAIM_DAYS * 86400000;
  return d;
}

/** По коду создана заявка: true — отметили (второй раз тот же код уже не создаст заявку) */
export function claimDraft(code, { chatKey, channel, requestId }, now = Date.now()) {
  return q.claim.run(new Date(now).toISOString(), chatKey || null, channel || null, requestId || null, code).changes > 0;
}

/**
 * Код в поиске сотрудника: «JM-SN27W», «jm sn27w», «SN27W» → «SN27W»; не похоже на код — null.
 * Только код целиком: по началу кода не ищем
 */
export function codeOfQuery(text) {
  const s = String(text || '').trim().toUpperCase().replace(/^JM[\s-]*/, '');
  return isDraftCode(s) ? s : null;
}

/**
 * Что клиент выбрал на сайте — для карточки заявки и шапки переписки (личного в черновике нет)
 */
export function draftBrief(d) {
  if (!d) return null;
  const x = d.data || {};
  return {
    code: `JM-${d.code}`, at: d.createdAt, via: d.via, channel: d.channel || null, claimedAt: d.claimedAt, requestId: d.requestId,
    kind: x.kind === 'question' ? 'question' : 'booking', type: x.type || null, model: x.model || null, from: x.from || null, to: x.to || null,
    delivery: Array.isArray(x.delivery) ? x.delivery.filter((v) => v === 'to' || v === 'back') : [],
    stay: x.stay || null, handover: x.handover || null, handoverTime: x.handoverTime || null,
    message: x.message ? String(x.message).slice(0, 1000) : null, estimateThb: Number(x.estimateThb) || null, host: x.host || null,
    // Комбо, выбранное на сайте: куски по датам с машинами
    combo: comboOf(x.combo) ? { total: comboOf(x.combo).total || null, segments: comboOf(x.combo).segments.map((s) => ({ from: s.from, to: s.to, model: s.model, plate: s.plate, total: s.total || null })) } : null
  };
}

/** Коды сайта по заявкам: Map(номер заявки → [черновик…]) — у одной заявки их может быть несколько */
export function draftsByRequest() {
  const out = new Map();
  for (const r of q.linked.all()) {
    const d = draftBrief(view(r));
    if (!out.has(r.request_id)) out.set(r.request_id, []);
    out.get(r.request_id).push(d);
  }
  return out;
}

/** Не отправленные в мессенджер черновики за период (старше UNSENT_AFTER_MIN минут) — для «💬 Диалоги» */
export function unsentDrafts(fromIso, toIso, now = Date.now(), limit = 200) {
  const cutoff = new Date(Math.min(Date.parse(toIso), now - UNSENT_AFTER_MIN * 60000)).toISOString();
  return q.unsent.all(fromIso, cutoff, limit).map(view);
}

/** Числа для отчёта Маркетинга: сколько черновиков, сколько дошло в WhatsApp и Telegram, сколько бросили */
export function draftCounts(fromIso, toIso, now = Date.now()) {
  const out = { made: 0, wa: 0, tg: 0, unsent: 0 };
  for (const r of q.made.all(fromIso, toIso)) {
    out.made += 1;
    if (r.claimed_at) out[r.channel === 'telegram' ? 'tg' : 'wa'] += 1;
    else if (now - Date.parse(r.created_at) >= UNSENT_AFTER_MIN * 60000) out.unsent += 1;
  }
  return out;
}
