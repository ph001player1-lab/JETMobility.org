/**
 * ============================================================================
 * 🔎 Аналитик ⑦, шаг 2 — деньги (решение владельца 12.12, сделано 13.12)
 * ============================================================================
 * Источники: касса портала, отчёты рабочей группы, договоры, отчёт бухгалтера из финансовой группы
 * (finbot.js — строки по машинам и расходы) и записи Счетовода ④ (fin_ai — деньги из сообщений группы
 * с госномером). Задача роли «🔎 ИИ: Аналитик» — «💰 Деньги».
 *
 * 1. Деньги без машины (касса портала без госномера, отчёт группы без госномера — «Сверка аренд») → к аренде:
 *  - pay_acc    — у бухгалтера в тот же день (±1) строка этой машины с той же суммой: 96;
 *  - pay_name   — имя клиента аренды в тексте денег, день внутри аренды: 93 (+1 — день выдачи или возврата),
 *                 и сумма = недостающему по аренде (или всей аренде): 97;
 *  - pay_amount — сумма = недостающему по аренде и модель в тексте: 92; только сумма — 85 (спросит).
 *  Вторая аренда почти так же вероятна (меньше чем на 8 пунктов) — спрашивает с вариантами и процентами.
 * 2. Расход без машины (категории машины: топливо, ремонт, мойка, страховка, налог, техника) → к машине:
 *  - exp_text    — в описании госномер (4+ цифр; 3 цифры — вместе с моделью): 97; модель одной машины — 91;
 *  - exp_acc     — у бухгалтера в тот же день (±1) расход с госномером и той же суммой: 96;
 *  - exp_ledger  — Счетовод нашёл в рабочей группе тот же расход (сумма, день ±1) с госномером: 93;
 *  - exp_service — машина в тот день в работе сервиса (ремонт, запчасти): 80, с моделью в тексте — 92;
 *                  ремонт закончился раньше больше чем на сутки (но не больше 3 дней) — 70 и 80.
 *  Варианты ответа — машины с процентами и «Общий расход (без машины)».
 * 3. money_check — аренда закончилась (1–20 дней назад): договор, отчёт группы, записано в портале и
 *  у бухгалтера расходятся (moneyCheck.js) — всегда вопрос «Что верно?». Ответ закрывает вопрос, заявка не
 *  создаётся; в портале не хватает денег — бот пишет бухгалтеру, что внести (moneyNeeds.js, решение 24.12).
 *  Суммы Аналитик сам не меняет никогда.
 * 5. repair_cost — ремонт закончился больше 3 дней назад, а затрат нет — один вопрос бухгалтеру (repairCosts.js).
 * Проверка после конца аренды (раз в час): привязку денег подтвердил бухгалтер (строка машины с этой суммой)
 *  — подтвердилась; аренда оплачена и без этих денег — Аналитик отвязывает, пишет в журнал и спрашивает,
 *  к какой аренде они; через 14 дней без возражений — подтвердилась. Расход: у бухгалтера та же сумма у этой
 *  машины — подтвердился; у другой машины — Аналитик переносит расход на неё (в журнал); неделя — подтвердился.
 * Человек отвязал деньги или поменял машину у расхода — «не подтвердилось» (учёба правила).
 * 4. Одни и те же деньги (moneyTwins.js): правило склеивает само, если сумма портала точно равна части
 *  отчёта группы. Остальное — Аналитик: та же машина ±1 день и
 *  - twin_cur   — та же сумма в валюте (курс посчитан по-разному): 96;
 *  - twin_sum   — две записи портала вместе — часть отчёта: 93;
 *  - twin_typo  — в сумме отчёта переставлены две цифры (937 вместо 973), залог сошёлся: 94;
 *  - twin_near  — разница не больше 1,5 %: 92;  twin_close — до 5 %: 85;  twin_far — до 15 %: 75.
 *  90 и больше — склеивает сам (журнал, «Отменить»); меньше — вопрос «Одни и те же деньги / Разные деньги».
 *  Склейка через неделю без возражений — подтвердилась; человек разделил — «не подтвердилось».
 * 6. invpay — выплаты инвесторам в записях бухгалтера: номер машины инвестора — 96, его имя — 93, записывает сам;
 *  кому — непонятно: вопрос бухгалтеру (investorPayouts.js, решение 24.12).
 * 7. replaced — бухгалтер внёс сумму заново, а старую строку убрал из Daily Report: старую запись не считаем
 *  (97, сам; остаётся в журнале «Финансов» с пометкой «заменена» и «Отменить» — moneyReplaced.js, решение 26.12).
 * ============================================================================
 */
import * as db from './db.js';
import { DAY_MS, bangkokDay, digits, addDaysIso } from './util.js';
import { HttpError } from './http.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { roleOf } from './roles.js';
import { rentRecon, payExists, rentalExists, payLinkOf, linkPay, unlinkPay } from './rentRecon.js';
import { reportsBetween, accountantFigures } from './finbot.js';
import { currentRates, PURPOSE_CATEGORY } from './finance.js';
import { ratesOn } from './fxDays.js';
import { cashHistoryDays, sameSum } from './cashHistory.js';
import { canonKey } from './plateAlias.js';
import { listVehicles, getVehicle, vehicleByPlate } from './fleetStore.js';
import { invalidateFleet } from './fleet.js';
import { isSold } from './sold.js';
import { saidInReport, nearTwins, twinMap, linkTwin, splitTwin, clearTwin, twinDecision } from './moneyTwins.js';
import { repairSpans, repairsEnded } from './deals.js';
import { repairCostQuestions, COST_AFTER_DAYS } from './repairCosts.js';
import { moneyCheckOf, askedBefore, firstReportDay } from './moneyCheck.js';
import { setNeed } from './moneyNeeds.js';
import { REPLACED_RULES, replacedProposals, replacedValid, replacedApply, replacedUndo, replacedVerdict } from './moneyReplaced.js';
import { invPayProposals, invPayValid, invPayApply, invPayReject, invPayUndo, invPayVerdict } from './investorPayouts.js';

