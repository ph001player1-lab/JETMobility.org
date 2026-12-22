/**
 * ============================================================================
 * 🔎 Аналитик ⑦ — вопросы в рабочей группе WhatsApp (решение владельца 12.12)
 * ============================================================================
 * Источник правды — рабочая группа: если в отчёте чего-то не хватает или дело «повисло», Аналитик
 * спрашивает в группе с номера компании, по-английски, ответом на отчёт.
 *
 *  Свежий отчёт (моложе 2 часов) — Booking / Rent / Extension / Accepted без главного (госномер, даты,
 *  телефон или ник клиента, сумма аренды, залог): «Please add: …» — сразу, в любое время и без перерыва:
 *  сотрудник только что написал, чем раньше уточнить, тем лучше. До 4 уточнений подряд по одной операции
 *  (следующее — только после ответа). После 4 не понял — внутренняя заявка админу со всей перепиской.
 *  Ответ дописывается в отчёт группы (journal.amendReport) — портал видит его, как будто так и написали.
 *
 *  Старые дела — один вопрос на сделку; новый вопрос о прошлой сделке отвлекает менеджера, поэтому только
 *  с 10:00 до 19:00 и не чаще раза в 2 часа (решение владельца 13.12):
 *   - аренда просрочена, возврата нет: «returned / extended to DD.MM»;
 *   - бронь не выдана 3 часа после начала: «issued / cancelled / new date DD.MM»;
 *   - в Автопрокате продлили, в группе ничего (только когда сверка с Автопрокатом включена): «yes / no»;
 *   - налог и страховка (พ.ร.บ.) истекли или осталось ≤ 7 дней, а продления Аналитик не нашёл: «новая дата
 *     или фото документа» (не больше 3 таких вопросов в день; разбор ответа — analystDocs.js);
 *   - техника в ремонте без даты окончания (даты нет и в сообщениях группы): «until DD.MM / ready»;
 *   - дата ремонта прошла, а техника ещё в ремонте (с 12:00 следующего дня): «ready / until DD.MM».
 *  Сообщение группы, в котором не хватает данных (нашёл Аналитик на проверке Наблюдателя, analystObserver.js):
 *  вопрос автору ответом на его сообщение — как свежий отчёт (сразу, без перерыва), до 4 уточнений, потом
 *  задача админу. Ответ дописывается в сообщение, и Аналитик проверяет его заново.
 *  Нет ответа 2 рабочих часа — не повторяет (ошибка и так в ⚠). Ответ своими словами разбирают правила,
 *  потом ИИ (задача «Спрашивать в рабочей группе» роли Аналитика); непонятен — строка в ⚠ с текстом ответа.
 *
 * Никогда: не отменяет брони (только строка в ⚠ «отмените в карточке»), не меняет суммы, не пишет клиентам.
 * Пробный режим Аналитика: вопросы только копятся в списке вкладки «🔎 Аналитик», в группу не уходят.
 * Таблица analyst_questions (миграция 53).
 * ============================================================================
 */
import * as db from './db.js';
import { nowIso, DAY_MS, workingMinutes, WORK_FROM_H, WORK_TO_H, BANGKOK_MS, escapeHtml } from './util.js';
import { analystOn, analystTasks, isDry, BY } from './analyst.js';
import { amendReport } from './journal/journal.js';
import { parseDate, datesFor } from './journal/parse.js';
import { TAX_PER_DAY } from './analystDocs.js';
import { getPortalSnapshot, invalidateFleet, plateKey, freePlatesLike, freeUnitsLike } from './fleet.js';
import { addStatusEvent, addCheck, confirmAfterEvent, setEventWa, invalidateStatuses, StatusError, cancelledBookings, freeOnDates } from './vehicleStatus.js';
import { getVehicle, setVehicleDocs, setRepair } from './fleetStore.js';
import { activeStaff } from './access.js';
import { roleOf, can } from './roles.js';
import { todayIso } from './dates.js';
import { HttpError, sendJson, readJson } from './http.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { regbookAskList, regbookOpen, readReplyBooks } from './analystPhotos.js';

// Свежий отчёт — спрашиваем, пока ему меньше 2 часов (потом — уже не «только что написал»)
const FRESH_MS = 2 * 3600000;
const MAX_TRIES = 4;                  // уточнений по одной операции
const PAUSE_MS = 2 * 60 * 60000;      // новый вопрос о прошлой сделке («отвлекает менеджера») — не чаще раза в 2 часа (решение владельца 13.12)
const EXPIRE_WORK_MIN = 120;          // без ответа 2 рабочих часа — не повторяем
// «Выдана?» и «Вернули?» — не в тот же день: на выдачу и возврат есть весь день. Спрашиваем не раньше
// 12:00 следующего дня после дня выдачи (возврата) — решение владельца 13.12
const NEXT_DAY_HOUR = 12;
const UNCLEAR_SHOW_MS = 2 * DAY_MS;   // «Не понял ответ» — в ⚠ два дня
const LAST_KEY = 'analyst.q_last';
const REG_PER_DAY = 2;                // просьб «пришлите фото техпаспорта» в день (решение владельца 14.12)
const NO_BOOK = /\bno book\b|\bno\b.*\bbook\b|don'?t have|do not have|not here|\bbank\b|leasing|finance company|нет техпаспорта|техпаспорта нет|в банке|лизинг|ไม่มี|อยู่ที่ไฟแนนซ์|ไฟแนนซ์/i;
const MARK = (id) => `[portal #an${id}]`;
// Вопрос автору по сообщению группы: само сообщение — не старше 3 дней (дальше уже не вспомнят)
const MSG_KEEP_MS = 3 * DAY_MS;
// «До какого числа ремонт?» — не раньше чем через 3 часа после начала ремонта (вдруг сами укажут)
const REPAIR_ASK_AFTER_MS = 3 * 3600000;

const q = {
  byKey: db.raw.prepare('SELECT * FROM analyst_questions WHERE key = ?'),
  byId: db.raw.prepare('SELECT * FROM analyst_questions WHERE id = ?'),
  add: db.raw.prepare(`INSERT INTO analyst_questions (at, key, deal, msg_id, plate, fresh, question, state, data)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?) ON CONFLICT(key) DO NOTHING`),
  inState: db.raw.prepare('SELECT * FROM analyst_questions WHERE state = ? ORDER BY id'),
  asked: db.raw.prepare("UPDATE analyst_questions SET state = 'asked', question = ?, asked_at = ?, sent_id = ?, data = ? WHERE id = ?"),
  setState: db.raw.prepare('UPDATE analyst_questions SET state = ?, data = ? WHERE id = ?'),
  answered: db.raw.prepare('UPDATE analyst_questions SET state = ?, answer = ?, answer_msg_id = ?, answered_at = ?, data = ? WHERE id = ?'),
  recent: db.raw.prepare('SELECT * FROM analyst_questions ORDER BY id DESC LIMIT ?'),
  since: db.raw.prepare('SELECT * FROM analyst_questions WHERE at >= ? ORDER BY id DESC'),
  reports: db.raw.prepare(`SELECT id, ts, kind, author, author_name, text, data, status FROM wa_messages
    WHERE kind IN ('booking', 'issue', 'extension', 'return') AND status != 'ignored' AND ts >= ? ORDER BY ts`),
  report: db.raw.prepare('SELECT id, ts, kind, author, author_name, text, data, status FROM wa_messages WHERE id = ?'),
  replies: db.raw.prepare(`SELECT id, ts, author, author_name, text, media_count FROM wa_messages
    WHERE (quoted_id = ? OR quoted_id = ?) AND ts > ? ORDER BY ts`),
  // Последний отчёт группы по госномеру (чтобы спросить ответом на него)
  lastReport: db.raw.prepare(`SELECT m.id, m.author, m.text FROM wa_messages m JOIN wa_message_plates p ON p.message_id = m.id
    WHERE p.plate = ? AND m.kind IN (?, ?) AND m.status != 'ignored' AND instr(COALESCE(m.text, ''), '[portal ') = 0
    ORDER BY m.ts DESC LIMIT 1`),
  // Последний отчёт о сроке аренды (выдача, продление, замена на эту машину) — откуда дата «аренда кончилась»
  lastRentReport: db.raw.prepare(`SELECT m.id, m.ts, m.kind, m.data, p.role FROM wa_messages m JOIN wa_message_plates p ON p.message_id = m.id
    WHERE p.plate = ? AND (m.kind IN ('issue', 'extension') OR (m.kind = 'changed' AND p.role = 'to')) AND m.status != 'ignored'
      AND m.repeat_of IS NULL AND instr(COALESCE(m.text, ''), '[portal ') = 0 ORDER BY m.ts DESC LIMIT 1`),
  // Вопросы по гипотезе (deal = 'hyp:<id>'): открытый и сколько всего
  hypOpen: db.raw.prepare("SELECT * FROM analyst_questions WHERE deal = ? AND state IN ('queued', 'asked') ORDER BY id DESC LIMIT 1"),
  hypCount: db.raw.prepare('SELECT COUNT(*) AS n FROM analyst_questions WHERE deal = ?'),
  hypState: db.raw.prepare('SELECT state FROM analyst_hypotheses WHERE id = ?'),
  hypKeyNo: db.raw.prepare("SELECT 1 FROM analyst_hypotheses WHERE key = ? AND state = 'no' LIMIT 1"),
  taxAsked: db.raw.prepare("SELECT COUNT(*) AS n FROM analyst_questions WHERE key LIKE 'tax:%' AND asked_at >= ?"),
  regAsked: db.raw.prepare("SELECT COUNT(*) AS n FROM analyst_questions WHERE key LIKE 'regbook:%' AND asked_at >= ?"),
  msgAnswered: db.raw.prepare('UPDATE analyst_questions SET state = ?, question = ?, data = ? WHERE id = ?'),
  // Брони из отчётов группы (без пометки портала, не повторы) — искать среди них брони без госномера
  bookings: db.raw.prepare(`SELECT id, ts, author, author_name, text, data FROM wa_messages
    WHERE kind = 'booking' AND status != 'ignored' AND repeat_of IS NULL AND ts >= ? AND instr(COALESCE(text, ''), '[portal ') = 0 ORDER BY ts`),
  openForMsg: db.raw.prepare("SELECT * FROM analyst_questions WHERE (key = ? OR key = ?) AND state IN ('queued', 'asked', 'unclear')")
};

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const dm = (iso) => (iso ? `${String(iso).slice(8, 10)}.${String(iso).slice(5, 7)}` : '…');
const clip = (s, n = 300) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
/** 12:00 по Бангкоку следующего дня после дня day (YYYY-MM-DD) */
export const nextDayNoon = (day) => Date.parse(`${day}T${String(NEXT_DAY_HOUR).padStart(2, '0')}:00:00+07:00`) + DAY_MS;
const isWorkTime = (now) => { const h = new Date(now + BANGKOK_MS).getUTCHours(); return h >= WORK_FROM_H && h < WORK_TO_H; };
const carName = (car) => [car.model || car.wsModel, car.plate].filter(Boolean).join(' ');

/* ------------------------------------------------------------ Чего не хватает в отчёте */

