/**
 * ============================================================================
 * Запрос выплаты комиссии агентом (решения владельца 13.12)
 * ============================================================================
 * Агент в своём кабинете жмёт «Запросить выплату», когда у него есть начисленное (аренда
 * закончилась) или ожидаемое (бронь или аренда ещё идёт — это аванс). Решения владельца и
 * админа не нужно:
 *   - финансисту (роль «Финансист»; нет такого — владельцу и админу) — задача с расшифровкой;
 *   - владельцу и админу — только уведомление (⚠ в портале, телефон, Telegram).
 * Финансист закрывает запрос в «Финансах» → «🤝 Выплаты агентам»:
 *   - «💸 Перевёл» — сумма, способ, фото чека: выплата в кабинете + расход «Комиссия агентам»;
 *   - «🤝 Зачёл из наличных агента» — если у агента на руках наших батов не меньше суммы;
 *   - «⏳ После окончания аренды» — только аванс: запрос ждёт и в день окончания аренды
 *     снова становится задачей финансиста.
 * Долг (выплатили авансом больше, чем начислилось) вычитается из выплаты сам.
 *
 *   POST /api/staff/agent/payout/request { amount?, payoutTo?, note? }  — агент (свой кабинет)
 *   POST /api/staff/agent/payout/cancel  { id }                         — агент отменяет свой запрос
 *   GET  /api/staff/agent/payout/requests                              — список для «Финансов»
 *   POST /api/staff/agent/payout/close   { id, how, amount?, method?, note?, photo? }
 *
 * «Маркетинг» → окно агента → «💰 Комиссия и выплаты» (решение владельца 22.12): сделки агента с
 * комиссией и кнопка «💸 Выплатить» у каждой. Пока аренда идёт — выплата авансом по этой сделке,
 * после окончания — обычная выплата за неё. Откуда деньги: перевод / наличные из кассы офиса /
 * наличные владельца (из своих — касса и наличные сотрудника не уменьшаются) / из наличных у агента.
 * Расход «🤝 Комиссия агентам» сам попадает в «Финансы», агенту — сообщение.
 *   GET  /api/staff/agent/money?sourceId=  — сделки, плитки, выплаты, открытый запрос, телефоны
 *   POST /api/staff/agent/payout/deal  { sourceId, key, amount?, how, method?, date?, note?, photo? }
 * ============================================================================
 */

import * as db from './db.js';
import { config } from './config.js';
import { HttpError, sendJson, readJson } from './http.js';
import { can, roleOf } from './roles.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { sourceById, setPayoutTo } from './marketing.js';
import { requestRentals } from './crm.js';
import { allStaff, agentsOfSource } from './access.js';
import { todayIso } from './dates.js';
import { createTask, finishTask, TaskError } from './internalRequests.js';
import { dashboardTranslator } from './dashboardTexts.js';
import { expectedOf, settleAdvances, payoutPicture, availableOf, allocate, payoutRequestView, balanceOf } from './agentMoney.js';
import { agentCash, agentText, notifyAgent } from './agent.js';
import { addExpense } from './operations.js';

