/**
 * ============================================================================
 * Кабинет агента (и партнёра: отеля, компании)
 * ============================================================================
 * Кабинет есть у сотрудника, которого админ в «Доступах» привязал к источнику из
 * «Маркетинга» (код, ссылки, % комиссии). Роль при этом любая: «Агент» (только
 * кабинет) или, например, «Менеджер» — тогда у него и вкладки менеджера, и
 * кабинет (один человек совмещает обе роли). В кабинете:
 *   - свои ссылки (сайт, Telegram, WhatsApp) и QR-коды, переходы по ним;
 *   - свои заявки: имя клиента, последние 4 цифры телефона, что и на какие даты,
 *     путь заявки «новая → взята → бронь → аренда»;
 *   - комиссию: % от суммы аренды без залога. Аренда относится к заявке, если
 *     началась в течение 60 дней после неё (как в «Маркетинге»). Начисляется,
 *     когда аренда закончилась, — и запоминается (потом не пересчитывается);
 *   - выплаты (записывают админ и владелец) и остаток к выплате;
 *   - цены для клиентов (только просмотр);
 *   - форму «＋ Заявка» — заявка уходит в рабочие группы с пометкой агента.
 * Агенту приходят уведомления (Telegram, иначе письмо): заявку взяли,
 * начислена комиссия, записана выплата. Язык — тот, что агент выбрал в портале.
 *
 *   GET  /api/staff/agent?source=&lang=   — кабинет (source — просмотр админом)
 *   POST /api/staff/agent/request         — заявка от агента
 *   POST /api/staff/agent/payout          — записать выплату («Маркетинг: меняет»)
 *   POST /api/staff/agent/payout/delete   — убрать ошибочную выплату
 * ============================================================================
 */

import { nowIso } from './util.js';
import * as db from './db.js';
import { config } from './config.js';
import { HttpError, sendJson, readJson, rateLimiter } from './http.js';
import { can, isExternal, roleOf } from './roles.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { sourceById, sourceLinks, allSources, agentCodes, creditedSource } from './marketing.js';
import { requestRentals } from './crm.js';
import { agentsOfSource, allStaff, staffById, staffByEmail } from './access.js';
import { publishRequest, addTakenListener } from './staff.js';
import { getFleet, plateKey } from './fleet.js';
import { priceActive, priceView, listSeasons } from './price.js';
import { TIER_LABELS } from './pricing.js';
import { telegramEnabled, sendMessage } from './telegram/api.js';
import { mailEnabled, sendMail } from './mail.js';
import { escapeHtml, VEHICLE_TYPES } from './format.js';
import { todayIso } from './dates.js';
import { tail9, ownClientTails, isOwnClient } from './agentClients.js';
import { percentOf, ownPriceShare, ownShareFor, rentalCommission, balanceOf, expectedOf, settleAdvances, payoutPicture, availableOf, payoutRequestsOf } from './agentMoney.js';

export { ownClientTails, isOwnClient, ownPriceShare, ownShareFor, rentalCommission };

const DAY_MS = 86400000;
const ACCRUE_EVERY_MS = 60 * 60 * 1000;
const MAX_RENTAL_DAYS = 365;
const requestLimiter = rateLimiter(60 * 60 * 1000, 30);