const RENT_KEYS = ['rent', 'rent_delivery', 'received', 'booking_received', 'total', 'left', 'to_receive'];
const DEPOSIT_KEYS = ['deposit', 'deposit_received'];
const NO_DEPOSIT_RE = /\b(no|without|w\/o)\s+deposit\b|\bdeposit\s*[:\-–]?\s*(no|none|0|nil)\b|без\s+залога/i;

// Подсказка в вопросе — как дописать (по-английски, как пишут отчёты)
export const FIELD_HINT = {
  plate: 'plate number (#1234)',
  dates: 'rental dates (From: DD.MM, To: DD.MM)',
  to: 'return date (To: DD.MM)',
  contact: 'client phone or nick (Contact: …)',
  rent: 'rent amount (Rent: … THB)',
  deposit: 'deposit (Deposit: … or «no deposit»)'
};
const FIELD_RU = { plate: 'госномер', dates: 'даты', to: 'дата возврата', contact: 'телефон или ник клиента', rent: 'сумма аренды', deposit: 'залог' };

/** Чего не хватает в отчёте группы: ['plate', 'to', …] */
export function missingOf(kind, data, text = '') {
  const f = data?.fields || {};
  const money = f.money || [];
  const hasPlate = (data?.plates || []).some((p) => p.role === 'main');
  const hasEnd = Boolean(f.to || f.days || f.months);
  const out = [];
  if (kind === 'booking') {
    // Бронь — всегда на конкретную машину (решение владельца 22.12): «X2 ADV350» — нужны два госномера
    const mains = (data?.plates || []).filter((p) => p.role === 'main').length;
    if (mains < qtyOf(f)) out.push('plate');
    if (!f.from || !hasEnd) out.push('dates');
    if (!f.contact) out.push('contact');
  } else if (kind === 'issue') {
    if (!hasPlate) out.push('plate');
    if (!hasEnd) out.push('to');
    if (!f.contact) out.push('contact');
    if (!money.some((m) => RENT_KEYS.includes(m.key))) out.push('rent');
    if (!money.some((m) => DEPOSIT_KEYS.includes(m.key)) && !f.noDeposit && !NO_DEPOSIT_RE.test(`${text}\n${f.analystAdd || ''}`)) out.push('deposit');
  } else if (kind === 'extension') {
    if (!hasPlate) out.push('plate');
    if (!hasEnd) out.push('to');
  } else if (kind === 'return') {
    if (!hasPlate) out.push('plate');
  }
  return out;
}

/** Сколько машин в брони: «X2 Honda ADV350», «2x ADV», «2* Forza» — 2; иначе 1 */
const QTY_RE = /^\s*(?:x\s*(\d)|(\d)\s*[x×*])\s/i;
export function qtyOf(f) {
  const m = String(f?.model || '').match(QTY_RE);
  return m ? Math.max(1, Number(m[1] || m[2])) : 1;
}

/* ------------------------------------------------------------ Бронь без госномера */

const PLATELESS_LOOKBACK_MS = 240 * DAY_MS;   // брони делают за несколько месяцев
const digits8 = (v) => String(v?.phone || v || '').replace(/\D/g, '').slice(-8);
const addDaysIso = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** Модель и даты брони из отчёта группы: { model, from, to } */
function bookingFacts(data) {
  const f = data?.fields || {};
  const from = f.from || null;
  const to = f.to || (from && Number(f.days) > 0 ? addDaysIso(from, Number(f.days)) : null);
  return { model: String(f.model || '').trim(), from, to, contact: f.contact || null };
}

/**
 * Брони из отчётов группы без госномера, которые ещё впереди (с сегодня): [{ id, ts, author, authorName, text,
 * model, from, to, qty, have }]. Бронь уже внесли в портал на машину этой модели (тот же день и тот же клиент) или
 * отменили — не считаем. snap — снимок портала (чтобы не строить заново)
 */
export function platelessBookings(now = Date.now(), snap = null) {
  const today = todayIso(new Date(now));
  let cancelled = new Set();
  try { cancelled = new Set([...cancelledBookings().keys()].map((k) => (String(k).match(/^group:([^:]+):/) || [])[1]).filter(Boolean)); } catch { cancelled = new Set(); }
  const out = [];
  for (const r of q.bookings.all(new Date(now - PLATELESS_LOOKBACK_MS).toISOString())) {
    const data = parse(r.data, {});
    if (!missingOf('booking', data, r.text).includes('plate')) continue;
    const b = bookingFacts(data);
    if (!b.from || b.from < today || cancelled.has(String(r.id))) continue;
    const qty = qtyOf(data.fields);
    const have = (data.plates || []).filter((p) => p.role === 'main').map((p) => p.plate);
    if (snap && b.model && coveredInPortal(b, snap)) continue;
    out.push({ id: r.id, ts: r.ts, author: r.author, authorName: r.author_name, text: r.text, model: b.model, from: b.from, to: b.to, qty, have });
  }
  return out;
}

/** Та же бронь уже есть в портале на машину этой модели: тот же день начала и тот же клиент (или те же даты) */
function coveredInPortal(b, snap) {
  const like = freePlatesLike(b.model, b.from, b.to || b.from, snap).units.map(plateKey);
  if (!like.length) return false;
  const phone = digits8(b.contact);
  return (snap.cars || []).filter((c) => like.includes(plateKey(c.plate))).some((c) => (c.segments || []).concat(c.plan || []).some((x) => {
    if (!['reserve', 'rent'].includes(x.kind) || !x.from) return false;
    // ±1 день: начало брони в портале — расчётный час, в отчёте — только дата
    const near = (a, iso) => Number.isFinite(Date.parse(a)) && Math.abs(Date.parse(a) - Date.parse(`${iso}T12:00:00+07:00`)) <= 1.5 * DAY_MS;
    if (!near(x.from, b.from)) return false;
    const xp = digits8(x.client);
    return phone && xp ? phone === xp : Boolean(b.to && x.to && near(x.to, b.to));
  }));
}

/**
 * Машину для брони из группы выбрали в портале («Обзор» или вопрос Аналитика): «#госномер» дописывается в отчёт,
 * как ответ в группе. Только машина парка, свободная на даты брони. Открытые вопросы по этому отчёту — отвечены
 */
