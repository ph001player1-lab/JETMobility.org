/**
 * ============================================================================
 * Скидки (утвердил владелец; «Вне прайса» — решение 11.12)
 * ============================================================================
 * Скидку дают в договоре («Документы»): «Своя цена» за всё — любая, хоть 0 ฿.
 * Причина обязательна (список — в «Настройках»; «Другое» — только с комментарием).
 * Кто дал и когда — записывается само.
 *
 * Скидка ничего не держит: договор сразу обычный, подписи, PDF и выдача — как без
 * скидки. В группы WhatsApp и Telegram про скидки ничего не уходит.
 * «💸 Вне прайса» — скидка больше порога (по умолчанию 30 %) или с причиной «Свои»:
 * видят только владелец и админ, в ⚠ и в «Финансы» → «Скидки». Кнопки:
 *   «✅ Ок» — проверено (кто и когда остаётся в договоре);
 *   «💰 Взять доплату» — сумма и комментарий; тому, кто дал скидку, — внутренняя
 *   заявка «взять доплату», закрывается сама, когда доплату внесут через «＋ Операция» → «Приход».
 * Агент вне офиса: скидка больше его порога (10 %) ждёт одобрения владельца или админа
 * (от неё зависит комиссия) — вопрос только в портале, бронь и договор не ждут;
 * отклонили — в договоре или брони снова цена по прайсу.
 *
 *   GET  /api/staff/discounts?from=&to=   — сделки со скидками, итоги, «Вне прайса», ждут одобрения
 *   POST /api/staff/discounts/decide       { id, approve } — владелец или админ (скидка агента)
 *   POST /api/staff/discounts/review       { id, action: 'ok' | 'charge', thb?, note? } — владелец или админ
 *   POST /api/staff/settings/discounts     — порог «Вне прайса», порог агента, причины (админ)
 * ============================================================================
 */

import * as db from './db.js';
import { HttpError, sendJson, readJson } from './http.js';
import { can, roleOf, isExternal } from './roles.js';
import { createTask, finishTask, TaskError } from './internalRequests.js';
import { dashboardTranslator } from './dashboardTexts.js';
import { prepayReviewList } from './prepayReviews.js';