const round = (n) => Math.round(Number(n) || 0);
const clean = (value, max) => String(value ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ').trim().slice(0, max);
const baht = (n) => `${new Intl.NumberFormat('en-US').format(round(n))} ฿`;
const dm = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}` : '?');
const amountOf = (v) => round(String(v ?? '').replace(/[\s,]/g, ''));
const parse = (text) => {
  try { return JSON.parse(text || '[]') || []; } catch { return []; }
};

const q = {
  insert: db.raw.prepare(`INSERT INTO agent_payout_requests (source_id, staff_email, staff_name, amount, accrued, advance, lines, payout_to, note, state, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`),
  one: db.raw.prepare('SELECT * FROM agent_payout_requests WHERE id = ?'),
  open: db.raw.prepare("SELECT * FROM agent_payout_requests WHERE state IN ('open', 'wait') ORDER BY id"),
  recent: db.raw.prepare("SELECT * FROM agent_payout_requests WHERE state NOT IN ('open', 'wait') AND created_at >= ? ORDER BY id DESC LIMIT 30"),
  openOf: db.raw.prepare("SELECT * FROM agent_payout_requests WHERE source_id = ? AND state IN ('open', 'wait') ORDER BY id DESC LIMIT 1"),
  task: db.raw.prepare('UPDATE agent_payout_requests SET task_id = ? WHERE id = ?'),
  wait: db.raw.prepare("UPDATE agent_payout_requests SET state = 'wait', wait_until = ?, done_by = ?, done_note = ? WHERE id = ? AND state = 'open'"),
  reopen: db.raw.prepare("UPDATE agent_payout_requests SET state = 'open', task_id = NULL WHERE id = ? AND state = 'wait'"),
  due: db.raw.prepare("SELECT * FROM agent_payout_requests WHERE state = 'wait' AND wait_until <= ?"),
  done: db.raw.prepare(`UPDATE agent_payout_requests SET state = ?, done_how = ?, done_amount = ?, done_method = ?, done_note = ?, payout_id = ?, done_by = ?, done_at = ?
    WHERE id = ? AND state IN ('open', 'wait')`),
  addPayout: db.raw.prepare(`INSERT INTO agent_payouts (source_id, amount, paid_on, method, note, by_email, by_name, created_at, advance, advance_key, request_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  payoutExpense: db.raw.prepare('UPDATE agent_payouts SET expense_id = ? WHERE id = ?')
};

export class PayoutError extends Error {
  constructor(code, status = 400) { super(code); this.code = code; this.status = status; }
}

/** Кто закрывает запросы: финансист, «Финансы: меняет», владелец и админ */
export const canClosePayouts = (staff) => roleOf(staff) === 'finance' || can(staff, 'finance.edit') || isOwnerOrAdmin(staff);

/** Финансист для задачи: активный сотрудник с ролью «Финансист» (нет — задача без исполнителя) */
const financier = () => allStaff().find((s) => s.roleId === 'finance' && s.email && s.active !== false && s.workStatus !== 'fired') || null;

/** Картина выплат источника сейчас: ожидается, начислено, долг, авансы (закрывает отжившие авансы) */
async function pictureOf(s) {
  const rentals = await requestRentals();
  const expected = expectedOf(s, rentals);
  settleAdvances(s, expected);
  return payoutPicture(s, expected, s.canAdvance !== false);
}

/** Строка аренды для задачи и списка: «ADV 350 #1234 10.12–19.12» */
export const whatOf = (x) => [x.model || '', (x.plates || []).length ? `#${x.plates.join(', #')}` : '', `${dm(x.from)}–${dm(x.to)}`].filter(Boolean).join(' ');

/** Что выплатить: «аванс по аренде ADV 181 (до 10.01)» / «начислено» — коротко, для уведомлений */
function shortWhat(lines, lang = 'ru') {
  const adv = lines.filter((l) => l.kind === 'advance');
  const acc = lines.find((l) => l.kind === 'accrued');
  const T = {
    ru: { acc: 'начислено {a}', adv: 'аванс по аренде {w} (до {to})', advN: 'аванс по {n} арендам' },
    en: { acc: 'accrued {a}', adv: 'advance for the rental {w} (until {to})', advN: 'advance for {n} rentals' },
    th: { acc: 'ค้างจ่าย {a}', adv: 'เงินล่วงหน้าการเช่า {w} (ถึง {to})', advN: 'เงินล่วงหน้า {n} รายการ' }
  }[lang] || {};
  const parts = [];
  if (acc) parts.push(T.acc.replace('{a}', baht(acc.amount)));
  if (adv.length === 1) parts.push(T.adv.replace('{w}', `${adv[0].model || ''}${adv[0].plates?.length ? ` ${adv[0].plates[0]}` : ''}`.trim()).replace('{to}', dm(adv[0].to)));
  else if (adv.length > 1) parts.push(T.advN.replace('{n}', adv.length));
  return parts.join(' + ');
}

/** Задача финансисту: агент, сумма, из чего складывается, что заплатил клиент, наличные и долг агента, куда переводить */
function taskBody(r, s, agent, lines) {
  const cash = agent ? agentCash(agent) : null;
  const hand = cash ? Object.entries(cash.onHand).map(([c, v]) => (c === 'THB' ? baht(v) : `${v} ${c}`)).join(' + ') || baht(0) : '—';
  const debt = lines.find((l) => l.kind === 'debt');
  const acc = lines.find((l) => l.kind === 'accrued');
  const details = [
    `Агент: ${r.staff_name || r.staff_email} (${s.name}).`,
    `Сумма: ${baht(r.amount)} — начислено ${baht(acc?.amount || 0)}, аванс ${baht(r.advance)}${debt ? `, минус долг ${baht(-debt.amount)}` : ''}.`,
    ...lines.filter((l) => l.kind === 'advance').map((l) => `• ${whatOf(l)}: аренда ${baht(l.rent)}, клиент заплатил ${baht(l.paid)}, комиссия ${baht(l.commission)}, сейчас ${baht(l.amount)} (аванс до ${dm(l.to)})`),
    `Наличных у агента: ${hand}.`,
    `Куда переводить: ${r.payout_to || 'не указано — спросите агента'}.`,
    r.note ? `Комментарий агента: «${r.note}»` : '',
    'Закрыть: «Финансы» → «🤝 Выплаты агентам» — «Перевёл», «Зачёл из наличных агента» или (аванс) «После окончания аренды».'
  ];
  return {
    title: `🤝 Выплата агенту ${r.staff_name || r.staff_email}: ${baht(r.amount)}`,
    details: details.filter(Boolean).join('\n'),
    priority: 'normal'
  };
}

/** Задача финансисту (нет финансиста — без исполнителя: её видят владелец и админ) */
async function taskFor(r, s, agent, lines) {
  const body = taskBody(r, s, agent, lines);
  const fin = financier();
  const portal = { email: '', name: 'Портал' };
  let task;
  try {
    task = await createTask(portal, { ...body, assigneeEmail: fin?.email || '' }, { quiet: false });
  } catch (err) {
    if (!(err instanceof TaskError) || err.code !== 'bad_assignee') throw err;
    task = await createTask(portal, { ...body, assigneeEmail: '' }, { quiet: false });
  }
  q.task.run(task.id, r.id);
  return task;
}

/** Владельцу и админу — уведомление (телефон и Telegram), решения не нужно */
async function tellBosses(r, lines, kind = 'asked') {
  const [{ candidates }, { sendMessage, telegramEnabled }, { pushToBosses }, { escapeHtml }] = await Promise.all([
    import('./dailyReports.js'), import('./telegram/api.js'), import('./push.js'), import('./format.js')
  ]);
  const TXT = {
    asked: { ru: '🤝 Агент {name} запросил выплату {amount} — {what}. Задача у финансиста.', en: '🤝 Agent {name} asked for a payout {amount} — {what}. Task for the accountant.', th: '🤝 ตัวแทน {name} ขอรับเงิน {amount} — {what} งานของฝ่ายบัญชี' },
    paid: { ru: '💸 Агенту {name} выплачено {amount} ({how}).', en: '💸 Agent {name} was paid {amount} ({how}).', th: '💸 จ่ายตัวแทน {name} แล้ว {amount} ({how})' }
  }[kind];
  const how = { transfer: { ru: 'перевод', en: 'transfer', th: 'โอน' }, cash: { ru: 'из наличных агента', en: 'from the agent’s cash', th: 'จากเงินสดตัวแทน' },
    till: { ru: 'наличными из кассы', en: 'in cash from the till', th: 'เงินสดจากสำนักงาน' },
    owner: { ru: 'наличными владельца', en: 'owner’s own cash', th: 'เงินสดของเจ้าของ' } }[r.done_how] || {};
  const make = (lang) => TXT[lang].replace('{name}', r.staff_name || r.staff_email).replace('{amount}', baht(r.done_amount || r.amount))
    .replace('{what}', shortWhat(lines, lang)).replace('{how}', how[lang] || '');
  await pushToBosses((lang) => ({ title: make(lang).slice(0, 60), body: make(lang), tag: `agentpay:${r.id}`, url: '/?open=finance:agentpay' }))
    .catch((err) => console.error('Agent payout push failed:', err.message));
  if (!telegramEnabled) return;
  const url = config.staff?.url ? `${config.staff.url}/#finance` : null;
  const markup = url ? { reply_markup: { inline_keyboard: [[{ text: '💰 Финансы', url }]] } } : {};
  for (const person of candidates().filter((c) => c.telegramId)) {
    await sendMessage(person.telegramId, escapeHtml(make('ru')), { disable_web_page_preview: true, ...markup })
      .catch((err) => console.error(`Agent payout: Telegram to ${person.role} failed:`, err.message));
  }
}

const agentOfRequest = (r) => agentsOfSource(r.source_id).find((a) => a.email === r.staff_email) || agentsOfSource(r.source_id)[0] || null;

/** Агент запросил выплату (свой кабинет): сумма не больше доступной, по умолчанию — вся */
export async function requestPayout(staff, body = {}) {
  const s = staff?.sourceId ? sourceById(staff.sourceId) : null;
  if (!s) throw new PayoutError('no_cabinet', 403);
  const pic = await pictureOf(s);
  if (pic.open) throw new PayoutError('payout_open', 409);
  const available = availableOf(pic);
  const amount = body.amount === undefined || body.amount === '' ? available : amountOf(body.amount);
  if (!(amount > 0)) throw new PayoutError('bad_amount');
  if (amount > available) throw new PayoutError('above_available');
  const lines = allocate(pic, amount);
  if (!lines) throw new PayoutError('above_available');
  const payoutTo = clean(body.payoutTo, 300);
  if (payoutTo && payoutTo !== (s.payoutTo || '')) setPayoutTo(s.id, payoutTo);
  const accrued = lines.filter((l) => l.kind === 'accrued').reduce((sum, l) => sum + l.amount, 0);
  const advance = lines.filter((l) => l.kind === 'advance').reduce((sum, l) => sum + l.amount, 0);
  const at = new Date().toISOString();
  const id = Number(q.insert.run(s.id, staff.email, staff.name || staff.email, amount, accrued, advance, JSON.stringify(lines),
    payoutTo || s.payoutTo || null, clean(body.note, 300) || null, at).lastInsertRowid);
  const r = q.one.get(id);
  console.log(`Agent payout request #${id}: ${amount} THB (accrued ${accrued}, advance ${advance}) by ${staff.email}, source #${s.id}`);
  await taskFor(r, s, staff, lines).catch((err) => console.error(`Agent payout request #${id}: task failed:`, err.message));
  tellBosses(r, lines).catch((err) => console.error('Agent payout notice failed:', err.message));
  notifyAgent(staff, (lang) => ({ text: agentText(lang, 'asked', { amount: baht(amount) }), subject: agentText(lang, 'subjectAsked', { amount: baht(amount) }) }))
    .catch((err) => console.error('Agent payout ack failed:', err.message));
  return view(q.one.get(id));
}

/** Агент передумал: отменить свой открытый запрос (задача финансиста закрывается) */
export async function cancelPayout(staff, id) {
  const r = q.one.get(Number(id) || 0);
  if (!r || r.source_id !== staff?.sourceId) throw new PayoutError('not_found', 404);
  if (!['open', 'wait'].includes(r.state)) throw new PayoutError('already_closed');
  q.done.run('cancelled', 'cancel', 0, null, null, null, staff.name || staff.email, new Date().toISOString(), r.id);
  if (r.task_id) await finishTask(r.task_id, staff, 'Агент отменил запрос выплаты').catch(() => {});
  console.log(`Agent payout request #${r.id} cancelled by ${staff.email}`);
  return view(q.one.get(r.id));
}

/** Фото чека: data:image/jpeg;base64,… → Buffer (не больше 6 МБ) */
function photoOf(data) {
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(data || ''));
  if (!m) return null;
  const buf = Buffer.from(m[1], 'base64');
  return buf.length > 0 && buf.length <= 6 * 1024 * 1024 && buf[0] === 0xff && buf[1] === 0xd8 ? buf : null;
}