export async function setBookingPlate(msgId, plate, staff, now = Date.now()) {
  const report = q.report.get(String(msgId || ''));
  if (!report || report.kind !== 'booking') throw new HttpError(404, 'not_found');
  const data = parse(report.data, {});
  if (!missingOf('booking', data, report.text).includes('plate')) throw new HttpError(409, 'has_plate');
  const snap = await getPortalSnapshot().catch(() => null);
  const pk = plateKey(String(plate || '').replace(/^#/, ''));
  const car = pk ? (snap?.cars || []).find((c) => plateKey(c.plate) === pk) : null;
  if (!car) throw new HttpError(400, 'unknown_plate');
  const b = bookingFacts(data);
  if (b.from && !freeOnDates(car, b.from, b.to || b.from)) throw new HttpError(409, 'busy');
  const res = amendReport(report.id, `#${car.plate}`);
  if (!res) throw new HttpError(409, 'not_saved');
  invalidateStatuses();
  invalidateFleet();
  const left = missingOf('booking', parse(res.row.data, {}), res.row.text);
  const by = staff?.name || staff?.email || 'portal';
  const at = new Date(now).toISOString();
  for (const row of q.openForMsg.all(`fresh:${report.id}`, `noplate:${report.id}`)) {
    const d = parse(row.data, {});
    d.answers = [...(d.answers || []), { at, by, text: `#${car.plate}`, portal: true }];
    d.missing = d.kind === 'noplate' ? left.filter((k) => k === 'plate') : left;
    if (d.missing.length) { q.setState.run(row.state, JSON.stringify(d), row.id); continue; }
    d.result = 'filled';
    d.portalBy = by;
    q.answered.run('answered', clip(`#${car.plate} — ${by}, портал`, 300), null, at, JSON.stringify(d), row.id);
  }
  console.log(`Booking ${report.id}: plate #${car.plate} chosen in the portal by ${by}`);
  return { plate: car.plate, missing: left.filter((k) => k === 'plate') };
}

/** POST /api/staff/bookings/noplate { msg, plate } — кто может бронировать (и владелец, админ) */
export async function noPlateRoute(staff, req, res) {
  if (!can(staff, 'op_booking.edit') && !isOwnerOrAdmin(staff)) throw new HttpError(403, 'no_section_access');
  const body = await readJson(req, 1024);
  const out = await setBookingPlate(body.msg, body.plate, staff);
  await import('./dashboard.js').then((m) => m.resetProblemsCache()).catch(() => null);
  sendJson(res, 200, { ok: true, ...out });
}

/**
 * «Обзор»: бронь из группы без госномера — ошибка продаж (решение владельца 22.12). pick — свободные машины этой
 * модели на даты брони, для кнопок «Выбрать технику»
 */
export function platelessProblems(tx, now = Date.now(), snap = null) {
  const out = [];
  for (const b of platelessBookings(now, snap)) {
    const fr = b.model ? freePlatesLike(b.model, b.from, b.to || b.from, snap) : { model: null, free: [], units: [] };
    const dates = `${dm(b.from)}–${dm(b.to || b.from)}`;
    const need = b.qty > 1 ? tx.t('noPlate.qty', { n: b.qty, have: b.have.length }) : '';
    const free = fr.free.filter((p) => !b.have.map(plateKey).includes(plateKey(p)));
    out.push({
      dept: 'sales', group: 'bookings', code: 'booking_noplate', level: 'error', msg: b.id,
      title: tx.t('noPlate.title', { model: b.model || '—', dates }),
      detail: `${tx.t('noPlate.detail', { when: tx.dateTime(Date.parse(b.ts)), by: b.authorName ? ` · ${b.authorName}` : '' })}${need ? ` ${need}` : ''} ${
        !fr.model ? tx.t('noPlate.noModel') : free.length ? tx.t('noPlate.free', { list: free.slice(0, 6).map((p) => `#${p}`).join(', ') }) : tx.t('noPlate.none', { model: fr.model })}`,
      pick: { msg: b.id, free: free.slice(0, 8), from: b.from, to: b.to || b.from }
    });
  }
  return out;
}

/** Строка вопроса: какие машины этой модели свободны на даты брони */
function freeLine(fr, from, to) {
  if (!fr?.model || !from) return '';
  const dates = `${dm(from)}–${dm(to || from)}`;
  return fr.free.length
    ? `Free ${fr.model} for ${dates}: ${fr.free.slice(0, 6).map((p) => `#${p}`).join(', ')}.`
    : `No ${fr.model} is free for all of ${dates} — please choose another vehicle.`;
}

/* ------------------------------------------------------------ Тексты вопросов */

function freshText(row, missing, how, d = null) {
  if (d?.kind === 'msg') {
    const head = how === 'again' ? '🤔 Thanks! One more question' : how === 'unclear' ? '🤔 Sorry, I didn\'t get it' : '🔎 Please clarify';
    return `${head}: ${d.question}\nReply to this message.\n${MARK(row.id)}`;
  }
  const list = missing.map((k) => FIELD_HINT[k]).join(', ');
  const head = how === 'again' ? '📝 Thanks! Still missing' : how === 'unclear' ? '🤔 Sorry, I didn\'t get it. Please add' : '📝 Please add to this report';
  const free = missing.includes('plate') && d?.free ? `${freeLine(d.free, d.from, d.to)}\n` : '';
  return `${head}: ${list}.\n${free}Reply to this message.\n${MARK(row.id)}`;
}

function oldText(row, d) {
  if (d.kind === 'hyp') return `🔎 ${d.body}\nReply to this message in your own words.\n${MARK(row.id)}`;
  if (d.kind === 'noplate') {
    const free = d.free ? `${freeLine(d.free, d.from, d.to)}\n` : '';
    const need = d.qty > 1 ? ` (${d.qty} vehicles)` : '';
    return `🔎 Booking ${d.what || ''} ${dm(d.from)}–${dm(d.to || d.from)}${need} has no plate number — which vehicle is it?\n${free}Reply with the plate (#1234).\n${MARK(row.id)}`;
  }
  if (d.kind === 'overdue') return `🔎 ${d.what}: rent ended ${dm(d.until)}${d.why ? ` (${d.why})` : ''}. Returned?\nReply: «returned» or «extended to DD.MM».\n${MARK(row.id)}`;
  if (d.kind === 'notissued') return `🔎 ${d.what}: booking from ${dm(d.from)} — issued?\nReply: «issued», «cancelled» or «new date DD.MM».\n${MARK(row.id)}`;
  if (d.kind === 'repair_date') return `🔎 ${d.what}: in repair since ${dm(d.from)}. Until when?\nReply: «until DD.MM» or «ready» if it is already fixed.\n${MARK(row.id)}`;
  if (d.kind === 'repair_late') return `🔎 ${d.what}: repair was planned until ${dm(d.until)}. Is it ready?\nReply: «ready» or a new date «until DD.MM».\n${MARK(row.id)}`;
  if (d.kind === 'tax') {
    const dmy = `${dm(d.until)}.${String(d.until || '').slice(0, 4)}`;
    return `🔎 ${d.what}: tax & insurance (พ.ร.บ.) ${d.days < 0 ? 'expired' : 'expires'} ${dmy}. Renewed?\nReply with the new date (DD.MM.YYYY) or send a photo of the new document. «not yet» — if not renewed yet.\n${MARK(row.id)}`;
  }
  if (d.kind === 'regbook') {
    return `🔎 ${d.what}: please send a photo of the registration book (เล่มทะเบียน) — the page with the frame number and the year.\nReply to this message with the photo. «no book» — if we don't have it here.\n${MARK(row.id)}`;
  }
  return `🔎 Avtoprokat: ${d.what} extended to ${dm(d.wsUntil)} — correct?\nReply «yes» or «no».\n${MARK(row.id)}`;
}

/** Переспросить «выдали?» после непонятного ответа: те же варианты, с примером причины */
function reaskText(row, d) {
  return `🤔 Sorry, I didn't get it. ${d.what}: booking from ${dm(d.from)}.\nReply: «issued», «cancelled — client didn't come / refused / we cancelled» or «new date DD.MM».\n${MARK(row.id)}`;
}

/* ------------------------------------------------------------ Разбор ответа */

const RE = {
  returned: /\b(returned|is back|came back|got (it|the \w+) back|accepted|вернул[аи]?|вернули|сдал[аи]?|приняли)\b/i,
  extended: /\b(extend(ed|s)?|extension|prolong(ed)?|продлил[аи]?|продлили|продлен[аы]?)\b/i,
  issued: /\b(issued|rented( out)?|given|handed( over)?|delivered|picked up|took it|выдал[аи]?|выдали|выдан[аы]?)\b/i,
  cancelled: /\b(cancel+ed|cancel|canceled|not coming|отмен\w*)/i,
  newDate: /\b(new date|moved|postponed?|reschedul\w*|another date|перенес\w*|перенос\w*)\b/i,
  yes: /^\s*(yes|yep|yeah|correct|right|true|confirmed?|да|верно|ок|ok|okay|👍)(?![\p{L}])/iu,
  no: /^\s*(no|nope|wrong|incorrect|not true|нет|неверно)(?![\p{L}])/iu,
  ready: /\b(ready|done|finished|fixed|repaired|ok now|works now|готов\w*|сделал\w*|починил\w*|отремонтир\w*)\b/i
};

/** Дата из ответа: ближайшая будущая (в декабре «05.01» — январь следующего года) */
function dateIn(text, now) {
  const iso = parseDate(text, new Date(now));
  if (!iso) return null;
  const today = todayIso(new Date(now));
  if (iso < today && Date.parse(`${today}T00:00:00Z`) - Date.parse(`${iso}T00:00:00Z`) > 60 * DAY_MS) return `${Number(iso.slice(0, 4)) + 1}${iso.slice(4)}`;
  return iso;
}

/** Ответ на старое дело правилами: { action, date } или null */
export function ruleAnswer(kind, text, now = Date.now()) {
  const s = String(text || '');
  const date = dateIn(s, now);
  if (kind === 'overdue') {
    if (RE.extended.test(s) && date) return { action: 'extended', date };
    if (RE.returned.test(s) && !RE.extended.test(s)) return { action: 'returned', date: null };
    return null;
  }
  if (kind === 'repair_date' || kind === 'repair_late') {
    // «until 20.12», «ready by 20.12» — ремонт до даты; «ready», «done» — ремонт закончен
    if (date && date >= todayIso(new Date(now))) return { action: 'until', date };
    if (RE.ready.test(s) && !/\bnot\s+(yet\s+)?(ready|done|finished|fixed)\b|не\s+готов/i.test(s)) return { action: 'done', date: null };
    return null;
  }
  if (kind === 'notissued') {
    if (RE.cancelled.test(s)) return { action: 'cancelled', date: null };
    // «issued 12.12» — выдали в этот день (не позже сегодня); просто «issued» — в день брони
    if (RE.issued.test(s)) return { action: 'issued', date: date && date <= todayIso(new Date(now)) ? date : null };
    if (date && (RE.newDate.test(s) || /^\s*[\d./\s-]+\s*$/.test(s))) return { action: 'new_date', date };
    return null;
  }
  if (RE.yes.test(s)) return { action: 'yes', date: null };
  if (RE.no.test(s)) return { action: 'no', date: null };
  return null;
}

const OLD_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['action', 'date'],
  properties: {
    action: { type: 'string', enum: ['returned', 'extended', 'issued', 'cancelled', 'new_date', 'yes', 'no', 'until', 'done', 'unclear'] },
    date: { type: 'string', description: 'YYYY-MM-DD for «extended to», «new date», «repair until» or the day it was issued («issued 12.12»), else empty' }
  }
};
const FRESH_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['understood', 'lines'],
  properties: {
    understood: { type: 'boolean' },
    lines: { type: 'array', items: { type: 'string' }, description: 'Report lines in the company format, e.g. «To: 15.12.2026», «Contact: +66…», «Rent: 12000 THB», «Deposit: 5000 THB», «no deposit», «#1234»' }
  }
};

async function askAi(system, text, schema) {
  const { askStructured } = await import('./ai/claude.js');
  const { result } = await askStructured({ system, content: [{ type: 'text', text }], schema, purpose: 'analyst_answer', bot: 'analyst', effort: 'low', staff: null });
  return result;
}

async function aiOld(kind, question, answer, now) {
  try {
    const r = await askAi(`You read short answers of rental company staff in a WhatsApp work group (English, Russian or Thai, often brief).
Today is ${todayIso(new Date(now))} (Bangkok). Classify the answer to the bot question. Use «unclear» when unsure. Never guess dates.`,
    `Question: ${question}\nAnswer: ${answer}`, OLD_SCHEMA);
    if (!r || r.action === 'unclear') return null;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(r.date || '') ? r.date : null;
    if ((r.action === 'extended' || r.action === 'new_date' || r.action === 'until') && !date) return null;
    const allowed = { overdue: ['returned', 'extended'], notissued: ['issued', 'cancelled', 'new_date'], wsext: ['yes', 'no'],
      repair_date: ['until', 'done'], repair_late: ['until', 'done'] }[kind] || [];
    return allowed.includes(r.action) ? { action: r.action, date } : null;
  } catch (err) {
    console.error('Analyst answer AI failed:', err.code || err.message);
    return null;
  }
}

async function aiFresh(reportText, missing, answer, now) {
  try {
    const r = await askAi(`You help fill a rental report from a WhatsApp work group. Staff answered what was missing, in free words.
Today is ${todayIso(new Date(now))} (Bangkok). Turn the answer into report lines in the company format. Only what the answer says; never invent.`,
    `Report:\n${reportText}\n\nMissing: ${missing.map((k) => FIELD_HINT[k]).join(', ')}\n\nAnswer: ${answer}`, FRESH_SCHEMA);
    return r?.understood ? (r.lines || []).map((l) => clip(l, 120)).filter(Boolean).slice(0, 8) : [];
  } catch (err) {
    console.error('Analyst fresh answer AI failed:', err.code || err.message);
    return [];
  }
}

/* ------------------------------------------------------------ Группа */

async function groupOf() {
  const { wabotSettings } = await import('./wabot.js');
  return wabotSettings().eventsGroup || null;
}

/** Отправить вопрос (ответом на отчёт или на прошлый вопрос бота) */
async function send(row, text, quoted, data, now) {
  const { wabotSend } = await import('./wabot.js');
  const group = await groupOf();
  if (!group) return false;
  try {
    const id = await wabotSend(group, text, quoted);
    q.asked.run(text, new Date(now).toISOString(), id ? String(id) : null, JSON.stringify(data), row.id);
    // Перерыв считается только от вопросов о прошлых сделках: уточнение свежего отчёта — не «отвлечение»
    if (!row.fresh) db.setSetting(LAST_KEY, new Date(now).toISOString());
    return true;
  } catch (err) {
    console.error(`Analyst question ${row.key}: sending failed:`, err.code || err.message);
    return false;
  }
}

const quoteOf = (msgId, author, text) => (msgId ? { id: msgId, participant: author ? `${String(author).replace(/\D/g, '')}@s.whatsapp.net` : undefined, text: clip(text) } : null);

/* ------------------------------------------------------------ Свежие отчёты */

/** «6391» или «it's 6391» → «#6391», если это госномер машины парка */
async function withHash(text) {
  const snap = await getPortalSnapshot().catch(() => null);
  const plates = new Set((snap?.cars || []).map((c) => plateKey(c.plate)));
  return String(text || '').replace(/(^|[\s,;:(])(\d{3,5})(?=$|[\s,;:.)])/g, (m, pre, n) => (plates.has(plateKey(n)) ? `${pre}#${n}` : m));
}

function freshCandidates(now) {
  const from = new Date(now - FRESH_MS).toISOString();
  for (const r of q.reports.all(from)) {
    if (String(r.text || '').includes('[portal ') || Date.parse(r.ts) > now) continue;
    const data = parse(r.data, {});
    const missing = missingOf(r.kind, data, r.text);
    if (!missing.length) continue;
    const plate = (data.plates || []).find((p) => p.role === 'main')?.plate || null;
    q.add.run(nowIso(), `fresh:${r.id}`, `group:${r.id}`, r.id, plate, 1, freshText({ id: 0 }, missing, 'first'),
      JSON.stringify({ kind: r.kind, missing, tries: 0, asks: [], answers: [], author: r.author, authorName: r.author_name }));
  }
}