const BACK_DAYS = 40;                 // деньги и расходы — за 40 дней
const CHECK_FROM_DAYS = 1;            // сверка аренды — через день после возврата (успеет отчёт бухгалтера)
const CHECK_TO_DAYS = 20;
const PAY_OK_DAYS = 14;               // привязку не тронули 14 дней после конца аренды — подтвердилась
const EXP_OK_MS = 7 * DAY_MS;
const OPEN_LIMIT = 40;                // открытых денежных вопросов не больше — остальные подождут
export const CAR_CATEGORIES = new Set(['fuel', 'repair', 'wash', 'insurance', 'tax', 'vehicles', 'loan']);
export const MONEY_RULES = {
  pay_acc: 96, pay_name: 94, pay_amount: 92, pay_cash: 92,
  exp_text: 97, exp_acc: 96, exp_ledger: 93, exp_cash: 92, exp_service: 85,
  money_check: 60, repair_cost: 60,
  twin_cur: 96, twin_typo: 94, twin_sum: 93, twin_near: 92, twin_close: 85, twin_far: 75,
  inv_plate: 96, inv_name: 93, inv_ask: 60,
  ...REPLACED_RULES
};
export const MONEY_KINDS = new Set(['pay', 'expense', 'money', 'twin', 'invpay', 'replaced']);
// Денежные вопросы Аналитика (и «деньги в сообщении группы») видит и решает ещё бухгалтер (решение 14.12)
export const FIN_KINDS = new Set([...MONEY_KINDS, 'cash']);
export const isAccountant = (staff) => roleOf(staff) === 'finance';
/** Может ли сотрудник смотреть и решать вопрос Аналитика этого вида: владелец и админ — любой, бухгалтер — денежный */
export const mayAnswerKind = (staff, kind) => isOwnerOrAdmin(staff) || (isAccountant(staff) && FIN_KINDS.has(kind));
const TWIN_OK_MS = 7 * DAY_MS;
// Слова, по которым модель не узнать (марки, цвета, «тест»)
const WEAK = new Set(['honda', 'yamaha', 'suzuki', 'kawasaki', 'vespa', 'piaggio', 'bmw', 'ducati', 'triumph', 'harley', 'davidson',
  'haval', 'toyota', 'ford', 'test', 'car', 'bike', 'scooter', 'moto', 'grey', 'gray', 'white', 'black', 'blue', 'red', 'green',
  'new', 'cc', 'the', 'and', 'for', 'rent', 'oil', 'fuel']);

const q = {
  moveText: db.raw.prepare('SELECT note, party, by_name FROM cash_moves WHERE id = ?'),
  moveAlive: db.raw.prepare('SELECT id FROM cash_moves WHERE id = ? AND deleted_at IS NULL'),
  msgText: db.raw.prepare('SELECT text, author_name, data FROM wa_messages WHERE id = ?'),
  looseExpenses: db.raw.prepare(`SELECT id, date, thb, amount, currency, category, vendor, note, method, by_name, created_at FROM expenses
    WHERE deleted_at IS NULL AND (plate IS NULL OR plate = '') AND vehicle_id IS NULL AND no_car IS NULL AND COALESCE(account, '') NOT LIKE 'alexey%' AND date >= ?
    AND NOT EXISTS (SELECT 1 FROM ap_cash c WHERE c.ref = 'expense:' || expenses.id AND c.state = 'ask') ORDER BY date, id`),
  expense: db.raw.prepare('SELECT * FROM expenses WHERE id = ?'),
  setExpenseCar: db.raw.prepare(`UPDATE expenses SET plate = ?, vehicle_id = ? WHERE id = ? AND deleted_at IS NULL
    AND (plate IS NULL OR plate = '') AND vehicle_id IS NULL`),
  moveExpenseCar: db.raw.prepare('UPDATE expenses SET plate = ?, vehicle_id = ? WHERE id = ? AND deleted_at IS NULL AND vehicle_id = ?'),
  clearExpenseCar: db.raw.prepare('UPDATE expenses SET plate = NULL, vehicle_id = NULL WHERE id = ? AND vehicle_id = ?'),
  ledger: db.raw.prepare("SELECT message_id, ts, author_name, result FROM fin_ai WHERE status = 'done' AND ts >= ? AND ts < ? ORDER BY ts"),
  jobs: db.raw.prepare(`SELECT vehicle_id, plate, kind, title, created_at, stage, stage_at FROM service_jobs
    WHERE plate IS NOT NULL AND plate != '' AND stage != 'lost' AND created_at < ? AND (stage != 'done' OR stage_at >= ?)`)
};

/* ------------------------------------------------------------ Помощники */

const round = (x) => Math.round(Number(x) || 0);
const tol = (x, min = 50) => Math.max(min, Math.abs(Number(x) || 0) * 0.01);
const near = (a, b, min = 50) => Math.abs((Number(a) || 0) - (Number(b) || 0)) <= tol(Math.max(Number(a) || 0, Number(b) || 0), min);
const tokens = (s) => String(s || '').toLowerCase().normalize('NFKC').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const dayDiff = (a, b) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY_MS);
const parseNum = (v) => { const n = Number(String(v ?? '').replace(/[^\d.]/g, '')); return Number.isFinite(n) ? n : 0; };

/** Один госномер: те же цифры или один кончается другим (4 цифры и больше) */
export function samePlate(a, b) {
  const x = digits(a);
  const y = digits(b);
  if (!x || !y) return false;
  return x === y || (Math.min(x.length, y.length) >= 4 && (x.endsWith(y) || y.endsWith(x)));
}

/** Слова модели, по которым её можно узнать в тексте (без марок, цветов и чисел) */
const modelWords = (model) => tokens(model).filter((w) => w.length >= 3 && !WEAK.has(w) && !/^\d+$/.test(w));
const modelHit = (model, words) => modelWords(model).some((w) => words.has(w));

/** Имя клиента в тексте: два слова от 3 букв или одно от 4 */
export function nameHit(name, text) {
  const words = new Set(tokens(text));
  const hits = tokens(name).filter((w) => w.length >= 3 && !/^\d+$/.test(w) && words.has(w));
  return hits.length >= 2 || hits.some((w) => w.length >= 4);
}