const q = {
  requests: db.raw.prepare(`SELECT * FROM requests WHERE source_ref IN (SELECT value FROM json_each(?)) AND (kind IS NULL OR kind != 'question') AND merged_into IS NULL
    ORDER BY id DESC LIMIT 500`),
  accruals: db.raw.prepare('SELECT * FROM agent_commissions WHERE source_id = ? ORDER BY date_to DESC, accrued_at DESC'),
  accrue: db.raw.prepare(`INSERT OR IGNORE INTO agent_commissions (key, source_id, request_id, model, plates, date_from, date_to, sum, percent, amount, accrued_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  payouts: db.raw.prepare('SELECT * FROM agent_payouts WHERE source_id = ? ORDER BY paid_on DESC, id DESC'),
  payout: db.raw.prepare('SELECT * FROM agent_payouts WHERE id = ?'),
  addPayout: db.raw.prepare(`INSERT INTO agent_payouts (source_id, amount, paid_on, method, note, by_email, by_name, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
  deletePayout: db.raw.prepare('DELETE FROM agent_payouts WHERE id = ?'),
  visits: db.raw.prepare('SELECT COALESCE(SUM(n), 0) n FROM marketing_visits WHERE code = ? AND day >= ?'),
  // Для Маркетолога: агенты-люди за период
  visitsBetween: db.raw.prepare('SELECT COALESCE(SUM(n), 0) n FROM marketing_visits WHERE code = ? AND day >= ? AND day <= ?'),
  leadsBetween: db.raw.prepare(`SELECT COUNT(*) n FROM requests WHERE source_ref IN (SELECT value FROM json_each(?)) AND (kind IS NULL OR kind != 'question') AND merged_into IS NULL
    AND created_at >= ? AND created_at < ?`),
  accruedBetween: db.raw.prepare('SELECT COALESCE(SUM(amount), 0) n FROM agent_commissions WHERE source_id = ? AND accrued_at >= ? AND accrued_at < ?'),
  lastActive: db.raw.prepare('SELECT MAX(day) d FROM staff_activity WHERE email = ?'),
  accrueOwn: db.raw.prepare('UPDATE agent_commissions SET own_share = ? WHERE key = ?'),
  accrueOp: db.raw.prepare('UPDATE agent_commissions SET op_id = ? WHERE key = ?'),
  lastLogin: db.raw.prepare('SELECT MAX(created_at) at FROM staff_sessions WHERE email = ?')
};

const round = (n) => Math.round(Number(n) || 0);
const phoneTail = (phone) => {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.length >= 4 ? digits.slice(-4) : null;
};
// Вместо имени в истории клиента бывает его номер («Contact: +66…») — это не имя, номер прячем по правилу телефона
const isPhoneLike = (name) => (String(name || '').match(/\d/g) || []).length >= 6;
const nameOf = (...names) => names.find((n) => n && String(n).trim() && !isPhoneLike(n)) || '';

/* --------------------------------------------- Кто внёс заявку и кто отметил аренду */

// Отметки агента по источнику (agentMarks.js); таблицы нет в старой базе тестов — без отметок
function marksOfSource(sourceId) {
  try {
    return db.raw.prepare(`SELECT request_id, ref, kind, how, set_by_email, set_by_name, set_at, request_made FROM agent_marks
      WHERE state = 'set' AND source_id = ? AND request_id IS NOT NULL ORDER BY set_at`).all(sourceId);
  } catch {
    return [];
  }
}

// Отметка «от агента» поставлена автоматически: по имени или телефону в отчёте, ответом в группе, Аналитиком
const BY_REPORT = new Set(['name', 'phone', 'group', 'analyst']);

/**
 * Кто отметил аренду (бронь) за агентом — без имён сотрудников: self — он сам; owner — владелец или админ
 * (и разовая правка по решению владельца — без почты); staff — менеджер или другой сотрудник; report — по отчёту в группе
 */
export function markByOf(mark, agentEmails = new Set()) {
  const email = String(mark?.set_by_email || '').trim().toLowerCase();
  if (mark?.how === 'portal' || (email && agentEmails.has(email))) return 'self';
  if (BY_REPORT.has(mark?.how)) return 'report';
  if (email) {
    // Главный админ из настроек сервера — не в «Доступах», роли у него там нет
    if ((config.staff?.extraEmails || []).includes(email)) return 'owner';
    const st = staffByEmail(email);
    const role = st ? roleOf(st) : '';
    return role === 'owner' || role === 'admin' ? 'owner' : 'staff';
  }
  return mark?.how === 'manual' ? 'owner' : 'report';
}

/**
 * Откуда заявка у агента: self — внёс сам (кабинет, своя бронь); link — клиент пришёл по его ссылке или рекламе;
 * иначе — кто отметил аренду за ним (заявку завела отметка). Полный телефон клиента — только self и link
 */
export function requestOriginOf(r, mark, agentEmails = new Set()) {
  if (mark && mark.request_made) return markByOf(mark, agentEmails);
  return r.channel === 'agent' ? 'self' : 'link';
}
const clean = (value, max) => String(value ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ').trim().slice(0, max);
const isIsoDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(v));

/* ------------------------------------------------- Тексты уведомлений агенту */

const TEXTS = {
  ru: {
    taken: '✅ <b>Заявку #{id} взяли в работу</b> ({client}). Менеджер {name} свяжется с клиентом.',
    accrued: '💰 <b>Начислена комиссия {total}</b>',
    accruedLine: '• {model} {from}–{to}: аренда {sum}, комиссия {amount}',
    payout: '💸 <b>Записана выплата {amount}</b> ({date}). Остаток к выплате: {balance}.',
    subjectTaken: 'Заявка #{id} взята в работу', subjectAccrued: 'Начислена комиссия {total}', subjectPayout: 'Выплата {amount}',
    handover: '💵 <b>Офис принял от вас {amount}</b>{kept}. Сейчас на руках: {hand}, вернуть в офис: {office}.',
    handoverKept: ', комиссию {kept} вы оставили себе', subjectHandover: 'Офис принял {amount}',
    marked: '🤝 <b>Вам записана бронь</b>: {what}, {dates}. Комиссия — после возврата техники, с суммы аренды.',
    unmarked: '🤝 Бронь {what}, {dates} больше не записана на вас.',
    subjectMarked: 'Вам записана бронь {what}', subjectUnmarked: 'Бронь {what} снята с вас',
    asked: '🕓 <b>Запрос выплаты {amount} отправлен</b>. Финансист переведёт или зачтёт из наличных, вам придёт сообщение.',
    paidDone: '💸 <b>Комиссия выплачена: {amount}</b> ({how}).',
    paidLater: '⏳ <b>Аванс {amount} выплатят после окончания аренды</b> — после {date}.',
    howTransfer: 'перевод', howCash: 'из ваших наличных', howTill: 'наличными в офисе', howOwner: 'наличными',
    paidFor: '💸 <b>Выплачена комиссия {amount}</b> за {what} ({how}).',
    fixAdvance: '✏️ <b>Поправка</b>: комиссия {amount} за {what} выплачена авансом {date} — долга нет. После возврата техники аванс закроет начисленную комиссию.',
    subjectFix: 'Комиссия {amount} — аванс, долга нет',
    subjectAsked: 'Запрос выплаты {amount}', subjectPaid: 'Комиссия выплачена: {amount}', subjectLater: 'Аванс {amount} — после {date}',
    link: '👉 Ваш кабинет: {url}'
  },
  en: {
    taken: '✅ <b>Request #{id} was taken</b> ({client}). Manager {name} will contact the client.',
    accrued: '💰 <b>Commission accrued: {total}</b>',
    accruedLine: '• {model} {from}–{to}: rental {sum}, commission {amount}',
    payout: '💸 <b>Payout recorded: {amount}</b> ({date}). Balance to pay: {balance}.',
    subjectTaken: 'Request #{id} was taken', subjectAccrued: 'Commission accrued: {total}', subjectPayout: 'Payout {amount}',
    handover: '💵 <b>The office received {amount} from you</b>{kept}. On hand now: {hand}, to return to the office: {office}.',
    handoverKept: ', you kept your commission {kept}', subjectHandover: 'Office received {amount}',
    marked: '🤝 <b>A booking is now yours</b>: {what}, {dates}. Commission — after the vehicle is returned, from the rent.',
    unmarked: '🤝 The booking {what}, {dates} is no longer yours.',
    subjectMarked: 'Booking {what} is yours', subjectUnmarked: 'Booking {what} removed from you',
    asked: '🕓 <b>Payout request {amount} sent</b>. The accountant will transfer it or offset it from your cash; you will get a message.',
    paidDone: '💸 <b>Commission paid: {amount}</b> ({how}).',
    paidLater: '⏳ <b>The advance {amount} will be paid after the rental ends</b> — after {date}.',
    howTransfer: 'transfer', howCash: 'from your cash', howTill: 'in cash at the office', howOwner: 'in cash',
    paidFor: '💸 <b>Commission paid: {amount}</b> for {what} ({how}).',
    fixAdvance: '✏️ <b>Correction</b>: the commission {amount} for {what} was paid in advance on {date} — you owe nothing. After the vehicle is returned, the advance covers the accrued commission.',
    subjectFix: 'Commission {amount} — advance, no debt',
    subjectAsked: 'Payout request {amount}', subjectPaid: 'Commission paid: {amount}', subjectLater: 'Advance {amount} — after {date}',
    link: '👉 Your cabinet: {url}'
  },
  th: {
    taken: '✅ <b>รับคำขอ #{id} แล้ว</b> ({client}) ผู้จัดการ {name} จะติดต่อลูกค้า',
    accrued: '💰 <b>ได้รับค่าคอมมิชชั่น {total}</b>',
    accruedLine: '• {model} {from}–{to}: ค่าเช่า {sum}, ค่าคอมมิชชั่น {amount}',
    payout: '💸 <b>บันทึกการจ่ายเงิน {amount}</b> ({date}) ยอดคงเหลือ: {balance}',
    subjectTaken: 'รับคำขอ #{id} แล้ว', subjectAccrued: 'ค่าคอมมิชชั่น {total}', subjectPayout: 'จ่ายเงิน {amount}',
    handover: '💵 <b>สำนักงานรับเงิน {amount} จากคุณแล้ว</b>{kept} เงินสดในมือตอนนี้: {hand} ต้องคืนสำนักงาน: {office}',
    handoverKept: ' (คุณเก็บค่าคอมมิชชั่น {kept} ไว้เอง)', subjectHandover: 'สำนักงานรับเงิน {amount}',
    marked: '🤝 <b>บันทึกการจองเป็นของคุณแล้ว</b>: {what}, {dates} ค่าคอมมิชชั่นคิดหลังคืนรถ จากค่าเช่า',
    unmarked: '🤝 การจอง {what}, {dates} ไม่ได้เป็นของคุณแล้ว',
    subjectMarked: 'การจอง {what} เป็นของคุณ', subjectUnmarked: 'ยกเลิกการจอง {what} จากคุณ',
    asked: '🕓 <b>ส่งคำขอรับเงิน {amount} แล้ว</b> ฝ่ายบัญชีจะโอนหรือหักจากเงินสดของคุณ คุณจะได้รับข้อความ',
    paidDone: '💸 <b>จ่ายค่าคอมมิชชั่นแล้ว: {amount}</b> ({how})',
    paidLater: '⏳ <b>เงินล่วงหน้า {amount} จะจ่ายหลังสิ้นสุดการเช่า</b> — หลัง {date}',
    howTransfer: 'โอน', howCash: 'จากเงินสดของคุณ', howTill: 'เงินสดที่สำนักงาน', howOwner: 'เงินสด',
    paidFor: '💸 <b>จ่ายค่าคอมมิชชั่นแล้ว {amount}</b> สำหรับ {what} ({how})',
    fixAdvance: '✏️ <b>แก้ไข</b>: ค่าคอมมิชชั่น {amount} สำหรับ {what} จ่ายล่วงหน้าแล้วเมื่อ {date} — คุณไม่มีหนี้ หลังคืนรถ เงินล่วงหน้าจะหักกับค่าคอมมิชชั่นที่ได้รับ',
    subjectFix: 'ค่าคอมมิชชั่น {amount} — เงินล่วงหน้า ไม่มีหนี้',
    subjectAsked: 'คำขอรับเงิน {amount}', subjectPaid: 'จ่ายค่าคอมมิชชั่นแล้ว: {amount}', subjectLater: 'เงินล่วงหน้า {amount} — หลัง {date}',
    link: '👉 หน้าของคุณ: {url}'
  }
};
const langOf = (email) => {
  const lang = db.getSetting(`agent_lang:${email}`);
  return TEXTS[lang] ? lang : 'en';
};
export const agentText = (lang, key, params = {}) => tx(lang, key, params);
const tx = (lang, key, params = {}) => String(TEXTS[lang]?.[key] ?? TEXTS.en[key]).replace(/\{(\w+)\}/g, (m, k) => (k in params ? params[k] : m));
const baht = (n) => `${new Intl.NumberFormat('en-US').format(round(n))} ฿`;
const dm = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}` : '?');

/** Сообщение всем агентам источника: Telegram, если не дошло — письмо */
async function notifyAgents(sourceId, build) {
  for (const agent of agentsOfSource(sourceId)) await notifyAgent(agent, build);
}

/** Сообщение одному агенту: Telegram, если не дошло — письмо */
export async function notifyAgent(agent, build) {
  const lang = langOf(agent.email);
  const { text, subject } = build(lang);
  const body = `${text}\n\n${tx(lang, 'link', { url: `${config.staff.url}/#cabinet` })}`;
  if (telegramEnabled && agent.telegramId) {
    try {
      await sendMessage(agent.telegramId, body, { disable_web_page_preview: true });
      return;
    } catch (err) {
      console.error(`Agent notice to ${agent.email || agent.name} via Telegram failed (${err.message})`);
    }
  }
  if (!mailEnabled || !agent.email) return;
  const plain = body.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  await sendMail({ to: agent.email, subject, text: plain })
    .catch((err) => console.error(`Agent notice mail to ${agent.email} failed:`, err.message));
}

/** Заявку агента взяли в работу (Telegram-кнопка, «+» в WhatsApp-группе) */
addTakenListener(async (request) => {
  // С рекламы агента — тоже агенту
  const source = request.source_ref ? creditedSource(request.source_ref) : null;
  if (!source) return;
  const client = escapeHtml(request.client_name || '—');
  await notifyAgents(source.id, (lang) => ({
    text: tx(lang, 'taken', { id: request.id, client, name: escapeHtml(request.taken_by_name || '—') }),
    subject: tx(lang, 'subjectTaken', { id: request.id })
  }));
});

/* ----------------------------------------------------- «Своя цена» агента */

/**
 * Условия агента для брони: % комиссии источника и можно ли «Своя цена» (решение владельца 13.12).
 * Своя цена — не ниже прайса; доля компании — прайс × (100 − %), агенту — цена минус доля
 */
export function agentPriceTerms(staff) {
  const s = staff?.sourceId ? sourceById(staff.sourceId) : null;
  if (!s) return { percent: 0, ownPrice: false };
  return { percent: percentOf(s), ownPrice: s.ownPrice !== false };
}

/* ------------------------------------------------------ Начисление комиссии */

let accruing = null;

/**
 * Закончившиеся аренды клиентов агентов → запись комиссии (один раз на аренду).
 * Первый запуск записывает прошлые аренды молча, дальше — с уведомлением агенту.
 */
export function accrueCommissions(now = Date.now()) {
  if (!accruing) accruing = doAccrue(now).finally(() => { accruing = null; });
  return accruing;
}

async function doAccrue(now) {
  // «Своя цена» бывает и у агента с 0 %: его доля — цена выше прайса
  // Реклама агента считается в его комиссию (её заявки — в его списке), отдельно не начисляем
  const sources = allSources().filter((s) => !s.agentSourceId && (percentOf(s) > 0 || s.ownPrice !== false));
  if (!sources.length) return 0;
  const rentals = await requestRentals(now);
  const silent = db.getSetting('agent_commissions_init') !== '1';
  const fresh = new Map();
  for (const s of sources) {
    for (const r of q.requests.all(agentCodes(s.code))) {
      for (const rental of rentals.get(r.id)?.rentals || []) {
        // Комиссия — только с суммы аренды: доставка, топливо, ремонт и другие доп. услуги не в счёт
        if (!rental.ended || rental.rent <= 0) continue;
        const { amount, percent, share } = rentalCommission(rental, percentOf(s));
        if (share === null && !percent) continue;
        const key = `${s.id}|${rental.key}`;
        const info = q.accrue.run(key, s.id, r.id, rental.model, rental.plates.join(', '), rental.from, rental.to, rental.rent, percent, amount, nowIso());
        if (!info.changes) continue;
        if (share !== null) q.accrueOwn.run(share, key);
        if (rental.opId) q.accrueOp.run(rental.opId, key);
        if (!fresh.has(s.id)) fresh.set(s.id, []);
        fresh.get(s.id).push({ ...rental, sum: rental.rent, amount });
      }
    }
    // Авансы по закончившимся арендам — в счёт начисленного; по отменённым броням — в долг
    try { settleAdvances(s, expectedOf(s, rentals)); } catch (err) { console.error(`Agent source #${s.id}: advances not settled:`, err.message); }
  }
  db.setSetting('agent_commissions_init', '1');
  let count = 0;
  for (const [sourceId, list] of fresh) {
    count += list.length;
    const total = list.reduce((sum, x) => sum + x.amount, 0);
    console.log(`Agent source #${sourceId}: commission accrued for ${list.length} rental(s), ${total} THB${silent ? ' (first run, no notice)' : ''}`);
    if (silent) continue;
    await notifyAgents(sourceId, (lang) => ({
      text: [tx(lang, 'accrued', { total: baht(total) }), ...list.slice(0, 10).map((x) => tx(lang, 'accruedLine', {
        model: escapeHtml(x.model || '—'), from: dm(x.from), to: dm(x.to), sum: baht(x.sum), amount: baht(x.amount)
      }))].join('\n'),
      subject: tx(lang, 'subjectAccrued', { total: baht(total) })
    }));
  }
  return count;
}

