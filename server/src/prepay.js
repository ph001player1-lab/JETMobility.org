/**
 * ============================================================================
 * Предоплата брони — правила компании («📚 Правила компании» → «Деньги»)
 * ============================================================================
 * Для каждого сезона из «Прайса» (Пик, Высокий, Средний, Низкий):
 *   — «без предоплаты, если аренда до N дней»;
 *   — лестница уступок: ① стандарт → ② если клиент просит → ③ последняя уступка.
 *     Ступень — процент от суммы аренды, сумма в батах или «без предоплаты».
 * Сезон аренды — тот, в котором больше её дней (поровну — более «высокий», выше в «Прайсе»).
 *
 * Уровень клиента (метки CRM):
 *   Новый — с ①; Постоянный (2 аренды и больше, метка «Постоянный» или VIP) — сразу с ②;
 *   Свой (метка «Свой») — без предоплаты; Проблемный (метка «Проблемный» или «Чёрный список») —
 *   только ①, уступки — с причиной и в список владельцу и админу.
 *
 * Ничего не блокируется: меньше стандарта — менеджер выбирает причину; ниже последней
 * ненулевой ступени (или «без предоплаты», когда она нужна) — бронь попадает владельцу и админу
 * в список «Предоплата ниже правил»; у агента вне офиса такая бронь ждёт их решения.
 * ============================================================================
 */
import * as db from './db.js';
import { listSeasons } from './price.js';
import { logRule } from './rulesLog.js';

const KEY = 'prepay_rules';
export const STEP_KINDS = ['pct', 'thb', 'none'];
export const LEVELS = ['new', 'regular', 'own', 'problem'];
// «Оплатит при получении» — предоплаты нет, клиент платит при доставке или выдаче (без комментария)
export const PREPAY_REASONS = ['regular', 'haggle', 'friend', 'short', 'onsite', 'other'];
const MAX_DAYS = 90;
const MAX_THB = 1000000;
const DAY_MS = 86400000;

const pct = (value) => ({ kind: 'pct', value });
const thb = (value) => ({ kind: 'thb', value });
const none = { kind: 'none', value: 0 };
// Предложение владельцу 11.12 (низкий сезон — 7 дней вместо 14)
const DEFAULTS = {
  'пик': { freeDays: 2, steps: [pct(40), thb(10000), none] },
  'высокий': { freeDays: 3, steps: [pct(40), thb(10000), none] },
  'средний': { freeDays: 7, steps: [thb(10000), none] },
  'низкий': { freeDays: 7, steps: [thb(10000), none] }
};
const FALLBACK = { freeDays: 7, steps: [thb(10000), none] };
const FALLBACK_STEP = thb(10000);

const parse = (text) => { try { return JSON.parse(text || 'null'); } catch { return null; } };
const defaultsFor = (name) => DEFAULTS[String(name || '').trim().toLowerCase()] || FALLBACK;

function cleanSteps(list) {
  const out = [];
  for (const s of Array.isArray(list) ? list : []) {
    if (out.length >= 3) break;
    const kind = STEP_KINDS.includes(s?.kind) ? s.kind : null;
    if (!kind) continue;
    if (kind === 'none') { out.push({ ...none }); break; }
    const v = Math.round(Number(String(s.value ?? '').replace(',', '.')));
    if (kind === 'pct' && (!(v >= 1) || v > 100)) throw new PrepayError('bad_percent');
    if (kind === 'thb' && (!(v >= 1) || v > MAX_THB)) throw new PrepayError('bad_amount');
    out.push({ kind, value: v });
  }
  return out;
}

export class PrepayError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function stored() {
  const v = parse(db.getSetting(KEY));
  return v && typeof v === 'object' ? v : {};
}

/** Правила по сезонам «Прайса»: [{ id, name, color, periods, freeDays, steps }] + кто и когда менял */
export function prepayRules() {
  const s = stored();
  const seasons = listSeasons().map((x) => {
    const own = s.seasons?.[x.id];
    const def = defaultsFor(x.name);
    return {
      id: x.id, name: x.name, color: x.color, sort: x.sort, periods: x.periods,
      freeDays: Number.isInteger(own?.freeDays) ? own.freeDays : def.freeDays,
      steps: Array.isArray(own?.steps) ? own.steps : def.steps
    };
  });
  return { seasons, updatedAt: s.updatedAt || null, updatedBy: s.updatedBy || null };
}