const q = {
  // Отклонённая скидка остаётся в отчёте («кто просил»), но к договору уже не относится
  active: db.raw.prepare("SELECT * FROM discounts WHERE doc_id = ? AND active = 1 AND status != 'rejected' ORDER BY id DESC LIMIT 1"),
  byId: db.raw.prepare('SELECT * FROM discounts WHERE id = ?'),
  byWa: db.raw.prepare('SELECT * FROM discounts WHERE wa_msg = ? AND active = 1'),
  insert: db.raw.prepare(`INSERT INTO discounts (doc_id, number, plate, model, client, base_total, kind, value, final_total, percent, reason, comment, status, by_email, by_name, at, review)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  deactivate: db.raw.prepare("UPDATE discounts SET active = 0 WHERE doc_id = ? AND active = 1 AND status != 'rejected'"),
  dropDoc: db.raw.prepare('UPDATE discounts SET active = 0 WHERE doc_id = ?'),
  decide: db.raw.prepare('UPDATE discounts SET status = ?, decided_by = ?, decided_at = ?, decided_via = ? WHERE id = ? AND status = ?'),
  between: db.raw.prepare('SELECT * FROM discounts WHERE active = 1 AND at >= ? AND at < ? ORDER BY id DESC'),
  pending: db.raw.prepare("SELECT * FROM discounts WHERE active = 1 AND status = 'pending' ORDER BY id"),
  // «Вне прайса»: ещё не проверены владельцем или админом
  offPrice: db.raw.prepare("SELECT * FROM discounts WHERE active = 1 AND status != 'rejected' AND review = 'open' ORDER BY id"),
  // Доплата попрошена, ещё не внесена
  charges: db.raw.prepare("SELECT * FROM discounts WHERE active = 1 AND review = 'charge' AND charge_done_at IS NULL ORDER BY id"),
  review: db.raw.prepare("UPDATE discounts SET review = ?, review_by = ?, review_at = ?, review_note = ?, charge_thb = ? WHERE id = ? AND review = 'open'"),
  chargeTask: db.raw.prepare('UPDATE discounts SET charge_task = ? WHERE id = ?'),
  chargeDone: db.raw.prepare('UPDATE discounts SET charge_done_at = ?, charge_paid = ?, charge_by = ? WHERE id = ? AND charge_done_at IS NULL')
};

export class DiscountError extends Error {
  constructor(code) { super(code); this.code = code; }
}

/* -------------------------------------------------------------- Настройки */

// Причины своей цены — кнопками в договоре; «Другое» — своя причина словами (решение владельца 10.12).
// «Свои» есть всегда: такие скидки — в «Вне прайса» при любом проценте (решение владельца 11.12)
export const OWN = 'Свои (сотрудники, знакомые)';
export const DEFAULT_REASONS = [
  OWN, 'Друзья', 'Торг', 'Постоянный клиент', 'Долгая аренда', 'Низкий сезон', 'Через агента или партнёра',
  'Компенсация (замена, неудобство)', 'Реклама / блогер'
];
export const OTHER = 'Другое';
/** «Свои» и «Друзья» — техника своим людям: владелец и админ видят такие скидки всегда */
export const isOwnReason = (reason) => reason === OWN || reason === 'Друзья';

const num = (key, fallback) => {
  const v = Number(db.getSetting(key));
  return db.getSetting(key) !== null && Number.isFinite(v) ? v : fallback;
};

/**
 * Скидки за период — для Продажника в «Совете»: сколько, средний %, причины, по менеджерам,
 * сколько ждут одобрения. Отклонённые не считаем (клиент заплатил полный прайс).
 */
export function discountStats(fromMs, toMs) {
  const rows = q.between.all(new Date(fromMs).toISOString(), new Date(toMs).toISOString()).filter((r) => r.status !== 'rejected');
  const avg = (list) => (list.length ? Math.round((list.reduce((s, r) => s + (Number(r.percent) || 0), 0) / list.length) * 10) / 10 : null);
  const group = (key) => {
    const map = new Map();
    for (const r of rows) {
      const k = key(r) || '—';
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(r);
    }
    return [...map].map(([name, list]) => ({ name, n: list.length, avgPct: avg(list), off: list.reduce((s, r) => s + Math.max(0, (r.base_total || 0) - (r.final_total || 0)), 0) }))
      .sort((a, b) => b.n - a.n);
  };
  return {
    count: rows.length, avgPct: avg(rows), off: rows.reduce((s, r) => s + Math.max(0, (r.base_total || 0) - (r.final_total || 0)), 0),
    pending: rows.filter((r) => r.status === 'pending').length,
    offPrice: rows.filter((r) => r.review).length, free: rows.filter((r) => r.final_total === 0).length,
    byReason: group((r) => r.reason), byManager: group((r) => r.by_name || r.by_email)
  };
}

export function discountSettings() {
  let reasons = DEFAULT_REASONS;
  try { reasons = JSON.parse(db.getSetting('disc_reasons') || 'null') || DEFAULT_REASONS; } catch { /* по умолчанию */ }
  return {
    // «Вне прайса»: скидки больше этого % — в списке у владельца и админа (выдать можно сразу)
    approvePct: num('disc_approve_pct', 30),
    // Агент вне офиса даёт сам до этого % (бронь и договор); больше — одобряет владелец или админ
    agentPct: num('disc_agent_pct', 10),
    reasons: [OWN, ...reasons.filter((r) => r && r !== OTHER && r !== OWN)]
  };
}

export function saveDiscountSettings(body) {
  const pct = (v) => {
    const n = Number(String(v ?? '').replace(',', '.'));
    if (!Number.isFinite(n) || n < 0 || n > 100) throw new DiscountError('bad_percent');
    return n;
  };
  if (body.approvePct !== undefined) db.setSetting('disc_approve_pct', String(pct(body.approvePct)));
  if (body.agentPct !== undefined) db.setSetting('disc_agent_pct', String(pct(body.agentPct)));
  if (body.reasons !== undefined) {
    const list = String(body.reasons).split('\n').map((r) => r.replace(/\s+/g, ' ').trim().slice(0, 60)).filter((r) => r && r !== OTHER && r !== OWN);
    db.setSetting('disc_reasons', JSON.stringify([...new Set(list)].slice(0, 20)));
  }
  return discountSettings();
}

/** Настройки для портала («Настройки» → «💸 Скидки») */
export const discountSettingsView = () => ({ ...discountSettings(), own: OWN });

/* ------------------------------------------------------------- Расчёт */

export const KINDS = ['percent', 'amount', 'price'];

/** База (цена по прайсу) и скидка → { final, off, percent } */
export function computeDiscount(base, kind, value) {
  const b = Math.round(Number(base) || 0);
  const v = Number(value);
  if (!(b > 0)) throw new DiscountError('no_base_price');
  // Своя цена — хоть 0 ฿ (бесплатно своим, решение владельца 11.12); процент — до 100
  if (!KINDS.includes(kind) || !Number.isFinite(v) || v < 0 || (v === 0 && kind !== 'price')) throw new DiscountError('bad_discount');
  let final;
  if (kind === 'percent') {
    if (v > 100) throw new DiscountError('bad_discount');
    final = Math.round(b * (1 - v / 100));
  } else if (kind === 'amount') final = Math.round(b - v);
  else final = Math.round(v);
  if (final < 0 || final >= b) throw new DiscountError('not_a_discount');
  return { final, off: b - final, percent: Math.round(((b - final) / b) * 1000) / 10 };
}

export const canApprove = (staff) => roleOf(staff) === 'owner' || can(staff, 'access.admin');

// Скидка брони (без договора): doc_id = −номер операции — договоров с таким id нет
const opOf = (r) => (r && r.doc_id < 0 ? -r.doc_id : null);

const view = (r) => (r ? {
  id: r.id, docId: r.doc_id > 0 ? r.doc_id : null, opId: opOf(r), number: r.number, plate: r.plate, model: r.model, client: r.client,
  base: r.base_total, kind: r.kind, value: r.value, final: r.final_total, off: r.base_total - r.final_total, percent: r.percent,
  reason: r.reason, comment: r.comment, status: r.status, by: r.by_name || r.by_email, byEmail: r.by_email, at: r.at,
  decidedBy: r.decided_by, decidedAt: r.decided_at, decidedVia: r.decided_via,
  // «Вне прайса»: open — ждёт владельца или админа; ok — проверено; charge — попросили доплату
  review: r.review || null, reviewBy: r.review_by, reviewAt: r.review_at, reviewNote: r.review_note,
  charge: r.review === 'charge' ? { thb: r.charge_thb, task: r.charge_task, doneAt: r.charge_done_at, paid: r.charge_paid, by: r.charge_by } : null
} : null);

export const activeDiscount = (docId) => (Number(docId) > 0 ? view(q.active.get(Number(docId))) : null);

/** Договор удалили — его скидки уходят из отчёта */
export const dropDocDiscounts = (docId) => { q.dropDoc.run(Number(docId) || 0); };

/**
 * Скидка договора после сохранения: input — { base, kind, value, reason, comment } или null.
 * Та же скидка — статус и отметку «Вне прайса» не меняем; новая — заново (см. ruleFor).
 * Возвращает скидку (view) или null.
 */
export function syncContractDiscount(doc, contract, input, staff) {
  const current = q.active.get(doc.id);
  if (!input) {
    if (current) q.deactivate.run(doc.id);
    return null;
  }
  const reason = String(input.reason || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const comment = String(input.comment || '').replace(/\s+/g, ' ').trim().slice(0, 200) || null;
  if (!reason) throw new DiscountError('reason_required');
  if (reason === OTHER && !comment) throw new DiscountError('comment_required');
  const { final, percent } = computeDiscount(input.base, input.kind, input.value);
  if (current && current.base_total === Math.round(input.base) && current.kind === input.kind && Number(current.value) === Number(input.value)
    && current.reason === reason && (current.comment || null) === comment && current.status !== 'rejected') return view(current);
  q.deactivate.run(doc.id);
  const { status, review } = ruleFor(staff, percent, reason);
  const at = new Date().toISOString();
  const id = Number(q.insert.run(doc.id, doc.number, contract.plate || '', contract.model || '', contract.renter?.name || '', Math.round(input.base), input.kind, Number(input.value),
    final, percent, reason, comment, status, staff?.email || null, staff?.name || staff?.email || null, at, review).lastInsertRowid);
  const row = q.byId.get(id);
  console.log(`Discount ${percent}% on ${doc.number} by ${staff?.email} — ${status}${review ? ' · off price' : ''}`);
  return view(row);
}

/**
 * Что будет со скидкой: агент вне офиса сверх своего порога — ждёт одобрения (комиссия от неё зависит);
 * остальные — сразу. «Вне прайса» (видят владелец и админ): больше порога или «Свои»;
 * свои скидки владельца и админа туда не идут
 */
function ruleFor(staff, percent, reason, s = discountSettings()) {
  if (isExternal(staff)) return { status: percent > limitOf(staff, s) ? 'pending' : 'approved', review: null };
  const offPrice = !canApprove(staff) && (percent > s.approvePct || isOwnReason(reason));
  return { status: 'approved', review: offPrice ? 'open' : null };
}

/** Сколько % сотрудник даёт без одобрения: агент вне офиса — свой порог (не больше общего) */
const limitOf = (staff, s = discountSettings()) => (isExternal(staff) ? Math.min(s.agentPct, s.approvePct) : s.approvePct);

/**
 * Скидка брони: { opId, plate, model, client, base, final, reason, comment }.
 * Агент сверх своего порога — на одобрение владельцу или админу (бронь при этом уже стоит).
 * Возвращает скидку (view) или null (цена не ниже прайса)
 */
export function recordBookingDiscount(input, staff) {
  const reason = String(input.reason || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const comment = String(input.comment || '').replace(/\s+/g, ' ').trim().slice(0, 200) || null;
  if (!(Number(input.base) > 0) || !(Number(input.final) >= 0) || !(Number(input.final) < Number(input.base))) return null;
  if (!reason) throw new DiscountError('reason_required');
  if (reason === OTHER && !comment) throw new DiscountError('comment_required');
  const { final, percent } = computeDiscount(input.base, 'price', input.final);
  const rule = ruleFor(staff, percent, reason);
  const status = rule.status;
  // Перенос из Автопроката: цена уже согласована, но владелец и админ видят её в «Вне прайса» всегда
  const review = input.review === 'open' ? 'open' : rule.review;
  const opId = Number(input.opId) || 0;
  const id = Number(q.insert.run(-opId, `Бронь #${opId}`, input.plate || '', input.model || '', input.client || '', Math.round(input.base), 'price', final,
    final, percent, reason, comment, status, staff?.email || null, staff?.name || staff?.email || null, new Date().toISOString(), review).lastInsertRowid);
  const row = q.byId.get(id);
  console.log(`Discount ${percent}% on booking #${opId} by ${staff?.email} — ${status}${review ? ' · off price' : ''}`);
  return view(row);
}