export function startAgents() {
  const run = () => accrueCommissions().catch((err) => console.error('Agent commissions failed:', err.message));
  setTimeout(run, 2 * 60 * 1000).unref();
  setInterval(run, ACCRUE_EVERY_MS).unref();
}

/* ----------------------------------------------------------------- Кабинет */

/** Какой источник смотрит сотрудник: свой (агент) или выбранный (просмотр админом) */
function cabinetSource(staff, url) {
  const asked = Number(url?.searchParams?.get('source')) || 0;
  if (asked && (can(staff, 'marketing.view') || can(staff, 'access.admin'))) {
    const s = sourceById(asked);
    if (!s) throw new HttpError(404, 'unknown_source');
    return { source: s, preview: true };
  }
  // Кабинет — у любого сотрудника, которого админ привязал к источнику (агент, менеджер-агент)
  if (!staff.sourceId) throw new HttpError(403, 'no_cabinet');
  const s = sourceById(staff.sourceId);
  if (!s) throw new HttpError(404, 'unknown_source');
  return { source: s, preview: false };
}

/** Цены для клиентов: все сезоны, по моделям (без особых цен отдельных машин) */
async function pricesForAgent() {
  if (!priceActive()) return null;
  try {
    const { units, catalog } = await getFleet();
    const view = priceView(units, (model) => catalog.get(model)?.type || null, plateKey);
    const md = todayIso().slice(5);
    const current = listSeasons().find((s) => s.periods.some((p) => (p.from <= p.to ? p.from <= md && md <= p.to : md >= p.from || md <= p.to)));
    return {
      tiers: TIER_LABELS,
      currentSeason: current?.id ?? null,
      seasons: view.seasons.map((s) => ({ id: s.id, name: s.name, color: s.color, periods: s.periods })),
      models: view.models.filter((m) => !m.noUnits && Object.values(m.rates).some(Boolean)).map((m) => ({
        model: m.model, type: m.type,
        rates: Object.fromEntries(Object.entries(m.rates).filter(([, r]) => r).map(([id, r]) => [id, { tiers: r.tiers, deposit: r.deposit }]))
      }))
    };
  } catch (err) {
    console.error('Agent prices failed:', err.message);
    return null;
  }
}