/** Проценты вариантов: вес — уверенность выше 50; «нет» — 10 (5, если лидер уверен) */
function withPct(list, topConf) {
  const none = topConf >= 90 ? 5 : 10;
  const ws = list.map((x) => Math.max(5, x.conf - 50));
  const sum = ws.reduce((s, w) => s + w, 0) + none;
  return { list: list.map((x, i) => ({ ...x, pct: Math.round((ws[i] / sum) * 100) })), nonePct: Math.round((none / sum) * 100) };
}

/** Отчёт бухгалтера по дням: Map(day → { plates: Map(цифры → { revenue, prepaid, lines, vehicle }), expenses: [...] }) */
export function accountantDays(from, to) {
  const live = currentRates().rates;
  const out = new Map();
  for (const r of reportsBetween(from, to)) {
    const rates = ratesOn(r.day, live);
    const data = r.data || {};
    let figures;
    try { figures = accountantFigures(data, rates); } catch { continue; }
    const expenses = (data.expenses || []).map((x) => ({
      plate: digits(x.plate), vehicle: String(x.vehicle || ''), category: String(x.category || ''), text: String(x.text || ''),
      thb: !x.currency || x.currency === 'THB' ? parseNum(x.amount) : parseNum(x.amount) * (rates[x.currency] || 0)
    }));
    out.set(r.day, { plates: figures.plates, expenses });
  }
  return out;
}
const daysAround = (day, before = 1, after = 1) => Array.from({ length: before + after + 1 }, (_, i) => addDaysIso(day, i - before));

/** Строки бухгалтера по машине за дни: { revenue, prepaid, lines } */
function accOfPlate(acc, plate, days) {
  const out = { revenue: 0, prepaid: 0, lines: [], days: [] };
  for (const d of days) {
    for (const x of acc.get(d)?.plates.values() || []) {
      if (!samePlate(x.plate, plate)) continue;
      out.revenue += x.revenue; out.prepaid += x.prepaid;
      out.lines.push(...x.lines.map((l) => `${d.slice(8, 10)}.${d.slice(5, 7)} ${l}`));
      out.days.push({ day: d, sum: round(x.revenue + x.prepaid), revenue: round(x.revenue), prepaid: round(x.prepaid) });
    }
  }
  return out;
}

const vehicles = () => listVehicles().filter((v) => !isSold(v.id));
const modelOf = (v) => v.clientModel || `${v.brand || ''} ${v.model || ''}`.trim();
export const rentalView = (r) => ({ key: r.key, id: r.id, num: r.num, plate: r.plate, model: r.model, client: r.client || '',
  fromDay: r.fromDay, toDay: r.toDay, expected: r.expected?.thb ?? null, received: round(r.received), contractId: r.contract?.id || null, wsOnly: Boolean(r.wsOnly) });

/** Аренды месяцев, задевающих [from, today], без повторов (аренда на стыке месяцев — в обоих) */
async function rentalsAround(from, now) {
  const today = bangkokDay(now);
  const months = [];
  for (let m = from.slice(0, 7); m <= today.slice(0, 7);) {
    months.push(m);
    const [y, mo] = m.split('-').map(Number);
    m = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
  }
  const rows = new Map();
  const loose = new Map();
  for (const m of months) {
    const r = await rentRecon(m, now);
    for (const x of r.rows) rows.set(x.key, x);
    for (const p of r.loose) loose.set(p.key, p);
  }
  return { rows: [...rows.values()], loose: [...loose.values()] };
}

/* ------------------------------------------------------------ 1. Деньги без машины → аренда */

function payText(p) {
  if (p.key.startsWith('m')) {
    const m = q.moveText.get(Number(p.key.slice(1)));
    return [m?.note, m?.party].filter(Boolean).join(' ');
  }
  return q.msgText.get(p.key.slice(1))?.text || p.note || '';
}
/** День начала из отчёта о брони («From: 05.12.26») — или null, если это не бронь из группы */
function bookedFrom(p) {
  if (!p.key.startsWith('g') || p.kind !== 'booking') return null;
  try { return JSON.parse(q.msgText.get(p.key.slice(1))?.data || '{}').fields?.from || null; } catch { return null; }
}
export const payView = (p) => ({ key: p.key, at: p.at, day: bangkokDay(Date.parse(p.at)), thb: round(p.thb), src: p.src, kind: p.kind,
  who: p.who || '', note: String(p.note || '').slice(0, 160), method: p.method || null });

/** Улики «эти деньги — за эту аренду» */
function payEvidence(p, payDay, text, r, acc, otherModel = false, cash = null) {
  const words = new Set(tokens(text));
  const exp = r.expected?.thb;
  const gap = exp != null ? exp - r.received : null;
  const amountGap = gap != null && gap > 0 && near(p.thb, gap);
  const amountFull = exp != null && exp > 0 && r.received <= 0 && near(p.thb, exp);
  const amount = amountGap || amountFull;
  const a = accOfPlate(acc, r.plate, daysAround(payDay));
  const accHit = a.days.some((d) => near(d.sum, p.thb) || near(d.revenue, p.thb) || near(d.prepaid, p.thb));
  const name = Boolean(r.client) && nameHit(r.client, text);
  const model = modelHit(r.model, words);
  const edge = payDay === r.fromDay || payDay === r.toDay;
  const why = [];
  let conf = 0;
  let rule = null;
  const take = (c, ru) => { if (c > conf) { conf = c; rule = ru; } };
  // Сумма как у бухгалтера, но в тексте названа другая модель — это деньги другой аренды
  if (accHit && !(otherModel && !model)) { take(96, 'pay_acc'); why.push('acc'); }
  if (name) { take(amount ? 97 : 93 + (edge ? 1 : 0), 'pay_name'); why.push('name'); }
  if (amount) { take(model ? 92 : 85, 'pay_amount'); why.push(amountGap ? 'gap' : 'full'); }
  if (model) { take(edge ? 70 : 62, 'pay_amount'); why.push('model'); }
  // Касса Автопроката: та же сумма в тот же день только у этой машины. Круглая сумма могла совпасть случайно —
  // тогда нужна ещё одна улика. Аренда уже оплачена — эти деньги в ней, скорее всего, посчитаны: второй раз не относим.
  // Сумма в тот день только у другой машины — «сумма = недоплате» здесь слабее
  const owed = gap == null || gap >= p.thb - Math.max(100, p.thb * 0.02);
  if (cash?.only && cash.keys.has(canonKey(r.plate)) && owed && !(otherModel && !model)) {
    take(conf ? 94 : cash.round ? 80 : 92, 'pay_cash');
    why.push('cash');
  } else if (cash?.only && !cash.keys.has(canonKey(r.plate)) && amount && rule === 'pay_amount') conf = Math.min(conf, 70);
  if (!conf) return null;
  if (edge) why.push('edge');
  if (why.length >= 4) conf = Math.min(98, conf + 1);
  return { conf, rule, why };
}