/** Бронь отменили — её скидка уходит из отчёта */
export const dropBookingDiscount = (opId) => { if (Number(opId) > 0) q.dropDoc.run(-Number(opId)); };

/* ------------------------------------------------------------- Решение */

const onDecided = [];
/** Что сделать после решения: договор (documents.js) и бронь (operations.js) — отклонили, цена по прайсу */
export const setDecisionHandler = (fn) => { onDecided.push(fn); };

/** Скидка агента: одобрить или отклонить (владелец или админ, только в портале) */
export async function decideDiscount(id, approve, who, via) {
  const r = q.byId.get(Number(id) || 0);
  if (!r || !r.active) throw new DiscountError('unknown_discount');
  if (r.status !== 'pending') throw new DiscountError('already_decided');
  const status = approve ? 'approved' : 'rejected';
  if (!q.decide.run(status, who, new Date().toISOString(), via, r.id, 'pending').changes) throw new DiscountError('already_decided');
  const fresh = q.byId.get(r.id);
  console.log(`Discount #${r.id} (${r.number}) ${status} by ${who} via ${via}`);
  for (const fn of onDecided) await Promise.resolve().then(() => fn(view(fresh))).catch((err) => console.error('Discount decision handler failed:', err.message));
  return view(fresh);
}

/* ------------------------------------------------------- «Вне прайса» */