/**
 * Агенты-люди (внештатные, роль «Агент») — для Маркетолога («Совет», цели «заявки от агентов»).
 * За период [from, to) (мс): переходы по их ссылкам, заявки, начисленная комиссия; когда последний
 * раз были в портале (день по Пхукету) и остаток к выплате. Почт и телефонов здесь нет.
 */
export function outsideAgents({ from, to }, now = Date.now()) {
  const fromIso = new Date(from).toISOString();
  const toIso = new Date(to).toISOString();
  const fromDay = new Date(from + 7 * 3600000).toISOString().slice(0, 10);
  const toDay = new Date(Math.max(from, to - 1) + 7 * 3600000).toISOString().slice(0, 10);
  const list = allStaff().filter((a) => a.roleId === 'agent' && a.workStatus === 'active').map((a) => {
    const s = a.sourceId ? sourceById(a.sourceId) : null;
    const email = String(a.email || '').toLowerCase();
    const active = email ? q.lastActive.get(email)?.d || null : null;
    const login = email ? q.lastLogin.get(email)?.at || null : null;
    const loginDay = login ? new Date(Date.parse(login) + 7 * 3600000).toISOString().slice(0, 10) : null;
    const lastSeen = [active, loginDay].filter(Boolean).sort().pop() || null;
    return {
      id: a.id, name: a.name || '', connected: Boolean(email), telegram: Boolean(a.telegramId), lastSeen,
      daysAway: lastSeen ? Math.max(0, Math.round((Date.parse(new Date(now + 7 * 3600000).toISOString().slice(0, 10)) - Date.parse(lastSeen)) / DAY_MS)) : null,
      source: s ? s.name : null,
      visits: s ? q.visitsBetween.get(s.code, fromDay, toDay).n : 0,
      leads: s ? q.leadsBetween.get(agentCodes(s.code), fromIso, toIso).n : 0,
      commission: s ? round(q.accruedBetween.get(s.id, fromIso, toIso).n) : 0,
      balance: s ? balanceOf(s.id).balance : 0
    };
  });
  return { list };
}

