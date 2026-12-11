/**
 * ============================================================================
 * «💳 Предоплата ниже правил» — список владельцу и админу
 * ============================================================================
 * Бронь, где взяли меньше последней ступени предоплаты (или ничего, когда по правилам нужна),
 * или любая уступка «Проблемному» клиенту. Бронь уже стоит — ничего не держим.
 *   Менеджер — state = open: «✅ Ок» или «💳 Взять предоплату».
 *   Агент вне офиса — state = ask (ждёт решения): «✅ Одобрить» или «💳 Взять предоплату».
 * «Взять предоплату» — тому, кто оформил бронь, внутренняя заявка (лично, не в группы).
 * Отменили бронь — запись снимается. Видят только владелец и админ: ⚠, «Обзор», «Финансы» → «Скидки».
 *
 *   POST /api/staff/prepay/review { id, action: 'ok' | 'take', thb?, note? } — владелец или админ
 * ============================================================================
 */
import * as db from './db.js';
import { HttpError, sendJson, readJson } from './http.js';
import { isExternal } from './roles.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { createTask, TaskError } from './internalRequests.js';
import { dashboardTranslator } from './dashboardTexts.js';

const q = {
  insert: db.raw.prepare(`INSERT INTO prepay_reviews (op_id, at, by_email, by_name, agent, plate, model, client, date_from, date_to, total, season, level,
    standard, floor, paid, reason, comment, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  byId: db.raw.prepare('SELECT * FROM prepay_reviews WHERE id = ?'),
  open: db.raw.prepare("SELECT * FROM prepay_reviews WHERE state IN ('open', 'ask') ORDER BY id"),
  byOp: db.raw.prepare('SELECT * FROM prepay_reviews WHERE op_id = ? ORDER BY id DESC LIMIT 1'),
  drop: db.raw.prepare("UPDATE prepay_reviews SET state = 'dropped' WHERE op_id = ? AND state IN ('open', 'ask')"),
  review: db.raw.prepare("UPDATE prepay_reviews SET state = ?, review_by = ?, review_at = ?, review_note = ?, take_thb = ? WHERE id = ? AND state IN ('open', 'ask')"),
  task: db.raw.prepare('UPDATE prepay_reviews SET take_task = ? WHERE id = ?'),
  between: db.raw.prepare("SELECT * FROM prepay_reviews WHERE state != 'dropped' AND at >= ? AND at < ? ORDER BY id")
};

export class PrepayReviewError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

const thbText = (n) => `${new Intl.NumberFormat('ru-RU').format(Number(n) || 0)} ฿`;
const dm = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}` : '');

const view = (r) => (r ? {
  id: r.id, opId: r.op_id, at: r.at, by: r.by_name || r.by_email, byEmail: r.by_email, agent: Boolean(r.agent),
  plate: r.plate, model: r.model, client: r.client, from: r.date_from, to: r.date_to, total: r.total,
  season: r.season, level: r.level, standard: r.standard, floor: r.floor, paid: r.paid, reason: r.reason, comment: r.comment,
  state: r.state, reviewBy: r.review_by, reviewAt: r.review_at, reviewNote: r.review_note, takeThb: r.take_thb, takeTask: r.take_task
} : null);

/** Записать бронь с предоплатой ниже правил (после брони; ошибки бронь не отменяют) */
export function recordPrepayReview(input, staff) {
  const at = new Date().toISOString();
  const { lastInsertRowid } = q.insert.run(Number(input.opId), at, staff?.email || null, staff?.name || null, isExternal(staff) ? 1 : 0,
    input.plate || null, input.model || null, input.client || null, input.from || null, input.to || null, Math.round(Number(input.total) || 0),
    input.season || null, input.level || null, Math.round(Number(input.standard) || 0), Math.round(Number(input.floor) || 0),
    Math.round(Number(input.paid) || 0), input.reason || null, input.comment || null, isExternal(staff) ? 'ask' : 'open');
  console.log(`Prepay review #${lastInsertRowid}: booking #${input.opId} ${input.paid} < ${input.standard} THB by ${staff?.email}`);
  return view(q.byId.get(Number(lastInsertRowid)));
}

/** Бронь отменили — запись больше не ждёт решения */
export const dropPrepayReview = (opId) => { if (Number(opId) > 0) q.drop.run(Number(opId)); };
/** Последняя запись по брони (карточка операции) */
export const prepayReviewOf = (opId) => view(q.byOp.get(Number(opId) || 0));
/** Ждут решения: «Финансы» → «Скидки» */
export const prepayReviewList = () => q.open.all().map(view);
/** Сколько броней с предоплатой ниже правил за период (отчёт Продажника) */
export const prepayReviewsBetween = (fromIso, toIso) => q.between.all(fromIso, toIso).map(view);

/** Владелец или админ: ok — проверено (агенту — одобрено); take — взять предоплату thb ฿ */
export async function reviewPrepay(id, action, staff, input = {}) {
  if (!isOwnerOrAdmin(staff)) throw new PrepayReviewError('owner_or_admin_only');
  const r = q.byId.get(Number(id) || 0);
  if (!r || r.state === 'dropped') throw new PrepayReviewError('unknown_review');
  if (!['open', 'ask'].includes(r.state)) throw new PrepayReviewError('already_reviewed');
  const note = String(input.note || '').replace(/\s+/g, ' ').trim().slice(0, 300) || null;
  const who = staff.name || staff.email;
  const at = new Date().toISOString();
  if (action === 'ok') {
    if (!q.review.run('ok', who, at, note, null, r.id).changes) throw new PrepayReviewError('already_reviewed');
    console.log(`Prepay review #${r.id} (booking #${r.op_id}) ok by ${staff.email}`);
    return view(q.byId.get(r.id));
  }
  if (action !== 'take') throw new PrepayReviewError('bad_action');
  const thb = Math.round(Number(String(input.thb ?? '').replace(/[\s,]/g, '')));
  if (!Number.isFinite(thb) || thb <= 0 || thb > 1e7) throw new PrepayReviewError('bad_amount');
  if (!q.review.run('take', who, at, note, thb, r.id).changes) throw new PrepayReviewError('already_reviewed');
  const body = {
    title: `💳 Взять предоплату ${thbText(thb)} — бронь #${r.op_id}${r.plate ? ` #${r.plate}` : ''}`,
    details: [`Предоплата по правилам ${thbText(r.standard)}, взяли ${thbText(r.paid)}${r.reason ? ` (причина: ${r.reason}${r.comment ? ` — «${r.comment}»` : ''})` : ''}.`,
      r.client ? `Клиент: ${r.client}, ${dm(r.date_from)}–${dm(r.date_to)}.` : '', note ? `Комментарий: ${note}` : '',
      'Когда возьмёте — внесите через «＋ Операция» → «Приход» на эту технику и закройте заявку.'].filter(Boolean).join('\n'),
    assigneeEmail: r.by_email || '', priority: 'high'
  };
  let task;
  try {
    task = await createTask(staff, body, { quiet: true });
  } catch (err) {
    if (!(err instanceof TaskError) || err.code !== 'bad_assignee') throw err;
    task = await createTask(staff, { ...body, assigneeEmail: '' }, { quiet: true });
  }
  q.task.run(task.id, r.id);
  console.log(`Prepay review #${r.id} (booking #${r.op_id}): take ${thb} THB asked by ${staff.email} → T-${task.id}`);
  return view(q.byId.get(r.id));
}

/** Строки ⚠ и «Обзора» — только владельцу и админу (отдел продаж) */
export function prepayProblems(lang = 'en') {
  const tx = dashboardTranslator(lang);
  return q.open.all().map((r) => ({
    category: 'sales', group: 'discounts', code: r.state === 'ask' ? 'prepay_ask' : 'prepay_low', level: 'warning', target: { tab: 'finance', q: 'disc' },
    title: tx.t(r.state === 'ask' ? 'prepayAsk.title' : 'prepayLow.title', { what: `#${r.op_id}${r.plate ? ` #${r.plate}` : ''}` }),
    detail: `${tx.t('prepayLow.money', { standard: thbText(r.standard), paid: thbText(r.paid) })} · ${dm(r.date_from)}–${dm(r.date_to)}${r.reason ? ` · ${r.reason}` : ''}${r.comment ? ` — «${r.comment}»` : ''} · ${r.by_name || r.by_email || '—'}`
  }));
}

/** POST /api/staff/prepay/review { id, action, thb?, note? } */
export async function prepayReviewRoute(staff, req, res) {
  if (!isOwnerOrAdmin(staff)) throw new HttpError(403, 'owner_or_admin_only');
  const { id, action, thb, note } = await readJson(req);
  try {
    sendJson(res, 200, { review: await reviewPrepay(id, action, staff, { thb, note }) });
  } catch (err) {
    if (err instanceof PrepayReviewError) throw new HttpError(400, err.code);
    throw err;
  }
}
