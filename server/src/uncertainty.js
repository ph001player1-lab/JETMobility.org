/**
 * ============================================================================
 * 🎯 Неуверенность данных (решение владельца 14.12)
 * ============================================================================
 * Одна цифра в батах: сколько денег стоит за открытыми вопросами Аналитика — портал, группа, договор
 * и бухгалтер не сходятся, или деньги не к чему привязать. Цель Аналитика и бухгалтера — к нулю.
 *
 * Сумма (каждые деньги — один раз: одна запись в двух вопросах считается по большему):
 *  - pay      приход не привязан к аренде — сумма прихода;
 *  - expense  расход не привязан к машине — сумма расхода;
 *  - money    деньги закончившейся аренды не сходятся — разница между самой большой и самой малой цифрой;
 *  - cash     деньги в сообщении группы, в портале записи нет — сумма сообщения (по курсу дня);
 *  - twin     одна сумма, возможно, записана дважды — сумма, которая может быть лишней;
 *  - obs      Наблюдатель записал сумму не так — разница; записал не на ту машину или не тот вид — сумма записи;
 *  - status   даты брони в портале и в группе (или Автопрокате) разные, а у брони посчитана сумма —
 *             сумма за лишние или недостающие дни.
 * Вопросы без денег (статус, запись Наблюдателя без сумм, привязка заявки, поля) — числом, без батов.
 * «Не нашли оплату» — отдельной строкой, не в сумме: закончившиеся за 60 дней аренды, где ожидали больше,
 * чем пришло (часть — настоящий долг клиента, часть — ошибка в данных).
 * Цель — ноль, без выдуманных планов: ⚠ ошибки и предупреждения, пустые поля карточек, сумма и вопросы.
 * Каждый день портал запоминает цифры (таблица data_uncertainty, миграция 62) — видно движение.
 * Видят: владелец и админ — всё; бухгалтер — деньги (сумма, «не нашли оплату», история) и отвечает
 * на денежные вопросы Аналитика.
 * ============================================================================
 */
import * as db from './db.js';
import { DAY_MS, bangkokDay, addDaysIso, nowIso } from './util.js';
import { HttpError, sendJson } from './http.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { roleOf } from './roles.js';

export const NOT_FOUND_DAYS = 60;
const CACHE_MS = 2 * 60 * 1000;
const NO_SUM_KINDS = ['status', 'obs', 'link', 'merge', 'field', 'fleet', 'act'];
export const MONEY_REASONS = ['pay', 'expense', 'money', 'cash', 'twin', 'invpay', 'obs_amount', 'obs_where', 'booking_days'];

let Q = null;
const q = () => Q || (Q = {
  open: db.raw.prepare("SELECT id, kind, rule, data FROM analyst_hypotheses WHERE state = 'open' ORDER BY id"),
  op: db.raw.prepare('SELECT form FROM op_drafts WHERE id = ?'),
  put: db.raw.prepare(`INSERT INTO data_uncertainty (day, at, thb, not_found, questions, no_sum, errors, warnings, missing, cars_missing, parts)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(day) DO UPDATE SET at = excluded.at, thb = excluded.thb, not_found = excluded.not_found, questions = excluded.questions,
      no_sum = excluded.no_sum, errors = excluded.errors, warnings = excluded.warnings, missing = excluded.missing,
      cars_missing = excluded.cars_missing, parts = excluded.parts`),
  since: db.raw.prepare('SELECT * FROM data_uncertainty WHERE day >= ? ORDER BY day'),
  onOrBefore: db.raw.prepare('SELECT * FROM data_uncertainty WHERE day <= ? ORDER BY day DESC LIMIT 1'),
  firstFrom: db.raw.prepare('SELECT * FROM data_uncertainty WHERE day >= ? ORDER BY day LIMIT 1')
});

const parse = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const round = (n) => Math.round(Number(n) || 0);
const dayNum = (d) => Math.round(Date.parse(`${d}T00:00:00Z`) / DAY_MS);
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));

/** Ключ денег: запись кассы портала (m / pm) или сообщение группы (g) */
function payKeyOf(key) {
  const s = String(key || '');
  if (/^p?m\d+$/.test(s)) return `cm:${s.replace(/^p?m/, '')}`;
  if (/^g\d+$/.test(s)) return `msg:${s.slice(1)}`;
  return s ? `pay:${s}` : null;
}

const thbOf = (m, rates) => {
  if (!m || !(Number(m.amount) > 0)) return 0;
  const cur = String(m.currency || 'THB').toUpperCase();
  const r = cur === 'THB' ? 1 : Number(rates?.[cur]) || 0;
  return round(Number(m.amount) * r);
};