/** Предоплата за новую бронь — не за аренду, которая шла раньше этого отчёта и началась в другой день */
const otherRent = (begins, payDay, r) => Boolean(begins && r.fromDay && r.fromDay < addDaysIso(payDay, -1) && Math.abs(dayDiff(begins, r.fromDay)) > 2);

/** Аренды-кандидаты для денег (лучшие сверху); exclude — ключ аренды, который уже не подошёл */
function payCandidates(p, rows, acc, today, exclude = null, history = []) {
  const payDay = bangkokDay(Date.parse(p.at));
  const text = payText(p);
  const words = new Set(tokens(text));
  const named = rows.some((r) => modelHit(r.model, words));
  const cash = sameSum(history, { thb: round(p.thb), day: payDay, side: 'income' });
  const begins = bookedFrom(p);
  const out = [];
  for (const r of rows) {
    if (r.key === exclude || r.status === 'free') continue;
    if (otherRent(begins, payDay, r)) continue;
    const to = r.toDay || today;
    if (payDay < addDaysIso(r.fromDay, -3) || payDay > addDaysIso(to, 2)) continue;
    const ev = payEvidence(p, payDay, text, r, acc, named, cash);
    if (ev) out.push({ r, ...ev });
  }
  // Одна круглая сумма в кассе Автопроката — ради неё одной не спрашиваем
  if (out.every((x) => x.conf <= 80 && x.why.every((w) => w === 'cash' || w === 'edge'))) return [];
  return out.sort((a, b) => b.conf - a.conf || String(a.r.fromDay).localeCompare(String(b.r.fromDay)));
}

/** Из кандидатов — предложение (явный лидер) или вопрос с вариантами */
function payDecision(p, cands, key) {
  if (!cands.length) return null;
  const [top, second] = cands;
  const { list, nonePct } = withPct(cands.slice(0, 3), top.conf);
  const variants = list.map((c) => ({ ...rentalView(c.r), pct: c.pct, why: c.why, conf: c.conf }));
  const pay = payView(p);
  const clear = !second || second.conf <= top.conf - 8;
  if (clear && top.conf >= 85) {
    return { prop: { key, rule: top.rule, kind: 'pay', target: `pay:${p.key}`, confidence: top.conf,
      data: { pay, rental: rentalView(top.r), rentalKey: top.r.key, why: top.why, variants, nonePct } } };
  }
  return { hyp: { key, rule: top.rule, kind: 'pay', target: `pay:${p.key}`, confidence: Math.min(top.conf, 80),
    data: { pay, rentals: variants, nonePct, best: clear || top.conf - second.conf >= 3 ? top.r.key : null } } };
}

/* ------------------------------------------------------------ 2. Расход без машины → машина */

/** Записи Счетовода с госномером: [{ day, plate, thb, category, msgId, text }] */
function ledgerExpenses(from, to) {
  const { rates } = currentRates();
  const out = [];
  const start = new Date(Date.parse(`${from}T00:00:00+07:00`)).toISOString();
  const end = new Date(Date.parse(`${to}T00:00:00+07:00`) + DAY_MS).toISOString();
  for (const row of q.ledger.all(start, end)) {
    let r;
    try { r = JSON.parse(row.result || '{}'); } catch { continue; }
    for (const m of r.moves || []) {
      if (m.purpose !== 'expense' || !digits(m.plate)) continue;
      const amount = parseNum(m.amount);
      const cur = String(m.currency || 'THB').toUpperCase();
      out.push({ day: bangkokDay(Date.parse(row.ts)), plate: digits(m.plate), thb: cur === 'THB' ? amount : amount * (ratesOn(row.ts, rates)[cur] || 0),
        category: m.category || '', msgId: row.message_id, text: String(m.note || '').slice(0, 120) });
    }
  }
  return out;
}

const expText = (e) => [e.vendor, e.note].filter(Boolean).join(' ');
export const expenseView = (e) => ({ id: e.id, date: e.date, thb: round(e.thb), category: e.category, text: expText(e).slice(0, 160),
  who: e.by_name || '', method: e.method || null });

/** День, когда ремонт закончился: заявка закрыта или машину сняли с ремонта — что раньше; null — ещё идёт */
function repairEndDay(j, v) {
  const from = Date.parse(j.created_at);
  const span = repairSpans(v.id).find((s) => s.end !== null && s.end >= from && s.start <= Date.parse(j.stage === 'done' ? j.stage_at : new Date().toISOString()));
  const ends = [j.stage === 'done' ? bangkokDay(Date.parse(j.stage_at)) : null, span ? bangkokDay(span.end) : null].filter(Boolean).sort();
  return ends[0] || null;
}