/** Ответ на свежий вопрос: дописать отчёт, спросить ещё или передать админу */
async function freshAnswer(row, d, replies, now) {
  const report = q.report.get(row.msg_id);
  if (!report) { q.setState.run('gone', JSON.stringify(d), row.id); return; }
  const text = replies.map((r) => String(r.text || '').trim()).filter(Boolean).join('\n');
  const last = replies[replies.length - 1];
  d.answers.push({ at: last.ts, by: last.author_name || (last.author ? `+${last.author}` : ''), text: clip(text, 500) });
  if (d.kind === 'msg') {
    msgAnswer(row, d, text);
    q.answered.run('answered', clip(text, 500), last.id, last.ts, JSON.stringify(d), row.id);
    console.log(`Analyst question ${row.key}: answer added to the message, re-check on the next Observer check`);
    return;
  }
  // Ответ «6391» без решётки — госномер машины парка: дописать как «#6391»
  const said = d.missing.includes('plate') ? await withHash(text) : text;
  let res = amendReport(row.msg_id, said);
  // Вопрос «какая машина?» о старой брони — только про госномер, остальное не переспрашиваем
  const only = (list) => (d.kind === 'noplate' ? list.filter((k) => k === 'plate') : list);
  const before = d.missing;
  let now2 = only(res ? missingOf(report.kind, parse(res.row.data, {}), res.row.text) : before);
  // Правилами не дописалось ничего из нужного — ИИ переводит ответ в строки отчёта
  if (now2.length && now2.length === before.length && now2.every((k) => before.includes(k))) {
    const lines = await aiFresh(report.text, before, text, now);
    if (lines.length) {
      res = amendReport(row.msg_id, lines.join('\n')) || res;
      if (res) now2 = only(missingOf(report.kind, parse(res.row.data, {}), res.row.text));
    }
  }
  if (res) { invalidateStatuses(); invalidateFleet(); }
  const got = before.filter((k) => !now2.includes(k));
  d.filled = [...new Set([...(d.filled || []), ...got])];
  d.missing = now2;
  if (!now2.length) {
    q.answered.run('answered', clip(text, 500), last.id, last.ts, JSON.stringify(d), row.id);
    console.log(`Analyst question ${row.key}: report completed (${got.join(', ')})`);
    return;
  }
  if (d.tries >= MAX_TRIES) {
    q.answered.run('escalated', clip(text, 500), last.id, last.ts, JSON.stringify(d), row.id);
    await escalate(row, d, report).catch((err) => console.error(`Analyst question ${row.key}: escalation failed:`, err.message));
    return;
  }
  // Следующее уточнение по той же операции — сразу, в любое время (сотрудник только что ответил)
  d.next = got.length ? 'again' : 'unclear';
  q.answered.run('asked', clip(text, 500), last.id, last.ts, JSON.stringify(d), row.id);
  if (!isDry()) await askFresh(q.byId.get(row.id), d, now);
}

async function askFresh(row, d, now) {
  const report = q.report.get(row.msg_id);
  if (!report) return false;
  // Бронь без госномера: назвать свободные машины этой модели на даты брони
  if (report.kind === 'booking' && (d.missing || []).includes('plate')) await withFree(d, parse(report.data, {}));
  const how = d.next || 'first';
  const text = freshText(row, d.missing, how, d);
  // Первый вопрос — ответом на отчёт; следующие — ответом на свой прошлый вопрос
  const quoted = how === 'first' || !row.sent_id ? quoteOf(report.id, report.author, report.text) : { id: row.sent_id, fromMe: true, text: '' };
  d.tries = (d.tries || 0) + 1;
  d.asks = [...(d.asks || []), { at: new Date(now).toISOString(), text: text.replace(/\n\[portal[^\]]*\]$/, '') }];
  delete d.next;
  return send(row, text, quoted, d, now);
}

/** d.free / d.from / d.to — свободные на даты брони машины этой модели (для текста вопроса) */
async function withFree(d, data) {
  const b = bookingFacts(data);
  if (!b.model || !b.from) return d;
  try {
    const fr = await freeUnitsLike(b.model, b.from, b.to || b.from);
    if (fr.model) Object.assign(d, { free: { model: fr.model, free: fr.free }, from: b.from, to: b.to || b.from });
  } catch (err) {
    console.error('Analyst question: free vehicles failed:', err.message);
  }
  return d;
}

const lackOf = (d) => (d.kind === 'msg' ? clip(d.question, 200) : (d.missing || []).map((k) => FIELD_RU[k]).join(', '));

/** Ответ автора (или из портала) дописать в сообщение группы — Наблюдатель перечитает его, Аналитик проверит заново */
function msgAnswer(row, d, text) {
  const res = amendReport(row.msg_id, text);
  if (res) { invalidateStatuses(); invalidateFleet(); }
  d.result = res ? 'amended' : 'noted';
  import('./analystObserver.js').then((m) => m.recheckMessage(row.msg_id)).catch(() => null);
}

/**
 * Вопрос автору по сообщению группы (Аналитик на проверке Наблюдателя: не хватает данных). Как свежий отчёт:
 * сразу, без перерыва; ответ дописывается в сообщение и оно проверяется заново. Уже ждём ответа — не дублируем;
 * после 4 вопросов — задача админу. true — вопрос задан или ждёт отправки
 */
export async function askAboutMessage(msg, question, now = Date.now()) {
  if (!analystOn() || !analystTasks().questions || !msg?.id) return false;
  const text = clip(question, 300);
  if (!text) return false;
  const key = `msg:${msg.id}`;
  const row = q.byKey.get(key);
  if (!row) {
    q.add.run(new Date(now).toISOString(), key, `group:${msg.id}`, msg.id, null, 1, freshText({ id: 0 }, [], 'first', { kind: 'msg', question: text }),
      JSON.stringify({ kind: 'msg', question: text, tries: 0, asks: [], answers: [], author: msg.author || null, authorName: msg.author_name || null }));
    return true;
  }
  if (row.state === 'queued' || row.state === 'asked') return true;
  const d = parse(row.data, {});
  if (row.state !== 'answered') return false;   // без ответа (expired), передано админу, убрано — не спрашиваем снова
  if ((d.tries || 0) >= MAX_TRIES) {
    const report = q.report.get(row.msg_id);
    if (report) await escalate(row, d, report).catch((err) => console.error(`Analyst question ${key}: escalation failed:`, err.message));
    return true;
  }
  d.question = text;
  d.next = 'again';
  q.msgAnswered.run('queued', freshText({ id: row.id }, [], 'again', d), JSON.stringify(d), row.id);
  return true;
}

