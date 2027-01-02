/**
 * ============================================================================
 * 🔎 Аналитик ⑦ — действия в портале по сообщениям группы, ремонтам и агентам (решение владельца 13.12)
 * ============================================================================
 * Цель Аналитика — свести предупреждения к нулю: уточнить факты и внести их в портал.
 *
 * kind 'act' — действие в портале (mode):
 *  - repair_until   — техника в ремонте до даты: «отдали в ремонт, готово через 4–5 дней» или дата
 *                     в группе для ремонта без даты;
 *  - repair_done    — ремонт закончен («готово», «вышла из ремонта»);
 *  - service_book   — запись в сервисную книжку («поменяли масло и фильтр, следующее ТО на 61 000 км»);
 *  - breakdown      — поломка у клиента: сначала задача менеджеру (замена техники клиенту), когда менеджер
 *                     её закрыл — заявка механику на ремонт в «🔧 Сервис»;
 *  - delivery       — «отвезти #5611…»: задача курьеру (видна в его «Мой маршрут»);
 *  - repair_overlap — ремонт задевает бронь или аренду: только вопрос («перенести бронь на #…» — задача
 *                     менеджеру, клиент должен согласиться; «ремонт до дня перед бронью»; «решу сам»);
 *  - agent          — «Agent» в отчёте без имени: какой агент (номер клиента у агента, заявка агента с той же
 *                     моделью и датами, имя в тексте).
 * kind 'cash' — деньги из сообщения группы: Аналитик сам НИКОГДА не вносит. Вопрос в «Ждут вас → 💰 Финансы»:
 *   «Внести» открывает обычное окно «＋ Операция» с суммой, статьёй и машиной, сохраняет человек.
 *
 * Уверен (≥ порога) — делает сам, в журнале «Почему так» и «Отменить»; не уверен — спрашивает владельца и админа.
 * Клиентам ничего не пишет; в группу — только вопросы с меткой [portal …] (analystQuestions.js).
 * ============================================================================
 */
import * as db from './db.js';
import { agentCodes } from './marketing.js';
import { nowIso, DAY_MS } from './util.js';
import { HttpError } from './http.js';
import { getVehicle, vehicleByPlate, setRepair, restoreRepair, catalogMap } from './fleetStore.js';
import { addStatusEvent, undoEvent, setEventWa, invalidateStatuses, StatusError } from './vehicleStatus.js';
import { invalidateFleet, plateKey } from './fleet.js';
import { activeStaff } from './access.js';
import { roleOf } from './roles.js';
import { todayIso } from './dates.js';
import { SWAP_RULES, swapProposals } from './analystSwap.js';

export const ACT_RULES = { act_msg: 90, repair_group_date: 92, repair_overlap: 60, agent_detect: 92, cash_msg: 80, ...SWAP_RULES };
export const ACT_MODES = ['repair_until', 'repair_done', 'service_book', 'breakdown', 'delivery', 'repair_overlap', 'agent'];
const BY = { email: 'ai:analyst', name: '🔎 Аналитик' };
const OK_AFTER_MS = 7 * DAY_MS;
const BKK_MS = 7 * 3600000;
const WORKS = ['oil', 'oil_filter', 'air_filter', 'brakes', 'tires', 'other'];

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const dayOfMs = (ms) => new Date(ms + BKK_MS).toISOString().slice(0, 10);
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const dm = (day) => (day ? `${day.slice(8, 10)}.${day.slice(5, 7)}` : '…');
const modelOf = (v) => (v ? v.clientModel || [v.brand, v.model].filter(Boolean).join(' ') : '');
const num = (v) => { const n = Number(String(v ?? '').replace(/[\s,]/g, '')); return Number.isFinite(n) ? n : 0; };