/** Машины-кандидаты для расхода (лучшие сверху) */
function expenseCandidates(e, cars, acc, ledger, jobs, history = []) {
  const text = expText(e);
  const words = new Set(tokens(text));
  const days = new Set(daysAround(e.date));
  const byCar = new Map();
  const add = (v, conf, rule, why, extra = {}) => {
    const x = byCar.get(v.id) || { v, conf: 0, rule: null, why: [], n: 0, ...extra };
    x.n += 1;
    if (!x.why.includes(why)) x.why.push(why);
    if (conf > x.conf) { x.conf = conf; x.rule = rule; }
    Object.assign(x, extra);
    byCar.set(v.id, x);
  };
  // Госномер в описании (не сама сумма); 3 цифры — только вместе с моделью
  const amountStr = String(round(e.amount || e.thb));
  for (const num of String(text).match(/\d{3,6}/g) || []) {
    if (num === amountStr || num === String(round(e.thb))) continue;
    for (const v of cars) {
      if (!samePlate(v.plate, num)) continue;
      if (num.length < 4 && !modelHit(modelOf(v), words)) continue;
      add(v, 97, 'exp_text', 'plate');
    }
  }
  // Модель в описании: одна такая машина — 91; несколько — слабая улика
  const byModel = cars.filter((v) => modelHit(modelOf(v), words));
  for (const v of byModel) add(v, byModel.length === 1 ? 91 : 55, 'exp_text', 'model');
  // Бухгалтер: расход с госномером и той же суммой (±1 день)
  for (const d of days) {
    for (const x of acc.get(d)?.expenses || []) {
      if (!x.plate || !near(x.thb, e.thb, 20)) continue;
      for (const v of cars) if (samePlate(v.plate, x.plate)) add(v, 96, 'exp_acc', 'acc');
    }
  }
  // Счетовод: тот же расход в рабочей группе с госномером
  for (const x of ledger) {
    if (!days.has(x.day) || !near(x.thb, e.thb, 20)) continue;
    for (const v of cars) if (samePlate(v.plate, x.plate)) add(v, 93, 'exp_ledger', 'ledger', { msgId: x.msgId });
  }
  // Сервис: машина в работе в тот день — для ремонта и запчастей
  if (['repair', 'vehicles'].includes(e.category)) {
    for (const j of jobs) {
      const start = bangkokDay(Date.parse(j.created_at));
      const v = cars.find((c) => c.id === j.vehicle_id) || cars.find((c) => samePlate(c.plate, j.plate));
      if (!v || e.date < start) continue;
      const end = repairEndDay(j, v);
      const late = end ? dayDiff(e.date, end) : 0;
      if (late > COST_AFTER_DAYS) continue;
      // Ремонт закончился раньше расхода больше чем на сутки — вариант менее вероятный
      const conf = byModel.some((m) => m.id === v.id) ? 92 : 80;
      add(v, late > 1 ? conf - (conf === 92 ? 12 : 10) : conf, 'exp_service', 'service');
    }
  }
  // Касса Автопроката: тот же расход (сумма, день и вид) только у одной машины. Круглая сумма — нужна ещё улика
  const cash = sameSum(history, { thb: round(e.thb), day: e.date, side: 'expense', fits: (r) => PURPOSE_CATEGORY[r.purpose] === e.category });
  if (cash.only && (!cash.round || byCar.size)) for (const v of cars) if (cash.keys.has(canonKey(v.plate))) add(v, byCar.has(v.id) || !cash.round ? 92 : 80, 'exp_cash', 'cash');
  return [...byCar.values()].map((x) => ({ ...x, conf: x.n >= 2 ? Math.min(98, x.conf + 2) : x.conf }))
    .filter((x) => x.conf >= 60)
    .sort((a, b) => b.conf - a.conf);
}

const carView = (v) => ({ vehicleId: v.id, plate: v.plate, model: modelOf(v) });

function expenseDecision(e, cands, key) {
  if (!cands.length) return null;
  const [top, second] = cands;
  const { list, nonePct } = withPct(cands.slice(0, 3), top.conf);
  const variants = list.map((c) => ({ ...carView(c.v), pct: c.pct, why: c.why, conf: c.conf, msgId: c.msgId || null }));
  const expense = expenseView(e);
  const clear = !second || second.conf <= top.conf - 8;
  if (clear && top.conf >= 85) {
    return { prop: { key, rule: top.rule, kind: 'expense', target: `exp:${e.id}`, confidence: top.conf,
      data: { expense, ...carView(top.v), why: top.why, msgId: top.msgId || null, variants, nonePct } } };
  }
  return { hyp: { key, rule: top.rule, kind: 'expense', target: `exp:${e.id}`, confidence: Math.min(top.conf, 80),
    data: { expense, cars: variants, nonePct, best: clear || top.conf - second.conf >= 3 ? String(top.v.id) : null } } };
}

/* ------------------------------------------------------------ Обход */

/**
 * Найти денежные предложения и вопросы. ctx: { openMoney — сколько денежных вопросов открыто,
 * gone(key) — убрать вопрос «деньги не сходятся», который уже не нужен, openKeys — ключи открытых вопросов,
 * prev(target) — прошлые вопросы об этой аренде, новые первыми }
 */