/** После 4 уточнений не понял — внутренняя заявка админу со всей перепиской + Telegram */
async function escalate(row, d, report) {
  const thread = [
    `Отчёт группы (${report.author_name || '—'}):`, clip(report.text, 800), '',
    ...d.asks.flatMap((a, i) => [`❓ Вопрос ${i + 1}: ${a.text}`, d.answers[i] ? `💬 ${d.answers[i].by}: ${d.answers[i].text}` : '💬 —'])
  ];
  const body = {
    title: `🔎 Не смог уточнить отчёт группы${row.plate ? ` #${row.plate}` : ''}`,
    details: [d.kind === 'msg' ? `Аналитик спросил ${d.tries} раза, но так и не понял: ${d.question}` : `Аналитик спросил ${d.tries} раза, но в отчёте всё ещё нет: ${lackOf(d)}.`, '', ...thread,
      '', 'Разберитесь с автором отчёта и внесите данные в портал.'].join('\n'),
    priority: 'normal'
  };
  const { createTask, TaskError } = await import('./internalRequests.js');
  const admins = activeStaff().filter((s) => roleOf({ role: s.roleId }) === 'admin');
  const admin = admins.find((s) => s.telegramId) || admins[0] || null;
  const portal = { email: BY.email, name: BY.name };
  let task;
  try {
    task = await createTask(portal, { ...body, assigneeEmail: admin?.email || '' }, { quiet: true });
  } catch (err) {
    if (!(err instanceof TaskError) || err.code !== 'bad_assignee') throw err;
    task = await createTask(portal, { ...body, assigneeEmail: '' }, { quiet: true });
  }
  d.task = task.id;
  q.setState.run('escalated', JSON.stringify(d), row.id);
  const { notifyAdmins } = await import('./serverStats.js');
  notifyAdmins(`🔎 <b>Аналитик не смог уточнить отчёт группы</b>${row.plate ? ` #${escapeHtml(row.plate)}` : ''} после ${d.tries} вопросов.\nНе хватает: ${escapeHtml(lackOf(d))}.\nЗаявка T-${task.id} — во вкладке «Заявки».`).catch(() => null);
  console.log(`Analyst question ${row.key}: escalated to admin → T-${task.id}`);
}

/* ------------------------------------------------------------ Старые дела */

/** Дела из снимка портала: просрочка, невыданная бронь, продление в Автопрокате */
async function oldCandidates(now) {
  const snap = await getPortalSnapshot().catch(() => null);
  if (!snap) return { list: [], snap: null };
  const { wsCompareOn, getWsSnapshot } = await import('./ws/sync.js');
  const { moneyReturnKey } = await import('./analystStatus.js');
  const ws = wsCompareOn();
  const out = [];
  for (const car of snap.cars || []) {
    const pk = plateKey(car.plate);
    if (!pk) continue;
    const what = carName(car);
    const base = { what, plate: car.plate, vehicleId: car.vehicleId || null };
    if (car.overdue && car.until) {
      // Залог уже вернули — «вернули?» решает Аналитик по деньгам (сам или вопросом владельцу), группу не спрашиваем.
      // Ответили «ещё в аренде» — спросим в группе, как обычно
      const mk = moneyReturnKey(car, now);
      if (mk && !q.hypKeyNo.get(mk)) continue;
      // По Автопрокату аренда ещё идёт (срок позже) — не «вернули?», а «продлили до …?»
      const dc = car.dateCheck;
      if (ws && car.needsCheck && dc?.kind === 'ws_longer' && dc.wsUntil && dc.wsUntil >= todayIso(new Date(now))) {
        out.push({ key: `wsext:${pk}:${dc.wsUntil}`, prio: 3, data: { ...base, kind: 'wsext', wsUntil: dc.wsUntil, portalUntil: dc.portalUntil } });
        continue;
      }
      if (now >= nextDayNoon(car.until)) {
        out.push({ key: `overdue:${pk}:${car.until}`, prio: 0, data: { ...base, kind: 'overdue', until: car.until, why: overdueWhy(car, ws ? getWsSnapshot() : null, now) } });
      }
      continue;
    }
    const cur = (car.segments || []).find((s) => Date.parse(s.from) <= now && now < Date.parse(s.to));
    if (cur?.kind === 'reserve') {
      // День выдачи — день начала брони (или расчётный час выдачи, если он позже)
      const pickup = Math.max(Date.parse(cur.from), Date.parse(car.pickupAt) || 0);
      if (now >= nextDayNoon(todayIso(new Date(pickup)))) {
        const from = todayIso(new Date(Date.parse(cur.from)));
        const to = todayIso(new Date(Date.parse(cur.to) - 1));
        out.push({ key: `notissued:${pk}:${from}`, prio: from === todayIso(new Date(now)) ? 1 : 2, data: { ...base, kind: 'notissued', from, to, client: cur.client?.name || null, phone: cur.client?.phone || null, pickupAt: car.pickupAt || null } });
        continue;
      }
    }
    if (ws && car.needsCheck && car.dateCheck?.kind === 'ws_longer') {
      out.push({ key: `wsext:${pk}:${car.dateCheck.wsUntil}`, prio: 3, data: { ...base, kind: 'wsext', wsUntil: car.dateCheck.wsUntil, portalUntil: car.dateCheck.portalUntil } });
    }
    // Ремонт: дата прошла (с 12:00 следующего дня) — «готово?»; без даты (и в группе её нет) — «до какого числа?»
    const r = car.repair;
    if (r?.late && r.until && now >= nextDayNoon(r.until)) {
      out.push({ key: `repair_late:${pk}:${r.until}`, prio: 3, data: { ...base, kind: 'repair_late', until: r.until } });
    } else if (r?.noDate && car.vehicleId) {
      const start = Date.parse(r.from || '') || 0;
      if (start && now - start >= REPAIR_ASK_AFTER_MS) {
        out.push({ key: `repair_date:${pk}:${todayIso(new Date(start))}`, prio: 3, data: { ...base, kind: 'repair_date', from: todayIso(new Date(start)) } });
      }
    }
  }
  // Бронь из группы без госномера (ещё впереди): «какая это машина?» — ответом на сам отчёт. Свежий отчёт уже уточняется
  // сразу (fresh); сюда — те, что старше 2 часов и без открытого вопроса. Ближайшие брони — первыми
  const today = todayIso(new Date(now));
  for (const b of platelessBookings(now, snap)) {
    const freshQ = q.byKey.get(`fresh:${b.id}`);
    if (freshQ && ['queued', 'asked', 'escalated'].includes(freshQ.state)) continue;
    const soon = Date.parse(b.from) - Date.parse(today) <= 3 * DAY_MS;
    out.push({ key: `noplate:${b.id}`, prio: soon ? 0 : 1, msgId: b.id, deal: `group:${b.id}`,
      data: { kind: 'noplate', what: b.model, plate: null, msgId: b.id, from: b.from, to: b.to, qty: b.qty, missing: ['plate'], tries: 0, asks: [], answers: [] } });
  }
  // Налог и страховка: продления не нашёл — спросить в группе (самые просроченные — первыми)
  const { docAskList } = await import('./analystDocs.js');
  for (const x of docAskList(todayIso(new Date(now)))) {
    out.push({ key: `tax:${plateKey(x.plate) || x.vehicleId}:${x.until}`, prio: 4, data: { kind: 'tax', what: x.what, plate: x.plate, vehicleId: x.vehicleId, until: x.until, days: x.days } });
  }
  // VIN или года нет, техпаспорта на фото нет — попросить фото (после того, как просмотрены старые фото)
  for (const x of analystTasks().fields ? regbookAskList(now) : []) {
    out.push({ key: `regbook:${plateKey(x.plate) || x.vehicleId}:${todayIso(new Date(now)).slice(0, 7)}`, prio: 5,
      data: { kind: 'regbook', what: x.what, plate: x.plate, vehicleId: x.vehicleId, missing: x.missing } });
  }
  return { list: out.sort((a, b) => a.prio - b.prio), snap };
}

/**
 * Откуда срок «аренда кончилась» — для вопроса в группе: последний отчёт (выдача, продление, замена) с его датами
 * и срок аренды в Автопрокате. «extension of 12.12: 05.12–17.12; Avtoprokat: until 17.12 16:00»
 */
export function overdueWhy(car, wsSnap, now = Date.now()) {
  const parts = [];
  const rep = q.lastRentReport.get(plateKey(car.plate));
  if (rep) {
    const f = parse(rep.data, {}).fields || {};
    const dd = datesFor(f, rep.kind === 'changed' ? null : plateKey(car.plate));
    const what = rep.kind === 'extension' ? 'extension' : rep.kind === 'changed' ? 'vehicle change' : 'rent';
    const span = dd.from || dd.to ? `${dd.from ? dm(dd.from) : '…'}–${dd.to ? dm(dd.to) : '…'}` : null;
    parts.push(`${what} report of ${dm(todayIso(new Date(rep.ts)))}${span ? `: ${span}` : ''}`);
  }
  if (wsSnap) {
    const end = wsRentEndOf(wsSnap, car.plate, now);
    if (end) parts.push(`Avtoprokat: until ${dm(todayIso(new Date(end)))} ${new Date(end + BANGKOK_MS).toISOString().slice(11, 16)}`);
  }
  return parts.join('; ') || null;
}

/** Конец последней начавшейся аренды в Автопрокате (мс) */
function wsRentEndOf(wsSnap, plate, now) {
  let end = null;
  let start = -Infinity;
  const car = (wsSnap?.cars || []).find((c) => plateKey(c.plate) === plateKey(plate));
  for (const s of car?.segments || []) {
    const from = Date.parse(s.from);
    if (s.kind === 'rent' && from <= now && from > start) { start = from; end = Date.parse(s.to); }
  }
  return Number.isFinite(end) ? end : null;
}

/** Дело ещё есть в снимке? (вопрос в очереди про решённое дело — не задаём) */
function stillOpen(d, snap, now, docAskOpen = null) {
  if (d.kind === 'hyp') return q.hypState.get(Number(d.hypId) || 0)?.state === 'open';
  if (d.kind === 'tax') return docAskOpen ? docAskOpen(d) : true;
  if (d.kind === 'regbook') return regbookOpen(d, now);
  if (d.kind === 'noplate') return platelessBookings(now, snap).some((b) => String(b.id) === String(d.msgId));
  const car = (snap?.cars || []).find((c) => plateKey(c.plate) === plateKey(d.plate));
  if (!car) return false;
  if (d.kind === 'overdue') return Boolean(car.overdue) && car.until === d.until;
  if (d.kind === 'repair_late') return Boolean(car.repair?.late) && car.repair.until === d.until;
  if (d.kind === 'repair_date') return Boolean(car.repair?.noDate);
  if (d.kind === 'notissued') {
    const cur = (car.segments || []).find((s) => Date.parse(s.from) <= now && now < Date.parse(s.to));
    return cur?.kind === 'reserve';
  }
  return Boolean(car.needsCheck) && car.dateCheck?.kind === 'ws_longer' && car.dateCheck.wsUntil === d.wsUntil;
}

async function askOld(row, d, now) {
  // Вопрос по гипотезе — ответом на сообщение группы, о котором вопрос (или на последний отчёт по машине)
  if (d.kind === 'hyp') {
    const msg = d.msg ? q.report.get(d.msg) : null;
    const rep = msg || (d.plate ? q.lastReport.get(plateKey(d.plate), 'issue', 'booking') : null);
    return send(row, oldText(row, d), rep ? quoteOf(rep.id, rep.author, rep.text) : null, { ...d, reportId: rep?.id || null }, now);
  }
  // Налог — не по сделке: отдельным сообщением
  if (d.kind === 'tax' || d.kind === 'regbook') return send(row, oldText(row, d), null, { ...d }, now);
  // Бронь без госномера — ответом на сам отчёт; дальше ответ дописывается в отчёт, как у свежего уточнения
  if (d.kind === 'noplate') {
    const rep = q.report.get(d.msgId);
    if (!rep) return false;
    await withFree(d, parse(rep.data, {}));
    const text = oldText(row, d);
    return send(row, text, quoteOf(rep.id, rep.author, rep.text),
      { ...d, reportId: rep.id, tries: (d.tries || 0) + 1, asks: [...(d.asks || []), { at: new Date(now).toISOString(), text: text.replace(/\n\[portal[^\]]*\]$/, '') }] }, now);
  }
  // Ремонт — ответом на последний отчёт «service» по машине (обычно механика), иначе отдельным сообщением
  if (d.kind === 'repair_date' || d.kind === 'repair_late') {
    const rep = q.lastReport.get(plateKey(d.plate), 'service', 'service');
    return send(row, oldText(row, d), rep ? quoteOf(rep.id, rep.author, rep.text) : null, { ...d, reportId: rep?.id || null }, now);
  }
  const kinds = d.kind === 'overdue' ? ['issue', 'extension'] : d.kind === 'notissued' ? ['booking', 'booking'] : ['issue', 'extension'];
  const rep = q.lastReport.get(plateKey(d.plate), kinds[0], kinds[1]);
  const text = oldText(row, d);
  return send(row, text, rep ? quoteOf(rep.id, rep.author, rep.text) : null, { ...d, reportId: rep?.id || null }, now);
}

/**
 * Когда выдали по ответу «issued»: в день брони — в расчётный час выдачи брони (как в «Парке»), в другой названный
 * день («issued 12.12») — в 12:00 того дня; не позже сейчас. Ответ пришёл позже — аренда всё равно с дня выдачи
 */
export function issuedAtOf(d, day = null, now = Date.now()) {
  const pickup = Date.parse(d.pickupAt || '');
  const onDay = (x) => Date.parse(`${x}T12:00:00+07:00`);
  let at = day && day !== d.from ? onDay(day)
    : (Number.isFinite(pickup) && todayIso(new Date(pickup)) === d.from ? pickup : d.from ? onDay(d.from) : now);
  if (!Number.isFinite(at)) at = now;
  return Math.min(at, now);
}