/**
 * Сколько денег стоит за одним открытым вопросом Аналитика и почему:
 * { thb, reason, vars, keys } или null (вопрос без денег)
 */
export function moneyOfQuestion(row, rates = { THB: 1 }, opTotal = () => null) {
  const d = typeof row.data === 'string' ? parse(row.data, {}) : row.data || {};
  if (row.kind === 'pay') {
    const thb = round(d.pay?.thb);
    return thb > 0 ? { thb, reason: 'pay', vars: { day: d.pay?.day || null, who: d.pay?.who || '' }, keys: [payKeyOf(d.pay?.key)].filter(Boolean) } : null;
  }
  if (row.kind === 'expense') {
    const thb = round(d.expense?.thb);
    return thb > 0 ? { thb, reason: 'expense', vars: { day: d.expense?.date || null, category: d.expense?.category || '' }, keys: [`exp:${d.expense?.id}`] } : null;
  }
  if (row.kind === 'money') {
    const vals = { contract: d.contract, group: d.group, received: d.received, acc: d.acc };
    const nums = Object.values(vals).filter((x) => x !== null && x !== undefined && Number.isFinite(Number(x))).map(Number);
    if (nums.length < 2) return null;
    const thb = round(Math.max(...nums) - Math.min(...nums));
    return thb > 0 ? { thb, reason: 'money', vars: { ...vals, plate: d.rental?.plate || null }, keys: [`rent:${d.rental?.key || row.id}`] } : null;
  }
  if (row.kind === 'invpay') {
    const thb = round(d.pay?.thb);
    return thb > 0 ? { thb, reason: 'invpay', vars: { day: d.pay?.day || null }, keys: [String(d.pay?.src || '').replace(/^expense:/, 'exp:').replace(/^(?:note|msg):/, 'msg:')] } : null;
  }
  if (row.kind === 'cash') {
    const thb = thbOf({ amount: d.amount, currency: d.currency }, rates);
    return thb > 0 ? { thb, reason: 'cash', vars: { amount: Number(d.amount), currency: d.currency || 'THB', dir: d.dir || 'in' }, keys: [`msg:${d.messageId}`] } : null;
  }
  if (row.kind === 'twin') {
    const portals = d.portals || [];
    const sum = round(portals.reduce((s, x) => s + (Number(x.thb) || 0), 0));
    const part = Number(d.partThb) > 0 ? round(d.partThb) : sum;
    const thb = Math.min(sum, part);
    return thb > 0 ? { thb, reason: 'twin', vars: { portal: sum, group: Number(d.partThb) > 0 ? round(d.partThb) : round(d.group?.total) },
      keys: [...portals.map((x) => `cm:${x.id}`), d.group?.id ? `msg:${d.group.id}` : null].filter(Boolean) } : null;
  }
  if (row.kind === 'obs') {
    const rec = d.record || {};
    const fix = d.fix || {};
    const diff = d.diff || [];
    const keys = [`msg:${d.messageId}`];
    const moneyKeys = ['deposit', 'rent', 'delivery'];
    const changed = moneyKeys.filter((k) => diff.includes(k));
    if (changed.length) {
      const thb = changed.reduce((s, k) => s + Math.abs(thbOf(fix[k], rates) - thbOf(rec[k], rates)), 0);
      return thb > 0 ? { thb, reason: 'obs_amount', vars: { what: changed }, keys } : null;
    }
    if (diff.some((k) => ['kind', 'plate', 'plateFrom', 'plateTo', 'parts'].includes(k))) {
      const thb = moneyKeys.reduce((s, k) => s + thbOf(rec[k], rates), 0);
      return thb > 0 ? { thb, reason: 'obs_where', vars: { what: diff.filter((k) => ['kind', 'plate', 'plateFrom', 'plateTo', 'parts'].includes(k)) }, keys } : null;
    }
    return null;
  }
  if (row.kind === 'status' && d.mode === 'booking_dates' && d.opId) {
    const total = Number(opTotal(d.opId)) || 0;
    if (!(total > 0) || !isDay(d.portalFrom) || !isDay(d.portalTo)) return null;
    const other = d.group?.from && d.group?.to ? d.group : (isDay(d.wsFrom) && isDay(d.wsTo) ? { from: d.wsFrom, to: d.wsTo } : null);
    if (!other || !isDay(other.from) || !isDay(other.to)) return null;
    const pDays = Math.max(1, dayNum(d.portalTo) - dayNum(d.portalFrom));
    const oDays = Math.max(1, dayNum(other.to) - dayNum(other.from));
    const delta = Math.abs(oDays - pDays);
    if (!delta) return null;
    const thb = round((total / pDays) * delta);
    return thb > 0 ? { thb, reason: 'booking_days', vars: { days: delta, total: round(total), portalDays: pDays, otherDays: oDays }, keys: [`op:${d.opId}`] } : null;
  }
  return null;
}