export async function moneyProposals(now, props, hyps, ctx = {}) {
  const today = bangkokDay(now);
  const from = addDaysIso(today, -BACK_DAYS);
  const { rows, loose } = await rentalsAround(from, now);
  const acc = accountantDays(addDaysIso(from, -1), addDaysIso(today, 1));
  let room = Math.max(0, OPEN_LIMIT - (ctx.openMoney || 0));
  const push = (dec) => {
    if (!dec) return;
    if (dec.prop) props.push(dec.prop);
    else if (room > 0) { hyps.push(dec.hyp); room -= 1; }
  };
  // 0. Бухгалтер внёс сумму заново и убрал старую строку из отчёта — старую не считаем и ни с чем не сверяем
  const replaced = replacedProposals(from, today, (id, plate) => { const v = getVehicle(id) || vehicles().find((x) => samePlate(x.plate, plate)); return v ? carView(v).model : ''; });
  props.push(...replaced);
  const old = new Set(replaced.map((p) => p.data.ref));
  const history = cashHistoryDays(addDaysIso(from, -1), addDaysIso(today, 1));
  // 1. Деньги без машины
  for (const p of loose) {
    if (p.linkedTo || !(p.thb > 0) || bangkokDay(Date.parse(p.at)) < from) continue;
    push(payDecision(p, payCandidates(p, rows, acc, today, null, history), `pay:${p.key}`));
  }
  // 2. Расходы без машины
  const cars = vehicles();
  const ledger = ledgerExpenses(addDaysIso(from, -1), addDaysIso(today, 1));
  const jobs = q.jobs.all(new Date(now + DAY_MS).toISOString(), new Date(Date.parse(`${from}T00:00:00+07:00`)).toISOString());
  for (const e of q.looseExpenses.all(from)) {
    if (!CAR_CATEGORIES.has(e.category) || !(e.thb > 0)) continue;
    push(expenseDecision(e, expenseCandidates(e, cars, acc, ledger, jobs, history), `exp:${e.id}`));
  }
  // 3. Закончившиеся аренды: договор / группа / портал / бухгалтер
  const live = new Set();
  // Пока не решено, одни ли это деньги (запись портала и отчёт), сверять эту машину рано — сначала вопрос о них
  const twins = nearTwins(Date.parse(`${from}T00:00:00+07:00`)).filter((c) => !c.portals.some((p) => old.has(String(p.id).slice(1))));
  const unsettled = new Set(twins.flatMap((c) => c.portals.map((p) => digits(p.m.plates[0]?.plate))));
  const ended = rows.filter((r) => !r.open && !r.wsOnly && r.status !== 'free' && r.toDay
    && dayDiff(today, r.toDay) >= CHECK_FROM_DAYS && dayDiff(today, r.toDay) <= CHECK_TO_DAYS);
  // Отчёты бухгалтера — с начала самой ранней из этих аренд (аренда бывает длиннее 40 дней)
  const first = firstReportDay();
  const early = ended.flatMap((r) => [r.fromDay, ...(r.payDays || [])]).filter((d) => d && first && d >= first).sort()[0];
  const accAll = early && early < from ? accountantDays(addDaysIso(early, -1), addDaysIso(today, 1)) : acc;
  for (const r of ended) {
    if (r.cars.some((c) => unsettled.has(digits(c.plate)))) continue;
    const m = moneyCheckOf(r, accAll, { rows, first });
    if (!m) continue;
    const target = `rent:${r.key}`;
    const key = `money:${r.key}:${m.sig}`;
    // Об этих же цифрах уже спрашивали (курс чуть сдвинулся, бухгалтер ещё вносит) — второй раз не спрашиваем, лишний вопрос снимаем
    const before = askedBefore((ctx.prev?.(target) || []).filter((p) => p.key !== key), m);
    if (before !== 'done') live.add(key);
    if (before?.live) live.add(before.live);
    if (before || room <= 0) continue;
    hyps.push({ key, rule: 'money_check', kind: 'money', target, confidence: MONEY_RULES.money_check,
      data: { rental: rentalView(r), ...m } });
    room -= 1;
  }
  // 4. Одни и те же деньги в портале и в отчёте группы, которые правило не склеило (суммы чуть разные, две записи)
  for (const c of twins) {
    const data = twinData(c);
    const ids = data.portals.map((x) => x.id);
    const key = `twin:${ids.join('+')}:${data.group.id}`;
    live.add(key);
    const target = `twin:${ids.join('+')}`;
    if (c.conf >= 90) props.push({ key, rule: c.rule, kind: 'twin', target, confidence: c.conf, data });
    else push({ hyp: { key, rule: c.rule, kind: 'twin', target, confidence: Math.min(c.conf, 80), data } });
  }
  // 5. Ремонт закончился, а затрат за него нет — один вопрос бухгалтеру «были ли затраты?»
  if (room > 0) hyps.push(...repairCostQuestions(repairsEnded(now - 20 * DAY_MS, now, now), now));
  // 6. Выплаты инвесторам, записанные бухгалтером
  try { invPayProposals(now, props, push); } catch (err) { console.error('Analyst investor payouts:', err.message); }
  // Вопрос «не сходится», а теперь сходится (или цифры другие) — убрать; пара уже склеена или разделена — тоже
  for (const key of ctx.openKeys || []) if ((key.startsWith('money:') || key.startsWith('twin:')) && !live.has(key)) ctx.gone?.(key);
}

/* ------------------------------------------------------------ 4. Одни и те же деньги */

/**
 * Для вопроса и журнала: записи портала, отчёт группы, какая часть и разница.
 * cur, partCur — сколько заплатили в валюте: по ним спрашиваем (973 $ и 937 $), а не по пересчёту в баты
 */
function twinData(c) {
  const g = c.group;
  const plate = g.m.plates[0]?.plate || '';
  const v = plate ? vehicleByPlate(plate) : null;
  const curs = c.portals.map((p) => p.m.inCur?.[0]?.currency || 'THB');
  return {
    portals: c.portals.map((p) => ({ id: Number(String(p.id).slice(2)), at: p.ts, day: bangkokDay(p.at), thb: round(p.m.moneyIn), by: p.author || '',
      ...(p.m.inCur?.[0] && p.m.inCur[0].currency !== 'THB' ? { cur: p.m.inCur[0] } : {}),
      method: p.m.cashLike ? 'cash' : 'transfer', plate: p.m.plates[0]?.plate || '', what: p.m.deposit > 0 ? 'deposit' : p.m.prepaid > 0 ? 'prepaid' : p.m.rent > 0 ? 'rent' : 'extras' })),
    group: { id: String(g.id), at: g.ts, day: bangkokDay(g.at), kind: g.kind, author: g.author_name || g.author || '', plate, model: v ? v.clientModel || `${v.brand} ${v.model}`.trim() : '',
      total: round(g.m.moneyIn), revenue: round(g.m.revenue), deposit: round(g.m.deposit), text: String(g.text || '').slice(0, 700) },
    part: c.part, partThb: c.partThb, diff: c.diff, why: c.why,
    // Валюта у записей одна — и сумма отчёта в ней же
    ...(curs[0] !== 'THB' && curs.every((x) => x === curs[0]) ? { partCur: saidInReport(g, c.part, curs[0]) } : {})
  };
}

/** Пара ещё не решена: записи портала есть и не склеены, отчёт есть, «разные деньги» никто не отмечал */
function twinValid(d) {
  const map = twinMap();
  if (!map.groups.has(String(d.group?.id))) return false;
  return (d.portals || []).every((p) => {
    const row = q.moveAlive.get(p.id);
    return row && !map.byPortal.has(p.id) && twinDecision(p.id, d.group.id)?.state !== 'apart';
  });
}

/* ------------------------------------------------------------ Сделать, отменить, ответ */