/**
 * Финансист закрыл запрос:
 *   how = 'transfer' — перевёл (сумма ≤ запрошенной, способ, фото чека);
 *   how = 'cash'     — зачёл из наличных агента (наличных батов на руках ≥ суммы);
 *   how = 'later'    — аванс после окончания аренды (только если в запросе нет начисленного)
 */
export async function closePayout(staff, body = {}) {
  if (!canClosePayouts(staff)) throw new PayoutError('read_only', 403);
  const r = q.one.get(Number(body.id) || 0);
  if (!r) throw new PayoutError('not_found', 404);
  if (!['open', 'wait'].includes(r.state)) throw new PayoutError('already_closed');
  const s = sourceById(r.source_id);
  if (!s) throw new PayoutError('unknown_source', 404);
  const agent = agentOfRequest(r);
  const asked = parse(r.lines);
  // Старый вид «перевёл + способ: наличные» = выдал из кассы
  const how = body.how === 'transfer' && body.method === 'cash' ? 'till' : String(body.how || '');
  const who = staff.name || staff.email;
  const at = new Date().toISOString();

  if (how === 'later') {
    if (asked.some((l) => l.kind === 'accrued') || !asked.some((l) => l.kind === 'advance')) throw new PayoutError('later_only_advance');
    const until = asked.filter((l) => l.kind === 'advance').map((l) => l.to).filter(Boolean).sort().pop() || todayIso();
    if (!q.wait.run(until, who, clean(body.note, 300) || null, r.id).changes) throw new PayoutError('already_closed');
    if (r.task_id) await finishTask(r.task_id, staff, `Аванс — после окончания аренды (${dm(until)})`).catch(() => {});
    console.log(`Agent payout request #${r.id}: wait until ${until} (by ${staff.email})`);
    if (agent) {
      notifyAgent(agent, (lang) => ({ text: agentText(lang, 'paidLater', { amount: baht(r.amount), date: dm(until) }),
        subject: agentText(lang, 'subjectLater', { amount: baht(r.amount), date: dm(until) }) })).catch(() => {});
    }
    return view(q.one.get(r.id));
  }
  // transfer — перевели; till — выдали наличными из кассы; cash — зачли из наличных, что у агента на руках
  if (!['transfer', 'till', 'cash'].includes(how)) throw new PayoutError('bad_how');

  // Сумма: по умолчанию запрошенная; меньше — можно (перевели часть), больше — нельзя
  const amount = body.amount === undefined || body.amount === '' ? r.amount : amountOf(body.amount);
  if (!(amount > 0)) throw new PayoutError('bad_amount');
  if (amount > r.amount) throw new PayoutError('above_request');
  // Из чего складывается — по картине сейчас (за это время аренда могла закончиться и начислиться)
  const pic = await pictureOf(s);
  if (amount > availableOf(pic)) throw new PayoutError('above_available');
  const lines = allocate(pic, amount);
  if (!lines) throw new PayoutError('above_available');
  const method = how === 'cash' ? 'kept_cash' : how === 'till' ? 'cash' : (['transfer', 'card'].includes(body.method) ? body.method : 'transfer');
  if (how === 'cash') {
    const hand = agent ? Math.max(0, agentCash(agent).onHand.THB || 0) : 0;
    if (hand < amount) throw new PayoutError('not_enough_cash');
  }
  const receipt = photoOf(body.photo);
  const note = clean(body.note, 300) || null;
  const anyAdvance = lines.some((l) => l.kind === 'advance');

  // Выплаты в кабинет агента: начисленное — обычной, аванс — по каждой аренде, долг — минусом
  let firstId = null;
  db.raw.exec('BEGIN');
  try {
    for (const l of lines) {
      const isAdv = l.kind === 'advance';
      const text = isAdv ? `аванс: ${whatOf(l)}` : l.kind === 'debt' ? 'в счёт долга' : null;
      const id = Number(q.addPayout.run(s.id, l.amount, todayIso(), method, [text, note].filter(Boolean).join(' · ') || null, staff.email, who, at,
        isAdv ? 1 : 0, isAdv ? l.key : null, r.id).lastInsertRowid);
      firstId = firstId || id;
    }
    if (!q.done.run('done', how, amount, method, note, firstId, who, at, r.id).changes) throw new PayoutError('already_closed');
    db.raw.exec('COMMIT');
  } catch (err) {
    db.raw.exec('ROLLBACK');
    throw err;
  }
  // Расход в «Финансах»: «Комиссия агентам» (наличными агента — из его рук, из кассы — наличными того,
  // кто выдал, иначе — переводом)
  try {
    await addExpense({
      amount, currency: 'THB', category: 'agents', method: how === 'cash' ? 'cash' : method === 'kept_cash' ? 'transfer' : method,
      vendor: r.staff_name || r.staff_email,
      note: [`Agent commission${anyAdvance ? ' (advance)' : ''} — ${s.name}`, how === 'cash' ? 'from agent cash' : how === 'till' ? 'cash from the till' : null, note].filter(Boolean).join(' · ')
    }, how === 'cash' && agent ? { email: agent.email, name: agent.name || agent.email } : staff, receipt);
  } catch (err) {
    console.error(`Agent payout request #${r.id}: expense not recorded:`, err.message);
  }
  const doneText = { cash: 'Зачтено из наличных агента', till: 'Выдано наличными из кассы', transfer: 'Переведено' }[how];
  if (r.task_id) await finishTask(r.task_id, staff, `${doneText}: ${baht(amount)}`).catch(() => {});
  console.log(`Agent payout request #${r.id}: ${how} ${amount} THB by ${staff.email}`);
  const done = q.one.get(r.id);
  if (agent) {
    notifyAgent(agent, (lang) => ({
      text: agentText(lang, 'paidDone', { amount: baht(amount), how: agentText(lang, { cash: 'howCash', till: 'howTill', transfer: 'howTransfer' }[how]) }),
      subject: agentText(lang, 'subjectPaid', { amount: baht(amount) })
    })).catch(() => {});
  }
  tellBosses(done, lines, 'paid').catch((err) => console.error('Agent payout notice failed:', err.message));
  return view(done);
}