/**
 * Блок «Выплата комиссии» в кабинете: ожидается, начислено, долг, сколько можно запросить сейчас,
 * по каким броням и арендам; открытый запрос и последние. Запросить может только сам агент
 */
function payoutView(s, pay, staff, preview) {
  const recent = payoutRequestsOf(s.id);
  return {
    expected: pay.expected, accruedDue: pay.accruedDue, debt: pay.debt, advanceOut: pay.advanceOut,
    available: pay.available, availableIgnoringOpen: availableOf(pay),
    canAdvance: s.canAdvance !== false, payoutTo: s.payoutTo || '',
    canAsk: !preview && Boolean(staff?.sourceId) && staff.sourceId === s.id,
    items: pay.items.map((x) => ({ key: x.key, kind: x.kind, model: x.model, plates: x.plates, from: x.from, to: x.to, rent: x.rent, paid: x.paid,
      commission: x.commission, advancePaid: x.advancePaid, available: x.available })),
    open: recent.find((r) => r.state === 'open' || r.state === 'wait') || null,
    recent: recent.filter((r) => r.state !== 'open' && r.state !== 'wait').slice(0, 3)
  };
}

export async function agentCabinet(staff, req, res, url) {
  sendJson(res, 200, await agentCabinetData(staff, url));
}

/** Данные кабинета агента (вкладка «Кабинет» и рабочее место агента в «Игре») */
export async function agentCabinetData(staff, url) {
  const { source: s, preview } = cabinetSource(staff, url);
  const lang = String(url.searchParams.get('lang') || '');
  if (!preview && TEXTS[lang]) db.setSetting(`agent_lang:${staff.email}`, lang);

  let rentals = new Map();
  let rentalsOk = true;
  try {
    rentals = await requestRentals();
  } catch (err) {
    rentalsOk = false;
    console.error('Agent cabinet rentals failed:', err.message);
  }
  // Ожидается (брони и аренды, что не закончились), авансы по ним, долг
  const expected = expectedOf(s, rentals);
  if (rentalsOk) settleAdvances(s, expected);
  const pay = payoutPicture(s, expected, s.canAdvance !== false);
  const { accruals, payouts, accrued, paid, balance } = balanceOf(s.id);
  const accruedKeys = new Set(accruals.map((a) => a.key));
  const percent = percentOf(s);
  // Начисления, покрытые выплатами (по порядку начисления) — «выплачено»
  const paidKeys = new Set();
  {
    let left = paid;
    for (const a of [...accruals].sort((x, y) => String(x.accrued_at).localeCompare(String(y.accrued_at)))) {
      if (left + 0.5 < a.amount) break;
      left -= a.amount;
      paidKeys.add(a.key);
    }
  }
  const agentEmails = new Set(agentsOfSource(s.id).map((a) => String(a.email || '').toLowerCase()).filter(Boolean));
  const marks = new Map();
  for (const m of marksOfSource(s.id)) marks.set(m.request_id, m);   // по времени — последняя главнее
  let deals = null;
  try {
    deals = await import('./deals.js');
  } catch (err) {
    console.error('Agent cabinet deals failed:', err.message);
  }
  const cardOf = (kind, plates, day) => {
    try {
      return deals ? deals.cardLink(deals.cardFor(kind, plates, day)) : null;
    } catch {
      return null;
    }
  };
  let pending = 0;
  const requests = q.requests.all(agentCodes(s.code)).map((r) => {
    const x = rentals.get(r.id) || { booked: false, bookings: [], rentals: [] };
    const mark = marks.get(r.id) || null;
    const origin = requestOriginOf(r, mark, agentEmails);
    const list = x.rentals.map((rental) => {
      const key = `${s.id}|${rental.key}`;
      const done = accruedKeys.has(key);
      const { amount, share } = rentalCommission(rental, percent);
      if (!done && !rental.ended) pending += amount;
      // Договор бывает с датой раньше дня выдачи: ищем карточку и по дню выдачи
      const card = cardOf('rent', rental.plates, [rental.from, rental.startTs ? todayIso(new Date(rental.startTs)) : null]);
      const issued = card?.start || rental.startTs || null;
      const back = card?.end || rental.returnedAt || null;
      const till = back || (card?.until ? `${card.until}T09:00:00.000Z` : null);
      const days = issued && till ? Math.max(1, Math.round((Date.parse(till) - Date.parse(issued)) / DAY_MS)) : null;
      return {
        model: rental.model, plate: rental.plates?.[0] || null, from: rental.from, to: rental.to, sum: rental.rent,
        // Доставка, шлемы и другие допы: комиссия с них не считается
        extras: Math.max(0, Math.round((rental.sum || 0) - (rental.rent || 0))),
        active: rental.active, ended: rental.ended, accrued: done, paid: done && paidKeys.has(key), commission: amount, ownShare: share,
        deal: card ? { kind: 'rent', num: card.num } : null, bookings: (card?.bookings || []).map((b) => ({ kind: 'booking', num: b.num })),
        issuedAt: issued, returnedAt: back, until: card?.until || rental.to || null, days,
        clientName: rental.clientName || null, clientPhone: rental.clientPhone || null
      };
    });
    // Брони без аренды: номер брони в портале
    const bookings = list.length ? [] : (x.bookings || []).map((b) => {
      const card = cardOf('booking', b.plates, b.from);
      return { num: card?.num ?? null, plate: b.plates?.[0] || null, from: card?.from || b.from, to: card?.to || b.to };
    });
    const stage = list.length ? 'rental' : x.booked ? 'booked' : r.status === 'taken' ? 'taken' : 'new';
    const fromRental = list.find((y) => y.clientName || y.clientPhone) || {};
    const phone = r.client_phone || fromRental.clientPhone || '';
    const name = mark?.request_made ? nameOf(fromRental.clientName, r.client_name) : nameOf(r.client_name, fromRental.clientName);
    const full = origin === 'self' || origin === 'link';
    return {
      id: r.id, createdAt: r.created_at, channel: r.channel, origin, clientName: name || '', phoneTail: phoneTail(phone),
      phone: full && phone ? phone : null,
      vehicleType: r.vehicle_type, model: r.model, dateFrom: r.date_from, dateTo: r.date_to,
      stage, takenBy: r.status === 'taken' ? r.taken_by_name : null,
      mark: mark ? { by: markByOf(mark, agentEmails), at: mark.set_at } : null,
      bookings, rentals: list.map(({ clientName, clientPhone, ...rest }) => rest)   // контакты — уже в заявке, по правилу выше
    };
  });
  const since30 = new Date(Date.now() - 30 * DAY_MS + 7 * 3600000).toISOString().slice(0, 10);
  return {
    preview,
    canPay: preview && can(staff, 'marketing.edit'),
    canRequest: !preview,
    agents: preview ? agentsOfSource(s.id).map((a) => ({ name: a.name, email: a.email, telegram: Boolean(a.telegramId) })) : undefined,
    source: { id: s.id, name: s.name, kind: s.kind, code: s.code, active: s.active },
    links: sourceLinks(s),
    visits: { days30: q.visits.get(s.code, since30).n, total: q.visits.get(s.code, '0000-00-00').n },
    commission: { percent, accrued, paid, balance, pending: round(Math.max(pending, pay.expected)) },
    // Запрос выплаты: начислено к выплате, долг, ожидается, сколько можно запросить сейчас
    payout: payoutView(s, pay, staff, preview),
    accruals: accruals.map((a) => ({ requestId: a.request_id, model: a.model, from: a.date_from, to: a.date_to, sum: a.sum, percent: a.percent, amount: a.amount, at: a.accrued_at,
      ownShare: a.own_share ?? null })),
    payouts: payouts.map((p) => ({ id: p.id, amount: p.amount, date: p.paid_on, method: p.method || '', note: p.note || '', by: p.by_name || p.by_email || '',
      advance: Boolean(p.advance) })),
    requests,
    // Наличные на руках: свои — агенту вне офиса; в просмотре — у каждого агента источника
    cash: preview ? agentsOfSource(s.id).filter(outsideAgent).map(agentCash) : isExternal(staff) ? [agentCash(staff)] : [],
    canAcceptCash: preview && canAcceptAgentCash(staff),
    prices: url.searchParams.get('prices') === '0' ? null : await pricesForAgent()
  };
}