const stepText = (st) => (st.kind === 'pct' ? `${st.value}%` : st.kind === 'thb' ? `${st.value.toLocaleString('ru-RU')} ฿` : 'без предоплаты');
const rowText = (r) => `до ${r.freeDays} дн. без предоплаты; ${r.steps.map((st, i) => `${'①②③'[i]} ${stepText(st)}`).join(' → ') || 'без предоплаты'}`;

/** Сохранить таблицу: { seasons: { [id]: { freeDays, steps: [{ kind, value }] } } } */
export function savePrepayRules(staff, input) {
  const cur = prepayRules();
  const sent = input?.seasons && typeof input.seasons === 'object' ? input.seasons : {};
  const next = {};
  const changed = [];
  for (const s of cur.seasons) {
    const x = sent[s.id];
    if (!x) { next[s.id] = { freeDays: s.freeDays, steps: s.steps }; continue; }
    const freeDays = Math.round(Number(x.freeDays));
    if (!Number.isInteger(freeDays) || freeDays < 0 || freeDays > MAX_DAYS) throw new PrepayError('bad_days');
    const steps = cleanSteps(x.steps);
    next[s.id] = { freeDays, steps };
    const was = rowText(s);
    const now = rowText({ freeDays, steps });
    if (was !== now) changed.push(`${s.name}: ${now}`);
  }
  db.setSetting(KEY, JSON.stringify({ seasons: next, updatedAt: new Date().toISOString(), updatedBy: staff?.name || staff?.email || null }));
  if (changed.length) logRule(staff, 'money', 'Предоплата брони', changed.join('; '));
  return prepayRules();
}

/* ---------------------------------------------------------------- Расчёт */

const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const inPeriod = (md, p) => (p.from <= p.to ? p.from <= md && md <= p.to : md >= p.from || md <= p.to);

/** Сезон аренды с from по to (включительно): тот, где больше дней; поровну — выше в «Прайсе» */
export function rentalSeason(rules, from, to) {
  const days = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1;
  if (!(days >= 1)) return { season: null, days: 0 };
  const count = new Map();
  for (let i = 0; i < Math.min(days, 400); i++) {
    const md = addDays(from, i).slice(5, 10);
    const s = rules.seasons.find((x) => x.periods.some((p) => inPeriod(md, p)));
    if (s) count.set(s.id, (count.get(s.id) || 0) + 1);
  }
  let best = null;
  for (const s of rules.seasons) {
    const n = count.get(s.id) || 0;
    if (n && (!best || n > best.n || (n === best.n && s.sort < best.s.sort))) best = { s, n };
  }
  return { season: best?.s || null, days };
}

/** Уровень клиента по CRM ({ tags, regular } или null) → new | regular | own | problem */
export function levelOf(client) {
  const tags = client?.tags || [];
  if (tags.includes('own')) return 'own';
  if (tags.includes('problem') || tags.includes('blacklist')) return 'problem';
  if (client?.regular || tags.includes('regular') || tags.includes('vip')) return 'regular';
  return 'new';
}

const round100 = (n) => Math.max(100, Math.round(n / 100) * 100);

/**
 * Сколько предоплаты по правилам: { required, why, season: { id, name } | null, days, freeDays,
 *   steps: [{ n, kind, value, amount }], start, standard, floor, level, locked }
 *   why — почему не нужна: short (аренда до N дней), own («Свой»), level (постоянному со ступени ② — без),
 *   none (ступеней нет), noseason (даты вне сезонов «Прайса»).
 *   standard — сумма ступени, с которой начинаем (по уровню клиента); floor — последняя ненулевая
 *   ступень: меньше неё — «ниже правил» (владельцу и админу; агенту — на одобрение).
 *   total — сумма аренды; нет — процентные ступени без суммы (amount null).
 */