/** Внести ответ на старое дело в портал: от имени Аналитика (ответ в группе) или того, кто ответил в портале */
async function applyOld(row, d, ans, snap, who = null) {
  const car = (snap?.cars || []).find((c) => plateKey(c.plate) === plateKey(d.plate));
  const vehicle = car?.vehicleId ? getVehicle(car.vehicleId) : null;
  const by = who || { email: BY.email, name: BY.name };
  const src = who ? 'answer in the portal' : 'answer in the work group';
  const srcRu = who ? 'по ответу в портале (вопрос Аналитика)' : 'по ответу в рабочей группе';
  const status = async (input, note, at = Date.now()) => {
    if (!vehicle) return 'no_vehicle';
    try {
      const ev = addStatusEvent(vehicle, { ...input, note }, by, at);
      setEventWa(ev.id, 'off');
      invalidateFleet();
      invalidateStatuses();
      const after = (await getPortalSnapshot().catch(() => null))?.cars.find((c) => c.vehicleId === vehicle.id);
      confirmAfterEvent(car, after, input, by, srcRu);
      return 'done';
    } catch (err) {
      if (err instanceof StatusError) return err.code;
      throw err;
    }
  };
  if (ans.action === 'returned') return status({ kind: 'free' }, `Returned · ${src}`);
  if (ans.action === 'extended') {
    const rent = (car?.segments || []).find((x) => x.kind === 'rent' && x.client);
    return status({ kind: 'rent', to: ans.date, clientName: rent?.client?.name || null, clientPhone: rent?.client?.phone || null }, `Extension · ${src}`);
  }
  if (ans.action === 'issued') {
    // Бронь могла уже кончиться (ответ пришёл позже) — аренда всё равно с дня выдачи, дальше спросим «вернули?»
    const to = d.to || null;
    if (!to) return 'date_required';
    // Старые записи очереди хранили клиента целиком
    const client = d.client && typeof d.client === 'object' ? d.client : { name: d.client || null, phone: d.phone || null };
    return status({ kind: 'rent', to, clientName: client.name || null, clientPhone: client.phone || null }, `Issued · ${src}`, issuedAtOf(d, ans.date));
  }
  if (ans.action === 'until') {
    if (!vehicle) return 'no_vehicle';
    if (!ans.date || ans.date < todayIso()) return 'date_required';
    // Ремонт до даты: техника и так в ремонте — меняется только «до» (календарь и ⚠ берут его отсюда)
    d.before = { repair: vehicle.repair, until: vehicle.repairUntil || null };
    d.logId = setRepair(vehicle.id, 'in_repair', by.email, ans.date) || null;
    invalidateFleet();
    invalidateStatuses();
    return 'done';
  }
  if (ans.action === 'done') {
    if (!vehicle) return 'no_vehicle';
    if (vehicle.repair !== 'in_repair') return 'done';
    const { applyStatusOption } = await import('./analystStatus.js');
    try {
      const res = applyStatusOption({ act: 'end_service' }, { car, d: { vehicleId: vehicle.id, msgAt: d.answerAt || null }, by, note: `Repair finished · ${src}` });
      if (!res) return 'no_vehicle';
      Object.assign(d, { eventId: res.eventId, endLogId: res.logId });
    } catch (err) {
      if (err instanceof StatusError) return err.code;
      throw err;
    }
    invalidateFleet();
    invalidateStatuses();
    return 'done';
  }
  if (ans.action === 'yes' || ans.action === 'no') {
    if (!car) return 'no_vehicle';
    try { addCheck(car, ans.action === 'yes' ? 'ws' : 'portal', by, srcRu); } catch (err) { if (err instanceof StatusError) return err.code; throw err; }
    invalidateFleet();
    invalidateStatuses();
    return 'done';
  }
  // «Отменили» / «перенесли на 28.12» на вопрос «бронь — выдали?»: Аналитик сам отменяет или переносит бронь
  if ((ans.action === 'cancelled' || ans.action === 'new_date') && d.kind === 'notissued') return bookingByAnswer(row, d, ans, car, vehicle, who);
  // Остальное (отмена или новая дата на другой вопрос) — строка в ⚠ для продаж
  return 'followup';
}

/**
 * Бронь по ответу (решение владельца 22.12): отменить с причиной из слов ответа или перенести на новую дату.
 * Не вышло (брони нет, машина занята, дата в прошлом) — 'followup': строка в ⚠ для продаж, как раньше
 */
async function bookingByAnswer(row, d, ans, car, vehicle, who) {
  const last = (d.answers || [])[(d.answers || []).length - 1] || {};
  const by = who ? who.name : last.by || '';
  const where = who ? 'portal' : 'group';
  const text = clip(ans.text ?? last.text ?? '', 500);
  const vehicleId = d.vehicleId || vehicle?.id || car?.vehicleId || null;
  const ba = await import('./analystBookingAnswer.js');
  const base = { plate: d.plate, vehicleId, by, where, answer: text, questionId: row.id };
  if (ans.action === 'cancelled') {
    const res = await ba.cancelByAnswer({ vehicleId, plate: d.plate, from: d.from }, text, { by, where })
      .catch((err) => { console.error(`Analyst question ${row.key}: cancel by answer failed:`, err.code || err.message); return null; });
    if (!res) return 'followup';
    if (res.already) return 'done';
    d.cancel = { code: res.code, refund: res.refund, no: res.no };
    const { recordBookingAnswer } = await import('./analyst.js');
    d.actionId = recordBookingAnswer(row.id, { ...base, mode: 'cancel', from: res.from, to: res.to, code: res.code, comment: res.comment, refund: res.refund, no: res.no, undo: res.undo });
    return 'done';
  }
  let res = null;
  try { res = ba.moveByAnswer({ vehicleId, plate: d.plate, from: d.from }, car, ans.date, by); } catch (err) {
    console.error(`Analyst question ${row.key}: move by answer failed:`, err.code || err.message);
  }
  if (!res) return 'followup';
  d.moved = { from: res.from, to: res.to };
  const { recordBookingAnswer } = await import('./analyst.js');
  d.actionId = recordBookingAnswer(row.id, { ...base, mode: 'move', from: res.from, to: res.to, wasFrom: res.wasFrom, wasTo: res.wasTo, undo: res.undo });
  return 'done';
}

async function oldAnswer(row, d, replies, snap, now) {
  // Налог продлили? Дата, фото документа или «not yet» — разбирает analystDocs.js, записывает Аналитик
  if (d.kind === 'tax') {
    const { docAnswer } = await import('./analystDocs.js');
    const last = replies[replies.length - 1];
    const text = replies.map((r) => String(r.text || '').trim()).filter(Boolean).join('\n') || (last.media_count ? '📷' : '');
    d.answers = [...(d.answers || []), { at: last.ts, by: last.author_name || (last.author ? `+${last.author}` : ''), text: clip(text, 300) }];
    const res = await docAnswer(row, d, replies, now);
    d.result = res.result;
    if (res.proposal) {
      const { proposeNow } = await import('./analyst.js');
      d.done = await proposeNow(res.proposal);
    }
    q.answered.run(res.state, clip(text, 300), last.id, last.ts, JSON.stringify(d), row.id);
    console.log(`Analyst question ${row.key}: tax answer → ${d.result}${d.done ? ` (${d.done})` : ''}`);
    return;
  }
  // Фото техпаспорта: читает сразу; VIN и год Аналитик внесёт на ближайшем обходе (через 5 минут)
  if (d.kind === 'regbook') {
    const last = replies[replies.length - 1];
    const text = replies.map((r) => String(r.text || '').trim()).filter(Boolean).join('\n') || (last.media_count ? '📷' : '');
    d.answers = [...(d.answers || []), { at: last.ts, by: last.author_name || (last.author ? `+${last.author}` : ''), text: clip(text, 300) }];
    let books = 0;
    for (const r of replies.filter((x) => x.media_count > 0)) books += (await readReplyBooks(r.id, d.vehicleId)).length;
    const none = !books && NO_BOOK.test(text);
    d.result = books ? 'photo' : none ? 'none' : 'unclear';
    q.answered.run(books || none ? 'answered' : 'unclear', clip(text, 300), last.id, last.ts, JSON.stringify(d), row.id);
    console.log(`Analyst question ${row.key}: registration book → ${d.result}`);
    return;
  }
  // Ответ на вопрос по гипотезе — новый факт для вывода Аналитика; решает по-прежнему владелец или админ
  if (d.kind === 'hyp') {
    const text = replies.map((r) => String(r.text || '').trim()).filter(Boolean).join('\n');
    const last = replies[replies.length - 1];
    const by = last.author_name || (last.author ? `+${last.author}` : '');
    d.answers = [...(d.answers || []), { at: last.ts, by, text: clip(text, 500) }];
    const { onGroupAnswer } = await import('./analystReason.js');
    d.result = onGroupAnswer(d.hypId, { at: last.ts, by, text }) ? 'note' : 'gone';
    q.answered.run('answered', clip(text, 300), last.id, last.ts, JSON.stringify(d), row.id);
    console.log(`Analyst question ${row.key}: answer added to hypothesis #${d.hypId}`);
    return;
  }
  for (const r of replies) {
    const text = String(r.text || '').trim();
    if (!text) continue;
    const ans = ruleAnswer(d.kind, text, now) || await aiOld(d.kind, row.question, text, now);
    d.answers = [...(d.answers || []), { at: r.ts, by: r.author_name || (r.author ? `+${r.author}` : ''), text: clip(text, 300) }];
    if (!ans) {
      // «Выдали?» — непонятный ответ: бронь не трогаем, переспрашиваем один раз (ответом на свой вопрос)
      if (d.kind === 'notissued' && !d.reasked && row.sent_id && !isDry()) {
        d.reasked = true;
        q.answered.run('asked', clip(text, 300), r.id, r.ts, JSON.stringify(d), row.id);
        await send(q.byId.get(row.id), reaskText(row, d), { id: row.sent_id, fromMe: true, text: '' }, d, now);
        console.log(`Analyst question ${row.key}: unclear answer, asked again`);
        return;
      }
      q.answered.run('unclear', clip(text, 300), r.id, r.ts, JSON.stringify(d), row.id);
      console.log(`Analyst question ${row.key}: unclear answer`);
      return;
    }
    // Причина отмены и «вернули предоплату» — из всех ответов этого раза («Cancelled» + «client didn't come»)
    ans.text = replies.map((x) => String(x.text || '').trim()).filter(Boolean).join('\n');
    d.action = ans.action;
    d.date = ans.date;
    d.answerAt = r.ts;
    d.result = await applyOld(row, d, ans, snap).catch((err) => { console.error(`Analyst question ${row.key}: apply failed:`, err.message); return 'error'; });
    const state = d.result === 'done' || d.result === 'followup' ? 'answered' : 'unclear';
    q.answered.run(state, clip(text, 300), r.id, r.ts, JSON.stringify(d), row.id);
    console.log(`Analyst question ${row.key}: ${ans.action} → ${d.result}`);
    return;
  }
}

/* ------------------------------------------------------------ Ответ из портала */

/**
 * Владелец или админ уже знает ответ — отвечает прямо в карточке вопроса (вкладка «Аналитик», «Выясняет»):
 * тот же разбор, что у ответа в группе, но от его имени. Вопрос больше не задаётся (или не ждёт ответа в группе)
 */