/** Аванс «после окончания аренды»: в день окончания запрос снова открыт и снова задача финансисту */
export async function reopenDuePayouts(today = todayIso()) {
  let n = 0;
  for (const r of q.due.all(today)) {
    if (!q.reopen.run(r.id).changes) continue;
    const s = sourceById(r.source_id);
    if (!s) continue;
    await taskFor(q.one.get(r.id), s, agentOfRequest(r), parse(r.lines)).catch((err) => console.error(`Agent payout #${r.id}: task failed:`, err.message));
    console.log(`Agent payout request #${r.id}: rental ended — open again for the accountant`);
    n += 1;
  }
  return n;
}

const view = payoutRequestView;

/** Список для «Финансов»: открытые (с наличными агента) и закрытые за 30 дней */
export function payoutRequestsList() {
  const since = new Date(Date.now() - 30 * 86400000).toISOString();
  const open = q.open.all().map((r) => {
    const agent = agentOfRequest(r);
    const cash = agent ? agentCash(agent) : null;
    return { ...view(r), source: sourceById(r.source_id)?.name || '', cashThb: Math.max(0, cash?.onHand.THB || 0), canLater: !parse(r.lines).some((l) => l.kind === 'accrued') };
  });
  return { open, recent: q.recent.all(since).map((r) => ({ ...view(r), source: sourceById(r.source_id)?.name || '' })) };
}