/** POST …/agent/request { name, phone, type, model, from, to, comment } — заявка от агента */
export async function agentRequest(staff, req, res, url) {
  const { source: s, preview } = cabinetSource(staff, url);
  if (preview) throw new HttpError(403, 'preview_only');
  const body = await readJson(req);
  const name = clean(body.name, 80);
  const phone = clean(body.phone, 30);
  const digits = phone.replace(/\D/g, '');
  const type = body.type ? String(body.type) : null;
  const model = clean(body.model, 80) || null;
  const comment = clean(body.comment, 1000);
  if (!name) throw new HttpError(400, 'name_required');
  if (digits.length < 7 || digits.length > 15) throw new HttpError(400, 'invalid_phone');
  if (type && !VEHICLE_TYPES[type]) throw new HttpError(400, 'invalid_type');
  const hasDates = Boolean(body.from || body.to);
  if (hasDates) {
    if (!isIsoDate(body.from) || !isIsoDate(body.to)) throw new HttpError(400, 'invalid_dates');
    if (body.from < todayIso()) throw new HttpError(400, 'date_past');
    const days = Math.round((Date.parse(body.to) - Date.parse(body.from)) / DAY_MS);
    if (days < 1) throw new HttpError(400, 'date_order');
    if (days > MAX_RENTAL_DAYS) throw new HttpError(400, 'too_long');
  }
  if (!type && !model && !hasDates && !comment) throw new HttpError(400, 'message_required');
  if (!requestLimiter.hit(staff.email)) throw new HttpError(429, 'too_many_requests');

  const request = db.createRequest({
    channel: 'agent',
    clientName: name,
    clientPhone: phone,
    vehicleType: type,
    dateFrom: hasDates ? body.from : null,
    dateTo: hasDates ? body.to : null,
    model,
    comment: [`🤝 ${staff.name || staff.email} (${s.name})`, comment].filter(Boolean).join('\n'),
    sourceRef: s.code
  });
  console.log(`Request #${request.id} from agent ${staff.email} (source ${s.code})`);
  await publishRequest(request);
  sendJson(res, 200, { ok: true, id: request.id });
}

/* ------------------------------------------- Агент вне офиса: свои клиенты, бронь */

const qa = {
  openOfSource: db.raw.prepare(`SELECT * FROM requests WHERE source_ref IN (SELECT value FROM json_each(?)) AND status IN ('new', 'taken') AND merged_into IS NULL
    AND (kind IS NULL OR kind != 'question') ORDER BY id DESC LIMIT 200`)
};

/**
 * Бронь агента — к заявке с его меткой (так считается комиссия, как у заявок из кабинета):
 * открытая заявка этого клиента от его источника — она; нет — новая, сразу «взята» агентом.
 * В группы о новой заявке не пишем: туда уходит отчёт о брони. Возвращает { id, made } (made — заявку завели здесь) или null
 * (агент без источника — заявки нет, комиссии тоже)
 */
export function agentBookingRequest(staff, b) {
  const s = staff?.sourceId ? sourceById(staff.sourceId) : null;
  if (!s) return null;
  const t = tail9(b.clientPhone);
  const open = t ? qa.openOfSource.all(agentCodes(s.code)).find((r) => tail9(r.client_phone) === t) : null;
  if (open) {
    if (open.status === 'new') db.takeRequest(open.id, `portal:${staff.email}`, staff.name || staff.email);
    return { id: open.id, made: false };
  }
  const request = db.createRequest({
    channel: 'agent', clientName: clean(b.clientName, 80), clientPhone: clean(b.clientPhone, 30),
    vehicleType: VEHICLE_TYPES[b.vehicleType] ? b.vehicleType : null, model: clean(b.model, 80) || null,
    dateFrom: isIsoDate(b.from) ? b.from : null, dateTo: isIsoDate(b.to) ? b.to : null,
    comment: `🤝 ${staff.name || staff.email} (${s.name}) — бронь из портала`, sourceRef: s.code,
    handover: b.handover || null
  });
  db.takeRequest(request.id, `portal:${staff.email}`, staff.name || staff.email);
  console.log(`Request #${request.id} for booking by agent ${staff.email} (source ${s.code})`);
  return { id: request.id, made: true };
}

