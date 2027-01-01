/**
 * ============================================================================
 * Денежные вопросы Аналитика — админу в Telegram, а не бухгалтеру (решение владельца 01.01.2027)
 * ============================================================================
 * Бухгалтеру в финансовую группу Аналитик больше не пишет: ни новых вопросов, ни напоминаний, ни просьб «внесите».
 * Тот же вопрос приходит админу в Telegram: по-русски, с кнопками-вариантами и «Не знаю»; можно ответить на сообщение
 * своими словами. Он же виден на «🧭 Пульте» с теми же кнопками.
 *
 * Чтобы вопросов было мало:
 *  - по одному, в рабочее время: следующий — через полчаса после ответа, а без ответа — через сутки; не больше DAY_MAX в день;
 *  - напоминаний нет: вопрос остаётся на пульте, пока на него не ответят или дело не решится само;
 *  - мелочь (меньше MIN_THB или сумма неизвестна) не спрашиваем: она видна во вкладке «🔎 Аналитик»;
 *  - «Не знаю» — больше не спрашиваем;
 *  - вопрос без разумного ответа не задаём: аренды на кнопках — той же модели и с того же дня, что в отчёте, и ещё не оплаченные.
 * Вернуть вопросы бухгалтеру — настройка accountant.ask = '1'.
 *
 * Сам вопрос — строка analyst_questions (data.fin, data.boss, data.eventId), событие — ap_events (module 'analyst', kind 'money').
 */
import * as db from './db.js';
import { nowIso, DAY_MS, bangkokDay } from './util.js';
import { candidates } from './dailyReports.js';
import { onAction, desk } from './apRegistry.js';
import { openEvent, closeEvent, keepOnly, eventById, eventByKey } from './apEvents.js';
import { notify } from './apAlerts.js';
import { telegramEnabled } from './telegram/api.js';
import { applyAnswer, groupOptions, moneyOf, readAnswer, APPLY_PCT } from './analystAsk.js';
import { onGroupAnswer } from './analystReason.js';
import { needOf } from './moneyNeeds.js';
import { payCategoryName } from './payCategories.js';
import { listVehicles } from './fleetStore.js';
import { fleetNames, modelsNamed } from './vehicleNames.js';
import { CATEGORY_RU } from './expenseCategories.js';

const MODULE = 'analyst';
const KIND = 'money';
const ACT = 'askmoney';
/** Меньше — не спрашиваем: время человека дороже */
export const MIN_THB = 1000;
export const DAY_MAX = 6;
const AFTER_ANSWER_MS = 30 * 60000;
const SKIP = 'skip';

let Q = null;
const q = () => Q || (Q = {
  byId: db.raw.prepare('SELECT * FROM analyst_questions WHERE id = ?'),
  asked: db.raw.prepare("UPDATE analyst_questions SET state = 'asked', question = ?, asked_at = ?, data = ? WHERE id = ?"),
  answered: db.raw.prepare('UPDATE analyst_questions SET state = ?, answer = ?, answered_at = ?, data = ? WHERE id = ?'),
  data: db.raw.prepare('UPDATE analyst_questions SET data = ? WHERE id = ?'),
  boss: db.raw.prepare(`SELECT id, state, asked_at, answered_at, data FROM analyst_questions WHERE data LIKE '%"boss":true%' AND (state = 'asked' OR asked_at >= ?) ORDER BY id`),
  hyp: db.raw.prepare('SELECT * FROM analyst_hypotheses WHERE id = ?'),
  report: db.raw.prepare('SELECT text, kind, data FROM wa_messages WHERE id = ?')
});
const parse = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/** Спрашивать ли бухгалтера в финансовой группе. По умолчанию — нет */
export const accountantOn = () => db.getSetting('accountant.ask') === '1';

/** Кому: админы с привязанным Telegram, один Telegram — одно сообщение */
export function bosses() {
  const seen = new Set();
  return candidates().filter((c) => c.role === 'admin' && c.telegramId && !seen.has(c.telegramId) && seen.add(c.telegramId));
}
export const canAskBoss = () => Boolean(telegramEnabled) && bosses().length > 0;

/** Стоит ли вопрос времени человека: сумма известна и не мелкая */
export const worthAsking = (kind, data = {}) => moneyOf(kind, data) >= MIN_THB;