/** Строки ⚠ для владельца и админа: агент запросил выплату — задача у финансиста (уведомление, решения не нужно) */
export function payoutProblems(lang = 'en') {
  const tx = dashboardTranslator(lang);
  return q.open.all().map((r) => ({
    category: 'marketing', group: 'agents', code: 'agent_payout', level: 'warning', target: { tab: 'finance', q: 'agentpay' },
    title: tx.t('agentPay.title', { name: r.staff_name || r.staff_email, amount: baht(r.amount) }),
    detail: r.state === 'wait' ? tx.t('agentPay.wait', { date: dm(r.wait_until) }) : tx.t('agentPay.detail', { what: shortWhat(parse(r.lines), lang === 'ru' || lang === 'th' ? lang : 'en') })
  }));
}

/* ------------------------------------------- «Маркетинг»: деньги агента по сделкам */

const HOWS = ['transfer', 'till', 'owner', 'cash'];
const isIsoDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(v));
const platesOf = (text) => String(text || '').split(/[,\s]+/).filter(Boolean);

/** Агент источника (вне офиса — первым): ему сообщения и его наличные */
const agentOfSource = (sourceId) => {
  const list = agentsOfSource(sourceId).filter((a) => a.email && a.workStatus !== 'fired');
  return list.find((a) => a.active) || list[0] || null;
};