/** POST …/agent/payout { sourceId, amount, date, method, note } — только «Маркетинг: меняет» */
export async function agentPayout(staff, req, res) {
  if (!can(staff, 'marketing.edit')) throw new HttpError(403, 'read_only');
  const body = await readJson(req);
  const s = sourceById(body.sourceId);
  if (!s) throw new HttpError(404, 'unknown_source');
  const amount = round(String(body.amount ?? '').replace(/[\s,]/g, ''));
  if (!(amount > 0) || amount > 10000000) throw new HttpError(400, 'bad_amount');
  const date = isIsoDate(body.date) ? body.date : todayIso();
  q.addPayout.run(s.id, amount, date, clean(body.method, 60) || null, clean(body.note, 300) || null, staff.email, staff.name || staff.email, nowIso());
  console.log(`Agent payout ${amount} THB to source #${s.id} by ${staff.email}`);
  const { balance } = balanceOf(s.id);
  notifyAgents(s.id, (lang) => ({
    text: tx(lang, 'payout', { amount: baht(amount), date: dm(date), balance: baht(balance) }),
    subject: tx(lang, 'subjectPayout', { amount: baht(amount) })
  })).catch((err) => console.error('Agent payout notice failed:', err.message));
  sendJson(res, 200, { ok: true });
}

export async function agentPayoutDelete(staff, req, res) {
  if (!can(staff, 'marketing.edit')) throw new HttpError(403, 'read_only');
  const { id } = await readJson(req);
  const row = q.payout.get(Number(id) || 0);
  if (!row) throw new HttpError(404, 'unknown_payout');
  // Выплата по сделке из «Маркетинга» записала расход в «Финансы»: удаляют владелец и админ, расход — вместе с ней
  if (row.expense_id && !isOwnerOrAdmin(staff)) throw new HttpError(403, 'owner_or_admin_only');
  q.deletePayout.run(row.id);
  if (row.expense_id) (await import('./operations.js')).dropExpenseById(row.expense_id, staff);
  // Выплата «оставил из наличных» или «в счёт долга» — сдача кассы снова без неё
  db.raw.prepare('UPDATE agent_cash SET kept = 0, debt = 0, payout_id = NULL WHERE payout_id = ?').run(row.id);
  db.raw.prepare('UPDATE agent_cash SET deleted_at = ?, deleted_by = ? WHERE deleted_at IS NULL AND amount = 0 AND kept = 0').run(nowIso(), staff.name || staff.email);
  console.log(`Agent payout #${row.id} (${row.amount} THB, source #${row.source_id}) deleted by ${staff.email}`);
  sendJson(res, 200, { ok: true });
}

/* ----------------------------------------- Наличные агента вне офиса (на руках) */