export function prepayPlan({ from, to, total = 0, level = 'new', rules = prepayRules(), prepayOnly = false }) {
  const lv = LEVELS.includes(level) ? level : 'new';
  const { season, days } = rentalSeason(rules, from, to);
  const base = { required: false, why: null, season: season ? { id: season.id, name: season.name } : null, days, freeDays: season?.freeDays ?? null, steps: [], start: 0, standard: 0, floor: 0, level: lv, locked: lv === 'problem' };
  // «⚠ Только по предоплате» (клиент уже пропадал с брони): предоплата нужна всегда — и короткой аренде,
  // и постоянному, и «Своему»; без предоплаты — только владелец или админ, с причиной
  if (prepayOnly) return onlyPrepayPlan(base, season, total);
  if (!season) return { ...base, why: 'noseason' };
  const sum = Math.max(0, Math.round(Number(total) || 0));
  const steps = [];
  for (const st of season.steps) {
    let amount;
    if (st.kind === 'pct') amount = sum ? round100((sum * st.value) / 100) : null;
    else if (st.kind === 'thb') amount = sum ? Math.min(st.value, sum) : st.value;
    else amount = 0;
    const prev = steps[steps.length - 1];
    // Уступка — только если она меньше предыдущей ступени (10 000 ฿ при 40% = 1 600 ฿ — не уступка)
    if (prev && prev.amount !== null && amount !== null && amount >= prev.amount) continue;
    steps.push({ n: steps.length + 1, kind: st.kind, value: st.value, amount });
  }
  const plan = { ...base, steps };
  if (days <= season.freeDays) return { ...plan, why: 'short' };
  if (lv === 'own') return { ...plan, why: 'own' };
  if (!steps.length || steps[0].kind === 'none') return { ...plan, why: 'none' };
  const start = lv === 'regular' && steps.length > 1 ? 1 : 0;
  const paidSteps = steps.filter((x, i) => i >= start && x.kind !== 'none');
  const standard = steps[start].amount ?? 0;
  const floor = paidSteps.length ? (paidSteps[paidSteps.length - 1].amount ?? 0) : 0;
  if (steps[start].kind === 'none') return { ...plan, start, why: 'level' };
  return { ...plan, required: true, start, standard, floor };
}

/** План для клиента «⚠ Только по предоплате»: первая платная ступень сезона (сезона нет или ступеней нет — 10 000 ฿) */
function onlyPrepayPlan(base, season, total) {
  const sum = Math.max(0, Math.round(Number(total) || 0));
  const first = (season?.steps || []).find((x) => x.kind !== 'none') || FALLBACK_STEP;
  const amount = first.kind === 'pct' ? (sum ? round100((sum * first.value) / 100) : null) : sum ? Math.min(first.value, sum) : first.value;
  const step = { n: 1, kind: first.kind, value: first.value, amount };
  return { ...base, required: true, why: null, steps: [step], start: 0, standard: amount ?? 0, floor: amount ?? 0, locked: true, prepayOnly: true };
}

/**
 * Взятая предоплата против правил: { below, under, reasonNeeded }
 *   below — меньше стандарта (нужна причина); under — ниже последней ступени («ниже правил»:
 *   владельцу и админу, агенту — на одобрение). У «Проблемного» любая уступка — «ниже правил».
 */
export function prepayCheck(plan, paid) {
  const p = Math.max(0, Math.round(Number(paid) || 0));
  if (!plan?.required) return { below: false, under: false, reasonNeeded: false };
  const below = p < plan.standard;
  const under = below && (plan.locked || p < plan.floor || p === 0);
  return { below, under, reasonNeeded: below };
}

/** Короткий текст правил для бота и «Помощника» (русский) */
export function prepayText(rules = prepayRules()) {
  if (!rules.seasons.length) return '';
  const period = (s) => s.periods.map((p) => `${p.from.slice(3, 5)}.${p.from.slice(0, 2)}–${p.to.slice(3, 5)}.${p.to.slice(0, 2)}`).join(', ');
  const lines = rules.seasons.map((s) => {
    const steps = s.steps.length && s.steps[0].kind !== 'none' ? s.steps.map((st, i) => `${i ? 'если клиент просит — ' : ''}${stepText(st)}`).join(', ') : 'без предоплаты';
    return `  • ${s.name} (${period(s)}): аренда до ${s.freeDays} дн. — без предоплаты; дольше — ${steps}`;
  });
  return ['- Предоплата брони (точные правила компании; процент — от суммы аренды; сезон — по большинству дней аренды):', ...lines,
    '  Постоянным клиентам (2 аренды и больше) — сразу вторая ступень. Предоплата вычитается из суммы аренды и не возвращается при отмене или переносе дат.',
    '  Клиенту называй условия по его датам; окончательную сумму подтверждает менеджер, оплату принимает менеджер.'].join('\n');
}