/**
 * Сделки агента с комиссией: идущие (бронь или аренда ещё не закончилась — выплата авансом) и
 * начисленные (аренда закончилась). Выплачено по сделке — выплаты с её ключом; старые выплаты без
 * сделки (форма «Записать выплату», запросы агента) закрывают начисленные по порядку окончания
 */
async function dealsOf(s) {
  const rentals = await requestRentals();
  const expected = expectedOf(s, rentals);
  settleAdvances(s, expected);
  const pic = payoutPicture(s, expected, true);
  const b = balanceOf(s.id);
  const keyed = new Map();
  for (const p of b.payouts) if (p.advance_key) keyed.set(p.advance_key, (keyed.get(p.advance_key) || 0) + p.amount);
  let loose = b.payouts.filter((p) => !p.advance && !p.advance_key).reduce((sum, p) => sum + p.amount, 0);
  const accrued = [...b.accruals].sort((x, y) => String(x.date_to || '').localeCompare(String(y.date_to || '')) || String(x.accrued_at).localeCompare(String(y.accrued_at)));
  const done = accrued.map((a) => {
    let paid = (keyed.get(a.key) || 0) + (a.op_id ? keyed.get(`op:${a.op_id}`) || 0 : 0);
    const take = Math.max(0, Math.min(loose, a.amount - paid));
    loose -= take;
    paid += take;
    const due = Math.max(0, round(a.amount - paid));
    return {
      key: a.key, kind: 'accrued', requestId: a.request_id || null, model: a.model || '', plates: platesOf(a.plates), from: a.date_from, to: a.date_to,
      rent: round(a.sum), clientPaid: null, commission: round(a.amount), paid: round(paid), due, state: due <= 0 ? 'paid' : paid > 0 ? 'part' : 'accrued'
    };
  });
  const going = pic.items.map((x) => ({
    key: x.key, kind: x.kind, requestId: x.requestId || null, model: x.model, plates: x.plates, from: x.from, to: x.to,
    rent: x.rent, clientPaid: x.paid, commission: x.commission, paid: x.advancePaid, due: x.available, state: x.advancePaid > 0 ? 'advance' : 'going'
  }));
  // Сначала идущие (ближайшее окончание выше), потом начисленные — свежие выше
  return { pic, b, deals: [...going, ...done.reverse()] };
}

const METHOD_HOW = { kept_cash: 'cash', cash: 'till', transfer: 'transfer', card: 'transfer' };

/** Окно агента в «Маркетинге»: плитки, сделки, выплаты, открытый запрос, телефоны агентов */
export async function agentMoneyView(staff, sourceId) {
  const s = sourceById(Number(sourceId) || 0);
  if (!s) throw new PayoutError('unknown_source', 404);
  const { pic, b, deals } = await dealsOf(s);
  const agent = agentOfSource(s.id);
  const cash = agent ? agentCash(agent) : null;
  const open = q.openOf.get(s.id);
  const ownerCash = new Set(b.payouts.filter((p) => p.expense_id).map((p) => p.expense_id));
  const ownerFlags = ownerCash.size
    ? new Set(db.raw.prepare(`SELECT id FROM expenses WHERE owner_money = 1 AND id IN (${[...ownerCash].map(() => '?').join(',')})`).all(...ownerCash).map((r) => r.id))
    : new Set();
  return {
    source: { id: s.id, name: s.name, kind: s.kind, percent: s.costType === 'commission' ? Number(s.costValue) || 0 : 0, payoutTo: s.payoutTo || '' },
    tiles: { expected: pic.expected, expectedLeft: expectedLeftOf(pic), accrued: b.accrued, paid: b.paid, due: pic.accruedDue, debt: pic.debt, advanceOut: b.advanceOut },
    deals,
    payouts: b.payouts.slice(0, 100).map((p) => ({
      id: p.id, date: p.paid_on, amount: round(p.amount), note: p.note || '', by: p.by_name || p.by_email || '', advance: Boolean(p.advance), key: p.advance_key || null,
      how: ownerFlags.has(p.expense_id) ? 'owner' : METHOD_HOW[p.method] || null, method: p.method || '', withExpense: Boolean(p.expense_id), expenseId: p.expense_id || null
    })),
    open: open ? { ...view(open) } : null,
    agents: agentsOfSource(s.id).filter((a) => a.workStatus !== 'fired').flatMap((a) => [
      { id: a.id, name: a.name || a.email, whatsapp: a.whatsapp || '', telegramId: a.telegramId || '' },
      ...a.logins.filter((x) => x.active).map((x) => ({ id: a.id, name: x.name, whatsapp: x.whatsapp, telegramId: '' }))
    ]),
    cashThb: Math.max(0, cash?.onHand.THB || 0),
    canPay: canClosePayouts(staff),
    canDelete: isOwnerOrAdmin(staff)
  };
}