const PORTAL_ACTIONS = {
  fresh: ['text'],
  overdue: ['returned', 'extended'],
  notissued: ['issued', 'cancelled', 'new_date'],
  wsext: ['yes', 'no'],
  tax: ['date', 'not_yet'],
  regbook: ['none'],
  repair_date: ['until', 'done'],
  repair_late: ['until', 'done'],
  noplate: ['plate'],
  msg: ['text']
};
const OPEN = new Set(['queued', 'asked', 'unclear']);
const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function answerInPortal(id, body, staff, now = Date.now()) {
  const row = q.byId.get(Number(id) || 0);
  if (!row) throw new HttpError(404, 'not_found');
  if (!OPEN.has(row.state)) throw new HttpError(409, 'not_open');
  const d = parse(row.data, {});
  const kind = kindOf(row, d);
  const action = String(body?.action || '');
  const by = staff.name || staff.email;
  const at = new Date(now).toISOString();
  const note = (text) => { d.answers = [...(d.answers || []), { at, by, text: clip(text, 300), portal: true }]; };
  const done = (state, text) => {
    note(text);
    d.portalBy = by;
    q.answered.run(state, clip(`${text} — ${by}, портал`, 300), null, at, JSON.stringify(d), row.id);
    return { state, result: d.result || null };
  };
  if (action === 'drop') { d.result = 'dropped'; return done('gone', 'больше не спрашивать'); }
  if (!(PORTAL_ACTIONS[kind] || []).includes(action)) throw new HttpError(400, 'bad_action');
  const date = ISO_RE.test(String(body?.date || '')) ? String(body.date) : null;

  if (kind === 'msg') {
    const text = String(body?.text || '').trim().slice(0, 1000);
    if (!text) throw new HttpError(400, 'text_required');
    if (!q.report.get(row.msg_id)) { q.setState.run('gone', JSON.stringify(d), row.id); return { state: 'gone' }; }
    msgAnswer(row, d, text);
    return done('answered', text);
  }

  if (kind === 'fresh') {
    const text = String(body?.text || '').trim().slice(0, 1000);
    if (!text) throw new HttpError(400, 'text_required');
    const report = q.report.get(row.msg_id);
    if (!report) { q.setState.run('gone', JSON.stringify(d), row.id); return { state: 'gone' }; }
    const before = d.missing || missingOf(report.kind, parse(report.data, {}), report.text);
    let res = amendReport(row.msg_id, text);
    let left = res ? missingOf(report.kind, parse(res.row.data, {}), res.row.text) : before;
    if (left.length && left.length === before.length) {
      const lines = await aiFresh(report.text, before, text, now);
      if (lines.length) {
        res = amendReport(row.msg_id, lines.join('\n')) || res;
        if (res) left = missingOf(report.kind, parse(res.row.data, {}), res.row.text);
      }
    }
    if (res) { invalidateStatuses(); invalidateFleet(); }
    d.filled = [...new Set([...(d.filled || []), ...before.filter((k) => !left.includes(k))])];
    d.missing = left;
    if (!left.length) { d.result = 'filled'; return done('answered', text); }
    note(text);
    q.setState.run(row.state, JSON.stringify(d), row.id);
    return { state: row.state, missing: left };
  }

  if (kind === 'tax') {
    if (action === 'date') {
      if (!date) throw new HttpError(400, 'date_required');
      if (!d.vehicleId || !getVehicle(d.vehicleId)) throw new HttpError(409, 'no_vehicle');
      setVehicleDocs(d.vehicleId, { taxUntil: date }, staff.email);
      invalidateFleet();
      d.result = 'date';
      return done('answered', `tax until ${date}`);
    }
    d.result = 'not_yet';
    return done('answered', 'not yet');
  }

  // Бронь без госномера: выбрали машину в портале — дописать «#госномер» в отчёт группы
  if (kind === 'noplate') {
    const out = await setBookingPlate(d.msgId || row.msg_id, body?.plate, staff, now);
    return { state: out.missing.length ? row.state : 'answered', missing: out.missing };
  }

  // Техпаспорта нет (у лизинговой компании, в банке) — больше не спрашивать полгода
  if (kind === 'regbook') {
    d.result = 'none';
    return done('answered', 'техпаспорта нет');
  }

  // Просрочка, «выдана?», продление в Автопрокате — как ответ в группе, но от имени отвечающего
  if ((action === 'extended' || action === 'new_date' || action === 'until') && !date) throw new HttpError(400, 'date_required');
  const ans = { action, date: action === 'issued' ? (date && date <= todayIso(new Date(now)) ? date : null) : date };
  // «✖ Отменили»: почему (и вернули ли предоплату) — из поля рядом с кнопкой; пусто — «причина не названа»
  if (action === 'cancelled') ans.text = String(body?.text || '').trim().slice(0, 500);
  const snap = await getPortalSnapshot().catch(() => null);
  const result = await applyOld(row, d, ans, snap, { email: staff.email, name: by });
  if (result !== 'done' && result !== 'followup') throw new HttpError(409, result);
  d.action = action;
  d.date = ans.date;
  d.result = result;
  return done('answered', `${action}${ans.date ? ` ${ans.date}` : ''}${ans.text ? ` — ${ans.text}` : ''}`);
}

/* ------------------------------------------------------------ Обход */

let running = false;

/** Один проход: ответы, просрочка вопросов, новые вопросы (не больше одного нового за проход) */
export async function scanQuestions(now = Date.now()) {
  if (running || !analystOn() || !analystTasks().questions) return { off: true };
  if (!(await groupOf())) return { off: true, noGroup: true };
  running = true;
  try {
    const nowIsoStr = new Date(now).toISOString();
    const old = await oldCandidates(now);
    const snap = old.snap || null;
    // 1. Ответы на заданные вопросы
    for (const row of q.inState.all('asked')) {
      const d = parse(row.data, {});
      const seen = d.seenTs || row.asked_at;
      const asFresh = row.fresh || d.kind === 'noplate';
      const reportId = asFresh ? row.msg_id || d.msgId : d.reportId;
      // Ответ фото (без подписи) — только на вопрос о налоге: фото нового документа
      const replies = q.replies.all(row.sent_id || '-', reportId || row.sent_id || '-', seen)
        .filter((r) => (String(r.text || '').trim() || ((d.kind === 'tax' || d.kind === 'regbook') && r.media_count > 0)) && !String(r.text || '').includes('[portal '));
      if (replies.length) {
        d.seenTs = replies[replies.length - 1].ts;
        if (asFresh) await freshAnswer(row.msg_id ? row : { ...row, msg_id: d.msgId }, d, replies, now);
        else await oldAnswer(row, d, replies, snap, now);
        continue;
      }
      // 2. Без ответа 2 рабочих часа — не повторяем
      if (workingMinutes(Date.parse(row.asked_at), now) >= EXPIRE_WORK_MIN) q.setState.run('expired', JSON.stringify(d), row.id);
    }
    // 3. Новые дела в очередь
    freshCandidates(now);
    for (const c of old.list || []) {
      if (q.byKey.get(c.key)) continue;
      q.add.run(nowIsoStr, c.key, c.deal || `car:${plateKey(c.data.plate)}`, c.msgId || null, c.data.plate, 0, oldText({ id: 0 }, c.data), JSON.stringify({ ...c.data, prio: c.prio }));
    }
    // Очередь: решённое или устаревшее — убрать
    const { docAskOpen } = await import('./analystDocs.js');
    const queued = q.inState.all('queued');
    for (const row of queued) {
      const d = parse(row.data, {});
      // Свежий — только пока отчёту меньше 2 часов; уточнение (после ответа) ждёт до суток
      const stale = d.kind === 'msg' ? (() => {
        const r = q.report.get(row.msg_id);
        return !r || now - Date.parse(r.ts) > MSG_KEEP_MS;
      })() : row.fresh ? (() => {
        const r = q.report.get(row.msg_id);
        return !r || now - Date.parse(r.ts) > (d.next ? DAY_MS : FRESH_MS) || !missingOf(r.kind, parse(r.data, {}), r.text).length;
      })() : !stillOpen(d, snap, now, docAskOpen);
      if (stale) q.setState.run('gone', JSON.stringify(d), row.id);
    }
    if (isDry()) return { asked: 0, dry: true };
    // 4. Свежий отчёт (сотрудник только что написал, чего-то не хватает) — уточнить сразу, в любое время
    //    и без перерыва: чем раньше, тем лучше (решение владельца 13.12)
    let asked = 0;
    for (const row of q.inState.all('queued')) {
      if (row.fresh && await askFresh(row, parse(row.data, {}), now)) asked += 1;
    }
    // 5. Новый вопрос о прошлой сделке отвлекает менеджера: только в рабочее время и не чаще раза в 2 часа
    if (!isWorkTime(now)) return { asked };
    const last = Date.parse(db.getSetting(LAST_KEY) || '') || 0;
    if (now - last < PAUSE_MS) return { asked, pause: true };
    // Налог — не больше 3 вопросов в день
    const dayStart = new Date(Date.parse(`${todayIso(new Date(now))}T00:00:00+07:00`)).toISOString();
    const taxFull = q.taxAsked.get(dayStart).n >= TAX_PER_DAY;
    const regFull = q.regAsked.get(dayStart).n >= REG_PER_DAY;
    const next = q.inState.all('queued').filter((row) => !row.fresh).map((row) => ({ row, d: parse(row.data, {}) }))
      .filter((x) => !(taxFull && x.d.kind === 'tax') && !(regFull && x.d.kind === 'regbook'))
      .sort((a, b) => ((a.d.prio ?? 0) - (b.d.prio ?? 0)) || (a.row.id - b.row.id))[0];
    if (!next) return { asked };
    const ok = await askOld(next.row, next.d, now);
    return { asked: asked + (ok ? 1 : 0) };
  } finally {
    running = false;
  }
}

/* ------------------------------------------------------------ Вопрос по гипотезе */

const thbEn = (n) => (n === null || n === undefined ? '—' : `${Number(n).toLocaleString('en-US')} THB`);
const carEn = (x) => [x?.model, x?.plate ? `#${x.plate}` : ''].filter(Boolean).join(' ');

/**
 * Вопрос в рабочую группу по гипотезе Аналитика — по-английски, без имён и телефонов клиентов
 * (только машина, даты, суммы и номера заявок)
 */