/** Ещё в силе (деньги не привязаны, у расхода нет машины) */
export function moneyStillValid(p) {
  const d = p.data || {};
  if (p.kind === 'pay') {
    if (!payExists(d.pay?.key) || payLinkOf(d.pay?.key)) return false;
    // Вопрос, где все варианты — прошлые аренды, а в отчёте новая бронь: отвечать не на что
    const begins = d.rentals?.length && !d.rentalKey ? bookedFrom(d.pay) : null;
    return !begins || d.rentals.some((r) => !otherRent(begins, d.pay.day, r));
  }
  if (p.kind === 'expense') {
    const e = q.expense.get(d.expense?.id);
    return Boolean(e && !e.deleted_at && !String(e.plate || '').trim() && !e.vehicle_id);
  }
  if (p.kind === 'twin') return twinValid(p.data || {});
  if (p.kind === 'invpay') return invPayValid(p.data || {});
  if (p.kind === 'replaced') return replacedValid(p.data || {});
  return p.kind === 'money';
}

/** Сделать предложение от имени by; true — сделано */
export function moneyApply(p, by) {
  if (!moneyStillValid(p)) return false;
  const d = p.data;
  if (p.kind === 'pay') {
    if (!rentalExists(d.rentalKey)) return false;
    linkPay(d.pay.key, d.rentalKey, by);
    return true;
  }
  if (p.kind === 'expense') {
    const v = getVehicle(d.vehicleId);
    if (!v) return false;
    const ok = q.setExpenseCar.run(v.plate, v.id, d.expense.id).changes === 1;
    if (ok) invalidateFleet();
    return ok;
  }
  if (p.kind === 'twin') {
    for (const x of d.portals) linkTwin(x.id, d.group.id, d.part, 'analyst', by?.name || 'Аналитик');
    return true;
  }
  if (p.kind === 'invpay') return invPayApply(d, by);
  if (p.kind === 'replaced') {
    const ok = replacedApply(d, by);
    if (ok) invalidateFleet();
    return ok;
  }
  return false;
}

/** Отменить сделанное (владелец, админ или сам Аналитик после проверки) */
export function moneyUndo(kind, d) {
  if (kind === 'pay') return unlinkPay(d.pay.key, d.rentalKey);
  if (kind === 'expense') {
    const ok = q.clearExpenseCar.run(d.expense.id, d.vehicleId).changes === 1;
    if (ok) invalidateFleet();
    return ok;
  }
  if (kind === 'twin') return (d.portals || []).map((x) => clearTwin(x.id, d.group.id)).some(Boolean);
  if (kind === 'invpay') return invPayUndo(d);
  if (kind === 'replaced') {
    const ok = replacedUndo(d);
    if (ok) invalidateFleet();
    return ok;
  }
  return false;
}

export const MONEY_ANSWERS = {
  pay: (h, a) => a === 'none' || (h.data.rentals || []).some((r) => r.key === a),
  expense: (h, a) => a === 'none' || (h.data.cars || []).some((c) => String(c.vehicleId) === a),
  money: (h, a) => a === 'ok' || (['contract', 'group', 'portal', 'acc'].includes(a) && h.data[a === 'portal' ? 'received' : a] != null),
  twin: (h, a) => ['same', 'apart'].includes(a),
  invpay: (h, a) => a === 'none' || (h.data.people || []).some((p) => String(p.id) === a)
};

const thbRu = (n) => (n == null ? '—' : `${Number(n).toLocaleString('ru-RU')} ฿`);
const dmy = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : '…');

/** Ответ человека на денежный вопрос; true — «да» (сделано или известна верная сумма) */
export async function moneyDecide(h, a, by) {
  const d = h.data;
  if (h.kind === 'invpay' && a === 'none') invPayReject(d);
  if (a === 'none' || a === 'ok') return false;
  if (h.kind === 'pay') {
    if (!payExists(d.pay.key)) throw new HttpError(409, 'gone');
    if (payLinkOf(d.pay.key)) throw new HttpError(409, 'gone');
    if (!rentalExists(a)) throw new HttpError(409, 'gone');
    linkPay(d.pay.key, a, by);
    return true;
  }
  if (h.kind === 'expense') {
    const v = getVehicle(Number(a));
    if (!v || q.setExpenseCar.run(v.plate, v.id, d.expense.id).changes !== 1) throw new HttpError(409, 'gone');
    invalidateFleet();
    return true;
  }
  if (h.kind === 'twin') {
    if (!twinValid(d)) throw new HttpError(409, 'gone');
    // «Разные деньги» — правило эту пару больше не склеивает; «одни и те же» — считать один раз, по отчёту группы
    for (const x of d.portals) {
      if (a === 'same') linkTwin(x.id, d.group.id, d.part, 'human', by.name);
      else splitTwin(x.id, d.group.id, by.name);
    }
    return a === 'same';
  }
  if (h.kind === 'invpay') {
    if (!invPayValid(d) || !invPayApply(d, by, Number(a))) throw new HttpError(409, 'gone');
    d.applied = { ...d.payout, by: by.name, at: new Date().toISOString() };
    return true;
  }
  if (h.kind === 'money') {
    // Суммы Аналитик не меняет и заявку не ставит: запоминает верную сумму и чего не хватает в портале (moneyNeeds.js)
    await setNeed(d, a);
    return true;
  }
  return false;
}

/* ------------------------------------------------------------ Проверка после аренды */

/**
 * Вердикт по сделанному: { verdict: 'ok' | 'wrong' | null, flip?: { undo: true, note, hyp?, action? } }.
 * flip.undo — Аналитик сам отменил своё (оплачено без этих денег / у бухгалтера расход другой машины);
 * flip.hyp — новый вопрос; flip.action — новое действие (расход перенесён на другую машину).
 */