/** Коротко для списка источников: к выплате, ожидается, долг (по каждому источнику-агенту) */
/** «Ещё ожидается»: комиссия идущих броней и аренд минус уже выплаченные по ним авансы */
const expectedLeftOf = (pic) => round(pic.items.reduce((sum, x) => sum + Math.max(0, x.commission - (x.advancePaid || 0)), 0));

export async function agentMoneySummary(sources) {
  const out = {};
  const agents = sources.filter((s) => s.kind === 'agent');
  if (!agents.length) return out;
  const rentals = await requestRentals();
  for (const row of agents) {
    // Строка отчёта «Маркетинга» — не весь источник: процент и тип комиссии берём из реестра
    const s = sourceById(row.id) || row;
    try {
      const expected = expectedOf(s, rentals);
      const pic = payoutPicture(s, expected, true);
      out[s.id] = {
        due: pic.accruedDue, expected: pic.expected, expectedLeft: expectedLeftOf(pic), debt: pic.debt,
        paid: pic.paid, advance: pic.advanceOut,
        phones: agentsOfSource(s.id).filter((a) => a.workStatus !== 'fired').flatMap((a) => a.phones),
        plates: [...new Set([...pic.items.flatMap((x) => x.plates), ...balanceOf(s.id).accruals.flatMap((a) => platesOf(a.plates))])].slice(0, 60),
        requests: [...new Set([...pic.items.map((x) => x.requestId), ...balanceOf(s.id).accruals.map((a) => a.request_id)].filter(Boolean))].slice(0, 60)
      };
    } catch (err) {
      console.error(`Marketing: agent money of source #${s.id} failed:`, err.message);
    }
  }
  return out;
}

/**
 * «💸 Выплатить» по сделке: how = transfer (перевод/карта) · till (наличные из кассы офиса) ·
 * owner (наличные владельца, из своих) · cash (из наличных у агента). Идущая сделка — аванс,
 * начисленная — обычная выплата за неё. Сумма — не больше остатка комиссии по сделке.
 * Открытый запрос агента закрывается этой выплатой (чтобы финансист не выплатил второй раз)
 */