export function hypQuestionText(h) {
  const d = h.data || {};
  if (h.kind === 'status' && d.mode === 'service_done') return `${carEn(d)}: is the repair finished and is it free now? The portal still shows «service».`;
  if (h.kind === 'status' && d.mode === 'booking_dates') {
    // Только даты: какая бронь верная (без «портал / Автопрокат» — сотрудник знает факт, а не систему)
    const spans = [`${dm(d.portalFrom)}–${dm(d.portalTo)}`, `${dm(d.wsFrom)}–${d.wsTo ? dm(d.wsTo) : '…'}`];
    if (d.group && !d.eqP && !d.eqW) spans.push(`${dm(d.group.from)}–${dm(d.group.to)}`);
    const list = [...new Set(spans)].join(' or ');
    return `${carEn(d)}: which booking dates are right — ${list}?${d.touch ? ' Or are these two different bookings?' : ''} Or was the booking cancelled?`;
  }
  if (h.kind === 'status' && d.mode === 'book_overlap' && d.type === 'rent' && d.case === 'noshow') {
    // Аренда — факт (решение 18.12): спрашиваем только про бронь
    return `${carEn(d)}: on ${dm(d.a?.from)} another client took it until ${dm(d.a?.to)}. What about the booking ${dm(d.b?.from)}–${dm(d.b?.to)}: the client did not come (cancel it), or does the client need another vehicle?`;
  }
  if (h.kind === 'status' && d.mode === 'book_overlap' && d.type === 'rent') {
    return `${carEn(d)}: booking ${dm(d.b?.from)}–${dm(d.b?.to)} overlaps the current rental ${dm(d.a?.from)}–${dm(d.a?.to)}. Did the same client take it earlier (booking done), or is it another client who needs a different vehicle?`;
  }
  if (h.kind === 'status' && d.mode === 'book_overlap') {
    return `${carEn(d)}: two bookings overlap — ${dm(d.a?.from)}–${dm(d.a?.to)} and ${dm(d.b?.from)}–${dm(d.b?.to)}. Is one of them a duplicate (which dates are right), or are these two clients?`;
  }
  // Аренда без даты возврата: до какого числа (дата из Автопроката — без источника, решение 18.12)
  if (h.kind === 'status' && d.mode === 'rent_nodate') return `${carEn(d)}: the rental since ${dm(d.rentFrom)} has no return date. Is it until ${dm(d.wsUntil)}?`;
  if (h.kind === 'status' && d.mode === 'ws_rent') return `${carEn(d)}: is it rented now${d.fromOpen ? '' : ` since ${dm(d.from)}`}${d.to ? ` until ${dm(d.to)}` : ''}? The portal shows no rental. Or was the vehicle returned?`;
  if (h.kind === 'status' && d.mode === 'ws_booking') return `${carEn(d)}: is there a booking ${d.from || '?'} – ${d.to || d.seen || '?'}? It is only in Avtoprokat, not in the portal.`;
  if (h.kind === 'status') return `${carEn(d)}: the portal shows «${d.portalStatus || '?'}», Avtoprokat shows «${d.wsStatus || '?'}». Which is right now?`;
  if (h.kind === 'link') {
    const c = d.c || {};
    const reqs = (d.requests || []).slice(0, 3).map((r) => `#${r.id} ${r.model || ''} ${dm(r.from)}–${dm(r.to)}`.replace(/\s+/g, ' ').trim()).join('; ');
    return `${c.kind === 'rent' ? 'Rental' : 'Booking'} ${carEn(c)} ${dm(c.from)}–${dm(c.to)}: which client request is it? ${reqs}${reqs ? ' — or none of them?' : ''}`;
  }
  if (h.kind === 'merge') return `Requests ${(d.requests || []).map((r) => `#${r.id}`).join(', ')}: the same client? Merge into #${d.mainId}?`;
  if (h.kind === 'field') {
    const vals = (d.values || []).slice(0, 4).map((v) => String(v.value)).join(' or ');
    return `${carEn(d)}: ${d.field} — which is right: ${vals}?`;
  }
  if (h.kind === 'obs' && d.dateTypo) {
    const t = d.dateTypo;
    const span = (x) => `${x.from ? dm(x.from) : '…'}–${dm(x.to)}`;
    return `${carEn(d)}: the report of ${dm(todayIso(new Date(d.ts)))} says ${span(t.was)}. Is it ${span(t.now)} (wrong month)?`;
  }
  if (h.kind === 'pay') {
    const p = d.pay || {};
    const list = (d.rentals || []).slice(0, 3).map((r) => `${carEn(r)} ${dm(r.fromDay)}–${dm(r.toDay)}`).join('; ');
    return `Payment ${thbEn(p.thb)} on ${dm(p.day)}${p.who ? ` (${clip(p.who, 40)})` : ''}: which rental is it for? ${list}${list ? ' — or not a rental?' : ''}`;
  }
  if (h.kind === 'expense') {
    const e = d.expense || {};
    const list = (d.cars || []).slice(0, 3).map(carEn).join(', ');
    return `Expense ${thbEn(e.thb)}${e.category ? ` (${e.category})` : ''} on ${dm(e.date)}: which car? ${list}${list ? ' — or not a car expense?' : ''}`;
  }
  if (h.kind === 'money') {
    const r = d.rental || {};
    return `${carEn(r)} rental ${dm(r.fromDay)}–${dm(r.toDay)}: contract ${thbEn(d.contract)}, group report ${thbEn(d.group)}, portal ${thbEn(d.received)}, accountant ${thbEn(d.acc)}. Which sum is right?`;
  }
  return 'Please check this case.';
}

/**
 * «Проверь ещё → спросить в группе»: вопрос в очередь (вне очереди старых дел, но по правилам вопросов:
 * 10:00–19:00, перерыв 2 часа между вопросами о прошлых сделках). Уже спрошено и ждёт ответа — второй не ставим
 */
export async function queueHypQuestion(h, staff = null) {
  if (!analystOn() || !analystTasks().questions) throw new HttpError(409, 'questions_off');
  if (!(await groupOf())) throw new HttpError(409, 'no_group');
  const deal = `hyp:${h.id}`;
  const open = q.hypOpen.get(deal);
  if (open) return { questionId: open.id, state: open.state, already: true, dry: isDry() };
  const { paramsOf } = await import('./analystReason.js');
  const p = paramsOf(h.kind, h.data || {});
  // Сообщений может быть два (аренда и бронь) — вопрос отвечает на первое (аренду)
  const msg = String(p.msg || '').split(',')[0] || null;
  const n = q.hypCount.get(deal).n + 1;
  const data = { kind: 'hyp', hypId: h.id, plate: p.plate || null, msg, what: carEn(h.data?.c || h.data?.rental || h.data || {}),
    body: hypQuestionText(h), prio: -1, by: staff?.name || staff?.email || null };
  const info = q.add.run(nowIso(), `${deal}:${n}`, deal, msg, p.plate || null, 0, oldText({ id: 0 }, data), JSON.stringify(data));
  const now = Date.now();
  const last = Date.parse(db.getSetting(LAST_KEY) || '') || 0;
  return { questionId: Number(info.lastInsertRowid) || null, state: 'queued', dry: isDry(), workTime: isWorkTime(now),
    pauseUntil: now - last < PAUSE_MS ? new Date(last + PAUSE_MS).toISOString() : null };
}

/**
 * Разово (#440): ответы «отменили» / «новая дата» на «выдали?» за последние дни остались строкой ⚠ —
 * тогда Аналитик сам бронь не трогал. Сделать сейчас, если бронь ещё открыта (запланирована, ждёт, не выдана).
 * [«#7323 cancel → done»]
 */
export async function reapplyBookingAnswers(now = Date.now(), days = 14) {
  const snap = await getPortalSnapshot().catch(() => null);
  const rows = db.raw.prepare("SELECT * FROM analyst_questions WHERE state = 'answered' AND answered_at >= ? ORDER BY id")
    .all(new Date(now - days * DAY_MS).toISOString());
  const out = [];
  for (const row of rows) {
    const d = parse(row.data, {});
    if (d.kind !== 'notissued' || d.result !== 'followup' || !['cancelled', 'new_date'].includes(d.action)) continue;
    const last = (d.answers || [])[(d.answers || []).length - 1] || {};
    const who = last.portal || d.portalBy ? { email: BY.email, name: d.portalBy || last.by || '' } : null;
    const car = (snap?.cars || []).find((c) => plateKey(c.plate) === plateKey(d.plate)) || null;
    const vehicle = car?.vehicleId ? getVehicle(car.vehicleId) : null;
    const ans = { action: d.action, date: d.date || null, text: who ? String(row.answer || '').replace(/^cancelled\s*(—\s*)?/i, '') : last.text || row.answer || '' };
    const res = await bookingByAnswer(row, d, ans, car, vehicle, who).catch((err) => { console.error(`One-off #440 question ${row.id}:`, err.message); return 'error'; });
    if (res === 'done') {
      d.result = 'done';
      q.setState.run('answered', JSON.stringify(d), row.id);
    }
    out.push(`#${row.plate || '?'} ${d.action} → ${res}`);
  }
  return out;
}

/* ------------------------------------------------------------ ⚠ и вкладка */

/** ⚠ (продажи): непонятный ответ в группе; «отменили» / «новая дата» — внести в карточку */
export function questionProblems(tx, now = Date.now()) {
  if (!analystOn()) return [];
  const out = [];
  for (const row of q.since.all(new Date(now - UNCLEAR_SHOW_MS).toISOString())) {
    const d = parse(row.data, {});
    const target = { tab: 'fleet', q: row.plate || '' };
    const what = d.what || (row.plate ? `#${row.plate}` : '—');
    if (row.state === 'unclear') {
      // Ответ про налог — к документам (как само предупреждение о налоге), остальное — продажам
      const where = d.kind === 'tax' || d.kind === 'regbook' ? { group: 'docs' } : { dept: 'sales', group: 'bookings' };
      out.push({ ...where, code: 'analyst_unclear', level: 'warning', target,
        title: tx.t('analystQ.unclear', { what }), detail: tx.t('analystQ.unclearDetail', { answer: clip(row.answer, 200) }) });
    } else if (row.state === 'answered' && d.result === 'followup') {
      out.push({ dept: 'sales', group: 'bookings', code: 'analyst_followup', level: 'warning', target,
        title: tx.t(d.action === 'cancelled' ? 'analystQ.cancelled' : 'analystQ.newDate', { what, date: dm(d.date) }),
        detail: tx.t('analystQ.followupDetail', { answer: clip(row.answer, 200) }) });
    }
  }
  return out;
}

/** Для вкладки «🔎 Аналитик»: { questions: { on, list } } */
/** Вопрос в группе для вкладки и окна: без пометки [portal #…], в одну строку */
const kindOf = (r, d) => (d.kind === 'msg' ? 'msg' : r.fresh ? 'fresh' : d.kind || null);

function questionRow(r) {
  const d = parse(r.data, {});
  const kind = kindOf(r, d);
  // Свежий вопрос — к отчёту группы: его текст виден в карточке (на что отвечать)
  const rep = (r.fresh || d.kind === 'noplate') && r.msg_id ? q.report.get(r.msg_id) : null;
  return { id: r.id, at: r.asked_at || r.at, plate: r.plate || '', text: String(r.question || '').replace(/\n?\[portal[^\]]*\]\s*$/, '').replace(/\n/g, ' '),
    state: r.state, answer: r.answer || '', tries: d.tries || 0, task: d.task || null,
    kind, what: d.what || null, missing: d.missing || [], until: d.until || null, from: d.from || null, to: d.to || null,
    wsUntil: d.wsUntil || null, portalUntil: d.portalUntil || null, hypId: d.hypId || null, vehicleId: d.vehicleId || null,
    msgId: r.fresh ? r.msg_id : d.reportId || d.msgId || d.msg || null, result: d.result || null,
    free: d.free ? { model: d.free.model, free: (d.free.free || []).slice(0, 8) } : null,
    answers: (d.answers || []).slice(-6).map((a) => ({ at: a.at, by: a.by || '', text: a.text || '', portal: Boolean(a.portal) })),
    report: rep ? { at: rep.ts, by: rep.author_name || '', text: String(rep.text || '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 700), kind: rep.kind } : null,
    actions: PORTAL_ACTIONS[kind] || [] };
}

export function questionsView() {
  const on = analystOn() && analystTasks().questions;
  const list = q.recent.all(60).filter((r) => r.state !== 'gone').slice(0, 40).map(questionRow);
  return { questions: { on, list } };
}

/** Вопрос, по ответу на который Аналитик что-то внёс (from: «answer:ID») — для окна «почему так решил» */
export function questionOfAnswer(from) {
  const m = /^answer:(\d+)$/.exec(String(from || ''));
  const r = m ? q.byId.get(Number(m[1])) : null;
  return r ? questionRow(r) : null;
}

let timer = null;
export function startAnalystQuestions() {
  if (timer) return;
  const run = () => scanQuestions().catch((err) => console.error('Analyst questions failed:', err.message));
  setTimeout(run, 4 * 60 * 1000).unref();
  timer = setInterval(run, 2 * 60 * 1000);
  timer.unref();
}