let Q = null;
const q = () => Q || (Q = {
  bookRec: db.raw.prepare('SELECT id, deleted FROM vehicle_service WHERE source = ? ORDER BY id DESC LIMIT 1'),
  // Сообщения группы о технике после начала ремонта — дата «до» («until 20.12», «ready in 4 days»)
  plateMsgs: db.raw.prepare(`SELECT m.id, m.ts, m.author_name, m.text FROM wa_messages m
    WHERE m.id IN (SELECT message_id FROM wa_message_plates WHERE plate = ? OR plate = ?) AND m.status != 'ignored'
      AND m.ts > ? AND instr(COALESCE(m.text, ''), '[portal ') = 0 ORDER BY m.ts DESC LIMIT 20`),
  agentReqs: db.raw.prepare(`SELECT id, source_ref, model, date_from, date_to, client_phone, created_at FROM requests
    WHERE source_ref IN (SELECT value FROM json_each(?)) AND created_at >= ? AND merged_into IS NULL ORDER BY id DESC LIMIT 50`),
  markByRef: db.raw.prepare('SELECT * FROM agent_marks WHERE ref = ?'),
  actKey: db.raw.prepare('SELECT 1 FROM analyst_actions WHERE key = ? LIMIT 1')
});

/** Сотрудник по роли: тот, у кого есть Telegram, иначе первый */
function staffOfRole(role) {
  const list = activeStaff().filter((s) => s.email && roleOf({ role: s.roleId }) === role);
  return list.find((s) => s.telegramId) || list[0] || null;
}

/** Сотрудник — автор сообщения группы (по номеру WhatsApp) */
async function staffOfAuthor(author) {
  const { tail9 } = await import('./phoneMatch.js');
  const t = tail9(author);
  if (!t) return null;
  return activeStaff().find((s) => s.phones.some((p) => tail9(p) === t)) || null;
}

/* ------------------------------------------------------------ Из сообщения группы */

/**
 * Предложение по сообщению, которое Наблюдатель не понял (или понял не до конца): a — ответ ИИ (action, until, works…).
 * old — сообщению больше 2 дней: тогда только сервисная книжка (остальное уже не новость).
 * null — делать нечего (нет машины, дата в прошлом, уже сделано)
 */
export function fromMessage(row, a, { now = Date.now(), old = false, conf = 0 } = {}) {
  const action = String(a.action || 'none');
  const plate = String(a.plate || '').match(/\d{2,5}/)?.[0] || '';
  const v = plate ? vehicleByPlate(plate) : null;
  const base = {
    messageId: row.id, ts: row.ts, author: clip(row.author_name, 40) || null, text: clip(row.text, 600),
    plate: v?.plate || plate || null, model: modelOf(v) || null, vehicleId: v?.id || null, aiWhy: clip(a.why, 240) || null, aiConf: conf
  };
  const key = (mode) => `act:${mode}:${row.id}`;
  const prop = (mode, extra, rule = 'act_msg', ask = false) => ({ key: key(mode), rule, kind: 'act', target: `msg:${row.id}`, confidence: conf, ask, data: { ...base, mode, ...extra } });
  const today = todayIso(new Date(now));
  if (action === 'service') {
    if (!v) return null;
    const works = (Array.isArray(a.works) ? a.works : []).filter((w) => WORKS.includes(w));
    const nextKm = num(a.nextKm) || null;
    const km = num(a.km) || null;
    if (!works.length && !nextKm) return null;
    const day = dayOfMs(Date.parse(row.ts));
    return prop('service_book', { day: day > today ? today : day, km, works, nextKm });
  }
  if (old) return null;
  if (action === 'repair_until') {
    if (!v || !isDay(a.until) || a.until < today) return null;
    if (v.repair === 'in_repair' && v.repairUntil === a.until) return null;
    return prop('repair_until', { until: a.until, wasRepair: v.repair, wasUntil: v.repairUntil || null });
  }
  if (action === 'repair_done') {
    if (!v || v.repair !== 'in_repair') return null;
    return prop('repair_done', { msgAt: row.ts });
  }
  if (action === 'breakdown') {
    if (!v) return null;
    return prop('breakdown', { problem: clip(a.question || a.why, 200) || null, authorPhone: row.author || null });
  }
  if (action === 'delivery') {
    const when = isDay(a.from) ? a.from : isDay(a.to) ? a.to : null;
    if (when && when < today) return null;
    return prop('delivery', { when, amount: num(a.amount) || null, currency: a.currency || null });
  }
  if (action === 'money') {
    const amount = num(a.amount);
    if (!(amount > 0)) return null;
    return {
      key: `cash:${row.id}`, rule: 'cash_msg', kind: 'cash', target: `msg:${row.id}`, confidence: conf, ask: true,
      data: { ...base, amount, currency: /^[A-Z]{3}$/.test(String(a.currency || '')) ? a.currency : 'THB', dir: a.dir === 'in' ? 'in' : 'out',
        category: clip(a.category, 30) || 'other', day: dayOfMs(Date.parse(row.ts)) }
    };
  }
  return null;
}