/* ------------------------------------------------------------ Слова */

const num = (n) => Math.round(Number(n) || 0).toLocaleString('ru-RU').replace(/[\u00a0\u202f]/g, ' ');
const thb = (n) => `${num(n)} ฿`;
const dmy = (d) => { const s = String(d || '').slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s.slice(8)}.${s.slice(5, 7)}.${s.slice(0, 4)}` : '…'; };
const dm = (d) => dmy(d).slice(0, 5);
const span = (r) => `${dm(r.fromDay || r.from)} – ${dm(r.toDay || r.to)}`;
const car = (x) => [x?.model, x?.plate].filter(Boolean).join(' ');
const quote = (s, n = 120) => (clip(s, n) ? `«${clip(s, n)}»` : '');
const catRu = (key) => (key ? CATEGORY_RU[key] || payCategoryName(key, 'ru') || key : '');
const cur = (n, c) => (!c || c === 'THB' ? thb(n) : `${num(n)} ${c}`);

const SRC = [['contract', 'договор'], ['group', 'отчёт в группе'], ['portal', 'портал'], ['acc', 'бухгалтер']];
const PART = {
  rent: 'аренда', deposit: 'залог', left_deposit: 'залог', prepaid: 'предоплата', booking_received: 'предоплата', extension: 'продление', rent_delivery: 'аренда с доставкой',
  delivery: 'доставка', extras: 'допы', in: 'всего', total: 'всего', received: 'получено', left: 'остаток', rest: 'остаток', revenue: 'аренда и услуги'
};

/** Отчёт группы, из которого эти деньги */
const reportOf = (p) => (p?.src === 'group' ? q().report.get(String(p.key || '').slice(1)) : null);
const daysApart = (a, b) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY_MS;

/**
 * Аренды, к которым эти деньги могут относиться: не оплачены полностью, а если в отчёте названы модель и первый день —
 * они и есть. Пусто — спрашивать не о чем: ни один ответ не будет верным
 */
export function fitRentals(data) {
  const due = (data.rentals || []).filter((r) => !(r.expected > 0 && r.received >= r.expected));
  const rep = reportOf(data.pay);
  const f = parse(rep?.data).fields || {};
  const names = f.model ? fleetNames(listVehicles()) : [];
  const said = f.model ? modelsNamed(f.model, names).models : [];
  const start = ['booking', 'issue'].includes(rep?.kind) ? String(f.from || '').slice(0, 10) : '';
  return due.filter((r) => (!said.length || said.includes(r.model) || modelsNamed(r.model, names).models.some((m) => said.includes(m)))
    && (!start || !r.fromDay || daysApart(r.fromDay, start) <= 1));
}

/** Вопрос по-русски: { title, text } */
export function bossText(h) {
  const d = h.data || {};
  if (h.kind === 'pay') {
    const p = d.pay || {};
    // Сам отчёт: по «Booking» и сумме человек не вспомнит, о чём речь. Телефоны клиентов не показываем
    const report = p.src === 'group' ? String(reportOf(p)?.text || '').replace(/https?:\/\/\S+/g, '').replace(/\+?\d[\d ()-]{7,}\d/g, '…') : '';
    const from = p.src === 'group' ? 'отчёт в рабочей группе' : p.src === 'acc' ? 'отчёт бухгалтера' : 'запись в портале';
    return { title: `За какую аренду ${thb(p.thb)}?`, text: [`Деньги получены ${dmy(p.day)}, а чья это аренда, не понятно.`, `Откуда: ${from}${quote(report || p.note, 260) ? ` ${quote(report || p.note, 260)}` : ''}.`].join('\n') };
  }
  if (h.kind === 'expense') {
    const e = d.expense || {};
    return { title: `За какую технику расход ${thb(e.thb)}?`, text: [`${dmy(e.date)}${e.category ? `, статья «${catRu(e.category)}»` : ''}.`, quote(e.text), e.who ? `Записал(а): ${clip(e.who, 40)}.` : ''].filter(Boolean).join(' ') };
  }
  if (h.kind === 'money') {
    const r = d.rental || {};
    const sums = SRC.filter(([k]) => hasSum(d, k)).map(([k, name]) => `${name} – ${thb(sumOf(d, k))}`).join(', ');
    return { title: `Какая сумма верная: ${car(r)}?`, text: `Аренда ${span(r)}. Суммы разные: ${sums}.` };
  }
  if (h.kind === 'twin') {
    const g = d.group || {};
    const list = d.portals || [];
    const p = list[0] || {};
    const mine = list.reduce((s, x) => s + (x.thb || 0), 0);
    const theirs = d.partThb ?? g.total;
    const part = (k) => (PART[k] ? `${PART[k]} ` : '');
    return { title: `Это одни и те же деньги: ${[car(g) || car(p)].filter(Boolean).join('') || thb(mine)}?`,
      text: `В портале ${dmy(p.day)}: ${part(p.what)}${thb(mine)}. В отчёте группы ${dmy(g.day || p.day)}: ${part(d.part)}${thb(theirs)}.` };
  }
  if (h.kind === 'invpay') {
    const p = d.pay || {};
    return { title: `Кому из инвесторов выплатили ${thb(p.thb)}?`, text: [`${dmy(p.day)}.`, quote(p.text)].filter(Boolean).join(' ') };
  }
  if (h.kind === 'cash' && d.mode === 'repair_cost') {
    return { title: `Был ли расход на ремонт: ${car(d)}?`, text: `Ремонт ${span(d)} закончен, а расхода на него в портале нет.` };
  }
  if (h.kind === 'cash') {
    return { title: `Внести ${d.dir === 'in' ? 'приход' : 'расход'} ${cur(d.amount, d.currency)}${car(d) ? `: ${car(d)}` : ''}?`,
      text: [`${dmy(d.day)}. В портале этих денег нет.`, quote(d.text, 200)].filter(Boolean).join(' ') };
  }
  return { title: 'Проверьте запись о деньгах', text: '' };
}

const sumOf = (d, k) => d[k === 'portal' ? 'received' : k];
const hasSum = (d, k) => sumOf(d, k) !== null && sumOf(d, k) !== undefined;

/** Подписи вариантов по-русски; одинаковые суммы из разных мест — одна кнопка */
export function bossOptions(h, opts) {
  const d = h.data || {};
  const out = [];
  for (const o of opts) {
    let label = null;
    if (h.kind === 'pay') { const r = (d.rentals || []).find((x) => x.key === o.key); label = r ? `${car(r)}, ${span(r)}` : 'Ни за одну из них'; }
    else if (h.kind === 'expense') { const c = (d.cars || []).find((x) => String(x.vehicleId) === o.key); label = c ? car(c) : 'Ни за одну из них'; }
    else if (h.kind === 'invpay') { const x = (d.people || []).find((y) => String(y.id) === o.key); label = x ? x.name : 'Это не выплата инвестору'; }
    else if (h.kind === 'twin') label = o.key === 'same' ? 'Одни и те же, считать один раз' : 'Разные, считать оба';
    else if (h.kind === 'cash') label = o.key === 'no' ? (d.mode === 'repair_cost' ? 'Расхода не было' : 'Не вносить') : d.mode === 'repair_cost' ? 'Был, нужно внести' : 'Да, нужно внести';
    else if (h.kind === 'money' && o.key === 'ok') label = 'Всё верно, ничего не менять';
    else if (h.kind === 'money') {
      const same = SRC.filter(([k]) => hasSum(d, k) && Math.round(sumOf(d, k)) === Math.round(sumOf(d, o.key)));
      if (same.length && same[0][0] !== o.key) continue;
      label = `${thb(sumOf(d, o.key))} (${same.map(([, n]) => n).join(', ')})`;
    }
    out.push({ key: o.key, label: label || o.label });
  }
  return out;
}

const DEBT = [{ key: 'paid', label: 'Заплатил' }, { key: 'unpaid', label: 'Не заплатил' }];
const COST = [{ key: 'company', label: 'За нашу технику' }, { key: 'private', label: 'За личную технику' }];

/** Вопрос строки: { title, text, opts, h } или null — спрашивать уже не о чем */
async function questionOf(d) {
  if (d.kind === 'debt') return { title: `Клиент заплатил долг ${thb(d.thb)}: ${d.what || ''}?`, text: `Остаток из отчёта от ${dmy(d.day)}.`, opts: DEBT };
  if (d.kind === 'cost') return { title: `За какую технику расход ${thb(d.thb || d.money)}?`, text: quote(d.text || d.note), opts: COST };
  const r = q().hyp.get(Number(d.hypId) || 0);
  if (r?.state !== 'open') return null;
  const h = { ...r, data: parse(r.data) };
  let keys = await groupOptions(h).catch(() => []);
  if (h.kind === 'pay') {
    const fit = new Set(fitRentals(h.data).map((r) => r.key));
    if (!fit.size) return null;
    keys = keys.filter((o) => fit.has(o.key) || !(h.data.rentals || []).some((r) => r.key === o.key));
  }
  const opts = bossOptions(h, keys);
  return opts.length < 2 ? null : { ...bossText(h), opts, h };
}

/* ------------------------------------------------------------ Спросить */

/** Можно ли сейчас прислать ещё один вопрос (рабочее время проверяет обход) */
export function bossFree(now = Date.now()) {
  // Что решил сам ИИ-диспетчер, человека не отвлекало: в паузу и в дневной предел не идёт
  const rows = q().boss.all(new Date(now - 2 * DAY_MS).toISOString()).filter((r) => r.asked_at);
  const today = rows.filter((r) => r.asked_at && bangkokDay(Date.parse(r.asked_at)) === bangkokDay(now));
  if (today.length >= DAY_MAX) return false;
  return rows.every((r) => (r.state === 'asked' ? now - Date.parse(r.asked_at) >= DAY_MS : !r.answered_at || now - Date.parse(r.answered_at) >= AFTER_ANSWER_MS));
}

/* ------------------------------------------------------------ Решить самому */

/** Крупнее — решает владелец, но получает готовое решение с основанием (решение владельца 01.01: некритичное система решает сама) */
export const BIG_THB = 10000;
const SURE_PCT = 80;
const SELF = 'ИИ-диспетчер';
const SAY = { contract: 'договор', group: 'отчёт в группе', received: 'портал', portal: 'портал', acc: 'бухгалтер' };
const SKIPPED = { key: SKIP, label: 'оставить без привязки' };

/**
 * К какому ответу склоняется система: { o — вариант, sure — можно не спрашивая, decision, because }. Доказательств мало, а сумма
 * небольшая — оставляем запись как есть и не тревожим человека. null — своего мнения нет
 */
export function leanOf(d, question) {
  const { h, opts } = question;
  const x = h?.data || {};
  const sum = Number(d.money || d.thb) || (h ? moneyOf(h.kind, x) : 0);
  const small = sum < BIG_THB;
  const by = (key) => opts.find((o) => o.key === String(key)) || null;
  const leave = (because) => ({ o: SKIPPED, sure: small, decision: 'оставить как есть, в расчётах ничего не меняется', because });
  if (!h) return leave('Доказательств в портале и в группе нет.');
  if (h.kind === 'money') {
    const have = SRC.filter(([k]) => hasSum(x, k)).map(([k, name]) => ({ k, name, thb: Math.round(sumOf(x, k)) }));
    const most = have.map((s) => have.filter((y) => y.thb === s.thb)).sort((a, b) => b.length - a.length)[0] || [];
    const other = have.filter((s) => s.thb !== most[0]?.thb);
    const odd = other.map((s) => `${s.name} – ${thb(s.thb)}`).join(', ');
    if (most.length >= 2 && most.length > other.length) {
      const o = most.map((s) => by(s.k)).find(Boolean) || (most.some((s) => s.k === 'portal') ? by('ok') : null);
      if (o) return { o, sure: small || most.length >= 3, decision: `считать верной сумму ${thb(most[0].thb)}`, because: `Совпали ${most.map((s) => s.name).join(' и ')}: ${thb(most[0].thb)}.${odd ? ` Отличается: ${odd}.` : ''}` };
    }
    const gap = Math.max(...have.map((s) => s.thb)) - Math.min(...have.map((s) => s.thb));
    const ok = by('ok');
    return ok ? { o: ok, sure: gap < BIG_THB, decision: 'оставить сумму портала', because: `Ни одна сумма не подтверждена вторым источником, разница ${thb(gap)}. ${have.map((s) => `${SAY[s.k]} – ${thb(s.thb)}`).join(', ')}.` } : null;
  }
  if (h.kind === 'expense' || h.kind === 'pay') {
    const list = (h.kind === 'expense' ? x.cars : fitRentals(x)) || [];
    const best = [...list].sort((a, b) => (b.pct || 0) - (a.pct || 0))[0];
    const o = best && by(h.kind === 'expense' ? best.vehicleId : best.key);
    const only = list.length === 1;
    if (o && (only || best.pct >= SURE_PCT)) return { o, sure: small, decision: `записать на ${o.label}`, because: `${only ? 'Подходит только она' : 'Подходит лучше других'}${best.why ? `: ${clip(Array.isArray(best.why) ? best.why.join(', ') : best.why, 200)}` : ''}.` };
    return small || !o ? leave('Ни один вариант не подтверждён: ни номера, ни модели, ни дня, которые совпали бы.') : { o, sure: false, decision: `записать на ${o.label}`, because: `Это самый вероятный вариант, но не точный${best.why ? `: ${clip(Array.isArray(best.why) ? best.why.join(', ') : best.why, 200)}` : ''}.` };
  }
  if (h.kind === 'twin') {
    const mine = (x.portals || []).reduce((s, p) => s + (p.thb || 0), 0);
    const theirs = x.partThb ?? x.group?.total;
    const same = by('same');
    if (same && Math.round(mine) === Math.round(Number(theirs) || 0)) return { o: same, sure: small, decision: 'считать один раз: это одни и те же деньги', because: `Суммы равны: ${thb(mine)} и в портале, и в отчёте группы.` };
    return leave('Суммы в портале и в отчёте разные, подтверждения, что это одни деньги, нет.');
  }
  if (h.kind === 'invpay') {
    const best = by(x.best) || null;
    return best ? { o: best, sure: false, decision: `записать выплату: ${best.label}`, because: 'Подходит по сумме и дню, но выплаты инвесторам подтверждаете вы.' } : null;
  }
  return leave('Второго подтверждения этим деньгам нет.');
}

/** Отправить вопрос строки админу. 'sent' | 'gone' (спрашивать не о чем) | 'done' (решил ИИ-диспетчер) | false (не ушло, попробуем потом) */
export async function askBoss(row, d, now = Date.now()) {
  if (!canAskBoss()) return false;
  const question = await questionOf(d);
  if (!question) return 'gone';
  const { title, text, opts } = question;
  const lean = desk.alive?.() ? leanOf(d, question) : null;
  // Некритичное решаем сами: владелец увидит это строкой в сводке и в ленте пульта
  if (lean?.sure) {
    const res = await decide(row, d, question.h || null, lean.o, { by: SELF, said: '' });
    if (!res?.keep) { desk.told({ title, decision: lean.decision, because: [text, lean.because].filter(Boolean).join(' '), plate: d.plate || null }); return 'done'; }
  }
  const acts = [...opts.map((o, i) => ({ act: ACT, value: String(i), label: clip(o.label, 60), main: lean?.o === o })), { act: ACT, value: SKIP, label: lean ? 'Оставить как есть' : 'Не знаю', main: lean?.o === SKIPPED }];
  const e = openEvent({ module: MODULE, kind: KIND, level: 'yellow', key: `money:${row.id}`, title, text, plate: d.plate || null, again: true,
    data: { question: row.id, opts, acts, ...(lean ? { decision: lean.decision, because: lean.because } : {}), own: ACT, ownHint: 'Ответить своими словами', ownGo: 'Ответить', reply: true } });
  let sent = 0;
  try { sent = await notify(e, { icon: '💰', to: bosses() }); } catch (err) { console.error(`Analyst question ${row.key}: Telegram failed:`, err.message); }
  if (!sent) { closeEvent(e.id, { answer: 'не отправлено' }); return false; }
  q().asked.run(`${title}\n${text}`.trim(), new Date(now).toISOString(), JSON.stringify({ ...d, boss: true, eventId: e.id, opts, pings: 0 }), row.id);
  return 'sent';
}

/** Вопросы, которые решились без ответа (в портале, сами), — убрать с пульта */
export function sweepBoss() {
  return keepOnly(MODULE, KIND, q().boss.all(nowIso()).filter((r) => r.state === 'asked').map((r) => `money:${r.id}`));
}

/** Бухгалтер всё же ответила на свой старый вопрос — событие больше не нужно */
export const closeBoss = (id, by = null) => { const e = eventByKey(`money:${id}`); return e ? closeEvent(e.id, { by, answer: 'ответ в финансовой группе' }) : false; };

/* ------------------------------------------------------------ Ответ */

const RESULT = {
  gone: 'Уже не нужно: дело решилось',
  bad: 'Этот вариант не подошёл, откройте «Аналитик» в портале',
  busy: 'Не получилось, откройте «Аналитик» в портале',
  error: 'Не получилось, откройте «Аналитик» в портале'
};

async function decide(row, d, h, o, { by, said }) {
  const at = nowIso();
  const text = said || o.label;
  d.answers = [...(d.answers || []), { at, by, text: clip(text, 500), telegram: true }];
  d.picked = { key: o.key, how: said ? 'words' : 'button' };
  if (by === SELF) d.self = true;
  const save = (state, result) => { d.result = result; q().answered.run(state, clip(text, 300), at, JSON.stringify(d), row.id); };
  const done = (words) => { closeEvent(d.eventId, { by, answer: clip(o.label, 200) }); return words; };
  if (o.key === SKIP) {
    if (h) onGroupAnswer(h.id, { at, by, text: 'не знает' });
    save('answered', 'unknown');
    return done('Хорошо, больше не спрошу');
  }
  if (!h) {
    d[d.kind] = o.key;
    save('answered', 'noted');
    return done(`Записал: ${o.label}`);
  }
  onGroupAnswer(h.id, { at, by, text });
  const res = await applyAnswer(h, o.key, by, text, 'ответ в Telegram');
  if (!['applied', 'form', 'gone'].includes(res)) { q().data.run(JSON.stringify(d), row.id); return { text: RESULT[res] || RESULT.error, keep: true }; }
  save('answered', res);
  console.log(`Analyst question ${row.key}: answer in Telegram → ${o.key} → ${res}`);
  if (res === 'gone') return done(RESULT.gone);
  if (res === 'form') return done('Записал. Внесите в портале: «＋ Операция»');
  const lack = h.kind === 'money' ? needOf(h.id)?.need : null;
  return done(lack ? `Записал. В портале не хватает ${thb(lack.thb)} за ${dm(lack.day)}: внесите в «＋ Операция» → «Приход»` : `Записал: ${o.label}`);
}

onAction(ACT, async ({ event, value, who }) => {
  const e = event ? eventById(event.id) : null;
  if (!e || e.doneAt) return 'Уже решено';
  const row = q().byId.get(Number(e.data?.question) || 0);
  if (!row || row.state !== 'asked') { closeEvent(e.id, { answer: 'само' }); return 'Уже решено'; }
  const d = parse(row.data);
  const by = who?.name || who?.email || 'админ';
  const r = d.kind === 'hyp' ? q().hyp.get(Number(d.hypId) || 0) : null;
  const h = r ? { ...r, data: parse(r.data) } : null;
  const opts = e.data.opts || [];
  if (!String(value).startsWith('own:')) {
    const o = value === SKIP ? { key: SKIP, label: 'Не знаю' } : opts[Number(value)];
    return o ? decide(row, d, h, o, { by }) : { text: 'Такого варианта нет', keep: true };
  }
  // Своими словами: понял на 90 % и больше — записываю, иначе сохраняю слова и прошу кнопку
  const said = String(value).slice(4).trim();
  if (!said) return { text: 'Напишите ответ', keep: true };
  if (/^(?:я\s+)?не\s*(?:знаю|помню|в\s*курсе)[.!\s]*$/iu.test(said)) return decide(row, d, h, { key: SKIP, label: 'Не знаю' }, { by, said });
  const ans = h ? await readAnswer(h, opts, `${e.title}\n${e.text}`, said) : null;
  const o = ans?.pct >= APPLY_PCT ? opts.find((x) => x.key === ans.key) : null;
  if (o) return decide(row, d, h, o, { by, said });
  d.answers = [...(d.answers || []), { at: nowIso(), by, text: clip(said, 500), telegram: true }];
  q().data.run(JSON.stringify(d), row.id);
  if (h) onGroupAnswer(h.id, { at: nowIso(), by, text: said });
  return { text: 'Сохранил ваши слова, но не понял, какой это вариант. Нажмите кнопку под вопросом', keep: true };
});