const qc = {
  moves: db.raw.prepare('SELECT dir, currency, amount, method FROM cash_moves WHERE deleted_at IS NULL AND by_email = ?'),
  expenses: db.raw.prepare("SELECT currency, amount FROM expenses WHERE deleted_at IS NULL AND method = 'cash' AND COALESCE(owner_money, 0) = 0 AND by_email = ?"),
  list: db.raw.prepare('SELECT * FROM agent_cash WHERE staff_email = ? AND deleted_at IS NULL ORDER BY at DESC, id DESC'),
  one: db.raw.prepare('SELECT * FROM agent_cash WHERE id = ? AND deleted_at IS NULL'),
  add: db.raw.prepare(`INSERT INTO agent_cash (staff_email, staff_name, source_id, at, currency, amount, kept, payout_id, note, by_email, by_name)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  remove: db.raw.prepare('UPDATE agent_cash SET deleted_at = ?, deleted_by = ? WHERE id = ?'),
  setDebt: db.raw.prepare('UPDATE agent_cash SET debt = ? WHERE id = ?'),
  openRequest: db.raw.prepare("SELECT accrued FROM agent_payout_requests WHERE source_id = ? AND state IN ('open', 'wait') ORDER BY id DESC LIMIT 1")
};
const CASH_CURRENCIES = ['THB', 'USD', 'EUR', 'RUB'];
const KEPT_METHOD = 'kept_cash';
const DEBT_METHOD = 'debt_return';

/** Агент вне офиса (роль с «🤝 Агент вне офиса»), активный */
const outsideAgent = (s) => Boolean(s?.email) && s.active !== false && s.workStatus !== 'fired' && isExternal({ role: s.roleId });

/**
 * Наличные агента: что у него на руках по валютам — всё, что он взял наличными у клиентов (касса
 * портала: выдача, бронь, доплаты), минус отданное наличными (залоги, расходы), минус сданное в офис
 * и оставленное себе в счёт комиссии. Комиссию к получению он по умолчанию оставляет себе из батов:
 * keep — сколько оставить, toOffice — сколько вернуть в офис.
 */
export function agentCash(agent) {
  const email = String(agent?.email || '');
  const hand = {};
  const add = (cur, n) => { hand[cur] = (hand[cur] || 0) + n; };
  // Способ не указан (старые записи) — наличные, как в «Финансах»
  for (const m of email ? qc.moves.all(email) : []) if (!m.method || m.method === 'cash') add(m.currency, m.dir === 'in' ? m.amount : -m.amount);
  for (const e of email ? qc.expenses.all(email) : []) add(e.currency, -e.amount);
  const handovers = email ? qc.list.all(email) : [];
  for (const h of handovers) {
    // Часть сданных батов — в счёт долга: из наличных на руках её не вычитаем
    if (h.amount) add(h.currency, -(h.amount - (h.debt || 0)));
    if (h.kept) add('THB', -h.kept);
  }
  const onHand = Object.fromEntries(Object.entries(hand).map(([c, v]) => [c, round(v)]).filter(([, v]) => v));
  const s = agent?.sourceId ? sourceById(agent.sourceId) : null;
  const balance = s ? balanceOf(s.id).balance : 0;
  // Начисленное, которое агент уже попросил перевести, себе из наличных не оставляет
  const asked = s ? (qc.openRequest.get(s.id)?.accrued || 0) : 0;
  const commissionDue = Math.max(0, balance - asked);
  // Долг (аванс больше начисленного) — тоже вернуть в офис
  const debt = Math.max(0, -balance);
  const thb = Math.max(0, onHand.THB || 0);
  const keep = Math.min(commissionDue, thb);
  const toOffice = Object.fromEntries(Object.entries(onHand).map(([c, v]) => [c, c === 'THB' ? thb - keep + debt : Math.max(0, v)]).filter(([, v]) => v > 0));
  return {
    staffId: agent?.id || null, name: agent?.name || agent?.email || '', onHand, commissionDue, debt, keep, toOffice,
    lastHandover: handovers[0]?.at || null,
    handovers: handovers.slice(0, 20).map((h) => ({ id: h.id, at: h.at, currency: h.currency, amount: round(h.amount), kept: h.kept || 0, debt: round(h.debt || 0), note: h.note || '', by: h.by_name || h.by_email || '' }))
  };
}

/** Все агенты вне офиса с наличными (для «Финансов»): у кого что-то на руках или уже сдавали */
export function agentsCash() {
  return allStaff().filter(outsideAgent).map(agentCash).filter((a) => Object.keys(a.onHand).length || a.handovers.length);
}

/** Все агенты вне офиса (и без наличных) — для «💼 Баланса»: наличные у агента и его начисленная комиссия */
export const agentsBalance = () => allStaff().filter(outsideAgent).map(agentCash);

/** Кто принимает деньги от агента: «Финансы: меняет», «Маркетинг: меняет» или админ */
export const canAcceptAgentCash = (staff) => can(staff, 'finance.edit') || can(staff, 'marketing.edit') || can(staff, 'access.admin');

const amountOf = (v) => round(String(v ?? '').replace(/[\s,]/g, ''));

/**
 * POST …/agent/cash/handover { staffId, amount, currency, kept, note } — агент сдал наличные в офис;
 * kept — сколько батов он оставил себе в счёт комиссии (это же выплата комиссии в кабинете)
 */
export async function agentCashHandover(staff, req, res) {
  if (!canAcceptAgentCash(staff)) throw new HttpError(403, 'read_only');
  const body = await readJson(req);
  const agent = staffById(body.staffId);
  if (!agent || !outsideAgent(agent)) throw new HttpError(404, 'unknown_agent');
  const currency = CASH_CURRENCIES.includes(body.currency) ? body.currency : 'THB';
  const amount = Math.max(0, amountOf(body.amount));
  const kept = currency === 'THB' ? Math.max(0, amountOf(body.kept)) : 0;
  if (!(amount > 0) && !(kept > 0)) throw new HttpError(400, 'bad_amount');
  if (amount > 10000000 || kept > 10000000) throw new HttpError(400, 'bad_amount');
  const now = agentCash(agent);
  if (kept > now.commissionDue) throw new HttpError(400, 'kept_above_commission');
  const s = agent.sourceId ? sourceById(agent.sourceId) : null;
  if (kept && !s) throw new HttpError(400, 'no_cabinet');
  const note = clean(body.note, 300) || null;
  const at = nowIso();
  // Долг агента (выплатили авансом больше, чем начислилось) закрывается сданными батами первым делом
  const debtPart = currency === 'THB' && s ? Math.min(now.debt || 0, amount) : 0;
  let payoutId = null;
  db.raw.exec('BEGIN');
  try {
    if (kept) {
      payoutId = Number(q.addPayout.run(s.id, kept, todayIso(), KEPT_METHOD, note, staff.email, staff.name || staff.email, at).lastInsertRowid);
    } else if (debtPart) {
      payoutId = Number(q.addPayout.run(s.id, -debtPart, todayIso(), DEBT_METHOD, note, staff.email, staff.name || staff.email, at).lastInsertRowid);
    }
    const cashId = Number(qc.add.run(agent.email, agent.name || agent.email, s?.id || null, at, currency, amount, kept, payoutId, note, staff.email, staff.name || staff.email).lastInsertRowid);
    if (debtPart) qc.setDebt.run(debtPart, cashId);
    db.raw.exec('COMMIT');
  } catch (err) {
    db.raw.exec('ROLLBACK');
    throw err;
  }
  console.log(`Agent cash: ${agent.email} handed ${amount} ${currency}${kept ? `, kept ${kept} THB commission` : ''}${debtPart ? `, ${debtPart} THB against debt` : ''} — accepted by ${staff.email}`);
  const after = agentCash(agent);
  const money = (o) => Object.entries(o).map(([c, v]) => (c === 'THB' ? baht(v) : `${new Intl.NumberFormat('en-US').format(v)} ${c}`)).join(' + ') || baht(0);
  const given = currency === 'THB' ? baht(amount) : `${new Intl.NumberFormat('en-US').format(amount)} ${currency}`;
  notifyAgent(agent, (lang) => ({
    text: tx(lang, 'handover', { amount: given, kept: kept ? tx(lang, 'handoverKept', { kept: baht(kept) }) : '', hand: money(after.onHand), office: money(after.toOffice) }),
    subject: tx(lang, 'subjectHandover', { amount: given })
  })).catch((err) => console.error('Agent handover notice failed:', err.message));
  sendJson(res, 200, { ok: true, cash: after });
}

/** POST …/agent/cash/delete { id } — запись о сдаче ошибочна: убрать (и выплату комиссии из неё) */
export async function agentCashDelete(staff, req, res) {
  if (!canAcceptAgentCash(staff)) throw new HttpError(403, 'read_only');
  const { id } = await readJson(req);
  const row = qc.one.get(Number(id) || 0);
  if (!row) throw new HttpError(404, 'unknown_handover');
  db.raw.exec('BEGIN');
  try {
    qc.remove.run(nowIso(), staff.name || staff.email, row.id);
    if (row.payout_id) q.deletePayout.run(row.payout_id);
    db.raw.exec('COMMIT');
  } catch (err) {
    db.raw.exec('ROLLBACK');
    throw err;
  }
  console.log(`Agent cash handover #${row.id} (${row.staff_email}) deleted by ${staff.email}`);
  sendJson(res, 200, { ok: true });
}