/* ------------------------------------------------------------ Шаг 3: ремонты */

// «until 20.12», «до 20.12», «ready 20/12» — дата; «4–5 days», «через 4-5 дней», «in 3 days» — дни от сообщения (берём большее)
const DAYS_RE = /(?:in|через|ready in|готов[аоы]? через)?\s*(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?\s*(?:days?|дн(?:ей|я)?|วัน)/i;
const UNTIL_RE = /\b(until|till|to|ready|done by|до|готов[аоы]?(?:\s+к)?)\b/i;

/** Дата окончания ремонта в тексте сообщения (или null) */
export async function repairUntilIn(text, ts) {
  const s = String(text || '');
  const { parseDate } = await import('./journal/parse.js');
  const base = dayOfMs(Date.parse(ts));
  if (UNTIL_RE.test(s)) {
    const d = parseDate(s, new Date(Date.parse(ts)));
    if (d && d >= base) return d;
  }
  const m = DAYS_RE.exec(s);
  if (m) {
    const n = Math.max(Number(m[1]) || 0, Number(m[2]) || 0);
    if (n >= 1 && n <= 60) return addDays(base, n);
  }
  return null;
}

const ENDS_REPAIR = new Set(['rent_ends_repair', 'group_service_done', 'swap_back']);

/**
 * Ремонт без даты — ищет дату в группе (сообщения о технике после начала ремонта): нашёл — ставит сам (92);
 * не нашёл — вопрос механику в группе задаёт analystQuestions.js. Ремонт поперёк брони — вопрос владельцу
 */
export async function repairProposals(snap, now, props, hyps) {
  const { repairStarts } = await import('./vehicleStatus.js');
  const starts = repairStarts();
  const today = todayIso(new Date(now));
  const cat = catalogMap();
  // Пересадка: первая машина ушла в сервис, клиента вернули на неё — ремонт закончен (analystSwap.js)
  try { swapProposals(snap, now, props); } catch (err) { console.error('Analyst swaps:', err.message); }
  // Ремонт этой машины Аналитик снимает сам на этом же обходе — ни даты, ни «задевает аренду» не спрашиваем
  const ending = new Set(props.filter((p) => ENDS_REPAIR.has(p.rule) && !q().actKey.get(p.key)).map((p) => p.target));
  for (const car of snap?.cars || []) {
    const r = car.repair;
    if (!r || !car.vehicleId) continue;
    const pk = plateKey(car.plate);
    if (ending.has(`car:${pk}`)) continue;
    if (r.noDate) {
      const start = starts.get(pk) || Date.parse(r.from || '') || now - 30 * DAY_MS;
      for (const m of q().plateMsgs.all(car.plate, pk, new Date(start - 3600000).toISOString())) {
        const until = await repairUntilIn(m.text, m.ts);
        if (!until || until < today) continue;
        props.push({ key: `act:repair_until:${pk}:${m.id}`, rule: 'repair_group_date', kind: 'act', target: `car:${pk}`, confidence: ACT_RULES.repair_group_date,
          data: { mode: 'repair_until', plate: car.plate, model: car.model || '', vehicleId: car.vehicleId, until, messageId: m.id, ts: m.ts,
            author: clip(m.author_name, 40) || null, text: clip(m.text, 400), wasRepair: 'in_repair', wasUntil: null, src: 'group_date' } });
        break;
      }
    }
    const overlap = overlapOf(car);
    if (overlap) hyps.push(overlapHyp(car, overlap, snap, cat, today));
  }
}

/** Бронь или аренда, которую задевает ремонт: { other, svc } */
function overlapOf(car) {
  const plan = car.plan || [];
  for (const [i, j] of car.conflicts || []) {
    const svc = plan[i]?.kind === 'service' ? plan[i] : plan[j]?.kind === 'service' ? plan[j] : null;
    if (!svc) continue;
    const other = svc === plan[i] ? plan[j] : plan[i];
    if (other && (other.kind === 'reserve' || other.kind === 'rent')) return { svc, other };
  }
  return null;
}

const priceOf = (cat, model) => { const e = cat.get(model); return e?.pricePerDay || e?.priceFrom || null; };
const freeFor = (car, from, to) => !car.repair && !(car.plan || []).some((p) => p.kind !== 'free' && String(p.from) < to && String(p.to) > from);

/** Вопрос «ремонт задевает бронь»: свободная такая же модель (или того же типа, цена ±20 %), сократить ремонт, решу сам */
function overlapHyp(car, { svc, other }, snap, cat, today) {
  const from = String(other.from || '');
  const to = String(other.to || from);
  const price = priceOf(cat, car.model);
  const same = [];
  const near = [];
  for (const c of snap.cars || []) {
    if (c === car || !c.vehicleId || !freeFor(c, from, to)) continue;
    if (c.model && c.model === car.model) same.push(c);
    else if (c.type && c.type === car.type) {
      const p = priceOf(cat, c.model);
      if (!price || !p || Math.abs(p - price) <= price * 0.2) near.push(c);
    }
  }
  const variants = [...same, ...near].slice(0, 4).map((c) => ({ plate: c.plate, model: c.model || '', same: c.model === car.model }));
  const bookDay = from.slice(0, 10);
  const shortUntil = isDay(bookDay) ? addDays(bookDay, -1) : null;
  const pk = plateKey(car.plate);
  return {
    key: `act:repair_overlap:${pk}:${bookDay}`, rule: 'repair_overlap', kind: 'act', target: `car:${pk}`, confidence: ACT_RULES.repair_overlap,
    data: {
      mode: 'repair_overlap', plate: car.plate, model: car.model || '', vehicleId: car.vehicleId, until: car.repair?.until || String(svc.to || '').slice(0, 10) || null,
      what: other.kind, from: bookDay, to: to.slice(0, 10), client: other.client?.name || null,
      variants, shortUntil: shortUntil && shortUntil >= today ? shortUntil : null, sig: `${pk}:${bookDay}:${car.repair?.until || ''}`,
      best: variants[0] ? `move:${variants[0].plate}` : 'self'
    }
  };
}

/* ------------------------------------------------------------ Шаг 4: «какой агент?» */

/**
 * Брони с «Agent» без имени: номер клиента — у агента в «своих клиентах», заявка агента с той же моделью и датами,
 * часть имени в тексте. Один уверенный — отмечает сам (92); иначе вопрос с агентами и «Не агент»
 */
export async function agentProposals(now, props, hyps) {
  const { agentsList, agentsByName } = await import('./agentMarks.js');
  const { ownClientTails } = await import('./agentClients.js');
  const { tail9 } = await import('./phoneMatch.js');
  const agents = agentsList();
  if (!agents.length) return;
  const asks = db.raw.prepare("SELECT * FROM agent_marks WHERE state = 'ask' ORDER BY report_at DESC LIMIT 50").all();
  for (const m of asks) {
    const why = new Map();
    const add = (a, reason) => { if (!why.has(a.sourceId)) why.set(a.sourceId, { agent: a, reasons: [] }); why.get(a.sourceId).reasons.push(reason); };
    if (m.hint) for (const a of agentsByName(m.hint, agents)) add(a, 'name');
    const t = tail9(m.contact);
    if (t) {
      for (const a of agents) {
        const staff = activeStaff().find((s) => s.email === a.email);
        if (staff && ownClientTails(staff).has(t)) add(a, 'client');
      }
    }
    const since = new Date(Date.parse(m.report_at || nowIso()) - 30 * DAY_MS).toISOString();
    for (const a of agents) {
      const hit = q().agentReqs.all(agentCodes(a.sourceCode), since).find((r) => (r.date_from && m.date_from && r.date_from.slice(0, 10) === String(m.date_from).slice(0, 10))
        && (!m.model || !r.model || String(r.model).toLowerCase() === String(m.model).toLowerCase()));
      if (hit) add(a, `request:${hit.id}`);
    }
    const list = [...why.values()].sort((x, y) => y.reasons.length - x.reasons.length);
    const strong = list.filter((x) => x.reasons.some((r) => r === 'client' || r.startsWith('request:')));
    const base = { mode: 'agent', ref: m.ref, plate: String(m.plates || '').split(',')[0] || null, model: m.model || null,
      from: m.date_from || null, to: m.date_to || null, hint: m.hint || null, author: m.author_name || null };
    const key = `act:agent:${m.ref}`;
    if (strong.length === 1 && list.length === 1) {
      const x = strong[0];
      props.push({ key, rule: 'agent_detect', kind: 'act', target: `deal:${m.ref}`, confidence: ACT_RULES.agent_detect,
        data: { ...base, agentId: String(x.agent.sourceId), agentName: x.agent.name, reasons: x.reasons } });
      continue;
    }
    const options = [...list.map((x) => ({ id: String(x.agent.sourceId), name: x.agent.name, reasons: x.reasons })),
      ...agents.filter((a) => !why.has(a.sourceId)).map((a) => ({ id: String(a.sourceId), name: a.name, reasons: [] }))].slice(0, 8);
    hyps.push({ key, rule: 'agent_detect', kind: 'act', target: `deal:${m.ref}`, confidence: list.length ? 70 : 40,
      data: { ...base, agents: options, best: list[0] ? String(list[0].agent.sourceId) : 'none' } });
  }
}

/* ------------------------------------------------------------ В силе, сделать, отменить */

/** Ещё в силе? (перед действием и для уборки вопросов) */
export function actStillValid(d, snap = null) {
  const v = d.vehicleId ? getVehicle(d.vehicleId) : null;
  if (d.mode === 'repair_until') return Boolean(v) && !(v.repair === 'in_repair' && v.repairUntil === d.until) && d.until >= todayIso();
  if (d.mode === 'repair_done') return Boolean(v) && v.repair === 'in_repair';
  if (d.mode === 'service_book') { const r = q().bookRec.get(`group:${d.messageId}`); return Boolean(v) && !r; }
  if (d.mode === 'breakdown' || d.mode === 'delivery') return !d.taskId;
  if (d.mode === 'agent') return q().markByRef.get(d.ref)?.state === 'ask';
  if (d.mode === 'repair_overlap') {
    const car = (snap?.cars || []).find((c) => plateKey(c.plate) === plateKey(d.plate));
    if (!snap) return true;
    const o = car ? overlapOf(car) : null;
    return Boolean(o) && String(o.other.from || '').slice(0, 10) === d.from;
  }
  return false;
}

/** Сделать (by — Аналитик или ответивший владелец / админ). В d — что нужно для «Отменить». true — сделано */
export async function actApply(d, by, answer = null) {
  const v = d.vehicleId ? getVehicle(d.vehicleId) : null;
  const note = `🔎 Аналитик: в рабочей группе «${clip(d.text, 120)}»${d.about ? ' · срок примерный' : ''}`;
  if (d.mode === 'repair_until') {
    if (!v || !isDay(d.until)) return false;
    // После пересадки машина в сервисе с этого отчёта, а не с проверки (секунда — чтобы аренду закрыла пересадка)
    const began = d.src === 'swap' && Date.parse(d.ts) ? Date.parse(d.ts) + 1000 : null;
    d.before = { repair: v.repair, until: v.repairUntil || null };
    if (v.repair !== 'in_repair') {
      try {
        const ev = addStatusEvent(v, { kind: 'service', to: d.until, note }, by, began || Date.now());
        setEventWa(ev.id, 'off');
        d.eventId = ev.id;
      } catch (err) {
        if (err instanceof StatusError) return false;
        throw err;
      }
    }
    // Ремонт уже стоял: дату люди назвали в час сообщения, а не сейчас (после него машину могли выдать)
    d.logId = setRepair(v.id, 'in_repair', by.email, d.until, began ? new Date(began).toISOString() : v.repair === 'in_repair' && by.email === BY.email ? d.ts || null : null) || null;
    d.logBy = by.email;
    invalidateFleet();
    invalidateStatuses();
    return true;
  }
  if (d.mode === 'repair_done') {
    const { applyStatusOption } = await import('./analystStatus.js');
    let done = null;
    try { done = applyStatusOption({ act: 'end_service' }, { car: null, d: { vehicleId: d.vehicleId, msgAt: d.msgAt || d.ts }, by, note }); } catch (err) {
      if (err instanceof StatusError) return false;
      throw err;
    }
    if (!done) return false;
    Object.assign(d, done);
    invalidateFleet();
    return true;
  }
  if (d.mode === 'service_book') {
    if (!v) return false;
    const { addServiceRecord, CareError } = await import('./vehicleCare.js');
    const works = (d.works || []).filter((w) => w !== 'other');
    try {
      const rec = addServiceRecord(v.id, { day: d.day, km: d.km ?? '', works, other: (d.works || []).includes('other') ? clip(d.text, 120) : '',
        note: [d.nextKm ? `next service ${Number(d.nextKm).toLocaleString('en-US')} km` : '', `🔎 ${clip(d.text, 200)}`].filter(Boolean).join(' · ') }, { email: by.email, name: by.name }, `group:${d.messageId}`);
      d.recordId = rec.id;
    } catch (err) {
      if (err instanceof CareError) return false;
      throw err;
    }
    invalidateFleet();
    return true;
  }
  if (d.mode === 'breakdown') {
    // Сначала менеджеру: клиенту нужна замена. Заявку механику Аналитик поставит, когда менеджер закроет задачу
    const author = await staffOfAuthor(d.authorPhone);
    const manager = author && ['manager', 'admin', 'owner'].includes(roleOf({ role: author.roleId })) ? author : staffOfRole('manager');
    const what = [d.model, d.plate ? `#${d.plate}` : ''].filter(Boolean).join(' ');
    d.taskId = await newTask({
      title: `🔧 ${what}: поломка у клиента — решите замену`,
      details: [`В рабочей группе${d.author ? ` (${d.author})` : ''}: «${clip(d.text, 400)}».`, '',
        'Клиенту нужна другая техника: предложите замену и выдайте её.',
        'Когда закроете эту задачу, Аналитик сам поставит механику заявку на ремонт в «🔧 Сервис».'].join('\n'),
      priority: 'high'
    }, manager?.email || '');
    d.assignee = manager?.name || null;
    return Boolean(d.taskId);
  }
  if (d.mode === 'delivery') {
    const courier = staffOfRole('courier');
    const what = [d.model, d.plate ? `#${d.plate}` : ''].filter(Boolean).join(' ') || '—';
    d.taskId = await newTask({
      title: `🚚 Доставка ${what}${d.when ? ` ${dm(d.when)}` : ''}`,
      details: [`В рабочей группе${d.author ? ` (${d.author})` : ''}: «${clip(d.text, 400)}».`,
        d.amount ? `Получить: ${Number(d.amount).toLocaleString('en-US')} ${d.currency || 'THB'}.` : ''].filter(Boolean).join('\n'),
      due: d.when || null, priority: 'normal'
    }, courier?.email || '');
    d.assignee = courier?.name || null;
    return Boolean(d.taskId);
  }
  if (d.mode === 'agent') {
    const { agentsList, setMark } = await import('./agentMarks.js');
    const id = String(answer || d.agentId || '');
    const agent = agentsList().find((a) => String(a.sourceId) === id);
    if (!agent) return false;
    const m = q().markByRef.get(d.ref);
    if (!m || m.state !== 'ask') return false;
    setMark({ ref: d.ref, kind: m.kind, plates: String(m.plates || '').split(',').filter(Boolean), model: m.model, from: m.date_from, to: m.date_to,
      contact: m.contact, clientName: m.client_name }, agent, by, by.email === BY.email ? 'analyst' : 'manual');
    d.agentId = id;
    d.agentName = agent.name;
    return true;
  }
  return false;
}

async function newTask(body, assigneeEmail) {
  const { createTask, TaskError } = await import('./internalRequests.js');
  try {
    return (await createTask(BY, { ...body, assigneeEmail }, { quiet: true })).id;
  } catch (err) {
    if (!(err instanceof TaskError) || err.code !== 'bad_assignee') throw err;
    return (await createTask(BY, { ...body, assigneeEmail: '' }, { quiet: true })).id;
  }
}

/** «Отменить» (владелец, админ) */
export async function actUndo(d, staff) {
  const by = { email: staff.email, name: staff.name || staff.email };
  if (d.mode === 'repair_until') {
    if (d.eventId) { try { undoEvent(d.eventId, staff); } catch { /* уже отменено */ } }
    if (d.vehicleId && d.before) restoreRepair(d.vehicleId, d.before.repair, d.before.until, { logId: d.logId, logBy: d.logBy || BY.email, by: staff.email });
  } else if (d.mode === 'repair_done') {
    const { undoEndService } = await import('./analystStatus.js');
    undoEndService(d, staff);
  } else if (d.mode === 'service_book' && d.recordId) {
    const { deleteServiceRecord } = await import('./vehicleCare.js');
    try { deleteServiceRecord(d.recordId, staff, true); } catch { /* уже удалена */ }
  } else if ((d.mode === 'breakdown' || d.mode === 'delivery') && d.taskId) {
    const { dropTask } = await import('./internalRequests.js');
    await dropTask(d.taskId, by, '🔎 Аналитик: действие отменено');
  } else if (d.mode === 'agent' && d.ref) {
    const { reaskMark } = await import('./agentMarks.js');
    reaskMark(d.ref, by);
  }
  invalidateFleet();
  invalidateStatuses();
}

/* ------------------------------------------------------------ Вопросы владельцу и админу */

/** Допустимые ответы: да / нет; агент — его номер или «none»; ремонт поперёк брони — move:<номер> / shorten / self */
export const ACT_ANSWERS = (h, a) => {
  const d = h.data || {};
  if (h.kind === 'cash') return ['yes', 'no'].includes(a);
  if (d.mode === 'agent') return a === 'none' || (d.agents || []).some((x) => x.id === a) || a === d.agentId;
  if (d.mode === 'repair_overlap') return a === 'self' || (a === 'shorten' && Boolean(d.shortUntil)) || (d.variants || []).some((x) => `move:${x.plate}` === a);
  return ['yes', 'no'].includes(a);
};

/**
 * Ответ владельца или админа. formDone — окно «＋ Операция» уже сохранено (деньги): только записать ответ.
 * Возвращает { yes, applied }
 */
export async function actDecide(h, a, by, { formDone = false } = {}) {
  const d = h.data;
  if (h.kind === 'cash') {
    if (a === 'yes' && !formDone) throw new HttpError(409, 'use_form');
    return { yes: a === 'yes', applied: a === 'yes' ? { form: true } : null };
  }
  if (d.mode === 'agent') {
    if (a === 'none') {
      const { clearMark } = await import('./agentMarks.js');
      clearMark(d.ref, by, 'manual');
      return { yes: false, applied: { none: true } };
    }
    if (!(await actApply(d, by, a))) throw new HttpError(409, 'gone');
    return { yes: true, applied: { agent: d.agentName } };
  }
  if (d.mode === 'repair_overlap') {
    if (a === 'self') return { yes: false, applied: null };
    if (a === 'shorten') {
      const v = getVehicle(d.vehicleId);
      if (!v || !d.shortUntil) throw new HttpError(409, 'gone');
      d.before = { repair: v.repair, until: v.repairUntil || null };
      d.logId = setRepair(v.id, 'in_repair', by.email, d.shortUntil) || null;
      invalidateFleet();
      invalidateStatuses();
      return { yes: true, applied: { until: d.shortUntil } };
    }
    const plate = a.slice(5);
    const what = d.what === 'rent' ? 'аренду' : 'бронь';
    d.taskId = await newTask({
      title: `🔁 Перенести ${what} ${dm(d.from)}–${dm(d.to)} с #${d.plate} на #${plate}`,
      details: [`#${d.plate} ${d.model || ''} в ремонте до ${dm(d.until)}, а ${what === 'аренду' ? 'аренда' : 'бронь'} с ${dm(d.from)}${d.client ? ` (${d.client})` : ''}.`,
        `Владелец или админ решил: предложить клиенту #${plate}. Договоритесь с клиентом и перенесите ${what} в карточке.`].join('\n'),
      priority: 'high'
    }, staffOfRole('manager')?.email || '');
    return { yes: true, applied: { task: d.taskId, plate } };
  }
  if (a === 'no') return { yes: false, applied: null };
  if (!actStillValid(d)) throw new HttpError(409, 'gone');
  if (!(await actApply(d, by))) throw new HttpError(409, 'gone');
  return { yes: true, applied: { mode: d.mode } };
}

/** Перепроверка сделанного: человек поправил иначе или отменил задачу — ошибка; неделю без поправок — верно */
export async function actVerdict(a, d, now = Date.now()) {
  const age = now - Date.parse(a.applied_at || a.at);
  if (d.mode === 'repair_until') {
    const v = getVehicle(d.vehicleId);
    if (v && v.repair === 'in_repair' && v.repairUntil && v.repairUntil !== d.until && age < 2 * DAY_MS) return 'wrong';
  }
  if ((d.mode === 'breakdown' || d.mode === 'delivery') && d.taskId) {
    const { taskRow } = await import('./internalRequests.js');
    const t = taskRow(d.taskId);
    if (t?.stage === 'lost') return 'wrong';
    if (t?.stage === 'done') return 'ok';
    return null;
  }
  if (d.mode === 'service_book' && d.recordId) {
    const r = db.raw.prepare('SELECT deleted, deleted_by FROM vehicle_service WHERE id = ?').get(d.recordId);
    if (r?.deleted && r.deleted_by !== BY.email) return 'wrong';
  }
  if (d.mode === 'agent') {
    const m = q().markByRef.get(d.ref);
    if (m && (m.state !== 'set' || String(m.source_id) !== String(d.agentId))) return 'wrong';
  }
  return age > OK_AFTER_MS ? 'ok' : null;
}

/**
 * Поломка у клиента: менеджер закрыл задачу (замену решили) — заявка механику на ремонт («🔧 Сервис»), один раз.
 * actions — сделанные действия 'act' за 30 дней; save(id, data) — записать номер заявки механику
 */
export async function actTick(actions, save) {
  const { taskRow } = await import('./internalRequests.js');
  const { createAutoJob } = await import('./serviceJobs.js');
  let made = 0;
  for (const a of actions) {
    const d = parse(a.data, {});
    if (d.mode !== 'breakdown' || !d.taskId || d.jobId) continue;
    const t = taskRow(d.taskId);
    if (t?.stage !== 'done') continue;
    const what = [d.model, d.plate ? `#${d.plate}` : ''].filter(Boolean).join(' ');
    const job = await createAutoJob({ key: `breakdown:${d.messageId}`, vehicleId: d.vehicleId, title: `Ремонт ${what}: поломка у клиента`,
      details: `В рабочей группе${d.author ? ` (${d.author})` : ''}: «${clip(d.text, 400)}».\nМенеджер решил замену (задача T-${d.taskId}). Техника — механику на ремонт.` }, BY);
    d.jobId = job?.id || -1;
    save(a.id, d);
    if (job) made += 1;
  }
  return made;
}

/** Деньги: такая сумма уже есть в «Финансах» (±2 дня, та же сумма и валюта)? — тогда не спрашиваем */
export function cashExists(d) {
  const from = new Date(Date.parse(`${d.day}T00:00:00+07:00`) - 2 * DAY_MS).toISOString();
  const to = new Date(Date.parse(`${d.day}T00:00:00+07:00`) + 3 * DAY_MS).toISOString();
  try {
    if (d.dir === 'in') {
      return Boolean(db.raw.prepare('SELECT 1 FROM cash_moves WHERE deleted_at IS NULL AND amount = ? AND currency = ? AND at BETWEEN ? AND ? LIMIT 1')
        .get(d.amount, d.currency, from, to));
    }
    return Boolean(db.raw.prepare('SELECT 1 FROM expenses WHERE deleted_at IS NULL AND amount = ? AND currency = ? AND date BETWEEN ? AND ? LIMIT 1')
      .get(d.amount, d.currency, from.slice(0, 10), to.slice(0, 10)));
  } catch { return false; }
}