const thbText = (n) => `${new Intl.NumberFormat('ru-RU').format(Number(n) || 0)} ฿`;
const where = (r) => (opOf(r) ? r.number : `Договор ${r.number}`);

/**
 * Владелец или админ разобрал скидку «Вне прайса»: ok — проверено; charge — взять доплату thb ฿:
 * тому, кто дал скидку, — внутренняя заявка (лично, не в группы); закроется сама при «Приходе» по договору или технике
 */
export async function reviewDiscount(id, action, staff, input = {}) {
  if (!canApprove(staff)) throw new DiscountError('owner_or_admin_only');
  const r = q.byId.get(Number(id) || 0);
  if (!r || !r.active || r.status === 'rejected') throw new DiscountError('unknown_discount');
  if (r.review !== 'open') throw new DiscountError('already_reviewed');
  const note = String(input.note || '').replace(/\s+/g, ' ').trim().slice(0, 300) || null;
  const who = staff.name || staff.email;
  const at = new Date().toISOString();
  if (action === 'ok') {
    q.review.run('ok', who, at, note, null, r.id);
    console.log(`Discount #${r.id} (${r.number}) off price checked by ${staff.email}`);
    return view(q.byId.get(r.id));
  }
  if (action !== 'charge') throw new DiscountError('bad_action');
  const thb = Math.round(Number(String(input.thb ?? '').replace(/[\s,]/g, '')));
  if (!Number.isFinite(thb) || thb <= 0 || thb > 1e7) throw new DiscountError('bad_amount');
  if (!q.review.run('charge', who, at, note, thb, r.id).changes) throw new DiscountError('already_reviewed');
  const body = {
    title: `💰 Взять доплату ${thbText(thb)} — ${where(r)}${r.plate ? ` #${r.plate}` : ''}`,
    details: [`Скидка «Вне прайса»: по прайсу ${thbText(r.base_total)} → ${thbText(r.final_total)} (−${r.percent} %, ${r.reason}).`,
      r.client ? `Клиент: ${r.client}.` : '', note ? `Комментарий: ${note}` : '',
      'Когда возьмёте — внесите через «＋ Операция»: «Приход» на этот договор или технику, или доплатой при «Возврате». Заявка закроется сама.'].filter(Boolean).join('\n'),
    assigneeEmail: r.by_email || '', priority: 'high'
  };
  let task = null;
  try {
    task = await createTask(staff, body, { quiet: true });
  } catch (err) {
    // Сотрудника, который дал скидку, уже нет в «Доступах» — заявка без исполнителя
    if (!(err instanceof TaskError) || err.code !== 'bad_assignee') throw err;
    task = await createTask(staff, { ...body, assigneeEmail: '' }, { quiet: true });
  }
  q.chargeTask.run(task.id, r.id);
  console.log(`Discount #${r.id} (${r.number}) off price: charge ${thb} THB asked by ${staff.email} → T-${task.id}`);
  return view(q.byId.get(r.id));
}