/** Каждые деньги — один раз: по убыванию суммы, вопрос с уже посчитанной записью пропускается */
export function dedupeMoney(items) {
  const used = new Set();
  const out = [];
  for (const it of [...items].sort((a, b) => b.thb - a.thb)) {
    if (it.keys.some((k) => used.has(k))) continue;
    it.keys.forEach((k) => used.add(k));
    out.push(it);
  }
  return out;
}

const plateOf = (kind, d) => d.plate || d.rental?.plate || d.group?.plate || d.record?.main?.[0] || d.fix?.main?.[0] || null;

/** Вопросы Аналитика: сумма по причинам, вопросы с деньгами и без */
function fromQuestions(rates) {
  const opTotal = (id) => Number(parse(q().op.get(Number(id) || 0)?.form, {})?.total) || null;
  const rows = q().open.all();
  const money = [];
  const noSum = Object.fromEntries(NO_SUM_KINDS.map((k) => [k, 0]));
  let noSumN = 0;
  for (const row of rows) {
    const d = parse(row.data, {});
    const m = moneyOfQuestion({ ...row, data: d }, rates, opTotal);
    if (m) {
      money.push({ hyp: row.id, kind: row.kind, mode: d.mode || null, plate: plateOf(row.kind, d), model: d.model || d.rental?.model || null, ...m });
    } else {
      const k = NO_SUM_KINDS.includes(row.kind) ? row.kind : 'act';
      noSum[k] += 1;
      noSumN += 1;
    }
  }
  const counted = dedupeMoney(money);
  const parts = MONEY_REASONS.map((reason) => {
    const list = counted.filter((x) => x.reason === reason);
    return { reason, n: list.length, thb: round(list.reduce((s, x) => s + x.thb, 0)) };
  }).filter((p) => p.n);
  return {
    thb: round(counted.reduce((s, x) => s + x.thb, 0)),
    parts,
    items: counted.map(({ keys, ...x }) => x),
    questions: rows.length,
    noSum: { n: noSumN, byKind: Object.fromEntries(Object.entries(noSum).filter(([, n]) => n)) }
  };
}

/** «Не нашли оплату»: закончившиеся за 60 дней аренды, где ожидали больше, чем пришло */
async function notFound(now) {
  const { rentRecon } = await import('./rentRecon.js');
  const today = bangkokDay(now);
  const from = addDaysIso(today, -NOT_FOUND_DAYS);
  const months = [];
  for (let m = from.slice(0, 7); m <= today.slice(0, 7);) {
    months.push(m);
    const [y, mo] = m.split('-').map(Number);
    m = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
  }
  const seen = new Set();
  const rows = [];
  for (const month of months) {
    const r = await rentRecon(month, now).catch(() => null);
    for (const row of r?.rows || []) {
      if (seen.has(row.key)) continue;
      seen.add(row.key);
      if (row.open || !isDay(row.toDay) || row.toDay < from || row.toDay >= today) continue;
      if (!['part', 'none'].includes(row.status) || row.expected?.thb == null) continue;
      const missing = round(Math.max(0, row.expected.thb - (row.received || 0)));
      if (!missing) continue;
      rows.push({ key: row.key, id: row.id ?? null, num: row.num ?? null, plate: row.plate || '', model: row.model || '',
        fromDay: row.fromDay, toDay: row.toDay, expected: round(row.expected.thb), received: round(row.received), missing,
        src: row.expected.src || null, noPrice: Boolean(row.expected.price) || row.expected.src === 'tariff' });
    }
  }
  rows.sort((a, b) => b.missing - a.missing);
  return { days: NOT_FOUND_DAYS, thb: round(rows.reduce((s, r) => s + r.missing, 0)), n: rows.length,
    noPrice: rows.filter((r) => r.noPrice).length, rows: rows.slice(0, 60) };
}

/** Цель — ноль: ⚠ ошибки и предупреждения (без строк Аналитика — они вопросы) и пустые поля карточек */
async function goalCounts(now) {
  const out = { errors: 0, warnings: 0, missing: 0, carsMissing: 0, cars: 0, fields: [] };
  try {
    const { problemsCached } = await import('./dashboard.js');
    for (const p of await problemsCached('ru', now)) {
      if (p.quiet || p.code === 'analyst_hyp' || p.code === 'analyst_plan') continue;
      if (p.level === 'error') out.errors += 1;
      else out.warnings += 1;
    }
  } catch { /* без ⚠ — остальное считается */ }
  try {
    const { missingData } = await import('./analyst.js');
    const m = missingData();
    const cars = new Set();
    for (const f of m.fields) { out.missing += f.n; f.cars.forEach((c) => cars.add(c.id)); }
    out.carsMissing = cars.size;
    out.cars = m.total;
    out.fields = m.fields.map((f) => ({ field: f.field, n: f.n }));
  } catch { /* без полей */ }
  return out;
}