export async function payByDeal(staff, body = {}) {
  if (!canClosePayouts(staff)) throw new PayoutError('read_only', 403);
  const s = sourceById(Number(body.sourceId) || 0);
  if (!s) throw new PayoutError('unknown_source', 404);
  const { deals } = await dealsOf(s);
  const deal = deals.find((d) => d.key === String(body.key || ''));
  if (!deal) throw new PayoutError('unknown_deal', 404);
  const how = String(body.how || '');
  if (!HOWS.includes(how)) throw new PayoutError('bad_how');
  const amount = body.amount === undefined || body.amount === '' ? deal.due : amountOf(body.amount);
  if (!(amount > 0)) throw new PayoutError('bad_amount');
  if (amount > deal.due) throw new PayoutError('above_due');
  const agent = agentOfSource(s.id);
  if (how === 'cash') {
    const hand = agent ? Math.max(0, agentCash(agent).onHand.THB || 0) : 0;
    if (hand < amount) throw new PayoutError('not_enough_cash');
  }
  const date = isIsoDate(body.date) && body.date <= todayIso() ? body.date : todayIso();
  const method = how === 'cash' ? 'kept_cash' : how === 'transfer' ? (body.method === 'card' ? 'card' : 'transfer') : 'cash';
  const isAdv = deal.kind !== 'accrued';
  const what = whatOf(deal);
  const note = clean(body.note, 300) || null;
  const who = staff.name || staff.email;
  const at = new Date().toISOString();
  const howRu = { transfer: method === 'card' ? 'картой' : 'переводом', till: 'наличными из кассы', owner: 'наличными владельца', cash: 'из наличных агента' }[how];
  const open = q.openOf.get(s.id);

  let payoutId = null;
  db.raw.exec('BEGIN');
  try {
    payoutId = Number(q.addPayout.run(s.id, amount, date, method, [`${isAdv ? 'аванс' : 'комиссия'}: ${what} · ${howRu}`, note].filter(Boolean).join(' · '),
      staff.email, who, at, isAdv ? 1 : 0, deal.key, open ? open.id : null).lastInsertRowid);
    if (open) q.done.run('done', 'deal', amount, method, `Выплачено по сделке в «Маркетинге»: ${what}`, payoutId, who, at, open.id);
    db.raw.exec('COMMIT');
  } catch (err) {
    db.raw.exec('ROLLBACK');
    throw err;
  }
  // Расход «Комиссия агентам»: из наличных агента — из его рук; из кассы — наличными того, кто выдал;
  // наличные владельца — «из средств владельца» (касса не уменьшается); иначе — переводом
  try {
    const exp = await addExpense({
      amount, currency: 'THB', category: 'agents', method: how === 'transfer' ? method : 'cash', ownerMoney: how === 'owner', date,
      vendor: agent?.name || s.name,
      note: [`Agent commission${isAdv ? ' (advance)' : ''} — ${s.name} · ${what}`, how === 'cash' ? 'from agent cash' : how === 'till' ? 'cash from the till' : null, note].filter(Boolean).join(' · ')
    }, how === 'cash' && agent ? { email: agent.email, name: agent.name || agent.email } : staff, photoOf(body.photo));
    if (exp?.id) q.payoutExpense.run(exp.id, payoutId);
  } catch (err) {
    console.error(`Agent deal payout #${payoutId}: expense not recorded:`, err.message);
  }
  if (open?.task_id) await finishTask(open.task_id, staff, `Выплачено по сделке в «Маркетинге»: ${baht(amount)} (${howRu})`).catch(() => {});
  console.log(`Agent deal payout #${payoutId}: ${amount} THB (${how}${isAdv ? ', advance' : ''}) to source #${s.id}, deal ${deal.key}, by ${staff.email}`);
  if (agent) {
    notifyAgent(agent, (lang) => ({
      text: agentText(lang, 'paidFor', {
        amount: baht(amount), what: `${what}`,
        how: agentText(lang, { cash: 'howCash', till: 'howTill', transfer: 'howTransfer', owner: 'howOwner' }[how])
      }),
      subject: agentText(lang, 'subjectPaid', { amount: baht(amount) })
    })).catch((err) => console.error('Agent deal payout notice failed:', err.message));
  }
  tellBosses({ id: `deal${payoutId}`, staff_name: agent?.name || s.name, done_amount: amount, done_how: how, amount }, [], 'paid')
    .catch((err) => console.error('Agent payout notice failed:', err.message));
  return agentMoneyView(staff, s.id);
}

/* ------------------------------------------------------------------ Маршруты */

const call = async (fn) => {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof PayoutError) throw new HttpError(err.status, err.code);
    throw err;
  }
};

export async function payoutRequestRoute(staff, req, res) {
  const body = await readJson(req);
  sendJson(res, 200, { request: await call(() => requestPayout(staff, body)) });
}

export async function payoutCancelRoute(staff, req, res) {
  const { id } = await readJson(req);
  sendJson(res, 200, { request: await call(() => cancelPayout(staff, id)) });
}

export async function payoutCloseRoute(staff, req, res) {
  const body = await readJson(req, 8 * 1024 * 1024);
  sendJson(res, 200, { request: await call(() => closePayout(staff, body)) });
}

export async function agentMoneyRoute(staff, req, res, url) {
  if (!can(staff, 'marketing.view') && !canClosePayouts(staff)) throw new HttpError(403, 'read_only');
  sendJson(res, 200, await call(() => agentMoneyView(staff, url.searchParams.get('sourceId'))));
}

export async function payDealRoute(staff, req, res) {
  const body = await readJson(req, 8 * 1024 * 1024);
  sendJson(res, 200, await call(() => payByDeal(staff, body)));
}

export async function payoutListRoute(staff, req, res) {
  if (!canClosePayouts(staff) && !can(staff, 'finance.view')) throw new HttpError(403, 'read_only');
  sendJson(res, 200, { ...payoutRequestsList(), canClose: canClosePayouts(staff) });
}

/** Раз в час: авансы «после окончания аренды», у которых аренда закончилась, — снова финансисту */
export function startAgentPayouts() {
  const run = () => reopenDuePayouts().catch((err) => console.error('Agent payouts reopen failed:', err.message));
  setTimeout(run, 3 * 60 * 1000).unref();
  setInterval(run, 60 * 60 * 1000).unref();
}