/**
 * «Приход» из «＋ Операция»: если по этому договору (или технике) попросили доплату — она внесена,
 * заявка закрывается. Возвращает закрытые доплаты
 */
export async function settleCharges({ contractId, plate, thb, at }, staff) {
  const after = at || new Date().toISOString();
  const open = q.charges.all().filter((r) => r.review_at <= after
    && ((contractId && r.doc_id === Number(contractId)) || (!contractId && plate && r.plate === plate)));
  const out = [];
  for (const r of open) {
    if (!q.chargeDone.run(after, Math.round(Number(thb) || 0), staff?.name || staff?.email || null, r.id).changes) continue;
    out.push(view(q.byId.get(r.id)));
    console.log(`Discount #${r.id} (${r.number}): charge paid ${thb} THB by ${staff?.email}`);
    if (r.charge_task) {
      await finishTask(r.charge_task, staff, `доплата внесена: ${thbText(thb)}`)
        .catch((err) => console.error(`Discount #${r.id}: task T-${r.charge_task} not closed:`, err.code || err.message));
    }
  }
  return out;
}

/**
 * Строки ⚠ и «Обзора» — только для владельца и админа: «Вне прайса» и скидки агентов, ждущие
 * одобрения (▲, отдел продаж). По нажатию — договор или «Финансы» → «Скидки»
 */