/** Строка истории → вид для экрана */
const histView = (r) => (r ? { day: r.day, thb: r.thb, notFound: r.not_found, questions: r.questions, noSum: r.no_sum,
  errors: r.errors, warnings: r.warnings, missing: r.missing, carsMissing: r.cars_missing } : null);

/** Запомнить цифры дня (одна строка на день, обновляется до конца дня) */
function remember(day, s) {
  q().put.run(day, nowIso(), s.thb, s.notFound.thb, s.questions, s.noSum.n, s.goal.errors, s.goal.warnings, s.goal.missing, s.goal.carsMissing,
    JSON.stringify(s.parts.map((p) => [p.reason, p.n, p.thb])));
}

/** Движение: к началу месяца, неделю и день назад */
function trendOf(day) {
  const monthStart = `${day.slice(0, 7)}-01`;
  return {
    yesterday: histView(q().onOrBefore.get(addDaysIso(day, -1))),
    weekAgo: histView(q().onOrBefore.get(addDaysIso(day, -7))),
    monthStart: histView(q().firstFrom.get(monthStart)) || null
  };
}

let cache = null;

/** Всё сразу (кэш 2 минуты; сброс — invalidateUncertainty) */
export async function uncertainty(now = Date.now()) {
  if (cache && now - cache.at < CACHE_MS && cache.at <= now) return cache.value;
  const { currentRates } = await import('./finance.js');
  const rates = currentRates().rates || { THB: 1 };
  const day = bangkokDay(now);
  const qs = fromQuestions(rates);
  const value = { at: new Date(now).toISOString(), day, ...qs, notFound: await notFound(now), goal: await goalCounts(now) };
  try { remember(day, value); } catch (err) { console.error('Uncertainty history failed:', err.message); }
  value.trend = trendOf(day);
  value.history = q().since.all(addDaysIso(day, -89)).map(histView);
  cache = { at: now, value };
  return value;
}
export const invalidateUncertainty = () => { cache = null; };

/** Последняя строка истории (без пересчёта) — «Персонал → Показатели» */
export function uncertaintyLatest() {
  try { return histView(q().onOrBefore.get(bangkokDay())); } catch { return null; }
}

/** Коротко — «Обзор», Telegram, Персонал */
export async function uncertaintyShort(now = Date.now()) {
  const u = await uncertainty(now);
  return { thb: u.thb, questions: u.questions, noSum: u.noSum.n, notFound: u.notFound.thb, notFoundN: u.notFound.n,
    errors: u.goal.errors, warnings: u.goal.warnings, missing: u.goal.missing, carsMissing: u.goal.carsMissing, trend: u.trend };
}

/** Кто видит: владелец и админ — всё, бухгалтер — денежную часть */
export const seesUncertainty = (staff) => isOwnerOrAdmin(staff) || roleOf(staff) === 'finance';

/** Вид для сотрудника: бухгалтеру — без ⚠ и полей карточек */
export function uncertaintyFor(staff, u) {
  if (isOwnerOrAdmin(staff)) return { ...u, full: true };
  const short = (v) => (v ? { day: v.day, thb: v.thb, notFound: v.notFound } : null);
  return { at: u.at, day: u.day, thb: u.thb, parts: u.parts, items: u.items, questions: u.items.length, notFound: u.notFound,
    noSum: { n: 0, byKind: {} }, full: false, history: u.history.map(short),
    trend: Object.fromEntries(Object.entries(u.trend).map(([k, v]) => [k, short(v)])) };
}

/** GET /api/staff/uncertainty — владелец, админ, бухгалтер */
export async function uncertaintyRoute(staff, req, res) {
  if (!seesUncertainty(staff)) throw new HttpError(403, 'no_section_access');
  sendJson(res, 200, uncertaintyFor(staff, await uncertainty()));
}

/** Каждый вечер (вместе с отчётом 19:30) и раз в час — строка дня в истории, даже если никто не открывал */
let timer = null;
export function startUncertainty() {
  if (timer) return;
  const run = () => { invalidateUncertainty(); uncertainty().catch((err) => console.error('Uncertainty failed:', err.message)); };
  setTimeout(run, 90 * 1000).unref?.();
  timer = setInterval(run, 60 * 60 * 1000);
  timer.unref?.();
}