export async function moneyVerdict(a, d, now = Date.now(), cache = {}) {
  const today = bangkokDay(now);
  if (a.kind === 'pay') {
    const link = payLinkOf(d.pay.key);
    if (!link || link.rental_key !== d.rentalKey) return { verdict: 'wrong' };
    cache.rentals ||= await rentalsAround(addDaysIso(today, -(BACK_DAYS + 30)), now);
    cache.acc ||= accountantDays(addDaysIso(today, -(BACK_DAYS + 31)), addDaysIso(today, 1));
    const r = cache.rentals.rows.find((x) => x.key === d.rentalKey);
    if (!r || r.open || !r.toDay || dayDiff(today, r.toDay) < 1) return { verdict: null };
    const a2 = accOfPlate(cache.acc, r.plate, daysAround(d.pay.day));
    if (a2.days.some((x) => near(x.sum, d.pay.thb) || near(x.revenue, d.pay.thb) || near(x.prepaid, d.pay.thb))) return { verdict: 'ok' };
    const exp = r.expected?.thb;
    if (exp != null && exp > 0 && r.received - d.pay.thb >= exp - tol(exp, 100)) {
      // Аренда оплачена и без этих денег — отвязать и спросить, к какой они аренде
      const p = { key: d.pay.key, at: d.pay.at, thb: d.pay.thb, src: d.pay.src, kind: d.pay.kind, who: d.pay.who, note: d.pay.note, method: d.pay.method };
      const cands = payCandidates(p, cache.rentals.rows, cache.acc, today, d.rentalKey);
      const dec = payDecision(p, cands, `pay:${d.pay.key}:again`);
      const hyp = dec ? (dec.hyp || { ...dec.prop, kind: 'pay', confidence: Math.min(dec.prop.confidence, 80),
        data: { pay: dec.prop.data.pay, rentals: dec.prop.data.variants, nonePct: dec.prop.data.nonePct, best: dec.prop.data.rentalKey } }) : null;
      if (hyp) hyp.data.after = { rental: d.rental, reason: 'paid_without' };
      return { verdict: 'wrong', flip: { undo: true, note: 'paid_without', hyp } };
    }
    if (dayDiff(today, r.toDay) >= PAY_OK_DAYS) return { verdict: 'ok' };
    return { verdict: null };
  }
  if (a.kind === 'expense') {
    const e = q.expense.get(d.expense.id);
    if (!e || e.deleted_at || Number(e.vehicle_id) !== Number(d.vehicleId)) return { verdict: 'wrong' };
    cache.acc ||= accountantDays(addDaysIso(today, -(BACK_DAYS + 31)), addDaysIso(today, 1));
    const lines = daysAround(e.date).flatMap((day) => cache.acc.get(day)?.expenses || []).filter((x) => x.plate && near(x.thb, e.thb, 20));
    if (lines.some((x) => samePlate(x.plate, d.plate))) return { verdict: 'ok' };
    const other = lines.map((x) => vehicles().find((v) => samePlate(v.plate, x.plate))).find(Boolean);
    if (other && other.id !== d.vehicleId) {
      const ok = q.moveExpenseCar.run(other.plate, other.id, e.id, d.vehicleId).changes === 1;
      if (ok) {
        invalidateFleet();
        return { verdict: 'wrong', flip: { undo: false, note: 'acc_other', action: { key: `exp:${e.id}:flip`, rule: 'exp_acc', kind: 'expense', target: `exp:${e.id}`,
          confidence: MONEY_RULES.exp_acc, data: { expense: d.expense, ...carView(other), why: ['acc'], flipOf: a.id, from: { plate: d.plate, model: d.model } } } } };
      }
    }
    if (now - Date.parse(a.applied_at || a.at) > EXP_OK_MS) return { verdict: 'ok' };
    return { verdict: null };
  }
  if (a.kind === 'twin') {
    // Человек разделил («разные деньги») или отменил склейку — не подтвердилось; неделя без возражений — подтвердилась
    if ((d.portals || []).some((x) => twinDecision(x.id, d.group.id)?.state !== 'linked')) return { verdict: 'wrong' };
    if (now - Date.parse(a.applied_at || a.at) > TWIN_OK_MS) return { verdict: 'ok' };
    return { verdict: null };
  }
  if (a.kind === 'invpay') return { verdict: invPayVerdict(d, a.applied_at || a.at, now) };
  if (a.kind === 'replaced') return { verdict: replacedVerdict(d, a.applied_at || a.at, now) };
  return { verdict: null };
}

/** Коротко «о чём» — для строки ⚠ */
export function moneyWhat(kind, d) {
  if (kind === 'pay') return [thbRu(d.pay?.thb), d.pay?.who, dmy(d.pay?.day)].filter(Boolean).join(' · ');
  if (kind === 'expense') return [thbRu(d.expense?.thb), d.expense?.category, dmy(d.expense?.date)].filter(Boolean).join(' · ');
  if (kind === 'money') return [d.rental?.model, d.rental?.plate ? `#${d.rental.plate}` : '', `${dmy(d.rental?.fromDay)}–${dmy(d.rental?.toDay)}`].filter(Boolean).join(' ');
  if (kind === 'invpay') return [thbRu(d.pay?.thb), dmy(d.pay?.day)].join(' · ');
  if (kind === 'replaced') return [thbRu(d.thb), d.plate ? `#${d.plate}` : '', dmy(d.day)].filter(Boolean).join(' · ');
  if (kind === 'twin') {
    const sum = (d.portals || []).reduce((s, x) => s + (x.thb || 0), 0);
    return [thbRu(sum), d.group?.plate ? `#${d.group.plate}` : '', dmy(d.group?.day)].filter(Boolean).join(' · ');
  }
  return '';
}

/** Для «Что известно»: строки бухгалтера по машине (приход) и расходы за дни [from, to] */
export function accountantEvidence(plate, from, to, kind = 'income') {
  const acc = accountantDays(from, to);
  const out = [];
  for (const [day, x] of [...acc.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (kind === 'expense') {
      out.push({ day, lines: x.expenses.slice(0, 15).map((e) => ({ text: [e.category, e.vehicle, e.plate && `(${e.plate})`, e.text].filter(Boolean).join(' · '), thb: round(e.thb), mine: Boolean(plate && e.plate && samePlate(e.plate, plate)) })) });
    } else {
      // Все строки прихода за день: этой машины — первыми (видно, чьи ещё деньги в тот день)
      const lines = [...x.plates.values()].flatMap((p) => p.lines.map((text) => ({ text, thb: null, mine: Boolean(plate && samePlate(p.plate, plate)) })));
      out.push({ day, lines: lines.sort((a, b) => Number(b.mine) - Number(a.mine)).slice(0, 15) });
    }
  }
  return out;
}