export function discountProblems(lang = 'en') {
  const tx = dashboardTranslator(lang);
  const target = (r) => (r.doc_id > 0 ? { tab: 'docs', doc: r.doc_id } : { tab: 'finance', q: 'disc' });
  const what = (r) => `${r.number}${r.plate ? ` #${r.plate}` : ''}`;
  const money = (r) => tx.t('offPrice.money', { base: thbText(r.base_total), final: thbText(r.final_total), pct: r.percent });
  return [
    ...q.pending.all().map((r) => ({
      category: 'sales', group: 'discounts', code: 'disc_pending', level: 'warning', target: target(r),
      title: tx.t('discPending.title', { what: what(r) }),
      detail: `${money(r)} · ${r.reason}${r.comment ? ` — «${r.comment}»` : ''} · ${r.by_name || r.by_email || '—'}`
    })),
    ...q.offPrice.all().map((r) => ({
      category: 'sales', group: 'discounts', code: 'off_price', level: 'warning', target: target(r),
      title: tx.t('offPrice.title', { what: what(r) }),
      detail: `${money(r)} · ${r.reason}${r.comment ? ` — «${r.comment}»` : ''} · ${r.by_name || r.by_email || '—'}`
    }))
  ];
}

/* ------------------------------------------------------------ Маршруты */

const call = async (fn) => {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof DiscountError) throw new HttpError(400, err.code);
    throw err;
  }
};

/** Сделки со скидками за период, итоги по причинам и сотрудникам; ждут одобрения; «Вне прайса» */
export async function discountsReport(staff, req, res, url) {
  if (!can(staff, 'finance.view') && !canApprove(staff)) throw new HttpError(403, 'no_section_access');
  const to = String(url.searchParams.get('to') || '');
  const from = String(url.searchParams.get('from') || '');
  const a = /^\d{4}-\d{2}-\d{2}$/.test(from) ? new Date(Date.parse(`${from}T00:00:00+07:00`)).toISOString() : '0000';
  const b = /^\d{4}-\d{2}-\d{2}$/.test(to) ? new Date(Date.parse(`${to}T00:00:00+07:00`) + 86400000).toISOString() : '9999';
  const list = q.between.all(a, b).map(view);
  const given = list.filter((x) => x.status === 'approved');
  const group = (key) => {
    const m = new Map();
    for (const x of given) {
      const k = x[key] || '—';
      const g = m.get(k) || { name: k, count: 0, off: 0 };
      g.count++;
      g.off += x.off;
      m.set(k, g);
    }
    return [...m.values()].sort((x, y) => y.off - x.off);
  };
  const boss = canApprove(staff);
  const s = discountSettings();
  sendJson(res, 200, {
    list, canApprove: boss, settings: { approvePct: s.approvePct, agentPct: s.agentPct },
    totals: { count: given.length, off: given.reduce((sum, x) => sum + x.off, 0), base: given.reduce((sum, x) => sum + x.base, 0) },
    byReason: group('reason'), byStaff: group('by'),
    pending: q.pending.all().map(view),
    // «Вне прайса» и попрошенные доплаты — только владельцу и админу (за всё время, пока не разобраны)
    offPrice: boss ? q.offPrice.all().map(view) : [],
    charges: boss ? q.charges.all().map(view) : [],
    // Предоплата брони ниже правил компании — тоже только владельцу и админу
    prepay: boss ? prepayReviewList() : []
  });
}

export async function discountsDecide(staff, req, res) {
  if (!canApprove(staff)) throw new HttpError(403, 'owner_or_admin_only');
  const { id, approve } = await readJson(req);
  sendJson(res, 200, { discount: await call(() => decideDiscount(id, Boolean(approve), staff.name || staff.email, 'portal')) });
}

/** «Вне прайса»: ✅ Ок или 💰 Взять доплату (владелец или админ) */
export async function discountsReview(staff, req, res) {
  if (!canApprove(staff)) throw new HttpError(403, 'owner_or_admin_only');
  const { id, action, thb, note } = await readJson(req);
  sendJson(res, 200, { discount: await call(() => reviewDiscount(id, action, staff, { thb, note })) });
}

export async function discountsSettingsRoute(staff, req, res) {
  if (!can(staff, 'access.admin')) throw new HttpError(403, 'admin_only');
  const body = await readJson(req);
  await call(() => saveDiscountSettings(body));
  sendJson(res, 200, { settings: discountSettingsView() });
}
